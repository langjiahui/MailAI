"""Confirmed work cards, local reply evidence and attachment exports."""
from datetime import datetime, timedelta
from pathlib import Path
import hashlib
import html
import io
import json
import logging
import re
import time
import uuid
import zipfile

from . import config, db, parser, work_memory
from .security.policy import normalize_address

log = logging.getLogger(__name__)
STALE = '邮件已变化或不可用，请重新选择邮件并确认'
KINDS = {'watch','chase','complete','pause','resume','delay','files','habit','forget'}
LIMIT = 50 * 1024**2
TYPES = {'表格':'csv xlsx xls ods', '文档':'pdf doc docx txt md rtf odt', '演示':'pptx ppt odp',
         '图片':'png jpg jpeg webp gif bmp tif tiff'}
EXT = {ext:group for group,extensions in TYPES.items() for ext in extensions.split()}


def intent(question):
    q = re.sub(r'\s+', '', str(question or '')).strip('。！!')
    if not q or len(q)>240 or re.search(r'不要|不用|先别|暂不|别再|[?？]|是否|如何|怎么|要不要|能不能|吗$|如果我',q):
        return None
    if re.fullmatch(r'(?:请)?(?:帮我)?(?:把|将)?(?:这些|这封邮件的|所选邮件的)?附件按类型(?:整理|分类|打包)(?:一下)?',q):
        return 'files'
    if re.fullmatch(r'(?:小邮[，,]?)?(?:请)?(?:帮我)?(?:把|将)?(?:这些|这封邮件的|所选邮件的|当前邮件的|所有)?(?:附件|报价单|发票|合同附件)(?:整理|归类|打包|分类|下载)(?:一下|起来)?',q) or re.fullmatch(
            r'(?:请)?(?:帮我)?(?:整理|归类|分类|打包|下载)(?:一下)?(?:这些|这封邮件的|所选邮件的|当前邮件的|邮件|所有)?(?:附件|报价单|发票|合同附件)',q):
        return 'files'
    if re.fullmatch(r'(?:请)?(?:帮我)?(?:查看|检查|看看|查询)?(?:这件事的?|这封邮件的?|当前)?(?:跟进进度|跟进情况|事项进度|跟进事项|跟进列表)',q):
        return 'status'
    if re.fullmatch(r'(?:请)?(?:帮我)?(?:给对方)?(?:起草|写|准备|生成)?(?:一封|个)?(?:催办|催一下|催促|催一催|催进度|催回复)(?:一下|对方|邮件|草稿|函|邮件草稿)?',q):
        return 'chase'
    if re.fullmatch(r'(?:请)?(?:忘记|清除|删除)(?:我的)?跟进(?:习惯|偏好)',q):
        return 'forget'
    if re.search(r'(?:记住|以后|今后|默认)',q) and re.search('跟进|催办',q) and re.search(r'\d+天|[一二三四五六七]天|简短|简洁|委婉|正式',q):
        return 'habit'
    if re.fullmatch(r'(?:请)?(?:帮我)?(?:把)?(?:这件事|这个事项|这封邮件)?(?:标记为完成|结束跟进|完成跟进|停止跟进|暂停跟进|继续跟进|恢复跟进)',q):
        return 'pause' if '暂停' in q else 'resume' if re.search('继续|恢复',q) else 'complete'
    if re.search(r'帮我盯(?:一下|着|住)|帮我跟进(?:一下)?(?:这封|这个|这件|此事|$|[，,])|持续跟进(?:这封|这件|此事|这个合同|$)|跟进这封邮件|跟踪这件事',q):
        return 'watch'
    return None


def _days(q, fallback):
    m=re.search(r'(\d{1,3}|[一二三四五六七])天',q)
    if not m:
        return fallback
    n=m[1]
    return max(1,min(365,int(n) if n.isdigit() else '一二三四五六七'.index(n)+1))


