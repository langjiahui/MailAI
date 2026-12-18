"""Account-local proposals. Only the reviewed subset can run, once per step."""
import copy
import json
import logging
import re
import time
import uuid

from . import assistant_mail_actions as ops, config, db, mail_undo
from .security.policy import normalize_address

log = logging.getLogger(__name__)
STALE = '邮件已变化或不可用，请重新选择邮件并确认'
LABEL = {**{k: v[2] for k, v in ops.FLAGS.items()}, 'fp': '标记为正常', 'fn': '标记风险并隔离',
         'restore': '恢复到收件箱', 'analysis': '重新分析', 'undo': '撤销上次操作', 'move': '移动邮件',
         'rule': '自动整理今后的正常邮件'}


def parse(text):
    from .assistant_actions import feedback_intent
    parts = re.split(r'[，,；;。]|然后|并且|同时|并(?=把|将|移|收藏|标记|加星)', text.strip(' 。！!'))
    commands = []
    for part in filter(None, (p.strip() for p in parts)):
        future = re.match(r'^(?:请|帮我)?(?:今后|以后|后续|往后)(?:来自这个发件人的|这个发件人的|该发件人的|这种|这类|同类|类似|这样的|此类|相同发件人的)?(?:的)?(?:邮件|来信)?(?:都)?(?:自动)?', part)
        if future:
            rest = part[future.end():]
            if rest in ('这样处理', '这样整理', '放到这里', '移到这里', '这么做', '这样做', '这样'):
                commands.append(('rule', ''))
                continue
            cmd = ops.intent(rest)
            if not cmd or cmd[0] != 'move':
                return None
            commands.append(('rule', cmd[1]))
        else:
            kind = feedback_intent(part)
            cmd = (kind, '') if kind == 'fp' else ops.intent(part)
            if not cmd or cmd[0] not in ('fp', 'move', 'star', 'favorite', 'unread'):
                return None
            commands.append(cmd)
    keys = [k for k, _ in commands]
    if len(set(keys)) != len(keys) or (len(keys) < 2 and 'rule' not in keys):
        return None
    return commands


def snapshot(row):
    return {k: row.get(k) for k in ('id','uid','folder','status','from_addr','subject','message_id',
                                    'feedback','verdict','is_local_archive','remote_missing','cleanup_hold','pending_action')}


def rule_target(row):
    if row['status'] not in ('folder', 'archive'):
        return ''
    return row['folder']


def combo(commands, ids):
    from .assistant_actions import _feedback_proposal
    if len(ids) != 1:
        return None
    row = db.get_email(ids[0])
    if not row or row.get('remote_missing') or row.get('is_local_archive') or row.get('pending_action') or row.get('cleanup_hold'):
        return None
    steps = []
    for op, target in sorted(commands, key=lambda item: ['fp','unread','star','favorite','move','rule'].index(item[0])):
        if op == 'rule':
            target = target or dict(commands).get('move') or rule_target(row)
            if not valid_folder(target) or not normalize_address(row.get('from_addr')):
                return None
        elif op == 'fp':
            if not _feedback_proposal(ids[0], 'fp'):
                return None
        elif not ops.propose((op, target), ids):
            return None
        steps.append({'op': op, 'target': target})
    return {'type':'mail_plan', 'params':{'email_id':ids[0], 'steps':steps},
            'requires_confirmation':True, 'summary':' · '.join(LABEL[s['op']] for s in steps)}


def valid_folder(target):
    return (ops._valid_target(target) and target not in (config.INBOX_FOLDER, config.QUARANTINE_FOLDER, config.SPAM_FOLDER)
            and ops.mailbox_role({'name': target}) in ('archive','folder'))


def _save(c, plan):
    c.execute('UPDATE assistant_mail_plans SET state=?,data=?,updated=? WHERE token=?',
              (plan['state'], json.dumps(plan, ensure_ascii=False), time.time(), plan['token']))


def _load(c, token):
    row = c.execute('SELECT data FROM assistant_mail_plans WHERE token=?', (token,)).fetchone()
    if not row:
        raise ValueError(STALE)
    return json.loads(row[0])


