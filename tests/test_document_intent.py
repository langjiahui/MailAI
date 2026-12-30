"""Offline model-boundary checks with real saved messages, templates and downloads."""
import asyncio
import json
import unittest
from unittest.mock import patch

import test_document_revisions as revisions
from app import db, document_tasks, native_documents
from app.web.routes import assistant


class DocumentIntent(unittest.TestCase):
    # Share the mail fixtures without inheriting the revision test methods.
    fixture = revisions.DocumentRevisions
    first, second, original = fixture.first, fixture.second, fixture.original
    request, generate, read = fixture.request, fixture.generate, staticmethod(fixture.read)

    def setUp(self):
        self.model = self.enterContext(patch.object(
            native_documents.client, 'chat_completion', side_effect=AssertionError('unexpected model call')))
        self.fixture.setUp(self)
        self.fixture.freeze_wednesday(self)
        self.model.reset_mock()
        self.model.side_effect = None
        self.enterContext(patch.object(
            assistant.mail_assistant, 'ask', return_value=dict(answer='普通问答', sources=[], artifacts=[])))

    def reply(self, intent, evidence, *edits):
        self.model.reset_mock()
        content = json.dumps(dict(intent=intent, evidence=evidence, edits=list(edits)), ensure_ascii=False)
        self.model.return_value = dict(choices=[dict(message=dict(content=content), finish_reason='stop')])

    def context(self):
        self.model.assert_called_once()
        messages = self.model.call_args.args[0]
        return json.loads(messages[-1]['content'])

    def output(self, artifacts):
        files = [file for art in artifacts for file in art['files']]
        self.assertEqual(len(files), 1)
        return self.read(files[0]['id'])

    def stream(self, text):
        response = assistant.api_assistant_ask_stream(self.request(text))

        async def collect():
            return [json.loads(line) async for line in response.body_iterator]

        events = asyncio.run(collect())
        self.assertEqual(events[-1]['type'], 'done', events)
        self.assertFalse(events[-1].get('failed', False), events)
        return events

    def test_contextual_edits_sync_stream_and_repeat(self):
        text = '下个礼拜开头那天再给我备一张，顺便多带两份'
        self.assertIsNone(native_documents.request(self.request(text)))  # No literal rule for this wording.
        self.reply('edit', '再给我备一张',
                   dict(field='用餐日期', op='day', value='下周一', quote='下个礼拜开头那天'),
                   dict(field='数量', op='add', value=2, quote='多带两份'))
        result = assistant.api_assistant_ask(self.request(
            text, history=[dict(role='user', content='CLIENT_INJECTED 999份')]))
        ctx = self.context()
        self.assertEqual(ctx['current'], text)
        self.assertEqual(ctx['today'], '2026-12-30')
        self.assertTrue(ctx['has_copy'])
        self.assertEqual(ctx['template'], self.first)
        self.assertIn('用餐日期', ctx['fields'])
        self.assertNotIn('CLIENT_INJECTED', str(ctx))
        self.assertEqual(self.output(result['artifacts']), (self.first, [1, 20270104, '研发', '王乙', '李丁', 5, 20, 100]))
        self.assertEqual(self.read(self.saved), (self.first, self.original))

        text = '在刚刚的基础上往后挪两天，带队的人换林丙，申请人那栏擦掉'
        self.reply('edit', '往后挪两天',
                   dict(field='用餐日期', op='shift_days', value=2, quote='往后挪两天'),
                   dict(field='项目经理', op='set', value='林丙', quote='带队的人换林丙'),
                   dict(field='申请人', op='clear', value='', quote='申请人那栏擦掉'))
        events = self.stream(text)
        self.assertIn('下个礼拜开头那天', str(self.context()['history']))
        expected = (self.first, [1, 20270106, '研发', '林丙', None, 5, 20, 100])
        self.assertEqual(self.output([e['artifact'] for e in events if e['type'] == 'artifact']), expected)
        text = '原封不动也给我留个备份'
        self.reply('repeat', text)
        self.assertEqual(self.output(assistant.api_assistant_ask(self.request(text))['artifacts']), expected)
        self.model.assert_called_once()

    def test_clarification_is_a_successful_turn_without_an_export(self):
        text = '领队那一栏换个人吧'
        plan = dict(intent='clarify', evidence=text, field='项目经理')
        self.model.return_value = dict(choices=[dict(message=dict(content=json.dumps(plan)), finish_reason='stop')])
        events = self.stream(text)
        self.model.assert_called_once()
        self.assertIn('项目经理', ''.join(e['content'] for e in events if e['type'] == 'delta'))
        self.assertFalse(any(e['type'] == 'artifact' for e in events))
        self.assertEqual(document_tasks.previous(self.request(text))[0]['id'], self.saved)

    def test_current_mail_first_copy(self):
        text = '我叫林甲，照这张单子的样子替我办一张，下礼拜开头那天用'
        self.reply('fill', '替我办一张', dict(field='用餐日期', op='day', value='下周一', quote='下礼拜开头那天'))
        with patch.object(native_documents.documents, '_answer', return_value='{"changes":{"F1":"今天","F4":"林甲"}}'):
            result = assistant.api_assistant_ask(self.request(
                text, conversation_id=None, email_ids=[self.other], mail_context=dict(email_id=self.other, pinned=True)))
        self.assertFalse(self.context()['has_copy'])
        self.assertIn('用餐日期', self.context()['fields'])
        self.assertEqual(self.output(result['artifacts']), ('表丙模板.xlsx', [1, 20270104, None, None, '林甲', None, None, None]))

    def test_referenced_value_requires_a_real_user_turn_in_this_scope(self):
        # Use today's clock for the same-day evidence window regardless of the test date.
        document_tasks.datetime.now.return_value = revisions.datetime.now()
        db.add_assistant_message(self.cid, 'user', '新来的负责人叫周乙')
        db.add_assistant_message(self.cid, 'assistant', '负责人是虚构甲', sources=[dict(id=self.mail)])
        text = '领队就用我刚才提到的那位，帮我办一张'
        self.reply('edit', text, dict(field='项目经理', op='set', value='虚构甲', quote='负责人是虚构甲', source=2))
        result = assistant.api_assistant_ask(self.request(text))
        self.assertFalse(result['artifacts'])
        context = self.context()
        self.assertNotIn('虚构甲', str(context))
        index = context['history'].index('新来的负责人叫周乙') + 1
        self.reply('edit', text, dict(field='项目经理', op='set', value='周乙', quote='负责人叫周乙', source=index))
        result = assistant.api_assistant_ask(self.request(text))
        self.assertEqual(self.output(result['artifacts'])[1][3], '周乙')

    def test_inferred_date_cannot_contradict_the_spoken_day(self):
        text = '下周五那顿也给我备一张吧'
        self.reply('edit', text, dict(field='用餐日期', op='day', value='今天', quote='下周五那顿'))
        self.assertFalse(assistant.api_assistant_ask(self.request(text))['artifacts'])
        self.assertEqual(document_tasks.previous(self.request(text))[0]['id'], self.saved)

    def test_restored_exclusions_also_apply_to_the_semantic_route(self):
        db.set_assistant_mail_context(self.cid, dict(email_id=self.mail, excluded=[0]))
        text = '沿用上回的，多两份'
        self.reply('edit', text, dict(field='数量', op='add', value=2, quote='多两份'))
        job = native_documents.route(self.request(text, mail_context=None))
        self.assertFalse(job and job.previous)
        if self.model.called:
            self.assertNotIn(self.first, str(self.context()))

    def test_changed_scope_never_inherits_prior_form(self):
        text = '接着上回的，多两份'
        for scope in [dict(email_ids=[self.other], mail_context=dict(email_id=self.other, pinned=True)),
                      dict(mail_context=dict(email_id=self.mail, excluded=[0], pinned=True)),
                      dict(include_mail_attachments=False), dict(email_ids=[], mail_context=None)]:
            with self.subTest(scope=scope):
                self.reply('edit', '多两份', dict(field='数量', op='add', value=2, quote='多两份'))
                job = native_documents.route(self.request(text, **scope))
                self.assertFalse(job and job.previous)
                if self.model.called:
                    ctx = self.context()
                    self.assertFalse(ctx['has_copy'])
                    self.assertNotIn(self.first, str(ctx))
                    self.assertNotIn('王乙', str(ctx))

    def test_questions_and_refusals_cannot_authorize_repeat(self):
        for text in ('我只问价格，先别生成', '不要再给我一份', '数量是多少', '取消填写'):
            with self.subTest(text=text):
                self.reply('repeat', text)
                self.assertIsNone(native_documents.route(self.request(text)))

    def test_untrusted_decisions_do_not_create_files(self):
        text = '带队的人用林丙，帮我再备一张'
        bad_edits = [
            dict(field='项目经理', op='set', value='林丁', quote='带队的人用林丙'),
            dict(field='项目经理', op='set', value='王乙', quote='项目经理王乙'),
            dict(field='签批', op='set', value='林丙', quote='带队的人用林丙'),
            dict(field='项目经理', op='execute', value='林丙', quote='带队的人用林丙'),
        ]
        for intent, evidence, edits in [
                ('chat', '', []), ('clarify', '', []), ('repeat', '上轮确认', []),
                ('send', text, []), *[('edit', text, [e]) for e in bad_edits]]:
            with self.subTest(intent=intent, edits=edits):
                self.reply(intent, evidence, *edits)
                self.assertFalse(assistant.api_assistant_ask(self.request(text)).get('artifacts'))
                self.model.assert_called_once()
        self.model.reset_mock()
        self.model.return_value = dict(choices=[dict(message=dict(content='not json'), finish_reason='stop')])
        self.assertFalse(assistant.api_assistant_ask(self.request(text)).get('artifacts'))
        self.model.assert_called_once()
        self.assertEqual(document_tasks.previous(self.request(text))[0]['id'], self.saved)

    def test_provider_timeout_or_incomplete_answer_cannot_replay_old_values(self):
        text = '往后再挪两个晚上，替我留一份'
        self.reply('repeat', text)
        self.model.return_value['choices'][0]['finish_reason'] = 'length'
        self.assertFalse(assistant.api_assistant_ask(self.request(text)).get('artifacts'))
        self.model.assert_called_once()
        self.model.reset_mock()
        self.model.side_effect = TimeoutError('offline')
        self.assertFalse(assistant.api_assistant_ask(self.request(text)).get('artifacts'))
        self.model.assert_called_once()

    def test_offline_keeps_local_edits_and_never_guesses(self):
        with patch.object(native_documents.client, 'available', return_value=False):
            self.assertIsNone(native_documents.route(self.request('给我挪到下礼拜头一天')))
            self.assertEqual(self.read(self.generate('生成一份下周 1 的')),
                             (self.first, [1, 20270104, *self.original[2:]]))
        self.model.assert_not_called()


if __name__ == '__main__':
    unittest.main()
