"""Large local mailboxes: bounded I/O, complete filters, stable paging and recovery."""
from contextlib import contextmanager
from datetime import datetime,timedelta
import json
from pathlib import Path
import sys
import tempfile
import time
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app import db,mail_identities,mail_list,parser,system_settings
from app.account_context import use
from app.db import contacts


@contextmanager
def fixture():
    with tempfile.TemporaryDirectory(prefix='mailai-list-') as root:
        values=dict(ACCOUNT_ID='list-fixture',DB_PATH=str(Path(root)/'mail.db'),RAW_DIR=root,IMAP_USER='me@example.test')
        with use(values),patch.object(mail_identities,'schedule'):
            db.init_db();yield Path(root),values


def seed(count,start=0):
    with db.conn() as c:
        c.executemany('''INSERT INTO emails(uid,from_addr,from_name,to_addr,subject,date,status,category,priority,raw_path,recipient_names,is_read,score)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)''',[
            (n+1,'sender@example.test','Known Sender','me@example.test',f'Message {n:06d}',
             (datetime(2025,1,1)+timedelta(seconds=n)).isoformat(),'inbox','Old project' if n==0 else 'Bulk','高' if n==0 else '中',
             '/synthetic-only/missing.eml','{}',int(n%2==0),n%100) for n in range(start,start+count)])


def test_large_mailbox():
    with fixture() as (root,values):
        timings=[];count=0
        with patch.object(parser,'recipient_names_from_raw_path',side_effect=AssertionError('List read an original')),patch.object(parser,'sender_name_from_raw_path',side_effect=AssertionError('List read an original')):
            for size in (6698,10000,50000,100000):
                seed(size-count,count);count=size
                started=time.monotonic();result=mail_list.page({'status':'inbox'})
                timings.append({'messages':size,'first_page_seconds':round(time.monotonic()-started,4),'rows':len(result['items'])})
                assert result['total']==size and len(result['items'])==200 and result['next']
                assert result['items'][0]['uid']==size
                assert not any('body_text' in row or 'body_html' in row for row in result['items'])
                assert '/synthetic-only/' not in json.dumps(result), 'List exposed original storage paths'
                # Changing read state must not invalidate the expensive address map.
                before=len(contacts._recipient_header_name_cache)
                db.set_mail_state(result['items'][0]['id'],is_read=True)
                again=mail_list.page({'status':'inbox'})
                assert len(contacts._recipient_header_name_cache)==before
                assert again['total']==size
            query = {'assistant_query':'from:"Known Sender" in:all', 'excluded_ids':[1]}
            started = time.monotonic()
            first = mail_list.page(query)
            import sqlite3
            from threading import Event
            interrupted = Event()
            interrupted.set()
            try:
                mail_list.page(query, cancelled=interrupted)
            except sqlite3.OperationalError as exc:
                assert exc.sqlite_errorcode == sqlite3.SQLITE_INTERRUPT
            else:
                raise AssertionError('Superseded assistant list still ran to completion')
            next_page = mail_list.page(query, cursor=first['next'])
            assert first['total'] == next_page['total'] == 99999 and first['facets']['categories'] == {'Bulk':99999}
            ids = [row['id'] for page in (first, next_page) for row in page['items']]
            assert len(set(ids)) == len(ids) == 400 and 1 not in ids
            assert all('body_text' not in row for row in first['items'])
            assert mail_list.page({**query, 'category':'Old project'})['total'] == 0
            timings.append({'assistant_matches':first['total'], 'first_two_pages_and_refinement_seconds':round(time.monotonic()-started, 3)})
            with db.conn() as c:
                c.execute("INSERT INTO mail_tags(name) VALUES('Old label')")
                c.execute("INSERT INTO email_tags(email_id,tag_id) SELECT id,1 FROM emails WHERE uid=1")
            old=mail_list.page({'status':'inbox','tags':['Old label']})
            assert old['total']==1 and old['items'][0]['uid']==1, 'Server filtering missed mail outside the first page'
            assert mail_list.page({'category':'Old project'})['total']==1
            unread=mail_list.page({'unread':True});assert unread['total']==49996
            assert all(not row['is_read'] for row in unread['items'])
            assert result['facets']['categories']=={'Bulk':99999,'Old project':1}
            assert old['facets']['tags']['Old label']==1
            assert mail_list.page({'status':'inbox'},around_id=1)['items'][0]['uid']==1
            first=mail_list.page({'status':'inbox'},limit=200)
            second=mail_list.page({'status':'inbox'},limit=200,cursor=first['next'])
            assert not ({r['id'] for r in first['items']} & {r['id'] for r in second['items']})
            db.upsert_email({'uid':200000,'from_addr':'new@example.test','date':'2030-01-01','subject':'New','status':'inbox'})
            try:mail_list.page({'status':'inbox'},cursor=first['next'])
            except mail_list.StalePage:pass
            else:raise AssertionError('Mixed stale page versions')
            refreshed=mail_list.page({'status':'inbox'},cursor=first['next'],refresh=True)
            assert refreshed['items'][0]['id']==second['items'][0]['id'], 'Refreshing older pages jumped to the newest mail'
            assert refreshed['total']==100001
            try:mail_list.page({'status':'trash'},cursor=first['next'])
            except ValueError:pass
            else:raise AssertionError('Cursor reused across a different filter')
        print(json.dumps(timings))


