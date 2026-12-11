"""Local query interpretation shared by the search box and advanced search.

This handles explicit conditions, not arbitrary natural-language reasoning.
Unrecognised words remain keyword terms; quoted text is never rewritten.
"""
import re
import shlex
import json
from datetime import date, timedelta
from calendar import monthrange

_FIELDS = {
    '发件人': 'from', '发送人': 'from', '寄件人': 'from',
    '往来联系人': 'with', '收件人': 'to', '接收人': 'to', '抄送': 'to',
    '主题': 'subject', '标题': 'subject',
    '附件名': 'filename', '附件名称': 'filename', '文件名': 'filename',
    '开始日期': 'after', '结束日期': 'before', '邮件范围':'in', '处理状态':'state', '分类':'category',
}
_VALUE_NAMES = {
    'in': {'all':'全部正常邮件','inbox':'收件箱','sent':'已发送','drafts':'草稿','trash':'已删除','spam':'垃圾邮件','quarantine':'隔离区'},
    'state': {'unhandled':'待处理','reply':'待回复','waiting':'等待反馈','later':'稍后处理','done':'已完成','due':'等待反馈已到期','focus':'重点邮件'},
}
_FIELD_NAMES = '|'.join(sorted(_FIELDS, key=len, reverse=True))
_DAY = r'(?:(?:\d{4}年)?\d{1,2}月\d{1,2}(?:日|号)?|\d{4}[-/]\d{1,2}[-/]\d{1,2})'
_DATE_JOIN = r'\s*(?:至|到|[~～—–-])\s*'
_INTERVAL = rf'(?:从\s*)?{_DAY}{_DATE_JOIN}(?:{_DAY}|\d{{1,2}}[日号])(?:之间|期间)?'
_RELATIVE = (r'今天|昨天|前天|(?:本|这|上)(?:周|个?星期|个?礼拜)|(?:本|这|上)个?月|'
             r'(?:本|这|上)个?季度|今年|去年|(?:最近|过去|近)\s*(?:\d{1,4}|[一二两三四五六七八九十]+)\s*(?:天|周|个?星期)')
_WEEKDAY = r'(?:(?:上|本|这|下)个?)?(?:周|星期|礼拜)(?:一(?!共)|[二三四五六日天])'
_MONTH = r'(?:\d{4}年)?\d{1,2}月'
_DATES = (rf'(?:{_INTERVAL}|(?:从)?{_DAY}(?:以来|起|开始)|(?:截至|截止到|直到){_DAY}|'
          rf'{_WEEKDAY}(?:{_DATE_JOIN}{_WEEKDAY})?|{_DAY}|{_MONTH}|{_RELATIVE})')
_UNREAD = r'(?:未读|尚未阅读|还没读|还没看(?:过)?|没读过|没看过)'
_ATTACHMENT = r'(?:(?:带有|含有|附带|带着|包含|有|带|含)附件)'

