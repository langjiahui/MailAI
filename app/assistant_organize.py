"""Reviewable, account-local batches. No mailbox changes during discovery."""
from contextlib import ExitStack
from datetime import datetime, timedelta
import json
import logging
import re
import time
import uuid

from . import assistant_plans as plans, config, db, mail_undo, triage_rules
from .security.policy import normalize_address

log = logging.getLogger(__name__)
LIMIT = 300
ELIGIBLE = """status='inbox' AND folder=? AND verdict='clean' AND remote_missing=0
 AND coalesce(feedback,'')!='fn' AND coalesce(recommended_status,'inbox')='inbox'
 AND coalesce(is_starred,0)=0 AND coalesce(is_favorite,0)=0 AND coalesce(is_local_archive,0)=0
 AND coalesce(followup_at,'')='' AND coalesce(snoozed_until,'')=''
 AND coalesce(pending_action,'')='' AND coalesce(cleanup_hold,'')=''
 AND coalesce(handle_state,'') NOT IN ('reply','later')
 AND NOT (coalesce(subject,'') LIKE '%验证码%' OR subject LIKE '%动态口令%' OR subject LIKE '%一次性密码%'
          OR subject LIKE '%verification code%' OR subject LIKE '%OTP%')"""
FIELDS = """id,subject,from_addr,from_name,date,uid,folder,status,is_read,is_starred,
            message_id,category,list_unsubscribe,is_automated"""
CATEGORIES = (
    ('会议提醒', r'会议|邀约|邀请函|日程|meeting|calendar'),
    ('营销推广', r'优惠|折扣|促销|特价|限时|推广|营销|sale\b|promotion'),
    ('行业资讯', r'行业|财经|快讯|资讯|新闻|周报|日报|简报|newsletter|digest'),
    ('系统通知', r'系统|通知|提醒|自动|告警|notification|alert|no.?reply'),
)


def intent(question):
    q = re.sub(r'\s+', '', question or '').rstrip('。！!')
    if q.endswith('收件箱'):
        q+='邮件'
    m = re.fullmatch(r'(?:小邮[，,]?)?(?:请)?(?:帮我)?(?:智能|批量|自动)?(?:整理|处理|归类|分类)(?:一下)?'
                     r'(最近一个月|近一个月|最近一周|近一周|最近\d{1,3}天|这些|选中的?|所选|历史|过去一个月|所有)?'
                     r'(?:的)?(历史同类|同类|历史订阅|订阅|历史|收件箱|通知)?邮件', q)
    if not m:
        return None
    period, kind = m.groups()
    if period=='最近0天':
        return None
    if not period and not kind and not any(w in q for w in ('整理','批量','归类','分类')):
        return None
    days = (7 if period in ('最近一周','近一周') else 30 if '月' in (period or '') else
            int(period[2:-1]) if period and period.endswith('天') else 0)
    return dict(days=days, selected=period in ('这些','选中','选中的','所选'),
                similar=kind in ('同类','历史同类'), subscriptions=kind in ('订阅','历史订阅'), notices=kind=='通知')


def classify(row):
    auto, reasons, _ = triage_rules._is_subscription_row(row)
    text = ' '.join(str(row.get(k) or '') for k in ('subject','category','from_name','from_addr'))
    for label, pattern in CATEGORIES:
        m = re.search(pattern,text,re.I)
        if m:
            return label, '匹配「'+m[0]+'」', auto
    if auto:
        return '订阅推送', reasons[0], True
    return '待判断', '未识别出明确分类', False


def _rules(c):
    return [dict(r) for r in c.execute('SELECT * FROM assistant_folder_rules WHERE enabled=1 ORDER BY length(keyword) DESC,id DESC')]


def _matches(rule, row):
    return (normalize_address(row['from_addr']) == rule['sender'] and
            rule['keyword'].lower() in (row['subject'] or '').lower())


