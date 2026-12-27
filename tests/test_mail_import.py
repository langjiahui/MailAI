"""Offline client-mail import integrity, recovery and account-isolation checks."""
import mailbox
from io import BytesIO
import asyncio
import csv
import sys
import tempfile
import threading
from contextlib import contextmanager
from email.message import EmailMessage
from email import policy
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import config, db, mail_import as imp, parser
from app.account_context import use


def message(mid='old@example.test', body='历史邮件：请查收。', attachment=True):
    msg = EmailMessage()
    msg['From'] = '旧同事 <old@example.test>'
    msg['To'] = 'work@example.test'
    msg['Subject'] = '历史项目资料'
    msg['Date'] = 'Fri, 01 Jan 1993 09:30:00 +0800'
    if mid: msg['Message-ID'] = '<' + mid + '>'
    msg.set_content(body)
    if attachment: msg.add_attachment(b'\x00\xfforiginal attachment\r\n', maintype='application', subtype='octet-stream', filename='项目资料.bin')
    return msg.as_bytes(policy=policy.SMTP)


@contextmanager
def fixture():
    with tempfile.TemporaryDirectory() as root, patch.object(config, 'DATA_DIR', root):
        def account(name):
            return use(dict(ACCOUNT_ID=name, IMAP_USER=name+'@example.test',
                            DB_PATH=str(Path(root, name+'.db')), RAW_DIR=str(Path(root, name+'-raw'))))
        with account('work'): db.init_db()
        with account('personal'): db.init_db()
        yield Path(root), account


def upload(token, name, raw):
    key, target, name = imp.begin_upload(token, name)
    try:
        target.write_bytes(raw)
        return imp.finish_upload(token, key, name, len(raw))
    finally: imp.end_upload(token)


def scan(token):
    imp._update(token, phase='scan', state='scanning', cancel=False)
    imp._run(token, 'scan')
    return imp.status(token)


def apply(token):
    imp._update(token, phase='import', state='importing', cancel=False)
    imp._run(token, 'import')
    return imp.status(token)


def count():
    with db.conn() as c: return c.execute('SELECT COUNT(*) FROM emails').fetchone()[0]


def raises(function, *args):
    try: function(*args)
    except ValueError: return
    raise AssertionError('Expected invalid operation to fail')


def test_round_trip_and_dedup():
    with fixture() as (root, account), account('work'):
        from app.db import mail_tags
        tag=mail_tags.save_tag('导入自动标签')['id']
        mail_tags.save_rule('导入规则',[{'field':'subject','operator':'contains','value':'历史项目资料'}],[tag])
        raw = message()
        job = imp.create('Foxmail 历史', 3); token = job['token']
        upload(token, '收件箱/原件.eml', raw)
        # LF/CRLF and added transport headers must not duplicate an export.
        equivalent = b'Received: by export.example.test\n' + raw.replace(b'\r\n', b'\n')
        assert imp.signature(raw)[1] == imp.signature(equivalent)[1]
        upload(token, '收件箱/重复.EML', equivalent)
        boxpath = root/'sent.mbox'; box = mailbox.mbox(boxpath)
        box.add(BytesIO(message('sent@example.test'))); box.add(BytesIO(raw)); box.close()
        upload(token, '已发送.mbox', boxpath.read_bytes())
        result = scan(token)
        assert (result['found'], result['new'], result['duplicates'], result['failed']) == (4,2,2,0), result
        assert result['folder_count'] == 2
        assert {row['name']:row['count'] for row in result['folders']} == {'收件箱':1,'已发送':1}
        assert count() == 0, 'Preview must not insert mail'
        result = apply(token)
        assert result['state'] == 'completed' and result['imported'] == 2, result
        rows = db.list_emails(status='local_archive', days=365000)
        assert len(rows) == 2 and {r['folder'] for r in rows} == {'LOCAL_IMPORT/Foxmail 历史/收件箱','LOCAL_IMPORT/Foxmail 历史/已发送'}
        for row in rows:
            assert [label['id'] for label in row['tags']]==[tag], 'Imported mail runs the same arrival labeling rules'
            assert row['uid'] < 0 and row['is_local_archive'] == row['is_read'] == row['notification_sent'] == row['processing_complete'] == 1
            assert row['arrival_kind'] == 'history' and row['pending_action'] == ''
            assert '历史邮件' in row['body_text'] and row['date'].startswith('1993')
            assert parser.extract_attachment(row['raw_path'], 0)['payload'] == b'\x00\xfforiginal attachment\r\n'
            assert db.reconcile_folder(row['folder'], []) == 0
        assert not (imp._path(token)/'messages').exists(), 'Successful staging must be cleaned'
        repeated = imp.create()['token']; upload(repeated, 'again.eml', equivalent)
        assert scan(repeated)['new'] == 0 and imp.status(repeated)['duplicates'] == 1
        assert count() == 2
        # Same Message-ID, different body: retain both; absent ID also supported.
        changed = imp.create()['token']; upload(changed,'changed.eml',message(body='内容不同'))
        assert scan(changed)['new'] == 1; assert apply(changed)['imported'] == 1
        no_id = imp.create()['token']; raw_no_id = message(mid=None)
        upload(no_id,'no-id.eml',raw_no_id); assert scan(no_id)['new'] == 1; apply(no_id)
        no_id2 = imp.create()['token']; upload(no_id2,'same.eml',raw_no_id)
        assert scan(no_id2)['duplicates'] == 1
        with account('personal'):
            raises(imp.status, token)
            assert not imp.history() and count() == 0
            independent = imp.create()['token']; upload(independent,'own.eml',raw)
            assert scan(independent)['new'] == 1 and apply(independent)['imported'] == 1
        assert count() == 4, 'Import must stay in selected account'


