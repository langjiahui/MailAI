"""Review before writes, partial failure recovery, undo binding and future-only routing."""
import logging
import sys
import tempfile
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import assistant_plans as plans, assistant_actions, config, db, mail_undo
from app.web.routes.assistant import disable_folder_rule


def main():
    with tempfile.TemporaryDirectory() as temp, patch.object(config,'DB_PATH',str(Path(temp)/'mail.db')), \
            patch.object(plans.ops,'MailClient') as client, patch.object(mail_undo,'MailClient',client):
        db.init_db()
        def add(uid, verdict='clean', subject='项目周报', sender='news@example.com'):
            return db.upsert_email(dict(uid=uid,folder=config.INBOX_FOLDER,status='inbox',verdict=verdict,
                                        subject=subject,from_addr=sender))
        eid = add(10,'suspicious')
        other = add(11)
        risk = add(12,'phishing')
        wrong = add(13,subject='月报')
        different = add(14,sender='other@example.com')
        mail = client.return_value.__enter__.return_value
        mail.move.side_effect = [100,101,102,103]
        folder = {'name':'资讯','selectable':True}
        mail.list_mailboxes.return_value = []
        def propose(q):
            return plans.attach(assistant_actions.detect_proposal(q,[eid]))['plan']
        def rejected(token,data):
            try:
                plans.confirm(token,data)
            except ValueError:
                return
            raise AssertionError('unexpected execution')
        for text in ['不要移动到资讯文件夹','以后这种邮件都移动到资讯文件夹吗？','如果这是正常订阅，帮我放到资讯文件夹']:
            assert not plans.parse(text)
        plan=propose('这是正常订阅，帮我放到资讯文件夹')
        token=plan['token']
        assert [s['checked'] for s in plan['steps']]==[True,True,False]
        assert not plan['trust']
        assert not plans.check_selection(token)['stale']
        with patch.object(db,'get_email',return_value=dict(db.get_email(eid),subject='changed')):
            assert plans.check_selection(token)['stale']
        with patch.object(plans.time,'time',return_value=plan['created']+86401):
            assert plans.check_selection(token)['stale']
        assert plans.status(token)['plan'] is None
        assert plans.status(token,review=True)['plan']['state']=='pending'
        messages=[dict(mail_plan_token=token),dict(mail_plan_token='missing')]
        plans.restore(messages)
        assert messages[0]['mail_plan']['state']=='pending' and messages[1]=={}
        assert plans.preview(token,'周报')['count']==1
        assert not db.get_email(eid)['feedback'] and not plans.history()['rules']
        client.assert_not_called()
        rejected(token,{'selected':['rule','trash']})
        rejected(token,{'selected':[]})
        with patch.object(plans.log,'exception'):
            partial=plans.confirm(token,{'selected':['fp','move','rule'],'keyword':'周报'})
        progress=plans.status(token)
        assert (progress['completed'],progress['failed'],progress['total'])==(1,1,3)
        assert progress['plan']==partial
        assert [s['state'] for s in partial['steps']]==['done','failed','pending']
        assert not db.list_security_allowlist()
        assert not plans.history()['rules']
        mail.list_mailboxes.return_value=[folder]
        result=plans.confirm(token,{'selected':['fp'],'trust':True})
        assert result['state']=='done' and db.get_email(eid)['folder']=='资讯'
        assert len([r for r in db.list_audit_logs(eid) if r['action']=='feedback_fp'])==1
        assert not db.list_security_allowlist()
        rejected(token,{'selected':['move']})
        assert db.get_email(other)['folder']==config.INBOX_FOLDER
        future=propose('以后这种邮件都放到这里')
        assert future['steps'][0]['target']=='资讯'
        plans.confirm(future['token'],{'cancel':True})
        rejected(future['token'],{'selected':['rule']})
        undo=plans.propose_undo(token)
        assert db.get_email(eid)['folder']=='资讯'
        plans.confirm(undo['token'],{'selected':['undo']})
        assert db.get_email(eid)['folder']==config.INBOX_FOLDER
        assert len(plans.history()['rules'])==1
        for item in [risk,wrong,different]:
            plans.route_new(mail,item)
        assert mail.move.call_count==2
        fresh=add(15)
        plans.route_new(mail,fresh)
        assert db.get_email(fresh)['folder']=='资讯'
        rule=plans.history()['rules'][0]
        assert rule['hits']==1
        disable_folder_rule(rule['id'])
        plans.route_new(mail,add(16))
        assert mail.move.call_count==3
        plan=propose('帮我收藏，添加星标')
        plans.confirm(plan['token'],{'selected':['favorite']})
        assert db.get_email(eid)['is_favorite'] and not db.get_email(eid)['is_starred']
    print('PASS mail plan review, partial retry, undo, rule preview and clean-mail matching')


if __name__=='__main__':
    main()
