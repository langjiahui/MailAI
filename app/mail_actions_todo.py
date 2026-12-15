"""Account-local projections over mail, calendar, sent records and real todos.

Suggestions never write to a task or change read state. A decision belongs only to
one source version. User tasks keep their independent completion and reminders.
"""

import hashlib
import json
import re
from datetime import datetime, timedelta
from email.utils import getaddresses

from . import (
    config,
    db,
    mail_assistant,
    mail_calendar,
    sent_followups,
    verification_codes,
)
from .conversation_changes import own_text
from .mail_time import MAIL_DATE, local_timestamp

SAFE = """status='inbox' AND remote_missing=0 AND pending_action='' AND processing_complete=1
          AND is_local_archive=0 AND coalesce(feedback,'')!='fn'
          AND (feedback='fp' OR (verdict='clean' AND coalesce(score,0)<35))"""
REQUEST = re.compile(
    r"请.{0,12}(?:回复|确认|批复|反馈|答复|提供|提交|安排|审批|处理)|能否|可否|是否可以|方便.{0,8}吗|可以.{0,6}吗|需要.{0,5}(?:回复|确认)|\b(?:please (?:confirm|reply|respond|send|provide|review)|can you|could you|would you|reply required)\b",
    re.I,
)
CONTRACT = re.compile(r"合同|协议书|签约|(?:合作|采购|保密|服务)协议|\b(contract|agreement|nda)\b", re.I)
PROJECT = re.compile(
    r"项目|进度|进展|里程碑|联调|交付|催办|\b(project|progress|status update|deliverable|milestone)\b", re.I
)
MEETING = re.compile(
    r"会议邀请|邀请.{0,14}(?:参会|会议|开会)|(?:明天|今天|下周|周[一二三四五六日]).{0,25}(?:开会|会议|评审会)|请.{0,8}参会|meeting invitation|invited you to",
    re.I,
)
TRACK = re.compile(
    r"(?:快递(?:单号|编号)|物流(?:单号|编号)|运单(?:号|编号)|tracking\s*(?:number|no\.?|id|#))\s*(?:为|是|[:：#])?\s*([A-Z0-9-]{7,32})(?![A-Z0-9-])|\b((?:SF|JD|YT|ZTO)\d{9,20})\b",
    re.I,
)
CARRIERS = [
    ("顺丰", "SF"),
    ("京东", "JD"),
    ("圆通", "YT"),
    ("中通", "ZTO"),
    ("申通", "STO"),
    ("韵达", "YUNDA"),
    ("邮政", "EMS"),
    ("EMS", "EMS"),
    ("FedEx", "FEDEX"),
    ("UPS", "UPS"),
    ("DHL", "DHL"),
]
KEYS = re.compile(r"<[^<>\s]+@[^<>\s]+>")


def _key(*parts):
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False).encode()).hexdigest()[:32]


def _parts(row):
    items = row.get("attachments") or []
    try:
        if isinstance(items, str):
            items = json.loads(items)
    except (ValueError, TypeError):
        return []
    return (
        [str(a.get("name") or a.get("filename") or "") if isinstance(a, dict) else "" for a in items]
        if isinstance(items, list)
        else []
    )


def _sources(c, now):
    stamp = local_timestamp(MAIL_DATE)
    # Keep explicitly deferred or tracked items even when the discovery window rolls.
    sql = f"""SELECT id,subject,from_addr,from_name,date,created_at,arrival_kind,message_id,
        in_reply_to,references_header,thread_id,attachments,handle_state,snoozed_until,
        priority,reviewed,verdict,score,is_automated,list_unsubscribe,substr(body_text,1,6000) body_text,
        CASE WHEN coalesce(body_text,'')='' THEN substr(body_html,1,12000) END body_html
        FROM emails WHERE {SAFE} AND id IN (
        SELECT id FROM (SELECT id FROM emails WHERE {SAFE} AND {stamp}>=? ORDER BY id DESC LIMIT 400)
        UNION SELECT email_id FROM mail_action_decisions WHERE state='later'
        UNION SELECT email_id FROM todos WHERE status='open'
        UNION SELECT reply_id FROM sent_followups WHERE state='replied'
        ) ORDER BY {stamp} DESC,id DESC"""
    return [dict(r) for r in c.execute(sql, ((now - timedelta(days=30)).isoformat(" "),))]


def _thread(row):
    refs = KEYS.findall(
        " ".join(row.get(k) or "" for k in ("references_header", "in_reply_to", "thread_id", "message_id"))
    )
    return (refs[0].lower() if refs else row["id"], (row.get("from_addr") or "").casefold())


