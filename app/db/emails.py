"""emails 表的读写：入库、列表、检索、状态与标记。"""
import json
from datetime import datetime

from .core import conn
from ..mail_originals import matching_archive, release_download
from ..mail_time import LOCAL_DAY, local_timestamp, MAIL_DATE


def upsert_email(e: dict) -> int:
    fields = (
        "uid", "folder", "message_id", "in_reply_to", "references_header", "thread_id",
        "thread_summary", "sender_profile_id", "subject", "from_addr", "from_name", "to_addr", "cc_addr", "recipient_names",
        "date", "snippet", "body_text", "body_html", "urls", "attachments", "attachment_analysis", "auth",
        "score", "verdict", "findings", "spam_score", "category", "priority", "summary",
        "llm_phishing", "llm_reasons", "status", "reviewed", "feedback", "feedback_note",
        "url_chain", "final_landing_domain", "final_landing_ip", "review_source",
        "recommended_status", "action_mode", "action_taken", "action_reason",
        "raw_path", "list_unsubscribe", "is_automated", "created_at", "arrival_kind", "processing_complete",
    )
    e = dict(e)
    e.setdefault("folder", "INBOX")
    supplied = set(e)
    for k in ("urls", "attachments", "attachment_analysis", "auth", "findings", "llm_reasons", "url_chain", "imap_flags", "recipient_names"):
        if k in e and not isinstance(e.get(k), str):
            object_default = k in {"auth", "recipient_names"}
            e[k] = json.dumps(e.get(k) or ({} if object_default else []), ensure_ascii=False)
    e.setdefault("created_at", datetime.now().isoformat(timespec="seconds"))
    fields = tuple(k for k in fields if k in e)
    duplicate = None
    placeholders = ",".join("?" for _ in fields)
    # REPLACE deletes the old row and assigns a new id, breaking source links.
    # Update only supplied data, retaining read/star state and original creation time.
    updates = [k for k in fields if k in supplied and k not in ("uid", "folder", "created_at")]
    conflict = ("DO UPDATE SET " + ",".join(f"{k}=excluded.{k}" for k in updates)) if updates else "DO NOTHING"
    with conn() as c:
        # Serialize the final import check with local purge commit. A sync that
        # began before deletion must not resurrect the row after it completes.
        from ..trash_purge import is_suppressed, content_digest
        c.execute('BEGIN IMMEDIATE')
        if is_suppressed(c, e['folder'], e['uid'], e.get('_purge_digest', ''), content_digest(e)):
            return 0
        was_present = c.execute('SELECT 1 FROM emails WHERE folder=? AND uid=?',
                                (e['folder'], e['uid'])).fetchone()
        if not was_present:
            imported = matching_archive(c, e)
            if imported:
                c.execute("UPDATE emails SET uid=?,is_local_archive=0,remote_missing=0 WHERE id=?",
                          (e["uid"], imported["id"]))
                was_present = True
                if imported['raw_path'] and 'raw_path' in e:
                    if e['raw_path'] and e['raw_path'] != imported['raw_path']:
                        duplicate = e['raw_path']
                    e['raw_path'] = imported['raw_path']
        c.execute(
            f"INSERT INTO emails({','.join(fields)}) VALUES({placeholders}) ON CONFLICT(folder,uid) {conflict}",
            [e[k] for k in fields],
        )
        row = c.execute(
            "SELECT id FROM emails WHERE folder=? AND uid=?",
            (e.get("folder", "INBOX"), e["uid"]),
        ).fetchone()
        # Changed message text or thread grouping must be embedded again by the next background pass.
        if row and supplied.intersection({"subject", "from_name", "from_addr", "to_addr", "summary", "snippet", "body_text", "thread_id"}):
            if c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='email_vectors'").fetchone():
                c.execute("DELETE FROM email_vectors WHERE email_id=?", (row["id"],))
            if c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='semantic_chunks'").fetchone():
                c.execute("DELETE FROM semantic_chunks WHERE email_id=?", (row["id"],))
        if row and not was_present:
            from .mail_tags import apply_to_email
            apply_to_email(c, row['id'], e)
            from ..triage_rules import apply_to_ingested_email
            apply_to_ingested_email(c, row['id'], e)
        if row and e.get('status') == 'sent' and e.get('review_source') == 'folder_sync':
            from .trash import queue_discovered_sent_copy
            queue_discovered_sent_copy(c, row['id'])
    if duplicate:
        release_download(duplicate, e['folder'], e['uid'], e['raw_path'])
    return row["id"]


