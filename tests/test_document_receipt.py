"""Read-only answers about a saved XLSX use the same verified, scoped copy."""
import asyncio
import json
import unittest
from unittest.mock import patch

import test_document_revisions as revisions
from app import db, document_tasks, native_documents
from app.web.routes import assistant


class DocumentReceipt(unittest.TestCase):
    fixture = revisions.DocumentRevisions
    first, second, original = fixture.first, fixture.second, fixture.original
    request, generate, read = fixture.request, fixture.generate, staticmethod(fixture.read)
    question = '我只想知道现在这单一共多少钱？先别生成。'

    def setUp(self):
        self.fixture.setUp(self)
        self.fixture.freeze_wednesday(self)
        self.generate('数量改成8')
        self.latest = self.generate('日期是下周一')
        self.assertEqual(self.read(self.latest)[1], [1, 20270104, '研发', '王乙', '李丁', 8, 20, 160])

    def test_qa_sees_verified_cells_only_on_the_matching_source(self):
        db.add_assistant_message(self.cid, 'user', '上一版金额呢')
        db.add_assistant_message(self.cid, 'assistant', '上一版金额9999元', sources=[dict(id=self.mail)])
        for streaming in (True, False):
            with self.subTest(streaming=streaming), patch.object(
                    native_documents.client, 'chat_completion_stream', return_value=['已有副本金额为 160 元。']) as llm:
                request = self.request(self.question)
                if streaming:
                    response = assistant.api_assistant_ask_stream(request)

                    async def collect():
                        return [json.loads(line) async for line in response.body_iterator]

                    events = asyncio.run(collect())
                    self.assertFalse(any(e['type'] in ('artifact', 'action', 'error') for e in events))
                else:
                    self.assertFalse(assistant.api_assistant_ask(request).get('artifacts'))
                llm.assert_called_once()
                prompt = llm.call_args.args[0][-1]['content']
                receipts = [p['text'] for p in prompt if '最新副本回执' in p.get('text', '')]
                self.assertEqual(len(receipts), 1)
                self.assertIn('附件1', receipts[0])
                fields = json.loads(receipts[0].split('\n', 1)[1])
                self.assertEqual({r[1]: r[2:] for r in fields}, {
                    'B3': ['用餐日期', '2027-01-04'], 'F3': ['数量', '8'], 'G3': ['单价', '20'], 'H3': ['金额', '160']})
                self.assertEqual(document_tasks.previous(request)[0]['id'], self.latest)

    def test_changed_source_scope_or_saved_bytes_excludes_receipt(self):
        request = self.request(self.question)
        source = document_tasks.previous(request)[0]['task']['source']
        for updates, item in [({}, dict(source, digest='changed')), ({}, dict(source, excluded=True)),
                              ({}, dict(source, unavailable=True)), (dict(include_mail_attachments=False), source),
                              (dict(mail_context=dict(email_id=self.mail, excluded=[1])), source),
                              (dict(email_ids=[self.other], mail_context=dict(email_id=self.other)), source)]:
            native_documents.attach_receipt(self.request(self.question, **updates), [item])
            self.assertNotIn('_verified_receipt', item)
        with patch.object(native_documents.script_runner, 'load_output', return_value=('', '', b'changed')):
            native_documents.attach_receipt(request, [source])
            self.assertNotIn('_verified_receipt', source)


if __name__ == '__main__':
    unittest.main()