def attach(action):
    if not action or action.get('type') not in ('mail_feedback','mail_operation','mail_plan'):
        return action
    params = action['params']
    row = db.get_email(params['email_id'])
    if not row:
        raise ValueError(STALE)
    steps = copy.deepcopy(params.get('steps')) or [{'op':params.get('op') or params['feedback'], 'target':params.get('target','')}]
    sender = normalize_address(row.get('from_addr'))
    target = next((s['target'] for s in steps if s['op']=='move'), '')
    if target and sender and valid_folder(target) and not row.get('is_local_archive') and not any(s['op']=='rule' for s in steps):
        steps.append({'op':'rule','target':target})
    for step in steps:
        op = step['op']
        step.update(label=LABEL[op], checked=op!='rule', state='pending')
        if op == 'fp' and row['status'] in ('spam','quarantine'):
            step['label'] += '并恢复到收件箱'
        if op in ('analysis','undo'):
            step['label'] = action['summary'].split(' · ')[-1]
    plan = dict(token=uuid.uuid4().hex, created=int(time.time()), state='pending', steps=steps,
                sender=sender, subject=row.get('subject') or '无主题', email_id=row['id'],
                original=params, snapshot=snapshot(row), keyword='', trust=False)
    with db.conn() as c:
        if target and sender:
            plan['related'] = c.execute("""SELECT count(DISTINCT e.id) FROM audit_logs a JOIN emails e ON e.id=a.email_id
                WHERE a.action='move_folder' AND lower(e.from_addr)=? AND e.folder=? AND e.id<>?""",
                (sender,target,row['id'])).fetchone()[0]
        c.execute('INSERT INTO assistant_mail_plans(token,state,data,updated) VALUES(?,?,?,?)',
                  (plan['token'],'pending',json.dumps(plan),time.time()))
    return {**action,'plan':plan}


def preview(token, keyword):
    with db.conn() as c:
        plan = _load(c, token)
        if not any(s['op']=='rule' for s in plan['steps']):
            return {'count':0, 'items':[]}
        c.create_function('plan_sender',1,normalize_address)
        c.create_function('plan_subject',1,lambda s: (s or '').lower())
        args = (plan['sender'], keyword.strip().lower(), plan['email_id'])
        sql = """ FROM emails WHERE plan_sender(from_addr)=? AND instr(plan_subject(subject),?)>0
                  AND id!=? AND remote_missing=0 AND verdict='clean' AND status='inbox'
                  AND is_local_archive=0 AND folder=? AND coalesce(feedback,'')!='fn'
                  AND coalesce(pending_action,'')='' AND coalesce(cleanup_hold,'')=''
                  AND coalesce(recommended_status,'inbox')='inbox' """
        rows = c.execute('SELECT id,subject,date'+sql+'ORDER BY id DESC LIMIT 20', (*args,config.INBOX_FOLDER))
        return {'count':c.execute('SELECT count(*)'+sql, (*args,config.INBOX_FOLDER)).fetchone()[0],
                'items':[dict(r) for r in rows]}


def _folder(mail, name):
    folder = next((f for f in mail.list_mailboxes() if f['name']==name), None)
    if not valid_folder(name) or not folder or not folder.get('selectable',True) or ops.mailbox_role(folder) not in ('folder','archive'):
        raise ValueError('目标文件夹不存在')
    return ops.mailbox_role(folder)


def _create_rule(plan, target):
    if not valid_folder(target) or not plan['sender']:
        raise ValueError(STALE)
    with ops.MailClient() as mail:
        _folder(mail, target)
    with db.conn() as c:
        c.execute('BEGIN IMMEDIATE')
        c.execute("""INSERT INTO assistant_folder_rules(sender,keyword,target,enabled) VALUES(?,?,?,1)
                     ON CONFLICT(sender,keyword,target) DO UPDATE SET enabled=1""",
                  (plan['sender'], plan['keyword'], target))
        db.add_audit_log(plan['email_id'],'assistant_folder_rule',actor=ops.ACTOR,reason=target,connection=c)


