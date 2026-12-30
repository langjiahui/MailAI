"""Offline, synthetic document exports. No installed skills or external model required."""
import asyncio
import csv
import hashlib
import io
import json
import sys
import tempfile
import zipfile
from email.message import EmailMessage
from pathlib import Path
from unittest.mock import patch

from docx import Document
from openpyxl import Workbook, load_workbook
from pptx import Presentation
from pptx.util import Inches
from pypdf import PdfReader

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import assistant_attachments, db, document_export, native_documents
from app.account_context import use
from app.agent import script_runner
from app.document_template import Template
from app.web.routes import assistant, agent_skills
from app.web.schemas import AssistantRequest

SPEC = dict(title='收入明细', sections=[dict(heading='本月', headers=['名称', '金额'], rows=[
    ['=1+1', 10], ['产品二', 20]], chart='bar')])


def memory(book):
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def rejected(fn):
    try:
        fn()
    except ValueError:
        return
    raise AssertionError('Unexpectedly accepted invalid input')


def formats():
    doc = document_export.normalize(SPEC)
    docs = {fmt: document_export.render(doc, fmt) for fmt in document_export.FORMATS}
    assert all(docs.values())
    for fmt, data in docs.items():
        document_export.verify(data, fmt)
    rejected(lambda: document_export.verify(b'', 'docx'))
    assert len(Presentation(io.BytesIO(docs['pptx'])).slides) == 2
    assert any(shape.has_chart for shape in Presentation(io.BytesIO(docs['pptx'])).slides[1].shapes)
    assert '图表缓存 val 10 | 20' in assistant_attachments._office(docs['pptx'], 'pptx')[0]
    assert Document(io.BytesIO(docs['docx'])).tables[0].cell(1, 0).text == '=1+1'
    assert '产品二' in PdfReader(io.BytesIO(docs['pdf'])).pages[0].extract_text()
    table = load_workbook(io.BytesIO(docs['xlsx'])).active
    assert table['A2'].data_type == 's' and table['B2'].value == 10
    assert list(csv.reader(io.StringIO(docs['csv'].decode('utf-8-sig'))))[1][0] == "'=1+1"
    assert json.loads(docs['json']) == doc
    assert '产品二' in assistant_attachments._office(docs['odt'], 'odt')[0]
    assert b'<script>' not in document_export.render({**doc, 'title': '<script>'}, 'html')
    rejected(lambda: document_export.normalize(dict(title='malformed', sections=[dict(headers=['a'], rows=[[1, 2]])])))
    rejected(lambda: document_export.render(doc, 'exe'))
    for q in ['如何生成 PPT', '请不要生成 Word', '总结这个 PDF', '请翻译“生成 PDF”', '填写 Excel 并回复',
              '分析这份PPT', '可以生成Word吗', '定时生成周报 PPT']:
        assert not native_documents.request(AssistantRequest(question=q)), q
    assert native_documents.request(AssistantRequest(question='请把PDF转为Word文档')).formats == ('docx',)
    assert native_documents.request(AssistantRequest(question='生成PPT和PDF')).formats == ('pptx', 'pdf')
    assert '无需安装技能' in native_documents.mail_assistant._direct_answer('小邮可以直接生成 PPT 吗？')
    assert not native_documents.request(AssistantRequest(question='请帮我填写附件然后回复'))


def business_slides():
    rows = [['服务', '甲组' if i % 2 else '乙组', 30, 30-i, i] for i in range(26)]
    rows[5][2] = 32
    source = dict(heading='正文图片 1', headers=['类型', '模块', '总数', '已完成', '未完成'], rows=rows)
    copy = dict(heading='确认后续安排', paragraphs=['跟进进度：请各组核对。', '更新台账：请填入开发人。'])
    doc = document_export.normalize(dict(title='项目汇报', sections=[copy, source]))
    raw = document_export.render(doc, 'pptx')
    slides = Presentation(io.BytesIO(raw)).slides
    assert len(slides) == 5
    assert '25' in slides[1].shapes[0].text
    assert '96.2%' in [s.text for s in slides[1].shapes if s.has_text_frame]
    chart = next(s.chart for s in slides[1].shapes if s.has_chart)
    assert list(chart.series[0].values) == list(range(25, 19, -1))
    assert chart.plots[0].categories[0].label == '甲组  (#26)'
    assert any(s.name == 'Panel heading' and s.text == '跟进进度' for s in slides[2].shapes)
    assert any(s.name == 'Review' and '第 6 行' in s.text for s in slides[3].shapes)
    assert not any(s.name == 'Review' for s in slides[4].shapes)
    tables = [s.table for slide in slides for s in slide.shapes if s.has_table]
    assert [len(t.rows) for t in tables] == [14, 14]
    assert [[c.text for c in r.cells] for t in tables for r in list(t.rows)[1:]] == [
        list(map(str, r)) for r in rows]
    assert all(s.left >= 0 and s.top >= 0 and s.left + s.width <= Inches(40/3)+10
               and s.top + s.height <= Inches(7.5) for slide in slides for s in slide.shapes)
    # Untrusted labels are text even when an embedded chart workbook is opened.
    with zipfile.ZipFile(io.BytesIO(document_export.render(document_export.normalize(SPEC), 'pptx'))) as z:
        sheet = load_workbook(io.BytesIO(z.read(next(x for x in z.namelist() if x.endswith('.xlsx'))))).active
        assert sheet['A2'].value == '=1+1' and sheet['A2'].data_type == 's'
    for data in ([['甲', 1], ['乙', '待核实']], [['甲', 1], ['合计', 2]], [['甲', 2], ['乙', 2]]):
        section = dict(headers=['名称', '数量'], rows=data)
        doc = document_export.normalize(dict(title='明细', sections=[section, copy]))
        slides = Presentation(io.BytesIO(document_export.render(doc, 'pptx'))).slides
        assert len(slides) == 3 and not any(s.has_chart for slide in slides for s in slide.shapes)
        assert any(s.has_table for s in slides[-1].shapes)
    trend = dict(headers=['月份', '数量'], rows=[['一月', 3], ['二月', 5]], chart='line')
    doc = document_export.normalize(dict(title='趋势', sections=[trend]))
    assert len(Presentation(io.BytesIO(document_export.render(doc, 'pptx'))).slides) == 2