def deadline(q, days):
    from .assistant_actions import _parse_deadline
    now=datetime.now()
    date=_parse_deadline(q)
    iso=re.search(r'(?<!\d)(20\d\d-\d\d-\d\d)',q)
    if iso:
        date=iso[1]
    day=datetime.fromisoformat(date).date() if date else now.date()+timedelta(days=_days(q,days))
    hour,minute=17,0
    match=re.search(r'(上午|下午|晚上)?\s*(\d{1,2}|[一二三四五六七八九十])(?:点|:|：)(\d{1,2}|半)?',q)
    if match:
        hour=int(match[2]) if match[2].isdigit() else '一二三四五六七八九十'.index(match[2])+1
        if match[1] in ('下午','晚上') and hour<12:
            hour+=12
        minute=30 if match[3]=='半' else int(match[3] or 0)
    result=now.replace(year=day.year,month=day.month,day=day.day,hour=hour,minute=minute,second=0,microsecond=0)
    if result-now>timedelta(days=7) and day==now.date()+timedelta(days=7) and re.search(r'(?<!下)(?:周|星期)[一二三四五六日天]',q):
        result-=timedelta(days=7)
    if result<=now and re.search('周|星期',q):
        result+=timedelta(days=7)
    return result.isoformat(timespec='minutes')


def identity(row):
    return [row.get(k) for k in ('id','message_id','from_addr','subject','thread_id')]


def source(eid):
    row=db.get_email(eid) if type(eid) is int and eid>0 else None
    if (not row or row.get('remote_missing') or row.get('pending_action') or row.get('cleanup_hold')
            or row['status'] in ('trash','spam','quarantine','draft') or row.get('verdict')=='phishing'):
        raise ValueError(STALE)
    return row


def prefs():
    if not work_memory.enabled():
        return {}
    return json.loads(db.get_runtime_settings().get('assistant_follow_habit','{}'))


def _progress(row):
    text=re.split(r'(?m)^\s*(?:>|发件人[：:]|From:|On .+ wrote:|-{2,}.*(?:原始邮件|Original Message))',
                  row['body_text'] or row['snippet'] or '')[0].strip()
    state='reply'
    for signal,pattern in [('blocked',r'未确认|无法|不能|不接受|不同意|未完成|尚未|推迟|延期|待确认|有问题|取消|拒绝|暂缓|延误'),
                           ('active',r'正在|处理中|预计|计划|待审批|稍后|审批中|待回复|还在|跟进中'),
                           ('resolved',r'已确认|确认无误|同意|已完成|已交付|已处理|已发送|已签署|确认交期|确认收到|已安排')]:
        if re.search(pattern,text[:1200]):
            state=signal
            break
    return dict(id=row['id'],date=row['date'],subject=row['subject'],signal=state,
                excerpt=re.sub(r'\s+',' ',text)[:180])


def tracking(eid):
    with db.conn() as c:
        row=c.execute('SELECT * FROM assistant_followups WHERE email_id=?',(eid,)).fetchone()
    return dict(row) if row else None


def events(track):
    with db.conn() as c:
        rows=c.execute("""SELECT e.data FROM assistant_follow_events e JOIN emails m ON m.id=e.reply_id
                       WHERE e.email_id=? AND m.remote_missing=0 AND m.verdict='clean'
                       AND m.status NOT IN ('trash','spam','quarantine') AND coalesce(m.pending_action,'')=''
                       ORDER BY m.date DESC,e.reply_id DESC LIMIT 12""",
                       (track['email_id'],)).fetchall()
    return [json.loads(r[0]) for r in rows]


def scan(track):
    eid=track['email_id']
    base=source(eid)
    if identity(base)!=json.loads(track['identity']):
        raise ValueError(STALE)
    if track['state']!='active':
        return
    mid,thread=base.get('message_id') or '',base.get('thread_id') or ''
    if not mid and not thread:
        return
    with db.conn() as c:
        rows=c.execute("""SELECT id,subject,date,from_addr,body_text,snippet,in_reply_to,references_header,thread_id
            FROM emails WHERE id>? AND remote_missing=0 AND verdict='clean'
            AND status NOT IN ('sent','draft','trash','spam','quarantine') AND coalesce(pending_action,'')=''
            AND (thread_id=? OR in_reply_to=? OR instr(references_header,?)>0)
            ORDER BY id LIMIT 500""",(track['cursor'],thread or None,mid or None,mid or None)).fetchall()
        for r in rows:
            if normalize_address(r['from_addr'])!=track['sender']:
                continue
            if r['date'] and base.get('date') and r['date']<base['date']:
                continue
            refs=(r['in_reply_to'] or '')+' '+(r['references_header'] or '')
            if not ((mid and mid in refs.split()) or (thread and r['thread_id']==thread)):
                continue
            event=_progress(r)
            c.execute('INSERT OR IGNORE INTO assistant_follow_events VALUES(?,?,?)',
                      (eid,r['id'],json.dumps(event,ensure_ascii=False)))
        if rows:
            c.execute('UPDATE assistant_followups SET cursor=max(cursor,?) WHERE email_id=? AND revision=?',
                      (rows[-1]['id'],eid,track['revision']))


