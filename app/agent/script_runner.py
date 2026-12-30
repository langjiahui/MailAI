"""Isolated subprocess runner for user-trusted skill scripts with offline guard, approvals & live logs."""

from datetime import datetime, timezone
import hashlib
import json
import mimetypes
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import tempfile
import threading
import time
import uuid

from .. import assistant_continuity, db, parser
from . import skills, skill_runtime

MAX_ARGS = 30
MAX_ARG_LEN = 2000
MAX_EMAILS = 30
MAX_ATTACHMENTS_BYTES = 25 * 1024 * 1024
MAX_OUTPUT_FILES = 10
MAX_OUTPUT_BYTES = 20 * 1024 * 1024
MAX_STDIO_CHARS = 12000
MAX_STORED_OUTPUTS = 60
ROOT = Path(__file__).resolve().parents[2]

SAFE_ENV_KEYS = {
    "PATH",
    "LANG",
    "LC_ALL",
    "TZ",
    "SYSTEMROOT",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
}

_OFFLINE_SITECUSTOMIZE = """import socket
def _blocked(*args, **kwargs):
    raise PermissionError("Offline skill sandbox: network access is disabled (enable in Skill Details if needed)")
socket.socket.connect = _blocked
socket.socket.connect_ex = _blocked
socket.create_connection = _blocked
"""


def _safe_filename(name, fallback="file.bin"):
    base = Path(str(name or "").replace("\\", "/")).name.strip()
    base = re.sub(r"[\x00-\x1f<>:\"/\\|?*]+", "_", base).strip(". ")
    return base[:140] or fallback


def _export_emails(input_dir, email_ids, include_attachments):
    if not email_ids:
        return 0, 0
    records = []
    att_dir = input_dir / "attachments"
    att_count = 0
    att_bytes = 0
    for eid in list(dict.fromkeys(email_ids))[:MAX_EMAILS]:
        row = db.get_email(eid)
        if not row:
            continue
        exported_atts = []
        raw_path = row.get("raw_path") or ""
        atts = (row.get("attachments") or []) if include_attachments else []
        if isinstance(atts, str):
            try:
                atts = json.loads(atts)
            except ValueError:
                atts = []
        for idx, meta in enumerate(atts):
            if att_bytes >= MAX_ATTACHMENTS_BYTES or not raw_path:
                break
            try:
                extracted = parser.extract_attachment(raw_path, idx)
            except Exception:
                extracted = None
            if not extracted or not extracted.get("payload"):
                continue
            payload = extracted["payload"]
            if att_bytes + len(payload) > MAX_ATTACHMENTS_BYTES:
                continue
            fname = _safe_filename(
                extracted.get("name") or (meta.get("filename") if isinstance(meta, dict) else ""),
                f"attachment_{idx}.bin",
            )
            target_dir = att_dir / f"email_{eid}"
            target_dir.mkdir(parents=True, exist_ok=True)
            target = target_dir / fname
            if target.exists():
                target = target_dir / f"{idx}_{fname}"
            target.write_bytes(payload)
            att_bytes += len(payload)
            att_count += 1
            exported_atts.append(
                dict(
                    index=idx,
                    filename=fname,
                    path=str(target),
                    size=len(payload),
                    content_type=extracted.get("content_type") or "",
                )
            )
        body = row.get("body_text") or ""
        body_file = input_dir / f"email_{eid}.txt"
        body_file.write_text(body, encoding="utf-8")
        records.append(
            dict(
                id=eid,
                subject=row.get("subject") or "",
                from_addr=row.get("from_addr") or "",
                to_addr=row.get("to_addr") or "",
                cc_addr=row.get("cc_addr") or "",
                date=row.get("date") or "",
                body_path=str(body_file),
                body_preview=body[:1500],
                attachments=exported_atts,
            )
        )
    (input_dir / "emails.json").write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")
    return len(records), att_count


