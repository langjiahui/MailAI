"""Local, evidence-bound quality checks. Drafts, never SMTP."""
from datetime import datetime, timedelta
from decimal import Decimal
import difflib
import hashlib
import html
import json
import re
import time
import uuid

from . import assistant_attachments as attachments, assistant_cases as cases, db, mail_calendar

STALE = '核对内容已变化或过期，请重新检查'
INVALID = '请检查所选项目和日程时间'
TTL = 86400
FIELDS = {
    'amount': r'(?:[¥￥]\s*[\d,]+(?:\.\d+)?万?|\d[\d,]*(?:\.\d+)?\s*万?元)',
    'quantity': r'\d+(?:\.\d+)?\s*(?:件|套|辆|个|吨|台|份|箱|批)',
    'date': r'(?:20\d\d[年./-])?\d{1,2}(?:月|[./-])\d{1,2}[日号]?',
    'time': r'(?:上午|下午|晚上)?\d{1,2}(?:[:：]\d\d|点(?:半|\d+分?)?)',
}
TOPICS = ['交期|交付|到货|交货|日期|何时|时间|什么时候','金额|报价|费用|价格|单价|多少钱',
          '数量|几件|多少件','地点|地址|哪里','联系人|对接人|负责人','付款|支付','发票|开票','附件|材料|文件','进展|进度']
MENTION = re.compile('详见附件|请查收附件|附件中|随信附|附上|已附|见附件')
MEET = re.compile('会议|开会|参会|例会|约谈|面谈|讨论会|评审会|研讨会|沟通会')


def intent(q):
    text=re.sub(r'\s+','',q or '').strip('。！!')
    if len(text)>200 or re.search(r'不要|别再|不用|先别|如何|怎么|取消跟进',text):
        return None
    if re.search('对比附件|比较附件|版本对比|附件版本|附件差异|新旧版本|对比.*版本|版本差异',text):
        return 'versions'
    if re.search('加入日历|添加到日历|创建日程|安排日程|更新日程|识别会议|会议变更|取消会议|同步日程|安排会议|加入日程|调整日程|取消日程|提取日程',text):
        return 'schedule'
    if re.search('检查.*(?:冲突|遗漏|矛盾|不一致|漏回|漏答)|冲突检查|核对差异|邮件体检|智能核对|对比这两封邮件|有没有遗漏',text):
        return 'check'


def text_of(row):
    return re.split(r'(?im)^\s*(?:>|发件人[：:]|from:|on .+ wrote:|--+.*(?:原始邮件|original message))',
                    row.get('body_text') or row.get('snippet') or '')[0].strip()[:16000]


def family(name):
    stem,_,ext=name.rpartition('.')
    stem=re.sub(r'(?:[\s_.（）()【】\[\]-]*(?:v(?:er)?\s*\d+(?:\.\d+)*|第\d+版|修改版|修订版|最终确认版|最终版|确认版|初稿|定稿|终稿|新版|旧版|草稿|final)\d*[）)】\]]*)+$','',stem,flags=re.I)
    return stem.strip().casefold()+'.'+ext.lower()


def normalized(kind,s):
    if kind=='amount':
        return Decimal(re.search(r'[\d.]+',s.replace(',',''))[0])*(10000 if '万' in s else 1)
    if kind=='date':
        return tuple(map(int,re.findall(r'\d+',s)))
    return re.sub(r'\s','',s)


def facts(text):
    out={}
    for k,pattern in FIELDS.items():
        for m in re.finditer(pattern,text):
            raw=m[0]
            if k=='date' and '月' not in raw and not re.match(r'20\d\d',raw):
                continue
            if k=='amount' and not re.search('[0-9]',raw):
                continue
            value=normalized(k,raw)
            out.setdefault(k,{}).setdefault(value,dict(value=raw,quote=text[max(0,m.start()-32):m.end()+34]))
            if len(out[k])>=10:
                break
    return out


