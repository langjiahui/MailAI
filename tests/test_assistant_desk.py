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
        print('PASS desk and handover')


if __name__=='__main__':
    main()