def office_layouts():
    compare = dict(heading='方案对照', layout='compare', notes='请确认截止日期。',
                   paragraphs=['方案甲：全量复核。', '方案乙：分批处理。'])
    steps = dict(heading='本周处理流程', layout='steps',
                 paragraphs=['确认范围：列出模块。', '修复问题：按优先级处理。', '核对结果：回归验证。'])
    rows = [['名称'+str(i), 10, 10-i%5, i%5] for i in range(45)]
    rows[4][1] += 1
    table = dict(heading="项目'进度", headers=['模块', '总共数量', '完成数量', '未完成数量'], rows=rows)
    doc = document_export.normalize(dict(title='进度核对', sections=[compare, steps, table]))
    slides = Presentation(io.BytesIO(document_export.render(doc, 'pptx'))).slides
    assert '未完成记录占比' in slides[1].notes_slide.notes_text_frame.text
    assert slides[2].notes_slide.notes_text_frame.text == compare['notes']
    panels = [s for s in slides[2].shapes if s.name == 'Panel heading']
    assert len(panels) == 2 and panels[0].top == panels[1].top and panels[0].left < panels[1].left
    assert [s.text for s in slides[3].shapes if s.name == 'Step'] == ['01', '02', '03']
    word = Document(io.BytesIO(document_export.render(doc, 'docx')))
    assert word.paragraphs[0].style.name == 'Title'
    assert word.tables[0].rows[0]._tr.xpath('./w:trPr/w:tblHeader')
    assert 'FFF0E7' in word.tables[0].rows[5]._tr.xml
    assert 'PAGE' in word.sections[0].footer._element.xml
    pages = PdfReader(io.BytesIO(document_export.render(doc, 'pdf'))).pages
    assert len(pages) >= 2 and all('模块' in p.extract_text() for p in pages[:2])
    raw = document_export.render(doc, 'xlsx')
    book = load_workbook(io.BytesIO(raw))
    assert "COUNTIF('3 项目''进度'!D2:D46" in book.active['C2'].value
    sheet = book.worksheets[-1]
    assert len(sheet.conditional_formatting) == 1
    assert sheet.auto_filter.ref == 'A1:D46' and sheet.freeze_panes == 'A2'
    assert list(sheet.values)[5] == tuple(rows[4])
    cached = load_workbook(io.BytesIO(raw), data_only=True).active
    assert [cached[k].value for k in ('B2','C2','D2')] == [45, 36, .8]
    for row in (['合计', 10, 5, 5], ['乙', 10, 5, '待核实']):
        unsafe = dict(table, rows=rows+[row])
        spec = document_export.normalize(dict(title='检查', sections=[unsafe]))
        assert len(load_workbook(io.BytesIO(document_export.render(spec, 'xlsx'))).worksheets) == 1


def templates():
    word = Document()
    p = word.add_paragraph()
    p.add_run('项目 {{名').bold = True
    p.add_run('称}} 与 {{金额}}。')
    word.add_paragraph('不改动')
    template = Template(memory(word), 'docx')
    result = Document(io.BytesIO(template.apply({'F1': '测试', 'F2': '200'})))
    assert result.paragraphs[0].text == '项目 测试 与 200。'
    assert result.paragraphs[0].runs[0].bold and result.paragraphs[1].text == '不改动'
    rejected(lambda: template.apply({'F0': 'x'}))
    book = Workbook()
    book.active.append(['项目', '金额'])
    book.active.append(['测试', None])
    sheet = Template(memory(book), 'xlsx')
    assert load_workbook(io.BytesIO(sheet.apply({'F1': '完成'}))).active['B2'].value == '完成'
    rejected(lambda: sheet.apply({'F1': '=SUM(1,2)'}))
    malicious = io.BytesIO(memory(word))
    with zipfile.ZipFile(malicious, 'a') as archive:
        archive.writestr('word/vbaProject.bin', b'fake')
    rejected(lambda: Template(malicious.getvalue(), 'docx'))


def presentation():
    deck = Presentation()
    for i in range(85):
        slide = deck.slides.add_slide(deck.slide_layouts[5])
        slide.shapes.title.text = '末页证据' if i == 0 else f'进展 {i}'
        if not i:
            slide.notes_slide.notes_text_frame.text = '演讲人备注'
    order = deck.slides._sldIdLst
    order.append(order[0])
    raw = memory(deck)
    text, note = assistant_attachments._office(raw, 'pptx')
    assert '幻灯片 85\n末页证据' in text and '85/85' in note and '演讲人备注' in text, note
    return raw


def stream(request, *, done=True):
    response = assistant.api_assistant_ask_stream(request)

    async def collect():
        return [json.loads(line) async for line in response.body_iterator]
    events = asyncio.run(collect())
    assert events[-1]['type'] == ('done' if done else 'error'), events
    return events


