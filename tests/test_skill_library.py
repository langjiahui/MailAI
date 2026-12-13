"""Exercise chat and account isolation with synthetic mail, offline IMAP and no external package."""

import hashlib
import io
import json
import sys
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import db, companion_growth
from app.account_context import use
from app.agent import skills, skill_chat, skill_runs, reports, tasks, workiq
from app.web.schemas import AssistantRequest


def reject(fn, *args):
    try:
        fn(*args)
    except ValueError:
        return
    raise AssertionError(f"Unexpected success: {fn.__name__}")


def pack(files):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as archive:
        for name, raw in files.items():
            archive.writestr(name, raw)
    return b.getvalue()


def chat(q, conversation=None, **kw):
    return skill_chat.respond(AssistantRequest(question=q, conversation_id=conversation, **kw))


def check_catalog(tmp):
    from app.web.routes.agent_skills import recommendations, install_recommendation, CatalogInstall
    from fastapi import HTTPException

    row = dict(
        id=9,
        priority="中",
        subject="会议纪要",
        body="请张三确认报价。由小王负责联系客户。请勿回复。\n> 请李四参加。",
    )
    results = workiq.candidates(row, True)
    assert len(results) == 2 and "张三" in results[0][1]["text"] and "小王" in results[1][1]["text"]
    with use(dict(ACCOUNT_ID="catalog", DB_PATH=tmp + "/catalog.db", IMAP_USER="demo@example.test")):
        db.init_db()
        catalog = recommendations()
        assert len(catalog) == 3 and not skills.listing()
        for item in catalog:
            name = item["name"]
            raw = workiq.package(name, item["digest"])
            assert skills.inspect_package(raw) == item
            assert item["source"].startswith(f"{workiq.REPO}/blob/{workiq.REVISION}/")
            reject(skills.inspect_package, raw + b"\nextra")
            reject(workiq.package, name, "0" * 64)
            install_recommendation(name, CatalogInstall(digest=item["digest"]))
        assert len(skills.listing()) == 3 and not tasks.listing()
        reject(workiq.package, "../LICENSE", catalog[0]["digest"])
        for uid, body in enumerate(("请张三于周五前提交报价。", "请尽快确认交期。", "请李四负责付款。"), 1):
            db.upsert_email(
                dict(
                    uid=uid,
                    subject="项目",
                    from_addr="team@example.test",
                    # The query below refers to the runner's local calendar day.
                    date=datetime(2026, 12, 2, uid).astimezone(timezone.utc).isoformat(),
                    status="inbox",
                    is_read=int(uid == 2),
                    body_text=body,
                    verdict="suspicious" if uid == 3 else "clean",
                )
            )
        with patch.object(reports.client, "chat_json") as llm:
            stats = chat("统计2026-12-02的收信量和未读比例")
            assert (
                "共收到 3 封" in stats["answer"]
                and "team@example.test" in stats["artifacts"][0]["points"][0]["text"]
            )
            assert "收件箱统计" in chat("那昨天呢", stats["conversation_id"])["answer"]
            assert chat("2026-12-02哪些邮件要优先处理")["artifacts"][0]["points"][0]["ids"] == [2]
            actions = chat("提取2026-12-02邮件里的行动项")["artifacts"][0]["points"]
            assert (
                len(actions) == 2
                and "待确认" in actions[0]["text"]
                and "张三" in actions[1]["text"]
                and "周五前" in actions[1]["text"]
            )
            assert chat("查找邮件行动项") is None
            assert chat("不要提取本周邮件里的行动项") is None
            assert chat("最近7天谁给我发的邮件最多", email_ids=[1]) is None
            assert "时间范围" in chat("统计最近999天的收信量")["answer"]
            for entry in catalog:
                for question in entry["examples"]:
                    assert chat(question, skill_only=True)["artifacts"][0]["name"] == entry["name"]
            assert not llm.called and not tasks.listing()
        first = catalog[0]
        skills.manage(first["name"], first["digest"], "disable")
        try:
            install_recommendation(first["name"], CatalogInstall(digest=first["digest"]))
        except HTTPException as e:
            assert e.status_code == 409
        else:
            raise AssertionError("Must not overwrite a disabled installation")
        assert chat(first["examples"][0]) is None
        assert "停用" in chat("今天", skill_ref=dict(name=first["name"], digest=first["digest"]))["answer"]
        skills.manage(first["name"], first["digest"], "remove")
        assert len(skills.listing()) == 2
    assert not skills.listing()


