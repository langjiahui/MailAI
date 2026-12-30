"""Native exports from a bounded, data-only document. No paths, scripts or model markup."""
import csv
import html
import io
import json
import math
import re
import zipfile

from . import document_tables

FORMATS = {'pptx', 'docx', 'xlsx', 'pdf', 'md', 'txt', 'csv', 'tsv', 'json', 'html', 'xml', 'rtf', 'odt'}
SCHEMA = """仅返回一个 JSON 对象，格式如下
{"title":"文件标题","subtitle":"副标题，可省略","sections":[{"heading":"章节或幻灯片标题",
"paragraphs":["正文或要点"],"headers":["项目","金额"],"rows":[["项目A",120]],"chart":"bar"}]}
每节包含正文或表格或两者。表格必须有表头，每行列数一致，数字用数值，保留单位和小数含义。
表格类文件用表格完整列出明细，CSV 和 TSV 仅一个表格。PPT 每节一页，另有封面，标题短、每页最多五个简短要点。
只有需要图表且数据可靠时才加 chart，限 bar 或 line，第一列为类别，其余列必须是数值。
不写公式或代码。最多 100 节、每表 24 列。"""


def _text(value, limit=4000):
    if not isinstance(value, str) or len(value) > limit or re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]', value):
        raise ValueError('文档文字无效或过长，请分段生成')
    return value.strip()


def _cell(value):
    if value is None:
        return ''
    if type(value) is float and not math.isfinite(value):
        raise ValueError('数据中含无效数值')
    if type(value) in (int, float) and abs(value) < 1e15:
        return value
    return _text(str(value) if type(value) in (int, float) else value, 2000)


def normalize(data):
    if not isinstance(data, dict) or not isinstance(data.get('sections'), list) or not 1 <= len(data['sections']) <= 100:
        raise ValueError('没有取得完整的文档章节')
    doc = dict(title=_text(data.get('title'), 180), subtitle=_text(data.get('subtitle', ''), 300), sections=[])
    if not doc['title']:
        raise ValueError('文档缺少标题')
    for part in data['sections']:
        if not isinstance(part, dict):
            raise ValueError('章节格式不完整')
        paragraphs, headers, rows = (part.get(k, []) for k in ('paragraphs', 'headers', 'rows'))
        if (not all(isinstance(x, list) for x in (paragraphs, headers, rows))
                or len(headers) > 24 or len(rows) > 3000 or len(paragraphs) > 200
                or any(not isinstance(row, list) or len(row) != len(headers) for row in rows)
                or (rows and not headers)):
            raise ValueError('表格缺少表头、列数不一致或数据量过大')
        paragraphs = [p for x in paragraphs if (p := _text(x))]
        if not paragraphs and not headers:
            raise ValueError('章节缺少正文和数据')
        rows = [[_cell(cell) for cell in row] for row in rows]
        chart = part.get('chart')
        if chart and (chart not in ('bar', 'line') or len(headers) < 2 or not rows or
                      any(isinstance(n, str) for row in rows for n in row[1:])):
            raise ValueError('图表数据不完整')
        doc['sections'].append(dict(heading=_text(part.get('heading', ''), 180), paragraphs=paragraphs,
                                    headers=[_text(h, 160) for h in headers], rows=rows, chart=chart))
        if part.get('layout') in ('compare', 'steps', 'actions'):
            doc['sections'][-1]['layout'] = part['layout']
        if part.get('notes'):
            doc['sections'][-1]['notes'] = _text(part['notes'], 1200)
    return doc


def _sections(doc):
    yield 1, doc['title']
    if doc['subtitle']:
        yield 0, doc['subtitle']
    for part in doc['sections']:
        if part['heading']:
            yield 2, part['heading']
        for text in part['paragraphs']:
            yield 0, text
        if part['headers']:
            yield 3, [part['headers'], *part['rows']]


