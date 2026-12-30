"""Local 16:9 PowerPoint renderer for normalized MailAI documents.

The model supplies copy, never coordinates or drawing code. Chart categories and
review flags for mail tables come from the same rows we keep in the appendix.
"""
from collections import Counter
from copy import deepcopy
import math
import re
import unicodedata

from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE, XL_DATA_LABEL_POSITION, XL_LEGEND_POSITION, XL_TICK_MARK
from pptx.enum.text import MSO_ANCHOR, MSO_AUTO_SIZE, PP_ALIGN
from pptx.oxml.xmlchemy import OxmlElement
from pptx.util import Inches, Pt

from .document_tables import column as _column, number as _number, progress_columns, discrepancies

INK, TEXT, MUTED = '112949', '273F5B', '506780'
BLUE, WHITE, RED = '155ACD', 'FFFFFF', 'BD302C'
PALETTE = (BLUE, '009285', 'DC7825', '7658BE', '247B9B')
LEFT, WIDTH = .76, 11.81
FONT = 'Arial'
SOURCE = re.compile(r'(?:邮件 \d+ )?正文(?:图片|表格)\s*\d+(?: 表 \d+)?$')


def _units(s):
    return sum(1 if unicodedata.east_asian_width(c) in 'WF' or c in 'MW@%' else
               .35 if c in ' .,:;!|ijl' else .7 if c.isupper() else .59 for c in str(s))


def _wrap(text, width, size, *, balance=False):
    """Keep short Latin words, decimal values and trailing punctuation together."""
    limit = width * 70 / size
    for block in str(text).splitlines() or ['']:
        # Avoid a single trailing word or punctuation mark in a short takeaway.
        if balance and limit < _units(block) < 1.75 * limit:
            breaks = [i for i in range(1, len(block))
                      if block[i-1] in '，。；、, ' and max(_units(block[:i]), _units(block[i:])) <= limit]
            if breaks:
                cut = min(breaks, key=lambda i: abs(_units(block[:i]) - _units(block[i:])))
                yield block[:cut].rstrip()
                yield block[cut:].lstrip()
                continue
        line, used = '', 0
        for token in re.findall(r'[A-Za-z0-9_./%+-]+|.', block):
            for piece in ([token] if _units(token) <= limit else token):
                measure = _units(piece)
                if line and used + measure > limit:
                    if piece in '，。、）！？；：”]' and len(line) > 1:
                        yield line[:-1].rstrip()
                        line, used = line[-1], _units(line[-1])
                    else:
                        yield line.rstrip()
                        line, used = '', 0
                if line or not piece.isspace():
                    line += piece
                    used += measure
        yield line.rstrip()


def _font(font, size, color, bold=False):
    font.name, font.size, font.bold = FONT, Pt(size), bold
    font.color.rgb = RGBColor.from_string(color)


def _label(slide, name, text, x, y, w, size, color=TEXT, bold=False, align=PP_ALIGN.LEFT):
    height = (1 + text.count('\n')) * size * 1.31 / 72
    box = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(height))
    box.name = name
    frame = box.text_frame
    frame.word_wrap, frame.auto_size = False, MSO_AUTO_SIZE.NONE
    frame.margin_left = frame.margin_top = frame.margin_bottom = frame.margin_right = 0
    frame.vertical_anchor = MSO_ANCHOR.MIDDLE
    p = frame.paragraphs[0]
    p.alignment = align
    p.space_before = p.space_after = Pt(0)
    p.line_spacing = 1.04
    p.text = text.replace('\n', '\v')
    _font(p.font, size, color, bold)
    # Don't inherit the template's Chinese serif theme on Office/WPS.
    east = OxmlElement('a:ea')
    east.set('typeface', 'Microsoft YaHei')
    p.font._element.append(east)
    return y + height


def _new(deck):
    if len(deck.slides) >= 150:
        raise ValueError('演示文稿过长，请分批生成')
    slide = deck.slides.add_slide(deck.slide_layouts[6])
    slide.background.fill.solid()
    slide.background.fill.fore_color.rgb = RGBColor.from_string(WHITE)
    return slide


