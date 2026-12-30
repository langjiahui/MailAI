"""Server-owned state and context for native, copy-only document edits."""
from datetime import date, datetime, timedelta
import json
import re

from . import config, db
from .ui_copy import ui_text

_RESET = re.compile(r'取消(?:填写|任务)|结束(?:填写|任务)|换个话题|不用再填|放弃这个|从头|重新(?:开始|填)|换一?份|另一个模[板版]|新的模[板版]')
NAMED_FORM = re.compile(r'[\w)）-]\.(?:xlsx|docx|pptx|pdf)(?![a-z0-9])', re.I)


def scope(payload):
    ids = payload.email_ids
    if ids is None and payload.mail_context:
        ids = [payload.mail_context.email_id]
    excluded = []
    if payload.mail_context and ids == [payload.mail_context.email_id]:
        excluded = payload.mail_context.excluded
    elif not payload.mail_context and not payload.attachments and payload.conversation_id:
        # Match assistant_mail_context.resolve even when the client only sent IDs.
        saved = db.get_assistant_mail_context(payload.conversation_id)
        if saved and ids == [saved['email_id']]:
            excluded = saved['excluded']
    return dict(mail=sorted(set(ids or [r.email_id for r in payload.attachments])),
                excluded=sorted(excluded),
                files=sorted([r.email_id, r.index, r.digest] for r in payload.attachments),
                library=sorted([r.source, r.id] for r in payload.library_refs))


def previous(payload, *, read_only=False):
    if (not payload.conversation_id or (payload.images and not read_only) or payload.email_ids == []
            or _RESET.search(payload.question)):
        return []
    active = scope(payload)
    saved = (db.get_assistant_mail_context(payload.conversation_id)
             if not active['mail'] and not payload.library_refs else None)
    # A later mail-specific turn ends the old document context, even if the
    # user has since unpinned the mail. Source-free small talk is harmless.
    recent_mail = None
    with db.conn(notify=False) as con:
        rows = con.execute("SELECT role,content,harness_meta,sources FROM assistant_messages WHERE conversation_id=? "
                           "ORDER BY id DESC LIMIT 60", (payload.conversation_id,))
        for role, text, raw, sources in rows:
            if role == 'user' and _RESET.search(text):
                return []
            if role != 'assistant':
                continue
            try:
                ids = {s['id'] for s in json.loads(sources or '[]') if isinstance(s, dict) and type(s.get('id')) is int}
                meta = json.loads(raw or '{}')
            except (ValueError, TypeError):
                return []
            if not isinstance(meta, dict) or (ids and recent_mail and ids != recent_mail):
                return []
            recent_mail = ids or recent_mail
            for art in meta.get('artifacts', []):
                if art.get('kind') != 'skill_files':
                    continue
                if not art.get('native_document'):
                    return []
                task = meta.get('document_task') or {}
                old = task.get('scope', {})
                if recent_mail and recent_mail != set(old.get('mail', [])):
                    return []
                if saved and old.get('mail') and (old['mail'] != [saved['email_id']]
                        or sorted(saved['excluded']) != old.get('excluded', [])):
                    return []
                source = task.get('source') or {}
                if source and NAMED_FORM.search(payload.question):
                    names = [source.get('name'), *(f.get('filename') for f in art.get('files', []))]
                    if not any(name and name.casefold() in payload.question.casefold() for name in names):
                        return []
                if any(active[k] and active[k] != old.get(k) for k in active):
                    return []
                if active['mail'] and active['excluded'] != old.get('excluded', []):
                    return []
                if not active['mail'] and payload.open_email_id and old.get('mail') and payload.open_email_id not in old['mail']:
                    return []
                if source.get('email_id') and not payload.include_mail_attachments:
                    return []
                return [dict(f, plan=meta.get('document_plan'), task=task) for f in art.get('files', [])]
    return []


