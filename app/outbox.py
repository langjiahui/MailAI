"""Durable delayed sending. Uncertain SMTP outcomes are never auto-retried."""
import json
import os
import threading
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timedelta
from . import db
from .db.core import LEGACY_ACCEPTED

_active = set()
_lock = threading.Lock()
current_send_token = ContextVar('mailai_sending_token', default=None)


@contextmanager
def _process_lock(path: str):
    """Prevent two application processes from servicing one outbox."""
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    stream = open(path, "a+b")
    locked = False
    try:
        if os.name == "nt":
            import msvcrt
            # Windows denies reads of a byte locked by another process.
            # Inspect file size without touching the protected byte.
            if os.fstat(stream.fileno()).st_size == 0:
                stream.seek(0)
                stream.write(b"0")
                stream.flush()
            stream.seek(0)
            try:
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
                locked = True
            except OSError:
                pass
        else:
            import fcntl
            try:
                fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                locked = True
            except BlockingIOError:
                pass
        yield locked
    finally:
        if locked:
            try:
                if os.name == "nt":
                    import msvcrt
                    stream.seek(0)
                    msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(stream.fileno(), fcntl.LOCK_UN)
            except OSError:
                pass
        stream.close()


def draft_pending(draft_id):
    if not draft_id:
        return False
    with db.conn() as c:
        return bool(c.execute("SELECT 1 FROM outbox WHERE status IN ('queued','sending','unknown') AND json_extract(payload,'$.id')=? LIMIT 1", (draft_id,)).fetchone())


def check_collection_delivery(payload, *, connection=None):
    """Check again after any undo window or scheduled delay, before contacting SMTP."""
    ref = payload.get('collection_ref')
    if ref is None:
        return
    from . import smtp_client
    from .agent import tasks
    try:
        tasks.validate_collection_ref(ref, connection=connection)
    except Exception as exc:
        # No SMTP attempt has occurred. Keep the editable draft on any refresh error.
        raise ValueError('提交情况可能已变化，请回到原任务核对后重新起草') from exc
    envelope = smtp_client.normalize_recipient_fields(payload)
    if (not envelope['to_addr'] or envelope['cc_addr'] or envelope['bcc_addr']
            or [addr.casefold() for addr in envelope['recipients']] != [ref['address'].casefold()]):
        raise ValueError('催交收件人已变化，请回到原任务核对')


def enqueue(token, payload, delay=10):
    if not token or len(token) > 100:
        raise ValueError('缺少发送请求编号')
    now = datetime.now()
    if 'collection_ref' in payload and payload['collection_ref'] is None:
        payload = {k: v for k, v in payload.items() if k != 'collection_ref'}
    body = json.dumps(payload, ensure_ascii=False, sort_keys=True)
    with db.conn() as c:
        c.execute('BEGIN IMMEDIATE')
        old = c.execute('SELECT payload,status FROM outbox WHERE token=?', (token,)).fetchone()
        if not old and payload.get('id'):
            draft = c.execute('SELECT revision,collection_ref FROM drafts WHERE id=?', (payload['id'],)).fetchone()
            if not draft or (payload.get('expected_revision') is not None and draft['revision'] != payload['expected_revision']):
                raise ValueError('草稿已在其他窗口更新或已移除，请核对最新内容后发送')
            if json.loads(draft['collection_ref'] or 'null') != payload.get('collection_ref'):
                raise ValueError('请重新核对提交情况')
            pending = c.execute("SELECT token FROM outbox WHERE status IN ('queued','sending','unknown') AND json_extract(payload,'$.id')=?", (payload['id'],)).fetchone()
            if pending:
                raise ValueError('这份草稿已有发送任务，请先在任务与发件箱中撤销或确认发送结果')
            # A legacy client could leave an accepted draft behind. Saving it
            # again bumps its revision, so compare the actual submitted content.
            for previous in c.execute(f"""SELECT payload FROM outbox WHERE {LEGACY_ACCEPTED}
                    AND json_extract(payload,'$.id')=?""",
                    (payload['id'],)):
                accepted = json.loads(previous[0])
                if all((accepted.get(field) or '') == (payload.get(field) or '')
                       for field in ('to_addr', 'cc_addr', 'bcc_addr', 'subject', 'body_html', 'attachments')):
                    raise ValueError('这封邮件已发送，请勿重复发送')
        if not old:
            check_collection_delivery(payload, connection=c)
        if old and old['payload'] != body:
            raise ValueError('发送内容已变化，请重新创建发送任务')
        if old:
            prior = c.execute('SELECT due_at FROM outbox WHERE token=?', (token,)).fetchone()[0]
            due = datetime.fromisoformat(prior)
        else:
            if payload.get('followup_at'):
                from .productivity import local_time
                followup = datetime.fromisoformat(local_time(payload['followup_at'],future=True))
                base = datetime.fromisoformat(payload['send_at']) if payload.get('send_at') else now
                if base.tzinfo:
                    base = base.astimezone().replace(tzinfo=None)
                if followup <= base:
                    raise ValueError('跟进时间必须晚于计划发送时间')
            if payload.get('followup_at') and payload.get('followup_days'):
                raise ValueError('请只选择一种未回复提醒方式')
            due = now + timedelta(seconds=delay)
            if payload.get('send_at'):
                from .productivity import local_time
                due = datetime.fromisoformat(local_time(payload['send_at'], future=True))
                if due > now + timedelta(days=365):
                    raise ValueError('定时发送最多安排到一年内')
        c.execute("INSERT OR IGNORE INTO outbox(token,payload,status,due_at,created_at,updated_at) VALUES(?,?,'queued',?,?,?)",
                  (token, body, due.isoformat(), now.isoformat(), now.isoformat()))
    return {'ok': True, 'token': token, 'status': old['status'] if old else 'queued', 'delay': max(0, int((due-now).total_seconds())), 'scheduled': bool(payload.get('send_at')), 'due_at': due.isoformat()}


