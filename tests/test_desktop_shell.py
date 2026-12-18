"""Desktop shell must survive a configured port being occupied."""
import socket
import base64
import sys
import tempfile
import threading
import types
from unittest.mock import patch, Mock
from email.message import EmailMessage
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

# pywebview is only installed for packaged builds (macOS/Windows); CI on Linux
# still exercises the dialog flows with mocked windows, so provide the constant.
try:
    import webview  # noqa: F401
except ModuleNotFoundError:
    sys.modules["webview"] = types.SimpleNamespace(
        FileDialog=types.SimpleNamespace(SAVE=1, OPEN=2, FOLDER=3)
    )

from app.desktop import DesktopApi, DesktopRuntime, desktop_asset_path, notification_text, register_installed_application, reserve_loopback_socket, refresh_macos_dock_icon
from app import config, db


def check_skill_saves(root, bridge, *, windows=False):
    from app.account_context import use
    from app import companion_growth
    from webview import FileDialog
    from openpyxl import load_workbook

    picker = Mock()
    root.mkdir()
    api = bridge(types.SimpleNamespace(window=types.SimpleNamespace(create_file_dialog=picker)))
    run_id = 'a' * 32
    accounts = {key: dict(ACCOUNT_ID=key, DB_PATH=str(root / (key + '.db')), DATA_DIR=str(root))
                for key in ('first', 'second')}
    with patch.object(companion_growth, 'safe_record'), patch('app.account_context.snapshot', side_effect=accounts.__getitem__):
        for account, context in accounts.items():
            with use(context):
                db.init_db()
                with db.conn() as c:
                    c.execute("INSERT INTO contacts(email,name) VALUES(?,?)",
                              (account+"@example.test", "=demo"))
                    for ext in ('pptx', 'xlsx'):
                        c.execute('INSERT INTO skill_files VALUES(?,?,?,?)',
                                  (run_id, ext, '营销周报.' + ext, (account + ext).encode()))
                    c.execute(
                        "INSERT INTO skill_script_outputs VALUES('0123456789abcdef','deck',?,'演示汇报.pptx','application/octet-stream',6,'2026-12-14',?)",
                        ('0' * 64, (account + '-slides').encode()),
                    )
                cid = db.create_assistant_conversation('报表')
                message_id = db.add_assistant_message(cid, 'assistant', '明细', harness_meta={'artifacts': [
                    dict(kind='skill_report', title='采购/汇总', headers=['项目'], rows=[['设备']])]})
        with use(accounts['first']):
            for ext in ('pptx', 'xlsx'):
                target = root / ('周报.' + ext)
                path = str(target if ext == 'pptx' else target.with_suffix(''))
                picker.return_value = (path,) if windows else path
                saved = api.save_skill_output('second', 'runs', run_id, ext)
                picker.assert_called_with(FileDialog.SAVE, save_filename='营销周报.' + ext)
                assert saved['ok'] and target.read_bytes() == ('second' + ext).encode()
            # Appending the suffix must not overwrite an unconfirmed path.
            try:
                api.save_skill_output('first', 'runs', run_id, 'xlsx')
            except FileExistsError:
                pass
            else:
                raise AssertionError('Existing workbook overwritten without confirmation')
            assert (root / '周报.xlsx').read_bytes() == b'secondxlsx'
            for ext in ('docx', 'pptx', 'xlsx', 'pdf'):
                target = root / ('汇总.' + ext)
                picker.return_value = (str(target),) if windows else str(target)
                assert api.save_skill_output('second', 'reports', message_id, ext)['ok']
                picker.assert_called_with(FileDialog.SAVE, save_filename='采购_汇总.' + ext)
                assert target.read_bytes().startswith(b'%PDF' if ext == 'pdf' else b'PK')
            script_target = root / '脚本产出.pptx'
            picker.return_value = (str(script_target),) if windows else str(script_target)
            assert api.save_skill_output('second', 'outputs', '0123456789abcdef', 'pptx')['ok']
            picker.assert_called_with(FileDialog.SAVE, save_filename='演示汇报.pptx')
            assert script_target.read_bytes() == b'second-slides'
            target = root / '普通表格.xlsx'
            picker.return_value = (str(target),) if windows else str(target)
            table = dict(title='CON',headers=['项目'],rows=[['=1+1']] * 520)
            assert api.save_assistant_table('second', table)['ok']
            picker.assert_called_with(FileDialog.SAVE, save_filename='_CON.xlsx')
            sheet = load_workbook(target).active
            assert sheet.max_row == 521 and sheet['A521'].value == "'=1+1"
            for kind, ext in [('full','csv'), ('csv','csv'), ('vcard','vcf')]:
                target = root / (kind+'.'+ext)
                picker.return_value = (str(target),) if windows else str(target)
                assert api.save_contacts('second', kind)['ok']
                content = target.read_text('utf-8-sig')
                assert 'second@example.test' in content and 'first@example.test' not in content
                if ext=='csv':
                    assert "'=demo" in content
            picker.return_value = None
            assert api.save_contacts('second', 'csv')['canceled']
            assert api.save_assistant_table('second', table)['canceled']
            assert api.save_skill_output('second', 'runs', run_id, 'xlsx') == {'ok': False, 'canceled': True}
            picker.reset_mock()
            for source, key, ext in [('runs', run_id, 'roster'), ('runs', 'b'*32, 'xlsx'),
                                     ('reports', message_id, 'exe'), ('reports', 0, 'pdf')]:
                try:
                    api.save_skill_output('second', source, key, ext)
                except ValueError:
                    pass
                else:
                    raise AssertionError('Invalid output was accepted')
            picker.assert_not_called()
            assert not list(root.glob('.mailai-*'))


