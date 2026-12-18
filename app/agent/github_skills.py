"""Read public GitHub archives without credentials, redirects or running repository code."""
import http.client
import io
import re
import ssl
import stat
import threading
import time
import zlib
import zipfile
from urllib.parse import unquote

import certifi

from . import skills

MAX_ARCHIVE = 24 * 1024 * 1024
INVALID = "请填写公开 GitHub 仓库、目录或 SKILL.md 的 HTTPS 地址"
ERROR = "无法读取 GitHub 仓库，请检查网络、分支和目录，或从本地导入"


def source(url):
    match = re.fullmatch(
        r"https://github\.com/([A-Za-z0-9_-]+)/([A-Za-z0-9_.-]+)"
        r"(?:/(tree|blob)/([A-Za-z0-9_.-]+)(?:/([^?#]*))?)?/?", url.strip())
    if not match:
        raise ValueError(INVALID)
    owner, repo, kind, ref, path = match.groups()
    directory = unquote(path or "").rstrip("/")
    if kind == "blob":
        if directory.split("/")[-1] != "SKILL.md":
            raise ValueError(INVALID)
        directory = directory.rpartition("/")[0]
    if any(v in ("", ".", "..") for v in [repo, ref or "HEAD"] + (directory.split("/") if directory else [])):
        raise ValueError(INVALID)
    return f"/{owner}/{repo}/zip/{ref or 'HEAD'}", directory


_cache_lock = threading.Lock()
_cache = {}


def archive_for(path, *, refresh=False):
    # Only public archives, never mailbox data. Keep at most two for directory
    # selection and preview confirmation. The installation still pins the digest.
    with _cache_lock:
        saved = _cache.get(path)
        if not refresh and saved and time.monotonic() < saved[0]:
            return saved[1]
    raw = download(path)
    with _cache_lock:
        if len(_cache) >= 2 and path not in _cache:
            del _cache[min(_cache, key=lambda key: _cache[key][0])]
        _cache[path] = (time.monotonic() + 180, raw)
    return raw


def download(path):
    conn = http.client.HTTPSConnection("codeload.github.com", timeout=20,
                                      context=ssl.create_default_context(cafile=certifi.where()))
    try:
        deadline = time.monotonic() + 120
        conn.request("GET", path, headers={"User-Agent": "MailAI"})
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError(ERROR)
        raw = bytearray()
        while chunk := response.read1(65536):
            raw.extend(chunk)
            if len(raw) > MAX_ARCHIVE:
                raise ValueError("仓库超过 24 MB，请下载后从技能文件夹导入")
            if time.monotonic() > deadline:
                raise ValueError(ERROR)
        return bytes(raw)
    except (http.client.HTTPException, OSError) as exc:
        raise ValueError(ERROR) from exc
    finally:
        conn.close()


def extract(raw, directory="", choice=None, *, instructions_only=False, list_only=False):
    """Return relative skill choices or a reproducible single-skill package."""
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            files = {}
            for entry in archive.infolist():
                if entry.is_dir():
                    continue
                path = entry.filename
                if (len(files) >= 12000 or len(path) > 512 or path in files or not path.isprintable()
                        or ":" in path or "\\" in path or any(p in ("", ".", "..") for p in path.split("/"))):
                    raise ValueError(skills.INVALID)
                files[path] = entry
            roots = {p.partition("/")[0] for p in files}
            prefix = next(iter(roots)) + "/" if len(roots) == 1 and not roots.intersection(files) else ""
            paths = {p[len(prefix):]: f for p, f in files.items()}
            choices = sorted(p.rpartition("/")[0] for p in paths if p.split("/")[-1] == "SKILL.md"
                             and (not directory or p.startswith(directory + "/")))
            if not choices or len(choices) > 500:
                raise ValueError("未找到技能或技能过多，请指定包含 SKILL.md 的目录")
            if choice is None:
                if list_only or len(choices) > 1:
                    return choices, None
                choice = choices[0]
            if choice not in choices:
                raise ValueError("技能目录已变更，请重新选择")
            start = choice + "/" if choice else ""
            nested = tuple(d + "/" for d in choices if d != choice and d.startswith(start))
            out = io.BytesIO()
            total = count = 0
            with zipfile.ZipFile(out, "w") as package:
                for path, entry in sorted(paths.items()):
                    if not path.startswith(start) or path.startswith(nested):
                        continue
                    if instructions_only and path != start + "SKILL.md":
                        continue
                    count += 1
                    total += entry.file_size
                    if (count > 160 or total > 32 * 1024 * 1024 or entry.flag_bits & 1
                            or stat.S_ISLNK(entry.external_attr >> 16)
                            or entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)):
                        raise ValueError(skills.INVALID)
                    package.writestr(zipfile.ZipInfo(path[len(start):]), archive.read(entry),
                                     compress_type=zipfile.ZIP_DEFLATED)
            return choice, out.getvalue()
    except (zipfile.BadZipFile, RuntimeError, EOFError, OSError, zlib.error, UnicodeError) as exc:
        raise ValueError(skills.INVALID) from exc
