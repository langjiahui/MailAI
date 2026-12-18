"""Data-only skill compatibility checks. Never import uploaded code, probe an API or install packages."""
import importlib.metadata
import importlib.util
import json
from pathlib import PurePosixPath
import re
import shutil
import sys

INVALID = "运行声明无效或需要新版小邮，请检查 mailai.runtime.json 的协议、入口和依赖。"
MISSING = "缺少脚本运行环境或声明的依赖，请查看技能详情。"
NETWORK = "此技能声明需要联网。请先在技能详情中确认联网权限。"
RUNTIMES = {".py": "Python", ".sh": "sh", ".bash": "bash", ".zsh": "zsh", ".js": "Node.js",
            ".cjs": "Node.js", ".mjs": "Node.js", ".ps1": "PowerShell", ".pl": "Perl", ".rb": "Ruby"}
PROGRAMS = {"PowerShell": "pwsh", "Node.js": "node", "Perl": "perl", "Ruby": "ruby"}


def interpreter(path):
    suffix = PurePosixPath(path).suffix.lower()
    return RUNTIMES.get(suffix, suffix)


def executable(runtime):
    return sys.executable if runtime == "Python" else (
        shutil.which(PROGRAMS.get(runtime, runtime)) if runtime in RUNTIMES.values() else None
    )


def _unique(pairs):
    if len(dict(pairs)) != len(pairs):
        raise ValueError(INVALID)
    return dict(pairs)


def _names(values):
    return (isinstance(values, list) and len(values) <= 40
            and all(isinstance(v, str) and re.fullmatch(r"[A-Za-z_][a-zA-Z0-9_]{0,63}", v) for v in values))


def _packages(files, prefix):
    # Treat declarations as hints. Never resolve URLs or run a package manager.
    python, node = set(), set()
    for root in (prefix, prefix + "scripts/"):
        raw = files.get(root + "requirements.txt", b"")
        for line in raw[:64000].decode("utf-8", "ignore").splitlines():
            match = re.fullmatch(r"([a-zA-Z0-9][a-zA-Z0-9_.-]{0,80})(?:[<>=!~][^;#]*)?", line.strip())
            if match:
                python.add(match[1])
        try:
            meta = json.loads(files.get(root + "package.json", b"{}")[:64000])
        except (ValueError, RecursionError):
            continue
        if isinstance(meta, dict) and isinstance(meta.get("dependencies"), dict):
            node.update(k for k in meta["dependencies"] if re.fullmatch(r"[@a-zA-Z0-9_./-]{1,100}", k))
    return sorted(python)[:40], sorted(node)[:40]


def describe(files, prefix, scripts):
    raw = files.get(prefix + "mailai.runtime.json")
    spec = {}
    if raw is not None:
        if len(raw) > 8192:
            raise ValueError(INVALID)
        try:
            spec = json.loads(raw, object_pairs_hook=_unique)
        except (RecursionError, ValueError) as exc:
            raise ValueError(INVALID) from exc
        if (not isinstance(spec, dict) or type(spec.get("protocol")) is not int or spec["protocol"] != 1
                or set(spec) - {"protocol", "model", "entrypoint", "python_modules", "network", "outputs", "input"}
                or not _names(spec.get("python_modules", [])) or not _names(spec.get("outputs", []))
                or spec.get("input", "none") not in ("none", "selected")
                or type(spec.get("network", False)) is not bool
                or spec.get("model", "required") not in ("required", "optional", "none")
                or (not scripts and (spec.get("network") or spec.get("python_modules")))
                or ("entrypoint" in spec and spec["entrypoint"] not in scripts)
                or (spec.get("model", "required") != "required" and not spec.get("entrypoint"))):
            raise ValueError(INVALID)
    if not spec and not scripts:
        return {}
    # Import names are hints only. Distinguish optional imports from mandatory
    # names declared by the publisher. Never look up dotted modules (imports parents).
    imports = set()
    bundled = {PurePosixPath(p).stem for p in scripts}
    for path in scripts:
        if interpreter(path) == "Python":
            text = files[prefix + path][:128000].decode("utf-8", "ignore")
            imports.update(re.findall(r"(?m)^(?:import|from)[ \t]+([a-zA-Z_]\w{0,63})", text))
    hints = imports - bundled - set(spec.get("python_modules", [])) - sys.stdlib_module_names
    python, node = _packages(files, prefix)
    return dict(spec, inferred_modules=sorted(hints)[:40], python_packages=python, node_packages=node)


def _available(name):
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, AttributeError, ValueError, OSError):
        return False


def dependencies(item, script=None):
    spec = item.get("runtime", {})
    # A package can include launchers for other platforms. Only the declared
    # entry point is required for installation. Check individual tools on use.
    target = script or spec.get("entrypoint")
    runtimes = sorted({interpreter(p) for p in ([target] if target else item.get("scripts", []))})
    missing = [name for name in runtimes if not executable(name)]
    missing.extend(m for m in spec.get("python_modules", []) if not _available(m))
    return runtimes, missing


def check_script(item, script):
    if dependencies(item, script)[1]:
        raise ValueError(MISSING)
    if item.get("runtime", {}).get("network") and not item.get("allow_network"):
        raise ValueError(NETWORK)


def report(item):
    from .. import assistant_harness, system_settings
    from ..llm import client

    spec = item.get("runtime", {})
    base = item["base"]
    model = "none"
    if base == "instruction":
        model = spec.get("model", "required")
    elif item.get("supports_review") or base in ("project", "weekly", "collection", "quotes"):
        model = "optional"
    tools = base == "instruction" and model != "none"
    state = "local"
    if model != "none":
        if not client.available():
            state = "unconfigured"
        elif tools and assistant_harness.tools_unavailable():
            state = "unsupported"
        elif not system_settings._current_model_verified():
            state = "unverified"
        else:
            state = ("tools_confirmed" if assistant_harness.tools_confirmed() else "tools_pending") if tools else "verified"
    runtimes, missing = dependencies(item)
    uncertain = [m for m in spec.get("inferred_modules", []) if not _available(m)]
    for package in spec.get("python_packages", []):
        try:
            importlib.metadata.version(package)
        except importlib.metadata.PackageNotFoundError:
            uncertain.append("PyPI: " + package)
    uncertain.extend("npm: " + package for package in spec.get("node_packages", []))
    if base == "native":
        runtimes = ["Python"]
    return dict(model=model, model_state=state, tools=tools, runtimes=runtimes, missing=missing,
                uncertain=uncertain, outputs=["xlsx", "pptx"] if base == "native" else spec.get("outputs", []),
                network=spec.get("network"), staged=bool(item.get("supports_review")),
                local_entry=bool(spec.get("entrypoint") and model != "required"))