def check_weekly_update(tmp):
    # Synthetic pins exercise the update transaction without distributing or executing a skill.
    files = {f"{skills.WEEKLY}/SKILL.md": b"---\nname: marketing-weekly-analysis\n---\n",
             f"{skills.WEEKLY}/scripts/weekly.py": b"pass"}
    old, new = pack(files), pack({**files, "assets/version.txt": b"2"})
    a, b = (hashlib.sha256(raw).hexdigest() for raw in (old, new))
    for raw in (old, new, pack({k.split("/", 1)[1]: v for k, v in files.items()})):
        try:
            skills.inspect_package(raw)
        except ValueError as e:
            assert str(e) == skills.WEEKLY_UNSUPPORTED
        else:
            raise AssertionError("Unreviewed weekly package accepted")
    with use(dict(ACCOUNT_ID="upgrade", DB_PATH=tmp + "/upgrade.db")), patch.dict(
        skills.WEEKLY_RELEASES, {a: "1.0.0", b: "2.0.0"}
    ):
        db.init_db()
        skills.install(old, a, "")
        task = tasks.create(dict(skill="weekly", keyword="", start="2020-01-01",
                                 recipe=skills.WEEKLY, recipe_digest=a,
                                 schedule=dict(day=4, time="17:00", mode="native", confirmed=True)))
        with db.conn() as c:
            c.execute("INSERT INTO skill_runs VALUES('past',?,?,?, 'ready','{}','{}')",
                      (skills.WEEKLY, a, tasks.now()))
            c.execute("INSERT INTO skill_files VALUES('past','xlsx','original.xlsx',?)", (b"original",))
        reject(skills.install, new, b, "")
        reject(skills.install, old, b, a)
        reject(skills.install, new + b"modified", b, a)
        assert tasks.get(task["id"])["plan"] and skills.listing()[0]["digest"] == a
        updated = skills.install(new, b, a)
        assert updated["enabled"] and updated["version"] == "2.0.0"
        assert len(skills.listing()) == 1 and not tasks.get(task["id"])["plan"]
        assert skill_runs.download("past", "xlsx") == ("original.xlsx", b"original")
        reject(skill_runs._execute, "past", Path(tmp))
        # A different approved package is still invalid for the recorded digest.
        with db.conn() as c:
            c.execute("UPDATE skill_runs SET digest=? WHERE id='past'", (b,))
            c.execute("UPDATE agent_skills SET package=?", (old,))
        reject(skill_runs._execute, "past", Path(tmp))
        assert not (Path(tmp) / "package.zip").exists()


