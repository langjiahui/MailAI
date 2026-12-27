"""Isolated SMTP acknowledgements, async IMAP copies and crash recovery."""
import json
import os
import socket
import sqlite3
import sys
import tempfile
import threading
from contextlib import ExitStack
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import MagicMock, patch

ROOT = tempfile.TemporaryDirectory(prefix='mailai-archive-test-')
os.environ.update(MAILAI_HOME=ROOT.name, IMAP_USER='me@example.test', IMAP_PASSWORD='fixture',
                  IMAP_HOST='imap.example.test', SMTP_HOST='smtp.example.test',
                  SMTP_USE_IMAP_CREDENTIALS='true', LLM_API_KEY='', AUTO_OPEN_BROWSER='false')
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import config, db, mail_undo, oauth_mail, outbox, sent_archive, sent_followups, smtp_client, system_settings
from app.db import drafts
from app.web.routes import compose
from app.web.schemas import SendMailRequest


def queue(token, *, subject=None, attachments=None, followup_days=0, followup_at=''):
    data = dict(to_addr='friend@example.test', subject=subject or token, body_html='<p>fixture</p>',
                preflight_confirmed=True, attachments=attachments or [], followup_days=followup_days,
                followup_at=followup_at)
    draft = db.save_draft(data)
    outbox.enqueue(token, dict(data, id=draft, expected_revision=1), delay=0)
    return draft


def tick():
    outbox.process(lambda data: compose.api_send_mail(SendMailRequest(**data)))


def count():
    with db.conn() as c:
        return c.execute('SELECT count(*) FROM sent_archive_jobs').fetchone()[0]


def force_due():
    with db.conn() as c:
        c.execute('UPDATE sent_archive_jobs SET due_at=0')


def verify_local_repair():
    receipt = dict(sent_folder='Sent', message_id='<accepted@example.test>', recipients=1, warning='')
    for module, name in [(db, 'finish_sent_message'), (drafts, 'complete_sent_draft')]:
        draft = queue(name)
        original = getattr(module, name)
        calls = []

        def fail_once(*args, **kwargs):
            calls.append(name)
            if len(calls) == 1:
                raise sqlite3.OperationalError('database is locked')
            return original(*args, **kwargs)

        with patch.object(smtp_client, 'send', return_value=receipt) as send, patch.object(module, name, new=fail_once):
            tick()
            tick()
            assert send.call_count == 1 and calls
        row = outbox.item(name)
        assert row['status'] == 'sent'
        assert db.get_sent_message(row['sent_record_id'])['status'] == 'sent'
        assert db.get_draft(draft) is None
        for operation in [lambda: db.save_draft({}, draft, strict=True),
                          lambda: outbox.enqueue(name + '-copy', {'id': draft})]:
            try:
                operation()
            except ValueError:
                pass
            else:
                raise AssertionError('The accepted draft revision must not be reused')
    print('PASS intermittent local write failures do not make a sent draft sendable again')


def verify_legacy_repair():
    data = dict(to_addr='friend@example.test', subject='prior version', body_html='<p>fixture</p>')
    draft = db.save_draft(data)
    outbox.enqueue('old', dict(data, id=draft, expected_revision=1))
    message_id = '<old@example.test>'
    sent_id = db.create_sent_message(dict(data, message_id=message_id))
    result = dict(ok=True, sent_record_id=sent_id, message_id=message_id, sent_folder='Sent',
                  warning='邮件已被服务器接受，但本地记录更新失败，请勿重复发送。')
    with db.conn() as c:
        c.execute("UPDATE outbox SET status='sent',result=? WHERE token='old'", (json.dumps(result, ensure_ascii=False),))
    db.init_db()
    assert db.get_sent_message(sent_id)['status'] == 'sent'
    assert db.get_draft(draft)['subject'] == data['subject']
    db.save_draft(data, draft, strict=True)
    try:
        outbox.enqueue('duplicate', dict(data, id=draft, expected_revision=2))
    except ValueError as error:
        assert '请勿重复发送' in str(error)
    else:
        raise AssertionError('A stale accepted draft cannot be requeued unchanged')
    outbox.enqueue('new-copy', dict(data, id=db.save_draft(data)))
    outbox.cancel('new-copy')
    print('PASS prior acceptance repairs its linked receipt and protects only the original draft')


