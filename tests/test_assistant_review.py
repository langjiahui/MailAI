import sys
import tempfile
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app import assistant_review as q, config, db


def reject(fn,*args,**kwargs):
    try:
        fn(*args,**kwargs)
    except ValueError:
        return
    raise AssertionError('Expected rejection')


def main():
    from email.message import EmailMessage
    with tempfile.TemporaryDirectory() as tmp, patch.object(config,'DB_PATH',str(Path(tmp)/'q.db')),patch.object(config,'IMAP_USER','me@example.test'):
        db.init_db()
        def add(uid,body,filename=None,content='',subject='采购合同评审会'):
            row=dict(uid=uid,subject=subject,folder='INBOX',from_addr='li@example.test',to_addr='me@example.test',
                     cc_addr='a@example.test',date=f'2026-12-{uid+10}T10:00',status='inbox',verdict='clean',
                     message_id=f'<{uid}@test>',thread_id='meeting',body_text=body)
            if filename:
                msg=EmailMessage()
                msg.set_content(body)
                msg.add_attachment(content.encode(),maintype='text',subtype='plain',filename=filename)
                path=Path(tmp)/f'{uid}.eml'
                path.write_bytes(msg.as_bytes())
                row.update(attachments=[dict(name=filename)],raw_path=str(path))
            return db.upsert_email(row)
        first=add(1,'合同金额12万元。请问什么时候交货？','合同V1.txt','合同金额12万元\n首付30%')
        second=add(2,'合同金额13万元。请问交期是什么时候？会议时间 2030-01-05 14:00-15:00，地点：三楼会议室。','合同最终版2.txt','合同金额13万元\n首付40%')
        a=q.propose([second])
        assert a['issues'] and a['versions']['合同.txt']==[1,3]
        assert a['schedule']['start']=='2030-01-05T14:00',a['schedule']
        token=a['token']
        assert q.act(token,dict(action='diff',left=1,right=3))['changes']
        v=dict(action='version',ref=3,confirmed=True)
        with patch.object(config,'DB_PATH',str(Path(tmp)/'b.db')):
            db.init_db()
            reject(q.act,token,v)
        reject(q.act,token,dict(v,confirmed=False))
        q.act(token,v)
        reject(q.act,token,v)
        check=q.compose(dict(body_text='金额12万元，详见附件',reply_to_email_id=second,mode='reply_all',to_addr='li@example.test',attachment_names=['合同V1.txt']))
        assert check['issues'] and check['people']==['a@example.test'] and check['files'] and check['missing']
        same=q.compose(dict(body_text='',attachment_names=['合同最终版2.txt'],attachment_digests=['wrong']))
        assert same['files']
        assert not q.compose(dict(body_text='',attachment_names=['合同最终版2.txt'],attachment_digests=[a['docs'][3]['digest']]))['files']
        assert not db.list_drafts()
        q.act(token,dict(action='draft',confirmed=True,body='请确认金额'))
        assert len(db.list_drafts())==1
        def event(card,**kw):
            data=dict(action='schedule',event=0,title='采购合同评审会',location='三楼',start='2030-01-05T14:00',end='2030-01-05T15:00',remind=True,prepare=True,confirmed=True)
            data.update(kw)
            data['preview']=q.act(card['token'],dict(data,action='preview'))
            return data
        data=event(a)
        assert not db.list_todos()
        with db.conn() as c:
            c.execute("INSERT INTO calendar_events(title,start_at,end_at,created_at) VALUES('已约','2030-01-05T14:30:00','2030-01-05T16:00:00','now')")
        reject(q.act,token,data)
        data=event(a)
        assert data['preview']['conflicts']
        reject(q.act,token,data)
        result=q.act(token,dict(data,accept=True))
        assert len(db.list_todos())==2
        reject(q.act,token,data)
        updated=q.propose([add(3,'会议调整至2030-01-06 11:00，详见附件')])
        assert updated['warnings']
        q.act(updated['token'],event(updated,event=result['event'],start='2030-01-06T11:00',end='2030-01-06T12:00'))
        assert any(t['remind_at'].startswith('2030-01-06') for t in db.list_todos())
        cancel=q.propose([add(4,'取消本次会议')])
        q.act(cancel['token'],event(cancel,event=result['event']))
        assert not db.list_todos()
        with db.conn() as c:
            assert c.execute('SELECT count(*) FROM calendar_events').fetchone()[0]==1
        stale=q.propose([first])
        with db.conn() as c:
            c.execute("UPDATE emails SET verdict='phishing' WHERE id=?",(first,))
        reject(q.act,stale['token'],dict(action='draft',confirmed=True,body='reject'))
        print('PASS quality proposals, evidence, version, draft, conflict, reschedule and cancel')


if __name__=='__main__':
    main()
