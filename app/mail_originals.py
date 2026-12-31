"""Keep migrated originals immutable while binding server messages to local rows."""
import hashlib
import logging
import os
from pathlib import Path
import re
import sqlite3
import stat
import uuid

from . import config

log = logging.getLogger(__name__)


def _uid_path(folder, uid):
    root = Path(config.RAW_DIR)
    if folder != config.INBOX_FOLDER:
        root /= hashlib.sha1((folder or 'INBOX').encode('utf-8')).hexdigest()[:10]
    return root / f'{int(uid)}.eml'


def _object_path(digest):
    return Path(config.RAW_DIR, 'objects', digest[:2], digest)


def _regular(path):
    """Only inspect ordinary files in the current account, never a link target."""
    root = Path(config.RAW_DIR)
    try:
        if not path.is_relative_to(root) or '..' in path.parts:
            return None
        if path.resolve(strict=True) != root.resolve() / path.relative_to(root):
            return None
        info = path.lstat()
        return info if stat.S_ISREG(info.st_mode) else None
    except (ValueError, OSError, RuntimeError):
        return None


def _digest(path):
    with path.open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()


def _matches(path, size, digest):
    info = _regular(path)
    try:
        return info and info.st_size == size and _digest(path) == digest
    except OSError:
        return False


def save_original(uid, raw, folder):
    """Reuse verified portable objects, even across folders and changed UIDs."""
    if Path(config.RAW_DIR, 'objects').is_dir():
        digest = hashlib.sha256(raw).hexdigest()
        path = _object_path(digest)
        if _matches(path, len(raw), digest):
            return str(path)

    path = _uid_path(folder, uid)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.parent.resolve() != Path(config.RAW_DIR).resolve() / path.parent.relative_to(config.RAW_DIR):
        raise ValueError('原文路径不在当前邮箱数据目录')
    # A UID can be reused after UIDVALIDITY changes. An old path may still
    # belong to a local archive or have another name in a restored backup.
    try:
        stream = path.open('xb')
    except FileExistsError:
        digest = hashlib.sha256(raw).hexdigest()
        if _matches(path, len(raw), digest):
            return str(path)
        path = path.with_name(f'{int(uid)}-{digest}.eml')
        if _matches(path, len(raw), digest):
            return str(path)
        stream = path.open('xb')
    try:
        with stream:
            stream.write(raw)
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return str(path)


def matching_archive(c, record):
    """Same Message-ID alone cannot prove that two available originals match."""
    folder = record['folder']
    mid = str(record.get('message_id') or '').strip()
    incoming = record.get('raw_path')
    # Legacy local records can have nonnumeric identifiers. Only a positive
    # IMAP UID can claim a migrated original.
    if not (mid or incoming) or not re.fullmatch(r'[1-9][0-9]*', str(record['uid'])):
        return None
    candidates = c.execute(
        "SELECT id,raw_path FROM emails WHERE is_local_archive=1 AND folder=? AND "
        "message_id=? AND status!='local_archive' AND coalesce(cleanup_hold,'')='' ORDER BY id",
        (folder, mid),
    )
    digest = record.get('_purge_digest')
    fallback = None
    for row in candidates:
        saved = row['raw_path']
        if not saved or not incoming:
            # A cache-only package (or a metadata-only upsert) has no
            # original to compare. Prefer exact matches over the fallback.
            if mid and fallback is None:
                fallback = row
            continue
        if saved == incoming:
            return row
        old, new = Path(saved), Path(incoming)
        before, after = _regular(old), _regular(new)
        if before and after and before.st_size == after.st_size:
            try:
                digest = digest or _digest(new)
                if _digest(old) == digest:
                    return row
            except OSError:
                continue
    return fallback