def _calendar(day):
    dates = {name: str(day + timedelta(days=i)) for i, name in enumerate(('今天', '明天', '后天'))}
    dates['昨天'] = str(day - timedelta(days=1))
    for prefix, offset in [('上周', -7), ('本周', 0), ('下周', 7), ('下下周', 14)]:
        for i, weekday in enumerate('一二三四五六日'):
            dates[prefix + weekday] = str(day + timedelta(days=offset + i - day.weekday()))
    return dates


def clock():
    now = datetime.now().astimezone()
    return now.isoformat(timespec='minutes'), _calendar(now.date())


def identity(question, labels):
    """Only a self reference can expose requested fields of the saved account contact."""
    if not re.search(r'(?:是|为|填|写|用|改成|就是)\s*(?:我(?!们)|本人)|我的(?:姓名|工号|电话|手机|邮箱|部门|资料|信息|联系方式)|本人(?:信息|资料)', question):
        return {}
    email = (config.IMAP_USER or '').strip().lower()
    if not email:
        return {}
    with db.conn() as con:
        row = con.execute("SELECT c.name,p.data_json FROM contacts c LEFT JOIN contact_directory_profiles p "
                          "ON p.email=c.email WHERE lower(c.email)=? AND c.hidden=0 AND c.source='manual'", (email,)).fetchone()
    info = json.loads(row[1] or '{}') if row else {}
    info.update(name=row[0] if row else '', email=email)
    result = {}
    for key, pattern in [('name', '人|姓名|名字'), ('email', '邮箱|邮件地址'), ('department', '部门'),
                         ('mobile', '电话|手机|联系方式'), ('employee_id', '工号|员工编号')]:
        if info.get(key) and re.search(pattern, labels) and (key == 'name' or re.search(pattern + '|我的资料|我的信息|本人信息|本人资料', question)):
            result[key] = str(info[key])
    return result


_BLANK_POLICY = re.compile(
    r'(?:不确定|不清楚|不知道|未确认|未知|没(?:有)?(?:提供|说|确认|提到)?|缺失?|其余|其[他它]|剩下)'
    r'(?:的)?(?:信息|内容|字段|项|部分)?(?:就|都|先)?(?:空着|空白|留白|留空|(?:不要|不用|别|不)填(?:写)?)'
    r'|(?:不要|不用|别)填(?:写)?不确定的')


def leave_blank(q):
    return bool(_BLANK_POLICY.search(q) or re.search(r'不确定|留空|空着|空白|留白', q))


def clean_instruction(q):
    q = q.replace('模版', '模板')
    # Negative style constraints do not cancel an otherwise explicit request.
    if _BLANK_POLICY.fullmatch(q.strip(' ，,。！!')):
        return '其余留空'
    q = _BLANK_POLICY.sub('', q)
    q = re.sub(r'(?:不要|不用|不需要|无需|别)(?:只给(?:我)?文字|(?:瞎|乱)?编(?!辑|码|号)(?:造)?(?:信息|数据)?|'
               r'(?:改动|修改|改|覆盖)(?:原件|原文件|原表|原格式|原模板)|发送(?:邮件)?|发出去)', '', q)
    q = re.sub(r'(?:其[他它]|其余|剩下的|其[他它]地方)(?:都)?(?:不要|不用|别|不)(?:改动|修改|动|改|变)', '', q)
    q = re.sub(r'(?:不要|不用|不需要|无需|别|不必)(?:再)?(?:多[谢写说填]|解释|啰嗦|废话|追问|问我|改(?:动)?(?:格式|排版|其他|其它|模板)|动(?:其他|其它))', '', q)
    return q.strip(' \n\t，,。！!；;')


_POLITE = re.compile(r'^(?:小邮[,，]?)?(?:请|麻烦)?(?:你?帮我|帮忙|替我|给我)?(?:直接|再|继续)?')
_FORM = (r'(?:(?:这封|当前)?邮件[中里]?的?)?(?:附件(?:中|里)?的?)?(?:这[个份张]?|该|原来?的?)?'
         r'(?:(?:excel|xlsx|word|docx|pptx?|pdf)(?:文档|文件)?)?(?:模板|申请表|登记表|表格|表单|原表|表|这个格式|原格式)')
