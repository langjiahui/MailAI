"""Release regressions: routing, selection, calendar days and date-filtered backups."""

import asyncio
import json
import sqlite3
import sys
import tempfile
import zipfile
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import assistant_search, config, db, mail_assistant, portable_backup, companion_growth
from app.account_context import use
from app.agent import evidence, instruction, skill_chat, skill_runs, skills, tasks, workiq
from app.llm import client
from app.web.routes.assistant import api_assistant_ask, api_assistant_ask_stream
from app.web.schemas import AssistantRequest


def check_routing(ids):
    raw = "---\nname: review-x\ntitle: 合同履约核对\ndescription: 合同复核\n---\n核对交付承诺".encode()
    item = skills.install(raw, skills.inspect_package(raw)["digest"], "")
    ref = dict(name=item["name"], digest=item["digest"])

    def question(text, **options):
        cid = db.create_assistant_conversation("范围")
        db.add_assistant_message(cid, "user", "列出两封邮件")
        db.add_assistant_message(cid, "assistant", "两封", sources=[{"id": i} for i in ids[:2]])
        return AssistantRequest(question=text, conversation_id=cid, **options)

    with (
        patch.object(client, "available", return_value=True),
        patch.object(client, "chat_json", return_value={"ids": [0]}) as select,
    ):
        for text in (
            "你是谁",
            "把界面改成深色模式",
            "帮我把合同履约核对这几个字翻译成英文",
            "第二封说了什么？",
            "只看第二封邮件，核对交付承诺",
        ):
            assert skill_chat._route(question(text)) is None, text
        for text in ("怎么停用合同履约核对", "这个合同履约核对技能有什么功能"):
            assert "开关" in skill_chat._route(question(text))[0]
        for text, options, expected in [
            ("用合同履约核对分析第二封邮件", {}, ids[1:2]),
            ("只看第二封", dict(skill_ref=ref), ids[1:2]),
            ("只看这封邮件", dict(skill_ref=ref, open_email_id=ids[0]), ids[:1]),
            ("核对这些邮件", dict(skill_ref=ref), ids[:2]),
        ]:
            calls = [dict(id="s", type="function", function=dict(name="search_emails", arguments="{}"))]
            turns = [
                {"choices": [{"message": {"tool_calls": calls}}]},
                {"choices": [{"message": {"content": "核对完成"}}]},
            ]
            with patch.object(client, "chat_completion", side_effect=turns):
                result = api_assistant_ask(question(text, **options))
                assert sorted(s["id"] for s in result["sources"]) == sorted(expected), result
        for text, extra in [("第九封", {}), ("第二封", {"email_ids": ids[:1]}), ("第十一封", {})]:
            assert not isinstance(skill_chat._route(question(text, skill_ref=ref, **extra)), instruction.Run)
        select.assert_not_called()
        assert isinstance(skill_chat._route(question("最近哪些邮件还需要跟进")), instruction.Run)
        select.assert_called_once()
        skills.manage(item["name"], item["digest"], "disable")
        assert skill_chat._route(question("把合同履约核对翻译成英语")) is None


def check_report_after_search():
    monday = date.today() - timedelta(days=date.today().weekday())
    for i in range(27):
        db.upsert_email(
            dict(
                uid=500 + i,
                subject="营销人员周报" if i < 25 else "项目周报",
                status="inbox",
                date=f"{monday}T12:00:00",
                from_addr="team@example.test",
            )
        )
    db.upsert_email(
        dict(uid=600, subject="营销人员周报", status="inbox", date=f"{monday - timedelta(days=1)}T23:00:00")
    )
    cid = db.create_assistant_conversation("周报检索")
    plan = dict(mailbox="inbox", after=str(monday), terms=["周报"], text="周报")
    with (
        patch.object(mail_assistant, "_ai_search_plan", return_value=plan),
        patch.object(client, "available", return_value=False),
    ):
        # Simulate an old search snapshot created before the routing fix.
        found = mail_assistant.ask("生成本周营销周报", search_mode=True)
        assert "仍有其他候选" in found["answer"] and len(found["sources"]) == 20
        result = mail_assistant.ask("本周多少封相关邮件", search_mode=True)
        assert result["search"]["total_matches"] == 27 and len(result["sources"]) == 20
        last = result["sources"][-1]
        run = assistant_search.create(cid, result["search"])
        assistant_search.finish(run["id"], db.add_assistant_message(cid, "assistant", result["answer"]))
        more, _ = assistant_search.more_results(run["id"], last["date"], last["id"])
        assert len(more) == 7
    run = assistant_search.create(cid, found["search"])
    assistant_search.finish(run["id"], db.add_assistant_message(cid, "assistant", found["answer"]))
    previous = dict(conversation_id=cid, search_mode=True, search_run_id=run["id"])
    request = AssistantRequest(question="生成本周营销周报", **previous)
    native = dict(
        name=skills.WEEKLY, digest=skills.WEEKLY_SHA, base="native", enabled=True, title="营销周报智能分析"
    )

    async def events():
        response = api_assistant_ask_stream(request)
        return [json.loads(line) async for line in response.body_iterator]

    with (
        patch.object(skills, "listing", return_value=[native]),
        patch.object(skill_runs, "submit", return_value={"id": "weekly-preview"}) as submit,
    ):
        for overrides in (
            dict(search_run_id=""),
            dict(search_action="retry"),
            dict(question="查找本周营销周报"),
            dict(question="只用这些邮件生成本周营销周报"),
        ):
            assert skill_chat._route(request.model_copy(update=overrides)) is None
        assert skill_chat._route(request.model_copy(update=dict(email_ids=[1])))[0] == skill_chat.SCOPE
        challenge = api_assistant_ask(AssistantRequest(question="本周应该不止 20 封的", **previous))
        assert "27 封" in challenge["answer"] and "25 封" in challenge["answer"]
        count = api_assistant_ask(AssistantRequest(question="本周有多少封营销周报？", **previous))
        assert "27 封" in count["answer"] and "25 封" in count["answer"]
        native["enabled"] = False
        assert skill_chat._route(request)[0] == skill_chat.STALE
        native["enabled"] = True
        submit.assert_not_called()
        output = asyncio.run(events())
        assert any(event.get("intent") == "mailbox" for event in output)
        assert any(event.get("artifact", {}).get("run_id") == "weekly-preview" for event in output)
        assert not any(event["type"] == "search" for event in output)
        submit.assert_called_once()
        assert submit.call_args.args[0]["week"] == str(monday)