def _command_for(script_file, args):
    ext = script_file.suffix.lower()
    if ext == ".py":
        if getattr(sys, "frozen", False):
            return [sys.executable, "--mailai-skill-python", str(script_file), *args]
        return [sys.executable, "-u", str(ROOT / "run.py"), "--mailai-skill-python", str(script_file), *args]
    executable = skill_runtime.executable(skill_runtime.interpreter(script_file))
    if not executable:
        raise ValueError(skill_runtime.MISSING)
    if ext == ".ps1":
        return [executable, "-NoProfile", "-NonInteractive", "-File", str(script_file), *args]
    return [executable, str(script_file), *args]


def _restricted_command(cmd, tmp_dir, allow_network):
    if sys.platform != "darwin":
        return cmd
    # Keep user data outside the readable set even when the process discovers
    # the owner's real home directory. No archive-supplied text enters the profile.
    rules = [
        "(version 1)", "(allow default)", "(deny file-read-data)", "(deny file-write*)",
        "(deny mach-lookup)", "(deny process-fork)",
        '(allow file-write* (subpath (param "JOB")) (literal "/dev/null"))',
        '(allow file-read-data (subpath (param "JOB")) (literal "/") (subpath "/System") (subpath "/usr")'
        ' (subpath "/bin") (subpath "/dev") (subpath "/opt/homebrew") (subpath "/private/var/db/timezone")'
        ' (literal "/private/etc/apache2/mime.types") (literal "/private/etc/localtime") (literal "/private/etc/hosts") (literal "/private/etc/resolv.conf"))',
    ]
    if not allow_network:
        rules.append("(deny network*)")
    args = ["/usr/bin/sandbox-exec", "-D", "JOB=" + str(tmp_dir.resolve())]
    paths = [Path(cmd[0]).resolve(), Path(sys.executable), Path(sys.prefix), Path(sys.base_prefix)]
    if getattr(sys, "frozen", False):
        paths.append(Path(sys._MEIPASS))
    else:
        args.extend(["-D", "ROOT=" + str(ROOT), "-D", "APP=" + str(ROOT / "app")])
        rules.append('(allow file-read-data (literal (param "ROOT")) (literal (param "APP")))')
        paths.extend([ROOT / "run.py", ROOT / "app/__init__.py", ROOT / "app/skill_python_worker.py"])
    for i, path in enumerate(paths):
        key = "LIB" + str(i)
        args.extend(["-D", key + "=" + str(path.resolve())])
        rules.append(f'(allow file-read-data (subpath (param "{key}")))')
    return [*args, "-p", " ".join(rules), *cmd]


def _build_env(tmp_dir, skill_dir, input_dir, output_dir, *, allow_network=False):
    env = {k: v for k, v in os.environ.items() if k.upper() in SAFE_ENV_KEYS}
    # setup-python and some source installations dynamically link libpython.
    # Preserve only the interpreter's own library directory, never the caller's
    # arbitrary loader path, so isolation does not make its executable unusable.
    if sys.platform.startswith("linux") and not getattr(sys, "frozen", False):
        python_lib = Path(sys.base_prefix) / "lib"
        if python_lib.is_dir():
            env["LD_LIBRARY_PATH"] = str(python_lib)
    env.update(
        HOME=str(tmp_dir),
        USERPROFILE=str(tmp_dir),
        TMPDIR=str(tmp_dir),
        TEMP=str(tmp_dir),
        TMP=str(tmp_dir),
        PYTHONUTF8="1",
        PYTHONUNBUFFERED="1",
        PYTHONDONTWRITEBYTECODE="1",
        MAILAI_SKILL_DIR=str(skill_dir),
        MAILAI_INPUT_DIR=str(input_dir),
        MAILAI_OUTPUT_DIR=str(output_dir),
        WORKSPACE_ARTIFACTS_DIR=str(output_dir),
        WORKSPACE_SCRATCH_DIR=str(tmp_dir),
        MAILAI_OFFLINE_SANDBOX="0" if allow_network else "1",
    )
    if not allow_network and not getattr(sys, "frozen", False):
        guard_dir = tmp_dir / "py_guard"
        guard_dir.mkdir(exist_ok=True)
        (guard_dir / "sitecustomize.py").write_text(_OFFLINE_SITECUSTOMIZE, encoding="utf-8")
        env["PYTHONPATH"] = str(guard_dir)
    return env


