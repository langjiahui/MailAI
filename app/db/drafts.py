"""草稿箱与发件记录（含附件解码）。"""
import json
import secrets
from contextlib import nullcontext
from datetime import datetime

from .core import conn
from .trash import queue_trash


def _draft_files(c, attachments, draft_id, expected_revision):
    """Resolve immutable files against this revision of this account's draft only."""
    existing = set()
    if draft_id:
        existing = {row[0] for row in c.execute(
            'SELECT file_ref FROM draft_attachment_files WHERE draft_id=?', (draft_id,))}
    previous = {}
    if existing and expected_revision is not None:
        row = c.execute('SELECT attachments_json FROM drafts WHERE id=? AND revision=?',
                        (draft_id, expected_revision)).fetchone()
        if row:
            previous = {item['draft_file_ref']: item for item in json.loads(row[0] or '[]')
                        if item.get('draft_file_ref') in existing}
    metadata, uploads = [], []
    for item in attachments:
        item = dict(item)
        if 'draft_file_ref' in item:
            # A reference cannot override metadata, move between drafts or be
            # repeated to amplify the size of a previously saved file.
            ref = item['draft_file_ref']
            if len(item) != 1 or not isinstance(ref, str) or ref not in previous:
                raise ValueError('草稿已在其他窗口更新；当前文字仍保留，请复制后重新打开最新草稿')
            item = previous.pop(ref)
            existing.remove(ref)
        elif isinstance(item.get('data_base64'), str):
            item['draft_file_ref'] = secrets.token_hex(16)
            uploads.append((item['draft_file_ref'], item.pop('data_base64')))
        metadata.append(item)
    return metadata, uploads, existing


def save_draft(data: dict, draft_id: int | None = None, *, document_reply_key: str | None = None,
               expected_revision=None, strict=False, return_revision=False, connection=None,
               return_file_refs=False):
    now = datetime.now().isoformat(timespec="seconds")
    fields = ("to_addr", "cc_addr", "bcc_addr", "subject", "body_html", "attachments_json",
              "reply_to_email_id", "mode", "in_reply_to", "references_header", "source_draft_email_id", "send_at", "followup_days", "followup_at",
              "writing_sample")
    data = dict(data)
    if data.get('collection_ref') is not None:
        from .. import config
        if data['collection_ref'].get('account_id') != str(getattr(config, 'ACCOUNT_ID', '') or ''):
            raise ValueError('催交草稿需使用原任务的邮箱')
    data["references_header"] = data.get("references", "")
    data['send_at'] = data.get('send_at') or ''
    data['followup_days'] = data.get('followup_days') or 0
    data['followup_at'] = data.get('followup_at') or ''
    with (nullcontext(connection) if connection is not None else conn()) as c:
        if connection is None:
            c.execute('BEGIN IMMEDIATE')
        from ..writing_memory import encode_baseline
        data['writing_sample'] = encode_baseline(c, data.get('writing_sample'))
        metadata, uploads, removed = _draft_files(c, data.get('attachments') or [], draft_id, expected_revision)
        data['attachments_json'] = json.dumps(metadata, ensure_ascii=False)

        def finish(saved_id, revision):
            # Commit file contents with the draft. Subject and body edits leave
            # the large SQLite values completely untouched.
            if removed:
                c.executemany('DELETE FROM draft_attachment_files WHERE draft_id=? AND file_ref=?',
                              ((saved_id, ref) for ref in removed))
            if uploads:
                c.executemany('INSERT INTO draft_attachment_files(draft_id,file_ref,data_base64) VALUES(?,?,?)',
                              ((saved_id, ref, content) for ref, content in uploads))
            if return_file_refs:
                return saved_id, revision, [item.get('draft_file_ref') for item in metadata]
            return (saved_id, revision) if return_revision else saved_id

        values = [data.get(k) for k in fields]
        if draft_id:
            if strict and c.execute("SELECT 1 FROM outbox WHERE status IN ('queued','sending','unknown') AND json_extract(payload,'$.id')=?", (draft_id,)).fetchone():
                raise ValueError('草稿已有发送任务，请先取消发送或核对结果')
            current = c.execute('SELECT revision,collection_ref FROM drafts WHERE id=?', (draft_id,)).fetchone()
            if current and data.get('collection_ref') is not None and json.loads(current['collection_ref'] or 'null') != data['collection_ref']:
                raise ValueError('请重新核对提交情况')
            if strict and not current:
                raise ValueError('草稿已发送或删除，请重新打开')
            if current and expected_revision is not None and current['revision'] != expected_revision:
                raise ValueError('草稿已在其他窗口更新；当前文字仍保留，请复制后重新打开最新草稿')
            c.execute(
                "UPDATE drafts SET to_addr=?,cc_addr=?,bcc_addr=?,subject=?,body_html=?,attachments_json=?,"
                "reply_to_email_id=?,mode=?,in_reply_to=?,references_header=?,source_draft_email_id=?,send_at=?,followup_days=?,followup_at=?,writing_sample=?,updated_at=?,document_reply_key=NULL,revision=revision+1 WHERE id=?",
                (*values, now, draft_id),
            )
            if c.execute("SELECT changes() AS n").fetchone()["n"]:
                return finish(draft_id, current['revision']+1)
        if document_reply_key:
            cur = c.execute(
                "INSERT OR IGNORE INTO drafts(to_addr,cc_addr,bcc_addr,subject,body_html,attachments_json,reply_to_email_id,mode,in_reply_to,references_header,source_draft_email_id,send_at,followup_days,followup_at,writing_sample,created_at,updated_at,document_reply_key) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (*values, now, now, document_reply_key),
            )
            if cur.rowcount:
                return finish(cur.lastrowid, 1)
            existing = c.execute('SELECT id FROM drafts WHERE document_reply_key=?', (document_reply_key,)).fetchone()
            if existing:
                return existing['id']
            raise RuntimeError('无法保存回复草稿')
        cur = c.execute(
            "INSERT INTO drafts(to_addr,cc_addr,bcc_addr,subject,body_html,attachments_json,reply_to_email_id,mode,in_reply_to,references_header,source_draft_email_id,send_at,followup_days,followup_at,writing_sample,created_at,updated_at,collection_ref) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (*values, now, now,
                json.dumps(data['collection_ref'], sort_keys=True) if data.get('collection_ref') else None),
        )
        return finish(cur.lastrowid, 1)


