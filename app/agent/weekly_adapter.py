"""Bridge for the independently distributed marketing-weekly-analysis package.

Only digest-pinned releases may be imported. No xAgent setup, login or sync entry
point is called. The child receives a temporary snapshot, never an account object.
"""

import contextlib
import hashlib
import io
import json
import os
import re
import socket
import sys
from datetime import date, timedelta
from pathlib import Path

from . import skills

ROLES = ("roster", "bsms", "history", "focus", "review")


def opening(week):
    epoch = date(2026, 10, 19)
    return epoch if week >= epoch else week - timedelta(days=21)


def _load(root):
    package = (root / "package.zip").read_bytes()
    if hashlib.sha256(package).hexdigest() not in skills.WEEKLY_RELEASES:
        raise ValueError(skills.INVALID)
    for name, data in skills.unpack(package).items():
        target = root / "engine" / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    sys.path.insert(0, str(root / "engine" / skills.WEEKLY / "scripts"))
    import weekly

    return weekly


def _offline(*args, **kwargs):
    raise PermissionError("Offline report renderer")


def _archive(root, info):
    import mail_sync
    from sources import has_reporting_attachment

    ids = {}
    with contextlib.closing(mail_sync.db_open(root)) as conn, conn:
        for record in info["messages"]:
            raw = (root.parent / "mail" / str(record["id"])).read_bytes()
            msg = mail_sync.PARSER.parsebytes(raw)
            if not (
                mail_sync.WEEKLY.search(str(msg.get("Subject", "")))
                or has_reporting_attachment(msg)
                or mail_sync.read_feedback(msg)
            ):
                continue
            sha = hashlib.sha256(raw).hexdigest()
            ids.setdefault(sha, record["id"])
            conn.execute("INSERT OR IGNORE INTO sources VALUES(?,?)", (sha, raw))
            conn.execute("INSERT INTO inbox VALUES(1,?,?,'new',?)", (record["id"], record["received"], sha))
        # Coverage is for this snapshot. Only 'verified' has server receipt times.
        conn.execute("INSERT INTO coverage VALUES(1,?,?,0)", (info["since"], info["checked"]))
    return ids


def _render(root, info):
    weekly = _load(root)
    archive = root / "archive"
    ids = _archive(archive, info)
    out = root / "out"
    out.mkdir()
    delivery = (root / "delivery").resolve()
    delivery.mkdir()
    os.environ.update(WORKSPACE_ARTIFACTS_DIR=str(delivery), WORKSPACE_SCRATCH_DIR=str(root))
    options = info["options"]
    sys.argv = ["weekly.py", "report", "--week", options["week"], "--output", str(delivery / "report.pptx")]
    if options["mode"] == "excel":
        sys.argv[-1] = str(delivery / "report.xlsx")
        sys.argv.append("--excel-only")
    for role in ROLES:
        if role in options["uploads"]:
            sys.argv.extend(["--" + role, str(root / "input" / role / options["uploads"][role])])
    if "bsms" in options["uploads"] and options.get("bsms_from") and options.get("bsms_to"):
        sys.argv.extend(["--bsms-from", options["bsms_from"], "--bsms-to", options["bsms_to"]])
    args = weekly.parse()
    # Recent xAgent releases default to staged model review. MailAI uses the local rules.
    if getattr(args, "stage_review", False):
        args.stage_review = False
    start, end, since = weekly.period(args, {})
    if since.isoformat() != info["since"]:
        raise ValueError("Invalid coverage")
    state = archive / "weeks" / str(start)
    inputs, issue = weekly.stage_inputs(args, state, start, {})
    if issue:
        return dict(status=issue, message=weekly.prompt(issue, start, end))
    stdout = io.StringIO()
    with contextlib.redirect_stdout(stdout):
        weekly.report(args, archive, start, end, since, inputs, None)
    response = json.loads(stdout.getvalue())
    # Newer renderers can also emit a separate follow-up workbook.
    for role in ("xlsx", "pptx"):
        if response.get(role):
            artifact = Path(response[role])
            if (
                artifact.parent != delivery or artifact.suffix.lower() != f".{role}"
                or not artifact.is_file() or artifact.is_symlink()
            ):
                raise ValueError("Invalid report output")
            artifact.replace(out / f"report.{role}")
    result = {
        k: response[k]
        for k in ("status", "message", "revision", "pages", "input_receipts", "blockers")
        if k in response
    }
    result["matched"] = len(ids)
    revision = response.get("revision")
    if revision and re.fullmatch("[a-f0-9]{12}", revision):
        data = json.loads((state / revision / "analysis.json").read_text("utf-8"))
        result["sources"] = [
            dict(email_id=ids[item["mail"]], name=item["name"], count=item["visits"])
            for item in data["collection"]["attachments"]
            if item["mail"] in ids
        ][:300]
        if (state / revision / "manifest.json").is_file():
            manifest = json.loads((state / revision / "manifest.json").read_text("utf-8"))
            result["notes"] = {}
            for topic in ("briefing", "readiness", "response", "travel", "focus", "sources"):
                try:
                    from evidence import DETAIL_ACTION

                    text = weekly.explain(data, manifest, dict(topic=topic))["message"].replace(
                        DETAIL_ACTION, "可下载 Excel 并核对原信。"
                    )
                    if not options["verify"]:
                        text = text.replace("邮箱检查至", "本机快照时间")
                    result["notes"][topic] = text[:10000]
                except (KeyError, IndexError, TypeError, ValueError):
                    continue
    if not options["verify"]:
        result["message"] = (
            result.get("message", "")
            .replace("周报邮箱已同步", "仅核对本机邮件")
            .replace("邮箱检查至", "本机快照时间")
        )
    return result


def worker(directory):
    """Spawn-only entry point. Return JSON and Office files, not Python objects."""
    root = Path(directory)
    os.chdir(root)
    for key in tuple(os.environ):
        if key.upper() not in ("SYSTEMROOT", "WINDIR", "LANG", "LC_ALL", "TZ", "PATH"):
            os.environ.pop(key, None)
    os.environ.update(HOME=directory, USERPROFILE=directory, TMPDIR=directory, TEMP=directory, TMP=directory)
    socket.socket.connect = _offline
    socket.create_connection = _offline
    sys.dont_write_bytecode = True
    info = json.loads((root / "snapshot.json").read_text("utf-8"))
    result = _render(root, info)
    (root / "result.json").write_text(json.dumps(result, ensure_ascii=False), "utf-8")
