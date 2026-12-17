"""Offline update contract: device matching, version gating and checksum enforcement."""
import hashlib
import io
import json
import os
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import plistlib
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import release_update
from scripts.create_release_manifest import release_body, release_history_from_docs, release_notes_from_readme


class Response(io.BytesIO):
    def __init__(self, value: bytes):
        super().__init__(value)
        self.headers = {"Content-Length": str(len(value))}

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


def manifest(version="1.1.0", digest="a" * 64):
    return {
        "version": version,
        "release_url": "https://github.com/langjiahui/MailAI/releases/tag/v1.1.0",
        "notes": "Security and reliability fixes",
        "assets": {
            "windows-x64": {"url": "https://github.com/langjiahui/MailAI/releases/download/v1.1.0/MailAI-Windows-x64-Setup.exe", "sha256": digest},
            "macos-arm64": {"url": "https://github.com/langjiahui/MailAI/releases/download/v1.1.0/MailAI-macOS-arm64.pkg", "sha256": digest},
        },
    }



def verify_gui_icon_registration(postinstall_text):
    """Run the real installer flow with isolated stand-ins for OS commands."""
    with tempfile.TemporaryDirectory(prefix='mailai-icon-install-') as folder:
        root = Path(folder)
        applications = root / 'Applications'
        app = applications / 'MailAI.app'
        (app / 'Contents').mkdir(parents=True)
        (app / 'Contents/Info.plist').write_bytes(plistlib.dumps({
            'CFBundleIdentifier': 'com.langjiahui.mailai'}))
        tools = root / 'tools'
        tools.mkdir()
        driver = tools / 'driver'
        driver.write_text('#!' + sys.executable + '\n' + """
import json,os,sys
from pathlib import Path
name=Path(sys.argv[0]).name
with open(os.environ['ICON_AUDIT_LOG'],'a') as output:
 output.write(json.dumps([name,os.getenv('ICON_GUI_UID'),sys.argv[1:]])+'\\n')
if name=='stat':print('icon-user')
elif name=='id':print('501')
elif name=='launchctl':
 os.environ['ICON_GUI_UID']=sys.argv[2];os.execv(sys.argv[3],sys.argv[3:])
elif name=='sudo':os.execv(sys.argv[3],sys.argv[3:])
elif name=='lsregister' and os.getenv('ICON_GUI_UID') and os.getenv('ICON_REG_FAIL')=='1':sys.exit(1)
""")
        driver.chmod(0o755)
        script = postinstall_text.replace('/Applications', str(applications))
        staging_script = postinstall_text
        for name, absolute in [('lsregister', '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'),
                               ('stat', '/usr/bin/stat'), ('id', '/usr/bin/id'),
                               ('launchctl', '/bin/launchctl'), ('sudo', '/usr/bin/sudo'),
                               ('open', '/usr/bin/open'), ('mdimport', '/usr/bin/mdimport')]:
            (tools/name).symlink_to(driver)
            script = script.replace(absolute, str(tools/name))
            staging_script = staging_script.replace(absolute, str(tools/name))
        installer = root/'postinstall'
        installer.write_text(script)
        audit = root/'commands.jsonl'
        for fail in ('0', '1'):
            audit.write_text('')
            subprocess.run(['zsh', str(installer)], check=True,
                env={**os.environ, 'MAILAI_APPLICATIONS_DIR': str(applications),
                     'ICON_AUDIT_LOG': str(audit), 'ICON_REG_FAIL': fail})
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                calls = [json.loads(line) for line in audit.read_text().splitlines()]
                if any(call[0]=='open' for call in calls):break
                time.sleep(.05)
            else:raise AssertionError('Installer did not relaunch after GUI registration')
            gui = [call for call in calls if call[1]=='501']
            registered = next(i for i,call in enumerate(gui) if call[0]=='lsregister')
            opened = next(i for i,call in enumerate(gui) if call[0]=='open')
            assert registered < opened
            assert gui[registered][2] == ['-f','-trusted',str(app)]
            assert gui[opened][2] == ['-a',str(app)]
            assert plistlib.loads((app/'Contents/Info.plist').read_bytes())['CFBundleIdentifier']=='com.langjiahui.mailai'
        # A staged package must never register the production bundle ID with OS
        # services or relaunch a second app copy under the user's identity.
        installer.write_text(staging_script)
        audit.write_text('')
        subprocess.run(['zsh', str(installer)], check=True,
            env={**os.environ, 'MAILAI_APPLICATIONS_DIR': str(applications),
                 'ICON_AUDIT_LOG': str(audit)})
        assert audit.read_text() == ''


