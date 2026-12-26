"""Account-local Skill library. Documents are data. Verify code separately from package metadata."""

import base64
import hashlib
import io
import json
import re
import stat
import zipfile
import zlib
from pathlib import PurePosixPath

import yaml

from .. import db
from . import skill_runtime, workiq, weekly_trust

LIMIT = 8 * 1024 * 1024
WEEKLY = weekly_trust.NAME
WEEKLY_SHA = "f36bce7e271f897f28c3dc12815eeb666b018aa70a9c4c2a2ad0e4bbcbdddfcd"
# Legacy pins remain valid independently of the publisher signing protocol.
# WEEKLY_SHA remains the original 1.7.6 pin for existing installations.
WEEKLY_RELEASES = {
    WEEKLY_SHA: "1.7.6",
    "439bea0e57f62eea1dec1f17b3b50fd64df8ab3fe78b134076ae9cff25489d71": "1.8.0",
    "a600d8d8571bfcd8b2e28997d59b9f5e27033872cfad267fd343f78a9b2b156c": "1.9.0",
    "b3944245d4f263642d6bd0246367622e1ee05cca752c60a9025715be3dd151af": "1.10.0",
    "81a3f94e5c4887b4ff7bf117f82b99c78d5ebb5586009087fdd1be9f1ba93271": "1.13.0",
    "2a28974fb11bb42e6415b2393259da5832b0d8c418528daaf8d7b79b6e50efc9": "2.7.0",
    "34c4af89bd959bab390d58bd5b43b71d8e08d0a4bebead7687e332233aa4da97": "2.8.0",
}
WEEKLY_UNSUPPORTED = weekly_trust.UNSUPPORTED
BASES = ("collection", "weekly", "quotes", "project", "cleanup")
INVALID = "技能包格式无效，请检查名称、版本及文件内容"
STALE = "技能已停用、移除或更新，请重新打开技能库"


def supports_review(digest, manifest=None):
    # Each staged protocol needs explicit validation against the pinned renderer.
    return WEEKLY_RELEASES.get(digest) in ("2.7.0", "2.8.0") or bool(
        manifest and manifest.get("protocol") == weekly_trust.PROTOCOL
        and manifest.get("name") == WEEKLY and manifest.get("digest") == digest
        and manifest.get("base") == "native"
    )


def weekly_metadata(files):
    raw = files.get("SKILL.md", b"")
    if len(raw) > 64000:
        raise ValueError(WEEKLY_UNSUPPORTED)
    try:
        return _markdown(raw.decode("utf-8-sig").strip())
    except ValueError as exc:
        raise ValueError(WEEKLY_UNSUPPORTED) from exc


def _weekly(info):
    return dict(name=WEEKLY, title="营销周报智能分析", base="native", keyword="", instructions="",
                description="核对人员、走访、出差计划及重点客户，生成同版 Excel 和可编辑 PPT。", **info)


