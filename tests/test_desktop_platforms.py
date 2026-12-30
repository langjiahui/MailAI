"""Check native package inputs and platform selection at desktop release boundaries."""
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from app import update_mirror as mirror
from scripts import ci_release_build as builds

APPIMAGE = 'MailAI-Linux-x64.AppImage'
INSTALLERS = {
    'windows-x64': 'MailAI-Windows-x64-Setup.exe',
    'macos-arm64': 'MailAI-macOS-arm64.dmg',
    'macos-x64': 'MailAI-macOS-x64.dmg',
}


class DesktopPlatformsTest(unittest.TestCase):
    def test_native_payloads_signing_and_release_dependencies(self):
        workflow = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        publish = re.search(r'(?m)^  publish:\n    needs: \[([^\]]+)\]', workflow)
        self.assertIsNotNone(publish)
        self.assertEqual({name.strip() for name in publish[1].split(',')},
                         {'metadata', 'windows-x64', 'macos', 'quality'})
        self.assertNotIn('AppImage', workflow)
        self.assertNotIn('linux-x64', workflow)
        self.assertIn('--commit "$GITHUB_SHA"', workflow)
        self.assertIn('runner: macos-15-intel', workflow)
        self.assertIn('name: release-macos-x64', workflow)
        self.assertIn('if [ -z "$MACOS_CERTIFICATE" ]', workflow)
        self.assertIn('Developer ID Application certificate required', workflow)
        self.assertIn('scripts/import_macos_self_signing.py --developer-id', workflow)
        self.assertIn("steps.windows-cert.outputs.enabled == 'true'", workflow)
        spec = (ROOT / 'MailAI.spec').read_text(encoding='utf-8')
        self.assertIn("('app/web/static', 'app/web/static')", spec)
        self.assertIn("('VERSION', '.')", spec)
        windows = (ROOT / 'scripts/build_windows.bat').read_text(encoding='utf-8')
        self.assertIn(r'--add-data "%CD%\app\web\static;app\web\static"', windows)
        self.assertIn(r'--add-data "%CD%\VERSION;."', windows)

    def test_platform_changes_do_not_rewrite_historical_release_names(self):
        self.assertNotIn('macos-x64', mirror.installer_names('4.8.4'))
        self.assertEqual(mirror.installer_names('4.9.0')['macos-x64'], 'MailAI-macOS-x64.pkg')
        self.assertEqual(mirror.installer_names('4.9.0')['linux-x64'], APPIMAGE)
        self.assertEqual(mirror.installer_names('v2026.12.44'), {**INSTALLERS, 'linux-x64': APPIMAGE})
        self.assertEqual(builds.PACKAGES, INSTALLERS)
        for version in ('v2026.12.45', '2027.1.0'):
            self.assertEqual(mirror.installer_names(version), INSTALLERS)
            self.assertEqual(mirror.release_assets(version), {**INSTALLERS, 'macos-arm64-app': 'MailAI-macOS.zip'})


if __name__ == '__main__':
    unittest.main()