def build(scope, ids=None, rule_id=None, before=0):
    where, args = ELIGIBLE, [config.INBOX_FOLDER]
    if before:
        where += ' AND id<?'
        args.append(before)
    if scope.get('days'):
        where += " AND coalesce(nullif(date,''),created_at)>=?"
        args.append((datetime.now()-timedelta(days=scope['days'])).isoformat())
    if scope.get('sender'):
        where += " AND plan_sender(from_addr)=? AND is_read=0 AND (is_automated=1 OR list_unsubscribe<>'' OR subject LIKE '%通知%' OR subject LIKE '%订阅%')"
        args.append(scope['sender'])
    if scope.get('selected'):
        if not ids:
            return None
        where += ' AND id IN (SELECT value FROM json_each(?))'
        args.append(json.dumps(ids))
    if scope.get('similar'):
        source = db.get_email(ids[0]) if ids and len(ids)==1 else None
        address = normalize_address(source['from_addr']) if source else ''
        if not address:
            return None
        where += ' AND id<>? AND plan_sender(from_addr)=?'
        args.extend([source['id'],address])
    groups = {}
    count = 0
    more = False
    with db.conn() as c:
        c.create_function('plan_sender',1,normalize_address)
        triage_rules._ensure_schema(c)
        rules = _rules(c)
        if rule_id:
            rules = [r for r in rules if r['id']==rule_id]
            if not rules:
                raise ValueError(plans.STALE)
        for raw in c.execute(f'SELECT {FIELDS} FROM emails WHERE {where} ORDER BY id DESC',args):
            row = dict(raw)
            rule = next((r for r in rules if _matches(r,row)),None)
            if rule_id and not rule:
                continue
            label, reason, auto = classify(row)
            if scope.get('subscriptions') and not auto:
                continue
            if scope.get('notices') and label!='系统通知':
                continue
            if count==LIMIT:
                more=True
                break
            target = rule['target'] if rule else ''
            if rule:
                label,reason='规则匹配',rule['sender']+' · '+rule['keyword']
            key = (label,target)
            if key not in groups:
                groups[key]=dict(key=str(len(groups)),label=label,target=target,
                                 op='move' if target else 'read' if label=='系统通知' else 'keep',items=[])
            groups[key]['items'].append(dict(id=row['id'],subject=row['subject'] or '',sender=row['from_addr'],
                date=row['date'],uid=row['uid'],message_id=row['message_id'],read=bool(row['is_read']),reason=reason))
            count+=1
            last=row['id']
    if not count:
        return None
    return dict(batch=True,token=uuid.uuid4().hex,created=int(time.time()),state='pending',
                groups=list(groups.values()),count=count,more=more,cursor=last,scope=scope,
                ids=ids if scope.get('similar') or scope.get('selected') else None,rule_id=rule_id,steps=[])


def store(plan):
    if not plan:
        return None
    with db.conn() as c:
        c.execute('INSERT INTO assistant_mail_plans(token,state,data,updated) VALUES(?,?,?,?)',
                  (plan['token'],'pending',json.dumps(plan,ensure_ascii=False),time.time()))
    return plan


def _select(plan, selected):
    if not isinstance(selected,list) or not selected:
        raise ValueError(plans.STALE)
    groups = {g['key']:g for g in plan['groups']}
    seen=set()
    for choice in selected:
        if not isinstance(choice,dict) or not isinstance(choice.get('key'),str):
            raise ValueError(plans.STALE)
        group=groups.get(choice['key'])
        ids=choice.get('ids')
        op=choice.get('op')
        if (not group or group['key'] in seen or not isinstance(ids,list) or not ids
                or any(type(i) is not int for i in ids) or len(set(ids))!=len(ids)
                or not set(ids)<={r['id'] for r in group['items']} or op not in ('move','read','star')):
            raise ValueError(plans.STALE)
        seen.add(group['key'])
        target=choice.get('target','') if op=='move' else ''
        if op=='move' and not plans.valid_folder(target):
            raise ValueError('目标文件夹无效')
        group.update(op=op,target=target)
        for item in group['items']:
            if item['id'] in ids:
                if op=='read' and item['read']:
                    raise ValueError(plans.STALE)
                item['state']='pending'
    plan['groups']=[g for g in groups.values() if g['key'] in seen]
    for group in plan['groups']:
        group['items']=[r for r in group['items'] if r.get('state')]


def matches(row, item):
    return bool(row and row['uid']==item['uid'] and row['message_id']==item['message_id']
                and row['from_addr']==item['sender'] and (row['subject'] or '')==item['subject']
                and bool(row['is_read'])==item['read'])