def initialize(c):
    c.execute("""CREATE TABLE IF NOT EXISTS agent_skills(
        name TEXT PRIMARY KEY, digest TEXT NOT NULL, manifest TEXT NOT NULL,
        enabled INTEGER NOT NULL, package BLOB NOT NULL)""")
    c.execute("""CREATE TABLE IF NOT EXISTS skill_previous(
        name TEXT PRIMARY KEY, digest TEXT NOT NULL, version TEXT NOT NULL, package BLOB NOT NULL)""")
    c.execute("""CREATE TABLE IF NOT EXISTS skill_runs(
        id TEXT PRIMARY KEY, name TEXT NOT NULL, digest TEXT NOT NULL,
        created TEXT NOT NULL, state TEXT NOT NULL, options TEXT NOT NULL, result TEXT NOT NULL)""")
    c.execute("""CREATE TABLE IF NOT EXISTS skill_files(
        run_id TEXT NOT NULL, role TEXT NOT NULL, filename TEXT NOT NULL, data BLOB NOT NULL,
        PRIMARY KEY(run_id,role))""")
    c.execute("""CREATE TRIGGER IF NOT EXISTS delete_skill_files AFTER DELETE ON skill_runs
        BEGIN DELETE FROM skill_files WHERE run_id=OLD.id; END""")
    c.execute("""CREATE TABLE IF NOT EXISTS skill_script_outputs(
        id TEXT PRIMARY KEY, name TEXT NOT NULL, digest TEXT NOT NULL,
        filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
        created TEXT NOT NULL, data BLOB NOT NULL)""")
    c.execute("""CREATE TABLE IF NOT EXISTS skill_script_approvals(
        id TEXT PRIMARY KEY, name TEXT NOT NULL, digest TEXT NOT NULL,
        script TEXT NOT NULL, args TEXT NOT NULL, email_ids TEXT NOT NULL,
        input_json TEXT, state TEXT NOT NULL, created TEXT NOT NULL)""")
    columns = {r[1] for r in c.execute("PRAGMA table_info(skill_script_approvals)")}
    if "include_attachments" not in columns:
        c.execute("ALTER TABLE skill_script_approvals ADD COLUMN include_attachments INTEGER NOT NULL DEFAULT 0")
    if "evidence" not in columns:
        c.execute("ALTER TABLE skill_script_approvals ADD COLUMN evidence TEXT NOT NULL DEFAULT '{}'")


def unpack(raw):
    files = {}
    total = 0
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        if len(archive.infolist()) > 160:
            raise ValueError(INVALID)
        for info in archive.infolist():
            path = PurePosixPath(info.filename)
            total += info.file_size
            if (
                not path.parts
                or path.is_absolute()
                or ".." in path.parts
                or ":" in info.filename
                or "\\" in info.filename
                or info.flag_bits & 1
                or total > 32 * 1024 * 1024
                or stat.S_ISLNK(info.external_attr >> 16)
                or info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
            ):
                raise ValueError(INVALID)
            if info.is_dir():
                continue
            if str(path) in files:
                raise ValueError(INVALID)
            with archive.open(info) as f:
                files[str(path)] = f.read(info.file_size + 1)
            if len(files[str(path)]) != info.file_size:
                raise ValueError(INVALID)
    return files


UNSUPPORTED = "请将可执行脚本放入通用技能的 scripts 目录，并检查文件类型及路径。"
TEXT_EXTS = {".txt", ".md", ".json", ".csv", ".tsv", ".yaml", ".yml"}
SCRIPT_EXTS = {".py", ".sh", ".bash", ".zsh", ".js", ".mjs", ".cjs", ".rb", ".pl", ".ps1", ".bat", ".cmd"}


def pack_folder(data):
    """Normalize directory uploads so preview and final installation have the same digest."""
    out = io.BytesIO()
    try:
        items = json.loads(data)
        if not isinstance(items, list) or not 1 <= len(items) <= 160:
            raise ValueError(INVALID)
        names = set()
        with zipfile.ZipFile(out, "w") as archive:
            for item in items:
                name = item["path"]
                if (
                    not isinstance(name, str)
                    or not name
                    or len(name) > 240
                    or "\x00" in name
                    or name in names
                ):
                    raise ValueError(INVALID)
                names.add(name)
                archive.writestr(zipfile.ZipInfo(name), base64.b64decode(item["content"], validate=True))
    except (KeyError, TypeError, ValueError, RecursionError, OverflowError) as exc:
        raise ValueError(INVALID) from exc
    return out.getvalue()