def reschedule(token, at):
    from .productivity import local_time
    due = local_time(at, future=True)
    if datetime.fromisoformat(due) > datetime.now() + timedelta(days=365):
        raise ValueError('定时发送最多安排到一年内')
    with db.conn() as c:
        c.execute('BEGIN IMMEDIATE')
        row = c.execute("SELECT payload FROM outbox WHERE token=? AND status='queued'", (token,)).fetchone()
        if not row:
            raise ValueError('任务已开始发送或已结束，不能修改时间')
        payload = json.loads(row['payload'])
        check_collection_delivery(payload, connection=c)
        if payload.get('followup_at') and datetime.fromisoformat(local_time(payload['followup_at'])) <= datetime.fromisoformat(due):
            raise ValueError('跟进时间必须晚于新的发送时间，请编辑邮件重新安排跟进')
        payload['send_at'] = due
        c.execute('UPDATE outbox SET due_at=?,payload=?,updated_at=? WHERE token=? AND status=\'queued\'', (due,json.dumps(payload,ensure_ascii=False,sort_keys=True),datetime.now().isoformat(),token))
        if payload.get('id'):
            c.execute('UPDATE drafts SET send_at=?,updated_at=?,revision=revision+1 WHERE id=?', (due,datetime.now().isoformat(),payload['id']))
    return {'ok':True, 'due_at':due}


def cancel(token):
    with db.conn() as c:
        c.execute("UPDATE outbox SET status='canceled',updated_at=? WHERE token=? AND status='queued'", (datetime.now().isoformat(), token))
        if not c.execute('SELECT changes()').fetchone()[0]:
            raise ValueError('邮件已开始发送，无法撤销；请查看发件箱状态')
    return {'ok': True}


def edit_queued(token):
    """Withdraw atomically before allowing edits; a claimed send cannot be edited."""
    with db.conn() as c:
        c.execute('BEGIN IMMEDIATE')
        row = c.execute("SELECT payload,due_at FROM outbox WHERE token=? AND status='queued'", (token,)).fetchone()
        if not row:
            raise ValueError('邮件已开始发送或已结束，无法编辑；请查看发件箱状态')
        payload = json.loads(row['payload'])
        draft_id = payload.get('id')
        if not draft_id or not c.execute('SELECT 1 FROM drafts WHERE id=?', (draft_id,)).fetchone():
            raise ValueError('原草稿不存在，无法编辑；发送任务仍保留')
        now = datetime.now().isoformat()
        c.execute("UPDATE outbox SET status='canceled',updated_at=? WHERE token=? AND status='queued'", (now, token))
        c.execute('UPDATE drafts SET send_at=?,updated_at=?,revision=revision+1 WHERE id=?', (payload.get('send_at') or '', now, draft_id))
    return {'ok': True, 'draft_id': draft_id}