def verify_independence(transport):
    observed, threads = [], []
    entered, release = threading.Event(), threading.Event()
    first = queue('first')

    def inspect_quit():
        row = outbox.item('first')
        observed.append((row['status'], db.get_sent_message(row['sent_record_id'])['status'], db.get_draft(first)))

    def archive(raw):
        if b'Subject: first' in raw:
            entered.set()
            if not release.wait(8):
                raise TimeoutError('Archive unexpectedly blocked the next SMTP delivery')
        return 'Sent'

    original = sent_archive.start_account_thread

    def start(*args, **kwargs):
        thread = original(*args, **kwargs)
        threads.append(thread)
        return thread

    with patch.object(transport, 'quit', side_effect=inspect_quit), \
            patch.object(smtp_client, '_archive_sent', side_effect=archive), \
            patch.object(sent_archive, 'start_account_thread', side_effect=start):
        try:
            tick()
            assert entered.wait(5)
            assert observed == [('sent', 'sent', None)], observed
            queue('second')
            tick()
            assert transport.send_message.call_count == 2 and outbox.item('second')['status'] == 'sent'
            assert count() == 2
        finally:
            release.set()
            for thread in threads:
                thread.join(8)
                assert not thread.is_alive()
        assert count() == 0 and len(threads) == 1
    for token in ('first', 'second'):
        assert db.get_sent_message(outbox.item(token)['sent_record_id'])['sent_folder'] == 'Sent'
    print('PASS acceptance committed before QUIT and a blocked archive cannot hold the next SMTP delivery')


def verify_recovery(transport):
    archive = MagicMock()
    archive.__enter__.return_value = archive
    archive.list_folders.return_value = [((b'\\Sent',), '/', 'Sent')]
    archive.search.side_effect = [[], [91]]
    archive.append.side_effect = TimeoutError('Server stored the copy but lost the response')
    with patch.object(sent_archive, 'schedule'), patch.object(smtp_client, 'IMAPClient', return_value=archive), \
            patch.object(oauth_mail, 'imap_login'):
        queue('restart', subject='Long subject ' * 5200)
        tick()
        assert count() == 1
        sent_archive.process_due()
        assert count() == 1
        assert archive.append.call_args.args[1].find(b'Message-ID:') > 65536
        db.init_db()
        force_due()
        sent_archive.process_due()
        assert count() == 0 and archive.append.call_count == 1
        row = db.get_sent_message(outbox.item('restart')['sent_record_id'])
        assert row['sent_folder'] == 'Sent'
        assert archive.search.call_args.args[0] == ['HEADER', 'Message-ID', row['message_id']]
        assert transport.send_message.call_count == 3
    print('PASS retry looks up Message-ID after a lost APPEND response and never repeats SMTP')


def verify_deleted_copy_undo(transport):
    sent_before = transport.send_message.call_count
    with patch.object(sent_archive, 'schedule'), patch.object(smtp_client, '_archive_sent', return_value='Sent') as archive:
        for token in ('undo-archive', 'expire-archive'):
            queue(token, attachments=[dict(filename='sample.txt', size=3, data_base64='YWJj')])
            tick()
            record_id = outbox.item(token)['sent_record_id']
            undo = compose.api_delete_sent_message(record_id)['undo_token']
            sent_archive.process_due()
            assert count() == 1 and archive.call_count == int(token == 'expire-archive')
            with db.conn() as c:
                due, attempts = c.execute('SELECT due_at,attempts FROM sent_archive_jobs WHERE token=?', (token,)).fetchone()
                until = c.execute('SELECT expires_at FROM undo_operations WHERE token=?', (undo,)).fetchone()[0]
                assert attempts == 0 and due == datetime.fromisoformat(until).timestamp()
            if token == 'undo-archive':
                db.init_db()
                assert mail_undo.restore(undo)['ok']
                sent_archive.process_due()
                assert count() == 0 and archive.call_count == 1
                assert b'YWJj' in archive.call_args.args[0]
                assert db.get_sent_message(record_id)['sent_folder'] == 'Sent'
            else:
                with db.conn() as c:
                    c.execute("UPDATE undo_operations SET expires_at='2000-01-01' WHERE token=?", (undo,))
                force_due()
                sent_archive.process_due()
                assert count() == 0 and archive.call_count == 1
        assert transport.send_message.call_count == sent_before + 2
    print('PASS local delete defers archive until undo, expired deletion drops only its own copy')