def _cover(deck, doc):
    slide = _new(deck)
    # Native gradient, so the cover remains editable and needs no network or assets.
    fill = slide.background.fill
    fill.gradient()
    fill.gradient_angle = 24
    first, last = fill.gradient_stops
    first.color.rgb = RGBColor.from_string('071A37')
    last.color.rgb = RGBColor.from_string('51C9CE')
    for position, color in ((.49, '0B2D69'), (.79, '125AD2')):
        stop = deepcopy(last._gs)
        last._gs.addprevious(stop)
        stop.set('pos', str(round(position * 100000)))
        stop[0].set('val', color)
    title = doc['title']
    # Prefer a meaningful break over stranding 汇报 or 报告 on the next line.
    split = re.fullmatch(r'(.{6,}?)(优化进展汇报|项目进展汇报|工作汇报|进展汇报|分析报告|工作总结|项目汇报)', title)
    if split and _units(title) > 13:
        title = '\n'.join(split.groups())
    subtitle = '\n'.join(_wrap(doc['subtitle'], 11.1, 19))
    for size in (50, 45, 40, 34):
        lines = list(_wrap(title, 11.35, size))
        h = (len(lines)*size + (1 + subtitle.count('\n')) * 19) * 1.31 / 72
        if h < 5.7:
            break
    else:
        raise ValueError('封面文字过长，请缩短标题或副标题')
    top = _label(slide, 'Title', '\n'.join(lines), .87, (7.18-h)/2, 11.5, size, WHITE, True)
    if subtitle:
        _label(slide, 'Subtitle', subtitle, .91, top+.35, 11.2, 19, 'BCE6F6')


def _page(deck, title, footer):
    slide = _new(deck)
    lines = list(_wrap(title, WIDTH, 31))
    if len(lines) > 2:
        raise ValueError('幻灯片标题过长，请缩短标题再生成')
    top = _label(slide, 'Title', '\n'.join(lines), LEFT, .52, WIDTH, 31, INK, True)
    caption = next(_wrap(' '.join(footer.split()), 10.8, 11))
    _label(slide, 'Source', caption, LEFT, 6.97, 10.9, 11, MUTED)
    _label(slide, 'Page', f'{len(deck.slides):02d}', 11.84, 6.93, .7, 13, BLUE, True, PP_ALIGN.RIGHT)
    return slide, top


def _columns(deck, title, part, footer):
    """Only parallel options and short sequences get columns. Long entries use the full row."""
    items = part['paragraphs']
    layout = part.get('layout')
    if not layout:
        if re.search(r'对比|比较|差异|方案选择|对照|compare|versus', title, re.I):
            layout = 'compare'
        elif re.search(r'流程|步骤|操作顺序|steps|process', title, re.I):
            layout = 'steps'
    steps = layout == 'steps'
    if not ((steps and len(items) in (3, 4)) or (layout == 'compare' and len(items) == 2)):
        return False
    gap = .48
    w = (WIDTH + gap) / len(items) - gap
    pairs = [re.fullmatch(r'([^：:\n]+)(?:：|: )(.+)', text, re.S) for text in items]
    if not all(pairs):
        return False
    size = 20 if steps else 22
    # Keep short parallel statements together, avoiding a lone final character.
    short = max(_units(pair[2]) for pair in pairs)
    if short and short*(size-2) <= w*70:
        size = min(size, int(w*70/short))
    label_size = size+5
    content = []
    for pair in pairs:
        if _units(pair[1]) * label_size > w*67:
            return False
        lines = list(_wrap(pair[2], w, size, balance=True))
        if len(lines) > (5 if steps else 7):
            return False
        content.append((pair[1], '\n'.join(lines)))
    tallest = max(body.count('\n')+1 for _, body in content)
    height = (label_size + tallest*size)*1.31/72 + .25
    if steps:
        height += 42*1.31/72 + .3
    heading_bottom = .52 + len(list(_wrap(title, WIDTH, 31)))*31*1.31/72
    if height+.38 > 6.45-heading_bottom:
        return False
    slide, top = _page(deck, title, footer)
    top += max(.38, (6.45-top-height)/2)
    for index, (label, body) in enumerate(content):
        x = LEFT + (w+gap)*index
        y = top
        if steps:
            y = _label(slide, 'Step', f'{index+1:02d}', x, y, w, 42, BLUE, True) + .3
        y = _label(slide, 'Panel heading', label, x, y, w, label_size, INK if steps else BLUE, True)
        _label(slide, 'Detail', body, x, y+.25, w, size)
    return True


