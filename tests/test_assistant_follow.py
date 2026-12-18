import sys
import tempfile
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app import assistant_follow as f, config, db


def reject(fn,*args):
    try:
        fn(*args)
    except ValueError:
        return
    raise AssertionError('Expected rejection')


def main():
    from email.message import EmailMessage
    import zipfile
    import io
    from unittest.mock import Mock
    with tempfile.TemporaryDirectory() as tmp, patch.object(config,'DB_PATH',str(Path(tmp)/'a.db')):
        db.init_db()
        def add(uid,**kw):
            row=dict(uid=uid,folder=config.INBOX_FOLDER,status='inbox',verdict='clean',
                     date=datetime.now().isoformat(),subject='采购合同',from_addr='notice@example.com',
                     message_id=f'<{uid}@example.com>')
            return db.upsert_email(dict(row,**kw))
        eid=add(1)
        def act(kind,**data):
            return f.confirm(f.propose(kind,[eid])['token'],data)
        q='这个合同对方还没确认，帮我盯一下，周五没回复就提醒我。'
        card=f.reply(q,[eid])['action']['work']
        assert not f.tracking(eid) and not f.intent('不要帮我盯一下')
        f.confirm(card['token'],{'cancel':True})
        reject(f.confirm,card['token'],card)
        for i in [eid,add(2),add(3)]:
            card=f.propose('watch',[i],'三天后')
            f.confirm(card['token'],card)
            reject(f.confirm,card['token'],card)
        assert f.pattern()['days']==3 and not f.prefs()
        act('habit',days=5,tone='简短')
        assert f.propose('watch',[eid])['days']==5
        act('forget')
        assert not f.prefs() and not f.pattern()
        act('habit',days=4,tone='正式')
        f.work_memory.clear(f.work_memory.settings()['revision'])
        assert not f.prefs()
        act('pause')
        add(4,in_reply_to='<1@example.com>',body_text='交期延期')
        assert not f.listing()['tracks'][-1]['events']
        assert act('resume',goal='交期',deadline=f.deadline('明天',3))['track']['signal']=='blocked'
        send=Mock(return_value=True)
        f.dispatch('work',send)
        f.dispatch('work',send)
        assert send.call_count==1 and f.alerts()[0]['id']==eid
        chase=f.propose('chase',[eid])
        assert not db.list_drafts()
        add(5,in_reply_to='<1@example.com>',body_text='已完成\n> 上次延期')
        reject(f.confirm,chase['token'],chase)
        assert not db.list_drafts()
        assert f.describe(f.tracking(eid))['signal']=='resolved'
        assert db.get_draft(act('chase',text='请确认')['draft'])['to_addr']=='notice@example.com'
        assert act('complete')['track']['state']=='complete'
        assert not f.alerts()
        with db.conn() as c:
            c.execute("UPDATE assistant_followups SET deadline='2020-01-01T00:00' WHERE email_id=2")
        assert f.alerts()[0]['due']
        f.dispatch('work',send)
        f.dispatch('work',send)
        assert send.call_count==2
        msg=EmailMessage()
        msg.set_content('test')
        msg.add_attachment(b'hello',maintype='application',subtype='octet-stream',filename='a.txt')
        path=Path(tmp)/'raw.eml'
        path.write_bytes(msg.as_bytes())
        card=f.propose('files',[add(6,raw_path=str(path))])
        with patch.object(config,'DB_PATH',str(Path(tmp)/'b.db')):
            db.init_db()
            assert not f.listing()['tracks']
            reject(f.confirm,card['token'],{})
        reject(f.confirm,card['token'],dict(selection=[dict(idx=0,stem='../x')]))
        blob=f.confirm(card['token'],dict(selection=[dict(idx=0,stem='交期')]))
        assert zipfile.ZipFile(io.BytesIO(blob)).read('文档/交期.txt')==b'hello'
    print('PASS follow-up cards')


if __name__=='__main__':
    main()
