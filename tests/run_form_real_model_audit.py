"""Opt-in live audit using synthetic mail, isolated accounts and real XLSX downloads.

Run with a configured model: python tests/run_form_real_model_audit.py --live --output /tmp/new-audit
This sends the synthetic examples to the configured provider and can incur usage charges.
"""
import argparse
import asyncio
import hashlib
import io
import json
import re
import sys
import tempfile
import time
from datetime import date, timedelta
from email.message import EmailMessage
from pathlib import Path
from unittest.mock import patch

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def scenarios(today):
    def day(offset):
        return int((today + timedelta(days=offset)).strftime('%Y%m%d'))

    mon = 7 - today.weekday()
    fixed = '员工加班工作餐（30元/人）'

    def meal(offset, count, manager='王乙', reason=None):
        return [[1, day(offset), '研发部', reason, manager, '李丁', None, fixed, count, count * 30, None, None]]

    yield 'meal', '加班订餐申请表', [
        '用餐日期', '二级部门', '加班事由', '项目经理', '订餐申请人', '订餐申请人联系方式',
        '员工加班餐标准30元/人', '用餐份数', '总金额', '订餐申请人签字', '部门审核',
    ], [[1, 20261209, '示例组', 'XXX项目加班', 'XXX', 'XXX', 'XXXXXXXXXXX', fixed, 2, 60, None, None]], [
        ('帮我按附件填一下，今天吃，研发部，项目经理王乙，订餐申请人李丁，6份，没说的就空着。', meal(0, 6)),
        ('填下下周三的', meal(mon + 2, 6)),
        ('生成一份下周 1 的', meal(mon, 6)),
        ('对，按照模板生成', meal(mon, 6)),
        ('那天又来了两个人，给他俩也各算一份，重新给我一张。', meal(mon, 8)),
        ('这顿往后挪两天吧，其他照旧。', meal(mon + 2, 8)),
        ('带队的换成林丙，事由写系统联调，别的都照旧。', meal(mon + 2, 8, '林丙', '系统联调')),
        ('我只想知道现在这单一共多少钱？先别生成。', None, r'(?<!\d)240(?!\d)'),
        ('照最后那张原封不动再给我一份。', meal(mon + 2, 8, '林丙', '系统联调')),
    ]

    def leave(end, length):
        return [[1, day(mon), day(mon + end), length, '林夏', '年假', None]]

    yield 'leave', '请假申请表', ['开始日期', '结束日期', '请假天数', '申请人', '假别', '主管签字'], [
        [1, 20261208, 20261210, 3, 'XXX', 'XXX', None]], [
        ('请按模板填一份，下周一开始，下周三结束，休3天年假，申请人林夏。', leave(2, 3)),
        ('假期想再延一天，开始那天不动，结束往后推一天，天数也加一。', leave(3, 4)),
        ('日期帮我换一下。', None, '日期字段|哪一个日期|哪项日期'),
        ('收尾放在下周五好了，总共请五天，给我新版。', leave(4, 5)),
        ('能跟我说下这版从哪天休到哪天吗？', None, rf'{day(mon)}.*?{day(mon+4)}'),
    ]

    def order(a, b, price=10):
        return [[1, '纸张', a, 25, a * 25, None], [2, '笔记本', b, price, b * price, None]]

    yield 'purchase', '办公用品采购表', ['名称', '数量', '单价', '小计', '审批人签名'], [
        [1, 'XXX', 'XXX', 'XXX', 'XXX', None], [2, 'XXX', 'XXX', 'XXX', 'XXX', None]], [
        ('把采购表填好，第一项纸张3包每包25元，第二项笔记本5本每本10元。', order(3, 5)),
        ('笔记本再多买两本，纸张照旧，出张新的。', order(3, 7)),
        ('纸张只需要两包，笔记本的单价谈到8元了，帮我更新这张单子。', order(2, 7, 8)),
        ('数量再加一个。', None, '行|哪一项|哪项|哪种'),
        ('我是说第4行，笔记本那一行再加一本。', order(2, 8, 8)),
    ]

    def expense(offset, amount, reason='出差打车'):
        return [[1, day(offset), '周宁', '0018', amount, reason, None]]

    yield 'expense', '费用报销单', ['报销日期', '报销人', '工号', '报销金额', '报销事由', '财务审核'], [
        [1, 20261209, 'XXX', 'XXX', 45, 'XXX', None]], [
        ('把报销单做出来，今天，周宁，工号0018，出差打车花了128.5元。', expense(0, 128.5)),
        ('小票看错了，实际是108块7毛，就动钱那格。', expense(0, 108.7)),
        ('打车那个理由先擦掉吧，我手写。', expense(0, 108.7, None)),
        ('时间给我退回到昨天，别的跟刚才一样。', expense(-1, 108.7, None)),
    ]

    yield 'registration', '培训报名表', ['培训日期', '姓名', '部门', '工号', '课程名称', '签字'], [
        [1, 20261209, 'XXX', 'XXX', 'XXX', 'XXX', None]], [
        ('下周四的安全培训给我报个名，按附件做张报名表，姓名陆青，部门运营部，工号0007，课程名称是安全培训，只出文件。',
         [[1, day(mon + 3), '陆青', '运营部', '0007', '安全培训', None]]),
        ('刚调岗啦，部门现在是研发部，帮我把那格更新掉。', [[1, day(mon + 3), '陆青', '研发部', '0007', '安全培训', None]]),
        ('我同事叫孙晓，先记一下，别出文件。', None, '孙晓'),
        ('报名人就换刚才说的那位同事，工号那格先空出来，给我一份。', [[1, day(mon + 3), '孙晓', '研发部', None, '安全培训', None]]),
    ]

    def booking(start, size):
        return [[1, day(mon + 4), start, '11:00', size, '松林厅', None]]

    yield 'meeting', '会议室预约表', ['会议日期', '开始时间', '结束时间', '人数', '会议室', '审核签字'], [
        [1, 20261209, 'XXX', 'XXX', 2, 'XXX', None]], [
        ('帮我把预约表填好，下周五，松林厅，09:30 到 11:00，8人，只生成表格。', booking('09:30', 8)),
        ('开场往后挪半小时，散会时间别动，给我新版。', booking('10:00', 8)),
        ('还有两位同事要参加，麻烦也算上他们。', booking('10:00', 10)),
        ('如果再来五个人，能坐得下吗？先别改表。', None, r'(?<!\d)15(?!\d)'),
        ('那就维持原定人数，把最新那份再给我一次。', booking('10:00', 10)),
    ]

    def equipment(offset, n):
        return [[1, day(offset), '投影仪', n, 80, '=D3*E3', None]]

    yield 'equipment', '设备借用申请表', ['借用日期', '设备名称', '借用天数', '单价', '合计', '经办人签名'], [
        [1, 20261209, 'XXX', 'XXX', 50, '=D3*E3', None]], [
        ('照附件做一份借用申请，设备名称是投影仪，明天取，借三天，单价80元。', equipment(1, 3)),
        ('下周三，这个借用日期不对吧？', None, rf'{day(1)}.*?{day(mon + 2)}'),
        ('确认', equipment(mon + 2, 3)),
        ('再续两天，别的保持原样，给我一份。', equipment(mon + 2, 5)),
    ]


