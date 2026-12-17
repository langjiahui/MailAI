"""Cross-platform release discovery and user-confirmed installation."""
from __future__ import annotations

import hashlib
import http.client
import json
import logging
import os
import platform
import re
import ssl
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.error
import urllib.request
from pathlib import Path

import certifi

from .paths import APP_DIR, FROZEN, USER_DIR
from . import update_mirror, update_resume, update_routing

log = logging.getLogger(__name__)

DEFAULT_MANIFEST_URL = (
    "https://github.com/langjiahui/MailAI/releases/latest/download/latest.json"
)
SIGNED_MANIFEST_URL = DEFAULT_MANIFEST_URL.replace('latest.json', 'latest.signed.json')
GITHUB_API_URL = "https://api.github.com/repos/langjiahui/MailAI/releases"
GITHUB_RELEASE_URL = "https://github.com/langjiahui/MailAI/releases"
MACOS_PACKAGE_DEVICES = {"macos-arm64", update_mirror.INTEL_DEVICE}
_NETWORK_ERRORS = (OSError, http.client.HTTPException)
MANIFEST_MAX_BYTES = 1024 * 1024
DOWNLOAD_MAX_BYTES = 500 * 1024 * 1024
_CACHE_SECONDS = 30 * 60
_lock = threading.Lock()
_cache: dict[str, object] = {"checked_at": 0.0, "result": None}
_install_guard = threading.Lock()
_install_state_lock = threading.Lock()
_install_state: dict[str, object] = {
    "status": "idle", "phase": "idle", "running": False, "downloaded": 0,
    "total": 0, "percent": 0, "speed_bps": 0, "message": "尚未开始下载", "error": "",
}


def _ssl_context() -> ssl.SSLContext:
    """Use the bundled CA store instead of relying on a host Python install."""
    return ssl.create_default_context(cafile=certifi.where())


def current_version() -> str:
    override = os.getenv("MAILAI_APP_VERSION", "").strip()
    if override:
        return override.lstrip("v")
    for candidate in (APP_DIR / "VERSION", Path(__file__).resolve().parent.parent / "VERSION"):
        try:
            value = candidate.read_text(encoding="utf-8").strip().lstrip("v")
            if value:
                return value
        except OSError:
            pass
    return "0.0.0"


def _version_tuple(value: str) -> tuple[int, ...]:
    match = re.fullmatch(r"v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?", str(value).strip())
    if not match:
        raise ValueError("版本号必须为数字点分格式，例如 1.2.0")
    parts = tuple(int(item or 0) for item in match.groups())
    return parts


def device_key(system: str | None = None, machine: str | None = None) -> str:
    system = (system or platform.system()).lower()
    machine = (machine or platform.machine()).lower()
    if system == "windows" and machine in {"amd64", "x86_64", "x64"}:
        return "windows-x64"
    if system == "darwin" and machine in {"arm64", "aarch64"}:
        return "macos-arm64"
    if system == "darwin" and machine in {"amd64", "x86_64", "x64"}:
        return update_mirror.INTEL_DEVICE
    return f"{system or 'unknown'}-{machine or 'unknown'}"


def _https_url(value: object, label: str) -> str:
    url = str(value or "").strip()
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != "https" or not parsed.netloc:
        raise ValueError(f"{label}必须使用 HTTPS")
    return url


def _read_json_url(url: str, *, timeout: float = 6) -> dict:
    request = urllib.request.Request(
        _https_url(url, "更新地址"),
        headers={"Accept": "application/json", "User-Agent": f"MailAI/{current_version()}"},
    )
    with urllib.request.urlopen(request, context=_ssl_context(), timeout=timeout) as response:
        content_length = int(response.headers.get("Content-Length") or 0)
        if content_length > MANIFEST_MAX_BYTES:
            raise ValueError("更新清单过大")
        raw = response.read(MANIFEST_MAX_BYTES + 1)
    if len(raw) > MANIFEST_MAX_BYTES:
        raise ValueError("更新清单过大")
    if content_length and len(raw) != content_length:
        raise http.client.IncompleteRead(raw, content_length - len(raw))
    value = json.loads(raw.decode("utf-8"))
    if not isinstance(value, dict):
        raise ValueError("更新清单格式错误")
    return value