_PERSON = r'[^\s，；;,。！？?!：:、]+?'
_MAIL = r'(?:电子邮件|邮件|信件|来信)'
_WHICH_MAIL = r'(?:哪些|哪几封|哪一封|哪封)'
_COUNT_MAIL = r'(?:多少封?|几封)'
_SEND_VERB = r'(?:发送|寄来|发来|寄|发)'
_ASK_AMOUNT = r'(?:一共|总共|总计|共计|共)'
# Optional particles and quantities belong to the question, never to the contact.
_MAIL_TAIL = rf'(?:都?有哪些|有哪几封|(?:{_ASK_AMOUNT}|还)?有?{_COUNT_MAIL})?(?:呢|了吗|吗|嘛|吧)?'
_MAIL_QUANTITY = r'(?:所有|全部|历史)'
_TRAILING_FILTERS = rf'(?:的?(?:{_ATTACHMENT}|{_UNREAD}))*'
_PERSON_END = rf'\s*(?:的?{_MAIL_QUANTITY})?(?P<filters>{_TRAILING_FILTERS})(?:的?{_MAIL}|的)?{_MAIL_TAIL}[。！？!?]*(?=\s|$)'
_NEW_TOPIC = re.compile(r'^(?:换个话题|换一个话题|另一个问题|不说这个了|先不说这个|说点别的|另外|重新)[，,、：:\s]*')
_COURTESY = r'(?:(?:你好|您好|小邮|能不能|可不可以|能否|可以|能(?=帮|查|找|搜)|我想知道|我想问问|我想问|我想|请问|请(?:你)?|麻烦(?:你)?|你?帮我|帮忙|(?:只)?告诉我)[，,、：:\s]*)+'
_QUERY_PREFIX = re.compile(
    rf'^(?:{_COURTESY})?(?:给我)?'
    r'(?:再)?(?:只看看|只看|仅看|只保留|只要|有没有|(?:只|仅)?(?:查询|查找|搜索|查看|筛选|看看|找到|找出|查到|查出|显示|列出|筛出|检索|找一找|搜一搜|查一查|找找|搜搜|查查|找|搜|查|筛|看))'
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
# One grammar for sender, delivery to a recipient, and “给某人发” word order.
_PERSON_QUERY = re.compile(
    rf'^(?P<sender>{_PERSON})\s*(?P<period>{_DATES})?(?:{_ASK_AMOUNT}|都|有没有|是否|有(?=给|发|寄))?'
    rf'(?:(?P<to>发给|发送给|寄给)(?P<recipient>{_PERSON})(?:的|过|了)?(?:{_WHICH_MAIL}|{_COUNT_MAIL})?'
    rf'|给(?P<indirect>{_PERSON}){_SEND_VERB}(?:过来|来|过|了|的)?(?:{_WHICH_MAIL}|{_COUNT_MAIL}|(?:什么|啥)(?={_MAIL}))?'
    rf'|(?:的)?来信'
    rf'|{_SEND_VERB}(?:过来|来|过|了|的)(?:的|{_WHICH_MAIL}|{_COUNT_MAIL}|(?:什么|啥)(?={_MAIL}))?'
    rf'|{_SEND_VERB}(?:{_WHICH_MAIL}|{_COUNT_MAIL}|(?={_MAIL})))'
    rf'{_PERSON_END}'
)
_EXCHANGE_QUANTITY = rf'(?:{_ASK_AMOUNT})?(?:有过|有)?(?:{_COUNT_MAIL}|{_WHICH_MAIL}|{_MAIL_QUANTITY})?'
_CORRESPONDENCE = re.compile(
    rf'^(?:(?:我)?(?:和|与|跟))?\s*(?P<name>{_PERSON})(?:和我|与我|跟我)?'
    rf'(?:之间)?(?P<period>{_DATES})?的?{_EXCHANGE_QUANTITY}(?:邮件)?(?:往来|来往)过?的?{_EXCHANGE_QUANTITY}'
    rf'(?P<filters>{_TRAILING_FILTERS})(?:的?{_MAIL})?{_MAIL_TAIL}$')


def _ambiguous_correspondent(name):
    return bool(_UNSUPPORTED_PERSON.search(name) or name in {'我','他','她','对方','谁','他们','她们'}
                or re.search(r'^(?:总结|分析|关于|不是|除了|排除)', name))


_INITIAL_PERSON = re.compile(
    rf'^(?P<role>来自|发给|发送给|寄给)\s*(?P<name>{_PERSON}){_PERSON_END}'
)
_RECEIVE_PERSON = re.compile(
    rf'^(?P<name>{_PERSON})(?P<period>{_DATES})?(?:{_ASK_AMOUNT}|都|有没有)?收到(?:了|过|的)?'
    rf'(?:{_WHICH_MAIL}|{_COUNT_MAIL})?{_PERSON_END}'
)
_GIVE_PERSON = re.compile(rf'^给\s*(?P<name>{_PERSON}){_SEND_VERB}(?:的|来|过|了)(?:的|{_WHICH_MAIL}|{_COUNT_MAIL})?{_PERSON_END}')
_ENGLISH_PERSON = re.compile(
    r'^(?:(?:all\s+)?(?:e-?mails?|messages?)\s+)?(from|to)\s+'
    r'([^,;!?]+?)(?=\s+(?:and\s+)?(?:unread\b|with\s+attachments\b|\w+:)|[.!?]?$)', re.I)
_UNSUPPORTED_PERSON = re.compile(r'^(?:不是|并非|除了|排除|不要)|(?:并未|没有|没)$|或者|以及|、|[\u3400-\u9fff]{2}[和或][\u3400-\u9fff]{2}')


def without_topic_prefix(query):
    return _NEW_TOPIC.sub('', query.strip(), count=1)


def followup_query(query):
    return re.sub(r'^(?:(?:其中|这批(?:邮件)?(?:里面|里|中)|这些(?:邮件)?(?:里面|里|中)|在这些邮件中)[，,\s]*|(?:改为|改成|换成|换为|改看|换看)\s*)+', '', query.strip())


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
    correspondence = _CORRESPONDENCE.fullmatch(clause)
    if correspondence and not _ambiguous_correspondent(correspondence['name']):
        parts = ['with:' + shlex.quote(correspondence['name'])]
        if initial_period or correspondence['period']:
            parts.append(initial_period[1] if initial_period else correspondence['period'])
        parts.extend(re.findall(rf'{_ATTACHMENT}|{_UNREAD}', correspondence['filters']))
        return ' '.join(parts)
    clause = re.sub(r'^(?:我)?收到(?:过|的)?(?=.+(?:发|寄))', '', clause)
    if not _RECEIVE_PERSON.match(clause) and not re.search(r'发|寄', clause):
        clause = re.sub(r'^(?:我)?收到(?:过)?(?=.+的(?:邮件|信件))', '来自', clause)
    topic = re.search(r'关于\s*([^:：，,；;]+?)\s*的(?:邮件|信件)[。！？!?]*$', clause)
    if topic:
        clause = clause[:topic.start()] + '邮件'
    if clause.startswith('已发送给'):
        clause = '我' + clause[1:]
    match = _RECEIVE_PERSON.match(clause) or _GIVE_PERSON.match(clause) or _INITIAL_PERSON.match(clause)
    if match:
        from_person = match.groupdict().get('role') == '来自'
        sender = _person_value(match['name']) if from_person else ''
        recipient = '' if from_person else _person_value(match['name'])
    else:
        match = _PERSON_QUERY.match(clause)
        if not match:
            return None
        sender = _person_value(match['sender'])
        recipient = _person_value(match['recipient'] or match['indirect'] or '')
    if not (sender or recipient) or any(_UNSUPPORTED_PERSON.search(value) or re.search(r'的(?:邮件|信件)|(?:说|讲)(?:了)?(?:什么|啥)', value) for value in (sender, recipient)):
        return None
    if any(value in _FOLDER_NAMES or value in {'一', '总', '共', '一共', '总共', '新'} or re.match(r'^(?:把|总结|概括|提炼|分析|梳理|回复|转发|删除|标记|打印|导出|同步|这封|这些|所有邮箱|请帮|能帮|帮忙|收到|发件人是|收件人是)', value)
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
    named = re.match(r'^(?:往来联系人|发件人|发送人|寄件人|收件人|接收人|with|from|to)\s*(?:是|为|[:：])?\s*([^\s,，;；]+)', text, re.I)
    if named and _UNSUPPORTED_PERSON.search(named[1]):
        return True
    text = _mail_question_clause(text.rstrip('。！？!?'))
    correspondence_text = re.sub(rf'^(?:{_DATES})(?:的)?\s*', '', text)
    correspondence_text = re.sub(rf'^{_MAIL_QUANTITY}(?:的)?', '', correspondence_text)
    correspondence = _CORRESPONDENCE.fullmatch(correspondence_text)
    if correspondence:
        return _ambiguous_correspondent(correspondence['name'])
    match = _RECEIVE_PERSON.match(text) or _GIVE_PERSON.match(text) or _INITIAL_PERSON.match(text) or _PERSON_QUERY.match(text)
    return bool(match and any(_UNSUPPORTED_PERSON.search(value) or value in {'他','她','对方','他们','她们','谁'}
                              for value in match.groupdict().values() if value))


def _mail_question_clause(text):
    """Unwrap a request around its mail conditions after quoted literals are hidden."""
    text = re.sub(r'^(?:不要|不用|别)(?:动|切换|筛选|打开)(?:邮件)?列表[，,\s]+', '', text)
    text = re.sub('^' + _COURTESY, '', text)
    text = re.sub(r'^(?:统计|数一数|数一下)(?:一下|下)?', '', text)
    listed = re.fullmatch(r'(?:把|将)(.+?)(?:都)?(?:列出来|找出来|筛出来|列一下|显示出来|给我看看)(?:吧|好吗)?', text)
    if listed:
        text = listed[1]
    text = re.sub(rf'^(?:有?{_WHICH_MAIL}|(?:{_ASK_AMOUNT}|还)?有?{_COUNT_MAIL}){_MAIL}(?:是)?(?=(?:.+(?:发|寄)|来自|{_UNREAD}|{_ATTACHMENT}))', '', text)
    text = re.sub(rf'^(?:有?{_WHICH_MAIL}|(?:{_ASK_AMOUNT}|还)?有?{_COUNT_MAIL})(?:是)?(?={_DATES}|{_UNREAD}|{_ATTACHMENT})', '', text)
    text = re.sub(rf'({_MAIL})(?:中|里)?(?:还)?有?{_COUNT_MAIL}(?={_UNREAD}|{_ATTACHMENT})', '', text)
    text = re.sub(rf'^(?:{_WHICH_MAIL}{_MAIL}的|邮件的?)(?=主题|标题|附件名|文件名)', '', text)
    text = re.sub(r'^(主题|标题|附件名(?:称)?|文件名)(?:里|中)(?:有|含有|包含)', r'\1包含', text)
    text = re.sub(rf'^(?:{_WHICH_MAIL})是(?=.+(?:发|寄))', '', text)
    # An omitted sender in “本周发的” belongs to the previous search. Only an
    # explicit first-person direction supplies a mailbox (“我发的” / “我收到的”).
    dated_mail = re.fullmatch(
        rf'(?:(?:在)?({_FOLDER_PATTERN})(?:里|内|中)?的?\s*)?'
        rf'({_DATES})\s*(?:(我)\s*)?(?:{_ASK_AMOUNT}|都|还)?(?:新)?(收到|接收|收|发来|发送|发出|寄来|寄出|发|寄)'
        rf'(?:过来|过|来|了)?(?:的)?(?:{_WHICH_MAIL}|{_COUNT_MAIL})?'
        rf'({_TRAILING_FILTERS})(?:的?{_MAIL}|的)?{_MAIL_TAIL}', text)
    if dated_mail:
        explicit_folder, period, first_person, verb, filters = dated_mail.groups()
        folder = f'{explicit_folder}里' if explicit_folder else ''
        if not folder and (first_person or (verb.startswith('收') and re.search(_MAIL,text))):
            folder = '收件箱里' if verb in {'收','收到','接收'} else '已发送里'
        return folder + period + (' ' + filters.lstrip('的') if filters else '')
    dated_have = re.fullmatch(
        rf'(?:(?:在)?({_FOLDER_PATTERN})(?:里|内|中)?的?\s*)?'
        rf'({_DATES})\s*(?:(?:在)?({_FOLDER_PATTERN})(?:里|内|中)?的?\s*)?'
        rf'(?:{_ASK_AMOUNT}|都|还)?有(?:{_WHICH_MAIL}|{_COUNT_MAIL})'
        rf'({_TRAILING_FILTERS})(?:的?{_MAIL}){_MAIL_TAIL}', text)
    if dated_have:
        pre_folder, period, post_folder, filters = dated_have.groups()
        folder_name = pre_folder or post_folder
        folder = f'{folder_name}里' if folder_name else ''
        return folder + period + (' ' + filters.lstrip('的') if filters else '')
    text = re.sub(rf'^({_DATES})(?:都)?有哪些(?={_UNREAD}|{_ATTACHMENT})', r'\1 ', text)
    return text


class InvalidMailPeriod(ValueError):
    pass


def _period_bounds(label, today):
    """Return inclusive local calendar dates for one recognized mail period."""
    since = re.fullmatch(rf'(?:从)?({_DAY})(?:以来|起|开始)', label)
    until = re.fullmatch(rf'(?:截至|截止到|直到)({_DAY})', label)
    if since or until:
        day, _ = _period_bounds((since or until)[1], today)
        return (day, None) if since else (None, day)
    weekdays = re.fullmatch(rf'({_WEEKDAY})(?:{_DATE_JOIN}({_WEEKDAY}))?', label)
    if weekdays:
        def weekday(token, fallback):
            offset = {'上':-1,'下':1,'本':0,'这':0}.get(token[0],fallback)
            index = '一二三四五六日'.index(token[-1].replace('天','日'))
            return today + timedelta(days=7*offset+index-today.weekday()), offset
        start, offset = weekday(weekdays[1], 0)
        end = weekday(weekdays[2], offset)[0] if weekdays[2] else start
        if end < start:
            raise InvalidMailPeriod('开始日期不能晚于结束日期。')
        return start, end
    month = re.fullmatch(r'(?:(\d{4})年)?(\d{1,2})月', label)
    if month:
        try:
            first = date(int(month[1] or today.year), int(month[2]), 1)
        except ValueError as exc:
            raise InvalidMailPeriod('月份无效，请核对年月。') from exc
        return first, first.replace(day=monthrange(first.year, first.month)[1])
    explicit = re.fullmatch(rf'(?:从\s*)?({_DAY})(?:{_DATE_JOIN}({_DAY}|\d{{1,2}}[日号])(?:之间|期间)?)?', label)
    if explicit:
        left, right = explicit.groups()
        def parts(token):
            return [int(number) for number in re.findall(r'\d+', token)]
        start = parts(left)
        end = parts(right) if right else start.copy()
        if len(end) == 1:
            end.insert(0, start[-2])
        # For a yearless December–January range, anchor to the current year on
        # the side containing today. An explicitly supplied year takes priority.
        crosses_year = start[-2] > end[-2]
        if len(start) == 2:
            year = end[0] - crosses_year if len(end) == 3 else today.year - (crosses_year and today.month <= end[-2])
            start.insert(0, year)
        if len(end) == 2:
            end.insert(0, start[0] + crosses_year)
        try:
            first, last = date(*start), date(*end)
        except ValueError as exc:
            raise InvalidMailPeriod('日期不存在，请核对年月日。') from exc
        if first > last:
            raise InvalidMailPeriod('开始日期不能晚于结束日期。')
        return first, last
    rolling = re.fullmatch(r'(?:最近|过去|近)\s*(\d+|[一二两三四五六七八九十]+)\s*(天|周|个?星期)', label)
    if rolling:
        amount, unit = rolling.groups()
        if amount.isdigit():
            count = int(amount)
        else:
            digits = '一二三四五六七八九'
            amount = amount.replace('两','二')
            if not re.fullmatch(r'[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九]', amount):
                raise InvalidMailPeriod('请用天数或周数指定时间范围。')
            tens, sep, ones = amount.partition('十')
            count = (digits.index(tens)+1 if tens else 1)*10 if sep else digits.index(amount)+1
            if ones:
                count += digits.index(ones)+1
        days = count * (1 if unit == '天' else 7)
        if not 1 <= days <= 3660:
            raise InvalidMailPeriod('请输入 1 至 3660 天以内的时间范围。')
        return today-timedelta(days=days-1), today
    if label in {'今天','昨天','前天'}:
        day = today-timedelta(days={'今天':0,'昨天':1,'前天':2}[label])
        return day, day
    if label.endswith(('周','星期','礼拜')):
        monday = today-timedelta(days=today.weekday())
        return (monday-timedelta(days=7), monday-timedelta(days=1)) if label.startswith('上') else (monday,today)
    if label.endswith(('月','季度')):
        step = 3 if label.endswith('季度') else 1
        first = today.replace(month=(today.month-1)//step*step+1,day=1)
        if label.startswith('上'):
            end = first-timedelta(days=1)
            return end.replace(month=end.month-step+1,day=1), end
        return first, today
    if label == '去年':
        return date(today.year-1,1,1), date(today.year-1,12,31)
    return date(today.year,1,1), today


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
    unwrapped = False
    if not re.search(rf'^(?:[a-z_]+:|(?:{_FIELD_NAMES})(?:是|为|包含|含有|[:：]))', text, re.I):
        clause = _mail_question_clause(text)
        unwrapped = clause != text
        text = clause
        workflow = re.fullmatch(rf'(待回复|等待反馈|待处理|稍后处理|已完成)(?:的?{_MAIL}){_MAIL_TAIL}', text)
        if workflow:
            state = next(key for key, label in _VALUE_NAMES['state'].items() if label == workflow[1])
            text = 'state:' + state
        # A date or an unread/attachment condition can itself be the question's subject.
        text = re.sub(rf'^((?:{_DATES}|{_UNREAD}|{_ATTACHMENT})(?:的?{_MAIL}|的)?){_MAIL_TAIL}$', r'\1', text)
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
        if remainder in ('邮件','信件') or re.fullmatch(
            rf'(?:{_ASK_AMOUNT}|都|还)?(?:(?:新)?(?:收到|接收|收)|有)(?:了|过|的)?(?:{_WHICH_MAIL}|{_COUNT_MAIL})?'
            rf'(?:的?{_MAIL})?{_MAIL_TAIL}', remainder
        ):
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
        if operator in {'from','to'} or (operator in {'subject','filename'} and (prefix or unwrapped or '\ue000' in value)):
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
        start, end = _period_bounds(match[1], today)
        return ' '.join(f'{key}:{day.isoformat()}' for key, day in [('after',start),('before',end)] if day)
    text = re.sub(r'(?<!\S)(' + _DATES + r')(?:的?(?:邮件|信件))?(?!\S)', period, text)
    if unwrapped and not re.search(r'(?<!\S)(?:with|from|to|subject|filename|after|before|in|state|category|has|is):', text):
        return original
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
    explicit = re.search(r'(?<!\S)(?:with|from|to|subject|filename|after|before|in|state|category|has|is):', query, re.I)
    # Ordinary prose, apostrophes and punctuation keep their keyword meaning.
    if expanded == query and not explicit and not re.search(r'(?:^|\s)["\']', query):
        criteria = {'query':query,'text':query,'terms':query.split()[:12]}
    else:
        criteria = normalize_search_criteria({'query':query})
    return describe_criteria(criteria)


def describe_criteria(criteria):
    """Format validated fields for the search box and its removable chips."""
    tokens = []
    names = {'correspondent':'with','sender':'from','recipient':'to','subject':'subject','filename':'filename',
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
    display_fields = {'correspondent':'往来联系人是','sender':'发件人是','recipient':'收件人是','subject':'主题包含','filename':'附件名包含',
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
