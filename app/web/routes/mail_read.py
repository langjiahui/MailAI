"""邮件读取：列表、搜索、详情、内嵌资源与附件。"""
import asyncio
import os
import sqlite3
from threading import Event
import re
import bleach

from typing import Literal
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from ... import db, pipeline, profiles, system_settings, threads
from ...parser import extract_attachment, extract_inline_resource, extract_rich_body, cc_from_raw_path
from ...security import campaigns, evidence, policy
from ..helpers import (annotate_list_identities, campaign_groups,
                       resolved_contact_name)

router = APIRouter()


class MailboxDiagnostic(BaseModel):
    model_config = {'extra': 'forbid'}
    stage: Literal['load','page','render','transition','page_error']
    code: Literal['REQUEST_TIMEOUT','AbortError','TypeError','RangeError','Error','HTTP_ERROR']
    milliseconds: int = Field(default=0, ge=0, le=300000)


@router.post('/api/mailbox/list-diagnostic')
def api_mailbox_diagnostic(payload: MailboxDiagnostic):
    import logging
    logging.getLogger(__name__).warning('Mailbox UI: stage=%s code=%s milliseconds=%d', payload.stage, payload.code, payload.milliseconds)
    return {'ok': True}


@router.get('/api/mailbox/list')
async def api_mailbox_list(request: Request, filters: str = Query(default='{}', max_length=6000), cursor: str = Query(default='', max_length=16000), limit: int = Query(default=200, ge=1, le=200), refresh: bool = False, around_id: int = 0,
                           window_pages: int = Query(default=0, ge=0, le=5), bases: str = Query(default='', max_length=164)):
    import json
    from ...mail_list import page, StalePage
    try:
        query = json.loads(filters)
        options = dict(cursor=cursor, limit=limit, refresh=refresh, around_id=around_id,
                       window_pages=window_pages, bases=bases)
        if not isinstance(query, dict) or not query.get('assistant_query'):
            return await run_in_threadpool(page, query, **options)
        cancelled = Event()
        job = asyncio.create_task(run_in_threadpool(page, query, **options, cancelled=cancelled))
        try:
            while not job.done():
                await asyncio.wait((job,), timeout=.08)
                if not job.done() and await request.is_disconnected():
                    cancelled.set()
                    break
            return await job
        except sqlite3.OperationalError:
            if cancelled.is_set():
                return Response(status_code=499)
            raise
        finally:
            cancelled.set()
    except StalePage as exc:
        raise HTTPException(409, str(exc), headers={'X-MailAI-List-Reset': '1'}) from exc
    except (ValueError, TypeError, OverflowError) as exc:
        raise HTTPException(400, '无效的列表筛选或分页位置') from exc


@router.get('/api/mailbox/list-revision')
def api_mailbox_list_revision(unified: bool = False):
    from contextlib import ExitStack
    from ...mail_list import _connections, _stamp
    with ExitStack() as stack:
        return {'revision': {account: _stamp(c) for account, _user, c in _connections(stack, {'unified': unified})}}

_QUOTE_TAGS = ('p', 'div', 'span', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'ul',
               'ol', 'li', 'blockquote', 'pre', 'code', 'table', 'thead', 'tbody',
               'tr', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'a')


def safe_quote_html(html: str) -> str:
    """Keep basic mail formatting without importing active/remote content into compose."""
    html = re.sub(r'<(script|style|iframe|object|svg)\b[^>]*>.*?</\1\s*>', '', html or '', flags=re.I | re.S)
    return bleach.clean(html, tags=_QUOTE_TAGS,
                        attributes={'a': ['href', 'title']},
                        protocols=['http', 'https', 'mailto'], strip=True)


@router.get("/api/emails")
def api_emails(status: str | None = None, verdict: str | None = None, days: int = 7,
               folder: str | None = None, offset: int = 0, tag: list[str] = Query(default=[], max_length=50), tag_mode: Literal["any", "all"] = "any"):
    emails = db.list_emails(status=status, verdict=verdict, days=days, folder=folder,
                            offset=offset, list_view=True, tags=tag if isinstance(tag,list) else (), tag_mode=tag_mode)
    annotate_list_identities(emails)
    for e in emails:  # 列表页不返回全文
        if status == "trash" and e.get("pending_action"):
            e["status"] = "trash"
        e.pop("body_text", None)
        e.pop("body_html", None)
    return emails


