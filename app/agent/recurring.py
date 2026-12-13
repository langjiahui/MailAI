"""Explicit, local-time recurring watches. No sending or server mailbox operations."""

import hashlib
import json
import logging
import threading
import uuid
from datetime import date, datetime, time, timedelta

from .. import config, db, system_settings, task_notifications
from ..account_context import current, use
from ..account_guard import start_account_thread
from ..ui_copy import ui_text
from . import outcomes, reports, skill_runs, skills, tasks

log = logging.getLogger(__name__)
_lock = threading.Lock()


def initialize(c):
    c.execute("""CREATE TABLE IF NOT EXISTS agent_schedules (
        task_id TEXT PRIMARY KEY, slot TEXT, wake_at TEXT, token TEXT, model TEXT,
        attempts INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'scheduled',
        last_at TEXT, conversation_id INTEGER, run_id TEXT)""")
    if "last_slot" not in {r[1] for r in c.execute("PRAGMA table_info(agent_schedules)")}:
        c.execute("ALTER TABLE agent_schedules ADD COLUMN last_slot TEXT")
    c.execute("""CREATE TABLE IF NOT EXISTS agent_schedule_history (
        id INTEGER PRIMARY KEY, task_id TEXT NOT NULL, slot TEXT NOT NULL, finished TEXT NOT NULL,
        state TEXT NOT NULL, reason TEXT NOT NULL, scanned INTEGER, seconds INTEGER NOT NULL,
        conversation_id INTEGER, run_id TEXT)""")
    c.execute("CREATE INDEX IF NOT EXISTS agent_history_task ON agent_schedule_history(task_id, id)")
    c.execute("CREATE INDEX IF NOT EXISTS agent_schedule_wake ON agent_schedules(wake_at)")


def _model():
    if not system_settings._current_model_verified():
        raise ValueError("请先配置并验证模型")
    destination = [config.LLM_PROVIDER, config.LLM_BASE_URL, config.LLM_MODEL,
                   config.LLM_VERIFY_SSL, config.LLM_EXTRA_PARAMS]
    return hashlib.sha256(json.dumps(destination, sort_keys=True).encode()).hexdigest()


def validate(data, kind):
    plan = data.get("schedule")
    if not plan:
        return None
    mode = plan.get("mode")
    day = plan.get("day")
    if (type(day) is not int or not -1 <= day <= 6 or mode not in ("local", "ai", "native")
            or plan.get("confirmed") is not True or (mode == "ai" and kind not in reports.PROMPTS)
            or (mode == "native" and (day < 0 or kind != "weekly"
                or data.get("recipe") != skills.WEEKLY or data.get("recipe_digest") not in skills.WEEKLY_RELEASES))):
        raise ValueError("请确认定时任务的执行方式和时间")
    if plan.get("weekdays") and day != -1:
        raise ValueError("请确认定时任务的执行方式和时间")
    at = datetime.strptime(plan["time"], "%H:%M").strftime("%H:%M")
    result = dict(day=day, time=at, mode=mode)
    if plan.get("weekdays"):
        result["weekdays"] = True
    if mode == "ai":
        result["destination"] = _model()
    return result


def _next(spec, after):
    plan = spec["schedule"]
    day = max(date.fromisoformat(spec["start"]), after.date())
    if plan["day"] >= 0:
        day += timedelta(days=(plan["day"] - day.weekday()) % 7)
    when = datetime.combine(day, time.fromisoformat(plan["time"]))
    if when <= after:
        when += timedelta(days=1 if plan["day"] < 0 else 7)
    if plan.get("weekdays") and when.weekday() >= 5:
        when += timedelta(days=7 - when.weekday())
    if spec["end"] and when.date() > date.fromisoformat(spec["end"]):
        return None
    return when.isoformat(timespec="seconds")


def configure(c, key, spec, active=True):
    c.execute("""UPDATE skill_runs SET state='canceled' WHERE state='running'
                 AND id=(SELECT run_id FROM agent_schedules WHERE task_id=?)""", (key,))
    c.execute("DELETE FROM agent_schedules WHERE task_id=?", (key,))
    if not active or not spec.get("schedule"):
        return
    slot = _next(spec, datetime.now())
    if not slot:
        raise ValueError("结束日期前没有可用的执行时间")
    model = spec["schedule"].get("destination")
    if spec["schedule"]["mode"] == "ai" and model != _model():
        raise ValueError("请重新确认定时分析使用的模型")
    c.execute("INSERT INTO agent_schedules(task_id,slot,wake_at,model) VALUES(?,?,?,?)",
              (key, slot, slot, model))


