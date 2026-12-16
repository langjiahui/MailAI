"""Background runs, input receipts, snapshot validation and local artifact retention."""

import base64
import hashlib
import json
import logging
import multiprocessing
import re
import tempfile
import threading
import time
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from .. import config, db, mail_assistant
from ..account_guard import start_account_thread
from ..mail_time import LOCAL_DAY
from . import skills, weekly_adapter, weekly_review

log = logging.getLogger(__name__)
MAX_UPLOAD = 12 * 1024 * 1024
MAX_FILES = 24 * 1024 * 1024
STATES = ("running", "ready", "waiting", "failed", "canceled")
INCOMPLETE = "收件箱与本地原信不一致，请先完整同步并核对风险邮件"
MISSING = "运行记录不存在"
FAILED = "技能运行未完成，请核对材料后重试"
TIMEOUT = "技能运行超时，请检查邮件和附件大小"
_lock = threading.Lock()
_active = {}


def _options(data):
    week = date.fromisoformat(data["week"])
    if week.weekday() != 0 or week.year < 2000 or week.year > 2099:
        raise ValueError("请选择统计周的周一")
    options = dict(week=week.isoformat(), mode=data["mode"], verify=data["verify"], uploads={})
    for key in ("bsms_from", "bsms_to"):
        options[key] = date.fromisoformat(data[key]).isoformat() if data.get(key) else ""
    if bool(options["bsms_from"]) != bool(options["bsms_to"]) or options["bsms_from"] > options["bsms_to"]:
        raise ValueError("请填写完整的出差表日期范围")
    return options


def _inputs(data, options, c):
    files = {}
    if data.get("resume"):
        old = c.execute(
            "SELECT options FROM skill_runs WHERE id=? AND name=? AND digest=?",
            (data["resume"], data["name"], data["digest"]),
        ).fetchone()
        if not old or json.loads(old[0])["week"] != options["week"]:
            raise ValueError(MISSING)
        for role, filename, content in c.execute(
            "SELECT role,filename,data FROM skill_files WHERE run_id=? AND role NOT IN ('pptx','xlsx')",
            (data["resume"],),
        ):
            files[role] = (filename, content)
    for role, item in data["files"].items():
        if role not in weekly_adapter.ROLES:
            raise ValueError(skills.INVALID)
        if item is None:
            files.pop(role, None)
            continue
        content = base64.b64decode(item["content"], validate=True)
        files[role] = (item["name"], content)
    for role, (filename, content) in files.items():
        if (
            role not in weekly_adapter.ROLES
            or not re.fullmatch(r'[^\\/:*?"<>|\x00-\x1f]{1,120}\.xlsx?', filename, re.I)
            or len(filename.encode()) > 240
            or not content
            or len(content) > MAX_UPLOAD
        ):
            raise ValueError("请使用不超过 12 MB 的 XLS 或 XLSX 文件")
        options["uploads"][role] = filename
    if sum(len(raw) for _, raw in files.values()) > MAX_FILES:
        raise ValueError("补充材料合计不能超过 24 MB")
    return files


def _record(c, run_id):
    row = c.execute("SELECT * FROM skill_runs WHERE id=?", (run_id,)).fetchone()
    if not row:
        raise ValueError(MISSING)
    record = dict(row)
    for key in ("options", "result"):
        record[key] = json.loads(record[key])
    record["pinned"] = bool(record["options"].pop("pinned", False))
    if record["state"] == "running" and _active.get(config.DB_PATH) != run_id:
        record["interrupted"] = True
        record["state"] = "failed"
        record["result"] = {"message": FAILED}
    record["outputs"] = [
        dict(r)
        for r in c.execute(
            """SELECT role,filename,length(data) bytes FROM skill_files
        WHERE run_id=? AND role IN ('pptx','xlsx')""",
            (run_id,),
        )
    ]
    return record


def get(key):
    with db.conn() as c:
        return _record(c, key)


def history(name):
    with db.conn() as c:
        return [
            _record(c, r[0])
            for r in c.execute("SELECT id FROM skill_runs WHERE name=? ORDER BY rowid DESC", (name,))
        ]


def change(run_id, action):
    with db.conn() as c:
        if action == "cancel":
            c.execute("UPDATE skill_runs SET state='canceled' WHERE id=? AND state='running'", (run_id,))
        elif action in ("pin", "unpin"):
            changed = c.execute(
                """UPDATE skill_runs SET options=json_set(options,'$.pinned',?)
                   WHERE id=? AND state='ready'""", (int(action == "pin"), run_id)
            ).rowcount
            if not changed:
                raise ValueError(MISSING)
        elif action == "remove":
            c.execute("DELETE FROM skill_runs WHERE id=?", (run_id,))
        else:
            raise ValueError(skills.INVALID)
    return {"ok": True}


