"""Reconcile proposed field edits with user input, previous values and template constraints."""
from decimal import Decimal
import re

from . import document_tasks
from .document_sheet_forms import SAMPLE
from .ui_copy import ui_format, ui_text

QTY = re.compile(r'数量|份数|件数|人数|个数|天数|工时|quantity|qty', re.I)
PRICE = re.compile(r'单价|费率|unit\s*price', re.I)
TOTAL = re.compile(r'总金额|总额|合计|小计|金额|总价|amount|total', re.I)
DATE = re.compile(r'日期|时间|\bdate\b', re.I)
TIME = re.compile(r'时间|时刻|\btime\b', re.I)
RATE = re.compile(r'(\d+(?:\.\d+)?)\s*元\s*[/／]\s*[人件个份天台套张本箱小时]')
NUM = r'\d{1,12}(?:\.\d{1,6})?'
EMPTY = re.compile(r'(?:不确定|未知|待确认|待核实|未提供|留空|空着|不详|待补充|待填|none|null|n/?a|tbd)', re.I)
_DRAFT_REQUEST = re.compile(
    r'(?:(?:你|帮我|替我)(?:来|自己|自行|随便)?|自行|随便|自由)(?:编(?!号|码|排|辑)|拟|写|发挥)(?!过|的)'
    r'|代拟|自由发挥')
_NARRATIVE = re.compile(r'小结|总结|自评|自我评价|工作(?:概述|回顾|完成情况|内容|业绩|成果|职责|计划|目标|思路|亮点)|'
                        r'主要(?:工作|业绩|成果)|岗位职责|改进(?:建议|计划|措施|方向)|不足(?:之处)?|'
                        r'(?:明年|下年度?|下一步|今后|未来)(?:工作)?(?:计划|打算|安排|目标)')


def example_image(material):
    text = material.get('text', '')
    if re.search('填写示例|模板示例|仅供示例|样例数据', text):
        return True
    return any(sum(bool(SAMPLE.fullmatch(str(v).strip())) for v in row) >= 2
               for table in material.get('_tables', []) for row in table.get('rows', []))


def labels(template):
    fields = {}
    for k, item in template.fields.items():
        if template.fmt == 'xlsx':
            label = template.targets[k]['field']
        else:
            label = item['label']
            token = re.search(r'\{+([^{}]+)\}+', label)
            if token:
                label = token[1]
            elif not item['blank']:
                continue
        fields[k] = re.split(r'[（(]', label)[0].strip(' ：:') or label
    return fields


def draft_fields(template, question, names):
    """Only this turn can authorize drafting, and only for descriptive fields."""
    if template.fmt != 'xlsx':
        return set()
    text = re.sub(r'''"[^"]*"|'[^']*'|“[^”]*”|‘[^’]*’|\s+''', '', question)
    if not _DRAFT_REQUEST.search(text) or re.search(r'不(?:要|可|能|许|准|得|用|是|需要|允许)|禁止|别|严禁|留空|空着|只填', text):
        return set()
    return {k for k, label in names.items()
            if _NARRATIVE.search(label) and not template.targets[k]['numeric']
            and not re.search(r'人名|姓名|负责人|领导|主管|部门|工号|编号|电话|邮箱|地址|分数|得分|评分|等级|日期|时间', label)
            and not (QTY.search(label) or PRICE.search(label) or TOTAL.search(label))}


def _aliases(label):
    names = [label]
    for word in ('部门', '申请人', '联系人', '工号', '联系方式', '手机号', '姓名', '经理', '份数', '数量', '单价', '金额'):
        if label.endswith(word):
            names.append(word)
    if DATE.search(label):
        names.extend(['日期', '时间'])
    if QTY.search(label):
        names.append('数量')
    return names


_ASSIGN = r'就是|是|为|修改为|改成|改为|改到|换成|调整为|更正为|填入|填写|填|用|[:：=]'
_CLEAR = r'留空|空着|清空|留白|不确定|先?别填|不要填|不用填'
_LOCATION = re.compile(r'^(?:把|将)?第\s*\d{1,6}\s*(?:行|页)的?\s*')
_CLAUSES = re.compile(r'[，,。；;、\n]')
_MEASURE = r'(?:元|份|件|个|台|套|箱|张|本|包|人|天|小时)'


