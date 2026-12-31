"""Bounded local mailbox queries; no original files, IMAP or model calls."""
import base64
from collections import OrderedDict
from contextlib import ExitStack
from threading import Lock
import hashlib
import json
import logging
import os
import re
import sqlite3
import time

from . import config, db

log = logging.getLogger(__name__)
DATE = 'list_date'
CATEGORY = "coalesce(nullif(category,''),'未分类')"
RISK = """CASE WHEN feedback='fp' AND reviewed<>0 THEN 'clean'
    WHEN feedback='fn' THEN 'phishing' WHEN verdict='unreviewed' THEN 'unreviewed'
    WHEN verdict='phishing' OR score>=70 THEN 'phishing'
    WHEN verdict='suspicious' OR score>=35 THEN 'suspicious' ELSE 'clean' END"""


def initialize(c):
    from .mail_identities import initialize as identities
    identities(c)
    if 'list_date' not in {row[1] for row in c.execute('PRAGMA table_info(emails)')}:
        c.execute('ALTER TABLE emails ADD COLUMN list_date REAL')
    c.execute("UPDATE emails SET list_date=COALESCE(julianday(NULLIF(date,''),'utc'),julianday(created_at,'utc'),0) WHERE list_date IS NULL")
    for event,suffix in [('INSERT','insert'),('UPDATE OF date,created_at','update')]:
        c.execute(f'''CREATE TRIGGER IF NOT EXISTS mail_list_date_{suffix} AFTER {event} ON emails BEGIN
            UPDATE emails SET list_date=COALESCE(julianday(NULLIF(NEW.date,''),'utc'),julianday(NEW.created_at,'utc'),0) WHERE id=NEW.id; END''')
    c.execute(f'CREATE INDEX IF NOT EXISTS idx_mail_list_date ON emails(remote_missing,{DATE},id)')
    c.execute(f'CREATE INDEX IF NOT EXISTS idx_mail_list_status_date ON emails(status,remote_missing,{DATE},id)')
    c.execute('CREATE INDEX IF NOT EXISTS idx_mail_list_sender ON emails(lower(from_addr))')
    c.execute('CREATE INDEX IF NOT EXISTS idx_mail_list_folder_date ON emails(folder,remote_missing,list_date,id)')
    c.execute('CREATE TABLE IF NOT EXISTS mail_list_changes(seq INTEGER PRIMARY KEY AUTOINCREMENT,email_id INTEGER NOT NULL)')
    for action in ('INSERT', 'UPDATE', 'DELETE'):
        prefix = 'OLD' if action == 'DELETE' else 'NEW'
        c.execute(f'''CREATE TRIGGER IF NOT EXISTS mail_list_{action.lower()} AFTER {action} ON emails BEGIN
            INSERT INTO mail_list_changes(email_id) VALUES({prefix}.id);
            DELETE FROM mail_list_changes WHERE seq <= last_insert_rowid()-10000; END''')
    for table in ('contacts', 'focus_senders', 'drafts', 'sent_messages', 'outbox'):
        for action in ('INSERT', 'UPDATE', 'DELETE'):
            c.execute(f'''CREATE TRIGGER IF NOT EXISTS mail_list_{table}_{action.lower()} AFTER {action} ON {table} BEGIN
                UPDATE mailbox_sequence SET value=value+1 WHERE id=1; END''')


def pending_relinks(connection):
    """Counts already included in local archives, possibly also on the server."""
    # Unified views can include an older mailbox before its first activation.
    if not connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='mail_relink_pending'").fetchone():
        return {}
    # Drive the join from pending IDs. In normal operation the table is empty.
    return dict(connection.execute("""
        SELECT e.status, count(*) FROM mail_relink_pending p
        CROSS JOIN main.emails e ON e.id=p.email_id
        WHERE e.remote_missing=0 AND e.is_local_archive=1 GROUP BY e.status
    """))


