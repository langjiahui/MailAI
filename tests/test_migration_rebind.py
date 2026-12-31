"""Offline originals, identity and storage tests for post-migration synchronization."""
import hashlib
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import db, mail_originals, parser, pipeline, portable_backup, system_settings
from app.account_context import use


def message(token='one', body='example'):
    mid = f'Message-ID: <{token}@example.test>\r\n' if token else ''
    return (f'{mid}From: one@example.test\r\nTo: two@example.test\r\n'
            f'Subject: Test\r\nDate: Sun, 1 Nov 2026 12:00:00 +0000\r\n\r\n{body}\r\n').encode()


class MigrationRebind(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.root = self.home / 'raw'
        self.root.mkdir()
        self.enterContext(use(dict(ACCOUNT_ID='migration', DB_PATH=str(self.home/'fixture.db'),
                                   RAW_DIR=str(self.root), DATA_DIR=str(self.home), INBOX_FOLDER='INBOX',
                                   IMAP_USER='two@example.test', IMAP_HOST='imap.example.test')))
        db.init_db()

    def store(self, uid, data, folder='INBOX'):
        parsed = parser.parse_message(uid, data, folder=folder)
        parsed.update(folder=folder, _purge_digest=hashlib.sha256(data).hexdigest())
        return db.upsert_email(parsed)

    def files(self):
        return [p for p in self.root.rglob('*') if p.is_file()]

    def restore(self):
        password = 'temporary offline backup'
        backup = portable_backup.create(password=password)
        portable_backup.restore_current(portable_backup.stored_path(backup['filename']), password=password)

    def test_shared_inbox_and_folder_reuse_without_rewriting(self):
        data = message()
        first = self.store(1, data)
        second = self.store(1, data, 'Sent')
        db.set_mail_state(first, is_starred=True)
        self.restore()
        original, = self.files()
        self.assertEqual(original.name, hashlib.sha256(data).hexdigest())
        self.assertEqual(self.store(2, data), first)
        self.assertEqual(pipeline._store_folder_message('Sent', 'sent', 55, data, ['\\Seen']), second)
        self.assertEqual(self.files(), [original])
        self.assertEqual(db.get_email(first)['is_starred'], 1)
        self.assertEqual(db.get_email(second)['is_read'], 1)
        for row_id in [first, second]:
            row = db.get_email(row_id)
            self.assertEqual(row['is_local_archive'], 0)
            self.assertEqual(row['raw_path'], str(original))
        self.assertEqual(original.read_bytes(), data)
        system_settings.create_backup(include_raw=True)

    def test_same_id_different_original_and_no_id(self):
        one = self.store(1, message(body='one'))
        two = self.store(2, message(body='two'))
        anonymous = self.store(3, message(''))
        self.restore()
        self.assertEqual(self.store(10, message(body='two')), two)
        self.assertEqual(self.store(20, message('')), anonymous)
        new = self.store(30, message(body='new'))
        self.assertNotIn(new, [one, two])
        self.assertEqual(db.get_email(one)['is_local_archive'], 1)
        self.assertEqual(Path(db.get_email(one)['raw_path']).read_bytes(), message(body='one'))
        self.assertEqual(len(self.files()), 4)

    def test_local_string_id_cannot_bind_or_advance_imap_cursor(self):
        old = self.store(1, message())
        self.restore()
        local = db.upsert_email(dict(uid='local-message', message_id='<one@example.test>', arrival_kind='history'))
        self.assertNotEqual(local, old)
        self.assertEqual(db.get_email(old)['is_local_archive'], 1)
        self.assertEqual(db.folder_uids('INBOX', processed_only=True), set())
        self.assertEqual(db.legacy_inbox_boundary('INBOX'), 0)
        self.assertEqual(db.get_first_uid('INBOX'), 0)
        self.assertEqual(pipeline._InboxPriority().ceiling, 0)
        self.assertEqual(self.store(2, message()), old)

    def test_rollback_and_digest_checks(self):
        old = self.store(1, message())
        self.restore()
        obj, = self.files()
        with db.conn() as c:
            c.execute("""CREATE TRIGGER fixture_abort BEFORE UPDATE OF uid ON emails
                        BEGIN SELECT RAISE(ABORT, 'fixture'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.store(2, message())
        self.assertEqual(self.files(), [obj])
        self.assertEqual(db.get_email(old)['uid'], -old)
        obj.write_bytes(message(body='damaged'))
        saved = parser.parse_message(3, message())['raw_path']
        self.assertNotEqual(Path(saved), obj)
        self.assertEqual(Path(saved).read_bytes(), message())
        self.assertEqual(obj.read_bytes(), message(body='damaged'))

    def test_protected_archives_and_uid_reuse(self):
        old = self.store(10, message())
        with db.conn() as c:
            c.execute("UPDATE emails SET uid=-id,is_local_archive=1,status='local_archive' WHERE id=?", (old,))
        new = self.store(10, message(body='new'))
        self.assertNotEqual(new, old)
        self.assertEqual(Path(db.get_email(old)['raw_path']).read_bytes(), message())
        self.assertEqual(Path(db.get_email(new)['raw_path']).read_bytes(), message(body='new'))
        self.assertNotEqual(self.store(11, message()), old)
        self.assertEqual(db.get_email(old)['is_local_archive'], 1)

    def test_staged_large_original_released_only_when_unreferenced(self):
        data = message()
        old = self.store(10, data)
        self.restore()
        staged = self.root / ('automatic-' + 'f'*32 + '.eml')
        staged.write_bytes(data)
        row = dict(uid=11, folder='INBOX', raw_path=str(staged), message_id=db.get_email(old)['message_id'])
        with db.conn() as c:
            c.execute("INSERT INTO emails(uid,folder,raw_path) VALUES(1,'Shared',?)", (str(staged),))
        self.assertEqual(db.upsert_email(row), old)
        self.assertTrue(staged.exists())
        with db.conn() as c:
            c.execute("DELETE FROM emails WHERE folder='Shared'")
            c.execute('UPDATE emails SET uid=-id,is_local_archive=1 WHERE id=?', (old,))
        self.assertEqual(db.upsert_email(row), old)
        self.assertFalse(staged.exists())
        self.assertEqual(Path(db.get_email(old)['raw_path']).read_bytes(), data)

    def legacy(self):
        data = message()
        uid = self.store(1, data)
        main = Path(db.get_email(uid)['raw_path'])
        digest = hashlib.sha256(data).hexdigest()
        obj = self.root / 'objects' / digest[:2] / digest
        obj.parent.mkdir(parents=True)
        obj.write_bytes(data)
        return main, obj

    def test_legacy_store_keeps_paths_and_subsequent_uid_reuse_is_safe(self):
        main, obj = self.legacy()
        mail_originals.compact_legacy_copies()
        self.assertTrue(main.samefile(obj))
        with patch.object(mail_originals, '_digest', side_effect=AssertionError):
            mail_originals.compact_legacy_copies()
        new = parser.parse_message(1, message(body='different'))['raw_path']
        self.assertNotEqual(new, str(main))
        self.assertEqual(obj.read_bytes(), message())
        self.assertEqual(main.read_bytes(), message())

    def test_legacy_compaction_retains_active_references(self):
        main, obj = self.legacy()
        with db.conn() as c:
            c.execute("INSERT INTO emails(uid,folder,raw_path,is_local_archive) VALUES(-50,'Shared',?,1)",
                      (str(obj),))
        mail_originals.compact_legacy_copies()
        self.assertFalse(main.samefile(obj))

    def test_unavailable_hardlinks_are_safe(self):
        main, obj = self.legacy()
        with patch.object(os, 'link', side_effect=OSError('unavailable')):
            mail_originals.compact_legacy_copies()
        self.assertEqual(main.read_bytes(), message())
        self.assertEqual(obj.read_bytes(), message())

    def test_never_adopt_symlinks(self):
        main, obj = self.legacy()
        outside = self.home/'outside'
        obj.rename(outside)
        try:
            obj.symlink_to(outside)
        except OSError as exc:
            if getattr(exc, 'winerror', None) == 1314:
                self.skipTest('Windows requires a privilege for creating symlinks')
            raise
        self.assertEqual(Path(parser.parse_message(1, message())['raw_path']), main)
        mail_originals.compact_legacy_copies()
        self.assertTrue(obj.is_symlink())
        self.assertFalse(main.samefile(outside))


if __name__ == '__main__':
    unittest.main()