def main():
    static_dir = Path(__file__).resolve().parents[1] / "app" / "web" / "static"
    update_ui = (static_dir / "index.html").read_text(encoding="utf-8")
    update_js = (static_dir / "app.js").read_text(encoding="utf-8")
    assert 'id="app-device-label"' in update_ui
    assert 'id="app-release-link"' in update_ui
    assert 'id="btn-share-app"' in update_ui and 'id="share-app-dialog"' in update_ui
    assert 'id="btn-copy-share-app"' in update_ui and 'id="btn-native-share-app"' in update_ui
    assert "const MAILAI_SHARE_URL = 'https://github.com/langjiahui/MailAI/releases/latest'" in update_js
    assert 'navigator.clipboard.writeText(MAILAI_SHARE_URL)' in update_js
    assert 'navigator.share({title:' in update_js
    assert 'id="app-release-summary-notes"' in update_ui
    assert 'id="update-download-progress"' in update_ui
    assert '/api/system/update/install/status' in update_js
    assert '/api/system/update/install/outcome' in update_js
    assert 'formatUpdateBytes' in update_js and 'update-progress-fill' in update_js
    assert "GitHub Releases" in update_ui
    assert "https://github.com/langjiahui/MailAI/releases/latest" in update_ui
    assert "https://github.com/langjiahui/MailAI" in update_ui
    mac_components = (Path(__file__).resolve().parents[1] / "scripts" / "macos-components.plist").read_text(encoding="utf-8")
    assert "BundleIsVersionChecked" in mac_components and "<false/>" in mac_components
    assert "BundleHasStrictIdentifier" in mac_components and "<false/>" in mac_components
    assert "BundleOverwriteAction" in mac_components and "upgrade" in mac_components
    postinstall = Path(__file__).resolve().parents[1] / "scripts" / "macos_postinstall"
    postinstall_text = postinstall.read_text(encoding="utf-8")
    assert "MailAI.localized/MailAI.app" in postinstall_text
    assert 'launchctl asuser' in postinstall_text and '/usr/bin/open -a "$APP"' in postinstall_text
    windows_installer = (Path(__file__).resolve().parents[1] / "scripts" / "mailai.iss").read_text(encoding="utf-8")
    run_line = next(line for line in windows_installer.splitlines() if line.startswith('Filename: "{app}\\MailAI.exe"'))
    assert "postinstall" in run_line and "skipifsilent" not in run_line
    workflow = (Path(__file__).resolve().parents[1] / ".github/workflows/release.yml").read_text(encoding="utf-8")
    assert "--readme README.md" in workflow and "--notes-file release-notes.md" in workflow
    assert "--generate-notes" not in workflow
    readme = Path(__file__).resolve().parents[1] / "README.md"
    notes = release_notes_from_readme(readme)
    assert notes and notes != "请查看本版本发布说明。"
    assert notes in release_body(release_update.current_version(), notes)
    if sys.platform == "darwin":
        verify_gui_icon_registration(postinstall_text)
        with tempfile.TemporaryDirectory() as folder:
            applications = Path(folder)
            old_app = applications / "MailAI.app"
            new_app = applications / "MailAI.localized" / "MailAI.app"
            for app, identifier, version in ((old_app, "com.legacy.mailai", "1.0.2"), (new_app, "com.langjiahui.mailai", "1.0.4")):
                (app / "Contents" / "MacOS").mkdir(parents=True)
                (app / "Contents" / "MacOS" / "MailAI").write_bytes(b"app")
                with (app / "Contents" / "Info.plist").open("wb") as output:
                    plistlib.dump({"CFBundleDisplayName": "MailAI", "CFBundleExecutable": "MailAI", "CFBundleIdentifier": identifier, "CFBundleShortVersionString": version}, output)
            subprocess.run(["zsh", str(postinstall)], env={**os.environ, "MAILAI_APPLICATIONS_DIR": folder}, check=True)
            with (old_app / "Contents" / "Info.plist").open("rb") as source:
                installed = plistlib.load(source)
            assert installed["CFBundleIdentifier"] == "com.langjiahui.mailai"
            assert installed["CFBundleShortVersionString"] == "1.0.4"
            assert not (applications / "MailAI.localized").exists()
    tls = release_update._ssl_context()
    assert tls.verify_mode == ssl.CERT_REQUIRED and tls.check_hostname
    assert tls.cert_store_stats()["x509_ca"] > 0
    assert release_update.device_key("Windows", "AMD64") == "windows-x64"
    assert release_update.device_key("Darwin", "arm64") == "macos-arm64"
    assert release_update.device_key("Darwin", "x86_64") == "macos-x64"
    with patch.dict(os.environ, {"MAILAI_APP_VERSION": "1.0.0"}), patch.object(release_update, "FROZEN", True):
        result = release_update.evaluate_manifest(manifest(), device="windows-x64")
        assert result["available"] and result["installable"]
        assert result["latest_version"] == "1.1.0"
        assert result["release_url"].endswith("/releases/tag/v1.1.0")
        assert not release_update.evaluate_manifest(manifest("1.0.0"), device="windows-x64")["available"]
        try:
            release_update.evaluate_manifest(manifest(digest="bad"), device="windows-x64")
        except ValueError as exc:
            assert "SHA-256" in str(exc)
        else:
            raise AssertionError("invalid digest accepted")

    payload = b"verified installer bytes"
    asset = {"url": "https://downloads.example.test/MailAI.exe", "sha256": hashlib.sha256(payload).hexdigest()}
    with tempfile.TemporaryDirectory() as folder, patch.object(
        release_update.urllib.request, "urlopen", side_effect=lambda *_args, **_kwargs: Response(payload)
    ):
        target = Path(folder) / "MailAI.exe"
        progress = []
        release_update._download(asset, target, progress=lambda **state: progress.append(state))
        assert target.read_bytes() == payload
        assert {item["phase"] for item in progress} >= {"downloading", "verifying", "verified"}
        assert progress[-1]["downloaded"] == len(payload)
        asset["sha256"] = "0" * 64
        try:
            release_update._download(asset, target)
        except ValueError as exc:
            assert "SHA-256" in str(exc)
        else:
            raise AssertionError("tampered installer accepted")

    # An already-verified installer must be reused instead of re-downloaded.
    asset = {"url": "https://downloads.example.test/MailAI.exe", "sha256": hashlib.sha256(payload).hexdigest()}
    with tempfile.TemporaryDirectory() as folder:
        target = Path(folder) / "MailAI.exe"
        target.write_bytes(payload)
        progress = []
        with patch.object(release_update.urllib.request, "urlopen",
                          side_effect=AssertionError("verified installer must not be re-downloaded")):
            release_update._download(asset, target, progress=lambda **state: progress.append(state))
        assert target.read_bytes() == payload
        assert [item["phase"] for item in progress] == ["verified"]
        # A stale or truncated copy is replaced by a fresh download.
        target.write_bytes(b"truncated")
        with patch.object(release_update.urllib.request, "urlopen", side_effect=lambda *_args, **_kwargs: Response(payload)):
            release_update._download(asset, target)
        assert target.read_bytes() == payload

    # Once the new installer is verified, older downloaded installers are pruned.
    with tempfile.TemporaryDirectory() as folder, patch.object(release_update, "USER_DIR", Path(folder)):
        updates = Path(folder) / "updates"
        updates.mkdir()
        stale_pkg = updates / "MailAI-1.0.0-macos-arm64.pkg"
        stale_pkg.write_bytes(b"old")
        note = updates / "readme.txt"
        note.write_text("keep me")
        result = {"available": True, "installable": True, "latest_version": "1.1.0",
                  "device": "macos-arm64", "asset": {"url": "https://downloads.example.test/MailAI.pkg",
                                                     "sha256": hashlib.sha256(payload).hexdigest(), "size": len(payload)}}
        with patch.object(release_update, "check", return_value=result), patch.object(
                release_update.urllib.request, "urlopen", side_effect=lambda *_a, **_k: Response(payload)), patch.object(
                release_update.sys, "platform", "darwin"), patch.object(
                release_update.subprocess, "run") as launch:
            progress = []
            outcome = release_update.download_and_launch(progress=lambda **state: progress.append(state))
        assert outcome["ok"] and outcome["version"] == "1.1.0"
        assert outcome["phase"] == "installer_opened"
        assert progress[-1]["phase"] == "installer_opened"
        assert (updates / "MailAI-1.1.0-macos-arm64.pkg").read_bytes() == payload
        assert not stale_pkg.exists()
        assert note.read_text() == "keep me"
        launch.assert_called_once()
        argv, options = launch.call_args
        assert argv[0] == ["/usr/bin/open", "-b", "com.apple.installer",
                           str(updates / "MailAI-1.1.0-macos-arm64.pkg")]
        assert options["check"] and options["timeout"] == 15
        assert options["stdin"] == subprocess.DEVNULL
        # Opening Installer does not claim success before the new version runs.
        with patch.object(release_update, "current_version", return_value="1.0.0"):
            assert release_update.consume_install_outcome() == {"pending": False}
        assert (updates / "install-pending.json").exists()
        with patch.object(release_update, "current_version", return_value="1.1.0"):
            assert release_update.consume_install_outcome()["status"] == "success"
        assert release_update.consume_install_outcome() == {"pending": False}

        # Installer launch failure clears pending state and offers manual install.
        for error in (OSError("missing Installer"), subprocess.CalledProcessError(1, "open"),
                      subprocess.TimeoutExpired("open", 15)):
            with patch.object(release_update, "check", return_value=result), patch.object(
                    release_update.sys, "platform", "darwin"), patch.object(
                    release_update.subprocess, "run", side_effect=error):
                try:
                    release_update.download_and_launch()
                except ValueError as exc:
                    assert "无法打开 macOS 安装器" in str(exc)
                else:
                    raise AssertionError("failed launch accepted")
            assert not (updates / "install-pending.json").exists()

        # A killed old app leaves the installer result for the relaunched app.
        (updates / "install-pending.json").write_text('{"version":"1.1.0","started_at":' + str(time.time()) + '}', encoding="utf-8")
        (updates / "install-outcome.txt").write_text("success", encoding="utf-8")
        with patch.object(release_update, "current_version", return_value="1.1.0"):
            finished = release_update.consume_install_outcome()
        assert finished["status"] == "success" and finished["version"] == "1.1.0"
        assert release_update.consume_install_outcome() == {"pending": False}
        (updates / "install-pending.json").write_text('{"version":"1.1.0","started_at":' + str(time.time()) + '}', encoding="utf-8")
        (updates / "install-outcome.txt").write_text("failed", encoding="utf-8")
        (updates / "install-output.log").write_text("Package install failed", encoding="utf-8")
        failed = release_update.consume_install_outcome()
        assert failed["status"] == "failed" and "Package install failed" in failed["message"]
        assert not (updates / "install-output.log").exists()
        (updates / "install-pending.json").write_text('{"version":"1.1.0","started_at":' + str(time.time()) + '}', encoding="utf-8")
        (updates / "install-outcome.txt").write_text("success", encoding="utf-8")
        with patch.object(release_update, "current_version", return_value="1.0.0"):
            mismatch = release_update.consume_install_outcome()
        assert mismatch["status"] == "failed" and "当前版本仍是 1.0.0" in mismatch["message"]

    # A dropped connection retries; a persistent outage fails with a clear reason.
    asset = {"url": "https://downloads.example.test/MailAI.exe", "sha256": hashlib.sha256(payload).hexdigest(),
             "size": len(payload)}
    with tempfile.TemporaryDirectory() as folder:
        target = Path(folder) / "MailAI.exe"
        calls = []
        def flaky(*_args, **_kwargs):
            calls.append(1)
            if len(calls) == 1:
                raise urllib.error.URLError("connection reset")
            return Response(payload)
        with patch.object(release_update.urllib.request, "urlopen", side_effect=flaky), patch.object(
                release_update.time, "sleep"):
            release_update._download(asset, target)
        assert target.read_bytes() == payload and len(calls) == 2
        with patch.object(release_update.urllib.request, "urlopen",
                          side_effect=urllib.error.URLError("offline")), patch.object(
                release_update.time, "sleep"):
            try:
                release_update._download(asset, Path(folder) / "MailAI-fresh.exe")
            except ValueError as exc:
                assert "下载多次中断" in str(exc)
            else:
                raise AssertionError("persistent outage should fail after retries")
    def fake_install(progress=None):
        progress(phase="downloading", downloaded=5, total=10, speed_bps=5, message="downloading")
        time.sleep(.03)
        return {"ok": True, "version": "1.1.0", "message": "installer launched"}
    with patch.object(release_update, "download_and_launch", side_effect=fake_install):
        started = release_update.start_install()
        assert started["ok"] and started["running"]
        deadline = time.monotonic() + 2
        while release_update.install_status()["running"] and time.monotonic() < deadline:
            time.sleep(.01)
        state = release_update.install_status()
        assert state["status"] == "completed" and state["phase"] == "launched"
        assert state["version"] == "1.1.0"
    verify_deferred_update_flow()
    print("PASS release update device selection, version gate, deferred download and explicit verified installation")