def _word(doc, out):
    from docx import Document
    from docx.enum.section import WD_ORIENT
    from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Mm, Pt, RGBColor

    book = Document()
    book.core_properties.title = doc['title']
    page = book.sections[0]
    wide = any(len(p['headers']) > 8 for p in doc['sections'])
    if wide:
        page.orientation = WD_ORIENT.LANDSCAPE
    page.page_width, page.page_height = (Mm(297), Mm(210)) if wide else (Mm(210), Mm(297))
    page.left_margin = page.right_margin = Mm(20)
    page.top_margin = page.bottom_margin = Mm(19)
    page.footer_distance = Mm(10)
    for role, size, color in (('Title', 22, '112949'), ('Heading 1', 15, '164C89'),
                              ('Normal', 11.5, '243B53'), ('Subtitle', 11, '516980')):
        style = book.styles[role]
        style.font.name, style.font.size = 'Arial', Pt(size)
        style.font.color.rgb = RGBColor.from_string(color)
        style.font.bold = role in ('Title', 'Heading 1')
        fonts = style.element.rPr.rFonts
        for key in ('asciiTheme', 'hAnsiTheme', 'eastAsiaTheme'):
            fonts.attrib.pop(qn('w:'+key), None)
        fonts.set(qn('w:eastAsia'), 'Microsoft YaHei')
        fmt = style.paragraph_format
        fmt.line_spacing = 1.2
        fmt.space_before = Pt(12 if role == 'Heading 1' else 0)
        fmt.space_after = Pt(6)
        fmt.widow_control = True
        fmt.keep_with_next = role != 'Normal'
        for border in style.element.xpath('./w:pPr/w:pBdr'):
            border.getparent().remove(border)
    footer = page.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    field = OxmlElement('w:fldSimple')
    field.set(qn('w:instr'), 'PAGE')
    footer._p.append(field)
    book.add_heading(doc['title'], 0)
    if doc['subtitle']:
        book.add_paragraph(doc['subtitle'], style='Subtitle')
    for part in doc['sections']:
        if part['heading']:
            book.add_heading(part['heading'], 1)
        for text in part['paragraphs']:
            book.add_paragraph(text)
        headers, rows = part['headers'], part['rows']
        if not headers:
            continue
        ratios, numeric = document_tables.layout(headers, rows)
        checks = document_tables.discrepancies(headers, rows)
        if checks:
            alert = book.add_paragraph()
            alert.paragraph_format.keep_with_next = True
            alert.add_run('请核对' + '、'.join(f'第 {i} 行' for i in list(checks)[:5])
                          + '的总数和分项，原始数据已保留。').font.color.rgb = RGBColor.from_string('A33722')
        grid = book.add_table(rows=0, cols=len(headers))
        grid.autofit = False
        for j, ratio in enumerate(ratios):
            grid.columns[j].width = int((page.page_width-page.left_margin-page.right_margin)*ratio)
        for i, record in enumerate([headers, *rows]):
            row = grid.add_row()
            props = row._tr.get_or_add_trPr()
            if not i:
                props.append(OxmlElement('w:tblHeader'))
            if max(map(document_tables.width, record)) < 180:
                props.append(OxmlElement('w:cantSplit'))
            for j, cell in enumerate(row.cells):
                cell.width = grid.columns[j].width
                cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
                shade = OxmlElement('w:shd')
                shade.set(qn('w:val'), 'clear')
                shade.set(qn('w:fill'), '18395A' if not i else 'FFF0E7' if i in checks else
                          'EEF4FB' if i % 2 else 'FFFFFF')
                cell._tc.get_or_add_tcPr().append(shade)
                p = cell.paragraphs[0]
                p.alignment = WD_ALIGN_PARAGRAPH.RIGHT if numeric[j] else WD_ALIGN_PARAGRAPH.LEFT
                fmt = p.paragraph_format
                fmt.space_before = fmt.space_after = Pt(3)
                fmt.keep_with_next = not i
                fmt.line_spacing = 1.06
                run = p.add_run(str(record[j]))
                run.font.size = Pt(10.5)
                run.bold = not i
                run.font.color.rgb = RGBColor.from_string('FFFFFF' if not i else
                                                          'A33722' if i in checks else '243B53')
    book.save(out)
    out.seek(0)
    saved = Document(out)
    expected = [p for p in doc['sections'] if p['headers']]
    if len(saved.tables) != len(expected) or any(
            len(t.rows) != len(p['rows'])+1 or len(t.columns) != len(p['headers'])
            for t, p in zip(saved.tables, expected)):
        raise ValueError('文档表格行列校验失败')


def _workbook(doc, out):
    from .document_workbook import write
    write(doc, out)


def _slides(doc, out):
    from .document_slides import write
    write(doc, out)