def seed(root, title, headers, rows):
    from app import db
    book = Workbook()
    page = book.active
    page.title = '申请表'
    page.merge_cells(start_row=1, start_column=1, end_row=1, end_column=len(headers) + 1)
    page['A1'] = title
    page['A1'].font = Font(bold=True, size=16, color='193655')
    page['A1'].alignment = Alignment(horizontal='center', vertical='center')
    page.row_dimensions[1].height = 34
    page.append(['序号', *headers])
    for c in page[2]:
        c.fill = PatternFill('solid', fgColor='175782')
        c.font = Font(bold=True, color='FFFFFF')
        page.column_dimensions[c.column_letter].width = 9 if c.column == 1 else max(16, len(c.value)*2+6)
    for row in rows:
        page.append(row)
    for n in range(2, page.max_row+1):
        page.row_dimensions[n].height = 24
    page.print_area = page.dimensions
    hidden = book.create_sheet('字典')
    hidden.append(['部门', '研发部'])
    hidden.sheet_state = 'hidden'
    buf = io.BytesIO()
    book.save(buf)
    raw = buf.getvalue()
    name = title + '-模板.xlsx'
    body = '请使用所附模板填写，签字和审核栏留空。表里的示例只是格式参考。'
    msg = EmailMessage()
    msg.set_content(body)
    msg.add_attachment(raw, maintype='application', subtype='octet-stream', filename=name)
    path = root/'original.eml'
    original = msg.as_bytes()
    path.write_bytes(original)
    mail = db.upsert_email(dict(uid=1, subject=title, from_addr='office@example.test', body_text=body,
                                raw_path=str(path), attachments=[dict(name=name, size=len(raw))]))
    return mail, book, path, original


def verify(raw, expected, source, problems):
    saved = load_workbook(io.BytesIO(raw))
    page = saved['申请表']
    actual = [list(row) for row in list(page.values)[2:]]
    if saved.sheetnames != source.sheetnames or saved['字典'].sheet_state != 'hidden' or list(saved['字典'].values) != list(source['字典'].values):
        problems.append('hidden sheet changed')
    if (list(page.values)[:2] != list(source.active.values)[:2] or page.print_area != source.active.print_area
            or str(page.merged_cells) != str(source.active.merged_cells)):
        problems.append('template layout or headers changed')
    if expected is not None:
        if len(expected) != len(actual):
            problems.append('wrong row count')
        for r, (want, got) in enumerate(zip(expected, actual), 3):
            if len(want) != len(got):
                problems.append('wrong column count')
            for c, (a, b) in enumerate(zip(want, got), 1):
                if a != b or type(a) is not type(b):
                    problems.append(f'{get_column_letter(c)}{r}: {b!r} != {a!r}')
    saved.close()
    return actual


async def events(response):
    return [json.loads(line) async for line in response.body_iterator]