def conflicts(docs):
    found=[]
    seen=set()
    for i,doc in enumerate(docs):
        current=facts(doc['text'])
        for old in docs[:i]:
            previous=old['facts']
            for k in FIELDS:
                left,right=previous.get(k,{}),current.get(k,{})
                if not left or not right or left.keys()==right.keys():
                    continue
                a=next((v for n,v in left.items() if n not in right),next(iter(left.values())))
                b=next((v for n,v in right.items() if n not in left),next(iter(right.values())))
                key=(k,tuple(sorted([a['value'],b['value']])))
                if key in seen:
                    continue
                seen.add(key)
                found.append(dict(field=k,before=dict(a,ref=old['ref']),after=dict(b,ref=doc['ref'])))
                if len(found)>=24:
                    return found
        doc['facts']=current
    return found


def omissions(original,reply):
    result=[]
    for sentence in re.split(r'[。！？?；;\n]',original):
        question=sentence.strip()[:180]
        if not re.search('请|能否|是否|何时|哪里|多少|什么|吗|如何|几[点件号]|烦',question):
            continue
        for i,topic in enumerate(TOPICS):
            if not re.search(topic,question) or re.search(topic,reply):
                continue
            if i<3 and any(re.search(FIELDS[k],reply) for k in (('date','time'),('amount',),('quantity',))[i]):
                continue
            result.append(dict(question=question,topic=i))
    return result[:8]


def source(eid):
    if type(eid)!=int or eid<=0:
        raise ValueError(STALE)
    with db.conn() as c:
        if not c.execute(f'SELECT 1 FROM emails WHERE id=? AND {cases.CLEAN}',(eid,)).fetchone():
            raise ValueError(STALE)
    return db.get_email(eid)


def stamp(row):
    values=[row.get(k) for k in ('id','subject','date','from_addr','message_id','to_addr','cc_addr','body_text','attachments')]
    return hashlib.sha256(json.dumps(values,sort_keys=True).encode()).hexdigest()


def compare(a,b):
    # Bound diff cost even for repetitive tables. Preserve the exact excerpts.
    lines=lambda s:[v.strip() for v in re.split(r'\n|(?<=[。；])',s) if v.strip()][:350]
    left,right=lines(a),lines(b)
    changes=[]
    for tag,i,j,k,l in difflib.SequenceMatcher(None,left,right).get_opcodes():
        if tag!='equal':
            changes.append(dict(old='\n'.join(left[i:j])[:700],new='\n'.join(right[k:l])[:700]))
    return changes[:40]


def meeting(row):
    text=text_of(row)
    try:
        invitations=mail_calendar.invitations(row['id'])['items']
    except (ValueError,OSError,LookupError):
        invitations=[]
    ev=next(iter(invitations),{})
    def date_value(key):
        dt=mail_calendar._parse_ics_dt(ev.get(key),ev.get(key+'_value'),ev.get(key+'_tzid') or ev.get('dtstart_tzid'))
        return dt['iso'][:16] if dt and not dt['all_day'] else ''
    title=ev.get('title') or row['subject'] or '会议'
    notice=title+' '+text
    cancelled=ev.get('status','').upper()=='CANCELLED' or bool(re.search(r'会议取消|取消(?:本次|原定|此次)?会议|取消通知|会议已取消',notice))
    start,end=date_value('dtstart'),date_value('dtend')
    if not start and not ev:
        part=re.split('改为|调整至|改到|推迟至|变更为',text)[-1]
        part=re.sub(r'(上午|下午|晚上)?(十一|十二|十|[一二三四五六七八九])点',
                    lambda m:(m[1] or '')+str(['一','二','三','四','五','六','七','八','九','十','十一','十二'].index(m[2])+1)+'点',part)
        if re.search(r'今天|明天|后天|星期|周|月\d+日|20\d\d-\d\d-\d\d',part) and re.search(r'点|[:：]\d',part):
            start=cases.suggested_time(part,row.get('date'))
            times=list(re.finditer(r'(上午|下午|晚上)?(\d{1,2})[:：](\d\d)',part))
            if len(times)>1 and start:
                m=times[1]
                hour=int(m[2])
                if (m[1] or times[0][1]) in ('下午','晚上') and hour<12:
                    hour+=12
                if hour<24 and int(m[3])<60:
                    end=f'{start[:10]}T{hour:02d}:{m[3]}'
    if start and not end:
        end=(datetime.fromisoformat(start)+timedelta(hours=1)).isoformat(timespec='minutes')
    loc=re.search(r'(?:地点[：:]?\s*|在)([^，。；\n]{1,44}?(?:会议室|大厅|办公室|会场)|[^，。；\n]{1,35})',text)
    location=ev.get('location') or (loc[1] if loc else '')
    with db.conn() as c:
        old=[]
        for r in c.execute('SELECT * FROM calendar_events ORDER BY id DESC LIMIT 300'):
            link=c.execute('SELECT data FROM assistant_meetings WHERE event_id=?',(r['id'],)).fetchone()
            meta=json.loads(link[0]) if link else {}
            uid=ev.get('uid')
            if (r['source_email_id']==row['id'] or (uid and meta.get('uid')==uid and meta.get('instance')==ev.get('recurrence-id'))
                    or (cases.topic(r['title']) and cases.topic(r['title']) in cases.topic(title))):
                old.append(dict(r,link=meta))
    return dict(title=title[:180],start=start,end=end,location=location[:180],cancel=cancelled,old=old,
                uid=ev.get('uid'),instance=ev.get('recurrence-id'),snippet=text[:320],count=len(invitations))