def _transient_network_error(error: Exception) -> bool:
    if isinstance(error, urllib.error.HTTPError):
        return error.code in {408, 429} or 500 <= error.code <= 599
    reason = getattr(error, "reason", error)
    if isinstance(reason, ssl.SSLCertVerificationError):
        return False
    return isinstance(error, _NETWORK_ERRORS)


def _github_manifest(release: dict) -> dict:
    """Use GitHub's release metadata when the manifest/CDN connection drops."""
    tag = str(release.get("tag_name") or "")
    _version_tuple(tag)
    if release.get("draft") or release.get("prerelease"):
        raise ValueError("更新版本尚未正式发布")
    if release.get("html_url") != f"{GITHUB_RELEASE_URL}/tag/{tag}":
        raise ValueError("更新发布页与官方仓库不一致")
    assets = {}
    names = {name:device for device,name in update_mirror.release_assets(tag).items()}
    raw_assets = release.get("assets")
    if not isinstance(raw_assets, list) or any(not isinstance(item, dict) for item in raw_assets):
        raise ValueError("官方安装包列表无效")
    for item in raw_assets:
        device = names.get(item.get("name"))
        if not device:
            continue
        expected = f"{GITHUB_RELEASE_URL}/download/{tag}/{item['name']}"
        digest = str(item.get("digest") or "")
        asset_id = item.get("id")
        if (device in assets or item.get("browser_download_url") != expected
                or not re.fullmatch(r"sha256:[a-fA-F0-9]{64}", digest)
                or type(asset_id) is not int or asset_id <= 0):
            raise ValueError("官方安装包信息或 SHA-256 校验值无效")
        assets[device] = {"url": expected, "sha256": digest[7:].lower(),
                          "size": int(item.get("size") or 0),
                          "api_url": f"{GITHUB_API_URL}/assets/{asset_id}"}
    if not assets:
        raise ValueError("官方发布缺少可校验的安装包")
    return {"version": tag.lstrip("v"), "release_url": release["html_url"],
            "published_at": release.get("published_at") or "",
            "notes": str(release.get("body") or ""), "assets": assets}


def _read_manifest(url: str) -> dict:
    # Only the default source may fall back to our official repository. An
    # enterprise/custom source must never silently switch to a public release.
    official = url == DEFAULT_MANIFEST_URL
    for attempt in range(3):
        try:
            if official and attempt:
                return _github_manifest(_read_json_url(GITHUB_API_URL + "/latest"))
            return _read_json_url(url)
        except _NETWORK_ERRORS as exc:
            if not _transient_network_error(exc):
                if isinstance(getattr(exc, "reason", exc), ssl.SSLCertVerificationError):
                    raise ValueError("无法验证更新服务器的安全证书，请检查系统日期或网络代理后重试") from exc
                raise ValueError("无法连接更新服务，请稍后重试或点击“查看发布页”手动下载") from exc
            if attempt == 2:
                raise ValueError("连接更新服务中断，请重试或点击“查看发布页”手动下载") from exc
            log.warning("更新连接中断，尝试第 %d 个请求：%s", attempt + 2, type(exc).__name__)
            time.sleep(0.2 * (attempt + 1))
    raise AssertionError("Unreachable update retry state")


def _github_download_fallback(asset: dict) -> dict:
    url = str(asset.get("url") or "")
    match = re.fullmatch(re.escape(GITHUB_RELEASE_URL) + r"/download/(v?[0-9.]+)/([^/]+)", url)
    if not match or not re.fullmatch(r'v?\d+\.\d+\.\d+', match[1]) or match[2] not in update_mirror.release_assets(match[1]).values():
        return asset
    if asset.get("api_url"):
        return {**asset, "url": asset["api_url"]}
    manifest = _github_manifest(_read_json_url(GITHUB_API_URL + "/tags/" + match[1]))
    candidate = next((item for item in manifest["assets"].values() if item["url"] == url), None)
    if not candidate or candidate["sha256"] != asset["sha256"] or (
            asset.get("size") and candidate["size"] != asset["size"]):
        raise ValueError("备用下载的安装包与更新清单不一致，已停止更新")
    return {**asset, "url": candidate["api_url"]}