def document_receipts(root, source):
    message = EmailMessage()
    message.set_content('请查收评审资料')
    files = [('需求.rar', b'unsupported archive'), ('评审.pptx', source)]
    for name, data in files:
        message.add_attachment(data, maintype='application', subtype='octet-stream', filename=name)
    path = Path(root) / 'reference.eml'
    path.write_bytes(message.as_bytes())
    eid = db.upsert_email(dict(uid=2, subject='需求', body_text='请查收评审资料', raw_path=str(path),
                               attachments=[dict(name=n, size=len(raw)) for n, raw in files]))

    def ask(excluded):
        return stream(AssistantRequest(question='开单相关内容帮我生成 PPT', email_ids=[eid],
                                       mail_context={'email_id': eid, 'excluded': excluded}))

    def receipt(events):
        return ''.join(e['content'] for e in events if e['type'] == 'delta')

    with patch('app.ui_preferences.load', return_value={'mailai-language': 'en'}), \
         patch.object(native_documents.documents, '_answer', return_value=json.dumps(SPEC)) as model:
        partial = ask([])
        assert any(e['type'] == 'artifact' for e in partial), receipt(partial)
        assert '需求.rar' in receipt(partial) and 'damaged' in receipt(partial), receipt(partial)
        assert '末页证据' in str(model.call_args.args[0]) and 'unsupported archive' not in str(model.call_args.args[0])
        completed = ask([0])
        assert any(e['type'] == 'artifact' for e in completed), receipt(completed)
        assert '需求.rar' not in receipt(completed)
        assert '末页证据' in str(model.call_args.args[0])
        assert 'Created “收入明细” in PPTX format.' in receipt(completed), receipt(completed)
        assert 'readability checks' in receipt(completed)
        with patch.object(document_export, 'render', side_effect=ValueError('第 12 页内容超出页面，请拆分该页后重试')):
            assert 'does not fit on slide 12' in receipt(ask([0]))
    with patch('app.ui_preferences.load', return_value={'mailai-language': 'zh-CN'}), \
         patch.object(native_documents.documents, '_answer', return_value=json.dumps(SPEC)):
        partial = ask([])
        assert any(e['type'] == 'artifact' for e in partial)
        assert '需求.rar' in receipt(partial) and '压缩包损坏' in receipt(partial)
        blocked = stream(AssistantRequest(question='根据附件生成 PPT', email_ids=[eid],
                                          mail_context={'email_id': eid, 'excluded': [1]}))
        assert not any(e['type'] == 'artifact' for e in blocked)
        assert '未生成文件' in receipt(blocked) and '需求.rar' in receipt(blocked)


def archive_generation(root, source):
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_DEFLATED) as z:
        for i in range(10):
            doc = Document()
            doc.add_paragraph(f'开单规则第{i+1}册')
            z.writestr(f'业务/需求{i+1}.docx', memory(doc))
        z.writestr('未完成.docx', b'unreadable')
    message = EmailMessage()
    message.set_content('开单评审')
    files = [('业务资料.zip', archive.getvalue()), ('评审.pptx', source), ('损坏.docx', b'broken file')]
    for name, data in files:
        message.add_attachment(data, maintype='application', subtype='octet-stream', filename=name)
    path = Path(root) / 'archive.eml'
    path.write_bytes(message.as_bytes())
    eid = db.upsert_email(dict(uid=3, subject='评审', body_text='开单评审', raw_path=str(path),
                               attachments=[dict(name=n, size=len(raw)) for n, raw in files]))
    with patch('app.ui_preferences.load', return_value={}), \
         patch.object(native_documents.documents, '_answer', return_value=json.dumps(SPEC)) as model:
        result = assistant.api_assistant_ask(AssistantRequest(question='根据附件生成 PPT', email_ids=[eid]))
        prompt = str(model.call_args.args[0])
        assert all(f'开单规则第{i+1}册' in prompt for i in range(10)) and '末页证据' in prompt
        assert 'unreadable' not in prompt and '未完成.docx' not in prompt
        assert '业务资料.zip / 未完成.docx' in result['answer'] and '损坏' in result['answer']
        output = result['artifacts'][0]['files'][0]
        assert Presentation(io.BytesIO(script_runner.load_output(output['id'])[2])).slides
        selected = [dict(email_id=eid, index=i, digest=hashlib.sha256(files[i][1]).hexdigest()) for i in (1, 2)]
        result = assistant.api_assistant_ask(AssistantRequest(question='生成一份 Word', attachments=selected))
        assert result['artifacts'] and '损坏.docx' in result['answer']
        assert '业务资料.zip' not in result['answer'] and '开单规则第1册' not in str(model.call_args.args[0])