def already_processed(folder: str, uid: int) -> bool:
    with conn() as c:
        from ..trash_purge import is_suppressed
        if is_suppressed(c, folder, uid):
            return True
        return c.execute(
            "SELECT 1 FROM emails WHERE folder=? AND uid=? AND processing_complete=1", (folder, uid)
        ).fetchone() is not None


def finish_email_processing(email_id: int, *, analyze=False, summarize=False):
    with conn() as c:
        c.execute("UPDATE emails SET processing_complete=1 WHERE id=?", (email_id,))
        row = c.execute("SELECT message_id,arrival_kind,status FROM emails WHERE id=?", (email_id,)).fetchone()
        if row and (analyze or summarize):
            # A crash cannot make the arrival durable without its analysis.
            c.execute("INSERT OR IGNORE INTO mail_enrichment_jobs(email_id,analyze,summarize,fresh) "
                      "VALUES(?,?,?,?)", (email_id, int(analyze), int(summarize), int(row['arrival_kind'] == 'new')))
        if row and row['arrival_kind'] == 'new' and row['status'] == 'inbox':
            from ..companion_growth import safe_record
            safe_record('received', key=row['message_id'] or f'email:{email_id}', connection=c)


def claim_mail_notification(email_id: int, *, now=None) -> str | None:
    import time
    import uuid
    now = time.time() if now is None else now
    token = uuid.uuid4().hex
    with conn() as c:
        claimed = c.execute(
            "UPDATE emails SET notification_claim=?,notification_retry_at=? "
            "WHERE id=? AND notification_sent=0 AND notification_retry_at<=? "
            "AND notification_claim<>'priority' "
            "AND processing_complete=1 AND arrival_kind='new' AND remote_missing=0",
            (token, now + 60, email_id, now),
        ).rowcount
        return token if claimed else None


def await_mail_priority(email_id: int, token: str) -> bool:
    """Transfer an important-only alert to a still-pending analysis, atomically."""
    with conn(notify=False) as c:
        return bool(c.execute(
            "UPDATE emails SET notification_claim='priority',notification_retry_at=0 "
            "WHERE id=? AND notification_claim=? AND priority IS NULL AND EXISTS "
            "(SELECT 1 FROM mail_enrichment_jobs WHERE email_id=? AND analyze=1)",
            (email_id, token, email_id),
        ).rowcount)


def finish_mail_notification(email_id: int, token: str, accepted: bool, *, now=None):
    import time
    now = time.time() if now is None else now
    with conn() as c:
        c.execute('UPDATE emails SET notification_sent=?,notification_claim=?,notification_retry_at=? '
                  'WHERE id=? AND notification_claim=?',
                  (int(accepted), '', 0 if accepted else now + 60, email_id, token))


def pending_mail_notifications(*, now=None, limit=5):
    import time
    now = time.time() if now is None else now
    with conn() as c:
        return [row['id'] for row in c.execute(
            "SELECT id FROM emails WHERE notification_sent=0 AND notification_retry_at>0 "
            "AND notification_retry_at<=? AND processing_complete=1 AND arrival_kind='new' "
            "AND remote_missing=0 ORDER BY notification_retry_at,id LIMIT ?", (now, limit))]


