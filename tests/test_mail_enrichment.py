"""Network-free regression tests for deferred AI and IMAP retry ordering."""
from contextlib import contextmanager
from email.message import EmailMessage
from email.utils import formatdate
from pathlib import Path
import socket
import sqlite3
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock, call, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import config, db, mail_assistant, mail_enrichment as jobs, mailbox_jobs, pipeline
from app.account_context import use
from app.account_guard import guard
from app.imap_client import MailClient, RawMessageBatch


def idle():
    until = time.monotonic() + 10
    while time.monotonic() < until:
        with jobs._lock:
            if not jobs._workers and not jobs._pending:
                return
        time.sleep(.01)
    raise AssertionError('enrichment queue did not drain')


@contextmanager
def fixture():
    with tempfile.TemporaryDirectory() as folder, use(dict(
            ACCOUNT_ID='fixture', DB_PATH=str(Path(folder) / 'mail.db'), RAW_DIR=folder,
            IMAP_USER='me@example.test', HISTORY_AI_LIMIT=2, HISTORY_AI_DAYS=30,
            LLM_REVIEW_SCORE=95, LLM_ANALYZE_ALL=True)), \
            patch.object(jobs.client, 'available', return_value=True), \
            patch.object(socket.socket, 'connect', side_effect=AssertionError('Network disabled')), \
            patch('app.system_settings._load_registry', return_value={'accounts': {}}):
        db.init_db()
        db.set_runtime_setting('assistant_attention_state', '{}')
        try:
            yield
        finally:
            idle()


def raw(uid):
    m = EmailMessage()
    m['From'], m['To'] = 'sender@example.test', 'me@example.test'
    m['Message-ID'] = f'<{uid}@example.test>'
    m['Date'] = formatdate(localtime=True)
    m['Subject'] = '登录验证码 223467' if uid == 2 else f'项目周报 {uid}'
    m.set_content('您的验证码为 223467，五分钟内有效。' if uid == 2 else '请核对合同。')
    return m.as_bytes()


def generated():
    return dict(category='工作', summary='自动摘要', priority='高', todos=[dict(title='审核合同')])


def test_delivery_before_model():
    with fixture():
        mail = MagicMock()
        mail.__enter__.return_value = mail
        mail.fetch_new.return_value = RawMessageBatch(mail, 'INBOX', [1, 2], fetcher=lambda uid, _: raw(uid))
        started, release = threading.Event(), threading.Event()
        def model(*a, **kw):
            started.set()
            assert release.wait(10)
            return generated()

        with patch.object(pipeline, 'MailClient', return_value=mail), \
                patch.object(mailbox_jobs, 'notify_new_message') as notify, \
                patch.object(jobs.client, 'chat_json', side_effect=model) as llm:
            try:
                result = pipeline.poll_once()
                assert result['fetched'] == 2 and result['errors'] == 0
                assert started.wait(5)
                assert notify.call_args_list == [call(1), call(2)]
                assert not db.get_email(1)['summary'] and db.get_email(2)['processing_complete']
                assert guard.acquire(exclusive=True), 'optional model must not block switching'
                guard.release(exclusive=True)
                for _ in range(10):
                    jobs.schedule()
            finally:
                release.set()
            idle()
            assert llm.call_count == 1 and notify.call_count == 2
            assert db.get_email(1)['summary'] == '自动摘要' and not db.get_email(2)['summary']
            assert [t['title'] for t in db.list_todos()] == ['审核合同']


def add(uid):
    eid = db.upsert_email(dict(uid=uid, message_id=str(uid), subject=f'测试 {uid}', body_text='合同',
                               status='inbox', recommended_status='inbox', arrival_kind='new',
                               thread_id='thread', processing_complete=0))
    db.finish_email_processing(eid, analyze=True, summarize=True)
    return eid


def test_recovery_and_user_wins():
    with fixture():
        a, b, deleted, stale = [add(n) for n in (3, 4, 5, 6)]
        db.upsert_thread('thread', [], [], '本地上下文', b)
        with db.conn() as c:
            c.execute("UPDATE mail_enrichment_jobs SET claim='abandoned', due_at=1 WHERE email_id=?", (a,))
            c.execute("UPDATE mail_enrichment_jobs SET due_at=? WHERE email_id=?", (time.time()+600, stale))
            c.execute('DELETE FROM emails WHERE id=?', (deleted,))

        def model(_system, prompt, **kw):
            if '测试 3' in prompt:
                db.add_todos(a, [{'title': '自己写的'}], user_edited=True)
            else:
                with db.conn() as c:
                    c.execute("UPDATE emails SET summary='手写',is_read=1 WHERE id=?", (b,))
            return generated()

        def summarize(context):
            db.upsert_thread('thread', [], [], '更新的上下文', stale)
            return '旧上下文'

        with patch.object(jobs.client, 'chat_json', side_effect=model) as llm, \
                patch.object(jobs.analyze, 'thread_summary', side_effect=summarize) as summary:
            jobs.schedule(recover=True)
            idle()
            assert llm.call_count == 2 and summary.call_count == 1
            assert db.get_thread('thread')['summary'] == '更新的上下文'
            assert db.get_email(a)['summary'] == '自动摘要'
            assert db.get_email(b)['summary'] == '手写' and db.get_email(b)['is_read']
            assert [t['title'] for t in db.list_todos()] == ['自己写的']
            with db.conn() as c:
                assert [r[0] for r in c.execute('SELECT email_id FROM mail_enrichment_jobs')] == [stale]


