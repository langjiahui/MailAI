"""Incremental history, transport parts, and non-destructive date merges."""
import asyncio
from io import BytesIO
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import automatic_backup as auto, backup_volumes as volumes, config, db
from app import incremental_backup as inc, portable_backup as portable, system_settings as settings
from test_mail_import import fixture, message


class BackupSeriesTest(unittest.TestCase):
    def setUp(self):
        self.root, account = self.enterContext(fixture())
        self.enterContext(account('work'))
        self.raw = Path(config.RAW_DIR)
        self.raw.mkdir(exist_ok=True)
        self.backups = self.root / 'backups'

    def add(self, n, *, mid=True, day='2026-01-01'):
        path = self.raw / f'{n}.eml'
        path.write_bytes(message(f'mail-{n}' if mid else None, f'distinct-{n}'))
        with db.conn() as c:
            c.execute("""INSERT INTO emails(uid,folder,subject,message_id,date,raw_path)
                         VALUES(?,'INBOX',?,?,?,?)""",
                      (n, f'old {n}', f'<mail-{n}>' if mid else None, day, str(path)))
        return path

    def test_manual_and_automatic_families_are_independent(self):
        a = self.add(1)
        first = settings.create_backup(incremental=True)
        self.assertFalse(first['incremental'])
        periodic = settings.create_backup(automatic=True)
        self.assertFalse(periodic['incremental'])
        delta = settings.create_backup(incremental=True)
        self.assertTrue(delta['incremental'])
        self.assertEqual(delta['reused'], 1)
        with self.assertRaises(ValueError):
            settings.delete_backup(first['filename'])
        settings.delete_backup(periodic['filename'])
        with inc.standalone(self.backups / delta['filename']) as path, zipfile.ZipFile(path) as archive:
            self.assertEqual(archive.read('raw/1.eml'), a.read_bytes())
        self.assertFalse(settings.create_backup()['incremental'])
        settings.delete_backup(delta['filename'])
        settings.delete_backup(first['filename'])

    def test_reopen_after_interrupted_merge(self):
        import json
        a = self.add(1)
        journal = settings._rollback_directory()
        journal.mkdir()
        settings._copy_database(config.DB_PATH, str(journal / 'rollback.db'))
        added = self.raw / 'merged-0123456789'
        added.mkdir()
        (added / 'new.eml').write_bytes(b'temporary')
        (journal / 'additions.json').write_text(json.dumps([[added.name,added.stat().st_ino]]))
        self.add(2)
        db.init_db()
        self.assertTrue(a.is_file())
        self.assertFalse(added.exists())
        self.assertIsNone(db.get_email(2))
        db.init_db()
        self.assertTrue(db.get_email(1))

    def test_incremental_changes_and_retention(self):
        a = self.add(1)
        b = self.add(2)
        a_bytes = a.read_bytes()
        key = settings._account_key(config.IMAP_HOST, config.IMAP_USER)
        account = dict(host=config.IMAP_HOST, user=config.IMAP_USER, db_path=config.DB_PATH, raw_dir=config.RAW_DIR)
        def run():
            with patch.object(auto, 'INTERVAL_SECONDS', 0), patch.object(settings, '_load_registry', return_value={'accounts':{key:account}}):
                auto.run_due()
            self.assertEqual(auto.problem(key)[0], '')
            return max(auto._automatic_files(key))
        first = run()
        stamp = b.stat().st_mtime_ns
        b.write_bytes(b.read_bytes().replace(b'old', b'new'))
        os.utime(b, ns=(stamp, stamp))
        b_bytes = b.read_bytes()
        self.add(3)
        second = run()
        self.assertTrue(second.name.endswith('-delta-auto.zip'))
        with zipfile.ZipFile(second) as z:
            self.assertIn('raw/2.eml', z.namelist())
            self.assertNotIn('raw/1.eml', z.namelist())
            self.assertIn('raw/3.eml', z.namelist())
        with self.assertRaises(ValueError):
            settings.delete_backup(first.name)
        with db.conn() as c:
            c.execute('DELETE FROM emails WHERE uid=3')
        (self.raw / '3.eml').unlink()
        third = run()
        run()
        self.assertEqual(len(auto._automatic_files(key)), 3)
        self.assertFalse(first.exists())
        with inc.standalone(third) as exported, zipfile.ZipFile(exported) as z:
            self.assertEqual(z.read('raw/1.eml'), a_bytes)
            self.assertEqual(z.read('raw/2.eml'), b_bytes)
            self.assertNotIn('raw/3.eml', z.namelist())
        a.write_bytes(b'live')
        b.write_bytes(b'live')
        settings.restore_backup(third.name)
        self.assertEqual((a.read_bytes(), b.read_bytes()), (a_bytes, b_bytes))
        run()
        run()
        self.assertFalse(list(self.backups.glob('*.base')))
        self.assertEqual(len(auto._automatic_files(key)), 3)

    def test_missing_or_changed_dependency_is_not_restored(self):
        a = self.add(1)
        first = settings.create_backup(automatic=True)
        second = settings.create_backup(automatic=True)
        self.assertEqual(second['reused'], 1)
        base = self.backups / first['filename']
        a.write_bytes(b'keep')
        base.unlink()
        with self.assertRaises(ValueError):
            settings.restore_backup(second['filename'])
        with zipfile.ZipFile(base, 'w') as z:
            z.writestr('raw/1.eml', b'changed')
        with self.assertRaisesRegex(ValueError, '校验失败'):
            settings.restore_backup(second['filename'])
        self.assertEqual(a.read_bytes(), b'keep')
        self.assertEqual(len(settings.list_backups()), 2)

    def test_encrypted_volumes_end_to_end(self):
        from app.web.routes.system import api_inspect_portable_backup
        raw = self.add(1)
        payload = raw.read_bytes()
        password = '中文迁移密码 123456789'
        prefix = password.encode()
        with patch.object(volumes, 'VOLUME_SIZE', 8192):
            result = portable.create(password=password)
        parts = result['volumes']
        self.assertGreater(len(parts), 1)
        path = Path(portable.stored_path(result['filename']))
        self.assertEqual(portable.list_stored()[0]['volumes'], parts)
        self.assertTrue(all(x['size']<=8192 for x in parts))
        self.assertTrue(portable.inspect(path, password=password)['encrypted'])
        with self.assertRaises(ValueError):
            portable.inspect(path, password='wrong')
        export = volumes.save_as(path, self.root)
        self.assertEqual(volumes.parts(export['path']), parts)
        with self.assertRaises(ValueError):
            volumes.save_as(path, self.root)
        data = prefix + b''.join((path / x['filename']).read_bytes() for x in parts)
        class Request:
            headers = {'x-migration-prefix':str(len(prefix)), 'x-migration-volumes':'1','content-length':str(len(data))}
            async def stream(self):
                yield data[:2]
                for i in range(2, len(data), 1367):
                    yield data[i:i+1367]
        staged = asyncio.run(api_inspect_portable_backup(Request(), ''))
        self.assertEqual(staged['content']['emails'], 1)
        raw.write_bytes(b'newer')
        self.assertTrue(portable.restore_staged(staged['import_token'], password=password)['ok'])
        self.assertEqual(Path(db.get_email(1)['raw_path']).read_bytes(), payload)
        portable.delete_stored(result['filename'])
        self.assertFalse(path.exists())
        self.assertTrue(Path(export['path']).exists())

    def test_invalid_sets_never_reach_restore(self):
        self.add(1)
        with patch.object(volumes,'VOLUME_SIZE', 8192):
            sets = [portable.create() for _ in range(2)]
        def files(item):
            return [(self.backups / item['filename'] / part['filename']).read_bytes() for part in item['volumes']]
        a, b = map(files, sets)
        mutated = a[0][:-1]+bytes([a[0][-1]^1])
        for parts in (a[1:], a[:-1], [a[0]]+a, [mutated]+a[1:], [b[0]]+a[1:], a+[b'x']):
            with self.assertRaises(ValueError):
                reader = volumes.Receiver(BytesIO())
                for data in parts:
                    reader.write(data)
                reader.finish()
        (self.backups / sets[0]['filename'] / sets[0]['volumes'][0]['filename']).unlink()
        with self.assertRaises(ValueError):
            portable.restore_current(self.backups / sets[0]['filename'])
        self.assertEqual(db.get_email(1)['subject'],'old 1')

    def test_date_selections_never_replace_local_state(self):
        a = self.add(1)
        b = self.add(2)
        expected = b.read_bytes()
        self.add(3, mid=False)
        self.add(4, mid=False)
        self.add(5,day='2025-12-31')
        with db.conn() as c:
            c.execute("INSERT INTO todos(email_id,title) VALUES(2,'keep task')")
            c.execute("INSERT INTO mail_tags(name) VALUES('red')")
            c.execute("INSERT INTO email_tags VALUES(2,1)")
            c.execute("UPDATE emails SET pending_action='delete',notification_sent=0 WHERE id=2")
        selected = portable.stored_path(portable.create(since='2026-01-01')['filename'])
        full = portable.stored_path(portable.create()['filename'])
        local = settings.create_backup()['filename']
        a.write_bytes(b'new local original')
        b.unlink()
        with db.conn() as c:
            c.execute('DELETE FROM emails WHERE id IN (2,4,5)')
            c.execute("DELETE FROM todos")
            c.execute("DELETE FROM email_tags")
            c.execute("UPDATE emails SET is_favorite=1,subject='current',pending_action='move' WHERE id=1")
            c.execute("INSERT INTO emails(uid,folder,subject,message_id,date) VALUES(2,'INBOX','UID reused','<later>','2026-01-02')")
            c.execute("INSERT INTO drafts(subject) VALUES('keep draft')")
        before = db.get_email(1)
        result = portable.restore_current(selected)
        self.assertEqual((result['mode'],result['emails'],result['duplicates']), ('merge',2,2))
        self.assertTrue((self.backups / result['safety_backup']).is_file())
        for repeat in (portable.restore_current(selected), portable.restore_current(full, since='2026-01-01'),
                       settings.restore_backup(local, start_date='2026-01-01', end_date='2026-01-01')):
            self.assertEqual((repeat['mode'], repeat['emails'],repeat['duplicates']), ('merge',0,4))
        self.assertEqual(a.read_bytes(), b'new local original')
        self.assertEqual(db.get_email(1), before)
        with db.conn() as c:
            self.assertEqual(c.execute('SELECT COUNT(*) FROM emails').fetchone()[0],5)
            self.assertEqual(c.execute('SELECT subject FROM drafts').fetchone()[0],'keep draft')
            self.assertEqual(c.execute('SELECT subject FROM emails WHERE uid=2').fetchone()[0],'UID reused')
            row = c.execute("SELECT * FROM emails WHERE message_id='<mail-2>'").fetchone()
            self.assertLess(row['uid'],0)
            self.assertFalse(row['pending_action'])
            self.assertEqual(row['notification_sent'],1)
            self.assertEqual(Path(row['raw_path']).read_bytes(), expected)
            self.assertEqual(c.execute("SELECT email_id FROM todos WHERE title='keep task'").fetchone()[0],row['id'])
            self.assertEqual(c.execute("SELECT email_id FROM email_tags").fetchone()[0],row['id'])

    def test_failed_merge_keeps_mail_and_originals(self):
        a = self.add(1)
        self.add(2)
        path = portable.stored_path(portable.create(until='2026-01-02')['filename'])
        with db.conn() as c:
            c.execute('DELETE FROM emails WHERE uid=2')
        before = a.read_bytes()
        copy = settings._copy_database
        def fail(src, dst):
            if src.endswith('merged.db') and dst == config.DB_PATH:
                raise OSError('commit failure')
            copy(src,dst)
        with patch.object(settings,'_copy_database',side_effect=fail),self.assertRaises(OSError):
            portable.restore_current(path)
        self.assertEqual(a.read_bytes(),before)
        self.assertFalse(list(self.raw.glob('merged-*')))
        self.assertIsNone(db.get_email(2))
        self.assertEqual(portable.restore_current(path)['emails'],1)

    def test_anonymous_cache_and_original_match_without_losing_distinct_bodies(self):
        first = self.add(1, mid=False)
        second = self.add(2, mid=False)
        with db.conn() as c:
            c.execute("UPDATE emails SET subject='same',body_text='shared preview'")
        cache = portable.stored_path(portable.create(since='2026-01-01', include_raw=False)['filename'])
        complete = portable.stored_path(portable.create(since='2026-01-01')['filename'])
        result = portable.restore_current(cache)
        self.assertEqual((result['emails'],result['duplicates']), (0, 2))
        with db.conn() as c:
            c.execute("DELETE FROM emails WHERE uid=2")
        result = portable.restore_current(complete)
        self.assertEqual((result['emails'],result['duplicates']), (1, 1))
        with db.conn() as c:
            rows = [Path(x[0]).read_bytes() for x in c.execute('SELECT raw_path FROM emails ORDER BY id')]
            self.assertEqual(rows, [first.read_bytes(),second.read_bytes()])
            c.execute("DELETE FROM emails WHERE uid<>1")
        single = portable.stored_path(portable.create(since='2026-01-01')['filename'])
        with db.conn() as c:
            c.execute("UPDATE emails SET raw_path=NULL WHERE uid=1")
        result = portable.restore_current(single)
        self.assertEqual((result['emails'],result['duplicates']), (0, 1))
        self.assertIsNone(db.get_email(1)['raw_path'])


if __name__=='__main__':
    unittest.main()