def test_mailbox_facet_counts():
    with fixture():
        seed(5)
        with db.conn() as c:
            c.execute("""UPDATE emails SET category=CASE WHEN uid<=3 THEN 'A' ELSE '' END,
                         verdict='clean',score=CASE WHEN uid IN (1,4) THEN 90 ELSE 0 END""")
        q={'status':'inbox'}
        result=mail_list.page(q,limit=1)
        assert result['total']==5 and len(result['items'])==1
        assert result['facets']['risk']=={'clean':3,'phishing':2}
        assert result['facets']['categories']=={'A':3,'未分类':2}
        selected=mail_list.page({**q,'category':'A','verdict':'phishing'})
        assert selected['total']==1
        assert selected['facets']['risk']=={'clean':2,'phishing':1}
        assert selected['facets']['categories']=={'A':1,'未分类':1}
        assert mail_list.page({**q,'domain':'no-match.test'})['total']==0


def test_inbox_unread_counts():
    with fixture() as (root, owner):
        other = dict(owner, ACCOUNT_ID='other', DB_PATH=str(root/'other.db'), IMAP_USER='other@example.test')
        registry = {'accounts': {
            account['ACCOUNT_ID']: {'db_path': account['DB_PATH'], 'user': account['IMAP_USER']}
            for account in (owner, other)
        }}
        # Three unseen copies from the owner must remain in the ordinary inbox
        # without producing a badge that opens an empty unread list.
        with db.conn() as c:
            c.executemany('INSERT INTO emails(uid,from_addr,to_addr,score) VALUES(?,?,?,?)', [
                (1, 'me@example.test', 'me@example.test', 0),
                (2, 'ME@example.test', 'me@example.test', 40),
                (3, ' me@example.test ', 'me@example.test', 90),
            ])
            c.execute("INSERT INTO emails(uid,status) VALUES(4,'trash'),(5,'quarantine')")
            c.execute("INSERT INTO emails(uid,remote_missing) VALUES(6,1)")
        query = {'status':'inbox', 'unread':True}
        with patch.object(system_settings, '_load_registry', return_value={'accounts': {}}):
            assert system_settings.unread_inbox_count() == 0
        ordinary = mail_list.page({'status':'inbox'})
        assert ordinary['total'] == 3
        assert all(r['direction']=='outgoing' and not r['is_read'] for r in ordinary['items'])
        empty = mail_list.page(query)
        assert empty['total'] == 0 and not empty['facets']['risk']
        assert empty['inbox_by_account'] == {'list-fixture': {'inbox':3, 'unread':0}}

        with use(other):
            db.init_db()
            assert mail_list.page(query)['inbox_by_account'] == {'other': {'inbox':0, 'unread':0}}
            with db.conn() as c:
                c.execute("""INSERT INTO emails(uid,from_addr,is_local_archive,score) VALUES
                    (1,'other@example.test',0,0), (2,'me@example.test',0,90), (3,NULL,1,0)""")
        with patch.object(system_settings, '_load_registry', return_value=registry), \
             patch.object(system_settings.credential_store, 'load', return_value=''), \
             patch.object(system_settings.credential_store, 'is_migrated', return_value=False):
            expected = {'list-fixture': {'inbox':3, 'unread':0}, 'other': {'inbox':3, 'unread':2}}
            accounts = system_settings.public_config()['accounts']
            assert {a['id']: {k:a[k] for k in ('inbox','unread')} for a in accounts} == expected
            assert system_settings.unread_inbox_count() == 2
            unified = {'unified':True, 'unread':True}
            first = mail_list.page(unified, limit=1)
            assert first['total'] == 2 and first['facets']['risk'] == {'clean':1, 'phishing':1}
            assert first['inbox_by_account'] == expected and first['next']
            second = mail_list.page(unified, limit=1, cursor=first['next'])
            assert second['inbox_by_account'] == expected and not second['next']
            assert {r['_account_id'] for r in first['items'] + second['items']} == {'other'}
            filtered = mail_list.page({**unified, 'verdict':'suspicious'})
            assert filtered['total'] == 0 and filtered['inbox_by_account'] == expected
            registry['accounts']['other']['visible'] = False
            assert mail_list.page(unified)['inbox_by_account'] == empty['inbox_by_account']
            assert system_settings.unread_inbox_count() == 0


