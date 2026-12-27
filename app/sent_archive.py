"""Store accepted mail in Sent independently of SMTP. No path here can send mail."""
import json
import logging
import threading
import time
from datetime import datetime

from . import config, db, smtp_client
from .account_guard import start_account_thread

log = logging.getLogger(__name__)
_lock = threading.Lock()
_active = set()
_RETRY_DELAYS = (15, 120)
_ARCHIVE_WARNING = '邮件已被发送服务器接受，但服务器已发送归档失败；请勿重复发送。'


def _claim():
    with db.conn(notify=False) as c:
        c.execute('BEGIN IMMEDIATE')
        row = c.execute(
            "SELECT j.token,CASE WHEN s.local_deleted_at IS NULL THEN j.raw END AS raw,"
            "j.record_id,j.attempts,s.local_deleted_at,s.status,s.from_addr "
            "FROM sent_archive_jobs j LEFT JOIN sent_messages s ON s.id=j.record_id "
            "WHERE j.due_at<=? ORDER BY j.due_at,j.rowid LIMIT 1", (time.time(),)
        ).fetchone()
        if row and row['local_deleted_at']:
            # Keep the original MIME bytes until this exact deletion expires.
            # Restore marks an undo used before it clears the deletion flag, so
            # checking only unused operations could discard a concurrent undo.
            undo = c.execute("""
                SELECT u.expires_at FROM undo_operations u, json_each(u.payload,'$.after') item
                WHERE u.created_at>=? AND json_extract(item.value,'$.local_deleted_at')=?
                  AND json_extract(item.value,'$.id')=?
                ORDER BY u.rowid DESC LIMIT 1
            """, (row['local_deleted_at'], row['local_deleted_at'], row['record_id'])).fetchone()
            if undo and undo[0] >= datetime.now().isoformat():
                c.execute("UPDATE sent_archive_jobs SET due_at=? WHERE token=?",
                          (datetime.fromisoformat(undo[0]).timestamp(), row['token']))
            else:
                c.execute("DELETE FROM sent_archive_jobs WHERE token=?", (row['token'],))
        elif row:
            # Do not leave an overdue job waking the scheduler during an IMAP call.
            c.execute("UPDATE sent_archive_jobs SET due_at=? WHERE token=?", (time.time() + 120, row['token']))
        return row


def _finish(row, folder, failed):
    token = row['token']
    with db.conn() as c:
        if failed and row['attempts'] < len(_RETRY_DELAYS):
            c.execute("UPDATE sent_archive_jobs SET attempts=attempts+1,due_at=? WHERE token=?",
                      (time.time() + _RETRY_DELAYS[row['attempts']], token))
            return
        c.execute("DELETE FROM sent_archive_jobs WHERE token=?", (token,))
        if not failed and not folder:
            return
        current = c.execute("SELECT result FROM outbox WHERE token=? AND status='sent'", (token,)).fetchone()
        if not current:
            return
        result = json.loads(current[0])
        if failed:
            result['warning'] = (result.get('warning', '') + ' ' + _ARCHIVE_WARNING).strip()
            c.execute("UPDATE sent_messages SET error=? WHERE id=?", (result['warning'], row['record_id']))
        else:
            result['sent_folder'] = folder
            c.execute("UPDATE sent_messages SET sent_folder=? WHERE id=?", (folder, row['record_id']))
        c.execute("UPDATE outbox SET result=?,updated_at=?,warning_acknowledged=CASE WHEN ? THEN 0 "
                  "ELSE warning_acknowledged END WHERE token=?",
                  (json.dumps(result, ensure_ascii=False), datetime.now().isoformat(), failed, token))


def process_due():
    from .outbox import _process_lock
    with _process_lock(config.DB_PATH + '.sent-archive.lock') as owned:
        if not owned:
            return
        for _ in range(10):
            row = _claim()
            if not row:
                return
            if row['local_deleted_at']:
                continue  # Deferred or expired atomically in _claim.
            if row['status'] != 'sent':
                _finish(row, '', False)
                continue
            if (row['from_addr'] or '').casefold() != config.IMAP_USER.casefold():
                _finish(row, '', True)
                continue
            try:
                folder = smtp_client._archive_sent(row['raw'])
            except Exception:
                log.warning('已发送副本暂未归档，邮件不会重新发送')
                folder = ''
            _finish(row, folder, not folder)


def schedule():
    """Run at most one worker per account and two across the application."""
    key = config.DB_PATH

    def run():
        try:
            process_due()
        except Exception:
            log.exception('已发送副本后台归档暂不可用')
        finally:
            with _lock:
                _active.discard(key)

    try:
        with db.conn() as c:
            if not c.execute("SELECT 1 FROM sent_archive_jobs WHERE due_at<=? LIMIT 1", (time.time(),)).fetchone():
                return
        with _lock:
            if key in _active or len(_active) >= 2:
                return
            _active.add(key)
        try:
            return start_account_thread(run, name='mailai-sent-archive')
        except Exception:
            with _lock:
                _active.discard(key)
            raise
    except Exception:
        log.exception('已发送副本稍后重试归档')