def _copy(deck, title, paragraphs, footer):
    """Use a side-by-side label and detail when the planner supplied both."""
    items = []
    for i, text in enumerate(paragraphs, 1):
        pair = re.fullmatch(r'([^：:\n]{2,14})(?:：|: )(.+)', text, re.S)
        name, body = pair.groups() if pair and _units(pair[1]) <= 9 else ('', text)
        size = 18 if name else 20
        lines = list(_wrap(body, 8.65 if name else 10.75, size, balance=True))
        for offset in range(0, len(lines), 8):
            portion = lines[offset:offset+8]
            items.append((i, name, '\n'.join(portion), size, len(portion)*size*1.31/72))
    start = 0
    while start < len(items):
        slide, top = _page(deck, title, footer)
        top += .48
        end, height = start, 0
        while end < len(items) and height + items[end][-1] + .28*(end-start) <= 6.42-top:
            height += items[end][-1]
            end += 1
        if end == start:
            raise ValueError('请把较长段落拆成多个要点')
        count = end - start
        gap = min(.85, (6.42-top-height) / max(1, count-1))
        top += min(.65, (6.42-top-height-gap*(count-1))*.42)
        for i, name, body, size, h in items[start:end]:
            if name:
                _label(slide, 'Panel heading', name, LEFT, top, 2.75, 19, BLUE, True)
                _label(slide, 'Detail', body, 3.84, top, 8.72, size)
            elif count == 1 and _units(body) < 53 and '\n' not in body:
                lead = '\n'.join(_wrap(body, 11, 28))
                _label(slide, 'Takeaway', lead, LEFT, top+.18, WIDTH, 28, BLUE, True)
            else:
                _label(slide, 'Point', f'{i:02d}', LEFT, top, .84, 19, BLUE, True)
                _label(slide, 'Detail', body, 1.74, top, 10.83, size)
            top += h + gap
        start = end


def _analysis(part):
    """Only compare a known measure. Never chart identifiers or infer missing totals."""
    names = [re.sub(r'\s+', '', h).lower() for h in part['headers']]
    rows = part['rows']
    group = _column(names, '类型', '类别', 'type')
    label = _column(names, '模块简称', '模块名称', '模块', '名称', '项目', '产品', '部门', '区域',
                    '类别', '地区', '团队', '小组', '分类', 'name', 'category', 'team', 'product')
    _, _, pending = progress_columns(names)
    title = part['heading']
    if group is not None and len({str(r[group]) for r in rows}) == 1 and SOURCE.fullmatch(title):
        short = str(rows[0][group]).strip()
        if short and _units(short) <= 12:
            title = short
    checks = discrepancies(names, rows)
    metric = pending if pending is not None else _column(
        names, '待处理数量', '数量', '件数', '次数', '销量', '订单数', '人数', 'count', 'quantity')
    if metric is None:
        candidates = [i for i, h in enumerate(names) if re.fullmatch(
            r'(?:销售额|营业额|销售收入|金额|成本|收入|支出|费用)(?:[（(](?:元|万元|亿元)[)）])?', h)]
        if len(candidates) == 1:
            metric = candidates[0]
    if metric is None or label is None or len(rows) < 2 or _units(title) > 23:
        return title, checks, None
    # A common column name isn't enough to compare e.g. dollars and euros.
    for j, header in enumerate(names):
        if header in ('单位', '计量单位', '币种', '货币', 'unit', 'currency') and len({r[j] for r in rows}) > 1:
            return title, checks, None
    if SOURCE.fullmatch(title) or not title:
        title = part['headers'][label]
    values = [_number(row[metric]) for row in rows]
    labels = [str(row[label]).strip() for row in rows]
    if (any(v is None or v < 0 or v >= 1e12 for v in values) or len(set(values)) < 2
            or (pending is not None and any(int(v) != v for v in values))
            or any(re.fullmatch(r'(总计|合计|小计|总数|grand total|total)', str(c).strip(), re.I)
                   for row in rows for c in row)
            or any(not s or _units(s) > 14 or re.search(r'合计|总计|小计|待核实|^total$', s, re.I) for s in labels)):
        return title, checks, None
    # Include the original row number for repeated names. Do not combine rows by name.
    seen = Counter(labels)
    order = sorted(range(len(rows)), key=values.__getitem__, reverse=True)
    ranked = [[f'{labels[i]}  (#{i+1})' if seen[labels[i]] > 1 else labels[i], values[i]] for i in order[:6]]
    return title, checks, (ranked, part['headers'][metric], sum(n > 0 for n in values), pending is not None)