def _classify(row, review):
    body = own_text(row)
    subject = row.get("subject") or ""
    text = subject + "\n" + body
    if verification_codes.extract(row):
        return None
    if match := TRACK.search(text):
        number = (match[1] or match[2]).upper()
        if sum(c.isdigit() for c in number) >= 5:
            carrier = next((v for k, v in CARRIERS if k.lower() in text.lower()), "")
            carrier = carrier or next((v for v in ("SF", "JD", "YT", "ZTO") if number.startswith(v)), "")
            return "parcel", dict(number=number, carrier=carrier)
    if re.search(r"\.ics|text/calendar", row.get("attachments") or "", re.I):
        return None  # handled by the validated calendar, including cancellations
    if review:
        return "review", dict(sent_id=review)
    if CONTRACT.search(subject + " " + " ".join(_parts(row))) or (
        CONTRACT.search(body) and REQUEST.search(body)
    ):
        return "contract", {}
    if MEETING.search(text):
        return "meeting", {}
    if row.get("handle_state") in ("done", "waiting") or re.search(
        r"无需回复|不用回复|无需答复|do not reply|no reply required", text, re.I
    ):
        return None
    if row.get("handle_state") == "reply" or (not row.get("list_unsubscribe") and REQUEST.search(text)):
        return ("project" if PROJECT.search(text) else "reply"), {}
    if PROJECT.search(text) and re.search(r"催办|进度如何|进展如何|进度更新|status update\?", text, re.I):
        return "project", {}
    return None


def _card(row, kind, **extra):
    excerpt = re.sub(r"\s+", " ", own_text(row)).strip()
    request = REQUEST.search(excerpt)
    start = max(0, request.start() - 28) if request else 0
    return dict(
        key=_key(row["id"], kind, extra.get("uid"), extra.get("recurrence"), extra.get("number")),
        kind=kind,
        email_id=row["id"],
        subject=row.get("subject") or "",
        sender=row.get("from_addr") or "",
        date=row.get("date") or row.get("created_at"),
        fresh=row.get("arrival_kind") == "new",
        received=row.get("created_at"),
        excerpt=excerpt[start : start + 190],
        **extra,
    )


def _answers(c, rows):
    # A partial SMTP result cannot prove the intended recipient accepted the mail.
    # Only parse envelopes matching the source identifiers.
    ids = {r["id"] for r in rows}
    refs = {(r["message_id"] or "").strip().lower() for r in rows} - {""}
    by_id, by_ref = {}, {}
    for row in c.execute("""SELECT reply_to_email_id,in_reply_to,to_addr,cc_addr FROM sent_messages
            WHERE status='sent' AND coalesce(smtp_response,'')!='partially accepted'
            AND (reply_to_email_id IS NOT NULL OR in_reply_to!='')
            UNION ALL SELECT NULL,in_reply_to,to_addr,cc_addr FROM emails
            WHERE status='sent' AND remote_missing=0 AND in_reply_to!=''
            AND coalesce(message_id,'') NOT IN (SELECT message_id FROM sent_messages
                            WHERE smtp_response='partially accepted' AND message_id IS NOT NULL)"""):
        ref = (row[1] or "").strip().lower()
        if row[0] not in ids and ref not in refs:
            continue
        recipients = {v.casefold() for _, v in getaddresses([row[2] or "", row[3] or ""]) if v}
        if row[0] in ids:
            by_id.setdefault(row[0], set()).update(recipients)
        if ref in refs:
            by_ref.setdefault(ref, set()).update(recipients)
    return by_id, by_ref


