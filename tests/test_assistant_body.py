"""Only local synthetic mail and mock model calls; exercise both delivery paths."""
import asyncio
import base64
from email.message import EmailMessage
import io
import json
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch

from PIL import Image
from docx import Document
from openpyxl import load_workbook

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app import assistant_body as body, assistant_documents, assistant_mail_context, assistant_vision, db, config
from app.account_context import use
from app.agent.script_runner import load_output
from app.web.routes import assistant
from app.web.schemas import AssistantRequest

HEADERS = ['类型','模块简称','总共数量','完成数量','未完成数量','上周完成数量']
NUMBERS = ['532','385','147','0']


def png(color, size=(600,510)):
    data=io.BytesIO()
    Image.new('RGB',size,color).save(data,format='PNG')
    return data.getvalue()


def seed(path):
    msg = EmailMessage()
    msg.set_content('下图为各模块统计，请核对并回复。')
    msg.add_alternative('''<html><body><p>统计</p>
        <img src="cid:one%40mail"><img src="cid:one@mail"><img src="cid:two@mail">
        <img src="https://example.invalid/tracking"><img src="cid:sig">
        <table><tr><td><table>
        <tr><th>小组</th><th>项目</th><th>总数</th></tr>
        <tr><td rowspan="2">甲组</td><td>A</td><td>13</td></tr>
        <tr><td>B</td><td>0</td></tr></table></td></tr></table>
        <table style="display: none"><tr><td>SKIP</td><td>X</td></tr><tr><td>1</td><td>2</td></tr></table>
        </body></html>''', subtype='html')
    html = msg.get_payload()[-1]
    for cid, image in [('one@mail',png('white')),('two@mail',png('yellow')),('sig',png('red',(24,24)))]:
        html.add_related(image,maintype='image',subtype='png',cid=f'<{cid}>')
    path.write_bytes(msg.as_bytes())
    return db.upsert_email(dict(uid=15,subject='数据',body_text='下图为各模块统计，请核对并回复。',
                                raw_path=str(path),attachments=[]))


def request(eid, q='把这些资料整理成 Word 和 Excel', excluded=()):
    return AssistantRequest(question=q,email_ids=[eid],
        mail_context=dict(email_id=eid,excluded=list(excluded),pinned=True))


def stream(req):
    response = assistant.api_assistant_ask_stream(req)
    async def read():
        return [json.loads(x) async for x in response.body_iterator]
    return asyncio.run(read())