def test_interruption_retry_and_live_dedup():
    with fixture() as (root, account), account('work'):
        token = imp.create()['token']
        upload(token,'1.eml',message('one')); upload(token,'2.eml',message('two'))
        scan(token)
        real_insert = imp._insert
        def stop_after_one(*args):
            result = real_insert(*args)
            assert count() == 1, 'A separate reader must see the commit before the next message'
            imp._update(token, cancel=True)
            return result
        imp._update(token, phase='import', state='importing', cancel=False)
        with patch.object(imp,'_insert',side_effect=stop_after_one): imp._run(token,'import')
        paused = imp.status(token)
        assert paused['state'] == 'paused' and count() == 1
        assert paused['processed'] == paused['imported'] == 1
        assert apply(token)['imported'] == 2 and count() == 2
        # A candidate failing to write can be retried; prior successful rows stay.
        retry = imp.create()['token']; upload(retry,'3.eml',message('three')); upload(retry,'4.eml',message('four'))
        scan(retry)
        def disk_failure(c,job,item,raw):
            if item['key'] == '00000001.eml': raise OSError('disk full')
            return real_insert(c,job,item,raw)
        with patch.object(imp,'_insert',side_effect=disk_failure): result = apply(retry)
        assert result['state'] == 'failed' and result['imported'] == 1 and result['failed'] == 1
        with open(imp.report(retry), encoding='utf-8-sig', newline='') as report:
            rows=list(csv.DictReader(report))
        assert len(rows) == 1 and rows[0]['阶段'] == '导入' and rows[0]['文件或邮件'] == '4.eml'
        result = apply(retry)
        assert result['state'] == 'completed' and result['imported'] == 2 and result['failed'] == 0 and count() == 4
        with open(imp.report(retry), encoding='utf-8-sig', newline='') as report:
            assert list(csv.DictReader(report)) == [], 'Resolved write failures must not remain in current report'
        live = imp.create()['token']; raw = message('live')
        upload(live,'live.eml',raw); assert scan(live)['new'] == 1
        # Server download arrives between preview and apply.
        parsed = parser.parse_message(100, raw, save_raw=True); parsed['status']='inbox'; db.upsert_email(parsed)
        result = apply(live)
        assert result['imported'] == 0 and result['duplicates'] == 1 and count() == 5
        # Restarted partial scan cannot be mistaken for a complete preview.
        partial = imp.create()['token']; upload(partial,'partial.eml',message('partial'))
        (imp._path(partial)/'plan.jsonl').write_text('{}\n')
        imp._update(partial, phase='scan', state='scanning')
        assert imp.status(partial)['state'] == 'paused'
        raises(imp.start, partial, 'import')
        queued = []
        with patch.object(imp,'start_account_thread',side_effect=lambda target,**kw: queued.append(target)):
            imp.start(partial,'scan'); imp.start(partial,'scan')
            assert len(queued) == 1
            raises(imp.discard, partial)
        queued[0]()
        assert imp.status(partial)['state'] == 'ready'


def test_import_rollback_on_shared_connection():
    from app.db import mail_tags
    with fixture() as (_, account), account('work'):
        token = imp.create()['token']
        for i in range(3):
            upload(token, f'{i}.eml', message(f'rollback-{i}'))
        assert scan(token)['new'] == 3
        # Tagging happens after INSERT INTO emails, before the fingerprint.
        with patch.object(mail_tags, 'apply_to_email', side_effect=[0, ValueError('tag failed'), 0]):
            result = apply(token)
        assert result['state'] == 'failed' and result['processed'] == 3
        assert result['imported'] == 2 and result['failed'] == 1
        originals = Path(config.RAW_DIR) / 'client-import'
        with db.conn() as c:
            saved = c.execute('''SELECT e.message_id, e.raw_path FROM emails e
                JOIN mail_client_fingerprints f ON f.email_id=e.id ORDER BY e.id''').fetchall()
        assert count() == 2 and [r['message_id'] for r in saved] == ['<rollback-0>', '<rollback-2>']
        assert set(originals.glob('*.eml')) == {Path(r['raw_path']) for r in saved}
        result = apply(token)
        assert result['state'] == 'completed' and result['imported'] == count() == 3
        assert len(list(originals.glob('*.eml'))) == 3


def test_import_connection_and_progress_cost():
    with fixture() as (root, account), account('work'):
        path = root / 'bulk.mbox'
        box = mailbox.mbox(path)
        for i in range(53):
            box.add(BytesIO(message(f'bulk-{i}', attachment=False)))
        box.close()
        token = imp.create()['token']
        upload(token, 'bulk.mbox', path.read_bytes())
        assert scan(token)['new'] == 53
        # Freeze only the progress timer. Count work instead of depending on
        # CI machine speed, and exercise a final partial group.
        with (patch.object(imp, 'time', wraps=imp.time) as clock,
              patch.object(db, 'conn', wraps=db.conn) as connections,
              patch.object(imp, '_write', wraps=imp._write) as writes):
            clock.monotonic.return_value = 0
            result = apply(token)
        assert result['state'] == 'completed' and result['processed'] == result['imported'] == 53
        assert connections.call_count <= 5, 'Do not reopen the mailbox per message'
        assert writes.call_count < 10, 'Do not rewrite job.json on every commit'
        progress = [call.args[0]['processed'] for call in writes.call_args_list]
        assert any(0 < n < 53 for n in progress) and progress[-1] == 53
        # A mailbox with no fingerprint cache must also reuse its connection.
        with db.conn() as c:
            c.execute('DELETE FROM mail_client_fingerprints')
        again = imp.create()['token']
        upload(again, 'again.mbox', path.read_bytes())
        with patch.object(db, 'conn', wraps=db.conn) as connections:
            assert scan(again)['duplicates'] == 53
        assert connections.call_count <= 3


def test_fingerprint_lookup_cost():
    with fixture() as (_, account), account('work'), db.conn() as c:
        imp._table(c)
        c.executemany('INSERT INTO emails(uid) VALUES(?)', ((i,) for i in range(1024)))
        c.execute("""INSERT INTO mail_client_fingerprints(email_id,digest,raw_digest,batch_token)
                     SELECT id,'digest-'||uid,'raw-'||uid,'batch' FROM emails""")
        # A miss is the common case. A scan of either table costs thousands
        # of SQLite instructions even on a very fast machine.
        ticks = []
        c.set_progress_handler(lambda: ticks.append(1), 100)
        try:
            assert imp._duplicate(c, dict(digest='new', raw_digest='new')) is None
        finally:
            c.set_progress_handler(None, 0)
        assert len(ticks) < 10, 'Fingerprint miss scanned the mailbox'
        for item in (dict(digest='digest-1', raw_digest='new'), dict(digest='new', raw_digest='raw-1')):
            assert imp._duplicate(c, item)['batch_token'] == 'batch'
        c.execute('UPDATE emails SET remote_missing=1 WHERE uid=1')
        assert imp._duplicate(c, dict(digest='digest-1', raw_digest='raw-1')) is None


