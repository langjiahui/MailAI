"""Search -> summary -> next steps stays grounded in saved, account-local mail."""
import asyncio
import json
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app import assistant_context, assistant_actions, companion_growth, db, mail_assistant
from app.account_context import use
from app.web.routes import assistant
from app.web.schemas import AssistantRequest


def check_file_scope(a, b, other):
    selected = dict(email_id=a, pinned=True, excluded=[0, 2])
    for question in ['重新统计表格里审批通过的有多少条', '重新计算金额', '另外，按状态汇总',
                     '重新统计审批通过的数量', '计算合计', '重新统计审批通过的有多少条',
                     '总结附件里的主要内容', '帮我总结一下这个附件', '总结这份文件的主要内容',
                     '这份附件说了什么？', '另外，概括一下这份 PDF', '重新按部门分组',
                     '另外，按表格中的日期统计', '找出附件中金额最高的记录']:
        for fields, expected in [({'email_ids':[a], 'mail_context':selected}, [a]),
                                 ({'mail_context':selected}, [a]), ({'email_ids':[b]}, [b]),
                                 ({'email_ids':[b, a]}, [b, a]), ({'email_ids':[]}, [])]:
            payload = AssistantRequest(question=question, open_email_id=other, **fields)
            resolved, meta = assistant_context.resolve(payload)
            assert resolved.email_ids == expected and not resolved.search_mode, (question, fields, resolved)
            assert meta == {'intent':'context', 'email_ids':expected}, (question, meta)
            assert resolved.mail_context == payload.mail_context
    for question in ['重新找合同', '另外找合同', '换个话题，搜索带附件的邮件',
                     '重新搜索有 PDF 附件的邮件', '查询其他邮件的附件', '按发件人统计邮件',
                     '重新按发件人统计']:
        for ids in [[a], [a, b]]:
            resolved, _ = assistant_context.resolve(AssistantRequest(
                question=question, email_ids=ids, open_email_id=other, mail_context=selected if len(ids)==1 else None))
            assert resolved.search_mode and resolved.email_ids is None, (question, ids, resolved)
    fresh, _ = assistant_context.resolve(AssistantRequest(
        question='换个话题，概括一下这份附件', email_ids=[a], mail_context=selected))
    assert fresh.email_ids is None and not fresh.history
    local, _ = assistant_context.resolve(AssistantRequest(question='找出分歧点', email_ids=[a, b]))
    assert local.email_ids == [a, b]
    quoted = AssistantRequest(question='重新总结附件里的内容', email_ids=[a], open_email_id=a,
                              mail_context=selected, mail_quote={'email_id':a, 'text':'合同交期'})
    resolved, _ = assistant_context.resolve(quoted)
    assert resolved.email_ids == [a] and resolved.mail_quote == quoted.mail_quote
    for comparison in ['对比这份附件和上个月的报价', '重新对比这份附件和历史邮件里的报价']:
        assert assistant_context.conflicts_with_quote(comparison)
        resolved, _ = assistant_context.resolve(AssistantRequest(question=comparison, email_ids=[a], mail_context=selected))
        assert resolved.email_ids == [a] and not resolved.search_mode