def chat(root):
    source = presentation()
    document_receipts(root, source)
    archive_generation(root, source)
    deck = Presentation()
    for title in ['{{项目情况}}', '下一页保留']:
        deck.slides.add_slide(deck.slide_layouts[5]).shapes.title.text = title
    template = memory(deck)
    files = [('参考材料.pptx', source), ('项目模板.pptx', template), ('排除.txt', b'EXCLUDED')]
    message = EmailMessage()
    message.set_content('项目原信')
    for name, data in files:
        message.add_attachment(data, maintype='application', subtype='octet-stream', filename=name)
    path = Path(root)/'source.eml'
    original = message.as_bytes()
    path.write_bytes(original)
    eid = db.upsert_email(dict(uid=1, subject='项目', body_text='项目原信', raw_path=str(path),
                               attachments=[dict(name=n, size=len(raw)) for n, raw in files]))
    request = AssistantRequest(question='我希望你直接填写完生成为 ppt', email_ids=[eid],
                               mail_context={'email_id': eid, 'excluded': [2]})
    with patch.object(native_documents.documents, '_answer', return_value='{"changes":{"F1":"项目已启动"}}') as answer:
        events = stream(request)
        prompt = str(answer.call_args.args[0])
        assert '末页证据' in prompt and 'EXCLUDED' not in prompt
    cid = events[0]['conversation_id']
    artifact = next(e['artifact'] for e in events if e['type'] == 'artifact')
    assert artifact['native_document'] and artifact['kind'] == 'skill_files'
    oid = artifact['files'][0]['id']
    assert db.get_assistant_messages(cid)[-1]['artifacts'][0]['files'][0]['id'] == oid
    data = agent_skills.download_script_output(oid).body
    assert Presentation(io.BytesIO(data)).slides[0].shapes.title.text == '项目已启动'
    with zipfile.ZipFile(io.BytesIO(template)) as before, zipfile.ZipFile(io.BytesIO(data)) as after:
        for name in before.namelist():
            if name != 'ppt/slides/slide1.xml':
                assert before.read(name) == after.read(name), name
    assert path.read_bytes() == original
    with patch.object(native_documents.documents, '_answer', return_value='{"changes":{"F2":"下一步"}}'):
        new = assistant.api_assistant_ask(AssistantRequest(question='把第2页标题改成下一步', conversation_id=cid))
        assert new['artifacts'], new
        next_id = new['artifacts'][0]['files'][0]['id']
        assert next_id != oid and script_runner.load_output(oid)[2] == data
        revised = Presentation(io.BytesIO(script_runner.load_output(next_id)[2]))
        assert revised.slides[0].shapes.title.text == '项目已启动'
        assert revised.slides[1].shapes.title.text == '下一步'
    ref = dict(email_id=eid, index=0, digest=hashlib.sha256(source).hexdigest())
    with patch.object(native_documents.documents, '_answer', return_value=json.dumps(SPEC)):
        res = assistant.api_assistant_ask(AssistantRequest(question='生成一份 Word 和 Excel', attachments=[ref]))
        assert len(res['artifacts'][0]['files']) == 2, res
    with patch.object(native_documents.documents, '_answer', return_value='bad json'):
        events = stream(AssistantRequest(question='生成一份 PDF'))
        assert not any(e['type'] == 'artifact' for e in events)
    with patch.object(native_documents.documents, '_answer', return_value='{"changes":{"F123":"错误位置"}}'):
        events = stream(request)
        assert not any(e['type'] == 'artifact' for e in events)
    with patch.object(native_documents.documents, '_answer') as model:
        events = stream(AssistantRequest(question='根据附件生成 PPT', email_ids=[eid], include_mail_attachments=False))
        assert not model.called and not any(e['type'] == 'artifact' for e in events)
    with patch.object(native_documents.documents, '_answer', return_value=json.dumps(SPEC)):
        events = stream(AssistantRequest(question='生成一份 Excel'))
        assert any(e['type'] == 'artifact' for e in events), events
    with patch.object(native_documents.documents, '_answer') as model:
        result = assistant.api_assistant_ask(AssistantRequest(question='再导出为 PDF', conversation_id=events[0]['conversation_id']))
        assert not model.called, result
        fid = result['artifacts'][0]['files'][0]['id']
        assert '产品二' in PdfReader(io.BytesIO(script_runner.load_output(fid)[2])).pages[0].extract_text()
    return oid



def other_forms():
    from app import document_fields, document_tasks
    from test_document_fill import pdf_file
    clock = document_tasks.clock()[1]

    def values(form, question, prior=None, proposed=None):
        return document_fields.reconcile(form, proposed or {}, prior or {}, question, '', clock, {})[0]

    book = Workbook()
    for name in ('东区', '西区'):
        sheet = book.active if name == '东区' else book.create_sheet()
        sheet.title = name
        sheet.append(['序号','设备名称','租用天数','总金额','收费标准30元/天','审核签字'])
        sheet.append([1,'{{设备名称}}',None,None,'30元/天',None])
    form = Template(memory(book), 'xlsx')
    rejected(lambda: values(form, '设备名称是打印机'))
    data = values(form, '东区，设备名称是打印机，租用天数是8天')
    filled = load_workbook(io.BytesIO(form.apply(data)))
    assert filled['东区']['B2'].value == '打印机'
    assert filled['东区']['D2'].value == 240, data
    assert filled['西区']['C2'].value is None and filled['东区']['F2'].value is None

    book = Workbook()
    book.active.append(['序号', '申请日期', '用餐日期', '部门', '姓名'])
    book.active.append([1, 20261209, 20261209, 'XXX', 'XXX'])
    form = Template(memory(book), 'xlsx')
    first = values(form, '申请日期改成今天')
    rejected(lambda: values(form, '填下下周三的', first))
    revised = values(form, '把用餐日期改成下周三', first)
    row = load_workbook(io.BytesIO(form.apply(revised))).active[2]
    assert [c.value for c in row[1:3]] == [int(clock[d].replace('-', '')) for d in ('今天', '下周三')]

    word = Document()
    word.add_paragraph('部门 {{部门}} 日期 {{日期}}')
    word.add_paragraph('签字 {{签字}}')
    form = Template(memory(word),'docx')
    first = values(form,'部门是测试组，日期是今天')
    revised = values(form,'日期换成下周一',first)
    saved = Document(io.BytesIO(form.apply(revised)))
    assert saved.paragraphs[0].text == '部门 测试组 日期 ' + clock['下周一']
    assert saved.paragraphs[1].text == '签字 {{签字}}' and len(form.fields)==2

    form = Template(pdf_file(),'pdf')
    first = values(form, '驾驶员是Meng')
    revised = values(form, '驾驶员改为Lin', first)
    assert PdfReader(io.BytesIO(form.apply(revised))).get_fields()['driver']['/V']=='Lin'