def _apply(group, stack, clients, checkpoint):
    pending=[item for item in group['items'] if item.get('state') not in ('done','undone')]
    if not pending:
        return
    op, target=group['op'],group['target']
    before, after=[],[]
    if op!='read':
        if not clients:
            clients.append(stack.enter_context(plans.ops.MailClient()))
        mail=clients[0]
        if op=='move':
            role=plans._folder(mail,target)
    for item in pending:
        try:
            with db.conn() as c:
                row=c.execute(f'SELECT {FIELDS} FROM emails WHERE {ELIGIBLE} AND id=?',
                              (config.INBOX_FOLDER,item['id'])).fetchone()
            if not matches(row,item):
                raise ValueError(plans.STALE)
            eid=row['id']
            old={k:row[k] for k in ('id','folder','uid','status','is_starred','is_read')}
            if op=='read':
                b,a=db.queue_seen_sync([eid],True)
                if not b:
                    raise ValueError(plans.STALE)
                before.extend(b)
                after.extend(a)
            elif op=='move':
                uid=mail.move(row['uid'],row['folder'],target)
                with db.conn() as c:
                    c.execute('UPDATE emails SET folder=?,uid=?,status=? WHERE id=?',(target,uid,role,eid))
                before.append(old)
                after.append(dict(old,folder=target,uid=uid,status=role))
            else:
                mail.set_flagged(row['uid'],row['folder'],True)
                db.set_mail_state(eid,is_starred=True)
                before.append(old)
                after.append(dict(old,is_starred=1))
            item.update(state='done',error='')
            db.add_audit_log(eid,'move_folder' if op=='move' else 'batch_'+op,actor=plans.ops.ACTOR,
                             reason=('移动到 '+target) if target else group['label'])
        except Exception as exc:
            if item.get('state') not in ('done','undone'):
                item.update(state='failed',error=str(exc) if isinstance(exc,ValueError) else '邮件当前无法更新')
            log.warning('Batch item failed: %s',item['id'],exc_info=True)
        checkpoint()
    if before:
        group.setdefault('undos',[]).append(dict(token=mail_undo.record(op,before,after),count=len(before),ids=[r['id'] for r in before],
                                                expires=time.time()+120))


def execute(token, data):
    with db.conn() as c:
        c.execute('BEGIN IMMEDIATE')
        plan=plans._load(c,token)
        if not plan.get('batch') or plan['state'] not in ('pending','failed'):
            raise ValueError(plans.STALE)
        if data.get('cancel') is True:
            plan['state']='cancelled'
            plans._save(c,plan)
            return plan
        if time.time()-plan['created']>86400:
            raise ValueError(plans.STALE)
        if plan['state']=='pending':
            _select(plan,data.get('selected'))
        plan.update(state='running',started=time.time())
        plans._save(c,plan)
    # Bound progress writes for fast local batches. A slow remote group can
    # expose real item counts before its undo record is available.
    last_checkpoint = time.monotonic()
    def checkpoint():
        nonlocal last_checkpoint
        if time.monotonic() - last_checkpoint < 0.6:
            return
        last_checkpoint = time.monotonic()
        try:
            with db.conn() as c:
                plans._save(c, plan)
        except Exception:
            log.warning('Batch progress unavailable', exc_info=True)

    with ExitStack() as stack:
        clients=[]
        for group in plan['groups']:
            try:
                _apply(group,stack,clients,checkpoint)
            except Exception as exc:
                for item in group['items']:
                    if item.get('state') not in ('done','undone'):
                        item.update(state='failed',error=str(exc) if isinstance(exc,ValueError) else '邮件当前无法更新')
            with db.conn() as c:
                plans._save(c,plan)
    plan['state']='done' if all(i['state'] in ('done','undone') for g in plan['groups'] for i in g['items']) else 'failed'
    with db.conn() as c:
        plans._save(c,plan)
    return plan


