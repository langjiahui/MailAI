"""Synthetic submissions, revisions, restart, scope and late replies. Never send."""

import tempfile
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import assistant_harness, db, companion_growth, attachment_text
from app.agent import tasks, reports
from app.account_context import use


def main():
    with (
        tempfile.TemporaryDirectory() as root,
        use(dict(ACCOUNT_ID="demo", DB_PATH=root + "/a.db", IMAP_USER="me@example.test")),
        patch.object(companion_growth, "safe_record"),
    ):
        db.init_db()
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
    print(
        "PASS local tasks, revision replacement, limits, late mail, restart, pause, cancellation and account isolation"
    )


if __name__ == "__main__":
    main()