def count_history_imported(limit: int | None = None) -> int:
    """Local archive imports never consume the server AI or deep-scan window."""
    with conn() as c:
        row = c.execute(
            """SELECT COUNT(*) AS n FROM (
                SELECT 1 FROM emails WHERE is_local_archive=0 AND arrival_kind='history' LIMIT ?
            )""", (-1 if limit is None else max(0, limit),)
        ).fetchone()
        return int(row["n"] or 0)


def folder_uids(folder: str, *, processed_only: bool = False) -> set[int]:
    """A single mailbox snapshot, including generation-scoped purge markers."""
    with conn() as c:
        from ..trash_purge import suppressed_uids
        sql = "SELECT uid FROM emails WHERE folder=? AND uid>0 AND typeof(uid)='integer' AND is_local_archive=0"
        if processed_only:
            sql += " AND processing_complete=1"
        return suppressed_uids(c, folder) | {int(row["uid"]) for row in c.execute(sql, (folder,))}


def _decode_rows(rows, connection=None):
    out = []
    for r in rows:
        d = dict(r)
        for k in ("urls", "attachments", "attachment_analysis", "findings", "llm_reasons", "url_chain", "imap_flags", "recipient_names"):
            try:
                d[k] = json.loads(d.get(k) or "[]")
            except (TypeError, json.JSONDecodeError):
                d[k] = []
        try:
            d["auth"] = json.loads(d.get("auth") or "{}")
        except (TypeError, json.JSONDecodeError):
            d["auth"] = {}
        out.append(d)
    if out:
        from .mail_tags import annotate
        if connection is not None:
            annotate(connection, out)
        else:
            with conn() as c:
                annotate(c, out)
    return out


EMAIL_LIST_COLUMNS = (
    'id,uid,folder,message_id,thread_id,subject,from_addr,from_name,to_addr,date,'
    'snippet,summary,attachments,score,verdict,status,category,priority,reviewed,'
    'feedback,recommended_status,is_read,is_starred,is_favorite,is_local_archive,created_at,arrival_kind,pending_action,pending_error,handle_state,snoozed_until,followup_at,focus_override'
)


def mailbox_visibility(status, folder=None):
    if status == 'trash':
        return ("(pending_action IN ('trash','trash_copying','trash_copied','trash_locating','trash_local') "
                "OR (remote_missing=0 AND status='trash'))")
    if folder:
        # Opening a named server folder uses that folder's own contents.
        return "remote_missing=0"
    return "remote_missing=0 AND status IS NOT 'trash'"


def unread_mail_sql(user):
    """Match incoming unread rows without changing the server's Seen flag."""
    clause = "is_read=0 AND status NOT IN ('sent','draft')"
    owner = str(user or '').strip().lower()
    if not owner:
        return clause, []
    # A copy sent by the owner can also be filed in INBOX. The list renders
    # it as outgoing, even when the copy has no IMAP Seen flag.
    return clause + " AND lower(trim(coalesce(from_addr,'')))<>?", [owner]


