"""Evidence boundaries shared by all mailbox tools."""

import json
import re

from .. import config, db, parser, productivity
from ..mail_time import local_timestamp


def files_allowed(question, enabled=True):
    """Apply the same per-turn opt-out before loading any automatic attachment evidence."""
    return enabled and not re.search(
        r"(?:不要|不用|别|不|无需|排除|忽略|跳过)(?:再)?(?:看|读|读取|打开|分析|参考|查看|包含|包括|使用|考虑)?(?:邮件)?附件|"
        r"(?:仅|只)(?:看|读|读取|分析|根据)(?:邮件)?正文|without attachments|body only",
        question, re.I,
    )


def wants_draft(question):
    return bool(
        re.search(r"草稿预览卡|帮我起草.*(?:回复|回信)|draft.*reply", question, re.I)
        and not re.search(r"别|不要|不用|不想|先不|无需|不需要|是否", question)
    )


def visible_ids(data):
    if isinstance(data, dict):
        if type(data.get("email_id")) is int:
            yield data["email_id"]
        for key in ("emails", "messages", "todos", "items", "results", "unmatched_files"):
            for row in data.get(key) or []:
                yield from visible_ids(row)


def cross_mail(question):
    text = re.sub(r"\s+", "", question)
    return bool(
        re.search(r"对比|比较|比对|相比|compare", text, re.I)
        and re.search(r"上个?月|上次|上周|去年|之前|此前|其他邮件|历史|以往|previous|lastmonth", text, re.I)
        and not re.search(
            r"仅|只(?:用|看|限|根据|分析|读|对比|比较|汇总)|这封(?:信|邮件)(?:内|里|中)|不要|别查|不查|only",
            text,
            re.I,
        )
    )


_FILE_RESULTS = {"untrusted_results", "untrusted_spreadsheet", "untrusted_document",
                 "untrusted_diff", "spreadsheet_overview"}