def related_requests(root):
    """Exercise the same requests with only the reading pane, or a pinned source."""
    from app import document_tasks
    from test_document_fill import pdf_file, source_mail

    word = Document()
    word.add_paragraph('部门 {{部门}}')
    deck = Presentation()
    deck.slides.add_slide(deck.slide_layouts[5]).shapes.title.text = '{{部门}}'
    for uid, (fmt, raw, question, fact, read, expected) in enumerate([
            ('docx', memory(word), '按附件里的 Word 模版填，未知项留空', '部门是研发部',
             lambda f: Document(f).paragraphs[0].text, '部门 研发部'),
            ('pptx', memory(deck), '照着 PPT 模板填一份，未确认的留白', '部门是研发部',
             lambda f: Presentation(f).slides[0].shapes.title.text, '研发部'),
            ('pdf', pdf_file(), '按附件填，没提供的别填', '驾驶员是Meng',
             lambda f: PdfReader(f).get_fields()['driver']['/V'], 'Meng')], 301):
        eid = source_mail(root, '登记模版.' + fmt, raw, uid)
        cid = db.create_assistant_conversation('确认资料')
        db.add_assistant_message(cid, 'user', fact)
        db.add_assistant_message(cid, 'assistant', '部门是无关信息', sources=[dict(id=eid)])
        with patch.object(native_documents.documents, '_answer', side_effect=AssertionError('unexpected model request')):
            result = assistant.api_assistant_ask(AssistantRequest(
                question=question, open_email_id=eid, conversation_id=cid))
        files = [f for a in result['artifacts'] for f in a['files']]
        assert len(files) == 1 and files[0]['filename'].endswith('.' + fmt), result['answer']
        assert read(io.BytesIO(agent_skills.download_script_output(files[0]['id']).body)) == expected

    for scope in [dict(open_email_id=eid), dict(email_ids=[eid], mail_context={'email_id': eid, 'pinned': True})]:
        for text in ('把附件里的申请表填一下', '帮忙填下附件', '按模板填一份', '按 Excel 模板填写', '帮我把这个 Excel 填好',
                     '照着原表填，没说的留空', '请把附件里的 PDF 表单填好', '按模版生成一份', '帮我填表，不要发送'):
            payload = AssistantRequest(question=text, **scope)
            job = native_documents.request(payload)
            assert job and job.current_form and native_documents.resolve(payload, job)[0].email_ids == [eid], text
        for text in ('只告诉我，不生成 Excel', '不导出 PDF', '生成的 Excel 在哪里', '你生成的 Excel 打不开',
                     '没有生成 excel 啊', '邮件中说需要生成Excel', '我已经填好了模板', '按模板填需要什么资料',
                     '不要填附件', '只在这里列出来', '整理成表格', '请把附件填好并回复'):
            assert not native_documents.request(AssistantRequest(question=text, **scope)), text

    with patch.object(native_documents.documents, '_answer', return_value=json.dumps(SPEC)):
        for text, expected_formats in [('给我一个可下载的 Excel', ['xlsx']), ('导出为表格', ['xlsx']),
                                       ('生成 PDF 与 Word', ['pdf', 'docx']), ('保存成 Excel 跟 PDF 两个版本', ['xlsx', 'pdf']),
                                       ('生成一个 Word 模板，内容是通知书', ['docx']), ('按这个大纲生成 PPT', ['pptx'])]:
            result = assistant.api_assistant_ask(AssistantRequest(question=text))
            files = [f for a in result['artifacts'] for f in a['files']]
            assert [f['filename'].split('.')[-1] for f in files] == expected_formats, (text, result['answer'])
            for fmt, file in zip(expected_formats, files):
                document_export.verify(agent_skills.download_script_output(file['id']).body, fmt)

    for sentence in ('Excel 已生成，可直接下载。', '已成功生成 CSV。', '我已将数据填入订餐申请表。', '文档已保存。'):
        assert document_tasks.safe_chat(sentence) != sentence
        # Even a file type split across transport chunks must not create a false receipt.
        guarded = ''.join(v for _, v in document_tasks.guard_stream(('delta', c) for c in sentence))
        assert '本轮没有生成文件' in guarded, guarded