def list_emails(status=None, verdict=None, days=7, limit=1000, folder=None, offset=0,
                metadata_only=False, list_view=False, tags=(), tag_mode="any", *, briefing=False):
    # Historical mail may be imported today. Lists and reports must follow the
    # message's real received date, not the local indexing timestamp.
    columns = ('id,thread_id,status,priority,from_addr,subject,date,verdict,score,feedback,reviewed,arrival_kind,created_at,pending_action,processing_complete'
               if metadata_only else EMAIL_LIST_COLUMNS if list_view else '*')
    if briefing:
        columns = ("id,status,priority,from_addr,from_name,subject,date,verdict,score,feedback,reviewed,"
                   "pending_action,processing_complete,is_automated,is_read,category,"
                   "substr(summary,1,2000) AS summary,substr(snippet,1,1000) AS snippet,"
                   "CASE WHEN json_valid(attachments) THEN json_array_length(attachments)>0 ELSE 0 END AS attachments")
    visibility = mailbox_visibility(status, folder)
    sql = f"SELECT {columns} FROM emails WHERE {visibility}"
    args = []
    if briefing:
        sql += (f" AND {LOCAL_DAY} BETWEEN date('now','localtime', ?) AND date('now','localtime')"
                " AND processing_complete=1 AND coalesce(pending_action,'') NOT LIKE 'trash%'")
        args.append(f"-{days-1} days")
    elif days != 9999:
        sql += f" AND {local_timestamp(MAIL_DATE)} >= datetime('now','localtime', ?)"
        args.append(f"-{days} days")
    if status == "favorites":
        sql += " AND is_favorite=1"
    elif status and status != "trash":
        sql += " AND status=?"
        args.append(status)
    if verdict:
        sql += " AND verdict=?"
        args.append(verdict)
    if folder:
        sql += " AND folder=?"
        args.append(folder)
    from .mail_tags import filter_sql
    tag_condition, tag_args = filter_sql(tags, tag_mode)
    sql += tag_condition
    args.extend(tag_args)
    order_date = local_timestamp(MAIL_DATE) if briefing else "date"
    sql += f" ORDER BY {order_date} DESC, id DESC LIMIT ? OFFSET ?"
    args.extend([limit, max(0, offset)])
    with conn() as c:
        rows = c.execute(sql, args).fetchall()
        return [dict(row) for row in rows] if metadata_only or briefing else _decode_rows(rows, connection=c)


def iter_emails(batch_size=25):
    """Keyset batches for startup repair; close each cursor before any writes."""
    with conn() as c:
        ceiling = c.execute('SELECT COALESCE(MAX(id),0) FROM emails').fetchone()[0]
    cursor = 0
    while cursor < ceiling:
        with conn() as c:
            rows = _decode_rows(c.execute(
                'SELECT * FROM emails WHERE remote_missing=0 AND id>? AND id<=? ORDER BY id LIMIT ?',
                (cursor, ceiling, max(1, min(batch_size, 100))),
            ).fetchall())
        if not rows:
            return
        cursor = rows[-1]['id']
        yield from rows


def notification_candidates(after_id: int):
    """Stream only new notification metadata, never historical bodies/attachments."""
    with conn() as c:
        rows = c.execute(
            "SELECT id,thread_id,status,priority,from_addr,verdict,score,feedback,reviewed "
            "FROM emails WHERE id>? AND remote_missing=0 AND "
            f"{local_timestamp(MAIL_DATE)} >= datetime('now','localtime','-2 days')",
            (after_id,),
        )
        for row in rows:
            yield dict(row)


def mailbox_revision(*, connection=None) -> dict:
    """Return a cheap token that changes when the visible local mailbox changes."""
    if connection is None:
        with conn() as c:
            return mailbox_revision(connection=c)
    row = connection.execute(
        "SELECT COUNT(*) AS total, COALESCE(MAX(id),0) AS latest_id, "
        "(SELECT value FROM mailbox_sequence WHERE id=1) AS sequence FROM emails WHERE remote_missing=0"
    ).fetchone()
    sequence = row["sequence"]
    total = int(row["total"] or 0)
    latest_id = int(row["latest_id"] or 0)
    return {"revision": f"{latest_id}:{total}:{sequence}", "latest_id": latest_id, "total": total}