def simple_edits(command, labels):
    """Only bypass the model when every clause is a supported edit to a known field."""
    if not command or not labels:
        return False
    fields = {alias for label in labels for alias in _aliases(label) if alias}
    numeric = {alias for label in labels if QTY.search(label) or PRICE.search(label) or TOTAL.search(label)
               for alias in _aliases(label)}
    for clause in _CLAUSES.split(command):
        body = _LOCATION.sub('', clause.strip())
        if document_tasks.date_command(body):
            continue
        clear = re.fullmatch(r'(.+?)\s*(?:留空|空着|清空|留白)', body)
        if clear and clear[1] in fields:
            continue
        number = re.fullmatch(r'(.+?)\s*(?:' + _ASSIGN + r')\s*' + NUM + r'\s*' + _MEASURE + '?', body)
        if not number or number[1] not in numeric:
            return False
    return True


def _explicit(q, label, dates, profile, *, field=None):
    """Only resolve simple assignments locally. Leave free prose to the model."""
    names = re.escape(field) if field else '|'.join(map(re.escape, _aliases(label)))
    hits = list(re.finditer(r'(?:' + names + r')\s*(?:(?:' + _ASSIGN + r')\s*|(?=\d))'
                            r'([^，。；、,\s！!？?]{1,60})', q, re.I))
    value = hits[-1][1] if hits else ''
    if value in ('留空', '空着', '清空', '留白') or re.search(
            r'(?:' + names + r')\s*(?:' + _CLEAR + r')|(?:别填|不要填|不用填)(?:写)?\s*(?:' + names + ')', q):
        return ''
    if DATE.search(label):
        return document_tasks.resolve_day(value, dates)
    if QTY.search(label) or PRICE.search(label) or TOTAL.search(label):
        if not value and QTY.search(label):
            match = re.search(r'(?:改成|改为|换成)\s*(' + NUM + r')\s*(?:份|件|个|台|套|箱|张|本|人|天)', q)
            value = match[1] if match else ''
        number = re.fullmatch('(' + NUM + ')' + _MEASURE + '?', value)
        return number[1] if number else None
    if (not value or value.startswith(('我（', '我(', '本人（', '本人('))) and (label.endswith('申请人') or label == '姓名'):
        name = re.search(r'(?:我|本人)\s*[（(]\s*([\u3400-\u9fff·]{2,6})\s*[）)]', q)
        if name and not re.search('负责人|经理|申请人|开发|工程师|本人|自己|同事|主管|部门|员工|今天|明天', name[1]):
            return name[1]
    if value in ('我', '本人') or any('我的' + word in q for word in _aliases(label)) or (
            re.search(r'我的信息|我的资料|本人信息|本人资料', q)
            and re.search('申请人|本人|部门|工号|联系方式|邮箱|电话|手机|^姓名$', label) and not value):
        key = next((key for key, regex in [('mobile', '手机|电话|联系方式'), ('email', '邮箱|邮件地址'),
                    ('employee_id', '工号|员工编号'), ('department', '部门')] if re.search(regex, label)), 'name')
        return profile.get(key, '')
    if re.search('邮箱|邮件地址|e-?mail', label, re.I) and re.fullmatch(r'[\w.+-]+@[\w.-]+\.\w+', value):
        return value
    if value and not EMPTY.fullmatch(value) and not SAMPLE.fullmatch(value) and re.fullmatch(r'[\w.-]{1,30}', value) and not re.search(r'不确定|别的|其他|其余|就行|然后|按照|模板|不要|改成|的$', value):
        return value
    return None


def _factors(keys, names, row, header_rates):
    counts = [row[k] for k in keys if k in row and QTY.search(names[k])]
    prices = [row[k] for k in keys if k in row and PRICE.search(names[k])] or header_rates
    if len(counts) == len(prices) == 1 and all(re.fullmatch(NUM, v) for v in (counts[0], prices[0])):
        return counts[0], prices[0], Decimal(counts[0]) * Decimal(prices[0])
    return None


def _calculate(template, values, names, explicit, notes, prior):
    rows = {}
    for key, target in template.targets.items():
        rows.setdefault((target['sheet'], target['row']), []).append(key)
    for keys in rows.values():
        if prior and not any(values.get(k) != prior.get(k) and
                             (QTY.search(names[k]) or PRICE.search(names[k]) or TOTAL.search(names[k])) for k in keys):
            continue
        money = [k for k in keys if TOTAL.search(names[k]) and not PRICE.search(names[k])]
        if len(money) != 1:
            continue
        key = money[0]
        rates = list({rate for header in template.targets[keys[0]]['headers'] for rate in RATE.findall(header)})
        # Only clear a derived subtotal. A standalone expense can coexist
        # with a headcount without depending on it.
        if key not in explicit and key in prior and any(
                k in prior and k not in values and (QTY.search(names[k]) or PRICE.search(names[k])) for k in keys):
            old = _factors(keys, names, prior, rates)
            if old and re.fullmatch(NUM, prior[key]) and Decimal(prior[key]) == old[2]:
                values.pop(key, None)
                continue
        factors = _factors(keys, names, values, rates)
        if not factors:
            continue
        count, unit, total = factors
        if key in explicit and not explicit[key]:
            continue
        if key in explicit and Decimal(explicit[key]) != total:
            raise ValueError('填写的金额与数量乘单价不一致，请确认要用哪个金额。')
        values[key] = format(total, 'f')
        notes.append(f'{names[key]}  {count} × {unit} = {values[key]}')


