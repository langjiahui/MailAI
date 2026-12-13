"""Account-local search snapshots for reliable, reversible UI refinements."""
import json
import uuid
from datetime import datetime
from . import db, config, productivity
from .mail_time import LOCAL_DAY

ACTIONS = {'exclude_results','relax_dates','relax_keywords','set_sender','set_keywords','refine_filters','remove_condition','clear_unread','clear_attachment','show_results','summarize_results','undo','retry'}
FIELDS = ('correspondent','sender','recipient','subject','filename','after','before','mailbox','state','category','has_attachment','unread')
REMOVABLE_CONDITIONS = set(FIELDS) | {'dates', 'keywords'}


def checked_criteria(value):
    clean = productivity.normalize_search_criteria({key:value[key] for key in FIELDS if key in value})
    clean.update(terms=[str(word)[:80] for word in value.get('terms',[])[:12] if str(word).strip()],text=str(value.get('text') or '')[:1000],query='')
    return clean


RESULT_PAGE_SIZE = 20


def mailbox_condition(criteria, excluded, connection):
    condition, args, _, _ = productivity.search_conditions(criteria, connection=connection, allow_raw=False)
    condition = 'remote_missing=0 AND ' + condition
    if excluded:
        condition += ' AND id NOT IN (' + ','.join('?' for _ in excluded) + ')'
        args.extend(excluded)
    mailbox = criteria.get('mailbox') or 'all'
    if mailbox == 'all':
        condition += " AND status NOT IN ('trash','spam','quarantine')"
    else:
        condition += ' AND status=?'
        args.append('draft' if mailbox == 'drafts' else mailbox)
    return condition, args


def field_results(connection, condition, args, cursor=None):
    if cursor is not None:
        condition += " AND (COALESCE(date,''), id) < (?, ?)"
        args = [*args, *cursor]
    rows = connection.execute(
        f"SELECT {db.EMAIL_LIST_COLUMNS},substr(body_text,1,1000) AS body_text "
        f"FROM emails WHERE {condition} ORDER BY COALESCE(date,'') DESC,id DESC LIMIT ?",
        [*args, RESULT_PAGE_SIZE + 1],
    ).fetchall()
    return db._decode_rows(rows[:RESULT_PAGE_SIZE], connection=connection), len(rows) > RESULT_PAGE_SIZE


def sync_boundary_date(connection, mailbox='all'):
    """Return the earliest synced local mail date (YYYY-MM-DD) for this mailbox scope."""
    clause = "remote_missing=0 AND date IS NOT NULL AND date != ''"
    args = []
    if mailbox and mailbox != 'all':
        clause += ' AND status=?'
        args.append('draft' if mailbox == 'drafts' else mailbox)
    else:
        clause += " AND status NOT IN ('trash','spam','quarantine')"
    row = connection.execute(f'SELECT MIN({LOCAL_DAY}) FROM emails WHERE {clause}', args).fetchone()
    value = str(row[0] or '').strip() if row else ''
    return value if len(value) == 10 and value[4:5] == '-' and value[7:8] == '-' else ''


def sender_ranking(connection, condition, args, limit=8):
    """Aggregate exact top senders inside the validated SQL filter."""
    rows = connection.execute(
        "SELECT COALESCE(NULLIF(TRIM(from_name),''), LOWER(TRIM(from_addr)), '') AS label, "
        "LOWER(TRIM(COALESCE(from_addr,''))) AS addr, COUNT(*) AS count "
        f"FROM emails WHERE {condition} "
        "GROUP BY COALESCE(NULLIF(LOWER(TRIM(from_addr)),''), LOWER(TRIM(COALESCE(from_name,'')))) "
        "ORDER BY count DESC, MAX(COALESCE(date,'')) DESC LIMIT ?",
        [*args, max(1, min(int(limit or 8), 20))],
    ).fetchall()
    return [
        {'label': str(row['label'] or row['addr'] or '未知发件人'), 'addr': str(row['addr'] or ''), 'count': int(row['count']),
         'pick_action': 'set_sender', 'pick_value': str(row['addr'] or row['label'] or '')}
        for row in rows
        if row['count']
    ]