def search_emails(terms: list[str], limit: int = 200, offset: int = 0,
                  list_view: bool = False, folder: str = "", status: str = "", criteria=None, tags=(), tag_mode="any") -> list[dict]:
    """在完整本地邮箱上执行参数化全文模糊检索，不受列表页 2000 封限制。"""
    cleaned = [str(term).strip().lower()[:80] for term in terms if str(term).strip()][:12]
    if not cleaned and not criteria and not folder and not status and not tags:
        return list_emails(days=9999, limit=limit, offset=offset, list_view=list_view)
    columns = EMAIL_LIST_COLUMNS + ',body_text' if list_view else '*'
    mailbox = (criteria or {}).get('mailbox')
    with conn() as c:
        from ..mail_search import predicate
        if criteria:
            from ..productivity import search_conditions
            condition, args, _, _ = search_conditions(criteria, connection=c)
            if mailbox == 'all':
                condition += " AND status NOT IN ('trash','spam','quarantine')"
            elif mailbox:
                condition += ' AND status=?'
                args.append('draft' if mailbox == 'drafts' else mailbox)
        else:
            condition, args = predicate(c, cleaned)
        if folder:
            condition += ' AND folder=?'
            args.append(folder)
        if status == 'favorites':
            condition += ' AND is_favorite=1'
        elif status and status != 'trash':
            condition += ' AND status=?'
            args.append(status)
        from .mail_tags import filter_sql
        tag_condition, tag_args = filter_sql(tags, tag_mode)
        condition += tag_condition
        args.extend(tag_args)
        visibility = mailbox_visibility('trash' if mailbox == 'trash' else status, folder)
        sql = f"SELECT {columns} FROM emails WHERE {visibility} AND {condition} ORDER BY date DESC,id DESC LIMIT ? OFFSET ?"
        args.extend([max(1, min(limit, 1000)), max(0, offset)])
        rows = _decode_rows(c.execute(sql, args).fetchall(), connection=c)
        from ..mail_search import match_preview
        for row in rows:
            if status == 'trash':
                row['status'] = 'trash'
            row['search_match'] = match_preview(row, cleaned) or (
                {'field':'from_name','text':row.get('from_name') or row.get('from_addr') or ''}
                if criteria and criteria.get('sender') else None)
            if list_view:
                row.pop('body_text', None)
        return rows


def correspondence_page(address: str, limit: int = 50, offset: int = 0) -> dict:
    """Count and page exact, locally visible correspondence in one snapshot."""
    from email.utils import getaddresses
    target = str(address or '').strip().casefold()
    limit, offset = max(1, min(int(limit), 100)), max(0, int(offset))
    items, total = [], 0
    if not target:
        return {'emails': items, 'total': total, 'has_more': False}
    with conn() as c:
        rows = c.execute(
            "SELECT id,date,from_addr,from_name,to_addr,subject,snippet,verdict,score,status "
            "FROM emails WHERE remote_missing=0 AND status!='trash' AND "
            "(lower(coalesce(from_addr,''))=? OR lower(coalesce(to_addr,'')) LIKE ?) "
            "ORDER BY date DESC,id DESC", (target, '%' + target + '%'))
        for row in rows:
            addresses = {value.strip().casefold() for _, value in getaddresses([row['to_addr'] or ''])}
            addresses.add(str(row['from_addr'] or '').strip().casefold())
            if target not in addresses:
                continue
            if offset <= total < offset + limit:
                items.append(dict(row))
            total += 1
    return {'emails': items, 'total': total, 'has_more': offset + len(items) < total}


def list_correspondence_emails(address: str, limit: int = 50) -> list[dict]:
    return correspondence_page(address, limit)['emails']


def list_attachments(limit: int = 500, offset: int = 0, query: str = "", kind: str = "all") -> list[dict]:
    """汇总本地邮件附件元数据，供附件中心检索与下载。"""
    result = []
    skipped = 0
    needle = query.strip().casefold()
    with conn() as c:
        rows = c.execute(
            "SELECT id,subject,from_addr,date,attachments,score,verdict,feedback,reviewed,status FROM emails "
            "WHERE remote_missing=0 AND attachments IS NOT NULL AND attachments NOT IN ('','[]') ORDER BY date DESC,id DESC"
        )
        for raw in rows:
            row = _decode_rows([raw], connection=c)[0]
            for index, item in enumerate(row.get("attachments") or []):
                if kind != 'all' and _attachment_kind(item) != kind:
                    continue
                if needle and not any(needle in str(value or "").casefold() for value in
                                      (item.get("name"), row.get("subject"), row.get("from_addr"))):
                    continue
                if skipped < offset:
                    skipped += 1
                    continue
                result.append({"email_id": row["id"], "index": index,
                               "name": item.get("name") or "未命名附件",
                               "content_type": item.get("content_type") or "application/octet-stream",
                               "size": item.get("size") or 0, "subject": row.get("subject") or "",
                               "from_addr": row.get("from_addr") or "", "date": row.get("date") or "",
                               "score": row.get("score") or 0, "verdict": row.get("verdict") or "clean",
                               "feedback": row.get("feedback"), "reviewed": row.get("reviewed"),
                               "status": row.get("status") or "inbox"})
                if len(result) >= limit:
                    return result
    return result


