"""Validate the final read-only Finder image, including its signed payload."""
import os
from pathlib import Path
import plistlib
import sys
import tempfile

from macos_signing import run, verify


def check(image):
    mode = os.environ.get('MAILAI_SIGNING_MODE', 'developer-id')
    with tempfile.TemporaryDirectory(prefix='mailai-image-') as directory:
        root = Path(directory)
        run('hdiutil', 'attach', '-readonly', '-nobrowse', '-mountpoint', root, image)
        try:
            app = root / 'MailAI.app'
            if (app.is_symlink() or not app.is_dir() or list(root.glob('*.pkg'))
                    or (root / 'Applications').readlink() != Path('/Applications')
                    or not (root / '.DS_Store').is_file() or not list(root.glob('.background.*'))):
                raise ValueError('Invalid drag-to-install disk image')
            info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
            if (info.get('CFBundleIdentifier') != 'com.langjiahui.mailai'
                    or info.get('CFBundleShortVersionString') != os.environ['MAILAI_RELEASE_VERSION']):
                raise ValueError('Incorrect application identity or version')
            if os.environ.get('MAILAI_SIGN_IDENTITY'):
                verify(app, mode=mode)
            if mode == 'developer-id' and os.environ.get('CI'):
                run('xcrun', 'stapler', 'validate', app)
                run('spctl', '--assess', '--type', 'execute', app)
                run('spctl', '--assess', '--type', 'open', '--context', 'context:primary-signature', image)
        finally:
            run('hdiutil', 'detach', root)


if __name__ == '__main__':
    check(Path(sys.argv[1]))