def _official_github_manifest():
    from .update_trust import verify
    try:
        envelope = _read_json_url(SIGNED_MANIFEST_URL, timeout=3)
    except _NETWORK_ERRORS:
        manifest = _read_manifest(DEFAULT_MANIFEST_URL)
        # An unsigned listing may still offer the existing system installer.
        assets = manifest.get('assets')
        if not isinstance(assets, dict):
            raise ValueError('更新清单缺少安装包列表')
        return {**manifest, 'assets': {
            device: item for device, item in assets.items()
            if device != update_mirror.MAC_APP_DEVICE
        }}
    return verify(envelope)


def _normalize_highlights(raw, limit: int = 6) -> list[dict[str, str]]:
    if not isinstance(raw, list):
        return []
    items: list[dict[str, str]] = []
    for entry in raw:
        if not isinstance(entry, dict):
            continue
        kind = str(entry.get("kind") or "improve").strip().lower()
        if kind not in {"feature", "improve", "fix"}:
            kind = "improve"
        title = str(entry.get("title") or "").strip()[:120]
        detail = str(entry.get("detail") or "").strip()[:320]
        if not (title or detail):
            continue
        items.append({"kind": kind, "title": title, "detail": detail})
        if len(items) >= limit:
            break
    return items


def _release_history(
    manifest: dict,
    *,
    installed_tuple: tuple[int, ...],
    latest_tuple: tuple[int, ...],
) -> tuple[list[dict], bool]:
    raw = manifest.get("history")
    if not isinstance(raw, list):
        return [], False
    by_version: dict[str, tuple[tuple[int, ...], dict]] = {}
    oldest_tuple: tuple[int, ...] | None = None
    for item in raw:
        if not isinstance(item, dict):
            continue
        ver = str(item.get("version") or "").strip().lstrip("v")
        summary = str(item.get("notes") or "").strip()[:800]
        highlights = _normalize_highlights(item.get("highlights"))
        if not ver or (not summary and not highlights):
            continue
        try:
            ver_tuple = _version_tuple(ver)
        except ValueError:
            continue
        if oldest_tuple is None or ver_tuple < oldest_tuple:
            oldest_tuple = ver_tuple
        if installed_tuple < ver_tuple <= latest_tuple:
            record = {"version": ver, "notes": summary}
            if highlights:
                record["highlights"] = highlights
            by_version[ver] = (ver_tuple, record)
    ordered = sorted(by_version.items(), key=lambda pair: pair[1][0], reverse=True)
    spanned = [entry[1] for _, entry in ordered[:20]]
    truncated = bool(oldest_tuple is not None and installed_tuple < oldest_tuple and latest_tuple > installed_tuple)
    return spanned, truncated