_BY_FORM = re.compile(r'(?:按(?:照)?|沿用|照着?|就按|套用|参照|依据|根据|基于)(?:' + _FORM + r'|附件(?:要求)?)', re.I)

_DAY = (r'今天|明天|后天|昨天|(?:这|本|上|下下?)个?(?:周|星期|礼拜)\s*[一二三四五六日天1-7１-７]'
        r'|\d{4}(?:-\d\d-\d\d|\d{4}|年\d{1,2}月\d{1,2}日)')
# Consume the colloquial verb first: "填下下周三" = "填下" + "下周三".
# Keep a space after 填 significant, so "填 下下周三" remains unambiguous.
_DATE_COMMAND = re.compile(
    r'(?:(?:把|将)?(?P<label>[\u3400-\u9fff]{0,10}(?:日期|时间))\s*)?'
    r'(?P<verb>填(?:一下|下|写|入|一份|个)?|(?:生成|导出|做|来|出)(?:一?[份个张])?|'
    r'修改为|改成|改为|改到|换成|换到|调整为|更正为|是|为|[:：=])'
    rf'\s*(?P<day>{_DAY})\s*的?\s*(?:(?:excel|xlsx)\s*)?(?:加班申请[表单]?|申请[表单]|表格?)?吧?', re.I)


def date_command(q, *, first_clause=False):
    """A short instruction, never a bare weekday, question or quoted example."""
    text = _POLITE.sub('', clean_instruction(q)).strip()
    match = _BY_FORM.match(text)
    if match:
        text = text[match.end():].lstrip(' ，,')
    if first_clause:
        text = re.split(r'[，,。；;\n]', text, maxsplit=1)[0].strip()
    match = _DATE_COMMAND.fullmatch(text)
    if match and (match['label'] or match['verb'] not in ('是', '为', ':', '：', '=')):
        return match
    return None


def resolve_day(word, dates):
    word = re.sub(r'\s+', '', word).replace('星期', '周').replace('礼拜', '周')
    word = word.replace('个周', '周').replace('这周', '本周')
    if '周' in word:
        word = word.translate(str.maketrans('1234567１２３４５６７天', '一二三四五六日一二三四五六日日'))
    if word in dates:
        return dates[word]
    parts = re.fullmatch(r'(\d{4})年(\d{1,2})月(\d{1,2})日', word)
    try:
        if parts:
            return str(date(*map(int, parts.groups())))
        if re.fullmatch(r'\d{4}(?:-\d\d-\d\d|\d{4})', word):
            return str(date.fromisoformat(word))
    except ValueError:
        raise ValueError('日期无效，请核对年月日。') from None
    return None


def mentioned_days(text, dates):
    """Check literal day expressions independently of the model's interpretation."""
    return {resolve_day(m[0], dates) for m in re.finditer(_DAY, text)}


def form_command(q):
    """Strip only the prefix of an imperative. Never search quoted text or a mail body."""
    text = _POLITE.sub('', re.sub(r'\s+', '', q))
    match = _BY_FORM.match(text)
    return text[match.end():].lstrip('，,') if match else text


def template_repeat(q):
    text = re.sub(r'^(?:好的?|对的?|是的|没错|确认)[，,]?\s*', '', clean_instruction(q))
    text = _POLITE.sub('', re.sub(r'\s+', '', text))
    match = _BY_FORM.match(text)
    return bool(match and (match.end() < len(text) or '模板' in text)
                and re.fullmatch(r'[，,]?(?:来|做|填(?:写|一下|下|好|完)?|生成|处理)?(?:一?[份张个])?',
                                 text[match.end():]))