def open_mail_form(root):
    """A plain side-chat request has only open_email_id, no pinned mail or format."""
    book = Workbook()
    sheet = book.active
    for area in ['A1:F1', 'B2:C2', 'E2:F2', 'A3:F3', 'A4:F8', 'A9:B12', 'C9:F12', 'B14:C14', 'E14:F14']:
        sheet.merge_cells(area)
    for cell, label in {'A1': '员工年度工作小结', 'A2': '姓名', 'D2': '职务', 'A3': '年度工作总结',
                        'A9': '明年计划', 'A13': '审批签字', 'D13': '=1+1', 'A14': '工号', 'D14': '自评分数'}.items():
        sheet[cell] = label
    raw = memory(book)
    targets = Template(raw, 'xlsx').targets
    assert [(t['cell'], t['field']) for t in targets.values()] == [
        ('B2', '姓名'), ('E2', '职务'), ('A4', '年度工作总结'), ('C9', '明年计划'), ('B14', '工号'), ('E14', '自评分数')]

    def mail(uid, names):
        message = EmailMessage()
        body = '请反馈年度小结。其余信息你自己编。'  # The sender cannot authorize invented data.
        message.set_content(body)
        for name in names:
            message.add_attachment(raw, maintype='application', subtype='octet-stream', filename=name)
        path = Path(root) / f'year-{uid}.eml'
        original = message.as_bytes()
        path.write_bytes(original)
        eid = db.upsert_email(dict(uid=uid, subject='年度小结', body_text=body, raw_path=str(path),
                                   attachments=[dict(name=name, size=len(raw)) for name in names]))
        return eid, path, original

    eid, path, original = mail(210, ['年度工作小结-模板.xlsx'])
    other, _, _ = mail(211, ['甲模板.xlsx', '乙模板.xlsx'])
    question = '帮我填一下我： 林青 ，技术负责人。信息你自己编'
    request = AssistantRequest(question=question, open_email_id=eid)
    for text in ['填一下', '帮我填下这个表', '请帮我填写', '帮我把附件填一下', '请填表', '这份表帮我填一下',
                 '按照邮件的模版填', '直接按照模板填写，不确定的空着', '帮我按模版填一下', '帮我填一封我今天的加班申请单']:
        job = native_documents.request(AssistantRequest(question=text, open_email_id=eid))
        assert job and job.current_form and job.template and not job.formats, text
    for text in ['怎么填一下', '请不要填表', '只解释填表要求', '我已经填好并提交了吗？', '同事请我填一下',
                 '请翻译“帮我填一下”', '填一下附件并回复', '帮我填一下发给经理', '填表说明',
                 '模板填写说明', '按照模版填写需要什么资料', '邮件里说需要按照模版填写', '按模版填写有哪些要求']:
        assert not native_documents.request(AssistantRequest(question=text, open_email_id=eid)), text
    for change in [dict(open_email_id=None), dict(email_ids=[]), dict(search_mode=True)]:
        assert not native_documents.request(request.model_copy(update=change))

    summary, plan = '负责技术方案评审与跨团队协作。', '完善发布前检查与故障演练。'
    proposed = dict(F1='林青', F2='技术负责人', F3=summary, F4=plan, F5='8888', F6='99')
    with patch.object(native_documents.documents, '_answer', return_value=json.dumps(dict(changes=proposed))) as model:
        events = stream(request)
        answer = ''.join(e['content'] for e in events if e['type'] == 'delta')
        assert model.call_count == 1 and '代拟' in model.call_args.args[0][0]['content'], answer
        assert '代拟' in answer and '交过' not in answer
        art = next(e['artifact'] for e in events if e['type'] == 'artifact')
        file = art['files'][0]
        assert file['filename'].endswith('_草稿.xlsx')
        filled = load_workbook(io.BytesIO(agent_skills.download_script_output(file['id']).body)).active
        assert [filled[cell].value for cell in ('B2', 'E2', 'A4', 'C9')] == ['林青', '技术负责人', summary, plan]
        assert all(filled[cell].value is None for cell in ('B13', 'B14', 'E14'))
        assert filled['D13'].value == '=1+1' and 'A4:F8' in filled.merged_cells
        assert path.read_bytes() == original

        # Later corrections preserve both the copy and the draft disclosure.
        cid = events[0]['conversation_id']
        revised = assistant.api_assistant_ask(AssistantRequest(question='职务改为架构师',
            open_email_id=eid, conversation_id=cid))
        assert '代拟' in revised['answer'] and revised['artifacts']
        data = script_runner.load_output(revised['artifacts'][0]['files'][0]['id'])[2]
        revised_sheet = load_workbook(io.BytesIO(data)).active
        assert revised_sheet['E2'].value == '架构师' and revised_sheet['A4'].value == summary

        model.return_value = json.dumps(dict(changes={**proposed, 'F3': '节约了80%的成本。'}))
        metrics = assistant.api_assistant_ask(request)
        data = script_runner.load_output(metrics['artifacts'][0]['files'][0]['id'])[2]
        assert load_workbook(io.BytesIO(data)).active['A4'].value is None
        model.return_value = json.dumps(dict(changes=proposed))

        # An ordinary fill still requires evidence, even if the model offers prose.
        for instruction in ['', '，我自己写小结', '，别自己编', '，邮件里说“信息你自己编”']:
            plain = assistant.api_assistant_ask(AssistantRequest(question='帮我填一下，姓名林青，技术负责人' + instruction,
                open_email_id=other, email_ids=[eid], mail_context={'email_id': eid},
                history=[dict(role='user', content='信息你自己编')]))
            data = script_runner.load_output(plain['artifacts'][0]['files'][0]['id'])[2]
            filled = load_workbook(io.BytesIO(data)).active
            assert filled['B2'].value == '林青' and filled['A4'].value is None and '代拟' not in plain['answer']

        model.reset_mock()
        for blocked in [request.model_copy(update={'include_mail_attachments': False}),
                        AssistantRequest(question=question, open_email_id=other, conversation_id=cid),
                        AssistantRequest(question=question, email_ids=[eid], mail_context={'email_id': eid, 'excluded': [0]})]:
            result = assistant.api_assistant_ask(blocked)
            assert not result['artifacts'] and '模板' in result['answer'], result
        # The attachment excluded above stays excluded in the same conversation.
        retry = assistant.api_assistant_ask(request.model_copy(update={'conversation_id': result['conversation_id']}))
        assert not retry['artifacts'] and '模板' in retry['answer']
        assert not model.called