def test_complete_pagination_and_conversations():
    with fixture():
        seed(6698)
        for order in ('date-desc','date-asc','score-desc'):
            cursor='';seen=[]
            while True:
                result=mail_list.page({'sort':order},cursor=cursor)
                seen.extend(row['id'] for row in result['items']);cursor=result['next']
                if not cursor:break
            assert len(seen)==len(set(seen))==6698
        with db.conn() as c:c.execute("UPDATE emails SET thread_id='shared' WHERE uid<=500")
        groups=mail_list.page({'conversations':True,'sort':'date-asc'})
        assert groups['items'][0]['_conversationCount']==500 and groups['total']==6698
        # Frozen ordering uses actual instants, including legacy local dates.
        db.upsert_email({'uid':9000,'date':'2030-01-01T12:00:00+08:00','subject':'timezone'})
        db.upsert_email({'uid':9001,'date':'2030-01-01T04:00:00Z','subject':'timezone'})
        dates=mail_list.page({})['items'][:2];assert [r['uid'] for r in dates]==[9001,9000]
        with db.conn() as c:
            plan=' '.join(str(tuple(row)) for row in c.execute('EXPLAIN QUERY PLAN SELECT id FROM emails WHERE status=? AND remote_missing=0 ORDER BY list_date DESC,id DESC LIMIT 201',('inbox',)))
        assert 'idx_mail_list_status_date' in plan


def test_legacy_identity_recovery():
    with fixture() as (root,values):
        original=root/'legacy.eml'
        raw='From: 发送人 <sender@example.test>\r\nTo: 收件人 <recipient@example.test>\r\n\r\nbody'.encode()
        original.write_bytes(raw)
        email_id=db.upsert_email({'uid':1,'from_addr':'sender@example.test','from_name':'损坏�','to_addr':'recipient@example.test','raw_path':str(original)})
        contacts._recipient_header_name_cache.clear()
        with patch.object(parser,'recipient_names_from_raw_path',side_effect=AssertionError('Foreground raw I/O')):
            assert mail_list.page({})['total']==1
        mail_identities.repair()
        with patch.object(parser,'recipient_names_from_raw_path',side_effect=AssertionError('Reparsed recovered names')),patch.object(parser,'sender_name_from_raw_path',side_effect=AssertionError('Reparsed sender')):
            assert db.contact_display_names(['sender@example.test'],allow_raw=False)['sender@example.test']['name']=='发送人'
            assert db.contact_display_names(['recipient@example.test'],allow_raw=False)['recipient@example.test']['name']=='收件人'
            with db.conn() as c:revision=c.execute('SELECT value FROM mail_identity_revision').fetchone()[0]
            db.set_mail_state(email_id,is_read=True)
            with db.conn() as c:assert c.execute('SELECT value FROM mail_identity_revision').fetchone()[0]==revision
        assert db.get_email(email_id)['from_name']=='损坏�' and original.read_bytes()==raw
        # Restoring another snapshot at the same location must not reuse names
        # cached under the previous snapshot's coincidentally equal revision.
        db.init_db()
        assert not any(key[0]==values['DB_PATH'] for key in contacts._recipient_header_name_cache)
        db.upsert_email({'uid':1,'from_name':'人工更新'})
        with db.conn() as c:assert not c.execute('SELECT 1 FROM mail_identity_cache WHERE email_id=?',(email_id,)).fetchone()
        mail_identities.repair();assert db.get_email(email_id)['from_name']=='人工更新'