def evaluate_manifest(manifest: dict, *, device: str | None = None, allow_app=False) -> dict:
    installed = current_version()
    latest = str(manifest.get("version") or "").strip().lstrip("v")
    installed_tuple = _version_tuple(installed)
    latest_tuple = _version_tuple(latest)
    device = device or device_key()
    assets = manifest.get("assets")
    if not isinstance(assets, dict):
        raise ValueError("更新清单缺少安装包列表")
    app_update = False
    if allow_app and device == "macos-arm64" and FROZEN and update_mirror.MAC_APP_DEVICE in assets:
        from .macos_app_update import eligible
        app_update = eligible()
    raw_asset = assets.get(update_mirror.MAC_APP_DEVICE if app_update else device)
    supported = isinstance(raw_asset, dict)
    asset = None
    if supported:
        url = _https_url(raw_asset.get("url"), "安装包地址")
        digest = str(raw_asset.get("sha256") or "").strip().lower()
        if not re.fullmatch(r"[a-f0-9]{64}", digest):
            raise ValueError("安装包缺少有效 SHA-256")
        expected_suffix = ".zip" if app_update else ".exe" if device == "windows-x64" else ".pkg" if device in MACOS_PACKAGE_DEVICES else ""
        if not app_update and device in MACOS_PACKAGE_DEVICES and latest_tuple[:3] > update_mirror.LAST_PKG:
            expected_suffix = ".dmg"
        if expected_suffix and not urllib.parse.urlparse(url).path.lower().endswith(expected_suffix):
            raise ValueError(f"{device} 安装包格式不正确")
        asset = {"url": url, "sha256": digest, "size": int(raw_asset.get("size") or 0)}
        if raw_asset.get("mirror_url"):
            mirror_url = str(raw_asset['mirror_url'])
            if not update_mirror.valid_mirror(mirror_url, url):
                raise ValueError("国内下载地址不属于官方仓库")
            asset['mirror_url'] = mirror_url
            if raw_asset.get('preferred_source') in {'atomgit', 'github'}:
                asset['preferred_source'] = raw_asset['preferred_source']
        if raw_asset.get("api_url"):
            api_url = str(raw_asset["api_url"])
            if not re.fullmatch(re.escape(GITHUB_API_URL) + r"/assets/[1-9][0-9]*", api_url):
                raise ValueError("备用下载地址不属于官方仓库")
            asset["api_url"] = api_url
    release_url = _https_url(manifest.get("release_url"), "发布页地址") if manifest.get("release_url") else ""
    releases_url = update_mirror.ATOM_RELEASES if release_url.startswith(update_mirror.ATOM_RELEASES) else GITHUB_RELEASE_URL
    history, history_truncated = _release_history(manifest, installed_tuple=installed_tuple, latest_tuple=latest_tuple)
    result = {
        "current_version": installed,
        "latest_version": latest,
        "device": device,
        "supported": supported,
        "available": supported and latest_tuple > installed_tuple,
        "installable": bool(FROZEN and supported),
        "notes": str(manifest.get("notes") or "").strip()[:4000],
        "highlights": _normalize_highlights(manifest.get("highlights")),
        "history": history,
        "history_truncated": history_truncated,
        "release_url": release_url,
        "releases_url": releases_url,
        "published_at": str(manifest.get("published_at") or "").strip(),
        "asset": asset,
        "unsigned_warning": "当前版本未配置代码签名，安装时系统可能显示安全警告。",
    }
    if app_update:
        result.update(install_method="mac-app", unsigned_warning="")
    elif device in MACOS_PACKAGE_DEVICES and latest_tuple[:3] > update_mirror.LAST_PKG:
        result.update(install_method="mac-dmg", unsigned_warning="")
    return result


def check(*, force: bool = False) -> dict:
    if not FROZEN and os.getenv("MAILAI_UPDATE_ALLOW_SOURCE", "").lower() not in {"1", "true", "yes"}:
        return {
            "current_version": current_version(), "latest_version": current_version(),
            "device": device_key(), "supported": False, "available": False,
            "installable": False, "development": True,
            "message": "源码运行模式不执行在线更新",
        }
    now = time.time()
    with _lock:
        cached = _cache.get("result")
        if not force and isinstance(cached, dict) and now - float(_cache.get("checked_at") or 0) < _CACHE_SECONDS:
            return dict(cached)
    manifest_url = os.getenv("MAILAI_UPDATE_MANIFEST_URL", DEFAULT_MANIFEST_URL).strip()
    if manifest_url == DEFAULT_MANIFEST_URL:
        device = device_key()
        if FROZEN and device in MACOS_PACKAGE_DEVICES:
            preferred_asset = update_mirror.MAC_APP_DEVICE if device == "macos-arm64" else device
            manifest = update_routing.discover(_official_github_manifest, current_version(),
                                               preferred_asset=preferred_asset)
        else:
            manifest = update_routing.discover(lambda: _read_manifest(manifest_url), current_version())
    else:
        manifest = _read_manifest(manifest_url)
    result = evaluate_manifest(manifest, allow_app=manifest_url == DEFAULT_MANIFEST_URL)
    with _lock:
        _cache.update(checked_at=now, result=dict(result))
    return result