def test_invalid_inputs_and_forwarded_identity():
    with fixture() as (_, account), account('work'):
        token = imp.create(expected_files=2)['token']
        for name in ('../a.eml','/a.eml','C:/a.eml','Storage.fox','a\x00.eml'):
            raises(imp.begin_upload, token, name)
        upload(token,'one.eml',message())
        raises(imp.start,token,'scan')
        upload(token,'broken.eml',b'not an email')
        result = scan(token)
        assert result['new'] == 1 and result['failed'] == 1 and result['errors'][0]['file'] == 'broken.eml'
        assert apply(token)['imported'] == 1
        with patch.object(imp,'MAX_MESSAGE_SIZE',10): raises(imp.signature,message())
        # Missing originals must be reported instead of duplicating by ID.
        db.upsert_email(dict(uid=5,folder='INBOX',message_id='<missing>',subject='cached only'))
        missing = imp.create()['token']; upload(missing,'missing.eml',message('missing'))
        result = scan(missing)
        assert result['duplicates'] == 1 and result['errors'] and result['new'] == 0
        embedded1 = EmailMessage(); embedded1['From']='a@example.test'; embedded1['Subject']='first'; embedded1.set_content('same')
        embedded2 = EmailMessage(); embedded2['From']='a@example.test'; embedded2['Subject']='second'; embedded2.set_content('same')
        def forwarded(inner):
            outer=EmailMessage(); outer['From']='a@example.test'; outer['Subject']='forward'; outer.set_content('see attached')
            outer.add_attachment(inner,filename='forward.eml'); return outer.as_bytes()
        assert imp.signature(forwarded(embedded1))[1] != imp.signature(forwarded(embedded2))[1]
        # Named text attachments are byte-exact, including meaningful trailing newlines.
        def text_attachment(payload):
            mail=EmailMessage(); mail['From']='a@example.test'; mail['Message-ID']='<attachment>'
            mail.set_content('same body'); mail.add_attachment(payload,filename='data.txt')
            return mail.as_bytes()
        assert imp.signature(text_attachment('first\n'))[1] != imp.signature(text_attachment('first\n\n'))[1]
        # Unexpected third-party MIME parser errors affect only that record.
        malformed=imp.create()['token']; upload(malformed,'malformed.eml',message('malformed'))
        upload(malformed,'okay.eml',message('okay'))
        original_parse=parser.parse_message
        def bad_mime(uid,raw,**kwargs):
            if b'<malformed>' in raw: raise RuntimeError('malformed MIME')
            return original_parse(uid,raw,**kwargs)
        with patch.object(parser,'parse_message',side_effect=bad_mime): result=scan(malformed)
        assert result['state'] == 'ready' and result['new'] == result['failed'] == 1
        # A partial raw write cannot leave a row or an orphan .eml.
        failure = imp.create()['token']; raw = message('failed-write'); upload(failure,'fail.eml',raw); scan(failure)
        original_copy = imp.shutil.copyfile
        def bad_copy(source,path):
            if path.parent.name == 'client-import':
                path.write_bytes(b'partial'); raise OSError('disk full')
            return original_copy(source,path)
        before = count()
        with patch.object(imp.shutil,'copyfile',bad_copy): assert apply(failure)['state'] == 'failed'
        assert count() == before
        with db.conn() as c: referenced = {r[0] for r in c.execute("SELECT raw_path FROM emails WHERE raw_path != ''")}
        assert {str(p) for p in Path(config.RAW_DIR,'client-import').glob('*.eml')} == referenced


def test_upload_disconnect_and_limits():
    from fastapi import HTTPException
    from starlette.requests import ClientDisconnect
    from app.web.routes.mail_import import api_mail_import_upload
    class Request:
        def __init__(self, chunks, disconnect=False): self.chunks, self.disconnect = chunks, disconnect
        async def stream(self):
            for chunk in self.chunks: yield chunk
            if self.disconnect: raise ClientDisconnect()
    with fixture() as (_, account), account('work'):
        token = imp.create(expected_files=1)['token']
        for request, limit in ((Request([b'partial'], True), 1024), (Request([b'x'*33]), 32)):
            with patch.object(imp, 'MAX_LARGE_MESSAGE_SIZE', limit):
                try: asyncio.run(api_mail_import_upload(token, request, 'old.eml'))
                except HTTPException as exc: assert exc.status_code == (408 if request.disconnect else 400)
                else: raise AssertionError('Invalid upload accepted')
            job = imp.status(token)
            assert job['state'] == 'collecting' and job['files'] == job['bytes'] == 0
            assert list((imp._path(token)/'sources').iterdir()) == [], 'Partial uploads must be removed'
        raw = message('valid-upload')
        with patch.object(imp, '_read', wraps=imp._read) as read_job:
            result = asyncio.run(api_mail_import_upload(token, Request([raw[:100], raw[100:]]), '收件箱/old.eml', 0))
            assert read_job.call_count <= 2, 'Only claim and commit need to read the job for a successful upload'
        assert result['files'] == 1 and result['bytes'] == len(raw)
        assert imp.status(token)['state'] == 'collecting'
        assert scan(token)['new'] == 1 and apply(token)['imported'] == 1