def download(run_id, role):
    if role not in ("pptx", "xlsx"):
        raise ValueError(MISSING)
    with db.conn() as c:
        row = c.execute(
            "SELECT filename,data FROM skill_files WHERE run_id=? AND role=?", (run_id, role)
        ).fetchone()
    if not row:
        raise ValueError(MISSING)
    return tuple(row)


def _progress(key, stage, **extra):
    with db.conn(notify=False) as c:
        if not c.execute(
            "UPDATE skill_runs SET result=? WHERE id=? AND state='running'",
            (json.dumps(dict(stage=stage, **extra)), key),
        ).rowcount:
            raise InterruptedError


def _check_running(key):
    if not key:
        return
    with db.conn(notify=False) as c:
        if not c.execute("SELECT 1 FROM skill_runs WHERE id=? AND state='running'", (key,)).fetchone():
            raise InterruptedError


def _server_dates(since, key=None):
    """Reconcile UIDs and INTERNALDATE only. Never log in through a skill."""
    from ..imap_client import MailClient

    folder = config.INBOX_FOLDER
    with MailClient() as mail:
        generation = mail._uid_validity(mail.client.select_folder(folder, readonly=True))
        if not generation or generation != db.get_uid_validity(folder):
            raise ValueError(INCOMPLETE)
        uids = list(mail.client.search(["SINCE", since]))
        if len(uids) > 10000:
            raise ValueError("邮件量超过本次处理上限")
        dates = {}
        for offset in range(0, len(uids), 250):
            _check_running(key)
            chunk = uids[offset : offset + 250]
            values = mail.client.fetch(chunk, ["INTERNALDATE", "RFC822.SIZE"])
            for uid in chunk:
                item = values.get(uid, {})
                when = item.get(b"INTERNALDATE")
                size = item.get(b"RFC822.SIZE")
                if not isinstance(when, datetime) or not size:
                    raise ValueError(INCOMPLETE)
                dates[uid] = (when.astimezone().isoformat(), int(size))
    return dates


def _snapshot(root, options, key=None):
    since = weekly_adapter.opening(date.fromisoformat(options["week"]))
    checked = datetime.now(timezone.utc).isoformat(timespec="seconds")
    dates = _server_dates(since, key) if options["verify"] else None
    base = Path(config.RAW_DIR).resolve()
    if not config.RAW_DIR or not base.is_dir():
        raise ValueError(INCOMPLETE)
    with db.conn() as c:
        rows = c.execute(
            f"""SELECT id,uid,date,created_at,raw_path,processing_complete,verdict,
            reviewed,score,feedback,pending_action FROM emails WHERE folder=? AND remote_missing=0 AND status='inbox'
            AND (CASE WHEN ? THEN uid IN (SELECT value FROM json_each(?))
            ELSE {LOCAL_DAY}>=? END) ORDER BY id LIMIT 10001""",
            (config.INBOX_FOLDER, dates is not None, json.dumps(list(dates or {})), since.isoformat()),
        ).fetchall()
    if len(rows) > 10000:
        raise ValueError("邮件量超过本次处理上限")
    if dates is not None and set(dates) != {r["uid"] for r in rows}:
        raise ValueError(INCOMPLETE)
    if not rows:
        raise ValueError("当前范围没有匹配的邮件")
    messages = []
    size = skipped = 0
    (root / "mail").mkdir()
    for index, row in enumerate(rows):
        if index % 32 == 0:
            _check_running(key)
        r = dict(row)
        path = Path(r["raw_path"] or "").resolve()
        if (
            not r["processing_complete"]
            or r["pending_action"]
            or mail_assistant.needs_risk_attention(r)
            or not path.is_relative_to(base)
            or not path.is_file()
        ):
            skipped += 1
            continue
        length = path.stat().st_size
        if not 0 < length <= 32 * 1024 * 1024 or (dates is not None and length != dates[r["uid"]][1]):
            skipped += 1
            continue
        size += length
        if size > 2 * 1024**3:
            raise ValueError("邮件量超过本次处理上限")
        if dates is not None:
            received = dates[r["uid"]][0]
        else:
            received = datetime.fromisoformat(r["date"] or r["created_at"]).astimezone().isoformat()
        target = root / "mail" / str(r["id"])
        with path.open("rb") as f:
            raw = f.read(length + 1)
        if len(raw) != length:
            raise ValueError(INCOMPLETE)
        target.write_bytes(raw)
        messages.append(dict(id=r["id"], received=received))
    if (dates is not None and skipped) or not messages:
        raise ValueError(INCOMPLETE)
    info = dict(options=options, since=since.isoformat(), checked=checked, messages=messages)
    (root / "snapshot.json").write_text(json.dumps(info), "utf-8")
    return dict(scanned=len(messages), skipped=skipped, since=info["since"], checked=checked)