def date_breakdown(connection, condition, args, limit=14, by_count=False):
    """Aggregate exact daily counts inside the validated SQL filter."""
    order = 'count DESC, day DESC' if by_count else 'day DESC'
    rows = connection.execute(
        f"SELECT {LOCAL_DAY} AS day, COUNT(*) AS count "
        f"FROM emails WHERE {condition} AND {LOCAL_DAY} IS NOT NULL "
        f"GROUP BY day ORDER BY {order} LIMIT ?",
        [*args, max(1, min(int(limit or 14), 31))],
    ).fetchall()
    return [
        {'label': str(row['day']), 'count': int(row['count']),
         'pick_action': 'refine_filters', 'pick_value': str(row['day'])}
        for row in rows
        if row['count'] and len(str(row['day'])) == 10
    ]


def category_breakdown(connection, condition, args, limit=10):
    """Aggregate exact AI category counts inside the validated SQL filter."""
    rows = connection.execute(
        "SELECT COALESCE(NULLIF(TRIM(category),''), '未分类') AS cat, COUNT(*) AS count "
        f"FROM emails WHERE {condition} GROUP BY cat ORDER BY count DESC, cat ASC LIMIT ?",
        [*args, max(1, min(int(limit or 10), 20))],
    ).fetchall()
    return [
        {'label': str(row['cat']), 'count': int(row['count']),
         'pick_action': '' if str(row['cat']) == '未分类' else 'refine_filters',
         'pick_value': '' if str(row['cat']) == '未分类' else f"分类是{row['cat']}"}
        for row in rows
        if row['count']
    ]


def all_accounts_inbox_summary(criteria, excluded=()):
    """Read-only exact inbox count across all visible local accounts."""
    import os
    import sqlite3
    from . import mail_search, system_settings

    registry = system_settings._load_registry()
    scoped = {**criteria, 'mailbox': 'inbox'}
    accounts = []
    unavailable = 0
    for account_id, item in registry.get('accounts', {}).items():
        if not item.get('visible', True):
            continue
        path = item.get('db_path') or ''
        if not path or not os.path.isfile(path):
            unavailable += 1
            continue
        try:
            with system_settings._sqlite_connection(path) as connection:
                connection.row_factory = sqlite3.Row
                mail_search.register(connection)
                condition, args = mailbox_condition(scoped, excluded, connection)
                total = int(connection.execute(f'SELECT COUNT(*) FROM emails WHERE {condition}', args).fetchone()[0])
                accounts.append({'account_id': account_id, 'user': str(item.get('user') or account_id), 'count': total})
        except (sqlite3.Error, OSError, ValueError):
            unavailable += 1
            continue
    accounts.sort(key=lambda row: (-row['count'], row['user']))
    return {'total': sum(row['count'] for row in accounts), 'accounts': accounts, 'unavailable': unavailable}


def later_result_id(run_id, conversation_id, previous, number):
    """Only replay an exact result order while both the mailbox and chat still match."""
    if not conversation_id or not run_id or len(previous) != RESULT_PAGE_SIZE:
        return None
    try:
        run = get(run_id, conversation_id)
    except ValueError:
        return None
    if (run['status'] != 'complete' or run.get('source_ids') != previous or run.get('found_id')
            or not RESULT_PAGE_SIZE < number <= (run.get('total_matches') or 0)):
        return None
    with db.conn() as con:
        con.execute('BEGIN')
        if db.mailbox_revision(connection=con)['revision'] != run.get('mail_revision'):
            return None
        last = con.execute("SELECT id FROM assistant_messages WHERE conversation_id=? AND role='assistant' "
                           "ORDER BY id DESC LIMIT 1", (conversation_id,)).fetchone()
        if not last or last[0] != run['message_id']:
            return None
        condition, args = mailbox_condition(run['criteria'], run['exclude_ids'], con)
        row = con.execute(f"SELECT id FROM emails WHERE {condition} ORDER BY COALESCE(date,'') DESC,id DESC "
                          "LIMIT 1 OFFSET ?", [*args, number - 1]).fetchone()
        return row[0] if row else None


def more_results(run_id, cursor_date, cursor_id):
    run = get(run_id)
    if run['status'] != 'complete' or run.get('total_matches') is None:
        raise ValueError('这次检索没有可继续浏览的列表')
    with db.conn() as connection:
        condition, args = mailbox_condition(run['criteria'], run['exclude_ids'], connection)
        return field_results(connection, condition, args, (cursor_date, cursor_id))


def get(run_id, conversation_id=None):
    with db.conn() as c:
        row = c.execute('SELECT * FROM assistant_search_runs WHERE id=?',(str(run_id),)).fetchone()
    if not row or (conversation_id is not None and row['conversation_id'] != conversation_id):
        raise ValueError('这次检索已不可用，请重新检索')
    return {**dict(row),**json.loads(row['payload'])}


