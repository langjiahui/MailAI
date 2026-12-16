"""Offline protocol, trust, permissions and recovery regressions with synthetic packages."""
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import db, assistant_harness
from app.account_context import use
from app.agent import instruction, script_runner, skill_chat, skill_runtime, skills, weekly_trust as trust
from app.web.routes import agent_skills as api
from app.web.schemas import AssistantRequest
from scripts.sign_weekly_skill import signed_package


def pack(files):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        for name, data in files.items():
            archive.writestr(zipfile.ZipInfo(name), data)
    return output.getvalue()


def fixture(version="1", code=b'print("local")', **options):
    return pack({"SKILL.md": f"---\nname: sample\nversion: {version}\ndescription: Test\n---\nRead records",
                 "scripts/main.py": code,
                 "mailai.runtime.json": json.dumps(dict({"protocol": 1, "model": "none",
                                                         "entrypoint": "scripts/main.py"}, **options))})


def install(raw, previous=""):
    return skills.install(raw, skills.inspect_package(raw)["digest"], previous)


def weekly():
    files = {"scripts/" + name + ".py": b"" for name in
             ("sources", "interaction", "mail_sync", "review_queue", "management")}
    files["SKILL.md"] = f"---\nname: {skills.WEEKLY}\nversion: 7.1.0\n---\nFixture".encode()
    files["skill.yaml"] = f'name: {skills.WEEKLY}\nversion: "7.1.0"\n'.encode()
    files["scripts/weekly.py"] = b'''VERSION = "7.1.0"
# --stage-review --activity-review --management-review
def period(args, chat): pass
def parse(): pass
def report(args, root, start, end, since, inputs, sync=None): pass
def render_snapshot(args, root, chat): pass
raise AssertionError("never execute during inspection")
'''
    return files


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        context = use(dict(ACCOUNT_ID="runtime", DB_PATH=self.tmp.name + "/db"))
        context.__enter__()
        self.addCleanup(context.__exit__, None, None, None)
        db.init_db()

    def test_compatible_release_and_signature(self):
        files = weekly()
        key = Ed25519PrivateKey.generate()
        public = Path(self.tmp.name) / "test.pub"
        public.write_text(key.public_key().public_bytes_raw().hex())
        with patch.object(trust, "PUBLIC_KEY", public), patch.object(trust, "ENGINES", {trust.engine_hash(files)}):
            old = install(pack(files))
            newer = {k: v.replace(b"7.1.0", b"8.0.0") for k, v in files.items()}
            newer["SKILL.md"] += b"\nNew documentation"
            compatible = install(pack(newer), old["digest"])
            self.assertEqual(compatible["provenance"], "verified_engine")
            self.assertTrue(skills.listing()[0]["supports_review"])
            newer["scripts/weekly.py"] += b"\n# new code"
            with self.assertRaisesRegex(ValueError, trust.UNTRUSTED):
                install(pack(newer), compatible["digest"])
            signed = signed_package(pack(newer), key)
            upgraded = install(signed, compatible["digest"])
            self.assertEqual(upgraded["provenance"], "signed")
            self.assertEqual(upgraded["version"], "8.0.0")
            invalid = dict(newer)
            invalid["scripts/weekly.py"] = invalid["scripts/weekly.py"].replace(b"parse()", b"parse(required)")
            with self.assertRaisesRegex(ValueError, trust.UNSUPPORTED):
                signed_package(pack(invalid), key)
            invalid[trust.SIGNATURE] = json.dumps(dict(
                protocol=trust.PROTOCOL, signature=key.sign(trust.signing_bytes(invalid)).hex())).encode()
            with self.assertRaisesRegex(ValueError, trust.UNSUPPORTED):
                install(pack(invalid), upgraded["digest"])
            with db.conn() as c:
                self.assertEqual(skills.recipe(c, dict(recipe=skills.WEEKLY, recipe_digest=upgraded["digest"],
                                                        schedule=dict(mode="native")))["version"], "8.0.0")
            for name in ("SKILL.md", "scripts/main.py", "assets/template.xlsx", trust.SIGNATURE):
                changed = skills.unpack(signed)
                changed[skills.WEEKLY + "/" + name] = b"invalid"
                with self.assertRaises(ValueError):
                    skills.inspect_package(pack(changed))
            public.write_text(Ed25519PrivateKey.generate().public_key().public_bytes_raw().hex())
            with self.assertRaises(ValueError):
                skills.inspect_package(signed)
            self.assertEqual(skills.restore(skills.WEEKLY, upgraded["digest"], compatible["digest"])["digest"],
                             compatible["digest"])

    def test_bad_contracts(self):
        for spec in (dict(protocol=True), dict(protocol=2), dict(model="auto"), dict(unknown=True),
                     dict(network=1), dict(entrypoint="../main.py"), dict(python_modules=["sample.submodule"]),
                     dict(outputs=["<script>"]), dict(input="all")):
            with self.subTest(spec=spec), self.assertRaises(ValueError):
                skills.inspect_package(fixture(**spec))
        with self.assertRaises(ValueError):
            skills.inspect_package(pack({"SKILL.md": "x", "mailai.runtime.json": '{"protocol":1,"protocol":1}'}))

    def test_other_platform_launcher_does_not_block_declared_entry(self):
        old = install(fixture())
        files = skills.unpack(fixture("2"))
        files["scripts/other.cmd"] = b"echo example"
        updated = install(pack(files), old["digest"])
        self.assertEqual(skill_runtime.report(updated)["missing"], [])
        with self.assertRaisesRegex(ValueError, skill_runtime.MISSING):
            skill_runtime.check_script(updated, "scripts/other.cmd")

    def test_rollback_is_atomic_and_account_bound(self):
        old = install(fixture())
        name, digest = old["name"], old["digest"]
        aid = script_runner.create_approval(name, digest, "scripts/main.py")
        skills.manage(name, digest, "disable")
        with self.assertRaisesRegex(ValueError, skill_runtime.MISSING):
            install(fixture("2", python_modules=["missing_runtime_fixture"]), digest)
        self.assertEqual(skills.previous_versions(), {})
        updated = install(fixture("2", network=True, model="optional"), digest)
        self.assertFalse(updated["enabled"])
        with self.assertRaises(ValueError):
            script_runner.get_approval(aid)
        self.assertEqual(api.catalog()[0]["previous"]["digest"], digest)
        with use(dict(ACCOUNT_ID="other", DB_PATH=self.tmp.name + "/other")):
            db.init_db()
            self.assertFalse(skills.previous_versions())
            with self.assertRaises(ValueError):
                skills.restore(name, updated["digest"], digest)
        with self.assertRaises(ValueError):
            skills.restore(name, digest, digest)
        restored = skills.restore(name, updated["digest"], digest)
        self.assertFalse(restored["enabled"] or restored["allow_scripts"] or restored["allow_network"])
        self.assertEqual(skills.previous_versions()[name]["digest"], updated["digest"])
        skills.manage(name, digest, "remove")
        self.assertFalse(skills.previous_versions())

    def test_local_approval_and_no_model(self):
        script = b"""import os,json
from pathlib import Path
assert not os.getenv("LLM_API_KEY") and not os.getenv("IMAP_PASSWORD")
root = Path(os.environ["MAILAI_INPUT_DIR"])
assert not (root/"emails.json").exists()
print(json.loads((root/"payload.json").read_text())["question"])
"""
        item = install(fixture(code=script))
        request = AssistantRequest(question="run fixture", skill_only=True,
                                   skill_ref=dict(name=item["name"], digest=item["digest"]))
        with patch.object(instruction.client, "chat_json", side_effect=AssertionError):
            self.assertEqual(instruction.choose("question", [item]), [])
            card = skill_chat.respond(request)["artifacts"][0]
            self.assertTrue(card["local"])
            self.assertEqual(card["email_count"], 0)
            result = script_runner.approve_and_run(card["id"])
            self.assertTrue(result["ok"], result["log"])
            self.assertIn("run fixture", result["log"])
        with self.assertRaises(ValueError):
            script_runner.approve_and_run(card["id"])

    def test_script_followup_respects_exclusions(self):
        item = install(fixture(model="optional", input="selected"))
        cid = db.create_assistant_conversation("follow-up")
        db.set_assistant_mail_context(cid, dict(email_id=42, excluded=[0]))
        ref = dict(name=item["name"], digest=item["digest"])
        req = AssistantRequest(question="不用 AI，分析邮件", conversation_id=cid, email_ids=[42],
                               skill_ref=ref, include_mail_attachments=True)
        with patch.object(instruction.client, "available", return_value=True):
            card = skill_chat.respond(req)["artifacts"][0]
        self.assertTrue(card["local"])
        self.assertFalse(script_runner.get_approval(card["id"])["include_attachments"])
        session = assistant_harness._HarnessSession("follow-up", [42], {42: [0]})
        run = instruction.Run(req, [item])
        run.execute(session, instruction.SCRIPT, dict(script=next(iter(run.scripts)), email_ids=[42]))
        self.assertFalse(script_runner.get_approval(session.artifacts[0]["id"])["include_attachments"])

    def test_optional_model_and_network(self):
        item = install(fixture(model="optional", network=True, input="selected"))
        ref = dict(name=item["name"], digest=item["digest"])
        req = AssistantRequest(question="分析邮件", skill_ref=ref, include_mail_attachments=False)
        with patch.object(instruction.client, "available", return_value=True), \
                patch.object(assistant_harness, "tools_unavailable", return_value=True):
            self.assertEqual(skill_runtime.report(item)["model_state"], "unsupported")
            self.assertIn("30", skill_chat.respond(req)["answer"])
            req.email_ids = [1]
            self.assertEqual(skill_chat.respond(req)["answer"], skill_runtime.NETWORK)
            skills.manage(item["name"], item["digest"], "allow_network")
            card = skill_chat.respond(req)["artifacts"][0]
            self.assertFalse(script_runner.get_approval(card["id"])["include_attachments"])
            skills.manage(item["name"], item["digest"], "revoke_network")
            with self.assertRaises(ValueError):
                script_runner.approve_and_run(card["id"])

    def test_linux_python_library_path_is_trusted(self):
        python_home = Path(self.tmp.name) / "python"
        (python_home / "lib").mkdir(parents=True)
        with patch.object(script_runner.sys, "platform", "linux"), \
                patch.object(script_runner.sys, "base_prefix", str(python_home)), \
                patch.dict(os.environ, {"LD_LIBRARY_PATH": "/untrusted"}):
            job = Path(self.tmp.name) / "job"
            job.mkdir()
            env = script_runner._build_env(job, Path(self.tmp.name) / "skill",
                                           Path(self.tmp.name) / "input", Path(self.tmp.name) / "output")
        self.assertEqual(env["LD_LIBRARY_PATH"], str(python_home / "lib"))

    @unittest.skipUnless(sys.platform == "darwin", "macOS file access profile")
    def test_macos_script_outside_job(self):
        outside = Path(self.tmp.name) / "not-an-input"
        outside.write_text("fixture")
        code = f"""from pathlib import Path
try:
    Path({str(outside)!r}).read_text()
except PermissionError:
    print("restricted")
else:
    raise AssertionError
"""
        item = install(fixture(code=code.encode()))
        aid = script_runner.create_approval(item["name"], item["digest"], "scripts/main.py")
        result = script_runner.approve_and_run(aid)
        self.assertTrue(result["ok"], result["log"])
        self.assertIn("restricted", result["log"])


if __name__ == "__main__":
    unittest.main()