def undo(token, key):
    with db.conn() as c:
        plan=plans._load(c,token)
    if not plan.get('batch') or plan['state'] not in ('done','failed','cancelled'):
        raise ValueError(plans.STALE)
    entry=next((u for g in plan['groups'] for u in g.get('undos',[]) if u['token']==key),None)
    if not entry or entry.get('used'):
        raise ValueError(plans.STALE)
    result=mail_undo.restore(key,actor=plans.ops.ACTOR)
    with db.conn() as c:
        c.execute('BEGIN IMMEDIATE')
        plan=plans._load(c,token)
        for group in plan['groups']:
            for u in group.get('undos',[]):
                if u['token']==key:
                    failed_ids=[r['id'] for r in result['failed']]
                    u.update(used=True,failed=len(failed_ids),restored=[i for i in u.get('ids',[]) if i not in failed_ids])
                    for item in group['items']:
                        if item['id'] in u['restored']:
                            item['state']='undone'
                    if result.get('retry_token'):
                        group['undos'].append(dict(token=result['retry_token'],count=u['failed'],ids=failed_ids,expires=time.time()+120))
                    break
        plans._save(c,plan)
    return plan


def suggestion():
    settings=db.get_runtime_settings()
    if settings.get('organize_muted')=='1':
        return {'muted':True}
    if float(settings.get('organize_after') or 0)>time.time():
        return {}
    with db.conn() as c:
        rules=_rules(c)
        moves=c.execute("""SELECT lower(e.from_addr) sender,e.folder,count(DISTINCT e.id) n,max(e.id) id
            FROM audit_logs a JOIN emails e ON e.id=a.email_id
            WHERE a.action='move_folder' AND a.actor IN ('user','assistant_confirmed')
            AND a.created_at>=? AND e.status IN ('folder','archive') AND e.remote_missing=0
            AND e.verdict='clean' AND e.is_local_archive=0 AND a.reason='移动到 '||e.folder
            GROUP BY lower(e.from_addr),e.folder HAVING n>=3 ORDER BY n DESC LIMIT 10""",
            ((datetime.now()-timedelta(days=30)).isoformat(),))
        for m in moves:
            sender=normalize_address(m['sender'])
            if sender and plans.valid_folder(m['folder']) and not any(r['sender']==sender for r in rules):
                return dict(kind='rule',sender=sender,target=m['folder'],count=m['n'],id=m['id'])
        notices=c.execute(f"""SELECT lower(from_addr) sender,count(*) n,max(id) id FROM emails
            WHERE {ELIGIBLE} AND coalesce(nullif(date,''),created_at)>=? AND is_read=0
            AND (is_automated=1 OR list_unsubscribe<>'' OR subject LIKE '%通知%' OR subject LIKE '%订阅%')
            GROUP BY lower(from_addr) HAVING n>=5 ORDER BY n DESC LIMIT 1""",
            (config.INBOX_FOLDER,(datetime.now()-timedelta(days=30)).isoformat())).fetchone()
        if notices and normalize_address(notices['sender']):
            return dict(kind='history',sender=normalize_address(notices['sender']),count=notices['n'],id=notices['id'])
    return {}


def request(data):
    mode=data.get('mode')
    if mode in ('later','mute','resume'):
        if mode=='later':
            db.set_runtime_setting('organize_after',str(time.time()+7*86400))
        else:
            db.set_runtime_setting('organize_muted','1' if mode=='mute' else '0')
            if mode=='resume':
                db.set_runtime_setting('organize_after','0')
        return {'ok':True}
    if mode=='suggest':
        hint=suggestion()
        if not hint.get('id') or hint!=data.get('hint'):
            raise ValueError(plans.STALE)
        if hint['kind']=='rule':
            proposal=plans.combo([('rule',hint['target'])],[hint['id']])
            if not proposal:
                raise ValueError(plans.STALE)
            result=plans.attach(proposal)['plan']
        else:
            result=store(build({'sender':hint['sender'],'days':30,'notices_only':True}))
        db.set_runtime_setting('organize_after',str(time.time()+86400))
        return result
    if mode=='rule' and type(data.get('id')) is int and data['id']>0:
        return store(build({},rule_id=data['id']))
    if mode=='next' and isinstance(data.get('token'),str):
        with db.conn() as c:
            prev=plans._load(c,data['token'])
        if prev.get('batch') and prev.get('more'):
            return store(build(prev['scope'],prev['ids'],prev['rule_id'],prev['cursor']))
    if mode=='all':
        return store(build({}))
    raise ValueError(plans.STALE)
