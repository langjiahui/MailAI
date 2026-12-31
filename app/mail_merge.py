"""Append-only merging of date selections. No live rows are updated."""
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import uuid

from . import config
from .mail_time import MAIL_DATE, local_timestamp


_MID = "trim(coalesce(message_id,''),' <>'||char(9,10,13))"


def _remember(target, row, raw):
    """Return true for a new identity, bridging cache-only and full archives."""
    def add(key):
        return bool(target.execute('INSERT OR IGNORE INTO merge_seen VALUES(?)', (key,)).rowcount)

    mid = (row['message_id'] or '').strip(' <>\t\n\r')
    if mid:
        return add('mid:' + mid)
    fields = ('from_addr', 'to_addr', 'cc_addr', 'subject', 'date', 'snippet', 'body_text', 'body_html', 'attachments')
    data = [row[k] or '' for k in fields if k in row.keys()]
    fingerprint = hashlib.sha256(json.dumps(data, ensure_ascii=False).encode()).hexdigest()
    cache_key = 'cached:' + fingerprint
    missing_key = 'missing:' + fingerprint
    if not raw or not raw.is_file():
        if not add(cache_key):
            return False
        add(missing_key)
        return True
    # Two different originals may legitimately share every cached field.
    # Only fall back to cached fields when one side lacks the original.
    with raw.open('rb') as stream:
        unique = add('raw:' + hashlib.file_digest(stream, 'sha256').hexdigest())
    add(cache_key)
    return unique and not target.execute('SELECT 1 FROM merge_seen WHERE identity=?', (missing_key,)).fetchone()


def _columns(c, table):
    return [r[1] for r in c.execute(f'PRAGMA table_info("{table}")')]


def _insert(c, table, values):
    # Keys come only from the destination schema.
    names = ','.join('"' + key.replace('"','""') + '"' for key in values)
    marks = ','.join('?' for _ in values)
    return c.execute(f'INSERT INTO "{table}" ({names}) VALUES ({marks})', list(values.values())).lastrowid


def _relations(source, target, inserted):
    """Only map dependents of new messages. Keep local tag definitions."""
    if not inserted:
        return
    for table in ('todos', 'url_chains', 'briefing_dismissed', 'work_context',
                  'attachment_text_index', 'attachment_fulltext_index', 'mail_identity_cache'):
        columns = set(_columns(source, table))
        if (table == 'attachment_fulltext_index' and
                {'email_id', 'attachment_index', 'digest', 'name', 'body', 'updated_at'} <= columns):
            # A new destination may never have searched attachments. Its
            # insert trigger populates FTS with the remapped local mail IDs.
            from .attachment_search_index import ensure_schema
            ensure_schema(target)
        keys = [k for k in _columns(target, table) if k in columns and k != 'id']
        if 'email_id' not in keys:
            continue
        with closing(source.execute(f'SELECT * FROM "{table}"')) as rows:
            for row in rows:
                new_id = inserted.get(row['email_id'])
                if new_id is not None:
                    values = {k:row[k] for k in keys}
                    values['email_id'] = new_id
                    _insert(target, table, values)
    if _columns(source, 'email_tags') and _columns(target, 'email_tags'):
        for row in source.execute('SELECT e.email_id,t.name,t.color FROM email_tags e JOIN mail_tags t ON t.id=e.tag_id'):
            new_id = inserted.get(row['email_id'])
            if new_id is None:
                continue
            target.execute('INSERT OR IGNORE INTO mail_tags(name,color) VALUES(?,?)', (row['name'], row['color']))
            target.execute('INSERT OR IGNORE INTO email_tags SELECT ?,id FROM mail_tags WHERE name=?',
                           (new_id, row['name']))


