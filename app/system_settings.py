"""系统连接配置、敏感字段掩码与邮箱账号级数据隔离。"""
import hashlib
import json
import logging
import os
import shutil
import ssl
import certifi
import sqlite3
import stat
import tempfile
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import ExitStack, closing, contextmanager
from datetime import datetime
from pathlib import Path

from dotenv import set_key

from . import config, db, credential_store, smtp_client, incremental_backup
from .mail_providers import discover
from .mail_time import LOCAL_DAY
from .mail_connection import IMAPClient, issue_kind
from .llm import client as llm_client
from .llm import vision_service
from .llm.providers import KEYLESS_PLACEHOLDER, KEYLESS_PROVIDERS, PRESETS, completion_url, stored_vision_model, validate_extra

ENV_PATH = config.CONFIG_PATH
ACCOUNTS_DIR = os.path.join(config.DATA_DIR, "accounts")
REGISTRY_PATH = os.path.join(config.DATA_DIR, "account_registry.json")
LEGACY_DB_PATH = os.path.join(config.DATA_DIR, "mailai.db")
LEGACY_RAW_DIR = os.path.join(config.DATA_DIR, "raw")
_session_credentials = {}
_verified_model_fingerprints = set()
_vision_checks = {}
SESSION_CREDENTIAL_NOTICE = "系统凭据库保存失败，授权码仅在本次运行中使用；退出软件后需要重新登录。"
log = logging.getLogger(__name__)


def account_password(account_id):
    account = _load_registry().get("accounts", {}).get(account_id, {})
    if account.get('auth_type') == 'oauth2':
        from .oauth_mail import available
        return 'oauth2' if available(account_id) else ''
    if account_id in _session_credentials:
        return _session_credentials[account_id]
    # A failed replacement must never revive an older password from the vault.
    if account.get("credential_storage") == "session":
        return ""
    return credential_store.load(account_id)


@contextmanager
def _sqlite_connection(path: str):
    """Transactional SQLite connection that is always closed on Windows too."""
    connection = sqlite3.connect(path, timeout=15)
    try:
        connection.execute("PRAGMA busy_timeout=15000")
        # Search-index triggers call this local function on email writes, including
        # staged backup restores that intentionally bypass db.conn().
        from .mail_search import register
        register(connection)
        yield connection
        connection.commit()
    except BaseException:
        connection.rollback()
        raise
    finally:
        connection.close()


class MailConnectionError(RuntimeError):
    def __init__(self, stage: str, cause: Exception):
        super().__init__(str(cause))
        self.stage = stage
        self.cause = cause


def _mask(value: str) -> str:
    if not value:
        return ""
    if len(value) <= 8:
        return "••••••••"
    return value[:3] + "••••••••" + value[-3:]


def _load_registry(*, strict=False) -> dict:
    try:
        with open(REGISTRY_PATH, "r", encoding="utf-8") as f:
            registry = json.load(f)
        if (not isinstance(registry, dict) or not isinstance(registry.get("accounts"), dict)
                or not all(isinstance(item, dict) for item in registry["accounts"].values())):
            raise ValueError("invalid account registry")
        return registry
    except FileNotFoundError:
        pass
    except (OSError, ValueError):
        if strict:
            raise
    return {"accounts": {}, "last_account": ""}


def _save_registry(registry: dict):
    Path(REGISTRY_PATH).parent.mkdir(parents=True, exist_ok=True)
    with _atomic_file(REGISTRY_PATH) as staged:
        staged.write_text(json.dumps(registry, ensure_ascii=False, indent=2), encoding="utf-8")


def _account_key(host: str, user: str) -> str:
    return hashlib.sha256(f"{host.lower()}|{user.lower()}".encode()).hexdigest()[:16]


@contextmanager
def _atomic_file(path):
    with tempfile.NamedTemporaryFile(dir=Path(path).parent, delete=False) as tmp:
        staged = Path(tmp.name)
    try:
        yield staged
        os.replace(staged, path)
    finally:
        staged.unlink(missing_ok=True)


def _persist(updates: dict[str, object]):
    # dotenv rewrites one key at a time. Publish only a complete set of changes.
    with _atomic_file(ENV_PATH) as staged:
        if Path(ENV_PATH).exists():
            shutil.copyfile(ENV_PATH, staged)
        for key, value in updates.items():
            set_key(str(staged), key, str(value).lower() if isinstance(value, bool) else str(value), quote_mode="auto")


def initialize_current_account():
    """恢复默认账号；无已保存账号时保持未登录，由前端进入登录页。"""
    try:
        _restore_current_account(_load_registry(strict=True))
    except (OSError, sqlite3.Error, KeyError, ValueError, TypeError, RuntimeError) as exc:
        # A damaged mailbox must not prevent the login and recovery UI from
        # opening or authenticate requests against the default database.
        config.IMAP_PASSWORD = ""
        log.warning("恢复邮箱失败，等待重新连接 (%s)", type(exc).__name__)


def _restore_current_account(registry):
    # Installed builds intentionally persist an empty password and recover it
    # from the credential vault. Always honor the server-side preferred account
    # in that case; browser localStorage may be reset by an app reinstall.
    if not config.IMAP_PASSWORD:
        visible = [(key, item) for key, item in registry.get("accounts", {}).items()
                   if item.get("visible", True)]
        preferred = registry.get("last_account", "")
        ordered = sorted(visible, key=lambda pair: pair[0] != preferred)
        selected = None
        for key, item in ordered:
            # Only the preferred (or first) mailbox may ask at startup. Other
            # saved accounts are recovered silently if already authorized.
            with credential_store.prompt_policy(key == ordered[0][0], retry_canceled=False):
                password = account_password(key)
            if password:
                selected = (key, item, password)
                break
        if selected:
            account_id, account, password = selected
            _prepare_account(account_id, account, password)
            registry["last_account"] = account_id
            _publish_account(registry, account_id, password)
            return
        if not config.IMAP_USER or registry["accounts"]:
            # A canceled unlock must never revive an older .env selection.
            return

    account_id = _account_key(config.IMAP_HOST, config.IMAP_USER)
    if account_id not in registry["accounts"]:
        registry["accounts"][account_id] = {
            "user": config.IMAP_USER,
            "host": config.IMAP_HOST,
            "port": config.IMAP_PORT, "ssl": config.IMAP_SSL,
            "verify_ssl": config.IMAP_VERIFY_SSL,
            "smtp_host": config.SMTP_HOST, "smtp_port": config.SMTP_PORT,
            "smtp_ssl": config.SMTP_SSL, "smtp_starttls": config.SMTP_STARTTLS,
            "smtp_verify_ssl": config.SMTP_VERIFY_SSL,
            "db_path": LEGACY_DB_PATH,
            "raw_dir": LEGACY_RAW_DIR,
        }
    # Preserve independently configured SMTP credentials for legacy .env users.
    account = registry["accounts"][account_id]
    registry["last_account"] = account_id
    stored = account_password(account_id)
    password = stored or config.IMAP_PASSWORD
    _prepare_account(account_id, account, password)
    _publish_account(registry, account_id, password, legacy=True,
                     replace=bool(password and not stored and account.get("auth_type") != "oauth2"))


def _activate_storage(account: dict):
    os.makedirs(account["raw_dir"], exist_ok=True)
    db.init_db()


def unread_inbox_count() -> int:
    """Count the same unread inbox messages shown by the account sidebar."""
    accounts = _load_registry().get("accounts", {})
    paths = {
        item["db_path"]: item.get("user", "") for item in accounts.values()
        if item.get("visible", True) and item.get("db_path")
    }
    if not accounts:
        paths = {config.DB_PATH: config.IMAP_USER}
    total = 0
    for path, user in paths.items():
        if not path or not os.path.isfile(path):
            continue
        unread, args = db.unread_mail_sql(user)
        with _sqlite_connection(path) as connection:
            total += int(connection.execute(
                "SELECT COUNT(*) FROM emails WHERE remote_missing=0 "
                f"AND status='inbox' AND {unread}", args
            ).fetchone()[0])
    return total


def _connection_settings(account: dict) -> dict:
    """Return only public server settings, including defaults for older registries."""
    fallback = discover(account.get("user", ""))
    return {
        "host": account.get("host") or fallback["imap_host"],
        "port": int(account.get("port") or fallback["imap_port"]),
        "ssl": bool(account.get("ssl", fallback["imap_ssl"])),
        "verify_ssl": bool(account.get("verify_ssl", True)),
        "smtp_host": account.get("smtp_host") or fallback["smtp_host"],
        "smtp_port": int(account.get("smtp_port") or fallback["smtp_port"]),
        "smtp_ssl": bool(account.get("smtp_ssl", fallback["smtp_ssl"])),
        "smtp_starttls": bool(account.get("smtp_starttls", fallback["smtp_starttls"])),
        "smtp_verify_ssl": bool(account.get("smtp_verify_ssl", True)),
        "smtp_verified": bool(account.get("smtp_verified", True)),
    }


