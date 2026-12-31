"""Migration counts must be stable during interrupted and partial re-linking."""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import config, db, mail_list, portable_backup
from app.account_context import use
from app.web.routes.mail_read import api_mailbox_counts


class MigrationCounts(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.multiple(config, DATA_DIR=str(root), DB_PATH=str(root / 'mail.db'),
                                         RAW_DIR=str(root / 'raw'), IMAP_USER='move@example.test',
                                         IMAP_HOST='imap.example.test'))
        self.enterContext(use({'ACCOUNT_ID': 'transfer'}))
        self.target = dict(DB_PATH=str(root / 'target.db'), RAW_DIR=str(root / 'new-raw'))
        os.makedirs(config.RAW_DIR)
        db.init_db()
        with db.conn() as c:
            for i in range(1, 4):
                c.execute("""INSERT INTO emails(uid,folder,status,is_local_archive,message_id,created_at,date)
                             VALUES(?,?,'inbox',?,?,datetime('now'),'2026-12-15')""",
                          (i, 'INBOX' if i < 3 else 'LOCAL_IMPORT/archive', int(i == 3),
                           f'<{i}@example.test>'))

    def restore(self, *, populate_target=False, **opts):
        package = portable_backup.stored_path(portable_backup.create(**opts)['filename'])
        self.enterContext(patch.multiple(config, **self.target))
        db.init_db()
        if populate_target:
            with db.conn() as c:
                c.execute("""INSERT INTO emails(uid,folder,status,message_id,created_at)
                             VALUES(1,'Sent','sent','<keep@example.test>',datetime('now'))""")
        return portable_backup.restore_current(package)

    def check_counts(self, pending, local):
        counts = api_mailbox_counts()
        self.assertEqual(counts['totals']['inbox'], 3)
        self.assertEqual(counts['local']['inbox'], local)
        self.assertEqual(counts['pending_relinks'], {'inbox': pending} if pending else {})
        self.assertEqual(mail_list.page({'status': 'inbox'})['counts'], counts)

    def test_local_import_stays_additive_while_server_copies_are_matching(self):
        self.assertTrue(self.restore()['requires_resync'])
        self.check_counts(2, 3)
        db.upsert_email(dict(uid=101, folder='INBOX', message_id='<1@example.test>'))
        self.check_counts(1, 2)
        for operation, status in [('fetch_all','canceled'), ('poll','completed'), ('sync_folders','failed')]:
            db.save_sync_job(operation, status=status)
            db.init_db()
            self.check_counts(1, 2)
        # A successful complete scan makes unmatched copies local-only.
        db.save_sync_job('sync_folders', status='completed')
        self.check_counts(0, 2)

    def test_ranged_import_maps_source_ids_to_new_destination_ids(self):
        self.assertEqual(self.restore(since='2026-01-01', populate_target=True)['mode'], 'merge')
        with db.conn() as c:
            self.assertEqual(c.execute('SELECT min(id) FROM emails WHERE status=?', ('inbox',)).fetchone()[0], 2)
        self.check_counts(2, 3)
        db.upsert_email(dict(uid=102, message_id='<2@example.test>'))
        self.check_counts(1, 2)
        db.upsert_email(dict(uid=103, message_id='<1@example.test>'))
        self.check_counts(0, 1)


if __name__ == '__main__':
    unittest.main()