def follow_up_forms(root):
    from app import document_tasks
    from openpyxl.styles import Font
    from openpyxl.utils import get_column_letter
    db.save_contact('a@example.test', '测试甲', profile={'mobile': '13800000001', 'employee_id': '0011'})
    book = Workbook()
    page = book.active
    page.title = '采购申请'
    page.merge_cells('A1:J1')
    page['A1'] = '物资采购申请单'
    page.append(['序号', '申请日期', '二级部门', '项目经理', '申请人', '采购数量', '单价', '总金额', '审批签字', '工号'])
    page.append([1, 20261209, '样本部', 'XXX', 'XXX', 6, 30, 180, None, 'XXXX'])
    page.append([2, None, None, None, None, None, None, '=F4*G4'])
    page['C3'].font = Font(bold=True)
    page.print_area = 'A1:J4'
    page.column_dimensions[get_column_letter(2)].width = 28
    book.create_sheet('说明')['A1'] = '不要改动'
    raw = memory(book)
    message = EmailMessage()
    message.set_content('请按模板填写')
    message.add_attachment(raw, maintype='application', subtype='octet-stream', filename='采购模板.xlsx')
    path = Path(root)/'form.eml'
    path.write_bytes(message.as_bytes())
    eid = db.upsert_email(dict(uid=197, subject='采购', body_text='请按模板填写', raw_path=str(path),
                               attachments=[dict(name='采购模板.xlsx', size=len(raw))]))
    def ask(text, cid=None):
        return AssistantRequest(question=text, email_ids=[eid], mail_context={'email_id':eid}, conversation_id=cid)

    def read_file(art):
        data = script_runner.load_output(art['files'][0]['id'])[2]
        with zipfile.ZipFile(io.BytesIO(raw)) as original, zipfile.ZipFile(io.BytesIO(data)) as revised:
            assert all(original.read(name) == revised.read(name) for name in original.namelist()
                       if name != 'xl/worksheets/sheet1.xml')
        result = load_workbook(io.BytesIO(data)).active
        assert result['C3'].font.bold and result['H4'].value == '=F4*G4'
        assert result['I3'].value is None and 'A1:J1' in result.merged_cells
        return [cell.value for cell in result[3]]

    with patch.object(native_documents.documents, '_answer', return_value='{"changes":{"F5":"6","F7":"180"}}'):
        events = stream(ask('不确定的空着，然后基于模板生成一个'))
    cid = events[0]['conversation_id']
    first = next(e['artifact'] for e in events if e['type']=='artifact')
    assert read_file(first) == [1]+[None]*9, read_file(first)
    db.add_assistant_message(cid,'user','这是什么类型的文件？')
    db.add_assistant_message(cid,'assistant','这是 Excel。')
    for text in ['先别生成，日期改成明天可以吗？', '不要修改文件', '怎么填部门', '只解释一下', '今天有什么会', '帮我发给经理']:
        assert not native_documents.request(ask(text,cid)), text
    assert not native_documents.request(AssistantRequest(question='时间是今天，数量是8',
        email_ids=[eid+1], mail_context={'email_id':eid+1}, conversation_id=cid))
    assert not native_documents.request(AssistantRequest(question='时间是今天，数量是8',
        email_ids=[eid], mail_context={'email_id':eid,'excluded':[0]}, conversation_id=cid))
    with patch.object(native_documents.documents, '_answer', return_value='{"changes":{}}') as model, \
            patch.object(native_documents.client, 'chat_completion_stream', side_effect=AssertionError("unexpected chat")):
        second = assistant.api_assistant_ask(ask('时间是今天、二级部门是 ERP，项目经理是 林甲，采购数量 6 件，单价是 15.5 元，申请人就是我', cid))
        assert second['artifacts'], second
        assert '13800000001' not in str(model.call_args.args) and '0011' not in str(model.call_args.args)
        second = second['artifacts'][0]
        dates = document_tasks.clock()[1]
        expected = [1,int(dates['今天'].replace('-','')), 'ERP', '林甲', '测试甲', 6, 15.5, 93, None, None]
        assert read_file(second) == expected, read_file(second)
        events = stream(ask('改成 8 件，日期换成明天，其他不要动', cid))
        third = next(e['artifact'] for e in events if e['type']=='artifact')
        assert read_file(second) == expected
        expected[1],expected[5],expected[7] = int(dates['明天'].replace('-','')),8,124
        assert read_file(third) == expected, read_file(third)
        last = assistant.api_assistant_ask(ask('按照模板来，不要多谢',cid))
        assert read_file(last['artifacts'][0]) == expected and len(last['answer']) < 60
        assert '候选' not in last['answer'] and '采购数量' in last['artifacts'][0]['details']
        assert not assistant.api_assistant_ask(ask('数量改为2件，金额改为1元',cid))['artifacts']
        personal = assistant.api_assistant_ask(ask('我的工号也填上',cid))
        assert read_file(personal['artifacts'][0])[-1] == '0011'
        assert '0011' not in str(model.call_args.args)
        with patch.object(script_runner, 'store_documents', return_value=[]), patch.object(assistant.log, 'exception'):
            events = stream(ask('数量改成 9 件',cid), done=False)
            assert any(event['type']=='error' for event in events)
            assert not any(event['type'] in ('artifact','delta') for event in events)
            assert '已按模板生成' not in db.get_assistant_messages(cid)[-1]['content']
    assert '已按模板生成' not in ''.join(v for k,v in document_tasks.guard_stream([
        ('delta','已按模'),('delta','板生成 XLSX，只填写1行。'),('delta','下载地址')]) if k=='delta')
    assert document_tasks.safe_chat('请按模板生成 XLSX') == '请按模板生成 XLSX'


