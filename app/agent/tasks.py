"""Account-local, resumable mailbox watches. No model, remote mailbox or send access."""

import hashlib
import json
import logging
import re
import threading
import uuid
from collections import Counter
from datetime import date, datetime, timedelta
from email.utils import getaddresses
from pathlib import Path

from .. import attachment_text, config, db, mail_assistant
from ..account_context import use
from ..mail_time import LOCAL_DAY, MAIL_DATE, local_day, local_timestamp
from ..account_guard import start_account_thread
from . import collection, skills

log = logging.getLogger(__name__)
SKILLS = (*skills.BASES, "unread")
SCAN_BATCH = 300
READ_BATCH = 6
_lock = threading.Lock()


def initialize(c):
    from . import recurring
    skills.initialize(c)
    recurring.initialize(c)
    c.execute("""CREATE TABLE IF NOT EXISTS agent_tasks(
        id TEXT PRIMARY KEY, state TEXT NOT NULL, revision INTEGER NOT NULL,
        spec TEXT NOT NULL, result TEXT NOT NULL, history TEXT NOT NULL,
        dirty INTEGER NOT NULL DEFAULT 1, generation INTEGER NOT NULL DEFAULT 0,
        wake_at TEXT, updated_at TEXT NOT NULL, checked_at TEXT)""")
    if "checked_at" not in {r[1] for r in c.execute("PRAGMA table_info(agent_tasks)")}:
        c.execute("ALTER TABLE agent_tasks ADD COLUMN checked_at TEXT")
        # Old snapshots predate conflict detection. Require a fresh pass before drafting.
        c.execute("""UPDATE agent_tasks SET dirty=1,generation=generation+1 WHERE state='active'
                     AND json_array_length(spec,'$.materials')>0""")
    # Older versions left large watches idle after the first page.
    c.execute("""UPDATE agent_tasks SET dirty=1 WHERE state='active' AND dirty=0
                 AND (wake_at IS NULL OR wake_at=json_extract(spec,'$.due')) AND json_extract(result,'$.partial')=1""")
    # Revalidate old snapshots once. Earlier versions could overlook renamed replies
    # and arrivals awaiting processing in a collection without a file checklist.
    old = c.execute("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='agent_mail_change'").fetchone()
    if old and ("in_reply_to" not in old[0] or "$.skill" not in old[0]):
        c.execute("DROP TRIGGER agent_mail_change")
        c.execute("""UPDATE agent_tasks SET dirty=1,generation=generation+1 WHERE state='active'
                     AND json_extract(spec,'$.skill')='collection'""")
    # Detect changes even when the app is restarted between ingest and review.
    for key, event in [
        ("insert", "INSERT"),
        ("delete", "DELETE"),
        (
            "change",
            "UPDATE OF status,remote_missing,from_addr,from_name,subject,date,created_at,thread_id,body_text,"
            "message_id,in_reply_to,references_header,"
            "raw_path,attachments,summary,verdict,score,feedback,reviewed,is_read,category,is_automated,processing_complete,pending_action",
        ),
    ]:
        # Sync workers may write the same flags thousands of times. Only wake
        # the watches on real changes that could affect an inbox result.
        relevant = {"insert": "NEW.status='inbox'", "delete": "OLD.status='inbox'"}.get(key)
        affected = ""
        if key == "change":
            columns = event.removeprefix("UPDATE OF ").split(",")
            changed = " OR ".join(f"NEW.{col} IS NOT OLD.{col}" for col in columns if col != "is_read")
            relevant = f"(OLD.status='inbox' OR NEW.status='inbox') AND (NEW.is_read IS NOT OLD.is_read OR {changed})"
            # Opening a message does not change evidence for a collection. A combined
            # update (e.g. marking read while replacing an attachment) still wakes all.
            affected = f" AND ({changed} OR json_extract(spec,'$.skill') IN ('unread','cleanup'))"
        c.execute(f"""CREATE TRIGGER IF NOT EXISTS agent_mail_{key} AFTER {event} ON emails
            WHEN {relevant} AND EXISTS(SELECT 1 FROM agent_tasks WHERE state='active')
            BEGIN UPDATE agent_tasks SET dirty=1,generation=generation+1 WHERE state='active'{affected}; END""")


def now():
    return datetime.now().isoformat(timespec="seconds")


