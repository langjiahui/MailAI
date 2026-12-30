"""Offline end-to-end checks for date ranges and multi-line spreadsheet edits."""
import io
import json
import sys
import tempfile
import unittest
from datetime import datetime
from email.message import EmailMessage
from pathlib import Path
from unittest.mock import patch

from openpyxl import Workbook, load_workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import db, document_tasks, native_documents
from app.account_context import use
from app.web.routes import agent_skills, assistant
from app.web.schemas import AssistantRequest


class FormScenarios(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(use(dict(ACCOUNT_ID='test', DB_PATH=str(self.root / 'mail.db'), IMAP_USER='me@example.test',
                                   LLM_API_KEY='')))
        db.init_db()
        clock = self.enterContext(patch.object(document_tasks, 'datetime', wraps=datetime))
        clock.now.return_value = datetime(2026, 12, 30, 12)
        self.enterContext(patch.object(native_documents.client, 'available', return_value=True))
        self.enterContext(patch.object(native_documents.client, 'chat_completion_stream',
                                       side_effect=AssertionError('unexpected chat')))

    def template(self, name, headers, *rows):
        book = Workbook()
        sheet = book.active
        sheet.merge_cells('A1:E1')
        sheet['A1'] = name
        sheet.append(['序号', *headers])
        for index, row in enumerate(rows, 1):
            sheet.append([index, *row])
        buf = io.BytesIO()
        book.save(buf)
        data = buf.getvalue()
        msg = EmailMessage()
        msg.set_content('请填写申请表。')
        msg.add_attachment(data, maintype='application', subtype='octet-stream', filename=name)
        path = self.root / 'form.eml'
        path.write_bytes(msg.as_bytes())
        self.mail = db.upsert_email(dict(uid=1, subject=name, body_text='请填写申请表。', raw_path=str(path),
                                         attachments=[dict(name=name, size=len(data))]))
        self.cid = None

    def ask(self, question, *, changes=None, clarify=None):
        request = AssistantRequest(question=question, conversation_id=self.cid, email_ids=[self.mail],
                                   mail_context=dict(email_id=self.mail, pinned=True))
        with patch.object(native_documents.documents, '_answer', return_value=json.dumps({'changes': changes or {}})):
            result = assistant.api_assistant_ask(request)
        self.cid = result['conversation_id']
        if clarify:
            self.assertFalse(result.get('artifacts'))
            self.assertIn(clarify, result['answer'])
            return
        files = [f for art in result['artifacts'] for f in art['files']]
        self.assertEqual(len(files), 1, result['answer'])
        data = agent_skills.download_script_output(files[0]['id']).body
        return list(load_workbook(io.BytesIO(data)).active.values)[2:]

    def semantic(self, question, edits, *, kind='edit', clarify=None):
        plan = dict(intent=kind, evidence=question, edits=edits)
        response = dict(choices=[dict(message=dict(content=json.dumps(plan)), finish_reason='stop')])
        with patch.object(native_documents.client, 'chat_completion', return_value=response) as model:
            rows = self.ask(question, clarify=clarify)
            model.assert_called_once()
        return rows

    def test_unspecified_format_uses_scoped_registration_copy(self):
        document_tasks.datetime.now.return_value = datetime.now()
        self.template('报名表.xlsx', ['姓名', '部门', '工号', '课程名称'], ['XXX'] * 4)
        self.assertEqual(self.ask('填写报名表.xlsx，姓名是陆青，部门是研发部，工号是0007，课程名称是安全培训'),
                         [(1, '陆青', '研发部', '0007', '安全培训')])
        note = '我同事叫孙晓，先记一下，别出文件。'
        db.add_assistant_message(self.cid, 'user', note)
        db.add_assistant_message(self.cid, 'assistant', '已记下。', sources=[dict(id=self.mail)])
        question = '报名人就换刚才说的那位同事，工号那格先空出来，给我一份。'
        plan = dict(intent='edit', evidence=question, edits=[
            dict(field='姓名', op='set', value='孙晓', quote='刚才说的那位同事', source=2),
            dict(field='工号', op='clear', value='', quote='工号那格先空出来')])
        response = dict(choices=[dict(message=dict(content=json.dumps(plan)), finish_reason='stop')])
        with patch.object(native_documents.client, 'chat_completion', return_value=response) as model:
            self.assertEqual(self.ask(question), [(1, '孙晓', '研发部', None, '安全培训')])
            model.assert_called_once()
            context = json.loads(model.call_args.args[0][-1]['content'])
            self.assertTrue(context['has_copy'])
            self.assertEqual(context['history'][1], note)

    def test_spoken_money_is_checked_as_a_whole(self):
        self.template('报销单.xlsx', ['工号', '报销金额', '报销事由', '经办人签字'], ['XXX'] * 3 + [None])
        self.ask('请填写报销单.xlsx，工号是0018，报销金额是128.5元')
        text = '实际是108块7毛，就动钱那格。'
        for value in ('108', '7', '108.8', '108.7'):
            edits = [dict(field='报销金额', op='set', value=value, quote='108块7毛')]
            if value != '108.7':
                self.semantic(text, edits, clarify='上一版没有改动')
            else:
                self.assertEqual(self.semantic(text, edits), [(1, '0018', 108.7, None, None)])

    def test_minutes_move_only_the_requested_time(self):
        self.template('预约表.xlsx', ['会议日期', '开始时间', '结束时间', '人数'], [20261209, 'XXX', 'XXX', 1])
        rows = self.semantic('按附件做张预约表，下周五，09:30 到 11:00，8人。', [
            dict(field='会议日期', op='day', value='下周五', quote='下周五'),
            dict(field='开始时间', op='set', value='09:30', quote='09:30'),
            dict(field='结束时间', op='set', value='11:00', quote='11:00'),
            dict(field='人数', op='set', value=8, quote='8人'),
        ], kind='fill')
        self.assertEqual(rows, [(1, 20270108, '09:30', '11:00', 8)])
        text = '开场往后挪半小时，散会时间别动。'
        edit = dict(field='开始时间', op='shift_minutes', value=30, quote='开场往后挪半小时')
        self.semantic(text, [dict(edit, value=60)], clarify='上一版没有改动')
        self.assertEqual(self.semantic(text, [edit]), [(1, 20270108, '10:00', '11:00', 8)])
        self.semantic('往前挪11小时', [dict(edit, quote='往前挪11小时', value=-660)], clarify='上一版没有改动')

    def test_leave_range_updates_both_named_dates_only(self):
        self.template('请假表.xlsx', ['开始日期', '结束日期', '请假天数', '申请人'], [20261209, 20261211, 'XXX', 'XXX'])
        self.assertEqual(self.ask('请填写请假表.xlsx，申请人是李丁，请假天数是3'), [(1, None, None, 3, '李丁')])
        self.ask('日期改为明天', clarify='日期')
        question = '日期帮我换一下。'
        ambiguous = dict(intent='clarify', field='开始日期', evidence=question)
        response = dict(choices=[dict(message=dict(content=json.dumps(ambiguous)), finish_reason='stop')])
        with patch.object(native_documents.client, 'chat_completion', return_value=response):
            self.ask(question, clarify='请指定要修改的日期字段')
        expected = [(1, 20270106, 20270108, 3, '李丁')]
        with patch.object(native_documents.client, 'available', return_value=False):
            self.assertEqual(self.ask('开始日期改为下周三，结束日期改为下周五'), expected)
            self.assertEqual(self.ask('按照邮件模板来'), expected)
            self.assertEqual(self.ask('结束日期改为下周四，请假天数改为2'), [(1, 20270106, 20270107, 2, '李丁')])

    def test_first_turn_weekday_exports_copy_with_unknowns_blank(self):
        self.template('订餐申请表-模板.xlsx', ['用餐日期', '二级部门', '申请人', '份数'], [20261209, 'MES', 'XXX', 'XXX'])
        with patch.object(native_documents.client, 'available', return_value=False):
            self.assertEqual(self.ask('生成一份下周 1 的'), [(1, 20270104, None, None, None)])

    def test_expense_amount_preserves_date_and_identifier(self):
        self.template('报销单.xlsx', ['报销日期', '报销人', '工号', '报销金额'], [20261209, 'XXX', 'XXX', 'XXX'])
        row = (1, 20270104, '陈甲', '0018', 128.5)
        self.assertEqual(self.ask('填写报销单.xlsx，报销日期是下周 1，报销人是陈甲，工号是0018，金额是128.5元'), [row])
        with patch.object(native_documents.client, 'available', return_value=False):
            self.assertEqual(self.ask('金额改为108.7元'), [(*row[:-1], 108.7)])
            self.assertEqual(self.ask('报销金额留空'), [(*row[:-1], None)])

    def test_clearing_headcount_keeps_a_separately_entered_expense(self):
        self.template('差旅报销单.xlsx', ['出差人数', '报销金额', '部门', '申请人'], ['XXX'] * 4)
        self.assertEqual(self.ask('填写差旅报销单.xlsx，出差人数是3，报销金额是800元'), [(1, 3, 800, None, None)])
        self.assertEqual(self.ask('出差人数清空'), [(1, None, 800, None, None)])

    def purchase(self):
        self.template('采购表.xlsx', ['名称', '数量', '单价', '小计'], ['XXX'] * 4, ['XXX'] * 4)
        items = self.ask('请填写采购表.xlsx，纸张3包每包25元，笔记本5本每本10元',
                         changes={'F1': '纸张', 'F2': 3, 'F3': 25, 'F5': '笔记本', 'F6': 5, 'F7': 10})
        self.assertEqual(items, [(1, '纸张', 3, 25, 75), (2, '笔记本', 5, 10, 50)])
        return items

    def test_purchase_quantity_requires_row_and_recomputes_its_subtotal(self):
        items = self.purchase()
        self.ask('数量改成8', clarify='行')
        self.assertEqual(self.ask('第4行数量改成8'), [items[0], (2, '笔记本', 8, 10, 80)])

    def test_invalid_row_never_falls_back_to_only_populated_row(self):
        self.template('采购表.xlsx', ['名称', '数量', '单价', '小计'], ['XXX'] * 4, ['XXX'] * 4)
        items = self.ask('请填写采购表.xlsx，纸张 3包每包25元', changes={'F1': '纸张', 'F2': 3, 'F3': 25})
        self.ask('第8行数量改为7', clarify='行')
        self.assertEqual(self.ask('按照邮件模板来'), items)

    def test_purchase_updates_both_rows_in_one_turn(self):
        self.purchase()
        with patch.object(native_documents.client, 'available', return_value=False):
            self.assertEqual(self.ask('第3行数量改为4，第4行数量改为8'),
                             [(1, '纸张', 4, 25, 100), (2, '笔记本', 8, 10, 80)])
            self.assertEqual(self.ask('第3行数量留空'),
                             [(1, '纸张', None, 25, None), (2, '笔记本', 8, 10, 80)])

    def test_multiple_records_bound_by_evidence_then_by_saved_name(self):
        self.template('采购表.xlsx', ['名称', '数量', '单价', '小计'], ['XXX'] * 4, ['XXX'] * 4)
        edits = []
        for name, count, unit, price in [('笔记本', '5', '本', '10'), ('纸张', '3', '包', '25')]:
            record = f'{name}{count}{unit}每{unit}{price}元'
            for field, value in [('名称', name), ('数量', count), ('单价', price)]:
                edits.append(dict(field=field, op='set', value=value, quote=value, record=record))
        rows = self.semantic('把采购表填好，纸张3包每包25元，笔记本5本每本10元。', edits, kind='fill')
        self.assertEqual(rows, [(1, '纸张', 3, 25, 75), (2, '笔记本', 5, 10, 50)])
        self.semantic('数量再加一个。', [dict(field='数量', op='add', value=1, quote='数量再加一个')], clarify='行')
        rows = self.semantic('笔记本每本8元，纸张只要两包，帮我更新。', [
            dict(field='单价', op='set', value='8', quote='每本8元', record='笔记本每本8元'),
            dict(field='数量', op='set', value=2, quote='纸张只要两包')])
        self.assertEqual(rows, [(1, '纸张', 2, 25, 50), (2, '笔记本', 5, 8, 40)])

    def test_no_generation_acknowledgment_is_not_a_false_receipt(self):
        text = '已记下同事姓名，暂不生成文件。'
        self.assertEqual(document_tasks.safe_chat(text), text)
        self.assertEqual(''.join(v for _, v in document_tasks.guard_stream(('delta', c) for c in text)), text)
        self.assertNotEqual(document_tasks.safe_chat(text + '已生成文件。'), text + '已生成文件。')


if __name__ == '__main__':
    unittest.main()