def test_upload_idle_timeout_and_progress():
    from fastapi import HTTPException
    from app.web.routes import mail_import as route
    class SlowRequest:
        def __init__(self, raw, delay): self.raw, self.delay = raw, delay
        async def stream(self):
            for offset in range(0, len(self.raw), 32):
                yield self.raw[offset:offset + 32]
                await asyncio.sleep(self.delay)
    with fixture() as (_, account), account('work'):
        token = imp.create(expected_files=2)['token']
        first = message('before-stall', attachment=False)
        upload(token, 'first.eml', first)
        remaining = message('after-stall', attachment=False)
        with patch.object(route, 'UPLOAD_IDLE_SECONDS', .02):
            try: asyncio.run(route.api_mail_import_upload(token, SlowRequest(remaining, .1), 'second.eml', 1))
            except HTTPException as exc: assert exc.status_code == 408
            else: raise AssertionError('Idle stream must be bounded')
        job = imp.status(token)
        assert job['state'] == 'collecting' and job['files'] == 1 and job['bytes'] == len(first)
        assert str(imp._path(token)) not in imp._active
        assert len(list((imp._path(token) / 'sources').glob('*.eml'))) == 1
        # A slow but advancing upload can outlive the idle interval many times.
        with patch.object(route, 'UPLOAD_IDLE_SECONDS', .04):
            job = asyncio.run(route.api_mail_import_upload(token, SlowRequest(remaining, .01), 'second.eml', 1))
        assert job['files'] == 2 and scan(token)['new'] == 2
        assert apply(token)['imported'] == 2


def test_slow_upload_disk_io_and_cancellation():
    from app.web.routes import mail_import as route
    class Request:
        async def stream(self): yield message('slow-disk', attachment=False)
    with fixture() as (_, account), account('work'):
        async def exercise(stage, cancel, buffered):
            request = Request()
            if buffered:
                request.headers = {"content-length": str(len(message("slow-disk", attachment=False)))}
            token = imp.create(expected_files=1)['token']
            started, release = threading.Event(), threading.Event()
            original = getattr(route._Upload, stage)
            def slow(self, *args):
                result = original(self, *args)
                started.set()
                assert release.wait(3), 'The event loop was blocked by upload disk I/O'
                return result
            with patch.object(route._Upload, stage, slow):
                task = asyncio.create_task(route.api_mail_import_upload(token, request, 'slow.eml', 0))
                try:
                    assert await asyncio.to_thread(started.wait, 2), stage
                    assert not task.done(), stage
                    # Other ASGI work must still run while this disk operation
                    # waits. Cancel cannot release a writer that is still busy.
                    await asyncio.sleep(.01)
                    if cancel:
                        task.cancel()
                        await asyncio.sleep(.01)
                        assert not task.done(), 'Cancellation abandoned a live disk writer'
                        task.cancel()
                        await asyncio.sleep(.01)
                        assert not task.done(), 'Repeated cancellation abandoned a live disk writer'
                        if stage != 'close':
                            assert str(imp._path(token)) in imp._active
                finally:
                    release.set()
                try:
                    result = await task
                except asyncio.CancelledError:
                    assert cancel
                else:
                    assert not cancel and result['files'] == 1
            job = imp.status(token)
            committed = not cancel or stage in ('finish', 'close')
            assert job['state'] == 'collecting' and job['files'] == int(committed)
            assert str(imp._path(token)) not in imp._active
            assert len(list((imp._path(token) / 'sources').glob('*.eml'))) == int(committed)
        for stage in ('open', 'write', 'finish', 'close'):
            for cancel in (False, True):
                for buffered in (False, True):
                    asyncio.run(exercise(stage, cancel, buffered))


def test_upload_writer_ownership_and_start_failure():
    from fastapi import HTTPException
    from app.web.routes import mail_import as route
    with fixture() as (_, account), account('work'):
        token = imp.create(expected_files=2)['token']
        with patch.object(imp, '_write', side_effect=OSError('disk write failed')):
            try: imp.begin_upload(token, 'first.eml', 0)
            except OSError: pass
            else: raise AssertionError('Disk failure was hidden')
        assert str(imp._path(token)) not in imp._active, 'Failed startup must not strand the writer'
        key, path, name = imp.begin_upload(token, 'first.eml', 0)
        raw = message('writer-owner')
        path.write_bytes(raw)
        imp.finish_upload(token, key, name, len(raw), 0)
        try:
            # finish_upload has committed; the original request still owns
            # cleanup. A second request must not steal that ownership.
            try: route.call(imp.begin_upload, token, 'second.eml', 1)
            except HTTPException as exc:
                assert exc.status_code == 409 and exc.headers['Retry-After'] == '1'
            else: raise AssertionError('Concurrent writer was accepted')
            assert str(imp._path(token)) in imp._active
        finally:
            imp.end_upload(token)
        upload(token, 'second.eml', message('writer-next'))
        assert scan(token)['new'] == 2 and apply(token)['imported'] == 2


def test_large_directory_receipts_and_resume():
    from app.web.routes import mail_import as route
    import json
    raw = message('bulk-repeated', attachment=False)
    class Request:
        headers = {'content-length': str(len(raw))}
        async def stream(self): yield raw
    with fixture() as (_, account), account('work'):
        # Match the screenshot's file count without requiring private mail or
        # gigabytes of attachments. Duplicate content keeps DB work bounded.
        count = 6698
        token = imp.create(expected_files=count, auto_import=True)['token']
        async def collect():
            for index in range(count):
                name = f'收件箱/{index:05d}.eml'
                job = await route.api_mail_import_upload(token, Request(), name, index)
                if index == 438:
                    again = await route.api_mail_import_upload(token, Request(), name, index)
                    assert again['files'] == job['files'] == 439
                if index % 1000 == 0:
                    assert (imp._path(token) / 'job.json').stat().st_size < 2048, 'Progress must not grow with the directory'
            return job
        job = asyncio.run(collect())
        assert job['files'] == count and job['bytes'] == len(raw) * count
        assert len(list((imp._path(token) / 'sources').glob('*.json'))) == count
        # Every saved ordinal has a durable, readable receipt.
        for index in range(count):
            receipt = json.loads((imp._path(token) / 'sources' / f'{index:08d}.json').read_text())
            assert receipt['size'] == len(raw) and len(receipt['digest']) == 64
        result = scan(token)
        assert result['state'] == 'completed' and result['imported'] == 1
        assert result['duplicates'] == count - 1 and result['failed'] == 0