def _review_params(key, expected):
    with db.conn(notify=False) as c:
        row = c.execute("""SELECT digest FROM skill_runs WHERE id=? AND state='running'""", (key,)).fetchone()
        if not row:
            raise InterruptedError
        manifest = skills.check(c, skills.WEEKLY, row[0])
    # Pin all transport arguments before checking the authorized destination again.
    params = dict(provider=config.LLM_PROVIDER, base_url=config.LLM_BASE_URL, model=config.LLM_MODEL,
                  verify_ssl=config.LLM_VERIFY_SSL, extra_params=dict(config.LLM_EXTRA_PARAMS),
                  api_key=config.LLM_API_KEY)
    if (not expected or expected != manifest.get("review_target")
            or weekly_review.target() != expected or weekly_review.destination(params) != expected):
        raise ValueError(weekly_review.CHANGED)
    return params


def _render(key, root, target=None):
    context = multiprocessing.get_context("spawn")
    parent, child = context.Pipe() if target else (None, None)
    process = context.Process(target=weekly_adapter.worker, args=(str(root), child), daemon=True)
    try:
        process.start()
        if child:
            child.close()
        deadline = time.monotonic() + (1800 if target else 300)
        reviewer = weekly_review.Reviewer(lambda: _review_params(key, target), deadline)
        while process.is_alive():
            if time.monotonic() > deadline:
                raise ValueError(weekly_review.LIMIT if target else TIMEOUT)
            _check_running(key)
            if not parent:
                process.join(1)
            elif parent.poll(0.5):
                try:
                    request = json.loads(parent.recv_bytes(16 * 1024**2))
                except EOFError:
                    parent.close()
                    parent = None
                    continue
                if request.get("kind") not in ("activity", "management"):
                    raise ValueError(weekly_review.INVALID)
                _progress(key, request["kind"], review_progress=request["progress"])
                receipt = reviewer.review(request)
                _check_running(key)
                parent.send_bytes(json.dumps(receipt, ensure_ascii=False).encode())
        if process.exitcode:
            raise ValueError(FAILED)
        return reviewer.calls
    finally:
        if parent:
            parent.close()
        if child:
            child.close()
        if process.is_alive():
            process.terminate()
            process.join(3)
            if process.is_alive():
                process.kill()
                process.join()
        process.close()


def _execute(key, root):
    with db.conn() as c:
        run = _record(c, key)
        options = run["options"]
        skills.check(c, run["name"], run["digest"])
        package = c.execute("SELECT package FROM agent_skills WHERE name=?", (run["name"],)).fetchone()[0]
        if (hashlib.sha256(package).hexdigest() != run["digest"]
                or skills.inspect_package(package)["base"] != "native"):
            raise ValueError(skills.INVALID)
        (root / "package.zip").write_bytes(package)
        files = _inputs(dict(run, resume=key, files={}), options, c)
        for role, (name, data) in files.items():
            path = root / "input" / role
            path.mkdir(parents=True)
            (path / name).write_bytes(data)
    _progress(key, "verify" if options["verify"] else "local")
    scope = _snapshot(root, options, key)
    _progress(key, "analyze")
    calls = _render(key, root, options.get("review_target"))
    result = json.loads((root / "result.json").read_text("utf-8"))
    result.update(scope)
    if options.get("ai_review"):
        result["review_calls"] = calls
        result["management_reviewed"] = result.get("management_mode") == "模型复核 · 周报原文"
        progress = result.get("review_progress") or {}
        if result["status"] in ("report_generated", "report_reused") and (
            not progress or progress["remaining"] or progress["checked"] != progress["total"]
        ):
            raise ValueError(weekly_review.INVALID)
    ready = result["status"] in ("report_generated", "report_reused", "workbook_generated")
    files = {}
    for path in (root / "out").iterdir():
        role = path.suffix[1:]
        if role in ("pptx", "xlsx") and path.is_file() and not path.is_symlink():
            if path.stat().st_size > 64 * 1024**2:
                raise ValueError(FAILED)
            label = "营销周报" if options["verify"] else "本机预览-营销周报"
            files[role] = (f"{label}-{options['week']}-{key[:8]}.{role}", path.read_bytes())
    if ready and not {"xlsx", *(["pptx"] if options["mode"] == "both" else [])} <= files.keys():
        raise ValueError(FAILED)
    with db.conn() as c:
        if not c.execute(
            "UPDATE skill_runs SET state=?,result=? WHERE id=? AND state='running'",
            ("ready" if ready else "waiting", json.dumps(result, ensure_ascii=False), key),
        ).rowcount:
            return
        for role, (name, data) in files.items():
            c.execute("INSERT INTO skill_files VALUES(?,?,?,?)", (key, role, name, data))