def describe(track):
    try:
        scan(track)
    except ValueError:
        return dict(track,unavailable=True,events=[],due=False)
    history=events(track)
    return dict(track,events=history,due=track['state']=='active' and track['deadline']<=datetime.now().isoformat(),
                signal=history[0]['signal'] if history else 'waiting')


def listing():
    with db.conn() as c:
        rows=c.execute("SELECT * FROM assistant_followups ORDER BY state='active' DESC,deadline LIMIT 100").fetchall()
    return dict(tracks=[describe(dict(row)) for row in rows],habit=prefs(),learning=work_memory.enabled())


def alerts():
    with db.conn() as c:
        rows=c.execute("""SELECT * FROM assistant_followups WHERE state='active' AND
            (deadline<=? OR EXISTS(SELECT 1 FROM assistant_follow_events WHERE email_id=assistant_followups.email_id))
            ORDER BY deadline""",(datetime.now().isoformat(),)).fetchall()
    result=[]
    for row in rows:
        view=describe(dict(row))
        if view.get('unavailable'):
            continue
        latest=view['events'][0]['id'] if view['events'] else 0
        due=view['due'] and view['signal']!='resolved'
        if due or latest:
            result.append(dict(id=row['email_id'],subject=row['subject'][:100],due=due,
                               version=f"{row['revision']}-{latest}-{int(due)}"))
    return result


def dispatch(account_id, send):
    with db.conn() as c:
        rows=c.execute("SELECT * FROM assistant_followups WHERE state='active'").fetchall()
    for raw in rows:
        track=dict(raw)
        try:
            view=describe(track)
            if view.get('unavailable'):
                continue
            latest=view['events'][0]['id'] if view['events'] else 0
            if not latest and not view['due']:
                continue
            key=f"{latest}-{int(view['due'] and view['signal']!='resolved')}"
            if track['notified']==key:
                continue
            with db.conn() as c:
                if not c.execute("""UPDATE assistant_followups SET notified=? WHERE email_id=? AND state='active'
                    AND revision=? AND notified=?""",(key,track['email_id'],track['revision'],track['notified'])).rowcount:
                    continue
            title='小邮 · 跟进有新回复' if latest and not key.endswith('-1') else '小邮 · 跟进到期，请核对进展'
            accepted=False
            try:
                accepted=send(title,track['subject'][:140],{'accountId':account_id,'emailId':track['email_id']})
            finally:
                if not accepted:
                    with db.conn() as c:
                        c.execute("UPDATE assistant_followups SET notified='' WHERE email_id=? AND notified=?",(track['email_id'],key))
        except Exception:
            log.exception('Follow-up check failed: %s',track['email_id'])


def filename(value):
    return re.sub(r'[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]','_',value).strip(' .')[:72] or '附件'


def files(ids,q):
    from .assistant_attachments import catalog
    items=[]
    for eid in dict.fromkeys(ids):
        row=source(eid)
        if row['verdict']!='clean':
            continue
        path=Path(row.get('raw_path') or '')
        if not path.is_file() or path.stat().st_size>LIMIT:
            continue
        for item in catalog(eid)['items']:
            name=item['name']
            ext=name.split('.')[-1].lower()
            if ext not in EXT or '.' not in name:
                continue
            if '报价' in q and '报价' not in name+(row.get('subject') or ''):
                continue
            if '发票' in q and '发票' not in name+(row.get('subject') or ''):
                continue
            if '合同' in q and '合同' not in name+(row.get('subject') or ''):
                continue
            att=parser.extract_attachment(str(path),item['index'])
            if not att or att['name']!=name or att['size']>LIMIT:
                continue
            stem=filename(name.rsplit('.',1)[0])
            items.append(dict(email_id=eid,index=item['index'],group=EXT[ext],name=name,ext=ext,
                              size=att['size'],subject=row['subject'],stem=filename((row.get('date') or '')[:10]+'_'+stem),
                              digest=hashlib.sha256(att['payload']).hexdigest()))
            if len(items)>=50:
                return items
    return items