def _cards(c, rows, timeline, now):
    replies, refs = _answers(c, rows)
    review = {
        r["reply_id"]: r["sent_id"]
        for r in c.execute("""SELECT f.reply_id,f.sent_id,s.subject
              FROM sent_followups f JOIN sent_messages s ON s.id=f.sent_id WHERE f.state='replied'""")
        if PROJECT.search(r["subject"] or "")
    }
    groups = {}
    calendar_sources = {
        r[0]
        for r in c.execute("SELECT source_email_id FROM calendar_events WHERE source_email_id IS NOT NULL")
    }
    for row in rows:
        if row.get("handle_state") == "later" and (row.get("snoozed_until") or "") > now.isoformat():
            continue
        if row.get("from_addr") and row["from_addr"].casefold() == (config.IMAP_USER or "").casefold():
            continue
        candidate = _classify(row, review.get(row["id"]))
        if not candidate:
            continue
        kind, extra = candidate
        key = (kind, extra.get("number") or _thread(row))
        if key in groups:
            groups[key]["related"].append(row["id"])
            continue
        sender = (row.get("from_addr") or "").casefold()
        answered = sender in replies.get(row["id"], ()) or sender in refs.get(
            (row.get("message_id") or "").strip().lower(), ()
        )
        groups[key] = _card(
            row,
            kind,
            related=[],
            answered=answered,
            scheduled=kind == "meeting" and row["id"] in calendar_sources,
            **extra,
        )
    for card in groups.values():
        if card["scheduled"] or card["answered"] and card["kind"] in ("reply", "project", "meeting"):
            continue
        yield card
    for event in timeline:
        if (
            event["kind"] != "ics"
            or event["rsvp"]
            or (not event["all_day"] and event["end_at"] <= now.isoformat())
        ):
            continue
        row = c.execute(
            f"""SELECT id, date, subject, from_addr, created_at, arrival_kind, substr(body_text,1,2000) body_text
            FROM emails WHERE id=? AND {SAFE}""",
            (event["email_id"],),
        ).fetchone()
        if row:
            yield _card(
                dict(row),
                "meeting",
                title=event["title"],
                uid=event["ics_uid"],
                recurrence=event["recurrence_id"],
                start=event["start_at"],
                end=event["end_at"],
                location=event["location"],
                conflicts=event["conflict_with"][:3],
            )


def overview(now=None):
    now = now or datetime.now()
    today = now.date().isoformat()
    sent_followups.refresh()
    timeline = mail_calendar.timeline(days=60, include_past_days=0, today=now.date())["items"]
    tasks = db.list_todos(include_done=True)
    by_source = {}
    for task in tasks:
        by_source.setdefault(task["email_id"], []).append(task)
    with db.conn() as c:
        rows = _sources(c, now)
        cards = list(_cards(c, rows, timeline, now))
        decisions = {r["action_key"]: dict(r) for r in c.execute("SELECT * FROM mail_action_decisions")}
    prefs = mail_assistant.preferences()
    favorites = (
        {r["email"].lower() for r in db.search_contacts("", 300, True)}
        if prefs["notifications"] == "important"
        else set()
    )
    sources = {row["id"]: row for row in rows}
    for card in cards:
        source = sources.get(card["email_id"])
        card["fresh"] = bool(
            card["fresh"] and source and mail_assistant.notification_allowed(source, prefs, favorites)
        )
        decision = decisions.get(card["key"], {})
        card.update(state=decision.get("state", "open"), until=decision.get("until_at", ""))
        if card["state"] == "later" and card["until"] <= now.isoformat():
            card["state"] = "open"
        linked = by_source.get(card["email_id"], [])
        if linked:
            card["todo_id"] = linked[0]["id"]
            if len(linked) == 1 and not linked[0].get("recurrence"):
                card["single_task"] = linked[0]["title"]
            card["todo_done"] = all(t["status"] == "done" for t in linked)
            if card["todo_done"] and not card.get("uid") and card["state"] == "open":
                card["state"] = "completed"
    due = []
    for task in tasks:
        if task["status"] == "done":
            continue
        dates = [d for d in (task.get("deadline"), task.get("remind_at")) if d and d[:10] <= today]
        if dates:
            due.append(
                dict(
                    id=task["id"],
                    title=task["title"],
                    at=min(dates),
                    reminder=task.get("remind_at"),
                    deadline=task.get("deadline"),
                )
            )
    due.sort(key=lambda t: t["at"])
    events = [
        dict(
            id=e["item_id"],
            title=e["title"],
            start=e["start_at"],
            end=e["end_at"],
            conflict=e["conflict"],
            email_id=e.get("email_id"),
        )
        for e in timeline
        if e["kind"] in ("ics", "custom")
        and e["date"] == today
        and (e["all_day"] or e["end_at"] > now.isoformat())
    ]
    followups = [
        dict(id=e["sent_id"], title=e["title"], at=e["start_at"])
        for e in timeline
        if e["kind"] == "followup" and e["start_at"] <= now.isoformat()
    ]
    cards.sort(
        key=lambda card: (not bool(card.get("conflicts")), not bool(card.get("start")), card.get("start", ""))
    )
    return dict(
        cards=cards,
        due=due,
        events=events,
        followups=followups,
        today=today,
        notify=prefs["notifications"] not in ("off", "high_risk"),
    )


def selected(key):
    card = next((a for a in overview()["cards"] if a["key"] == key), None)
    if not card:
        raise ValueError("来源邮件或事项已变化，请刷新后重试")
    return card