@router.get("/api/mailbox/revision")
def api_mailbox_revision():
    """Lightweight browser heartbeat used to reveal background-delivered mail."""
    import sqlite3
    revisions = []
    for account_id, account in system_settings._load_registry().get('accounts', {}).items():
        if not account.get('visible', True) or not os.path.isfile(account.get('db_path', '')):
            continue
        try:
            with system_settings._sqlite_connection(account['db_path']) as c:
                row = c.execute('SELECT COUNT(*),COALESCE(MAX(id),0) FROM emails WHERE remote_missing=0').fetchone()
                seq = c.execute('SELECT value FROM mailbox_sequence WHERE id=1').fetchone()[0]
            revisions.append(f'{account_id}:{row[0]}:{row[1]}:{seq}')
        except sqlite3.Error:
            continue
    return {**db.mailbox_revision(), 'revision': '|'.join(sorted(revisions)) or db.mailbox_revision()['revision'], "syncing": pipeline.is_fetch_running()}


# 必须在 /api/emails/{email_id} 之前注册，否则 search 会被当作数字 id 匹配。
@router.get("/api/emails/search")
def api_search_emails(q: str = "", limit: int = 1000, offset: int = 0, folder: str = "", status: str = "", tag: list[str] = Query(default=[], max_length=50), tag_mode: Literal["any", "all"] = "any"):
    bounded_limit = max(1, min(limit, 1000))
    from ...search_query import interpret_query
    try:
        parsed = interpret_query(q)
    except (ValueError, TypeError) as exc:
        raise HTTPException(400, str(exc)) from exc
    structured = parsed['structured']
    emails = db.search_emails(parsed['criteria']['terms'],
                              bounded_limit, offset=offset, list_view=True, folder=folder, status=status,
                              criteria=parsed['criteria'] if structured else None, tags=tag if isinstance(tag,list) else (), tag_mode=tag_mode)
    # Fast search is local and deterministic. AI retrieval is an explicit
    # assistant action offered by the empty-state UI.
    annotate_list_identities(emails)
    for item in emails:
        item.pop("body_text", None)
    return emails


@router.get('/api/mailbox/reference-status')
def api_reference_status(ids: list[int] = Query(min_length=1, max_length=100)):
    from app.reference_status import resolve
    with db.conn() as connection:
        return resolve(connection, ids)


@router.get('/api/mailbox/references')
def api_mailbox_references(ids: list[int] = Query(min_length=1, max_length=100)):
    with db.conn() as connection:
        rows = connection.execute(
            f"SELECT {db.EMAIL_LIST_COLUMNS} FROM emails WHERE remote_missing=0 "
            f"AND id IN ({','.join('?' for _ in ids)}) ORDER BY date DESC,id DESC", ids)
        items = db._decode_rows(rows.fetchall(), connection)
    annotate_list_identities(items)
    return items


@router.get("/api/attachments")
def api_attachments(limit: int = 500, offset: int = 0, q: str = "", kind: str = "all"):
    if kind not in ('all', 'pdf', 'sheet', 'document', 'image', 'archive', 'other'):
        raise HTTPException(400, '无效附件类型')
    return db.list_attachments(max(1, min(limit, 1000)), max(0, offset), q[:200], kind)


