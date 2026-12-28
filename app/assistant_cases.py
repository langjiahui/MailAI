"""Account-local matter review. Observations never advance confirmed state."""
from datetime import datetime, timedelta
from email.utils import getaddresses
import hashlib
import html
import json
import re
import time
import uuid

from . import assistant_follow as follow, config, db, parser

STALE = '事项或证据已变化，请刷新行动中心后重新提议'
INVALID = '请核对事项、邮件范围、人员和提醒时间'
TTL = 86400
CLEAN = """remote_missing=0 AND verdict='clean' AND status NOT IN
    ('trash','quarantine','spam','draft') AND coalesce(pending_action,'')='' AND coalesce(cleanup_hold,'')=''"""
FIELDS = """id,subject,date,from_addr,to_addr,cc_addr,status,thread_id,message_id,
    in_reply_to,references_header,substr(body_text,1,2000) AS body,attachments"""
SENT = """-id AS id,subject,sent_at AS date,from_addr,to_addr,cc_addr,status,NULL AS thread_id,
    message_id,in_reply_to,references_header,substr(body_html,1,6000) AS body,
    (SELECT json_group_array(json_object('name',json_extract(value,'$.name')))
     FROM json_each(sent_messages.attachments_json)) AS attachments"""
DELIVERED = "status='sent' AND local_deleted_at IS NULL"
PROMISE = re.compile(r'(?:我(?:们|方)?|本人).{0,40}?(?:会|将|负责|尽快|稍后|今天|明天|后天|周.|星期.|日前|号前|天内|之前).{0,60}?(?:发给|发送|交付|回复|提交|反馈|提供|整理|完成|确认|补充|给您|给你|发您|发你)')
BOILERPLATE = re.compile(
    r'不会|不能|无法|已经|我已|请问|是否|不再|无需'
    r'|另行(?:发送|通知|告知|邮件|沟通|安排)'
    r'|根据(?:您的)?反馈'
    r'|(?:^|[，,；;])(?:如果|倘若|若有|若需|若后续|如有|如需|如后续|如遇|如存在|如发现|如通知)'
)
DONE = re.compile(r'已(?:经)?(?:发|提交|完成|交付|提供|处理|回复|附|更新)|见附件|请查收')


def intent(q):
    q = re.sub(r'\s+', '', q or '').strip('。！!')
    if len(q)>240 or re.search(r'不要|不用|先别|别再|暂不|是否|如何|怎么|[?？]|吗$', q):
        return None
    if re.fullmatch(r'(?:小邮[，,]?)?(?:请)?(?:帮我)?(?:查看|检查|打开|看看|识别|整理)?(?:我的)?(?:行动中心|工作承诺|承诺|承诺清单|履约情况|事项时间线|事项空间|协同进度)', q):
        return 'center'
    if re.search(r'多人(?:协同|追踪|跟进)|(?:跟踪|跟进|追踪|盯一下).{0,30}(?:各部门|提交情况|收集情况|谁还没|人员回复)', q):
        return 'team'
    if re.search(r'(?:建立|新建|创建|聚合|合并|归为|整理成|关联)(?:一个|为一个|这些|相关|同一)?(?:项目)?事项|帮我盯一下这个项目|聚合相关邮件|关联这些邮件', q):
        return 'create'


def addresses(*values):
    return sorted({addr.casefold() for _,addr in getaddresses([v or '' for v in values])
                   if re.fullmatch(r'[^\s@,;<>]+@[^\s@,;<>]+',addr) and addr.casefold()!=str(config.IMAP_USER).casefold()})


def topic(value):
    return re.sub(r'^(?:(?:re|fwd?|回复|转发|答复)[:：]\s*)+', '', (value or '').strip(), flags=re.I).strip().casefold()