def propose(ids,mode='check'):
    if mode not in ('versions','schedule','check'):
        raise ValueError(INVALID)
    if not isinstance(ids,list) or not 1<=len(ids)<=12 or any(type(i)!=int for i in ids):
        raise ValueError('请先选择 1 至 12 封相关邮件')
    rows=[source(i) for i in dict.fromkeys(ids)]
    first=rows[0]
    if len(rows)==1:
        with db.conn() as c:
            seed=cases.sources(c,[first['id']])[first['id']]
            pool=[cases.mail(r) for r in c.execute(f'SELECT {cases.FIELDS} FROM emails WHERE {cases.CLEAN} ORDER BY id DESC LIMIT 300')]
        families={family(name) for name in seed['files']}
        others=[r for r in pool if r['id']!=first['id'] and (cases.match(r,seed) in ('thread','topic') or
                (set(r['people'])&set(seed['people']) and any(family(n) in families for n in r['files'])))]
        rows.extend(source(r['id']) for r in others[:7])
    def version_order(name):
        m=re.search(r'(?i)v(?:er)?(\d+)',name)
        return int(m[1]) if m else 9999 if '最终' in name else 0
    rows.sort(key=lambda r:(r['date'] or '',version_order(next((x.get('name','') for x in r['attachments']),''))))
    docs=[]
    warnings=[]
    versions={}
    total=0
    for row in rows:
        eid=row['id']
        text=text_of(row)
        base=dict(email=eid,date=row['date'],subject=row['subject'] or '无主题',sender=row['from_addr'])
        docs.append(dict(base,ref=len(docs),text=text,index=None))
        if MENTION.search(text) and not row['attachments']:
            warnings.append(dict(ref=len(docs)-1,kind='missing',quote=MENTION.search(text)[0]))
        if not row['attachments']:
            continue
        catalog=attachments.catalog(eid)['items']
        if len(catalog)>10:
            warnings.append(dict(ref=len(docs)-1,kind='limit',quote=str(len(catalog)-10)))
        for item in catalog[:10]:
            if total>=20*1024**2 or len(docs)>=26:
                warnings.append(dict(ref=next(d['ref'] for d in docs if d['email']==eid),kind='limit',quote=item['name']))
                break
            try:
                if attachments.kind(item['name']) in ('png','jpg','jpeg','webp'):
                    raise ValueError
                data=attachments.extract(eid,item['index'])
            except (ValueError,OSError):
                warnings.append(dict(ref=next(d['ref'] for d in docs if d['email']==eid),kind='unread',quote=item['name']))
                continue
            total+=data['size']
            key=family(data['name'])
            versions.setdefault(key,[]).append(len(docs))
            docs.append(dict(base,ref=len(docs),index=item['index'],family=key,
                             **{k:data[k] for k in ('name','digest','size','text','truncated')}))
    with db.conn() as c:
        current={r['family']:json.loads(r['data']) for r in c.execute('SELECT * FROM assistant_versions') if r['family'] in versions}
    issues=conflicts(docs)
    for d in docs:
        d.pop('facts',None)
    target=first
    for refs in versions.values():
        refs.sort(key=lambda i:(version_order(docs[i]['name']),docs[i]['date'] or ''))
    schedule=meeting(target) if mode=='schedule' or MEET.search((target['subject'] or '')+text_of(target)) or any(
        a.get('name','').lower().endswith('.ics') for a in target['attachments']) else None
    people=cases.addresses(first['from_addr'])
    card=dict(token=uuid.uuid4().hex,mode=mode,target=first['id'],title=first['subject'],docs=docs,issues=issues,
              stamps={str(r['id']):stamp(r) for r in rows},warnings=warnings,versions=versions,current=current,
              schedule=schedule,to=people[0] if first['status']!='sent' and len(people)==1 else '')
    with db.conn() as c:
        c.execute('DELETE FROM assistant_reviews WHERE created<?',(time.time()-TTL,))
        c.execute('INSERT INTO assistant_reviews(token,created,data) VALUES(?,?,?)',(card['token'],int(time.time()),json.dumps(card,ensure_ascii=False)))
    return card