def validate(value):
    if not isinstance(value, dict):
        raise ValueError('无效的列表筛选条件')
    allowed = {'status','folder','days','verdict','category','priority','domain','unread','attachments','tags','tag_mode','sort','workflow','unified','special','conversations','assistant_query','excluded_ids'}
    if set(value) - allowed:
        raise ValueError('无效的列表筛选条件')
    result = {key: value.get(key, '') for key in ('status','folder','verdict','category','priority','domain','workflow')}
    if any(not isinstance(v, str) or len(v)>300 for v in result.values()):
        raise ValueError('列表筛选条件过长')
    result['days'] = int(value.get('days',9999))
    if result['days'] < 1 or result['days'] > 365000:
        raise ValueError('无效的日期范围')
    result.update({key: bool(value.get(key,False)) for key in ('unread','attachments','unified','conversations')})
    tags = value.get('tags',[])
    if not isinstance(tags,list) or len(tags)>50 or any(not isinstance(t,str) or len(t)>80 for t in tags):
        raise ValueError('无效的标签筛选条件')
    result['tags'] = sorted(set(tags))
    result['tag_mode'] = value.get('tag_mode','any')
    result['sort'] = value.get('sort','date-desc')
    result['special'] = value.get('special','')
    if result['special'] not in ('','sent','drafts') or result['special'] and result['unified']:
        raise ValueError('无效的列表筛选条件')
    if result['tag_mode'] not in ('any','all') or result['sort'] not in ('date-desc','date-asc','score-desc'):
        raise ValueError('无效的排序或标签筛选')
    if result['workflow'] not in ('','all','focus','unhandled','reply','waiting','later','done'):
        raise ValueError('无效的处理状态')
    if 'assistant_query' in value:
        text = value['assistant_query']
        excluded = value.get('excluded_ids', [])
        if not isinstance(text, str) or not 0 < len(text) <= 1000:
            raise ValueError('无效的列表筛选条件')
        if not isinstance(excluded, list) or len(excluded) > 200 or any(type(i) is not int or not 0 < i < 2**63 for i in excluded):
            raise ValueError('无效的列表筛选条件')
        result.update(assistant_query=text, excluded_ids=sorted(set(excluded)))
    return result


def condition(q, *, omit=(), user=None):
    status = 'inbox' if q['unified'] else q['status']
    clauses = [db.mailbox_visibility(status, q['folder'])]
    args=[]
    if q.get('assistant_query'):
        clauses.append('emails.id IN (SELECT id FROM temp.assistant_matches)')
    if status=='favorites':clauses.append('is_favorite=1')
    elif status and status!='trash':clauses.append('status=?');args.append(status)
    if q['folder']:clauses.append('folder=?');args.append(q['folder'])
    if q['days'] not in (9999,365000):
        clauses.append(f"{DATE}>=julianday('now',?)");args.append(f"-{q['days']} days")
    if q['priority']:clauses.append('priority=?');args.append(q['priority'])
    if q['domain']:
        clauses.append("lower(substr(from_addr,instr(from_addr,'@')+1))=?");args.append(q['domain'].lower())
    if q['unread']:
        unread, values = db.unread_mail_sql(config.IMAP_USER if user is None else user)
        clauses.append(unread)
        args.extend(values)
    if q['attachments']:clauses.append("json_array_length(CASE WHEN json_valid(attachments) THEN attachments ELSE '[]' END)>0")
    if q['workflow']=='focus':
        clauses.append("focus_override='focus' OR (focus_override='' AND NOT EXISTS(SELECT 1 FROM focus_senders f WHERE f.address=lower(from_addr) AND f.choice='other') AND (priority='高' OR EXISTS(SELECT 1 FROM focus_senders f WHERE f.address=lower(from_addr) AND f.choice='focus') OR EXISTS(SELECT 1 FROM contacts c WHERE lower(c.email)=lower(from_addr) AND c.favorite=1 AND c.hidden=0)))")
    elif q['workflow'] not in ('','all'):
        clauses.append("coalesce(nullif(handle_state,''),'unhandled')=?");args.append(q['workflow'])
    if 'verdict' not in omit and q['verdict']:clauses.append(f'{RISK}=?');args.append(q['verdict'])
    if 'category' not in omit and q['category']:clauses.append(f'{CATEGORY}=?');args.append(q['category'])
    where=' AND '.join('('+part+')' for part in clauses)
    if 'tags' not in omit:
        from .db.mail_tags import filter_sql
        sql, values=filter_sql(q['tags'],q['tag_mode']);where+=sql;args.extend(values)
    return where,args