def decide(key, action):
    if action not in ("dismiss", "later", "restore", "resolved"):
        raise ValueError("不支持的操作")
    item = selected(key)
    if action == "resolved" and (item.get("todo_id") or item["kind"] not in ("contract", "review", "parcel")):
        raise ValueError("来源邮件或事项已变化，请刷新后重试")
    with db.conn() as c:
        c.execute("BEGIN IMMEDIATE")
        if not c.execute(f"SELECT 1 FROM emails WHERE id=? AND {SAFE}", (item["email_id"],)).fetchone():
            raise ValueError("来源邮件或事项已变化，请刷新后重试")
        if action == "restore":
            c.execute("DELETE FROM mail_action_decisions WHERE action_key=?", (key,))
        else:
            until = (
                (datetime.now() + timedelta(hours=1)).isoformat(timespec="seconds")
                if action == "later"
                else ""
            )
            c.execute(
                "INSERT OR REPLACE INTO mail_action_decisions VALUES(?,?,?,?)",
                (key, item["email_id"], action, until),
            )
    return {"ok": True}


def response(key, choice):
    card = selected(key)
    if card["kind"] != "meeting" or not card.get("uid") or card["state"] != "open":
        raise ValueError("邀请已变化或缺少 UID，请重新核对")
    return mail_calendar.response_draft(card["email_id"], card["uid"], choice, card["recurrence"])


def _versions(card):
    current = db.get_email(card["email_id"])
    if not current:
        raise ValueError("邮件不存在")
    with db.conn() as c:
        prior = [
            dict(r)
            for r in c.execute(
                f"""SELECT id,subject,date,attachments,from_addr,thread_id,
            references_header,in_reply_to,message_id FROM emails WHERE {SAFE}
            AND lower(from_addr)=lower(?) AND id!=? AND ({local_timestamp(MAIL_DATE)},id) <= ((SELECT {local_timestamp(MAIL_DATE)} FROM emails WHERE id=?),?)
            ORDER BY {local_timestamp(MAIL_DATE)} DESC,id DESC LIMIT 100""",
                (current["from_addr"], current["id"], current["id"], current["id"]),
            )
        ]
    options = []
    for row in [current, *prior]:
        names = _parts(row)
        if row != current and not (
            _thread(row) == _thread(current) or CONTRACT.search((row.get("subject") or "") + " ".join(names))
        ):
            continue
        for i, name in [*enumerate(names), (-1, "")]:
            if i >= 0 and not name:
                continue
            if name and not re.search(r"\.(?:pdf|docx|txt|md|xlsx|xls|csv)$", name, re.I):
                continue
            options.append(
                dict(
                    email_id=row["id"],
                    part=i,
                    name=name,
                    subject=row.get("subject"),
                    date=row.get("date"),
                    token=f"{row['id']}.{i}",
                )
            )
    return options


def _read(option):
    if option["part"] == -1:
        row = db.get_email(option["email_id"]) or {}
        text = row.get("body_text") or own_text(row)
        note = "仅提取前 16000 字符" if len(text) > 16000 else ""
    else:
        from .attachment_text import extract_local

        result = extract_local(option["email_id"], option["part"])
        text, note = result.get("text", ""), result.get("note", "")
        if not text and result.get("message"):
            raise ValueError(result["message"])
    if not text.strip():
        raise ValueError("没有提取到文字，扫描件可使用图片分析")
    return [line.strip() for line in re.split(r"[\r\n]+|(?<=[。；])", text[:16000]) if line.strip()], note


def contract(key, current="", previous=""):
    from difflib import unified_diff

    card = selected(key)
    if card["kind"] != "contract":
        raise ValueError("不支持的操作")
    versions = _versions(card)
    if not current:
        return dict(versions=versions)
    by_token = {v["token"]: v for v in versions}
    if (
        current not in by_token
        or by_token[current]["email_id"] != card["email_id"]
        or (previous and (previous not in by_token or previous == current))
    ):
        raise ValueError("来源邮件或事项已变化，请刷新后重试")
    lines, note = _read(by_token[current])
    terms = re.compile(
        r"甲方|乙方|签订|买方|卖方|金额|价款|[￥¥$]|\d\s*元|\d\s*%|付款|支付|交付|验收|违约|赔偿|期限|截止|确认|party [ab]|payment|amount|delivery|liability|deadline|penalty",
        re.I,
    )
    result = dict(terms=[line[:400] for line in lines if terms.search(line)][:24], note=note)
    if previous:
        old, old_note = _read(by_token[previous])
        changes = list(unified_diff(old, lines, n=1, lineterm=""))[2:]
        result.update(
            diff="\n".join(changes)[:6000],
            truncated=sum(len(l) + 1 for l in changes) > 6000,
            old_note=old_note,
        )
    return result