def verify_deferred_update_flow():
    payload = b"isolated verified installer"
    release = {"current_version": "1.0.0", "available": True, "installable": True,
               "latest_version": "1.1.0", "device": "macos-arm64",
               "asset": {"url": "https://downloads.example.test/MailAI.pkg",
                         "sha256": hashlib.sha256(payload).hexdigest(), "size": len(payload)}}
    idle = {"status": "idle", "phase": "idle", "running": False, "downloaded": 0,
            "total": 0, "percent": 0, "speed_bps": 0, "message": "", "error": ""}
    with tempfile.TemporaryDirectory() as folder, patch.object(release_update, "USER_DIR", Path(folder)), \
            patch.object(release_update, "current_version", return_value="1.0.0"), \
            patch.object(release_update, "device_key", return_value="macos-arm64"), \
            patch.object(release_update, "check", return_value=release) as check, \
            patch.object(release_update.sys, "platform", "darwin"), \
            patch.object(release_update.subprocess, "run") as launch, \
            patch.object(release_update.subprocess, "Popen") as windows_launch, \
            patch.dict(release_update._install_state, idle, clear=True):
        entered, finish = threading.Event(), threading.Event()
        original_download = release_update._download
        def held_download(*args, **kwargs):
            entered.set()
            assert finish.wait(2), "background download did not get released"
            return original_download(*args, **kwargs)
        with patch.object(release_update, "_download", side_effect=held_download) as download, \
                patch.object(release_update.urllib.request, "urlopen", return_value=Response(payload)):
            try:
                started = release_update.start_install(download_only=True)
                assert started["running"] and started["action"] == "download"
                assert entered.wait(2)
                assert release_update.start_install(download_only=True)["already_running"]
                assert release_update.start_install(prepared_only=True)["already_running"]
            finally:
                finish.set()
            deadline = time.monotonic() + 2
            while release_update._install_guard.locked() and time.monotonic() < deadline:
                time.sleep(.01)
            state = release_update.install_status()
            assert state["phase"] == "ready" and not state["running"], state
            assert state["version"] == "1.1.0" and state["percent"] == 100
            assert download.call_count == 1
        launch.assert_not_called()
        windows_launch.assert_not_called()
        assert not (Path(folder) / "updates/install-pending.json").exists()
        # App restart recovers the prepared update without network or auto-launch.
        release_update._install_state.clear()
        release_update._install_state.update(idle)
        restored = release_update.install_status()
        assert restored["phase"] == "ready" and restored["release"] == release
        check.assert_called_once_with(force=True)
        with patch.object(release_update.urllib.request, "urlopen", side_effect=AssertionError("do not download on install")):
            try:
                release_update.download_and_launch(prepared_only=True, expected_version="1.2.0")
            except ValueError as exc:
                assert "更新信息已变化" in str(exc)
            else:
                raise AssertionError("installed a different version from the user's confirmation")
            launch.assert_not_called()
            installed = release_update.download_and_launch(prepared_only=True, expected_version="1.1.0")
            assert installed["phase"] == "installer_opened"
            launch.assert_called_once()
            # Same-size corruption cannot bypass re-verification on the later install click.
            launch.reset_mock()
            target = Path(folder) / "updates/MailAI-1.1.0-macos-arm64.pkg"
            target.write_bytes(b"x" * len(payload))
            try:
                release_update.download_and_launch(prepared_only=True, expected_version="1.1.0")
            except ValueError as exc:
                assert "校验失败" in str(exc)
            else:
                raise AssertionError("tampered prepared installer accepted")
            launch.assert_not_called()
            assert release_update._read_ready_update() is None
        # Invalid metadata, missing files, and an already installed version are not ready.
        checkpoint = release_update._ready_update_path()
        for bad in ('null', '[]', '{invalid', '{"version":"../../evil"}'):
            checkpoint.write_text(bad, encoding="utf-8")
            assert release_update.install_status()["phase"] == "idle"
        release_update._remember_ready_update(release)
        target.unlink()
        assert release_update.install_status()["phase"] == "idle"
        target.write_bytes(payload)
        with patch.object(release_update, "current_version", return_value="1.1.0"):
            assert release_update.install_status()["phase"] == "idle"
        assert not checkpoint.exists()



