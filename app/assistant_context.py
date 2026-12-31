"""Resolve conversational mail references against account-local saved sources.

Only the user's current question controls routing. Client history, quoted mail
text and model-generated citation strings never authorize a new source scope.
"""
import json
import re

from . import db


def normalized(question):
    text = re.sub(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|“[^”]*”|‘[^’]*’', '\ue000', str(question or ''))
    text = re.sub(r'[\s，,。！？?!、；;：:]', '', text.lower())
    text = re.sub(r'^(?:你好|您好|小邮)', '', text)
    return re.sub(r'^(?:(?:请问|请|麻烦|你帮我|你给我|帮我|给我|能不能|可不可以|能否|可以|能)(?:你)?)+', '', text)


def references_open(question):
    text = normalized(question)
    return bool(re.search(r'(?:这|此|本|当前|正在看|刚打开)(?:的)?(?:一封|封)?邮件|这封|这封信|thisemail|currentemail|^它(?:说|讲|写|提到|要求|主要|内容|重点|风险)', text))


_RESULT_GROUP = r'(?:这些|这几封|那几封|这批|刚才那批|上述|刚才(?:找到|查到|提到|引用|说|筛出)的|上面(?:提到|引用)?的)(?:那几封|几封)?(?:邮件)?'


def references_group(question):
    return bool(re.search(_RESULT_GROUP + r'|刚才(?:那几封|那些|的邮件)|它们|thoseemails|theseemails|thesemessages', normalized(question)))


def requests_result_list(question):
    group = _RESULT_GROUP
    target = r'(?:在|到)?(?:邮箱|邮件)?列表(?:里|中)?'
    return bool(re.fullmatch(
        rf'(?:把|将)?{group}(?:整理|放|列|显示|展示)(?:出来|一下|到)?(?:{target})?(?:去)?'
        rf'|(?:把|将)?{group}{target}(?:列出|列出来|显示|展示)'
        rf'|(?:{target})?(?:列出|看看|显示|查看|展示){group}'
        rf'|(?:都)?(?:列出来|列给我看|在左侧列表显示)(?:吧|看看)?', normalized(question)))


def is_task_analysis(question):
    text = normalized(question)
    return bool(re.search(r'待办|待处理|负责人|谁负责|截止|下一步|需要我|我需要|要我做|该做|要做什么|要做啥|跟进什么|行动项', text))


def is_global_tasks(question):
    text = re.sub(r'^(?:查看|列出|看一下|查一下|看看|看下|查下|查询|显示)', '', normalized(question))
    text = re.sub(r'^(?:梳理一下|整理一下|梳理|整理)(?=我的|今天|今日|当前|全部)', '', text)
    return bool(re.fullmatch(
        r'(?:查看|列出|看看|查询|显示|有哪些|哪些|我的|当前|全部|今天|今日|已经|已|未完成|未处理|过期|逾期|的|有什么)*'
        r'(?:待办|任务|事项)(?:清单|列表|有哪些|是什么|已过期|已经过期|过期了|逾期了|需要处理|要处理|已逾期)?'
        r'|(?:我)?(?:今天|今日)(?:我)?(?:有什么|有哪些|有啥|需要|要|该)(?:要处理|处理|做|完成|忙|干)(?:的事|什么|些什么|事项|啥|什么事|的)?', text))


def asks_for_count(question):
    return bool(re.search(r'多少(?:封|份|条)|(?<![哪这那])几封|数量|总数|数一数|数一下|howmany', normalized(question)))


def latest_detail(question):
    """A fact inside one recent message/document, rather than a list or mailbox count."""
    text = normalized(question)
    return bool(
        re.search(r'最新|最近的?(?:那)?一(?:封|份|次)|最后一(?:封|份|次)|latest|mostrecent', text)
        and re.search(r'多少|几[号日月年天点]|什么|哪天|何时|什么时候|是谁|多久|哪些条款|'
                      r'详情|明细|内容|金额|价格|日期|期限|截止|核对|提取|总结|what|when|howmuch|who', text)
        and not re.search(r'多少封|几封|多少邮件|统计|排行|列出|全部邮件|对比|比较|每封|分别|howmanyemails', text)
    )


def aggregation_kind(question):
    text = normalized(question)
    if re.search(
        r'谁(?:给我|向我|发来|发了|发过|寄来|寄了|联系我)?(?:发|寄)?(?:的|得)?(?:邮件|信件|来信)?最多|'
        r'(?:发|寄)(?:邮件|信件|来信)?最多的是谁|哪个?发件人(?:最多|发的最多|发得最多)|'
        r'按发件人(?:统计|汇总|排行|排名|分布|分组|看看|看下)|发件人(?:排行|排名|分布|统计|top)|'
        r'topsenders?|mostemails?from',
        text,
    ):
        return 'sender'
    if re.search(
        r'每天(?:收到|收了|有|发来|来了)?(?:几封|多少|的)?(?:邮件|信件)?|按(?:天|日|日期)(?:统计|汇总|分布|看看|看下)|'
        r'每日(?:收件|邮件|统计|分布)|哪(?:一)?天(?:收到|收了|来|有)?(?:的)?(?:邮件|信件)?最多|收件趋势|byday|dailycount',
        text,
    ):
        return 'date'
    if re.search(
        r'按(?:ai)?分类(?:统计|汇总|排行|排名|分布|分组|看看|看下)|各类(?:邮件|信件)(?:各)?(?:有)?(?:几封|多少)|'
        r'(?:邮件|收件箱)?分类(?:分布|统计|占比|汇总)|哪些分类(?:最多|有几封)|bycategory',
        text,
    ):
        return 'category'
    return ''


def asks_for_sender_ranking(question):
    return aggregation_kind(question) == 'sender'


def is_content_request(question):
    return bool(re.search(
        r'(?:说|讲|写)(?:了|的)?(?:什么|啥)|大意|总结|概括|提炼|归纳|梳理|汇总|对比|比较|整理成表|做成表|成一张表|谁没交|漏交|'
        r'解释|分析|重点|要点|负责人|截止|下一步|要我做|需要我|我需要|待办|行动项|批量|确认卡|分流规则|自动规则|起草|草稿|'
        r'干什么|干啥|做什么|做啥|负责什么|了解(?:一下|下)?(?:他|她|这个人|对方|某)|画像|职位|角色|背景|风格|态度|评估|判断|'
        r'看看(?:他|她|对方|他们|里面|其中|主要)|告诉我(?:他|她|里面|主要)|算一下|计算|summari[sz]e',
        normalized(question),
    ))


def is_bare_followup(question):
    clauses = [part for part in re.split(r'[，,。！？?!、；;\n]+', str(question or '')) if part.strip()]
    if len(clauses)>1:
        return all(is_bare_followup(part) for part in clauses)
    text = normalized(question)
    text = re.sub(r'^(?:那么|那|然后|接着|接下来|再|顺便|先)+', '', text)
    return bool(re.fullmatch(
        r'(?:总结|概括|提炼|归纳|梳理|分析|解释|说)(?:一下|下)?(?:重点|内容|要点|大意|待办|待办事项|行动项)?(?:一下|吧)?'
        r'|(?:我)?(?:需要|应该|要|该)(?:做|处理|跟进)(?:什么|哪些|啥)(?:呢)?'
        r'|(?:需要|要)(?:我)?(?:做|处理|跟进)(?:什么|哪些|啥)(?:呢)?'
        r'|(?:我)?(?:应该|该|要|需要)(?:怎么|如何)(?:做|处理|推进|跟进|回复)(?:呢)?'
        r'|(?:列成|整理成|梳理成|列出)(?:待办|待办清单|任务清单|行动项)'
        r'|(?:说)?(?:简单|简短|简洁|详细)(?:一点|一些|点)|说人话|谁负责|什么时候截止|有截止时间吗'
        r'|(?:需要|需不需要|要不要|该不该|应该)(?:我)?(?:回复|跟进)(?:吗)?|为什么(?:有风险|可疑|危险)|安全吗|靠谱吗'
        r'|用[一两三四五\d]+(?:句|句话|点)(?:总结|概括|说清楚)'
        r'|(?:它的|这个的)?(?:负责人|截止时间|截止日期)(?:呢|是谁|是什么|有写吗)?'
        r'|(?:具体)?(?:怎么做|怎么推进)|(?:还有)?什么(?:要|需要)注意(?:的)?'
        r'|(?:主要|大概|大致|都)?(?:讲|说|写)(?:了|的)?(?:什么|啥)(?:内容)?|大意是什么'
        r'|(?:继续|展开说说|详细说说|还有呢|接下来呢)(?:吧|吗)?'
        r'|(?:列成|列个|整理成)(?:清单|列表)(?:吧)?'
        r'|summari[sz]e(?:that|them)?|whatshouldido(?:next)?', text))


def should_project_answer(payload, context, run, sources, answer, fallback):
    """Only a completed request to browse actual matches may change the mailbox view."""
    from .search_query import search_prefix, without_topic_prefix

    exact = run is not None and isinstance(run.get('total_matches'), int)
    if not answer.strip() or fallback or (run and (run.get('clarification') or run.get('presentation') == 'summary')):
        return False
    reference_list = requests_result_list(payload.question)
    if not run and not (context or {}).get('show_source_list'):
        return False
    if not exact and not (run and run.get('account_summary')):
        if not sources or re.search(
            r'无法(?:回答|确定|确认|判断)|(?:信息|证据|线索|材料)不足|未能完成回答|'
            r'(?:没(?:有)?|未)(?:找到|查到)(?:相关|匹配|符合)|cannot (?:answer|determine)', answer, re.I
        ):
            return False
        cited = {int(value) for value in re.findall(r'\[email_id:(\d+)\]', answer)}
        if not (reference_list or payload.search_action == 'show_results') and not any(source['id'] in cited for source in sources):
            return False
    question = without_topic_prefix(payload.question)
    text = normalized(question)
    if re.search(r'(?:不要|不用|别|无需)(?:再)?(?:展示|显示|列出|打开|切换|筛选|看|动列表)|'
                 r"只(?:需|要)?(?:告诉我|回答)(?:.{0,20}的)?(?:数量|结论|数字)|don[’']?t(?:show|list|filter)", text):
        return False
    if reference_list or re.search(r'(?:邮件|邮箱)列表(?:里|中)?(?:显示|展示|列出|查看)|'
                                   r'(?:显示|展示|列出)在(?:邮件|邮箱)列表', text):
        return True
    if payload.search_action or (context or {}).get('show_source_list'):
        return True
    if not search_prefix(question) and re.search(r'(?:来信|邮件|信件|往来|来往)(?:了)?[吗嘛]$', text):
        return False
    if run and run.get('account_summary'):
        return True
    if run and run.get('presentation') == 'ranking':
        criteria = run.get('criteria') or {}
        return bool(any(criteria.get(key) for key in ('after', 'before', 'unread', 'has_attachment', 'state', 'category'))
                    or (criteria.get('mailbox') and criteria.get('mailbox') != 'all'))
    if is_bare_followup(question) or re.search(
        r'总结|概括|要点|主要(?:讲|说|内容)|怎么|如何|为什么|是什么|什么时候|截止(?:日期|时间)|'
        r'负责人|能不能签|能否签|建议|翻译|解释|分析|'
        r'(?:说|讲|写)(?:了|的)?什么|(?:回复|收到|同意|完成)了吗|(?:邮件|原文)(?:里|中)(?:说|提|写)的|'
        r'(?:邮件|原文)(?:里|中)的(?:交期|报价|金额|预算|日期|账号)|谁(?:发|寄|写)的|是谁|'
        r'howmuch|summari[sz]e|what(?:is|are|does)|explain|why', text):
        return False
    if not asks_for_count(question) and re.search(r'多少', text):
        return False
    if not run:
        return False
    return True


def _recent_ids(conversation_id):
    if not conversation_id:
        return []
    with db.conn() as c:
        row = c.execute("SELECT sources FROM assistant_messages WHERE conversation_id=? AND role='assistant' ORDER BY id DESC LIMIT 1",
                        (conversation_id,)).fetchone()
    try:
        sources = json.loads(row['sources'] or '[]') if row else []
        return [source['id'] for source in sources if isinstance(source, dict) and isinstance(source.get('id'), int)]
    except (ValueError, TypeError):
        return []


def _valid_ids(values):
    ordered = list(dict.fromkeys(i for i in values or [] if type(i) is int))
    if not ordered:
        return []
    with db.conn() as con:
        valid = {r[0] for r in con.execute(
            "SELECT id FROM emails WHERE remote_missing=0 AND id IN (SELECT value FROM json_each(?))",
            (json.dumps(ordered),))}
    return [i for i in ordered if i in valid]


def _ordinal(text):
    match = re.search(r'第([零〇一二三四五六七八九十百\d]+)封', text)
    if not match:
        return None
    number = match[1]
    if number.isdecimal():
        return int(number) if len(number) <= 6 else 0
    digits = '零一二三四五六七八九'
    if not re.fullmatch(r'[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九]', number):
        return 0
    if '十' not in number:
        return digits.index(number)
    tens, ones = number.split('十')
    return 10 * digits.index(tens or '一') + digits.index(ones or '零')


def _ordinal_ids(payload, selection, number):
    previous = _recent_ids(payload.conversation_id)
    ordered = previous or selection or []
    ids = ordered[number-1:number] if number > 0 else []
    if number > len(ordered) and previous and payload.search_run_id:
        from .assistant_search import later_result_id
        eid = later_result_id(payload.search_run_id, payload.conversation_id, previous, number)
        ids = [eid] if eid else []
    return [i for i in ids if selection is None or i in selection]


def remember_open_email(conversation_id, email_id):
    """Track the reading pane independently of the last analysis/search scope."""
    valid = _valid_ids([email_id]) if email_id else []
    with db.conn() as c:
        c.execute('UPDATE assistant_conversations SET open_email_id=? WHERE id=?',
                  (valid[0] if valid else None, conversation_id))


def _open_changed(payload):
    if not payload.open_email_id or not payload.conversation_id:
        return False
    with db.conn() as c:
        row = c.execute('SELECT open_email_id FROM assistant_conversations WHERE id=?',
                        (payload.conversation_id,)).fetchone()
    return bool(row and row['open_email_id'] != payload.open_email_id)


def _report_turn(meta, ids, explicit=False):
    for card in meta.get("artifacts") or []:
        if not isinstance(card, dict) or card.get("kind") != "skill_report":
            continue
        if not explicit and not card.get("watch_id"):
            continue
        if set(card.get("scope", card.get("ids", []))) != set(ids):
            continue
        summary = "\n".join(" · ".join(map(str, cells)) for cells in card["rows"])
        return [{"role": "user", "content": "汇总这些邮件的核对结果。"},
                {"role": "assistant", "content": summary[:1600]}]
    return []


def _scoped_history(conversation_id, ids, report_id=None, *, max_turns=3, since=None,
                    excluded=None, body_only=False):
    """Keep only consecutive, completed turns about exactly this source scope.

    Saved source metadata is authoritative. Old assistant prose and client-sent
    history must not reintroduce another mail's facts after a scope change.
    """
    if not conversation_id or not ids:
        return []
    if excluded is None:
        saved_context = db.get_assistant_mail_context(conversation_id)
        excluded = {saved_context['email_id']:saved_context['excluded']} if saved_context else {}
    expected = {str(eid):set(excluded.get(eid, ())) for eid in ids}

    def same_files(meta):
        # Older messages carry no exclusion record. Only reuse them for a
        # complete selection, even if the picker was updated before this turn.
        if not isinstance(meta, dict) or (body_only and meta.get('mail_body_only') is not True):
            return False
        saved = meta.get('mail_excluded', {})
        if not isinstance(saved, dict):
            return False
        for eid, indices in expected.items():
            values = saved.get(eid, [])
            if (not isinstance(values, list) or not all(type(i) is int for i in values)
                    or set(values) != indices):
                return False
        return True

    anchor = []
    with db.conn() as c:
        if report_id:
            saved = c.execute("""SELECT harness_meta FROM assistant_messages WHERE conversation_id=?
                                 AND id=? AND role='assistant'""", (conversation_id, report_id)).fetchone()
            try:
                meta = json.loads(saved[0] or "{}") if saved else {}
                anchor = _report_turn(meta, ids, explicit=True) if same_files(meta) else []
            except (ValueError, TypeError, KeyError):
                return []
            if not anchor:
                return []
            # A conversation may contain multiple reports about the same messages.
            # Resume only this report and completed follow-ups explicitly linked to it.
            rows = c.execute('''SELECT id,role,content,sources,harness_meta FROM assistant_messages
                WHERE conversation_id=? AND id>? AND
                json_extract(CASE WHEN json_valid(harness_meta) THEN harness_meta ELSE '{}' END,
                             '$.report_id')=? ORDER BY id DESC LIMIT 12''',
                (conversation_id, report_id, report_id)).fetchall()
        else:
            rows = c.execute('SELECT id,role,content,sources,harness_meta,created_at FROM assistant_messages '
                             'WHERE conversation_id=? ORDER BY id DESC LIMIT ?',
                             (conversation_id, max(12, 2 * max_turns))).fetchall()
    history, waiting_user = [], False
    for row in rows:
        if not report_id and since and (row['created_at'] or '') < since:
            break
        if row['role'] == 'assistant':
            if waiting_user:
                break
            try:
                source_ids = {s['id'] for s in json.loads(row['sources'] or '[]') if isinstance(s, dict) and isinstance(s.get('id'), int)}
            except (ValueError, TypeError):
                break
            # Only restore a saved report for its exact original selection.
            try:
                meta = json.loads(row["harness_meta"] or "{}")
            except (ValueError, TypeError):
                break
            if not same_files(meta):
                break
            if not report_id:
                turn = _report_turn(meta, ids)
                if turn:
                    history.extend(reversed(turn))
                    break
            if source_ids != set(ids):
                break
            waiting_user = True
        elif row['role'] == 'user':
            if not waiting_user:
                continue
            waiting_user = False
        else:
            break
        history.append({'role': row['role'], 'content': str(row['content'])[:1000]})
        if len(history) >= 2 * max_turns - len(anchor) and not waiting_user:
            break
    if waiting_user:
        history.pop()
    return anchor + list(reversed(history))


def _request_history(payload, ids, report_id=None):
    from .assistant_mail_context import body_only, exclusions
    selected = payload.model_copy(update={'email_ids':ids})
    return _scoped_history(payload.conversation_id, ids, report_id,
                           excluded=exclusions(selected), body_only=body_only(selected))


def _passthrough(payload, context=None):
    """Client history has no trustworthy record of which attachments it used."""
    from .assistant_mail_context import body_only, exclusions, in_scope
    if payload.history or payload.email_ids:
        excluded = in_scope(exclusions(payload), payload.email_ids)
        only_body = body_only(payload)
        if excluded or only_body:
            history = []
            if not (payload.images or payload.attachments or payload.alert_context or payload.search_mode or payload.search_action):
                history = _scoped_history(payload.conversation_id, payload.email_ids,
                                          excluded=excluded, body_only=only_body)
            payload = payload.model_copy(update={'history':history})
    return payload, context


def skill_scope(payload):
    """Resolve references before any skill can request account-wide tools.

    A reference that cannot be satisfied is an empty selection, never all mail.
    Intersect with the UI selection, preserving the displayed source order.
    """
    text = normalized(payload.question)
    selection = payload.email_ids
    if payload.mail_context:
        eid = payload.mail_context.email_id
        selection = [eid] if selection is None or eid in selection else []
    ordinal = _ordinal(text)
    if ordinal is not None:
        ids = _ordinal_ids(payload, selection, ordinal)
    elif references_open(text):
        if payload.open_email_id:
            ids = [payload.open_email_id]
        else:
            previous = selection if selection is not None else _recent_ids(payload.conversation_id)
            ids = previous if len(previous)==1 else []
    elif selection is not None:
        return payload.model_copy(update={'email_ids':selection})
    elif references_group(text) or re.search(r'所选|选中|那封|以上邮件', text):
        ids = _recent_ids(payload.conversation_id)
    else:
        return payload
    if selection is not None:
        ids = [eid for eid in ids if eid in selection]
    return payload.model_copy(update={'email_ids':_valid_ids(ids), 'history':[]})


_OTHER_MAIL = re.compile(r'(?:所有|全部|其他|其它|历史|别的|跨)邮件|另一封|(?:all|other|previous)emails?')
_MAIL_WORDS = re.compile(r'邮箱|邮件|来信|信件|收件箱|发件箱|另一封|e-?mails?|inbox')


def conflicts_with_quote(question):
    """An explicit request for other mail must not silently reuse the excerpt."""
    from .agent.evidence import cross_mail
    from .search_query import search_prefix, split_all_accounts, without_topic_prefix
    query, all_accounts = split_all_accounts(without_topic_prefix(question))
    prefix = search_prefix(query)
    text = normalized(question)
    return bool(all_accounts or cross_mail(question) or aggregation_kind(question)
                or is_global_tasks(text) or requests_result_list(question)
                or (prefix and re.search(r'搜|找|筛|检索|查询|search|find|filter', prefix[0], re.I))
                or _OTHER_MAIL.search(text))


def _file_followup(text):
    """Recognize questions and calculations about the selected material."""
    if (re.match(r'^(?:再)?(?:搜|找|查询|查找|检索|search|find)', text)
            and not re.search(r'(?:附件|文件|文档|表格|工作表)(?:里|内|中)', text)):
        return False
    file_ref = re.search(r'附件|文件|文档|这张表|这份表|表格|工作表|excel|xlsx?|csv|tsv|pdf|docx?|pptx?', text)
    if _MAIL_WORDS.search(text) or re.search(r'最近|最新|历史|未读', text):
        # A comparison still needs the original document as its starting point.
        from .agent.evidence import cross_mail
        return bool(file_ref and cross_mail(text))
    if file_ref:
        return True
    return not aggregation_kind(text) and bool(re.search(
        r'按.{1,10}(?:分组|汇总|统计|求和)|总金额|'
        r'(?:计算|统计|汇总|合计|算一下).{0,20}(?:金额|合计|总计|总数|数量|行数|条数|多少[行条])', text))


def resolve(payload):
    """Return a request with an explicit scope and optional UI routing metadata."""
    from .mail_assistant import _direct_answer
    from .search_query import InvalidMailPeriod, followup_query, interpret_query, needs_person_clarification, search_prefix, split_all_accounts, without_topic_prefix
    if payload.images or payload.attachments or payload.alert_context or payload.search_action:
        return _passthrough(payload)
    from .assistant_actions import is_mail_command
    if not payload.search_mode and is_mail_command(payload.question):
        if payload.email_ids is None and payload.open_email_id:
            payload = payload.model_copy(update={'email_ids': [payload.open_email_id]})
        return _passthrough(payload)
    if _direct_answer(payload.question):
        return payload.model_copy(update={'search_mode':False, 'search_run_id':'', 'history':[]}), None
    text = normalized(payload.question)
    list_request = requests_result_list(payload.question)
    group_count = re.fullmatch(rf'(?:{_RESULT_GROUP})?(?:一共|总共|总计|共计|还有|共)?有?(?:多少|几)封(?:邮件)?(?:呢|啊)?', text)
    if (list_request or group_count) and payload.search_run_id and payload.email_ids is None:
        return payload.model_copy(update={'search_mode':True,'search_action':'show_results','email_ids':None,'history':[]}), {'intent':'search','email_ids':None}
    # “重新计算” and “另外，按状态汇总” continue the current selection.
    topic = without_topic_prefix(text)
    file_followup = (not payload.search_mode and (payload.email_ids is not None or payload.mail_context is not None)
                     and (topic == text or text.startswith(('另外', '重新'))) and _file_followup(topic))
    if file_followup and payload.email_ids is None:
        payload = payload.model_copy(update={'email_ids':[payload.mail_context.email_id]})
    fresh_topic = topic != text and not file_followup
    if fresh_topic:
        text = normalized(topic)
        payload = payload.model_copy(update={'email_ids':None, 'history':[], 'search_mode':False,
                                              'search_run_id':'', 'search_action':'', 'search_value':''})
    opened, group = references_open(text), list_request or references_group(text)
    ordinal = _ordinal(text)
    bare = is_bare_followup(text if fresh_topic else payload.question)
    content = is_content_request(text)
    # A plain task-list question refers to saved tasks, rather than the last mail.
    global_tasks = is_global_tasks(text)
    update = {'search_mode': False, 'search_run_id': '', 'search_action': '', 'search_value': ''}
    # The explicit search handoff is read-only, even if its query quotes or
    # contains an imperative mail action. Analysis follow-ups can leave search.
    if payload.search_mode and not (content or bare) and re.search(
            r'(?:帮我|替我|请)(?:回复|转发|发送|删除|移动|标记|创建|填写)|(?:回复|转发|删除|标记)这封', text):
        return _passthrough(payload)
    if (payload.report_message_id and payload.email_ids is not None and not payload.search_mode
            and not fresh_topic and ordinal is None and not opened and not global_tasks):
        ids = _valid_ids(payload.email_ids)
        history = _request_history(payload, ids, payload.report_message_id)
        context = {'intent': 'context', 'email_ids': ids}
        if history:
            context['report_id'] = payload.report_message_id
        return payload.model_copy(update={**update, 'email_ids': ids, 'history': history}), context
    if ordinal is not None and not (payload.search_mode and not payload.search_run_id):
        ids = _valid_ids(_ordinal_ids(payload, payload.email_ids, ordinal))
        return payload.model_copy(update={**update, 'email_ids':ids,
                'history':_request_history(payload, ids)}), {'intent':'context','email_ids':ids}
    query, all_accounts = split_all_accounts(without_topic_prefix(payload.question))
    other_mail = (all_accounts or _OTHER_MAIL.search(text)
                  or (_MAIL_WORDS.search(text) and (search_prefix(query) or aggregation_kind(text))))
    if payload.email_ids is not None and not payload.search_mode and not fresh_topic and (
            file_followup or re.search(r'只(?:看|对比|分析|处理|汇总|比较)|仅(?:限|看|对比|分析|处理|汇总)|所选|选中', text)
            or (not opened and not ordinal and not bare and not global_tasks and not list_request
                and (re.search(r'对比|比较|比对|compare', text)
                     or (len(payload.email_ids)>1 or '汇总' in text) and not other_mail))):
        ids = _valid_ids(payload.email_ids)
        return payload.model_copy(update={**update, 'email_ids':ids,
                'history':_request_history(payload, ids)}), {'intent':'context','email_ids':ids}
    refining = bool(payload.search_run_id and not fresh_topic and not all_accounts)
    named_summary = re.fullmatch(r'(.+?(?:邮件|来信|信件))[，,\s]*(?:主要|大概|大致|都)?(?:讲|说|写)(?:了|的)?(?:什么|啥)(?:内容)?[呢？?。]*', query)
    if not named_summary:
        named_summary = re.fullmatch(r'(?:请)?(?:帮我)?(?:总结|概括|归纳|汇总)(?:一下|下)?(.+(?:邮件|来信|信件))[。？?]*', query)
    if named_summary and not (group or opened or all_accounts):
        from .assistant_search import interpret_mailbox_query
        try:
            scope = interpret_mailbox_query(named_summary[1])['criteria']
        except ValueError:
            scope = {}
        person = scope.get('correspondent') or scope.get('sender') or scope.get('recipient')
        period = re.fullmatch(
            r'(今天|今日|昨天|本周|这周|上周|本月|上月|(?:最近|近|过去)\d+天)的?'
            r'(收到的?|收件箱[里中]?的?)?(?:所有|全部)?(未读的?)?([\w-]{0,32}?)(?:邮件|来信|信件)', named_summary[1])
        dated = False
        if (period and not person and payload.email_ids is None and not payload.mail_context
                and not (payload.search_mode and not payload.search_run_id)):
            topic = period[4].removesuffix('的')
            if not re.search(r'发[来给的]|来自|相关|有关|不含|包含|排除|或者|附件|已读|未读|重要|紧急|优先级|风险|钓鱼|可疑|已发送|草稿|删除|隔离|垃圾|回复|转发|发送|收件箱', topic):
                try:
                    scope = interpret_mailbox_query(period[1] + '邮件')['criteria']
                except ValueError:
                    scope = {}
                dated = bool(scope.get('after') and not scope.get('terms'))
                if dated:
                    if period[2] or named_summary[1].endswith('来信'):
                        scope['mailbox'] = 'inbox'
                    if period[3]:
                        scope['unread'] = True
                    if topic:
                        scope.update(terms=[topic], text=topic)
        if dated or (person and not scope.get('terms') and not needs_person_clarification(named_summary[1])
                     and scope.get('mailbox') not in {'sent','drafts'}):
            return payload.model_copy(update={**update, 'email_ids':None, 'history':[]}), {
                'intent':'search','email_ids':None, 'summary_scope':{'criteria':scope,'exclude_ids':[], 'root_question':payload.question}}
    summary_words = re.search(r'总结|概括|归纳|主要内容|要点|重点|大意|(?:说|写|讲)(?:了|的)?(?:什么|啥)|summari[sz]e', text)
    decision_followup = re.fullmatch(r'(?:这些邮件|这批邮件|这件事)?(?:最后|最终)(?:是)?怎么定的(?:还有什么(?:要|需要)?跟进(?:的)?|接下来(?:怎么|需要怎么)跟进)?', text)
    if ((decision_followup or summary_words and (group or bare) and not is_task_analysis(text))
            and refining and not (opened or ordinal or list_request)
            and payload.email_ids is None and not (bare and _open_changed(payload))):
        from . import assistant_search
        try:
            run = assistant_search.get(payload.search_run_id, payload.conversation_id)
        except ValueError:
            run = {}
        if run.get('status') == 'complete' and run.get('total_matches') is not None:
            return payload.model_copy(update={'search_mode':True,'search_action':'summarize_results','history':[]}), {'intent':'search','email_ids':None}
    filter_query = followup_query(query) if refining else query
    try:
        parsed = interpret_query(filter_query)
    except InvalidMailPeriod:
        return payload.model_copy(update={**update,'search_mode':True,'email_ids':None,'history':[]}), {'intent':'search','email_ids':None}
    except ValueError:
        parsed = {'structured':False, 'criteria':{}}
    explicit = parsed['structured'] and not parsed['criteria'].get('terms')
    if refining and re.fullmatch(
        r'(?:不限(?:制)?(?:已读(?:和|或)?未读|未读(?:和|或)?已读|阅读状态)|'
        r'(?:已读(?:和|或)?未读|未读(?:和|或)?已读)(?:都(?:看|要|算)|不限)|取消(?:仅|只)?(?:看)?未读(?:筛选|限制)?)',
        normalized(filter_query),
    ):
        return payload.model_copy(update={'email_ids':None, 'history':[], 'search_mode':True,
                                          'search_action':'clear_unread'}), {'intent':'search', 'email_ids':None}
    if global_tasks and not (opened or group):
        return payload.model_copy(update={**update, 'email_ids': None, 'history':[]}), {'intent': 'mailbox', 'email_ids': None}
    if (opened or group or bare) and not explicit:
        previous = _recent_ids(payload.conversation_id)
        if opened:
            ids = [payload.open_email_id] if payload.open_email_id else payload.email_ids if len(payload.email_ids or [])==1 else previous if len(previous)==1 else []
        elif group:
            ids = payload.email_ids if payload.email_ids is not None else previous
        else:
            if _open_changed(payload):
                ids = [payload.open_email_id]
            elif payload.email_ids is not None:
                ids = payload.email_ids
            else:
                ids = previous or ([payload.open_email_id] if payload.open_email_id else [])
        ids = _valid_ids(ids)
        metadata = {'intent':'context', 'email_ids':ids}
        if list_request:
            metadata['show_source_list'] = True
        return payload.model_copy(update={**update, 'email_ids': ids,
                                          'history':[] if fresh_topic else _request_history(payload, ids)}), metadata
    if refining and re.fullmatch(r'(?:不限(?:制)?附件|附件不限|取消(?:有)?附件(?:筛选|限制)|有无附件都(?:看|要)|不管有没有附件)', text):
        return payload.model_copy(update={'email_ids':None, 'history':[], 'search_mode':True,
                                          'search_action':'clear_attachment'}), {'intent':'search', 'email_ids':None}
    if refining and re.fullmatch(r'不限时间|时间不限|不限制时间|放宽时间|取消时间(?:筛选|限制)', text):
        return payload.model_copy(update={'email_ids':None, 'history':[], 'search_mode':True,
                                          'search_action':'relax_dates'}), {'intent':'search', 'email_ids':None}
    fields = {token['field'] for token in parsed.get('tokens', [])}
    explicit_refinement = bool(
        filter_query != query
        or re.match(r'^(?:再筛|只看|仅看|只保留|只要)', text)
        or re.search(r'(?:的呢|呢)$', text)
    )
    standalone_mail_query = bool(
        'mailbox' in fields
        or re.search(r'邮件|信件|来信|e-?mails?|messages?', text)
    )
    elliptic_filter = bool(
        not search_prefix(query)
        and not standalone_mail_query
        and fields <= {'after', 'before', 'has_attachment', 'unread'}
    )
    if explicit and refining and (explicit_refinement or elliptic_filter):
        return payload.model_copy(update={'email_ids':None, 'history':[], 'search_mode':True,
                                          'search_action':'refine_filters'}), {'intent':'search', 'email_ids':None}
    if not all_accounts and not payload.search_mode and latest_detail(payload.question):
        return _passthrough(payload, {'intent': 'context' if payload.email_ids is not None else 'mailbox',
                                      'email_ids': payload.email_ids})
    if explicit or all_accounts or needs_person_clarification(query) or aggregation_kind(payload.question):
        return payload.model_copy(update={**update, 'search_mode':True, 'email_ids':None, 'history':[]}), {'intent':'search', 'email_ids':None}
    # An excerpt is an explicit reference even when the user omits “这封邮件”.
    # Only suppress implicit mailbox defaults; explicit searches still change
    # scope and will be rejected before reading any material.
    quoted = getattr(payload, 'mail_quote', None) is not None
    if content and not quoted:
        return payload.model_copy(update={**update, 'email_ids': None, 'history':[]}), {'intent': 'mailbox', 'email_ids': None}
    # Keep the existing risk/priority logic instead of searching for those words
    # inside message bodies. A risk question is not a literal keyword query.
    if not quoted and re.search(r'重要邮件|紧急邮件|高优先级|优先级高|最高优先级|风险|钓鱼|可疑|危险', text):
        metadata = {'intent':'mailbox', 'email_ids':None}
        if re.search(r'哪些|哪几封|列出|列一下|找出|筛出|查找|搜索|查看|显示', text) and '邮件' in text:
            metadata['show_source_list'] = True
        return payload.model_copy(update={**update, 'email_ids': None, 'history':[]}), metadata
    if (search_prefix(query) and not re.match(r'^(?:有没有|看起来|看上去)', text)
            and not (quoted and re.match(r'^(?:看看?|查看|列出|show|list)', text))):
        update = {'search_mode': True, 'email_ids': None}
        if fresh_topic or not re.match(r'^(?:再|只看|仅看)', text):
            update.update(search_run_id='', search_action='', search_value='', history=[])
        return _passthrough(payload.model_copy(update=update), {'intent': 'search', 'email_ids': None})
    # Broad natural-language mailbox lookup/count fallback: only for single-intent
    # lookup/count queries without a second-half analytical clause.
    action_words = r'回复|转发|发送|删除|移动|标记|归档|创建|填写|写一封|起草|润色|翻译|提醒|待办'
    multi_clause = bool(re.search(r'[，,；;]\s*(?:看看|了解|告诉|帮我|再|然后|并且|并|顺便)', query))
    if (not multi_clause
            and not re.search(action_words, text)
            and re.search(r'邮件|信件|来信|(?:封|的)信|收件箱|发件箱|草稿箱|e-?mails?|messages?|inbox', text)
            and re.search(r'几封|多少|数量|总数|统计|数一数|数一下|哪些|哪(?:几|一)?封|有没有|收了|收到|发来|发过|寄来|寄过|'
                          r'最近|过去|今天|昨天|前天|本周|这周|上周|本月|这月|这个月|上月|上个月|今年|去年|未读|附件|howmany', text)):
        return payload.model_copy(update={**update, 'search_mode': True, 'email_ids': None, 'history': []}), {'intent': 'search', 'email_ids': None}
    if fresh_topic:
        return payload.model_copy(update={**update, 'email_ids':None}), {'intent':'mailbox', 'email_ids':None}
    if quoted:
        ids = _valid_ids(payload.email_ids)
        return payload.model_copy(update={**update, 'email_ids': ids,
                'history': _request_history(payload, ids)}), {'intent': 'context', 'email_ids': ids}
    return _passthrough(payload)