def merge(snapshot, staged_raw, directory, *, since=None, until=None):
    """The caller validated package ownership, dates, integrity and raw paths."""
    from . import system_settings as settings
    merged_db = os.path.join(directory, 'merged.db')
    settings._reserve_storage((directory, os.path.getsize(config.DB_PATH) + os.path.getsize(snapshot)))
    settings._copy_database(config.DB_PATH, merged_db)
    merged_raw = Path(directory, 'merged-raw')
    namespace = 'merged-' + uuid.uuid4().hex
    merged_raw.mkdir()
    destination = merged_raw / namespace
    inserted, moved = {}, {}
    skipped = 0
    stamp = local_timestamp(MAIL_DATE)
    filters, params = [], []
    for key, bound in (('>=', since), ('<=', until)):
        if bound:
            filters.append(f'{stamp} {key} datetime(?)')
            params.append(bound)
    query = 'SELECT * FROM emails' + (' WHERE ' + ' AND '.join(filters) if filters else '')
    with settings._sqlite_connection(snapshot) as source, settings._sqlite_connection(merged_db) as target:
        source.row_factory = target.row_factory = sqlite3.Row
        target.execute('CREATE TEMP TABLE merge_seen(identity TEXT PRIMARY KEY) WITHOUT ROWID')
        target.execute(f"""INSERT OR IGNORE INTO merge_seen
            SELECT 'mid:'||{_MID} FROM emails WHERE {_MID}<>''""")
        loaded_anonymous = False
        columns = set(_columns(source, 'emails'))
        waiting = set()
        if _columns(source, 'mail_relink_pending'):
            waiting = {r[0] for r in source.execute("SELECT email_id FROM mail_relink_pending")}
        keys = [k for k in _columns(target, 'emails') if k != 'id' and k in columns]
        uid = min(0, target.execute('SELECT MIN(uid) FROM emails').fetchone()[0] or 0)
        with closing(source.execute(query, params)) as rows:
            for row in rows:
                raw = None
                if row['raw_path']:
                    relative = Path(row['raw_path']).relative_to(config.RAW_DIR)
                    if '..' in relative.parts:
                        raise ValueError('备份原文路径无效')
                    raw = Path(staged_raw) / relative
                if not loaded_anonymous and not (row['message_id'] or '').strip(' <>\t\n\r'):
                    for existing in target.execute(f"SELECT * FROM emails WHERE {_MID}=''"):
                        path = Path(existing['raw_path']) if existing['raw_path'] else None
                        if path and not path.resolve().is_relative_to(Path(config.RAW_DIR).resolve()):
                            path = None
                        _remember(target, existing, path)
                    loaded_anonymous = True
                if not _remember(target, row, moved.get(raw, raw)):
                    skipped += 1
                    continue
                values = {k:row[k] for k in keys}
                # Never import source-side IDs, pending operations or notification leases.
                uid -= 1
                if uid < -2**63:
                    raise ValueError('迁移包邮件编号无效')
                values.update(uid=uid, is_local_archive=1, sender_profile_id=None, remote_missing=0,
                              cleanup_hold='', raw_path=None, notification_sent=1,
                              notification_claim='', notification_retry_at=0)
                for k in list(values):
                    if k.startswith('pending_'):
                        del values[k]
                if raw and (raw in moved or raw.is_file()):
                    if raw not in moved:
                        destination.mkdir(exist_ok=True)
                        moved[raw] = destination / f'{len(moved)}.eml'
                        os.replace(raw, moved[raw])
                    values['raw_path'] = str(Path(config.RAW_DIR) / namespace / moved[raw].name)
                inserted[row['id']] = _insert(target, 'emails', values)
                if 'is_local_archive' not in columns or not row['is_local_archive'] or row['id'] in waiting:
                    target.execute('INSERT OR IGNORE INTO mail_relink_pending(email_id) VALUES(?)',
                                   (inserted[row['id']],))
        _relations(source, target, inserted)
        if target.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
            raise ValueError('迁移包数据库校验失败')
    if not inserted and not skipped:
        raise ValueError('备份中没有所选日期范围内的邮件')
    safety = None
    if inserted:
        safety = settings.create_backup(include_raw=True, before_restore=True)['filename']
        settings._install_restored(merged_db, merged_raw, os.path.join(directory, 'no-companion'), ranged=True)
    return dict(ok=True, mode='merge', restored_count=len(inserted), emails=len(inserted),
                duplicates=skipped, safety_backup=safety, requires_resync=False)
