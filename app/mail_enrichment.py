"""Durable optional work for received mail. No IMAP access or notification replay."""
import logging
import os
import threading
import time
import uuid
from contextlib import contextmanager

from . import config, db, threads
from .account_context import use
from .account_guard import AccountBusy, guard
from .llm import analyze, client

log = logging.getLogger(__name__)
_MAX_WORKERS = 2
_EMAIL = """SELECT id,uid,thread_id,subject,message_id,from_addr,from_name,to_addr,date,
                   body_text,snippet,raw_path,processing_complete,remote_missing,cleanup_hold,
                   pending_action,is_local_archive,feedback,recommended_status,status,verdict,
                   review_source,category,priority,summary FROM emails WHERE id=?"""
_lock = threading.Lock()
_pending = {}  # One wake-up per database, without messages or credentials.
_active = set()
_workers = 0


@contextmanager
def _access():
    # Never block account changes on a remote model. A logout or restore may
    # replace the file during a request. Do not recreate or update that file.
    guard.acquire_work()
    try:
        try:
            same = os.path.samestat(config.ENRICHMENT_DB_STAT, os.stat(config.DB_PATH))
        except FileNotFoundError:
            same = False
        if not same:
            raise AccountBusy("邮箱账号不存在或已经退出")
        if config.ACCOUNT_ID:
            from .system_settings import _load_registry
            account = _load_registry().get('accounts', {}).get(config.ACCOUNT_ID)
            if account and (not account.get('visible', True)
                            or os.fspath(account['db_path']) != os.fspath(config.DB_PATH)):
                raise AccountBusy("邮箱账号不存在或已经退出")
        yield
    finally:
        guard.release()


def _claim():
    now = time.time()
    with db.conn(notify=False) as c:
        c.execute('BEGIN IMMEDIATE')
        row = c.execute('SELECT * FROM mail_enrichment_jobs WHERE due_at<=? '
                        'ORDER BY fresh DESC,due_at,email_id LIMIT 1', (now,)).fetchone()
        if not row:
            return None
        job = dict(row)
        job['claim'] = uuid.uuid4().hex
        # Cover all JSON attempts plus a thread summary. A dead process
        # leaves a bounded lease, and a late worker cannot commit twice.
        lease = 60 + 4 * min(300, max(1, config.LLM_TIMEOUT))
        c.execute('UPDATE mail_enrichment_jobs SET claim=?,due_at=? WHERE email_id=?',
                  (job['claim'], now + lease, job['email_id']))
        return job


def _eligible(row):
    return (row and row['processing_complete'] and not row['remote_missing']
            and not row['cleanup_hold'] and not row['pending_action']
            and not row['is_local_archive'] and not row['feedback']
            and row['status'] not in ('trash', 'deleted'))


def _commit(job, email, analysis, thread, summary, retry):
    key = (job['email_id'], job['claim'])
    with db.conn() as c:
        c.execute('BEGIN IMMEDIATE')
        if not c.execute('DELETE FROM mail_enrichment_jobs WHERE email_id=? AND claim=?', key).rowcount:
            return
        _apply(c, job, email, analysis, thread, summary, retry)
        # Wake the native retry worker after the priority is final. A fresh
        # claim will recheck the user's current preferences and read state.
        c.execute("UPDATE emails SET notification_claim='',notification_retry_at=1 "
                  "WHERE id=? AND notification_claim='priority' AND NOT EXISTS "
                  "(SELECT 1 FROM mail_enrichment_jobs WHERE email_id=? AND analyze=1)",
                  (job['email_id'], job['email_id']))