def _reduce_details(node, fields, minimum):
    """Shorten nested detail lists without moving the original page's start."""
    changed = False
    if isinstance(node, list):
        for item in node:
            changed |= _reduce_details(item, fields, minimum)
    elif isinstance(node, dict):
        for key, values in list(node.items()):
            if key in fields and isinstance(values, list) and len(values) > minimum:
                kept = max(minimum, len(values) // 2)
                node[key] = values[:kept]
                if key == "rows" and "returned_count" in node:
                    node["returned_count"] = kept
                    node["next_row_offset"] = node.get("row_offset", 0) + kept if kept else None
                elif key == "pages" and "returned_page_count" in node:
                    node["returned_page_count"] = kept
                    node["next_page_offset"] = node.get("page_offset", 0) + kept if kept else None
                changed = True
            elif isinstance(values, (dict, list)):
                changed |= _reduce_details(values, fields, minimum)
    return changed


def _shorten_file_text(node, limit):
    """Keep wide rows and long document hits identifiable when a single record is too long."""
    if isinstance(node, dict):
        for key, part in node.items():
            if key == "cells" and isinstance(part, dict):
                for column, cell in part.items():
                    if isinstance(cell, str) and len(cell) > limit:
                        part[column] = cell[:limit] + "…"
            elif key in {"text", "content"} and isinstance(part, str) and len(part) > limit:
                node[key] = part[:limit] + "…"
            elif key in {"excerpts", "notes"} and isinstance(part, list):
                node[key] = [s[:limit] + "…" if isinstance(s, str) and len(s) > limit else s for s in part]
            elif isinstance(part, (list, dict)):
                _shorten_file_text(part, limit)
    elif isinstance(node, list):
        for part in node:
            _shorten_file_text(part, limit)


def safe_result(value, budget):
    """Keep tool_call IDs and complete JSON records, including coverage metadata."""

    def encode(data):
        return json.dumps(data, ensure_ascii=False, separators=(",", ":"))

    encoded = encode(value)
    if len(encoded) <= budget:
        return encoded
    data = dict(value)
    if _FILE_RESULTS.intersection(data):
        # Detach nested records. Keep the source, totals and at least one result
        # per sheet for as long as possible, before reducing the number of sources.
        data = json.loads(encoded)
        data["truncated"] = True
        details = {"rows", "tail_sample_rows", "pages", "paragraphs", "slides", "comments", "revisions",
                   "added_rows", "removed_rows", "changed_rows", "manifest", "outline",
                   "matched_members", "inner_attachments", "excerpts", "notes"}
        for fields in (details, {"tables", "groups"}, {"headers", "sheets", "sheet_diffs", "untrusted_results"}):
            while _reduce_details(data, fields, 1):
                if len(encoded := encode(data)) <= budget:
                    return encoded
            if fields is details:
                for key in _FILE_RESULTS.intersection(data):
                    _shorten_file_text(data[key], 96)
                if len(encoded := encode(data)) <= budget:
                    return encoded
        # Some rows alone exceed the budget even after shortening long cells.
        # Return the verified totals in this case, without inventing a next page.
        _reduce_details(data, {"rows", "tail_sample_rows", "added_rows", "removed_rows", "changed_rows"}, 0)
    while len(encode(data)) > budget:
        data["truncated"] = True
        lists = [k for k, v in data.items() if isinstance(v, list) and v and k not in _FILE_RESULTS]
        if lists:
            key = max(lists, key=lambda k: len(encode(data[k])))
            data[key] = data[key][:-1]
            if key in {"emails", "items", "matches", "messages", "todos", "groups"} and "returned" in data:
                data["returned"] = len(data[key])
            if key == "emails" and "offset" in data:
                data["has_more"] = True
                data["next_offset"] = data["offset"] + len(data[key]) if data[key] else None
            continue
        fields = [k for k, v in data.items() if isinstance(v, str) and len(v) > 100]
        if not fields:
            return encode({"error": "Result exceeds the tool budget", "truncated": True})
        key = max(fields, key=lambda k: len(data[k]))
        data[key] = data[key][: len(data[key]) // 2]
        if key == "untrusted_content":
            data["next_offset"] = data.get("offset", 0) + len(data[key])
    return encode(data)


def _resolve_sent_page(c, rows):
    """Keep local deduplication/order, but expose the readable IMAP id when unambiguous."""
    local = {r["id"]: r for r in rows if r["kind"] == "sent"}
    if not local:
        return
    for record_id, email_id in db.synced_sent_ids(c, list(local)).items():
        local.pop(record_id).update(kind="email", id=email_id)
    # Never put attachments_json (which contains the file bytes) into tool results.
    for record_id, item in local.items():
        files = c.execute("""
            SELECT a.key, coalesce(json_extract(a.value,'$.filename'),json_extract(a.value,'$.name'),'附件'),
                   count(*) OVER ()
            FROM sent_messages s, json_each(CASE WHEN json_valid(s.attachments_json)
                THEN s.attachments_json ELSE '[]' END) a
            WHERE s.id=? AND a.type='object' AND typeof(a.key)='integer' ORDER BY a.key LIMIT 12
        """, (record_id,)).fetchall()
        count = files[0][2] if files else 0
        item.update(attachments=[dict(index=i, name=str(name)[:120]) for i, name, _ in files],
                    attachment_count=count, attachments_truncated=count > len(files))


def query(criteria, scope, *, group=None, limit=12, offset=0):
    """Share advanced search predicates and local/IMAP deduplication without workflow writes."""
    parts, params = [], []
    with db.conn() as c:
        c.create_function("mailai_visible_text", 1, lambda s: parser.strip_html(s or ""))
        for table, kind, when, _, condition, args, _, body in productivity._search_sources(
            c, criteria, allow_raw=False
        ):
            if scope is not None:
                if kind != "email":
                    continue
                # Selected synced copies must survive deduplication against an unselected local record.
                condition, args, _, body = productivity.search_conditions(
                    criteria, connection=c, allow_raw=False
                )
                condition += " AND remote_missing=0 AND id IN (SELECT value FROM json_each(?))"
                args.append(json.dumps(sorted(scope)))
                box = criteria.get("mailbox") or "all"
                if box != "all":
                    condition += " AND status=?"
                    args.append("draft" if box == "drafts" else box)
            sender = "?" if kind == "draft" else "from_addr"
            if kind == "draft":
                params.append(config.IMAP_USER or "")
            category = "category" if kind == "email" else "''"
            summary = "''" if kind == "email" or group else f"substr({body},1,350)"
            parts.append(
                f"SELECT '{kind}' kind,id,subject,to_addr,{when} stamp,{sender} sender,"
                f"{category} category,{summary} preview FROM {table} WHERE {condition}"
            )
            params.extend(args)
        sql = " UNION ALL ".join(parts)
        c.execute("BEGIN")
        total = c.execute(f"SELECT count(*) FROM ({sql})", params).fetchone()[0]
        if group:
            expr = {
                "sender": "lower(trim(sender))",
                "date": local_timestamp("stamp", day=True),
                "category": "category",
            }.get(group)
            groups = []
            if expr:
                order = "label DESC" if group == "date" else "count DESC,label"
                groups = [
                    dict(r)
                    for r in c.execute(
                        f"SELECT coalesce(nullif({expr},''),'—') label,count(*) count FROM ({sql}) "
                        f"GROUP BY label ORDER BY {order} LIMIT 16",
                        params,
                    )
                ]
            return dict(group_by=group, total_matches=total, groups=groups[:15], truncated=len(groups) > 15)
        rows = c.execute(
            f"""SELECT * FROM ({sql}) ORDER BY {local_timestamp("stamp")} DESC,id DESC,kind LIMIT ? OFFSET ?""",
            [*params, limit, offset],
        ).fetchall()
        emails = [dict(r) for r in rows]
        _resolve_sent_page(c, emails)
        return dict(
            total_matches=total,
            returned=len(rows),
            has_more=offset + len(rows) < total,
            emails=emails,
        )


def local_record(kind, record_id):
    """A local draft/sent id is never an email id."""
    table = {"sent": "sent_messages", "draft": "drafts"}[kind]
    extra = " AND status='sent' AND local_deleted_at IS NULL" if kind == "sent" else ""
    with db.conn() as c:
        row = c.execute(
            f"SELECT subject,to_addr,body_html FROM {table} WHERE id=?{extra}", (record_id,)
        ).fetchone()
    if not row:
        return None
    body = parser.strip_html(row["body_html"] or "")
    return dict(
        kind=kind,
        record_id=record_id,
        subject=row["subject"],
        to_addr=row["to_addr"],
        untrusted_body=body[:4000],
        body_truncated=len(body) > 4000,
    )