def reply(q,ids):
    mode=intent(q)
    if not mode:
        return None
    try:
        card=propose(ids,mode)
    except ValueError as exc:
        return dict(answer=str(exc),sources=[])
    answer=f"核对了 {len(card['stamps'])} 封邮件，发现 {len(card['issues'])} 处可能的差异。"
    if card['warnings']:
        answer+=f"另有 {len(card['warnings'])} 处附件情况需要核实。"
    if mode=='schedule':
        answer='请核对会议时间和地点，预览变更后再决定是否更新日历。'
    elif mode=='versions':
        answer=f"找到 {sum(map(len,card['versions'].values()))} 份可比对的附件。指定当前版本会保留原件。"
    return dict(answer=answer,sources=[],
                action=dict(type='quality_review',token=card['token'],requires_confirmation=True))


def read(token):
    with db.conn() as c:
        row=c.execute('SELECT * FROM assistant_reviews WHERE token=? AND created>?',(token,time.time()-TTL)).fetchone()
    if not row:
        raise ValueError(STALE)
    return dict(json.loads(row['data']),result=json.loads(row['result'] or '{}'))


def compose(payload):
    body=payload.get('body_text','')
    eid=payload.get('reply_to_email_id')
    original=payload.get('original_text') or ''
    people=[]
    if eid and payload.get('mode') in ('reply','reply_all'):
        try:
            row=source(eid)
            original=text_of(row)
            if payload.get('mode')=='reply_all':
                people=sorted(set(cases.addresses(row['to_addr'],row['cc_addr'],row['from_addr']))-
                              set(cases.addresses(payload.get('to_addr'),payload.get('cc_addr'))))
        except ValueError:
            original=''
    else:
        original=''
    files=[]
    names=payload.get('attachment_names') or []
    hashes=payload.get('attachment_digests') or []
    if names:
        with db.conn() as c:
            keys=json.dumps([family(n) for n in names])
            versions=c.execute('SELECT * FROM assistant_versions WHERE family IN (SELECT value FROM json_each(?))',(keys,)).fetchall()
        for r in versions:
            v=json.loads(r['data'])
            if any(family(n)==r['family'] and
                   (hashes[i]!=v['digest'] if i<len(hashes) and hashes[i] else n!=v['name'])
                   for i,n in enumerate(names)):
                files.append(v)
    body=body[:16000]
    return dict(missing=omissions(original,body),issues=conflicts([dict(ref=0,text=original),dict(ref=1,text=body)]),
                people=people,files=files,attachment=bool(MENTION.search(body) and not payload.get('attachment_count')))