def resolve(token, delivered):
    with db.conn() as c:
        c.execute("UPDATE outbox SET status=?,error=?,updated_at=? WHERE token=? AND status='unknown'",
                  ('sent' if delivered else 'failed', '用户已核对：已送达' if delivered else '用户已核对：未送达，可从草稿重新编辑', datetime.now().isoformat(), token))
        if not c.execute('SELECT changes()').fetchone()[0]:
            raise ValueError('仅待确认的发送记录可以人工确认')
        row = c.execute('SELECT result,payload FROM outbox WHERE token=?', (token,)).fetchone()
        record_id = json.loads(row['result'] or '{}').get('sent_record_id')
        if record_id:
            c.execute('UPDATE sent_messages SET status=?,error=?,sent_at=CASE WHEN ? THEN COALESCE(sent_at,created_at) ELSE sent_at END WHERE id=?',
                      ('sent' if delivered else 'failed', '用户已核对发送结果', delivered, record_id))
        if delivered:
            payload = json.loads(row['payload'])
            db.complete_sent_draft(payload.get('id'), connection=c)
            if record_id:
                from .sent_followups import register_for_receipt
                register_for_receipt(c, record_id, token, payload, json.loads(row['result'] or '{}'))
    db.add_audit_log(None, 'resolve_send_outcome', actor='user', reason='已送达' if delivered else '未送达', meta={'token': token})
    return {'ok': True}


def _public_item(row):
    row = dict(row)
    payload = json.loads(row.pop('payload'))
    result = json.loads(row['result'] or '{}')
    row['warning'] = result.get('warning') or ''
    row['needs_attention'] = row['status'] == 'sent' and bool(row['warning']) and not row['warning_acknowledged']
    row['sent_record_id'] = result.get('sent_record_id')
    row['refused_recipients'] = result.get('refused_recipients') or []
    row.update(subject=payload.get('subject'), to_addr=payload.get('to_addr'), draft_id=payload.get('id'))
    return row


def _safe_attachments(items):
    result = []
    for att in items or []:
        if isinstance(att, dict):
            name = str(att.get('filename') or att.get('name') or '')
            result.append({
                'filename': name,
                'name': name,
                'size': int(att.get('size') or 0),
                'content_type': str(att.get('content_type') or 'application/octet-stream'),
            })
    return result


def _outbox_mail_view(row, *, full=False):
    row = dict(row)
    payload = json.loads(row.get('payload') or '{}')
    result = json.loads(row.get('result') or '{}')
    body_html = str(payload.get('body_html') or '')
    return {
        'id': f"outbox:{row['token']}",
        'outbox_token': row['token'],
        '_outbox': True,
        'draft_id': payload.get('id'),
        'sent_record_id': result.get('sent_record_id'),
        'from_addr': payload.get('from_addr') or '',
        'to_addr': payload.get('to_addr') or '',
        'cc_addr': payload.get('cc_addr') or '',
        'bcc_addr': payload.get('bcc_addr') or '',
        'subject': payload.get('subject') or '',
        'body_html': body_html if full else body_html[:1000],
        'attachments': _safe_attachments(payload.get('attachments')),
        'status': row['status'],
        'scheduled': bool(payload.get('send_at')),
        'due_at': row.get('due_at') or '',
        'created_at': row.get('created_at') or '',
        'updated_at': row.get('updated_at') or '',
        'sent_at': row.get('created_at') or '',
        'error': row.get('error') or result.get('warning') or '',
    }


def pending_sent_items():
    with db.conn() as c:
        rows = c.execute(
            "SELECT * FROM outbox WHERE status IN ('queued','sending') ORDER BY created_at DESC"
        ).fetchall()
    return [_outbox_mail_view(row, full=False) for row in rows]


def detail(token):
    with db.conn() as c:
        row = c.execute('SELECT * FROM outbox WHERE token=?', (token,)).fetchone()
    return _outbox_mail_view(row, full=True) if row else None


def item(token):
    with db.conn() as c:
        row = c.execute('SELECT * FROM outbox WHERE token=?', (token,)).fetchone()
    return _public_item(row) if row else None


def items():
    with db.conn() as c:
        rows = [dict(row) for row in c.execute("SELECT * FROM outbox WHERE status IN ('queued','sending','failed','unknown') OR (status='sent' AND warning_acknowledged=0 AND COALESCE(json_extract(result,'$.warning'),'')<>'') OR token IN (SELECT token FROM outbox WHERE status NOT IN ('queued','sending','failed','unknown') ORDER BY created_at DESC LIMIT 200) ORDER BY created_at DESC")]
    return [_public_item(row) for row in rows]


def acknowledge_warning(token):
    with db.conn() as c:
        c.execute("UPDATE outbox SET warning_acknowledged=1,updated_at=? WHERE token=? AND status='sent' AND COALESCE(json_extract(result,'$.warning'),'')<>''", (datetime.now().isoformat(), token))
        if not c.execute('SELECT changes()').fetchone()[0]:
            raise ValueError('没有可确认的发送警告，请刷新发件箱')
    return {'ok': True}