def _download(asset: dict, target: Path, progress=None) -> None:
    # A verified copy may already sit here from an earlier click. Reusing it
    # avoids replacing a package file while installation is reading it.
    if target.exists():
        digest = hashlib.sha256()
        with target.open("rb") as existing:
            for chunk in iter(lambda: existing.read(1024 * 1024), b""):
                digest.update(chunk)
        if digest.hexdigest() == asset["sha256"]:
            if progress:
                total = target.stat().st_size
                progress(phase="verified", downloaded=total, total=total,
                         speed_bps=0, message="安装包已下载并校验通过")
            return
    if asset.get('mirror_url'):
        return update_resume.download(asset, target, progress, fallback=_github_download_fallback)
    # The installer is tens of MB from a release CDN: a single dropped connection
    # should not fail the whole update. Short responses are interrupted downloads;
    # complete files with a wrong hash must still stop immediately.
    download_asset = asset
    for attempt in range(3):
        try:
            _download_fresh(download_asset, target, progress)
            return
        except (OSError, http.client.HTTPException) as exc:
            if attempt == 2:
                raise ValueError("安装包下载多次中断，请重试或从发布页手动下载") from exc
            if not _transient_network_error(exc):
                raise
            log.warning("安装包下载中断（第 %d 次），稍后重试：%s", attempt + 1, exc)
            if download_asset is asset:
                try:
                    download_asset = _github_download_fallback(asset)
                except _NETWORK_ERRORS:
                    log.warning("备用下载信息暂时不可用，继续重试原地址")
            if progress:
                progress(phase="downloading", downloaded=0,
                         total=int(asset.get("size") or 0), speed_bps=0,
                         message=f"下载中断，正在重试（{attempt + 2}/3）")
            time.sleep(2 + attempt * 3)


def _download_fresh(asset: dict, target: Path, progress=None) -> None:
    request = urllib.request.Request(
        asset["url"], headers={"Accept": "application/octet-stream", "User-Agent": f"MailAI/{current_version()}"}
    )
    digest = hashlib.sha256()
    total = 0
    started_at = time.monotonic()
    temporary = target.with_suffix(target.suffix + ".part")
    try:
        with urllib.request.urlopen(request, context=_ssl_context(), timeout=30) as response, temporary.open("wb") as output:
            declared = int(response.headers.get("Content-Length") or 0)
            manifest_size = int(asset.get("size") or 0)
            if max(declared, manifest_size) > DOWNLOAD_MAX_BYTES:
                raise ValueError("安装包超过允许大小")
            expected = manifest_size or declared
            if progress:
                progress(phase="downloading", downloaded=0, total=expected, speed_bps=0,
                         message="正在下载安装包")
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > DOWNLOAD_MAX_BYTES:
                    raise ValueError("安装包超过允许大小")
                digest.update(chunk)
                output.write(chunk)
                if progress:
                    elapsed = max(0.001, time.monotonic() - started_at)
                    progress(phase="downloading", downloaded=total, total=expected,
                             speed_bps=int(total / elapsed), message="正在下载安装包")
        if total < max(declared, manifest_size):
            # read(size) can return EOF silently even when Content-Length or the
            # release manifest promised more bytes. Retry with the pinned hash.
            raise OSError(f"安装包下载不完整：已收到 {total} 字节，预期 {max(declared, manifest_size)} 字节")
        if manifest_size and total != manifest_size:
            raise ValueError("安装包大小与更新清单不一致，已停止更新")
        if progress:
            progress(phase="verifying", downloaded=total, total=expected or total,
                     speed_bps=0, message="下载完成，正在校验安装包")
        if digest.hexdigest() != asset["sha256"]:
            log.error("安装包 SHA-256 不匹配：下载 %d 字节，预期 %s，实际 %s",
                      total, asset["sha256"], digest.hexdigest())
            raise ValueError("安装包 SHA-256 校验失败，已停止更新")
        temporary.replace(target)
        if progress:
            progress(phase="verified", downloaded=total, total=expected or total,
                     speed_bps=0, message="安装包校验通过")
    finally:
        if temporary.exists():
            temporary.unlink()


def _download_path(release: dict) -> Path:
    suffix = ".zip" if release.get("install_method") == "mac-app" else ".exe" if release["device"] == "windows-x64" else ".pkg"
    if release.get("install_method") == "mac-dmg":
        suffix = ".dmg"
    return USER_DIR / "updates" / f"MailAI-{release['latest_version']}-{release['device']}{suffix}"


