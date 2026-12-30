"""Offline regression tests for choosing and revising a saved form copy."""
import io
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


def make_mail(root, uid, *names):
    message = EmailMessage()
    message.set_content('请填写申请表。')
    items = []
    for name in names:
        book = Workbook()
        sheet = book.active
        sheet.merge_cells('A1:H1')
        sheet['A1'] = name  # Identify the actual template even if the output was renamed.
        sheet.append(['序号', '用餐日期', '二级部门', '项目经理', '申请人', '数量', '单价', '金额'])
        sheet.append([1, 20261209, 'XXX', 'XXX', 'XXX', 6, 30, 180])
        buf = io.BytesIO()
        book.save(buf)
        data = buf.getvalue()
        message.add_attachment(data, maintype='application', subtype='octet-stream', filename=name)
        items.append(dict(name=name, size=len(data)))
    path = root / f'{uid}.eml'
    path.write_bytes(message.as_bytes())
    return db.upsert_email(dict(uid=uid, subject='采购申请', body_text='请填写申请表。',
                                raw_path=str(path), attachments=items))


class DocumentRevisions(unittest.TestCase):
    first = '表甲模板.xlsx'
    second = '表乙模板.xlsx'
    original = [1, None, '研发', '王乙', '李丁', 3, 20, 60]

    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(use(dict(ACCOUNT_ID='test', DB_PATH=str(root / 'mail.db'), IMAP_USER='me@example.test',
                                   LLM_API_KEY='')))
        db.init_db()
        self.enterContext(patch.object(native_documents.client, 'available', return_value=True))
        self.enterContext(patch.object(native_documents.client, 'chat_completion_stream',
                                       side_effect=AssertionError('unexpected chat')))
        self.enterContext(patch.object(native_documents.documents, '_answer', return_value='{"changes":{}}'))
        self.mail = make_mail(root, 1, self.first, self.second)
        self.other = make_mail(root, 2, '表丙模板.xlsx')
        self.cid = None
        # Save model-mapped names that cannot be recovered from simple field assignments.
        with patch.object(native_documents.documents, '_answer', return_value='{"changes":{"F3":"王乙","F4":"李丁"}}'):
            self.saved = self.generate('帮我填写表甲模板.xlsx，二级部门是研发，项目经理王乙，我叫李丁，数量是3，单价是20，其他留空')
        self.assertEqual(self.read(self.saved), (self.first, self.original))

    def request(self, question, **changes):
        params = dict(question=question, conversation_id=self.cid, email_ids=[self.mail],
                      mail_context=dict(email_id=self.mail, pinned=True))
        return AssistantRequest(**{**params, **changes})

    def generate(self, question, **changes):
        payload = self.request(question, **changes)
        self.assertIsNotNone(native_documents.request(payload), question)
        result = assistant.api_assistant_ask(payload)
        self.cid = result['conversation_id']
        files = [f for art in result['artifacts'] for f in art['files']]
        self.assertEqual(len(files), 1, result['answer'])
        return files[0]['id']

    @staticmethod
    def read(file_id):
        data = agent_skills.download_script_output(file_id).body
        page = load_workbook(io.BytesIO(data)).active
        return page['A1'].value, [cell.value for cell in page[3]]

    def assert_no_replay(self, question, **changes):
        job = native_documents.request(self.request(question, **changes))
        self.assertFalse(job and job.previous, question)

    def freeze_wednesday(self):
        clock = self.enterContext(patch.object(document_tasks, 'datetime', wraps=datetime))
        clock.now.return_value = datetime(2026, 12, 30, 12)

    def test_next_wednesday_revises_only_date_across_new_year(self):
        self.freeze_wednesday()
        today = self.generate('日期是今天')
        old_row = [1, 20261230, *self.original[2:]]
        self.assertEqual(self.read(today), (self.first, old_row))
        with patch.object(native_documents.documents, '_answer', side_effect=AssertionError('unexpected model')):
            updated = self.generate('填下下周三的')
        self.assertNotEqual(updated, today)
        self.assertEqual(self.read(updated), (self.first, [1, 20270106, *self.original[2:]]))
        self.assertEqual(self.read(today), (self.first, old_row))
        latest = document_tasks.previous(self.request('继续按模板填'))[0]
        self.assertEqual(latest['id'], updated)
        self.assertEqual(latest['task']['parent'], today)

    def test_relative_date_corrections_use_local_today(self):
        self.freeze_wednesday()
        # Each follow-up refers to the current calendar, not the last value written.
        for question, date in [('填下周三', 20270106), ('改成明天', 20261231),
                               ('填下周三的', 20270106), ('填一下下下周三的', 20270113),
                               ('日期改为下周三', 20270106)]:
            with self.subTest(question=question):
                updated = self.generate(question)
                self.assertEqual(self.read(updated), (self.first, [1, date, *self.original[2:]]))

    def test_numeric_weekdays_export_immediately_and_survive_retry(self):
        self.freeze_wednesday()
        self.generate('日期是今天')
        with patch.object(native_documents.client, 'available', return_value=False):
            for question, day in [('生成一份下周 1 的', 20270104), ('对，按照模板生成', 20270104),
                                  ('再来一份下周５的', 20270108), ('做个下星期7的', 20270110),
                                  ('用餐日期：下礼拜 2', 20270105), ('生成一份下周 1 的 Excel', 20270104)]:
                with self.subTest(question=question):
                    self.assertEqual(self.read(self.generate(question)), (self.first, [1, day, *self.original[2:]]))

    def test_repeat_recovers_same_mail_date_request_after_text_only_reply(self):
        self.freeze_wednesday()
        self.generate('日期是今天')
        db.add_assistant_message(self.cid, 'user', '生成一份下周 1 的')
        with db.conn() as con:
            con.execute("UPDATE assistant_messages SET created_at=? WHERE id=("
                        "SELECT max(id) FROM assistant_messages WHERE conversation_id=? AND role='user')",
                        ('2026-12-30T12:00:00', self.cid))
        db.add_assistant_message(self.cid, 'assistant', '需要确认 2027-02-08', sources=[dict(id=self.mail)])
        document_tasks.datetime.now.return_value = datetime(2027, 1, 6, 9)
        self.assertEqual(self.read(self.generate('对，按照模板生成')), (self.first, [1, 20270104, *self.original[2:]]))

    def stale_copy(self):
        self.freeze_wednesday()
        stale = self.generate('日期是今天')
        # Recreate a legacy turn that exported today's value despite the user's request.
        with db.conn() as con:
            con.execute("UPDATE assistant_messages SET content=?, created_at=? WHERE id=("
                        "SELECT max(id) FROM assistant_messages WHERE conversation_id=? AND role='user')",
                        ('填下下周三的', '2026-12-30T12:00:00', self.cid))
            con.execute("UPDATE assistant_messages SET harness_meta=json_remove(harness_meta, '$.document_task.requested_date') "
                        "WHERE id=(SELECT max(id) FROM assistant_messages WHERE conversation_id=? AND role='assistant')",
                        (self.cid,))
        return stale

    def test_confirm_date_correction_after_screenshot_then_export_again(self):
        stale = self.stale_copy()
        pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
        result = assistant.api_assistant_ask(self.request('这个用餐日期不对吧', images=[dict(data_url=pixel)]))
        self.assertFalse(result.get('artifacts'))
        for date in ('20261230', '20270106'):
            self.assertIn(date, result['answer'].replace('-', ''))
        expected = (self.first, [1, 20270106, *self.original[2:]])
        self.assertEqual(self.read(self.generate('确认')), expected)
        self.assertEqual(self.read(self.generate('按照邮件模板来')), expected)
        self.assertEqual(self.read(stale), (self.first, [1, 20261230, *self.original[2:]]))

    def test_legacy_retry_uses_original_calendar_and_only_the_same_file(self):
        self.stale_copy()
        document_tasks.datetime.now.return_value = datetime(2027, 1, 5, 9)
        corrected = self.generate('那你重新生成一下')
        self.assertEqual(self.read(corrected), (self.first, [1, 20270106, *self.original[2:]]))
        result = assistant.api_assistant_ask(self.request('这个用餐日期不对吧'))
        self.assertIn('2027-01-06', result['answer'])
        self.assertNotIn('回复', result['answer'])
        self.assertIsNone(native_documents.request(self.request('确认')))

    def test_date_confirmation_expires_after_switch_or_intervening_turn(self):
        self.stale_copy()
        assistant.api_assistant_ask(self.request('这个用餐日期不对吧'))
        self.assertIsNotNone(native_documents.request(self.request('确认')))
        self.assert_no_replay('确认', email_ids=[self.other], mail_context=dict(email_id=self.other))
        self.assert_no_replay('确认', mail_context=dict(email_id=self.mail, excluded=[0]))
        self.assertIsNone(native_documents.request(self.request('先别确认')))
        db.add_assistant_message(self.cid, 'user', '先等等')
        db.add_assistant_message(self.cid, 'assistant', '好的。', sources=[dict(id=self.mail)])
        self.assertIsNone(native_documents.request(self.request('确认')))

    def test_confirmation_cannot_use_an_assistant_promise_as_authority(self):
        for answer in ('这是一封采购邮件。', '我会把用餐日期改为下周三 2027-01-06，请回复确认。'):
            with self.subTest(answer=answer):
                db.add_assistant_message(self.cid, 'user', '这封邮件的内容是什么？')
                db.add_assistant_message(self.cid, 'assistant', answer, sources=[dict(id=self.mail)])
                self.assertIsNone(native_documents.request(self.request('确认')))

    def test_relative_date_is_not_implicit_permission_to_edit_another_mail(self):
        for question in ('下周三', '下周三，怎么用餐日期还是今天？', '下周三是几号', '不要填下周三的'):
            with self.subTest(question=question):
                self.assertIsNone(native_documents.request(self.request(question)))
        self.assert_no_replay('填下下周三的', email_ids=[self.other], mail_context=dict(email_id=self.other))
        self.assert_no_replay('填下下周三的', email_ids=None, mail_context=None, open_email_id=self.other)

    def test_field_questions_are_read_only_even_without_punctuation(self):
        for question in ('项目经理是谁', '二级部门是哪个', '数量是多少'):
            with self.subTest(question=question):
                self.assertIsNone(native_documents.request(self.request(question)))

    def test_clear_one_field_keeps_other_fields_and_original_copy(self):
        updated = self.generate('项目经理空着')
        self.assertNotEqual(updated, self.saved)
        revised = self.generate('数量改成8')
        self.assertEqual(self.read(revised), (self.first, [1, None, '研发', None, '李丁', 8, 20, 160]))
        self.assertEqual(self.read(updated), (self.first, [1, None, '研发', None, '李丁', 3, 20, 60]))
        self.assertEqual(self.read(self.saved), (self.first, self.original))

    def test_continue_with_blank_policy(self):
        updated = self.generate('继续按模板填，其他留空')
        self.assertEqual(self.read(updated), (self.first, self.original))

    def test_download_only_preserves_the_verified_copy(self):
        with patch.object(native_documents.documents, '_answer', side_effect=AssertionError('unexpected model')):
            updated = self.generate('给我一个可下载的 Excel')
        self.assertEqual(self.read(updated), (self.first, self.original))

    def test_unfulfilled_template_request_then_format_only(self):
        self.cid = db.create_assistant_conversation('确认填写信息')
        for question in ('二级部门是研发，数量是3，单价是20', '直接按模版填，其他留空'):
            db.add_assistant_message(self.cid, 'user', question)
            db.add_assistant_message(self.cid, 'assistant', '只有文字。', sources=[dict(id=self.other)])
        with patch.object(native_documents.documents, '_answer', side_effect=AssertionError('unexpected model')):
            updated = self.generate('生成 Excel', email_ids=[self.other], mail_context=dict(email_id=self.other))
        self.assertEqual(self.read(updated), ('表丙模板.xlsx', [1, None, '研发', None, None, 3, 20, 60]))

    def test_excluded_or_unknown_template_never_falls_back_to_another(self):
        for name in (self.second, '缺少模板.xlsx'):
            result = assistant.api_assistant_ask(self.request(
                '请填写' + name + '，数量是9', mail_context=dict(email_id=self.mail, excluded=[1])))
            self.assertFalse(result['artifacts'])
            self.assertIn('模板', result['answer'])

    def test_repeat_with_blank_policy_after_long_conversation(self):
        for _ in range(13):
            db.add_assistant_message(self.cid, 'user', '表格有哪些要求？')
            db.add_assistant_message(self.cid, 'assistant', '请核对。', sources=[dict(id=self.mail)])
        updated = self.generate('直接按照模版填写，不确定的空着')
        self.assertEqual(self.read(updated), (self.first, self.original))

    def test_reset_overrides_edit_intent(self):
        self.assert_no_replay('重新开始，项目经理改为林丙')

    def test_named_template_overrides_the_saved_copy(self):
        updated = self.generate('帮我修改表乙模板.xlsx，数量改成8')
        self.assertEqual(self.read(updated), (self.second, [1, None, None, None, None, 8, None, None]))
        self.assertEqual(self.read(self.saved), (self.first, self.original))

    def test_explicit_selection_overrides_stale_pin(self):
        self.assert_no_replay('数量改为8', email_ids=[self.other])

    def test_unselected_after_switching_mail(self):
        db.add_assistant_message(self.cid, 'user', '这封邮件说了什么？')
        db.add_assistant_message(self.cid, 'assistant', '请填写附件。', sources=[dict(id=self.other)])
        db.set_assistant_mail_context(self.cid, dict(email_id=self.other))
        self.assert_no_replay('数量改为8', email_ids=None, mail_context=None)


if __name__ == '__main__':
    unittest.main()
