"""Import the existing release identity into an isolated build keychain."""
import base64
import json
import re
import shlex
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
from macos_signing import fingerprint


def main(developer=False):
    encoded=os.environ.get('MACOS_SELF_SIGN_CERTIFICATE','')
    password=os.environ.get('MACOS_SELF_SIGN_PASSWORD','')
    if developer:
        encoded = os.environ['MACOS_CERTIFICATE'].strip()
        password = os.environ['MACOS_CERTIFICATE_PASSWORD']
    if not encoded or not password:
        raise ValueError('Fixed signing credentials are required; no unsigned release fallback')
    root=Path(os.environ['RUNNER_TEMP'])
    keychain=root/'mailai-self-signing.keychain-db'
    if keychain.exists():
        raise ValueError('Build keychain already exists')
    key_password = (os.environ.get('MACOS_KEYCHAIN_PASSWORD') if developer else None) or secrets.token_urlsafe(40)
    previous=shlex.split(subprocess.run(['security','list-keychains','-d','user'],check=True,capture_output=True,text=True).stdout)
    snapshot=root/'mailai-signing-search-list.json'
    snapshot.write_text(json.dumps(previous))
    def security(*args):
        # Never echo commands or tool errors that may contain secret arguments.
        result=subprocess.run(['security',*map(str,args)],capture_output=True)
        if result.returncode:
            raise RuntimeError(f'Signing keychain operation {args[0]} failed ({result.returncode})')
    try:
        security('create-keychain','-p',key_password,keychain)
        security('set-keychain-settings','-lut','21600',keychain)
        security('unlock-keychain','-p',key_password,keychain)
        with tempfile.NamedTemporaryFile(dir=root,suffix='.p12') as stream:
            os.chmod(stream.name,0o600)
            stream.write(base64.b64decode(encoded,validate=True));stream.flush()
            security('import',stream.name,'-P',password,'-T','/usr/bin/codesign','-k',keychain)
        security('set-key-partition-list','-S','apple-tool:,apple:','-s','-k',key_password,keychain)
        # macOS 14 also resolves private keys via the user search list, even
        # when codesign is given --keychain. Restore it during cleanup.
        security('list-keychains','-d','user','-s',keychain,*previous)
        mode, identity = 'self-signed', fingerprint()
        if developer:
            listing = subprocess.check_output(['security', 'find-identity', '-v', '-p', 'codesigning', keychain], text=True)
            matches = re.findall(r'([A-Fa-f0-9]{40}) "Developer ID Application:', listing)
            if len(matches) != 1:
                raise ValueError('Expected one valid Developer ID Application identity')
            mode, identity = 'developer-id', matches[0]
        with open(os.environ['GITHUB_ENV'],'a') as output:
            output.write(f'MAILAI_SIGNING_MODE={mode}\nMAILAI_SIGN_IDENTITY={identity}\nMAILAI_SIGNING_KEYCHAIN={keychain}\n')
        print('Imported signing identity into isolated build keychain:', mode)
    except BaseException:
        subprocess.run(['security','list-keychains','-d','user','-s',*previous],capture_output=True)
        snapshot.unlink(missing_ok=True)
        if keychain.exists():
            subprocess.run(['security','delete-keychain',str(keychain)],capture_output=True)
        raise

if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--developer-id', action='store_true')
    main(parser.parse_args().developer_id)