def test_special_and_unified():
    from app.web.routes import compose, mail_read
    with fixture() as (root,values):
        seed(3)
        sent=db.create_sent_message({'from_addr':'me@example.test','to_addr':'recipient@example.test','subject':'Local receipt','body_html':'<p>hello</p>','attachments':[{'filename':'large.bin','data_base64':'A'*100000,'size':75000}]})
        db.finish_sent_message(sent,ok=True,message_id='same@example.test')
        db.upsert_email({'uid':20,'status':'sent','message_id':'same@example.test','subject':'Server duplicate','date':'2026-11-03','raw_path':'/do-not-read','body_html':'HUGE BODY'})
        server_only=db.upsert_email({'uid':21,'status':'sent','subject':'Server only','date':'2026-11-03','raw_path':'/do-not-read','body_html':'HUGE BODY'})
        # Stale hidden duplicate with the same Message-ID must not block deleting the active copy.
        with db.conn() as c:
            c.execute("INSERT INTO emails(uid,status,message_id,subject,date,remote_missing,raw_path) VALUES(99,'sent','same@example.test','Stale duplicate','2026-11-01',1,'/do-not-read')")
        db.save_draft({'subject':'Draft','body_html':'<p>draft</p>'})
        with patch('app.web.routes.compose.extract_rich_body',side_effect=AssertionError('List reconstructed body')):
            result=mail_list.page({'special':'sent'})
            assert result['total']==2 and len(result['items'])==2
            assert [r['id'] for r in mail_list.page({'special':'sent','assistant_query':'in:sent to:recipient@example.test'})['items']] == [sent]
            assert [r['id'] for r in mail_list.page({'special':'sent','assistant_query':'in:sent subject:"Server only"'})['items']] == [-server_only]
            assert mail_list.page({'special':'drafts','assistant_query':'in:drafts subject:Draft'})['total'] == 1
            assert result['counts']['totals']['sent']==2
            assert 'data_base64' not in json.dumps(result) and 'HUGE BODY' not in json.dumps(result)
            assert mail_list.page({'special':'drafts'})['total']==1
            receipt=db.create_sent_message({'from_addr':'me@example.test','to_addr':'recipient@example.test','subject':'Receipt without server copy','body_html':'<p>local</p>'})
            db.finish_sent_message(receipt,ok=True,message_id='local-only@example.test')
            for scope in ({'status':'inbox'},{'special':'sent'},{'special':'drafts'}):
                assert mail_list.page(scope)['counts']['totals']['sent']==3
        with patch.object(db,'get_sent_message',side_effect=AssertionError('Preview loaded a complete receipt')), \
             patch.object(db,'get_email',side_effect=AssertionError('Preview loaded a complete server message')):
            assert compose.api_sent_preview(sent) == {'body_text':'hello'}
            assert compose.api_sent_preview(-server_only) == {'body_text':'HUGE BODY'}
        # Deleting a remote-only sent message removes it from Sent and is idempotent on repeat calls.
        deleted=compose.api_delete_sent_message(-server_only)
        assert deleted['completed']==1 and not deleted['failed']
        assert mail_list.page({'special':'sent'})['total']==2
        assert compose.api_delete_sent_message(-server_only).get('already_trashed') is True
        # Deleting a receipt-backed sent message ignores stale duplicates and keeps receipts hidden across trash phases.
        deleted_local=compose.api_delete_sent_message(sent)
        assert deleted_local['completed']==1 and not deleted_local['failed']
        assert mail_list.page({'special':'sent'})['total']==1
        with db.conn() as c:
            c.execute("UPDATE emails SET pending_action='trash_local' WHERE uid=20")
        assert mail_list.page({'special':'sent'})['total']==1
        assert mail_list.page({'special':'sent'})['counts']['totals']['sent']==1
        assert mail_read.api_mailbox_counts()['totals']['sent']==1
        assert all(item.get('id')!=sent for item in compose.api_sent_messages())
        assert compose.api_delete_sent_message(sent).get('already_trashed') is True
        from app.mail_undo import restore
        from app.web.schemas import SentTrashRequest
        assert db.cancel_pending_trash(server_only)
        copy = db.upsert_email({'uid':22,'folder':'Sent','status':'sent','message_id':'mutual@example.test','subject':'Receipt copy'})
        local = db.create_sent_message({'to_addr':'recipient@example.test','subject':'Receipt record'})
        db.finish_sent_message(local,ok=True,message_id='mutual@example.test')
        unconfirmed = db.create_sent_message({'to_addr':'recipient@example.test','subject':'Still sending'})
        inbox = db.list_emails(status='inbox',days=9999,limit=1)[0]['id']
        batch = compose.api_bulk_trash_sent(SentTrashRequest(ids=[-server_only, local, local, receipt, unconfirmed, -inbox]))
        assert batch['queued'] == 2 and batch['completed'] == 3 and batch['local_removed'] == 1
        assert {row['id'] for row in batch['failed']} == {unconfirmed, -inbox}
        assert db.get_sent_message(receipt)['local_deleted_at']
        assert db.get_sent_message(unconfirmed)['status'] == 'sending'
        assert all(row['id'] != receipt for row in mail_list.page({'special':'sent'})['items'])
        assert db.get_email(inbox)['status'] == 'inbox' and not db.get_email(inbox)['pending_action']
        assert db.get_email(copy)['pending_action'] == 'trash'
        repeated = compose.api_bulk_trash_sent(SentTrashRequest(ids=[-server_only, local]))
        assert repeated['completed'] == repeated['reconciled'] == 2 and repeated['undo_token'] is None
        assert not restore(batch['undo_token'])['failed']
        assert not db.get_email(server_only)['pending_action'] and not db.get_email(copy)['pending_action']
        assert not db.get_sent_message(receipt)['local_deleted_at']
        legacy = db.create_sent_message({'subject':'Legacy receipt without Message-ID'})
        db.finish_sent_message(legacy,ok=True)
        single = compose.api_delete_sent_message(legacy)
        assert single['completed'] == single['local_removed'] == 1 and single['queued'] == 0
        assert single['undo_token'] and not single['failed']
        assert db.get_sent_message(legacy)['local_deleted_at']
        assert restore(single['undo_token'])['ok']
        assert not db.get_sent_message(legacy)['local_deleted_at']
        other=dict(values,ACCOUNT_ID='other',DB_PATH=str(root/'other.db'),IMAP_USER='other@example.test')
        with use(other):db.init_db();seed(3)
        registry={'accounts':{key:{'db_path':v['DB_PATH'],'user':v['IMAP_USER']} for key,v in [('a',values),('b',other)]}}
        with patch.object(system_settings,'_load_registry',return_value=registry):
            cursor='';seen=[]
            while True:
                result=mail_list.page({'unified':True},limit=2,cursor=cursor)
                assert result['total']==6
                assert result['facets']['categories']=={'Old project':2,'Bulk':4}
                assert sum(result['facets']['risk'].values())==6
                seen.extend((r['_account_id'],r['id']) for r in result['items']);cursor=result['next']
                if not cursor:break
            assert len(seen)==len(set(seen))==6
            registry['accounts']['b']['visible']=False
            assert mail_list.page({'unified':True})['total']==3