def _attachment_kind(item: dict) -> str:
    mime = str(item.get('content_type') or '').lower()
    name = str(item.get('name') or '').lower()
    ext = name.rsplit('.', 1)[-1] if '.' in name else ''
    if 'pdf' in mime or ext == 'pdf': return 'pdf'
    if 'spreadsheet' in mime or ext in ('xls', 'xlsx', 'csv', 'ods'): return 'sheet'
    if 'word' in mime or ext in ('doc', 'docx', 'odt', 'rtf', 'txt'): return 'document'
    if mime.startswith('image/') or ext in ('png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'): return 'image'
    if 'zip' in mime or ext in ('zip', 'rar', '7z', 'gz', 'tar'): return 'archive'
    return 'other'


def list_inline_attachment_candidates() -> list[dict]:
    """列出可能混入签名图片的历史邮件，供一次性元数据修复。"""
    patterns = ("%image/%", "%.jpg%", "%.jpeg%", "%.png%", "%.gif%", "%.webp%")
    with conn() as c:
        rows = c.execute(
            "SELECT id,raw_path,attachments FROM emails WHERE remote_missing=0 "
            "AND raw_path IS NOT NULL AND raw_path<>'' AND attachments IS NOT NULL "
            "AND attachments NOT IN ('','[]') AND (" +
            " OR ".join("lower(attachments) LIKE ?" for _ in patterns) + ")",
            patterns,
        ).fetchall()
    return _decode_rows(rows)


def update_attachment_metadata(email_id: int, attachments: list[dict]):
    with conn() as c:
        c.execute(
            "UPDATE emails SET attachments=? WHERE id=?",
            (json.dumps(attachments or [], ensure_ascii=False), email_id),
        )


def get_email(email_id: int):
    with conn() as c:
        rows = _decode_rows(c.execute("SELECT * FROM emails WHERE id=?", (email_id,)).fetchall(), connection=c)
    return rows[0] if rows else None


def get_email_by_folder_uid(folder: str, uid: int):
    with conn() as c:
        rows = _decode_rows(c.execute(
            "SELECT * FROM emails WHERE folder=? AND uid=?", (folder, uid)
        ).fetchall())
    return rows[0] if rows else None


def list_special_folder_emails(status: str, limit: int = 1000):
    """Historical server-side Sent/Drafts imported from IMAP folders."""
    if status not in ("sent", "draft"):
        return []
    with conn() as c:
        return _decode_rows(c.execute(
            "SELECT * FROM emails WHERE remote_missing=0 AND status=? ORDER BY date DESC,id DESC LIMIT ?",
            (status, max(1, min(limit, 5000))),
        ).fetchall())


def set_status(email_id: int, status: str, folder: str | None = None):
    with conn() as c:
        if folder:
            c.execute("UPDATE emails SET status=?, folder=? WHERE id=?", (status, folder, email_id))
        else:
            c.execute("UPDATE emails SET status=? WHERE id=?", (status, email_id))


def reconcile_folder(folder: str, present_uids: list[int]) -> int:
    """Hide messages removed elsewhere while retaining local evidence and todo links."""
    uids = list(dict.fromkeys(int(uid) for uid in present_uids))
    with conn() as c:
        before = c.execute(
            "SELECT COUNT(*) AS n FROM emails WHERE folder=? AND remote_missing=0", (folder,)
        ).fetchone()["n"]
        c.execute("UPDATE emails SET remote_missing=1 WHERE folder=? AND is_local_archive=0", (folder,))
        c.executemany("UPDATE emails SET remote_missing=0 WHERE folder=? AND uid=? AND COALESCE(pending_action,'')=''",
                      ((folder, uid) for uid in uids))
        after = c.execute(
            "SELECT COUNT(*) AS n FROM emails WHERE folder=? AND remote_missing=0", (folder,)
        ).fetchone()["n"]
    return max(0, before - after)


