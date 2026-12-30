"""Isolated interactive fixture. No live mailbox, model or SMTP connections."""
def main():
    import os
    import sys
    import tempfile
    from pathlib import Path
    from datetime import datetime, timedelta
    persistent = os.environ.get('MAILAI_PREVIEW_HOME')
    if persistent:
        from types import SimpleNamespace
        Path(persistent).mkdir(parents=True,exist_ok=True)
        fixture = SimpleNamespace(name=str(Path(persistent).resolve()))
    else:
        fixture = tempfile.TemporaryDirectory(prefix='mailai-workspace-ui-')
    os.environ.update(MAILAI_HOME=fixture.name, IMAP_USER='work@example.test', IMAP_PASSWORD='fixture',
                      IMAP_HOST='imap.example.test', SMTP_HOST='smtp.example.test', SMTP_USE_IMAP_CREDENTIALS='true',
                      LLM_API_KEY='fixture', LLM_BASE_URL='http://127.0.0.1:9', LLM_MODEL='fixture-model',
                      AUTO_OPEN_BROWSER='false')
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    from app import config, db, system_settings, credential_store, pipeline, smtp_client
    from app.account_context import use
    from app.web import server
    import uvicorn

    credential_store.load = lambda key: 'fixture'
    credential_store.available = lambda: True
    previous = system_settings._load_registry() if persistent else None
    reuse = bool(previous and previous.get('accounts'))
    registry = previous if reuse else {'accounts': {}}
    if reuse:
        for key, account in registry['accounts'].items():
            with use(dict(ACCOUNT_ID=key,DB_PATH=account['db_path'],RAW_DIR=account['raw_dir'],IMAP_USER=account['user'])):
                db.init_db()
    for label in (() if reuse else ('work','personal')):
        user = label + '@example.test'
        key = system_settings._account_key('imap.example.test',user)
        account = dict(user=user, host='imap.example.test',db_path=os.path.join(fixture.name,label+'.db'),
                       raw_dir=os.path.join(fixture.name,label+'-raw'), smtp_host='smtp.example.test', smtp_port=465)
        registry['accounts'][key] = account
        Path(account['raw_dir']).mkdir()
        with use(dict(ACCOUNT_ID=key, DB_PATH=account['db_path'], RAW_DIR=account['raw_dir'], IMAP_USER=user)):
            db.init_db()
            for n in range(325 if os.environ.get('MAILAI_TAG_FIXTURE') == '1' else 12):
                sample = {}
                if os.environ.get('MAILAI_INTERACTIVE_PREVIEW') == '1':
                    text = ['采购合同交期尚未确认，请在周五前反馈项目排期。',
                            '请补充本周完成情况和下周安排，汇总后发给项目组。',
                            '部门培训安排在下周二上午，请提前登记参训名单。'][n%3]
                    sample = dict(summary=text, body_text=text)
                db.upsert_email(dict(uid=n+1,subject=['采购合同交期确认','项目周报与下周安排','部门培训通知'][n%3],
                    from_addr='colleague@example.test',from_name='项目同事',to_addr=user,
                    date=(datetime.now()-timedelta(days=n//3)).isoformat(),status='inbox',category=['项目工作','系统通知'][n%2],
                    priority='高' if n%3==0 else '中',score=40 if n==1 else 0,verdict='suspicious' if n==1 else 'clean',
                    summary=sample.get('summary', '请确认采购合同交期，并在周五前反馈项目排期。附件资料将由项目组另行提供。'),
                    body_text=sample.get('body_text', '您好：\n\n请协助确认本次采购合同的交付时间。项目组计划本周完成评审，请反馈您的意见。\n\n谢谢！')))
            if os.environ.get('MAILAI_INSIGHTS_FIXTURE') == '1':
                from email.message import EmailMessage
                msg=EmailMessage()
                msg.set_content('Meeting')
                stamp=(datetime.now()+timedelta(days=1)).strftime('%Y%m%dT103000')
                msg.add_attachment(('BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:qa1\r\n'
                    f'DTSTART:{stamp}\r\nSUMMARY:联调会议\r\nEND:VEVENT\r\nEND:VCALENDAR').encode(),
                    maintype='text',subtype='calendar',filename='meet.ics')
                path=Path(account['raw_dir'])/'meet.eml'
                path.write_bytes(msg.as_bytes())
                db.upsert_email(dict(uid=401,subject='会议邀请',from_addr='pm@example.test',date=datetime.now().isoformat(),
                    raw_path=str(path),message_id='<meeting@example.test>',attachments=[{'name':'meet.ics'}]))
                db.upsert_email(dict(uid=402,subject='登录验证码',body_text='验证码：867219，有效期 5 分钟',
                    from_addr='auth@example.test',arrival_kind='new',date=datetime.now().isoformat()))
                db.upsert_email(dict(uid=403,subject='顺丰快递',body_text='运单号：SF123456789123',
                    from_addr='delivery@example.test',date=datetime.now().isoformat()))
            if os.environ.get('MAILAI_PROGRESS_FIXTURE') == '1':
                with db.conn() as connection:
                    connection.execute("UPDATE emails SET message_id=?,thread_id=? WHERE id=1", ('<progress-root@example.test>', '<progress-root@example.test>'))
                    connection.execute("UPDATE emails SET message_id=?,thread_id=?,in_reply_to=?,references_header=?,subject=?,body_text=? WHERE id=2", ('<progress-reply@example.test>', '<progress-root@example.test>', '<progress-root@example.test>', '<progress-root@example.test>', '回复：采购合同交期确认', '请确认能否调整为下周二交付。'))
                progress_sent = db.create_sent_message(dict(from_addr=user, to_addr='colleague@example.test', subject='回复：采购合同交期确认', body_html='<p>已收到调整建议，我会核对排期后回复。</p>', reply_to_email_id=2, in_reply_to='<progress-reply@example.test>', references='<progress-root@example.test> <progress-reply@example.test>', mode='reply'))
                db.finish_sent_message(progress_sent, ok=True, message_id='<progress-sent@example.test>')
            db.save_contact('colleague@example.test','项目同事','示例公司','采购负责人',True)
            db.add_todos(1,[{'title':'确认合同交期','deadline':datetime.now().date().isoformat()}])
            if os.environ.get('MAILAI_TODO_GROUP_FIXTURE') == '1':
                for offset, subject in enumerate(('部门秋季出行安排通知', '请以此邮件为准！部门秋季出行安排通知')):
                    email_id = db.upsert_email(dict(uid=900+offset,subject=subject,
                        from_addr='team@example.test',to_addr=user,status='inbox',
                        date=(datetime.now()+timedelta(minutes=offset)).isoformat(),
                        body_text='请核对附件中的安排，明天 8:30 集合，8:50 出发。携带雨具和防滑鞋。'))
                    db.add_todos(email_id,[{'title':title,'deadline':(datetime.now()+timedelta(days=1)).date().isoformat()}
                        for title in (['核对附件中的出行信息','8:30 集合，8:50 出发','携带雨具和防滑鞋']
                                      if offset == 0 else ['核对更新后的附件安排','明早 8:30 到指定地点集合'])])
            from email.message import EmailMessage
            message=EmailMessage();message['From']='colleague@example.test';message['To']=user;message['Subject']='采购合同交期确认';message.set_content('请结合附件确认交付安排。')
            csv='事项,负责人,交付日\n确认排期,项目组,周五\n'.encode('utf-8')
            message.add_attachment(csv,maintype='text',subtype='csv',filename='交付安排.csv')
            message.add_attachment(b'fixture-only',maintype='application',subtype='octet-stream',filename='旧版资料.xls')
            message.add_attachment(b'fixture-only',maintype='application',subtype='octet-stream',filename='旧版文档.doc')
            raw_path=Path(account['raw_dir'])/(label+'-attachments.eml');raw_path.write_bytes(message.as_bytes())
            with db.conn() as connection:
                connection.execute('UPDATE emails SET raw_path=?,attachments=? WHERE id=1',(str(raw_path),'[{"name":"交付安排.csv","size":80},{"name":"旧版资料.xls","size":12},{"name":"旧版文档.doc","size":12}]'))
            sent_id = db.create_sent_message(dict(from_addr=user, to_addr='customer@example.test',
                subject='项目交付时间确认', body_html='<p>您好，项目交付时间已经确认，请查收。</p>', attachments=[]))
            db.finish_sent_message(sent_id, ok=True, sent_folder='Sent', message_id=f'fixture-{label}@example.test')
            if os.environ.get('MAILAI_AGENT_FIXTURE') == '1' and os.environ.get('MAILAI_SKILL_PACKAGE'):
                from verify_weekly_skill import seed_mail
                seed_mail(Path(account['raw_dir']), user, uid_offset=2000)
                seed_mail(Path(account['raw_dir']), user, include_bsms=True, uid_offset=2000)
            if os.environ.get('MAILAI_SEARCH_FIXTURE') == '1':
                for n in range(40):
                    db.upsert_email(dict(uid=100+n,from_addr='search@example.test',from_name='检索同事',to_addr=user,
                        subject=f'搜索闭环合同 {n+1}',body_text='合同线索和交付安排。',status='inbox',
                        date=(datetime.now()-timedelta(days=2 if n<25 else 45)).isoformat()))
            if os.environ.get('MAILAI_MAIL_LIST_FIXTURE') == '1':
                with db.conn() as connection:
                    connection.executemany('''INSERT INTO emails(uid,from_addr,from_name,to_addr,subject,date,status,category,priority,is_read)
                        VALUES(?,?,?,?,?,?,?,?,?,?)''', [
                        (10000+n,'bulk@example.test','Bulk Sender',user,f'Bulk message {n:05d}',
                         (datetime(2025,1,1)+timedelta(seconds=n)).isoformat(),'inbox','Old project' if n==0 else 'Bulk','高' if n==0 else '中',int(n%2==0))
                        for n in range(5000)])
                    connection.execute("INSERT INTO mail_tags(name,color) VALUES('Historical label','#548879')")
                    connection.execute("INSERT INTO email_tags(email_id,tag_id) SELECT e.id,t.id FROM emails e,mail_tags t WHERE e.uid=10000 AND t.name='Historical label'")
                    connection.execute("INSERT INTO emails(uid,from_addr,to_addr,subject,date,status) VALUES(90000,'archive@example.test',?,'Archive fixture','2024-01-01','local_archive')",(user,))
    if registry.get('last_account') not in registry['accounts']:
        registry['last_account'] = next(iter(registry['accounts']))
    system_settings._save_registry(registry)
    config.DB_PATH = registry['accounts'][registry['last_account']]['db_path']
    config.RAW_DIR = registry['accounts'][registry['last_account']]['raw_dir']

    @server.app.post('/fixture/sent-selection/{key}')
    def seed_sent_selection(key: str):
        from uuid import uuid4
        from app import outbox

        account = registry['accounts'][key]
        marker = uuid4().hex
        target = 'fixture-recipient@example.test'
        with use(dict(ACCOUNT_ID=key, DB_PATH=account['db_path'], IMAP_USER=account['user'])):
            def remote(subject, message_id):
                with db.conn() as c:
                    uid = c.execute("SELECT coalesce(max(uid),1000)+1 FROM emails WHERE folder='Sent'").fetchone()[0]
                return db.upsert_email(dict(uid=uid, folder='Sent', status='sent', subject=subject,
                    message_id=message_id, from_addr=account['user'], to_addr=target, date=datetime.now().isoformat(),
                    body_text='Server sent preview body'))

            def receipt(subject, has_copy):
                code = f'<{marker}-{has_copy}@example.test>'
                record = db.create_sent_message(dict(from_addr=account['user'], to_addr=target, subject=subject,
                    body_html='<p>Local sent preview body</p>'))
                db.finish_sent_message(record, ok=True, message_id=code)
                if has_copy:
                    remote(subject, code)
                return record

            local = receipt(f'Local sent {marker}', True)
            server_only = remote(f'Server sent {marker}', f'<{marker}-server@example.test>')
            missing_copy = receipt(f'Waiting for sync {marker}', False)
            failed = db.create_sent_message(dict(subject=f'Failed {marker}', body_html='<p>Unsent fixture</p>'))
            db.finish_sent_message(failed, ok=False, error='至少需要一个收件人')
            blocked = remote(f'Protected server message {marker}', f'<{marker}-protected@example.test>')
            with db.conn() as c:
                c.execute("UPDATE emails SET cleanup_hold='fixture' WHERE id=?", (blocked,))
            subject = f'Queued {marker}'
            outbox.enqueue(marker, dict(to_addr=target, subject=subject), delay=3600)
        return dict(local=local, server=-server_only, missing=missing_copy, failed=failed,
                    blocked=-blocked, queued=subject, token=marker)

    if os.environ.get('MAILAI_SEARCH_FIXTURE') == '1':
        from app import mail_assistant, productivity
        import re,time
        def search_plan(question,history=None):
            return productivity.normalize_search_criteria({'sender':'检索同事','after':(datetime.now()-timedelta(days=6)).date().isoformat(),'before':datetime.now().date().isoformat(),'query':'闭环合同'})
        def search_answer(messages,**kwargs):
            content = messages[-1]['content']
            if isinstance(content, list):
                content = '\n'.join(part.get('text','') for part in content if isinstance(part,dict) and part.get('type') == 'text')
            match=re.search(r'\[email_id:(\d+)\]',content)
            yield '我找到了这批候选邮件，可以先打开原邮件核对。'
            time.sleep(.12)
            if match: yield f"[email_id:{match[1]}]"
        mail_assistant._ai_search_plan=search_plan
        mail_assistant.client.available=lambda:True
        mail_assistant.client.chat_completion_stream=search_answer
        mail_assistant.client.chat_completion=lambda messages,**kwargs:{'choices':[{'message':{'content':''.join(search_answer(messages))}}]}
    if os.environ.get('MAILAI_LIBRARY_FIXTURE') == '1' and not reuse:
        from app.agent import script_runner
        from app import assistant_documents
        from app.llm import client
        import json
        key, account = next(iter(registry['accounts'].items()))
        with use(dict(ACCOUNT_ID=key, DB_PATH=account['db_path'], IMAP_USER=account['user'])):
            cid = db.create_assistant_conversation('历史项目')
            db.add_assistant_message(cid, 'user', '第一次核对采购成本')
            db.add_assistant_message(cid, 'assistant', '准备材料。\n\n' * 40 + '这是**预算**差异，需要复核预算。' + '\n\n后文。' * 42)
            files = script_runner.store_documents([('交付文档', 'txt', '交付清单'.encode())])
            db.add_assistant_message(cid, 'assistant', '已生成文档。', harness_meta={
                'artifacts':[dict(kind='skill_files', skill='小邮文档', files=files)]})
            with db.conn() as c:
                c.execute("UPDATE assistant_conversations SET updated_at='2020-01-01' WHERE id=?", (cid,))
            for i in range(55):
                cid = db.create_assistant_conversation('其他对话 ' + str(i))
                db.add_assistant_message(cid, 'user', '查看其他邮件')
        client.available = lambda: True
        assistant_documents._answer = lambda *a, **kw: json.dumps(dict(title='测试文件', sections=[
            dict(heading='汇总', paragraphs=['待核对'])]))
    if os.environ.get('MAILAI_AGENT_FIXTURE') == '1':
        from app.llm import client as agent_client
        import json
        def agent_turn(messages, **kwargs):
            if os.environ.get('MAILAI_SKILL_PACKAGE'):
                from app.agent import weekly_review
                if messages[0]["content"].startswith(weekly_review.SYSTEM):
                    from verify_weekly_skill import review_reply
                    return review_reply(messages, **kwargs)
            def tool(key, name, **args):
                return dict(id=key,type='function',function=dict(name=name,arguments=json.dumps(args)))
            if any(t["function"]["name"]=="prepare_report" for t in (kwargs.get("tools") or [])):
                turns=sum(m["role"]=="tool" for m in messages)
                if turns==0:
                    call=tool("find","search_emails",subject="采购合同")
                elif turns==1:
                    email=json.loads(messages[-1]["content"])["emails"][0]
                    call=tool("table","prepare_report",title="合同核对",headers=["主题"],rows=[dict(cells=[email["subject"]],email_id=email["email_id"])])
                else:
                    return dict(choices=[dict(message=dict(content="已整理到表中。"))])
                return dict(choices=[dict(message=dict(content=None,tool_calls=[call]))])
            if kwargs.get('response_format'):
                report=dict(points=[dict(text='交付进展',sources=[1])])
                return dict(choices=[dict(message=dict(content=json.dumps(report)))])
            message = dict(content='已准备好草稿和待办建议。')
            if messages[-1]['role']!='tool':
                message = dict(content=None,tool_calls=[
                    tool('draft','propose_reply_draft',subject='周报催交',body_text='请于周五前提交周报。',reply_to_email_id=1),
                    tool('todos','propose_mail_actions',email_ids=[1,2],action='create_todo',title='催交周报')])
            return dict(choices=[dict(message=message)])
        agent_client.chat_completion=agent_turn
        agent_client.available=lambda: True
    if os.environ.get('MAILAI_INTERACTIVE_PREVIEW') == '1':
        from interactive_preview import install
        install()
    if os.environ.get('MAILAI_DIGEST_FIXTURE') == '1':
        import time
        def digest_stream():
            yield '## 生成中的日报\n\n第一段已到达。\n'
            time.sleep(1)
            yield '\n## 后续内容\n\n这是完整日报。'
            # Keep the final delta observable before the separate save and done event.
            time.sleep(0.25)
        pipeline.today_digest_stream = digest_stream
    if os.environ.get('MAILAI_MEMORY_FIXTURE') == '1':
        import json
        from app.llm import client as memory_client
        original_completion = memory_client.chat_completion
        original_stream = memory_client.chat_completion_stream
        def memory_completion(messages, **kwargs):
            if '自动沉淀稳定、可复用的长期记忆' not in messages[0]['content']:
                return original_completion(messages, **kwargs)
            turns = json.loads(messages[-1]['content'])['turns']
            source = next((row for row in reversed(turns) if '一次只问一个问题' in row['content']), None)
            candidates = [dict(preference='沟通时一次只问一个问题',kind='communication',scope='account',topic='communication.questions',reason='用户明确表达沟通习惯',
                evidence=[dict(message_id=source['message_id'],quote=source['content'])])] if source else []
            return {'choices':[{'message':{'content':json.dumps({'candidates':candidates},ensure_ascii=False)},'finish_reason':'stop'}]}
        memory_client.chat_completion = memory_completion
        def memory_stream(messages,**kwargs):
            if '我平时希望小邮沟通时一次只问一个问题' in messages[-1]['content']:
                yield '明白，我们就一次聊清一个关键问题。'
            elif '准备学习验证草稿' in messages[-1]['content']:
                yield '主题：测试写作习惯\n\n陈工，\n项目组先前已经多轮讨论这次方案的细节。\n方案已确认，请于周三前反馈意见。'
            else:
                yield from original_stream(messages,**kwargs)
        memory_client.chat_completion_stream=memory_stream
        @server.app.post('/fixture/memory-idle')
        def age_memory_fixture():
            from app import db
            # Test-only synthetic accounts; the acceptance server omits this flag.
            for key,account in registry['accounts'].items():
                with use(dict(ACCOUNT_ID=key,DB_PATH=account['db_path'])):
                    with db.conn() as c:c.execute("UPDATE assistant_conversations SET updated_at='2020-01-01T00:00:00'")
            return {'ok':True}
        @server.app.post('/fixture/writing-sent/{key}')
        def seed_writing_history(key: str):
            from app import writing_memory
            account = registry['accounts'][key]
            target = 'writing-target@example.test'
            with use(dict(ACCOUNT_ID=key, DB_PATH=account['db_path'], IMAP_USER=account['user'])):
                for i in range(2):
                    sample = dict(value='陈工，\n项目组先前已经多轮讨论这次方案的细节。\n方案已确认，请于周三前反馈意见。',
                                  prefix='', epoch=writing_memory.epoch(), audience=[[target], [], []])
                    row = dict(from_addr=account['user'], to_addr=target, subject=f'写作习惯样本 {i + 1}',
                               body_html='<p>陈工，<br>方案已确认，请于周三前反馈意见。</p>')
                    row['id'] = db.save_draft(dict(row, writing_sample={'body':sample}))
                    db.finish_sent_message(db.create_sent_message(row), ok=True, message_id=f'<writing-{i}@example.test>')
                    db.delete_draft(row['id'])
            return {'ok':True}
    if os.environ.get('MAILAI_GIFT_FIXTURE') == '1':
        # Ephemeral test authority exists only in this isolated fixture, never in the app.
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
        from app import companion_gifts, companion_growth
        from scripts.companion_gift_issuer import issue, public
        gift_key = Ed25519PrivateKey.generate()
        kid, value = public(gift_key)
        companion_gifts.TRUSTED_KEYS[kid] = value
        recipient = companion_growth.snapshot()['claim_code']
        codes = {}
        for name, items, target in [('exclusive',['wings','orbit','theme_baowu'],recipient),('campaign',['armor','sparkles'],'*'),('another',['scarf'],'*'),('wrong',['aurora'],companion_gifts.recipient_code('0'*32))]:
            _, codes[name] = issue(gift_key,items,title='赠礼测试 '+name,recipient=target)
        import time
        _,codes['expired'] = issue(gift_key,['scarf'],title='过期赠礼',days=1,now=int(time.time())-172800)
        @server.app.get('/fixture/gifts')
        def gift_fixture_codes():
            return codes
        companion_growth.set_enabled(False)
    if os.environ.get('MAILAI_GROWTH_FIXTURE') == '1':
        from app import companion_growth
        with companion_growth.connection() as c:
            c.execute("UPDATE companion_profile SET xp=3530,stamps=1800,earned=1800,streak=0,last_day='' WHERE id=1")
            c.execute('DELETE FROM companion_days')
            c.execute('DELETE FROM companion_events')
    if os.environ.get('MAILAI_REWARD_MOTION_FIXTURE') == '1':
        from app import companion_growth
        with companion_growth.connection() as c:
            c.execute("UPDATE companion_profile SET xp=20000,stamps=10000,earned=10000,enabled=0 WHERE id=1")
    class FakeMail:
        def __enter__(self): return self
        def __exit__(self,*args): pass
        def list_mailboxes(self):
            folders = [dict(name=name,flags=[flag],messages=12 if name=='INBOX' else 0,selectable=True)
                       for name,flag in [('INBOX','\\Inbox'),('Sent','\\Sent'),('Drafts','\\Drafts'),('Trash','\\Trash')]]
            if persistent:
                folders.append(dict(name='项目周报', flags=[], messages=0, selectable=True))
            return folders
        def set_seen(self,*args): pass
        def set_flagged(self,*args): pass
        def move(self,uid,folder,target): return uid+1000
        def fetch_new(self,**kwargs): return []
        def fetch_folder(self,*args,**kwargs): return []
        def ensure_quarantine_folder(self): pass
        def ensure_spam_folder(self): pass
    if os.environ.get('MAILAI_CLEANUP_FIXTURE') == '1':
        for key, account in registry['accounts'].items():
            with use(dict(ACCOUNT_ID=key, DB_PATH=account['db_path'], RAW_DIR=account['raw_dir'], IMAP_USER=account['user'])):
                with db.conn() as c:
                    c.execute('UPDATE emails SET date=? WHERE id=1', ((datetime.now()-timedelta(days=60)).isoformat(),))
        from app import server_cleanup
        removed = set()
        server_raw = {}
        class CleanupMail(FakeMail):
            def __init__(self): self.client=self; self.folder='INBOX'
            def has_capability(self, name): return True
            def select_folder(self, folder, readonly=True): self.folder=folder; return {b'UIDVALIDITY':123}
            def fetch(self, uids, fields):
                result={}
                for uid in uids:
                    key=(config.IMAP_USER,self.folder,uid)
                    if key in removed: continue
                    if key not in server_raw:
                        row=db.get_email_by_folder_uid(self.folder,uid)
                        if not row or not row.get('raw_path'): continue
                        server_raw[key]=Path(row['raw_path']).read_bytes()
                    raw=server_raw[key]
                    result[uid]={b'RFC822.SIZE':len(raw),b'FLAGS':[],b'BODY[]':raw}
                return result
            def add_flags(self, uids, flags, silent=True): pass
            def expunge(self, uids):
                assert uids
                for uid in uids: removed.add((config.IMAP_USER,self.folder,uid))
            def search(self, criteria):
                uid=int(criteria[1]);return [] if (config.IMAP_USER,self.folder,uid) in removed else [uid]
        server_cleanup.MailClient=CleanupMail
    server.MailClient = FakeMail
    pipeline.MailClient = FakeMail
    from app import trash_purge
    trash_purge.MailClient = FakeMail
    from app import mail_undo
    mail_undo.MailClient = FakeMail
    from app import assistant_mail_actions
    assistant_mail_actions.MailClient = FakeMail
    smtp_client.send = lambda payload: {'message_id':'fixture@example.test','recipients':1,'sent_folder':'Sent','warning':''}
    # Optional fault injection belongs only to this isolated preview server.
    # The file lists failing API paths, one per line; clearing it restores service.
    failure_file = os.environ.get('MAILAI_PREVIEW_FAILURES')
    if failure_file:
        from starlette.responses import JSONResponse
        @server.app.middleware('http')
        async def preview_failures(request, call_next):
            try:
                failed_paths = Path(failure_file).read_text().splitlines()
            except FileNotFoundError:
                failed_paths = []
            if request.url.path in failed_paths:
                return JSONResponse({'detail': '模拟连接中断，请重试'}, status_code=503)
            return await call_next(request)
    server.app.router.on_startup.clear()
    from app.mailbox_jobs import start_outbox
    start_outbox()
    if os.environ.get('MAILAI_MEMORY_FIXTURE') == '1':
        from apscheduler.schedulers.background import BackgroundScheduler
        from app import writing_memory
        writing_scheduler = BackgroundScheduler(daemon=True)
        writing_scheduler.add_job(writing_memory.run_due, 'interval', seconds=1)
        writing_scheduler.start()
    port = int(os.environ.get('MAILAI_FIXTURE_PORT', '18795'))
    print(f'ISOLATED_FIXTURE http://127.0.0.1:{port}',flush=True)
    uvicorn.run(server.app,host='127.0.0.1',port=port,log_level='warning')


if __name__ == '__main__':
    main()