def _addresses(raw):
    addresses = []
    for value in re.split(r"[,，;；\s]+", raw.strip()):
        if not value:
            continue
        if not re.fullmatch(r"[^@<>\s,;]+@[^@<>\s,;]+\.[^@<>\s,;]+", value) or len(value) > 254:
            raise ValueError("请逐项检查邮箱地址")
        addresses.append(value.lower())
    if len(addresses) > 100:
        raise ValueError("每个任务最多跟进 100 个邮箱地址")
    return list(dict.fromkeys(addresses))


def notice(eid):
    source = db.get_email(eid)
    if not source or source.get("remote_missing") or source["status"] not in ("sent", "inbox"):
        raise ValueError("邮件不存在")
    def recipients(field):
        return list(dict.fromkeys(
            addr.lower() for _, addr in getaddresses([source.get(field) or ""])
            if addr and "@" in addr and addr.lower() != (config.IMAP_USER or "").lower()
        ))

    direct = recipients("to_addr")
    copied = [addr for addr in recipients("cc_addr") if addr not in direct]
    addresses = direct + copied
    sent = local_day(source.get("date") or source.get("created_at"))
    return dict(
        id=eid,
        subject=source.get("subject") or "",
        addresses=addresses[:100],
        recipients=direct[:100],
        copies=copied[:max(0, 100 - len(direct))],
        truncated=len(addresses) > 100,
        date=sent.isoformat() if sent else "",
    )


def _origin(data):
    """Only bind a new task to rows in the active account. Links never widen the mail filter."""
    refs = {k: data[k] for k in ("origin_mid", "origin_mail_id") if data.get(k) is not None}
    if not refs:
        return {}
    if any(type(value) is not int or not 0 < value < 2**63 for value in refs.values()):
        raise ValueError("来源已变化，未执行")
    with db.conn(notify=False) as c:
        if "origin_mid" in refs and not c.execute(
            "SELECT 1 FROM assistant_messages WHERE id=? AND role='assistant'", (refs["origin_mid"],)
        ).fetchone():
            raise ValueError("来源已变化，未执行")
        if "origin_mail_id" in refs and not c.execute(
            """SELECT 1 FROM emails WHERE id=? AND remote_missing=0 AND status!='trash'
               AND coalesce(pending_action,'') NOT LIKE 'trash%'""", (refs["origin_mail_id"],)
        ).fetchone():
            raise ValueError("来源已变化，未执行")
    return refs


def _spec(data, *, previous=None):
    from . import recurring
    kind = data["skill"]
    keyword = data.get("keyword", "").strip()
    if kind not in SKILLS or (kind not in ("weekly", "cleanup", "unread") and not keyword):
        raise ValueError("请填写任务的主题关键词")
    start = date.fromisoformat(data["start"])
    end = date.fromisoformat(data["end"]) if data.get("end") else None
    if end and end < start:
        raise ValueError("开始日期不能晚于结束日期")
    due = datetime.fromisoformat(data["due"]) if data.get("due") else None
    if due and (due.tzinfo or due.date() < start):
        raise ValueError("请检查提醒时间")
    # The hand-in deadline is independent of both the brief reminder and the search end date.
    deadline_raw = data.get("deadline", (previous or {}).get("deadline"))
    try:
        deadline = datetime.fromisoformat(deadline_raw) if kind == "collection" and deadline_raw else None
    except (ValueError, TypeError) as exc:
        raise ValueError("请检查材料截止时间") from exc
    if deadline and (deadline.tzinfo or deadline.date() < start):
        raise ValueError("请检查材料截止时间")
    eid = data.get("notice_id")
    if eid:
        notice(eid)
    origin = _origin(data) if previous is None else {
        k: previous[k] for k in ("origin_mid", "origin_mail_id") if k in previous
    }
    return dict(
        skill=kind,
        **origin,
        schedule=recurring.validate(data, kind),
        report_preference=data.get("report_preference"),
        recipe=data.get("recipe", ""),
        recipe_digest=data.get("recipe_digest", ""),
        keyword=keyword,
        start=start.isoformat(),
        end=end.isoformat() if end else "",
        due=due.isoformat(timespec="seconds") if due else "",
        deadline=deadline.isoformat(timespec="seconds") if deadline else "",
        notice_id=eid,
        roster=_addresses(data.get("roster", "")) if kind == "collection" else [],
        materials=collection.checklist(data.get("materials", [])) if kind == "collection" else [],
        excluded=[],
    )