def test_retry_limits_and_exclusions():
    with fixture(), patch.object(jobs.client, 'chat_json', return_value=None) as model:
        with patch.object(mailbox_jobs, 'notify_new_message'):
            pipeline.process_message(Mock(), 9, raw(9), history_rank=3, arrival_kind='history')
            pipeline.process_message(Mock(), 2, raw(2), arrival_kind='new')
        idle()
        model.assert_not_called()
        add(10)
        for n in range(3):
            jobs.schedule(recover=True)
            idle()
            jobs.schedule(recover=True)
            idle()
            assert model.call_count == n+1
            with db.conn() as c:
                c.execute('UPDATE mail_enrichment_jobs SET due_at=0')
        with db.conn() as c:
            assert c.execute('SELECT count(*) FROM mail_enrichment_jobs').fetchone()[0] == 0


def test_untrusted_model_fields_and_old_cache():
    with fixture():
        old, fresh, malformed = [add(uid) for uid in (31, 32, 33)]
        db.upsert_thread('thread', [], [], '本地上下文', fresh)
        for eid in (old, fresh):
            assert db.await_mail_priority(eid, db.claim_mail_notification(eid))
        legacy = dict(generated(), todos=[dict(title='旧缓存', deadline={'date': '2026-12-31'})])
        db.save_ai_analysis_cache(jobs.analyze._cache_key('work', db.get_email(old)), 'work',
                                  config.LLM_MODEL, legacy)
        reply = dict(generated(), todos=[
            dict(title='核对合同', deadline=['2026-12-31']),
            dict(title='日期无效', deadline='2026-02-30'),
            dict(title='正常日期', deadline='2026-12-31'),
            dict(title={'name': '不是文字'}), None,
        ])
        invalid = dict(todos={'title': '不是列表'}, priority=[], category={}, summary=[])
        with patch.object(jobs.client, 'chat_json', side_effect=[reply, invalid]) as chat, \
                patch.object(jobs.client, 'chat_completion',
                             return_value={'choices': [{'message': {'content': ['not a string']}}]}):
            jobs.schedule(recover=True)
            idle()
            assert chat.call_count == 2
            assert all(db.get_email(eid)['priority'] == '高' for eid in (old, fresh))
            assert db.get_email(malformed)['priority'] == '中'
            assert set(db.pending_mail_notifications()) == {old, fresh}
            assert {t['title']: t['deadline'] for t in db.list_todos()} == {
                '旧缓存': None, '核对合同': None, '日期无效': None, '正常日期': '2026-12-31'}
            cached = db.get_ai_analysis_cache(jobs.analyze._cache_key('work', db.get_email(fresh)))
            assert cached['todos'][0] == dict(title='核对合同', deadline=None)
            assert jobs.analyze.thread_summary(['fallback']) == 'fallback'
            with db.conn() as c:
                assert c.execute('SELECT count(*) FROM mail_enrichment_jobs').fetchone()[0] == 0


def test_interrupted_commit_recovers_from_cache():
    with fixture(), patch.object(jobs.client, 'chat_json', return_value=generated()) as model:
        eid = add(34)
        assert db.await_mail_priority(eid, db.claim_mail_notification(eid))
        with patch.object(db, 'refresh_generated_todos', side_effect=sqlite3.OperationalError('busy')), \
                patch.object(jobs.log, 'exception') as logged:
            jobs.schedule(recover=True)
            idle()
            logged.assert_called_once()
        assert db.get_email(eid)['priority'] is None and not db.pending_mail_notifications()
        with db.conn() as c:
            assert c.execute('UPDATE mail_enrichment_jobs SET due_at=1 WHERE email_id=?', (eid,)).rowcount == 1
        jobs.schedule(recover=True)
        idle()
        assert model.call_count == 1 and db.pending_mail_notifications() == [eid]
        assert db.get_email(eid)['priority'] == '高'
        assert [t['title'] for t in db.list_todos()] == ['审核合同']