def set_remote_missing(email_id: int, value: bool = True):
    """Hide a server-removed row while preserving its local evidence and audit links."""
    with conn() as c:
        c.execute("UPDATE emails SET remote_missing=? WHERE id=? AND is_local_archive=0", (int(value), email_id))


def set_mail_state(email_id: int, *, is_read: bool | None = None,
                   is_starred: bool | None = None, folder: str | None = None,
                   uid: int | None = None):
    """更新邮件客户端状态；只修改明确传入的字段。"""
    sets, args = [], []
    for column, value in (("is_read", is_read), ("is_starred", is_starred)):
        if value is not None:
            sets.append(f"{column}=?")
            args.append(1 if value else 0)
    if folder is not None:
        sets.append("folder=?")
        args.append(folder)
    if uid is not None:
        sets.append("uid=?")
        args.append(uid)
    if not sets:
        return
    args.append(email_id)
    with conn() as c:
        c.execute(f"UPDATE emails SET {', '.join(sets)} WHERE id=?", args)


_SYNC_FLAGS = (
    "UPDATE emails SET is_read=CASE WHEN EXISTS(SELECT 1 FROM seen_sync_jobs "
    "WHERE email_id=emails.id) THEN is_read ELSE ? END,is_starred=? WHERE is_local_archive=0 AND "
)


def sync_mail_flags(email_id: int, *, is_read: bool, is_starred: bool):
    """Refresh server flags without overwriting a newer queued local read choice."""
    with conn() as c:
        c.execute(_SYNC_FLAGS + "id=?", (int(is_read), int(is_starred), int(email_id)))


def sync_folder_flags(folder: str, rows: list[tuple[int, bool, bool]]):
    """Update only confirmed flags. Each batch shares a single transaction."""
    if rows:
        with conn() as c:
            c.executemany(_SYNC_FLAGS + "folder=? AND uid=?",
                          ((int(seen), int(star), folder, uid) for uid, seen, star in rows))


def set_reviewed(email_id: int):
    with conn() as c:
        c.execute("UPDATE emails SET reviewed=1 WHERE id=?", (email_id,))


def update_llm(email_id: int, category=None, priority=None, summary=None,
               llm_phishing=None, llm_reasons=None):
    sets, args = [], []
    for col, val in (("category", category), ("priority", priority), ("summary", summary),
                     ("llm_phishing", llm_phishing)):
        if val is not None:
            sets.append(f"{col}=?")
            args.append(val)
    if llm_reasons is not None:
        sets.append("llm_reasons=?")
        args.append(json.dumps(llm_reasons, ensure_ascii=False))
    if not sets:
        return
    args.append(email_id)
    with conn() as c:
        c.execute(f"UPDATE emails SET {', '.join(sets)} WHERE id=?", args)


def frequent_sender_domains(limit=30):
    """历史邮件里的高频发件域名，用于仿冒检测白名单。"""
    with conn() as c:
        rows = c.execute(
            "SELECT lower(substr(from_addr, instr(from_addr,'@')+1)) AS d, COUNT(*) AS n "
            "FROM emails WHERE remote_missing=0 AND from_addr LIKE '%@%' "
            "GROUP BY d ORDER BY n DESC LIMIT ?",
            (limit,),
        ).fetchall()
        return [r["d"] for r in rows if r["d"]]


def record_feedback(email_id: int, feedback: str, note: str = ""):
    with conn() as c:
        c.execute("UPDATE emails SET feedback=?, feedback_note=? WHERE id=?",
                  (feedback, note, email_id))