def archive(card,selection):
    if not isinstance(selection,list) or not 1<=len(selection)<=len(card['files']):
        raise ValueError(STALE)
    used=set()
    names=set()
    total=0
    output=io.BytesIO()
    with zipfile.ZipFile(output,'w',compression=zipfile.ZIP_DEFLATED) as z:
        for entry in selection:
            idx=entry.get('idx') if isinstance(entry,dict) else None
            if type(idx) is not int or idx in used or not 0<=idx<len(card['files']):
                raise ValueError(STALE)
            used.add(idx)
            item=card['files'][idx]
            row=source(item['email_id'])
            path=Path(row.get('raw_path') or '')
            if row['verdict']!='clean' or not path.is_file() or path.stat().st_size>LIMIT:
                raise ValueError(STALE)
            att=parser.extract_attachment(str(path),item['index'])
            if not att or hashlib.sha256(att['payload']).hexdigest()!=item['digest']:
                raise ValueError(STALE)
            total+=att['size']
            if total>LIMIT:
                raise ValueError('附件总大小超过 50 MB，请分批整理')
            stem=entry.get('stem')
            if not isinstance(stem,str) or filename(stem)!=stem or not stem:
                raise ValueError('请核对附件名称，不能包含路径或特殊字符')
            name=f"{item['group']}/{stem}.{item['ext']}"
            n=1
            while name.casefold() in names:
                n+=1
                name=f"{item['group']}/{stem}_{n}.{item['ext']}"
            names.add(name.casefold())
            z.writestr(name,att['payload'])
    return output.getvalue()


def propose(kind, ids, q='', suggested=False):
    if kind not in KINDS:
        raise ValueError(STALE)
    habit=prefs()
    days=habit.get('days',3)
    tone=habit.get('tone','委婉')
    card=dict(kind=kind,token=uuid.uuid4().hex,days=days,tone=tone,created=int(time.time()))
    if kind in ('habit','forget'):
        if not work_memory.enabled():
            raise ValueError('长期记忆已关闭，请先在设置中开启')
        card.update(previous=habit,days=_days(q,days),tone=next((v for v in ('正式','简短','委婉') if v in q),
                    '简短' if '简洁' in q else tone))
        if suggested:
            learned=pattern()
            if not learned:
                raise ValueError(STALE)
            card.update(learned)
    elif kind=='files':
        if not ids or len(ids)>30:
            raise ValueError('请先选中 1 至 30 封含附件的邮件')
        card['files']=files(ids,q)
        if not card['files']:
            raise ValueError('没有符合条件的本地附件，请核对邮件范围和原件')
    else:
        if len(ids)!=1:
            raise ValueError('请先选择一封邮件')
        eid=ids[0]
        row=source(eid)
        sender=normalize_address(row['from_addr'])
        if not sender or sender==normalize_address(config.IMAP_USER) or row['status']=='sent':
            raise ValueError('请选择要跟进的对方来信')
        track=tracking(eid)
        if kind=='watch' and track and track['state']!='complete':
            kind='delay' if track['state']=='active' else 'resume'
        if kind in ('pause','resume','delay','complete') and (not track or track['state']=='complete'):
            raise ValueError(STALE)
        if kind=='resume' and track['state']!='paused' or kind=='pause' and track['state']!='active':
            raise ValueError(STALE)
        card.update(kind=kind,email_id=eid,identity=identity(row),sender=sender,subject=row['subject'] or '无主题',
                    revision=track['revision'] if track else 0)
        if kind in ('watch','delay','resume'):
            try:
                date=deadline(q,days)
            except ValueError:
                raise ValueError('请检查跟进时间') from None
            card.update(reminderOnly=not (row.get('message_id') or row.get('thread_id')),deadline=date,goal=track['goal'] if track and kind!='watch' else row['subject'] or '等待对方确认')
        if kind=='chase':
            if row['verdict']!='clean':
                raise ValueError('请先核对邮件风险，再准备催办草稿')
            view=describe(track) if track else None
            latest=view['events'][0] if view and view['events'] else None
            goal=track['goal'] if track else card['subject']
            if view and view.get('unavailable'):
                raise ValueError(STALE)
            ask={'blocked':'请问目前遇到的困难是否有进展？如需我方配合，请告知具体事项及新的预计时间。',
                 'active':'请问目前进度是否符合预期？烦请告知下一步安排和预计完成时间。',
                 'resolved':'感谢您的回复。烦请确认是否还有待办事项，或可按上述结果结束跟进。'}.get(
                     view.get('signal') if view else '', '烦请确认是否已收到，并告知当前进展和预计回复时间。')
            text=f"您好，\n\n想跟进一下「{goal}」。{ask}\n\n谢谢！"
            if tone=='简短':
                text=f'您好，关于「{goal}」，{ask}谢谢！'
            elif tone=='正式':
                text=f'您好！\n\n就「{goal}」一事，来函跟进。{ask}\n\n感谢您的支持与配合。'
            card.update(text=text,latest=latest)
    with db.conn() as c:
        c.execute('DELETE FROM assistant_work_cards WHERE created<?',(time.time()-86400,))
        c.execute('INSERT INTO assistant_work_cards VALUES(?,?,?,0)',(card['token'],card['created'],json.dumps(card)))
    return card