def test_malformed_nested_mime_does_not_stop_batch():
    raw = b'From: old@example.test\r\nSubject: malformed\r\nMessage-ID: <malformed-mime@example.test>\r\n'
    for index in range(1100):
        raw += f'Content-Type: multipart/mixed; boundary="b{index}"\r\n\r\n--b{index}\r\n'.encode()
    raw += b'Content-Type: text/plain\r\n\r\nhello\r\n'
    for index in reversed(range(1100)):
        raw += f'\r\n--b{index}--\r\n'.encode()
    with fixture() as (_, account), account('work'):
        token = imp.create(expected_files=3, auto_import=True)['token']
        upload(token, 'before.eml', message('before-malformed'))
        upload(token, 'malformed.eml', raw)
        upload(token, 'after.eml', message('after-malformed'))
        job = scan(token)
        assert job['state'] == 'completed' and job['found'] == 3
        assert job['imported'] == 2 and job['failed'] == 1
        assert imp.retry_files(token) == ['malformed.eml']


def test_duplicate_progress_and_complete_reports():
    with fixture() as (root, account), account('work'):
        raw = message('already-imported')
        first = imp.create()['token']; upload(first,'first.eml',raw); scan(first); apply(first)
        path=root/'large.mbox'; box=mailbox.mbox(path)
        for _ in range(75): box.add(BytesIO(raw))
        for _ in range(70): box.add(BytesIO(b'not a valid email'))
        box.close()
        token=imp.create('=危险名称')['token']; upload(token,'+核对.mbox',path.read_bytes())
        progress=[]; original_update=imp._update
        def record_progress(token,**fields):
            progress.append(dict(fields)); return original_update(token,**fields)
        with patch.object(imp,'_update',side_effect=record_progress): result=scan(token)
        assert (result['found'], result['new'], result['duplicates'], result['failed']) == (145,0,75,70)
        assert any(row.get('source_processed')==25 and row.get('duplicates')==25 and row.get('source_total')==145 for row in progress)
        assert result['issue_count'] == 70 and len(result['errors']) == 30
        report=Path(imp.report(token)); assert report.read_bytes().startswith(b'\xef\xbb\xbf')
        with report.open(encoding='utf-8-sig',newline='') as stream: rows=list(csv.DictReader(stream))
        assert len(rows) == 70 and all(row['类型']=='未导入' for row in rows)
        assert all(row['文件或邮件'].startswith("'+") and row['归档名称'].startswith("'=") for row in rows)
        assert rows[-1]['文件或邮件'].endswith('第 145 封'), 'All issues must remain available after preview cap/cleanup'
        with account('personal'): raises(imp.report,token)
        imp._active.add(str(imp._path(token)))
        try: raises(imp.report,token)
        finally: imp._active.discard(str(imp._path(token)))

        # Warnings for missing originals are distinct from corrupt-file failures.
        db.upsert_email(dict(uid=10,folder='INBOX',message_id='<raw-missing>'))
        warning=imp.create()['token']; upload(warning,'missing.eml',message('raw-missing')); result=scan(warning)
        assert result['issue_count']==1 and result['failed']==0 and result['errors'][0]['kind']=='warning'
        with open(imp.report(warning),encoding='utf-8-sig',newline='') as stream:
            assert list(csv.DictReader(stream))[0]['类型']=='请核对'


def test_upload_receipts_and_resume():
    from app.web.routes.mail_import import api_mail_import_upload
    from fastapi import HTTPException
    class Request:
        def __init__(self, raw): self.raw, self.headers = raw, {'content-length':str(len(raw))}
        async def stream(self):
            yield self.raw[:32]
            yield self.raw[32:]
    with fixture() as (_, account), account('work'):
        token = imp.create(expected_files=2)['token']
        raw = message('receipt-one')
        # The response is lost after commit: retrying the same ordinal is a no-op.
        first = asyncio.run(api_mail_import_upload(token, Request(raw), 'one.eml', 0))
        again = asyncio.run(api_mail_import_upload(token, Request(raw), 'one.eml', 0))
        assert first['files'] == again['files'] == 1
        assert again['bytes'] == len(raw)
        assert len(list((imp._path(token)/'sources').glob('*.eml'))) == 1
        # Replaying a lost receipt must not demand room for two more permanent
        # copies of a file that is already part of the collected batch.
        from types import SimpleNamespace
        with patch.object(imp.shutil, 'disk_usage', return_value=SimpleNamespace(free=imp.DISK_RESERVE + len(raw) * 2)):
            assert asyncio.run(api_mail_import_upload(token, Request(raw), 'one.eml', 0))['files'] == 1
        # Also recover old app batches, which did not write content receipts.
        meta = imp._path(token)/'sources'/'00000000.json'
        import json
        value = json.loads(meta.read_text()); del value['digest']; meta.write_text(json.dumps(value))
        assert asyncio.run(api_mail_import_upload(token, Request(raw), 'one.eml', 0))['files'] == 1
        for name, data in [('other.eml', raw), ('one.eml', message('changed'))]:
            try: asyncio.run(api_mail_import_upload(token, Request(data), name, 0))
            except HTTPException as exc: assert exc.status_code == 409, 'A changed batch must not be treated as skippable invalid mail'
            else: raise AssertionError('Changed batch accepted')
        assert imp.status(token)['files'] == 1
        asyncio.run(api_mail_import_upload(token, Request(message('receipt-two')), 'two.eml', 1))
        assert scan(token)['new'] == 2
        assert apply(token)['imported'] == 2
        with db.conn() as c:
            plan = str([tuple(row) for row in c.execute('EXPLAIN QUERY PLAN SELECT MIN(uid) FROM emails')])
            assert 'idx_client_email_uid' in plan, plan
            plan = str([tuple(row) for row in c.execute('EXPLAIN QUERY PLAN SELECT id FROM emails WHERE remote_missing=0 AND message_id=?', ('x',))])
            assert 'idx_client_email_message' in plan, plan