def _special_source(kind):
    """One metadata union preserves SMTP receipt identity and server-copy dedup."""
    table='drafts' if kind=='drafts' else 'sent_messages'
    status='draft' if kind=='drafts' else 'sent'
    extra=['_outbox','outbox_token','due_at','scheduled','draft_id'] if kind=='sent' else []
    fields=db.EMAIL_LIST_COLUMNS.split(',')+['cc_addr','bcc_addr','body_html','remote_email_id','_remote','_kind','_search_summary','remote_missing','list_date']+extra
    metadata="""(SELECT coalesce(json_group_array(json_object('filename',coalesce(json_extract(value,'$.filename'),json_extract(value,'$.name'),'附件'),
        'size',coalesce(json_extract(value,'$.size'),0),'content_type',coalesce(json_extract(value,'$.content_type'),''))),'[]')
        FROM json_each(CASE WHEN json_valid(attachments_json) THEN attachments_json ELSE '[]' END))"""
    local={'id':'id','message_id':"''" if kind=='drafts' else 'message_id','subject':'subject','from_addr':"''" if kind=='drafts' else 'from_addr',
        'to_addr':'to_addr','cc_addr':'cc_addr','bcc_addr':'bcc_addr','date':'updated_at' if kind=='drafts' else 'coalesce(sent_at,created_at)',
        'created_at':'created_at','snippet':'substr(body_html,1,1000)','summary':'substr(body_html,1,1000)',
        'attachments':metadata,'body_html':"''",'status':"'draft'" if kind=='drafts' else 'status',
        'is_read':'1','_remote':'0','_kind':"'draft'" if kind=='drafts' else "'sent'",'_search_summary':'1','remote_missing':'0',
        '_outbox':'0','outbox_token':"''",'due_at':"''",'scheduled':'0','draft_id':'NULL'}
    local['list_date']="coalesce(julianday("+local['date']+",'utc'),0)"
    remote={field:field for field in db.EMAIL_LIST_COLUMNS.split(',')}
    remote.update(id='-id',cc_addr='cc_addr',bcc_addr="''",body_html="''",remote_email_id='id',_remote='1',_kind=local['_kind'],_search_summary='1',remote_missing='0',list_date='list_date',
        _outbox='0',outbox_token="''",due_at="''",scheduled='0',draft_id='NULL')
    def projection(values):return ','.join(values.get(field,'NULL')+' AS '+field for field in fields)
    exclude=''
    outbox_union=''
    if kind=='sent':
        exclude=""" AND (coalesce(message_id,'')='' OR NOT EXISTS(SELECT 1 FROM sent_messages s WHERE lower(trim(s.message_id))=lower(trim(main.emails.message_id))))"""
        local_where=""" WHERE local_deleted_at IS NULL AND (coalesce(trim(message_id),'')='' OR NOT EXISTS(SELECT 1 FROM main.emails e
            WHERE lower(trim(e.message_id))=lower(trim(sent_messages.message_id)) AND (e.status='trash' OR e.pending_action LIKE 'trash%')))"""
        outbox_attachments="""(SELECT coalesce(json_group_array(json_object('filename',coalesce(json_extract(value,'$.filename'),json_extract(value,'$.name'),'附件'),
            'size',coalesce(json_extract(value,'$.size'),0),'content_type',coalesce(json_extract(value,'$.content_type'),''))),'[]')
            FROM json_each(CASE WHEN json_valid(json_extract(payload,'$.attachments')) THEN json_extract(payload,'$.attachments') ELSE '[]' END))"""
        queued={
            'id':'(1000000000000 + rowid)',
            'message_id':"''",
            'subject':"coalesce(json_extract(payload,'$.subject'),'')",
            'from_addr':"coalesce(json_extract(payload,'$.from_addr'),'')",
            'to_addr':"coalesce(json_extract(payload,'$.to_addr'),'')",
            'cc_addr':"coalesce(json_extract(payload,'$.cc_addr'),'')",
            'bcc_addr':"coalesce(json_extract(payload,'$.bcc_addr'),'')",
            'date':'created_at',
            'created_at':'created_at',
            'snippet':"substr(coalesce(json_extract(payload,'$.body_html'),''),1,1000)",
            'summary':"substr(coalesce(json_extract(payload,'$.body_html'),''),1,1000)",
            'attachments':outbox_attachments,
            'body_html':"''",
            'status':'status',
            'is_read':'1',
            '_remote':'0',
            '_kind':"'sent'",
            '_search_summary':'1',
            'remote_missing':'0',
            'list_date':"coalesce(julianday(created_at,'utc'),0)",
            '_outbox':'1',
            'outbox_token':'token',
            'due_at':"coalesce(due_at,'')",
            'scheduled':"CASE WHEN coalesce(json_extract(payload,'$.send_at'),'')<>'' THEN 1 ELSE 0 END",
            'draft_id':"json_extract(payload,'$.id')",
        }
        outbox_where=""" WHERE status IN ('queued','sending') AND (json_extract(result,'$.sent_record_id') IS NULL
            OR NOT EXISTS(SELECT 1 FROM sent_messages s WHERE s.id=json_extract(outbox.result,'$.sent_record_id')))"""
        outbox_union=f" UNION ALL SELECT {projection(queued)} FROM outbox{outbox_where}"
    else:local_where=''
    return f"WITH emails AS (SELECT {projection(local)} FROM {table}{local_where} UNION ALL SELECT {projection(remote)} FROM main.emails WHERE remote_missing=0 AND status='{status}'{exclude}{outbox_union}) "