def document(card,key):
    if type(key)!=int or not 0<=key<len(card['docs']):
        raise ValueError(INVALID)
    return card['docs'][key]


def plan(card,data):
    proposal=card['schedule']
    if not proposal:
        raise ValueError(INVALID)
    event=data.get('event')
    old=next((r for r in proposal['old'] if r['id']==event),None)
    if type(event)!=int or (event and not old) or (not event and proposal['cancel']):
        raise ValueError(INVALID)
    if proposal['cancel']:
        return dict(event=event,cancel=True,old=old,conflicts=[])
    title,location=data.get('title'),data.get('location')
    if not all(isinstance(x,str) and len(x)<=180 for x in (title,location)) or not title.strip():
        raise ValueError(INVALID)
    try:
        start,end=(datetime.fromisoformat(data[k]) for k in ('start','end'))
        if start.tzinfo or end.tzinfo or end<=start or end-start>timedelta(days=7) or not 1971<=start.year<=9997:
            raise ValueError
    except (TypeError,ValueError,KeyError):
        raise ValueError(INVALID) from None
    collisions=[]
    for item in mail_calendar.timeline(days=9,include_past_days=1,today=start.date())['items']:
        if item['kind'] not in ('ics','custom') or item.get('custom_id')==event:
            continue
        if item['kind']=='ics' and item.get('email_id')==card['target'] and item.get('ics_uid')==proposal['uid']:
            continue
        interval=mail_calendar._item_interval(item)
        if (interval and interval[0]<end and interval[1]>start) or (item.get('all_day') and start.date().isoformat()<=item['date']<=end.date().isoformat()):
            collisions.append(item['title']+' · '+item['start_at'])
    return dict(title=title.strip(),location=location,start=start.isoformat(timespec='seconds'),end=end.isoformat(timespec='seconds'),
                event=event,old=old,cancel=False,conflicts=collisions,remind=data.get('remind') is True,
                prepare=data.get('prepare') is True,respond=data.get('respond') is True)


def update_meeting(c,card,p):
    eid=card['target']
    old=p['old']
    event=p['event']
    notes={}
    if old:
        saved=c.execute('SELECT * FROM calendar_events WHERE id=?',(event,)).fetchone()
        link=c.execute('SELECT data FROM assistant_meetings WHERE event_id=?',(event,)).fetchone()
        if not saved or dict(saved,link=json.loads(link[0]) if link else {})!=old:
            raise ValueError(STALE)
        notes=old['link'].get('notes',{})
    if p['cancel']:
        c.execute('DELETE FROM calendar_events WHERE id=?',(event,))
        c.execute('DELETE FROM assistant_meetings WHERE event_id=?',(event,))
    else:
        args=(p['title'],p['start'],p['end'],p['location'],eid)
        if c.execute('SELECT 1 FROM calendar_events WHERE title=? AND start_at=? AND id!=?',(p['title'],p['start'],event)).fetchone():
            raise ValueError(STALE)
        if old:
            c.execute('UPDATE calendar_events SET title=?,start_at=?,end_at=?,location=?,source_email_id=?,all_day=0 WHERE id=?',(*args,event))
        else:
            event=c.execute('INSERT INTO calendar_events(title,start_at,end_at,location,source_email_id,created_at) VALUES(?,?,?,?,?,?)',
                            (*args,datetime.now().isoformat())).lastrowid
    for k,delta,label in [('remind',timedelta(minutes=30),'会议提醒'),('prepare',timedelta(days=1),'准备会前材料')]:
        prior=notes.get(k)
        if prior:
            todo=c.execute('SELECT id,title,remind_at,status FROM todos WHERE id=?',(prior['id'],)).fetchone()
            if todo and todo['status']=='done':
                notes.pop(k)
                continue
            if not todo or dict(todo)!=prior:
                raise ValueError(STALE)
        if not p.get(k):
            if prior:
                c.execute('DELETE FROM todos WHERE id=?',(prior['id'],))
                notes.pop(k)
            continue
        at=(datetime.fromisoformat(p['start'])-delta).isoformat(timespec='seconds')
        title=label+' · '+p['title']
        if prior:
            tid=prior['id']
            c.execute('UPDATE todos SET title=?,email_id=?,deadline=?,remind_at=? WHERE id=?',(title,eid,at[:10],at,tid))
        else:
            ids=db.add_todos(eid,[dict(title=title,deadline=at[:10])],user_edited=True,connection=c)
            if not ids:
                raise ValueError(STALE)
            tid=ids[0]
            c.execute('UPDATE todos SET remind_at=? WHERE id=?',(at,tid))
        notes[k]=dict(id=tid,title=title,remind_at=at,status='open')
    if not p['cancel']:
        meta=dict(uid=card['schedule']['uid'],instance=card['schedule']['instance'],notes=notes)
        c.execute('INSERT OR REPLACE INTO assistant_meetings VALUES(?,?)',(event,json.dumps(meta)))
    return event


