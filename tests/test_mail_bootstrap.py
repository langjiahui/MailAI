"""Offline login, restoration and restart checkpoints. No credentials or network."""
import sys
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import HTTPException
from app import db, mail_bootstrap, mail_idle, mailbox_jobs, pipeline, system_settings
from app.account_context import use
from app.web import server
from app.web.routes import sync


class BootstrapTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.account = dict(ACCOUNT_ID="first", DB_PATH=str(self.root / "first.db"), DATA_DIR=str(self.root),
                            RAW_DIR=str(self.root / "raw"), IMAP_USER="first@example.test",
                            IMAP_HOST="imap.example.test", IMAP_PASSWORD="fixture")
        self.enterContext(use(self.account))
        db.init_db()
        self.enterContext(patch.object(pipeline, "_account_fetch_states", {}))
        self.enterContext(patch.object(pipeline, "_account_cancellations", {}))
        self.enterContext(patch.object(system_settings, "initialize_current_account"))
        self.enterContext(patch.object(pipeline.mail_enrichment, "schedule"))
        self.mail = self.enterContext(patch.object(pipeline, "MailClient")).return_value.__enter__.return_value
        self.mail.client.search.return_value = []
        self.mail.list_mailboxes.return_value = []
        self.mail.fetch_new.return_value = []
        self.repair = self.enterContext(patch.object(pipeline, "repair_local_mail_data"))
        self.tasks = []
        self.enterContext(patch.object(mail_bootstrap, "start_account_thread",
                                       side_effect=lambda target, **kw: self.tasks.append(target)))
        self.login = dict(new_account=True, initialization_needed=True)
        self.enterContext(patch.object(system_settings, "_load_registry", return_value={"accounts": {
            "first": dict(user=self.account["IMAP_USER"], host=self.account["IMAP_HOST"],
                          db_path=self.account["DB_PATH"], raw_dir=self.account["RAW_DIR"])}}))
        self.enterContext(patch.object(system_settings.credential_store, "load", return_value="fixture"))

    def test_reservation_before_worker_pause_and_retry(self):
        result = mail_bootstrap.start(self.login)
        self.assertTrue(result["initialization_started"])
        queued = sync.api_fetch_status(check_inbox=True)
        self.assertTrue(queued["running"] and queued["queued"])
        self.assertEqual(queued["phase"], "queued")
        self.assertFalse(queued["inbox_ready"])
        self.assertEqual(db.get_sync_job()["status"], "pending")
        self.assertTrue(pipeline.poll_once()["busy"])
        self.assertTrue(sync.api_fetch_all()["ok"])
        self.assertEqual(len(self.tasks), 1)
        with use(dict(self.account, ACCOUNT_ID="other", DB_PATH=str(self.root / "second.db"))):
            db.init_db()
            self.assertEqual(sync.api_fetch_status()["phase"], "idle")
            sync.api_cancel_fetch()
        self.assertFalse(sync.api_fetch_status()["canceled"])
        sync.api_cancel_fetch(operation="fetch_all")
        self.assertEqual(db.get_sync_job("initialization")["status"], "canceled")
        self.tasks.pop()()
        self.repair.assert_not_called()
        self.mail.client.search.assert_not_called()
        db.save_sync_job("poll", status="completed")
        state = sync.api_fetch_status()
        self.assertTrue(state["canceled"] and state["resumable"])
        self.assertFalse(mail_bootstrap.needed(False, False))
        self.assertEqual(sync.api_fetch_all(resume=True)["operation"], "fetch_all")
        self.tasks.pop()()
        self.assertEqual(sync.api_fetch_status()["phase"], "completed")
        self.assertIsNone(db.get_sync_job("initialization"))

    def test_concurrent_retry_between_reservation_and_thread_start(self):
        reserved, release = threading.Event(), threading.Event()
        def hold(target, **kwargs):
            reserved.set()
            self.assertTrue(release.wait(timeout=5))
            self.tasks.append(target)
        def launch():
            with use(self.account):
                return mail_bootstrap.queue("fetch_all", launch=hold)
        with ThreadPoolExecutor(max_workers=1) as pool:
            original = pool.submit(launch)
            try:
                self.assertTrue(reserved.wait(timeout=5))
                self.assertTrue(sync.api_fetch_all(resume=True)["ok"])
                self.assertFalse(self.tasks)
                self.assertTrue(pipeline.poll_once()["busy"])
            finally:
                release.set()
            self.assertTrue(original.result(timeout=5))
        self.assertEqual(len(self.tasks), 1)
        self.tasks.pop()()
        self.mail.client.search.assert_called_once()

    def test_local_failure_survives_successful_poll_and_restart(self):
        def fail():
            self.assertEqual(sync.api_fetch_status()["phase"], "preparing")
            raise OSError("private/path")
        self.repair.side_effect = fail
        mail_bootstrap.start(self.login)
        self.tasks.pop()()
        self.mail.client.search.assert_not_called()
        db.save_sync_job("poll", status="completed")
        pipeline._account_fetch_states.clear()
        state = sync.api_fetch_status()
        self.assertFalse(state["running"])
        self.assertTrue(state["resumable"] and state["error"])
        self.assertEqual(state["operation"], "fetch_all")
        self.assertNotIn("private/path", state["error"])
        account = system_settings.public_config()["accounts"][0]
        self.assertEqual(account["sync_status"], "failed")
        self.assertEqual(account["sync_phase"], "paused")
        self.assertEqual(account["sync_error"], state["error"])

    def test_first_poll_after_upgrade_preserves_legacy_failure(self):
        with db.conn() as connection:
            connection.execute(
                "INSERT INTO sync_jobs(job_key,operation,status,error) VALUES('mailbox','fetch_all','failed','legacy')"
            )
        db.save_sync_job("poll", status="completed")
        self.assertEqual(sync.api_fetch_status()["error"], "legacy")
        self.assertEqual(mail_bootstrap.resume_operation(), "fetch_all")

    def test_pause_during_repair_and_launcher_failure(self):
        self.repair.side_effect = sync.api_cancel_fetch
        mail_bootstrap.start(self.login)
        self.tasks.pop()()
        self.assertTrue(sync.api_fetch_status()["canceled"])
        self.mail.client.search.assert_not_called()
        with patch.object(mail_bootstrap, "start_account_thread", side_effect=RuntimeError("failure")):
            self.assertFalse(mail_bootstrap.start(self.login)["initialization_started"])
        state = sync.api_fetch_status()
        self.assertTrue(state["error"] and state["resumable"])
        self.assertFalse(state["running"])

    def test_only_interrupted_history_is_automatic(self):
        self.assertTrue(mail_bootstrap.needed(True, False))
        self.assertTrue(mail_bootstrap.needed(False, False))
        for operation, status in (("poll", "failed"), ("poll", "running"),
                                  ("sync_folder", "running"), ("fetch_more", "failed"),
                                  ("fetch_all", "canceled"), ("fetch_all", "failed"),
                                  ("sync_folders", "completed")):
            db.save_sync_job(operation, status=status)
            self.assertFalse(mail_bootstrap.needed(False, False), (operation, status))
            self.assertFalse(mail_bootstrap.needed(False, True), (operation, status))
            with patch.object(server, "start_account_thread") as spawn:
                server.startup_init()
                self.assertEqual(spawn.call_count, 1)
                self.assertEqual(spawn.call_args.kwargs["name"], "mailai-repair-local-data")
        result = mail_bootstrap.start(dict(initialization_needed=False, auto_sync_paused=True))
        self.assertFalse(result["initialization_started"])
        self.assertFalse(self.tasks)
        mail_bootstrap.start(dict(initialization_needed=False))
        self.tasks.pop()()
        self.mail.fetch_new.assert_called_once()
        self.mail.client.search.assert_not_called()

    def test_resume_folders_only_unless_inbox_partially_failed(self):
        db.save_sync_job("sync_folders", status="running")
        self.assertTrue(mail_bootstrap.needed(False, True))
        mail_bootstrap.start(dict(initialization_needed=True))
        self.tasks.pop()()
        self.mail.list_mailboxes.assert_called_once()
        self.mail.client.search.assert_not_called()
        pipeline._set_fetch_state(True, "fetch_all")
        pipeline._set_fetch_state(True, "sync_folders", error="inbox error")
        pipeline._set_fetch_state(False, "sync_folders", error="inbox error")
        self.assertEqual(sync.api_fetch_all(resume=True)["operation"], "fetch_all")
        self.tasks.pop()()
        self.mail.client.search.assert_called_once()

    def test_scheduler_and_desktop_share_interrupted_recovery(self):
        db.save_sync_job("sync_folders", status="running")
        with patch.object(mailbox_jobs, "snapshot", return_value=self.account):
            self.assertTrue(mailbox_jobs._poll(self.account)["resumed"])
        with patch.object(server, "start_account_thread") as spawn:
            server.startup_init()
            spawn.assert_not_called()
        self.assertEqual(len(self.tasks), 1)
        self.tasks.pop()()
        self.mail.fetch_new.assert_not_called()
        self.mail.client.search.assert_not_called()
        self.mail.list_mailboxes.assert_called_once()

    def test_missing_body_remains_retryable_after_other_folders_finish(self):
        self.mail.client.search.return_value = [20]
        self.mail.client.fetch.return_value = {}
        mail_bootstrap.start(self.login)
        self.tasks.pop()()
        self.mail.list_mailboxes.assert_called_once()
        state = sync.api_fetch_status(check_inbox=True)
        self.assertTrue(state["resumable"] and state["error"])
        self.assertFalse(state["inbox_ready"])
        self.assertEqual(mail_bootstrap.resume_operation(), "fetch_all")

    def test_deferred_restore_is_durable_and_does_not_download(self):
        result = mail_bootstrap.start(dict(initialization_needed=False), defer=True)
        self.assertTrue(result["initialization_deferred"])
        self.assertFalse(result["initialization_started"] or self.tasks)
        pipeline._account_fetch_states.clear()
        with patch.object(server, "start_account_thread") as launch:
            server.startup_init()
            launch.assert_not_called()
        self.assertEqual(system_settings.public_config()["accounts"][0]["sync_phase"], "deferred")
        self.assertEqual(sync.api_fetch_status()["phase"], "deferred")
        with patch.object(mail_idle, "ensure") as listeners, patch.object(mailbox_jobs._executor, "submit") as submit:
            mailbox_jobs.poll_all(force=False, catch_up=True)
            listeners.assert_called_once_with({})
            submit.assert_not_called()
        with patch.object(mailbox_jobs, "snapshot", return_value=self.account):
            self.assertTrue(mailbox_jobs._poll(self.account)["deferred"])
        with self.assertRaises(HTTPException) as caught:
            sync.api_poll()
        self.assertEqual(caught.exception.status_code, 409)
        self.mail.fetch_new.assert_not_called()
        self.assertEqual(mail_bootstrap.resume_operation(), "poll")
        staged = self.root / "staged.db"
        with use(dict(self.account, DB_PATH=str(staged))):
            db.init_db()
        system_settings._install_restored(str(staged), None, str(self.root / "no-companion"))
        self.assertEqual(sync.api_fetch_status()["phase"], "deferred")
        self.assertEqual(sync.api_fetch_all(resume=True)["operation"], "fetch_all")
        self.tasks.pop()()
        self.assertEqual(sync.api_fetch_status()["phase"], "completed")

    def test_first_readable_message_arrives_before_folders(self):
        uid = db.upsert_email(dict(uid=11, subject="unfinished", status="inbox"))
        with db.conn() as connection:
            connection.execute("UPDATE emails SET processing_complete=0 WHERE id=?", (uid,))
        self.assertFalse(sync.api_fetch_status(check_inbox=True)["inbox_ready"])
        self.mail.client.search.return_value = [11, 12]
        self.mail.client.fetch.side_effect = lambda ids, fields: {i: {b"BODY[]": b"fixture"} for i in ids}
        seen = []
        def store(mail, item, raw, history_rank, *, flags):
            self.assertIsNone(flags)
            seen.append(item)
            db.upsert_email(dict(uid=item, subject="readable", status="inbox"))
            state = sync.api_fetch_status(check_inbox=True)
            self.assertTrue(state["running"] and state["inbox_ready"])
            self.mail.list_mailboxes.assert_not_called()
            return {"status": "inbox"}
        with patch.object(pipeline, "process_message", side_effect=store):
            mail_bootstrap.start(self.login)
            self.tasks.pop()()
        self.assertEqual(seen, [12, 11])
        self.mail.list_mailboxes.assert_called_once()


if __name__ == "__main__":
    unittest.main()
