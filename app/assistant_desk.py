"""Read-only work overview with explicit, account-bound handover and style decisions."""
from datetime import datetime
from email.utils import getaddresses
import html
import io
import json
import re
import time
import uuid
import zipfile

from . import assistant_cases as cases, assistant_follow as follow, db, work_memory

STALE = '协作资料已变化或过期，请刷新后重新提议'


def intent(q):
    text=re.sub(r'\s+', '',q or '')
    if len(text)>200 or re.search('不要|不用|别再|暂不|如何|怎么',text):
        return None
    if re.search('交接材料|交接包|工作交接|交接文档|交接清单|帮我交接',text):
        return 'handover'
    if re.search('协作画像|联系人画像|共同事项|协作记录|协作偏好',text):
        return 'profile'
    if re.search('工作驾驶舱|今日工作|今天的工作建议|主动工作建议|每日驾驶舱',text):
        return 'dashboard'


def reply(q,ids):
    mode=intent(q)
    if mode:
        match=re.search(r'[\w.+-]+@[\w.-]+\.[a-zA-Z]+',q)
        answer='选择要交接的事项，再核对摘要和附件。确认前不会下载文件或保存草稿。'
        if mode=='dashboard':
            data=overview()
            answer=f"今天有 {len(data['tasks'])} 项到期或逾期待办、{len(data['meetings'])} 场日程，另有 {len(data['replies'])} 封邮件可能需要回复。"
        elif mode=='profile':
            answer='可以查看近期往来和共同事项。写作偏好由你确认后保存。'
        return dict(answer=answer,sources=[],
                    action=dict(type='work_desk',mode=mode,address=match[0].casefold() if match else '',email=(ids or [None])[0]))


def preference(fields):
    recipients=getaddresses([fields[k] for k in ('to_addr','cc_addr','bcc_addr') if fields.get(k)])
    if len(recipients)!=1 or not work_memory.enabled():
        return ''
    with db.conn() as c:
        row=c.execute('SELECT style FROM collaboration_styles WHERE address=?',(recipients[0][1].casefold(),)).fetchone()
    return row[0] if row else ''


def overview():
    today=datetime.now().date().isoformat()
    with db.conn() as c:
        pool=cases.recent(c)
        tasks=[dict(r) for r in c.execute("""SELECT id,title,deadline,remind_at,email_id FROM todos WHERE status='open'
            AND (nullif(substr(deadline,1,10),'')<=? OR substr(remind_at,1,10)=?) ORDER BY deadline""",(today,today))]
        meetings=[dict(r) for r in c.execute("SELECT title,start_at,location FROM calendar_events WHERE substr(start_at,1,10)<=? AND substr(end_at,1,10)>=? ORDER BY start_at",(today,today))]
        styles=dict(c.execute('SELECT address,style FROM collaboration_styles')) if work_memory.enabled() else {}
        items=[cases.view(c,dict(json.loads(r['data']),id=r['id'],revision=r['revision']),pool)
               for r in c.execute('SELECT * FROM assistant_cases ORDER BY updated DESC')]
        names=dict(c.execute('SELECT lower(email),name FROM contacts'))
        follows=[dict(r) for r in c.execute("SELECT email_id,goal,sender,deadline FROM assistant_followups WHERE state='active' ORDER BY deadline")]
    profiles={}
    def person(addr):
        return profiles.setdefault(addr,dict(addr=addr,name=names.get(addr),style=styles.get(addr,''),sent=0,
            received=0,mail=[],cases=[],waiting=0,reply=0,formal=0,topics={}))
    for addr in styles:
        person(addr)
    latest=set()
    replies=[]
    for r in pool:
        sent=r['status']=='sent'
        contacts=cases.addresses(r['to_addr'],r['cc_addr']) if sent else cases.addresses(r['from_addr'])
        for addr in contacts[:60]:
            p=person(addr)
            p['sent' if sent else 'received']+=1
            for topic in re.findall('采购|合同|交期|项目|培训|会议|发票|报销|周报|月报|报价|交付|方案|审批|财务|技术',r['subject']):
                p['topics'][topic]=p['topics'].get(topic,0)+1
            if len(p['mail'])<8:
                p['mail'].append(dict(id=r['id'],subject=r['subject'],date=r['date']))
            if sent and re.match('您好|尊敬|敬请',r['body']):
                p['formal']+=1
            key=(addr,r['thread_id'] or cases.topic(r['subject']))
            if key in latest:
                continue
            latest.add(key)
            if not sent and re.search('请.{0,20}(回复|确认|反馈|提供|提交)|能否|是否|[？?]',r['body']):
                p['reply']+=1
                replies.append(dict(id=r['id'],subject=r['subject'],addr=addr,quote=r['body'][:100]))
    for item in items:
        for addr in item['people']:
            p=person(addr)
            p['cases'].append(item['id'])
            if not item['closed'] and addr not in item['done'] and item['kind']!='promise':
                p['waiting']+=1
    for f in follows:
        person(f['sender'])['waiting']+=1
    for p in profiles.values():
        p['topics']=sorted(p['topics'],key=p['topics'].get,reverse=True)[:5]
    return dict(today=today,tasks=tasks,meetings=meetings,items=items,replies=replies,follows=follows,
                profiles=sorted(profiles.values(),key=lambda p:p['received']+p['sent'],reverse=True),
                learning=work_memory.enabled())


def snapshot(c,cid):
    item=cases.case(c,cid)
    view=cases.view(c,item,cases.recent(c))
    if view['missing']:
        raise ValueError(STALE)
    todos=[dict(r) for r in c.execute("""SELECT id,title,deadline,status FROM todos WHERE status='open' AND
        (id=? OR email_id IN (SELECT value FROM json_each(?)))""",(item['todo'],json.dumps(item['ids'])))]
    versions={k:json.loads(v) for k,v in c.execute('SELECT family,data FROM assistant_versions')}
    return view,todos,versions


