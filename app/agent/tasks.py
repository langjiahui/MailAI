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
from ..mail_time import LOCAL_DAY, MAIL_DATE, local_timestamp
from ..account_guard import start_account_thread
from . import skills

log = logging.getLogger(__name__)
SKILLS = skills.BASES
MAX_MATCHES = 300
READ_BATCH = 6
_lock = threading.Lock()


def initialize(c):
    skills.initialize(c)
    c.execute("""CREATE TABLE IF NOT EXISTS agent_tasks(
        id TEXT PRIMARY KEY, state TEXT NOT NULL, revision INTEGER NOT NULL,
        spec TEXT NOT NULL, result TEXT NOT NULL, history TEXT NOT NULL,
        dirty INTEGER NOT NULL DEFAULT 1, generation INTEGER NOT NULL DEFAULT 0,
        wake_at TEXT, updated_at TEXT NOT NULL)""")
    # Detect changes even when the app is restarted between ingest and review.
    for key, event in [
        ("insert", "INSERT"),
        ("delete", "DELETE"),
        (
            "change",
            "UPDATE OF status,remote_missing,from_addr,subject,date,thread_id,body_text,"
            "raw_path,attachments,summary,verdict,score,feedback,reviewed,is_read,category,is_automated,processing_complete,pending_action",
        ),
    ]:
        # Sync workers may write the same flags thousands of times. Only wake
        # the watches on real changes that could affect an inbox result.
        relevant = {"insert": "NEW.status='inbox'", "delete": "OLD.status='inbox'"}.get(key)
        if key == "change":
            columns = event.removeprefix("UPDATE OF ").split(",")
            changed = " OR ".join(f"NEW.{col} IS NOT OLD.{col}" for col in columns)
            relevant = f"(OLD.status='inbox' OR NEW.status='inbox') AND ({changed})"
        c.execute(f"""CREATE TRIGGER IF NOT EXISTS agent_mail_{key} AFTER {event} ON emails
            WHEN {relevant} AND EXISTS(SELECT 1 FROM agent_tasks WHERE state='active')
            BEGIN UPDATE agent_tasks SET dirty=1,generation=generation+1 WHERE state='active'; END""")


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
    addresses = [
        addr.lower()
        for _, addr in getaddresses([source.get("to_addr") or "", source.get("cc_addr") or ""])
        if addr and addr.lower() != (config.IMAP_USER or "").lower()
    ]
    return dict(
        id=eid,
        subject=source.get("subject") or "",
        addresses=list(dict.fromkeys(addresses))[:100],
        date=(source.get("date") or "")[:10],
    )


def _spec(data):
    kind = data["skill"]
    keyword = data.get("keyword", "").strip()
    if kind not in SKILLS or (kind not in ("weekly", "cleanup") and not keyword):
        raise ValueError("请填写任务的主题关键词")
    start = date.fromisoformat(data["start"])
    end = date.fromisoformat(data["end"]) if data.get("end") else None
    if end and end < start:
        raise ValueError("开始日期不能晚于结束日期")
    due = datetime.fromisoformat(data["due"]) if data.get("due") else None
    if due and (due.tzinfo or due.date() < start):
        raise ValueError("请检查提醒时间")
    eid = data.get("notice_id")
    if eid:
        notice(eid)
    return dict(
        skill=kind,
        recipe=data.get("recipe", ""),
        recipe_digest=data.get("recipe_digest", ""),
        keyword=keyword,
        start=start.isoformat(),
        end=end.isoformat() if end else "",
        due=due.isoformat(timespec="seconds") if due else "",
        notice_id=eid,
        roster=_addresses(data.get("roster", "")) if kind == "collection" else [],
        excluded=[],
    )


def get(task_id):
    with db.conn() as c:
        row = c.execute("SELECT * FROM agent_tasks WHERE id=?", (task_id,)).fetchone()
    if not row:
        raise ValueError("任务不存在")
    value = dict(row)
    for key in ("spec", "result", "history"):
        value[key] = json.loads(value[key])
    return value