def _apply(c, job, email, analysis, thread, summary, retry):
    if not email:
        return
    current = c.execute(_EMAIL, (email['id'],)).fetchone()
    if not _eligible(current) or any(current[k] != email[k] for k in (
            'message_id', 'raw_path', 'from_addr', 'from_name', 'to_addr', 'date', 'subject', 'body_text', 'thread_id',
            'recommended_status', 'status', 'verdict', 'review_source')):
        return
    if analysis and all(current[k] is None for k in ('category', 'summary', 'priority')):
        c.execute('UPDATE emails SET category=?,priority=?,summary=? WHERE id=?',
                  (analysis['category'], analysis['priority'], analysis['summary'], email['id']))
        if analysis['todos']:
            db.refresh_generated_todos(email['id'], analysis['todos'], connection=c)
    if thread and summary:
        c.execute('UPDATE threads SET summary=? WHERE thread_id=? AND last_email_id=? AND summary IS ?',
                  (summary, thread['thread_id'], email['id'], thread['summary']))
    if retry and job['attempts'] < 2:
        # The model already retries in-process. Back off across polls and
        # never repeat a successful thread summary for a failed analysis.
        c.execute('INSERT INTO mail_enrichment_jobs(email_id,analyze,summarize,fresh,due_at,attempts) '
                  'VALUES(?,?,?,?,?,?)', (email['id'], int(job['analyze'] and not analysis),
                   int(job['summarize'] and not summary), job['fresh'],
                   time.time() + 60 * 5 ** job['attempts'], job['attempts'] + 1))


def _one():
    if not client.available():
        return False
    with _access():
        job = _claim()
        if not job:
            # Both email and thread summaries invalidate semantic vectors.
            # A single catch-up per drained queue covers a whole burst.
            from . import semantic
            semantic.schedule_missing()
            return False
        with db.conn(notify=False) as c:
            email = c.execute(_EMAIL, (job['email_id'],)).fetchone()
        if not _eligible(email):
            _commit(job, None, None, None, None, False)
            return True
        email = dict(email)
        job['analyze'] = (job['analyze'] and email['recommended_status'] == 'inbox'
                          and all(email[k] is None for k in ('category', 'summary', 'priority')))
    analysis = thread = summary = None
    retry = False
    try:
        if job['analyze']:
            analysis = analyze.work_analysis(email, cache_access=_access)
            retry = not analysis
        if job['summarize']:
            with _access():
                thread = db.get_thread(threads.get_thread_id(email))
                if thread and thread['last_email_id'] == email['id']:
                    context = threads.summary_context(thread['thread_id'], email)
                else:
                    context = []
            if context:
                summary = analyze.thread_summary(context)
            else:
                job['summarize'] = False
    except AccountBusy:
        raise
    except Exception:
        retry = True
        log.exception('邮件后台分析暂不可用 email_id=%s', email['id'])
    with _access():
        _commit(job, email, analysis, thread, summary, retry)
    return True


def _run():
    global _workers
    from .energy_scheduler import background_priority
    background_priority()
    while True:
        with _lock:
            path = next((p for p in _pending if p not in _active), None)
            if path is None:
                _workers -= 1
                return
            values = _pending.pop(path)
            _active.add(path)
        again = False
        try:
            with use(values):
                again = _one()
        except AccountBusy:
            pass
        except Exception:
            log.exception('邮件后台分析已暂停，下次同步时恢复')
        finally:
            with _lock:
                _active.discard(path)
                if again:
                    _pending.setdefault(path, values)  # Round-robin across accounts.


def schedule(*, recover=False):
    """Coalesce arrivals. Idle polls only wake a worker for a due job."""
    global _workers
    if not client.available():
        return
    try:
        path = config.DB_PATH
        if recover:
            with db.conn(notify=False) as c:
                if not c.execute('SELECT 1 FROM mail_enrichment_jobs WHERE due_at<=? LIMIT 1',
                                 (time.time(),)).fetchone():
                    return
        values = dict(ACCOUNT_ID=getattr(config, 'ACCOUNT_ID', ''), IMAP_USER=config.IMAP_USER, RAW_DIR=config.RAW_DIR,
                      DB_PATH=path, ENRICHMENT_DB_STAT=os.stat(path))
        with _lock:
            _pending[path] = values
            if path not in _active and _workers < _MAX_WORKERS:
                threading.Thread(target=_run, name='mail-enrichment', daemon=True).start()
                _workers += 1
    except Exception:
        log.exception('后台分析将在下次同步时恢复')