def _prepare_search(c, q):
    """Evaluate search once per snapshot. Page rows and all facet counts share its IDs."""
    from .assistant_search import mailbox_condition
    from .productivity import _search_sources
    from .search_query import interpret_query
    criteria = interpret_query(q['assistant_query'])['criteria']
    c.execute('CREATE TEMP TABLE assistant_matches(id INTEGER PRIMARY KEY)')
    if q['special']:
        from .parser import strip_html
        c.create_function('mailai_visible_text', 1, lambda value: strip_html(value or ''))
        criteria = {**criteria, 'mailbox': q['special']}
        for table, kind, _, _, where, args, _, _ in _search_sources(c, criteria, allow_raw=False):
            # Remote copies use negative IDs in the Sent and Drafts list adapters.
            key = '-id' if kind == 'email' else 'id'
            c.execute(f'INSERT INTO assistant_matches SELECT {key} FROM {table} WHERE {where}', args)
    else:
        where, args = mailbox_condition(criteria, q['excluded_ids'], c)
        c.execute(f'INSERT INTO assistant_matches SELECT id FROM emails WHERE {where}', args)


def _stamp(c):
    return ':'.join(str(v) for v in c.execute('SELECT (SELECT coalesce(max(seq),0) FROM mail_list_changes),(SELECT value FROM mailbox_sequence WHERE id=1),(SELECT value FROM mail_identity_revision WHERE id=1)').fetchone())


def _connections(stack,q):
    if not q['unified']:
        owner = hashlib.sha256(str(config.DB_PATH).encode()).hexdigest()[:24]
        return [(owner,str(config.IMAP_USER or ''),stack.enter_context(db.conn(notify=False)))]
    from . import system_settings
    result=[]
    for account_id,item in sorted(system_settings._load_registry().get('accounts',{}).items()):
        path=item.get('db_path','')
        if not item.get('visible',True) or not os.path.isfile(path):continue
        c=stack.enter_context(system_settings._sqlite_connection(path));c.row_factory=sqlite3.Row
        # Legacy accounts are upgraded by their normal activation, never silently
        # omitted from a unified mailbox when new list metadata is unavailable.
        if not c.execute("SELECT 1 FROM sqlite_master WHERE name='mail_list_changes'").fetchone():
            from .account_context import use
            with use(dict(ACCOUNT_ID=account_id,DB_PATH=path,IMAP_USER=item.get('user',''),RAW_DIR=item.get('raw_dir',''))):
                db.init_db()
        result.append((account_id,item.get('user',''),c))
    return result


# Keep hashes only. A miss (including a server restart) simply returns full
# rows. Scope every page to its filter and mailbox, even for identical mail.
_page_hashes = OrderedDict()
_hash_lock = Lock()