def get(task_id):
    with db.conn() as c:
        row = c.execute("SELECT * FROM agent_tasks WHERE id=?", (task_id,)).fetchone()
        plan = c.execute("""SELECT slot,state,last_at,conversation_id,wake_at,last_slot
                            FROM agent_schedules WHERE task_id=?""", (task_id,)).fetchone()
        runs = c.execute("""SELECT h.slot,h.finished,h.state,h.reason,h.scanned,h.seconds,
                               v.id conversation_id,m.id mid,s.id run_id
                       FROM agent_schedule_history h
                       LEFT JOIN assistant_conversations v ON v.id=h.conversation_id AND h.run_id IS NULL
                       LEFT JOIN assistant_messages m ON m.id=(SELECT min(id) FROM assistant_messages
                                                              WHERE conversation_id=v.id)
                       LEFT JOIN skill_runs s ON s.id=h.run_id AND s.state IN ('ready','waiting')
                       WHERE h.task_id=? ORDER BY h.id DESC LIMIT 30""", (task_id,)).fetchall()
    if not row:
        raise ValueError("任务不存在")
    value = dict(row)
    value["plan"] = dict(plan) if plan else None
    value["runs"] = [dict(r) for r in runs]
    for key in ("spec", "result", "history"):
        value[key] = json.loads(value[key])
    return value


def listing():
    with db.conn() as c:
        rows = c.execute("""SELECT id,state,revision,spec,updated_at,checked_at,dirty,
            json_extract(result,'$.scanned') scanned,json_extract(result,'$.total') total,
            json_extract(result,'$.counts') counts,json_extract(result,'$.due') due,
            json_extract(result,'$.pending') pending,json_extract(result,'$.partial') partial
            FROM agent_tasks ORDER BY state='active' DESC,due DESC,updated_at DESC,id""").fetchall()
    return [
        dict(
            id=r["id"],
            state=r["state"],
            revision=r["revision"],
            updated_at=r["updated_at"],
            checked_at=r["checked_at"],
            spec=json.loads(r["spec"]),
            dirty=bool(r["dirty"]),
            scanned=r["scanned"] or 0,
            total=r["total"] or 0,
            counts=json.loads(r["counts"] or "{}"),
            due=bool(r["due"]),
            pending=bool(r["pending"]),
            partial=bool(r["partial"]),
        )
        for r in rows
    ]


def preview(data):
    """One read-only pass for a chat question, without creating a recurring task."""
    spec = _spec(data)
    with db.conn() as c:
        skills.recipe(c, spec)
    return _build(spec, {}, False)


def _check_preference(c, spec):
    if spec.get("report_preference"):
        from . import reports
        if (spec["skill"] not in reports.PROMPTS or (spec.get("schedule") or {}).get("mode") == "native"
                or not reports.preference(c, spec["report_preference"])):
            raise ValueError("报告偏好已变更，请重新选择")


def create(data):
    from . import recurring
    spec = _spec(data)
    key = uuid.uuid4().hex
    with db.conn() as c:
        c.execute("BEGIN IMMEDIATE")
        template = skills.recipe(c, spec)
        _check_preference(c, spec)
        if template:
            spec["recipe_title"] = template["title"]
            spec["instruction_only"] = template["base"] == "instruction"
        c.execute(
            """INSERT INTO agent_tasks(id,state,revision,spec,result,history,updated_at)
                     VALUES(?,'active',1,?,'{}','[]',?)""",
            (key, json.dumps(spec), now()),
        )
        recurring.configure(c, key, spec)
    return refresh(key)