def release_download(path, folder, uid, retained):
    """Only release a duplicate server download after the rebind has committed."""
    from .trash_purge import discard_raw
    path, retained = Path(path), Path(retained)
    if not _regular(path) or not _regular(retained):
        return
    if path != _uid_path(folder, uid) and not (
            path.parent == Path(config.RAW_DIR) and re.fullmatch(r'(automatic|recovered)-[0-9a-f]{32}\.eml', path.name)):
        return
    try:
        # discard_raw rechecks the digest, file identity and references under
        # a writer lease. The pre-existing archive and backup paths stay put.
        discard_raw(str(path), _digest(retained))
    except (OSError, ValueError, sqlite3.Error) as exc:
        log.warning('重复下载原文保留以便稍后检查 (%s)', type(exc).__name__)


def _identity(info):
    return info and (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_nlink)


def _link_copy(source, target, info, old):
    # Never unlink the legacy object first. Unsupported file systems,
    # interrupted work and failed renames leave both originals accessible.
    if _identity(_regular(source)) != _identity(info) or _identity(_regular(target)) != _identity(old):
        return
    temp = target.with_name('.link-' + uuid.uuid4().hex)
    os.link(source, temp)
    try:
        linked = _identity(_regular(temp))
        if linked == (*_identity(info)[:-1], 2) and _identity(_regular(target)) == _identity(old):
            os.replace(temp, target)
    finally:
        temp.unlink(missing_ok=True)


def _compact_batch(c, pairs):
    # One reference scan for the whole batch. Hashing the original files
    # before taking the writer lease keeps even a large inbox responsive.
    c.execute('BEGIN IMMEDIATE')
    paths = [str(target) for _, _, target, _, _ in pairs]
    placeholders = ','.join('?' for _ in paths)
    referenced = {row[0] for table in ('emails', 'trash_tombstones')
                  for row in c.execute(f'SELECT raw_path FROM {table} WHERE raw_path IN ({placeholders})', paths)}
    for email_id, source, target, info, old in pairs:
        if str(target) in referenced:
            continue
        if c.execute('SELECT 1 FROM emails WHERE id=? AND raw_path=? AND is_local_archive=0 AND remote_missing=0',
                     (email_id, str(source))).fetchone():
            _link_copy(source, target, info, old)


def compact_legacy_copies():
    """One bounded pass per startup for accounts migrated by older builds."""
    from . import db
    if not Path(config.RAW_DIR, 'objects').is_dir():
        return
    key = 'portable_copy_repair_v1'
    try:
        with db.conn(notify=False) as c:
            cursor = c.execute('SELECT value FROM runtime_settings WHERE key=?', (key,)).fetchone()
            if cursor and cursor[0] == 'done':
                return
            rows = c.execute(
                "SELECT id,folder,uid,raw_path FROM emails WHERE id>? AND uid>0 AND typeof(uid)='integer' AND is_local_archive=0 "
                "AND remote_missing=0 AND processing_complete=1 ORDER BY id LIMIT 513",
                (int(cursor[0]) if cursor else 0,),
            ).fetchall()
            checked, pairs, last = 0, [], 0
            for row in rows[:512]:
                last = row['id']
                source = _uid_path(row['folder'], row['uid'])
                if row['raw_path'] != str(source):
                    continue
                info = _regular(source)
                if not info or info.st_nlink != 1:
                    continue
                digest = _digest(source)
                target = _object_path(digest)
                old = _regular(target)
                if old and old.st_nlink == 1 and old.st_size == info.st_size and _digest(target) == digest:
                    pairs.append((last, source, target, info, old))
                checked += info.st_size
                if checked >= 256 * 1024**2:
                    break
            if pairs:
                _compact_batch(c, pairs)
            checkpoint = 'done' if not rows or last == rows[-1]['id'] else str(last)
        db.set_runtime_setting(key, checkpoint)
    except (OSError, sqlite3.Error, ValueError) as exc:
        # Optional maintenance must never interrupt mail synchronization.
        log.warning('迁移原文空间整理未完成 (%s)', type(exc).__name__)