def mail(row):
    r = dict(row)
    body = r.pop('body') or ''
    if r['id']<0:
        body = parser.strip_html(re.split(r'<blockquote|<div[^>]+gmail_quote',body,flags=re.I)[0])
    body = re.split(r'(?im)^\s*(?:>|发件人[：:]|from:|on .+ wrote:|--+.*(?:原始邮件|original message))',body)[0].strip()
    r['body'] = body[:700]
    r['files'] = [str(x.get('name') or '')[:160] for x in json.loads(r.pop('attachments') or '[]')
                  if isinstance(x,dict) and x.get('name') and not x.get('inline')]
    r['subject'] = r['subject'] or '无主题'
    r['date'] = r['date'] or ''
    r['people'] = addresses(r['from_addr'],r['to_addr'],r['cc_addr'])
    r['stamp'] = hashlib.sha256(json.dumps(r,sort_keys=True).encode()).hexdigest()
    return r


def sources(c, ids):
    if not isinstance(ids,list) or len(ids)>100 or any(type(i)!=int or not i for i in ids):
        raise ValueError(INVALID)
    values = json.dumps(ids)
    rows = c.execute(f"""SELECT {FIELDS} FROM emails WHERE {CLEAN} AND id IN (SELECT value FROM json_each(?))
                         UNION ALL SELECT {SENT} FROM sent_messages WHERE {DELIVERED}
                         AND id IN (SELECT -value FROM json_each(?))""",(values,values))
    return {r['id']:mail(r) for r in rows}


def recent(c):
    # The date index matches remote_missing but forces a full sort by id.
    # Walk the integer primary key backwards, stopping at the 500th clean row.
    rows = c.execute(f"SELECT {FIELDS} FROM emails NOT INDEXED WHERE {CLEAN} ORDER BY id DESC LIMIT 500")
    items = [mail(r) for r in rows]
    sent = [mail(r) for r in c.execute(f"SELECT {SENT} FROM sent_messages WHERE {DELIVERED} ORDER BY id DESC LIMIT 80")]
    # Prefer the local record for commitments even after its server copy has synced.
    sent_ids={r['message_id'] for r in sent if r['message_id']}
    return sorted([r for r in items if r['message_id'] not in sent_ids]+sent,key=lambda r:r['date'],reverse=True)


def match(r, seed):
    if r['id']==seed['id'] or (r['message_id'] and r['message_id']==seed['message_id']):
        return None
    if r['thread_id'] and r['thread_id']==seed['thread_id']:
        return 'thread'
    for a,b in [(r,seed),(seed,r)]:
        if a['message_id'] and a['message_id'] in ((b['references_header'] or '')+' '+(b['in_reply_to'] or '')).split():
            return 'thread'
    a,b = topic(r['subject']),topic(seed['subject'])
    if set(r['people']).intersection(seed['people']) and min(len(a),len(b))>=4:
        if a==b:
            return 'topic'
        if a[:5]==b[:5] and len(a)>=5:
            return 'similar'


def evidence(r, reason):
    return {**{k:r[k] for k in ('id','subject','date','people','files','stamp')},
            'excerpt':r['body'][:145],'reason':reason}


def promise(r):
    if r['status']!='sent' or not r['people']:
        return ''
    for line in re.split(r'[。！？\n]',r['body']):
        text = line.strip()
        if text and PROMISE.search(text) and not BOILERPLATE.search(text):
            return text[:160]
    return ''


def related(seeds, pool):
    chosen = {r['id'] for r in seeds}
    for r in pool:
        if r['id'] not in chosen:
            reason = next((m for seed in seeds if (m:=match(r,seed))),None)
            if reason:
                yield r,reason


def case(c, cid):
    if type(cid)!=int:
        raise ValueError(INVALID)
    row = c.execute('SELECT * FROM assistant_cases WHERE id=?',(cid,)).fetchone()
    if not row:
        raise ValueError(STALE)
    return dict(json.loads(row['data']),id=cid,revision=row['revision'])