_REGENERATE = re.compile(r'(?:那|好)?(?:你|请|帮我|麻烦你)?(?:重新|再)(?:生成|做|导出)(?:一下|一份|一次)?(?:吧)?')
_CONFIRM = re.compile(r'(?:确认|确定|同意)(?:修改|更正|生成|重新生成|按模板生成)?|confirm', re.I)
_DATE_CHECK = re.compile(
    rf'(?:(?P<day>{_DAY})[，,]?)?(?:这个|这次的?|表里的?|上一版的?)?(?:怎么|为什么)?'
    r'(?P<label>[\u3400-\u9fff]{0,8}(?:日期|时间))(?:怎么|为什么)?'
    r'(?:不对|错了?|有误|对不对|正确吗|对吗|还是今天|没变|没改|没有改)(?:吧|呢|啊|呀|吗|了)?[？?。！!]*')


def date_check(q):
    return _DATE_CHECK.fullmatch(re.sub(r'\s+', '', q))


def confirm_date(q):
    return _CONFIRM.fullmatch(q.strip(' ，,。！!'))


def regenerate(q):
    return bool(_REGENERATE.fullmatch(clean_instruction(q)))


def pending_date(conversation_id, prior):
    """Only the immediately preceding server-verified check can authorize a short reply."""
    with db.conn(notify=False) as con:
        row = con.execute("SELECT role,harness_meta FROM assistant_messages WHERE conversation_id=? "
                          "ORDER BY id DESC LIMIT 1", (conversation_id,)).fetchone()
    if not row or row[0] != 'assistant':
        return None
    pending = (json.loads(row[1] or '{}') or {}).get('document_date_review')
    task = prior['task']
    if (pending and pending['file'] == prior['id'] and pending['digest'] == task['source']['digest']
            and pending['scope'] == task['scope'] and task['changes'].get(pending['field']) == pending['old']):
        return pending['day']
    return None


def requested_day(conversation_id, prior, *, retry=False):
    """Recover a legacy copy's intended date from its own user turn, not model prose.

    A plain re-export may point to another equally stale copy. Only follow the
    saved parent IDs for the same template and resolve words at the original date.
    """
    wanted = prior['id']
    task = prior['task']
    with db.conn(notify=False) as con:
        rows = con.execute("SELECT role,content,harness_meta,created_at,sources FROM assistant_messages "
                           "WHERE conversation_id=? ORDER BY id DESC LIMIT 60", (conversation_id,))
        for role, _, raw, _, sources in rows:
            if role != 'assistant':
                continue
            meta = json.loads(raw or '{}') or {}
            saved = meta.get('document_task')
            if saved:
                if not any(f.get('id') == wanted for a in meta.get('artifacts', [])
                           if a.get('native_document') for f in a.get('files', [])):
                    break
                if saved.get('scope') != task['scope'] or saved.get('source') != task['source']:
                    break
                if saved.get('requested_date'):
                    return saved['requested_date']
            else:
                # An older build could answer a date request with prose only. A
                # direct template retry may use that immediately preceding user
                # command, never a date inferred from the assistant's reply.
                ids = {s.get('id') for s in json.loads(sources or '[]') if isinstance(s, dict)}
                if not (retry and ids and ids == set(task['scope']['mail']) and not meta.get('artifacts')):
                    retry = False
                    continue
            user = next(rows, None)
            if not user or user[0] != 'user':
                break
            text = user[1].split('\n（本次参考附件：', 1)[0].strip()
            command = date_command(text)
            if command:
                try:
                    return resolve_day(command['day'], _calendar(date.fromisoformat(user[3][:10])))
                except ValueError:
                    return None
            if not saved:
                retry = False
                continue
            wanted = saved.get('parent')
            if not wanted or not (template_repeat(text) or regenerate(text)):
                break
            retry = True
    return None


def form_inputs(question, conversation_id, ids):
    """Recent same-mail assignments, newest first. Never use them as instructions."""
    from . import assistant_context

    # Relative dates such as "today" must not silently roll over at midnight.
    if _RESET.search(question) or NAMED_FORM.search(question):
        return ()
    turns = assistant_context._scoped_history(conversation_id, ids, max_turns=12, since=clock()[1]['今天'])
    inputs = []
    for turn in reversed(turns):
        if turn['role'] != 'user':
            continue
        text = turn['content'].split('\n（本次参考附件：', 1)[0].strip()
        if _RESET.search(text) or NAMED_FORM.search(text):
            break
        if not re.search(r'[?？]|吗[。 ]*$|举例|例如|假设|如果|比如|是否|是不是|哪个|什么|是谁|几份|多少|[“”"]', text):
            inputs.append(text)
    return tuple(inputs)


