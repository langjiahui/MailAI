"""Bounded spreadsheet form discovery and edits of a copy."""
from datetime import date, datetime
from decimal import Decimal
import io
import posixpath
import re
import zipfile

from lxml import etree as ET

from . import assistant_document_reply as sheets, document_fill

NS = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
RID = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id'
PROTECTED = re.compile(r'签(?:名|字|章|署)|手签|盖章|审批|审核|核准|批准|复核|签批|signature|approval|signed by', re.I)
SAMPLE = re.compile(r'[xXＸｘ＊*×]{2,}|_{3,}|待(?:填(?:写)?|补充)|请填写|(?:示例|样例|example|sample)(?:[:：].*)?|'
                    r'\{\{[^{}]+\}\}|\$\{[^{}]+\}', re.I)
NUMBER = re.compile(r'数量|份数|人数|件数|个数|单价|金额|总额|总价|合计|费用|费率|价格|小计|天数|工时|qty|quantity|price|amount|total', re.I)
IDENTIFIER = re.compile(r'电话|工号|编号|编码|手机|联系方式|身份证号|证件号|卡号|账号|帐号|邮编|'
                        r'phone|mobile|^(?:employee|staff|candidate|user|customer|student)?id$|postcode|zipcode', re.I)
DATE = re.compile(r'日期|时间|date', re.I)


def plain(value):
    return re.sub(r'\s+', '', str(value if value is not None else ''))


def discover(template):
    book = sheets._book(template.raw, '.xlsx')
    try:
        for title, sheet, rows, cols in sheets._sheets(book, '.xlsx'):
            if sheet.protection.sheet:
                continue
            hidden = {c for dim in sheet.column_dimensions.values() if dim.hidden
                      for c in range(dim.min, min(dim.max, max(2, cols))+1)}
            columns = [c for c in range(1, max(2, cols)+1) if c not in hidden]
            merged = {(m.min_row, m.min_col): m for m in sheet.merged_cells.ranges}
            headings, above, compact_dates = {}, {}, {}
            for r in range(1, max(2, rows)+1):
                if sheet.row_dimensions[r].hidden:
                    continue
                cells = {c: sheet.cell(r, c) for c in columns}
                texts = {c: plain(cell.value) for c, cell in cells.items()}
                examples = {c for c, text in texts.items() if SAMPLE.fullmatch(text)}
                filled = [c for c, text in texts.items() if text]
                # A merged label belongs to the slot immediately beyond its edge,
                # not to every row or column covered by the merge.
                left = {(merged[r, c].max_col if (r, c) in merged else c) + 1: texts[c] for c in filled}
                paired = False
                # A single placeholder next to a real record must not erase that record.
                sample_row = bool(headings and (len(examples) >= 2 or any(
                    re.match(r'^(?:示例|样例|example|sample)(?:[:：]|$)', texts[c], re.I) for c in examples)))
                if not examples and len(filled) >= 2 and all(cells[c].data_type == 's' for c in filled):
                    if not headings or sum(bool(re.search('日期|数量|姓名|序号|金额|名称|部门|编号|单价|地址|电话|时间',
                                                         texts[c])) for c in filled) >= 2:
                        # Distinguish "Name | [blank] | Role | [blank]" from a table header.
                        paired = all(texts.get(c) == '' and sheets._writable(sheet, cells[c].coordinate, '.xlsx')
                                     for c in left)
                        if not paired:
                            headings = {c: texts[c] for c in filled}
                            compact_dates.clear()
                            continue
                        headings = {}
                if headings and len(filled) == 1 and (section := merged.get((r, filled[0]))):
                    # A section label spanning the earlier table starts a new block.
                    if section.min_col <= min(headings) and section.max_col >= max(headings):
                        headings = {}
                if any(PROTECTED.search(texts[x]) for x in filled):
                    continue
                if not headings and not paired:
                    for c in filled:
                        bottom = merged[r, c].max_row if (r, c) in merged else r
                        above[bottom+1, c] = texts[c]
                header_values = tuple(headings.values())
                for c, cell in cells.items():
                    if not sheets._writable(sheet, cell.coordinate, '.xlsx') or cell.data_type in ('f', 'e') or cell.hyperlink:
                        continue
                    if texts[c] and c not in examples and not sample_row:
                        continue
                    label = (headings.get(c) or texts.get(c-1, '')) if headings else left.get(c, '')
                    if not headings and not label and not paired:
                        label = above.get((r, c), '')
                    if c in examples and texts[c].startswith(('{', '$')):
                        label = texts[c].strip('{}$')
                    if (not label or PROTECTED.search(label) or re.fullmatch('序号|行号|序列号|No[.]?', label, re.I)
                            or not headings and (SAMPLE.fullmatch(label) or label.isnumeric())):
                        continue
                    if texts[c] and c not in examples and (c not in headings or
                            re.search(r'(?:标准|规格|固定|单价)', label) and re.search(r'元[/／每]', texts[c])):
                        continue
                    numeric = cell.data_type == 'n' and cell.value is not None
                    date8 = bool(re.fullmatch(r'(?:19|20)\d{6}', texts[c]))
                    # In a repeated table only the example row may show the expected
                    # YYYYMMDD representation. Carry its type, never its date.
                    if c in headings and DATE.search(label):
                        if date8:
                            compact_dates[c] = numeric
                        elif (not texts[c] or c in examples) and c in compact_dates:
                            date8, numeric = True, compact_dates[c] and cell.number_format != '@'
                    target = dict(sheet=title, cell=cell.coordinate, field=label[:100], row=r,
                                  headers=header_values, example=bool(texts[c]), numeric=numeric, date8=date8)
                    template._field(title, f'{cell.coordinate} {label}', '', target, True)
    finally:
        book.close()