def main():
    doc = "---\nname: review\ntitle: 项目复盘\nkeyword: 交期\nbase: project\n---\n仅列未确认的交期".encode()
    raw = pack({"project/SKILL.md": doc})
    digest = skills.inspect_package(raw)["digest"]
    for bad in (
        b"PK00",
        b"[]",
        pack({"../SKILL.md": doc}),
        pack({"SKILL.md": doc, "scripts/run.py": b"pass"}),
        doc.replace(b"review", skills.WEEKLY.encode()),
        b'{"name":"x","base":"native"}',
        b'{"name":"x","instructions":"x","run":"program"}',
        b"x" * (skills.LIMIT + 1),
    ):
        reject(skills.inspect_package, bad)
    with (
        tempfile.TemporaryDirectory() as tmp,
        use(
            dict(
                ACCOUNT_ID="demo",
                IMAP_USER="me@example.test",
                INBOX_FOLDER="INBOX",
                DB_PATH=tmp + "/a.db",
                RAW_DIR=tmp,
            )
        ),
        patch.object(companion_growth, "safe_record"),
    ):
        db.init_db()
        check_weekly_update(tmp)
        check_catalog(tmp)
        p = Path(tmp)
        eml = p / "mail.eml"
        eml.write_bytes(b"Subject: Status\r\n\r\nHello")
        source = db.upsert_email(
            dict(
                uid=2,
                subject="交期安排",
                date="2026-12-02T12:00:00+08:00",
                body_text="下周交付",
                raw_path=str(eml),
                status="inbox",
                from_addr="a@example.test",
            )
        )
        with (
            patch.object(
                reports.client,
                "chat_json",
                return_value=dict(points=[dict(text="交期仍待确认", sources=[1])]),
            ) as model,
            patch.object(reports.client, "available", return_value=True),
        ):
            reject(skills.install, doc, digest, "")
            assert not skills.listing()
            assert "模板" not in chat("我有哪些技能？")["answer"]
            for question, kind in (
                ("帮我对比上周的供应商报价", "quotes"),
                ("请汇总本周收到的材料", "collection"),
                ("梳理本周项目进展", "project"),
                ("总结上周工作周报", "weekly"),
                ("整理本周的未读通知", "cleanup"),
            ):
                reply = chat(question, skill_only=True)
                assert reply["artifacts"][0]["builtin"] == kind
            assert not skills.listing() and not tasks.listing() and not model.called
            assert chat("帮我对比本周的供应商报价", email_ids=[source]) is None
            assert chat("搜索本周报价对比邮件") is None
            assert chat("不要汇总本周报价") is None
            assert chat("帮我整理本周未读通知并标为已读") is None
            assert chat("帮我对比上周报价并发送") is None
            assert chat("帮我比较上周的报价", search_mode=True) is None
            direct = chat("梳理主题包含「交期」的项目进展")
            assert direct["artifacts"][0]["waiting"]
            direct = chat("2026-11-30", direct["conversation_id"], skill_only=True)
            assert direct["artifacts"][0]["points"][0]["ids"] == [source]
            assert direct["artifacts"][0]["keyword"] == "交期"
            assert (
                chat("那本周呢", direct["conversation_id"], skill_only=True)["artifacts"][0]["builtin"]
                == "project"
            )
            skills.install(raw, digest, "")
            reject(skills.install, raw, digest, digest)
            assert chat("查找项目复盘相关邮件") is None
            assert chat("搜索上周的交期分析") is None
            assert chat("帮我汇总上周的交期", email_ids=[source]) is None
            inferred = chat("帮我梳理2026-11-30那周的交期", skill_only=True)
            assert inferred["artifacts"][0]["name"] == "review"
            assert inferred["artifacts"][0]["points"][0]["ids"] == [source]
            other = doc.replace(b"review", b"extended")
            other_digest = skills.inspect_package(other)["digest"]
            skills.install(other, other_digest, "")
            ambiguous = chat("汇总上周的交期")["artifacts"][0]
            assert ambiguous["kind"] == "skill_menu" and len(ambiguous["items"]) == 2
            assert ambiguous["question"] == "汇总上周的交期"
            skills.manage("extended", other_digest, "disable")
            assert chat("汇总上周的交期", skill_only=True)["artifacts"][0]["name"] == "review"
            newer = other + b"!"
            newer_digest = skills.inspect_package(newer)["digest"]
            assert not skills.install(newer, newer_digest, other_digest)["enabled"]
            assert not skills.listing()[0]["enabled"]
            skills.manage("extended", newer_digest, "remove")
            assert chat("我有哪些技能？")["artifacts"][0]["items"][0]["name"] == "review"
            assert "范围" in chat("运行技能 review", email_ids=[source])["answer"]
            conversation = chat("使用技能 项目复盘")["conversation_id"]
            assert chat("2026-11-30", None) is None
            local = chat("2026-11-30", conversation, skill_only=True)
            assert local["artifacts"][0]["points"][0]["ids"] == [source]
            ref = dict(name="review", digest=digest)
            chosen = chat("2026-11-30", skill_ref=ref, skill_only=True)
            assert chosen["artifacts"][0]["points"][0]["ids"] == [source]
            assert "范围" in chat("本周", email_ids=[source], skill_ref=ref)["answer"]
            assert not tasks.listing() and not model.called
            report = chat("用项目复盘分析2026-12-01的邮件")
            assert report["artifacts"][0]["points"][0]["text"] == "交期仍待确认"
            assert "未确认的交期" not in model.call_args.args[0] and "未确认的交期" in model.call_args.args[1]
            assert [json.loads(x)["type"] for x in skill_chat.stream(report)] == [
                "meta",
                "delta",
                "artifact",
                "done",
            ]
            follow = chat("只列出有风险的项目", report["conversation_id"])
            assert follow["artifacts"][0]["week"] == "2026-11-30"
            assert "只列出有风险的项目" in model.call_args.args[1]
            assert chat("用项目复盘分析本周和上周")["artifacts"][0]["waiting"]
            spec = dict(
                skill="project", keyword="交期", recipe="review", recipe_digest=digest, start="2026-11-30"
            )
            reject(tasks.create, dict(spec, skill="quotes"))
            task = tasks.create(spec)
            key = task["id"]
            reports.generate(key, task["revision"])
            skills.manage("review", digest, "disable")
            assert tasks.get(key)["state"] == "paused"
            reject(tasks.change, key, tasks.get(key)["revision"], "resume")
            assert "停用" in chat("使用技能 review")["answer"]
            assert chat("请梳理本周交期") is None
            assert "停用" in chat("本周", skill_ref=ref)["answer"]
            skills.manage("review", digest, "enable")
            assert tasks.get(key)["state"] == "paused"
            tasks.change(key, tasks.get(key)["revision"], "resume")
            changed = doc + b"!"
            new = skills.inspect_package(changed)["digest"]
            reject(skills.install, changed, new, "")
            skills.install(changed, new, digest)
            reject(tasks.change, key, tasks.get(key)["revision"], "resume")
            assert "更新" in chat("本周", skill_ref=ref)["answer"]
            assert model.call_count == 3
        db.observe_uid_validity("INBOX", 4)
        with patch("app.imap_client.MailClient") as mocked:
            mail = mocked.return_value.__enter__.return_value
            mail._uid_validity.return_value = 4
            client = mail.client
            client.search.return_value = [2]
            client.fetch.return_value = {
                2: {b"INTERNALDATE": datetime(2026, 12, 3, 1), b"RFC822.SIZE": eml.stat().st_size}
            }
            options = dict(week="2026-11-30", verify=True)
            assert skill_runs._snapshot(p, options)["scanned"] == 1
            client.select_folder.assert_called_once_with("INBOX", readonly=True)
            client.fetch.assert_called_once_with([2], ["INTERNALDATE", "RFC822.SIZE"])
            client.fetch.return_value[2][b"RFC822.SIZE"] += 1
            other = p / "other"
            other.mkdir()
            reject(skill_runs._snapshot, other, options)
            mail._uid_validity.return_value = 12
            reject(skill_runs._snapshot, p, options)
        with db.conn() as c:
            c.execute("INSERT INTO skill_runs VALUES ('run','review',?,'','running','{}','{}')", (new,))
            c.execute("INSERT INTO skill_files VALUES ('run','xlsx','demo.xlsx',?)", (b"x",))
            reject(
                skill_runs._inputs,
                dict(files=dict(bsms=dict(name="../x.xlsx", content="eA=="))),
                dict(uploads={}),
                c,
            )
        with use(dict(ACCOUNT_ID="other", DB_PATH=tmp + "/other.db", IMAP_USER="b@example.test")):
            db.init_db()
            assert not skills.listing() and not skill_runs.history("review") and not tasks.listing()
            reject(skill_runs.download, "run", "xlsx")
            assert chat("上周", conversation) is None
        reject(skill_runs.change, "run", "pin")
        with db.conn() as c:
            c.executemany("INSERT INTO skill_runs VALUES (?, 'archive',?,'','ready','{}','{}')",
                          [(str(n), new) for n in range(13)])
            c.execute("INSERT INTO skill_files VALUES ('0','xlsx','keep.xlsx',?)", (b"keep",))
        skill_runs.change("0", "pin")
        with db.conn() as c:
            skill_runs._prune(c, "archive")
        history = skill_runs.history("archive")
        assert len(history) == 11 and history[-1]["pinned"]
        assert skill_runs.download("0", "xlsx")[1] == b"keep"
        reject(skill_runs.get, "1")
        skill_runs.change("0", "unpin")
        assert not skill_runs.get("0")["pinned"]
        with db.conn() as c:
            skill_runs._prune(c, "archive")
        reject(skill_runs.download, "0", "xlsx")
        skill_runs.change("run", "cancel")
        assert skill_runs.get("run")["state"] == "canceled"
        skills.manage("review", new, "remove")
        reject(skill_runs.download, "run", "xlsx")
        assert not skills.listing()
        print(
            "PASS skills: preview, chat, citations, lifecycle, account scope, IMAP reconciliation and cleanup"
        )


if __name__ == "__main__":
    main()
