"""Authenticate the weekly engine independently of its marketing version.

Only scripts and assets reach the renderer. The offline publisher's verification
key comes from the host, never from the uploaded archive or the mailbox database.
"""
import ast
import base64
import hashlib
import json
import re

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from ..paths import USER_DIR

NAME = "marketing-weekly-analysis"
PROTOCOL = "mailai-weekly-review-v1"
SIGNATURE = "mailai.signature.json"
PUBLISHER_PUBLIC_ED25519 = "y0DJM0JTkVlaOvtfRdN1ntQIhJcRoSo5FqbbyDqz98c="
BUILTIN_KEY = base64.b64decode(PUBLISHER_PUBLIC_ED25519).hex()
PUBLIC_KEY = USER_DIR / "weekly-publisher.pub"
UNSUPPORTED = "营销周报包不完整或接口不兼容。请检查原版 ZIP 和周报复核协议，已安装的技能保持不变。"
UNTRUSTED = "无法验证周报技能来源。请向发布者获取已签名的 MailAI 版 ZIP，直接选择原文件更新。当前技能未更改。"
# SHA-256 of the complete runtime tree of the audited 2.7 and 2.8 engines.
ENGINES = {
    "cd19787d42f0366894726a0c806101a6f141b9616bbb2781583cf564ea3989e6",
    "6a2d181b00989d42d8614ae64808c397d4a4ac69cf7cd121640c4c6581527101",
}
VERSION = rb'[0-9]{1,8}\.[0-9]{1,8}\.[0-9]{1,8}'


def tree_hash(files):
    entries = [[p, hashlib.sha256(data).hexdigest()] for p, data in sorted(files.items())]
    return hashlib.sha256(json.dumps(entries, separators=(",", ":")).encode()).hexdigest()


def signing_bytes(files):
    return (PROTOCOL + "\n" + NAME + "\n" + tree_hash(files)).encode("ascii")


def relative_files(files):
    prefix = NAME + "/" if NAME + "/scripts/weekly.py" in files else ""
    if not all(p.startswith(prefix) for p in files):
        raise ValueError(UNSUPPORTED)
    return {p.removeprefix(prefix): value for p, value in files.items()}


def runtime(files):
    return {key: value for key, value in files.items() if key.startswith(("scripts/", "assets/"))}


def engine_hash(files):
    engine = runtime(files)
    # Normalize only two strictly numeric literals. No source rewriting at execution.
    engine["scripts/weekly.py"] = re.sub(
        rb'(?m)^((?:ANALYSIS_)?VERSION = ")' + VERSION + rb'"$', rb'\g<1>0.0.0"', engine["scripts/weekly.py"])
    return tree_hash(engine)


def validate(files, metadata):
    script = files.get("scripts/weekly.py", b"")
    version = metadata.get("version", "")
    descriptor = files.get("skill.yaml", b"")
    if descriptor and (
        re.findall(rb'(?m)^version: "(' + VERSION + rb')"$', descriptor) != [version.encode()]
        or re.findall(rb"(?m)^name: ([a-z0-9-]+)$", descriptor) != [NAME.encode()]
    ):
        raise ValueError(UNSUPPORTED)
    if (metadata.get("name") != NAME or not re.fullmatch(VERSION.decode(), version)
            or re.findall(rb'(?m)^VERSION = "(' + VERSION + rb')"$', script) != [version.encode()]
            or len(script) > 2 * 1024**2
            or any("scripts/" + name + ".py" not in files for name in
                   ("mail_sync", "sources", "interaction", "review_queue", "management"))
            or not all(flag in script for flag in (b"--stage-review", b"--activity-review", b"--management-review"))
            or any(p not in ("SKILL.md", "skill.yaml", "配置周报邮箱.command", SIGNATURE)
                   and not p.startswith(("references/", "scripts/", "assets/")) for p in files)):
        raise ValueError(UNSUPPORTED)
    return version


def check_interface(files):
    """Check the host's positional calls without importing the publisher's code."""
    try:
        tree = ast.parse(files["scripts/weekly.py"].decode("utf-8-sig"))
        functions = {n.name: n.args for n in tree.body if isinstance(n, ast.FunctionDef)}
        for name, count in {"parse": 0, "period": 2, "report": 7, "render_snapshot": 3}.items():
            args = functions[name]
            positional = len(args.posonlyargs) + len(args.args)
            if (count < positional - len(args.defaults) or (count > positional and not args.vararg)
                    or None in args.kw_defaults):
                raise ValueError(UNSUPPORTED)
    except (SyntaxError, KeyError, UnicodeError, RecursionError) as exc:
        raise ValueError(UNSUPPORTED) from exc


def verify(files, metadata):
    version = validate(files, metadata)
    if SIGNATURE in files:
        signed = dict(files)
        signature = signed.pop(SIGNATURE)
        try:
            if len(signature) > 512:
                raise ValueError
            record = json.loads(signature)
            if not isinstance(record, dict) or record.get("protocol") != PROTOCOL:
                raise ValueError
            payload = signing_bytes(signed)
            signature_bytes = bytes.fromhex(record["signature"])
            try:
                Ed25519PublicKey.from_public_bytes(bytes.fromhex(BUILTIN_KEY)).verify(signature_bytes, payload)
            except InvalidSignature:
                # Existing managed installations may also trust a private publisher.
                local = bytes.fromhex(PUBLIC_KEY.read_text("ascii").strip())
                Ed25519PublicKey.from_public_bytes(local).verify(signature_bytes, payload)
        except (OSError, ValueError, KeyError, TypeError, InvalidSignature) as exc:
            raise ValueError(UNTRUSTED) from exc
        source = "signed"
    elif engine_hash(files) in ENGINES:
        source = "verified_engine"
    else:
        raise ValueError(UNTRUSTED)
    check_interface(files)
    return dict(version=version, supports_review=True, protocol=PROTOCOL, provenance=source)