def test_failed_and_late_sent_deletions():
    from app.mail_undo import restore
    from app.productivity import search
    from app.web.routes import compose, mail_read
    from app.web.schemas import SentTrashRequest
    with fixture():
        failed = db.create_sent_message({'subject':'Failed fixture', 'body_html':'<p>Unsent body</p>'})
        db.finish_sent_message(failed, ok=False, error='至少需要一个收件人')
        assert compose.api_sent_preview(failed) == {'body_text':'Unsent body'}
        message_id = '<late-copy@example.test>'
        receipt = db.create_sent_message({'subject':'Late copy fixture', 'message_id':message_id})
        db.finish_sent_message(receipt, ok=True, message_id=message_id)
        inbox = db.upsert_email({'uid':91, 'status':'inbox', 'message_id':message_id})
        with patch.object(compose.smtp_client, 'send', side_effect=AssertionError('SMTP called during deletion')):
            removed = compose.api_bulk_trash_sent(SentTrashRequest(ids=[failed,receipt]))
        assert removed['ok'] and removed['completed'] == removed['local_removed'] == 2
        assert removed['queued'] == 0
        assert compose.api_delete_sent_message(failed)['already_trashed']
        db.init_db()
        assert mail_list.page({'special':'sent'})['total'] == 0
        assert mail_read.api_mailbox_counts()['totals']['sent'] == 0
        assert not compose.api_sent_messages()
        assert not search({'mailbox':'sent', 'query':'Late copy fixture'})['items']
        copy = db.upsert_email({'uid':92, 'folder':'Sent', 'status':'sent',
                                'review_source':'folder_sync', 'message_id':message_id.upper()})
        db.reconcile_folder('Sent', [92])
        assert db.get_email(copy)['pending_action'] == 'trash'
        assert db.get_email(inbox)['remote_missing'] == 0
        assert mail_list.page({'special':'sent'})['total'] == 0
        assert {row['id'] for row in mail_list.page({'status':'trash'})['items']} == {copy}
        assert restore(removed['undo_token'])['ok']
        assert not db.get_email(copy)['pending_action']
        assert {row['id'] for row in mail_list.page({'special':'sent'})['items']} == {failed,receipt}
        with db.conn() as connection:
            connection.execute('UPDATE emails SET remote_missing=1 WHERE id=?', (copy,))
        assert compose.api_delete_sent_message(receipt)['local_removed'] == 1
        from app import pipeline
        pipeline._store_folder_message('Sent', 'sent', 92, b'Subject: Fixture\r\n\r\nBody', ['\\Seen'])
        assert db.get_email(copy)['pending_action'] == 'trash'
        assert db.cancel_pending_trash(copy)
        assert not db.get_sent_message(receipt)['local_deleted_at']
        assert compose.api_delete_sent_message(receipt)['queued'] == 1
        assert db.finish_trash_action(copy, 'Trash', 192)
        assert {row['id'] for row in mail_list.page({'special':'sent'})['items']} == {failed}
        assert {row['id'] for row in mail_list.page({'status':'trash'})['items']} == {copy}


