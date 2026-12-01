"""Local query interpretation shared by the search box and advanced search.

This handles explicit conditions, not arbitrary natural-language reasoning.
Unrecognised words remain keyword terms; quoted text is never rewritten.
"""
import re
import shlex
import json
from datetime import date, timedelta

_FIELDS = {
    '发件人': 'from', '发送人': 'from', '寄件人': 'from',
    '收件人': 'to', '接收人': 'to', '抄送': 'to',
    '主题': 'subject', '标题': 'subject',
    '附件名': 'filename', '附件名称': 'filename', '文件名': 'filename',
    '开始日期': 'after', '结束日期': 'before', '邮件范围':'in', '处理状态':'state', '分类':'category',
}
_VALUE_NAMES = {
    'in': {'all':'全部正常邮件','inbox':'收件箱','sent':'已发送','drafts':'草稿','trash':'已删除','spam':'垃圾邮件','quarantine':'隔离区'},
    'state': {'unhandled':'待处理','reply':'待回复','waiting':'等待反馈','later':'稍后处理','done':'已完成','due':'等待反馈已到期','focus':'重点邮件'},
}
_FIELD_NAMES = '|'.join(sorted(_FIELDS, key=len, reverse=True))
_DATES = r'(?:今天|昨天|前天|本周|这周|上周|上个星期|本月|这个月|上个月|上月|今年|去年|(?:最近|过去|近)\s*(?:\d{1,4}\s*天|一周|两周))'
_UNREAD = r'(?:未读|尚未阅读|还没读|没读过)'
_ATTACHMENT = r'(?:(?:带有|含有|包含|有|带|含)附件)'

_PERSON = r'[^\s，；;,。！？?!：:、]+?'
_MAIL = r'(?:邮件|信件)'
_MAIL_QUANTITY = r'(?:所有|全部|历史)'
_TRAILING_FILTERS = rf'(?:的?(?:{_ATTACHMENT}|{_UNREAD}))*'
_PERSON_END = rf'\s*(?:的?{_MAIL_QUANTITY})?(?P<filters>{_TRAILING_FILTERS})(?:的?{_MAIL}|的)?(?:有哪些|有哪几封|呢|了吗|吗)?[。！？!?]*(?=\s|$)'
_NEW_TOPIC = re.compile(r'^(?:换个话题|换一个话题|另一个问题|不说这个了|先不说这个|说点别的|另外|重新)[，,、：:\s]*')
_COURTESY = r'(?:(?:你好|您好|小邮|能不能|可不可以|能否|可以|能(?=帮|查|找|搜)|我想|请问|请(?:你)?|麻烦(?:你)?|你?帮我|帮忙|告诉我)[，,、：:\s]*)+'
_QUERY_PREFIX = re.compile(
    rf'^(?:{_COURTESY})?(?:给我)?'
    r'(?:再)?(?:只看|仅看|只要|有没有|(?:只|仅)?(?:查询|查找|搜索|查看|筛选|看看|找到|找出|查到|查出|显示|列出|筛出|检索|找一找|搜一搜|查一查|找找|搜搜|查查|找|搜|查|筛|看))'
    r'(?:一下|下)?[，,、：:\s]*'
)
_ENGLISH_PREFIX = re.compile(r'^(?:please\s+)?(?:show|find|list|display|filter|search(?:\s+for)?)(?:\s+me)?\s+', re.I)
_ALL_ACCOUNTS = re.compile(r'^(?:(?:请|帮我|麻烦|在|跨)\s*)*(?:所有|全部|各个|各)(?:的)?(?P<scope>邮箱(?:账号)?|账号|收件箱)(?:里|内|中|范围内)?的?[，,、：:\s]*')
_FOLDER_NAMES = {
    '收件箱':'inbox', '发件箱':'sent', '已发送':'sent', '草稿箱':'drafts', '草稿':'drafts',
    '回收站':'trash', '已删除':'trash', '垃圾箱':'trash', '垃圾邮件':'spam', '隔离区':'quarantine',
}
_FOLDER_PATTERN = '|'.join(_FOLDER_NAMES)
_FOLDER_PREFIX = re.compile(rf'^(?:在)?({_FOLDER_PATTERN})(?:(?:里|内|中)(?:的)?|的|(?={_MAIL}$)|$)')
_PERSON_QUERY = re.compile(
    rf'^(?P<sender>{_PERSON})\s*(?P<period>{_DATES})?'
    rf'(?:(?P<to>发给|发送给|寄给)(?P<recipient>{_PERSON})|'
    rf'(?P<to_me>给我(?:发的|发过的|发过哪些|发了哪些))|(?:发过来的|发来的|发过的|发的|发送的|寄来的|寄的|(?:都)?(?:发了|发过|发送了|寄了)(?:哪些|什么)))'
    rf'{_PERSON_END}'
)
_INITIAL_PERSON = re.compile(
    rf'^(?P<role>来自|发给|发送给|寄给)\s*(?P<name>{_PERSON}){_PERSON_END}'
)
_GIVE_PERSON = re.compile(rf'^给\s*(?P<name>{_PERSON})(?:发的|寄的|发过的){_PERSON_END}')
_ENGLISH_PERSON = re.compile(
    r'^(?:(?:all\s+)?(?:e-?mails?|messages?)\s+)?(from|to)\s+'
    r'([^,;!?]+?)(?=\s+(?:and\s+)?(?:unread\b|with\s+attachments\b|\w+:)|[.!?]?$)', re.I)