def change(key, revision, action, *, data=None, email_id=None):
    task = get(key)
    # A sync can dirty a snapshot before the background refresh increments its revision.
    check_sources = (task["state"] == "active" and task["spec"].get("materials")
                     and action in ("exclude", "restore", "complete"))
    if check_sources and revision == task["revision"]:
        task = refresh(key)
    if revision != task["revision"]:
        raise ValueError("任务已更新，请刷新后重试")
    state, spec = task["state"], task["spec"]
    if action == "retry" and state == "active":
        from . import recurring
        recurring.retry(key, revision)
        return get(key)
    if action in ("refresh", "advance") and state == "active":
        return refresh(key, force=action == "refresh")
    if action == "edit" and state in ("paused", "active"):
        updated = _spec(dict(data, materials=data.get("materials", spec.get("materials", [])),
                             recipe=spec.get("recipe", ""), recipe_digest=spec.get("recipe_digest", "")), previous=spec)
        for field in ("recipe", "recipe_digest", "recipe_title", "instruction_only"):
            updated[field] = spec.get(field, "")
        updated["excluded"] = spec["excluded"]
        spec = updated
    elif action in ("exclude", "restore") and state == "active":
        excluded = set(spec["excluded"])
        if action == "exclude":
            if email_id not in [r.get("email_id") for r in collection.sources(task["result"])]:
                raise ValueError("邮件不存在")
            excluded.add(email_id)
        else:
            excluded.discard(email_id)
        spec["excluded"] = sorted(excluded)
    else:
        state = {
            ("active", "pause"): "paused",
            ("paused", "resume"): "active",
            ("active", "complete"): "complete",
            ("active", "cancel"): "canceled",
            ("paused", "cancel"): "canceled",
            ("complete", "resume"): "active",
            ("canceled", "resume"): "active",
        }.get((state, action))
        if not state:
            raise ValueError("任务状态已变化")
    with db.conn() as c:
        c.execute("BEGIN IMMEDIATE")
        if action == "edit":
            _check_preference(c, spec)
        if state == "active" or action == "edit":
            skills.recipe(c, spec)
        count = c.execute(
            """UPDATE agent_tasks SET spec=?,state=?,revision=revision+1,dirty=1,
            wake_at=NULL,updated_at=?,result=CASE WHEN ? THEN '{}' ELSE result END
            WHERE id=? AND revision=? AND (?=0 OR (dirty=0 AND generation=?))""",
            (json.dumps(spec), state, now(), action == "edit", key, revision,
             bool(check_sources), task["generation"]),
        ).rowcount
        if not count:
            raise ValueError("任务已更新，请刷新后重试")
        from . import recurring
        if action in ("exclude", "restore"):
            # Keep the original model approval and wake time. A run in flight owns
            # its token; clearing it here would discard the result it is finishing.
            c.execute("""UPDATE agent_schedules SET token=NULL,wake_at=slot,state='scheduled'
                         WHERE task_id=? AND state<>'running'""", (key,))
        else:
            recurring.configure(c, key, spec, state == "active")
    return refresh(key) if state == "active" else get(key)


_MAIL_FIELDS = """id,subject,from_addr,from_name,date,attachments,raw_path,score,verdict,
                  feedback,reviewed,summary,substr(body_text,1,3000) body"""


def _filter(spec, *, processing=False):
    clause = [
        "remote_missing=0",
        "coalesce(pending_action,'') NOT LIKE 'trash%'",
        "status='inbox'",
        f"{LOCAL_DAY}>=?",
        "id NOT IN (SELECT value FROM json_each(?))",
    ]
    args = [spec["start"], json.dumps(spec["excluded"] + [spec.get("notice_id") or 0])]
    if processing is not None:
        clause.append("processing_complete=0" if processing else "processing_complete=1")
    if spec["end"]:
        clause.append(f"{LOCAL_DAY}<=?")
        args.append(spec["end"])
    if spec["keyword"]:
        clause.append("instr(lower(subject),lower(?))>0")
        args.append(spec["keyword"])
    if spec["skill"] == "cleanup":
        clause.append("is_read=0 AND (category IN ('系统通知','订阅推送') OR is_automated=1)")
    if spec["skill"] == "unread":
        clause.append("is_read=0")
    return " AND ".join(clause), args


def input_digest(c, spec):
    """Compare only fields used in this run, including rows entering/leaving its scope."""
    where, args = _filter(spec)
    digest = hashlib.sha256()
    for row in c.execute(f"SELECT {_MAIL_FIELDS} FROM emails WHERE {where} ORDER BY id", args):
        digest.update(json.dumps(tuple(row), ensure_ascii=False).encode())
    if spec["skill"] == "collection":
        digest.update(json.dumps(_collection_holds(c, spec), sort_keys=True).encode())
    return digest.digest()


def preview_scope(data):
    """Preview the watch filter without reading bodies or creating a task."""
    where, args = _filter(_spec(data))
    ids = list(dict.fromkeys(i for i in data.get("ids", []) if 0 < i < 2**63))
    with db.conn() as c:
        c.execute("BEGIN")
        count = c.execute(f"SELECT count(*) FROM emails WHERE {where}", args).fetchone()[0]
        if data.get("ids"):
            where += " AND id IN (SELECT value FROM json_each(?))"
            args.append(json.dumps(ids))
        rows = c.execute(
            f"""SELECT id,subject,from_addr,from_name,date FROM emails WHERE {where}
                ORDER BY {local_timestamp(MAIL_DATE)} DESC,id DESC LIMIT ?""",
            [*args, len(ids) if data.get("ids") else 20],
        ).fetchall()
    return dict(count=count, items=[dict(r) for r in rows[:20]],
                matched_ids=[r["id"] for r in rows] if ids else [])