def test_local_inbox_organizing_without_server():
    from fastapi import HTTPException
    from app.web.routes import mail_actions
    from app.web.schemas import BulkMailRequest
    from app import mail_undo
    with fixture() as (_, account), account('work'):
        token = imp.create()['token']
        upload(token, 'one.eml', message('local-move-one'))
        upload(token, 'two.eml', message('local-move-two'))
        scan(token); apply(token)
        originals = db.list_emails(status='local_archive', days=365000)
        ids = [row['id'] for row in originals]
        with patch.object(mail_actions, 'current_server', side_effect=AssertionError('Must never connect to server')), patch.object(mail_undo, 'MailClient', side_effect=AssertionError('Undo must remain offline')):
            result = mail_actions.api_bulk_email_action(BulkMailRequest(ids=ids, action='move', target='__local_inbox__'))
            assert result['local_only'] and result['completed'] == 2 and result['undo_token']
            assert len(db.list_emails(status='inbox', days=365000)) == 2
            assert not db.list_emails(status='local_archive', days=365000)
            for original in originals:
                row = db.get_email(original['id'])
                for key in ('uid','folder','raw_path','attachments','is_local_archive','is_read','notification_sent'):
                    assert row[key] == original[key], key
                assert db.reconcile_folder(row['folder'], []) == 0
                assert parser.extract_attachment(row['raw_path'],0)['payload']
            assert mail_undo.restore(result['undo_token'])['ok']
            assert len(db.list_emails(status='local_archive', days=365000)) == 2
            single = mail_actions.api_move_email(ids[0], '__local_inbox__')
            assert single['local_only']
            mail_actions.api_move_email(ids[0], '__local_archive__')
            assert not mail_undo.restore(single['undo_token'])['ok'], 'Undo must protect a later move'
            for target in ('Sent', '__invalid__'):
                try: mail_actions.api_move_email(ids[0], target)
                except HTTPException as exc: assert exc.status_code == 409
                else: raise AssertionError('Local mail moved to server folder')
            with db.conn() as c:
                c.execute("UPDATE emails SET cleanup_hold='purging' WHERE id=?", (ids[0],))
            assert not mail_actions.api_move_email(ids[0], '__local_inbox__')['ok']
            with db.conn() as c: c.execute("UPDATE emails SET cleanup_hold='' WHERE id=?", (ids[0],))
            with account('personal'):
                assert not db.list_emails(status='inbox',days=365000)
            remote = db.upsert_email(dict(uid=700,folder='INBOX',message_id='<server-only>',status='inbox'))
            try: mail_actions.api_bulk_email_action(BulkMailRequest(ids=[ids[0],remote],action='move',target='__local_inbox__'))
            except HTTPException as exc: assert exc.status_code == 409
            else: raise AssertionError('Mixed local and server move accepted')


def test_skip_failed_sources_and_guidance():
    from app.web.routes.mail_import import api_mail_import_upload, api_mail_import_skip_file, SkipFileRequest
    from fastapi import HTTPException
    class EmptyRequest:
        async def stream(self): yield b''
    class NeverRead:
        async def stream(self):
            raise AssertionError('Skipped source must not be read again')
            yield b''
    with fixture() as (_, account), account('work'):
        token = imp.create('部分成功', expected_files=3)['token']
        upload(token, 'one.eml', message('skip-first'))
        try: asyncio.run(api_mail_import_upload(token, EmptyRequest(), 'empty.eml', 1))
        except HTTPException as exc: reason = exc.detail
        else: raise AssertionError('Empty upload accepted')
        payload = SkipFileRequest(index=1, name='empty.eml', reason=reason)
        skipped = api_mail_import_skip_file(token, payload)
        assert skipped['files'] == 2 and skipped['skipped_files'] == 1
        # A lost skip response and a reopened batch cannot multiply skips.
        again = api_mail_import_skip_file(token, payload)
        assert again['files'] == 2 and again['skipped_files'] == 1 and again['bytes'] == skipped['bytes']
        replay = asyncio.run(api_mail_import_upload(token, NeverRead(), 'empty.eml', 1))
        assert replay['skipped_files'] == 1
        raises(imp.skip_upload, token, 1, 'different.eml', reason)
        raises(imp.skip_upload, token, 3, 'wrong-order.eml', reason)
        imp._active.add(str(imp._path(token)))
        try: raises(imp.skip_upload, token, 2, 'busy.eml', reason)
        finally: imp._active.discard(str(imp._path(token)))
        with account('personal'): raises(imp.skip_upload, token, 2, 'wrong-account.eml', reason)
        upload(token, 'three.eml', message('skip-third'))
        result = scan(token)
        assert (result['found'],result['new'],result['failed'],result['skipped_files']) == (2,2,1,1)
        assert result['errors'][0]['file'] == 'empty.eml' and '不为 0' in result['errors'][0]['advice']
        result = apply(token)
        assert result['state'] == 'completed' and result['imported'] == 2 and count() == 2
        with open(imp.report(token), encoding='utf-8-sig', newline='') as report:
            issues = list(csv.DictReader(report))
        assert len(issues) == 1 and issues[0]['类型'] == '已跳过'
        assert '为空' in issues[0]['原因'] and '重新导出' in issues[0]['处理建议']
        # A skip after a lost success response preserves the successfully saved file.
        saved = imp.create(expected_files=1)['token']; upload(saved,'saved.eml',message('saved'))
        assert imp.skip_upload(saved,0,'saved.eml','connection lost').get('skipped_files',0) == 0
        assert scan(saved)['new'] == 1
        # All skipped is an explicit zero-mail result, not an import success.
        empty = imp.create(expected_files=2)['token']
        imp.skip_upload(empty,0,'huge.eml','单封邮件超过 64 MB，请在 Foxmail 中单独检查')
        imp.skip_upload(empty,1,'offline.eml','文件传输中断')
        result=scan(empty)
        assert result['new'] == 0 and result['failed'] == 2 and result['issue_count'] == 2
        assert '分开导出' in result['errors'][0]['advice'] and '云盘' in result['errors'][1]['advice']
        invalid = imp.create()['token']; upload(invalid,'invalid.eml',b'not mail')
        issue = scan(invalid)['errors'][0]
        assert '64 MB' not in issue['reason'], 'Malformed mail must not be mislabeled as oversized'
        assert '扩展名' in issue['advice']
        # A skipped file can be repaired and imported later in a new batch.
        repaired = imp.create()['token']; upload(repaired,'empty.eml',message('repaired-later'))
        assert scan(repaired)['new'] == 1 and apply(repaired)['imported'] == 1
        # Lost staging is a filesystem problem, not a malformed-email diagnosis.
        missing = imp.create()['token']; upload(missing,'missing.eml',message('missing-later'))
        source = next(imp._sources(missing,imp._read(missing)))
        (imp._path(missing)/'sources'/source['key']).unlink()
        issue = scan(missing)['errors'][0]
        assert '找不到' in issue['reason'] and '新批次' in issue['advice']