def view(c, item, pool):
    refs = sources(c,item['ids'])
    seeds = [r for i in item['ids'] if (r:=refs.get(i)) and r['stamp']==item['stamps'][str(r['id'])]]
    known = [evidence(r,'linked') for r in seeds]
    extra = [(r,m) for r,m in related(seeds,pool) if r['id'] not in refs] if not item['closed'] else []
    todo = c.execute('SELECT * FROM todos WHERE id=?',(item['todo'],)).fetchone()
    closed = item['closed'] or bool(todo and todo['status']=='done')
    due = (todo['remind_at'] or todo['deadline'] or '') if todo else item['deadline']
    result = dict(item,closed=closed,deadline=due,missing=len(seeds)!=len(item['ids']),
                  overdue=bool(due and not closed and due<=datetime.now().isoformat()),
                  linked=known,extra=[evidence(r,m) for r,m in extra[:30]],members=[],proof=None)
    if not seeds or closed:
        return result
    original = seeds[0]
    if item['kind']=='promise':
        # A delivery may use a new subject. Require an exact shared document phrase and recipient.
        terms=re.findall(r'(?:[\u4e00-\u9fffA-Za-z0-9]{2,10})(?:方案|报告|合同|报表|材料|清单|计划)',item['title'])
        terms=[re.split('的|把|将|提交|提供|发送|修改|整理',x)[-1] for x in terms]
        more=[(r,'document') for r in pool if r['status']=='sent' and
              any(len(x)>=4 and x in r['subject']+' '.join(r['files']) for x in terms)]
        for r,m in extra+more:
            later = r['date']>original['date'] or (r['date']==original['date'] and r['id']<original['id']<0)
            if (r['status']=='sent' and later and m!='similar' and
                    set(addresses(r['to_addr'])).intersection(item['people']) and
                    (r['files'] or DONE.search(r['body'])) and not promise(r)):
                result['proof']=evidence(r,m)
                break
        return result
    incoming = sorted([r for r in seeds+[x for x,m in extra if m!='similar'] if r['status']!='sent'],
                      key=lambda x:x['date'],reverse=True)
    by_sender={}
    for reply in incoming:
        if item.get('start') and reply['date']<item['start']:
            continue
        for sender in addresses(reply['from_addr']):
            by_sender.setdefault(sender,[]).append(reply)
    for addr in item['people']:
        replies = by_sender.get(addr,[])
        best = next((r for r in replies if r['files']),None) if item['files'] else None
        r = best or next(iter(replies),None)
        state = 'waiting' if not r else ('submitted' if best else 'missing' if item['files'] else 'reply')
        result['members'].append(dict(addr=addr,state=state,done=addr in item['done'],
                                      evidence=evidence(r,'reply') if r else None))
    return result


def suggested_time(q, stamp=None):
    try:
        if stamp and re.search('今天|明天|后天|周|星期|天内',q):
            start=datetime.fromisoformat(stamp).date()
            weekday=re.search(r'(下)?(?:周|星期)([一二三四五六日天])',q)
            if weekday:
                target='一二三四五六日'.index(weekday[2].replace('天','日'))
                delta=target-start.weekday()
                if weekday[1] or delta<0:
                    delta+=7
            else:
                delta=2 if '后天' in q else 1 if '明天' in q else follow._days(q,0)
            return (start+timedelta(days=delta)).isoformat()+'T'+follow.deadline(q,3)[11:]
        return follow.deadline(q,3)
    except ValueError:
        return ''