def _matches(spec, offset=0, *, pending_ids=None):
    where, args = _filter(spec)
    with db.conn() as c:
        c.execute("BEGIN")
        total = c.execute(f"SELECT count(*) FROM emails WHERE {where}", args).fetchone()[0]
        if pending_ids is not None:
            where += " AND id IN (SELECT value FROM json_each(?))"
            args.append(json.dumps(pending_ids))
        rows = c.execute(
            f"""SELECT {_MAIL_FIELDS}
                FROM emails WHERE {where} ORDER BY {local_timestamp(MAIL_DATE)} DESC,id DESC LIMIT ? OFFSET ?""",
            [*args, SCAN_BATCH, offset],
        ).fetchall()
    return total, [dict(r) for r in rows]


def _collection_holds(c, spec):
    """Headers may block a reminder. Never add out-of-scope messages to task evidence."""
    where, args = _filter(spec, processing=True)
    holds = {(r[0] or "").strip().lower(): "processing" for r in c.execute(
        f"SELECT DISTINCT from_addr FROM emails WHERE {where}", args
    )}
    if not spec.get("notice_id") or not spec["roster"] or not spec["keyword"]:
        return holds
    notice_row = c.execute(
        f"SELECT message_id,{local_timestamp('date')} FROM emails WHERE id=?",
        (spec["notice_id"],),
    ).fetchone()
    mid = (notice_row[0] or "").strip().lower() if notice_row else ""
    if not re.fullmatch(r"<[^<>@\s]+@[^<>@\s]+>", mid):
        return holds
    # Keep the inbox, sender, exclusion and date constraints. Never infer a match
    # from a shared subject or thread alone. The original message is not a reply.
    where, args = _filter(dict(spec, keyword=""), processing=None)
    where += """ AND lower(trim(from_addr)) IN (SELECT value FROM json_each(?))
                 AND instr(lower(coalesce(subject,'')),lower(?))=0
                 AND (lower(trim(in_reply_to))=? OR instr(lower(references_header),?)>0)"""
    args.extend([json.dumps(spec["roster"]), spec["keyword"], mid, mid])
    if notice_row[1]:
        where += f" AND {local_timestamp(MAIL_DATE)}>=?"
        args.append(notice_row[1])
    for sender, reply, refs in c.execute(
        f"SELECT from_addr,in_reply_to,references_header FROM emails WHERE {where}", args
    ):
        if (reply or "").strip().lower() == mid or mid in (refs or "").lower().split():
            holds[sender.strip().lower()] = "subject_changed"
    return holds


def _quote(text):
    return " · ".join(
        line.strip()[:150]
        for line in text.splitlines()
        if re.search(
            r"金额|单价|总价|报价|合计|含税|未税|税率|交期|交付|[¥￥$]|元|price|total|delivery", line, re.I
        )
    )[:450]


def _file_stamp(path):
    if path:
        try:
            stat = Path(path).stat()
            return [stat.st_size, stat.st_mtime_ns]
        except OSError:
            pass
    return None


def _files_changed(result):
    # A local EML may be replaced in place without firing a database trigger.
    stamps = {r["email_id"]: r.get("stamp") for r in collection.sources(result) if r.get("files")}
    if not stamps:
        return False
    with db.conn() as c:
        files = c.execute(
            "SELECT id,raw_path FROM emails WHERE id IN (SELECT value FROM json_each(?))",
            (json.dumps(list(stamps)),),
        )
        return any(stamps[eid] != _file_stamp(path) for eid, path in files)