def send_now(payload, send):
    """Direct/phone sends use the same durable claim as the desktop queue."""
    from . import config
    from uuid import uuid4
    with _process_lock(config.DB_PATH + '.outbox.lock') as owned:
        if not owned:
            raise ValueError('邮箱正在发送邮件，请稍后核对发件箱后重试')
        if payload.get('send_at'):
            raise ValueError('这份邮件有定时发送安排，请在发件箱中核对后发送')
        token = 'direct-' + uuid4().hex
        enqueue(token, payload, delay=0)
        with db.conn() as c:
            c.execute("UPDATE outbox SET status='sending' WHERE token=? AND status='queued'", (token,))
        result = _deliver(token, payload, send, raise_error=True)
    from . import sent_archive
    sent_archive.schedule()
    return result


def process(send):
    """Called within an account snapshot. Only one worker per database."""
    from . import config
    key = config.DB_PATH
    with _lock:
        if key in _active:
            return
        _active.add(key)
    try:
        with _process_lock(key + ".outbox.lock") as owns_process_lock:
            if not owns_process_lock:
                return
            _process_locked(send)
        from . import sent_archive
        sent_archive.schedule()
    finally:
        with _lock:
            _active.remove(key)


def _process_locked(send):
    with db.conn() as c:
        # A previous process may have died after the server accepted DATA.
        c.execute("UPDATE outbox SET status='unknown',error='上次发送中断，结果待确认；请核对已发送邮件后再处理' WHERE status='sending'")
        c.execute("UPDATE sent_messages SET status='unknown' WHERE id IN (SELECT json_extract(result,'$.sent_record_id') FROM outbox WHERE status='unknown')")
        tokens = [row[0] for row in c.execute("SELECT token FROM outbox WHERE status='queued' AND due_at<=? ORDER BY due_at,token LIMIT 10", (datetime.now().isoformat(),))]
    for token in tokens:
        with db.conn() as c:
            c.execute("UPDATE outbox SET status='sending',updated_at=? WHERE token=? AND status='queued' AND due_at<=?", (datetime.now().isoformat(), token, datetime.now().isoformat()))
            if not c.execute('SELECT changes()').fetchone()[0]:
                continue
            payload = json.loads(c.execute('SELECT payload FROM outbox WHERE token=?', (token,)).fetchone()[0])
        _deliver(token, payload, send)


def _deliver(token, payload, send, *, raise_error=False):
    result, error, status, failure = {}, '', 'sent', None
    context_token = current_send_token.set(token)
    try:
        check_collection_delivery(payload)
        result = send(payload)
    except Exception as exc:
        import smtplib
        failure = exc
        known = isinstance(exc, (smtplib.SMTPRecipientsRefused, smtplib.SMTPAuthenticationError, smtplib.SMTPDataError, ValueError)) or getattr(exc, 'status_code', 500) < 500
        status = 'failed' if known else 'unknown'
        error = str(exc)[:300] if known else '发送结果待确认，请先核对服务器已发送邮件，避免重复发送'
    finally:
        current_send_token.reset(context_token)
    with db.conn() as c:
        c.execute('BEGIN IMMEDIATE')
        stored = json.loads(c.execute('SELECT result FROM outbox WHERE token=?', (token,)).fetchone()[0] or '{}')
        result = {**stored, **(result or {})}
        if '_pending_receipt' in result:
            # A transient local failure after acceptance must not expose a
            # stale draft. Retry only the local transaction, under the claim.
            from .db.drafts import record_acceptance
            raw = result.pop('_pending_receipt')
            record_acceptance(c, stored['sent_record_id'], token, payload, result, raw)
        if status == 'sent':
            c.execute("UPDATE sent_archive_jobs SET due_at=0 WHERE token=?", (token,))
            if result.get('warning') and result.get('sent_record_id'):
                c.execute("UPDATE sent_messages SET error=? WHERE id=?", (result['warning'], result['sent_record_id']))
        if status == 'unknown' and result.get('sent_record_id'):
            c.execute("UPDATE sent_messages SET status='unknown',error=? WHERE id=?", (error, result['sent_record_id']))
        c.execute('UPDATE outbox SET status=?,result=?,error=?,updated_at=? WHERE token=?',
                  (status, json.dumps(result, ensure_ascii=False), error, datetime.now().isoformat(), token))
    if failure is not None and raise_error:
        raise failure
    return result