def _ready_message(release):
    if release.get("install_method") == "mac-app":
        return "更新已就绪，可重启并更新。"
    if release.get("install_method") == "mac-dmg":
        return "镜像已就绪。打开后请退出 MailAI，再拖入应用程序文件夹并选择替换。"
    return "安装包已就绪，点击立即安装后才会启动安装器。"


def download_and_launch(progress=None, *, download_only=False, prepared_only=False, expected_version=None) -> dict:
    if progress:
        progress(phase="checking", downloaded=0, total=0, speed_bps=0,
                 message="正在确认最新版本")
    result = check(force=True)
    if not result.get("available"):
        raise ValueError("当前已经是最新版本")
    if not result.get("installable"):
        raise ValueError("当前运行方式不支持自动启动安装器")
    asset = result["asset"]
    update_dir = USER_DIR / "updates"
    update_dir.mkdir(parents=True, exist_ok=True)
    target = _download_path(result)
    if progress:
        progress(phase="checking", version=result["latest_version"], release=result,
                 message="正在确认最新版本")
    if prepared_only:
        # A later click authorizes this prepared package only. A newly published
        # release must be downloaded and confirmed separately, never silently installed.
        ready = _read_ready_update()
        if (not ready or ready.get("version") != result["latest_version"]
                or ready["release"].get("device") != result["device"]
                or ready["release"].get("install_method") != result.get("install_method")
                or ready["release"]["asset"].get("sha256") != asset["sha256"]
                or (expected_version and expected_version != result["latest_version"])):
            raise ValueError("更新信息已变化，请重新检查并下载更新。")
        if not target.is_file():
            raise ValueError("安装包已移除，请重新下载更新。")
        if progress:
            progress(phase="verifying", message="正在校验安装包")
        digest = hashlib.sha256()
        with target.open("rb") as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
        if ((asset.get("size") and target.stat().st_size != int(asset["size"]))
                or digest.hexdigest() != asset["sha256"]):
            _ready_update_path().unlink(missing_ok=True)
            raise ValueError("安装包校验失败，请重新下载更新。")
    else:
        _download(asset, target, progress=progress)
    _remember_ready_update(result)
    # Old installers are never reusable — prune them so the folder cannot pile up.
    for stale in update_dir.glob("MailAI-*"):
        if stale != target and stale.suffix.lower() in {".pkg", ".dmg", ".exe", ".zip"} and stale.is_file():
            try:
                stale.unlink()
            except OSError:
                log.warning("无法清理旧安装包 %s", stale)
    if download_only:
        return {"ok": True, "version": result["latest_version"], "release": result,
                "phase": "ready", "message": _ready_message(result)}
    if result.get("install_method") == "mac-app":
        from .macos_app_update import install
        if progress:
            progress(phase="verifying", message="正在校验安装包")
        install(target, result["latest_version"])
        return {"ok": True, "version": result["latest_version"], "phase": "restarting"}
    if progress:
        progress(phase="launching", downloaded=int(asset.get("size") or 0),
                 total=int(asset.get("size") or 0), speed_bps=0, message="正在启动安装程序")
    if sys.platform == "win32":
        subprocess.Popen(
            [str(target), "/SILENT", "/NORESTART", "/CLOSEAPPLICATIONS"],
            close_fds=True,
            creationflags=getattr(subprocess, "DETACHED_PROCESS", 0),
        )
    elif sys.platform == "darwin":
        outcome_path = update_dir / "install-outcome.txt"
        log_path = update_dir / "install-output.log"
        pending_path = update_dir / "install-pending.json"
        outcome_path.unlink(missing_ok=True)
        log_path.unlink(missing_ok=True)
        pending_path.write_text(json.dumps({
            "version": result["latest_version"], "started_at": time.time(),
            "method": "system-installer",
            "notes": str(result.get("notes") or "").strip()[:800],
            "highlights": _normalize_highlights(result.get("highlights")),
        }, ensure_ascii=False), encoding="utf-8")
        dmg = target.suffix == ".dmg"
        message = ("已打开安装镜像。请退出 MailAI，将图标拖入应用程序文件夹并选择替换，然后重新打开。" if dmg
                   else "已打开 macOS 安装器，请在安装器中继续；安装完成后将尝试重新打开 MailAI。")
        try:
            subprocess.run(
                ["/usr/bin/open", str(target)] if dmg else ["/usr/bin/open", "-b", "com.apple.installer", str(target)],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE, close_fds=True, check=True, timeout=15,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            pending_path.unlink(missing_ok=True)
            raise ValueError("无法打开 macOS 安装器，请重试或从发布页手动安装。") from exc
        if progress:
            progress(phase="installer_opened", downloaded=target.stat().st_size,
                     total=target.stat().st_size, speed_bps=0,
                     message=message)
        log.info("已打开 MailAI %s 的 macOS 安装器", result["latest_version"])
        return {"ok": True, "version": result["latest_version"],
                "phase": "installer_opened",
                "message": message}
    else:
        raise ValueError("当前系统不支持启动安装器")
    log.info("已启动 MailAI %s 更新安装器", result["latest_version"])
    return {"ok": True, "version": result["latest_version"], "message": "安装器已启动"}


def _macos_install_error(log_path: Path) -> str:
    try:
        output = log_path.read_text(encoding="utf-8", errors="replace")[-1000:].strip()
    except OSError:
        output = ""
    if "Permission denied" in output or "Operation not permitted" in output:
        return "更新所需的权限不足，请使用系统安装器完成更新。"
    if "(-128)" in output or "User canceled" in output or "用户已取消" in output:
        return "已取消安装，MailAI 保持原版本。"
    detail = " ".join(output.split())[-240:]
    return f"安装失败：{detail}" if detail else "安装失败，请重试或从发布页手动安装。"


def consume_install_outcome() -> dict:
    """Show an interrupted app update's result once after MailAI restarts."""
    update_dir = USER_DIR / "updates"
    pending_path = update_dir / "install-pending.json"
    outcome_path = update_dir / "install-outcome.txt"
    log_path = update_dir / "install-output.log"
    try:
        pending = json.loads(pending_path.read_text(encoding="utf-8"))
        version = str(pending.get("version") or "")
        started_at = float(pending.get("started_at") or 0)
        requested_version = _version_tuple(version)
    except (OSError, ValueError, TypeError, AttributeError):
        return {"pending": False}
    if time.time() - started_at > 60 * 60:
        pending_path.unlink(missing_ok=True)
        outcome_path.unlink(missing_ok=True)
        log_path.unlink(missing_ok=True)
        return {"pending": False}
    if pending.get("method") == "system-installer":
        # Opening Installer is not evidence of installation. Confirm only the
        # version running after restart; canceling Installer keeps the old app
        # usable and must not leave it waiting for a shell completion marker.
        running_version = current_version()
        if _version_tuple(running_version) >= requested_version:
            pending_path.unlink(missing_ok=True)
            return {"pending": False, "status": "success", "version": running_version,
                    "message": f"MailAI 已更新到 {running_version}",
                    "notes": str(pending.get("notes") or "").strip()[:800],
                    "highlights": _normalize_highlights(pending.get("highlights"))}
        return {"pending": False}
    try:
        outcome = outcome_path.read_text(encoding="utf-8").strip()
    except OSError:
        return {"pending": True, "version": version}
    if outcome not in {"success", "failed"}:
        return {"pending": True, "version": version}
    if outcome == "failed":
        ready = _read_ready_update()
        if ready and ready.get("version") == version:
            ready["error"] = _macos_install_error(log_path)
            ready["requires_installer"] = ready["error"] == "更新所需的权限不足，请使用系统安装器完成更新。"
            temporary = _ready_update_path().with_suffix(".tmp")
            temporary.write_text(json.dumps(ready), encoding="utf-8")
            temporary.replace(_ready_update_path())
    pending_path.unlink(missing_ok=True)
    outcome_path.unlink(missing_ok=True)
    if outcome == "failed":
        message = _macos_install_error(log_path)
        log_path.unlink(missing_ok=True)
        return {"pending": False, "status": "failed", "version": version,
                "message": message}
    log_path.unlink(missing_ok=True)
    if current_version() != version:
        return {"pending": False, "status": "failed", "version": version,
                "message": f"安装程序已结束，但当前版本仍是 {current_version()}。请重试更新。"}
    return {"pending": False, "status": "success", "version": version,
            "message": f"MailAI 已更新到 {version}",
            "notes": str(pending.get("notes") or "").strip()[:800],
            "highlights": _normalize_highlights(pending.get("highlights"))}


def _set_install_state(**values) -> dict:
    with _install_state_lock:
        _install_state.update(values, updated_at=time.time())
        total = max(0, int(_install_state.get("total") or 0))
        downloaded = max(0, int(_install_state.get("downloaded") or 0))
        _install_state["percent"] = min(100, round(downloaded * 100 / total)) if total else 0
        return dict(_install_state)


def _ready_update_path() -> Path:
    return USER_DIR / "updates" / "ready-update.json"


def _remember_ready_update(release: dict) -> None:
    path = _ready_update_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    if not release["asset"].get("size"):
        target = _download_path(release)
        release = {**release, "asset": {**release["asset"], "size": target.stat().st_size}}
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps({"version": release["latest_version"], "release": release}), encoding="utf-8")
    temporary.replace(path)


