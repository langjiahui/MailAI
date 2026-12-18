"""Offline publisher utility. Never register a key or overwrite an existing release."""
import argparse
import io
import json
import os
from pathlib import Path
import sys
import zipfile

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.agent import skills, weekly_trust as trust


def signed_package(raw, key):
    if len(raw) > skills.LIMIT:
        raise ValueError(skills.INVALID)
    files = trust.relative_files(skills.unpack(raw))
    if trust.SIGNATURE in files:
        raise ValueError("请使用未签名的原始发布包")
    trust.validate(files, skills.weekly_metadata(files))
    trust.check_interface(files)
    signature = key.sign(trust.signing_bytes(files)).hex()
    files[trust.SIGNATURE] = json.dumps(dict(protocol=trust.PROTOCOL, signature=signature)).encode()
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, data in files.items():
            archive.writestr(trust.NAME + "/" + name, data)
    if len(result.getvalue()) > skills.LIMIT or len(files) > 160:
        raise ValueError(skills.INVALID)
    return result.getvalue()


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--key", type=Path, required=True)
    actions = cli.add_mutually_exclusive_group(required=True)
    actions.add_argument("--generate", action="store_true")
    actions.add_argument("--sign", type=Path)
    cli.add_argument("--output", type=Path, required=True)
    cli.add_argument("--official", action="store_true", help="Require the embedded MailAI publisher key")
    args = cli.parse_args()
    if args.official and args.generate:
        cli.error("--official requires --sign")
    if args.generate:
        key = Ed25519PrivateKey.generate()
        with os.fdopen(os.open(args.key, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as out:
            out.write(key.private_bytes_raw())
        data = key.public_key().public_bytes_raw().hex().encode() + b"\n"
    else:
        key = Ed25519PrivateKey.from_private_bytes(args.key.read_bytes())
        if args.official and key.public_key().public_bytes_raw().hex() != trust.BUILTIN_KEY:
            cli.error("Signing key does not match the MailAI publisher")
        data = signed_package(args.sign.read_bytes(), key)
        if args.official and skills.inspect_package(data).get("provenance") != "signed":
            cli.error("Could not verify the signed package")
    with args.output.open("xb") as out:
        out.write(data)


if __name__ == "__main__":
    main()