def test_intel_mac_uses_its_pkg_and_never_selects_the_arm_app():
    device = release_update.device_key("Darwin", "x86_64")
    assets = {
        "macos-arm64": {"url": "https://example.test/MailAI-macOS-arm64.pkg", "sha256": "a" * 64},
        "macos-arm64-app": {"url": "https://example.test/MailAI-macOS.zip", "sha256": "a" * 64},
    }
    manifest = {"version": "4.9.0", "assets": assets}
    with patch.object(release_update, "FROZEN", True), patch.object(release_update, "current_version", return_value="4.8.4"):
        assert not release_update.evaluate_manifest(manifest, device=device, allow_app=True)["supported"]
        assets[device] = {"url": "https://example.test/MailAI-macOS-x64.pkg", "sha256": "b" * 64}
        state = release_update.evaluate_manifest(manifest, device=device, allow_app=True)
        assert state["available"] and state["installable"]
        assert state["asset"]["url"].endswith("/MailAI-macOS-x64.pkg")
        assert "install_method" not in state
        assets[device]["url"] = "https://example.test/MailAI-macOS.zip"
        try:
            release_update.evaluate_manifest(manifest, device=device, allow_app=True)
        except ValueError:
            pass
        else:
            raise AssertionError("Intel updater accepted an app ZIP as a PKG")