def date_label(labels, requested):
    candidates = {name for name in labels if DATE.search(name)}
    if requested and requested not in ('日期', '时间'):
        candidates &= {requested}
    if len(candidates) != 1:
        raise ValueError('请指定要修改的日期字段。')
    return candidates.pop()


def _assignments(text, grouped, dates, profile):
    """Bind each clause to its most specific field, keeping its own row/page locator."""
    aliases = {}
    for name in grouped:
        for alias in _aliases(name):
            if alias:
                aliases.setdefault(alias.casefold(), set()).add(name)
    if not aliases:
        return
    keys = '|'.join(map(re.escape, sorted(aliases, key=len, reverse=True)))
    pattern = re.compile(r'(?:' + keys + r')(?=\s*(?:' + _ASSIGN + '|' + _CLEAR + r'|\d))', re.I)
    for clause in _CLAUSES.split(document_tasks.clean_instruction(text)):
        clause = clause.strip()
        if not clause:
            continue
        body = _LOCATION.sub('', clause)
        command = document_tasks.date_command(body)
        if command:
            yield date_label(grouped, command['label']), document_tasks.resolve_day(command['day'], dates), clause
            continue
        hits = list(pattern.finditer(clause))
        for i, match in enumerate(hits):
            field = match[0]
            options = aliases[field.casefold()]
            if field not in grouped and len(options) != 1:
                raise ValueError('请指定要修改的完整字段名。')
            label = field if field in grouped else next(iter(options))
            end = hits[i+1].start() if i+1 < len(hits) else len(clause)
            value = _explicit(clause[match.start():end], label, dates, profile, field=field)
            if value is not None:
                yield label, value, clause
        if not hits:
            # Implicit references such as “我的工号也填上” have no assignment verb.
            for label in grouped:
                value = _explicit(clause, label, dates, profile)
                if value is not None:
                    yield label, value, clause


def _position(template, keys, prior, clause, text):
    def numbers(unit):
        pattern = r'第\s*(\d{1,6})\s*' + unit
        return {int(n) for n in (re.findall(pattern, clause) or re.findall(pattern, text))}

    if template.fmt == 'pptx':
        pages = numbers('页')
        if pages:
            keys = [k for k in keys if template.fields[k]['page'] in pages]
        if len(keys) != 1:
            raise ValueError('请指定有该字段的幻灯片页码。')
    elif template.fmt == 'xlsx':
        targets = template.targets
        rows = numbers('行')
        cells = re.findall(r'(?<![a-z0-9])([A-Z]{1,3}\d+)(?![a-z0-9])', clause, re.I)
        sheets = {targets[k]['sheet'] for k in keys}
        selected = {s for s in sheets if s in clause} or {s for s in sheets if s in text}
        if selected:
            keys = [k for k in keys if targets[k]['sheet'] in selected]
        if prior and len(keys) > 1:
            # Locate the record by an actual, previously saved text value in
            # the same row. Never use prices, counts or a template example.
            def position(key):
                return targets[key]['sheet'], targets[key]['row']

            candidates = {position(k) for k in keys}
            matches = {position(k) for k, value in prior.items()
                       if k not in keys and position(k) in candidates and len(value) >= 2
                       and not re.fullmatch(NUM, value) and not DATE.search(targets[k]['field'])
                       and value in clause}
            if matches:
                keys = [k for k in keys if position(k) in matches]
        if rows:
            keys = [k for k in keys if targets[k]['row'] in rows]
        else:
            addressed = [k for k in keys if targets[k]['cell'] in cells]
            if addressed:
                keys = addressed
            elif prior:
                populated = [k for k in keys if k in prior]
                active = {(targets[k]['sheet'], targets[k]['row']) for k in prior}
                keys = populated or [k for k in keys if (targets[k]['sheet'], targets[k]['row']) in active] or keys
        if not keys:
            raise ValueError('指定的行没有可填写的对应字段，请核对行号。')
        if len({targets[k]['sheet'] for k in keys}) > 1 or (len(keys) > 1 and (prior or rows)):
            raise ValueError('多个位置都可以填写这个字段，请指定工作表或行号。')
    return keys[0]


