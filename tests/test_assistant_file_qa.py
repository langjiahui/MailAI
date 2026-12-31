"""Offline end-to-end checks for spreadsheet scope, fallback and bounded tool evidence."""
import asyncio
import hashlib
import io
import json
import os
import sys
import tempfile
import unittest
import zipfile
from email.message import EmailMessage
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
if __name__ == '__main__':
    home = tempfile.TemporaryDirectory(prefix='mailai-review-')
    os.environ['MAILAI_HOME'] = home.name
    os.environ.update(LLM_API_KEY='', IMAP_USER='reader@example.com', IMAP_PASSWORD='')

from openpyxl import Workbook
from app import assistant_harness, assistant_mail_context, attachment_text, companion_growth, db
from app import mail_assistant
from app.agent import evidence, instruction
from app.account_context import use
from app.llm import client
from app.web.routes import assistant, mail_read
from app.web.schemas import AssistantRequest


def workbook(rows):
    book = Workbook()
    for row in rows:
        book.active.append(row)
    data = io.BytesIO()
    book.save(data)
    return data.getvalue()


def stream(request):
    async def collect(response):
        return [json.loads(line) async for line in response.body_iterator]

    events = asyncio.run(collect(assistant.api_assistant_ask_stream(request)))
    assert not any(e['type'] == 'error' for e in events), events
    return ''.join(e['content'] for e in events if e['type'] == 'delta')


