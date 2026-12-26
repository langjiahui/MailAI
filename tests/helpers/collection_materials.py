"""Synthetic attachment evidence and revision checks. No mailbox or external model."""

import io
from pathlib import Path
from unittest.mock import patch

from openpyxl import load_workbook

from app import attachment_text, db
from app.account_context import use
from app.agent import reports, tasks
from app.web.routes import assistant, agent_tasks


def rejected(fn, *args, **kwargs):
    try:
        fn(*args, **kwargs)
    except ValueError:
        return
    raise AssertionError("uncertain evidence or stale collection reference was accepted")


def verify_collection_materials(root):
    verify_checklist_revisions(root)
    verify_collection_holds(root)
    with use(dict(ACCOUNT_ID="materials", DB_PATH=root + "/materials.db")):
        db.init_db()
        senders = [f"team{i}@example.test" for i in range(11)]
        spec = dict(skill="collection", roster=",".join(senders), keyword="验收资料",
                    start="2026-12-01", end="2026-12-31", materials=["合同", "验收表", "合同"])
        rejected(tasks.create, dict(spec, materials="合同"))
        rejected(tasks.create, dict(spec, materials=["../合同"]))
        rejected(tasks.create, dict(spec, materials=["合同"] * 13))
        raw = Path(root) / "synthetic.eml"
        raw.write_text("first")

        def mail(i, uid, *names, **kwargs):
            return db.upsert_email(dict(uid=uid, subject="验收资料", status="inbox",
                date="2026-12-20T10:00:00", from_addr=senders[i] if i >= 0 else "other@example.test",
                attachments=[dict(name=n) for n in names], **kwargs))

        a = mail(0, 1, "合同.pdf")
        b = mail(0, 2, "验收表_202612.xlsx")
        mail(0, 3)
        one = mail(1, 4, "合同.pdf", raw_path=str(raw))
        mail(2, 5, "会议照片.pdf")
        mail(3, 6, "合同.pdf", "验收表.xlsx", score=90)
        failed = mail(4, 7, "合同.pdf", "验收表.xlsx")
        mail(5, 8, "合同-验收表.docx")
        mail(6, 9, "合同_说明.pdf", "验收表_模板.xlsx")
        mail(7, 10)
        duplicate = mail(8, 11, "合同.pdf", "验收表.xlsx")
        mail(-1, 12, "合同.pdf", "验收表.xlsx")
        hidden = mail(10, 13, "合同.pdf", processing_complete=0)
        show = agent_tasks.preview_scope(agent_tasks.Preview(**spec, ids=[a, hidden]))
        assert show["count"] == 12 and show["matched_ids"] == [a]
        assert [r["id"] for r in show["items"]] == [a] and not tasks.listing()
        assert "body" not in show["items"][0]

        def read(eid, index, cache):
            assert cache
            if eid == failed and index == 1:
                raise ValueError("synthetic unreadable attachment")
            if eid == one and raw.read_text() != "first":
                return dict(name="旧文件.pdf", text="已替换")
            return dict(text="测试内容", digest="copy" if eid == duplicate else f"{eid}/{index}")

        def people(task):
            return {r["address"]: r for r in task["result"]["rows"]}

        with patch.object(attachment_text, "extract_local", side_effect=read), \
                patch.object(tasks, "SCAN_BATCH", 4), patch.object(tasks, "READ_BATCH", 2):
            task = agent_tasks.create_task(agent_tasks.TaskSpec(**spec))
            key = task["id"]
            assert task["spec"]["materials"] == ["合同", "验收表"]
            assert task["result"]["partial"] and not task["result"]["counts"].get("missing")
            rejected(tasks.draft, key, task["revision"], senders[9])
            for _ in range(15):
                task = tasks.refresh(key)
                if not task["result"]["partial"] and not task["result"]["pending"]:
                    break
            else:
                raise AssertionError("checklist scan did not complete")
        rows = people(task)
        assert rows[senders[0]]["state"] == "received" and rows[senders[0]]["versions"] == 3
        assert rows[senders[0]]["source_ids"] == [b, a]
        assert rows[senders[1]]["state"] == "incomplete" and rows[senders[1]]["missing_materials"] == ["验收表"]
        assert rows["other@example.test"]["state"] == "unmatched"
        revision = task["revision"]
        for address in senders[2:9]:
            assert rows[address]["state"] == "review", rows[address]
            rejected(tasks.draft, key, revision, address)
        assert rows[senders[10]]["state"] == "review"
        rejected(tasks.draft, key, revision, senders[10])
        rejected(tasks.draft, key, revision, "other@example.test")
        rejected(tasks.draft, key, revision, senders[0])
        seed = tasks.draft(key, revision, senders[1])
        assert "合同" not in seed["body_text"] and "验收表" in seed["body_text"]
        absent = tasks.draft(key, revision, senders[9])
        assert "合同" in absent["body_text"] and "验收表" in absent["body_text"]
        ref = seed["collection_ref"]
        assert ref == dict(task_id=key, revision=revision, account_id="materials", address=senders[1])
        assert tasks.validate_collection_ref(ref) == rows[senders[1]]
        rejected(tasks.validate_collection_ref, dict(ref, address=senders[0]))
        with use(dict(ACCOUNT_ID="different", DB_PATH=root + "/materials.db")):
            rejected(tasks.validate_collection_ref, ref)
        with db.conn() as c, patch.object(tasks, "refresh", side_effect=AssertionError("refresh inside transaction")):
            assert tasks.validate_collection_ref(ref, connection=c) == rows[senders[1]]
        with patch.object(reports.client, "available", return_value=True):
            _, evidence, _ = reports.prepare(key, revision, [b, a])
            assert [e["email_id"] for e in evidence] == [b, a]
            rejected(reports.prepare, key, revision, [b])
        payload = dict(task_id=key, revision=revision, labels={"incomplete": "缺件"})
        sheet = load_workbook(io.BytesIO(assistant.table_xlsx(payload)[1])).active
        exported = {row[0]: row for row in sheet.values}
        assert exported[senders[0]][4] == f"{b}, {a}" and "合同.pdf" in exported[senders[0]][3]
        assert exported[senders[1]][1] == "缺件" and "验收表" in exported[senders[1]][3]
        with patch.object(attachment_text, "extract_local", side_effect=read):
            raw.write_text("changed in place")
            rejected(tasks.validate_collection_ref, ref)
            rejected(assistant.table_xlsx, payload)
            task = tasks.get(key)
            assert people(task)[senders[1]]["state"] == "review"
            raw.write_text("first")
            task = tasks.refresh(key)
            ref = tasks.draft(key, task["revision"], senders[1])["collection_ref"]
            mail(1, 14, "验收表.xlsx")
            with db.conn() as c:
                rejected(tasks.validate_collection_ref, ref, connection=c)
            rejected(tasks.change, key, ref["revision"], "exclude", email_id=one)
            rejected(tasks.validate_collection_ref, ref)
            task = tasks.get(key)
            assert people(task)[senders[1]]["state"] == "received"
            task = tasks.change(key, task["revision"], "exclude", email_id=a)
            assert people(task)[senders[0]]["missing_materials"] == ["合同"]
            task = tasks.change(key, task["revision"], "restore", email_id=a)
            assert people(task)[senders[0]]["state"] == "received"
            no_list = {k: v for k, v in spec.items() if k != "materials"}
            task = agent_tasks.task_action(key, agent_tasks.Mutation(
                revision=task["revision"], action="edit", data=no_list))
            assert task["spec"]["materials"] == ["合同", "验收表"]
            legacy = tasks.change(key, task["revision"], "edit", data=dict(spec, materials=[]))
            assert not legacy["spec"]["materials"] and "submissions" not in legacy["result"]
        assert not db.list_drafts()