class _ChartData(CategoryChartData):
    """Preserve untrusted labels as literal strings, including in Edit Data."""
    def __init__(self, headers, rows, source):
        super().__init__()
        self.headers, self.rows, self.source = headers, rows, source
        self.categories = [str(r[0]) for r in rows]
        for j, name in enumerate(headers[1:], 1):
            self.add_series(name, [r[j] for r in rows])

    @property
    def xlsx_blob(self):
        from io import BytesIO
        from xlsxwriter import Workbook
        out = BytesIO()
        with Workbook(out, {'in_memory': True}) as book:
            sheet = book.add_worksheet('Sheet1')
            sheet.set_column(0, len(self.headers)-1, 25)
            sheet.freeze_panes(1, 1)
            head = book.add_format({'bold': True, 'font_color': WHITE, 'bg_color': INK, 'font_name': FONT})
            body = book.add_format({'font_name': FONT})
            for col, label in enumerate(self.headers):
                sheet.write_string(0, col, label, head)
            for i, row in enumerate(self.rows, 1):
                sheet.write_string(i, 0, str(row[0]), body)
                for j, number in enumerate(row[1:], 1):
                    sheet.write_number(i, j, number, body)
            sheet.write_string(len(self.rows)+2, 0, self.source, body)
        return out.getvalue()


def _chart(slide, top, width, headers, rows, kind, source, ranked=False):
    horizontal = kind == 'bar' and len(rows) <= 10
    chart_type = (XL_CHART_TYPE.LINE_MARKERS if kind == 'line' else
                  XL_CHART_TYPE.BAR_CLUSTERED if horizontal else XL_CHART_TYPE.COLUMN_CLUSTERED)
    data = _ChartData(headers, rows, source)
    chart = slide.shapes.add_chart(chart_type, Inches(LEFT), Inches(top), Inches(width),
                                   Inches(6.24-top), data).chart
    chart.has_title = False
    chart.has_legend = len(headers) > 2
    if chart.has_legend:
        chart.legend.position = XL_LEGEND_POSITION.TOP
        chart.legend.include_in_layout = False
        _font(chart.legend.font, 13, TEXT)
    axis, category = chart.value_axis, chart.category_axis
    for ax in (category, axis):
        ax.major_tick_mark = ax.minor_tick_mark = XL_TICK_MARK.NONE
        ax.format.line.fill.background()
        _font(ax.tick_labels.font, 15 if ax == category and len(rows) <= 8 else 12, TEXT)
    if horizontal:
        category.reverse_order = True
    values = [n for row in rows for n in row[1:]]
    plot = chart.plots[0]
    show_values = len(values) <= 12 and min(values) >= 0 and max(values) > 0
    axis.has_major_gridlines = not (horizontal and show_values)
    if axis.has_major_gridlines:
        axis.major_gridlines.format.line.color.rgb = RGBColor.from_string('DBE4F0')
    if kind == 'bar':
        plot.gap_width = 85
        if min(values) >= 0:
            axis.minimum_scale = 0
    if show_values:
        axis.maximum_scale = max(values) * 1.22
        if horizontal:
            axis.visible = False
        plot.has_data_labels = True
        labels = plot.data_labels
        _font(labels.font, 15, INK, True)
        labels.show_value = True
        labels.show_legend_key = labels.show_category_name = labels.show_series_name = labels.show_percentage = False
        labels.position = XL_DATA_LABEL_POSITION.ABOVE if kind == 'line' else XL_DATA_LABEL_POSITION.OUTSIDE_END
        if all(n == int(n) for n in values):
            labels.number_format = '#,##0'
    for j, series in enumerate(plot.series):
        color = RGBColor.from_string(PALETTE[j % len(PALETTE)])
        if kind == 'line':
            series.smooth = False
            series.format.line.color.rgb = color
            series.format.line.width = Pt(3)
            series.marker.format.fill.solid()
            series.marker.format.fill.fore_color.rgb = color
        else:
            series.format.fill.solid()
            series.format.fill.fore_color.rgb = color
            if ranked:
                for i, point in enumerate(series.points):
                    if rows[i][1] < rows[0][1]:
                        point.format.fill.solid()
                        point.format.fill.fore_color.rgb = RGBColor.from_string('83B3F1')