def _pdf(doc, out):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.platypus import CondPageBreak, Paragraph, SimpleDocTemplate, Table, TableStyle
    from pypdf import PdfReader

    pdfmetrics.registerFont(UnicodeCIDFont('STSong-Light'))
    wide = any(len(p['headers']) > 8 for p in doc['sections'])
    book = SimpleDocTemplate(out, pagesize=landscape(A4) if wide else A4, title=doc['title'], leftMargin=44, rightMargin=44,
                             topMargin=48, bottomMargin=48)
    story = []

    def paragraph(text, size, color, after, right=False, keep=False):
        style = ParagraphStyle('item', fontName='STSong-Light', fontSize=size, leading=size * 1.55,
                               alignment=2 if right else 0, keepWithNext=keep,
                               wordWrap='CJK', textColor=colors.HexColor(color), spaceAfter=after)
        return Paragraph(html.escape(str(text)).replace('\n', '<br/>'), style)

    for level, value in _sections(doc):
        if level == 3:
            cols = len(value[0])
            if cols > 12:
                raise ValueError('表格列数过多，请改用 Excel 或拆成多个表格')
            ratios, numeric = document_tables.layout(value[0], value[1:])
            checks = document_tables.discrepancies(value[0], value[1:])
            # Reserve room for the header and first rows without forcing the whole table onto a new page.
            story.append(CondPageBreak(108 if checks else 82))
            if checks:
                story.append(paragraph('浅橙色行的总数与分项不符，请核对原件。', 10, '#A33722', 6))
            grid = Table([[paragraph(cell, 10, '#FFFFFF' if not i else '#193040', 0, right=numeric[j])
                           for j, cell in enumerate(row)]
                          for i, row in enumerate(value)], repeatRows=1, splitInRow=1,
                         colWidths=[(book.width-12) * r for r in ratios], spaceAfter=14)
            grid.setStyle(TableStyle([('BACKGROUND', (0, 0), (-1, 0), colors.HexColor('#18395A')),
                                      ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.white, colors.HexColor('#EDF4F6')]),
                                      *(('BACKGROUND', (0, i), (-1, i), colors.HexColor('#FFF0E7')) for i in checks),
                                      ('VALIGN', (0, 0), (-1, -1), 'TOP')]))
            story.append(grid)
        else:
            story.append(paragraph(value, [11, 22, 15][level], '#164C89' if level else '#193040', 10, keep=bool(level)))

    def footer(canvas, template):
        canvas.setFont('Helvetica', 9)
        canvas.setFillColor(colors.HexColor('#516980'))
        canvas.drawRightString(template.pagesize[0]-44, 24, str(template.page))

    book.build(story, onFirstPage=footer, onLaterPages=footer)
    out.seek(0)
    if not PdfReader(out, strict=True).pages:
        raise ValueError('PDF 校验失败')


def _plain(doc, markdown=False):
    result = []
    for level, value in _sections(doc):
        if level != 3:
            result.append(('#' * level + ' ' if markdown and level else '') + value)
        elif markdown:
            rows = [value[0], ['---'] * len(value[0]), *value[1:]]
            result.append('\n'.join('| ' + ' | '.join(str(x).replace('|', '\\|').replace('\n', ' ')
                                                      for x in row) + ' |' for row in rows))
        else:
            result.append('\n'.join('\t'.join(map(str, row)) for row in value))
    return '\n\n'.join(result)


def _odt(doc, out):
    mime = 'application/vnd.oasis.opendocument.text'
    lines = ['<office:document-content office:version="1.2" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
             'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" '
             'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:text>']
    for i, (level, value) in enumerate(_sections(doc)):
        if level == 3:
            lines.append(f'<table:table table:name="Table{i}"><table:table-column table:number-columns-repeated="{len(value[0])}"/>')
            for row in value:
                lines.append('<table:table-row>')
                for cell in row:
                    lines.append(f'<table:table-cell office:value-type="string"><text:p>{html.escape(str(cell))}</text:p></table:table-cell>')
                lines.append('</table:table-row>')
            lines.append('</table:table>')
        elif level:
            lines.append(f'<text:h text:outline-level="{level}">{html.escape(value)}</text:h>')
        else:
            lines.append('<text:p>' + html.escape(value).replace('\n', '<text:line-break/>') + '</text:p>')
    lines.append('</office:text></office:body></office:document-content>')
    with zipfile.ZipFile(out, 'w') as archive:
        archive.writestr('mimetype', mime)
        archive.writestr('content.xml', ''.join(lines))
        archive.writestr('META-INF/manifest.xml',
                         '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">'
                         f'<manifest:file-entry manifest:full-path="/" manifest:media-type="{mime}"/>'
                         '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>')