def _documents(files):
    cleaned = {
        p: content
        for p, content in files.items()
        if not PurePosixPath(p).parts[0] == "__MACOSX"
        and PurePosixPath(p).name != ".DS_Store"
    }
    roots = [p for p in cleaned if PurePosixPath(p).name in ("SKILL.md", "mailai.skill.json")]
    if len(roots) != 1:
        raise ValueError(INVALID)
    main = roots[0]
    prefix = main.rpartition("/")[0]
    if prefix:
        prefix += "/"
    extras = {}
    scripts = []
    assets_count = 0
    for path, content in cleaned.items():
        if path == main:
            continue
        if not path.startswith(prefix):
            raise ValueError(UNSUPPORTED)
        key = path.removeprefix(prefix)
        parts = PurePosixPath(key).parts
        if len(key) > 180 or not key.isprintable() or any(part.startswith(".") for part in parts):
            raise ValueError(UNSUPPORTED)
        suffix = PurePosixPath(key).suffix.lower()
        if key == "mailai.runtime.json":
            continue
        if key.startswith("scripts/") and suffix in SCRIPT_EXTS:
            if len(scripts) >= 60 or len(content) > 2 * 1024 * 1024:
                raise ValueError(INVALID)
            scripts.append(key)
        elif suffix in SCRIPT_EXTS or (key.startswith("scripts/") and suffix not in TEXT_EXTS | {".toml", ".xml", ".xsd"}):
            raise ValueError(UNSUPPORTED)
        elif (
            key.startswith(("references/", "assets/"))
            and suffix in TEXT_EXTS
            and b"\0" not in content
            and len(content) <= 256000
            and len(extras) < 40
        ):
            try:
                extras[key] = content.decode("utf-8-sig")
            except UnicodeError:
                assets_count += 1
        else:
            assets_count += 1
    return cleaned[main], extras, sorted(scripts), assets_count, skill_runtime.describe(cleaned, prefix, scripts)


def read_resource(name, digest, path, offset):
    with db.conn() as c:
        manifest = check(c, name, digest)
        if path not in manifest.get("resources", {}):
            raise ValueError(INVALID)
        raw = c.execute(
            "SELECT package FROM agent_skills WHERE name=? AND digest=?", (name, digest)
        ).fetchone()
        if not raw:
            raise ValueError(STALE)
        raw = raw[0]
    # The entire archive was checked at install. Inflate only the requested member.
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        root = next(
            i for i in archive.infolist() if not i.is_dir() and PurePosixPath(i.filename).name == "SKILL.md"
        )
        target = PurePosixPath(root.filename).parent / path
        member = next(i for i in archive.infolist() if not i.is_dir() and PurePosixPath(i.filename) == target)
        return archive.read(member).decode("utf-8-sig")[offset : offset + 3200]


def _markdown(text):
    head, sep, body = text.replace("\r\n", "\n").removeprefix("---\n").partition("\n---\n")
    if not text.replace("\r\n", "\n").startswith("---\n") or not sep:
        raise ValueError(INVALID)
    # Parse scalar metadata only. Reject tags, aliases, duplicate keys and deeply nested YAML.
    if len(head) > 6000:
        raise ValueError(INVALID)
    try:
        depth = 0
        for event in yaml.parse(head, Loader=yaml.BaseLoader):
            if getattr(event, "anchor", None) or getattr(event, "tag", None):
                raise ValueError(INVALID)
            if isinstance(event, yaml.events.CollectionStartEvent):
                depth += 1
                if depth > 4:
                    raise ValueError(INVALID)
            elif isinstance(event, yaml.events.CollectionEndEvent):
                depth -= 1
        node = yaml.compose(head, Loader=yaml.BaseLoader)
        if not isinstance(node, yaml.MappingNode):
            raise ValueError(INVALID)
        data = {}
        seen = set()
        for k, v in node.value:
            if not isinstance(k, yaml.ScalarNode) or k.value in seen:
                raise ValueError(INVALID)
            seen.add(k.value)
            if k.value in ("name", "description", "version", "title", "base", "keyword"):
                if not isinstance(v, yaml.ScalarNode):
                    raise ValueError(INVALID)
                data[k.value] = v.value
    except yaml.YAMLError as exc:
        raise ValueError(INVALID) from exc
    if not {"base", "keyword"} & data.keys():
        data["base"] = "instruction"
    data["instructions"] = body.strip()
    return data