def listing():
    with db.conn() as c:
        rows = c.execute("""SELECT id,state,revision,spec,updated_at,dirty,
            json_extract(result,'$.counts') counts,json_extract(result,'$.due') due,
            json_extract(result,'$.pending') pending,json_extract(result,'$.partial') partial
            FROM agent_tasks ORDER BY state='active' DESC,due DESC,updated_at DESC,id""").fetchall()
    return [
        dict(
            id=r["id"],
            state=r["state"],
            revision=r["revision"],
            updated_at=r["updated_at"],
            spec=json.loads(r["spec"]),
            dirty=bool(r["dirty"]),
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


def create(data):
    spec = _spec(data)
    key = uuid.uuid4().hex
    with db.conn() as c:
        c.execute("BEGIN IMMEDIATE")
        template = skills.recipe(c, spec)
        if template:
            spec["recipe_title"] = template["title"]
        c.execute(
            """INSERT INTO agent_tasks(id,state,revision,spec,result,history,updated_at)
                     VALUES(?,'active',1,?,'{}','[]',?)""",
            (key, json.dumps(spec), now()),
        )
    return refresh(key)


def change(key, revision, action, *, data=None, email_id=None):
    task = get(key)
    if revision != task["revision"]:
        raise ValueError("任务已更新，请刷新后重试")
    state, spec = task["state"], task["spec"]
    if action in ("refresh", "advance") and state == "active":
        return refresh(key, force=action == "refresh")
    if action == "edit" and state in ("paused", "active"):
        updated = _spec(data)
        for field in ("recipe", "recipe_digest", "recipe_title"):
            updated[field] = spec.get(field, "")
        updated["excluded"] = spec["excluded"]
        spec = updated
    elif action in ("exclude", "restore") and state == "active":
        excluded = set(spec["excluded"])
        if action == "exclude":
            if email_id not in [r.get("email_id") for r in task["result"].get("rows", [])]:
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
        if state == "active" or action == "edit":
            skills.recipe(c, spec)
        count = c.execute(
            """UPDATE agent_tasks SET spec=?,state=?,revision=revision+1,dirty=1,
            wake_at=NULL,updated_at=?,result=CASE WHEN ? THEN '{}' ELSE result END WHERE id=? AND revision=?""",
            (json.dumps(spec), state, now(), action == "edit", key, revision),
        ).rowcount
        if not count:
            raise ValueError("任务已更新，请刷新后重试")
    return refresh(key) if state == "active" else get(key)


def _matches(spec):
    clause = [
        "remote_missing=0",
        "processing_complete=1",
        "coalesce(pending_action,'') NOT LIKE 'trash%'",
        "status='inbox'",
        f"{LOCAL_DAY}>=?",
        "id NOT IN (SELECT value FROM json_each(?))",
    ]
    args = [spec["start"], json.dumps(spec["excluded"] + [spec.get("notice_id") or 0])]
    if spec["end"]:
        clause.append(f"{LOCAL_DAY}<=?")
        args.append(spec["end"])
    if spec["keyword"]:
        clause.append("instr(lower(subject),lower(?))>0")
        args.append(spec["keyword"])
    if spec["skill"] == "cleanup":
        clause.append("is_read=0 AND (category IN ('系统通知','订阅推送') OR is_automated=1)")
    where = " AND ".join(clause)
    with db.conn() as c:
        c.execute("BEGIN")
        total = c.execute(f"SELECT count(*) FROM emails WHERE {where}", args).fetchone()[0]
        rows = c.execute(
            f"""SELECT id,subject,from_addr,from_name,date,attachments,raw_path,score,verdict,
                feedback,reviewed,summary,substr(body_text,1,3000) body
                FROM emails WHERE {where} ORDER BY {local_timestamp(MAIL_DATE)} DESC,id DESC LIMIT ?""",
            [*args, MAX_MATCHES],
        ).fetchall()
    return total, [dict(r) for r in rows]


def _quote(text):
    return " · ".join(
        line.strip()[:150]
        for line in text.splitlines()
        if re.search(
            r"金额|单价|总价|报价|合计|含税|未税|税率|交期|交付|[¥￥$]|元|price|total|delivery", line, re.I
        )
    )[:450]


def _row(mail, skill, cache, budget):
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
    if risky or skill in ("cleanup", "project"):
        return row
    try:
        attachments = json.loads(mail["attachments"] or "[]")
    except (ValueError, TypeError):
        attachments = None
    if not isinstance(attachments, list):
        return dict(row, state="review")
    candidates = [(i, a) for i, a in enumerate(attachments) if isinstance(a, dict) and not a.get("inline")]
    if skill == "collection" and not candidates:
        row["state"] = "reply"
    stamp = None
    if candidates and mail["raw_path"]:
        try:
            stat = Path(mail["raw_path"]).stat()
            stamp = (stat.st_size, stat.st_mtime_ns)
        except OSError:
            pass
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
                item = dict(
                    index=i,
                    name=name,
                    digest=read.get("digest", ""),
                    key=signature,
                    excerpt=(_quote(text) or text[:300]) if skill == "quotes" else text[:300],
                    partial=len(text) > 300,
                    state="read" if text else "review",
                )
            except (ValueError, OSError, RuntimeError, KeyError):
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


def _build(spec, previous, force):
    total, mails = _matches(spec)
    kind, roster = spec["skill"], spec["roster"]
    cache = {
        f["key"]: f
        for r in previous.get("rows", [])
        for f in r.get("files", [])
        if "key" in f and (not force or f["state"] == "read")
    }
    budget = [READ_BATCH]
    rows, versions = [], Counter()
    for mail in mails:
        addr = (mail["from_addr"] or "").strip().lower()
        if kind in ("collection", "quotes") and addr:
            versions[addr] += 1
            if versions[addr] > 1:
                # A later "thanks" does not supersede an earlier submission.
                prior = next(r for r in rows if r["address"] == addr)
                if prior["state"] != "reply" or not mail["attachments"] or mail["attachments"] == "[]":
                    continue
                replacement = _row(mail, kind, cache, budget)
                if replacement["state"] != "reply":
                    rows[rows.index(prior)] = replacement
                continue
        rows.append(_row(mail, kind, cache, budget))
    for row in rows:
        row["versions"] = versions.get(row["address"], 1)
        if roster and row["address"] not in roster and row["state"] not in ("review", "pending"):
            row["state"] = "unmatched"
    for address in roster:
        if not versions[address]:
            rows.append(
                dict(address=address, state="missing" if total <= MAX_MATCHES else "review", files=[])
            )
    counts = dict(Counter(r["state"] for r in rows))
    pending = any(f["state"] == "pending" for r in rows for f in r["files"])
    return dict(
        rows=rows,
        counts=counts,
        total=total,
        scanned=len(mails),
        partial=total > len(mails),
        pending=pending,
        due=bool(spec["due"] and spec["due"] <= now()),
    )


def refresh(key, force=False):
    task = get(key)
    if task["state"] != "active":
        return task
    spec, previous = task["spec"], task["result"]
    result = _build(spec, previous, force)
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
    if result["pending"]:
        wake = (datetime.now() + timedelta(seconds=5)).isoformat(timespec="seconds")
    with db.conn(notify=False) as c:
        c.execute(
            """UPDATE agent_tasks SET result=CASE WHEN ? THEN ? ELSE result END,history=?,revision=revision+?,dirty=0,wake_at=?,
            updated_at=CASE WHEN ? THEN ? ELSE updated_at END
            WHERE id=? AND revision=? AND generation=? AND state='active'""",
            (
                changed,
                json.dumps(result, ensure_ascii=False),
                json.dumps(history),
                int(changed),
                wake or None,
                changed,
                now(),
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


def draft(key, revision, address):
    task = refresh(key)
    result, spec = task["result"], task["spec"]
    if (
        task["revision"] != revision
        or task["state"] != "active"
        or task["dirty"]
        or spec["skill"] != "collection"
        or address not in spec["roster"]
        or result["partial"]
        or result["pending"]
        or not any(r["state"] == "missing" and r["address"] == address for r in result["rows"])
    ):
        raise ValueError("请重新核对提交情况")
    return dict(
        to_addr=address,
        subject="请确认提交进度 · " + spec["keyword"],
        body_text=f"您好，\n\n想跟进一下「{spec['keyword']}」的提交进度。如已提交，烦请告知邮件主题或提交时间，方便我核对。\n\n谢谢！",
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
