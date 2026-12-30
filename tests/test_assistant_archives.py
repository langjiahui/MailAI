"""Synthetic archive formats, member isolation, and model input boundaries."""
import base64
import hashlib
import io
import json
import sys
import tarfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import assistant_archives as archives, assistant_attachments as files
from app import assistant_documents, assistant_mail_context


def bundle(entries):
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', compression=zipfile.ZIP_DEFLATED) as z:
        for path, data in entries:
            z.writestr(path, data)
    return out.getvalue()


def material(name, raw):
    return archives.extract(name, raw, 23, 0, hashlib.sha256(raw).hexdigest(), True)


class ArchiveTests(unittest.TestCase):
    def test_read_formats_in_isolated_worker(self):
        # Stored RAR4 and RAR5 headers and an LZMA 7-Zip stream, each containing
        # one synthetic file named order.txt with the same UTF-8 text.
        samples = {
            'order.rar': 'UmFyIRoHAM+QcwAADQAAAAAAAADF0XQAgCkADAAAAAwAAAADb8+0XgAAAAAUMAkApIEAAG9yZGVyLnR4dOW8gOWNlei1hOaWmcQ9ewBABwA=',
            'order5.RAR': 'UmFyIRoHAQDFGjMyAwEAAKQ2QW8WAgIMBAwgb8+0XgAACW9yZGVyLnR4dOW8gOWNlei1hOaWmRmyOjUDBQAA',
            'order.7z': 'N3q8ryccAAO0dCPtFwAAAAAAAABGAAAAAAAAAHDJm78Acq8MDlRv+h0n389LuYQOaL//9JTAAAEEBgABCRcABwsBAAEjAwEBBV0AAIAADAwACAoBb8+0XgAABQERFQBvAHIAZABlAHIALgB0AHgAdAAAABUGAQAggLSBAAA=',
        }
        raw = {key: base64.b64decode(value) for key, value in samples.items()}
        data = '开单资料'.encode()
        raw['order.zip'] = bundle([('order.txt', data)])
        for name in ('order.tar', 'order.tar.gz', 'order.tgz'):
            buf = io.BytesIO()
            with tarfile.open(fileobj=buf, mode='w' if name.endswith('.tar') else 'w:gz') as tar:
                info = tarfile.TarInfo('order.txt')
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
            raw[name] = buf.getvalue()
        for name, data in raw.items():
            with self.subTest(name=name):
                result = material(name, data)
                self.assertFalse(result['unavailable'], result['note'])
                self.assertEqual(result['lookup_text'], '\n【order.txt】\n开单资料')
                self.assertEqual(result['_archive_issues'], [])

    def test_partial_content_and_no_nested_or_unsafe_paths(self):
        word = bundle([('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                        '<w:p><w:r><w:t>业务流程</w:t></w:r></w:p></w:document>')])
        link = zipfile.ZipInfo('link.txt')
        link.external_attr = 0o120777 << 16
        raw = bundle([('资料/开单.docx', word), ('../escape.txt', 'HIDDEN'), (link, 'HIDDEN'),
                      ('nested.zip', bundle([('private.txt', 'HIDDEN')])), ('broken.docx', b'bad'),
                      ('run.exe', 'HIDDEN'), ('费用.csv', '数量,金额\n3,170')])
        result = material('项目.zip', raw)
        self.assertTrue(result['truncated'])
        self.assertFalse(result['unavailable'])
        self.assertIn('业务流程', result['text'])
        self.assertIn('3,170', result['text'])
        self.assertNotIn('HIDDEN', str(result))
        errors = dict(result['_archive_issues'])
        self.assertEqual(errors['../escape.txt'], archives.UNSAFE)
        self.assertEqual(errors['link.txt'], archives.UNSAFE)
        self.assertEqual(errors['nested.zip'], archives.NESTED)
        self.assertEqual(errors['run.exe'], archives.UNSUPPORTED)
        self.assertIn('损坏', errors['broken.docx'])
        with patch('app.ui_preferences.load', return_value={}):
            self.assertIn('项目.zip / broken.docx', assistant_mail_context.reading_gaps([result]))
            self.assertEqual('', assistant_mail_context.reading_gaps([dict(result, excluded=True)]))

    def test_size_count_and_encryption(self):
        raw = bundle([('a.txt', 'first'), ('b.txt', 'second')])
        for key, limit in [('MAX_EXPANDED', 6), ('MAX_MEMBERS', 1), ('MAX_ENTRIES', 1)]:
            with self.subTest(key=key), patch.object(archives, key, limit):
                result = archives._read(raw, 'zip', False)
                self.assertIn('first', result['text'])
                self.assertNotIn('second', result['text'])
                self.assertEqual(result['issues'][0][1], archives.LIMIT)
        marked = bytearray(raw)
        marked[marked.index(b'PK\x01\x02') + 8] |= 1
        result = archives._read(bytes(marked), 'zip', False)
        self.assertEqual(result['issues'], [('a.txt', archives.LOCKED)])
        self.assertNotIn('first', result['text'])
        self.assertIn('second', result['text'])

    def test_archive_image_uses_configured_vision_and_never_leaks_in_preview(self):
        from PIL import Image
        buf = io.BytesIO()
        Image.new('RGB', (100, 80), 'white').save(buf, 'PNG')
        raw = bundle([('图.png', buf.getvalue()), ('说明.txt', '开单')])
        preview = archives.extract('资料.zip', raw, 1, 1, 'x', False)
        self.assertNotIn('base64', str(preview))
        item = material('资料.zip', raw)
        reply = json.dumps({'description': '图中开单数据', 'complete': True, 'tables': []})
        connection = dict(vision=True, visual_model='test-vision', batch_size=2)
        with patch.object(assistant_documents, 'transport', return_value={}), \
             patch.object(assistant_documents, '_answer', return_value=reply) as model:
            list(archives.read_images([item], [], connection))
        self.assertEqual(model.call_count, 1)
        self.assertIn('图中开单数据', item['text'])
        self.assertNotIn('base64', str(item))
        self.assertFalse(item['unavailable'])

    def test_pdf_pages_and_scans_stay_separate(self):
        from reportlab.pdfgen.canvas import Canvas
        pages = io.BytesIO()
        writer = Canvas(pages)
        for index in range(23):
            writer.drawString(50, 500, f'Order number {index + 1}')
            writer.showPage()
        writer.save()
        blank = io.BytesIO()
        writer = Canvas(blank)
        writer.showPage()
        writer.save()
        value = material('documents.zip', bundle([('data.pdf', pages.getvalue()), ('blank.pdf', blank.getvalue())]))
        self.assertIn('Order number 23', value['lookup_text'])
        self.assertEqual(value['_archive_count'], 1)
        self.assertEqual(value['_archive_issues'], [('blank.pdf', '压缩包内的 PDF 没有可提取文字，请单独提供原文件。')])


if __name__ == '__main__':
    unittest.main()
