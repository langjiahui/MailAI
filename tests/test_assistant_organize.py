"""Account-scoped history, batch review, retriable failure and undo."""
import sys
import tempfile
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app import assistant_organize as org, config, db, mail_assistant


def reject(fn,*args):
    try:
        fn(*args)
    except ValueError:
        return
    raise AssertionError('Expected rejection')


def main():
    with tempfile.TemporaryDirectory() as tmp, patch.object(config,'DB_PATH',str(Path(tmp)/'a.db')), \
            patch.object(org.plans.ops,'MailClient') as client, patch.object(org.mail_undo,'MailClient',client):
        db.init_db()
        mail=client.return_value.__enter__.return_value
        mail.list_mailboxes.return_value=[dict(name='资料',selectable=True)]
        def add(uid,**kw):
            row=dict(uid=uid,folder=config.INBOX_FOLDER,status='inbox',verdict='clean',
                     date=datetime.now().isoformat(),subject='系统通知',is_automated=1,from_addr='notice@example.com')
            return db.upsert_email(dict(row,**kw))
        ids=[add(i) for i in range(1,7)]
        news=add(7,is_automated=0,subject='每日行业简报')
        add(8,verdict='suspicious')
        star=add(9)
        add(10,subject='验证码通知')
        fav=add(11)
        with db.conn() as c:
            c.execute('UPDATE emails SET is_starred=1 WHERE id=?',(star,))
            c.execute('UPDATE emails SET is_favorite=1 WHERE id=?',(fav,))
        assert org.suggestion()['kind']=='history'
        org.request({'mode':'later'})
        assert not org.suggestion()
        org.request({'mode':'resume'})
        hint=org.suggestion()
        assert org.request({'mode':'suggest','hint':hint})['count']==6
        org.request({'mode':'mute'})
        assert org.suggestion()['muted']
        org.request({'mode':'resume'})
        q='帮我整理一下最近一个月的订阅邮件'
        assert not org.intent('不要整理历史邮件') and not org.intent(q+'吗？')
        plan=mail_assistant.ask(q)['action']['plan']
        assert plan['count']==7,plan
        assert not org.build({'selected':True},[])
        assert org.build({'selected':True},ids[:2])['count']==2
        assert org.build({'similar':True},[news])['count']==6
        client.assert_not_called()
        token=plan['token']
        choices=[dict(key=g['key'],ids=[i['id'] for i in g['items'] if i['id']!=ids[0]],
                      op='star' if g['label']=='行业资讯' else 'read') for g in plan['groups']]
        reject(org.execute,token,{'selected':[dict(choices[0],ids=[999])]})
        reject(org.execute,token,{'selected':[dict(choices[0],op='move',target='Trash')]})
        reject(org.plans.confirm,token,{'selected':['star']})
        mail.set_flagged.side_effect=OSError('offline')
        with patch.object(org.log,'warning'):
            result=org.execute(token,{'selected':choices})
        assert result['state']=='failed'
        status=org.plans.status(token)
        assert status['completed']+status['failed']==status['total']==6
        assert 0<status['failed']<6
        assert not db.get_email(ids[0])['is_read'] and db.get_email(ids[1])['is_read']
        mail.set_flagged.side_effect=None
        with patch.object(db,'queue_seen_sync',side_effect=AssertionError('double execution')):
            done=org.execute(token,{'retry':True})
        assert done['state']=='done' and db.get_email(news)['is_starred']
        reject(org.execute,token,{'selected':choices})
        for group in done['groups']:
            org.undo(token,group['undos'][0]['token'])
        assert not db.get_email(news)['is_starred'] and not db.get_email(ids[1])['is_read']
        with db.conn() as c:
            c.execute("INSERT INTO assistant_folder_rules(sender,keyword,target) VALUES('notice@example.com','通知','资料')")
        plan=org.request({'mode':'rule','id':1})
        assert plan['count']==6 and plan['groups'][0]['target']=='资料'
        mail.move.side_effect=[501,502,503]
        ret=org.execute(plan['token'],{'selected':[dict(key='0',op='move',target='资料',ids=ids[:3])]})
        assert ret['state']=='done' and db.get_email(ids[2])['folder']=='资料'
        assert db.get_email(ids[4])['folder']==config.INBOX_FOLDER
        with db.conn() as c:
            c.execute('UPDATE assistant_folder_rules SET enabled=0')
        assert org.suggestion()['kind']=='rule'
        with patch.object(org,'LIMIT',2):
            first=org.store(org.build({}))
            second=org.request({'mode':'next','token':first['token']})
            def members(plan):
                return {i['id'] for g in plan['groups'] for i in g['items']}
            assert first['more'] and second and not members(first)&members(second)
        stale=org.store(org.build({'selected':True},[ids[4]]))
        assert org.plans.check_selection(stale['token'])==dict(stale=False,changed=[])
        db.set_mail_state(ids[4],is_starred=True)
        assert org.plans.check_selection(stale['token'])==dict(stale=False,changed=[ids[4]])
        with patch.object(org.log,'warning'):
            result=org.execute(stale['token'],{'selected':[dict(key='0',ids=[ids[4]],op='read')]})
        assert result['state']=='failed' and not db.get_email(ids[4])['is_read']
        with patch.object(config,'DB_PATH',str(Path(tmp)/'b.db')):
            db.init_db()
            reject(org.execute,token,{'selected':choices})
    print('PASS historical organization, suggestion, batch selection, retry, undo and account isolation')


if __name__=='__main__':
    main()