def verify_checklist_revisions(root):
    """A deadline is neither an inbox end date nor automatic authorization to send."""
    with use(dict(ACCOUNT_ID="revisions", DB_PATH=root + "/revisions.db")):
        db.init_db()
        sender = "one@example.test"
        def submit(uid, name, body=""):
            return db.upsert_email(dict(uid=uid, subject="交付材料", status="inbox",
                date=f"2026-12-{uid+10}T09:00:00", from_addr=sender, body_text=body,
                attachments=[dict(name=name)] if name else []))
        first = submit(1, "合同.pdf")
        cid = db.create_assistant_conversation("核对交付")
        question = db.add_assistant_message(cid, "user", "交付")
        answer = db.add_assistant_message(cid, "assistant", "进度")
        spec = dict(skill="collection", roster=sender, keyword="交付材料", start="2026-12-01",
                    materials=["合同", "验收表"], due="2026-12-09T15:00", deadline="2026-12-10T17:00",
                    origin_mid=answer, origin_mail_id=first)
        rejected(tasks.create, dict(spec, deadline="2026-11-01T17:00"))
        rejected(tasks.create, dict(spec, origin_mid=question))
        rejected(tasks.create, dict(spec, origin_mail_id=99999))
        rejected(tasks.create, dict(spec, origin_mid=True))
        def extract(eid, i, cache):
            return dict(text="已提取", digest=f"{eid}/{i}")
        with patch.object(attachment_text, "extract_local", side_effect=extract):
            t = tasks.create(spec)
            key = t["id"]
            assert t["result"]["rows"][0]["state"] == "incomplete"
            assert t["spec"]["deadline"] == "2026-12-10T17:00:00"
            assert t["spec"]["due"] == "2026-12-09T15:00:00" and not t["spec"]["end"]
            assert tasks.listing()[0]["checked_at"] == t["checked_at"] and t["checked_at"]
            legacy = {k: v for k, v in spec.items() if k not in ("deadline", "origin_mid", "origin_mail_id")}
            t = tasks.change(key, t["revision"], "edit", data=legacy)
            assert t["spec"]["origin_mid"] == answer and t["spec"]["origin_mail_id"] == first
            assert t["spec"]["deadline"] == "2026-12-10T17:00:00"
            reminder = tasks.draft(key, t["revision"], sender)
            late = submit(2, "验收表.pdf", "请查收补交的验收表。")
            t = tasks.refresh(key)
            row = t["result"]["rows"][0]
            assert row["state"] == "review" and row["review_reason"] == "revision"
            assert set(row["source_ids"]) == {first, late}
            rejected(tasks.validate_collection_ref, reminder["collection_ref"])
            rejected(tasks.draft, key, t["revision"], sender)
            tasks.change(key, t["revision"], "exclude", email_id=late)
            old = submit(3, "验收表_旧版.xlsx")
            t = tasks.refresh(key)
            row = t["result"]["rows"][0]
            assert row["state"] == "review" and row["review_reason"] == "revision"
            rejected(tasks.draft, key, t["revision"], sender)
            tasks.change(key, t["revision"], "exclude", email_id=old)
            submit(4, "合同_v2.pdf")
            t = tasks.refresh(key)
            assert t["result"]["rows"][0]["review_reason"] == "revision"
            assert not db.list_drafts()