def verify_warnings(transport):
    transport.send_message.return_value = {'blocked@example.test': (550, b'Refused')}
    with patch.object(sent_archive, 'schedule'), patch.object(smtp_client, '_archive_sent', side_effect=OSError('offline')):
        data = dict(to_addr='friend@example.test, blocked@example.test', subject='partial',
                    body_html='fixture', preflight_confirmed=True)
        result = compose.api_send_mail(SendMailRequest(**data))
        assert result['refused_recipients'] == ['blocked@example.test'] and result['recipients'] == 1
        row = next(x for x in outbox.items() if x['subject'] == 'partial')
        outbox.acknowledge_warning(row['token'])
        for _ in range(3):
            force_due()
            sent_archive.process_due()
        row = outbox.item(row['token'])
        assert row['status'] == 'sent' and row['needs_attention']
        assert '归档失败' in row['warning'] and row['refused_recipients'] == ['blocked@example.test']
        assert db.get_sent_message(row['sent_record_id'])['error'] == row['warning']
        assert count() == 0 and transport.send_message.call_count == 4
        transport.send_message.return_value = {}
        queue('backup')
        tick()
        assert count() == 1
        system_settings._freeze_restored_side_effects(config.DB_PATH)
        assert count() == 0 and outbox.item('backup')['status'] == 'sent'
    print('PASS partial refusals survive archive warnings and backups cannot replay pending IMAP work')


def verify_followup_recovery(transport):
    class Interrupted(BaseException):
        pass

    def reminders(token):
        sid = outbox.item(token)['sent_record_id']
        with db.conn() as c:
            return [r[0] for r in c.execute("SELECT at FROM sent_followups WHERE sent_id=?", (sid,))]

    sent_before = transport.send_message.call_count
    with patch.object(sent_archive, 'schedule'), patch.object(smtp_client, '_archive_sent', return_value='Sent'):
        queue('normal-followup', followup_days=3)
        tick()
        normal = outbox.item('normal-followup')
        assert normal['status'] == 'sent' and not normal['needs_attention']
        normal_at = datetime.fromisoformat(db.get_sent_message(normal['sent_record_id'])['sent_at'])
        assert reminders('normal-followup') == [(normal_at + timedelta(days=3)).isoformat()]

        draft = queue('quit-interrupted', followup_days=2)
        with patch.object(transport, 'quit', side_effect=Interrupted):
            try:
                tick()
            except Interrupted:
                pass
            else:
                raise AssertionError('Test did not interrupt QUIT')
        db.init_db()
        tick()
        row = outbox.item('quit-interrupted')
        assert row['status'] == 'sent' and not db.get_draft(draft)
        sent_at = datetime.fromisoformat(db.get_sent_message(row['sent_record_id'])['sent_at'])
        assert reminders('quit-interrupted') == [(sent_at + timedelta(days=2)).isoformat()]

        at = (datetime.now() + timedelta(days=4)).isoformat(timespec='seconds')
        queue('repair-followup', followup_at=at)
        with patch.object(db, 'finish_sent_message', side_effect=sqlite3.OperationalError('busy')) as write:
            tick()
            assert write.call_count == 2  # final repair commits inside outbox._deliver
        assert reminders('repair-followup') == [at]

        def failed_registration(sent_id, *args, connection, **kwargs):
            connection.execute("INSERT INTO sent_followups(sent_id,at,created_at) VALUES(?,?,?)", (sent_id, at, at))
            raise sqlite3.OperationalError('simulated reminder failure')

        draft = queue('warning-followup', followup_days=1)
        with patch.object(sent_followups, 'register', side_effect=failed_registration), \
                patch.object(transport, 'quit', side_effect=TimeoutError('late QUIT')):
            tick()
        db.init_db()
        tick()
        force_due()
        sent_archive.process_due()
        row = outbox.item('warning-followup')
        assert row['status'] == 'sent' and row['needs_attention'] and not db.get_draft(draft)
        assert not reminders('warning-followup') and '跟进安排未保存' in row['warning']
        assert '关闭连接' in row['warning'] and db.get_sent_message(row['sent_record_id'])['error'] == row['warning']
        assert transport.send_message.call_count == sent_before + 4 and count() == 0
    print('PASS follow-up survives QUIT interruption and late receipt repair; reminder failure is isolated')


def main():
    transport = MagicMock()
    transport.send_message.return_value = {}
    with ExitStack() as stack:
        stack.enter_context(patch.object(socket.socket, 'connect', side_effect=AssertionError('No network')))
        stack.enter_context(patch.object(smtp_client.smtplib, 'SMTP_SSL', return_value=transport))
        stack.enter_context(patch.object(smtp_client.smtplib, 'SMTP', return_value=transport))
        stack.enter_context(patch.object(oauth_mail, 'smtp_login'))
        db.init_db()
        verify_legacy_repair()
        verify_local_repair()
        verify_independence(transport)
        verify_recovery(transport)
        verify_warnings(transport)
        verify_deleted_copy_undo(transport)
        verify_followup_recovery(transport)


if __name__ == '__main__':
    main()
