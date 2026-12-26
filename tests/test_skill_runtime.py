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

    def test_repository_preview_update_and_rollback(self):
        from app.agent import github_skills as gh
        url = "https://github.com/sample/team/tree/main/skills"
        for invalid in ("https://github.com.evil/x/y", "http://github.com/x/y",
                        "https://github.com/x/y/tree/main/../secret", "https://localhost/x/y"):
            with self.assertRaises(ValueError):
                gh.source(invalid)
        self.assertEqual(gh.source(url + "/a/")[1], "skills/a")
        self.assertEqual(gh.source(url.replace("tree", "blob") + "/a/SKILL.md")[1], "skills/a")
        files = {"team-main/skills/a/SKILL.md": skills.unpack(fixture())["SKILL.md"],
                 "team-main/skills/b/SKILL.md": b"not selected", "team-main/README.md": b"ignored"}
        with patch.object(gh, "archive_for", side_effect=lambda path, **kw: pack(files)):
            data = api.GitHubImport(url=url, auto=True)
            self.assertEqual(api.github(data)["choices"], ["skills/a", "skills/b"])
            data.directory = "skills/a"
            first = api.github(data)
            files["team-main/skills/a/outside.py"] = b"raise AssertionError"
            with self.assertRaises(api.HTTPException):
                api.github(data)
            data.instructions_only = True
            reduced = api.github(data)
            self.assertTrue(reduced["github"]["instructions_only"])
            self.assertNotIn("scripts", reduced)
            data.instructions_only = False
            del files["team-main/skills/a/outside.py"]
            data.digest = first["digest"]
            api.github(data)
            self.assertEqual(skills.listing()[0]["github"], first["github"])
            files["team-main/README.md"] = b"unrelated change"
            self.assertEqual(gh.extract(pack(files), choice="skills/a")[1],
                             gh.extract(pack(dict(reversed(list(files.items())))), choice="skills/a")[1])
            data.previous, data.digest = data.digest, ""
            self.assertEqual(api.github(data)["digest"], data.previous)
            files["team-main/skills/a/SKILL.md"] += b" new"
            data.digest = api.github(data)["digest"]
            files["team-main/skills/a/SKILL.md"] += b" changed after preview"
            with self.assertRaises(api.HTTPException):
                api.github(data)
            self.assertEqual(skills.listing()[0]["digest"], data.previous)
            data.digest = ""
            data.digest = api.github(data)["digest"]
            api.github(data)
            skills.restore("sample", data.digest, data.previous)
            self.assertEqual(skills.listing()[0]["github"], first["github"])
        with self.assertRaises(ValueError):
            gh.extract(pack({"root/../SKILL.md": "invalid"}))

    def test_local_repository_zip(self):
        import asyncio

        doc = skills.unpack(fixture())["SKILL.md"]
        raw = pack({"repo-main/a/SKILL.md": doc, "repo-main/b/SKILL.md": doc.replace(b"sample", b"other")})

        class Upload:
            async def stream(self):
                yield raw

        self.assertEqual(asyncio.run(api.upload(Upload()))["choices"], ["a", "b"])
        preview = asyncio.run(api.upload(Upload(), directory="b"))
        self.assertEqual(preview["name"], "other")
        asyncio.run(api.upload(Upload(), directory="b", digest=preview["digest"]))
        self.assertEqual([s["name"] for s in skills.listing()], ["other"])

        # A repository with one nested skill and unrelated files also works.
        raw = pack({"repo/README.md": "ignored", "repo/sub/SKILL.md":
                    doc.replace(b"sample", b"other") + b" updated"})
        self.assertEqual(asyncio.run(api.upload(Upload()))["choices"], ["sub"])
        newer = asyncio.run(api.upload(Upload(), directory="sub"))
        asyncio.run(api.upload(Upload(), directory="sub", digest=newer["digest"], previous=preview["digest"]))
        self.assertEqual(skills.listing()[0]["digest"], newer["digest"])

        raw = pack({"repo/SKILL.md": doc, "repo/examples/demo.py": "print(1)"})
        self.assertEqual(asyncio.run(api.upload(Upload()))["choices"], [""])
        with self.assertRaises(api.HTTPException):
            asyncio.run(api.upload(Upload(), directory=""))
        reduced = asyncio.run(api.upload(Upload(), directory="", instructions_only=True))
        self.assertNotIn("scripts", reduced)
        asyncio.run(api.upload(Upload(), directory="", instructions_only=True, digest=reduced["digest"]))

    def test_script_packages_and_powershell(self):
        files = skills.unpack(fixture())
        files.update({"scripts/requirements.txt": b"missing-mailai-test>=1",
                      "scripts/package.json": b'{"dependencies":{"some-lib":"1"}}',
                      "scripts/extra.ps1": b"exit 0"})
        item = skills.inspect_package(pack(files))
        hints = skill_runtime.report(item)["uncertain"]
        self.assertIn("PyPI: missing-mailai-test", hints)
        self.assertIn("npm: some-lib", hints)
        with patch.object(skill_runtime.shutil, "which", return_value="/bin/pwsh"):
            self.assertEqual(script_runner._command_for(Path("a.ps1"), ["hello"]),
                             ["/bin/pwsh", "-NoProfile", "-NonInteractive", "-File", "a.ps1", "hello"])

    def test_instruction_schedule(self):
        from datetime import datetime
        from app.agent import recurring, reports, tasks
        files = skills.unpack(fixture())
        del files["mailai.runtime.json"]
        item = install(pack(files))
        plan = dict(day=-1, time="17:30", mode="ai", confirmed=True)
        spec = dict(skill="weekly", keyword="合同", start="2020-01-01", recipe=item["name"],
                    recipe_digest=item["digest"], schedule=plan)
        with patch.object(recurring, "_model", return_value="verified"), patch(
                "app.task_notifications.deliver"), patch.object(reports.client, "chat_json") as model, patch.object(
                script_runner, "run_script") as runner:
            for invalid in [dict(keyword=""), dict(schedule=None), dict(schedule=dict(plan, mode="local"))]:
                with self.assertRaises(ValueError):
                    tasks.create(dict(spec, **invalid))
            task = tasks.create(spec)
            when = datetime.fromisoformat(task["plan"]["slot"])
            with db.conn() as c:
                c.execute("INSERT INTO emails(uid,subject,date,status,body_text) VALUES(1,'合同',?,'inbox','进展')",
                          (str(when.date()),))
            model.return_value = {"points": [{"text": "进展", "sources": [1]}]}
            recurring.run_one(task["id"], when)
            self.assertTrue(tasks.get(task["id"])["plan"]["conversation_id"])
            self.assertIn("Read records", model.call_args.args[1])
            runner.assert_not_called()
            files["SKILL.md"] += b" changed"
            install(pack(files), item["digest"])
            self.assertEqual(tasks.get(task["id"])["state"], "paused")

    def test_builtin_publisher_without_user_setup(self):
        key = Ed25519PrivateKey.generate()
        public = Path(self.tmp.name) / "absent.pub"
        with patch.object(trust, "PUBLIC_KEY", public), patch.object(
                trust, "BUILTIN_KEY", key.public_key().public_bytes_raw().hex()):
            signed = signed_package(pack(weekly()), key)
            first = install(signed)
            self.assertEqual(first["provenance"], "signed")
            files = trust.relative_files(skills.unpack(signed))
            files["scripts/weekly.py"] += b"\n# changed"
            for raw in (pack(files), signed_package(pack(weekly()), Ed25519PrivateKey.generate())):
                with self.assertRaisesRegex(ValueError, trust.UNTRUSTED):
                    install(raw, first["digest"])
            self.assertFalse(public.exists())
            self.assertEqual(skills.listing()[0]["digest"], first["digest"])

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
            unsigned = install(pack(newer), compatible["digest"])
            self.assertEqual(unsigned["provenance"], "unsigned")
            self.assertTrue(skills.listing()[0]["supports_review"])
            signed = signed_package(pack(newer), key)
            upgraded = install(signed, unsigned["digest"])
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
            self.assertEqual(skills.restore(skills.WEEKLY, upgraded["digest"], unsigned["digest"])["digest"],
                             unsigned["digest"])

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

    def test_restart_receipts_and_changed_script_inputs(self):
        from app import assistant_runs
        from app.web.routes import assistant
        from uuid import uuid4

        item = install(fixture(input="selected"))
        eid = db.upsert_email(dict(uid=52, subject="test", body_text="approved text", status="inbox"))
        def start():
            request = AssistantRequest(question="local fixture", run_id=uuid4().hex, skill_only=True,
                                       skill_ref=dict(name=item["name"], digest=item["digest"]), email_ids=[eid])
            reply = skill_chat.respond(request, streaming=True)
            artifact = reply["artifacts"][0]
            events = [json.loads(line) for line in skill_chat.stream(reply)]
            self.assertEqual(events[-1]["message_id"], artifact["message_id"])
            def status():
                rows = [r for r in assistant_runs.listing() if r["key"] == request.run_id]
                self.assertEqual(len(rows), 1)
                self.assertEqual(rows[0]["message_id"], artifact["message_id"])
                return rows[0]["state"]
            self.assertEqual(status(), "review")
            return artifact["id"], status, reply["conversation_id"]

        def restored(cid):
            return assistant.api_assistant_conversation(cid)["messages"][-1]["artifacts"][0]
        aid, state, cid = start()
        with patch.object(script_runner, "run_script", return_value={"ok": True, "log": "private logs"}) as run:
            script_runner.approve_and_run(aid)
            self.assertEqual(state(), "done")
            self.assertEqual(restored(cid)["approval_state"], "done")
            self.assertNotIn("private logs", str(restored(cid)))
            with self.assertRaises(ValueError):
                script_runner.approve_and_run(aid)
            run.assert_called_once()
        aid, state, cid = start()
        script_runner.deny_approval(aid)
        self.assertEqual(state(), "cancelled")
        self.assertEqual(restored(cid)["approval_state"], "denied")
        aid, state, cid = start()
        with db.conn() as c:
            c.execute("UPDATE emails SET body_text='replaced' WHERE id=?", (eid,))
        with patch.object(script_runner, "run_script", side_effect=AssertionError):
            with self.assertRaisesRegex(ValueError, "来源或范围"):
                script_runner.approve_and_run(aid)
        self.assertEqual(state(), "failed")
        self.assertEqual(restored(cid)["approval_state"], "failed")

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