def _row(mail, skill, cache, budget, *, checklist=False):
    eid = mail["id"]
    addr = (mail["from_addr"] or "").strip().lower()
    risky = mail_assistant.needs_risk_attention(mail)
    body = mail["summary"] or mail["body"] or ""
    row = dict(
        email_id=eid,
        address=addr,
        name=mail["from_name"] or "",
        subject=mail["subject"] or "",
        date=mail["date"],
        state="review" if risky else "received",
        excerpt=body[:300],
        files=[],
    )
    if risky or skill in ("cleanup", "project", "unread"):
        return row
    try:
        attachments = json.loads(mail["attachments"] or "[]")
    except (ValueError, TypeError):
        attachments = None
    if not isinstance(attachments, list):
        return dict(row, state="review")
    if checklist and any(not isinstance(a, dict) for a in attachments):
        return dict(row, state="review")
    candidates = [(i, a) for i, a in enumerate(attachments) if isinstance(a, dict) and not a.get("inline")]
    if skill == "collection" and not candidates:
        row["state"] = "reply"
    if candidates:
        row["stamp"] = stamp = _file_stamp(mail["raw_path"])
    for i, att in candidates[:8]:
        name = str(att.get("name") or att.get("filename") or "")[:200]
        signature = hashlib.sha256(
            json.dumps([eid, i, mail["raw_path"], stamp, att], sort_keys=True).encode()
        ).hexdigest()
        item = cache.get(signature)
        if not item and budget[0]:
            budget[0] -= 1
            try:
                read = attachment_text.extract_local(eid, i, cache=True)
                text = read["text"].strip()
                if checklist and read.get("name", name) != name:
                    raise ValueError("附件不存在或已变化")
                item = dict(
                    index=i,
                    name=name,
                    digest=read.get("digest", ""),
                    key=signature,
                    excerpt=(_quote(text) or text[:300]) if skill == "quotes" else text[:300],
                    partial=len(text) > 300,
                    state="read" if text else "review",
                )
            except (ValueError, OSError, RuntimeError, KeyError, TypeError, AttributeError):
                item = dict(index=i, name=name, key=signature, state="review")
        row["files"].append(item or dict(index=i, name=name, state="pending"))
    if len(candidates) > 8 or any(f["state"] == "review" for f in row["files"]):
        row["state"] = "review"
    elif any(f["state"] == "pending" for f in row["files"]):
        row["state"] = "pending"
    if skill == "quotes":
        row["excerpt"] = _quote(mail["body"] or "") or row["excerpt"]
        if not _quote(row["excerpt"] + "\n" + "\n".join(f.get("excerpt", "") for f in row["files"])):
            row["state"] = "review"
    return row


def _build(spec, previous, force, *, resume=False):
    kind, roster = spec["skill"], spec["roster"]
    checklist = kind == "collection" and bool(spec.get("materials"))
    # The trigger generation and revision guard below prevent committing a page
    # read across a sync or a scope edit. Never resume a dirty snapshot.
    rows = [r.copy() for r in collection.sources(previous) if r.get("email_id")] if resume else []
    scanned = previous["scanned"] if resume else 0
    grouped = not checklist and kind in ("collection", "quotes")
    by_sender = {r["address"]: i for i, r in enumerate(rows) if grouped and r["address"]}
    versions = Counter({addr: rows[i]["versions"] for addr, i in by_sender.items()})
    retry = resume and not previous["partial"] and previous["pending"]
    if retry:
        # Re-read just the rows with outstanding attachments after the mail scan.
        positions = {r["email_id"]: i for i, r in enumerate(rows)
                     if any(f["state"] == "pending" for f in r["files"])}
        total, mails = _matches(spec, pending_ids=list(positions)[:READ_BATCH])
    else:
        total, mails = _matches(spec, scanned)
        scanned += len(mails)
    if resume and (total != previous["total"] or (retry and not mails)):
        return _build(spec, previous, force)
    cache = {
        f["key"]: f
        for r in collection.sources(previous)
        for f in r.get("files", [])
        if "key" in f and (not force or f["state"] == "read")
    }
    budget = [READ_BATCH]
    for mail in mails:
        if retry:
            rows[positions[mail["id"]]] = _row(mail, kind, cache, budget, checklist=checklist)
            continue
        addr = (mail["from_addr"] or "").strip().lower()
        if grouped and addr:
            versions[addr] += 1
            if addr in by_sender:
                # A later "thanks" does not supersede an earlier submission.
                index = by_sender[addr]
                if rows[index]["state"] != "reply" or not mail["attachments"] or mail["attachments"] == "[]":
                    continue
                replacement = _row(mail, kind, cache, budget)
                if replacement["state"] != "reply":
                    rows[index] = replacement
                continue
            by_sender[addr] = len(rows)
        rows.append(_row(mail, kind, cache, budget, checklist=checklist))
    pending = any(f["state"] == "pending" for r in rows for f in r["files"])
    holds = {}
    if kind == "collection":
        with db.conn(notify=False) as c:
            holds = _collection_holds(c, spec)
    if checklist:
        submissions = rows
        rows = collection.summarize(submissions, spec, scanned < total, holds)
    else:
        for row in rows:
            row["versions"] = versions.get(row["address"], 1)
            if (roster and row["address"] not in roster and row["state"] not in ("review", "pending")
                    and (scanned == total or row["state"] != "reply")):
                row["state"] = "unmatched"
        for address in roster:
            if not versions[address]:
                rows.append(
                    dict(address=address, state="missing" if scanned == total else "review", files=[])
                )
    if holds and not pending and scanned == total:
        for row in rows:
            reason = holds.get(row["address"])
            if reason and row["state"] != "unmatched":
                row.update(state="review", review_reason=reason)
    counts = dict(Counter(r["state"] for r in rows))
    return dict(
        rows=rows,
        counts=counts,
        total=total,
        scanned=scanned,
        partial=total > scanned,
        pending=pending,
        due=bool(spec["due"] and spec["due"] <= now()),
        **({"submissions": submissions} if checklist else {}),
    )


