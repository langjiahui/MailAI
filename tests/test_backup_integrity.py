"""Offline recovery contracts. No mailbox or network access."""
import asyncio
import json
import os
from pathlib import Path
import shutil
from types import SimpleNamespace
import sys
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import automatic_backup, config, db, mail_output, portable_backup as portable, system_settings as settings
from app.mail_time import local_day
from test_mail_import import apply, count, fixture, imp, message, scan, upload


class BackupIntegrityTests(unittest.TestCase):
    def setUp(self):
        self.root, account = self.enterContext(fixture())
        self.enterContext(account('work'))
        self.raw = Path(config.RAW_DIR)
        self.raw.mkdir(exist_ok=True)

    def add(self, uid, stamp='2026-01-03T10:45:00'):
        path = self.raw / f'{uid}.eml'
        path.write_bytes(message(f'mail-{uid}'))
        with db.conn() as c:
            c.execute("""INSERT INTO emails(uid,folder,message_id,subject,date,created_at,raw_path)
                         VALUES(?,'INBOX',?,'example',?,?,?)""",
                      (uid, f'<mail-{uid}>', stamp, stamp, str(path)))
        return path

    def test_incomplete_backup_is_never_published(self):
        raw = self.add(1)
        valid = settings.create_backup()['filename']
        raw.unlink()
        for automatic in (False, True):
            with self.assertRaisesRegex(ValueError, '缺少邮件原文'):
                settings.create_backup(automatic=automatic)
        self.assertEqual([i['filename'] for i in settings.list_backups()], [valid])
        self.assertFalse(list((self.root / 'backups').glob('*.part')))
        self.assertTrue(settings.create_backup(include_raw=False)['ok'])
        raw.write_bytes(message())
        with patch.object(zipfile.ZipFile, 'testzip', return_value='raw/1.eml'):
            with self.assertRaisesRegex(ValueError, '校验失败'):
                settings.create_backup()

    def test_cleanup_scope_and_repairing_a_damaged_mailbox(self):
        import hashlib
        original = self.add(1)
        other = self.add(2)
        complete = settings.create_backup()['filename']
        other.unlink()
        expected = hashlib.sha256(original.read_bytes()).hexdigest()
        for protected in ({1:'0'*64}, {2:expected}, {999:expected}):
            with self.assertRaises(ValueError):
                settings.create_backup(cleanup_hashes=protected)
        copy = settings.create_backup(cleanup_hashes={1:expected})
        self.assertTrue(copy['filename'].endswith('-partial.zip'))
        self.assertEqual((copy['missing_raw_messages'], copy['verified_cleanup_messages']), (1,1))
        self.assertEqual(db.get_email(2)['raw_path'], str(other))
        result = settings.restore_backup(complete)
        self.assertTrue(other.is_file())
        self.assertTrue(result['safety_backup'].endswith('-partial.zip'))
        settings.restore_backup(copy['filename'])
        self.assertIsNone(db.get_email(2)['raw_path'])
        self.assertEqual(hashlib.sha256(original.read_bytes()).hexdigest(),expected)

    def test_mixed_archive_and_inert_restores(self):
        self.add(81)
        token = imp.create(expected_files=2, auto_import=True)['token']
        for name in ('a','b'):
            upload(token, f'Foxmail/{name}.eml', message(name))
        self.assertEqual(scan(token)['imported'], 2)
        expected = {m['message_id']:Path(m['raw_path']).read_bytes() for m in self.mail()}
        with db.conn() as c:
            c.execute("""INSERT INTO trash_tombstones(account,host,folder,uid,raw_path,created_at)
                         VALUES(?,?,'Trash',4,?,0)""", (config.IMAP_USER, config.IMAP_HOST, str(self.raw/'1.eml')))
            c.execute("INSERT INTO runtime_settings(key,value) VALUES('server_cleanup_automation',?)",
                      (json.dumps(dict(enabled=True, status='scheduled', next_run='2000-01-01')),))
            c.execute("INSERT INTO outbox(token,payload,status,due_at,created_at,updated_at) VALUES('q','{}','queued','','','')")
        local = settings.create_backup()
        package = portable.stored_path(portable.create()['filename'])
        for step in (lambda:settings.restore_backup(local['filename']), lambda:portable.restore_current(package)):
            self.assertTrue(step()['ok'])
            self.assertEqual({m['message_id']:Path(m['raw_path']).read_bytes() for m in self.mail()}, expected)
            with db.conn() as c:
                self.assertFalse(c.execute("SELECT 1 FROM trash_tombstones WHERE state='pending' OR raw_path<>''").fetchone())
                self.assertFalse(c.execute("SELECT 1 FROM runtime_settings WHERE key='server_cleanup_automation'").fetchone())
                self.assertEqual(c.execute("SELECT status FROM outbox WHERE token='q'").fetchone()[0], 'unknown')
        self.assertTrue(all(row['uid'] == -row['id'] for row in self.mail()))

    def mail(self):
        with db.conn() as c:
            return list(c.execute("SELECT id,uid,message_id,raw_path FROM emails"))

    def test_interrupted_swap_rolls_back_on_startup(self):
        original = self.add(5)
        before = original.read_bytes()
        journal = settings._rollback_directory()
        journal.mkdir()
        settings._copy_database(config.DB_PATH, str(journal/'rollback.db'))
        os.replace(self.raw, journal/'previous')
        self.raw.mkdir()
        original.write_bytes(b'wrong raw')
        with db.conn() as c:
            c.execute('DELETE FROM emails')
        db.init_db()
        self.assertEqual(count(), 1)
        self.assertEqual(original.read_bytes(), before)
        self.assertFalse(journal.exists())
        db.init_db()
        self.assertEqual(count(), 1)

    def test_local_day_and_selection_scope(self):
        stamp = '2026-01-01T23:33:00Z'
        day = local_day(stamp).isoformat()
        selected = self.add(1, stamp)
        self.add(2, '2025-12-01')
        with db.conn() as c:
            imp._table(c)
            c.execute("INSERT INTO drafts(subject) VALUES('out-of-scope-private')")
            c.execute("INSERT INTO draft_attachment_files VALUES(1,'secret','out-of-scope-private')")
            c.execute("INSERT INTO sent_messages(subject) VALUES('out-of-scope-private')")
            c.execute("INSERT INTO outbox(token,payload,status,due_at,created_at,updated_at) VALUES('x','out-of-scope-private','queued','','','')")
            c.execute("INSERT INTO mail_client_fingerprints(email_id,raw_path) VALUES(2,'out-of-scope-private')")
        package = portable.stored_path(portable.create(since=day, until=day)['filename'])
        with zipfile.ZipFile(package) as z:
            self.assertNotIn('companion.sqlite3',z.namelist())
            self.assertNotIn(b'out-of-scope-private',z.read('mailai.db'))
            self.assertEqual(len([n for n in z.namelist() if n.startswith('objects/')]), 1)
        local = settings.create_backup()['filename']
        original = selected.read_bytes()
        selected.write_bytes(b'changed')
        result = settings.restore_backup(local,repair_existing=True,start_date=day,end_date=day)
        self.assertEqual(result['restored_count'], 1)
        self.assertEqual(Path(db.get_email(1)['raw_path']).read_bytes(), original)
        with db.conn() as c:
            self.assertEqual(c.execute("SELECT COUNT(*) FROM drafts").fetchone()[0], 1)

    def test_limits_and_unicode_stream(self):
        from app.web.routes.system import api_inspect_portable_backup
        self.add(1)
        for field in ('MAX_ARCHIVE_SIZE', 'MAX_FILES', 'MAX_EXPANDED_SIZE'):
            with patch.object(portable, field, 1), self.assertRaises(ValueError):
                portable.create()
            self.assertEqual(portable.list_stored(), [])
        password = ' 空格和中文  迁移数据☘️  '
        prefix = password.encode()
        path = Path(portable.stored_path(portable.create(password=password)['filename']))
        class Request:
            headers = {'x-migration-prefix':str(len(prefix))}
            async def stream(self):
                yield prefix[:3]
                yield prefix[3:] + path.read_bytes()
        result = asyncio.run(api_inspect_portable_backup(Request(), ''))
        self.assertEqual(result['content']['emails'], 1)
        self.assertEqual(Path(portable.staged_path(result['import_token'])).read_bytes(), path.read_bytes())
        self.assertTrue(portable.restore_staged(result['import_token'], password=password)['ok'])

    def test_portable_upload_space_guard_and_cleanup(self):
        from fastapi import HTTPException
        from app.web.routes.system import api_inspect_portable_backup
        class Request:
            async def stream(self):
                if self.headers:
                    raise AssertionError('Insufficient space should fail before upload')
                yield b'chunk'
        for headers in ({'content-length': '300'}, {}):
            request = Request()
            request.headers = headers
            with patch.object(shutil, 'disk_usage', return_value=SimpleNamespace(free=0)), self.assertRaises(HTTPException) as error:
                asyncio.run(api_inspect_portable_backup(request, ''))
            self.assertIn('空间不足', error.exception.detail)
            self.assertFalse(list(Path(config.DATA_DIR, 'imports').iterdir()))

    def test_new_portable_records_are_account_scoped(self):
        self.add(1)
        filename = portable.create()['filename']
        from app.account_context import use
        with use(dict(ACCOUNT_ID='other', IMAP_USER='different@example.test', IMAP_HOST=config.IMAP_HOST)):
            self.assertEqual(portable.list_stored(), [])
            with self.assertRaises(FileNotFoundError):
                portable.delete_stored(filename)
        self.assertTrue(Path(portable.stored_path(filename)).is_file())

    def test_large_account_and_space_guard(self):
        self.add(1)
        self.assertIsNone(automatic_backup.MAX_SOURCE_BYTES)
        account = dict(user=config.IMAP_USER, host=config.IMAP_HOST,
                       db_path=config.DB_PATH, raw_dir=config.RAW_DIR, visible=True)
        key = settings._account_key(config.IMAP_HOST, config.IMAP_USER)
        with patch.object(settings, '_load_registry', return_value={'accounts':{key:account}}), \
                patch.object(automatic_backup, '_source_bytes',return_value=3*1024**3):
            with patch.object(shutil,'disk_usage', return_value=SimpleNamespace(free=0)):
                automatic_backup.run_due()
                self.assertEqual(automatic_backup.problem(key)[0], 'space')
                self.assertFalse(automatic_backup._automatic_files(key))
            with patch.object(automatic_backup,'RETRY_SECONDS',0), \
                    patch.object(shutil,'disk_usage', return_value=SimpleNamespace(free=10**10)):
                automatic_backup.run_due()
            self.assertEqual(len(automatic_backup._automatic_files(key)),1)
            self.assertFalse(automatic_backup.problem(key)[0])

    def test_eml_available_without_preview(self):
        raw = self.add(1)
        with patch.object(mail_output,'MAX_DOCUMENT',2):
            result = mail_output.preview(1)
            self.assertTrue(result['raw_only'])
            self.assertEqual(result['original_revision'],mail_output.original_revision(raw))

    def test_scan_resume_and_commit_receipts(self):
        token = imp.create()['token']
        upload(token, 'Inbox.mbox', b''.join(b'From sender Mon Jan 1 00:00:00 2024\n' +
               message(f'msg{i}', attachment=False).replace(b'\r\n',b'\n') + b'\n' for i in range(110)))
        real = imp.signature
        seen = 0
        def stop(*args):
            nonlocal seen
            seen += 1
            if seen == 101:
                imp._update(token, cancel=True)
            return real(*args)
        with patch.object(imp, 'signature', side_effect=stop):
            self.assertEqual(scan(token)['state'], 'paused')
        with patch.object(imp, 'signature', wraps=real) as calls:
            self.assertEqual(scan(token)['new'], 110)
            self.assertLessEqual(calls.call_count,10)
        insert = imp._insert
        def pause(*args):
            result = insert(*args)
            if args[2]['key'] == '00000104.eml':
                imp._update(token,cancel=True)
            return result
        with patch.object(imp, '_insert', side_effect=pause):
            self.assertEqual(apply(token)['imported'],105)
        with patch.object(imp, '_insert', wraps=insert) as writes:
            self.assertEqual(apply(token)['imported'],110)
            self.assertEqual(writes.call_count,5)

    def test_anonymous_batch_keeps_distinct_bodies_without_rescanning(self):
        token = imp.create(auto_import=True)['token']
        for i in range(30):
            upload(token, f'{i}.eml', message(None, f'body-{i}', attachment=False))
        self.assertEqual(scan(token)['imported'], 30)
        with db.conn() as c:
            self.assertEqual(imp._candidate(c, token, '', 'other', 'new'), (False, False))
            with patch.object(imp.os, 'stat', side_effect=AssertionError('rescanned existing originals')):
                self.assertEqual(imp._candidate(c, token, '', 'different', 'new'), (False, False))
        duplicate = imp.create(auto_import=True)['token']
        upload(duplicate, 'repeat.eml', message(None, 'body-1', attachment=False))
        self.assertEqual(scan(duplicate)['duplicates'], 1)
        self.assertEqual(count(), 30)

    def test_lost_final_write_preserves_retry_and_no_rescan(self):
        token = imp.create()['token']
        upload(token, 'mail.eml',message('last'))
        scan(token)
        write = imp._write
        def interrupt(job):
            if job['state']=='completed':
                raise OSError('lost final write')
            write(job)
        with patch.object(imp,'_write',side_effect=interrupt), self.assertRaises(OSError):
            apply(token)
        self.assertTrue((imp._path(token)/'messages'/'00000000.eml').exists())
        with patch.object(imp, '_parse_exported', side_effect=AssertionError('reparsed committed mail')):
            self.assertEqual(apply(token)['state'],'completed')
        self.assertEqual(count(),1)
        with db.conn() as c:
            c.executemany("INSERT INTO emails(uid,message_id) VALUES(?,?)",((i, f'other{i}') for i in range(10000)))
            ticks = []
            c.set_progress_handler(lambda:ticks.append(1), 100)
            try:
                self.assertEqual(imp._candidate(c, token,'new','missing','none'),(False,False))
            finally:
                c.set_progress_handler(None,0)
            self.assertLess(len(ticks),10)


if __name__ == '__main__':
    unittest.main()