def find_document_reply_draft(key: str):
    with conn() as c:
        row = c.execute('SELECT id FROM drafts WHERE document_reply_key=?', (key,)).fetchone()
    return row['id'] if row else None


def list_drafts():
    with conn() as c:
        rows = [dict(r) for r in c.execute(
            "SELECT id,to_addr,cc_addr,bcc_addr,subject,substr(body_html,1,1000) AS body_html,"
            "attachments_json,reply_to_email_id,mode,in_reply_to,references_header,"
            "source_draft_email_id,created_at,updated_at,revision,send_at,followup_days,followup_at FROM drafts ORDER BY updated_at DESC"
        ).fetchall()]
    for row in rows:
        row["references"] = row.get("references_header") or ""
        try: attachments = json.loads(row.pop("attachments_json") or "[]")
        except json.JSONDecodeError: row["attachments"] = []
        else:
            row["attachments"] = [{k: v for k, v in item.items() if k not in ("data_base64", "draft_file_ref")}
                                  for item in attachments if isinstance(item, dict)]
    return rows


def get_draft(draft_id: int, *, include_writing_sample=False, include_file_refs=False):
    with conn() as c:
        # Read metadata and bytes from one snapshot even during concurrent saves.
        c.execute('BEGIN')
        row = c.execute("SELECT * FROM drafts WHERE id=?", (draft_id,)).fetchone()
        if not row:
            return None
        result = dict(row)
        ref = result.pop('collection_ref', None)
        if ref:
            result['collection_ref'] = json.loads(ref)
        if not include_writing_sample:
            result.pop('writing_sample', None)
        result["references"] = result.get("references_header") or ""
        try: result["attachments"] = json.loads(result.pop("attachments_json") or "[]")
        except json.JSONDecodeError: result["attachments"] = []
        refs = []
        for item in result['attachments']:
            ref = item.pop('draft_file_ref', None)
            refs.append(ref)
            if ref is None:
                continue  # Older versions kept the bytes inline.
            file = c.execute('SELECT data_base64 FROM draft_attachment_files WHERE draft_id=? AND file_ref=?',
                             (draft_id, ref)).fetchone()
            if not file:
                raise ValueError('附件内容缺失，请下载核对后重新添加')
            item['data_base64'] = file[0]
        if include_file_refs:
            result['attachment_refs'] = refs
    return result