@router.get('/api/mailbox/counts')
def api_mailbox_counts():
    from ...mail_list import pending_relinks
    with db.conn() as c:
        c.execute("BEGIN")
        rows = c.execute("SELECT status,is_local_archive,COUNT(*) AS n FROM emails WHERE remote_missing=0 GROUP BY status,is_local_archive").fetchall()
        totals, local = {}, {}
        for row in rows:
            key = row['status']
            totals[key] = totals.get(key, 0) + row['n']
            if row['is_local_archive']:
                local[key] = local.get(key, 0) + row['n']
        all_count = sum(totals.values()) - totals.get('trash', 0)
        receipts = c.execute("""SELECT COUNT(*) FROM sent_messages s
            WHERE s.local_deleted_at IS NULL AND (trim(COALESCE(s.message_id,''))='' OR lower(trim(s.message_id)) NOT IN (
                SELECT lower(trim(message_id)) FROM emails WHERE trim(COALESCE(message_id,''))<>''
                AND (status='trash' OR pending_action LIKE 'trash%' OR (remote_missing=0 AND status='sent'))))
            """).fetchone()[0]
        queued_outbox = c.execute("""SELECT COUNT(*) FROM outbox o
            WHERE o.status IN ('queued','sending')
            AND (json_extract(o.result,'$.sent_record_id') IS NULL
                 OR json_extract(o.result,'$.sent_record_id') NOT IN (SELECT id FROM sent_messages))
            """).fetchone()[0]
        totals['sent'] = totals.get('sent', 0) + receipts + queued_outbox
        return dict(totals=totals, local=local, all=all_count, pending_relinks=pending_relinks(c))


@router.get("/api/emails/{email_id}")
def api_email_detail(email_id: int):
    row = db.get_email(email_id)
    if not row:
        raise HTTPException(404, "邮件不存在")
    if row.get("cc_addr") is None:
        recovered_cc = cc_from_raw_path(row.get("raw_path"))
        if recovered_cc is not None:
            with db.conn() as connection:
                connection.execute('UPDATE emails SET cc_addr=? WHERE id=? AND cc_addr IS NULL', (recovered_cc, email_id))
            row["cc_addr"] = recovered_cc
    names = db.contact_display_names([row.get("from_addr"), row.get("to_addr"), row.get("cc_addr")], allow_raw=False)
    # Opening one legacy message may repair its own bounded header block, never
    # every original in the account. Manual contact names stay authoritative.
    from ...parser import recipient_names_from_raw_path, sender_name_from_raw_path
    from ...mail_headers import damaged_display_name
    for address, name in recipient_names_from_raw_path(row.get('raw_path') or '').items():
        if address not in names and not damaged_display_name(name):
            names[address] = {'name': name, 'source': 'header'}
    if damaged_display_name(row.get('from_name')):
        row['from_name'] = sender_name_from_raw_path(row.get('raw_path') or '', row.get('from_addr') or '') or row['from_name']
    resolved_name, _source = resolved_contact_name(row.get("from_addr"), row.get("from_name"), names)
    if resolved_name:
        row["from_name"] = resolved_name
    row["recipient_names"] = {address: item["name"] for address, item in names.items() if item.get("name")}
    row["findings"] = policy.present_findings(row.get("findings"))
    for attachment in row.get("attachment_analysis") or []:
        if isinstance(attachment, dict):
            attachment["findings"] = policy.present_findings(attachment.get("findings"))
    row["thread_context"] = threads.build_thread_context(row)
    row["sender_profile"] = profiles.get_profile_for_display(row.get("from_addr", ""))
    row["evidence_summary"] = evidence.summarize(row.get("findings"), row.get("score", 0))
    row["campaign"] = campaigns.for_email(email_id, campaign_groups(90)) if (
        row.get("verdict") in ("phishing", "suspicious") or int(row.get("score") or 0) >= 30
    ) else None
    cached_html = row.get("body_html") or ""
    from ...parser import looks_corrupted
    if not cached_html or "\ufffd" in cached_html or looks_corrupted(cached_html):
        recovered = extract_rich_body(row.get("raw_path"), email_id)
        if recovered and (not cached_html or
                recovered.count("\ufffd") < cached_html.count("\ufffd") or
                looks_corrupted(cached_html) and not looks_corrupted(recovered)):
            cached_html = recovered
    row["body_html"] = cached_html
    body_text = row.get('body_text') or ''
    if "\ufffd" in body_text or looks_corrupted(body_text):
        from ...parser import extract_plain_body
        recovered_text = extract_plain_body(row.get('raw_path'))
        if recovered_text and not looks_corrupted(recovered_text) and recovered_text.count("\ufffd") < body_text.count("\ufffd"):
            row['body_text'] = recovered_text
    row["body_encoding_warning"] = "\ufffd" in cached_html or "\ufffd" in (row.get('body_text') or '')
    row["quote_html"] = safe_quote_html(row["body_html"]) if row["body_html"] else ""
    row["has_rich_body"] = bool(row["body_html"])
    row["has_remote_images"] = bool(re.search(r'<img[^>]+src=["\']https?://', row["body_html"], re.I))
    return row