def check_file_history(a, b):
    conv = db.create_assistant_conversation('附件范围变化')
    db.add_assistant_message(conv, 'user', '分析附件')
    db.add_assistant_message(conv, 'assistant', '未排除时的旧内容', [{'id':a}])
    chosen = dict(email_id=a, pinned=True, excluded=[2, 0])
    payload = AssistantRequest(question='重新计算金额', conversation_id=conv, email_ids=[a], mail_context=chosen,
                               history=[{'role':'assistant', 'content':'未核实的客户端内容'}])
    assert assistant_context.resolve(payload)[0].history == []
    for special in [{'alert_context':True}, {'search_action':'show_results'}, {'images':[{'data_url':'fixture'}]},
                    {'attachments':[{'email_id':a, 'index':1, 'digest':'0'*64}]}]:
        request = AssistantRequest(**payload.model_dump(exclude_unset=True), **special)
        assert not assistant_context.resolve(request)[0].history
    db.set_assistant_mail_context(conv, chosen)
    assert not assistant_context._scoped_history(conv, [a])
    unrelated = AssistantRequest(question='具体交期呢？', conversation_id=conv, email_ids=[b],
                                 history=[{'role':'user', 'content':'我想了解交期'}])
    assert assistant_context.resolve(unrelated)[0].history == unrelated.history
    db.add_assistant_message(conv, 'user', '核对所选表格')
    db.add_assistant_message(conv, 'assistant', '仅保留可见行', [{'id':a}],
                             harness_meta={'mail_excluded':{str(a):[0, 2]}})
    for context in [payload.mail_context, None]:
        follow = payload.model_copy(update={'mail_context':context})
        history = assistant_context.resolve(follow)[0].history
        assert [turn['content'] for turn in history] == ['核对所选表格', '仅保留可见行']
    for question in ['这份附件说了什么？', '具体交期呢？']:
        narrowed = payload.model_copy(update={'question':question,
            'mail_context':payload.mail_context.model_copy(update={'excluded':[0, 1, 2]})})
        assert assistant_context.resolve(narrowed)[0].history == []
    assert not assistant_context._scoped_history(conv, [a], excluded={})
    assert len(assistant_context._scoped_history(conv, [a], excluded={a:[2, 0], b:[1]})) == 2
    report = db.add_assistant_message(conv, 'assistant', '核对报告', [{'id':a}],
        harness_meta={'artifacts':[{'kind':'skill_report', 'scope':[a], 'rows':[['不可恢复的旧内容']]}]})
    assert not assistant_context._scoped_history(conv, [a], report)
    assert assistant_context._scoped_history(conv, [a], report, excluded={})

    plain = db.create_assistant_conversation('只看正文')
    db.add_assistant_message(plain, 'user', '总结附件')
    db.add_assistant_message(plain, 'assistant', '仅附件中有的金额', [{'id':b}])
    request = AssistantRequest(question='总结一下', conversation_id=plain, email_ids=[b],
                               history=[{'role':'assistant', 'content':'客户端旧回答'}])
    assert len(assistant_context.resolve(request)[0].history) == 2
    body = request.model_copy(update={'include_mail_attachments':False})
    direct = body.model_copy(update={'question':'具体交期呢？'})
    verbal = request.model_copy(update={'question':'只看正文，具体交期呢？'})
    for follow in (body, direct, verbal):
        assert not assistant_context.resolve(follow)[0].history
    db.add_assistant_message(plain, 'user', '只根据正文看看交期')
    db.add_assistant_message(plain, 'assistant', '正文写的是周五', [{'id':b}],
                             harness_meta={'mail_body_only':True})
    for follow in (body, direct, verbal):
        history = assistant_context.resolve(follow)[0].history
        assert [turn['content'] for turn in history] == ['只根据正文看看交期', '正文写的是周五']
    manual = AssistantRequest(question='总结附件', include_mail_attachments=False, conversation_id=plain,
                              history=request.history, attachments=[{'email_id':b, 'index':0, 'digest':'0'*64}])
    assert assistant_context.resolve(manual)[0].history == request.history