def test_refresh_window():
    with fixture():
        seed(1002)
        filters = {'status':'inbox'}
        current = mail_list.page(filters, refresh=True, window_pages=5)
        assert len(current['items']) == 1000 and len(current['boundaries']) == 5
        assert current['boundaries'][0] == mail_list.page(filters)['next']
        tokens = ','.join(current['snapshots'])
        seed(1,1002)
        delta = mail_list.page(filters, refresh=True, window_pages=5, bases=tokens)
        assert delta['items'][0]['subject'] == 'Message 001002'
        assert delta['items'][1:] == list(range(999))
        assert delta['total'] == 1003
        following = mail_list.page(filters, cursor=delta['next'])
        assert len(following['items']) == 3
        assert not set(row['id'] for row in following['items']) & {row['id'] for row in current['items'][:-1]}
        with db.conn() as c:
            c.execute("UPDATE emails SET subject='Changed' WHERE uid=1002")
        edited = mail_list.page(filters, refresh=True, window_pages=5, bases=tokens)
        assert edited['items'][1]['subject'] == 'Changed'
        mail_list._page_hashes.clear()
        recovered = mail_list.page(filters, refresh=True, window_pages=5, bases=tokens)
        assert all(isinstance(row,dict) for row in recovered['items'])


if __name__=='__main__':
    test_refresh_window()
    test_mailbox_facet_counts()
    test_inbox_unread_counts()
    test_large_mailbox();test_complete_pagination_and_conversations();test_legacy_identity_recovery();test_special_and_unified()
    test_failed_and_late_sent_deletions()
    print('PASS bounded mailbox reads, 100k metadata, complete facets, stable cursors, identities, special and unified mailboxes')
