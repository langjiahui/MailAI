"""Synthetic submissions, revisions, restart, scope and late replies. Never send."""

import asyncio
import io
import json
import tempfile
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import assistant_harness, db, companion_growth, attachment_text
from app.agent import tasks, reports
from app.web.routes import assistant
from app.web.schemas import AssistantRequest
from openpyxl import load_workbook
from app.account_context import use
from helpers.collection_materials import verify_collection_materials
from helpers.collection_delivery import verify_collection_delivery


def rejected(fn, *args):
    try:
        fn(*args)
    except ValueError:
        return
    raise AssertionError("stale or incomplete snapshot accepted")


def verify_batches():
    # The only relevant attachment is outside the first 20.
    with db.conn() as c:
        c.executemany(
            """INSERT INTO emails(uid,subject,from_addr,date,status,attachments)
               VALUES(?, '超长清单',?,'2026-12-20','inbox',?)""",
            [(n, f"batch{n}@example.test", '[{"name":"late.xlsx"}]' if n == 500 else "[]")
             for n in range(500, 1105)],
        )
    spec = dict(skill="weekly", keyword="超长清单", start="2026-12-01")
    task = tasks.create(spec)
    key = task["id"]
    assert task["result"]["scanned"] == 300 and task["wake_at"]
    rejected(assistant.table_xlsx, dict(task_id=key, revision=task["revision"], labels={}))
    rejected(reports.generate, key, task["revision"])
    assert tasks.get(key)["result"]["scanned"] == 600
    # A concurrent inbox change invalidates the cursor, including after restart.
    with db.conn() as c:
        c.execute("UPDATE emails SET subject='范围外' WHERE uid=1104")
    db.init_db()
    task = tasks.refresh(key)
    assert task["result"]["scanned"] == 300 and task["result"]["total"] == 604
    task = tasks.refresh(key)
    assert task["result"]["partial"] and task["result"]["scanned"] == 600
    with patch.object(attachment_text, "extract_local", return_value=dict(text="最终金额")):
        task = tasks.refresh(key)
    result = task["result"]
    assert not result["partial"] and not result["pending"] and result["scanned"] == 604
    ids = [r["email_id"] for r in result["rows"]]
    assert len(set(ids)) == 604 and task["wake_at"] is None
    payload = dict(task_id=key, revision=task["revision"], headers=["联系人","状态","主题","内容","来源"],
                   labels={"received":"已收到"})
    sheet = load_workbook(io.BytesIO(assistant.api_assistant_export_table(payload).body)).active
    assert sheet.max_row == 605 and "最终金额" in sheet["D605"].value
    assert sheet["E605"].value == str(ids[-1])
    sizes = []

    def analyze(system, raw, **kwargs):
        data = json.loads(raw)
        if isinstance(data, list):
            sizes.append(len(data))
            if len(data) == 4:
                assert "最终金额" in data[-1]["excerpt"]
            return dict(points=[dict(text="结论", sources=[len(data)])])
        return dict(points=[dict(text="合并结论", sources=[len(data["findings"])])])

    async def chat():
        req = AssistantRequest(question="汇总邮件和附件", email_ids=ids,
                               task_ref=dict(id=key, revision=task["revision"]))
        response = assistant.api_assistant_ask_stream(req)
        return [json.loads(line) async for line in response.body_iterator]

    revision = task["revision"]
    with patch.object(reports.client, "available", return_value=True), patch.object(
        reports.client, "chat_json", side_effect=analyze
    ):
        rejected(reports.prepare, key, revision, ids[:-1])
        report = reports.generate(key, revision)["result"]["report"]
        assert report["used"] == 604 and report["batches"] == 31
        assert report["points"][0]["ids"] == [ids[-1]]
        assert sizes == [20] * 30 + [4]
        sizes.clear()
        events = asyncio.run(chat())
        assert sizes == [20] * 30 + [4]
        assert events[-1]["type"] == "done" and not events[-1]["auto_filter"]
        delta = next(e["content"] for e in events if e["type"] == "delta")
        assert "604 封" in delta and f"[email_id:{ids[-1]}]" in delta
        assert any("604/604" in e.get("message", "") for e in events)
        with patch.object(reports.client, "chat_json", return_value=dict(points=[dict(text="越界",sources=[3])])):
            rejected(reports._merge, "weekly", report["points"], None)
        def invalidate(*args, **kwargs):
            tasks.change(key, revision, "pause")
            return analyze(*args, **kwargs)
        with patch.object(reports.client, "chat_json", side_effect=invalidate) as model:
            rejected(reports.generate, key, revision)
            assert model.call_count == 1
        rejected(assistant.table_xlsx, payload)