def _manifest(raw, digest):
    curated = workiq.identify(digest)
    if curated:
        return workiq.manifest(curated)
    if digest in WEEKLY_RELEASES:
        return _weekly(dict(version=WEEKLY_RELEASES[digest], supports_review=supports_review(digest),
                            provenance="pinned"))
    resources = {}
    scripts = []
    assets_count = 0
    runtime = {}
    if raw.startswith(b"PK"):
        files = unpack(raw)
        # A matching path is a diagnostic hint only, never permission to run code.
        if f"{WEEKLY}/scripts/weekly.py" in files or (
            "scripts/weekly.py" in files and WEEKLY.encode() in files.get("SKILL.md", b"")[:4096]
        ):
            engine = weekly_trust.relative_files(files)
            return _weekly(weekly_trust.verify(engine, weekly_metadata(engine)))
        raw, resources, scripts, assets_count, runtime = _documents(files)
    if len(raw) > 64000:
        raise ValueError(INVALID)
    text = raw.decode("utf-8-sig").strip()
    data = _markdown(text) if text.startswith("---") else json.loads(text)
    if isinstance(data, dict) and data.get("name") == WEEKLY:
        raise ValueError(WEEKLY_UNSUPPORTED)
    if not isinstance(data, dict) or set(data) - {
        "name",
        "version",
        "title",
        "base",
        "keyword",
        "description",
        "instructions",
    }:
        raise ValueError(INVALID)
    general = text.startswith("---") and data.get("base") == "instruction"
    if (resources or scripts or assets_count or runtime) and not general:
        raise ValueError(UNSUPPORTED)
    result = {}
    for key, limit, default in [
        ("name", 64, ""),
        ("title", 80, data.get("name")),
        ("version", 32, "1.0.0"),
        ("base", 20, "weekly"),
        ("keyword", 120, ""),
        ("description", 1024 if general else 500, ""),
        ("instructions", 24000 if general else 8000, ""),
    ]:
        value = data.get(key, default)
        if not isinstance(value, str) or len(value) > limit or "\0" in value:
            raise ValueError(INVALID)
        result[key] = value.strip()
    if (
        not re.fullmatch(r"[\w-]{1,64}", result["name"])
        or result["name"] == WEEKLY
        or result["name"] in workiq.CATALOG
        or not result["title"]
        or not re.fullmatch(r"[\w.+-]+", result["version"])
        or (not general and result["base"] not in BASES)
        or (general and (not result["instructions"] or not result["description"] or result["keyword"]))
        or (not result["instructions"] and not result["keyword"])
        or (result["base"] == "cleanup" and result["instructions"])
    ):
        raise ValueError(INVALID)
    if general:
        if runtime:
            result["runtime"] = runtime
        result["resources"] = {key: len(value) for key, value in resources.items()}
        if scripts:
            result["scripts"] = scripts
            result["allow_scripts"] = False
            result["allow_network"] = False
        if assets_count:
            result["assets_count"] = assets_count
    return result


def inspect_package(raw):
    if not raw or len(raw) > LIMIT:
        raise ValueError(INVALID)
    digest = hashlib.sha256(raw).hexdigest()
    try:
        manifest = _manifest(raw, digest)
        json.dumps(manifest, ensure_ascii=False).encode()
    except (
        UnicodeError,
        json.JSONDecodeError,
        zipfile.BadZipFile,
        zlib.error,
        RuntimeError,
        RecursionError,
        EOFError,
        OverflowError,
    ) as e:
        raise ValueError(INVALID) from e
    return dict(manifest, digest=digest)