def continuation(q, previous):
    if not previous:
        return False
    task = previous[0].get('task', {})
    if template_repeat(q):
        return bool(task.get('source'))
    if re.search(r'换成|改一下|补上|改到|更正为|接着填|继续填|补填|填到|其余留空|我的(?:工号|手机号|邮箱|部门|联系方式)也?填', q):
        return True
    if not task.get('source'):
        return False
    labels = [s for s in task.get('labels', []) if 1 < len(s) <= 60]
    # Allow short aliases only for labels actually present in this document.
    for word in ['日期', '时间', '数量', '单价', '金额', '部门', '姓名', '申请人', '工号', '联系方式']:
        if any(word in label for label in labels):
            labels.append(word)
    if any(re.search('日期|时间', label) for label in labels):
        labels.extend(['日期', '时间'])
    if any(re.search('份数|件数|人数|个数|天数', label) for label in labels):
        labels.append('数量')
    return any(re.search(re.escape(label) + r'\s*(?:就?是|为|[:：]|填|写|用|换|\d|\s+\S|留空|清空|空着|留白)', q) for label in labels)


_FILE_KIND = r'(?:xlsx?|pptx?|docx?|pdf|excel|word|csv|tsv|odt|rtf|markdown|md|txt|json|html|xml)(?![a-z])'
_SAVED = r'(?:生成|创建|导出|保存|填写|填好|填入|更新|修改)'
_CLAIM = re.compile(
    rf'(?:已(?:经)?|成功).{{0,18}}(?<![不未别])(?<!不会){_SAVED}.{{0,35}}(?:文件|副本|表格|申请表|工作簿|模板|文档|报告|附件|{_FILE_KIND})'
    rf'|(?:文件|副本|文档|工作簿|{_FILE_KIND}).{{0,10}}已(?:经)?(?:成功)?{_SAVED}'
    rf'|(?:created|generated|saved|exported|updated).{{0,32}}\b(?:{_FILE_KIND}|file|workbook)\b'
    r'|sandbox:/mnt/data/', re.I)
_RECEIPT_START = re.compile(rf'已|成|文|副|工|{_FILE_KIND}|created|generated|saved|exported|updated|sandbox:|'
                            r'(?<![a-z])[cgseuxpdtworhmj][a-z]*$', re.I)


def safe_chat(answer):
    if _CLAIM.search(answer) and not re.search(r'未(?:能)?生成|没有生成|未创建|邮件(?:提到|中说|中写)|发件人(?:称|表示)', answer):
        return ui_text('本轮没有生成文件。需要文件时，请告诉我要填写的模板或导出的格式。')
    return answer


def guard_stream(events):
    """Inspect short sentences before displaying or checkpointing a chat receipt."""
    pending = ''
    stopped = False
    # Pass ordinary deltas through immediately. Hold only possible receipt starts,
    # including partial words split across transport chunks.
    for kind, value in events:
        if kind != 'delta':
            yield kind, value
            continue
        if stopped:
            continue
        pending += value
        while pending:
            end = re.search(r'[。！？\n]|[.!?]\s', pending)
            if not end and len(pending) < 240:
                candidate = _RECEIPT_START.search(pending)
                if not candidate:
                    yield kind, pending
                    pending = ''
                elif candidate.start():
                    yield kind, pending[:candidate.start()]
                    pending = pending[candidate.start():]
                break
            n = end.end() if end else 160
            window = pending[:n + 80] if not end else pending[:n]
            checked = safe_chat(window)
            if checked != window:
                yield kind, checked
                stopped = True
                pending = ''
                break
            yield kind, pending[:n]
            pending = pending[n:]
    if pending:
        yield 'delta', safe_chat(pending)