@router.get("/api/emails/{email_id}/progress")
def api_conversation_progress(email_id: int):
    from ...conversation_progress import build
    try:
        return build(email_id)
    except ValueError as error:
        raise HTTPException(404, str(error)) from error


@router.get('/api/emails/{email_id}/output')
def api_email_output(email_id: int, language: Literal['zh-CN', 'en'] = 'zh-CN', source: Literal['email', 'sent'] = 'email'):
    from ...mail_output import preview
    try:
        return preview(email_id, language, source)
    except ValueError as error:
        raise HTTPException(404 if str(error) == '邮件不存在' else 409, str(error)) from error


@router.get('/api/emails/{email_id}/original')
def api_email_original(email_id: int, source: Literal['email', 'sent'] = 'email', revision: str = Query(default='', max_length=64, pattern=r'^(?:[0-9a-f]{64})?$')):
    import hmac
    from ...mail_output import original, original_revision
    from fastapi.responses import FileResponse
    try:
        path, name = original(email_id, source)
        if revision and not hmac.compare_digest(revision,original_revision(path)):
            raise HTTPException(409, '原始邮件不可用或已变化，请重新打开邮件。')
    except (ValueError, FileNotFoundError) as error:
        raise HTTPException(404, str(error)) from error
    return FileResponse(path, media_type='message/rfc822', filename=name)


@router.get('/api/emails/{email_id}/pdf')
def api_email_pdf(email_id: int, language: Literal['zh-CN', 'en'] = 'zh-CN', source: Literal['email', 'sent'] = 'email'):
    from urllib.parse import quote
    from ...browser_mail_pdf import render_pdf
    from ...mail_output import snapshot
    try:
        output = snapshot(email_id, language, source)
        pdf = render_pdf(output['document'])
    except ValueError as error:
        raise HTTPException(404 if str(error) == '邮件不存在' else 409, str(error)) from error
    name = quote(output['filename'] + '.pdf')
    return Response(pdf, media_type='application/pdf', headers={'Content-Disposition': f"attachment; filename*=UTF-8''{name}", 'Cache-Control': 'no-store'})


@router.get("/api/emails/{email_id}/inline/{inline_index}")
def api_inline_resource(email_id: int, inline_index: int):
    row = db.get_email(email_id)
    if not row:
        raise HTTPException(404, "邮件不存在")
    item = extract_inline_resource(row.get("raw_path"), inline_index)
    if not item:
        raise HTTPException(404, "内嵌资源不存在")
    return Response(content=item["payload"], media_type=item["content_type"], headers={
        "Cache-Control": "private, max-age=3600", "Content-Length": str(item["size"]),
    })


@router.get("/api/emails/{email_id}/attachments/{att_index}/preview")
def api_preview_attachment(email_id: int, att_index: int, page: int = 0, sheet: str = "", row: int = 0, member: str = ""):
    from ...attachment_preview import preview_attachment
    mail_row = db.get_email(email_id)
    if not mail_row:
        raise HTTPException(404, "邮件不存在")
    att = extract_attachment(mail_row.get("raw_path"), att_index)
    if not att:
        raise HTTPException(404, "附件不存在或已删除")
    return preview_attachment(att, page=page, sheet=sheet, row=row, member=member)


@router.get("/api/emails/{email_id}/attachments/{att_index}")
def api_download_attachment(email_id: int, att_index: int):
    row = db.get_email(email_id)
    if not row:
        raise HTTPException(404, "邮件不存在")
    att = extract_attachment(row.get("raw_path"), att_index)
    if not att:
        raise HTTPException(404, "附件不存在或已删除")
    from urllib.parse import quote
    filename = quote(att["name"])
    return Response(
        content=att["payload"],
        media_type=att["content_type"],
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{filename}",
            "Content-Length": str(att["size"]),
        },
    )


@router.get("/api/senders/{sender}")
def api_sender_profile(sender: str):
    return profiles.get_profile_for_display(sender)