def _review(slide, checks):
    if not checks:
        return
    note = next(iter(checks.values())) if len(checks) == 1 else f'{len(checks)} 行的完成与未完成数量之和与总数不符'
    _label(slide, 'Review', f'{note}，请核对原表。', LEFT, 6.59, WIDTH, 12, RED)


def _comparison(deck, part, name, checks, analysis):
    ranked, measure, count, pending = analysis
    total = len(part['rows'])
    name = name or measure
    title = (f'{name}单条记录最多有 {ranked[0][1]:,} 项未完成' if pending
             else f'{name}的{measure}对比' if name != measure else f'{measure}对比')
    footer = f"数据来源  {part['heading'] or name}"
    slide, top = _page(deck, title, footer)
    description = f'按{measure}从高到低排列'
    if len(ranked) < total:
        description += f'，展示前 {len(ranked)} 条记录'
    if any('(#' in label for label, _ in ranked):
        description += '，同名项用原表行号区分'
    top = _label(slide, 'Subtitle', description, LEFT, top+.16, WIDTH, 16, MUTED)
    top += .44
    _chart(slide, top, 8.05, ['项目', measure], ranked, 'bar', footer, True)
    if pending:
        caption, value, detail = '未完成记录占比', f'{count/total:.1%}', f'{count} 条未完成，共 {total} 条'
    else:
        caption, value = measure + '最高值', format(ranked[0][1], ',')
        if len(value) > 11:
            value = str(ranked[0][1])
        detail = ranked[0][0] if ranked[0][1] != ranked[1][1] else '多条记录并列'
    size = min(59, math.floor(231/_units(value)))
    y = top + (6.24-top)/2 - 1.12
    y = _label(slide, 'Measure', caption, 9.12, y, 3.45, 16, MUTED)
    y = _label(slide, 'Metric', value, 9.09, y+.06, 3.49, size, BLUE, True)
    _label(slide, 'Category', '\n'.join(_wrap(detail, 3.42, 17)), 9.12, y+.08, 3.45, 17, INK, True)
    _review(slide, checks)
    slide.notes_slide.notes_text_frame.text = (
        f'{footer}，共 {total} 条记录。图表按原表的“{measure}”列排序，同名项分开显示。'
        + ('未完成记录占比按该列大于零的记录数计算，分母是全部记录数。' if pending else '')
        + ''.join('\n'+note for note in list(checks.values())[:5]))


def _explicit_chart(deck, part, title, footer):
    points = part['paragraphs']
    short = '  '.join(points)
    together = _units(short) <= 45 and '\n' not in short
    slide, top = _page(deck, title, footer)
    if points and together:
        top = _label(slide, 'Subtitle', short, LEFT, top+.16, WIDTH, 17, MUTED)
    _chart(slide, top+.32, WIDTH, part['headers'], part['rows'], part['chart'], footer)
    if points and not together:
        _copy(deck, title, points, footer)


