"""Portable, integrity-checked account migration archives.

Local snapshots remain the fast rollback mechanism.  This module deliberately
creates an inert data package: credentials and runnable server operations never
cross the machine boundary.
"""
from __future__ import annotations

from contextlib import nullcontext
import hashlib
import json
import os
import platform
import shutil
import sqlite3
import stat
import struct
import tempfile
import time
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

from . import config, db, backup_volumes
from .mail_time import MAIL_DATE, local_timestamp

FORMAT_VERSION = 3
MAGIC = b"MAILAI3\0"
MAX_ARCHIVE_SIZE = 20 * 1024**3
MAX_FILES = 1_000_000
MAX_EXPANDED_SIZE = 100 * 1024**3


def _sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _safe_member(name: str) -> bool:
    path = PurePosixPath(name)
    return bool(name) and str(path) == name and not path.is_absolute() and "\\" not in name and ":" not in name and ".." not in path.parts


def _encrypt(source: str, target: str, password: str):
    try:
        from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    except ImportError as exc:
        raise RuntimeError("当前安装缺少迁移包加密组件，请重新安装或升级 MailAI") from exc
    salt, nonce = os.urandom(16), os.urandom(12)
    key = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**15, r=8, p=1, dklen=32, maxmem=64 * 1024**2)
    encryptor = Cipher(algorithms.AES(key), modes.GCM(nonce)).encryptor()
    encryptor.authenticate_additional_data(MAGIC)
    ciphertext_length = os.path.getsize(source) + 16
    with open(target, "wb") as output:
        output.write(MAGIC + salt + nonce + struct.pack(">Q", ciphertext_length))
        with open(source, "rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                output.write(encryptor.update(chunk))
        output.write(encryptor.finalize())
        output.write(encryptor.tag)


def _decrypt(source: str, target: str, password: str):
    try:
        from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    except ImportError as exc:
        raise RuntimeError("当前安装缺少迁移包解密组件，请重新安装或升级 MailAI") from exc
    with open(source, "rb") as stream:
        if stream.read(len(MAGIC)) != MAGIC:
            raise ValueError("迁移包格式无效")
        header = stream.read(36)
        if len(header) != 36:
            raise ValueError("迁移包长度无效")
        salt, nonce, length = struct.unpack(">16s12sQ", header)
        if length < 16 or length > backup_volumes.MAX_TOTAL or length != os.path.getsize(source) - len(MAGIC) - 36:
            raise ValueError("迁移包长度无效")
        ciphertext_length = length - 16
        stream.seek(-16, os.SEEK_END)
        tag = stream.read(16)
        stream.seek(len(MAGIC) + 36)
    try:
        key = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**15, r=8, p=1, dklen=32, maxmem=64 * 1024**2)
        decryptor = Cipher(algorithms.AES(key), modes.GCM(nonce, tag)).decryptor()
        decryptor.authenticate_additional_data(MAGIC)
        with open(source, "rb") as stream, open(target, "wb") as output:
            stream.seek(len(MAGIC) + 36)
            remaining = ciphertext_length
            while remaining:
                chunk = stream.read(min(1024 * 1024, remaining))
                if not chunk: raise ValueError("迁移包长度无效")
                output.write(decryptor.update(chunk))
                remaining -= len(chunk)
            output.write(decryptor.finalize())
    except Exception as exc:
        try: os.unlink(target)
        except FileNotFoundError: pass
        raise ValueError("迁移密码错误或文件已损坏") from exc


def _zip_path(source: str, temp_dir: str, password: str) -> str:
    if os.path.isdir(source):
        source = backup_volumes.assemble(source, temp_dir)
    if os.path.getsize(source) > backup_volumes.MAX_TOTAL:
        raise ValueError("迁移包超过支持的大小")
    with open(source, "rb") as stream:
        encrypted = stream.read(len(MAGIC)) == MAGIC
    if encrypted:
        if not password:
            raise ValueError("该迁移包已加密，请输入迁移密码")
        from .system_settings import _reserve_storage
        _reserve_storage((temp_dir, os.path.getsize(source)))
        target = os.path.join(temp_dir, "package.zip")
        _decrypt(source, target, password)
        return target
    return source


