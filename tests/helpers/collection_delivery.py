"""Delayed and direct delivery checks in the agent task suite's temporary mailbox."""
from datetime import datetime, timedelta
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

from fastapi import HTTPException

from app import attachment_text, db, outbox
from app.account_context import use
from app.agent import tasks
from app.web.routes.compose import api_save_draft
from app.web.schemas import DraftRequest, QueuedMailRequest


def verify_collection_upgrade():
    with TemporaryDirectory() as root, use(dict(
        ACCOUNT_ID="upgrade", DB_PATH=root + "/upgrade.db", IMAP_USER="upgrade@example.test"
    )):
        db.init_db()
        # Preserve the pre-upgrade JSON envelope and ordinary draft across migrations.
        old = dict(to_addr="legacy@example.test", subject="原有邮件", body_html="<p>原有内容</p>")
        old["id"] = db.save_draft(old)
        outbox.enqueue("legacy", old, delay=0)
        with db.conn() as c:
            c.execute("ALTER TABLE drafts DROP COLUMN collection_ref")
        db.init_db()
        assert db.get_draft(old["id"])["body_html"] == old["body_html"]
        assert not db.get_draft(old["id"]).get("collection_ref")
        sent = Mock(return_value={"ok": True})
        outbox.process(sent)
        assert outbox.enqueue("legacy", dict(old, collection_ref=None))["status"] == "sent"
        outbox.process(sent)
        sent.assert_called_once_with(old)
        sent.reset_mock()

        address = "submitter@example.test"
        task = tasks.create(dict(skill="collection", keyword="验收", start="2026-12-01", roster=address))
        seed = tasks.draft(task["id"], task["revision"], address)
        request = DraftRequest(**seed, body_html="<p>仅限原邮箱</p>")
        with use(dict(ACCOUNT_ID="second", DB_PATH=root + "/second.db", IMAP_USER="second@example.test")):
            db.init_db()
            try:
                api_save_draft(request)
            except HTTPException as exc:
                assert exc.status_code in (400, 409)
            else:
                raise AssertionError("foreign collection draft saved to another mailbox")
            assert not db.list_drafts()

        did = api_save_draft(request)["id"]
        payload = dict(request.model_dump(), id=did)
        outbox.enqueue("withdraw", payload)
        outbox.cancel("withdraw")
        assert db.get_draft(did)["collection_ref"] == seed["collection_ref"]
        outbox.enqueue("edit", payload)
        reopened = outbox.edit_queued("edit")["draft_id"]
        assert reopened == did and outbox.item("edit")["status"] == "canceled"
        assert db.get_draft(reopened)["collection_ref"] == seed["collection_ref"]

        outbox.enqueue("reschedule", payload)
        at = (datetime.now() + timedelta(days=1)).isoformat(timespec="seconds")
        outbox.reschedule("reschedule", at)
        before = db.get_draft(did)
        assert before["send_at"] == at and before["collection_ref"] == seed["collection_ref"]
        interrupted = api_save_draft(request)["id"]
        outbox.enqueue("interrupted", dict(payload, id=interrupted))
        with db.conn() as c:
            c.execute("UPDATE outbox SET status='sending' WHERE token='interrupted'")
        tasks.change(task["id"], task["revision"], "pause")
        try:
            outbox.reschedule("reschedule", (datetime.now() + timedelta(days=2)).isoformat(timespec="seconds"))
        except ValueError:
            pass
        else:
            raise AssertionError("paused collection reminder was rescheduled")
        assert outbox.item("reschedule")["due_at"] == at and db.get_draft(did) == before
        outbox.cancel("reschedule")
        outbox.process(sent)
        assert outbox.item("interrupted")["status"] == "unknown" and outbox.draft_pending(interrupted)
        outbox.resolve("interrupted", False)
        assert outbox.item("interrupted")["status"] == "failed"
        assert db.get_draft(interrupted)["collection_ref"] == seed["collection_ref"]
        sent.assert_not_called()


def verify_collection_delivery():
    verify_collection_upgrade()
    address = "supplier@example.test"
    spec = dict(skill="collection", keyword="清单交付", start="2026-12-01", roster=address)
    task = tasks.create(spec)
    seed = tasks.draft(task["id"], task["revision"], address)
    english = tasks.draft(task["id"], task["revision"], address, language="en")
    assert english["body_text"].startswith("Hello,") and english["collection_ref"] == seed["collection_ref"]
    payload = DraftRequest(**seed, body_html="<p>核对清单</p>").model_dump()
    did = db.save_draft(payload)
    db.init_db()
    draft = db.get_draft(did)
    assert draft["collection_ref"] == seed["collection_ref"]
    # A client unaware of the task may edit text but cannot clear its delivery guard.
    db.save_draft(dict(payload, body_html="<p>手写内容</p>", collection_ref=None), did)
    draft = db.get_draft(did)
    data = QueuedMailRequest(**draft, request_token="verify").model_dump(exclude={"request_token"})
    ref = seed["collection_ref"]
    for change in [dict(collection_ref=None), dict(collection_ref=dict(ref, account_id="another")),
                   dict(to_addr="third@example.test"), dict(cc_addr="other@example.test"),
                   dict(bcc_addr="other@example.test")]:
        try:
            outbox.enqueue("rejected", dict(data, **change))
        except ValueError:
            continue
        raise AssertionError(change)
    sent = Mock(return_value={"ok": True})
    outbox.send_now(payload, sent)
    sent.assert_called_once()
    sent.reset_mock()
    scheduled = dict(data, send_at=(datetime.now() + timedelta(hours=1)).isoformat(timespec="seconds"))
    outbox.enqueue("later", scheduled)
    outbox.enqueue("later", scheduled)  # same token is a harmless retry
    db.upsert_email(dict(uid=80301, subject="清单交付", body_text="已补齐", date="2026-12-21T11:00:00",
                         status="inbox", from_addr=address, attachments=[dict(name="清单.csv")]))
    with db.conn() as c:
        c.execute("UPDATE outbox SET due_at='2026-01-01' WHERE token='later'")
    with patch.object(attachment_text, "extract_local", return_value=dict(text="清单", digest="abc")):
        outbox.process(sent)
        try:
            outbox.send_now(data, sent)
        except ValueError:
            pass
        else:
            raise AssertionError("late response must cancel stale delivery")
    sent.assert_not_called()
    assert db.get_draft(did)["body_html"] == "<p>手写内容</p>"
    with db.conn() as c:
        state, message = c.execute("SELECT status,error FROM outbox WHERE token='later'").fetchone()
    assert state == "failed" and "重新起草" in message, (state, message)