def check_backup(root):
    def snapshot(filtered):
        bounds = dict(since="2026-12-07", until="2026-12-13") if filtered else {}
        meta = portable_backup.create(include_raw=False, **bounds)
        with zipfile.ZipFile(portable_backup.stored_path(meta["filename"])) as archive:
            path = root / f"copy-{filtered}.db"
            path.write_bytes(archive.read("mailai.db"))
        return path

    with db.conn() as c:
        c.execute("INSERT INTO skill_runs VALUES('run','skill','digest','2025','ready','{}','{}')")
        c.execute("INSERT INTO skill_files VALUES('run','xlsx','sheet.xlsx',?)", (b"out-of-range-file",))
    tables = [
        "skill_runs",
        "skill_files",
        "agent_tasks",
        "agent_skills",
        "assistant_conversations",
        "assistant_messages",
    ]
    narrow = snapshot(True)
    with closing(sqlite3.connect(narrow)) as c:
        assert c.execute("SELECT uid FROM emails").fetchall() == [(1,)]
        assert c.execute("PRAGMA quick_check").fetchone()[0] == "ok"
        for table in tables:
            assert c.execute(f"SELECT count(*) FROM {table}").fetchone()[0] == 0, table
        assert b"out-of-range-file" not in narrow.read_bytes()
        assert b"old-mail-excerpt" not in narrow.read_bytes()
    with closing(sqlite3.connect(snapshot(False))) as c:
        for table in tables:
            assert c.execute(f"SELECT count(*) FROM {table}").fetchone()[0] > 0, table


def main():
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        (root / "raw").mkdir()
        values = dict(
            DATA_DIR=temp,
            DB_PATH=str(root / "db"),
            RAW_DIR=str(root / "raw"),
            IMAP_USER="qa@example.test",
            IMAP_HOST="imap.example.test",
        )
        with (
            patch.multiple(config, **values),
            use(dict(ACCOUNT_ID="release-test")),
            patch.object(companion_growth, "safe_record"),
        ):
            db.init_db()
            ids = []
            # Convert local wall time to an offset instant independent of runner timezone.
            for uid, d in enumerate(
                [datetime(2026, 12, 7, 1), datetime(2026, 12, 14, 2), datetime(2025, 4, 18, 10)], 1
            ):
                ids.append(
                    db.upsert_email(
                        dict(
                            uid=uid,
                            date=d.astimezone(timezone.utc).isoformat(),
                            subject="设备交接",
                            status="inbox",
                            from_addr="a@example.test",
                            body_text="old-mail-excerpt" if uid == 3 else "收到",
                        )
                    )
                )
            db.init_db()
            start, end = "2026-12-07", "2026-12-13"
            rows = tasks.preview(dict(skill="project", keyword="设备", start=start, end=end))
            assert [r["email_id"] for r in rows["rows"]] == ids[:1]
            with db.conn() as c:
                assert [
                    r[0] for r in c.execute(f"SELECT id FROM emails WHERE {workiq.WHERE}", (start, end))
                ] == ids[:1]
            result = evidence.query(dict(after=start, before=end), None, group="date")
            assert result["groups"] == [dict(label=start, count=1)], result
            task = tasks.create(dict(skill="project", keyword="设备", start="2025-04-18", end="2025-04-18"))
            assert task["result"]["rows"][0]["excerpt"] == "old-mail-excerpt"
            with db.conn() as c:
                c.execute("UPDATE emails SET is_read=is_read")
            assert not tasks.get(task["id"])["dirty"]
            check_routing(ids)
            check_backup(root)
            check_report_after_search()
    print("PASS skill scope, routing, calendar boundaries, no-op sync and migration privacy")


if __name__ == "__main__":
    main()