def refresh(key, force=False):
    task = get(key)
    if task["state"] != "active":
        return task
    spec, previous = task["spec"], task["result"]
    resume = bool(previous and not task["dirty"] and not force)
    complete = resume and not previous["partial"] and not previous["pending"]
    if resume and not complete and spec.get("materials") and _files_changed(previous):
        resume = False
    native = (spec.get("schedule") or {}).get("mode") == "native"
    checked_at = None
    if native:
        result = dict(rows=[], counts={}, scanned=0, total=0, partial=False, pending=False, due=False)
    elif complete and not _files_changed(previous):
        result = {k: v for k, v in previous.items() if k != "report"}
        result["due"] = bool(spec["due"] and spec["due"] <= now())
    else:
        result = _build(spec, previous, force, resume=resume and not complete)
        if not (result["partial"] or result["pending"]):
            checked_at = now()
    changed = {k: v for k, v in previous.items() if k != "report"} != result
    history = task["history"]
    if changed:

        def index(rows):
            return {
                (r.get("address") if spec["skill"] in ("collection", "quotes") else r.get("email_id")): r
                for r in rows
            }

        old, new = index(previous.get("rows", [])), index(result["rows"])
        diff = [str(k) for k in old.keys() | new.keys() if old.get(k) != new.get(k)]
        history = [
            dict(at=now(), counts=result["counts"], changes=sorted(diff), revision=task["revision"] + 1),
            *history[:11],
        ]
    wake = spec["due"] if not result["due"] else None
    if result["partial"] or result["pending"]:
        wake = (datetime.now() + timedelta(seconds=5)).isoformat(timespec="seconds")
    with db.conn(notify=False) as c:
        c.execute(
            """UPDATE agent_tasks SET result=CASE WHEN ? THEN ? ELSE result END,history=?,revision=revision+?,dirty=0,wake_at=?,
            updated_at=CASE WHEN ? THEN ? ELSE updated_at END,
            checked_at=coalesce(?,checked_at)
            WHERE id=? AND revision=? AND generation=? AND state='active'""",
            (
                changed,
                json.dumps(result, ensure_ascii=False),
                json.dumps(history),
                int(changed),
                wake or None,
                changed,
                now(),
                checked_at,
                key,
                task["revision"],
                task["generation"],
            ),
        )
    return get(key)


def prepare_cleanup(key, revision):
    """Local review card with the same durable confirmation as a proposed batch."""
    from . import approvals
    from ..assistant_harness import _HarnessSession

    task = refresh(key)
    if (
        task["spec"]["skill"] != "cleanup"
        or task["result"].get("partial")
        or task["revision"] != revision
        or task["dirty"]
        or task["state"] != "active"
    ):
        raise ValueError("任务已更新，请刷新后重试")
    ids = [r["email_id"] for r in task["result"]["rows"] if r["state"] == "received"][:20]
    session = _HarnessSession("未读通知整理", scope=ids)
    if not ids or not session.execute("propose_mail_actions", dict(action="mark_read", email_ids=ids))[0].get(
        "ok"
    ):
        raise ValueError("任务已更新，请刷新后重试")
    item = approvals.stamp(dict(session.artifacts[0], task_id=key, task_revision=revision))
    conversation = db.create_assistant_conversation("未读通知整理")
    db.add_assistant_message(
        conversation,
        "assistant",
        "请勾选需要标为已读的通知。确认后会同步已读状态。",
        harness_meta={"artifacts": [item]},
    )
    return dict(conversation_id=conversation)