def retry(key, revision):
    with db.conn() as c:
        c.execute("BEGIN IMMEDIATE")
        row = c.execute("""SELECT t.spec FROM agent_tasks t JOIN agent_schedules s ON s.task_id=t.id
            WHERE t.id=? AND t.revision=? AND t.state='active' AND s.state='failed'
              AND s.last_slot IS NOT NULL AND (s.slot IS NULL OR s.slot>?)""", (key, revision, tasks.now())).fetchone()
        if not row:
            raise ValueError(reports.STALE)
        spec = json.loads(row[0])
        skills.recipe(c, spec)
        plan = spec["schedule"]
        if plan["mode"] == "ai" and plan.get("destination") != _model():
            raise ValueError("请重新确认定时分析使用的模型")
        c.execute("""UPDATE agent_schedules SET slot=last_slot,wake_at=?,state='retry',attempts=1
                     WHERE task_id=?""", (tasks.now(), key))


def due():
    with db.conn(notify=False) as c:
        if not c.execute("SELECT 1 FROM sqlite_master WHERE name='agent_schedules'").fetchone():
            return []
        return [r[0] for r in c.execute("""SELECT t.id FROM agent_schedules s
            JOIN agent_tasks t ON t.id=s.task_id WHERE t.state='active' AND s.wake_at<=?
            ORDER BY s.wake_at LIMIT 8""", (tasks.now(),))]