def route_new(mail, email_id):
    with db.conn() as c:
        rules = c.execute('SELECT * FROM assistant_folder_rules WHERE enabled=1 ORDER BY length(keyword) DESC,id DESC').fetchall()
    if not rules:
        return
    row = db.get_email(email_id)
    if (not row or row['verdict']!='clean' or row['folder']!=config.INBOX_FOLDER or row['status']!='inbox'
            or row.get('feedback')=='fn' or row.get('is_local_archive') or row.get('remote_missing')
            or row.get('pending_action') or row.get('cleanup_hold')):
        return
    for rule in rules:
        if (rule['sender']!=normalize_address(row.get('from_addr')) or
                rule['keyword'].lower() not in (row.get('subject') or '').lower()):
            continue
        target = rule['target']
        try:
            role = _folder(mail,target)
            with db.conn() as c:
                if not c.execute('SELECT 1 FROM assistant_folder_rules WHERE id=? AND enabled=1',(rule['id'],)).fetchone():
                    return
            if snapshot(db.get_email(email_id)) != snapshot(row):
                return
            uid = mail.move(row['uid'],row['folder'],target)
            with db.conn() as c:
                c.execute('UPDATE emails SET folder=?,uid=?,status=? WHERE id=?',
                          (target,uid,role,email_id))
                c.execute('UPDATE assistant_folder_rules SET hits=hits+1 WHERE id=?',(rule['id'],))
                db.add_audit_log(email_id,'assistant_auto_move',actor='system',reason=target,connection=c)
        except Exception:
            log.exception('Automatic folder move failed for %s',email_id)
            db.add_audit_log(email_id,'assistant_auto_move_failed',actor='system',reason=target)
        break


def complete_analysis(token, result):
    with db.conn() as c:
        c.execute('BEGIN IMMEDIATE')
        plan = _load(c,token)
        plan['state'] = plan['steps'][0]['state'] = 'done' if result['state']=='complete' else 'failed'
        plan['error'] = result.get('error','')
        _save(c,plan)


def _run(plan, step):
    from . import assistant_actions, mail_analysis
    op, eid = step['op'], plan['email_id']
    row = db.get_email(eid)
    if not row or snapshot(row)!=plan['snapshot']:
        raise ValueError(STALE)
    if op=='rule':
        _create_rule(plan,step['target'])
    elif op in ('fp','fn'):
        proposal = assistant_actions._feedback_proposal(eid,op)
        if not proposal:
            raise ValueError(STALE)
        assistant_actions._execute_feedback(dict(proposal['params'],trust_sender=plan['trust']))
    elif op=='analysis':
        return mail_analysis.start(eid,force=True,actor=ops.ACTOR,plan_token=plan['token'])
    else:
        proposal = ops.propose((op,step['target']),[eid])
        if not proposal or (op=='undo' and proposal['params']!=plan['original']):
            raise ValueError(STALE)
        result = ops.execute(proposal['params'])
        if result.get('undo_token'):
            plan['undo_key'] = result['undo_token']
            plan['undo_op'] = op
    return None


def confirm(token, data):
    with db.conn() as c:
        c.execute('BEGIN IMMEDIATE')
        plan = _load(c,token)
        if plan.get('batch') or plan['state'] not in ('pending','failed'):
            raise ValueError(STALE)
        if data.get('cancel') is True:
            plan['state']='cancelled'
            _save(c,plan)
            return plan
        if time.time()-plan['created']>86400:
            raise ValueError(STALE)
        if plan['state']=='pending':
            selected = data.get('selected')
            if not isinstance(selected,list) or not selected or not all(isinstance(x,str) for x in selected):
                raise ValueError(STALE)
            if not set(selected) <= {s['op'] for s in plan['steps']}:
                raise ValueError(STALE)
            keyword = data.get('keyword','')
            if not isinstance(keyword,str) or len(keyword)>100:
                raise ValueError(STALE)
            plan['keyword']=keyword.strip()
            plan['trust']=bool('fp' in selected and plan['sender'] and data.get('trust') is True)
            for step in plan['steps']:
                step['checked']=step['op'] in selected
                if not step['checked']:
                    step['state']='skipped'
        plan.update(state='running',error='')
        plan['started']=int(time.time())
        _save(c,plan)
    for step in plan['steps']:
        if step['state'] in ('done','skipped'):
            continue
        try:
            task = _run(plan,step)
            if task:
                return dict(plan,task=task)
            step['state']='done'
            plan['snapshot']=snapshot(db.get_email(plan['email_id']))
        except Exception as exc:
            log.exception('Confirmed mail step failed: %s',step['op'])
            plan['state']=step['state']='failed'
            plan['error']=str(exc) if isinstance(exc,ValueError) else '操作执行失败，请稍后重试。'
        with db.conn() as c:
            _save(c,plan)
        if plan['state']=='failed':
            return plan
    plan['state']='done'
    plan['can_undo']=bool(plan.get('undo_key'))
    with db.conn() as c:
        _save(c,plan)
    return plan


def propose_undo(token):
    with db.conn() as c:
        plan = _load(c,token)
    proposal = ops.propose(('undo',''),[plan['email_id']])
    if not proposal or proposal['params']['token']!=plan.get('undo_key'):
        raise ValueError('撤销已过期或已经执行')
    return attach(proposal)['plan']