_UNSUPPORTED_PERSON = re.compile(r'^(?:不是|并非|除了|排除|不要)|或者|以及|、|[\u3400-\u9fff]{2}[和或][\u3400-\u9fff]{2}')


def without_topic_prefix(query):
    return _NEW_TOPIC.sub('', query.strip(), count=1)


def followup_query(query):
    return re.sub(r'^(?:(?:其中|这些(?:邮件)?(?:里面|里|中)|在这些邮件中)[，,\s]*|(?:改为|改成|换成)\s*)+', '', query.strip())


def search_prefix(text):
    return _QUERY_PREFIX.match(text) or _ENGLISH_PREFIX.match(text)


def split_all_accounts(query):
    command = search_prefix(query)
    text = query[command.end():] if command else query
    scope = _ALL_ACCOUNTS.match(text)
    if not scope:
        return query, False
    remainder = text[scope.end():].strip()
    if scope['scope'] == '收件箱':
        nested = None if command else search_prefix(remainder)
        if nested:
            remainder = remainder[nested.end():]
        remainder = '收件箱里' + remainder
    elif command:
        # Preserve the verb boundary when the name itself starts with a verb.
        remainder = query[:command.end()].rstrip() + ' ' + remainder
    return remainder, True


def _person_value(value):
    return re.sub(rf'的(?:所有|全部|历史)?{_MAIL}$', '', value.rstrip('。！？!?'))


