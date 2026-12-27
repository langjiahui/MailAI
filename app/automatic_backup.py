"""Weekly restore points with bounded incremental storage."""
import logging
import os
import shutil
import threading
import time
from pathlib import Path

from . import config, system_settings, incremental_backup
from .account_context import busy, use
from .account_guard import guard

log = logging.getLogger(__name__)
_lock = threading.Lock()
INTERVAL_SECONDS = 7 * 24 * 60 * 60
MAX_SOURCE_BYTES = None  # Optional operator ceiling. ZIP64 supports large accounts.
RETRY_SECONDS = 3600
MIN_FREE_BYTES = 256 * 1024 ** 2
KEEP_AUTOMATIC = 3


def _automatic_files(account_id):
    root = Path(config.DATA_DIR) / 'backups'
    prefix = f'MailAI-{account_id}-'
    if not root.is_dir():
        return []
    return sorted((entry for entry in root.iterdir()
                   if entry.is_file() and not entry.is_symlink() and entry.name.startswith(prefix)
                   and entry.name.endswith('-auto.zip')),
                  key=lambda entry: entry.stat().st_mtime, reverse=True)


def _source_bytes(db_path, raw_dir):
    # A pessimistic disk estimate for ZIP headers, incompressible originals
    # and the staged database. Do not multiply the whole raw tree by two.
    total = 2 * os.path.getsize(db_path)
    for _, name, info in system_settings._raw_files(raw_dir):
        total += info.st_size + info.st_size // 1000 + 256 + 2 * len(name.encode())
    return total


def _notice_path(account_id):
    return Path(config.DATA_DIR, 'backups', f'.automatic-{account_id}.status')


def problem(account_id):
    path = _notice_path(account_id)
    try:
        return path.read_text(encoding='ascii'), path.stat().st_mtime
    except (OSError, UnicodeError):
        return '', 0


def _notice(account_id, reason):
    path = _notice_path(account_id)
    try:
        if reason:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(reason, encoding='ascii')
        else:
            path.unlink(missing_ok=True)
    except OSError:
        log.warning('无法记录自动备份状态')


def run_due():
    """Back up idle accounts; never fill the disk or delete manual snapshots."""
    if not _lock.acquire(blocking=False):
        return
    try:
        from .energy_scheduler import background_priority
        background_priority()
        accounts = system_settings._load_registry().get('accounts', {})
        for account_id, account in accounts.items():
            if not account.get('visible', True) or busy(account_id):
                continue
            db_path, raw_dir = account.get('db_path'), account.get('raw_dir')
            if not db_path or not os.path.isfile(db_path) or not raw_dir or not os.path.isdir(raw_dir):
                continue
            backup_id = system_settings._account_key(account.get('host', ''), account.get('user', ''))
            previous = _automatic_files(backup_id)
            if previous and time.time() - previous[0].stat().st_mtime < INTERVAL_SECONDS:
                continue
            try:
                reason, when = problem(backup_id)
                if reason and 0 <= time.time() - when < RETRY_SECONDS:
                    continue
                values = dict(ACCOUNT_ID=account_id, DB_PATH=db_path, RAW_DIR=raw_dir,
                              IMAP_HOST=account.get('host', ''), IMAP_USER=account.get('user', ''))
                guard.acquire_work()
                try:
                    current = system_settings._load_registry().get('accounts', {}).get(account_id)
                    if (not current or not current.get('visible', True)
                            or current.get('db_path') != db_path or current.get('raw_dir') != raw_dir
                            or not os.path.isfile(db_path) or not os.path.isdir(raw_dir)):
                        continue  # A removal may have finished while we waited for the lease.
                    with use(values):
                        source_bytes = (_source_bytes(db_path, raw_dir)
                                        if not previous or MAX_SOURCE_BYTES is not None else 0)
                        if MAX_SOURCE_BYTES is not None and source_bytes > MAX_SOURCE_BYTES:
                            _notice(backup_id, 'limit')
                            continue
                        # Incremental writes check the changed files as they go.
                        # Do not require space for another complete raw tree.
                        needed = 2 * os.path.getsize(db_path) if previous else source_bytes
                        if shutil.disk_usage(config.DATA_DIR).free < needed + MIN_FREE_BYTES:
                            _notice(backup_id, 'space')
                            continue
                        system_settings.create_backup(include_raw=True, automatic=True)
                        _notice(backup_id, '')
                finally:
                    guard.release()
                with incremental_backup.lock:
                    points = sorted(_automatic_files(backup_id), key=lambda p:p.name, reverse=True)
                    while len(points) > KEEP_AUTOMATIC:
                        incremental_backup.remove(points.pop(), points, rotate=True)
            except Exception as exc:
                reason = 'missing' if '缺少邮件原文' in str(exc) else 'failed'
                if getattr(exc, 'errno', None) == 28 or '磁盘空间不足' in str(exc):
                    reason = 'space'
                _notice(backup_id, reason)
                log.exception('自动备份未完成；现有备份已保留')
    finally:
        _lock.release()