def _read_ready_update() -> dict | None:
    # This checkpoint is display/recovery metadata, never authority to execute.
    # Installation always refreshes the signed manifest and rehashes the file.
    try:
        saved = json.loads(_ready_update_path().read_text(encoding="utf-8"))
        release = saved["release"]
        version = saved["version"]
        if _version_tuple(version) <= _version_tuple(current_version()):
            _ready_update_path().unlink(missing_ok=True)
            return None
        device = release["device"]
        if (device != device_key() or device not in {"windows-x64", *MACOS_PACKAGE_DEVICES}
                or release.get("latest_version") != version or not re.fullmatch(r"[0-9.]+", version)):
            return None
        size = int(release["asset"]["size"])
        if not 0 < size <= DOWNLOAD_MAX_BYTES:
            return None
        target = _download_path(release)
        if target.is_file() and target.stat().st_size == size:
            return saved
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        pass
    return None


def install_status() -> dict:
    with _install_state_lock:
        state = dict(_install_state)
    if state["status"] == "idle":
        ready = _read_ready_update()
        if ready:
            size = int(ready["release"]["asset"]["size"])
            failed = bool(ready.get("error"))
            return {**state, **ready, "status": "failed" if failed else "completed", "phase": "failed" if failed else "ready", "percent": 100,
                    "downloaded": size, "total": size, "action": "download",
                    "message": ready.get("error") or _ready_message(ready["release"])}
    return state


