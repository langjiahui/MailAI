"""Real pipeline with a read-only, synthetic IMAP server. No external services."""
import sys
import tempfile
import unittest
from collections import Counter
from email.message import EmailMessage
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import db, pipeline
from app.account_context import use
from app.imap_client import MailClient


class Inbox(MailClient):
    def __init__(self):
        super().__init__()
        self.generation = 10
        self.flags = {}
        self.bodies = Counter()
        self.flag_reads = []
        self.interrupt = None
        self.client = self

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def select_folder(self, folder, *, readonly=False, reset_generation=False):
        assert folder == "INBOX" and readonly
        db.observe_uid_validity(folder, self.generation, reset=reset_generation)
        return {b"UIDVALIDITY": self.generation}

    def search(self, criteria):
        if criteria == ["ALL"]:
            return sorted(self.flags)
        assert criteria[0] == "UID"
        arg = criteria[1]
        if arg.endswith(":*"):
            return sorted(uid for uid in self.flags if uid >= int(arg[:-2]))
        return [int(uid) for uid in arg.split(",") if int(uid) in self.flags]

    def fetch(self, uids, fields):
        result = {}
        if fields == ["FLAGS"]:
            self.flag_reads.append(tuple(uids))
        for uid in uids:
            if uid not in self.flags:
                continue
            item = result[uid] = {}
            if "FLAGS" in fields and self.flags[uid] is not None:
                item[b"FLAGS"] = self.flags[uid]
            if fields == ["FLAGS"]:
                continue
            message = EmailMessage()
            message["From"] = "qa@example.test"
            message["Subject"] = "Report"
            message["Message-ID"] = f"<{self.generation}-{uid}@example.test>"
            message.set_content("Synthetic body.")
            body = message.as_bytes()
            if "RFC822.SIZE" in fields:
                item[b"RFC822.SIZE"] = len(body)
                continue
            assert fields[0].startswith("BODY.PEEK[]") and len(uids) == 1
            offset = int(fields[0].split("<")[1].split(".")[0]) if "<" in fields[0] else None
            if offset in (None, 0):
                assert "FLAGS" in fields
                self.bodies[uid] += 1
                if self.interrupt == uid:
                    self.interrupt = None
                    pipeline.cancel_fetch()
            if offset is None:
                item[b"BODY[]"] = body
            else:
                item[f"BODY[]<{offset}>".encode()] = body[offset:]
        return result


