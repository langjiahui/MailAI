import sys
import tempfile
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app import assistant_cases as cases, config, db


def reject(fn,*args,**kwargs):
    try:
        fn(*args,**kwargs)
    except ValueError:
        return
    raise AssertionError('Expected rejection')
    raise AssertionError('Expected rejection')


def main():
    with tempfile.TemporaryDirectory() as tmp, patch.object(config,'DB_PATH',str(Path(tmp)/'a.db')), patch.object(config,'IMAP_USER','me@test.com'):
        db.init_db()
        def add(uid, sender, **kw):
            data=dict(uid=uid,subject='项目月报提交',folder='INBOX',from_addr=sender,to_addr='me@test.com',
                      date=datetime.now().isoformat(),status='inbox',verdict='clean',message_id=f'<{uid}@test>',thread_id='abc')
            return db.upsert_email(dict(data,**kw))
        def propose(kind, **data):
            return cases.propose(dict(kind=kind,**data))
        def decide(card, **data):
            return cases.confirm(card['token'],dict(decision='confirm',**data))
        a,b,d='a@test.com','b@test.com','d@test.com'
        start=add(1,'me@test.com',to_addr=','.join([a,b,d]),status='sent')
        x=add(2,a,attachments=[{'name':'报表.xlsx'}])
        y=add(3,b)
        add(4,d,verdict='suspicious')
        add(5,d,subject='无关',thread_id='other')
        assert not cases.intent('不要建立事项')
        reply=cases.reply('帮我跟踪这次各部门月报提交情况，周五前没提交的提醒我。',[start])
        card=cases.center()['cards'][0]
        assert reply['action']['token']==card['token'] and card['kind']=='team'
        assert {r['id'] for r in card['options']}=={start,x,y}
        assert not cases.center()['items']
        cases.confirm(card['token'],dict(decision='later'))
        assert cases.center()['cards'][0]['state']=='later'
        with patch.object(config,'DB_PATH',str(Path(tmp)/'b.db')):
            db.init_db()
            reject(decide,card)
        params=dict(title='收集月报',ids=[start],files=True,deadline=cases.suggested_time('明天'),people=[a,b,d])
        result=decide(card,**params)
        cid=result['id']
        reject(decide,card,**params)
        team=cases.center()['items'][0]
        assert [m['state'] for m in team['members']]==['submitted','missing','waiting'],team
        review=propose('review',id=cid)
        link=propose('link',id=cid)
        decide(review,people=[a])
        reject(decide,link,ids=[x])
        decide(propose('link',id=cid),ids=[x])
        nudge=propose('nudge',id=cid)
        assert len(nudge['drafts'])==2 and not db.list_drafts()
        reject(decide,nudge,drafts=nudge['drafts']+[dict(addr=a,text='oops')])
        assert not db.list_drafts()
        add(6,b,attachments=[{'name':'月报.pdf'}])
        reject(decide,nudge,drafts=nudge['drafts'])
        card=propose('nudge',id=cid)
        assert len(decide(card,drafts=card['drafts'])['drafts'])==1
        assert db.list_drafts()[0]['to_addr']==d
        decide(propose('close',id=cid))
        decide(propose('reopen',id=cid))
        assert len(cases.center()['items'][0]['events'])==6
        report=propose('report',id=cid)
        assert '1 / 3' in report['report']
        draft=decide(report,report=report['report'])['drafts'][0]
        assert not db.get_draft(draft)['to_addr']
        edit=propose('edit',id=cid)
        decide(edit,**params)
        assert cases.center()['items'][0]['ids']==[start]
        stale=propose('create',ids=[x])
        with db.conn() as c:
            c.execute('UPDATE assistant_case_cards SET created=0 WHERE token=?',(stale['token'],))
        reject(decide,stale,**dict(params,ids=[x]))
        assert not cases.signals()['count']
        other=propose('create',ids=[x])
        assert cases.signals()['count']==1
        cases.confirm(other['token'],dict(decision='dismiss'))
        assert not cases.signals()['count']
        def sent(body,ok=True):
            mid=db.create_sent_message(dict(body_html=body,subject='项目方案修改',from_addr='me@test.com',to_addr=a))
            db.finish_sent_message(mid,ok=ok)
            return mid
        sent('我会尽快回复',False)
        sent('收到<blockquote>我明天提交报告</blockquote>')
        sent('如后续有正式事项需要沟通，我将另行发送邮件说明。')
        sent('如通知显示存在异常，或您希望进一步确认其他相关设置，烦请回复本邮件说明情况，我们将根据反馈跟进处理。')
        mid_dismiss=sent('我明天下午把测试记录发给你。')
        assert cases.signals()['promises']==[-mid_dismiss]
        dismissed=propose('promise',ids=[-mid_dismiss],decision='dismiss')
        assert dismissed['state']=='dismiss' and not cases.signals()['count']
        assert not cases.center()['suggestions']
        mid=sent('好的，我周五之前把修改后的方案发给您。')
        assert len(cases.center()['suggestions'])==1,cases.center()['suggestions']
        assert cases.signals()['promises']==[-mid]
        card=propose('promise',ids=[-mid])
        assert not cases.signals()['promises']
        assert not db.list_todos()
        result=decide(card,ids=[-mid],title=card['title'],deadline=params['deadline'],people=[a])
        assert db.list_todos()[0]['remind_at']==params['deadline']
        sent('已提交修改后的方案，请查收。')
        with db.conn() as c:
            c.execute("UPDATE sent_messages SET sent_at='2099-01-01' WHERE id>?",(mid,))
        card=propose('close',id=result['id'])
        assert card['proof'] and db.list_todos()
        decide(card)
        assert not db.list_todos()
        decide(propose('reopen',id=result['id']))
        assert db.list_todos()[0]['remind_at']==params['deadline']
        with db.conn() as c:
            c.execute("UPDATE todos SET remind_at='2021-01-01T10:00' WHERE id=?",(result['todo'],))
        assert cases.signals()['due'][0]['id']==result['todo']
        print('PASS cases, review, stale evidence, drafts, commitments and isolation')


if __name__=='__main__':
    main()
