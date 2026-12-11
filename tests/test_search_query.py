"""Shared query interpretation must preserve literal text and hard filters."""
import sys
import tempfile
from datetime import date
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import db, productivity, system_settings
from app.account_context import use
from app.search_query import expand_natural_query, interpret_query


def main():
    cases = {
        '发件人是方君': {'sender':'方君'},
        '查询，发件人是方君。': {'sender':'方君'},
        '发件人是：方君': {'sender':'方君'},
        '发件人为：方君的所有邮件。': {'sender':'方君'},
        '发件人是方君的全部邮件': {'sender':'方君'},
        '发件人是方君的历史信件': {'sender':'方君'},
        '发件人是方君，谢谢。': {'sender':'方君'},
        '发件人是“方君”': {'sender':'方君'},
        '发件人是‘方君的邮件’': {'sender':'方君的邮件'},
        '来自方君的所有邮件。': {'sender':'方君'},
        '方君发来的所有邮件。': {'sender':'方君'},
        '发给李明的所有邮件。': {'recipient':'李明'},
        '发件人是“方君。”': {'sender':'方君。'},
        '找到发件人是方君的邮件': {'sender':'方君'},
        '请帮我找出发件人是方君的邮件': {'sender':'方君'},
        '查询一下发件人为方君的邮件': {'sender':'方君'},
        '找到收件人是李明的邮件': {'recipient':'李明'},
        '发件人 是 方君的邮件': {'sender':'方君'},
        '发件人是方君且主题包含合同': {'sender':'方君','subject':'合同'},
        '发件人是\"方君的邮件\"': {'sender':'方君的邮件'},
        '主题包含我的邮件': {'subject':'我的邮件'},
        '寄件人为方君': {'sender':'方君'},
        '来自方君的邮件': {'sender':'方君'},
        '方君发来的邮件': {'sender':'方君'},
        '请帮我找一下方君发来的邮件': {'sender':'方君'},
        '帮我查找下方君发的邮件': {'sender':'方君'},
        '麻烦你帮我查一下，方君发过的邮件，谢谢。': {'sender':'方君'},
        '能不能帮我搜下方君发来的所有邮件？': {'sender':'方君'},
        '帮忙找找方君发了哪些邮件': {'sender':'方君'},
        '我想知道方君给我发了多少封邮件': {'sender':'方君','mailbox':'inbox'},
        '哪些是方君发的': {'sender':'方君'},
        '列出待回复的邮件': {'state':'reply'},
        '主题里有预算的邮件': {'subject':'预算'},
        '哪些邮件的标题里有预算': {'subject':'预算'},
        '附件名称中包含“会议纪要”': {'filename':'会议纪要'},
        '有哪些邮件是方君给李明寄的': {'sender':'方君', 'recipient':'李明'},
        '方君给我寄了几封邮件': {'sender':'方君','mailbox':'inbox'},
        '方君发来的邮件一共有多少封': {'sender':'方君'},
        '方君有没有给我发过邮件': {'sender':'方君','mailbox':'inbox'},
        '统计一下方君给我发过的邮件': {'sender':'方君','mailbox':'inbox'},
        '我给方君寄过哪些信件': {'recipient':'方君','mailbox':'sent'},
        '方君都收到了哪些邮件': {'recipient':'方君'},
        '我收到了多少封未读邮件': {'mailbox':'inbox','unread':True},
        '方君发给李明的带附件的邮件': {'sender':'方君','recipient':'李明','has_attachment':True},
        '请把方君发来的邮件都列出来吧': {'sender':'方君'},
        '方君的来信都有哪些': {'sender':'方君'},
        '哪些邮件来自方君': {'sender':'方君'},
        '有哪些邮件带附件': {'has_attachment':True},
        '还有几封没看过的邮件': {'unread':True},
        '方君发的邮件有多少封未读': {'sender':'方君','unread':True},
        '附件名包含“报价”的邮件': {'filename':'报价'},
        '方君发了哪几封邮件': {'sender':'方君'},
        '方君给我发过哪几封邮件？': {'sender':'方君','mailbox':'inbox'},
        '方君都寄了哪一封信件': {'sender':'方君'},
        '我想看方君给我发过哪些邮件': {'sender':'方君','mailbox':'inbox'},
        '方君发给李明的未读邮件': {'sender':'方君','recipient':'李明','unread':True},
        '我发给方君的所有邮件': {'recipient':'方君','mailbox':'sent'},
        '给方君寄的信件': {'recipient':'方君'},
        '列出垃圾箱里方君发来的带附件的邮件': {'mailbox':'trash','sender':'方君','has_attachment':True},
        '看看草稿箱': {'mailbox':'drafts'},
        '查看来自 fang.jun@example.test 的邮件': {'sender':'fang.jun@example.test'},
        'Show me emails from John Smith': {'sender':'John Smith'},
        '有附件的呢？': {'has_attachment':True},
        '查找王和平发的邮件': {'sender':'王和平'},
        '方君发的所有未读邮件': {'sender':'方君','unread':True},
        '发件人是方君的未读邮件': {'sender':'方君','unread':True},
        '帮我查下方君发的所有邮件': {'sender':'方君'},
        '帮我查找 下方君发的邮件': {'sender':'下方君'},
        '帮我查找下“下方君”发的邮件': {'sender':'下方君'},
        '帮我搜索 发件人是方君': {'sender':'方君'},
        '发给李明的邮件': {'recipient':'李明'},
        '收件人：李明': {'recipient':'李明'},
        '标题包含合同': {'subject':'合同'},
        '文件名是.pdf': {'filename':'.pdf'},
        '发件人是"John Smith"，主题包含"项目 计划"': {'sender':'John Smith','subject':'项目 计划'},
        '发送人是方君并且标题包含合同，带附件 未读': {'sender':'方君','subject':'合同','has_attachment':True,'unread':True},
        '查看未读邮件': {'unread':True},
        '只看未读': {'unread':True},
        '显示未读的邮件': {'unread':True},
        '列出所有尚未阅读的邮件': {'unread':True},
        '请帮我查看一下全部未读邮件': {'unread':True},
        '看看还没读的信件': {'unread':True},
        '筛选未读且带有附件的邮件': {'unread':True,'has_attachment':True},
        '查看包含附件的未读邮件': {'unread':True,'has_attachment':True},
        '只看未读带附件的邮件': {'unread':True,'has_attachment':True},
        '查看发件人是方君 未读邮件': {'sender':'方君','unread':True},
        'Show unread emails': {'unread':True},
        'please show me all unread messages': {'unread':True},
        'show unread emails with attachments': {'unread':True,'has_attachment':True},
        'list unread mail and with attachments': {'unread':True,'has_attachment':True},
    }
    # The same sender, recipient and restrictions must survive alternate word
    # orders, regardless of whether the caller wants to count or browse.
    for sender in ('方君', '项目同事'):
        for verb in ('发过', '寄了', '发送过'):
            for quantity in ('哪几封', '哪些', '几封', '多少封'):
                for period in ('', '上周'):
                    for restriction, flag in (('', None), ('带附件的', 'has_attachment'), ('未读的', 'unread')):
                        question = f'{sender}{period}给李明{verb}{quantity}{restriction}邮件'
                        parsed = interpret_query(question)['criteria']
                        expected = {'sender':sender,'recipient':'李明'}
                        if flag:
                            expected[flag] = True
                        if period:
                            dates = interpret_query(period)['criteria']
                            expected.update(after=dates['after'], before=dates['before'])
                        fields = {k:v for k,v in parsed.items() if k not in {'text','query','terms'}}
                        assert fields == expected and not parsed['terms'], (question, parsed)
    for query, expected in cases.items():
        parsed = interpret_query(query)
        assert parsed['structured'], query
        assert not parsed['criteria']['terms'], parsed
        assert all(parsed['criteria'].get(key) == value for key,value in expected.items()), parsed
        replay = interpret_query(parsed['canonical'])
        readable = interpret_query(parsed['display_query'])
        for key,value in expected.items():
            assert replay['criteria'][key] == value, (query,replay)
            assert readable['criteria'][key] == value, (query,readable)
    for phrase, start, end in [('上个月','2026-09-01','2026-09-30'),('上周','2026-10-05','2026-10-11'),
                               ('最近7天','2026-10-09','2026-10-15'),('昨天','2026-10-14','2026-10-14'),
                               ('今年','2026-01-01','2026-10-15'),('去年','2025-01-01','2025-12-31')]:
        expanded = expand_natural_query(phrase,today=date(2026,10,15))
        assert expanded == f'after:{start} before:{end}', expanded
    for wording in ('本周发的','只看本周寄来的','看看这周收到的','本星期发送过的','这礼拜发过来的呢'):
        assert expand_natural_query(wording,today=date(2026,12,1))=='after:2026-11-30 before:2026-12-01',wording
    for wording, expected in [
        ('本周收到几封邮件','in:inbox after:2026-11-30 before:2026-12-01'),
        ('本周一共收到几封邮件','in:inbox after:2026-11-30 before:2026-12-01'),
        ('本周总共收到多少封带附件的邮件','in:inbox after:2026-11-30 before:2026-12-01 has:attachment'),
        ('本周新收到几封邮件','in:inbox after:2026-11-30 before:2026-12-01'),
        ('本周有几封邮件','after:2026-11-30 before:2026-12-01'),
        ('本周有几封未读邮件','after:2026-11-30 before:2026-12-01 is:unread'),
        ('本周有哪些邮件','after:2026-11-30 before:2026-12-01'),
        ('本周收件箱有几封邮件','in:inbox after:2026-11-30 before:2026-12-01'),
        ('收件箱本周收到几封邮件','in:inbox after:2026-11-30 before:2026-12-01'),
        ('收件箱里本周有几封邮件','in:inbox after:2026-11-30 before:2026-12-01'),
        ('从11月23号到30号之间发来的','after:2026-11-23 before:2026-11-30'),
        ('2026-11-23 至 2026-11-30 发的','after:2026-11-23 before:2026-11-30'),
        ('截至11月29日收到的','before:2026-11-29'),('11月23日以来发的','after:2026-11-23'),
        ('上星期一到周五的','after:2026-11-23 before:2026-11-27'),
        ('过去两周发的有附件的','after:2026-11-18 before:2026-12-01 has:attachment'),
        ('上季度发来的','after:2026-07-01 before:2026-09-30'),
        ('2024年2月发的','after:2024-02-01 before:2024-02-29'),
    ]:
        assert expand_natural_query(wording,today=date(2026,12,1))==expected,wording
    assert expand_natural_query('12月30日到1月2日发的',today=date(2026,1,3))=='after:2025-12-30 before:2026-01-02'
    for invalid in ['2025年2月29日发的','11月30日到11月23日发的']:
        try:
            interpret_query(invalid)
        except ValueError as exc:
            assert '日期' in str(exc)
        else:
            raise AssertionError(invalid)
    assert interpret_query('方君11月23号到30号发的')['criteria']['sender']=='方君'
    assert interpret_query('主题包含“本周发的”')['canonical']=="subject:'本周发的'"
    assert not interpret_query('本周发的合同是什么意思')['structured']
    assert expand_natural_query('最近三天有哪些未读邮件',today=date(2026,1,1)) == 'after:2025-12-30 before:2026-01-01 is:unread'
    assert expand_natural_query('上个月',today=date(2026,1,5)) == 'after:2025-12-01 before:2025-12-31'
    assert expand_natural_query('上个月',today=date(2024,3,5)) == 'after:2024-02-01 before:2024-02-29'
    assert expand_natural_query('查看本周未读且带附件的邮件',today=date(2026,10,15)) == 'after:2026-10-12 before:2026-10-15 is:unread has:attachment'
    assert expand_natural_query('只看最近7天的未读邮件',today=date(2026,10,15)) == 'after:2026-10-09 before:2026-10-15 is:unread'
    for query in ['没有附件','不是方君','未读懂合同',"O'Reilly",'项目合同','搜索引擎','查看未读邮件教程','不查看未读邮件','只看合同','show unreadable emails','"查看未读邮件"']:
        assert not interpret_query(query)['structured'], query
    assert interpret_query('查看未读邮件 合同')['criteria']['terms'] == ['合同']
    assert not interpret_query('“发件人是方君”')['structured']
    quoted = interpret_query('"发件人是方君"')
    assert not quoted['structured'] and quoted['criteria']['terms'] == ['发件人是方君']
    assert interpret_query('subject:"昨天 有附件"')['criteria']['subject'] == '昨天 有附件'
    for query in ['in:sent state:waiting','after:2026-10-01 before:2026-10-15','category:项目工作']:
        parsed = interpret_query(query)
        readable = interpret_query(parsed['display_query'])
        assert [(t['field'],t['value']) for t in parsed['tokens']] == [(t['field'],t['value']) for t in readable['tokens']], readable
    for bad in ['from:', 'from:"未闭合', 'from:甲 from:乙', 'after:2026-10-16 before:2026-10-15']:
        try:
            interpret_query(bad)
        except ValueError:
            pass
        else:
            raise AssertionError(bad)

    with tempfile.TemporaryDirectory() as folder, use({'ACCOUNT_ID':'test','DB_PATH':str(Path(folder)/'mail.db'),'IMAP_USER':'me@example.test'}):
        db.init_db()
        first = db.upsert_email({'uid':1,'status':'inbox','folder':'INBOX','from_addr':'fang@example.test','from_name':'方君',
                                'to_addr':'li@example.test','recipient_names':{'li@example.test':'李明'},
                                'subject':'季度合同','body_text':'合同延期安排','date':'2026-10-15T12:00:00'})
        second = db.upsert_email({'uid':2,'status':'inbox','folder':'Projects','from_addr':'other@example.test','from_name':'其他人',
                                 'subject':'季度合同','date':'2026-10-15T12:00:00'})
        db.upsert_email({'uid':3,'status':'sent','folder':'Sent','from_name':'方君','subject':'季度合同','date':'2026-10-15T12:00:00'})
        with db.conn() as c:
            c.execute('UPDATE emails SET is_read=1 WHERE id=?',(second,))
        from app.web.routes import mail_read, productivity as routes
        with patch('app.semantic.enabled',return_value=True), patch('app.semantic.search',return_value=[second]) as semantic:
            for query in ['找到发件人是方君的邮件','发件人是方君','from:fangjun','发给李明的邮件']:
                rows = mail_read.api_search_emails(q=query,status='inbox')
                assert [row['id'] for row in rows] == [first], (query,rows)
                assert 'body_text' not in rows[0]
            assert [row['id'] for row in mail_read.api_search_emails(q='查看未读邮件',status='inbox')] == [first]
            semantic.assert_not_called()
        assert mail_read.api_search_emails(q='发件人是方君',status='inbox',folder='Projects') == []
        with patch.object(system_settings,'_load_registry',return_value={'accounts':{'test':{'db_path':str(Path(folder)/'mail.db'),'user':'me@example.test'}}}):
            assert [r['id'] for r in system_settings.list_unified_inbox(q='发件人是方君')] == [first]
            assert [r['id'] for r in system_settings.list_unified_inbox(q='from:fangjun')] == [first]
            assert [r['id'] for r in system_settings.list_unified_inbox(q='只看未读')] == [first]
        draft = db.save_draft({'subject':'计划草稿','body_html':'<p>完整正文</p>','attachments':[{'name':'合同.pdf','data_base64':'PRIVATE'}]})
        result = routes.search({'criteria':{'query':'主题包含计划','mailbox':'drafts'},'mailbox_rows':True})
        row = result['items'][0]
        assert row['id'] == draft and row['_search_summary'] and row['attachments'] == [{'name':'合同.pdf'}]
        assert 'data_base64' not in str(result) and 'body_html' not in row
        remote = productivity.search({'mailbox':'sent','subject':'季度合同'},mailbox_rows=True)['items'][0]
        assert remote['_remote'] and remote['id'] < 0 and remote['remote_email_id'] == -remote['id']
        with db.conn() as c:
            c.execute("UPDATE emails SET remote_missing=1,pending_action='trash_local' WHERE id=?",(first,))
        assert [r['id'] for r in mail_read.api_search_emails(q='发件人是方君',status='trash')] == [first]
    print('PASS query variants, composition, quotes, ordinary prose, calendar boundaries, canonical replay, hard filters, unified scope, mailbox metadata and pending trash')


if __name__ == '__main__':
    main()