def complete_sent_draft(draft_id, *, connection=None):
    """Retire the claimed local draft and queue its server copy together."""
    if not draft_id:
        return
    with (nullcontext(connection) if connection is not None else conn()) as c:
        if connection is None:
            c.execute('BEGIN IMMEDIATE')
        source = c.execute(
            "SELECT e.id FROM drafts d JOIN emails e ON e.id=d.source_draft_email_id "
            "WHERE d.id=? AND e.status='draft'", (draft_id,)
        ).fetchone()
        if source:
            queue_trash([source[0]], delay_seconds=0, connection=c)
        c.execute("DELETE FROM drafts WHERE id=?", (draft_id,))


def delete_draft(draft_id: int):
    with conn() as c:
        c.execute("DELETE FROM drafts WHERE id=?", (draft_id,))


def create_sent_message(data: dict) -> int:
    now = datetime.now().isoformat(timespec="seconds")
    with conn() as c:
        cur = c.execute(
            "INSERT INTO sent_messages(message_id,from_addr,to_addr,cc_addr,bcc_addr,subject,body_html,attachments_json,status,created_at,writing_scene,writing_sample) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,COALESCE((SELECT writing_sample FROM drafts WHERE id=? AND subject=? AND body_html=?),''))",
            (data.get("message_id"), data.get("from_addr"), data.get("to_addr"),
             data.get("cc_addr"), data.get("bcc_addr"), data.get("subject"),
             data.get("body_html"), json.dumps(data.get("attachments") or [], ensure_ascii=False), "sending", now,
             'forward' if data.get('mode') == 'forward' else '', data.get('id'), data.get('subject'), data.get('body_html')),
        )
        record_id = cur.lastrowid
        if data.get('mode') != 'forward':
            c.execute('UPDATE sent_messages SET reply_to_email_id=?,in_reply_to=?,references_header=? WHERE id=?',
                      (data.get('reply_to_email_id'), data.get('in_reply_to') or '', data.get('references') or data.get('references_header') or '', record_id))
        from ..outbox import current_send_token
        if current_send_token.get():
            c.execute('UPDATE outbox SET result=? WHERE token=?', (json.dumps({'sent_record_id':record_id}), current_send_token.get()))
        return record_id


def finish_sent_message(record_id: int, *, ok: bool, error: str = "",
                        smtp_response: str = "", sent_folder: str = "", message_id: str = "",
                        delivery=None):
    with conn() as c:
        if delivery is not None:
            token, payload, result, raw = delivery
            record_acceptance(c, record_id, token, payload, result, raw)
            return
        c.execute(
            "UPDATE sent_messages SET status=?,error=?,smtp_response=?,sent_folder=?,sent_at=?,"
            "message_id=COALESCE(NULLIF(?,''),message_id) WHERE id=?",
            ("sent" if ok else "failed", error, smtp_response, sent_folder,
             datetime.now().isoformat(timespec="seconds") if ok else None, message_id, record_id),
        )
        if not ok:
            c.execute("UPDATE sent_messages SET writing_sample='' WHERE id=? AND writing_sample<>''", (record_id,))

        if ok and c.execute('SELECT 1 FROM sent_messages WHERE id=?', (record_id,)).fetchone():
            from ..companion_growth import safe_record
            safe_record('sent', key=f'sent:{record_id}', connection=c)