def run(case, out):
    from app import config, db, companion_growth
    from app.account_context import use
    from app.llm import client
    from app.web.routes import assistant, agent_skills
    from app.web.schemas import AssistantRequest
    key, title, headers, rows, turns = case
    out = out/key
    out.mkdir(parents=True, exist_ok=False)
    report = dict(model=config.LLM_MODEL, today=date.today().isoformat(), name=title, columns=['序号', *headers], turns=[])
    complete, stream = client.chat_completion, client.chat_completion_stream
    calls = []

    def measured(messages, **kwargs):
        start = time.monotonic()
        response = complete(messages, **kwargs)
        choice = (response or {}).get('choices', [{}])[0]
        intent = '表单意图解析器' in messages[0]['content']
        calls.append(dict(type='intent' if intent else 'completion', model=(response or {}).get('model'),
                          seconds=round(time.monotonic()-start, 2), success=bool(response),
                          stop=choice.get('finish_reason'), result=choice.get('message', {}).get('content', '')[:2000]))
        return response

    def streamed(messages, **kwargs):
        call = dict(type='stream', success=False)
        calls.append(call)
        for chunk in stream(messages, **kwargs):
            if chunk:
                call['success'] = True
                call['result'] = (call.get('result', '') + chunk)[:1000]
            yield chunk

    with tempfile.TemporaryDirectory(prefix='mailai-forms-') as tmp, use(dict(
            ACCOUNT_ID='synthetic-forms', DB_PATH=tmp+'/mail.db', DATA_DIR=tmp, USER_DATA_DIR=tmp,
            IMAP_USER='audit@example.test', RAW_DIR=tmp+'/raw', LLM_VERIFY_SSL=True, SEMANTIC_ENABLED=False
    )), patch.object(companion_growth, 'safe_record'), patch.object(client, 'chat_completion', measured), \
            patch.object(client, 'chat_completion_stream', streamed):
        db.init_db()
        mail, source, path, original = seed(Path(tmp), title, headers, rows)
        cid = db.create_assistant_conversation(title)
        old = {}
        for i, (question, expected, *assertions) in enumerate(turns, 1):
            calls.clear()
            problems = []
            history = [dict(role=m['role'], content=m['content']) for m in db.get_assistant_messages(cid)[-6:]]
            payload = AssistantRequest(question=question, conversation_id=cid, email_ids=[mail], open_email_id=mail,
                                       history=history, mail_context=dict(email_id=mail, pinned=True))
            start = time.monotonic()
            result = asyncio.run(events(assistant.api_assistant_ask_stream(payload)))
            answer = ''.join(e.get('content', '') for e in result if e['type'] == 'delta')
            files = [f for e in result if e['type'] == 'artifact' for f in e['artifact'].get('files', [])]
            if (not answer or result[-1]['type'] != 'done' or result[-1].get('failed')
                    or any(e['type'] in ('error', 'action') for e in result)):
                problems.append('turn error or unexpected action')
            if len(files) != int(expected is not None):
                problems.append(f'expected {int(expected is not None)} files, got {len(files)}')
            normalized = re.sub(r'(\d{4})[-年/.](\d{1,2})[-月/.](\d{1,2})日?',
                                lambda m: ''.join(s.zfill(2) for s in m.groups()), answer)
            for pattern in assertions:
                if not re.search(pattern, normalized, re.S):
                    problems.append(f'answer did not match {pattern!r}')
            actual = filename = None
            if files:
                raw = agent_skills.download_script_output(files[0]['id']).body
                filename = f'{i:02}-{title}.xlsx'
                (out/filename).write_bytes(raw)
                actual = verify(raw, expected, source, problems)
                old[files[0]['id']] = hashlib.sha256(raw).hexdigest()
            if path.read_bytes() != original or any(
                    hashlib.sha256(agent_skills.download_script_output(fid).body).hexdigest() != digest
                    for fid, digest in old.items()):
                problems.append('original or earlier copy changed')
            if any(not c['success'] for c in calls):
                problems.append('model call failed')
            item = dict(turn=i, question=question, answer=answer, calls=list(calls), file=filename, expected=expected,
                        actual=actual, problems=problems, seconds=round(time.monotonic()-start, 2))
            report['turns'].append(item)
            (out/'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
            print(key, i, item['seconds'], len(calls), problems or 'OK', answer[:58], flush=True)
    return all(not t['problems'] for t in report['turns']) and any(t['calls'] for t in report['turns'])


if __name__ == '__main__':
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('--live', action='store_true', required=True)
    args.add_argument('--system-trust', action='store_true')
    args.add_argument('--output', required=True, type=Path)
    args.add_argument('--only', help='Comma-separated scenario IDs')
    options = args.parse_args()
    if options.system_trust:
        import truststore
        truststore.inject_into_ssl()
    from app.llm import client
    if not client.available():
        raise SystemExit('No model configured')
    selected = [c for c in scenarios(date.today()) if not options.only or c[0] in options.only.split(',')]
    results = [run(case, options.output) for case in selected]
    sys.exit(0 if results and all(results) else 1)