def _value(cell, target, value, epoch):
    from openpyxl.styles.numbers import is_datetime
    from openpyxl.utils.datetime import to_excel
    if not value:
        return None, None
    if re.match(r'^[=+@-]', value):
        raise ValueError('表格字段包含公式样式的值，请核对后填写')
    if IDENTIFIER.search(target['field']):
        return value, value
    if DATE.search(target['field']) and re.fullmatch(r'\d{4}(?:-\d\d-\d\d|\d{4})', value):
        try:
            day = date.fromisoformat(value)
        except ValueError:
            raise ValueError('日期无效，请核对年月日。') from None
        # A text placeholder such as XXX can mask the underlying Excel date style.
        if is_datetime(cell.number_format) in ('date', 'datetime') or isinstance(cell.value, date):
            return str(to_excel(day, epoch)), datetime.combine(day, datetime.min.time())
        if target['date8']:
            value = day.strftime('%Y%m%d')
    if ((target['numeric'] or NUMBER.search(target['field'])) and re.fullmatch(r'(?:0|[1-9]\d*)(?:\.\d+)?', value)
            and len(value.replace('.', '')) <= 15):
        return value, Decimal(value)
    return value, value


def verified_date(raw, target, value):
    """Check the saved copy using the template's own Excel date representation."""
    book = sheets._book(raw, '.xlsx')
    try:
        cell = book[target['sheet']][target['cell']]
        _, expected = _value(cell, target, value, book.epoch)
        return cell.value == expected
    finally:
        book.close()


def _parts(archive):
    root = document_fill._word_root(archive.read('xl/workbook.xml'))
    rels = document_fill._word_root(archive.read('xl/_rels/workbook.xml.rels'))
    targets = {n.get('Id'): posixpath.normpath(posixpath.join('xl', n.get('Target'))).lstrip('/')
               for n in rels if n.get('Type', '').endswith('/worksheet')}
    return {node.get('name'): targets[node.get(RID)] for node in root.iter(NS+'sheet') if node.get(RID) in targets}


def _put(root, coord, raw, value):
    from openpyxl.utils.cell import coordinate_to_tuple
    row, col = coordinate_to_tuple(coord)
    data = root.find(NS+'sheetData')
    line = data.find(f"{NS}row[@r='{row}']")
    if line is None:
        line = ET.Element(NS+'row', r=str(row))
        data.insert(next((i for i, child in enumerate(data) if int(child.get('r')) > row), len(data)), line)
    node = line.find(f"{NS}c[@r='{coord}']")
    if node is None:
        node = ET.Element(NS+'c', r=coord)
        line.insert(next((i for i, child in enumerate(line) if child.tag != NS+'c'
                          or coordinate_to_tuple(child.get('r'))[1] > col), len(line)), node)
    if node.find(NS+'f') is not None:
        raise ValueError('模板文字回读校验失败，未生成副本')
    for child in list(node):
        if child.tag in (NS+'v', NS+'is'):
            node.remove(child)
    node.attrib.pop('t', None)
    if isinstance(value, str):
        node.set('t', 'inlineStr')
        ET.SubElement(ET.SubElement(node, NS+'is'), NS+'t').text = raw
    elif value is not None:
        ET.SubElement(node, NS+'v').text = raw


def render(template, changes):
    book = sheets._book(template.raw, '.xlsx')
    out = io.BytesIO()
    expected = {}
    try:
        with zipfile.ZipFile(io.BytesIO(template.raw)) as src, zipfile.ZipFile(out, 'w') as dst:
            paths, roots = _parts(src), {}
            for key, target in template.targets.items():
                if key not in changes and not target['example']:
                    continue
                title, coord = target['sheet'], target['cell']
                path = paths[title]
                if path not in roots:
                    roots[path] = document_fill._word_root(src.read(path))
                raw, value = _value(book[title][coord], target, changes.get(key), book.epoch)
                _put(roots[path], coord, raw, value)
                expected[title, coord] = value
            for member in src.infolist():
                path = member.filename
                if path in roots:
                    root = roots[path]
                    # Avoid showing the example's cached total after the inputs change.
                    for formula in root.iter(NS+'f'):
                        parent = formula.getparent()
                        cached = parent.find(NS+'v')
                        if cached is not None:
                            parent.remove(cached)
                    data = ET.tostring(root, encoding='utf-8', xml_declaration=True)
                else:
                    data = src.read(member)
                dst.writestr(member, data)
    finally:
        book.close()
    checked = sheets._book(out.getvalue(), '.xlsx')
    try:
        for (title, coord), value in expected.items():
            saved = checked[title][coord].value
            if isinstance(value, Decimal):
                saved = Decimal(str(saved))
            if saved != value:
                raise ValueError('模板文字回读校验失败，未生成副本')
    finally:
        checked.close()
    return out.getvalue()