def exercise(path):
    eid = seed(path)
    context = assistant_mail_context.describe(eid)
    items = context['items']
    assert [i['body_kind'] for i in items]==[body.IMAGE,body.IMAGE,body.TABLE],items
    assert 'base64' not in json.dumps(context)
    calls = []
    def answer(messages, context, model, **opts):
        parts = messages[-1]['content']
        if isinstance(parts,list):
            assert model=='mock-vision' and parts[-1]['image_url']['url'].startswith('data:image/jpeg;')
            records=[]
            for part in parts:
                if part['type'] != 'image_url':
                    continue
                calls.append(part['image_url']['url'])
                rows=[['服务' if len(calls)%2 else 'SQL','SIM',*NUMBERS]]
                records.append(dict(index=len(records)+1,description='',tables=[dict(headers=HEADERS,rows=rows*2)],complete=True))
            return json.dumps(dict(images=records))
        assert 'SKIP' not in parts and '甲组' in parts and 'SIM' in parts and '385' in parts
        return json.dumps(dict(title='测试文件',sections=[dict(heading='概述',paragraphs=['请核对明细。']),
                           dict(heading='错误占位',headers=['数量'], rows=[['待核实']])]))
    with patch.object(assistant_documents,'_answer',side_effect=answer):
        events = stream(request(eid))
    assert len(set(calls))==2
    assert not any('base64' in json.dumps(e) or '_connection' in json.dumps(e) for e in events)
    assert [x['status'] for x in next(e['items'] for e in events if e['type']=='materials')]==['read']*3
    files = next(e['artifact']['files'] for e in events if e['type']=='artifact')
    data = {f['filename'].split('.')[-1]:load_output(f['id'])[2] for f in files}
    word = Document(io.BytesIO(data['docx']))
    assert len(word.tables)==3 and word.tables[0].cell(1,2).text=='532'
    book=load_workbook(io.BytesIO(data['xlsx']))
    assert len(book.worksheets)==4
    for sheet,kind in zip(book.worksheets[1:3],['服务','SQL']):
        assert list(sheet.values)==[tuple(HEADERS),(kind,'SIM',532,385,147,0),(kind,'SIM',532,385,147,0)]
    assert list(book.worksheets[-1].values)[-1]==('甲组','B',0)
    from pptx import Presentation
    # An incompatible model preset must not route an image to a different provider.
    mismatch = dict(assistant_documents.connection_snapshot(),base_url='https://api.deepseek.com',
                    visual_model='kimi-for-coding')
    separate = dict(mismatch,vision_service=dict(provider='custom',base_url='https://vision.example.test',
                      api_key='test-vision', verify_ssl=True, extra_params={}),visual_model='mock-vision')
    with patch.object(assistant_documents,'connection_snapshot',return_value=separate), \
         patch.object(assistant_documents,'_answer',side_effect=answer) as planner:
        result=stream(request(eid,'基于邮件内容帮我生成一份汇报 PPT'))
    assert planner.call_count==2 and 'test-vision' not in str(result)
    assert 'base64' not in str(planner.call_args.args[0])
    ppt=next(e['artifact']['files'][0] for e in result if e['type']=='artifact')
    slides=Presentation(io.BytesIO(load_output(ppt['id'])[2])).slides
    assert sum(len(s.table.rows)-1 for slide in slides for s in slide.shapes if s.has_table)==6
    with patch.object(assistant_documents,'connection_snapshot',return_value=mismatch), \
         patch.object(assistant_documents,'_answer') as model:
        failure=stream(request(eid))
        assert 'DeepSeek 地址不匹配' in str(failure) and not any(e['type']=='artifact' for e in failure)
        model.assert_not_called()
    excluded=[i['index'] for i in items[:2]]
    with patch.object(assistant_documents,'_answer') as model, \
         patch.object(assistant_vision.client,'chat_completion_stream',return_value=iter(['答复'])) as chat:
        assistant.api_assistant_ask(request(eid,'总结这封邮件',excluded))
        payload=str(chat.call_args.args[0])
        assert '甲组' in payload and 'base64' not in payload and 'SKIP' not in payload
        model.assert_not_called()
    with patch.object(assistant_documents,'_answer',return_value='not-json'):
        failure = stream(request(eid))
        assert not any(e['type']=='artifact' for e in failure)
        assert '未生成文件' in str(failure)
    caption = json.dumps(dict(images=[dict(index=i,description='各模块统计', tables=[], complete=True) for i in (1,2)]))
    with patch.object(assistant_documents,'_answer',return_value=caption) as model:
        failure = stream(request(eid, excluded=[items[-1]['index']]))
        assert model.call_count == 1 and '未生成空表' in str(failure)
        assert not any(e['type']=='artifact' for e in failure)
    with patch.object(config,'MULTIMODAL_ENABLED',False), patch.object(assistant_documents,'_answer') as model:
        result=assistant.api_assistant_ask(request(eid))
        assert not result['artifacts'] and '图片' in result['answer']
        model.assert_not_called()
    with patch.object(assistant_documents,'_answer',side_effect=answer), \
         patch.object(assistant.assistant_runs, 'dispatch',side_effect=lambda payload,fn:fn(payload,None)), \
         patch('app.assistant_harness.should_use_harness',return_value=True), \
         patch('app.assistant_harness.run_stream',return_value=iter([('sources',[]),('delta','核实并回复')])) as harness:
        stream(request(eid,'帮我起草回复这封邮件'))
        assert 'SIM' in str(harness.call_args.kwargs['body_evidence'])
    assert body._verify(dict(headers=HEADERS,rows=[['a','b',5,3,1,0]]))[1]
    try:
        body._verify(dict(headers=HEADERS,rows=[['a','b',5]]))
        raise AssertionError('ragged data')
    except ValueError:
        pass
    inline64 = base64.b64encode(png('blue')).decode()
    msg=EmailMessage()
    msg.set_content('<img src="data:image/png;base64,'+inline64+'">',subtype='html')
    path.write_bytes(msg.as_bytes())
    assert len(body.catalog(dict(raw_path=str(path))))==1


def exercise_batch(path):
    msg = EmailMessage()
    msg.set_content('图片附件测试')
    names = [f'{n}.png' for n in range(5)]
    for n, name in enumerate(names):
        msg.add_attachment(png((n*30,0,0)), maintype='image',subtype='png',filename=name)
    path.write_bytes(msg.as_bytes())
    eid = db.upsert_email(dict(uid=16,subject='多图',body_text='多图',raw_path=str(path),
                               attachments=[dict(name=name) for name in names]))
    refs = [{key:r[key] for key in ('email_id','index','digest')}
            for r in (assistant_documents.reference(eid, i) for i in range(5))]
    batches = []
    def transcribe(messages, *args, **kwargs):
        n = sum(p['type']=='image_url' for p in messages[-1]['content'])
        batches.append(n)
        return json.dumps(dict(images=[dict(index=i+1,description='批次转录',tables=[],complete=True)
                                      for i in range(n)]))
    with patch.object(assistant_documents, '_answer', side_effect=transcribe), \
         patch.object(assistant_vision.client, 'chat_completion_stream', return_value=iter(['已收到五张图片'])) as model:
        result = assistant.api_assistant_ask(AssistantRequest(question='比较图片',attachments=refs))
    assert batches == [2,2,1]
    assert len(db.get_assistant_attachment_refs(result['conversation_id'])) == len(refs)
    messages = str(model.call_args.args[0])
    assert 'data:image' not in messages and messages.count('批次转录') == 5


if __name__=='__main__':
    with tempfile.TemporaryDirectory() as folder, \
         use(dict(ACCOUNT_ID='test', DB_PATH=str(Path(folder)/'db'), IMAP_USER='user@example.test')), \
         patch.object(config, 'MULTIMODAL_SERVICE',None), patch.object(config, 'MULTIMODAL_MAX_IMAGES',2),patch.object(config, 'MULTIMODAL_ENABLED',True),patch.object(config,'MULTIMODAL_MODEL','mock-vision'), \
         patch.object(assistant_vision.client,'available',return_value=True):
        db.init_db()
        exercise(Path(folder)/'message.eml')
        exercise_batch(Path(folder)/'batch.eml')
    print('PASS inline images, merged HTML tables, exclusions, safe coverage, drafts, DOCX and XLSX')
