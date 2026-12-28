import sys
import tempfile
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app import assistant_desk as desk, assistant_cases as cases, config, db


def reject(fn,*args,**kwargs):
    try:
        fn(*args,**kwargs)
    except ValueError:
        return
    raise AssertionError('Expected rejection')


def main():
    import io
    import zipfile
    from email.message import EmailMessage
    with tempfile.TemporaryDirectory() as tmp, patch.object(config,'DB_PATH',str(Path(tmp)/'a.db')),patch.object(config,'IMAP_USER','me@test.com'):
        db.init_db()
        addr='peer@test.com'
        path=Path(tmp)/'test.eml'
        msg=EmailMessage()
        msg.set_content('test')
        msg.add_attachment(b'Hello',maintype='text',subtype='plain',filename='report.txt')
        path.write_bytes(msg.as_bytes())
        eid=db.upsert_email(dict(uid=1,subject='项目报告',folder='INBOX',from_addr=addr,to_addr=config.IMAP_USER,
            verdict='clean',status='inbox',body_text='请确认交期',raw_path=str(path),attachments=[dict(name='report.txt')],date=datetime.now().isoformat()))
        assert desk.overview()['profiles'][0]['reply']==1
        style=desk.proposal(dict(kind='style',address=addr))
        assert not desk.preference(dict(to_addr=addr))
        desk.confirm(style['token'],dict(confirm=True,style='简洁'))
        assert desk.preference(dict(to_addr=addr))=='简洁'
        assert not desk.preference(dict(to_addr=addr,cc_addr='other@test.com'))
        card=cases.propose(dict(kind='create',ids=[eid]))
        result=cases.confirm(card['token'],dict(decision='confirm',ids=[eid],people=[addr],title='项目报告',deadline=card['deadline']))
        h=desk.proposal(dict(kind='handover',id=result['id']))
        args=dict(confirm=True,text=h['text'],files=[0],export=True,draft=True)
        assert not db.list_drafts()
        with patch.object(config,'DB_PATH',str(Path(tmp)/'b.db')):
            db.init_db()
            reject(desk.confirm,h['token'],args)
        reject(desk.confirm,h['token'],dict(args,confirm=False))
        blob,result=desk.confirm(h['token'],args)
        z=zipfile.ZipFile(io.BytesIO(blob))
        assert len(z.namelist())==2 and '项目报告' in z.read('工作交接.txt').decode('utf8')
        assert not db.get_draft(result['draft'])['to_addr']
        reject(desk.confirm,h['token'],args)
        assert not db.list_sent_messages()
        db.add_todos(eid, [{'title':'核对排期','deadline':datetime.now().date().isoformat()}])
        with db.conn() as c:
            c.execute("UPDATE emails SET arrival_kind='history', date='2000-01-01' WHERE id=?", (eid,))
        day=desk.overview()
        assert not day['replies'] and day['tasks'] and not day['tasks'][0].get('quote')
        with db.conn() as c:
            c.execute("UPDATE emails SET date=?,is_local_archive=1 WHERE id=?", (datetime.now().isoformat(),eid))
        assert not desk.overview()['replies']
        with db.conn() as c:
            c.execute("UPDATE emails SET is_local_archive=0 WHERE id=?", (eid,))
        assert desk.overview()['tasks'][0]['quote']=='请确认交期'
        with db.conn() as c:
            c.execute("UPDATE emails SET thread_id='release-window',body_text=? WHERE id=?",
                      ('请周五前回复。更新：本次提交已取消。',eid))
        assert not desk.overview()['replies']
        with db.conn() as c:
            c.execute("UPDATE emails SET body_text='请周五前回复。',date='2024-10-01',arrival_kind='new' WHERE id=?", (eid,))
        db.upsert_email(dict(uid=9,from_addr='other@test.com',subject='更正',verdict='clean',status='inbox',
            thread_id='release-window',body_text='原计划已取消。',date=datetime.now().isoformat()))
        assert not desk.overview()['replies'], 'A newer message in the same thread cancels a request across senders'
        with db.conn() as c:
            c.execute("UPDATE emails SET thread_id='independent' WHERE uid=9")
            c.executemany("""INSERT INTO emails(uid,folder,is_local_archive,arrival_kind,verdict,status,body_text)
                          VALUES(?, 'LOCAL_IMPORT/INBOX', 1,'history','clean','inbox','请周五前回复。')""",
                          [(i,) for i in range(500)])
        db.upsert_email(dict(uid=12,from_addr='new@test.com',subject='新邮件',verdict='clean',status='inbox',
            body_text='仅供参考',date=datetime.now().isoformat()))
        assert [r['id'] for r in desk.overview()['replies']]==[eid], 'Imports must not displace an active request'
        print('PASS desk, historical mail, reminder sources and handover')


if __name__=='__main__':
    main()