def propose(data):
    kind = data.get('kind')
    if kind not in ('create','team','promise','link','review','nudge','close','reopen','edit','report'):
        raise ValueError(INVALID)
    q = str(data.get('q') or '')[:240]
    ids = data.get('ids',[])
    now = int(time.time())
    card = dict(kind=kind,token=uuid.uuid4().hex,created=now)
    with db.conn() as c:
        c.execute('BEGIN IMMEDIATE')
        if kind in ('create','team','promise'):
            if not isinstance(ids,list) or not ids or len(ids)>30:
                raise ValueError('请先选择 1 至 30 封相关邮件')
            rows = sources(c,ids)
            if len(rows)!=len(ids):
                raise ValueError(STALE)
            seeds = [rows[i] for i in ids]
            first = seeds[0]
            title = first['subject'][:160]
            deadline = suggested_time(q)
            options = [evidence(r,'selected') for r in seeds]
            if kind=='promise':
                title = promise(first)
                if not title or len(ids)!=1:
                    raise ValueError(STALE)
                deadline = suggested_time(title,first['date'])
            else:
                options.extend(evidence(r,m) for r,m in related(seeds,recent(c)))
            card.update(title=title,options=options[:50],deadline=deadline,remind='提醒' in q,
                        files=bool(kind=='team' and re.search('提交|收集|材料|附件|报表|月报|周报',q)))
        else:
            item = case(c,data.get('id'))
            v = view(c,item,recent(c))
            if v['closed']!=(kind=='reopen') or (item['kind']=='promise' and kind not in ('close','reopen')):
                raise ValueError(STALE)
            card.update(id=item['id'],revision=item['revision'],title=item['title'],deadline=v['deadline'],
                        todo=item['todo'], snapshot=v['members'] if kind=='close' else None)
            if kind=='link':
                card['options']=v['extra'][:100-len(item['ids'])]
                if not card['options']:
                    raise ValueError(STALE)
            if kind=='edit':
                card['options']=v['linked']
                card['remind']=bool(item['todo'])
            if kind in ('review','nudge','edit'):
                card['members']=v['members']
                card['files']=item['files']
            if kind=='report':
                card['members']=v['members']
                states={'waiting':'暂未见回复','reply':'已回复，待核实','missing':'待补充附件','submitted':'已提交，待核实'}
                lines=[f"「{item['title']}」进展汇总",f"截至 {datetime.now():%Y-%m-%d %H:%M}，已核实 {len(item['done'])} / {len(item['people'])} 人。"]
                for m in v['members']:
                    lines.append(m['addr']+' · '+('已核实完成' if m['done'] else states[m['state']]))
                card['report']='\n'.join(lines)
            if kind=='nudge':
                drafts=[]
                for member in v['members']:
                    if member['done'] or member['state'] not in ('waiting','missing'):
                        continue
                    ask='感谢回复，烦请补充尚未收到的附件。' if member['state']=='missing' else '烦请反馈当前进展和预计提交时间。'
                    drafts.append(dict(addr=member['addr'],text=f"您好，关于「{item['title']}」，{ask}谢谢！"))
                if not drafts:
                    raise ValueError(STALE)
                card['drafts']=drafts
            if kind in ('close','reopen'):
                card.update(proof=v['proof'],remaining=len(item['people'])-len(item['done']) if item['kind']!='promise' else 0)
        initial_state = 'dismiss' if kind == 'promise' and data.get('decision') == 'dismiss' else 'pending'
        c.execute("INSERT INTO assistant_case_cards(token,data,state,created,updated) VALUES(?,?,?,?,?)",
                  (card['token'],json.dumps(card),initial_state,now,now))
    return dict(card, state='dismiss') if initial_state == 'dismiss' else card


def selected(card, data, c):
    ids = data.get('ids')
    rows = sources(c,ids)
    allowed = {r['id']:r for r in card['options']}
    if not ids or len(rows)!=len(ids) or any(i not in allowed or rows[i]['stamp']!=allowed[i]['stamp'] for i in ids):
        raise ValueError(STALE)
    return [rows[i] for i in ids]


def people(data):
    values = data.get('people')
    if not isinstance(values,list) or len(values)>60 or any(not isinstance(a,str) or len(a)>254 or addresses(a)!=[a] for a in values):
        raise ValueError(INVALID)
    return sorted(set(values))


def fields(data):
    title = data.get('title')
    if not isinstance(title,str) or not 1<=len(title.strip())<=160 or re.search(r'[\r\n]',title):
        raise ValueError(INVALID)
    try:
        due=datetime.fromisoformat(data.get('deadline'))
        if due.tzinfo or due<=datetime.now():
            raise ValueError
    except (ValueError,TypeError):
        raise ValueError(INVALID) from None
    return title.strip(),due.isoformat(timespec='minutes')