def verify_outcome_versions(root):
    from app.agent import outcome_library as library, outcomes, skill_exports, skills
    with use(dict(ACCOUNT_ID="versions", DB_PATH=root + "/versions.db")):
        db.init_db()
        card = dict(kind="skill_report", title="月报", headers=["结论", "原信 ID"],
                    rows=[["第一版", "1"]], ids=[1], watch_id="watch-a")
        with db.conn() as c:
            c.execute("INSERT INTO emails(uid,subject,status) VALUES(1,'会议纪要','inbox')")
            for _ in range(32):
                outcomes.save(c, card, "保留这段对话")
            outcomes.save(c, dict(card, watch_id="watch-b"), "另一个任务")
            for k, week in enumerate(["2026-11-30", "2026-11-30", "2026-12-07"]):
                c.execute("INSERT INTO skill_runs VALUES(?,?,?,?,?,?,?)",
                          (str(k),skills.WEEKLY,skills.WEEKLY_SHA,"2026-12-12T10:00:00","ready",
                           json.dumps(dict(week=week)), "{}"))
        assert len(library.listing()["items"]) == 4
        weekly = library.listing(category="weekly")["items"]
        assert [r["total"] for r in weekly] == [1, 2]
        assert [r["run_id"] for r in library.listing(anchor=weekly[1]["key"])["items"]] == ["1","0"]
        group = library.listing(keyword="月报")["items"][1]
        assert group["total"] == 32
        first = library.listing(anchor=group["key"])
        assert first["more"] and len(first["items"]) == 30
        last = library.listing(anchor=group["key"], offset=30)
        assert not last["more"] and len(last["items"]) == 2
        old = last["items"][-1]
        library.change(old["mid"], "pin")
        assert library.listing(category="pinned")["items"][0]["mid"] == old["mid"]
        assert library.listing(keyword="月报")["items"][1]["mid"] == group["mid"]
        assert library.details(old["mid"])["sources"][0]["subject"] == "会议纪要"
        library.change(old["mid"], "unpin")
        assert not library.listing(category="pinned")["items"]
        library.change(old["mid"], "remove")
        assert not skill_exports.load(old["mid"]) and skill_exports.load(group["mid"])
        assert db.get_assistant_messages(old["cid"])[0]["content"] == "保留这段对话"
        assert library.listing(anchor=group["key"])["items"][0]["total"] == 31
        rejected(library.change, old["mid"], "pin")
        rejected(outcomes.preview, old["key"])
        from app.web.routes.agent_tasks import SaveTableOutcome, save_table_outcome
        headers = [f"列{i}" for i in range(12)]
        rows = [[f"行{i}列{j}" for j in range(12)] for i in range(80)]
        rows[-1][-1] = "末尾 | **原文** " + "字" * 410
        save_table_outcome(SaveTableOutcome(title="完整汇总表", headers=headers, rows=rows))
        key = library.listing(keyword="完整汇总表")["items"][0]["key"]
        table = outcomes.preview(key)["table"]
        assert table == dict(headers=headers, rows=rows)
        sheet = load_workbook(io.BytesIO(assistant.api_assistant_export_table(table).body)).active
        assert sheet["L81"].value == rows[-1][-1]
        one=save_table_outcome(SaveTableOutcome(title='版本回归',markdown='第一版',ids=[1]))
        two=save_table_outcome(SaveTableOutcome(markdown='第二版',parent_mid=one['mid']))
        restored=save_table_outcome(SaveTableOutcome(restore=True,parent_mid=one['mid']))
        versions=library.listing(anchor='report-'+str(one['mid']))['items']
        assert [r['mid'] for r in versions]==[restored['mid'],two['mid'],one['mid']]
        assert versions[0]['delta']=={'added':1,'removed':1}
        assert 'delta' not in versions[-1]
        assert outcomes.preview(versions[0]['key'])['text']=='第一版'
        assert library.details(restored['mid'])['sources'][0]['subject']=='会议纪要'
        assert outcomes.preview(versions[1]['key'])['text']=='第二版'
        assert skill_exports.load(restored['mid'])['rows']==skill_exports.load(one['mid'])['rows']
    assert not library.listing()["items"]