def verify_collection_holds(root):
    with use(dict(ACCOUNT_ID="holds", DB_PATH=root + "/holds.db")):
        db.init_db()
        sender = "sender@example.test"
        mid = "<notice-contract@example.test>"
        original = db.upsert_email(dict(uid=1, subject="合同", status="inbox",
                                        date="2026-12-10T09:00:00", to_addr=sender, message_id=mid))
        spec = dict(skill="collection", keyword="合同", start="2026-12-01", end="2026-12-25",
                    roster=sender, notice_id=original)
        plain = tasks.create(spec)
        named = tasks.create(dict(spec, materials=["验收表"]))
        unread = tasks.create(dict(skill="unread", start=spec["start"]))
        cleanup = tasks.create(dict(skill="cleanup", start=spec["start"]))
        first_check = plain["checked_at"]
        assert first_check
        with patch.object(tasks, "now", return_value="2030-01-02T15:30:00"):
            assert tasks.refresh(plain["id"]) == plain
            fresh = tasks.refresh(plain["id"], force=True)
            assert fresh["checked_at"] == "2030-01-02T15:30:00"
            assert dict(fresh, checked_at=first_check) == plain
        with db.conn() as c:
            c.execute("UPDATE emails SET is_read=1,subject=subject WHERE id=?", (original,))
        assert set(tasks.due_ids()) == {unread["id"], cleanup["id"]}
        assert not tasks.get(plain["id"])["dirty"] and not tasks.get(named["id"])["dirty"]
        with db.conn() as c:
            c.execute("UPDATE emails SET is_read=0,subject='合同通知' WHERE id=?", (original,))
        assert tasks.get(plain["id"])["dirty"] and tasks.get(named["id"])["dirty"]

        def incoming(uid, **kwargs):
            row = dict(uid=uid, from_addr=sender, subject="另一个主题", date="2026-12-11T09:00:00",
                       status="inbox", body_text="范围外的正文", attachments=[dict(name="范围外.xlsx")])
            return db.upsert_email(dict(row, **kwargs))

        incoming(2, in_reply_to=mid, date="2026-12-10T08:59:59")
        incoming(3, in_reply_to=mid, date="2026-12-26T09:00:00")
        incoming(4, in_reply_to=mid, from_addr="another@example.test")
        incoming(5, references_header="prefix" + mid)
        incoming(6, in_reply_to=mid, status="trash")
        incoming(7, thread_id=mid)
        keys = [plain["id"], named["id"]]
        with patch.object(attachment_text, "extract_local", side_effect=AssertionError("out-of-scope read")):
            before = [tasks.refresh(key) for key in keys]
            refs = [tasks.draft(t["id"], t["revision"], sender)["collection_ref"] for t in before]

            def held(reason):
                for key in keys:
                    t = tasks.refresh(key)
                    result = t["result"]
                    assert result["total"] == 0 and result["counts"] == {"review": 1}
                    line, = result["rows"]
                    assert line["review_reason"] == reason and not line.get("email_id")
                    assert not line.get("source_ids") and not line.get("missing_materials")
                    assert "范围外" not in str(result) and "另一个主题" not in str(result)
                    rejected(tasks.draft, key, t["revision"], sender)

            arriving = incoming(8, subject="合同", processing_complete=0)
            held("processing")
            with db.conn() as c:
                c.execute("UPDATE emails SET subject='另一个主题',processing_complete=1 WHERE id=?", (arriving,))
            for key in keys:
                assert tasks.refresh(key)["result"]["counts"] == {"missing": 1}
            reply = incoming(9, in_reply_to=mid)
            held("subject_changed")
            for ref in refs:
                rejected(tasks.validate_collection_ref, ref)
            with db.conn() as c:
                c.execute("UPDATE emails SET in_reply_to='',references_header=? WHERE id=?",
                          ("<a@example.test> " + mid.upper() + " <b@example.test>", reply))
            assert tasks.get(plain["id"])["dirty"]
            held("subject_changed")

            # A previous installation may still have the old broad read-flag trigger.
            with db.conn() as c:
                c.execute("DROP TRIGGER agent_mail_change")
                c.execute("""CREATE TRIGGER agent_mail_change AFTER UPDATE OF is_read ON emails
                             BEGIN UPDATE agent_tasks SET dirty=1; END""")
            db.init_db()
            for key in keys:
                assert tasks.get(key)["dirty"]
                tasks.refresh(key)
            with db.conn() as c:
                c.execute("UPDATE emails SET is_read=1 WHERE id=?", (original,))
            assert all(not tasks.get(key)["dirty"] for key in keys)
            held("subject_changed")