def apply(c, card, data):
    kind=card['kind']
    stamp=datetime.now().isoformat(timespec='seconds')
    drafts=[]
    if kind in ('create','team','promise'):
        rows=selected(card,data,c)
        title,due=fields(data)
        peers=people(data)
        if kind=='team' and not peers:
            raise ValueError(INVALID)
        sent=min((r for r in rows if r['status']=='sent'),key=lambda r:r['date'],default=None)
        item=dict(kind=kind,ids=[r['id'] for r in rows],stamps={str(r['id']):r['stamp'] for r in rows},
                  title=title,deadline=due,people=peers,done=[],files=data.get('files') is True,
                  start=sent['date'] if sent and kind=='team' else '',closed=False,todo=None,events=[])
        if kind=='promise':
            item['people']=rows[0]['people']
            mid=rows[0]['message_id']
            item['origin']=mid or str(rows[0]['id'])
            if c.execute("SELECT 1 FROM assistant_cases WHERE json_extract(data,'$.origin')=?",(item['origin'],)).fetchone():
                raise ValueError(STALE)
        if kind=='promise' or data.get('remind') is True:
            created=db.add_todos(None,[dict(title=title,deadline=due[:10])],user_edited=True,connection=c)
            if not created:
                raise ValueError(STALE)
            item['todo']=created[0]
            c.execute('UPDATE todos SET remind_at=? WHERE id=?',(due,item['todo']))
        cid=c.execute("INSERT INTO assistant_cases(data,revision,updated) VALUES('{}',0,?)",(stamp,)).lastrowid
    else:
        cid=card['id']
        item=case(c,cid)
        if item.pop('revision')!=card['revision']:
            raise ValueError(STALE)
        item.pop('id')
        v=view(c,item,recent(c))
        if v['closed']!=(kind=='reopen'):
            raise ValueError(STALE)
        if kind=='link':
            for r in selected(card,data,c):
                if r['id'] in item['ids'] or not any(x['id']==r['id'] for x in v['extra']):
                    raise ValueError(STALE)
                item['ids'].append(r['id'])
                item['stamps'][str(r['id'])]=r['stamp']
        if kind=='edit':
            rows=selected(card,data,c)
            item['ids']=[r['id'] for r in rows]
            item['stamps']={str(r['id']):r['stamp'] for r in rows}
            title,due=fields(data)
            if item['todo']:
                changed=c.execute("""UPDATE todos SET title=?,deadline=?,remind_at=? WHERE id=? AND
                    title=? AND deadline=? AND remind_at=? AND status='open'""",
                    (title,due[:10],due,item['todo'],item['title'],item['deadline'][:10],item['deadline']))
                if not changed.rowcount:
                    raise ValueError(STALE)
            item['title'],item['deadline']=title,due
            item['people']=people(data)
            if item['kind']=='team':
                item['start']=min((r['date'] for r in rows if r['status']=='sent'),default='')
            if item['kind']=='team' and not item['people']:
                raise ValueError(INVALID)
            item['done']=[p for p in item['done'] if p in item['people']]
            item['files']=data.get('files') is True
        if kind in ('review','nudge','report'):
            if v['members']!=card['members'] or v['missing']:
                raise ValueError(STALE)
            if kind=='report':
                text=data.get('report')
                if not isinstance(text,str) or not 1<=len(text.strip())<=20000:
                    raise ValueError(INVALID)
                drafts.append(db.save_draft(dict(to_addr='',subject=item['title']+' · 进展汇总',mode='new',
                    body_html='<p>'+html.escape(text).replace('\n','<br>')+'</p>'),connection=c))
            elif kind=='review':
                done=people(data)
                if not set(done)<=set(item['people']):
                    raise ValueError(INVALID)
                item['done']=done
            else:
                selected_drafts=data.get('drafts')
                if not isinstance(selected_drafts,list) or not selected_drafts:
                    raise ValueError(INVALID)
                allowed={draft['addr'] for draft in card['drafts']}
                for entry in selected_drafts:
                    if not isinstance(entry,dict):
                        raise ValueError(INVALID)
                    addr,body=entry.get('addr'),entry.get('text')
                    if not isinstance(addr,str) or addr not in allowed or not isinstance(body,str) or not 1<=len(body.strip())<=4000:
                        raise ValueError(INVALID)
                    allowed.remove(addr)
                    drafts.append(db.save_draft(dict(to_addr=addr,subject=item['title'],mode='new',
                        body_html='<p>'+html.escape(body).replace('\n','<br>')+'</p>'),connection=c))
        if kind in ('close','reopen'):
            if v['proof']!=card['proof'] or (kind=='close' and v['members']!=card['snapshot']):
                raise ValueError(STALE)
            item['closed']=kind=='close'
            if item['todo']:
                todo=c.execute('SELECT * FROM todos WHERE id=?',(item['todo'],)).fetchone()
                if not todo or todo['title']!=item['title'] or todo['deadline']!=item['deadline'][:10]:
                    raise ValueError(STALE)
                db.set_todo_status(item['todo'],'done' if item['closed'] else 'open',connection=c)
                if not item['closed'] and item['deadline']>stamp:
                    c.execute('UPDATE todos SET remind_at=? WHERE id=?',(item['deadline'],item['todo']))
    event=dict(kind=kind,date=stamp,count=len(item['done']),total=len(item['people']),drafts=drafts)
    if kind=='link':
        event['ids']=data['ids']
    if kind=='review':
        event['people']=item['done']
    if card.get('proof'):
        event['proof']=card['proof']
    item['events'].append(event)
    c.execute('UPDATE assistant_cases SET data=?,revision=revision+1,updated=? WHERE id=?',(json.dumps(item),stamp,cid))
    db.add_audit_log(None,'assistant_case_'+kind,actor='assistant_confirmed',meta={'case_id':cid,'drafts':drafts},connection=c)
    return dict(id=cid,title=item['title'],drafts=drafts,todo=item['todo'])