@credential_store.quiet
def public_config() -> dict:
    from . import pipeline
    registry = _load_registry()
    logged_in = bool(config.IMAP_USER and config.IMAP_PASSWORD)
    def local_counts(item: dict) -> dict:
        path = item.get("db_path") or ""
        if not path or not os.path.isfile(path):
            return {"inbox": 0, "unread": 0}
        try:
            with _sqlite_connection(path) as connection:
                unread, args = db.unread_mail_sql(item.get("user"))
                row = connection.execute(
                    f"SELECT COUNT(*) AS inbox, SUM(CASE WHEN {unread} THEN 1 ELSE 0 END) AS unread "
                    "FROM emails WHERE remote_missing=0 AND status='inbox'", args
                ).fetchone()
                connection.row_factory = sqlite3.Row
                job = db.visible_sync_job(connection)
                last = connection.execute("SELECT value FROM runtime_settings WHERE key='last_sync_success'").fetchone()
                oversized = connection.execute("SELECT value FROM runtime_settings WHERE key='oversized_mail_count'").fetchone()
                retry_table = connection.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='mail_fetch_retries'"
                ).fetchone()
                deferred = connection.execute(
                    "SELECT COUNT(*),MIN(CASE WHEN size<=? THEN due_at END),"
                    "SUM(CASE WHEN size>? THEN 1 ELSE 0 END) FROM mail_fetch_retries",
                    (256 * 1024 * 1024, 256 * 1024 * 1024),
                ).fetchone() if retry_table else (0, None, 0)
                deferred_first = connection.execute(
                    "SELECT uid,error,size FROM mail_fetch_retries ORDER BY size>?,due_at,uid LIMIT 1",
                    (256 * 1024 * 1024,),
                ).fetchone() if retry_table else None
            live = pipeline.apply_sync_checkpoint(pipeline.get_live_fetch_state(path), job)
            # A persisted running record is a checkpoint, not proof of a live worker.
            saved_status = job['status'] if job else 'idle'
            status = 'running' if live['running'] else ('interrupted' if saved_status in ('running', 'pending') else saved_status)
            return {"inbox": int(row[0] or 0), "unread": int(row[1] or 0),
                    'oversized_mail_count': int(oversized[0] or 0) if oversized else 0,
                    'sync_deferred_count': int(deferred[0] or 0) - int(deferred[2] or 0),
                    'sync_oversized_count': int(deferred[2] or 0),
                    'sync_next_retry_at': deferred[1] if deferred else None,
                    'sync_deferred_detail': {'uid': deferred_first[0], 'error': deferred_first[1],
                                             'size': deferred_first[2]} if deferred_first else None,
                    'sync_status': status,
                    'sync_message': live['message'] if live['running'] or live.get('resumable') else job['message'] if job else '',
                    'sync_error': live['error'],
                    'sync_issue_kind': issue_kind(live['error']),
                    'sync_operation': live['operation'], 'sync_phase': live['phase'],
                    'sync_processed': live['processed'], 'sync_total': live['total'],
                    'sync_elapsed_seconds': live['elapsed_seconds'], 'sync_quiet_seconds': live['quiet_seconds'],
                    'sync_current_folder': live.get('current_folder', ''),
                    'sync_folder_progress': live.get('folder_progress', []),
                    'sync_folder_omitted': live.get('folder_omitted', 0),
                    'last_sync': last[0] if last else ''}
        except (OSError, sqlite3.Error):
            return {"inbox": 0, "unread": 0}
    profiles = _model_profiles()
    active_profile = profiles.get(config.LLM_PROVIDER, {})
    vision_status = active_profile.get('vision_status') if all((
        active_profile.get('base_url') == config.LLM_BASE_URL,
        active_profile.get('model') == config.LLM_MODEL,
        active_profile.get('multimodal_model') == config.MULTIMODAL_MODEL,
        active_profile.get('vision_service') == config.MULTIMODAL_SERVICE,
        active_profile.get('multimodal_enabled') == config.MULTIMODAL_ENABLED,
    )) else None
    public_profiles = {provider: {key: value for key, value in values.items()
                                  if key not in ('verification_status', 'verified_fingerprint', 'api_key')}
                       for provider, values in profiles.items()}
    for profile in public_profiles.values():
        if profile.get('vision_service'):
            profile['vision_service'] = vision_service.public(profile['vision_service'])
    return {
        "mail": {
            "logged_in": logged_in,
            "host": config.IMAP_HOST, "port": config.IMAP_PORT,
            "user": config.IMAP_USER, "password_masked": "••••••••" if config.IMAP_PASSWORD else "",
            "ssl": config.IMAP_SSL, "verify_ssl": config.IMAP_VERIFY_SSL,
            "inbox_folder": config.INBOX_FOLDER,
        },
        "model": {
            "saved_providers": list(profiles), "profiles": public_profiles,
            "provider": config.LLM_PROVIDER, "presets": PRESETS,
            "extra_params": config.LLM_EXTRA_PARAMS, "multimodal_enabled": config.MULTIMODAL_ENABLED,
            "base_url": config.LLM_BASE_URL, "model": config.LLM_MODEL,
            "multimodal_model": config.MULTIMODAL_MODEL,
            "vision_service": vision_service.public(config.MULTIMODAL_SERVICE),
            "vision_status": vision_status,
            "document_input_mode": getattr(config, "DOCUMENT_INPUT_MODE", "auto"),
            "api_key_masked": _mask(config.LLM_API_KEY),
            "verify_ssl": config.LLM_VERIFY_SSL,
            "available": llm_client.available(),
            "verified": _current_model_verified(profiles),
        },
        "smtp": {
            "configured": smtp_client.configured(),
            "verified": current_smtp_verified(),
            "host": config.SMTP_HOST, "port": config.SMTP_PORT,
            "user": config.SMTP_USER, "password_masked": "••••••••" if config.SMTP_PASSWORD else "",
            "ssl": config.SMTP_SSL, "starttls": config.SMTP_STARTTLS,
            "verify_ssl": config.SMTP_VERIFY_SSL,
        },
        "accounts": [
            {"id": account_id, "user": item.get("user", ""), **_connection_settings(item),
             "credential_available": (available := bool(account_password(account_id))),
             "active": logged_in and available and account_id == registry.get("last_account"),
             "credential_authorization_required": credential_store.authorization_required(
                 'oauth:' + account_id if item.get('auth_type') == 'oauth2' else account_id),
             "credential_migrated": credential_store.is_migrated(
                 'oauth:' + account_id if item.get('auth_type') == 'oauth2' else account_id),
             "credential_storage": item.get("credential_storage", "vault"),
             "auth_type": item.get('auth_type', 'password'),
             "auto_sync_paused": bool(item.get("auto_sync_paused", False)), **local_counts(item)}
            for account_id, item in registry.get("accounts", {}).items()
            if item.get("visible", True)
        ],
        "storage": {"account_isolated": True, "credential_vault": credential_store.available()},
    }


def current_smtp_verified() -> bool:
    registry = _load_registry()
    # The UI preference may point at a different mailbox than this request.
    account_id = getattr(config, 'ACCOUNT_ID', '') or _account_key(config.IMAP_HOST, config.IMAP_USER)
    account = registry.get('accounts', {}).get(account_id, {})
    # Existing accounts predate this marker and retain their previous behavior.
    return bool(account.get('smtp_verified', True))


def login_config():
    """A failed view refresh must not turn a committed login into a rejection."""
    try:
        return public_config()
    except Exception as exc:
        log.warning("登录后刷新配置失败 (%s)", type(exc).__name__)
        return None