def _compact_window(items, page_size, bases, scope):
    known = {}
    with _hash_lock:
        for offset, token in enumerate(bases):
            for i, digest in enumerate(_page_hashes.get((scope, token), ())):
                known[digest] = offset * page_size + i
    tokens = []
    for start in range(0, max(1, len(items)), page_size):
        hashes = []
        for index in range(start, min(start + page_size, len(items))):
            encoded = json.dumps(items[index], ensure_ascii=False, separators=(',', ':')).encode()
            digest = hashlib.blake2s(encoded, digest_size=16).digest()
            hashes.append(digest)
            if digest in known:
                items[index] = known[digest]
        token = hashlib.blake2s(b''.join(hashes), digest_size=16).hexdigest()
        tokens.append(token)
        with _hash_lock:
            _page_hashes[scope, token] = hashes
            _page_hashes.move_to_end((scope, token))
            while len(_page_hashes) > 32:
                _page_hashes.popitem(last=False)
    return tokens


def page(filters, *, cursor='', limit=200, refresh=False, around_id=0, cancelled=None, window_pages=0, bases=''):
    q=validate(filters);limit=max(1,min(int(limit),200));started=time.monotonic()
    page_size = limit
    if window_pages:
        if not 1 <= window_pages <= 5 or (window_pages > 1 and not refresh):
            raise ValueError('Invalid refresh window')
        limit *= window_pages
    fingerprint=hashlib.sha256(json.dumps(q,sort_keys=True,ensure_ascii=True).encode()).hexdigest()
    position=None
    if cursor:
        try:
            if len(cursor)>16000:raise ValueError()
            position=json.loads(base64.urlsafe_b64decode(cursor.encode()))
            if position['query']!=fingerprint or not isinstance(position['stamps'],dict):raise ValueError()
            if not isinstance(position['key'],list) or len(position['key'])!=3:raise ValueError()
            float(position['key'][0]);int(position['key'][1]);str(position['key'][2])
        except (ValueError,TypeError,KeyError,UnicodeError) as exc:raise ValueError('无效的列表分页位置') from exc
    items=[];stamps={};facets={'risk':{},'categories':{},'tags':{}};total=0;domains=set()
    counts={'totals':{},'local':{},'pending_relinks':{},'all':0}
    inbox_by_account = {}
    sort_expr='COALESCE(score,0)' if q['sort']=='score-desc' else DATE
    ascending=q['sort']=='date-asc';direction='ASC' if ascending else 'DESC'
    with ExitStack() as stack:
        connections=_connections(stack,q)
        for account,user,c in connections:
            if cancelled is not None:
                c.set_progress_handler(cancelled.is_set, 2000)
            c.execute('BEGIN')
            stamps[account]=_stamp(c)
            if position and not refresh and position['stamps'].get(account)!=stamps[account]:raise StalePage()
            if q.get('assistant_query'):
                _prepare_search(c, q)
            prefix=_special_source(q['special']) if q['special'] else ''
            where,args=condition(q,user=user)
            if not q['special'] and not q['verdict'] and not q['category']:
                # All three counts cover the same rows. Group once, including
                # mail outside the requested page, then merge across accounts.
                sql=f'SELECT {CATEGORY}, {RISK}, count(*) FROM emails WHERE {where} GROUP BY 1,2'
                for category,risk,count in c.execute(sql,args):
                    total+=count
                    facets['categories'][category]=facets['categories'].get(category,0)+count
                    facets['risk'][risk]=facets['risk'].get(risk,0)+count
            else:
                # A selected facet must exclude its own predicate from its counts.
                total+=c.execute(prefix+f'SELECT count(*) FROM emails WHERE {where}',args).fetchone()[0]
                for kind,omit,expr in [('risk',('verdict',),RISK),('categories',('category',),CATEGORY)]:
                    clause,values=condition(q,omit=omit,user=user)
                    for row in c.execute(prefix+f'SELECT {expr},count(*) FROM emails WHERE {clause} GROUP BY {expr}',values):
                        facets[kind][row[0]]=facets[kind].get(row[0],0)+row[1]
            clause,values=condition(q,omit=('tags',),user=user)
            for row in c.execute(prefix+f'''SELECT t.name,count(*) FROM emails JOIN email_tags et ON et.email_id=emails.id
                    JOIN mail_tags t ON t.id=et.tag_id WHERE {clause} GROUP BY t.name''',values):
                facets['tags'][row[0]]=facets['tags'].get(row[0],0)+row[1]
            for row in c.execute("SELECT lower(substr(from_addr,instr(from_addr,'@')+1)) FROM main.emails WHERE remote_missing=0 AND instr(from_addr,'@')>0 GROUP BY 1"):
                domains.add(row[0])
            # Count the whole inbox in the same snapshot as this page. Keep
            # the per-account numbers independent of filters and pagination.
            account_id = account if q['unified'] else getattr(config, 'ACCOUNT_ID', '') or account
            inbox = inbox_by_account[account_id] = {'inbox': 0, 'unread': 0}
            unread, values = db.unread_mail_sql(user)
            totals = c.execute(f"""SELECT status, is_local_archive, count(*),
                    sum(CASE WHEN status='inbox' AND {unread} THEN 1 ELSE 0 END)
                FROM main.emails WHERE remote_missing=0 GROUP BY status, is_local_archive""", values)
            for status, local, count, unread_count in totals:
                counts['totals'][status] = counts['totals'].get(status, 0) + count
                if status != 'trash':
                    counts['all'] += count
                if local:
                    counts['local'][status] = counts['local'].get(status, 0) + count
                if status == 'inbox':
                    inbox['inbox'] += count
                    inbox['unread'] += unread_count
            for status, count in pending_relinks(c).items():
                pending = counts['pending_relinks']
                pending[status] = pending.get(status, 0) + count
            receipts=c.execute("""SELECT COUNT(*) FROM sent_messages s
                WHERE s.local_deleted_at IS NULL AND (trim(COALESCE(s.message_id,''))='' OR lower(trim(s.message_id)) NOT IN (
                    SELECT lower(trim(message_id)) FROM main.emails WHERE trim(COALESCE(message_id,''))<>''
                    AND (status='trash' OR pending_action LIKE 'trash%' OR (remote_missing=0 AND status='sent'))))
                """).fetchone()[0]
            queued_outbox=c.execute("""SELECT COUNT(*) FROM outbox o
                WHERE o.status IN ('queued','sending')
                AND (json_extract(o.result,'$.sent_record_id') IS NULL
                     OR json_extract(o.result,'$.sent_record_id') NOT IN (SELECT id FROM sent_messages))
                """).fetchone()[0]
            counts['totals']['sent']=counts['totals'].get('sent',0)+receipts+queued_outbox
            page_where=''
            page_args=[]
            if position:
                key,email_id,owner=position['key'];op='>' if ascending else '<'
                # Account is the final deterministic tie breaker in unified mode.
                include_equal=account>owner if ascending else account<owner
                page_where=f'({sort_expr}{op}? OR ({sort_expr}=? AND (id{op}?'+(' OR id=?' if include_equal else '')+')))'
                page_args=[key,key,email_id];page_args.extend([email_id] if include_equal else [])
            elif around_id and not q['unified'] and not q['special']:
                target=c.execute(f'SELECT {sort_expr},id FROM emails WHERE id=? AND {where}',[around_id,*args]).fetchone()
                if target:
                    op='>' if ascending else '<'
                    page_where=f'({sort_expr}{op}? OR ({sort_expr}=? AND id{op}=?))'
                    page_args=[target[0],target[0],target[1]]
            columns=db.EMAIL_LIST_COLUMNS+(',cc_addr,bcc_addr,body_html,remote_email_id,_remote,_kind,_search_summary'+ (',_outbox,outbox_token,due_at,scheduled,draft_id' if q['special']=='sent' else '') if q['special'] else '')
            if q['conversations'] and not q['special']:
                group="coalesce(nullif(thread_id,''),nullif(message_id,''),'single-'||id)"
                sql=f'''WITH grouped AS (SELECT {columns},list_date,coalesce(score,0) AS _score,
                    count(*) OVER(PARTITION BY {group}) AS _conversationCount,
                    row_number() OVER(PARTITION BY {group} ORDER BY {sort_expr} {direction},id {direction}) AS _rank
                    FROM emails WHERE {where})
                    SELECT *,{'_score' if q['sort']=='score-desc' else DATE} AS _sort_key FROM grouped WHERE _rank=1'''
                if page_where:sql+=' AND '+page_where.replace('COALESCE(score,0)','_score')
                sql+=f' ORDER BY _sort_key {direction},id {direction} LIMIT ?'
            else:
                sql=prefix+f'SELECT {columns},{sort_expr} AS _sort_key FROM emails WHERE {where}'+(' AND '+page_where if page_where else '')+f' ORDER BY {sort_expr} {direction},id {direction} LIMIT ?'
            rows=db._decode_rows(c.execute(sql,[*args,*page_args,limit+1]).fetchall(),connection=c)
            if q['special'] == 'sent':
                receipts = [r for r in rows if not r.get('_remote') and not r.get('_outbox')]
                synced = db.synced_sent_ids(c, [r['id'] for r in receipts])
                for receipt in receipts:
                    receipt['assistant_email_id'] = synced.get(receipt['id'])
            names=db.contact_display_names([v for r in rows for v in (r.get('from_addr'),r.get('to_addr')) if v],connection=c,allow_raw=False)
            from .web.helpers import annotate_list_identity
            for row in rows:
                annotate_list_identity(row,names,current_user=user)
                if q['special']:
                    row['updated_at' if q['special']=='drafts' else 'sent_at']=row['date']
                if q['status']=='trash' and row.get('pending_action'):row['status']='trash'
                if q['unified']:row.update(_account_id=account,_account_user=user)
                row['_owner']=account;items.append(row)
        if position and not refresh and set(position['stamps'])!=set(stamps):raise StalePage()
    items.sort(key=lambda row:(row['_sort_key'],row['id'],row['_owner']),reverse=not ascending)
    more=len(items)>limit;items=items[:limit];next_cursor=''
    def cursor_after(row):
        return base64.urlsafe_b64encode(json.dumps({'query':fingerprint,'stamps':stamps,'key':[row['_sort_key'],row['id'],row['_owner']]},separators=(',',':')).encode()).decode()
    if more:
        next_cursor=cursor_after(items[-1])
    window = {}
    if window_pages:
        # All boundaries and facets come from the same read transaction per
        # mailbox. Inserts cannot invalidate page two halfway through refresh.
        window['boundaries'] = [cursor_after(items[i-1]) for i in range(page_size, len(items), page_size)] + [next_cursor]
    for row in items:
        for field in ('_sort_key','_owner','_rank','_score','list_date'):
            row.pop(field,None)
        if q['special']=='sent':
            if row.get('_outbox'):
                row['_outbox']=True
                row['scheduled']=bool(row.get('scheduled'))
                row['id']=f"outbox:{row.get('outbox_token') or ''}"
            else:
                for field in ('_outbox','outbox_token','due_at','scheduled','draft_id'):
                    row.pop(field,None)
        if q['special']:
            row['summary']=re.sub(r'<[^>]+>',' ',row.get('summary') or '')
        if isinstance(row.get('attachments'),list):
            row['attachments']=[{key:value for key,value in attachment.items() if key in {'name','filename','size','content_type','content_id','disposition'}}
                                for attachment in row['attachments'] if isinstance(attachment,dict)]
    if window_pages:
        scope = fingerprint, tuple(stamps), page_size
        window['snapshots'] = _compact_window(items, page_size, bases.split(',')[:5], scope)
    elapsed=time.monotonic()-started
    if elapsed>=1:log.warning('Slow mailbox metadata query: rows=%d total=%d seconds=%.2f',len(items),total,elapsed)
    # Background repair is independent of the current response and account data.
    if not q['unified']:
        from .mail_identities import schedule
        schedule()
    return {'items':items,'total':total,'facets':facets,'counts':counts,'inbox_by_account':inbox_by_account,
            'domains':sorted(domains),'next':next_cursor,'revision':stamps,**window}


class StalePage(ValueError):
    def __init__(self):super().__init__('邮件列表已更新，请重新载入当前列表')