def record_acceptance(c, record_id, token, payload, result, raw):
    """Commit receipt, claim retirement and IMAP work together, never another SMTP attempt."""
    now = datetime.now()
    receipt = {**result, 'ok': True, 'sent_record_id': record_id}
    updated = c.execute(
        "UPDATE outbox SET status='sent',result=?,updated_at=? WHERE token=? AND status='sending'",
        (json.dumps(receipt, ensure_ascii=False), now.isoformat(), token),
    )
    if not updated.rowcount:
        return
    c.execute(
        "UPDATE sent_messages SET status='sent',error=?,smtp_response=?,sent_folder=?,sent_at=?,"
        "message_id=COALESCE(NULLIF(?,''),message_id) WHERE id=?",
        (result.get('warning', ''), 'partially accepted' if result.get('refused_recipients') else 'accepted',
         result.get('sent_folder', ''), now.isoformat(timespec='seconds'), result.get('message_id'), record_id),
    )
    complete_sent_draft(payload.get('id'), connection=c)
    if raw:
        # _deliver makes the job due immediately after merging final warnings.
        # A crash in QUIT still leaves a recoverable, acknowledged delivery.
        c.execute("INSERT INTO sent_archive_jobs(token,record_id,raw,due_at) VALUES(?,?,?,?)",
                  (token, record_id, raw, now.timestamp() + 60))
    from ..companion_growth import safe_record
    safe_record('sent', key=f'sent:{record_id}', connection=c)
    from ..sent_followups import register_for_receipt
    register_for_receipt(c, record_id, token, payload, receipt)
    result['warning'] = receipt.get('warning', '')


def synced_sent_ids(c, record_ids):
    """Map visible receipts to unique, visible sent copies in this account only."""
    if not record_ids:
        return {}
    return dict(c.execute("""
        WITH receipts AS (
            SELECT id, lower(trim(message_id)) AS mid FROM sent_messages
            WHERE id IN (SELECT value FROM json_each(?)) AND status='sent'
              AND local_deleted_at IS NULL AND trim(message_id)<>''
        ), copies AS (
            SELECT lower(trim(message_id)) AS mid, min(id) AS email_id FROM emails
            WHERE status='sent' AND remote_missing=0 AND coalesce(pending_action,'') NOT LIKE 'trash%'
              AND lower(trim(message_id)) IN (SELECT mid FROM receipts)
            GROUP BY lower(trim(message_id)) HAVING count(*)=1
        )
        SELECT receipts.id, copies.email_id FROM receipts JOIN copies USING (mid)
    """, (json.dumps(record_ids),)))


def list_sent_messages(limit: int = 500):
    with conn() as c:
        rows = [dict(r) for r in c.execute(
            "SELECT id,message_id,from_addr,to_addr,cc_addr,bcc_addr,subject,"
            "substr(body_html,1,1000) AS body_html,attachments_json,status,error,smtp_response,"
            "sent_folder,created_at,sent_at FROM sent_messages WHERE local_deleted_at IS NULL "
            "ORDER BY COALESCE(sent_at,created_at) DESC LIMIT ?", (max(1, min(limit, 500)),)
        ).fetchall()]
    for row in rows:
        try:
            attachments = json.loads(row.pop("attachments_json") or "[]")
        except json.JSONDecodeError:
            row["attachments"] = []
        else:
            row["attachments"] = [{k: v for k, v in item.items() if k != "data_base64"}
                                  for item in attachments if isinstance(item, dict)]
    return rows


def get_sent_message(record_id: int):
    with conn() as c:
        row = c.execute("SELECT * FROM sent_messages WHERE id=?", (record_id,)).fetchone()
        result = dict(row) if row else None
    if result:
        result.pop('writing_sample', None)
        result.pop('writing_scene', None)
        try:
            result["attachments"] = json.loads(result.get("attachments_json") or "[]")
        except json.JSONDecodeError:
            result["attachments"] = []
    return result


def get_sent_attachment(record_id: int, index: int, *, draft=False):
    """Decode an attachment from this account's persisted outgoing message."""
    import base64
    import binascii
    row = get_draft(record_id) if draft else get_sent_message(record_id)
    if not row or index < 0 or index >= len(row['attachments']):
        return None
    item = row['attachments'][index]
    if not isinstance(item, dict) or 'data_base64' not in item:
        return None
    try:
        payload = base64.b64decode(item['data_base64'], validate=True)
    except (ValueError, TypeError, binascii.Error):
        return None
    return {'name': str(item.get('filename') or item.get('name') or '附件'),
            'content_type': item.get('content_type') or 'application/octet-stream',
            'payload': payload, 'size': len(payload)}