def _check_unified_list_schema(connection, columns):
    # An incomplete account may fall entirely before this page. Check the
    # columns used for tags and identities before it can consume any offsets.
    connection.execute(f"SELECT {columns},raw_path FROM emails LIMIT 0")
    connection.execute("SELECT email,name,source,hidden FROM contacts LIMIT 0")
    tables = {row[0] for row in connection.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('mail_tags','mail_identity_cache')")}
    if 'mail_tags' in tables:
        connection.execute("SELECT et.email_id,t.id,t.name,t.color FROM email_tags et "
                           "JOIN mail_tags t ON t.id=et.tag_id LIMIT 0")
    if 'mail_identity_cache' in tables:
        connection.execute("SELECT email_id,sender_name,recipient_names FROM mail_identity_cache LIMIT 0")
        connection.execute("SELECT value FROM mail_identity_revision WHERE id=1 LIMIT 0")
    else:
        connection.execute("SELECT value FROM mailbox_sequence WHERE id=1 LIMIT 0")


def _unified_list_rows(connection, columns, ids):
    account_rows = []
    for start in range(0, len(ids), 900):
        chunk = ids[start:start + 900]
        placeholders = ','.join('?' for _ in chunk)
        account_rows.extend(connection.execute(
            f"SELECT {columns} FROM emails WHERE id IN ({placeholders})", chunk))
    decoded_rows = db._decode_rows(account_rows, connection=connection)
    contact_names = db.contact_display_names(
        [value for message in decoded_rows
         for value in (message.get("from_addr"), message.get("to_addr")) if value],
        connection=connection, allow_raw=False,
    )
    return decoded_rows, contact_names


def list_unified_inbox(days: int = 9999, limit: int = 1000, offset: int = 0, q: str = '') -> list[dict]:
    """只读聚合所有可见账号的本地收件箱，不改变当前发信账号。"""
    from .search_query import interpret_query
    from .mail_time import MAIL_DATE, local_timestamp
    sort_at = local_timestamp(MAIL_DATE)
    parsed = interpret_query(q)
    criteria = parsed['criteria'] if parsed['structured'] else None
    terms = parsed['criteria']['terms']
    registry = _load_registry()
    bounded_days = max(1, min(int(days or 9999), 9999))
    bounded_limit = max(1, min(int(limit or 1000), 3000))
    offset = max(0, int(offset))
    from .mail_search import predicate, match_preview
    # Merge only sort keys. Decoding every preceding page (including body
    # previews, tags and contacts) in every account made deep searches quadratic.
    # Keep the key and row reads in the same per-account SQLite snapshot.
    candidates = []
    accounts = {}
    messages = {}
    columns = db.EMAIL_LIST_COLUMNS + (',body_text' if q.strip() else '')
    with ExitStack() as stack:
        for account_id, item in registry.get("accounts", {}).items():
            path = item.get("db_path") or ""
            if not item.get("visible", True) or not path or not os.path.isfile(path):
                continue
            try:
                connection = stack.enter_context(_sqlite_connection(path))
                connection.row_factory = sqlite3.Row
                connection.execute("BEGIN")
                _check_unified_list_schema(connection, columns)
                if criteria:
                    from .productivity import search_conditions
                    condition, search_args, _, _ = search_conditions(criteria, connection=connection)
                    if criteria.get('mailbox', 'all') not in {'all','inbox'}:
                        condition += ' AND 0=1'
                else:
                    condition, search_args = predicate(connection, terms)
                time_condition = f" AND {sort_at} >= datetime('now','localtime', ?)" if bounded_days < 9999 else ''
                time_args = [f'-{bounded_days} days'] if time_condition else []
                keys = connection.execute(
                    f"SELECT id, {sort_at} AS _sort_at FROM emails WHERE remote_missing=0 AND status='inbox' "
                    + time_condition + ' '
                    f"AND {condition} ORDER BY _sort_at DESC,id DESC LIMIT ?",
                    [*time_args, *search_args, bounded_limit + offset],
                ).fetchall()
            except (OSError, sqlite3.Error):
                continue
            accounts[account_id] = (connection, item.get("user", ""))
            candidates.extend((key['_sort_at'] or '', key['id'], account_id) for key in keys)
        candidates.sort(reverse=True)
        while True:
            page = candidates[offset:offset + bounded_limit]
            by_account = {}
            for _, message_id, account_id in page:
                if (account_id, message_id) not in messages:
                    by_account.setdefault(account_id, []).append(message_id)
            failed = set()
            for account_id, ids in by_account.items():
                connection, user = accounts[account_id]
                try:
                    decoded_rows, contact_names = _unified_list_rows(connection, columns, ids)
                except (OSError, sqlite3.Error):
                    failed.add(account_id)
                    continue
                for message in decoded_rows:
                    message["_account_id"] = account_id
                    message["_account_user"] = user
                    address = str(message.get("from_addr") or "").strip().casefold()
                    match = contact_names.get(address)
                    message["_contact_names"] = {address: match} if match else {}
                    messages[(account_id, message['id'])] = message
            if not failed:
                break
            # A short page means end-of-results to the caller. Recompute the
            # slice without failed accounts, reusing healthy rows already read.
            candidates = [key for key in candidates if key[2] not in failed]
    rows = [messages[(account, mid)] for _, mid, account in page]
    if q.strip():
        for message in rows:
            message['search_match'] = match_preview(message, terms) or (
                {'field':'from_name','text':message.get('from_name') or message.get('from_addr') or ''}
                if criteria and criteria.get('sender') else None)
            message.pop('body_text', None)
    return rows


def test_mail_connection(values: dict) -> dict:
    verify = bool(values.get("verify_ssl", True))
    if verify:
        ctx = ssl.create_default_context(cafile=certifi.where())
    else:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
    client = IMAPClient(values["host"], port=int(values["port"]), ssl=bool(values.get("ssl", True)),
                        ssl_context=ctx, timeout=15)
    try:
        from .oauth_mail import imap_login
        imap_login(client, values['user'], values['password'], values=values)
        folders = client.list_folders()
        return {"ok": True, "folders": len(folders)}
    finally:
        try:
            client.logout()
        except Exception:
            pass


@contextmanager
def _rollback_file(path):
    """Prepare a same-volume rollback before mutating a configuration file."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        try:
            yield
        except BaseException:
            path.unlink(missing_ok=True)
            raise
        return
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        backup = Path(tmp.name)
    try:
        shutil.copyfile(path, backup)
        try:
            yield
        except BaseException:
            os.replace(backup, path)
            raise
    finally:
        try:
            backup.unlink(missing_ok=True)
        except OSError as exc:
            log.warning("清理旧配置副本失败 (%s)", type(exc).__name__)


def _mail_config(account, password):
    values = _connection_settings(account)
    return {
        "IMAP_HOST": values["host"], "IMAP_PORT": values["port"],
        "IMAP_USER": account["user"], "IMAP_PASSWORD": password,
        "IMAP_SSL": values["ssl"], "IMAP_VERIFY_SSL": values["verify_ssl"],
        "SMTP_HOST": values["smtp_host"], "SMTP_PORT": values["smtp_port"],
        "SMTP_SSL": values["smtp_ssl"], "SMTP_STARTTLS": values["smtp_starttls"],
        "SMTP_VERIFY_SSL": values["smtp_verify_ssl"], "SMTP_USE_IMAP_CREDENTIALS": True,
        "SMTP_USER": "", "SMTP_PASSWORD": "", "SMTP_SENT_IMAP_HOST": values["host"],
    }


def _prepare_account(account_id, account, password, *, new_account=None):
    # All migrations, recovery and reads run against an isolated candidate.
    # No global IMAP, SMTP, DB or raw directory changes until commit succeeds.
    from . import account_context
    with account_context.use(dict(_mail_config(account, password), ACCOUNT_ID=account_id,
                                  DB_PATH=account["db_path"], RAW_DIR=account["raw_dir"])):
        _activate_storage(account)
        if new_account is None:
            return
        from . import mail_bootstrap
        with db.conn() as connection:
            has_local_mail = connection.execute("SELECT 1 FROM emails LIMIT 1").fetchone() is not None
        return mail_bootstrap.needed(new_account, has_local_mail)


def _publish_account(registry, account_id, password, *, active=True, replace=False,
                     allow_session_fallback=True, save_oauth=None, legacy=False):
    """Commit files before replacing a secret, then publish the runtime values."""
    account = registry["accounts"][account_id]
    if active:
        settings = {"IMAP_PASSWORD": password} if legacy else _mail_config(account, password)
        paths = {"DB_PATH": account["db_path"], "RAW_DIR": account["raw_dir"]}
    stored = True
    with ExitStack() as changes:
        if active:
            changes.enter_context(_rollback_file(ENV_PATH))
            _persist({**settings, "IMAP_PASSWORD": ""})
        if replace:
            account["credential_storage"] = "vault"
        changes.enter_context(_rollback_file(REGISTRY_PATH))
        _save_registry(registry)
        if replace:
            if save_oauth:
                save_oauth(account_id)
            else:
                with credential_store.replacing(account_id):
                    stored = credential_store.save(account_id, password)
                    if not stored:
                        if not allow_session_fallback:
                            raise MailConnectionError("vault", RuntimeError("vault unavailable"))
                        account["credential_storage"] = "session"
                        _save_registry(registry)
            if stored:
                _session_credentials.pop(account_id, None)
            else:
                _session_credentials[account_id] = password
    if active:
        vars(config).update(settings, **paths)
    return stored


def _verify_mailbox(values, *, require_smtp, check_active=None):
    try:
        test_result = test_mail_connection(values)
    except Exception as exc:
        raise MailConnectionError("imap", exc) from exc
    if check_active:
        check_active()
    try:
        smtp_result = smtp_client.test_connection(values)
    except Exception as exc:
        if require_smtp:
            raise MailConnectionError("smtp", exc) from exc
        smtp_result = {"ok": False}
    return test_result, smtp_result


def _update_servers(account, values, smtp_result):
    account.update({
        "port": int(values["port"]),
        "ssl": bool(values.get("ssl", True)), "verify_ssl": bool(values.get("verify_ssl", True)),
        "smtp_host": str(values.get("smtp_host") or "").strip(),
        "smtp_port": int(values.get("smtp_port") or 465),
        "smtp_ssl": bool(values.get("smtp_ssl", True)),
        "smtp_starttls": bool(values.get("smtp_starttls", False)),
        "smtp_verify_ssl": bool(values.get("smtp_verify_ssl", values.get("verify_ssl", True))),
        "smtp_verified": bool(smtp_result.get("ok")),
    })


def _account_audit(action, reason):
    try:
        db.add_audit_log(None, action, actor="user", reason=reason)
    except Exception as exc:
        # The vault has already committed. Do not ask for credentials again.
        log.warning("邮箱操作日志写入失败 (%s)", type(exc).__name__)


def login_mail(values: dict, *, save_oauth=None, check_active=None):
    test_result, smtp_result = _verify_mailbox(values, require_smtp=False, check_active=check_active)
    if check_active:
        check_active()
    smtp_warning = "" if smtp_result.get("ok") else (
        "收件邮箱已连接，但发件服务验证失败。你可以先阅读邮件，稍后在“邮箱账号”中修复发件设置。")
    host, user = values["host"].strip(), values["user"].strip()
    account_id = _account_key(host, user)
    try:
        registry = _load_registry(strict=True)
        is_new_account = account_id not in registry["accounts"]
        if is_new_account:
            root = os.path.join(ACCOUNTS_DIR, account_id)
            registry["accounts"][account_id] = {
                "db_path": os.path.join(root, "mailai.db"),
                "raw_dir": os.path.join(root, "raw"),
            }
        account = registry["accounts"][account_id]
        account.update(user=user, host=host, visible=True,
                       auth_type="oauth2" if save_oauth else "password")
        _update_servers(account, values, smtp_result)
        registry["last_account"] = account_id
        needed = _prepare_account(account_id, account, values["password"], new_account=is_new_account)
        if check_active:
            check_active()
        stored = _publish_account(registry, account_id, values["password"], replace=True,
                                  allow_session_fallback=values.get("allow_session_fallback", True),
                                  save_oauth=save_oauth)
    except MailConnectionError:
        raise
    except Exception as exc:
        raise MailConnectionError("storage", exc) from exc
    _account_audit("mail_account_login", f"登录邮箱 {user}")
    return {**test_result, "smtp": smtp_result, "smtp_warning": smtp_warning,
            "account_id": account_id, "new_account": is_new_account,
            "credential_warning": "" if stored else SESSION_CREDENTIAL_NOTICE,
            "auto_sync_paused": bool(account.get("auto_sync_paused", False)),
            "initialization_needed": needed}


def update_mail_account(account_id: str, values: dict) -> dict:
    """更新已保存账号的连接信息，不改变当前正在使用的邮箱。"""
    registry = _load_registry(strict=True)
    account = registry.get("accounts", {}).get(account_id)
    if not account:
        raise KeyError("账号不存在")
    host, user = values["host"].strip(), values["user"].strip()
    if _account_key(host, user) != account_id:
        raise ValueError("邮箱账号和 IMAP 服务器不可修改；如需更换，请新增邮箱")
    test_result, smtp_result = _verify_mailbox(values, require_smtp=True)
    active = _account_key(config.IMAP_HOST, config.IMAP_USER) == account_id
    account["auth_type"] = "password"
    _update_servers(account, values, smtp_result)
    try:
        stored = _publish_account(registry, account_id, values["password"], replace=True, active=active,
                                  allow_session_fallback=values.get("allow_session_fallback", True))
    except MailConnectionError:
        raise
    except Exception as exc:
        raise MailConnectionError("storage", exc) from exc
    return {"ok": True, "account_id": account_id, "user": user,
            "imap": test_result, "smtp": smtp_result, "active_unchanged": active,
            "credential_warning": "" if stored else SESSION_CREDENTIAL_NOTICE}


def switch_mail_account(account_id: str) -> dict:
    """使用系统凭据库中的授权码即时切换；网络校验交给随后的后台同步。"""
    first = not (config.IMAP_USER and config.IMAP_PASSWORD)
    registry = _load_registry(strict=True)
    account = registry.get("accounts", {}).get(account_id)
    if not account or not account.get("visible", True):
        raise KeyError("账号不存在")
    password = account_password(account_id)
    if not password:
        key='oauth:' + account_id if account.get('auth_type') == 'oauth2' else account_id
        if credential_store.authorization_required(key):
            raise RuntimeError('凭据仍待解锁或安全迁移，请再次点击解锁；现有数据保留')
        raise RuntimeError("该账号的授权码不在系统凭据库中，请重新登录")
    registry["last_account"] = account_id
    try:
        needed = _prepare_account(account_id, account, password, new_account=False if first else None)
        _publish_account(registry, account_id, password)
    except Exception as exc:
        raise MailConnectionError("storage", exc) from exc
    _account_audit("mail_account_switch", f"切换邮箱 {config.IMAP_USER}")
    result = {"ok": True, "account_id": account_id, "user": config.IMAP_USER}
    if first:
        result.update(new_account=False, initialization_needed=needed,
                      auto_sync_paused=bool(account.get("auto_sync_paused", False)))
    return result


def remember_mail_account(account_id: str) -> dict:
    """Persist UI account preference without changing in-flight account context."""
    registry = _load_registry()
    account = registry.get('accounts', {}).get(account_id)
    if not account or not account.get('visible', True):
        raise KeyError('账号不存在')
    if not account_password(account_id):
        key='oauth:' + account_id if account.get('auth_type') == 'oauth2' else account_id
        if credential_store.authorization_required(key):
            raise RuntimeError('凭据仍待解锁或安全迁移，请再次点击解锁；现有数据保留')
        raise RuntimeError('该邮箱需要重新登录')
    registry['last_account'] = account_id
    _save_registry(registry)
    return {'ok': True, 'account_id': account_id, 'user': account.get('user', '')}


def _remove_account_storage(account_id: str, account: dict):
    """删除一个账号的数据文件，并拒绝注册表中伪造的越界路径。"""
    account_root = os.path.realpath(os.path.join(ACCOUNTS_DIR, account_id))
    legacy_db = os.path.realpath(LEGACY_DB_PATH)
    legacy_raw = os.path.realpath(LEGACY_RAW_DIR)
    db_path = os.path.realpath(account.get("db_path") or "")
    raw_dir = os.path.realpath(account.get("raw_dir") or "")

    def inside_account_root(path: str) -> bool:
        try:
            return os.path.commonpath([path, account_root]) == account_root
        except ValueError:
            return False

    if not db_path or (db_path != legacy_db and not inside_account_root(db_path)):
        raise ValueError("账号数据库路径不安全，已停止清空")
    if not raw_dir or (raw_dir != legacy_raw and not inside_account_root(raw_dir)):
        raise ValueError("账号邮件目录路径不安全，已停止清空")

    # Clear inputs before deleting the database/registry that makes them reachable.
    # Active upload/import workers hold the account lease; direct callers also
    # receive an explicit failure from each sidecar manager instead of success.
    from . import share_tasks, mail_import
    share_tasks.discard_account(db_path)
    mail_import.discard_account(db_path)
    for path in (db_path, db_path + "-wal", db_path + "-shm"):
        if os.path.lexists(path):
            os.remove(path)
    if os.path.islink(raw_dir):
        os.remove(raw_dir)
    elif os.path.isdir(raw_dir):
        shutil.rmtree(raw_dir)
    elif os.path.lexists(raw_dir):
        os.remove(raw_dir)

    # 新版账号目录清空后不留下空壳；旧版 data/raw 的父目录不能删除。
    if inside_account_root(db_path) and os.path.isdir(account_root) and not os.listdir(account_root):
        os.rmdir(account_root)


def logout_mail(clear_history: bool = False, account_id: str = "") -> dict:
    """退出当前邮箱并撤销本机授权码，可选清空该账号的隔离存储。"""
    registry = _load_registry()
    active_id = _account_key(config.IMAP_HOST, config.IMAP_USER) if config.IMAP_USER else ""
    target_id = account_id or active_id
    account = registry.get("accounts", {}).get(target_id)
    if not account:
        raise KeyError("账号不存在或已经退出")
    old_user = account.get("user", "")
    is_active = bool(active_id and target_id == active_id)

    # 只有当前激活的账号数据库适合写退出审计；已退出的保留记录可能并非当前存储。
    if is_active:
        db.add_audit_log(None, action="mail_account_logout", actor="user",
                         reason=f"退出邮箱 {old_user}", meta={"clear_history": bool(clear_history)})

    if clear_history:
        from . import companion_growth
        companion_growth.snapshot()  # Preserve legacy growth before deleting a mailbox.
        _remove_account_storage(target_id, account)
        registry["accounts"].pop(target_id, None)
    else:
        # 保留内部存储映射，重新登录同一邮箱时自动找回历史；不再显示为可切换账号。
        account["visible"] = False
    if registry.get("last_account") == target_id:
        registry["last_account"] = ""
    _save_registry(registry)
    _session_credentials.pop(target_id, None)
    credential_store.delete(target_id)
    if account.get('auth_type') == 'oauth2':
        from .oauth_mail import forget
        forget(target_id)

    if is_active:
        config.IMAP_USER = ""
        config.IMAP_PASSWORD = ""
        _persist({"IMAP_USER": "", "IMAP_PASSWORD": ""})
    return {"ok": True, "user": old_user, "history_cleared": bool(clear_history)}


def _model_profiles():
    try:
        profiles = json.loads(Path(config.DATA_DIR, 'model_profiles.json').read_text(encoding='utf-8'))
        for profile in profiles.values():
            profile['multimodal_model'] = stored_vision_model(
                profile.get('base_url', ''), profile.get('model', ''),
                profile.get('multimodal_model'), profile.get('vision_service'))
        return profiles
    except (OSError, ValueError):
        return {}


def _model_fingerprint(resolved: dict) -> str:
    fields = {key: resolved.get(key) for key in (
        'provider', 'base_url', 'model', 'api_key', 'verify_ssl', 'extra_params')}
    if resolved.get('vision_service'):
        fields.update(vision_service=resolved.get('vision_service'), visual=resolved.get('multimodal_model'),
                      enabled=resolved.get('multimodal_enabled'))
    if resolved.get('document_input_mode', 'auto') != 'auto':
        fields['document_input_mode'] = resolved['document_input_mode']
        if resolved['document_input_mode'] == 'native_pdf':
            fields['document_model'] = resolved.get('multimodal_model')
    payload = json.dumps(fields, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    return hashlib.sha256(payload.encode('utf-8')).hexdigest()


def _current_model_verified(profiles=None) -> bool:
    if not llm_client.available():
        return False
    try:
        resolved = _model_values({})
    except ValueError:
        return False
    profile = (profiles if profiles is not None else _model_profiles()).get(resolved['provider'], {})
    fingerprint = _model_fingerprint(resolved)
    status = profile.get('verification_status')
    if status == 'unverified':
        return False
    if status == 'verified' or profile.get('verified_fingerprint'):
        return profile.get('verified_fingerprint') == fingerprint
    # Compatibility: configurations created before verification tracking have no
    # marker at all. They were already in use, so upgrading/reinstalling must not
    # send those users through first-use setup again. New saves always add a marker.
    return True


def _remember_model(resolved, *, vision_status=None):
    profiles = _model_profiles()
    provider = resolved['provider']
    service = resolved.get('vision_service')
    if service and not credential_store.save(vision_service.vault_id(provider, service), service['api_key']):
        raise ValueError('系统凭据库无法保存视觉服务密钥，请检查系统凭据库后重试')
    if not credential_store.save('model-profile:' + provider, resolved['api_key']):
        raise ValueError('系统凭据库无法保存模型密钥，请检查系统凭据库后重试')
    fingerprint = _model_fingerprint(resolved)
    previous = profiles.get(provider, {})
    profile = {key: value for key, value in resolved.items() if key != 'api_key'}
    profile['vision_service'] = vision_service.public(service)
    if vision_status:
        profile['vision_status'] = vision_status
    previous_is_legacy = bool(previous) and not {
        'verification_status', 'verified_fingerprint'
    }.intersection(previous)
    current_is_legacy = not previous and provider == config.LLM_PROVIDER
    if current_is_legacy:
        try:
            current_is_legacy = _model_fingerprint(_model_values({})) == fingerprint
        except ValueError:
            current_is_legacy = False
    if (fingerprint in _verified_model_fingerprints
            or previous.get('verified_fingerprint') == fingerprint
            or (not service and (previous_is_legacy or current_is_legacy))):
        profile['verification_status'] = 'verified'
        profile['verified_fingerprint'] = fingerprint
    else:
        profile['verification_status'] = 'unverified'
    profiles[provider] = profile
    os.makedirs(config.DATA_DIR, exist_ok=True)
    fd, temporary = tempfile.mkstemp(dir=config.DATA_DIR, prefix='.model-profiles-')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(profiles, stream, ensure_ascii=False)
        os.replace(temporary, Path(config.DATA_DIR, 'model_profiles.json'))
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def _model_values(values):
    base_url = values.get("base_url", config.LLM_BASE_URL).strip()
    model = values.get("model", config.LLM_MODEL).strip()
    endpoint = completion_url(base_url)
    if not model:
        raise ValueError("请填写模型名称")
    provider = values.get("provider", config.LLM_PROVIDER)
    if provider not in {p['id'] for p in PRESETS}:
        raise ValueError("请选择支持的服务商或自定义兼容服务")
    changed = endpoint != completion_url(config.LLM_BASE_URL) or provider != config.LLM_PROVIDER
    api_key = (values.get("api_key") or "").strip()
    if not api_key and provider in KEYLESS_PROVIDERS:
        # Ollama 等本地服务不校验密钥，用占位值复用现有保存/验证链路
        api_key = KEYLESS_PLACEHOLDER
    if not api_key:
        if changed:
            saved = _model_profiles().get(provider, {})
            if saved and completion_url(saved['base_url']) == endpoint:
                api_key = credential_store.load('model-profile:' + provider)
            if not api_key:
                raise ValueError("切换服务商或 API 地址后，请重新填写对应的 API Key")
        else:
            api_key = config.LLM_API_KEY
    if not api_key:
        raise ValueError("请填写 API Key")
    extra = values.get("extra_params")
    if extra is None:
        extra = {} if changed else config.LLM_EXTRA_PARAMS
    document_mode = values.get('document_input_mode', getattr(config, 'DOCUMENT_INPUT_MODE', 'auto') if not changed else 'auto')
    if document_mode not in ('auto','text','native_pdf'):
        raise ValueError('请选择支持的文档读取方式')
    service = values.get('vision_service', config.MULTIMODAL_SERVICE if not values else None)
    visual_model = (values.get('multimodal_model', config.MULTIMODAL_MODEL if not values else '') or '').strip()
    if service is not None and not visual_model:
        raise ValueError('请填写独立视觉服务的模型名称')
    visual = vision_service.resolve(provider, service, _model_profiles() if service and service.get('use_saved') else None)
    return dict(base_url=base_url, model=model, api_key=api_key, provider=provider, document_input_mode=document_mode,
                extra_params=validate_extra(extra), verify_ssl=bool(values.get("verify_ssl", config.LLM_VERIFY_SSL)),
                multimodal_enabled=bool(values.get("multimodal_enabled", True if values else config.MULTIMODAL_ENABLED)),
                multimodal_model=visual_model or model, vision_service=visual)


def save_model(values: dict):
    switching = set(values) == {'provider'}
    if switching:
        saved = _model_profiles().get(values['provider'])
        if not saved:
            raise ValueError('此服务商尚未保存配置')
        values = dict(saved)
    resolved = _model_values(values)
    # Preserve the previously active configuration before replacing it.
    if config.LLM_API_KEY and config.LLM_PROVIDER != resolved['provider']:
        current = _model_profiles().get(config.LLM_PROVIDER, {})
        _remember_model(_model_values({}), vision_status=current.get('vision_status'))
    # Only a check of this exact draft can affect the saved image capability.
    status = values.get('vision_status') if switching else None
    if not switching and resolved['multimodal_enabled']:
        status = _vision_checks.get((_model_fingerprint(resolved), resolved['multimodal_model']))
        if status == 'text_only':
            resolved['multimodal_enabled'] = False
    _remember_model(resolved, vision_status=status)
    service = vision_service.public(resolved['vision_service'])
    updates = {"LLM_BASE_URL": resolved['base_url'], "LLM_MODEL": resolved['model'],
               "MULTIMODAL_SERVICE": json.dumps(service, ensure_ascii=False),
               "LLM_PROVIDER": resolved['provider'], "LLM_API_KEY": resolved['api_key'],
               "LLM_VERIFY_SSL": resolved['verify_ssl'], "MULTIMODAL_MODEL": resolved['multimodal_model'],
               "MULTIMODAL_ENABLED": resolved['multimodal_enabled'],
               "DOCUMENT_INPUT_MODE": resolved['document_input_mode'],
               "LLM_EXTRA_PARAMS": json.dumps(resolved['extra_params'], ensure_ascii=False)}
    _persist(updates)
    updates.update(LLM_EXTRA_PARAMS=resolved['extra_params'], MULTIMODAL_SERVICE=service)
    for key, value in updates.items():
        setattr(config, key, value)
    db.add_audit_log(None, action="model_config_change", actor="user",
                     reason=f"更新模型连接：{config.LLM_MODEL}",
                     meta={"base_url": config.LLM_BASE_URL, "model": config.LLM_MODEL})


def test_model(values: dict | None = None) -> dict:
    """Test text and, when requested, vision input without persisting the draft."""
    try:
        resolved = _model_values(values or {})
        fingerprint = _model_fingerprint(resolved)
        independent = resolved.pop('vision_service')
        document_mode = resolved.pop('document_input_mode')
        multimodal_enabled = resolved.pop('multimodal_enabled')
        multimodal_model = resolved.pop('multimodal_model')
        result = llm_client.chat_completion(
            [{"role": "user", "content": "只回复 OK"}], temperature=0, max_tokens=1024, timeout=30,
            raise_errors=True, **resolved)
        choices = result.get('choices') if isinstance(result, dict) else None
        choice = choices[0] if isinstance(choices, list) and choices and isinstance(choices[0], dict) else {}
        message = choice.get('message')
        content = message.get('content') if isinstance(message, dict) else None
        if not isinstance(content, str) or not content.strip() or choice.get('finish_reason') == 'length':
            return {"ok": False, "message": "接口未返回完整文本，请检查模型名称、参数或推理长度限制"}
        visual = independent if independent is not None else resolved
        if document_mode == 'native_pdf':
            from .assistant_documents import test_native_pdf
            test_native_pdf(vision_service.validate(visual, multimodal_model), multimodal_model)
        if not multimodal_enabled:
            _verified_model_fingerprints.add(fingerprint)
            return {"ok": True, "message": "文本连接成功：" + content[:80],
                    "multimodal": {"checked": False, "supported": False}}

        shared = independent is None and multimodal_model == resolved['model']
        check = (fingerprint, multimodal_model)
        try:
            if not vision_service.probe(visual, multimodal_model):
                raise ValueError("模型未读对测试图片中的数字，请重试或单独配置视觉模型。")
        except (ValueError, RuntimeError) as visual_exc:
            # An unavailable image input must not block a working text-only endpoint.
            # An explicitly chosen alternative, however, needs to pass before activation.
            if shared:
                _verified_model_fingerprints.add(fingerprint)
                _vision_checks[check] = 'text_only'
            else:
                _vision_checks.pop(check, None)
            detail = (str(visual_exc) if isinstance(visual_exc, ValueError)
                      else "请检查视觉服务地址、密钥与模型是否支持图片输入。")
            return {"ok": True, "message": "文本连接成功，但图片识别不可用：" + detail,
                    "multimodal": {"checked": True, "supported": False, "text_only": shared,
                                   "model": multimodal_model, "message": detail}}
        _vision_checks[check] = 'supported'
        _verified_model_fingerprints.add(fingerprint)
        return {"ok": True, "message": "文本与图片识别连接均成功：" + content[:80],
                "multimodal": {"checked": True, "supported": True, "model": multimodal_model}}
    except (ValueError, RuntimeError) as exc:
        return {"ok": False, "message": str(exc)}


def diagnostics(lang: str = "zh", progress=None) -> dict:
    """Run real local and remote probes without returning credentials or mail content."""
    # 诊断名称与说明是后端固有文案；前端按当前界面语言传 lang，英文界面不落中文。
    en = lang == "en"
    def t(zh: str, en_text: str) -> str:
        return en_text if en else zh

    checks = []
    names = {
        'db':t('本地数据库','Local database'), 'isolation':t('账号隔离','Account isolation'),
        'disk':t('本机可用空间','Free disk space'), 'backup':t('自动备份','Automatic backup'),
        'vault':t('系统凭据库','System credential vault'), 'imap':t('邮箱收信','Mailbox receiving'),
        'smtp':t('SMTP 发信','SMTP sending'), 'model':t('AI 模型','AI model'),
        'init':t('历史邮件初始化','Initial mail import'),
    }
    timings = {}
    def emit(event):
        if progress:
            progress(event)
    emit({'type':'plan', 'checks':[{'id':key,'name':name,'probe':'live' if key in ('imap','smtp','model') else 'local','status':'queued','detail':t('等待检查','Waiting')} for key,name in names.items()]})
    def begin(key):
        timings[key] = time.monotonic()
        emit({'type':'check','check':{'id':key,'name':names.get(key,key),'probe':'live' if key in ('imap','smtp','model') else 'local','status':'running','detail':t('正在检查…','Checking…')}})
    def report(item):
        item['duration_ms'] = round((time.monotonic() - timings.get(item['id'],time.monotonic())) * 1000)
        emit({'type':'check','check':dict(item)})
    def add(name: str, status: str, detail: str, *, probe: str = 'local', issue: str = '', check_id: str = '', emit_result=True):
        item = {'id':check_id,'name':name,'status':status,'ok':status=='pass','detail':detail,'probe':probe,'issue':issue}
        checks.append(item)
        if emit_result:
            report(item)

    begin('db')
    try:
        with _sqlite_connection(config.DB_PATH) as connection:
            integrity = connection.execute("PRAGMA quick_check").fetchone()[0]
        add(t("本地数据库", "Local database"), "pass" if integrity == "ok" else "fail",
            t("结构与索引校验通过", "Structure and index check passed") if integrity == "ok"
            else t("数据库校验异常", "Database integrity check failed"), check_id="db")
    except (OSError, sqlite3.Error):
        add(t("本地数据库", "Local database"), "fail", t("数据库无法打开或校验", "Database cannot be opened or verified"), check_id="db")

    begin('isolation')
    registry = _load_registry()
    visible_accounts = [item for item in registry.get("accounts", {}).values()
                        if item.get("visible", True)]
    db_paths = [os.path.realpath(item.get("db_path") or "") for item in visible_accounts]
    account_id = _account_key(config.IMAP_HOST, config.IMAP_USER) if config.IMAP_USER else ""
    account = registry.get("accounts", {}).get(account_id, {})
    isolated = bool(account and os.path.realpath(account.get("db_path") or "") == os.path.realpath(config.DB_PATH)
                    and len(db_paths) == len(set(db_paths)))
    add(t("账号隔离", "Account isolation"), "pass" if isolated else "fail",
        t("当前邮箱使用独立数据库", "This mailbox uses its own database") if isolated
        else t("账号数据库映射异常，请重新打开软件", "Account database mapping is broken; restart the app"),
        check_id="isolation")

    begin('disk')
    try:
        free_bytes = shutil.disk_usage(config.DATA_DIR).free
        free_gib = f'{free_bytes / (1024 ** 3):.1f} GiB'
        disk_status = 'fail' if free_bytes < 128 * 1024 ** 2 else 'warning' if free_bytes < 512 * 1024 ** 2 else 'pass'
        add(t('本机可用空间', 'Free disk space'), disk_status,
            t(f'剩余 {free_gib}；空间不足会影响收信和本地备份',
              f'{free_gib} available; low space can interrupt mail sync and backups'), check_id='disk')
    except OSError:
        add(t('本机可用空间', 'Free disk space'), 'warning',
            t('暂时无法检查磁盘空间', 'Unable to check free disk space'), check_id='disk')

    begin('backup')
    if account:
        from .automatic_backup import _automatic_files, INTERVAL_SECONDS, problem
        automatic = _automatic_files(account_id)
        recent = bool(automatic and time.time() - automatic[0].stat().st_mtime < INTERVAL_SECONDS + 24 * 3600)
        reason, _ = problem(account_id)
        if reason == 'space':
            detail = t('磁盘空间不足，释放空间后将自动重试', 'Not enough space. Free up disk space for the next retry.')
        elif reason == 'missing':
            detail = t('存在缺失的邮件原文，请检查本地文件或重新下载', 'Some originals are missing. Check local files or download them again.')
        elif reason:
            detail = t('上次自动备份未完成，请检查磁盘和邮件文件', 'The last backup failed. Check storage and mail files.')
        elif recent:
            detail = t('最近 8 天已有完整本地备份', 'A full local backup exists from the last 8 days')
        else:
            detail = t('尚无近期自动备份，软件运行时会定期尝试', 'No recent automatic backup. The app retries while running.')
        if automatic:
            detail += ' · ' + datetime.fromtimestamp(automatic[0].stat().st_mtime).strftime('%Y-%m-%d %H:%M')
        add(t('自动备份', 'Automatic backup'), 'pass' if recent and not reason else 'warning', detail, check_id='backup')

    else:
        add(names['backup'],'warning',t('尚未登录邮箱，未检查自动备份','No mailbox signed in; backup not checked'),check_id='backup')

    begin('vault')
    password = account_password(account_id) if account_id else ""
    in_vault = bool(password) and account.get("credential_storage") != "session"
    add(t("系统凭据库", "System credential vault"), "pass" if in_vault else "warning" if password else "fail",
        t("授权码已持久保存在系统凭据库", "Password is stored persistently in the system credential vault") if in_vault else
        t("授权码仅在本次运行中有效", "Password is only valid for this session") if password
        else t("没有可用授权码", "No password available"),
        issue="credential_session" if password and not in_vault else "credential_missing" if not password else "",
        check_id="vault")

    def friendly_failure(kind: str, exc: Exception) -> tuple[str, str]:
        message = str(exc).lower()
        if any(word in message for word in ("auth", "login", "credential", "password", "535", "401", "403")):
            return t(f"{kind}认证失败，请核对授权码或 API Key",
                     f"{kind} authentication failed; check the password or API key"), "authentication"
        if any(word in message for word in ("certificate", "ssl", "tls")):
            return t(f"{kind}证书校验失败", f"{kind} certificate verification failed"), "certificate"
        if isinstance(exc, TimeoutError) or any(word in message for word in ("timeout", "timed out")):
            return t(f"{kind}连接超时", f"{kind} connection timed out"), "timeout"
        if any(word in message for word in ("gaierror", "name or service not known", "nodename nor servname", "getaddrinfo")):
            return t(f"{kind}服务器地址无法解析", f"{kind} server address cannot be resolved"), "dns"
        if "refused" in message:
            return t(f"{kind}服务器拒绝连接", f"{kind} server refused the connection"), "refused"
        return t(f"{kind}连接失败，请检查地址、网络和服务状态",
                 f"{kind} connection failed; check the address, network and service"), "connection"

    probes = {}
    if config.IMAP_USER and password:
        mail_values = {"host": config.IMAP_HOST, "port": config.IMAP_PORT,
                       "user": config.IMAP_USER, "password": password,
                       "ssl": config.IMAP_SSL, "verify_ssl": config.IMAP_VERIFY_SSL}
        probes[t("邮箱收信", "Mailbox receiving")] = ("IMAP", lambda: test_mail_connection(mail_values))
    else:
        add(t("邮箱收信", "Mailbox receiving"), "fail", t("尚未登录或授权码不可用", "Not signed in or password unavailable"), probe="live", issue="credential_missing", check_id="imap")

    smtp_password = password if config.SMTP_USE_IMAP_CREDENTIALS else config.SMTP_PASSWORD
    smtp_user = config.IMAP_USER if config.SMTP_USE_IMAP_CREDENTIALS else config.SMTP_USER
    if config.SMTP_HOST and smtp_user and smtp_password:
        smtp_values = {"smtp_host": config.SMTP_HOST, "smtp_port": config.SMTP_PORT,
                       "smtp_user": smtp_user, "password": smtp_password,
                       "smtp_ssl": config.SMTP_SSL, "smtp_starttls": config.SMTP_STARTTLS,
                       "smtp_verify_ssl": config.SMTP_VERIFY_SSL}
        probes[t("SMTP 发信", "SMTP sending")] = ("SMTP", lambda: smtp_client.test_connection(smtp_values))
    else:
        add(t("SMTP 发信", "SMTP sending"), "fail", t("尚未配置完整的 SMTP 地址和凭据", "SMTP address and credentials are not fully configured"), probe="live", issue="configuration", check_id="smtp")

    if llm_client.available():
        probes[t("AI 模型", "AI model")] = (t("模型", "Model"), lambda: test_model({}))
    else:
        add(t("AI 模型", "AI model"), "fail", t("尚未配置 API Key", "No API key configured"), probe="live", issue="configuration", check_id="model")

    live_ids = {t('邮箱收信','Mailbox receiving'):'imap',t('SMTP 发信','SMTP sending'):'smtp',t('AI 模型','AI model'):'model'}
    live_results = {}
    started = time.monotonic()
    with ThreadPoolExecutor(max_workers=3, thread_name_prefix="diagnostic") as executor:
        from contextvars import copy_context
        futures = {}
        for name, (kind, callback) in probes.items():
            begin(live_ids[name])
            futures[executor.submit(copy_context().run, callback)] = (name, kind)
        for future in as_completed(futures):
            name, kind = futures[future]
            try:
                result = future.result()
                if name == t("邮箱收信", "Mailbox receiving"):
                    live_results[name] = ("pass", t(f"实测登录成功，可读取 {result.get('folders', 0)} 个文件夹",
                                                    f"Signed in successfully; {result.get('folders', 0)} folders readable"), "")
                elif name == t("SMTP 发信", "SMTP sending"):
                    live_results[name] = ("pass", t("实测认证成功（未发送邮件）", "Authentication succeeded (no mail sent)"), "")
                elif result.get("ok"):
                    live_results[name] = ("pass", t(f"实测请求成功 · {config.LLM_MODEL}",
                                                    f"Live request succeeded · {config.LLM_MODEL}"), "")
                else:
                    detail = str(result.get("message") or t("接口未返回有效结果", "API returned no usable result"))
                    _, issue = friendly_failure(kind, RuntimeError(detail))
                    live_results[name] = ("fail", t("实测失败：", "Live check failed: ") + detail, issue)
            except Exception as exc:
                detail, issue = friendly_failure(kind, exc)
                live_results[name] = ("fail", detail, issue)
            status, detail, issue = live_results[name]
            report({'id':live_ids[name],'name':name,'status':status,'ok':status=='pass','detail':detail,'probe':'live','issue':issue})
    live_ids = {t("邮箱收信", "Mailbox receiving"): "imap", t("SMTP 发信", "SMTP sending"): "smtp",
                t("AI 模型", "AI model"): "model"}
    for name in live_ids:
        if name in live_results:
            status, detail, issue = live_results[name]
            add(name, status, detail, probe="live", issue=issue, check_id=live_ids[name],emit_result=False)

    begin('init')
    with db.conn() as connection:
        job = db.visible_sync_job(connection)
    if job:
        job_status = job.get("status")
        status = "pass" if job_status == "completed" else "fail" if job_status == "failed" else "warning"
        labels = {"completed": t("已完成", "Completed"), "running": t("进行中", "Running"),
                  "pending": t("等待中", "Pending"), "failed": t("失败", "Failed"),
                  "deferred": t("等待恢复备份", "Awaiting restore"),
                  "canceled": t("已暂停", "Paused")}
        operation = job.get('operation') or ''
        check_name = t("增量收信", "New mail sync") if operation == 'poll' else t("历史邮件初始化", "Initial mail import")
        detail = f"{labels.get(job_status, job_status or t('未知', 'Unknown'))} · {job.get('processed', 0)}/{job.get('total', 0)}"
        if job.get('error'):
            detail += f" · {job['error']}"
        add(check_name, status, detail,
            check_id="init")
    else:
        add(t("历史邮件初始化", "Initial mail import"), "warning", t("尚未启动", "Not started"), check_id="init")
    deferred = db.mail_fetch_retry_summary(config.INBOX_FOLDER)
    if deferred['count'] - deferred['oversized']:
        add(t("待重试邮件", "Mail awaiting retry"), "warning",
            t(f"{deferred['count'] - deferred['oversized']} 封邮件暂未下载，其他邮件可继续同步；点击同步可立即重试",
              f"{deferred['count'] - deferred['oversized']} messages await retry; other mail can keep syncing. Click Sync to retry now."),
            check_id="mail_retry")
    if deferred['oversized']:
        add(t("超大邮件", "Oversized mail"), "warning",
            t(f"{deferred['oversized']} 封邮件超过 256 MB，需在原邮箱下载原件",
              f"{deferred['oversized']} messages exceed 256 MB; download the originals from your mailbox."),
            check_id="mail_oversized")
    return {"ok": not any(item["status"] == "fail" for item in checks), "checks": checks,
            "data_dir": os.path.basename(config.DATA_DIR),
            "duration_ms": round((time.monotonic() - started) * 1000),
            "checked_at": datetime.now().isoformat(timespec="seconds")}


def _reserve_storage(*requirements):
    """Combine overlapping working sets on each destination volume."""
    volumes = {}
    for folder, size in requirements:
        device = os.stat(folder).st_dev
        volumes[device] = (folder, volumes.get(device, (None, 0))[1] + size)
    for folder, size in volumes.values():
        if shutil.disk_usage(folder).free < size + 64 * 1024**2:
            raise ValueError('磁盘空间不足，请释放空间后重试')


def _raw_files(directory=None):
    """Never follow links, skip unreadable directories or include devices."""
    def fail(error):
        raise error
    directory = directory or config.RAW_DIR
    if os.path.islink(directory):
        raise ValueError('原始邮件目录包含符号链接')
    if not os.path.exists(directory):
        return
    for root, dirs, files in os.walk(directory, onerror=fail):
        if any(os.path.islink(os.path.join(root, name)) for name in dirs):
            raise ValueError('原始邮件目录包含符号链接')
        for name in files:
            path = os.path.join(root, name)
            info = os.stat(path, follow_symlinks=False)
            if not stat.S_ISREG(info.st_mode):
                raise ValueError('原始邮件目录包含符号链接或特殊文件')
            relative = os.path.relpath(path, directory).replace(os.sep, '/')
            if ':' in relative or chr(92) in relative or relative.startswith('..'):
                raise ValueError('备份中包含不安全的文件路径')
            yield path, 'raw/' + relative, info


def create_backup(include_raw: bool = True, *, automatic: bool = False, incremental: bool = False,
                  cleanup_hashes: dict[int, str] | None = None, before_restore: bool = False) -> dict:
    if include_raw and cleanup_hashes is None and not before_restore:
        from .automatic_backup import _automatic_files
        key = _account_key(config.IMAP_HOST, config.IMAP_USER) if config.IMAP_USER else "local"
        with incremental_backup.lock:
            generation, previous = 0, {}
            if automatic or incremental:
                points = (_automatic_files(key) if automatic else
                          incremental_backup.manual_points(Path(config.DATA_DIR, 'backups'), key))
                generation, previous = incremental_backup.plan(points)
            return _write_backup(include_raw, automatic=automatic, generation=generation, previous=previous)
    return _write_backup(include_raw, cleanup_hashes=cleanup_hashes, before_restore=before_restore)


def _write_backup(include_raw, *, automatic=False, cleanup_hashes=None, before_restore=False, generation=0, previous=None):
    """Manual and weekly backups require every reference.

    A rollback copy must also work when restoring an already-damaged mailbox.
    Only pre-existing missing files outside the cleanup set may become cache-only
    rows. Every object selected for deletion must pass a read-back digest check.
    """
    if cleanup_hashes is not None and (not cleanup_hashes or not include_raw):
        raise ValueError('备份文件校验失败，已保留现有备份')
    protected = cleanup_hashes or {}
    protected_paths = {}
    missing = 0
    backup_dir = os.path.join(config.DATA_DIR, "backups")
    os.makedirs(backup_dir, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    account_id = _account_key(config.IMAP_HOST, config.IMAP_USER) if config.IMAP_USER else "local"
    filename = f"MailAI-{account_id}-{stamp}{'-auto' if automatic else ''}.zip"
    if previous is not None:
        family = 'auto' if automatic else 'manual'
        filename = f"MailAI-{account_id}-{stamp}{'-delta' if generation else ''}-{family}.zip"
    target = os.path.join(backup_dir, filename)
    partial = target + ".part"
    try:
        _reserve_storage((backup_dir, os.path.getsize(config.DB_PATH) * 2))
        with tempfile.TemporaryDirectory(dir=backup_dir) as temp_dir:
            db_copy = os.path.join(temp_dir, "mailai.db")
            with _sqlite_connection(config.DB_PATH) as source, _sqlite_connection(db_copy) as destination:
                source.backup(destination)
            # Portable paths belong only to the snapshot, never the live database.
            referenced_raw = set()
            with _sqlite_connection(db_copy) as snapshot:
                if snapshot.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
                    raise ValueError('数据库校验未通过，备份已停止')
                for email_id, raw_path in snapshot.execute("SELECT id,raw_path FROM emails NOT INDEXED WHERE raw_path IS NOT NULL"):
                    relative = os.path.relpath(raw_path, config.RAW_DIR).replace(os.sep, "/")
                    if relative == ".." or relative.startswith("../"):
                        raise ValueError("邮件原文位于当前账号目录之外，无法创建可迁移备份")
                    if email_id in protected:
                        protected_paths[email_id] = 'raw/' + relative
                    elif not automatic and (before_restore or protected):
                        try:
                            os.stat(raw_path)
                        except FileNotFoundError:
                            snapshot.execute("UPDATE emails SET raw_path=NULL WHERE id=?", (email_id,))
                            missing += 1
                            continue
                    snapshot.execute("UPDATE emails SET raw_path=? WHERE id=?", (relative, email_id))
                    if include_raw:
                        referenced_raw.add('raw/' + relative)
            if protected_paths.keys() != protected.keys():
                raise ValueError('备份文件校验失败，已保留现有备份')
            if missing:
                filename = filename[:-4] + '-partial.zip'
                target = os.path.join(backup_dir, filename)
            manifest = {
                "missing_raw_messages": missing, "verified_cleanup_messages": len(protected),
                "version": 2, "created_at": datetime.now().isoformat(timespec="seconds"),
                "account": config.IMAP_USER, "imap_host": config.IMAP_HOST,
                "includes_raw_mail": include_raw,
                "client_companion": True,
            }
            from . import companion_growth
            companion_copy = os.path.join(temp_dir, 'companion.sqlite3')
            companion_growth.export_store(companion_copy)
            with ExitStack() as dependencies, zipfile.ZipFile(partial, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=1) as archive:
                capture = incremental_backup.Capture(target, previous, dependencies) if previous is not None else None
                os.chmod(partial, stat.S_IRUSR | stat.S_IWUSR)
                archive.write(db_copy, "mailai.db")
                archive.write(companion_copy, 'companion.sqlite3')
                if include_raw:
                    budget = 0
                    for path, name, before in _raw_files():
                        cost = before.st_size + before.st_size // 1000 + 512
                        reused = capture and capture.reuse(path, name)
                        if not reused and budget < cost:
                            _reserve_storage((backup_dir, cost))
                            budget = min(32 * 1024**2, max(0, shutil.disk_usage(backup_dir).free - 64 * 1024**2))
                        if not reused:
                            budget -= cost
                            if capture:
                                capture.write(archive, path, name, before.st_size)
                            else:
                                archive.write(path, name)
                        after = os.stat(path, follow_symlinks=False)
                        if (after.st_ino, after.st_size, after.st_mtime_ns) != (before.st_ino, before.st_size, before.st_mtime_ns):
                            raise ValueError('备份期间邮件原文发生变化，请重试')
                        referenced_raw.discard(name)
                if referenced_raw:
                    raise ValueError(f'备份缺少邮件原文（{len(referenced_raw)} 份），已保留现有备份')
                if capture:
                    manifest.update(version=4 if generation else 2, generation=generation)
                    capture.finish(archive, manifest)
                archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
            # Only publish a closed, readable snapshot. testzip streams each
            # member, checking the local headers and CRC including the DB.
            with zipfile.ZipFile(partial) as check:
                if check.testzip() is not None:
                    raise ValueError('备份文件校验失败，已保留现有备份')
                for email_id, name in protected_paths.items():
                    with check.open(name) as original:
                        if hashlib.file_digest(original, 'sha256').hexdigest() != protected[email_id]:
                            raise ValueError('备份文件校验失败，已保留现有备份')
            with open(partial, 'r+b') as saved:
                os.fsync(saved.fileno())
            os.replace(partial, target)
    finally:
        try:
            os.unlink(partial)
        except FileNotFoundError:
            pass
    size = os.path.getsize(target)
    db.add_audit_log(None, "local_backup", actor="system" if automatic else "user",
                     reason=f"创建{'自动' if automatic else '本地'}备份 {filename}",
                     meta={"size": size, "missing_raw_messages": missing, "verified_cleanup_messages": len(protected)})
    return {"ok": True, "filename": filename, "size": size, "created_at": manifest["created_at"],
            "incremental": bool(generation), "reused": manifest.get("reused", 0),
            "missing_raw_messages": missing, "verified_cleanup_messages": len(protected)}


def list_backups() -> list[dict]:
    backup_dir = os.path.join(config.DATA_DIR, "backups")
    if not os.path.isdir(backup_dir):
        return []
    account_id = _account_key(config.IMAP_HOST, config.IMAP_USER) if config.IMAP_USER else "local"
    prefix = f"MailAI-{account_id}-"
    result = []
    for name in sorted(os.listdir(backup_dir), reverse=True):
        path = os.path.join(backup_dir, name)
        if name.startswith(prefix) and name.endswith(".zip") and os.path.isfile(path) and not os.path.islink(path):
            result.append({"filename": name, "size": os.path.getsize(path), "incremental": incremental_backup.is_delta(name),
                           "created_at": datetime.fromtimestamp(os.path.getmtime(path)).isoformat(timespec="seconds")})
    return result[:30]


def backup_path(filename: str) -> str:
    account_id = _account_key(config.IMAP_HOST, config.IMAP_USER) if config.IMAP_USER else "local"
    prefix = f"MailAI-{account_id}-"
    if filename != os.path.basename(filename) or not filename.startswith(prefix) or not filename.endswith(".zip"):
        raise ValueError("备份文件名无效")
    path = os.path.join(config.DATA_DIR, "backups", filename)
    if os.path.islink(path) or not os.path.isfile(path):
        raise FileNotFoundError(filename)
    return path


def delete_backup(filename: str) -> dict:
    """Delete one validated backup belonging to the active account."""
    path = backup_path(filename)
    size = os.path.getsize(path)
    if filename.endswith(('-auto.zip', '-manual.zip')):
        from .automatic_backup import _automatic_files
        key = filename.split('-')[1]
        with incremental_backup.lock:
            points = (_automatic_files(key) if filename.endswith('-auto.zip') else
                      incremental_backup.manual_points(Path(path).parent, key))
            incremental_backup.remove(Path(path), points)
    else:
        os.unlink(path)
    db.add_audit_log(None, "local_backup_delete", actor="user",
                     reason=f"删除本地备份 {filename}", meta={"size": size})
    return {"ok": True, "filename": filename, "deleted_size": size}


def _copy_database(source_path: str, target_path: str):
    """SQLite online copy kept as a seam for failure/rollback verification."""
    with _sqlite_connection(source_path) as source, _sqlite_connection(target_path) as destination:
        source.backup(destination)


def _freeze_restored_side_effects(snapshot_path: str):
    """Make a full snapshot inert before it can ever become the live database."""
    with _sqlite_connection(snapshot_path) as connection:
        tables = {row[0] for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        )}
        if 'outbox' in tables:
            connection.execute(
                "UPDATE outbox SET status='unknown',"
                "error='记录来自恢复的备份，请核对实际发送结果后处理' "
                "WHERE status IN ('queued','sending')"
            )
        if 'trash_tombstones' in tables:
            # Keep local suppression markers but discard every historical
            # path, including completed tasks with pending file cleanup.
            connection.execute("UPDATE trash_tombstones SET raw_path=''")
            connection.execute("UPDATE trash_tombstones SET state='blocked',error='已从备份恢复，请重新核对服务器' WHERE state='pending'")
        if 'runtime_settings' in tables:
            connection.execute("DELETE FROM runtime_settings WHERE key='server_cleanup_automation'")
        if 'server_cleanup_jobs' in tables:
            connection.execute("DELETE FROM server_cleanup_jobs WHERE status='preview'")
        if 'undo_operations' in tables:
            connection.execute("DELETE FROM undo_operations")
        if 'seen_sync_jobs' in tables:
            connection.execute("DELETE FROM seen_sync_jobs")
        if 'sent_archive_jobs' in tables:
            connection.execute("DELETE FROM sent_archive_jobs")
        if 'mail_enrichment_jobs' in tables:
            connection.execute("DELETE FROM mail_enrichment_jobs")
        if 'companion_award_outbox' in tables:
            connection.execute('DELETE FROM companion_award_outbox')
        if 'emails' in tables:
            columns = {row[1] for row in connection.execute('PRAGMA table_info(emails)')}
            assignments = []
            for name, value in (
                ('pending_action', "''"), ('pending_target', "''"),
                ('pending_target_uid', 'NULL'), ('pending_due_at', 'NULL'),
                ('pending_attempts', '0'), ('pending_error', "''"),
                ('notification_sent', '1'), ('notification_claim', "''"),
                ('notification_retry_at', '0'),
            ):
                if name in columns:
                    assignments.append(f'{name}={value}')
            if assignments:
                connection.execute('UPDATE emails SET ' + ','.join(assignments))


def _stage_range_restore(snapshot_path, staged_raw, temp_dir, start_date, end_date):
    """Merge selected messages into a copy of live data; never replace unrelated rows."""
    merged_db = os.path.join(temp_dir, 'merged.db')
    _copy_database(config.DB_PATH, merged_db)
    merged_raw = os.path.join(temp_dir, 'merged-raw')
    # Install only the new namespace. Unrelated live files never move.
    os.makedirs(merged_raw)
    namespace = 'restored-' + os.path.basename(temp_dir)
    restored = 0
    moved = {}
    with _sqlite_connection(snapshot_path) as source, _sqlite_connection(merged_db) as target:
        source.row_factory = sqlite3.Row
        target.row_factory = sqlite3.Row
        columns = {row[1] for row in target.execute('PRAGMA table_info(emails)')}
        with closing(source.execute(f"SELECT * FROM emails WHERE {LOCAL_DAY} BETWEEN ? AND ?", (start_date, end_date))) as rows:
            for row in rows:
                values = {key: row[key] for key in row.keys() if key in columns and key != 'id'}
                existing = target.execute(f'SELECT *, {LOCAL_DAY} AS local_day FROM emails WHERE folder=? AND uid=?', (row['folder'], row['uid'])).fetchone()
                if existing and (existing['message_id'] or '') != (row['message_id'] or ''):
                    raise ValueError('备份邮件与当前邮件的服务器编号冲突，未恢复任何邮件')
                # A current row outside the selected dates must remain untouched.
                if existing and not start_date <= (existing['local_day'] or '') <= end_date:
                    raise ValueError('备份邮件与范围外现有邮件冲突，未恢复任何邮件')
                raw_path = values.get('raw_path')
                if raw_path:
                    relative = os.path.relpath(raw_path, config.RAW_DIR)
                    if relative == '..' or relative.startswith('../') or os.path.isabs(relative):
                        raise ValueError('备份原文路径无效')
                    source_raw = os.path.join(staged_raw, relative)
                    if source_raw in moved:
                        values['raw_path'] = moved[source_raw]
                    elif os.path.isfile(source_raw):
                        relative = os.path.join(namespace, str(row['id']) + '.eml')
                        output = os.path.join(merged_raw, relative)
                        os.makedirs(os.path.dirname(output), exist_ok=True)
                        os.replace(source_raw, output)
                        values['raw_path'] = moved[source_raw] = os.path.join(config.RAW_DIR, relative)
                    elif existing and existing['raw_path'] and os.path.isfile(existing['raw_path']):
                        values['raw_path'] = existing['raw_path']
                    else:
                        values['raw_path'] = None
                # Restoring mail must never requeue remote mutations or send operations.
                for key in list(values):
                    if key.startswith('pending_'):
                        values[key] = 0 if key == 'pending_attempts' else None if key in ('pending_due_at', 'pending_target_uid') else ''
                if 'sender_profile_id' in values:
                    values['sender_profile_id'] = existing['sender_profile_id'] if existing else None
                values['remote_missing'] = 0
                # Restored mail is historical. Neither an alert lease nor a
                # model job for the previous version should follow it.
                values.update(notification_sent=1, notification_claim='', notification_retry_at=0)
                if existing:
                    target.execute('UPDATE emails SET ' + ','.join('"'+key+'"=?' for key in values) + ' WHERE id=?', [*values.values(), existing['id']])
                    target.execute('DELETE FROM seen_sync_jobs WHERE email_id=?', (existing['id'],))
                    target.execute('DELETE FROM mail_enrichment_jobs WHERE email_id=?', (existing['id'],))
                else:
                    target.execute('INSERT INTO emails (' + ','.join('"'+key+'"' for key in values) + ') VALUES (' + ','.join('?' for _ in values) + ')', list(values.values()))
                restored += 1
    if not restored:
        raise ValueError('备份中没有所选日期范围内的邮件')
    return merged_db, merged_raw, restored


def restore_backup(filename: str, *, start_date: str = "", end_date: str = "",
                   repair_existing: bool = False) -> dict:
    """校验并恢复当前账号备份；恢复前自动创建安全快照。"""
    ranged = bool(start_date or end_date)
    if ranged:
        try:
            if (datetime.strptime(start_date, '%Y-%m-%d').strftime('%Y-%m-%d') != start_date
                    or datetime.strptime(end_date, '%Y-%m-%d').strftime('%Y-%m-%d') != end_date
                    or start_date > end_date):
                raise ValueError()
        except (ValueError, TypeError):
            raise ValueError('请选择有效的开始和结束日期，开始日期不能晚于结束日期')
    restored_count = None
    source_path = backup_path(filename)
    # Stage on the same filesystem as RAW_DIR so directory replacement is atomic.
    raw_parent = os.path.dirname(os.path.abspath(config.RAW_DIR))
    os.makedirs(raw_parent, exist_ok=True)
    with incremental_backup.standalone(source_path) as source_path, \
            tempfile.TemporaryDirectory(prefix=".mailai-restore-", dir=raw_parent) as temp_dir:
        with zipfile.ZipFile(source_path) as archive:
            names = set(archive.namelist())
            if len(names) != len(archive.infolist()):
                raise ValueError("备份文件包含重复项目")
            if "mailai.db" not in names or "manifest.json" not in names:
                raise ValueError("备份内容不完整")
            if archive.getinfo("manifest.json").file_size > 1024**2:
                raise ValueError("备份内容不完整")
            manifest = json.loads(archive.read("manifest.json"))
            if not isinstance(manifest, dict) or manifest.get("version") not in (1, 2):
                raise ValueError("不支持的备份版本")
            if (manifest.get("account") or "").lower() != (config.IMAP_USER or "").lower():
                raise ValueError("该备份不属于当前邮箱账号")
            if (manifest.get("imap_host") or "").lower() != (config.IMAP_HOST or "").lower():
                raise ValueError("该备份的收件服务器与当前账号不一致")
            _reserve_storage((temp_dir, archive.getinfo('mailai.db').file_size + os.path.getsize(config.DB_PATH) * (2 if ranged else 1)))
            db_restore = os.path.join(temp_dir, "mailai.db")
            with open(db_restore, "wb") as output:
                with archive.open("mailai.db") as source:
                    shutil.copyfileobj(source, output, 1024 * 1024)
            companion_restore = os.path.join(temp_dir, 'companion.sqlite3')
            if 'companion.sqlite3' in names and not ranged:
                with archive.open('companion.sqlite3') as src, open(companion_restore, 'wb') as dst:
                    shutil.copyfileobj(src, dst)
            with _sqlite_connection(db_restore) as connection:
                integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
            if integrity != "ok":
                raise ValueError(f"备份数据库校验失败：{integrity}")
            raw_members = [item.filename for item in archive.infolist()
                           if item.filename.startswith("raw/") and not item.is_dir()]
            if manifest.get("version") == 2:
                with _sqlite_connection(db_restore) as connection:
                    required = set()
                    where = f" AND {LOCAL_DAY} BETWEEN ? AND ?" if ranged else ""
                    for email_id, relative in connection.execute(
                            "SELECT id,raw_path FROM emails NOT INDEXED WHERE raw_path IS NOT NULL" + where,
                            (start_date, end_date) if ranged else ()):
                        if (not relative or relative.startswith("/") or "\\" in relative or ":" in relative
                                or ".." in relative.split("/")):
                            raise ValueError("备份数据库包含不安全的原文路径")
                        required.add("raw/" + relative)
                        if manifest.get("includes_raw_mail") and "raw/" + relative not in names:
                            raise ValueError("备份缺少邮件原文，恢复已停止")
                        connection.execute("UPDATE emails SET raw_path=? WHERE id=?",
                                           (os.path.join(config.RAW_DIR, *relative.split("/")), email_id))
                if ranged:
                    raw_members = [name for name in raw_members if name in required]
            for name in raw_members:
                relative = os.path.normpath(name[4:])
                if (relative.startswith("..") or os.path.isabs(relative) or "\\" in name
                        or ":" in name or ".." in name.split("/")
                        or stat.S_ISLNK(archive.getinfo(name).external_attr >> 16)):
                    raise ValueError("备份中包含不安全的文件路径")
                destination = os.path.realpath(os.path.join(config.RAW_DIR, relative))
                if os.path.commonpath([destination, os.path.realpath(config.RAW_DIR)]) != os.path.realpath(config.RAW_DIR):
                    raise ValueError("恢复目标包含越界符号链接")
            raw_size = sum(archive.getinfo(name).file_size for name in raw_members)
            _reserve_storage((temp_dir, raw_size + os.path.getsize(config.DB_PATH) * (2 if ranged else 1)))
        # Extract selected originals before touching live state. A full-raw v2
        # backup replaces the directory as one unit, so interrupted restores
        # cannot leave a database pointing at a half-written mail tree.
        staged_raw = os.path.join(temp_dir, "staged-raw")
        full_raw = manifest.get("version") == 2 and manifest.get("includes_raw_mail")
        if full_raw or raw_members:
            os.makedirs(staged_raw, exist_ok=True)
            if not ranged and not full_raw and os.path.exists(config.RAW_DIR):
                shutil.copytree(config.RAW_DIR, staged_raw, dirs_exist_ok=True)
        if raw_members:
            with zipfile.ZipFile(source_path) as archive:
                for name in raw_members:
                    relative = os.path.normpath(name[4:])
                    destination = os.path.join(staged_raw, relative)
                    os.makedirs(os.path.dirname(destination), exist_ok=True)
                    mode = "xb" if full_raw or ranged else "wb"
                    with archive.open(name) as src, open(destination, mode) as dst:
                        shutil.copyfileobj(src, dst, 1024 * 1024)
        if ranged:
            if manifest.get('version') != 2:
                raise ValueError('旧版备份仅支持完整恢复，请使用新版备份进行范围恢复')
            if not repair_existing:
                from .mail_merge import merge
                result = merge(db_restore, staged_raw, temp_dir, since=start_date + 'T00:00:00',
                               until=end_date + 'T23:59:59')
                return dict(result, filename=filename)
            # Explicit offline repair is retained for recovering a damaged original.
            db_restore, staged_raw, restored_count = _stage_range_restore(
                db_restore, staged_raw, temp_dir, start_date, end_date)
            full_raw = True
        else:
            # This happens while the database is still staged. A process death
            # after installation therefore cannot replay restored remote work.
            _freeze_restored_side_effects(db_restore)
        safety = create_backup(include_raw=True, before_restore=True)
        _install_restored(db_restore, staged_raw if full_raw or raw_members else None, companion_restore, ranged=ranged)
    db.add_audit_log(None, "local_backup_restore", actor="user", reason=f"恢复备份 {filename}",
                     meta={"safety_backup": safety["filename"]})
    return {"ok": True, "filename": filename, "safety_backup": safety["filename"], "restored_count": restored_count, "mode": "range" if ranged else "full"}


def _rollback_directory():
    key = hashlib.sha256(os.path.realpath(config.DB_PATH).encode()).hexdigest()[:24]
    return Path(config.RAW_DIR).absolute().parent / ('.mailai-recovery-' + key)


def _recover_interrupted_restore():
    """Called with the per-database initialization lock, even after a restart."""
    journal = _rollback_directory()
    if not journal.exists():
        return
    rollback = journal / 'rollback.db'
    if journal.is_symlink() or rollback.is_symlink() or not rollback.is_file():
        raise ValueError('恢复记录不完整，请保留恢复文件并检查磁盘')
    raw = Path(config.RAW_DIR)
    previous = journal / 'previous'
    if previous.is_symlink() or raw.is_symlink():
        raise ValueError('恢复目录不能是符号链接')
    # The database copy is repeatable. A crash between the two renames below
    # leaves either previous/ or the original live directory ready to use.
    _copy_database(str(rollback), config.DB_PATH)
    if previous.exists() or (journal / 'no-original').exists():
        if raw.exists():
            os.replace(raw, journal / 'abandoned')
        if previous.exists():
            os.replace(previous, raw)
    # A date merge adds a unique namespace next to existing originals. Only
    # take back a directory that is still the very same staged object.
    changes = journal / 'additions.json'
    if changes.is_file() and not changes.is_symlink():
        for name, inode in json.loads(changes.read_text('utf-8')):
            if (not name.startswith(('merged-', 'restored-.mailai-restore-')) or
                    Path(name).name != name or ':' in name or chr(92) in name):
                raise ValueError('恢复记录不完整，请保留恢复文件并检查磁盘')
            child = raw / name
            if child.is_dir() and not child.is_symlink() and inode and child.stat().st_ino == inode:
                os.replace(child, journal / name)
    with tempfile.TemporaryDirectory(dir=journal.parent) as retired:
        os.replace(journal, Path(retired) / 'done')


def _install_restored(staged_db, staged_raw, companion, *, ranged=False):
    """Commit staged files and SQLite as a unit, or roll back on next startup."""
    from .db import core
    with core.initialization_lock():
        _recover_interrupted_restore()
        pending = db.get_sync_job()
        raw = Path(config.RAW_DIR)
        if raw.is_symlink():
            raise ValueError('恢复目录不能是符号链接')
        journal = _rollback_directory()
        parent = Path(staged_db).parent
        prepared = parent / 'prepared'
        prepared.mkdir(mode=0o700)
        _reserve_storage((parent, os.path.getsize(config.DB_PATH)),
                         (Path(config.DB_PATH).absolute().parent, os.path.getsize(staged_db)))
        _copy_database(config.DB_PATH, str(prepared / 'rollback.db'))
        if staged_raw and not ranged and not raw.exists():
            (prepared / 'no-original').touch()
        if ranged:
            additions = [(p.name,p.stat().st_ino) for p in Path(staged_raw).iterdir()]
            with (prepared / 'additions.json').open('x', encoding='utf-8') as record:
                json.dump(additions,record)
                record.flush()
                os.fsync(record.fileno())
        # Remains outside the staging directory if rollback itself fails.
        os.replace(prepared, journal)
        try:
            if ranged:
                raw.mkdir(parents=True, exist_ok=True)
                for child in Path(staged_raw).iterdir():
                    destination = raw / child.name
                    if destination.exists() or destination.is_symlink():
                        raise ValueError('恢复目录已存在，请重试')
                    os.replace(child, destination)
            elif staged_raw:
                if raw.exists():
                    os.replace(raw, journal / 'previous')
                os.replace(staged_raw, raw)
            _copy_database(staged_db, config.DB_PATH)
            core._initialize_db()
            # Preserve the destination's restore intent across replacement.
            # Portable archives deliberately contain no source machine jobs.
            if pending and pending["status"] == "deferred":
                db.save_sync_job("fetch_all", status="deferred", message=pending["message"])
            if os.path.isfile(companion):
                from . import companion_growth
                companion_growth.import_store(companion)
            os.replace(journal, parent / 'finished')
        except BaseException:
            _recover_interrupted_restore()
            raise