def start_install(*, download_only=False, prepared_only=False, expected_version=None) -> dict:
    """A shared guard covers background download and explicit installer handoff."""
    if not _install_guard.acquire(blocking=False):
        return {**install_status(), "ok": True, "already_running": True}
    _set_install_state(
        status="running", phase="queued", running=True, downloaded=0, total=0,
        percent=0, speed_bps=0, message="正在准备更新", error="",
        action="download" if download_only else "install", version="", release=None,
    )

    def report(**values):
        _set_install_state(status="running", running=True, error="", **values)

    def run():
        try:
            if download_only or prepared_only:
                result = download_and_launch(progress=report, download_only=download_only,
                                             prepared_only=prepared_only, expected_version=expected_version)
            else:
                result = download_and_launch(progress=report)
            _set_install_state(
                status="completed", phase=result.get("phase") or "launched", running=False, speed_bps=0,
                message=result.get("message") or ("正在重启 MailAI…" if result.get("phase") == "restarting" else "安装器已启动"),
                error="",
                version=result.get("version") or "",
            )
        except Exception as exc:
            log.exception("下载或启动更新失败")
            _set_install_state(
                status="failed", phase="failed", running=False, speed_bps=0,
                message="更新未完成", error=str(exc)[:240],
            )
        finally:
            _install_guard.release()

    threading.Thread(target=run, name="mailai-app-update", daemon=True).start()
    return {**install_status(), "ok": True}