def _claim(key, now):
    with db.conn(notify=False) as c:
        c.execute("BEGIN IMMEDIATE")
        row = c.execute("""SELECT t.id,t.spec,t.generation,t.revision,s.* FROM agent_tasks t
            JOIN agent_schedules s ON t.id=s.task_id WHERE t.id=? AND t.state='active' AND s.wake_at<=?""",
            (key, now.isoformat())).fetchone()
        if not row:
            return None
        job = dict(row)
        job["started"] = datetime.now()
        spec = job["spec"] = json.loads(job["spec"])
        slot = datetime.fromisoformat(job["slot"])
        # After sleep or shutdown catch up only the latest missed occurrence.
        if not job["run_id"]:
            step = timedelta(days=1 if spec["schedule"]["day"] == -1 else 7)
            end = datetime.combine(date.fromisoformat(spec["end"]), time.max) if spec["end"] else now
            latest = slot + ((min(now, end) - slot) // step) * step
            if spec["schedule"].get("weekdays") and latest.weekday() >= 5:
                latest -= timedelta(days=latest.weekday() - 4)
            if latest > slot:
                job["attempts"] = 0
                job["slot"] = latest.isoformat(timespec="seconds")
        job["token"] = uuid.uuid4().hex
        c.execute("""UPDATE agent_schedules SET state='running',token=?,slot=?,attempts=?,wake_at=?
                     WHERE task_id=?""", (job["token"], job["slot"], job["attempts"],
                                           (now + timedelta(minutes=10)).isoformat(), key))
        return job


def _guard(c, job):
    row = c.execute("""SELECT t.generation FROM agent_tasks t JOIN agent_schedules s ON t.id=s.task_id
        WHERE t.state='active' AND t.id=? AND s.token=?""", (job["id"], job["token"])).fetchone()
    if not row:
        raise ValueError(reports.STALE)
    if row[0] != job["generation"]:
        if "digest" not in job or tasks.input_digest(c, job["scope"]) != job["digest"]:
            raise ValueError(reports.STALE)
        job["generation"] = row[0]


def _renew(job):
    with db.conn(notify=False) as c:
        _guard(c, job)
        c.execute("UPDATE agent_schedules SET wake_at=? WHERE token=?",
                  ((datetime.now()+timedelta(minutes=10)).isoformat(), job["token"]))
    if job["spec"]["schedule"]["mode"] == "ai" and job["model"] != _model():
        raise ValueError("请重新确认定时分析使用的模型")


def _model_call(job, fn, *args):
    # The retry inside chat_json must use the same verified endpoint as the first
    # attempt, even if another window changes providers during a batch.
    snapshot = dict(current.get() or {})
    for key in ("LLM_PROVIDER", "LLM_BASE_URL", "LLM_MODEL", "LLM_API_KEY", "LLM_VERIFY_SSL", "LLM_EXTRA_PARAMS"):
        snapshot[key] = getattr(config, key)
    with use(snapshot):
        _renew(job)
        return fn(*args)


def _report(job, day):
    spec = job["spec"]
    start = day if spec["schedule"]["day"] < 0 else day - timedelta(days=day.weekday())
    scope = job["scope"] = dict(spec, start=max(spec["start"], str(start)), end=str(day))
    with db.conn(notify=False) as c:
        c.execute("BEGIN")
        job["digest"] = tasks.input_digest(c, scope)
        _guard(c, job)
        template = skills.recipe(c, spec)
    result = {}
    while True:
        _renew(job)
        result = tasks._build(scope, result, False, resume=bool(result))
        if not result["partial"] and not result["pending"]:
            break
    job["scanned"] = result["scanned"]
    rows = [r for r in result["rows"] if r["state"] == "received"]
    label = f"{outcomes.title(spec)} · {day}"
    text = f"已核对 {result['scanned']} 封，可用 {len(rows)} 封。范围为 {scope['start']} 至 {day} 的本机已同步邮件。"
    if spec["skill"] == "unread":
        text = f"{scope['start']} 至 {day}，当前收件箱已同步的未读邮件共 {result['scanned']} 封。"
        card = dict(kind="skill_report", title=label, headers=["核对结果", "数量", "原信 ID"],
                    rows=[["未读邮件", str(result["scanned"]), ""]], ids=[],
                    scope=[r["email_id"] for r in result["rows"]], watch_id=job["id"])
    elif spec["schedule"]["mode"] == "ai" and rows:
        points = next(value for event, value in reports._steps(
            job, rows, template, check=_renew, invoke=_model_call) if event == "points")
        card = outcomes.artifact(job, rows, points, label)
        text += " 已按节选生成报告，请核实原信。"
    else:
        labels = dict(received="已收到", review="待核实", missing="当前范围未找到",
                      unmatched="名单外", reply="仅回复", pending="待解析")
        counts = [[labels[k], str(n), ""] for k, n in result["counts"].items()]
        card = dict(kind="skill_report", title=label, headers=["核对结果", "数量", "原信 ID"],
                    rows=counts or [["匹配邮件", "0", ""]],
                    ids=[], scope=[r["email_id"] for r in rows], watch_id=job["id"])
        text += " 本次仅做本地统计，未调用模型。"
    return card, text, "ready"


def _weekly(job, day):
    spec = job["spec"]
    week = str(day - timedelta(days=day.weekday()))
    with db.conn() as c:
        skills.check(c, skills.WEEKLY, spec["recipe_digest"])
    if not job["run_id"]:
        data = dict(name=skills.WEEKLY, digest=spec["recipe_digest"], files={}, verify=False, week=week, mode="both")
        skill_runs.submit(data, schedule_token=job["token"])
        return None
    run = skill_runs.get(job["run_id"])
    if run.get("interrupted") and not job["attempts"]:
        # A process restart loses the worker, but its durable row still says running.
        # Retire it and reserve one replacement for the same reporting week.
        with db.conn() as c:
            c.execute("BEGIN IMMEDIATE")
            if not c.execute("""UPDATE agent_schedules SET run_id=NULL,attempts=1
                     WHERE token=? AND run_id=?""", (job["token"], job["run_id"])).rowcount:
                raise ValueError(reports.STALE)
            c.execute("UPDATE skill_runs SET state='failed' WHERE id=? AND state='running'", (job["run_id"],))
            job["started"] = datetime.fromisoformat(run["created"])
            _record(c, job, "retry", error=ValueError(skill_runs.FAILED))
        job.update(run_id=None, attempts=1)
        return _weekly(job, day)
    if run["state"] == "running":
        with db.conn(notify=False) as c:
            c.execute("UPDATE agent_schedules SET wake_at=? WHERE token=?",
                      ((datetime.now()+timedelta(seconds=10)).isoformat(), job["token"]))
        return None
    job["started"] = datetime.fromisoformat(run["created"])
    job["scanned"] = run["result"].get("scanned")
    if run["state"] not in ("ready", "waiting"):
        raise ValueError(skill_runs.FAILED)
    return run["id"], week, run["state"]


def _record(c, job, state, cid=None, error=None):
    # No raw exception messages, mail, preferences or model credentials in history.
    reason = ""
    if error:
        reason = {
            "请先配置并验证模型": "model",
            "请重新确认定时分析使用的模型": "model",
            reports.STALE: "changed",
            skills.STALE: "skill",
            "当前账号已有技能运行中": "busy",
            skill_runs.FAILED: "weekly",
        }.get(str(error), "failed")
    elapsed = max(0, int((datetime.now() - job["started"]).total_seconds()))
    c.execute("""INSERT INTO agent_schedule_history
        (task_id,slot,finished,state,reason,scanned,seconds,conversation_id,run_id)
        VALUES(?,?,?,?,?,?,?,?,?)""",
        (job["id"], job["slot"], tasks.now(), state, reason, job.get("scanned"), elapsed, cid, job["run_id"]))
    c.execute("""DELETE FROM agent_schedule_history WHERE task_id=? AND id IN
        (SELECT id FROM agent_schedule_history WHERE task_id=? ORDER BY id DESC LIMIT -1 OFFSET 30)""",
        (job["id"], job["id"]))


def run_one(key, now=None):
    job = _claim(key, now or datetime.now())
    if not job:
        return
    slot = datetime.fromisoformat(job["slot"])
    native = job["spec"]["schedule"]["mode"] == "native"
    try:
        result = _weekly(job, slot.date()) if native else _report(job, slot.date())
        if result is None:
            return
        state = result[2]
        with db.conn() as c:
            c.execute("BEGIN IMMEDIATE")
            if native:
                run_id, week, _ = result
                cid = outcomes.resume_weekly(c, run_id, week, job["spec"]["recipe_digest"])
            else:
                _guard(c, job)
                card, text, _ = result
                cid = outcomes.save(c, card, text)
            _finish(c, job, slot, state, cid)
            _record(c, job, state, cid)
    except Exception as exc:
        log.warning("Scheduled task did not finish (%s)", type(exc).__name__)
        state, cid = "failed", None
        with db.conn() as c:
            c.execute("BEGIN IMMEDIATE")
            if not c.execute("""SELECT 1 FROM agent_schedules s JOIN agent_tasks t ON t.id=s.task_id
                                WHERE token=? AND t.state='active'""", (job["token"],)).fetchone():
                return
            if not job["attempts"] and not job["run_id"]:
                _record(c, job, "retry", error=exc)
                c.execute("""UPDATE agent_schedules SET state='retry',attempts=1,token=NULL,wake_at=?
                             WHERE token=?""", (((now or datetime.now())+timedelta(minutes=5)).isoformat(),job["token"]))
                return
            _finish(c, job, slot, state, None)
            _record(c, job, state, error=exc)
    try:
        body = {"ready": ui_text("定时任务已完成，点击查看成果。"),
                "waiting": ui_text("定时任务需要补充材料。"),
                "failed": ui_text("定时任务未完成，请检查任务设置。")}[state]
        task_notifications.deliver("MailAI", body, dict(accountId=config.ACCOUNT_ID, watchId=key, conversationId=cid))
    except Exception:
        log.warning("Desktop notification unavailable")


def _finish(c, job, slot, state, cid):
    upcoming = _next(job["spec"], slot)
    if not c.execute("""UPDATE agent_schedules SET last_slot=slot,slot=?,wake_at=?,last_at=?,conversation_id=?,
        state=?,token=NULL,run_id=NULL,attempts=0 WHERE token=? AND task_id IN
        (SELECT id FROM agent_tasks WHERE state='active')""",
        (upcoming, upcoming, tasks.now(), cid, state, job["token"])).rowcount:
        raise ValueError(reports.STALE)


def schedule(accounts):
    if not accounts or not _lock.acquire(blocking=False):
        return

    def work():
        try:
            for key, account in accounts:
                try:
                    with use(dict(ACCOUNT_ID=key, DB_PATH=account["db_path"], IMAP_USER=account.get("user", ""),
                                  RAW_DIR=account.get("raw_dir", ""))):
                        for task_id in due():
                            try:
                                run_one(task_id)
                            except Exception:
                                log.exception("Could not process scheduled watch")
                except Exception:
                    log.exception("Could not read account schedules")
        finally:
            _lock.release()

    try:
        start_account_thread(work, name="mailai-scheduled-reports")
    except BaseException:
        _lock.release()
        raise
