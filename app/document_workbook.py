"""Native Excel reports. Only fixed application formulas may execute in the workbook."""
import math
import re

from openpyxl import load_workbook
from xlsxwriter import Workbook
from xlsxwriter.utility import xl_col_to_name

from .document_tables import progress_columns, width


def _progress(part):
    rows = part['rows']
    pending = progress_columns(part['headers'])[2]
    if pending is None or not rows:
        return None
    for row in rows:
        value = row[pending]
        if type(value) not in (int, float) or value < 0 or int(value) != value:
            return None
        if any(re.search(r'合计|小计|总计|^(?:总数|(?:grand )?total)$', str(cell), re.I) for cell in row):
            return None
    n = len(rows)
    col = xl_col_to_name(pending)
    return f'{col}2:{col}{n+1}', n, sum(r[pending] > 0 for r in rows)


def _summary(sheet, reports, styles):
    for j, (name, size) in enumerate(zip(('明细表', '记录数', '含未完成项的记录数', '占全部记录比例'), (37, 14, 24, 21))):
        sheet.set_column(j, j, size)
        sheet.write_string(0, j, name, styles['head'])
    sheet.set_row(0, 28)
    for i, (title, (cells, n, k)) in enumerate(reports, 1):
        area = "'" + title.replace("'", "''") + "'!" + cells
        line = i + 1
        sheet.set_row(i, 32)
        sheet.write_string(i, 0, title, styles['text', i % 2])
        sheet.write_formula(i, 1, f'=ROWS({area})', styles['int', i % 2], n)
        count = (f'=IF(OR(COUNT({area})<>B{line},COUNTIF({area},"<0")>0),'
                 f'"待核实",COUNTIF({area},">0"))')
        sheet.write_formula(i, 2, count, styles['int', i % 2], k)
        sheet.write_formula(i, 3, f'=IF(ISNUMBER(C{line}),C{line}/B{line},"待核实")',
                            styles['percent', i % 2], k/n)
    end = len(reports)+1
    sheet.merge_range(end, 0, end, 3, '占比按未完成数量大于零的行数计算。请核对浅橙色行的总数和分项。', styles['note'])
    sheet.set_row(end, 32)
    return end+2


def _details(sheet, part, styles, book):
    rows, headers = part['rows'], part['headers']
    last = len(rows)
    cols = len(headers)
    for j, label in enumerate(headers):
        size = max(12, min(48, max(width(label)+5, max((width(r[j]) for r in rows), default=0)+3)))
        sheet.set_column(j, j, size)
        sheet.write_string(0, j, label, styles['head'])
    sheet.set_row(0, 28 if max(map(width, headers)) <= 42 else 60)
    for i, record in enumerate(rows, 1):
        for j, value in enumerate(record):
            if isinstance(value, str):
                sheet.write_string(i, j, value, styles['text', i % 2])
            else:
                key = 'int' if value == int(value) else 'number'
                sheet.write_number(i, j, value, styles[key, i % 2])
    if last:
        sheet.autofilter(0, 0, last, cols-1)
        idx = progress_columns(headers)
        if None not in idx:
            a, b, c = ('$'+xl_col_to_name(j)+'2' for j in idx)
            formula = f'=IF(COUNT({a},{b},{c})=3,ABS({a}-{b}-{c})>0.0000001,TRUE)'
            sheet.conditional_format(1, 0, last, cols-1, {
                'type': 'formula', 'criteria': formula, 'format': styles['warning']})
    if part['chart']:
        chart = book.add_chart({'type': 'column' if part['chart'] == 'bar' else 'line'})
        name = sheet.get_name()
        for j in range(1, cols):
            chart.add_series({'name': [name, 0, j], 'categories': [name, 1, 0, last, 0],
                              'values': [name, 1, j, last, j]})
        chart.set_legend({'position': 'bottom'} if cols > 2 else {'none': True})
        # Chart names that look like references are interpreted as formulas by Excel.
        title = part['heading'] or headers[1]
        if '!' not in title and not title.startswith('='):
            chart.set_title({'name': title, 'name_font': {'size': 14}})
        sheet.insert_chart(1, cols+1, chart)
    return last+2


def write(doc, out):
    parts = doc['sections']
    names = []
    for i, p in enumerate(parts, 1):
        name = re.sub(r"[\[\]:*?/\\\r\n]", ' ', p['heading'] or doc['title'])
        names.append(f'{i} ' + name[:26].strip(" '"))
    reports = [(name, info) for name, p in zip(names, parts) if (info := _progress(p))]
    overview = len(reports) > 1 or (len(reports) == 1 and reports[0][1][1] >= 5)
    if overview and parts[0]['headers']:
        parts = [dict(headers=[], paragraphs=[], heading='进度概览'), *parts]
        names.insert(0, '进度概览')
    with Workbook(out, {'in_memory': True, 'strings_to_formulas': False, 'strings_to_urls': False}) as book:
        book.set_properties({'title': doc['title']})
        base = {'valign': 'vcenter', 'font_color': '#243B53', 'font_size': 11, 'text_wrap': True}
        styles = {
            'head': book.add_format({**base, 'bg_color': '#18395A', 'font_color': '#FFFFFF', 'bold': True}),
            'note': book.add_format({**base, 'font_color': '#425B74'}),
            'warning': book.add_format({'bg_color': '#FFF0E7', 'font_color': '#A33722'}),
        }
        for parity in (0, 1):
            for key, fmt in [('int', '#,##0'), ('number', 'General'), ('percent', '0.0%'), ('text', '@')]:
                styles[key, parity] = book.add_format({**base, 'num_format': fmt,
                    'bg_color': '#EEF4FB' if parity else '#FFFFFF', 'align': 'left' if key == 'text' else 'right'})
        for idx, (name, part) in enumerate(zip(names, parts)):
            sheet = book.add_worksheet(name)
            sheet.hide_gridlines(2)
            sheet.freeze_panes(1, 0)
            sheet.repeat_rows(0)
            sheet.fit_to_pages(1, 0)
            sheet.set_landscape()
            if part['headers']:
                start = _details(sheet, part, styles, book)
                span = len(part['headers'])-1
            elif idx == 0 and overview:
                start = _summary(sheet, reports, styles)
                span = 3
                if part['paragraphs']:
                    sheet.merge_range(start, 0, start, span, '', styles['head'])
                    sheet.write_string(start, 0, part['heading'] or doc['title'], styles['head'])
                    sheet.set_row(start, 28)
                    start += 1
            else:
                sheet.set_column(0, 0, 80)
                sheet.write_string(0, 0, part['heading'] or doc['title'], styles['head'])
                sheet.set_row(0, 28)
                start, span = 1, 0
            for row, text in enumerate(part['paragraphs'], start):
                if span:
                    sheet.merge_range(row, 0, row, span, '', styles['note'])
                    lines = sum(max(1, math.ceil(width(s)/70)) for s in text.split('\n'))
                    sheet.set_row(row, min(400, lines*18+10))
                sheet.write_string(row, 0, text, styles['note'])
    out.seek(0)
    saved = load_workbook(out, read_only=True, data_only=True)
    try:
        if saved.sheetnames != names:
            raise ValueError('Excel 工作表校验失败')
        if overview:
            cached = saved.active.iter_rows(min_row=2, max_row=len(reports)+1, max_col=4, values_only=True)
            for (title, (_, n, k)), row in zip(reports, cached, strict=True):
                if row[:3] != (title, n, k) or row[3] is None or not math.isclose(row[3], k/n):
                    raise ValueError('Excel 进度汇总校验失败')
    finally:
        saved.close()