def test_drag_images_for_both_macs():
    for device in ("macos-arm64", "macos-x64"):
        names = release_update.update_mirror.installer_names("2026.12.24")
        assert names[device] == f"MailAI-macOS-{device.split('-')[1]}.dmg"
        asset = {"url": "https://example.test/" + names[device], "sha256": "a" * 64}
        manifest = {"version": "2026.12.24", "assets": {device: asset}}
        state = release_update.evaluate_manifest(manifest, device=device)
        assert state["install_method"] == "mac-dmg"
        assert release_update._download_path(state).suffix == ".dmg"
        assert not state["unsigned_warning"]
        asset["url"] = asset["url"].replace(".dmg", ".pkg")
        try:
            release_update.evaluate_manifest(manifest, device=device)
        except ValueError:
            pass
        else:
            raise AssertionError("New release accepted a PKG")


def test_spanned_release_history_filters_versions_and_marks_truncation():
    docs = Path(__file__).resolve().parents[1] / "docs"
    readme_notes = release_notes_from_readme(Path(__file__).resolve().parents[1] / "README.md")
    current_ver = release_update.current_version()
    history = release_history_from_docs(docs, current_ver, current_notes=readme_notes, limit=15)
    assert history and history[0]["version"] == current_ver
    assert "[发布说明]" not in history[0]["notes"] and "[完整版本历史]" not in history[0]["notes"]
    assert all(release_update._version_tuple(item["version"]) <= release_update._version_tuple(current_ver) for item in history)

    sample = {
        **manifest("4.9.4"),
        "release_url": "https://github.com/langjiahui/MailAI/releases/tag/v4.9.4",
        "history": [
            {"version": "4.9.4", "notes": "Sent action bar adapts to pane width"},
            {"version": "4.9.3", "notes": "Hover icon motion on sent actions"},
            {"version": "4.9.2", "notes": "Move secondary actions under More"},
            {"version": "4.9.0", "notes": "Intel Mac installers and background sync"},
        ],
    }
    with patch.object(release_update, "FROZEN", True), patch.object(release_update, "current_version", return_value="4.9.1"):
        evaluated = release_update.evaluate_manifest(sample, device="windows-x64")
        assert [item["version"] for item in evaluated["history"]] == ["4.9.4", "4.9.3", "4.9.2"]
        assert not evaluated["history_truncated"]
        assert evaluated["releases_url"] == release_update.GITHUB_RELEASE_URL

    with patch.object(release_update, "FROZEN", True), patch.object(release_update, "current_version", return_value="4.8.0"):
        truncated = release_update.evaluate_manifest(
            {**sample, "release_url": "https://atomgit.com/langjiahui2011/MailAI/releases"},
            device="windows-x64",
        )
        assert [item["version"] for item in truncated["history"]] == ["4.9.4", "4.9.3", "4.9.2", "4.9.0"]
        assert truncated["history_truncated"]
        assert truncated["releases_url"] == release_update.update_mirror.ATOM_RELEASES


if __name__ == "__main__":
    test_spanned_release_history_filters_versions_and_marks_truncation()
    test_intel_mac_uses_its_pkg_and_never_selects_the_arm_app()
    test_drag_images_for_both_macs()
    main()