def _check_limits(infos):
    if len(infos) > MAX_FILES or sum(item.file_size for item in infos) > MAX_EXPANDED_SIZE:
        raise ValueError("迁移包展开后的大小或文件数量超出限制，请分时间段导出")
    for item in infos:
        if item.compress_size and item.file_size > max(256 * 1024**2, item.compress_size * 1000):
            raise ValueError("迁移包包含异常压缩内容")


def _validate_archive(path: str, *, destination=None) -> tuple[dict, dict[str, str]]:
    try:
        archive = zipfile.ZipFile(path)
    except (OSError, zipfile.BadZipFile) as exc:
        raise ValueError("迁移包不是有效的 MailAI 备份") from exc
    with archive:
        infos = archive.infolist()
        _check_limits(infos)
        names = {item.filename for item in infos}
        if len(names) != len(infos):
            raise ValueError("迁移包包含重复文件")
        if not {"manifest.json", "mailai.db", "checksums.json"}.issubset(names):
            raise ValueError("迁移包内容不完整")
        for item in infos:
            if not _safe_member(item.filename) or stat.S_ISLNK(item.external_attr >> 16):
                raise ValueError("迁移包包含不安全的文件路径")
        if archive.getinfo("manifest.json").file_size > 1024**2 or archive.getinfo("checksums.json").file_size > 192 * 1024**2:
            raise ValueError("迁移包清单过大")
        manifest = json.loads(archive.read("manifest.json"))
        checksums = json.loads(archive.read("checksums.json"))
        if not isinstance(manifest, dict) or manifest.get("format_version") != FORMAT_VERSION:
            raise ValueError("不支持的迁移包版本")
        if not isinstance(manifest.get("account"), dict) or not isinstance(manifest.get("content"), dict):
            raise ValueError("迁移包清单结构无效")
        if not isinstance(checksums, dict):
            raise ValueError("迁移包校验清单无效")
        if destination is not None:
            from .system_settings import _reserve_storage
            if not config.IMAP_USER or str(manifest['account'].get('email', '')).casefold() != config.IMAP_USER.casefold():
                raise ValueError("请先登录迁移包所属的同一邮箱账号")
            _reserve_storage((destination, sum(i.file_size for i in infos) + archive.getinfo('mailai.db').file_size),
                             (os.path.dirname(os.path.abspath(config.DB_PATH)), os.path.getsize(config.DB_PATH) * 2))
        if set(checksums) != names - {"checksums.json"}:
            raise ValueError("迁移包存在未校验内容")
        for name, expected in checksums.items():
            if (name not in names or not _safe_member(name) or not isinstance(expected, str)
                    or len(expected) != 64 or any(char not in "0123456789abcdef" for char in expected)):
                raise ValueError("迁移包校验清单不完整")
            digest = hashlib.sha256()
            output = None
            if destination is not None:
                if name in ('mailai.db', 'companion.sqlite3'):
                    output = Path(destination, name)
                elif name.startswith('objects/'):
                    output = Path(destination, 'staged-raw', *PurePosixPath(name).parts)
                    output.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(name) as source, (output.open('xb') if output else nullcontext()) as stream:
                for chunk in iter(lambda: source.read(1024 * 1024), b""):
                    digest.update(chunk)
                    if stream:
                        stream.write(chunk)
            actual = digest.hexdigest()
            if actual != expected or (name.startswith("objects/") and name != f"objects/{actual[:2]}/{actual}"):
                raise ValueError(f"迁移包文件校验失败：{name}")
        return manifest, checksums