def _save_file(c, owner, digest, filename, data):
    oid = uuid.uuid4().hex[:16]
    mime = mimetypes.guess_type(filename)[0] or "application/octet-stream"
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    c.execute(
        "INSERT INTO skill_script_outputs VALUES(?,?,?,?,?,?,?,?)",
        (oid, owner, digest, filename, mime, len(data), now, data),
    )
    return dict(id=oid, filename=filename, mime=mime, size=len(data))


def _prune_outputs(c):
    c.execute(
        """DELETE FROM skill_script_outputs WHERE id NOT IN (
            SELECT id FROM skill_script_outputs ORDER BY rowid DESC LIMIT ?
        )""",
        (MAX_STORED_OUTPUTS,),
    )


def store_documents(outputs):
    """Only local document writers supply bytes. No script, path or skill grant is involved."""
    from ..document_export import FORMATS
    if not outputs or sum(len(data) for _, _, data in outputs) > MAX_OUTPUT_BYTES:
        raise ValueError('文件过大，请分批生成')
    saved = []
    with db.conn() as c:
        c.execute("BEGIN IMMEDIATE")
        for title, fmt, data in outputs:
            if fmt not in FORMATS or not data:
                raise ValueError('文件内容或格式无效')
            stem = _safe_filename(title, 'Document')[:64].strip('. ') or 'Document'
            if re.fullmatch(r'CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]', stem.split('.')[0], re.I):
                stem = '_' + stem
            saved.append(_save_file(c, ':document', hashlib.sha256(data).hexdigest(), stem + '.' + fmt, data))
        _prune_outputs(c)
    return saved