def interpret_mailbox_query(query):
    """Resolve a leading verb that is also part of a known sender's name."""
    from .search_query import interpret_query, search_prefix
    parsed = interpret_query(query)
    sender = parsed['criteria'].get('sender')
    prefix = search_prefix(query)
    if sender and prefix and len(prefix[0]) <= 2:
        full_name = prefix[0] + sender
        if query.startswith(full_name):
            with db.conn() as con:
                known = con.execute("SELECT 1 FROM contacts WHERE hidden=0 AND name=? "
                                    "UNION ALL SELECT 1 FROM emails WHERE remote_missing=0 AND from_name=? LIMIT 1",
                                    (full_name, full_name)).fetchone()
            if known:
                parsed = interpret_query('查找 ' + query)
    return parsed


def prepare(run_id, conversation_id, action='', value=''):
    run = get(run_id,conversation_id)
    if run['status'] != 'complete' and not (run['status']=='error' and action=='retry'):
        raise ValueError('请等待检索完成后再调整条件')
    if action and action not in ACTIONS:
        raise ValueError('无效检索操作')
    context = {key:run.get(key) for key in ('criteria','exclude_ids','root_question')}
    context.update(previous_run_id=run['id'],action=action)
    context['all_accounts'] = bool(run.get('handoff', {}).get('all_accounts'))
    if action=='show_results' and run.get('total_matches') is None and not run.get('handoff'):
        context['source_ids'] = run.get('source_ids', [])
    criteria = dict(context['criteria'])
    if action == 'undo':
        if not run.get('previous_run_id'):
            raise ValueError('没有可以撤销的检索调整')
        old = get(run['previous_run_id'],conversation_id)
        context.update({key:old.get(key) for key in ('criteria','exclude_ids','root_question','previous_run_id')})
        criteria = dict(context['criteria'])
    elif action == 'exclude_results':
        if not run.get('source_ids') or len(context['exclude_ids']) >= 200:
            raise ValueError('请补充一个发件人或主题关键词继续查找')
        context['exclude_ids'] = list(dict.fromkeys([*context['exclude_ids'],*run['source_ids']]))[:200]
    elif action in {'relax_dates','clear_unread','clear_attachment'}:
        removed = {'relax_dates':('after','before'), 'clear_unread':('unread',), 'clear_attachment':('has_attachment',)}
        for key in removed[action]:
            criteria.pop(key, None)
        if not any(criteria.get(key) for key in (*FIELDS, 'terms', 'text')):
            criteria['mailbox'] = 'all'
    elif action == 'refine_filters':
        from .search_query import followup_query
        parsed = interpret_mailbox_query(followup_query(value))
        if not parsed['structured'] or parsed['criteria'].get('terms'):
            raise ValueError('搜索条件无效')
        if parsed['criteria'].get('after') or parsed['criteria'].get('before'):
            criteria.pop('after',None)
            criteria.pop('before',None)
        if parsed['criteria'].get('correspondent'):
            for field in ('sender','recipient'):
                criteria.pop(field, None)
        elif parsed['criteria'].get('sender') or parsed['criteria'].get('recipient'):
            criteria.pop('correspondent', None)
        criteria.update({key:parsed['criteria'][key] for key in FIELDS if parsed['criteria'].get(key)})
    elif action == 'remove_condition':
        field = str(value or '').strip()
        if field not in REMOVABLE_CONDITIONS:
            raise ValueError('无效检索操作')
        if field == 'dates':
            criteria.pop('after', None)
            criteria.pop('before', None)
        elif field == 'keywords':
            criteria.update(terms=[], text='')
        else:
            criteria.pop(field, None)
        if not any(criteria.get(key) for key in (*FIELDS, 'terms', 'text')):
            criteria['mailbox'] = 'all'
    elif action == 'relax_keywords':
        if criteria.get('subject'):
            words = list(dict.fromkeys([criteria.pop('subject'),*criteria.get('terms',[])]))
        else:
            words = criteria.get('terms',[])[:1]
        criteria.update(terms=words,text=' '.join(words))
    elif action in {'set_sender','set_keywords'}:
        value = str(value or '').strip()
        if not value or len(value)>250:
            raise ValueError('请输入姓名、邮箱或一个主题关键词（最多250字）')
        if action == 'set_sender':
            criteria.pop('correspondent', None)
            criteria['sender'] = value
        else:
            criteria.pop('subject',None)
            criteria.update(terms=[value],text=value)
    if action == 'summarize_results' and run.get('summary_question'):
        context['summary_question'] = run['summary_question']
    if action == 'summarize_results' and run.get('total_matches') is None:
        raise ValueError('请先选择一组已筛选的邮件')
    if (old if action == 'undo' else run).get('total_matches') is not None and criteria.get('terms'):
        context['literal'] = True
    context['criteria'] = checked_criteria(criteria)
    return context