def listing(*, summaries=False):
    with db.conn() as c:
        fields = (
            "CASE WHEN json_extract(manifest,'$.base')='instruction' THEN json_remove(manifest,'$.instructions','$.resources') ELSE manifest END"
            if summaries
            else "manifest"
        )
        installed = [
            dict(json.loads(r[0]), enabled=bool(r[1]))
            for r in c.execute(f"SELECT {fields},enabled FROM agent_skills ORDER BY rowid DESC")
        ]

        # Installed before host review support was available.
        for item in installed:
            if item["base"] == "native":
                if item["digest"] in WEEKLY_RELEASES:
                    item["provenance"] = "pinned"
                item["supports_review"] = supports_review(item["digest"], item)
        return installed


def check(c, name, digest, *, enabled=True):
    row = c.execute(
        "SELECT manifest,enabled FROM agent_skills WHERE name=? AND digest=?", (name, digest)
    ).fetchone()
    if not row or (enabled and not row[1]):
        raise ValueError(STALE)
    return json.loads(row[0])


def _pause(c, name):
    c.execute(
        """UPDATE agent_tasks SET state='paused',revision=revision+1,dirty=1,wake_at=NULL
                 WHERE state='active' AND json_extract(spec,'$.recipe')=?""",
        (name,),
    )
    c.execute("""DELETE FROM agent_schedules WHERE task_id IN
                 (SELECT id FROM agent_tasks WHERE json_extract(spec,'$.recipe')=?)""", (name,))
    c.execute("UPDATE skill_runs SET state='canceled' WHERE name=? AND state='running'", (name,))
    c.execute("DELETE FROM skill_script_approvals WHERE name=? AND state='pending'", (name,))


def previous_versions():
    with db.conn(notify=False) as c:
        return {r[0]: dict(digest=r[1], version=r[2]) for r in c.execute(
            "SELECT name,digest,version FROM skill_previous"
        )}


def restore(name, current, digest, *, preview=False):
    with db.conn(notify=False) as c:
        source = check(c, name, current, enabled=False).get("github")
        row = c.execute("SELECT package FROM skill_previous WHERE name=? AND digest=?", (name, digest)).fetchone()
    if not row:
        raise ValueError(STALE)
    raw = row[0]
    info = inspect_package(raw)
    if info["name"] != name or info["digest"] != digest:
        raise ValueError(INVALID)
    if preview:
        return info
    return install(raw, digest, current, restoring=True, github=source)


def install(raw, digest, previous, *, allow_scripts=False, catalog_base=None, restoring=False, github=None):
    manifest = inspect_package(raw)
    if github and manifest["base"] == "instruction":
        manifest["github"] = github
    if manifest.get("scripts") and allow_scripts and manifest.get("runtime", {}).get("model") != "none":
        manifest["allow_scripts"] = True
    name = manifest["name"]
    with db.conn() as c:
        c.execute("BEGIN IMMEDIATE")
        row = c.execute(
            "SELECT digest,enabled,json_extract(manifest,'$.base') FROM agent_skills WHERE name=?", (name,)
        ).fetchone()
        if manifest["digest"] != digest or (row[0] if row else "") != previous:
            raise ValueError(STALE)
        if catalog_base and (manifest["base"] != catalog_base or (row and row[2] != catalog_base)):
            raise ValueError("名称已占用")
        if row and row[0] == digest:
            raise ValueError("已经安装相同内容的技能")
        enabled = bool(row[1]) if row else True
        if restoring and not c.execute("SELECT 1 FROM skill_previous WHERE name=? AND digest=?",
                                      (name, digest)).fetchone():
            raise ValueError(STALE)
        if row:
            if not restoring and skill_runtime.dependencies(manifest)[1]:
                raise ValueError(skill_runtime.MISSING)
            c.execute("""INSERT OR REPLACE INTO skill_previous(name,digest,version,package)
                         SELECT name,digest,coalesce(json_extract(manifest,'$.version'),''),package
                         FROM agent_skills WHERE name=?""", (name,))
            _pause(c, name)
        c.execute(
            "INSERT OR REPLACE INTO agent_skills VALUES(?,?,?,?,?)",
            (name, digest, json.dumps(manifest), enabled, raw),
        )
    return dict(manifest, enabled=enabled)