def test_large_message_projection_and_retry():
    from app.mail_import_mime import project
    from app.web.routes.mail_import import api_mail_import_upload
    import base64
    import quopri
    payload = bytes(range(256)) * 4096
    for encoding, encoded in [('base64', base64.encodebytes(payload)),
                              ('quoted-printable', quopri.encodestring(payload)), ('binary', payload)]:
        raw = (b'From: old@example.test\r\nTo: work@example.test\r\nSubject: Large mail\r\n'
               b'Message-ID: <large-' + encoding.encode() + b'>\r\nMIME-Version: 1.0\r\n'
               b'Content-Type: multipart/mixed; boundary="large-test"\r\n\r\n'
               b'--large-test\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHello\r\n'
               b'--large-test\r\nContent-Type: application/octet-stream\r\n'
               b'Content-Disposition: attachment; filename="original.bin"\r\n'
               b'Content-Transfer-Encoding: ' + encoding.encode() + b'\r\n\r\n' + encoded +
               b'\r\n--large-test--\r\n')
        expected = imp.signature(raw)
        with fixture() as (root, account), account('work'):
            source = root / 'large.eml'; source.write_bytes(raw)
            projected, replacements, _ = project(source)
            assert len(projected) < 2048 and len(replacements) == 1
            assert next(iter(replacements.values()))['size'] == len(payload)
            with patch.object(imp, 'MAX_MESSAGE_SIZE', 2048):
                assert imp.signature(source) == expected, 'Streaming fingerprints must match ordinary parsing'
                parsed = imp._parse_exported(source)
                assert parsed['attachments'][0]['size'] == len(payload)
                assert parsed['body_text'].strip() == 'Hello'
                large = imp.create(expected_files=1)['token']
                assert imp.status(large)['large_messages'], 'Large attachments must work without a user mode'
                imp._update(large, large_messages=False)  # Resume a job from before automatic sizing.
                class Request:
                    async def stream(self):
                        for i in range(0,len(raw),65536): yield raw[i:i+65536]
                asyncio.run(api_mail_import_upload(large, Request(), 'large.eml', 0))
                assert scan(large)['new'] == 1
                result = apply(large)
                assert result['state'] == 'completed' and result['imported'] == 1, result
                with db.conn() as c:
                    saved = c.execute('SELECT raw_path,attachments FROM emails WHERE message_id=?', (expected[2],)).fetchone()
                assert Path(saved['raw_path']).read_bytes() == raw, 'Original MIME must remain byte exact'
                assert parser.extract_attachment(saved['raw_path'],0)['payload'] == payload
                again = imp.create(large_messages=True)['token']; upload(again,'again.eml',raw)
                assert scan(again)['duplicates'] == 1
            with patch('app.mail_import_mime.TEXT_BUDGET', 20):
                raises(project, source)
            text = root / 'text-budget.eml'
            content = b'Content-Type: text/plain\r\n\r\nText body'
            text.write_bytes(content)
            with patch('app.mail_import_mime.TEXT_BUDGET', len(content)):
                assert project(text)[0] == content, 'Headers count once against the text budget'
            with patch('app.mail_import_mime.TEXT_BUDGET', len(content) - 1):
                raises(project, text)


def test_folder_placement_counts_and_history_recovery():
    from app.web.routes.mail_read import api_mailbox_counts
    from app.web.routes.compose import api_sent_messages
    with fixture() as (root, account), account('work'):
        token = imp.create('位置核对', destination='auto')['token']
        for i, folder in enumerate(('收件箱', '已发送', '项目资料')):
            upload(token, folder + '/mail.eml', message('placement-' + str(i)))
        upload(token, 'broken.eml', b'not a message')
        job = scan(token)
        assert {row['destination'] for row in job['folders']} == {'inbox','sent','local_archive'}
        assert apply(token)['imported'] == 3
        counts = api_mailbox_counts()
        assert counts['all'] == 3 and counts['local'] == {'inbox':1, 'sent':1, 'local_archive':1}, counts
        assert len(api_sent_messages()) == 1, 'Imported sent mail must be readable in Sent'
        assert imp.retry_files(token) == ['broken.eml']
        assert imp.issues(token)['items'][0]['source'] == 'broken.eml'
        assert imp.issues(token, 1)['items'] == []
        # Old imports are explicitly recoverable without reuploading; user moves survive.
        old = imp.create('旧批次')['token']
        upload(old, '收件箱/a.eml', message('old-inbox'))
        upload(old, '已发送/b.eml', message('old-sent'))
        upload(old, '收件箱/c.eml', message('user-moved'))
        scan(old); apply(old)
        with db.conn() as c:
            moved = c.execute("SELECT id FROM emails WHERE message_id='<user-moved>'").fetchone()[0]
            c.execute("UPDATE emails SET status='trash' WHERE id=?", (moved,))
        assert imp.organize(old)['organized'] == 2
        assert imp.organize(old)['organized'] == 0, 'Organizing twice cannot move mail again'
        assert db.get_email(moved)['status'] == 'trash'
        counts = api_mailbox_counts()
        assert counts['totals']['inbox'] == 2 and counts['totals']['sent'] == 2
        with account('personal'):
            raises(imp.organize, old)
            raises(imp.issues, token)
            assert api_mailbox_counts()['all'] == 0
        assert imp.destination_for('Project/sent invoices') == 'local_archive'
        assert imp.destination_for('Export/Sent Items/2025') == 'sent'
        raises(imp.create, 'Invalid', 1, False, 'trash')