def pinned_meal_form(root):
    """The final fill request has no client history and follows several text-only turns."""
    from app import document_tasks

    book = Workbook()
    sheet = book.active
    sheet.title = '申请表'
    sheet.merge_cells('A1:N1')
    sheet['A1'] = '员工加班订餐申请表'
    sheet.append(['序号', '用餐日期', '二级部门', '加班事由', '项目经理', '订餐申请人', '订餐申请人联系方式',
                  '员工加班餐标准30元/人', '用餐份数', '总金额', '订餐申请人工号（字迹工整）',
                  '订餐申请人签名（字迹工整）', '用餐员工名单', '用餐员工签名（字迹工整）'])
    fixed = '员工加班工作餐（30元/人）'
    sheet.append([1, 20261209, 'MES', 'XXX项目加班', 'XXX', 'XXX', 'XXXXXXXXXXX', fixed,
                  2, 60, None, None, 'XXX', None])
    for n in range(2, 7):
        sheet.append([n] + [None] * 11 + ['XXX', None])
    sheet.merge_cells('A9:N9')
    sheet['A9'] = '部门审核：'
    raw = memory(book)
    name = '员工加班订餐申请表-模板.xlsx'
    mail = EmailMessage()
    mail['From'] = 'office@example.test'
    mail.set_content('请填写加班订餐申请表。')
    mail.add_attachment(raw, maintype='application', subtype='octet-stream', filename=name)
    path = Path(root) / 'meal.eml'
    original = mail.as_bytes()
    path.write_bytes(original)
    other = db.upsert_email(dict(uid=212, subject='其他申请', body_text='另一份申请'))
    eid = db.upsert_email(dict(uid=213, subject='加班订餐', body_text='请填写加班订餐申请表。', raw_path=str(path),
                               attachments=[dict(name=name, size=len(raw))]))
    cid = db.create_assistant_conversation('加班订餐')
    db.add_assistant_message(cid, 'user', '加班事由是外部项目，订餐申请人工号是0099')
    db.add_assistant_message(cid, 'assistant', '收到。', sources=[dict(id=other)])
    for turn in ['填一份我（陈甲）今天的加班申请单', '时间是明天', '二级部门是 ERP。项目经理是 林乙 用餐份数 6 份',
                 '订餐申请人联系方式是123456', '联系方式别填', '项目经理是谁', '按照邮件的模版填', '我说的就是今天']:
        db.add_assistant_message(cid, 'user', turn)
        db.add_assistant_message(cid, 'assistant', '订餐申请人联系方式是00000000。加班事由是测试。', sources=[dict(id=eid)])
    request = AssistantRequest(question='直接按照模版填写，不确定的空着', conversation_id=cid,
                               email_ids=[eid], mail_context=dict(email_id=eid, pinned=True))
    with patch.object(native_documents.client, 'available', return_value=False), \
            patch.object(native_documents.documents, '_answer', side_effect=AssertionError('unexpected model request')), \
            patch.object(native_documents.client, 'chat_completion_stream', side_effect=AssertionError('unexpected chat')):
        events = stream(request)
    details = next(event['artifact']['details'] for event in events if event['type'] == 'artifact')
    assert '餐标准' not in details and '6 × 30 = 180' in details, details
    files = [f for event in events if event['type'] == 'artifact' for f in event['artifact']['files']]
    assert len(files) == 1 and files[0]['filename'].endswith('.xlsx'), events
    data = agent_skills.download_script_output(files[0]['id']).body
    filled = load_workbook(io.BytesIO(data))['申请表']
    today = int(document_tasks.clock()[1]['今天'].replace('-', ''))
    assert [c.value for c in filled[3]] == [
        1, today, 'ERP', None, '林乙', '陈甲', None, fixed, 6, 180, None, None, None, None
    ], [c.value for c in filled[3]]
    for row in range(4, 9):
        assert [c.value for c in filled[row]] == [row - 2] + [None] * 13
    assert filled['A9'].value == '部门审核：' and path.read_bytes() == original

    # The streaming client must receive a successful read-only check, then an
    # actual download after confirmation, without re-processing the inline image.
    with patch.object(native_documents.client, 'available', return_value=False), \
            patch.object(native_documents.documents, '_answer', side_effect=AssertionError('unexpected model request')):
        review = stream(request.model_copy(update={'question': '下周三，怎么用餐日期还是今天？'}))
        target = document_tasks.clock()[1]['下周三']
        assert not review[-1].get('failed') and not any(e['type'] == 'artifact' for e in review)
        assert target in ''.join(e['content'] for e in review if e['type'] == 'delta'), review
        confirmed = stream(request.model_copy(update={'question': '确认'}))
        receipt = ''.join(e['content'] for e in confirmed if e['type'] == 'delta')
        assert target in receipt and '1 处' in receipt, confirmed
        artifact = next(e['artifact'] for e in confirmed if e['type'] == 'artifact')
        corrected = agent_skills.download_script_output(artifact['files'][0]['id']).body
        page = load_workbook(io.BytesIO(corrected))['申请表']
        assert page['B3'].value == int(target.replace('-', ''))
        assert [c.value for c in page[3][2:]] == [c.value for c in filled[3][2:]]
        assert native_documents.request(request.model_copy(update={'question': '确认'})) is None


def main():
    formats()
    business_slides()
    office_layouts()
    templates()
    other_forms()
    with tempfile.TemporaryDirectory() as root:
        with use(dict(ACCOUNT_ID='a', DB_PATH=str(Path(root)/'a.db'), IMAP_USER='a@example.test', LLM_API_KEY='')):
            db.init_db()
            with patch.object(native_documents.client, 'available', return_value=True):
                oid = chat(root)
                follow_up_forms(root)
                open_mail_form(root)
                pinned_meal_form(root)
                related_requests(root)
        with use(dict(ACCOUNT_ID='b', DB_PATH=str(Path(root)/'b.db'), IMAP_USER='b@example.test')):
            db.init_db()
            rejected(lambda: script_runner.load_output(oid))
    print('PASS native documents: 13 writers, ordered slides, templates, exclusions, chat, revisions, account isolation')


if __name__ == '__main__':
    main()