def _background(key, account):
    try:
        with tempfile.TemporaryDirectory(prefix="mailai-skill-") as temp:
            _execute(key, Path(temp))
    except InterruptedError:
        pass
    except Exception as exc:
        log.warning("Skill run failed: %s", type(exc).__name__)
        message = (
            str(exc)
            if type(exc) is ValueError
            and str(exc)
            in (
                *weekly_review.ERRORS,
                skills.weekly_trust.UNTRUSTED, skills.WEEKLY_UNSUPPORTED,
                INCOMPLETE,
                FAILED,
                TIMEOUT,
                skills.INVALID,
                skills.STALE,
                "当前范围没有匹配的邮件",
                "邮件量超过本次处理上限",
            )
            else FAILED
        )
        with db.conn() as c:
            c.execute(
                "UPDATE skill_runs SET state='failed',result=json_set(result,'$.message',?) WHERE id=? AND state='running'",
                (message, key),
            )
    finally:
        with _lock:
            _active.pop(account, None)


def _prune(c, name):
    # Keep all pinned results plus the ten most recent unpinned runs.
    c.execute(
        """DELETE FROM skill_runs WHERE id IN
        (SELECT id FROM skill_runs WHERE name=? AND coalesce(json_extract(options,'$.pinned'),0)=0
         ORDER BY rowid DESC LIMIT -1 OFFSET 10)""", (name,)
    )


def submit(data, *, schedule_token=None):
    options = _options(data)
    account = config.DB_PATH
    key = uuid.uuid4().hex
    with _lock:
        if account in _active:
            raise ValueError("当前账号已有技能运行中")
        with db.conn() as c:
            c.execute("BEGIN IMMEDIATE")
            if data["name"] != skills.WEEKLY:
                raise ValueError(skills.INVALID)
            manifest = skills.check(c, data["name"], data["digest"])
            reviewable = skills.supports_review(data["digest"], manifest)
            if manifest["base"] != "native" or (not reviewable and data["digest"] not in skills.WEEKLY_RELEASES):
                raise ValueError(skills.INVALID)
            options["skill_version"] = manifest.get("version")
            if data.get("ai_review"):
                if (schedule_token or not reviewable or options["mode"] != "both"
                        or not manifest.get("review_target") or manifest["review_target"] != weekly_review.target()):
                    raise ValueError(weekly_review.CHANGED)
                options.update(ai_review=True, review_target=manifest["review_target"])
            files = _inputs(data, options, c)
            c.execute(
                "INSERT INTO skill_runs VALUES(?,?,?,?, 'running',?, '{}')",
                (
                    key,
                    data["name"],
                    data["digest"],
                    datetime.now().isoformat(timespec="seconds"),
                    json.dumps(options),
                ),
            )
            for role, (name, content) in files.items():
                c.execute("INSERT INTO skill_files VALUES(?,?,?,?)", (key, role, name, content))
            if schedule_token and not c.execute(
                """UPDATE agent_schedules SET run_id=?,wake_at=? WHERE token=? AND run_id IS NULL
                   AND task_id IN (SELECT id FROM agent_tasks WHERE state='active')""",
                (key, (datetime.now()+timedelta(seconds=10)).isoformat(), schedule_token)
            ).rowcount:
                raise ValueError(skills.STALE)
            _prune(c, data["name"])
        _active[account] = key
        try:
            start_account_thread(lambda: _background(key, account), name="mailai-skill")
        except BaseException:
            _active.pop(account, None)
            raise
    return dict(id=key)