def pattern():
    if not work_memory.enabled() or prefs():
        return None
    with db.conn() as c:
        rows=c.execute("SELECT interval_days,count(*) n FROM assistant_followups WHERE interval_days BETWEEN 1 AND 365 GROUP BY interval_days HAVING n>=3 ORDER BY n DESC LIMIT 1").fetchone()
    return dict(days=rows[0],count=rows[1]) if rows else None


def reply(q, ids):
    kind=intent(q)
    if not kind:
        return None
    if kind=='status':
        return dict(answer='以下进度来自本机已同步的邮件，完成事项需你确认。',sources=[],
                    action={'type':'follow_status'})
    try:
        card=propose(kind,ids or [],q)
    except ValueError as exc:
        return {'answer':str(exc),'sources':[]}
    answer={'files':f"找到 {len(card.get('files',[]))} 个可打包的附件。可以选择文件并修改导出名称。",
            'chase':'已拟好催办内容。确认后只保存草稿，发送前仍可修改。',
            'watch':'建议按以下时间提醒你。可以调整事项和时间。'}.get(card['kind'],'请核对这项建议，确认后生效。')
    return dict(answer=answer,sources=[],
                action={'type':'follow_work','requires_confirmation':True,'work':card})


def confirm(token,data):
    with db.conn() as c:
        c.execute('BEGIN IMMEDIATE')
        record=c.execute('SELECT * FROM assistant_work_cards WHERE token=? AND used=0 AND created>?',
                         (token,time.time()-86400)).fetchone()
        if not record:
            raise ValueError(STALE)
        card=json.loads(record['data'])
        c.execute('UPDATE assistant_work_cards SET used=1 WHERE token=?',(token,))
        if data.get('cancel') is True:
            return {'cancelled':True}
    try:
        return _apply(card,data)
    except ValueError:
        with db.conn() as c:
            c.execute('UPDATE assistant_work_cards SET used=0 WHERE token=?',(token,))
        raise