def _collection_row(task, revision, address):
    result, spec = task["result"], task["spec"]
    if (task["revision"] == revision and task["state"] == "active" and not task["dirty"]
            and spec["skill"] == "collection" and address in spec["roster"]
            and not result.get("partial", True) and not result.get("pending", True)):
        for row in result["rows"]:
            if row["address"] == address and row["state"] in ("missing", "incomplete"):
                return row
    raise ValueError("请重新核对提交情况")


def _account_id():
    return str(getattr(config, "ACCOUNT_ID", "") or "")


def validate_collection_ref(ref, *, connection=None):
    """Recheck a compose seed, or guard its revision in an existing write transaction."""
    if (not isinstance(ref, dict) or ref.get("account_id") != _account_id()
            or type(ref.get("revision")) is not int or not isinstance(ref.get("address"), str)
            or not isinstance(ref.get("task_id"), str) or not re.fullmatch("[0-9a-f]{32}", ref["task_id"])):
        raise ValueError("请重新核对提交情况")
    key = ref["task_id"]
    if connection is None:
        task = refresh(key)
    else:
        record = connection.execute(
            "SELECT state,revision,dirty,spec,result FROM agent_tasks WHERE id=?", (key,)
        ).fetchone()
        if not record:
            raise ValueError("请重新核对提交情况")
        state, revision, dirty, spec, result = record
        task = dict(state=state, revision=revision, dirty=dirty,
                    spec=json.loads(spec), result=json.loads(result))
    return _collection_row(task, ref["revision"], ref["address"])


def draft(key, revision, address, *, language="zh-CN"):
    task = refresh(key)
    row = _collection_row(task, revision, address)
    keyword = task["spec"]["keyword"]
    followup = f"想跟进一下「{keyword}」的提交进度。"
    if row.get("missing_materials"):
        followup += "目前还需核对以下材料：" + "、".join(row["missing_materials"]) + "。"
    subject = "请确认提交进度 · " + keyword
    body = f"您好，\n\n{followup}如已提交，烦请告知邮件主题或提交时间，方便我核对。\n\n谢谢！"
    if language == "en":
        subject = "Checking in on " + keyword
        needed = ", ".join(row.get("missing_materials") or [])
        request = f"Could you send the remaining files ({needed})?" if needed else "Could you share a progress update?"
        body = (f"Hello,\n\nI’m following up on {keyword}. {request} "
                "If you have already sent the files, please let me know the subject or date so I can find your message.\n\nThank you!")
    return dict(
        to_addr=address,
        subject=subject,
        body_text=body,
        collection_ref=dict(task_id=key, revision=revision, address=address, account_id=_account_id()),
    )


def due_ids():
    with db.conn(notify=False) as c:
        if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_tasks'").fetchone():
            return []
        return [
            r[0]
            for r in c.execute(
                """SELECT id FROM agent_tasks WHERE state='active'
            AND (dirty=1 OR wake_at<=?) ORDER BY updated_at LIMIT 12""",
                (now(),),
            )
        ]


def _process(accounts):
    for key, account in accounts:
        with use(
            dict(
                ACCOUNT_ID=key,
                DB_PATH=account["db_path"],
                IMAP_USER=account.get("user", ""),
                RAW_DIR=account.get("raw_dir", ""),
            )
        ):
            for task_id in due_ids():
                try:
                    refresh(task_id)
                except Exception:
                    log.exception("Could not refresh local mail watch")
                    with db.conn(notify=False) as c:
                        c.execute(
                            "UPDATE agent_tasks SET dirty=2,wake_at=? WHERE id=? AND state='active'",
                            ((datetime.now() + timedelta(minutes=5)).isoformat(), task_id),
                        )


def schedule(accounts):
    """Run parsing off the reminder thread. Concurrent changes remain dirty for the next wake."""
    if not accounts or not _lock.acquire(blocking=False):
        return

    def work():
        try:
            _process(accounts)
        finally:
            _lock.release()

    try:
        start_account_thread(work, name="mailai-local-watches")
    except BaseException:
        _lock.release()
        raise
