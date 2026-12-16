"""Offline host protocol, compatibility and authorization checks. No business package required."""
import hashlib
import io
import json
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import db, config, system_settings
from app.account_context import use
from app.agent import skill_chat, skill_runs, skills, weekly_adapter, weekly_review as review
from app.llm import client


def answer(text):
    return dict(choices=[dict(message=dict(content=text))])


class ReviewTests(unittest.TestCase):
    def setUp(self):
        self.reviewer = review.Reviewer(lambda: dict(extra_params={}), time.monotonic() + 90)
        self.packet = dict(tasks=[dict(id="1", details="客户来访")])

    def test_json_optional_multipart_reasoning_and_fences(self):
        response = answer([dict(type="reasoning", text="ignore"),
                           dict(type="text", text='<think>hidden</think>\n```json\n{"results":[{"id":1}]}\n```')])
        with patch.object(client, "chat_completion", side_effect=[RuntimeError("HTTP 422"), response]) as call:
            self.assertEqual(self.reviewer.activity(self.packet), [{"id": "1"}])
            self.assertTrue(call.call_args_list[0].kwargs["response_format"])
            self.assertIsNone(call.call_args.kwargs["response_format"])
            self.assertNotIn("tools", call.call_args.kwargs)

    def test_provider_wire_formats(self):
        for provider, model in [("custom", "qwen3-test"), ("other", "compatible"),
                                ("deepseek", "deepseek-v4-flash"), ("kimi", "kimi-k2.6"),
                                ("kimi", "kimi-k3"), ("kimi_code", "kimi-for-coding"),
                                ("ollama", "local-model")]:
            def params():
                return dict(provider=provider, model=model, api_key="fixture", base_url="http://127.0.0.1:9",
                            extra_params={"top_p": 0.8}, verify_ssl=True)

            response = io.BytesIO(json.dumps(answer('{"results":[{"id":1}]}')).encode())
            with self.subTest(provider=provider, model=model), patch.object(client.usage, "record"), \
                    patch.object(client.urllib.request, "urlopen", return_value=response) as send:
                runner = review.Reviewer(params, time.monotonic()+30)
                self.assertEqual(runner.activity(self.packet), [{"id":"1"}])
                req = send.call_args.args[0]
                body = json.loads(req.data)
                self.assertEqual(req.full_url, "http://127.0.0.1:9/v1/chat/completions")
                self.assertEqual(body["model"], model)
                self.assertNotIn("tools", body)
                self.assertNotIn("api_key", body)
                self.assertEqual(body["top_p"], 0.8)
                if provider.startswith("kimi"):
                    self.assertNotIn("temperature", body)
                if provider == "custom":
                    self.assertFalse(body["chat_template_kwargs"]["enable_thinking"])
                if provider == "deepseek":
                    self.assertEqual(body["thinking"]["type"], "disabled")

    def test_stream_and_missing_ids(self):
        with patch.object(client, "chat_completion", return_value=None), patch.object(
            client, "chat_completion_stream", return_value=iter(['{"results":[', '{"id":"1"}]}'])
        ) as stream:
            self.assertEqual(self.reviewer.activity(self.packet)[0]["id"], "1")
            self.assertTrue(stream.call_args.kwargs["require_completion"])
        with patch.object(client, "chat_completion_stream", return_value=['{"results":[{"id":9}]}']):
            with self.assertRaisesRegex(ValueError, review.INVALID):
                self.reviewer.activity(self.packet)

    def test_small_context_and_index(self):
        def reply(messages, **params):
            data = json.loads(messages[1]["content"])
            if "tasks" in data:
                if len(data["tasks"]) > 1:
                    raise RuntimeError("HTTP 413")
                return answer(json.dumps(dict(results=[dict(id=data["tasks"][0]["id"])])))
            if "rows" in data:
                self.assertLessEqual(len(data["rows"]), 40)
                return answer(json.dumps(dict(ids=[data["rows"][0][0]])))
            self.assertEqual([r["id"] for r in data["records"]], ["1", "41"])
            return answer('{"items":[],"insufficient":true}')

        with patch.object(client, "chat_completion", side_effect=reply):
            self.assertEqual(len(self.reviewer.activity(dict(tasks=[{"id":"1"}, {"id":"2"}]))), 2)
            ids = [str(i) for i in range(1, 44)]
            request = dict(kind="management", packet=dict(records=[dict(id=i) for i in ids]),
                           index=dict(columns=["id"], rows=[[i] for i in ids]))
            self.assertEqual(self.reviewer.review(request)["items"], [])

    def test_quota_timeout_and_cancel(self):
        for error, detail, count in (("HTTP 429", review.LIMITED, 1), ("HTTP 401", review.CHANGED, 1),
                                     ("timeout", review.UNAVAILABLE, 2)):
            with patch.object(client, "chat_completion", side_effect=RuntimeError(error)) as call:
                with self.assertRaisesRegex(ValueError, detail):
                    self.reviewer.activity(self.packet)
                self.assertEqual(call.call_count, count)
        with patch.object(client, "chat_completion", return_value=answer("invalid")) as call:
            with patch.object(self.reviewer, "guard", side_effect=[dict(extra_params={}), InterruptedError]):
                with self.assertRaises(InterruptedError):
                    self.reviewer.activity(self.packet)
                self.assertEqual(call.call_count, 1)

    def test_tiered_history_only_for_requested_rows(self):
        history = [dict(excerpt="前期记录", contact="private", ref="private"),
                   dict(excerpt="前期进展", contact="private", ref="private")]
        tasks = [dict(id="8", details="本周进展", tier="深核", history=history[:1], history_count=2),
                 dict(id="3", details="已收到", tier="快核", history_count=1, alias_check={})]
        request = dict(kind="activity", packet=dict(tasks=tasks),
                       history={"8": history, "3": [dict(excerpt="无需展开")]})
        replies = [answer('{"results":[{"id":"3","quote":"已收到"},{"id":8,"need_history":true}]}'),
                   answer('{"results":[{"id":"8","prior":2,"quote":"本周进展"}]}')]
        with patch.object(client, "chat_completion", side_effect=replies) as call:
            rows = self.reviewer.review(request)["results"]
        self.assertEqual([r["id"] for r in rows], ["8", "3"])
        self.assertEqual(rows[0]["prior"], 2)
        first, second = [c.args[0][-1]["content"] for c in call.call_args_list]
        self.assertNotIn("前期进展", first)
        self.assertNotIn("无需展开", first + second)
        self.assertNotIn("private", first + second)
        self.assertNotIn("history_count", second)
        self.assertEqual([t["id"] for t in json.loads(second)["tasks"]], ["8"])
        self.assertIn("前期进展", second)
        for invalid in ('{"results":[{"id":1,"need_history":true}]}', '{"results":[{"id":1,"prior":1}]}'):
            with patch.object(client, "chat_completion", return_value=answer(invalid)):
                with self.assertRaisesRegex(ValueError, review.INVALID):
                    self.reviewer.activity(self.packet)

    def test_deferred_history_belongs_to_current_batch(self):
        batch = "acbd" * 4
        name = f"history-{batch}.json"
        packet = dict(revision="b" * 12, batch=batch, history_file=name,
                      tasks=[dict(id="5", history_count=2, history=[{"excerpt":"a"}])])
        doc = dict(revision=packet["revision"], batch=batch, tasks={"5":[{"excerpt":"a"}, {"excerpt":"b"}]})
        folder = Path("snapshot")

        def read(path):
            self.assertEqual(path, folder / name)
            return doc

        self.assertEqual(weekly_adapter._deferred_history(packet.copy(), folder, read), doc["tasks"])
        for other in (dict(history_file="../" + name), dict(revision="c" * 12), dict(history_file=None)):
            with self.assertRaises(ValueError):
                weekly_adapter._deferred_history(dict(packet, **other), folder, read)
        for other in (dict(batch="c" * 16), dict(tasks={"5":[]}), dict(tasks={"5":[{}, {}]}),
                      dict(tasks={"6":doc["tasks"]["5"]})):
            with self.assertRaises(ValueError):
                weekly_adapter._deferred_history(packet.copy(), folder, lambda path: dict(doc, **other))

    def test_existing_installation_opt_in_and_revocation(self):
        digest = hashlib.sha256(b"offline-test").hexdigest()
        with tempfile.TemporaryDirectory() as tmp, use(dict(ACCOUNT_ID="test", DB_PATH=tmp+"/test.db")), \
                patch.dict(skills.WEEKLY_RELEASES, {digest:"2.7.0"}), \
                patch.object(system_settings, "_current_model_verified", return_value=True):
            db.init_db()
            name = skills.WEEKLY
            skills.install(b"offline-test", digest, "")
            with db.conn() as c:
                c.execute("UPDATE agent_skills SET manifest=json_remove(manifest,'$.supports_review')")
            old = skills.listing()[0]
            self.assertTrue(old["supports_review"])
            self.assertNotIn("review_target", old)
            request = dict(name=name, digest=digest, week="2026-11-30", mode="both",
                           ai_review=True, verify=False, files={})
            with self.assertRaises(ValueError):
                skill_runs.submit(request)
            with patch.object(system_settings, "_current_model_verified", return_value=False):
                with self.assertRaisesRegex(ValueError, review.CHANGED):
                    skills.manage(name, digest, "allow_review")
            with self.assertRaisesRegex(ValueError, review.CHANGED):
                skills.manage(name, digest, "allow_review", "stale")
            skills.manage(name, digest, "allow_review", review.target())
            skill = skills.listing()[0]
            with patch.object(skill_runs, "submit", return_value={"id":"x"}) as run:
                for q, expected in (("生成上周营销周报", True), ("本地生成上周营销周报", False),
                                    ("生成上周营销周报只要Excel", False)):
                    skill_chat._native(skill, q, "2026-11-30", {}, "")
                    self.assertEqual(bool(run.call_args.args[0].get("ai_review")), expected)
            with self.assertRaises(ValueError):
                skill_runs.submit(dict(request, mode="excel"))
            with self.assertRaises(ValueError):
                skill_runs.submit(request, schedule_token="test")
            with db.conn() as c:
                c.execute("INSERT INTO skill_runs VALUES('id',?,?, '', 'running',?, '{}')",
                          (name, digest, json.dumps({"ai_review": True})))
            target = skill["review_target"]
            self.assertEqual(skill_runs._review_params("id", target)["model"], config.LLM_MODEL)
            with patch.object(config, "LLM_MODEL", "different-model"):
                with self.assertRaisesRegex(ValueError, review.CHANGED):
                    skill_runs._review_params("id", target)
            skills.manage(name, digest, "revoke_review")
            self.assertEqual(skill_runs.get("id")["state"], "canceled")
            with self.assertRaises(InterruptedError):
                skill_runs._review_params("id", target)


if __name__ == "__main__":
    unittest.main()