def _person_parts(text):
    # Recognize the date as a separate condition only when the rest is a mail clause.
    text = re.sub('^' + _COURTESY, '', text)
    initial_period = re.match(rf'^({_DATES})(?:的)?\s*', text)
    clause = text[initial_period.end():] if initial_period else text
    clause = re.sub(rf'^{_MAIL_QUANTITY}(?:的)?\s*(?=\S)', '', clause)
    clause = re.sub(r'^有没有', '', clause)
    clause = re.sub(r'^(?:我)?收到(?:过|的)?(?=.+(?:发|寄))', '', clause)
    if not re.search(r'发|寄', clause):
        clause = re.sub(r'^(?:我)?收到(?:过)?(?=.+的(?:邮件|信件))', '来自', clause)
    topic = re.search(r'关于\s*([^:：，,；;]+?)\s*的(?:邮件|信件)[。！？!?]*$', clause)
    if topic:
        clause = clause[:topic.start()] + '邮件'
    if clause.startswith('已发送给'):
        clause = '我' + clause[1:]
    match = _GIVE_PERSON.match(clause) or _INITIAL_PERSON.match(clause)
    if match:
        from_person = match.groupdict().get('role') == '来自'
        sender = _person_value(match['name']) if from_person else ''
        recipient = '' if from_person else _person_value(match['name'])
    else:
        match = _PERSON_QUERY.match(clause)
        if not match:
            return None
        sender = _person_value(match['sender'])
        recipient = '我' if match['to_me'] else _person_value(match['recipient'] or '')
    if not (sender or recipient) or any(_UNSUPPORTED_PERSON.search(value) for value in (sender, recipient)):
        return None
    if any(re.match(r'^(?:把|总结|概括|提炼|分析|梳理|回复|转发|删除|标记|打印|导出|同步|这封|这些|所有邮箱|请帮|能帮|帮忙|收到|发件人是|收件人是)', value)
           for value in (sender, recipient)):
        return None
    # Do not supply the active account's address as a literal display name.
    # Inbox receives list/alias deliveries too; Sent also covers local sent records.
    mailbox = 'sent' if sender=='我' else 'inbox' if recipient=='我' else ''
    parts = [f'in:{mailbox}'] if mailbox else []
    for operator,value in [('from',sender),('to',recipient)]:
        if value and value!='我':
            parts.append(operator+':'+shlex.quote(value))
    if initial_period:
        parts.append(initial_period[1])
    sender_period = match.groupdict().get('period')
    if sender_period:
        parts.append(sender_period)
    parts.extend(re.findall(rf'{_ATTACHMENT}|{_UNREAD}', match['filters']))
    if topic:
        parts.append(shlex.quote(topic[1]))
    return ' '.join([*parts, clause[match.end():].strip()]).strip()


def needs_person_clarification(query):
    # Only treat a conjunction or negation as ambiguous when it is the person
    # field of a mail clause. Quoted display names and email addresses stay literal.
    command = search_prefix(query)
    text = query[command.end():] if command else query
    text = re.sub(r'["“‘][^"”’]*["”’]|\'[^\']*\'|[\w.+%-]+@[a-zA-Z0-9.-]+', '名', text, flags=re.ASCII)
    named = re.match(r'^(?:发件人|发送人|寄件人|收件人|接收人|from|to)\s*(?:是|为|[:：])?\s*([^\s,，;；]+)', text, re.I)
    if named and _UNSUPPORTED_PERSON.search(named[1]):
        return True
    match = _GIVE_PERSON.match(text) or _INITIAL_PERSON.match(text) or _PERSON_QUERY.match(text)
    return bool(match and any(_UNSUPPORTED_PERSON.search(value) for value in match.groupdict().values() if value))