def create(conversation_id, snapshot):
    run_id = uuid.uuid4().hex
    payload = {**snapshot,'criteria':checked_criteria(snapshot['criteria']),'found_id':None}
    with db.conn() as c:
        c.execute('INSERT INTO assistant_search_runs(id,conversation_id,payload,created_at) VALUES(?,?,?,?)',
                  (run_id,conversation_id,json.dumps(payload,ensure_ascii=False),datetime.now().isoformat(timespec='seconds')))
    return get(run_id)


def finish(run_id,message_id,status='complete'):
    with db.conn() as c:
        c.execute('UPDATE assistant_search_runs SET status=?,message_id=? WHERE id=?',(status,message_id,run_id))
    return get(run_id)


def public(run):
    criteria = run['criteria']
    actions = []
    if run['status']=='complete' and not run.get('found_id'):
        if run.get('total_matches') is None and run.get('source_ids') and len(run.get('exclude_ids',[]))<200: actions.append('exclude_results')
        if criteria.get('after') or criteria.get('before'): actions.append('relax_dates')
        if len(criteria.get('terms',[]))>1 or criteria.get('subject'): actions.append('relax_keywords')
        if run.get('previous_run_id'): actions.append('undo')
    result = {'id':run['id'],'conversation_id':run['conversation_id'],'status':run['status'],
            'account_user':config.IMAP_USER,'conditions':[{'field':key,'value':criteria[key]} for key in FIELDS if criteria.get(key)],
            'keywords':criteria.get('terms',[]),'source_ids':run.get('source_ids',[]),'excluded_count':len(run.get('exclude_ids',[])),
            'actions':actions,'found_id':run.get('found_id'),'question':run['root_question'],'adjustment':run.get('adjustment','')}
    if run.get('total_matches') is not None:
        result['total_matches'] = run['total_matches']
    if run.get('presentation'):
        result['presentation'] = run['presentation']
    if run.get('sync_earliest_date'):
        result['sync_earliest_date'] = run['sync_earliest_date']
    if run.get('ranking') is not None:
        result['ranking'] = run['ranking']
    if run.get('ranking_kind'):
        result['ranking_kind'] = run['ranking_kind']
    if run.get('account_summary'):
        result['account_summary'] = run['account_summary']
    if run.get('summary_retry'):
        result['summary_retry'] = True
    if run.get('previous_run_id'):
        result['previous_run_id'] = run['previous_run_id']
    if run.get('handoff'):
        result['handoff'] = run['handoff']
    if run.get('total_matches') is not None or run.get('handoff'):
        from .search_query import describe_criteria
        description = describe_criteria({**criteria,'mailbox':criteria.get('mailbox') or 'all'})
        result['list_query'] = description['display_query']
        result['list_canonical'] = description['canonical']
        if run.get('exclude_ids'):
            result['excluded_ids'] = run['exclude_ids']
    if run.get('clarification'):
        result['clarification'] = True
    return result


def confirm(run_id,email_id):
    run = get(run_id)
    if run['status']!='complete' or (email_id is not None and email_id not in run.get('source_ids',[])):
        raise ValueError('请从这次检索结果中选择邮件')
    row = db.get_email(email_id) if email_id is not None else None
    if email_id is not None and (not row or row.get('remote_missing')):
        raise ValueError('邮件已不可用，请继续检索')
    payload = json.loads(run['payload'])
    payload['found_id'] = email_id
    with db.conn() as c:
        c.execute('UPDATE assistant_search_runs SET payload=? WHERE id=?',(json.dumps(payload,ensure_ascii=False),run_id))
    return public(get(run_id))


def restore(messages,conversation_id):
    with db.conn() as c:
        runs = c.execute('SELECT * FROM assistant_search_runs WHERE conversation_id=? AND message_id IS NOT NULL',(conversation_id,)).fetchall()
    by_message = {row['message_id']:public({**dict(row),**json.loads(row['payload'])}) for row in runs}
    for message in messages:
        if message['id'] in by_message: message['search'] = by_message[message['id']]
    return messages