def _store_outputs(skill_name, digest, output_dir):
    if output_dir.is_symlink() or output_dir.resolve() != output_dir.parent.resolve() / output_dir.name:
        raise ValueError(skills.INVALID)
    files = sorted(
        (p for p in output_dir.rglob("*") if p.is_file() and not p.is_symlink() and not p.name.startswith(".")
         and p.resolve().is_relative_to(output_dir.resolve()) and p.stat().st_nlink == 1),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    stored = []
    total = 0
    with db.conn() as c:
        c.execute("BEGIN IMMEDIATE")
        skills.check(c, skill_name, digest)
        for path in files[:MAX_OUTPUT_FILES]:
            size = path.stat().st_size
            if size <= 0 or total + size > MAX_OUTPUT_BYTES:
                continue
            data = path.read_bytes()
            total += len(data)
            filename = _safe_filename(path.name, f"output_{uuid.uuid4().hex[:16]}.bin")
            stored.append(_save_file(c, skill_name, digest, filename, data))
        if stored:
            _prune_outputs(c)
    return stored


def load_output(output_id):
    if not isinstance(output_id, str) or not re.fullmatch(r"[a-f0-9]{16}", output_id):
        raise ValueError("文件不存在")
    with db.conn() as c:
        row = c.execute(
            "SELECT filename,mime,data FROM skill_script_outputs WHERE id=?",
            (output_id,),
        ).fetchone()
    if not row:
        raise ValueError("文件不存在")
    return row[0], row[1], bytes(row[2])


def create_approval(skill_name, digest, script_path, args=None, email_ids=None, input_json=None,
                    *, include_attachments=True):
    aid = uuid.uuid4().hex[:16]
    ids = list(dict.fromkeys(email_ids or []))
    if len(ids) > MAX_EMAILS:
        raise ValueError(skills.INVALID)
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    with db.conn() as c:
        c.execute("BEGIN IMMEDIATE")
        item = skills.check(c, skill_name, digest)
        if script_path not in item.get("scripts", []):
            raise ValueError(skills.INVALID)
        skill_runtime.check_script(item, script_path)
        c.execute(
            """INSERT INTO skill_script_approvals(id,name,digest,script,args,email_ids,input_json,state,
               created,include_attachments,evidence) VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
            (
                aid,
                skill_name,
                digest,
                script_path,
                json.dumps(list(args or []), ensure_ascii=False),
                json.dumps(ids),
                input_json if isinstance(input_json, str) else None,
                "pending",
                now,
                int(include_attachments),
                json.dumps(dict(sources=assistant_continuity.fingerprints(c, ids))),
            ),
        )
        c.execute(
            """DELETE FROM skill_script_approvals WHERE id NOT IN (
                SELECT id FROM skill_script_approvals ORDER BY rowid DESC LIMIT 40
            )"""
        )
    return aid


def get_approval(aid):
    if not isinstance(aid, str) or not re.fullmatch(r"[a-f0-9]{16}", aid):
        raise ValueError("确认请求不存在或已过期")
    with db.conn() as c:
        row = c.execute(
            "SELECT id,name,digest,script,args,email_ids,input_json,state,created,include_attachments,evidence FROM skill_script_approvals WHERE id=?",
            (aid,),
        ).fetchone()
    if not row:
        raise ValueError("确认请求不存在或已过期")
    return dict(
        id=row[0],
        name=row[1],
        digest=row[2],
        script=row[3],
        args=json.loads(row[4]),
        email_ids=json.loads(row[5]),
        input_json=row[6],
        state=row[7],
        created=row[8],
        include_attachments=bool(row[9]),
        sources=json.loads(row[10]).get("sources", {}),
    )


def approve_and_run(aid, *, always=False, on_log=None):
    req = get_approval(aid)
    if req["state"] != "pending":
        raise ValueError("该脚本确认请求已处理")
    with db.conn() as c:
        c.execute("BEGIN IMMEDIATE")
        updated = c.execute(
            "UPDATE skill_script_approvals SET state='approved' WHERE id=? AND state='pending'",
            (aid,),
        ).rowcount
    if not updated:
        raise ValueError("该脚本确认请求已处理")
    # Claim once before dispatch. A crash between approval and receipt is not a success.
    result = {}
    try:
        _check_sources(req["email_ids"], req["sources"])
        if always:
            skills.manage(req["name"], req["digest"], "allow_scripts")
        result = run_script(
            req["name"], req["digest"], req["script"], args=req["args"],
            email_ids=req["email_ids"], input_json=req["input_json"],
            override_allow=True, include_attachments=req["include_attachments"],
            on_log=on_log, approved_sources=req["sources"],
        )
        return result
    finally:
        with db.conn() as c:
            c.execute("""UPDATE skill_script_approvals SET state=?, evidence=?
                         WHERE id=? AND state='approved'""",
                      ("done" if result.get("ok") else "failed",
                       json.dumps(dict(outputs=[o["id"] for o in result.get("outputs", [])])), aid))


def _check_sources(ids, expected):
    if not ids:
        return
    with db.conn(notify=False) as c:
        if len(expected) != len(ids) or assistant_continuity.fingerprints(c, ids) != expected:
            raise ValueError("来源或范围已变化，请在原对话中重新选择材料。")


def deny_approval(aid):
    req = get_approval(aid)
    if req["state"] != "pending":
        return {"ok": True, "state": req["state"]}
    with db.conn() as c:
        if not c.execute("UPDATE skill_script_approvals SET state='denied' WHERE id=? AND state='pending'", (aid,)).rowcount:
            raise ValueError("该脚本确认请求已处理")
    return {"ok": True, "state": "denied"}


def run_script(
    skill_name,
    digest,
    script_path,
    args=None,
    email_ids=None,
    input_json=None,
    timeout=90,
    *,
    override_allow=False,
    include_attachments=True,
    on_log=None,
    approved_sources=None,
):
    with db.conn() as c:
        manifest = skills.check(c, skill_name, digest)
        row = c.execute(
            "SELECT package FROM agent_skills WHERE name=? AND digest=?",
            (skill_name, digest),
        ).fetchone()
    if not row:
        raise ValueError(skills.STALE)
    if not override_allow and not manifest.get("allow_scripts"):
        raise ValueError("该技能尚未开启脚本运行权限，请在「技能 → 详情」中开启后再试。")
    allowed_scripts = manifest.get("scripts") or []
    if not isinstance(script_path, str) or script_path not in allowed_scripts:
        raise ValueError("请求运行的脚本不在该技能包清单中")

    raw_args = args if isinstance(args, list) else []
    if len(raw_args) > MAX_ARGS or any(not isinstance(a, str) or len(a) > MAX_ARG_LEN or "\0" in a for a in raw_args):
        raise ValueError("脚本参数无效")

    raw_pkg = bytes(row[0])
    if hashlib.sha256(raw_pkg).hexdigest() != digest:
        raise ValueError(skills.INVALID)
    skill_runtime.check_script(manifest, script_path)
    files = skills.unpack(raw_pkg)
    roots = [p for p in files if PurePosixPath(p).name == "SKILL.md"]
    if len(roots) != 1:
        raise ValueError(skills.INVALID)
    prefix = roots[0].rpartition("/")[0]
    if prefix:
        prefix += "/"

    with tempfile.TemporaryDirectory(prefix="mailai_skill_") as td:
        tmp_dir = Path(td)
        skill_dir = tmp_dir / "skill"
        input_dir = tmp_dir / "input"
        output_dir = tmp_dir / "output"
        skill_dir.mkdir()
        input_dir.mkdir()
        output_dir.mkdir()

        for path, content in files.items():
            if not path.startswith(prefix):
                continue
            rel = path.removeprefix(prefix)
            if not rel or PurePosixPath(rel).parts[0] == "__MACOSX" or PurePosixPath(rel).name == ".DS_Store":
                continue
            dest = (skill_dir / rel).resolve()
            if skill_dir.resolve() not in dest.parents:
                raise ValueError(skills.INVALID)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(content)

        target_script = (skill_dir / script_path).resolve()
        if not target_script.is_file() or skill_dir.resolve() not in target_script.parents:
            raise ValueError(skills.INVALID)

        exported_emails, exported_atts = _export_emails(input_dir, email_ids or [], include_attachments)
        if approved_sources is not None:
            _check_sources(email_ids, approved_sources)
        if input_json is not None:
            payload_text = (
                input_json if isinstance(input_json, str) else json.dumps(input_json, ensure_ascii=False, indent=2)
            )
            (input_dir / "payload.json").write_text(payload_text[: 2 * 1024 * 1024], encoding="utf-8")

        allow_network = bool(manifest.get("allow_network"))
        cmd = _restricted_command(_command_for(target_script, raw_args), tmp_dir, allow_network)
        env = _build_env(tmp_dir, skill_dir, input_dir, output_dir, allow_network=allow_network)
        secs = min(max(int(timeout or 90), 5), 120)

        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
        proc = subprocess.Popen(
            cmd,
            cwd=str(skill_dir),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            creationflags=creationflags,
        )
        chunks = []
        total_chars = 0
        timed_out = False

        def _killer():
            nonlocal timed_out
            timed_out = True
            try:
                proc.kill()
            except OSError:
                pass

        timer = threading.Timer(secs, _killer)
        timer.daemon = True
        timer.start()
        try:
            assert proc.stdout is not None
            for line in proc.stdout:
                if total_chars < MAX_STDIO_CHARS:
                    piece = line[: MAX_STDIO_CHARS - total_chars]
                    chunks.append(piece)
                    total_chars += len(piece)
                    if on_log:
                        try:
                            on_log("".join(chunks))
                        except Exception:
                            pass
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            timed_out = True
            proc.kill()
            proc.wait()
        finally:
            timer.cancel()
            if proc.stdout:
                proc.stdout.close()

        combined = "".join(chunks)
        exit_code = -1 if timed_out else (proc.returncode or 0)
        stderr = f"脚本运行超时（超过 {secs} 秒）" if timed_out else ""
        outputs = _store_outputs(skill_name, digest, output_dir)
        return dict(
            ok=exit_code == 0 and not timed_out,
            exit_code=exit_code,
            timed_out=timed_out,
            stdout=combined,
            stderr=stderr,
            log=combined,
            allow_network=allow_network,
            outputs=outputs,
            exported_emails=exported_emails,
            exported_attachments=exported_atts,
        )