def test_retries_after_fresh():
    with fixture(), patch('app.mail_recovery.discover_legacy'):
        db.set_last_uid('INBOX', 100)
        for uid in range(1, 21):
            db.defer_mail_fetch('INBOX', uid, 'offline', retry_after=0)
        mail = MailClient()
        mail.client = Mock()
        mail.client.select_folder.return_value = {b'UIDVALIDITY': 16}
        mail.client.search.side_effect = [[101], [2, 1]]
        mail.fetch_uid_bounded = lambda uid, folder: raw(uid)
        batch = mail.fetch_new()
        assert len(batch) == 21
        it = iter(batch)
        assert next(it)[0] == 101 and mail.client.search.call_count == 1
        assert [uid for uid, _ in it] == [1, 2]
        assert mail.client.search.call_count == 2 and mail.client.select_folder.call_count == 2
        assert mail.client.search.call_args.args[0] == ['UID', ','.join(map(str, range(1, 21)))]
        assert db.due_mail_fetch_retries('INBOX') == [1, 2]
        for changed in (False, True):
            mail.client.select_folder.side_effect = [{b'UIDVALIDITY': 16}, {b'UIDVALIDITY': 17 if changed else 16}]
            mail.client.search.side_effect = [[102], TimeoutError('lookup')]
            it = iter(mail.fetch_new())
            assert next(it)[0] == 102
            try:
                next(it)
            except (RuntimeError, TimeoutError):
                pass
            else:
                raise AssertionError('failed SEARCH or changed generation accepted')
            assert db.due_mail_fetch_retries('INBOX') == [1, 2]


def test_important_notifications():
    for platform, shell in [('darwin', 'desktop'), ('win32', 'windows_desktop')]:
        _check_important_notifications(platform, shell)


def _check_important_notifications(platform, shell):
    # Simulate only notification dispatch. The enrichment thread needs the real
    # host platform for native QoS, including when this test runs on Windows.
    host = sys.platform
    prefs = {'notifications': 'important', 'muted_threads': []}
    with fixture(), patch.object(mail_assistant, 'preferences', return_value=prefs), \
            patch.object(mailbox_jobs, 'sys', SimpleNamespace(frozen=True, platform=platform)), \
            patch(f'app.{shell}.notify_poll_result', return_value=True) as native, \
            patch.object(jobs.client, 'chat_json', side_effect=lambda *a, **kw: generated()):
        account = {'db_path': config.DB_PATH, 'user': config.IMAP_USER}
        def deliver():
            mailbox_jobs.retry_mail_notifications('fixture', account)

        first, read, muted, risk, star, quiet = [add(uid) for uid in range(20, 26)]
        with db.conn() as c:
            c.execute("UPDATE emails SET verdict='phishing' WHERE id=?", (risk,))
            c.execute("UPDATE emails SET from_addr='star@example.test' WHERE id=?", (star,))
            c.execute("UPDATE emails SET thread_id='muted' WHERE id=?", (muted,))
        with patch.object(db, 'search_contacts', return_value=[{'email': 'star@example.test'}]):
            for eid in (first, read, muted):
                mailbox_jobs.notify_new_message(eid)
                mailbox_jobs.notify_new_message(eid)
            native.assert_not_called()
            mailbox_jobs.notify_new_message(risk)
            mailbox_jobs.notify_new_message(star)
            assert native.call_count == 2 and all(c.args[0]['fetched'] for c in native.call_args_list)
        prefs['notifications'] = 'off'
        mailbox_jobs.notify_new_message(quiet)
        assert native.call_count == 3 and not native.call_args.args[0]['fetched']
        native.reset_mock()
        prefs.update(notifications='important', muted_threads=['muted'])
        with db.conn() as c:
            c.execute('UPDATE emails SET is_read=1 WHERE id=?', (read,))
        db.init_db()  # Simulate restart with deferred notifications.
        assert sys.platform == host
        jobs.schedule(recover=True)
        idle()
        assert set(db.pending_mail_notifications()) == {first, read, muted}
        native.side_effect = lambda result: not result['fetched']
        deliver()
        assert native.call_count == 3
        assert [c.args[0]['mail']['id'] for c in native.call_args_list if c.args[0]['fetched']] == [first]
        assert db.get_email(first)['notification_sent'] == 0 and not db.pending_mail_notifications()
        with db.conn() as c:
            c.execute('UPDATE emails SET notification_retry_at=1 WHERE id=?', (first,))
        native.side_effect = None
        deliver()
        deliver()
        assert native.call_count == 4 and db.get_email(first)['notification_sent'] == 1


if __name__ == '__main__':
    test_delivery_before_model()
    test_recovery_and_user_wins()
    test_retry_limits_and_exclusions()
    test_untrusted_model_fields_and_old_cache()
    test_interrupted_commit_recovers_from_cache()
    test_retries_after_fresh()
    test_important_notifications()
    print('Durable asynchronous mail analysis, notification order and batched UID recovery passed')