def draft(c,card,body):
    if not card['to'] or not isinstance(body,str) or not 1<=len(body.strip())<=5000:
        raise ValueError(INVALID)
    row=c.execute('SELECT message_id,references_header FROM emails WHERE id=?',(card['target'],)).fetchone()
    return db.save_draft(dict(to_addr=card['to'],subject='Re: '+(card['title'] or ''),mode='reply',
        body_html='<p>'+html.escape(body).replace('\n','<br>')+'</p>',reply_to_email_id=card['target'],
        in_reply_to=row['message_id'],references=' '.join(x for x in row if x)),connection=c)


def act(token,data):
    card=read(token)
    action=data.get('action')
    if action=='diff':
        left,right=(document(card,data.get(k)) for k in ('left','right'))
        return dict(changes=compare(left['text'],right['text']))
    if action=='preview':
        return plan(card,data)
    if action not in ('schedule','version','draft','dismiss') or data.get('confirmed') is not True:
        raise ValueError(INVALID)
    result=dict(action=action)
    if action=='schedule':
        p=plan(card,data)
        if p!=data.get('preview') or (p['conflicts'] and data.get('accept') is not True):
            raise ValueError(STALE)
        if card['schedule']!=meeting(source(card['target'])):
            raise ValueError(STALE)
    if action=='version':
        file=document(card,data.get('ref'))
        if file['index'] is None:
            raise ValueError(INVALID)
        source(file['email'])
        attachments.extract(file['email'],file['index'],file['digest'])
    if action=='draft':
        for d in card['docs']:
            if d['index'] is not None:
                source(d['email'])
                attachments.extract(d['email'],d['index'],d['digest'])
    with db.conn() as c:
        c.execute('BEGIN IMMEDIATE')
        if action!='dismiss':
            for i,old in card['stamps'].items():
                if stamp(source(int(i)))!=old:
                    raise ValueError(STALE)
        key=action
        if action=='version':
            key+=':'+file['family']
        record=c.execute('SELECT result FROM assistant_reviews WHERE token=? AND created>?',(token,time.time()-TTL)).fetchone()
        if not record:
            raise ValueError(STALE)
        state=json.loads(record[0] or '{}')
        if key in state or 'dismiss' in state:
            raise ValueError(STALE)
        if action=='version':
            name=file['family']
            prior=c.execute('SELECT data FROM assistant_versions WHERE family=?',(name,)).fetchone()
            if (json.loads(prior[0]) if prior else None)!=card['current'].get(name):
                raise ValueError(STALE)
            value={k:file[k] for k in ('email','index','digest','name','date')}
            c.execute('INSERT OR REPLACE INTO assistant_versions VALUES(?,?)',(name,json.dumps(value)))
            result['version']=value
        if action=='schedule':
            result['event']=update_meeting(c,card,p)
            if p.get('respond'):
                result['draft']=draft(c,card,data.get('body'))
        if action=='draft':
            result['draft']=draft(c,card,data.get('body'))
        state[key]=result
        c.execute('UPDATE assistant_reviews SET result=? WHERE token=?',(json.dumps(state),token))
        db.add_audit_log(card['target'],'assistant_review_'+action,actor='assistant_confirmed',meta=result,connection=c)
    return result