def _html(doc):
    result = ['<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" '
              'content="default-src \'none\';style-src \'unsafe-inline\'">',
              '<title>' + html.escape(doc['title']) + '</title>',
              '<style>body{font:16px/1.7 system-ui;color:#18362d;max-width:56rem;margin:4em auto;padding:0 2em;'
              'overflow-wrap:anywhere}table{border-collapse:collapse}th,td{padding:.45em 1em;text-align:left}'
              'th{background:#145568;color:white}tr:nth-child(even){background:#edf4f6}p{white-space:pre-wrap}</style>']
    for level, value in _sections(doc):
        if level == 3:
            result.append('<table>')
            for i, row in enumerate(value):
                tag = 'td' if i else 'th'
                result.append('<tr>' + ''.join(f'<{tag}>{html.escape(str(c))}</{tag}>' for c in row) + '</tr>')
            result.append('</table>')
        else:
            tag = ['p', 'h1', 'h2'][level]
            result.append(f'<{tag}>{html.escape(value)}</{tag}>')
    return '\n'.join(result)


def render(doc, fmt):
    if fmt not in FORMATS:
        raise ValueError('不支持此输出格式')
    writer = dict(pptx=_slides, xlsx=_workbook, docx=_word, pdf=_pdf, odt=_odt).get(fmt)
    if writer:
        out = io.BytesIO()
        writer(doc, out)
        return out.getvalue()
    if fmt in ('csv', 'tsv'):
        parts = doc['sections']
        if len(parts) != 1 or not parts[0]['headers'] or parts[0]['paragraphs']:
            raise ValueError('CSV 或 TSV 仅支持一张数据表，请改用 Excel 或指定一张表')
        target = io.StringIO(newline='')
        csv_writer = csv.writer(target, delimiter=',' if fmt == 'csv' else '\t')
        for row in [parts[0]['headers'], *parts[0]['rows']]:
            csv_writer.writerow(["'" + x if isinstance(x, str) and re.match(r'^[\s\ufeff]*[=+@-]', x) else x for x in row])
        return target.getvalue().encode('utf-8-sig')
    if fmt == 'json':
        return json.dumps(doc, ensure_ascii=False, indent=2).encode()
    if fmt == 'xml':
        from xml.etree import ElementTree as ET
        root = ET.Element('document')
        for level, value in _sections(doc):
            el = ET.SubElement(root, ('paragraph', 'title', 'heading', 'table')[level])
            if level != 3:
                el.text = value
            else:
                for i, row in enumerate(value):
                    tr = ET.SubElement(el, 'row' if i else 'headers')
                    for cell in row:
                        ET.SubElement(tr, 'cell').text = str(cell)
        return ET.tostring(root, encoding='utf-8', xml_declaration=True)
    if fmt == 'html':
        return _html(doc).encode()
    text = _plain(doc, fmt == 'md')
    if fmt == 'rtf':
        from struct import iter_unpack
        chunks = [r'{\rtf1\ansi\uc1 ']
        for (unit,) in iter_unpack('<h', text.encode('utf-16-le')):
            if 32 <= unit < 127:
                chunks.append(('\\' if chr(unit) in '\\{}' else '') + chr(unit))
            else:
                chunks.append({10: r'\par ', 9: r'\tab '}.get(unit, f'\\u{unit}?'))
        return (''.join(chunks) + '}').encode('ascii')
    return text.encode()

def verify(data, fmt):
    """Reopen the generated bytes before offering the user a download."""
    if not data:
        raise ValueError('生成的文件为空')
    stream = io.BytesIO(data)
    if fmt in ('docx', 'xlsx', 'pptx', 'odt'):
        from zipfile import ZipFile
        from xml.etree.ElementTree import fromstring
        main = {'docx':'word/document.xml', 'xlsx':'xl/workbook.xml',
                'pptx':'ppt/presentation.xml', 'odt':'content.xml'}[fmt]
        with ZipFile(stream) as archive:
            if main not in archive.namelist() or archive.testzip():
                raise ValueError('文件结构检查未通过')
            for path in archive.namelist():
                if path.endswith(('.xml', '.rels')):
                    fromstring(archive.read(path))
    elif fmt == 'pdf':
        from pypdf import PdfReader
        if not len(PdfReader(stream).pages):
            raise ValueError('生成的 PDF 没有页面')
    elif fmt == 'json':
        json.loads(data)
    elif fmt == 'xml':
        from xml.etree.ElementTree import fromstring
        fromstring(data)
    elif not data.decode('utf-8-sig').strip():
        raise ValueError('生成的文本为空')