def confirm(token,data):
    now=int(time.time())
    with db.conn() as c:
        c.execute('BEGIN IMMEDIATE')
        row=c.execute("SELECT * FROM assistant_case_cards WHERE token=? AND state IN ('pending','later')",(token,)).fetchone()
        if not row:
            raise ValueError(STALE)
        decision=data.get('decision')
        result={}
        if decision=='confirm' and row['created']>now-TTL:
            result=apply(c,json.loads(row['data']),data)
            decision='done'
        elif decision not in ('later','dismiss'):
            raise ValueError(STALE)
        c.execute('UPDATE assistant_case_cards SET state=?,updated=?,result=? WHERE token=?',
                  (decision,now,json.dumps(result),token))
    return dict(state=decision,**result)


def center():
    with db.conn() as c:
        pool=recent(c)
        items=[view(c,dict(json.loads(row['data']),id=row['id'],revision=row['revision']),pool)
               for row in c.execute('SELECT * FROM assistant_cases ORDER BY updated DESC,id DESC')]
        origins={r['origin'] for r in items if r.get('origin')}
        cards=[]
        muted=set()
        for row in c.execute("""SELECT * FROM assistant_case_cards WHERE state IN ('pending','later')
            OR token IN (SELECT token FROM assistant_case_cards ORDER BY updated DESC LIMIT 100)
            ORDER BY updated DESC,rowid DESC"""):
            card=json.loads(row['data'])
            state=row['state']
            if state in ('pending','later') and (row['created']<=time.time()-TTL or
                    ('id' in card and not any(x['id']==card['id'] and x['revision']==card['revision'] for x in items))):
                state='expired'
            if card['kind']=='promise' and state!='expired':
                origins.add(str(card['options'][0]['id']))
            if card['kind'] in ('create','team') and state in ('dismiss','pending','later'):
                muted.update(r['id'] for r in card['options'] if r['reason']=='selected')
            cards.append(dict(card,state=state,result=json.loads(row['result']),updated=row['updated']))
        suggestions=[]
        for r in pool:
            if str(r['id']) in origins or r['message_id'] in origins:
                continue
            line=promise(r)
            if line:
                suggestions.append(dict(evidence(r,'sent'),title=line))
        reviews=[dict(r) for r in c.execute("""SELECT token,json_extract(data,'$.title') AS title
                    FROM assistant_reviews WHERE result IS NULL AND created>? ORDER BY created DESC LIMIT 30""",
                    (time.time()-TTL,))]
        work=[json.loads(r[0]) for r in c.execute("SELECT data FROM assistant_work_cards WHERE used=0 AND created>? ORDER BY created DESC",(time.time()-TTL,))]
        plans=[json.loads(r[0]) for r in c.execute('SELECT data FROM assistant_mail_plans ORDER BY updated DESC LIMIT 100')]
    return dict(reviews=reviews,groups=clusters([r for r in pool if r['id'] not in muted],items),items=items,cards=cards,suggestions=suggestions[:15],work=work,plans=plans)