def reconcile(template, proposed, prior, question, evidence, dates, profile, leave_blank=False, *,
              draftable=(), previous_inputs=(), resolved=None):
    names = labels(template)
    values = dict(prior)
    notes = []
    explicit = dict(resolved or {})
    grouped = {}
    for key, label in names.items():
        grouped.setdefault(label, []).append(key)
    command = document_tasks.date_command(question)
    if resolved is None:
        for label, value, clause in _assignments(question, grouped, dates, profile):
            key = _position(template, grouped[label], prior, clause, question)
            explicit[key] = value
    if not prior and previous_inputs:
        for text in previous_inputs:
            try:
                assignments = list(_assignments(text, grouped, dates, {}))
                correction = re.fullmatch(r'我说的(?:就)?是\s*(.+?)[。！!]*', text)
                if correction and (day := document_tasks.resolve_day(correction[1], dates)):
                    assignments.append((date_label(grouped, None), day, text))
                for label, value, clause in reversed(assignments):
                    key = _position(template, grouped[label], {}, clause, text)
                    explicit.setdefault(key, value)
            except ValueError:
                # An ambiguous historical hint is not an instruction for this turn.
                continue
    explicit_labels = {names[k] for k in explicit}
    source_lines = (question if prior else question + '\n' + evidence).splitlines()
    sources = '\n'.join(line for line in source_lines if not line.startswith(('用户本机当前时间 ', '邮件 ', '材料 '))
                        and not re.search(r'模板示例|示例值|样例数据|仅供示例', line))
    for key, raw in proposed.items():
        if not isinstance(raw, (str, int, float)) or isinstance(raw, bool):
            continue
        value = str(raw).strip()
        if not value or EMPTY.fullmatch(value) or SAMPLE.fullmatch(value):
            continue
        if key in names:
            label = names[key]
            if label in explicit_labels:
                continue
            if prior and value not in question and key in prior:
                continue
            source_value = value
            if value in dates and DATE.search(label):
                if value not in question:
                    continue
                value = dates[value]
            if template.fmt == 'xlsx' or re.search('人员|申请人|工号|经理|姓名|部门|日期|电话|金额|数量|邮箱', label):
                # A model's guess, another assistant response and the example row
                # are not evidence. Follow-ups only admit new user-supplied values.
                # Draft prose is never permission to invent metrics or identifiers.
                prose = key in draftable and not re.search(r'[\d%％@]', value)
                # Text can touch a quantity (e.g. 纸张3包). Numeric evidence must
                # still be a complete number, never a substring of 13 or 3.5.
                found = (re.search(r'(?<![\d.])' + re.escape(source_value) + r'(?![\d.])', sources)
                         if re.fullmatch(NUM, source_value) else source_value in sources)
                if not prose and not found:
                    continue
                if (QTY.search(label) or PRICE.search(label) or TOTAL.search(label)) and not re.fullmatch(NUM, value):
                    continue
                if value in ('我', '本人', '自己'):
                    continue
        values[key] = value
    for key, value in explicit.items():
        if value:
            values[key] = value
        elif resolved is not None or re.search('清空|留空|空着|留白', question):
            values.pop(key, None)
    if template.fmt == 'xlsx' and not (prior and command):
        _calculate(template, values, names, explicit, notes, prior)
    if not values and (leave_blank or template.fmt == 'xlsx' and prior and explicit):
        return {}, names, notes + [ui_text('未确认的字段已留空')]
    if not values:
        raise ValueError('未找到有依据的可填写位置，请说明要修改的页码或字段')
    for k, value in values.items():
        item = template.fields[k]
        notes.append(f"{item['page']} · {item['label']}  {value[:160]}")
    written = {names.get(j) for j in values}
    # Ignore unused rows of a repeated table. A fixed rate in the active row,
    # for example, is not missing just because there are blank rows below it.
    active_rows = {}
    if template.fmt == 'xlsx':
        for key in values:
            target = template.targets[key]
            if target['headers']:
                active_rows.setdefault((target['sheet'], target['headers']), set()).add(target['row'])
    missing = []
    for key, label in names.items():
        if label in written or label in ('段落', '表格') or label in missing:
            continue
        if active_rows:
            target = template.targets[key]
            rows = active_rows.get((target['sheet'], target['headers']))
            if rows and target['row'] not in rows:
                continue
        missing.append(label)
    if missing:
        notes.append(ui_format('留空项包括 {0}。', '、'.join(missing[:12])))
    return values, names, notes
