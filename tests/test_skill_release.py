"""Release regressions: routing, selection, calendar days and date-filtered backups."""

import sqlite3
import sys
import tempfile
import zipfile
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import config, db, portable_backup, companion_growth
from app.account_context import use
from app.agent import evidence, instruction, skill_chat, skills, tasks, workiq
from app.llm import client
from app.web.routes.assistant import api_assistant_ask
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
    print("PASS skill scope, routing, calendar boundaries, no-op sync and migration privacy")


if __name__ == "__main__":
    main()
