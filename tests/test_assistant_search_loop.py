"""Search refinements use server snapshots, preserve constraints and survive history."""
import asyncio
import json
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app import db,assistant_search,mail_assistant,productivity
from app.account_context import use
from app.web.routes import assistant
from app.web.schemas import AssistantRequest


def main():
    with tempfile.TemporaryDirectory() as folder,use({'ACCOUNT_ID':'loop','DB_PATH':str(Path(folder)/'mail.db'),'IMAP_USER':'loop@example.test'}),patch.object(mail_assistant.client,'available',return_value=False):
        db.init_db()
        for n in range(45):
            db.upsert_email({'uid':n+1,'from_name':'方君','from_addr':'fang@example.test','subject':'采购合同','body_text':'合同交付安排',
                            'date':'2026-10-15T10:00:00' if n<25 else '2026-08-10T10:00:00','status':'inbox'})
        other=db.upsert_email({'uid':100,'from_name':'李明','from_addr':'li@example.test','subject':'采购合同','date':'2026-10-15'})
        conv=db.create_assistant_conversation('检索闭环')
        criteria=productivity.normalize_search_criteria({'sender':'方君','after':'2026-10-01','before':'2026-10-15','query':'采购 合同'})
        initial=mail_assistant._search_result('查合同',search_context={'criteria':criteria,'action':'retry'})
        run=assistant_search.create(conv,initial['snapshot']);assistant_search.finish(run['id'],db.add_assistant_message(conv,'assistant','候选邮件',[]))
        wrong=assistant_search.prepare(run['id'],conv,'exclude_results')
        with patch.object(mail_assistant,'_ai_search_plan',side_effect=AssertionError('Shortcuts must not ask a model to reinterpret filters')):
            changed=mail_assistant._search_result('结果不对',search_context=wrong)
            assert len(changed['sources'])==5
            assert not set(run['source_ids'])&{r['id'] for r in changed['sources']}
            assert other not in [r['id'] for r in changed['sources']]
            assert changed['snapshot']['criteria']['after']=='2026-10-01'
            wrong_run=assistant_search.create(conv,changed['snapshot']);assistant_search.finish(wrong_run['id'],db.add_assistant_message(conv,'assistant','换一批',[]))
            relaxed=assistant_search.prepare(wrong_run['id'],conv,'relax_dates')
            result=mail_assistant._search_result('放宽时间',search_context=relaxed)
            assert len(result['sources'])==20 and any(r['date'].startswith('2026-08') for r in result['sources'])
            assert 'after' not in result['snapshot']['criteria'] and result['snapshot']['criteria']['sender']=='方君'
            relaxed_run=assistant_search.create(conv,result['snapshot']);assistant_search.finish(relaxed_run['id'],db.add_assistant_message(conv,'assistant','放宽后',[]))
            undone=assistant_search.prepare(relaxed_run['id'],conv,'undo')
            assert undone['criteria']==assistant_search.get(wrong_run['id'])['criteria']
            assert undone['exclude_ids']==wrong['exclude_ids']
            assert len(mail_assistant._search_result('撤销',search_context=undone)['sources'])==5
            clue=assistant_search.prepare(run['id'],conv,'set_sender','李明')
            assert [r['id'] for r in mail_assistant._search_result('改发件人',search_context=clue)['sources']]==[other]
        selected=run['source_ids'][0]
        before=db.get_email(selected)['is_read']
        assert assistant_search.confirm(run['id'],selected)['found_id']==selected
        assert db.get_email(selected)['is_read']==before
        assert assistant_search.confirm(run['id'],None)['found_id'] is None
        for call in (lambda:assistant_search.get(run['id'],conv+100),lambda:assistant_search.get('missing'),
                     lambda:assistant_search.confirm(run['id'],other),lambda:assistant_search.prepare(run['id'],conv,'bad'),
                     lambda:assistant_search.prepare(run['id'],conv,'set_sender',' ')):
            try:call()
            except ValueError:pass
            else:raise AssertionError('Invalid run/action should fail')
        # API carries search snapshots through both NDJSON and saved history.
        request=AssistantRequest(question='放宽时间',conversation_id=conv,search_mode=True,search_run_id=wrong_run['id'],search_action='relax_dates')
        stream=assistant.api_assistant_ask_stream(request)
        async def collect():return [json.loads(chunk) async for chunk in stream.body_iterator]
        events=asyncio.run(collect());meta=[event['search'] for event in events if event['type']=='search'][-1]
        source_event=next(event for event in events if event['type']=='sources')
        assert source_event['sources'][0]['from_name']=='方君'
        assert source_event['sources'][0]['preview']=='合同交付安排'
        assert 'body_text' not in source_event['sources'][0]
        assert db.get_email(selected)['is_read']==before
        assert meta['status']=='complete' and 'relax_dates' not in meta['actions'] and 'undo' in meta['actions']
        history=assistant.api_assistant_conversation(conv)
        assert history['messages'][-1]['search']['id']==meta['id']
        assert history['messages'][-1]['sources']==source_event['sources']
        long_preview=mail_assistant._source_citations([{'id':1,'body_text':'交付安排 '*500}],with_preview=True)[0]
        assert len(long_preview['preview'])<=281 and long_preview['preview'].endswith('…')
        assert 'preview' not in mail_assistant._source_citations([{'id':1,'body_text':'本机正文'}])[0]
        assert not any(event['type']=='action' for event in events)
        # Failed runs keep their exact filters for a deterministic retry.
        failed=assistant_search.create(conv,result['snapshot']);assistant_search.finish(failed['id'],db.add_assistant_message(conv,'assistant','失败',[]),'error')
        retry=assistant_search.prepare(failed['id'],conv,'retry')
        assert retry['criteria']==assistant_search.get(failed['id'])['criteria']
        question = '帮我查找下方君发的邮件'
        with patch.object(mail_assistant,'_ai_search_plan',side_effect=AssertionError('Field-only search must stay local')), \
             patch.object(mail_assistant.client,'available',side_effect=AssertionError('Field-only results need no generated answer')):
            exact = mail_assistant.ask(question, search_mode=True)
            assert exact['search']['criteria']['sender'] == '方君'
            assert exact['answer'] == '找到 45 封符合条件的已同步邮件。'
            assert exact['search']['total_matches'] == 45 and len(exact['sources']) == 20
            final = list(mail_assistant.ask_stream(question, search_mode=True))
            assert ('delta', exact['answer']) in final
        exact_run = assistant_search.create(conv, exact['search'])
        exact_run = assistant_search.finish(exact_run['id'], db.add_assistant_message(conv, 'assistant', exact['answer'], exact['sources']))
        assert assistant_search.public(exact_run)['total_matches'] == 45
        assert 'exclude_results' not in assistant_search.public(exact_run)['actions']
        with patch.object(mail_assistant,'_ai_search_plan',side_effect=AssertionError('Explicit filters must stay deterministic')):
            chain = db.create_assistant_conversation('计数、列出、概括')
            previous = ''
            for question, should_deliver in [('方君发了哪几封邮件', True), ('方君一共发了多少封邮件', True), ('把这些邮件列出来', True),
                                             ('这些邮件主要讲什么', False)]:
                stream = assistant.api_assistant_ask_stream(AssistantRequest(question=question, conversation_id=chain,
                    search_mode=bool(previous), search_run_id=previous))
                events = asyncio.run(collect())
                assert events[-1] == {'type':'done', 'auto_filter':should_deliver}, question
                sources = next(e['sources'] for e in events if e['type'] == 'sources')
                runs = [e['search'] for e in events if e['type'] == 'search']
                if question == '这些邮件主要讲什么':
                    assert runs[-1]['presentation']=='summary' and runs[-1]['summary_retry']
                    assert sources and all(row['from_addr']=='fang@example.test' for row in sources)
                    answer = ''.join(e['content'] for e in events if e['type'] == 'delta')
                    assert '共 45 封，已读取 45 封' in answer and '合同交付安排' in answer
                else:
                    assert len(sources)==20 and all(row['from_name']=='方君' for row in sources)
                    assert (runs[-1].get('presentation')=='count') == ('多少' in question)
                    previous = runs[-1]['id']
                    assert runs[-1]['total_matches'] == 45
            def ask(question, previous=''):
                return assistant.api_assistant_ask(AssistantRequest(question=question,conversation_id=conv,
                    search_mode=bool(previous), search_run_id=previous))
            for question in ['方君发了哪些邮件','能帮我找找方君发的邮件吗','另外，查一查方君发的邮件','from:方君']:
                assert ask(question, exact_run['id'])['search']['total_matches']==45, question
            for wording in ['这些邮件一共多少封', '总共有几封', '把这批邮件显示在邮件列表里', '列给我看']:
                next_run = ask(wording,exact_run['id'])['search']
                assert next_run['total_matches'] == 45 and next_run['conditions'] == assistant_search.public(exact_run)['conditions'], wording
            summary = ask('方君发来的邮件主要讲什么',exact_run['id'])
            assert summary['search']['summary_retry'] and '已读取 45 封' in summary['answer']
            assert all(row['from_addr']=='fang@example.test' for row in summary['sources'])
            from app.search_summary import BATCH_SIZE
            seen = []
            def model(messages, **kwargs):
                import re
                ids = re.findall(r'\[email_id:(\d+)\]', messages[-1]['content'])
                seen.append(ids)
                return {'choices':[{'message':{'content':'交付安排 [email_id:'+ids[-1]+']'}}]}
            with patch.object(mail_assistant.client,'available',return_value=True), patch.object(mail_assistant.client,'chat_completion',side_effect=model):
                result = assistant.api_assistant_ask(AssistantRequest(question='重新总结',conversation_id=conv,
                    search_mode=True,search_run_id=summary['search']['id'],search_action='summarize_results'))
            assert len({i for batch in seen[:-1] for i in batch})==45 and all(len(batch)<=BATCH_SIZE for batch in seen[:-1])
            assert len(seen[-1])==4 and 'summary_retry' not in result['search']
            assert '已读取 45 封' in result['answer'] and len(result['sources'])==1
            decision = ask('最后怎么定的，还有什么要跟进？', exact_run['id'])
            assert decision['search']['presentation']=='summary' and decision['search']['total_matches']==45
            with patch.object(mail_assistant.client,'available',return_value=True), patch.object(
                    mail_assistant.client,'chat_completion',return_value={'choices':[{'finish_reason':'length',
                    'message':{'content':'未完成的决定 [email_id:1]'}}]}):
                truncated = ask('这些邮件主要讲什么', exact_run['id'])
            assert truncated['search']['summary_retry'] and '未完成的决定' not in truncated['answer']
            narrowed = ask('只看有附件的呢？', exact_run['id'])['search']
            assert narrowed['total_matches']==0 and narrowed['adjustment']=='refine_filters'
            assert {item['field']:item['value'] for item in narrowed['conditions']}=={'sender':'方君','has_attachment':True}
            assert assistant_search.prepare(narrowed['id'],conv,'undo')['criteria']==exact_run['criteria']
            assert ask('这些邮件里只看有附件的',exact_run['id'])['search']['conditions']==narrowed['conditions']
            # A removal must include read matches and carry the other filters into the next turn.
            for uid, read in [(7001, 0), (7002, 1)]:
                eid = db.upsert_email(dict(uid=uid,from_name='项目同事',from_addr='colleague@example.test',
                    subject='带附件',status='inbox',attachments=[{'name':'排期.csv'}]))
                db.set_mail_state(eid, is_read=bool(read))
            colleague = ask('项目同事发的邮件')['search']
            only_unread = ask('只看未读的',colleague['id'])['search']
            both = ask('只看有附件的',only_unread['id'])['search']
            assert both['total_matches'] == 1
            relaxed = ask('不限已读未读',both['id'])['search']
            assert relaxed['total_matches'] == 2
            assert {c['field']:c['value'] for c in relaxed['conditions']} == {'sender':'项目同事','has_attachment':True}
            changed = ask('换成方君发的',relaxed['id'])['search']
            assert changed['total_matches'] == 0 and changed['conditions'] == narrowed['conditions']
            cleared = ask('有无附件都看',changed['id'])['search']
            assert cleared['total_matches'] == 45 and cleared['conditions'] == assistant_search.public(exact_run)['conditions']
            assert assistant_search.prepare(relaxed['id'],conv,'undo')['criteria'] == assistant_search.get(both['id'])['criteria']
            dated = ask('从2026年10月1日到10月31日发的',exact_run['id'])['search']
            assert dated['total_matches']==25 and dated['adjustment']=='refine_filters'
            assert {c['field']:c['value'] for c in dated['conditions']}=={'sender':'方君','after':'2026-10-01','before':'2026-10-31'}
            earlier = ask('截至2026年9月1日收到的',dated['id'])['search']
            assert earlier['total_matches']==20
            assert {c['field']:c['value'] for c in earlier['conditions']}=={'sender':'方君','before':'2026-09-01'}
            invalid = ask('2026年2月30日发的',dated['id'])
            assert invalid['search']['clarification'] and '日期' in invalid['answer']
            date_only=ask('2026年10月15日发的')['search']
            reset_dates=ask('不限时间',date_only['id'])['search']
            assert reset_dates['total_matches'] >= 45 and reset_dates['conditions']==[{'field':'mailbox','value':'all'}]
            week_with_attachment=ask('本周发的',both['id'])['search']
            assert {c['field'] for c in week_with_attachment['conditions']}=={'sender','unread','has_attachment','after','before'}
            week = ask('只看上周的', exact_run['id'])['search']
            assert ask('把刚才找到的邮件列出来',exact_run['id'])['search']['total_matches']==45
            shown = ask('把刚才找到的几封列出来',run['id'])
            assert [row['id'] for row in shown['sources']]==run['source_ids'] and 'total_matches' not in shown['search']
            assert {item['field'] for item in week['conditions']}=={'sender','after','before'}
            assert ask('不限时间', week['id'])['search']['total_matches']==45
            assert ask('帮我查一下李明发的所有邮件', narrowed['id'])['search']['total_matches']==1
            # A standalone dated count question after a keyword search must start fresh,
            # clear old keywords, and project the inbox filter to the mail list.
            from datetime import date as _date
            today_iso = _date.today().isoformat()
            week_id = db.upsert_email({'uid':9001,'from_name':'本周发件人','from_addr':'week@example.test',
                             'subject':'本周周报','body_text':'本周工作汇总','date':f'{today_iso}T09:00:00','status':'inbox'})
            stream = assistant.api_assistant_ask_stream(AssistantRequest(
                question='本周收到几封邮件', conversation_id=conv, search_mode=True, search_run_id=run['id']))
            events = asyncio.run(collect())
            assert events[-1] == {'type':'done', 'auto_filter':True}, events[-1]
            week_count = [e['search'] for e in events if e['type']=='search'][-1]
            assert week_count['presentation'] == 'count'
            assert not week_count['keywords']
            assert {c['field']:c['value'] for c in week_count['conditions']}.get('mailbox') == 'inbox'
            assert week_id in week_count['source_ids'] and week_count['total_matches'] >= 1, week_count
            stream = assistant.api_assistant_ask_stream(AssistantRequest(
                question='不要筛选列表，本周收到几封邮件', conversation_id=conv, search_mode=True, search_run_id=run['id']))
            events = asyncio.run(collect())
            assert events[-1] == {'type':'done', 'auto_filter':False}, events[-1]
            # 1) Removing a single condition via remove_condition updates criteria cleanly.
            removed_kw = assistant_search.prepare(run['id'], conv, 'remove_condition', 'keywords')
            assert not removed_kw['criteria']['terms'] and removed_kw['criteria']['sender'] == '方君'
            removed_after = assistant.api_assistant_ask(AssistantRequest(
                question='移除条件：开始日期', conversation_id=conv, search_mode=True,
                search_run_id=week_count['id'], search_action='remove_condition', search_value='after'))['search']
            assert 'after' not in {c['field'] for c in removed_after['conditions']}
            # 2) Sync boundary notice appears when requested start date predates local synced mail.
            old_period = ask('从2020年1月1日到2020年12月31日收到的邮件')['search']
            assert old_period.get('sync_earliest_date'), old_period
            # 3) Top-sender, date and category SQL aggregations return exact ranked counts.
            ranking_reply = ask('谁给我发邮件最多？')
            ranking_meta = ranking_reply['search']
            assert ranking_meta['presentation'] == 'ranking' and ranking_meta['ranking_kind'] == 'sender' and ranking_meta['ranking']
            assert ranking_meta['ranking'][0]['label'] == '方君' and ranking_meta['ranking'][0]['count'] == 45
            date_agg = ask('按天统计收件箱邮件')['search']
            assert date_agg['presentation'] == 'ranking' and date_agg['ranking_kind'] == 'date' and date_agg['ranking']
            cat_agg = ask('按分类统计收件箱邮件')['search']
            assert cat_agg['presentation'] == 'ranking' and cat_agg['ranking_kind'] == 'category' and cat_agg['ranking']
            # 4) Cross-account all-inbox count summarizes visible accounts and auto-filters.
            from app import system_settings as _ss
            with patch.object(_ss, '_load_registry', return_value={'accounts': {'loop': {'db_path': str(Path(folder)/'mail.db'), 'user': 'loop@example.test', 'visible': True}}}):
                stream = assistant.api_assistant_ask_stream(AssistantRequest(question='所有收件箱一共收到几封邮件', conversation_id=conv))
                events = asyncio.run(collect())
                assert events[-1] == {'type':'done', 'auto_filter':True}, events[-1]
                multi_meta = [e['search'] for e in events if e['type']=='search'][-1]
                assert multi_meta['account_summary']['total'] >= 45 and multi_meta['account_summary']['accounts'][0]['user'] == 'loop@example.test'
            assert ask('找一下主题包含风险的邮件')['search']['conditions']==[{'field':'subject','value':'风险'}]
            for question in ['查找方君或李明发的邮件','查找不是方君发的邮件','发件人是方君或者李明']:
                answer = ask(question)
                assert answer['search']['clarification'] and 'total_matches' not in answer['search'],question
            for question, everyone, expected in [
                ('帮我在所有邮箱里找方君发的邮件',True,{'sender':'方君','mailbox':'all'}),
                ('帮我在所有邮箱里找检索同事发来的邮件',True,{'sender':'检索同事','mailbox':'all'}),
                ('找所有邮箱里的检索同事发来的邮件',True,{'sender':'检索同事','mailbox':'all'}),
                ('找所有收件箱里的方君发来的邮件',True,{'sender':'方君','mailbox':'inbox'}),
                ('我发给方君的所有邮件',False,{'recipient':'方君','mailbox':'sent'}),
                ('看看草稿箱',False,{'mailbox':'drafts'}),
            ]:
                run_meta = ask(question)['search']
                assert run_meta['handoff']=={'all_accounts':everyone,'criteria':expected},question
                assert 'total_matches' not in run_meta
                following = ask('只看有附件的',run_meta['id'])['search']
                assert following['handoff']['all_accounts']==everyone and following['handoff']['criteria']=={**expected,'has_attachment':True}
        # A correspondent spans received and sent mail, even when the sent header
        # only has an address. Compare the actual mailbox rows with the chat result.
        from app.mail_list import page
        with db.conn() as c:
            received = {row[0] for row in c.execute("SELECT id FROM emails WHERE from_addr='fang@example.test'")}
        def add(uid, sender, to, cc='', status='inbox', **extra):
            return db.upsert_email(dict(uid=uid, from_addr=sender, to_addr=to, cc_addr=cc,
                status=status, subject='往来查询验证', date='2026-11-01', **extra))
        def ask_correspondence(question, previous=''):
            nonlocal stream
            stream = assistant.api_assistant_ask_stream(AssistantRequest(question=question, conversation_id=conv,
                search_mode=bool(previous), search_run_id=previous))
            events = asyncio.run(collect())
            assert events[-1]['type']=='done', events[-1]
            return (next(e['search'] for e in reversed(events) if e['type']=='search'), events[-1]['auto_filter'])
        owner, fang = 'loop@example.test', 'fang@example.test'
        sent_to = add(8001, owner, fang, status='sent')
        sent_cc = add(8002, owner, 'li@example.test', cc=fang, status='sent', attachments=[{'name':'合同.pdf'}])
        add(8003, 'li@example.test', owner, cc=fang, body_text='方君')
        add(8004, owner, 'notfang@example.test', status='sent')
        add(8005, owner, fang, status='draft')
        for wording in ('查找方君来往的邮件', '我和方君的往来邮件', '把方君与我之间的邮件往来列出来',
                        '和方君有过哪些邮件往来', '查找我和fang@example.test的往来邮件'):
            run, deliver = ask_correspondence(wording)
            assert deliver and run['conditions'][0]['field']=='correspondent', wording
            listing = page({'assistant_query':run['list_query']})
            assert listing['total']==run['total_matches']==47, wording
            assert {row['id'] for row in listing['items']} == received | {sent_to, sent_cc}, wording
        count, deliver = ask_correspondence('我和方君一共有多少封往来邮件')
        assert count['total_matches']==47 and deliver
        filtered, deliver = ask_correspondence('只看有附件的',count['id'])
        assert deliver and filtered['total_matches']==1
        assert [row['id'] for row in page({'assistant_query':filtered['list_query']})['items']]==[sent_cc]
        assert ask('我和方君或李明的往来邮件')['search']['clarification']
        rows = exact['sources']
        tail = rows[-1]
        middle, more = assistant_search.more_results(exact_run['id'], tail['date'], tail['id'])
        assert more and len(middle) == 20
        tail = middle[-1]
        last, more = assistant_search.more_results(exact_run['id'], tail['date'], tail['id'])
        ids = [row['id'] for row in [*rows, *middle, *last]]
        assert not more and len(last) == 5 and len(set(ids)) == 45 and other not in ids
        with use({'ACCOUNT_ID':'another','DB_PATH':str(Path(folder)/'other.db')}):
            db.init_db()
            try:assistant_search.more_results(exact_run['id'], tail['date'], tail['id'])
            except ValueError:pass
            else:raise AssertionError('Search state crossed accounts')
    print('PASS deterministic result rejection, date/keyword/sender changes, undo, safe confirmation, history/stream state, exact retry and account isolation')


if __name__=='__main__':main()