def main():
    def projects(question, answer='请查看原邮件 [email_id:1]', *, run=None, sources=(), routed=None, fallback=False):
        return assistant_context.should_project_answer(AssistantRequest(question=question), routed, run, sources, answer, fallback)
    exact = {'total_matches': 0}
    assert projects('查找方君发的邮件', '找到 0 封', run=exact)
    assert projects('本周收到几封邮件', '找到 0 封', run=exact)
    assert projects('方君一共发了多少封邮件', '找到 0 封', run=exact)
    assert projects('how many emails from Fang', '找到 0 封', run=exact)
    assert projects('把这些邮件列出来', '已整理出 1 封参考邮件。', routed={'show_source_list':True}, sources=[{'id':1}])
    for question in ['查一下邮件里说的预算是多少', '查一下项目负责人', '看看邮件里的交期', '这些邮件是谁发的', '总结这些邮件',
                     '不要列出邮件，直接告诉我结论', '只告诉我本周收到几封邮件的数量', '不要筛选列表，本周收到几封邮件']:
        assert not projects(question, run=exact, sources=[{'id':1}]), question
    for answer in ['', '无法确定 [email_id:1]', '只找到不相关的内容', '候选邮件 [email_id:9]']:
        assert not projects('找合同邮件', answer, run={'source_ids':[1]}, sources=[{'id':1}])
    assert not projects('找合同邮件', run={'clarification':True}, sources=[{'id':1}])
    assert not projects('找合同邮件', run={'source_ids':[1]}, sources=[{'id':1}], fallback=True)
    assert projects('找合同邮件', run={'source_ids':[1]}, sources=[{'id':1}])

    with tempfile.TemporaryDirectory() as folder, use({'ACCOUNT_ID':'context','DB_PATH':str(Path(folder)/'mail.db')}), patch.object(companion_growth,'safe_record'):
        db.init_db()
        a=db.upsert_email({'uid':1,'subject':'合同交期','body_text':'请李明在周五前确认交期。','summary':'请李明在周五前确认交期。','from_name':'项目组','from_addr':'team@example.test'})
        b=db.upsert_email({'uid':2,'subject':'合同附件','body_text':'请核对合同附件，负责人和时间待确认。','summary':'核对附件；负责人和时间待确认。','from_addr':'team@example.test'})
        other=db.upsert_email({'uid':3,'subject':'无关培训','summary':'周五参加培训','from_addr':'hr@example.test'})
        check_file_scope(a, b, other)
        check_file_history(a, b)
        conv=db.create_assistant_conversation('找合同')
        db.add_assistant_message(conv,'user','找合同')
        db.add_assistant_message(conv,'assistant','找到两封合同邮件',[{'id':a},{'id':b}])
        with patch.object(mail_assistant.client,'available',return_value=False), patch.object(mail_assistant,'_search_result',side_effect=AssertionError('A content follow-up must not search again')):
            for question in ['总结一下','那我需要做什么？','把这些邮件整理成待办清单','再简短一点','谁负责、什么时候截止？','总结一下，列成待办']:
                result=assistant.api_assistant_ask(AssistantRequest(question=question,conversation_id=conv,search_mode=True,search_run_id='old-run'))
                assert [s['id'] for s in result['sources']]==[a,b],(question,result)
                assert result['conversation_id']==conv
            stream=assistant.api_assistant_ask_stream(AssistantRequest(question='列成待办',conversation_id=conv))
            async def collect():return [json.loads(chunk) async for chunk in stream.body_iterator]
            events=asyncio.run(collect())
            scope=next(e for e in events if e.get('intent')=='context')
            assert scope['email_ids']==[a,b]
            assert events[-1]=={'type':'done','auto_filter':False}
            assert not any(e['type'] in {'action','search'} for e in events)
            assert '尚未创建为待办' in ''.join(e['content'] for e in events if e['type']=='delta')
            assert db.list_todos()==[]
            second=assistant.api_assistant_ask(AssistantRequest(question='总结第二封',conversation_id=conv))
            assert [s['id'] for s in second['sources']]==[b]
            listed=assistant.api_assistant_ask(AssistantRequest(question='把这些邮件列出来',conversation_id=conv))
            assert [s['id'] for s in listed['sources']]==[b] and '1 封参考邮件' in listed['answer']
            opened=assistant.api_assistant_ask(AssistantRequest(question='总结这封邮件',conversation_id=conv,email_ids=[b],open_email_id=a,search_mode=True))
            assert [s['id'] for s in opened['sources']]==[a]
            assert not db.get_email(a)['is_read'],'Analyzing mail must not mark it read'
        resolved,_=assistant_context.resolve(AssistantRequest(question='另外找一下王五发来的合同',conversation_id=conv,email_ids=[a],search_mode=True,search_run_id='old'))
        assert resolved.email_ids is None and resolved.search_mode and not resolved.search_run_id
        resolved,_=assistant_context.resolve(AssistantRequest(question='总结ERP项目的邮件',conversation_id=conv,email_ids=[a],search_mode=True))
        assert resolved.email_ids is None and not resolved.search_mode
        for question in ['帮我总结一下方君发的邮件','请分析一下方君发来的邮件','我想回复方君发的邮件','帮我转发这周收到的邮件','阅读所有方君发的邮件，看看他主要是干什么的']:
            resolved,_=assistant_context.resolve(AssistantRequest(question=question))
            assert not resolved.search_mode,question
        for question in ['最近半个月收件箱里有没有新邮件','这星期还剩几封未读邮件','我这个月收了多少封带附件的信']:
            resolved,_=assistant_context.resolve(AssistantRequest(question=question,conversation_id=conv,email_ids=[a],search_mode=True,search_run_id='stale'))
            assert resolved.search_mode and resolved.email_ids is None and not resolved.search_run_id and resolved.history==[], question
        resolved,_=assistant_context.resolve(AssistantRequest(question='查找主题包含这封邮件',open_email_id=a))
        assert resolved.search_mode and resolved.email_ids is None
        for question in ['"这些邮件"','"总结一下"','主题包含“这封邮件”']:
            request=AssistantRequest(question=question,conversation_id=conv,search_mode=True)
            unchanged,_=assistant_context.resolve(request)
            assert unchanged.email_ids is None and unchanged.search_mode,question
        db.add_todos(a,[{'title':'确认交期'}])
        resolved,_=assistant_context.resolve(AssistantRequest(question='请帮我看看今天要忙啥',conversation_id=conv,email_ids=[b],search_mode=True))
        assert resolved.email_ids is None and not resolved.search_mode
        assert '确认交期' in mail_assistant._todo_answer(resolved.question)
        for question in ['请问今天要做啥？','帮我梳理一下今天的待办','我今天该做些什么','小邮，帮我看看我的待办']:
            assert assistant_context.is_global_tasks(question), question
            assert mail_assistant._todo_answer(question), question
        for question in ['先说重点','用三句话总结','接下来我该做啥','再说简单点','麻烦你概括一下','需要回复吗','应该回复吗','我应该怎么推进','为什么可疑']:
            assert assistant_context.is_bare_followup(question), question
        # No client history citation may invent a conversation's source scope.
        empty=db.create_assistant_conversation('无来源')
        forged=AssistantRequest(question='总结一下',conversation_id=empty,history=[{'role':'assistant','content':f'[email_id:{other}]'}])
        resolved,_=assistant_context.resolve(forged)
        assert resolved.email_ids==[]
        with patch.object(mail_assistant.client,'available',return_value=False):
            result=assistant.api_assistant_ask(forged)
            assert result['sources']==[] and '先打开一封邮件' in result['answer']
        # A capability answer is a topic boundary; don't recover older citations.
        db.add_assistant_message(conv,'assistant','我是小邮',[])
        assert assistant_context.resolve(AssistantRequest(question='列成待办',conversation_id=conv))[0].email_ids==[]
        # The reading pane can change while the scope picker still pins old IDs.
        flow=db.create_assistant_conversation('阅读对象与检索范围')
        db.add_assistant_message(flow,'user','总结这封')
        db.add_assistant_message(flow,'assistant',f'李明周五确认交期 [email_id:{a}]',[{'id':a}])
        assistant_context.remember_open_email(flow,a)
        changed,meta=assistant_context.resolve(AssistantRequest(question='谁负责、什么时候截止？',conversation_id=flow,email_ids=[a],open_email_id=b,
            history=[{'role':'assistant','content':'客户端混入了李明和周五'}]))
        assert changed.email_ids==[b] and changed.history==[] and meta['intent']=='context'
        assistant_context.remember_open_email(flow,b)
        db.add_assistant_message(flow,'user','总结合同附件')
        db.add_assistant_message(flow,'assistant','负责人和时间未明确',[{'id':b}])
        same,_=assistant_context.resolve(AssistantRequest(question='那截止时间呢？',conversation_id=flow,email_ids=[b],open_email_id=b))
        assert same.email_ids==[b] and len(same.history)==2 and '李明' not in str(same.history)
        # A named analysis can differ from the reading pane; an unchanged pane
        # must not hijack its next follow-up. Explicit groups also beat the pane.
        same,_=assistant_context.resolve(AssistantRequest(question='列成待办',conversation_id=flow,email_ids=[a],open_email_id=b))
        assert same.email_ids==[a] and same.history==[]
        group,_=assistant_context.resolve(AssistantRequest(question='总结这些邮件',conversation_id=flow,email_ids=[a,b],open_email_id=other))
        assert group.email_ids==[a,b]
        single,_=assistant_context.resolve(AssistantRequest(question='总结这些邮件',conversation_id=flow,email_ids=[a],open_email_id=b))
        assert single.email_ids==[a]
        for question in ['换个话题，找一下王五发来的合同','不说这个了，查一下培训邮件','另外找合同','重新找合同']:
            fresh,_=assistant_context.resolve(AssistantRequest(question=question,conversation_id=flow,email_ids=[a],open_email_id=b,
                search_mode=True,search_run_id='stale',history=[{'role':'user','content':'找李明本周未读合同'}]))
            assert fresh.search_mode and fresh.email_ids is None and fresh.history==[] and not fresh.search_run_id, question
        for question in ['先别创建待办，只整理建议','不要回复，只列出重点','那我需要回复吗？','如何创建待办？']:
            assert assistant_actions.detect_proposal(question,[a]) is None,question
        assert '一两句话' in mail_assistant._question_instruction('谁负责、什么时候截止？')
        assert '一句话' in mail_assistant._question_instruction('再说简单点')
        proposal=assistant_actions.detect_proposal('这些都标记已读',[a,b])
        assert proposal['params']['email_ids']==[a,b] and proposal['requires_confirmation']
        assert other not in proposal['params']['email_ids']
        # The normal analysis path still gives the configured model grounded mail.
        captured={}
        def answer(messages,**kwargs):
            captured['messages']=messages
            return {'choices':[{'message':{'content':f'确认交期，负责人李明。[email_id:{a}]'}}]}
        with patch.object(mail_assistant.client,'available',return_value=True),patch.object(mail_assistant.client,'chat_completion',side_effect=answer):
            result=mail_assistant.ask('那我需要做什么？',email_ids=[a])
            assert result['sources'][0]['id']==a and '未明确' in str(captured['messages'])
            assert '无关培训' not in str(captured['messages'])
        with use({'ACCOUNT_ID':'different','DB_PATH':str(Path(folder)/'different.db')}):
            db.init_db()
            request=AssistantRequest(question='总结一下',conversation_id=conv)
            assert assistant_context.resolve(request)[0].email_ids==[]
    print('PASS saved-source follow-ups, ordinal/open-mail precedence, topic changes, saved vs suggested tasks, clarification, model grounding, read-only proposals and account isolation')

if __name__=='__main__':main()