def _table(deck, part, title, checks, footer, appendix):
    headers, rows = part['headers'], part['rows']
    n = len(headers)
    if n > 10:
        raise ValueError('表格超过十列，请改用 Excel 或拆成多个表格')
    numeric = [bool(rows) and all(_number(r[j]) is not None for r in rows) for j in range(n)]
    weights = [min(24, max(5, _units(header)+1, *(_units(r[j]) for r in rows)))
               for j, header in enumerate(headers)]
    unit = (WIDTH - n*.43)/sum(weights)
    widths = [.43 + weight*unit for weight in weights]
    text = [[list(_wrap(v, w-.18, 13)) for v, w in zip(row, widths)] for row in [headers, *rows]]
    heights = [max(len(lines) for lines in row)*.24 + (.18 if not i else .11) for i, row in enumerate(text)]
    start = 0
    while True:
        heading = (f'附录    {title}明细' if appendix and not title.endswith('明细') else
                   f'附录    {title}' if appendix else title)
        slide, top = _page(deck, heading, footer)
        top += .35
        height, end = heights[0], start
        bottom = 6.48 if checks else 6.65
        while end < len(rows) and top+height+heights[end+1] <= bottom:
            height += heights[end+1]
            end += 1
        if top + height > bottom or (rows and end == start):
            raise ValueError('单行数据过长，请缩短表格内容或改用 Excel')
        # Balance the last two pages rather than leave just one or two records alone.
        if end < len(rows) and len(rows)-end < end-start:
            other = heights[0]+sum(heights[end+1:])
            while end-start > len(rows)-end+1 and top+other+heights[end] <= bottom:
                height -= heights[end]
                other += heights[end]
                end -= 1
        if len(rows) > end-start:
            source = next(_wrap(' '.join(footer.split()), 7, 11))
            slide.shapes[1].text_frame.paragraphs[0].text = f'{source}     第 {start+1}–{end} 行，共 {len(rows)} 行'
        extra = min(.09, (bottom-top-height)/max(1, end-start))
        grid = slide.shapes.add_table(end-start+1, n, Inches(LEFT), Inches(top), Inches(WIDTH),
                                      Inches(height)).table
        grid.first_row, grid.horz_banding = False, False
        for j, w in enumerate(widths):
            grid.columns[j].width = Inches(w)
        for i, original in enumerate([0, *range(start+1, end+1)]):
            grid.rows[i].height = Inches(heights[original]+(extra if i else 0))
            flag = original in checks
            for j, lines in enumerate(text[original]):
                cell = grid.cell(i, j)
                cell.margin_top = cell.margin_bottom = 0
                cell.margin_left = cell.margin_right = Inches(.08)
                cell.vertical_anchor = MSO_ANCHOR.MIDDLE
                cell.fill.solid()
                cell.fill.fore_color.rgb = RGBColor.from_string(
                    INK if not i else 'FFF1EA' if flag else 'F0F5FC' if i % 2 else WHITE)
                cell.text_frame.word_wrap = False
                p = cell.text_frame.paragraphs[0]
                p.text = '\v'.join(lines)
                p.alignment = PP_ALIGN.RIGHT if numeric[j] else PP_ALIGN.LEFT
                p.space_before = p.space_after = Pt(0)
                _font(p.font, 13, WHITE if not i else RED if flag else TEXT, not i)
        _review(slide, {k: v for k, v in checks.items() if start < k <= end})
        if end == len(rows):
            break
        start = end


def write(doc, out):
    deck = Presentation()
    deck.slide_width, deck.slide_height = Inches(40/3), Inches(7.5)
    deck.core_properties.title = doc['title']
    _cover(deck, doc)
    details, narrative = [], []
    for part in doc['sections']:
        if part['chart']:
            narrative.append(part)
            continue
        if part['paragraphs']:
            narrative.append(part)
        if part['headers']:
            title, checks, analysis = _analysis(part)
            if analysis:
                _comparison(deck, part, title, checks, analysis)
            details.append((part, title or doc['title'], checks, bool(analysis)))
    for part in narrative:
        heading = part['heading'] or doc['title']
        first = len(deck.slides)
        if part['chart']:
            _explicit_chart(deck, part, heading, doc['title'])
        elif not _columns(deck, heading, part, doc['title']):
            _copy(deck, heading, part['paragraphs'], doc['title'])
        if part.get('notes'):
            deck.slides[first].notes_slide.notes_text_frame.text = part['notes']
    for part, title, checks, compared in details:
        footer = part['heading'] if SOURCE.fullmatch(part['heading']) else doc['title']
        _table(deck, part, title, checks, footer, compared or bool(narrative))
    deck.save(out)
    out.seek(0)
    saved = Presentation(out)
    if len(saved.slides) != len(deck.slides):
        raise ValueError('演示文稿校验失败')
    for page, slide in enumerate(saved.slides, 1):
        for shape in slide.shapes:
            # Allow a rounding difference when PowerPoint sums individual column widths.
            if (shape.left < 0 or shape.top < 0 or shape.left + shape.width > saved.slide_width + 20
                    or shape.top + shape.height > saved.slide_height + 20):
                raise ValueError(f'第 {page} 页内容超出页面，请拆分该页后重试')
