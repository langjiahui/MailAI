"""Bridge for the independently distributed marketing-weekly-analysis package.

Recheck the authenticated runtime in the child before importing code. No xAgent setup, login or sync entry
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

from . import skills, weekly_trust

ROLES = ("roster", "bsms", "history", "focus", "review")


def opening(week):
    epoch = date(2026, 10, 19)
    return epoch if week >= epoch else week - timedelta(days=21)


def _load(root):
    package = (root / "package.zip").read_bytes()
    manifest = skills.inspect_package(package)
    if manifest["base"] != "native" or manifest["name"] != skills.WEEKLY:
        raise ValueError(skills.INVALID)
    files = weekly_trust.relative_files(skills.unpack(package))
    if manifest["digest"] not in skills.WEEKLY_RELEASES:
        files = weekly_trust.runtime(files)
    for name, data in files.items():
        target = root / "engine" / skills.WEEKLY / name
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


def _deferred_history(packet, folder, read):
    """Bind v2.8 history to the exact snapshot, batch and pending task IDs."""
    pending = {t["id"]: t for t in packet["tasks"] if "history_count" in t}
    name = packet.pop("history_file", None)
    if not pending and name is None:
        return {}
    batch = packet["batch"]
    if not re.fullmatch("[a-f0-9]{16}", batch) or name != f"history-{batch}.json":
        raise ValueError(skills.INVALID)
    doc = read(folder / name)
    rows = doc.get("tasks")
    if (doc.get("revision") != packet["revision"] or doc.get("batch") != batch
            or not isinstance(rows, dict) or rows.keys() != pending.keys()):
        raise ValueError(skills.INVALID)
    for key, task in pending.items():
        shown = task.get("history", [])
        if (not isinstance(rows[key], list) or len(rows[key]) != task["history_count"]
                or rows[key][:len(shown)] != shown):
            raise ValueError(skills.INVALID)
    return rows


def _review(weekly, archive, state, output, response, channel):
    """Keep snapshots and receipts inside the offline child. Only JSON crosses the pipe."""
    revision = response["revision"]
    if not re.fullmatch("[a-f0-9]{12}", revision):
        raise ValueError(skills.INVALID)
    folder = state / revision

    def read(path):
        source = Path(path)
        if (source.resolve().parent != folder.resolve() or source.is_symlink()
                or source.suffix != ".json" or source.stat().st_size > 8 * 1024**2):
            raise ValueError(skills.INVALID)
        return json.loads(source.read_text("utf-8"))

    attempts = {}
    error = ""
    checkpoints = 0
    while response.get("status") in ("analysis_ready", "first_release_ready", "review_update_ready"):
        # Newer engines pause for delivery. Only an already authorized review
        # channel may resume the same snapshot, never execute package commands.
        if response["status"] != "analysis_ready":
            checkpoints += 1
            if checkpoints > 3:
                raise ValueError(skills.INVALID)
            response = dict(status="analysis_ready", revision=response.get("revision"))
        if response.get("revision") != revision:
            raise ValueError(skills.INVALID)
        sys.argv = ["weekly.py", "render", "--revision", revision, "--week", state.name, "--output", str(output)]
        kind = "activity" if response.get("activity_review") else "management"
        path = response.get(kind + "_review")
        if path:
            packet = read(path)
            if packet["revision"] != revision:
                raise ValueError(skills.INVALID)
            if kind == "activity" and "tasks" not in packet:
                batch = packet.get("batch")
                if not isinstance(batch, str) or not re.fullmatch("[a-f0-9]{16}", batch):
                    raise ValueError(skills.INVALID)
                detail = read(folder / f"detail-{batch}.json")
                if (detail.get("revision") != revision or detail.get("batch") != batch
                        or not isinstance(detail.get("tasks"), list) or not detail["tasks"]):
                    raise ValueError(skills.INVALID)
                packet = detail
            token = "batch" if kind == "activity" else "digest"
            key = (kind, packet[token], len(packet.get("tasks", [])))
            attempts[key] = attempts.get(key, 0) + 1
            if attempts[key] > 3:
                channel.send_bytes(b'{"kind":"invalid"}')
                raise ValueError(skills.INVALID)
            request = dict(kind=kind, progress=response.get("review_progress") or {})
            if kind == "management":
                request["index"] = read(response["management_index"])
            else:
                request["history"] = _deferred_history(packet, folder, read)
            # Identifiers are supplied by the host, never guessed by the model.
            identity = {k: packet.pop(k) for k in ("revision", token)}
            if error or response.get("invalid_items"):
                packet["validation"] = error or str(response["invalid_items"])[:500]
            request["packet"] = packet
            channel.send_bytes(json.dumps(request, ensure_ascii=False).encode())
            receipt = json.loads(channel.recv_bytes(512 * 1024))
            if kind == "management" and receipt.get("items") == []:
                # Explicit no-evidence verdict. Keep validated activity reviews.
                sys.argv.append("--local-only")
            else:
                file = archive / "receipt.json"
                file.write_text(json.dumps(dict(receipt, **identity), ensure_ascii=False), "utf-8")
                sys.argv.extend(["--" + kind + "-review", str(file)])
        elif error:
            raise ValueError(skills.INVALID)
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            weekly.render_snapshot(weekly.parse(), archive, weekly.load_chat())
        updated = json.loads(stdout.getvalue())
        if updated.get("status") in ("activity_review_invalid", "management_review_invalid"):
            error = str(updated.get("message", ""))[:300]
        else:
            error = ""
            response = updated
    return response


def _render(root, info, channel=None):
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
    if hasattr(args, "stage_review"):
        args.stage_review = channel is not None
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
    if channel is not None and response.get("status") in ("analysis_ready", "first_release_ready"):
        response = _review(weekly, archive, state, delivery / "report.pptx", response, channel)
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
        for k in ("status", "message", "revision", "pages", "input_receipts", "blockers",
                  "review_progress", "management_mode")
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


def worker(directory, channel=None):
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
    result = _render(root, info, channel)
    (root / "result.json").write_text(json.dumps(result, ensure_ascii=False), "utf-8")