def manage(name, digest, action, review_candidate=None):
    with db.conn() as c:
        c.execute("BEGIN IMMEDIATE")
        manifest = check(c, name, digest, enabled=False)
        if action in ("disable", "remove"):
            _pause(c, name)
        if action == "remove":
            c.execute("DELETE FROM skill_runs WHERE name=?", (name,))
            c.execute("DELETE FROM skill_script_outputs WHERE name=?", (name,))
            c.execute("DELETE FROM skill_script_approvals WHERE name=?", (name,))
            c.execute("DELETE FROM skill_previous WHERE name=?", (name,))
            c.execute("DELETE FROM agent_skills WHERE name=?", (name,))
        elif action in ("disable", "enable"):
            c.execute("UPDATE agent_skills SET enabled=? WHERE name=?", (action == "enable", name))
        elif action in ("auto_check", "stop_check"):
            if not manifest.get("github"):
                raise ValueError(INVALID)
            manifest["github"]["auto"] = action == "auto_check"
            c.execute("UPDATE agent_skills SET manifest=? WHERE name=?", (json.dumps(manifest), name))
        elif action in ("allow_review", "revoke_review"):
            from . import weekly_review
            if name != WEEKLY or not supports_review(digest, manifest):
                raise ValueError(INVALID)
            if action == "allow_review":
                target = weekly_review.target()
                if review_candidate is not None and review_candidate != target:
                    raise ValueError(weekly_review.CHANGED)
                manifest["review_target"] = target
            else:
                manifest.pop("review_target", None)
                c.execute("""UPDATE skill_runs SET state='canceled' WHERE name=? AND state='running'
                             AND json_extract(options,'$.ai_review')=1""", (name,))
            c.execute("UPDATE agent_skills SET manifest=? WHERE name=?", (json.dumps(manifest), name))
        elif action in ("allow_scripts", "revoke_scripts"):
            if (not manifest.get("scripts") or
                    (action == "allow_scripts" and manifest.get("runtime", {}).get("model") == "none")):
                raise ValueError(INVALID)
            manifest["allow_scripts"] = action == "allow_scripts"
            c.execute("UPDATE agent_skills SET manifest=? WHERE name=?", (json.dumps(manifest), name))
        elif action in ("allow_network", "revoke_network"):
            if not manifest.get("scripts"):
                raise ValueError(INVALID)
            manifest["allow_network"] = action == "allow_network"
            c.execute("DELETE FROM skill_script_approvals WHERE name=? AND state='pending'", (name,))
            c.execute("UPDATE agent_skills SET manifest=? WHERE name=?", (json.dumps(manifest), name))
        else:
            raise ValueError(INVALID)
    return {"ok": True}


def recipe(c, spec):
    if not spec.get("recipe"):
        return None
    manifest = check(c, spec["recipe"], spec["recipe_digest"])
    if (spec.get("schedule") or {}).get("mode") == "native":
        if spec["recipe"] != WEEKLY or manifest["base"] != "native" or (
                spec["recipe_digest"] not in WEEKLY_RELEASES and not supports_review(spec["recipe_digest"], manifest)):
            raise ValueError(STALE)
        return manifest
    if manifest["base"] == "instruction":
        if (spec["skill"] != "weekly" or not spec.get("keyword")
                or (spec.get("schedule") or {}).get("mode") != "ai"
                or manifest.get("runtime", {}).get("model") == "none"):
            raise ValueError("通用技能需要指定主题并确认定时 AI 报告，仅使用指令，不执行脚本")
        return manifest
    if manifest["base"] != spec["skill"] or manifest["base"] not in BASES:
        raise ValueError(STALE)
    return manifest