def proposal(data):
    kind=data.get('kind')
    card=dict(kind=kind,token=uuid.uuid4().hex)
    with db.conn() as c:
        if kind=='style':
            addr=data.get('address')
            if not isinstance(addr,str) or cases.addresses(addr)!=[addr] or not work_memory.enabled():
                raise ValueError(STALE)
            old=c.execute('SELECT style FROM collaboration_styles WHERE address=?',(addr,)).fetchone()
            card.update(address=addr,previous=old[0] if old else '')
        elif kind=='handover':
            v,todos,versions=snapshot(c,data.get('id'))
            files=follow.files([i for i in v['ids'] if i>0][:30],'')
            for f in files:
                from .assistant_review import family
                current=versions.get(family(f['name']))
                f['current']=current['digest']==f['digest'] if current else None
            lines=[v['title'],'截止时间 '+v['deadline'],'参与人 '+'、'.join(v['people']),'','进展与待核实事项']
            states={'submitted':'收到附件，待核实','missing':'待补附件','reply':'已回复，待核实','waiting':'暂未见回复'}
            lines+=['已结束' if v['closed'] else '跟进中']
            for m in v['members']:
                lines.append(m['addr']+' · '+('已核实' if m['done'] else states[m['state']]))
            if v['overdue']:
                lines.append('已到期，请优先核对。')
            if v['proof']:
                lines.append('可能已履约，请核对 '+v['proof']['subject'])
            if v['extra']:
                lines.append('存在尚未关联的邮件，请核对最新进展。')
            lines+=['','未完成待办']+[r['title']+' '+(r['deadline'] or '') for r in todos]
            lines+=['','往来摘要']+[r['date'][:10]+' '+r['subject']+'\n'+r['excerpt'] for r in v['linked']]
            lines+=['','办理记录']+[e['date']+' · '+{'create':'建立事项','team':'建立协同追踪','promise':'记录承诺','close':'完成','review':'核实提交','nudge':'准备催办','edit':'调整事项','reopen':'重新开启','link':'关联邮件','report':'准备汇报'}.get(e['kind'],'更新') for e in v['events']]
            lines+=['','建议下一步']+['核对 '+m['addr']+' 的提交情况' for m in v['members'] if not m['done']]
            lines+=['核对新邮件 '+r['subject'] for r in v['extra'][:5]]
            card.update(id=v['id'],revision=v['revision'],members=v['members'],extra=v['extra'],todos=todos,
                        title=v['title'],text='\n'.join(lines),files=files,versions=versions)
        else:
            raise ValueError(STALE)
        c.execute('DELETE FROM assistant_desk WHERE created<?',(time.time()-86400,))
        c.execute('INSERT INTO assistant_desk VALUES(?,?,?,NULL)',(card['token'],int(time.time()),json.dumps(card)))
    return {k:v for k,v in card.items() if k not in ('versions','members','extra','todos')}


def confirm(token,data):
    with db.conn() as c:
        c.execute('BEGIN IMMEDIATE')
        row=c.execute('SELECT data FROM assistant_desk WHERE token=? AND result IS NULL AND created>?',
                      (token,time.time()-86400)).fetchone()
        if not row or data.get('confirm') is not True:
            raise ValueError(STALE)
        card=json.loads(row[0])
        kind=card['kind']
        result=dict(ok=True)
        blob=None
        if kind=='style':
            addr=card['address']
            old=c.execute('SELECT style FROM collaboration_styles WHERE address=?',(addr,)).fetchone()
            style=data.get('style')
            if not work_memory.enabled() or (old[0] if old else '')!=card['previous'] or not isinstance(style,str) or len(style)>240:
                raise ValueError(STALE)
            if style.strip():
                c.execute('INSERT OR REPLACE INTO collaboration_styles VALUES(?,?)',(addr,style.strip()))
            else:
                c.execute('DELETE FROM collaboration_styles WHERE address=?',(addr,))
        else:
            v,todos,versions=snapshot(c,card['id'])
            if (any(v[k]!=card[k] for k in ('revision','members','extra')) or todos!=card['todos'] or versions!=card['versions']):
                raise ValueError(STALE)
            text=data.get('text')
            indices=data.get('files')
            if not isinstance(text,str) or not 1<=len(text.strip())<=60000 or not isinstance(indices,list):
                raise ValueError(STALE)
            if indices and data.get('export') is not True:
                raise ValueError(STALE)
            if data.get('export') is True:
                if any(type(i)!=int or not 0<=i<len(card['files']) for i in indices):
                    raise ValueError(STALE)
                selected=[dict(idx=i,stem=card['files'][i]['stem']) for i in indices]
                output=io.BytesIO(follow.archive(card,selected) if selected else b'')
                with zipfile.ZipFile(output,'a') as z:
                    z.writestr('工作交接.txt',text.encode('utf-8-sig'))
                blob=output.getvalue()
                result['count']=len(indices)
            if data.get('draft') is True:
                result['draft']=db.save_draft(dict(to_addr='',subject='工作交接 · '+v['title'],mode='new',
                    body_html='<p>'+html.escape(text).replace('\n','<br>')+'</p>'),connection=c)
            if not blob and not result.get('draft'):
                raise ValueError(STALE)
        c.execute('UPDATE assistant_desk SET result=? WHERE token=?',(json.dumps(result),token))
        db.add_audit_log(None,'assistant_desk_'+kind,actor='assistant_confirmed',meta=result,connection=c)
        return blob or result,result
