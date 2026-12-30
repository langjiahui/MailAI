"""Offline round trips for typed values in Excel form copies."""
import io
import sys
import unittest
from datetime import datetime
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.utils.datetime import MAC_EPOCH, WINDOWS_EPOCH

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.document_sheet_forms import verified_date
from app.document_template import Template


def prepare(book):
    buf = io.BytesIO()
    book.save(buf)
    book.close()
    template = Template(buf.getvalue(), 'xlsx')
    return template, {v['cell']: k for k, v in template.targets.items()}


class SheetValues(unittest.TestCase):
    def test_date_styles_and_epochs(self):
        for epoch in (WINDOWS_EPOCH, MAC_EPOCH):
            with self.subTest(epoch=epoch):
                book = Workbook()
                book.epoch = epoch
                page = book.active
                page.append(['开始日期', '结束日期', '用餐日期', '填报日期', '姓名'])
                page.append([None, 'XXX', 20261209, '20261209', 'XXX'])
                page.append([None, None, None, 'XXX', 'XXX'])
                page['A2'].number_format = page['B2'].number_format = 'yyyy/mm/dd'
                template, keys = prepare(book)
                cells = ['A2', 'B2', 'C2', 'D2', 'C3', 'D3']
                data = template.apply({keys[c]: '20270106' if c == 'A2' else '2027-01-06' for c in cells})
                copy = load_workbook(io.BytesIO(data))
                day = datetime(2027, 1, 6)
                self.assertEqual([copy.active[c].value for c in cells],
                                 [day, day, 20270106, '20270106', 20270106, '20270106'])
                self.assertEqual(copy.active['B2'].number_format, 'yyyy/mm/dd')
                copy.close()
                for c in cells:
                    target = template.targets[keys[c]]
                    self.assertTrue(verified_date(data, target, '2027-01-06'), c)
                    self.assertFalse(verified_date(data, target, '2026-12-30'), c)
                with self.assertRaisesRegex(ValueError, '日期无效'):
                    template.apply({keys['A2']: '20270229'})

    def test_new_table_does_not_inherit_date_sample(self):
        book = Workbook()
        page = book.active
        page.append(['日期', '姓名', '部门'])
        page.append([20261209, 'XXX', 'XXX'])
        page.append(['日期', '姓名', '部门'])
        page.append([None, 'XXX', 'XXX'])
        template, keys = prepare(book)
        copy = load_workbook(io.BytesIO(template.apply({keys['A4']: '2027-01-06'})))
        self.assertIsNone(copy.active['A2'].value)
        self.assertEqual(copy.active['A4'].value, '2027-01-06')
        copy.close()

    def test_identifier_text_and_arithmetic_numbers(self):
        book = Workbook()
        page = book.active
        page.append(['工号', '手机号', '联系方式', '身份证号', '个数', '单价', '总价', '金额', '姓名', '部门'])
        page.append([8, 12345, 12345, 12345, None, None, None, None, 'XXX', 'XXX'])
        template, keys = prepare(book)
        values = ['0008', '0012345', '12345678901', '123456789012345', '2', '1.25', '2.50', '1234567890123.45']
        data = template.apply({keys[c + '2']: v for c, v in zip('ABCDEFGH', values)})
        copy = load_workbook(io.BytesIO(data))
        self.assertEqual([cell.value for cell in copy.active[2]],
                         [*values[:4], 2, 1.25, 2.5, 1234567890123.45, None, None])
        self.assertEqual([cell.data_type for cell in copy.active[2][:8]], list('ssssnnnn'))
        copy.close()

    def test_clear_samples_keep_formulas_and_protected_fields(self):
        book = Workbook()
        page = book.active
        page.append(['序号', '姓名', '部门', '数量', '金额', '签字', '审核'])
        page.append([1, 'XXX', 'XXX', 3, '=D2*30', 'XXX', 'XXX'])
        page.append([2, '已有记录', '研发', 1, '=D3*30'])
        template, keys = prepare(book)
        self.assertEqual(set(keys), {'B2', 'C2', 'D2'})
        for changes in ({}, {keys['B2']: '李甲'}):
            data = template.apply(changes, allow_empty=True)
            copy = load_workbook(io.BytesIO(data))
            self.assertEqual([c.value for c in copy.active[2]],
                             [1, changes.get(keys['B2']), None, None, '=D2*30', 'XXX', 'XXX'])
            self.assertEqual(copy.active['B3'].value, '已有记录')
            copy.close()
        with self.assertRaisesRegex(ValueError, '公式'):
            template.apply({keys['B2']: '=1+1'})


if __name__ == '__main__':
    unittest.main()