def _apply(card,data):
    kind=card['kind']
    if kind=='files':
        result=archive(card,data.get('selection'))
        db.add_audit_log(None,'assistant_attachment_zip',actor='assistant_confirmed',meta={'count':len(data['selection'])})
        return result
    if kind in ('habit','forget'):
        days,tone=data.get('days'),data.get('tone')
        if kind=='habit' and (type(days) is not int or not 1<=days<=365 or tone not in ('正式','简短','委婉')):
            raise ValueError(STALE)
        with db.conn() as c:
            c.execute('BEGIN IMMEDIATE')
            old=c.execute("SELECT value FROM runtime_settings WHERE key='assistant_follow_habit'").fetchone()
            enabled=c.execute('SELECT enabled FROM work_learning_state WHERE id=1').fetchone()[0]
            if not enabled or (json.loads(old[0]) if old else {})!=card['previous']:
                raise ValueError(STALE)
            if kind=='forget':
                c.execute("DELETE FROM runtime_settings WHERE key='assistant_follow_habit'")
                c.execute('UPDATE assistant_followups SET interval_days=0')
            else:
                c.execute("INSERT OR REPLACE INTO runtime_settings(key,value,updated_at) VALUES(?,?,?)",
                          ('assistant_follow_habit',json.dumps(dict(days=days,tone=tone)),datetime.now().isoformat()))
        db.add_audit_log(None,'assistant_follow_'+kind,actor='assistant_confirmed')
        return {'ok':True}
    eid=card['email_id']
    row=source(eid)
    if identity(row)!=card['identity']:
        raise ValueError(STALE)
    track=tracking(eid)
    if (track['revision'] if track else 0)!=card['revision']:
        raise ValueError(STALE)
    if kind=='chase':
        if row['verdict']!='clean':
            raise ValueError(STALE)
        if track:
            latest=describe(track)['events']
            if (latest[0] if latest else None)!=card['latest']:
                raise ValueError('有新的往来邮件，请先核对进展再准备草稿')
        body=data.get('text')
        if not isinstance(body,str) or not 1<=len(body.strip())<=4000:
            raise ValueError('请核对催办正文')
        subject=card['subject']
        draft=db.save_draft({'to_addr':card['sender'],'subject':subject if subject.lower().startswith('re:') else 'Re: '+subject,
            'body_html':'<p>'+html.escape(body.strip()).replace('\n','<br>')+'</p>','reply_to_email_id':eid,
            'mode':'reply','in_reply_to':row.get('message_id') or '',
            'references':' '.join(x for x in (row.get('references_header'),row.get('message_id')) if x)})
        db.add_audit_log(eid,'assistant_chase_draft',actor='assistant_confirmed',meta={'draft_id':draft})
        return {'ok':True,'draft':draft}
    with db.conn() as c:
        c.execute('BEGIN IMMEDIATE')
        old=c.execute('SELECT revision FROM assistant_followups WHERE email_id=?',(eid,)).fetchone()
        if (old[0] if old else 0)!=card['revision']:
            raise ValueError(STALE)
        if kind in ('watch','delay','resume'):
            goal=data.get('goal')
            try:
                due=datetime.fromisoformat(data['deadline'])
                if due.tzinfo or due<=datetime.now() or not isinstance(goal,str) or not 1<=len(goal.strip())<=180:
                    raise ValueError
            except (KeyError,TypeError,ValueError):
                raise ValueError('请填写跟进事项并选择未来的提醒时间') from None
            interval=(due.date()-datetime.now().date()).days
            if not c.execute('SELECT enabled FROM work_learning_state WHERE id=1').fetchone()[0]:
                interval=0
            if kind=='watch':
                c.execute('DELETE FROM assistant_follow_events WHERE email_id=?',(eid,))
            cursor=eid if kind=='watch' else track['cursor']
            c.execute("""INSERT OR REPLACE INTO assistant_followups
                (email_id,subject,sender,identity,goal,deadline,interval_days,state,revision,cursor,notified)
                VALUES(?,?,?,?,?,?,?,'active',?,?, '')""",
                (eid,card['subject'],card['sender'],json.dumps(card['identity']),goal.strip(),
                 due.isoformat(timespec='minutes'),interval,card['revision']+1,cursor))
        else:
            c.execute('UPDATE assistant_followups SET state=?,revision=revision+1 WHERE email_id=?',
                      ('paused' if kind=='pause' else 'complete',eid))
        db.add_audit_log(eid,'assistant_follow_'+kind,actor='assistant_confirmed',connection=c)
    return {'ok':True,'track':describe(tracking(eid))}