def expand_natural_query(query, *, today=None):
    today = today or date.today()
    original = str(query or '').strip()
    prefix = search_prefix(original)
    text = original[prefix.end():] if prefix else original
    source = text
    protected = []
    def hide(match):
        value = match[0]
        if value[0] in '“‘':
            value = json.dumps(value[1:-1], ensure_ascii=False)
        protected.append(value)
        return f'\ue000{len(protected)-1}\ue001'
    text = re.sub(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|“[^”]*”|‘[^’]*’', hide, text)
    text = re.sub(r'[，,]\s*(?:谢谢(?:你|您)?|麻烦了)[。！？!?]*$', '', text)
    text = text.rstrip('。！？!?').strip()
    # A follow-up like “只看上周的呢” is a date condition by itself.
    text = re.sub(rf'^({_DATES}|{_ATTACHMENT}|{_UNREAD})(?:的(?:呢|吧)?|呢)$', r'\1', text)
    # Separators count only before a recognised clause, never inside quotes.
    starts = '(?:' + _FIELD_NAMES + '|' + _DATES + '|' + _ATTACHMENT + '|' + _UNREAD + ')'
    text = re.sub(r'^(?:所有|全部)(?=\s*' + starts + ')', '', text).lstrip()
    # Split only adjacent, explicitly named conditions, not arbitrary prose.
    text = re.sub(r'(?<!\S)(' + _DATES + r')(?:的)?(?=' + _FIELD_NAMES + ')', r'\1 ', text)
    text = re.sub(r'(?<!\S)(' + _DATES + r')(?:的)?(?=' + _UNREAD + '|' + _ATTACHMENT + ')', r'\1 ', text)
    text = re.sub(r'(?<!\S)(' + _UNREAD + r')(?:的)?(?=' + _ATTACHMENT + ')', r'\1 ', text)
    text = re.sub(r'(?<!\S)(' + _ATTACHMENT + r')(?:的)?(?=' + _UNREAD + ')', r'\1 ', text)
    text = re.sub(r'(?:并且|而且|同时|以及|且)(?=\s*' + starts + ')', ' ', text)
    text = re.sub(r'[，；;,](?=\s*' + starts + ')', ' ', text)
    text = re.sub(rf'((?:发件人|寄件人|发送人|收件人|接收人)\s*(?:是|为|[:：])\s*[^\s，；;,]+?)的(?={_UNREAD}|{_ATTACHMENT})', r'\1 ', text)
    text = re.sub(rf'(?<!\S)({_ATTACHMENT}|{_UNREAD})的(?:呢|吧)?$', r'\1', text)
    folder = _FOLDER_PREFIX.match(text)
    if folder:
        remainder = text[folder.end():].strip()
        if remainder in ('邮件','信件'):
            remainder = ''
        if remainder:
            parts = _person_parts(remainder)
            if parts:
                remainder = re.sub(r'^in:inbox(?:\s+|$)', '', parts)
        text = f'in:{_FOLDER_NAMES[folder[1]]} {remainder}'.strip()
    else:
        text = _person_parts(text) or text
    text = _ENGLISH_PERSON.sub(lambda m:m[1].lower()+':'+shlex.quote(m[2]), text)
    pattern = r'(?<!\S)(' + _FIELD_NAMES + r')\s*(?:是|为|包含|含有|[:：])\s*[:：]?\s*([^\s，；;,]+)'
    def replace(match):
        value = match[2].strip('，；;,')
        operator = _FIELDS[match[1]]
        # The final “的邮件” describes the requested objects, unless quoted.
        if operator in {'from','to'} or (prefix and operator in {'subject','filename'}):
            value = _person_value(value)
        value = {name:key for key,name in _VALUE_NAMES.get(operator,{}).items()}.get(value,value)
        return operator + ':' + shlex.quote(value)
    text = re.sub(pattern, replace, text)
    text = re.sub(r'(?<!\S)' + _ATTACHMENT + r'(?:的?(?:邮件|信件))?(?!\S)', 'has:attachment', text)
    text = re.sub(r'(?<!\S)' + _UNREAD + r'(?:的?(?:邮件|信件))?(?!\S)', 'is:unread', text)
    # English equivalents use the same hard filters, with no model request.
    text = re.sub(r'\band\s+(?=(?:unread|with\s+attachments)\b)', '', text, flags=re.I)
    text = re.sub(r'(?<!\S)(?:all\s+)?unread(?:\s+(?:e-?mails?|mails?|messages?))?(?!\S)', 'is:unread', text, flags=re.I)
    text = re.sub(r'(?<!\S)(?:e-?mails?\s+)?with\s+attachments(?!\S)', 'has:attachment', text, flags=re.I)
    def period(match):
        label = match[1]
        end = today
        if re.search(r'\d', label):
            days = int(re.search(r'\d+', label)[0])
            if not 1 <= days <= 3660:
                return match[0]
            start = today-timedelta(days=days-1)
        elif label in {'今天','昨天','前天'}:
            start = end = today-timedelta(days={'今天':0,'昨天':1,'前天':2}[label])
        elif label.endswith(('一周','两周')):
            start = today-timedelta(days=13 if label.endswith('两周') else 6)
        elif label in {'本周','这周','上周','上个星期'}:
            start = today-timedelta(days=today.weekday())
            if label in {'上周','上个星期'}:
                end, start = start-timedelta(days=1), start-timedelta(days=7)
        elif label in {'本月','这个月','上个月','上月'}:
            start = today.replace(day=1)
            if label in {'上个月','上月'}:
                end = start-timedelta(days=1)
                start = end.replace(day=1)
        else:
            start = today.replace(month=1,day=1)
            if label == '去年':
                end = start-timedelta(days=1)
                start = end.replace(month=1,day=1)
        return f'after:{start.isoformat()} before:{end.isoformat()}'
    text = re.sub(r'(?<!\S)(' + _DATES + r')(?:的邮件)?(?!\S)', period, text)
    for index, value in enumerate(protected):
        # A placeholder inserted into a field can acquire shell quoting; strip
        # just that wrapper before restoring the original query quotation.
        marker = f'\ue000{index}\ue001'
        text = text.replace(shlex.quote(marker), marker).replace(marker, value)
    return original if text == source else text


def interpret_query(query):
    from .productivity import normalize_search_criteria
    query = str(query or '')[:1000].strip()
    expanded = expand_natural_query(query)
    explicit = re.search(r'(?<!\S)(?:from|to|subject|filename|after|before|in|state|category|has|is):', query, re.I)
    # Ordinary prose, apostrophes and punctuation keep their keyword meaning.
    if expanded == query and not explicit and not re.search(r'(?:^|\s)["\']', query):
        criteria = {'query':query,'text':query,'terms':query.split()[:12]}
    else:
        criteria = normalize_search_criteria({'query':query})
    return describe_criteria(criteria)


def describe_criteria(criteria):
    """Format validated fields for the search box and its removable chips."""
    tokens = []
    names = {'sender':'from','recipient':'to','subject':'subject','filename':'filename',
             'after':'after','before':'before','mailbox':'in','state':'state','category':'category'}
    for field, operator in names.items():
        if criteria.get(field):
            tokens.append({'field':field,'value':criteria[field], 'canonical':operator+':'+shlex.quote(str(criteria[field]))})
    for field, canonical in [('has_attachment','has:attachment'),('unread','is:unread')]:
        if criteria.get(field):
            tokens.append({'field':field,'value':True,'canonical':canonical})
    structured = bool(tokens)
    if criteria.get('terms'):
        tokens.append({'field':'text','value':criteria['text'],'canonical':' '.join(shlex.quote(term) for term in criteria['terms'])})
    display_fields = {'sender':'发件人是','recipient':'收件人是','subject':'主题包含','filename':'附件名包含',
                      'after':'开始日期是','before':'结束日期是','mailbox':'邮件范围是','state':'处理状态是','category':'分类是'}
    for token in tokens:
        field, value = token['field'], token['value']
        if field in display_fields:
            operator = names[field]
            value = _VALUE_NAMES.get(operator,{}).get(value,value)
            text = str(value)
            if (re.search(r'''[\s，；;,:。！？!?“”‘’"'\\]''', text)
                    or (field in {'sender', 'recipient'} and re.search(r'的(?:所有|全部|历史)?(?:邮件|信件)$', text))):
                text = json.dumps(text,ensure_ascii=False)
            token['display'] = display_fields[field] + text
        elif field == 'text':
            token['display'] = ' '.join(json.dumps(term,ensure_ascii=False) for term in criteria['terms'])
        else:
            token['display'] = '有附件' if field == 'has_attachment' else '未读'
    return {'criteria':criteria,'tokens':tokens,'structured':structured,
            'canonical':' '.join(token['canonical'] for token in tokens),
            'display_query':' '.join(token['display'] for token in tokens)}