def reply(q,ids):
    kind=intent(q)
    if not kind:
        return None
    action={'type':'case_center'}
    answer='可以查看待确认的建议、进行中的事项和执行记录。'
    if kind!='center':
        try:
            card=propose(dict(kind=kind,ids=ids or [],q=q))
        except ValueError as exc:
            return dict(answer=str(exc),sources=[])
        action.update(token=card['token'],requires_confirmation=True)
        answer='找到相关邮件。请先选择关联范围、参与人和截止时间，确认后建立事项。'
    return dict(answer=answer,sources=[],action=action)


def clusters(pool, items):
    linked={i for item in items for i in item['ids']}
    index={}
    for r in pool:
        keys=[('topic',topic(r['subject']),person) for person in r['people'][:60]]
        if r['thread_id']:
            keys.append(('thread',r['thread_id']))
        for key in keys:
            index.setdefault(key,[]).append(r)
    groups=[]
    for candidates in index.values():
        if len(candidates)<3:
            continue
        r=candidates[0]
        if r['id'] in linked or len(topic(r['subject']))<4:
            continue
        matches=[x for x,m in related([r],candidates) if x['id'] not in linked and m!='similar']
        if len(matches)>=2:
            ids=[r['id']]+[x['id'] for x in matches]
            linked.update(ids)
            groups.append(dict(title=r['subject'],ids=ids[:30]))
            if len(groups)>=4:
                break
    return groups


def signals():
    """Small polling projection. Never fetch attachment payloads here."""
    with db.conn() as c:
        rows=c.execute(f"""SELECT -id AS id,to_addr,cc_addr,substr(body_html,1,6000) AS body,
                           message_id,status FROM sent_messages WHERE {DELIVERED} ORDER BY id DESC LIMIT 20""")
        origins={row[0] for row in c.execute("SELECT json_extract(data,'$.origin') FROM assistant_cases WHERE json_extract(data,'$.origin') IS NOT NULL")}
        pending=0
        for row in c.execute("""SELECT a.state,
                CASE WHEN json_extract(a.data,'$.kind')='promise' THEN json_extract(a.data,'$.options[0].id') END AS source
                FROM assistant_case_cards a LEFT JOIN assistant_cases b ON b.id=json_extract(a.data,'$.id')
                WHERE (a.created>? AND a.state='pending' AND
                    (json_extract(a.data,'$.id') IS NULL OR b.revision=json_extract(a.data,'$.revision')))
                OR (json_extract(a.data,'$.kind')='promise' AND (a.state IN ('done','dismiss') OR a.created>?))""",
                (time.time()-TTL, time.time()-TTL)):
            if row['state']=='pending':
                pending+=1
            if row['source'] is not None:
                origins.add(str(row['source']))
        promises=[]
        for row in rows:
            if str(row['id']) in origins or row['message_id'] in origins:
                continue
            r=dict(row,people=addresses(row['to_addr'],row['cc_addr']))
            r['body']=parser.strip_html(re.split(r'<blockquote|<div[^>]+gmail_quote',r['body'] or '',flags=re.I)[0])
            r['body']=re.split(r'(?im)^\s*(?:>|发件人[：:]|from:|on .+ wrote:|--+.*(?:原始邮件|original message))',r['body'])[0][:700]
            if promise(r):
                promises.append(r['id'])
        due=[dict(r) for r in c.execute("""SELECT t.id,t.remind_at,t.title FROM assistant_cases a
            JOIN todos t ON t.id=json_extract(a.data,'$.todo') WHERE t.status='open'
            AND t.remind_at<=?""",(datetime.now().isoformat(),))]
    return dict(count=pending+len(promises),promises=promises,due=due)
