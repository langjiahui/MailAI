"""Official domestic release discovery, verified without GitHub connectivity."""
import json
import http.client
import logging
import re
from urllib.parse import quote
from .update_transport import open_public, connection_diagnostic
from .update_trust import verify

ATOM_REPOSITORY = 'langjiahui2011/MailAI'
ATOM_API = 'https://api.atomgit.com/api/v5/repos/' + ATOM_REPOSITORY
ATOM_RELEASES = 'https://atomgit.com/' + ATOM_REPOSITORY + '/releases'
STATIC_MANIFEST_URL = 'https://raw.atomgit.com/' + ATOM_REPOSITORY + '/raw/updates/latest.signed.json'
GITHUB_RELEASES = 'https://github.com/langjiahui/MailAI/releases'
# Legacy PKG and AppImage names remain valid for historical releases.
NAMES = {'windows-x64': 'MailAI-Windows-x64-Setup.exe', 'macos-arm64': 'MailAI-macOS-arm64.pkg',
         'linux-x64': 'MailAI-Linux-x64.AppImage'}
INTEL_DEVICE = 'macos-x64'
INTEL_PACKAGE = 'MailAI-macOS-x64.pkg'
FIRST_INTEL_RELEASE = (4, 9, 0)
MAC_APP_DEVICE = 'macos-arm64-app'
MAC_APP_NAME = 'MailAI-macOS.zip'
# Published versions through 2026.12.23 use PKG in their signed update manifests.
LAST_PKG = (2026, 12, 23)
DMGS = {f'macos-{arch}': f'MailAI-macOS-{arch}.dmg' for arch in ('arm64', 'x64')}
LAST_APPIMAGE = (2026, 12, 44)
INSTALLERS = {'windows-x64': NAMES['windows-x64'], **DMGS}
log = logging.getLogger(__name__)


def installer_names(version: str) -> dict[str, str]:
    number = tuple(map(int, version.lstrip('v').split('.')))
    if number > LAST_APPIMAGE:
        return dict(INSTALLERS)
    if number > LAST_PKG:
        return {**NAMES, **DMGS}
    if number >= FIRST_INTEL_RELEASE:
        return {**NAMES, INTEL_DEVICE: INTEL_PACKAGE}
    return dict(NAMES)


def release_assets(version: str) -> dict[str, str]:
    return {**installer_names(version), MAC_APP_DEVICE: MAC_APP_NAME}


def attachment(tag: str, name: str) -> str:
    return f'{ATOM_RELEASES}/download/{quote(tag, safe="")}/{quote(name, safe="")}'


def read_json(url: str) -> dict:
    with open_public(url, headers={'Accept': 'application/json', 'Cache-Control': 'no-cache'}, timeout=3) as response:
        raw = response.read(1024 * 1024 + 1)
        declared = int(response.headers.get('Content-Length') or 0)
    if len(raw) > 1024 * 1024:
        raise ValueError('更新清单过大')
    if declared and len(raw) != declared:
        raise OSError('更新清单下载不完整')
    result = json.loads(raw.decode('utf-8'))
    if not isinstance(result, dict):
        raise ValueError('更新清单格式错误')
    return result


def read_channel(filename='latest.signed.json') -> dict:
    if filename not in {'latest.signed.json', 'android-latest.signed.json'}:
        raise ValueError('Invalid official update channel')
    # AtomGit's /raw/<ref> preview route can reject an existing public file
    # with 403 while its documented raw-file API serves the exact same bytes.
    # Keep the independent raw route first to avoid shared anonymous API quotas.
    url = STATIC_MANIFEST_URL.rsplit('/', 1)[0] + '/' + filename
    try:
        envelope = read_json(url)
    except (OSError, http.client.HTTPException) as exc:
        log.info('国内静态更新入口不可用（%s），检查同仓库文件接口', connection_diagnostic(exc))
        envelope = read_json(ATOM_API + '/raw/' + filename + '?ref=updates')
    # Content/signature failures stop here; they never trigger another source.
    return verify(envelope)


def discover() -> dict:
    manifest = read_channel()
    version = str(manifest.get('version') or '')
    if not re.fullmatch(r'\d+\.\d+\.\d+', version):
        raise ValueError('国内更新清单版本不一致')
    tag = 'v' + version
    if manifest.get('release_url') != GITHUB_RELEASES + '/tag/' + tag:
        raise ValueError('国内更新清单版本不一致')
    assets = manifest.get('assets')
    if not isinstance(assets, dict):
        raise ValueError('国内更新清单缺少安装包')
    result = {**manifest, 'assets': {}}
    for device, name in installer_names(version).items():
        item = assets.get(device)
        if not isinstance(item, dict) or item.get('url') != f'{GITHUB_RELEASES}/download/{tag}/{name}':
            raise ValueError('国内更新安装包地址无效')
        if type(item.get('size')) is not int or not 0 < item['size'] <= 500 * 1024 * 1024:
            raise ValueError('国内更新安装包大小无效')
        result['assets'][device] = {**item, 'mirror_url': attachment(tag, name)}
    if MAC_APP_DEVICE in assets:
        result['assets'][MAC_APP_DEVICE] = assets[MAC_APP_DEVICE]
    return result


def valid_mirror(url: str, original: str) -> bool:
    match = re.fullmatch(re.escape(GITHUB_RELEASES) + r'/download/(v\d+\.\d+\.\d+)/([^/]+)', original)
    if not match or match[2] not in release_assets(match[1]).values():
        return False
    legacy = f'{ATOM_API}/releases/{quote(match[1], safe="")}/attach_files/{quote(match[2], safe="")}/download'
    return url in {attachment(match[1], match[2]), legacy}