def test_automatic_import_and_space_recovery():
    from app.web.routes.mail_import import api_mail_import_upload
    from fastapi import HTTPException
    import errno
    with fixture() as (_, account), account('work'):
        token = imp.create('自动整理', expected_files=3, destination='auto', auto_import=True)['token']
        upload(token, '收件箱/one.eml', message('auto-inbox'))
        upload(token, '收件箱/same.eml', message('auto-inbox'))
        upload(token, 'broken.eml', b'not an email')
        result = scan(token)
        assert result['state'] == 'completed' and result['imported'] == result['failed'] == result['duplicates'] == 1, result
        assert len(db.list_emails(status='inbox', days=365000)) == 1
        assert result['auto_import'] and result['phase'] == 'import'
        with account('personal'): raises(imp.status, token)
        duplicate = imp.create(auto_import=True)['token']
        upload(duplicate, 'same.eml', message('auto-inbox'))
        result = scan(duplicate)
        assert result['state'] == 'completed' and result['imported'] == 0 and result['duplicates'] == 1
        broken = imp.create(auto_import=True)['token']; upload(broken, 'broken.eml', b'broken')
        result = scan(broken)
        assert result['state'] == 'completed' and result['failed'] == 1 and result['imported'] == 0
        # Pause at the scan/import boundary must leave a resumable, persisted job.
        paused = imp.create(auto_import=True)['token']; upload(paused, 'pause.eml', message('auto-pause'))
        original_scan = imp.scan
        def pause_at_boundary(token):
            outcome = original_scan(token)
            imp._update(token, cancel=True)
            return outcome
        with patch.object(imp, 'scan', side_effect=pause_at_boundary): result = scan(paused)
        assert result['state'] == 'paused' and result['imported'] == 0
        assert scan(paused)['state'] == 'completed'
        # A stale old small-message flag must not disable the automatic path.
        assert imp.create(large_messages=False)['large_messages']
        # Disk shortage preserves the receipt prefix and removes the partial file.
        space = imp.create(expected_files=2)['token']
        class Request:
            headers = {'content-length':'100'}
            async def stream(self): yield message('space')
        with patch.object(imp, 'ensure_space', side_effect=OSError(errno.ENOSPC, 'full')):
            try: asyncio.run(api_mail_import_upload(space, Request(), 'space.eml', 0))
            except HTTPException as exc: assert exc.status_code == 507 and '磁盘' in exc.detail
            else: raise AssertionError('Low disk space must stop the upload')
        assert imp.status(space)['files'] == 0 and imp.status(space)['state'] == 'collecting'
        assert not list((imp._path(space) / 'sources').iterdir())
        asyncio.run(api_mail_import_upload(space, Request(), 'space.eml', 0))
        # Total batch size no longer rejects otherwise valid individual sources.
        imp._update(space, bytes=11 * 1024**3)
        upload(space, 'second.eml', message('space-second'))
        assert imp.status(space)['bytes'] > 11 * 1024**3
        scan(space)
        with patch.object(imp, 'ensure_space', side_effect=OSError(errno.ENOSPC, 'full')):
            stopped = apply(space)
        assert stopped['state'] == 'failed' and stopped['phase'] == 'import' and '磁盘' in stopped['error']
        assert apply(space)['imported'] == 2, 'Freeing disk space resumes all pending originals'
        # Historical jobs must not refer users to a switch that no longer exists.
        import json
        legacy = imp.create()['token']
        issue = dict(file='old.eml', reason='单封邮件超过 64 MB', advice='开启大邮件模式')
        imp._update(legacy, errors=[issue])
        (imp._path(legacy) / 'scan-issues.jsonl').write_text(json.dumps(issue) + '\n')
        assert '256 MB' in imp.status(legacy)['errors'][0]['advice']
        assert '开启' not in imp.issues(legacy)['items'][0]['advice']
        assert '开启大邮件模式' not in Path(imp.report(legacy)).read_text('utf-8-sig')


def test_nested_mbox_placement():
    with fixture() as (root, account), account('work'):
        path = root / 'sent.mbox'; box = mailbox.mbox(path)
        box.add(BytesIO(message('nested-sent'))); box.close()
        token = imp.create(destination='auto', auto_import=True)['token']
        upload(token, '历史/已发送.mbox', path.read_bytes())
        assert scan(token)['state'] == 'completed'
        assert len(db.list_emails(status='sent', days=365000)) == 1
        oversized = root / 'oversized.mbox'; box = mailbox.mbox(oversized)
        box.add(BytesIO(message('too-large', body='x' * 9000, attachment=False)))
        box.add(BytesIO(message('healthy-after-large', attachment=False))); box.close()
        token = imp.create(auto_import=True)['token']
        upload(token, 'mixed.mbox', oversized.read_bytes())
        with patch.object(imp, 'MAX_LARGE_MESSAGE_SIZE', 4096):
            result = scan(token)
        assert result['state'] == 'completed' and result['imported'] == result['failed'] == 1


if __name__ == '__main__':
    # mailbox.add(bytes) replaces LF with os.linesep without stripping CR.
    # Use streams for valid exports and exercise Windows CRLF on every runner.
    for separator in (b'\n', b'\r\n'):
        with patch.object(mailbox, 'linesep', separator):
            test_round_trip_and_dedup()
            test_duplicate_progress_and_complete_reports()
    test_interruption_retry_and_live_dedup()
    test_import_rollback_on_shared_connection()
    test_import_connection_and_progress_cost()
    test_fingerprint_lookup_cost()
    test_invalid_inputs_and_forwarded_identity()
    test_upload_disconnect_and_limits()
    test_upload_idle_timeout_and_progress()
    test_slow_upload_disk_io_and_cancellation()
    test_upload_writer_ownership_and_start_failure()
    test_large_directory_receipts_and_resume()
    test_malformed_nested_mime_does_not_stop_batch()
    test_upload_receipts_and_resume()
    test_skip_failed_sources_and_guidance()
    test_local_inbox_organizing_without_server()
    test_folder_placement_counts_and_history_recovery()
    test_large_message_projection_and_retry()
    test_automatic_import_and_space_recovery()
    test_nested_mbox_placement()
    print('Client mail import: MIME/attachments, dedup, account isolation, pause/retry, concurrent sync and invalid inputs passed')