class MailQA(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(use(dict(ACCOUNT_ID='qa-test', DATA_DIR=str(self.root),
                                   DB_PATH=str(self.root/'mail.db'), IMAP_USER='reader@example.com',
                                   LLM_API_KEY='', MULTIMODAL_ENABLED=False)))
        self.enterContext(patch.object(companion_growth, 'safe_record'))
        self.enterContext(patch.object(client, 'available', return_value=False))
        self.enterContext(patch.object(client, 'chat_completion', return_value=None))
        self.enterContext(patch.object(client, 'chat_completion_stream', return_value=iter(())))
        db.init_db()

    def mail(self, uid, name, data, *more):
        msg = EmailMessage()
        msg['Subject'] = f'测试邮件{uid}'
        msg.set_content('正文没有金额。')
        attachments = []
        for name, data in [(name, data), *more]:
            msg.add_attachment(data, maintype='application', subtype='octet-stream', filename=name)
            attachments.append(dict(name=name, size=len(data)))
        path = self.root / f'{uid}.eml'
        path.write_bytes(msg.as_bytes())
        return db.upsert_email(dict(uid=uid, subject=msg['Subject'], body_text='正文没有金额。',
                                    date='2026-12-01 10:00:00', raw_path=str(path), attachments=attachments))

    def charge(self, number, amount):
        return self.mail(number, f'cost{number}.csv', f'编号,金额\nITEM00000,{amount}\n'.encode())

    def test_selection_beats_reading_pane(self):
        a, b, c = self.charge(1, 100), self.charge(2, 200), self.charge(3, 900)
        request = AssistantRequest(question='只看所选邮件，汇总 Excel 里 ITEM00000 的金额',
                                   open_email_id=c, email_ids=[a, b])
        reply = assistant.api_assistant_ask(request)
        for answer in (reply['answer'], stream(request.model_copy(update={'open_email_id': a}))):
            self.assertIn('100', answer)
            self.assertIn('200', answer)
            self.assertIn('合计 **300**', answer)
            self.assertNotIn('900', answer)
        self.assertEqual({r['id'] for r in reply['sources']}, {a, b})

    def test_separate_incompatible_amounts(self):
        a, b = self.charge(1, '￥100'), self.charge(2, '$200')
        req = AssistantRequest(question='只看所选邮件，汇总 Excel 里 ITEM00000 的金额', email_ids=[a, b])
        answer = assistant.api_assistant_ask(req)['answer']
        self.assertIn('￥100', answer)
        self.assertIn('$200', answer)
        self.assertNotIn('合计 **300**', answer)

    def test_no_file_in_prompt_when_disabled(self):
        eid = self.charge(1, 4812)
        attachment_text.extract_local(eid, 0, cache=True)
        req = AssistantRequest(question='Excel 里 ITEM00000 的金额', email_ids=[eid],
                               open_email_id=eid, include_mail_attachments=False)
        with patch.object(client, 'available', return_value=True), patch.object(
            client, 'chat_completion', return_value={'choices': [{'message': {'content': '测试'}}]}
        ) as fake:
            reply = assistant.api_assistant_ask(req)
        messages = [call.args[0] for call in fake.call_args_list if call.args]
        self.assertTrue(messages)
        self.assertNotIn('4812', str(messages) + str(reply['answer']))
        self.assertNotIn('4812', stream(req))
        self.assertNotIn('4812', stream(AssistantRequest(
            question='只看邮件正文，ITEM00000 的金额是多少', email_ids=[eid], open_email_id=eid)))

    def test_offline_selected_and_explicit_files(self):
        csv = '编号,金额\nITEM00000,4812\n'.encode()
        eid = self.mail(1, 'checked.csv', csv, ('excluded.csv', csv.replace(b'4812', b'9944')))
        question = 'Excel 里 ITEM00000 的金额'
        auto = AssistantRequest(question=question, email_ids=[eid], open_email_id=eid,
                                mail_context=dict(email_id=eid, excluded=[1]))
        explicit = AssistantRequest(question=question, include_mail_attachments=False,
                                    attachments=[dict(email_id=eid, index=0, digest=hashlib.sha256(csv).hexdigest())])
        for req in (auto, explicit):
            for answer in (assistant.api_assistant_ask(req)['answer'], stream(req)):
                self.assertIn('4812', answer)
                self.assertNotIn('9944', answer)
                self.assertIn('checked.csv', answer)

    def test_failure_before_response_uses_only_selected_spreadsheet(self):
        data = '编号,金额\nITEM00000,4812\n'.encode()
        eid = self.mail(1, 'checked.csv', data, ('excluded.csv', data.replace(b'4812', b'9944')))
        req = AssistantRequest(question='汇总 Excel 里 ITEM00000 的金额', email_ids=[eid],
                               mail_context=dict(email_id=eid, excluded=[1]))
        with patch.object(client, 'available', return_value=True), patch.object(
                client, 'chat_completion_stream', side_effect=RuntimeError('offline')) as model:
            answer = stream(req)
        self.assertTrue(model.called)
        self.assertIn('4812', answer)
        self.assertNotIn('9944', str(model.call_args) + answer)
        self.assertIn('本地表格工具', answer)

    def test_harness_opt_out(self):
        eid = self.charge(1, 4812)
        h = assistant_harness._HarnessSession('只看正文', include_files=False)
        email, _ = h.execute('read_email', dict(email_id=eid))
        self.assertNotIn('cost1.csv', str(email))
        reply, _ = h.execute('query_spreadsheets', dict(email_ids=[eid], queries=['ITEM00000']))
        self.assertIn('error', reply)

    def test_harness_distinguishes_excluded_from_absent(self):
        a, b = self.charge(1, 4812), self.charge(2, 9944)
        h = assistant_harness._HarnessSession('分别核查两封邮件的表格', [a, b], {a: [0]})
        email, _ = h.execute('read_email', dict(email_id=a))
        self.assertEqual(email['attachments'], [])
        self.assertIn('排除', email['attachment_scope'])
        self.assertNotIn('cost1.csv', str(email))
        blocked, _ = h.execute('query_spreadsheets', dict(email_ids=[a], queries=['ITEM00000']))
        self.assertIn('未读取', blocked['note'])
        batch, _ = h.execute('query_spreadsheets', dict(email_ids=[a, b], queries=['ITEM00000']))
        self.assertEqual([item['email_id'] for item in batch['results']], [b])
        self.assertNotIn('4812', str(batch))

    def test_exclusions_apply_before_cache_search_and_live_read(self):
        hidden = b'ID,value\nSECRET123,9944\n'
        allowed = b'ID,value\nPUBLIC123,4812\n'
        eid = self.mail(1, 'hidden.csv', hidden, ('allowed.csv', allowed))
        other = self.mail(2, 'other.csv', allowed)
        omitted = {eid: [0]}
        for idx in (0, 1):
            attachment_text.extract_local(eid, idx, cache=True)
        with db.conn() as c:
            hits = mail_assistant._attachment_keyword_hits
            self.assertFalse(hits(c, '1', [], ['SECRET123'], excluded=omitted))
            self.assertIn(eid, hits(c, '1', [], ['PUBLIC123'], excluded=omitted))
        rows = [db.get_email(i) for i in (eid, other)]
        context = mail_assistant._build_mail_context(rows, '查询附件', search_mode=True, excluded=omitted)
        self.assertNotIn('hidden.csv', str(context))
        self.assertNotIn('9944', str(context))
        self.assertIn('4812', str(context))
        self.assertIsNone(mail_assistant._open_email_spreadsheet_match('表格里', eid, excluded={eid: [0, 1]}))
        blocks, batch = mail_assistant._live_spreadsheet_hits(
            rows, '看看表格', selected_ids=[eid, other], excluded=omitted)
        self.assertEqual({(r['email_id'], r['attachment_index']) for r in batch['results']},
                         {(eid, 1), (other, 0)})
        self.assertNotIn('9944', str(blocks))

    def test_same_name_reversed_references_keep_origin_and_counts(self):
        refs = []
        for uid, count in [(1, 87), (2, 62)]:
            data = workbook([['编号', '状态', '备注']] +
                            [[i, '审批通过', ''] for i in range(count)] + [[100, '提交', '审批通过']])
            eid = self.mail(uid, '清单.xlsx', data)
            refs.append(dict(email_id=eid, index=0, digest=hashlib.sha256(data).hexdigest()))
        req = AssistantRequest(question='两份同名附件中，状态是审批通过的各有多少条？请分别标出对应的来源邮件编号。',
                               email_ids=[r['email_id'] for r in refs], attachments=refs[::-1],
                               include_mail_attachments=False)
        with patch.object(client, 'available', return_value=True), patch.object(
                client, 'chat_completion_stream', return_value=iter(['测试'])) as model:
            stream(req)
        parts = [p['text'] for p in model.call_args.args[0][-1]['content'] if p['text'].startswith('【附件')]
        self.assertEqual(len(parts), 2)
        for i, (part, ref, count) in enumerate(zip(parts, refs[::-1], (62, 87)), 1):
            self.assertIn(f'【附件{i}】清单.xlsx', part)
            self.assertIn(f'[email_id:{ref["email_id"]}]', part)
            self.assertIn(f'测试邮件{3-i}', part)
            self.assertIn(f'命中 {count} 行', part)
            self.assertNotIn('自动筛选未命中', part)
        fallback = assistant.api_assistant_ask(req)['answer']
        for ref, count in zip(refs, (87, 62)):
            self.assertIn(f'[email_id:{ref["email_id"]}]', fallback)
            self.assertIn(f'命中 {count} 行', fallback)

    def test_small_sheet_exact_filter_distinguishes_zero_from_missing_column(self):
        data = workbook([['编号', '状态', '备注'], ['唯一编号', '提交', '审批通过']])
        eid = self.mail(1, '小表.xlsx', data)
        question = '表格里状态是审批通过的有多少条？'
        item = self.read(eid, question)
        self.assertIn('命中 0 行', item['text'])
        self.assertNotIn('唯一编号', item['text'])
        other = self.mail(2, '另一份.xlsx', workbook([['编号', '申请人'], ['唯一编号', '甲']]))
        req = AssistantRequest(question=question, email_ids=[eid, other])
        answer = assistant.api_assistant_ask(req)['answer']
        self.assertIn('未找到指定列', answer)
        self.assertIn(f'[email_id:{eid}]', answer)
        self.assertIn(f'[email_id:{other}]', answer)
        self.assertNotIn('唯一编号', answer)

    def test_skill_diff_uses_verified_ids(self):
        a, b = self.charge(1, 100), self.charge(2, 200)
        run = instruction.Run(AssistantRequest(question='比较表格'), [])
        h = assistant_harness._HarnessSession('比较表格')
        res, _ = run.execute(h, 'diff_spreadsheets', dict(base_email_id=a, target_email_id=b,
                                                        base_attachment_index=0, target_attachment_index=0))
        self.assertIn('error', res)
        h.returned_ids.update([a, b])
        res, _ = run.execute(h, 'diff_spreadsheets', dict(base_email_id=a, target_email_id=b,
                                                        base_attachment_index=0, target_attachment_index=0))
        self.assertIn('untrusted_diff', res)

    def steps(self, eid, tool, args):
        call = dict(id='test1', type='function', function=dict(name=tool, arguments=json.dumps(args)))
        replies = [{'choices': [{'message': msg}]} for msg in (
            dict(role='assistant', content=None, tool_calls=[call]),
            dict(role='assistant', content='查询完成'),
        )]
        with patch.object(client, 'available', return_value=True), patch.object(
                client, 'chat_completion', side_effect=replies):
            return [step for event, step in assistant_harness.run_stream(
                '查看附件表格', [], email_ids=[eid]) if event == 'tool_step' and step['status'] != 'running']

    def test_oversized_payload_does_not_report_success(self):
        eid = self.charge(1, 4812)
        with patch.object(assistant_harness, 'MAX_TOOL_RESULT_CHARS', 95):
            step = self.steps(eid, 'read_attachment', dict(email_id=eid, attachment_index=0, query='ITEM00000'))[0]
        self.assertEqual(step['status'], 'error')
        self.assertIn('缩小', step['detail'])

    def test_zip_member_preview_matches_query(self):
        archive = io.BytesIO()
        member = '本期/明细.csv'
        with zipfile.ZipFile(archive, 'w') as z:
            z.writestr('上期/明细.csv', '编号,金额\nXY,9999')
            z.writestr(member, '编号,金额\n"跨行\n记录",2\n' + 'a,1\n' * 230 + 'ITEM00000,4812\n')
        eid = self.mail(1, '账单.zip', archive.getvalue())
        step = self.steps(eid, 'query_spreadsheets', dict(email_ids=[eid], queries=['ITEM00000']))[0]
        self.assertEqual(step['archive_member'], member)
        self.assertEqual(step['row'], 233)
        result = mail_read.api_preview_attachment(eid, step['attachment_index'], sheet=step['sheet'],
                                                  row=step['row'], member=step['archive_member'])
        sheet = result['sheets'][0]
        self.assertEqual(sheet['rows'][sheet['row_numbers'].index(233)], ['ITEM00000', '4812'])
        self.assertEqual(mail_read.api_preview_attachment(eid, 0, member='明细.csv')['kind'], 'unsupported')

    def read(self, eid, question):
        ctx = assistant_mail_context.describe(eid)
        materials = assistant_mail_context.prepare(ctx, question=question)
        list(assistant_mail_context.read(question, materials, materials[0]['_connection']))
        self.assertFalse(materials[0].get('unavailable'), materials[0].get('note'))
        return materials[0]

    def test_group_question_keeps_evidence(self):
        data = workbook([['姓名', '部门', '金额']] + [['张三', '采购部', i] for i in range(1, 31)])
        item = self.read(self.mail(1, 'amount.xlsx', data), '按部门汇总金额')
        self.assertIn('采购部', item['text'])
        self.assertIn('465', item['text'])

    def test_complete_count_is_not_a_partial_read_of_first_page(self):
        data = workbook([['姓名', '状态', '金额']] + [['某个明细', '审批通过', i] for i in range(80)]
                        + [['不应计入', '提交', 120], ['空值', None, 10]])
        eid = self.mail(1, '清单.xlsx', data)
        for question in ('按状态分组统计行数', '重新统计表格里审批通过的有多少条'):
            item = self.read(eid, question)
            self.assertIn('80 行', item['text'])
            self.assertNotIn('某个明细', item['text'])
            self.assertNotIn('column_sums', item['note'])
            self.assertEqual(assistant_mail_context.coverage([item])[0]['status'], 'read')
        item = self.read(eid, '状态是审批通过的有多少条？列出明细')
        self.assertIn('某个明细', item['text'])
        self.assertTrue(item['truncated'])
        miss = self.read(eid, '统计张三的行数')
        self.assertIn('关键词未命中', miss['note'])
        self.assertNotIn('某个明细', miss['text'])
        self.assertNotIn('命中 82 行', miss['text'])

    def test_tool_preserves_total(self):
        data = workbook([['姓名', '部门', '编号', '合计', '备注']] +
                        [['张三', '销售部', f'A{i:04}', i, '仅用于验证表格展示范围。'*18] for i in range(1, 31)])
        eid = self.mail(1, 'finance.xlsx', data)
        h = assistant_harness._HarnessSession('查销售部合计')
        res, _ = h.execute('read_attachment', dict(email_id=eid, attachment_index=0, query='销售部'))
        shown = json.loads(evidence.safe_result(res, assistant_harness.MAX_TOOL_RESULT_CHARS))
        self.assertNotIn('error', shown)
        sheet = shown['untrusted_spreadsheet']['sheets'][0]
        self.assertIn('465', str(sheet['column_sums']))
        self.assertEqual(sheet['matched_count'], 30)
        self.assertGreater(sheet['returned_count'], 0)
        self.assertEqual(sheet['next_row_offset'], len(sheet['rows']))
        self.assertTrue(shown['truncated'])
        self.assertEqual(len(res['untrusted_spreadsheet']['sheets'][0]['rows']), 30)
        res, _ = h.execute('query_spreadsheets', dict(email_ids=[eid], queries=['销售部']))
        shown = json.loads(evidence.safe_result(res, 3500))
        self.assertEqual(shown['results'][0]['email_id'], eid)
        self.assertIn('465', str(shown['untrusted_results'][0]['sheets'][0]['column_sums']))

    def test_wide_row_preserves_cursor_and_amount(self):
        cells = {f'列{i}': '说明' * 200 for i in range(30)}
        cells['金额'] = '321'
        sheet = dict(row_offset=10, rows=[dict(row_number=i, cells=cells) for i in range(12, 22)],
                     returned_count=10, next_row_offset=None, matched_count=20, column_sums={'金额': '6420'})
        data = dict(untrusted_spreadsheet=dict(sheets=[sheet]))
        shown = json.loads(evidence.safe_result(data, 7000))['untrusted_spreadsheet']['sheets'][0]
        self.assertEqual(shown['rows'][0]['cells']['金额'], '321')
        self.assertEqual(shown['next_row_offset'], 11)
        self.assertEqual(shown['column_sums'], {'金额': '6420'})
        self.assertEqual(len(cells['列1']), 400)

    def test_document_and_diff_budget(self):
        pages = [dict(page=i, excerpts=['文字' * 300]) for i in range(6, 16)]
        doc = dict(format='pdf', page_offset=5, matched_page_count=15,
                   next_page_offset=None, pages=pages, returned_page_count=10)
        shown = json.loads(evidence.safe_result(dict(untrusted_document=doc), 2000))
        reduced = shown['untrusted_document']
        self.assertTrue(shown['truncated'])
        self.assertGreater(reduced['returned_page_count'], 0)
        self.assertEqual(reduced['next_page_offset'], 5 + len(reduced['pages']))
        diff = dict(sheet_diffs=[dict(summary=dict(changed=10), changed_rows=pages)])
        shown = json.loads(evidence.safe_result(dict(untrusted_diff=diff), 2000))
        self.assertEqual(shown['untrusted_diff']['sheet_diffs'][0]['summary']['changed'], 10)
        self.assertTrue(shown['truncated'])


if __name__ == '__main__':
    unittest.main()