def _normalize_range_bound(value: str, *, end: bool) -> str | None:
    """Normalize an optional date bound (YYYY-MM-DD or ISO datetime) for comparisons."""
    value = (value or "").strip()
    if not value:
        return None
    try:
        if len(value) == 10:
            parsed = datetime.strptime(value, "%Y-%m-%d")
            return parsed.strftime("%Y-%m-%d") + ("T23:59:59" if end else "T00:00:00")
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if parsed.tzinfo:
            parsed = parsed.astimezone()
        return parsed.replace(tzinfo=None).isoformat(timespec="seconds")
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError("导出时间范围格式无效，请使用 YYYY-MM-DD") from exc


def _select_by_date_range(connection, *, since: str | None, until: str | None) -> int:
    """A date selection contains mail and its direct dependents only."""
    if not since and not until:
        return 0
    tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    stamp = local_timestamp(MAIL_DATE)
    clauses, params = [f"{stamp} IS NULL"], []
    if since:
        clauses.append(f"{stamp} < datetime(?)")
        params.append(since)
    if until:
        clauses.append(f"{stamp} > datetime(?)")
        params.append(until)
    removed = connection.execute(
        f"DELETE FROM emails WHERE {' OR '.join(clauses)}", params).rowcount
    # An allowlist prevents new private tables (drafts, queued payloads,
    # contacts, assistant history, absolute file paths) leaking into selections.
    related = {'todos', 'url_chains', 'briefing_dismissed', 'work_context',
               'email_tags', 'attachment_text_index', 'attachment_fulltext_index', 'mail_identity_cache',
               'mail_relink_pending'}
    keep = related | {'emails', 'mail_tags', 'audit_logs', 'mailbox_sequence'}
    for table in tables - keep:
        if table.startswith(('sqlite_', 'email_search', 'attachment_fts')):
            continue
        connection.execute('DELETE FROM "' + table.replace('"', '""') + '"')
    for table in related & tables:
        connection.execute(f'DELETE FROM {table} WHERE email_id IS NULL OR email_id NOT IN (SELECT id FROM emails)')
    if 'attachment_fts' in tables:
        connection.execute('DELETE FROM attachment_fts WHERE email_id IS NULL OR email_id NOT IN (SELECT id FROM emails)')
    if 'mail_tags' in tables:
        connection.execute("DELETE FROM mail_tags WHERE id NOT IN (SELECT tag_id FROM email_tags)")
    connection.execute("UPDATE audit_logs SET email_id=NULL,action='redacted',meta='{}',reason=NULL,"
                       "actor=NULL,old_status=NULL,new_status=NULL,created_at=NULL "
                       "WHERE email_id IS NULL OR email_id NOT IN (SELECT id FROM emails)")
    connection.execute("UPDATE audit_logs SET meta='{}',reason=NULL WHERE email_id IS NOT NULL")
    connection.execute("UPDATE emails SET thread_summary=NULL WHERE thread_summary IS NOT NULL")
    if "email_search" in tables:
        connection.execute("INSERT INTO email_search(email_search) VALUES('rebuild')")
    return max(0, removed or 0)