def main():
    with (
        tempfile.TemporaryDirectory() as root,
        use(dict(ACCOUNT_ID="demo", DB_PATH=root + "/a.db", IMAP_USER="me@example.test")),
        patch.object(companion_growth, "safe_record"),
    ):
        db.init_db()
        verify_outcome_versions(root)
        verify_collection_materials(root)
        with use(dict(ACCOUNT_ID="delivery", DB_PATH=root + "/delivery.db", IMAP_USER="me@example.test")):
            db.init_db()
            verify_collection_delivery()
        people = [f"team{i}@example.test" for i in range(10)]

        def mail(person, uid, file=True):
            return db.upsert_email(
                dict(
                    uid=uid,
                    subject="十二月周报",
                    body_text="收到",
                    date=f"2026-12-{uid:02d}T10:00:00",
                    status="inbox",
                    from_addr=people[person],
                    attachments=[dict(name="汇总.csv")] if file else [],
                )
            )

        for i in range(7):
            mail(i, i + 1)
        newer = mail(0, 8)
        mail(7, 9, False)
        broken = mail(8, 10)

        def read(eid, idx, cache):
            if eid == broken:
                raise ValueError("invalid data")
            return dict(text=f"总价 {eid} 元", digest=str(eid))

        spec = dict(skill="collection", keyword="周报", start="2026-12-01", roster=" ".join(people))
        with patch.object(attachment_text, "extract_local", side_effect=read) as extract:
            task = tasks.create(spec)
            key = task["id"]
            assert task["result"]["pending"]
            task = tasks.refresh(key)
            assert extract.call_count == 8
            assert task["result"]["counts"] == dict(received=7, missing=1, review=1, reply=1), task
            assert next(r for r in task["result"]["rows"] if r["address"] == people[0])["email_id"] == newer
            lookup = assistant_harness._HarnessSession("周报收集进度如何")
            progress = lookup.execute("task_progress", {"keyword": "周报"})[0]
            assert progress["items"][0]["counts"]["received"] == 7 and people[0] not in str(progress)
            assert "error" in assistant_harness._HarnessSession("邮件").execute("task_progress", {})[0]
            assert tasks.draft(key, task["revision"], people[-1])["to_addr"] == people[-1]
            with (
                patch.object(reports.client, "available", return_value=True),
                patch.object(
                    reports.client, "chat_json", return_value=dict(points=[dict(text="节选", sources=[1])])
                ) as model,
            ):
                task = reports.generate(key, task["revision"])
                assert task["result"]["report"]["used"] == 7
                assert people[-1] not in model.call_args.args[1]
                assert tasks.refresh(key) == task
                model.return_value = dict(points=[dict(text="假引用", sources=[8])])
                try:
                    reports.generate(key, task["revision"])
                except ValueError:
                    pass
                else:
                    raise AssertionError("unknown source accepted")
            db.init_db()
            assert tasks.get(key) == task
            mail(9, 11)
            assert tasks.due_ids() == [key]
            with patch.object(
                reports.client, "chat_json", side_effect=AssertionError("model called in background")
            ):
                tasks._process([("demo", dict(db_path=root + "/a.db", user="me@example.test"))])
            assert not tasks.due_ids()
            try:
                tasks.draft(key, task["revision"], people[-1])
            except ValueError:
                pass
            else:
                raise AssertionError("stale reminder authorized")
            task = tasks.get(key)
            assert "report" not in task["result"]
            assert task["result"]["counts"]["received"] == 8 and extract.call_count == 9
            assert task["history"][0]["changes"] == [people[9]]
            task = tasks.change(key, task["revision"], "exclude", email_id=newer)
            assert any(r.get("email_id") == 1 for r in task["result"]["rows"])
            task = tasks.change(key, task["revision"], "pause")
            mail(7, 12)
            assert key not in tasks.due_ids()
            task = tasks.change(key, task["revision"], "resume")
            assert task["result"]["counts"]["received"] == 9
            task = tasks.change(key, task["revision"], "cancel")
            assert not tasks.due_ids()
            with use(dict(ACCOUNT_ID="other", DB_PATH=root + "/b.db")):
                db.init_db()
                assert not tasks.listing()
            for kind in tasks.SKILLS:
                task = tasks.create(dict(spec, skill=kind, roster=""))
                assert "missing" not in task["result"]["counts"]
            assert not db.list_drafts()
            with patch.object(attachment_text, "extract_local", side_effect=ValueError("broken")):
                task = tasks.create(spec)
                assert task["result"]["pending"]
                task = tasks.change(task["id"], task["revision"], "advance")
                assert not task["result"]["pending"] and task["result"]["counts"] == {"review": 10}
            with db.conn() as c:
                c.executemany(
                    "INSERT INTO emails(uid,subject,from_addr,date,status) VALUES(?, '周报',?,'2026-12-20','inbox')",
                    [(n, f"outsider{n}@example.test") for n in range(50, 351)],
                )
            task = tasks.create(spec)
            assert task["result"]["partial"] and "missing" not in task["result"]["counts"]
            task = tasks.refresh(task["id"])
            while task["result"]["pending"]:
                task = tasks.refresh(task["id"])
            assert not task["result"]["partial"] and task["result"]["counts"]["received"] == 9
            assert task["result"]["scanned"] == 313
            verify_batches()
    print(
        "PASS local tasks, revision replacement, limits, late mail, restart, pause, cancellation and account isolation"
    )


if __name__ == "__main__":
    main()