class Initialization(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(use(dict(ACCOUNT_ID="init", IMAP_USER="test@example.test",
                                   DB_PATH=str(self.root / "mail.db"), RAW_DIR=str(self.root / "raw"),
                                   ACTION_MODE="auto", HISTORY_AI_LIMIT=0)))
        self.mail = Inbox()
        self.enterContext(patch.object(pipeline, "MailClient", return_value=self.mail))
        self.enterContext(patch.object(pipeline.llm_client, "available", return_value=False))
        self.enterContext(patch.object(pipeline.multimodal, "analyze_images", return_value=None))
        self.enterContext(patch.object(pipeline, "_account_fetch_states", {}))
        self.enterContext(patch.object(pipeline, "_account_cancellations", {}))
        self.enterContext(patch("app.assistant_plans.route_new"))
        self.notify = self.enterContext(patch("app.mailbox_jobs.notify_new_message"))
        db.init_db()
        db.set_runtime_setting("assistant_attention_state", "{}")

    def row(self, uid):
        return db.get_email_by_folder_uid("INBOX", uid)

    def restart(self):
        pipeline._account_fetch_states.clear()
        pipeline._account_cancellations.clear()
        db.init_db()

    def test_pause_poll_resume(self):
        self.mail.flags = {1: (), 2: (b"\\Flagged",), 3: (b"\\Seen",)}
        self.mail.interrupt = 3
        self.assertTrue(pipeline.fetch_all()["canceled"])
        self.assertEqual(db.history_uid("INBOX"), 3)
        self.assertEqual(db.get_last_uid("INBOX"), 3)
        self.assertEqual(self.row(3)["is_read"], 1)
        self.restart()
        self.assertEqual(pipeline.poll_once()["fetched"], 0)
        self.assertEqual(self.mail.bodies, {3: 1})
        self.assertTrue(pipeline.get_fetch_state()["canceled"])
        self.notify.assert_not_called()
        self.mail.flags[4] = (b"\\Seen", b"\\Flagged")
        self.assertEqual(pipeline.poll_once()["fetched"], 1)
        self.assertEqual(self.row(4)["arrival_kind"], "new")
        self.assertEqual((self.row(4)["is_read"], self.row(4)["is_starred"]), (1, 1))
        self.notify.assert_called_once_with(self.row(4)["id"])
        self.assertEqual(pipeline.fetch_all()["fetched"], 2)
        self.assertEqual(self.row(2)["is_starred"], 1)
        self.assertEqual(self.row(1)["is_read"], 0)
        self.assertTrue(all(self.row(uid)["arrival_kind"] == "history" for uid in (1, 2, 3)))
        self.assertEqual(pipeline.poll_once()["fetched"], 0)
        self.assertEqual(self.mail.bodies, {i: 1 for i in range(1, 5)})
        self.notify.assert_called_once()

    def test_cold_resume_catches_an_arrival_once(self):
        self.mail.flags = {1: (), 2: ()}
        self.mail.interrupt = 2
        pipeline.fetch_all()
        self.restart()
        self.mail.flags[3] = (b"\\Seen",)
        self.assertEqual(pipeline.fetch_all()["fetched"], 2)
        self.assertEqual(self.row(3)["arrival_kind"], "new")
        self.assertEqual(pipeline.poll_once()["fetched"], 0)
        self.notify.assert_called_once_with(self.row(3)["id"])
        self.assertEqual(db.get_last_uid("INBOX"), 3)
        self.assertEqual(self.mail.bodies, {1: 1, 2: 1, 3: 1})

    def test_upgrade_flags_preserve_pending_and_unknown(self):
        db.observe_uid_validity("INBOX", self.mail.generation)
        ids = {uid: db.upsert_email(dict(uid=uid, folder="INBOX", arrival_kind="history"))
               for uid in range(1, 5)}
        db.queue_seen_sync([ids[2]], True)
        for uid in (3, 4):
            db.sync_mail_flags(ids[uid], is_read=True, is_starred=True)
        self.mail.flags = {1: (b"\\Seen", b"\\Flagged"), 2: (), 3: None, 4: ()}
        self.assertEqual(pipeline.poll_once()["fetched"], 0)
        self.assertEqual(self.mail.flag_reads, [(1, 2, 3, 4)])
        self.assertEqual(self.mail.bodies, {})
        self.assertEqual([(self.row(i)["is_read"], self.row(i)["is_starred"]) for i in ids],
                         [(1, 1), (1, 0), (1, 1), (0, 0)])
        self.restart()
        pipeline.poll_once()
        self.assertEqual(len(self.mail.flag_reads), 1)
        self.mail.flags[1] = ()
        pipeline.fetch_all()
        self.assertEqual((self.row(1)["is_read"], self.row(1)["is_starred"]), (0, 0))
        self.assertEqual(self.row(2)["is_read"], 1)
        self.assertEqual(self.mail.bodies, {})

    def test_pause_before_search_and_empty_snapshot(self):
        db.save_sync_job("fetch_all", status="canceled")
        self.mail.flags = {1: ()}
        self.assertEqual(pipeline.poll_once()["fetched"], 0)
        self.assertFalse(self.mail.bodies)
        self.mail.flags[2] = ()
        self.assertEqual(pipeline.poll_once()["fetched"], 1)
        self.assertEqual(self.row(2)["arrival_kind"], "new")
        self.assertEqual(pipeline.fetch_all()["fetched"], 1)
        self.assertEqual(self.row(1)["arrival_kind"], "history")
        self.mail.generation += 1
        self.mail.flags.clear()
        pipeline.fetch_all()
        self.assertEqual(db.history_uid("INBOX"), 0)
        self.mail.flags[1] = (b"\\Seen",)
        self.assertEqual(pipeline.poll_once()["fetched"], 1)
        self.assertEqual(self.row(1)["arrival_kind"], "new")

    def legacy_pause(self):
        db.save_sync_job("fetch_all", status="canceled")
        with db.conn() as c:
            c.execute("DELETE FROM sync_jobs WHERE job_key='initialization'")
        self.restart()
        self.assertIsNone(db.history_uid("INBOX"))

    def test_upgrade_pause_before_first_download(self):
        self.mail.flags = {1: (), 2: ()}
        self.legacy_pause()
        self.assertEqual(pipeline.poll_once()["fetched"], 0)
        self.assertFalse(self.mail.bodies)
        self.assertEqual(db.history_uid("INBOX"), 2)
        self.assertTrue(pipeline.get_fetch_state()["canceled"])
        self.notify.assert_not_called()

    def test_upgrade_pause_after_older_incremental_cursor(self):
        self.mail.flags = {i: () for i in range(1, 12)}
        db.observe_uid_validity("INBOX", self.mail.generation)
        db.set_last_uid("INBOX", 5)
        db.upsert_email(dict(uid=10, folder="INBOX", arrival_kind="history"))
        self.legacy_pause()
        self.assertEqual(pipeline.poll_once()["fetched"], 1)
        self.assertEqual(self.mail.bodies, {11: 1})
        self.assertEqual(db.history_uid("INBOX"), 10)
        self.assertEqual(self.row(11)["arrival_kind"], "new")
        self.assertEqual(pipeline.fetch_all()["fetched"], 9)
        self.assertTrue(all(self.row(i)["arrival_kind"] == "history" for i in range(1, 11)))
        self.notify.assert_called_once_with(self.row(11)["id"])

    def test_upgrade_resume_before_first_poll_does_not_swallow_arrivals(self):
        self.mail.flags = {10: (), 11: (), 12: ()}
        db.observe_uid_validity("INBOX", self.mail.generation)
        db.upsert_email(dict(uid=10, folder="INBOX", arrival_kind="history"))
        db.upsert_email(dict(uid=12, folder="INBOX", arrival_kind="new"))
        self.legacy_pause()
        self.assertEqual(pipeline.fetch_all()["fetched"], 1)
        self.assertEqual(db.history_uid("INBOX"), 10)
        self.assertEqual(self.row(11)["arrival_kind"], "new")
        self.assertEqual(pipeline.poll_once()["fetched"], 0)
        self.assertEqual(self.mail.bodies, {11: 1})
        self.notify.assert_called_once_with(self.row(11)["id"])

    def test_generation_reset_and_read_only_backlog(self):
        self.mail.flags = {199: ()}
        with patch.object(pipeline.policy, "thresholds", return_value={"quarantine_score": 0, "spam_score": 80}):
            self.assertEqual(pipeline.fetch_all()["fetched"], 1)
        row = self.row(199)
        self.assertEqual((row["recommended_status"], row["status"], row["action_mode"]),
                         ("quarantine", "inbox", "observe"))
        self.mail.generation += 1
        self.mail.flags = {1: (b"\\Seen",)}
        self.assertEqual(pipeline.fetch_all()["fetched"], 1)
        self.assertEqual(db.get_last_uid("INBOX"), 1)
        self.assertEqual(db.history_uid("INBOX"), 1)
        self.assertIsNone(self.row(199))
        self.assertEqual(self.row(1)["is_read"], 1)
        self.assertEqual(pipeline.poll_once()["fetched"], 0)
        self.notify.assert_not_called()

    def test_skipped_history_does_not_reappear_as_priority_arrival(self):
        db.begin_inbox_history("INBOX", 17)
        self.mail.flags = {17: (), 18: (b"\\Seen",)}
        priority = pipeline._InboxPriority()
        priority.checked_at -= 60
        priority.check(self.mail)
        self.assertEqual(self.mail.bodies, {18: 1})
        self.notify.assert_called_once_with(self.row(18)["id"])
        self.assertEqual(self.row(18)["is_read"], 1)


if __name__ == "__main__":
    unittest.main()