def create(*, include_raw: bool = True, password: str = "", since: str = "", until: str = "") -> dict:
    """Create a v3 package in the backup directory and return download metadata."""
    from . import system_settings
    if password and len(password) < 12:
        raise ValueError("迁移密码至少需要 12 位")
    since_bound = _normalize_range_bound(since, end=False)
    until_bound = _normalize_range_bound(until, end=True)
    if since_bound and until_bound and since_bound > until_bound:
        raise ValueError("导出时间范围起点不能晚于终点")
    backup_dir = os.path.join(config.DATA_DIR, "backups")
    os.makedirs(backup_dir, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    account_id = system_settings._account_key(config.IMAP_HOST, config.IMAP_USER)
    filename = f"MailAI-Portable-{account_id}-{stamp}.mailai-backup"
    target = os.path.join(backup_dir, filename)
    partial = target + ".part"
    try:
        with tempfile.TemporaryDirectory(prefix=".mailai-export-", dir=backup_dir) as temp_dir:
            snapshot_path = os.path.join(temp_dir, "mailai.db")
            system_settings._reserve_storage((temp_dir, 2 * os.path.getsize(config.DB_PATH)))
            system_settings._copy_database(config.DB_PATH, snapshot_path)
            system_settings._freeze_restored_side_effects(snapshot_path)
            objects: dict[str, str] = {}
            missing_raw = 0
            with system_settings._sqlite_connection(snapshot_path) as connection:
                if since_bound or until_bound:
                    connection.execute("PRAGMA secure_delete=ON")
                excluded = _select_by_date_range(connection, since=since_bound, until=until_bound)
                if connection.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                    raise ValueError("迁移包数据库校验失败")
                root = os.path.realpath(config.RAW_DIR)
                rows = connection.execute("SELECT id,raw_path FROM emails NOT INDEXED WHERE raw_path IS NOT NULL")
                for email_id, raw_path in rows:
                    if not include_raw:
                        connection.execute("UPDATE emails SET raw_path=NULL WHERE id=?", (email_id,))
                        continue
                    real = os.path.realpath(raw_path)
                    if os.path.commonpath([real, root]) != root or not os.path.isfile(real):
                        connection.execute("UPDATE emails SET raw_path=NULL WHERE id=?", (email_id,))
                        missing_raw += 1
                        continue
                    digest = _sha256_file(real)
                    reference = f"objects/{digest[:2]}/{digest}"
                    objects.setdefault(reference, real)
                    connection.execute("UPDATE emails SET raw_path=? WHERE id=?", (reference, email_id))
                counts = connection.execute("SELECT COUNT(*),SUM(raw_path IS NOT NULL) FROM emails").fetchone()
                # Fingerprints retain their batch association for local
                # organization, but never ship a source machine path.
                if connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mail_client_fingerprints'").fetchone():
                    connection.execute("UPDATE mail_client_fingerprints SET raw_path=NULL,mtime=NULL")
                connection.execute("DELETE FROM sync_state")
                connection.execute("DELETE FROM sync_jobs")
                if since_bound or until_bound:
                    connection.commit()
                    connection.execute("VACUUM")
            created_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
            manifest = {
                "format_version": FORMAT_VERSION, "minimum_app_version": "1.0",
                "database_schema_version": 1, "created_at": created_at,
                "source_platform": platform.system(),
                "account": {"email": config.IMAP_USER, "imap_host": config.IMAP_HOST},
                "content": {"emails": int(counts[0] or 0), "raw_messages": int(counts[1] or 0),
                            "missing_raw_messages": missing_raw, "includes_raw_mail": include_raw},
                "selection": {"since": since, "until": until, "excluded_emails": excluded},
                "credentials_included": False, "encrypted": bool(password),
            }
            members = {"mailai.db": snapshot_path}
            if not (since_bound or until_bound):
                from . import companion_growth
                companion_path = os.path.join(temp_dir, 'companion.sqlite3')
                companion_growth.export_store(companion_path)
                members['companion.sqlite3'] = companion_path
                manifest['content']['client_companion'] = True
            members.update(objects)
            if len(members) + 2 > MAX_FILES or sum(os.path.getsize(f) for f in members.values()) > MAX_EXPANDED_SIZE:
                raise ValueError("迁移包展开后的大小或文件数量超出限制，请分时间段导出")
            plain_zip = os.path.join(temp_dir, "portable.zip") if password else partial
            checksums = {}
            manifest_bytes = json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8")
            checksums["manifest.json"] = hashlib.sha256(manifest_bytes).hexdigest()
            with zipfile.ZipFile(plain_zip, "x", zipfile.ZIP_DEFLATED, compresslevel=1) as archive:
                os.chmod(plain_zip, stat.S_IRUSR | stat.S_IWUSR)
                archive.writestr("manifest.json", manifest_bytes)
                checkpoint = 0
                for name, path in members.items():
                    digest = hashlib.sha256()
                    info = zipfile.ZipInfo.from_file(path, name)
                    info.compress_type = zipfile.ZIP_DEFLATED
                    if hasattr(info, 'compress_level'):
                        info.compress_level = 1
                    with open(path, "rb") as source, archive.open(info, "w") as output:
                        for chunk in iter(lambda: source.read(1024 * 1024), b""):
                            if archive.fp.tell() >= checkpoint:
                                system_settings._reserve_storage((temp_dir, 4 * 1024**2))
                                checkpoint = archive.fp.tell() + 4 * 1024**2
                            digest.update(chunk)
                            output.write(chunk)
                    checksums[name] = digest.hexdigest()
                    if name.startswith("objects/") and checksums[name] != name.rsplit('/', 1)[-1]:
                        raise ValueError('备份期间邮件原文发生变化，请重试')
                    if archive.fp.tell() > backup_volumes.MAX_TOTAL:
                        raise ValueError("迁移包超过支持的大小，请分时间段导出")
                archive.writestr("checksums.json", json.dumps(checksums, ensure_ascii=False, indent=2))
                _check_limits(archive.infolist())
            if os.path.getsize(plain_zip) + (len(MAGIC) + 52 if password else 0) > backup_volumes.MAX_TOTAL:
                raise ValueError("迁移包超过支持的大小，请分时间段导出")
            if password:
                system_settings._reserve_storage((temp_dir, os.path.getsize(plain_zip)))
                _encrypt(plain_zip, partial, password)
                os.unlink(plain_zip)
            os.chmod(partial, stat.S_IRUSR | stat.S_IWUSR)
            size = os.path.getsize(partial)
            volumes = backup_volumes.publish(partial, target, min(MAX_ARCHIVE_SIZE, backup_volumes.VOLUME_SIZE), bool(password))
    finally:
        try: os.unlink(partial)
        except FileNotFoundError: pass
    db.add_audit_log(None, "portable_backup", actor="user", reason=f"导出便携迁移包 {filename}",
                     meta={"size": size, "encrypted": bool(password), "since": since, "until": until})
    return {"ok": True, "filename": filename, "size": size, "created_at": created_at,
            "volumes": volumes, "missing_raw_messages": missing_raw, "encrypted": bool(password), "download_url": "/api/system/portable-backups/download/" + filename}


def inspect(source: str, *, password: str = "") -> dict:
    with tempfile.TemporaryDirectory(prefix=".mailai-inspect-") as temp_dir:
        path = _zip_path(source, temp_dir, password)
        manifest, _ = _validate_archive(path)
        with zipfile.ZipFile(path) as archive:
            expanded_size = sum(item.file_size for item in archive.infolist())
        package_email = str(manifest.get("account", {}).get("email") or "").casefold()
        size = (sum(item['size'] for item in backup_volumes.parts(source))
                if os.path.isdir(source) else os.path.getsize(source))
        return {"ok": True, **manifest, "source_size": size,
                "expanded_size": expanded_size,
                "current_account_matches": bool(config.IMAP_USER and package_email == config.IMAP_USER.casefold()),
                "current_account": config.IMAP_USER or ""}


def restore_current(source: str, *, password: str = "", since: str = "", until: str = "") -> dict:
    """Only a complete transfer without date filters may replace the mailbox."""
    since_bound = _normalize_range_bound(since, end=False)
    until_bound = _normalize_range_bound(until, end=True)
    if since_bound and until_bound and since_bound > until_bound:
        raise ValueError("请选择有效日期，开始日期不能晚于结束日期")
    from . import system_settings
    raw_parent = os.path.dirname(os.path.abspath(config.RAW_DIR))
    os.makedirs(raw_parent, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".mailai-import-", dir=raw_parent) as temp_dir:
        archive_path = _zip_path(source, temp_dir, password)
        staged_db, staged_raw = os.path.join(temp_dir, "mailai.db"), os.path.join(temp_dir, "staged-raw")
        os.makedirs(staged_raw)
        companion_path = os.path.join(temp_dir, 'companion.sqlite3')
        manifest, _ = _validate_archive(archive_path, destination=temp_dir)
        email = manifest["account"]["email"].casefold()
        selection = manifest.get('selection', {})
        if not isinstance(selection, dict):
            raise ValueError("迁移包清单结构无效")
        merging = bool(since_bound or until_bound or selection.get("since") or selection.get("until")
                       or selection.get("excluded_emails"))
        with system_settings._sqlite_connection(staged_db) as connection:
            if connection.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise ValueError("迁移包数据库校验失败")
            connection.row_factory = sqlite3.Row
            connection.executescript(db.SCHEMA)
            db._run_migrations(connection)
            # UIDs are scoped to a server folder generation and cannot cross a
            # machine/provider boundary.  Keep imported messages visible as
            # local archives until the first sync rebinds them by Message-ID.
            # SQLite checks UNIQUE(folder, uid) row by row. Move old local
            # negatives out of the final namespace before assigning -id.
            ceiling, largest, smallest = connection.execute(
                "SELECT COALESCE(MAX(uid),0),COALESCE(MAX(id),0),COALESCE(MIN(id),1) FROM emails").fetchone()
            if smallest <= 0 or max(0, ceiling) + largest > 2**63 - 1:
                raise ValueError("迁移包邮件编号无效")
            if not merging:
                # These copies can overlap the target server until its first
                # complete scan. Preserve pending IDs across a second migration.
                connection.execute("INSERT OR IGNORE INTO mail_relink_pending(email_id) "
                                   "SELECT id FROM emails WHERE is_local_archive=0 AND remote_missing=0")
                connection.execute("UPDATE emails SET uid=?+id WHERE uid<0", (max(0, ceiling),))
                connection.execute("UPDATE emails SET uid=-id,is_local_archive=1,remote_missing=0")
            for email_id, reference in connection.execute("SELECT id,raw_path FROM emails NOT INDEXED WHERE raw_path IS NOT NULL"):
                if not reference.startswith("objects/") or not _safe_member(reference):
                    raise ValueError("迁移包数据库包含无效的邮件原文引用")
                if not os.path.isfile(os.path.join(staged_raw, *PurePosixPath(reference).parts)):
                    raise ValueError("迁移包缺少邮件原文")
                connection.execute("UPDATE emails SET raw_path=? WHERE id=?", (os.path.join(config.RAW_DIR, *PurePosixPath(reference).parts), email_id))
        if merging:
            from .mail_merge import merge
            result = merge(staged_db, staged_raw, temp_dir, since=since_bound, until=until_bound)
            return dict(result, account=email)
        system_settings._freeze_restored_side_effects(staged_db)
        safety = system_settings.create_backup(include_raw=True, before_restore=True)
        system_settings._install_restored(staged_db, staged_raw, companion_path)
    db.add_audit_log(None, "portable_backup_import", actor="user", reason="从便携迁移包恢复", meta={"safety_backup": safety["filename"]})
    return {"ok": True, "safety_backup": safety["filename"], "account": email,
            "emails": manifest.get("content", {}).get("emails", 0), "requires_resync": True}


def stored_path(filename: str) -> str:
    if filename != os.path.basename(filename) or not filename.startswith("MailAI-Portable-") or not filename.endswith(".mailai-backup"):
        raise ValueError("迁移包文件名无效")
    # Legacy packages used just a timestamp. Keep them accessible while
    # isolating all newly managed downloads and deletions by account.
    from .system_settings import _account_key
    owner = filename[len("MailAI-Portable-"):].split("-", 1)[0]
    if len(owner) == 16 and owner != _account_key(config.IMAP_HOST, config.IMAP_USER):
        raise FileNotFoundError(filename)
    path = os.path.join(config.DATA_DIR, "backups", filename)
    if os.path.islink(path) or not (os.path.isfile(path) or os.path.isdir(path)):
        raise FileNotFoundError(filename)
    return path


def list_stored() -> list[dict]:
    directory = os.path.join(config.DATA_DIR, "backups")
    if not os.path.isdir(directory): return []
    result = []
    for name in sorted(os.listdir(directory), reverse=True):
        try: path = stored_path(name)
        except (ValueError, FileNotFoundError): continue
        try:
            volumes = backup_volumes.parts(path)
        except (OSError, ValueError):
            volumes = []
        size = sum(item['size'] for item in volumes) if volumes else os.path.getsize(path)
        result.append({"filename": name, "size": size, "volumes": volumes,
                       "created_at": datetime.fromtimestamp(os.path.getmtime(path), timezone.utc).isoformat(timespec="seconds"),
                       "portable": True})
    return result[:30]


def delete_stored(filename: str) -> dict:
    """Delete one validated portable package from managed storage."""
    path = stored_path(filename)
    if os.path.isdir(path):
        # Only delete a complete managed set. Never recurse into unrelated files.
        items = backup_volumes.parts(path)
        size = sum(item['size'] for item in items)
        with tempfile.TemporaryDirectory(dir=os.path.dirname(path)) as tmp:
            os.rename(path, os.path.join(tmp, 'removed'))
    else:
        size = os.path.getsize(path)
        os.unlink(path)
    db.add_audit_log(None, "portable_backup_delete", actor="user",
                     reason=f"删除便携迁移包 {filename}", meta={"size": size})
    return {"ok": True, "filename": filename, "deleted_size": size}


def stage_upload(payload: bytes, *, password: str = "") -> dict:
    if not payload or len(payload) > MAX_ARCHIVE_SIZE:
        raise ValueError("迁移包为空或超过支持的大小")
    directory = os.path.join(config.DATA_DIR, "imports")
    os.makedirs(directory, exist_ok=True)
    # Imported packages are short-lived and named by the server, never by an
    # untrusted browser filename.
    for item in Path(directory).glob("*.upload"):
        try:
            if time.time() - item.stat().st_mtime > 24 * 3600: item.unlink()
        except OSError: pass
    token = uuid.uuid4().hex
    path = os.path.join(directory, token + ".upload")
    partial = path + ".part"
    try:
        Path(partial).write_bytes(payload)
        os.chmod(partial, stat.S_IRUSR | stat.S_IWUSR)
        result = inspect(partial, password=password)
        os.replace(partial, path)
    finally:
        try: os.unlink(partial)
        except FileNotFoundError: pass
    return {**result, "import_token": token}


def stage_file(source: str, password: str = "") -> dict:
    """Validate a server-streamed upload and atomically retain it for restore."""
    directory = os.path.join(config.DATA_DIR, "imports")
    os.makedirs(directory, exist_ok=True)
    for stale in Path(directory).glob("*.upload"):
        try:
            if time.time() - stale.stat().st_mtime > 24 * 3600:
                stale.unlink()
        except OSError:
            pass
    token = uuid.uuid4().hex
    path = os.path.join(directory, token + ".upload")
    result = inspect(source, password=password)
    os.replace(source, path)
    os.chmod(path, stat.S_IRUSR | stat.S_IWUSR)
    return {**result, "import_token": token}


def staged_path(token: str) -> str:
    if len(token) != 32 or any(char not in "0123456789abcdef" for char in token):
        raise ValueError("导入令牌无效")
    path = os.path.join(config.DATA_DIR, "imports", token + ".upload")
    if not os.path.isfile(path): raise FileNotFoundError("迁移包已过期，请重新选择")
    return path


def restore_staged(token: str, *, password: str = "", since: str = "", until: str = "") -> dict:
    path = staged_path(token)
    result = restore_current(path, password=password, since=since, until=until)
    try: os.unlink(path)
    except FileNotFoundError: pass
    return result


def discard_staged(token: str) -> dict:
    path = staged_path(token)
    os.unlink(path)
    return {"ok": True}