def main():
    assert desktop_asset_path().name == "mailai-mark.png"
    assert desktop_asset_path().exists()
    desktop_source = (ROOT / "app" / "desktop.py").read_text(encoding="utf-8")
    assert "NSSquareStatusItemLength" in desktop_source
    assert "status_icon.setTemplate_(True)" in desktop_source
    assert 'button.setTitle_("✉︎")' not in desktop_source
    assert "window.mailaiOpenMailto?." in desktop_source
    assert register_installed_application() is False
    # Touch before registering, in the application user's own process. Refuse
    # preview bundles and report failed commands instead of claiming a refresh.
    class MacPath(PurePosixPath):
        def resolve(self):
            return self

        @classmethod
        def home(cls):
            return cls('/Users/test')

        def exists(self):
            return True

    with patch('app.desktop.sys.platform', 'darwin'), \
            patch('app.desktop.sys.frozen', True, create=True), \
            patch('app.desktop.sys.executable', '/Applications/MailAI.app/Contents/MacOS/MailAI'), \
            patch('app.desktop.Path', MacPath), \
            patch('app.desktop.subprocess.run', return_value=types.SimpleNamespace(returncode=0)) as run:
        assert register_installed_application() is True
        assert run.call_args_list[0].args[0] == ['/usr/bin/touch', '/Applications/MailAI.app']
        assert run.call_args_list[1].args[0][1:] == ['-f', '-trusted', '/Applications/MailAI.app']
        run.reset_mock()
        run.side_effect = [types.SimpleNamespace(returncode=0), types.SimpleNamespace(returncode=1)]
        assert register_installed_application() is False
        run.reset_mock()
        run.side_effect = [types.SimpleNamespace(returncode=1), types.SimpleNamespace(returncode=0)]
        assert register_installed_application() is True, 'Root-owned bundles still register for the GUI user'
        assert len(run.call_args_list) == 2
        run.reset_mock()
        with patch('app.desktop.sys.executable', '/tmp/MailAI.app/Contents/MacOS/MailAI'):
            assert register_installed_application() is False
            run.assert_not_called()
    # Always read the installed file rather than Cocoa's named-image cache.
    # Failed/missing images must leave the existing icon and startup intact.
    image = Mock()
    image.isValid.return_value = True
    native = Mock()
    kit = types.SimpleNamespace(NSImage=Mock(), NSApplication=Mock())
    kit.NSImage.alloc.return_value.initWithContentsOfFile_.return_value = image
    kit.NSApplication.sharedApplication.return_value = native
    with patch('app.desktop.sys.platform', 'darwin'), patch.dict(sys.modules, AppKit=kit):
        assert refresh_macos_dock_icon() is True
        kit.NSImage.alloc.return_value.initWithContentsOfFile_.assert_called_once_with(
            str(desktop_asset_path('mailai-app-icon-1024.png')))
        native.setApplicationIconImage_.assert_called_once_with(image)
        native.dockTile.return_value.display.assert_called_once_with()
        native.reset_mock()
        image.isValid.return_value = False
        assert refresh_macos_dock_icon() is False
        native.setApplicationIconImage_.assert_not_called()
        with patch('app.desktop.desktop_asset_path', return_value=ROOT/'absent-dock-icon.png'):
            assert refresh_macos_dock_icon() is False
    with patch('app.desktop.sys.platform', 'win32'):
        assert refresh_macos_dock_icon() is False
    build_source = (ROOT / "scripts" / "build_macos.command").read_text(encoding="utf-8")
    assert "dmgbuild -s scripts/dmg/settings.py" in build_source
    assert "pkgbuild" not in build_source and "productsign" not in build_source
    assert "scripts/verify_macos_dmg.py" in build_source
    layout = (ROOT / "scripts/dmg/settings.py").read_text()
    assert '"/Applications"' in layout and '"dist/MailAI.app"' in layout
    assert "/bin/kill" not in build_source
    occupied = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    occupied.bind(("127.0.0.1", 0))
    occupied.listen(1)
    occupied_port = occupied.getsockname()[1]
    listener = None
    try:
        listener, selected_port = reserve_loopback_socket(occupied_port)
        assert selected_port != occupied_port
        assert selected_port > 0
        assert listener.getsockname()[0] == "127.0.0.1"
    finally:
        if listener is not None:
            listener.close()
        occupied.close()
    with tempfile.TemporaryDirectory() as pref_dir, \
         patch('app.ui_preferences.PREFERENCE_PATH', Path(pref_dir) / 'preferences.sqlite3'):
        assert notification_text({"ok": True, "fetched": 2, "quarantined": 1, "errors": 0}) == (
            "收到 2 封新邮件", "其中 1 封需要安全关注"
        )
        assert notification_text({"ok": True, "fetched": 0}) is None

    class FakeWindow:
        hidden = False

        def hide(self):
            self.hidden = True

    fake = FakeWindow()
    runtime = DesktopRuntime()
    assert runtime.handle_closing(fake) is False
    assert fake.hidden and runtime.hidden
    runtime.quitting = True
    assert runtime.handle_closing(fake) is None

    # DOM focus can remain true in a background WKWebView. Native application
    # and minimization state independently pause/resume optional interface work.
    runtime = DesktopRuntime()
    runtime.window = Mock()
    runtime.window.native.isMiniaturized.return_value = False
    native_app = Mock()
    native_app.isActive.return_value = True
    native_app.isHidden.return_value = False
    kit = types.SimpleNamespace(NSApplication=Mock())
    kit.NSApplication.sharedApplication.return_value = native_app
    with patch.dict(sys.modules, AppKit=kit), patch.object(runtime,'_evaluate_js_safely') as evaluate:
        runtime.sync_native_foreground()
        assert evaluate.call_args.args[1].endswith('(1, true)')
        native_app.isActive.return_value = False
        runtime.sync_native_foreground()
        assert evaluate.call_args.args[1].endswith('(2, false)')
        runtime.sync_native_foreground()
        assert evaluate.call_count == 2, 'Duplicate native events cannot trigger repeated refreshes'
        native_app.isActive.return_value = True
        runtime.window.native.isMiniaturized.return_value = True
        runtime.sync_native_foreground()
        assert evaluate.call_count == 2, 'Activating a minimized app must keep its UI paused'
        runtime.window.native.isMiniaturized.return_value = False
        runtime.sync_native_foreground()
        assert evaluate.call_args.args[1].endswith('(3, true)')
        runtime.sync_native_foreground(force=True)
        assert evaluate.call_args.args[1].endswith('(4, true)'), 'Page load resends state after JS is ready'
        runtime.hidden = True
        runtime.sync_native_foreground()
        assert evaluate.call_args.args[1].endswith('(5, false)')

    desktop_api = DesktopApi(DesktopRuntime())
    written = []
    board = types.SimpleNamespace(clearContents=lambda: written.append('clear'),
                                  setData_forType_=lambda data, kind: written.append((data, kind)) or True)
    appkit = types.SimpleNamespace(NSPasteboard=types.SimpleNamespace(generalPasteboard=lambda: board),
                                   NSPasteboardTypePNG='public.png')
    foundation = types.SimpleNamespace(NSData=types.SimpleNamespace(dataWithBytes_length_=lambda raw, size: raw[:size]))
    png = b'\x89PNG\r\n\x1a\nfixture'
    with patch('app.desktop.sys.platform', 'darwin'), patch.dict(sys.modules, {'AppKit':appkit, 'Foundation':foundation}):
        assert desktop_api.copy_image_png('data:image/png;base64,' + base64.b64encode(png).decode()) == {'ok': True}
        assert written == ['clear', (png, 'public.png')]
        try:
            desktop_api.copy_image_png('data:image/png;base64,' + base64.b64encode(b'not png').decode())
        except ValueError:
            pass
        else:
            raise AssertionError('Native clipboard accepted invalid PNG bytes')
    with patch("app.desktop.webbrowser.open", return_value=True) as browser_open:
        assert desktop_api.open_external_url("https://example.test/payroll")["ok"]
        browser_open.assert_called_once_with("https://example.test/payroll", new=2)
    for unsafe in ("javascript:alert(1)", "file:///etc/passwd", "data:text/html,bad", "mailto:person@example.test"):
        try:
            desktop_api.open_external_url(unsafe)
        except ValueError:
            pass
        else:
            raise AssertionError(f"Unsafe mail link accepted: {unsafe}")

    # Exceptions raised after AppHelper schedules Cocoa work must be contained
    # inside the dispatched callback instead of escaping into the native loop.
    scheduled = []
    original_helper = sys.modules.get("PyObjCTools")
    sys.modules["PyObjCTools"] = types.SimpleNamespace(
        AppHelper=types.SimpleNamespace(callAfter=lambda callback: scheduled.append(callback))
    )
    try:
        safe_runtime = DesktopRuntime()
        assert safe_runtime._call_after_safely(
            "测试原生回调", lambda: (_ for _ in ()).throw(RuntimeError("native callback"))
        )
        assert len(scheduled) == 1
        scheduled.pop()()  # Must not raise.
        safe_runtime.quitting = True
        assert safe_runtime._call_after_safely("退出后回调", lambda: None) is False
    finally:
        if original_helper is None:
            sys.modules.pop("PyObjCTools", None)
        else:
            sys.modules["PyObjCTools"] = original_helper

    # pywebview's Cocoa evaluate_js implementation schedules work onto the main
    # loop and waits synchronously. Running it inside callAfter deadlocks that
    # loop, so mailbox refresh signals must always originate on a worker.
    evaluated = threading.Event()
    caller_thread = threading.get_ident()

    class ScriptWindow:
        script = ""
        thread_id = None

        def evaluate_js(self, script):
            self.script = script
            self.thread_id = threading.get_ident()
            evaluated.set()

    signal_runtime = DesktopRuntime()
    signal_runtime.window = ScriptWindow()
    signal_runtime._signal_mailbox_changed(3)
    assert evaluated.wait(2), "Mailbox refresh JavaScript was not dispatched"
    assert "mailaiMailboxUpdated" in signal_runtime.window.script
    assert signal_runtime.window.thread_id != caller_thread
    assert "_call_after_safely(\n            \"通知邮件列表自动刷新\"" not in desktop_source

    with tempfile.TemporaryDirectory() as folder:
        from app.windows_desktop import WindowsDesktopApi
        check_skill_saves(Path(folder) / 'mac', DesktopApi)
        check_skill_saves(Path(folder) / 'windows', WindowsDesktopApi, windows=True)
        raw_path = Path(folder) / "message.eml"
        output_path = Path(folder) / "已下载.txt"
        message = EmailMessage()
        message.set_content("正文")
        message.add_attachment(b"desktop-download", maintype="text", subtype="plain", filename="报告.txt")
        raw_path.write_bytes(message.as_bytes())

        class DownloadWindow:
            def create_file_dialog(self, *_args, **_kwargs):
                return (str(output_path),)

        download_runtime = DesktopRuntime()
        download_runtime.window = DownloadWindow()
        original_get_email = db.get_email
        try:
            db.get_email = lambda email_id: {"id": email_id, "raw_path": str(raw_path)}
            result = DesktopApi(download_runtime).download_attachment(1, 0, "报告.txt")
        finally:
            db.get_email = original_get_email
        assert result["ok"] and output_path.read_bytes() == b"desktop-download"

        portable_source = Path(folder, "backups", "MailAI-Portable-test.mailai-backup")
        portable_target = Path(folder, "chosen", "迁移副本")
        portable_source.parent.mkdir(); portable_source.write_bytes(b"portable-package")
        class PortableWindow:
            def create_file_dialog(self, *_args, **_kwargs): return (str(portable_target),)
        portable_runtime = DesktopRuntime(); portable_runtime.window = PortableWindow()
        with patch.object(config, "DATA_DIR", folder):
            saved = DesktopApi(portable_runtime).save_portable_backup(portable_source.name)
        assert saved["ok"] and saved["path"].endswith("迁移副本.mailai-backup")
        assert Path(saved["path"]).read_bytes() == b"portable-package"

        local_source = Path(folder, "backups", "MailAI-local-test.zip")
        local_target = Path(folder, "chosen", "历史备份")
        local_source.write_bytes(b"local-package")
        class LocalBackupWindow:
            def create_file_dialog(self, *_args, **_kwargs): return str(local_target)
        local_runtime = DesktopRuntime(); local_runtime.window = LocalBackupWindow()
        with patch.object(config, "DATA_DIR", folder), \
             patch("app.system_settings._account_key", return_value="local"):
            saved = DesktopApi(local_runtime).save_local_backup(local_source.name)
        assert saved["ok"] and saved["path"].endswith("历史备份.zip")
        assert Path(saved["path"]).read_bytes() == b"local-package"
    print("Desktop shell port fallback passed")


if __name__ == "__main__":
    main()