def _progress(plan):
    items = ([item for group in plan['groups'] for item in group['items']]
             if plan.get('batch') else plan['steps'])
    active = [item for item in items if item.get('state') != 'skipped']
    completed = sum(item.get('state') in ('done', 'undone') for item in active)
    failed = sum(item.get('state') == 'failed' for item in active)
    state = plan['state']
    if state == 'running' and time.time() - plan.get('started', plan['created']) > 1800:
        state = 'interrupted'
    return dict(state=state, total=len(active), completed=completed, failed=failed)


def check_selection(token, keyword=None):
    """Only compare current evidence. Confirm still revalidates each actual write."""
    with db.conn() as c:
        plan = _load(c, token)
        if plan['state'] not in ('pending', 'failed') or time.time()-plan['created'] > 86400:
            return dict(stale=True, changed=[])
        if plan.get('batch'):
            from . import assistant_organize as org
            items = {item['id']: item for group in plan['groups'] for item in group['items']
                     if item.get('state') not in ('done','undone')}
            if not items:
                return dict(stale=True, changed=[])
            placeholders = ','.join('?' for _ in items)
            rows = c.execute(f'SELECT {org.FIELDS} FROM emails WHERE {org.ELIGIBLE} AND id IN ({placeholders})',
                             (config.INBOX_FOLDER,*items))
            same = {row['id'] for row in rows if org.matches(row,items[row['id']])}
            return dict(stale=False, changed=sorted(items.keys()-same))
    row = db.get_email(plan['email_id'])
    stale = not row or snapshot(row) != plan['snapshot']
    for step in plan['steps']:
        if step['state'] in ('done','skipped') or stale:
            continue
        if step['op'] in ops.FLAGS:
            field, desired, _ = ops.FLAGS[step['op']]
            stale = bool(row.get(field)) == desired
        elif step['op']=='undo':
            last = mail_undo.latest_single()
            stale = not last or last.get('token') != plan['original'].get('token')
        elif step['op']=='rule' and keyword is not None:
            with db.conn() as c:
                stale = bool(c.execute('SELECT 1 FROM assistant_folder_rules WHERE enabled=1 AND sender=? AND target=? AND keyword=?',
                                       (plan['sender'],step['target'],keyword.strip())).fetchone())
    return dict(stale=stale,changed=[])


def status(token, *, review=False):
    with db.conn() as c:
        plan = _load(c, token)
    info = _progress(plan)
    # Only an explicit review can reopen an unconfirmed selection.
    show = info['state'] in ('done', 'cancelled', 'failed') or (review and info['state'] in ('pending','expired'))
    if show and plan.get('can_undo'):
        last = mail_undo.latest_single()
        plan['can_undo'] = bool(last and last['token'] == plan.get('undo_key'))
    return dict(info, plan=plan if show else None)


def restore(messages):
    """Join saved references against this mailbox only. Never replay a mutation."""
    refs = {m.pop('mail_plan_token'): m for m in messages if m.get('mail_plan_token')}
    if not refs:
        return
    with db.conn() as c:
        tokens = list(refs)
        for start in range(0, len(tokens), 300):
            chunk = tokens[start:start+300]
            placeholders = ','.join('?' for _ in chunk)
            for token, raw in c.execute(
                f'SELECT token,data FROM assistant_mail_plans WHERE token IN ({placeholders})', chunk
            ):
                plan = json.loads(raw)
                info = _progress(plan)
                if info['state'] == 'pending' and time.time()-plan['created'] > 86400:
                    info['state'] = 'expired'
                refs[token]['mail_plan'] = dict(info, token=token)


def history():
    with db.conn() as c:
        plans = [json.loads(r[0]) for r in c.execute('SELECT data FROM assistant_mail_plans ORDER BY updated DESC LIMIT 100')]
        rules = [dict(r) for r in c.execute('SELECT * FROM assistant_folder_rules ORDER BY id DESC')]
    last = mail_undo.latest_single()
    for plan in plans:
        if plan['state']=='running' and time.time()-plan.get('started',plan['created'])>1800:
            plan['state']='interrupted'
            plan['error']='执行结果未确认，请同步邮箱并核对后重新提议。'
        plan['can_undo']=bool(last and last['token']==plan.get('undo_key'))
    return {'plans':plans,'rules':rules,'muted':db.get_runtime_settings().get('organize_muted')=='1'}
