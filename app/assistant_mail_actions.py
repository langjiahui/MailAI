"""Single-message commands. Proposals are read-only and bind the displayed state."""
import re

from . import config, db, mail_undo
from .imap_client import MailClient, mailbox_role

ACTOR = 'assistant_confirmed'
FLAGS = {
    'unread': ('is_read', False, '标记为未读'),
    'star': ('is_starred', True, '添加星标'),
    'unstar': ('is_starred', False, '取消星标'),
    'favorite': ('is_favorite', True, '加入本地收藏'),
    'unfavorite': ('is_favorite', False, '取消本地收藏'),
}
COMMANDS = {
    'unread': r'标(?:记)?为?未读|设为未读|(?:这封|这封邮件)?我(?:晚点|稍后|回头)再?看',
    'unstar': r'取消星标|移除星标|去掉星标',
    'star': r'(?:添加|加个?|打个?|设为|标为|标记为?)?星标|加星|标星',
    'unfavorite': r'取消收藏|移出收藏|从收藏中移除',
    'favorite': r'收藏(?:起来)?|加入收藏(?:夹)?',
    'restore': r'(?:恢复|移回|放回|还原|移|移动|放)(?:到|至|回|入)?收件箱',
    'analysis': r'(?:重新|再次|再)(?:分析|检查|检测|扫描|评估)(?:一下|一次)?(?:这封邮件|这封|当前邮件|邮件)?(?:的)?(?:安全风险|风险|安全性)?',
    'undo': r'撤销(?:(?:刚才|上一步|上一次|最近一次|刚刚)的?)?(?:邮件)?(?:操作|处理)?',
}
MAIL = r'(?:这封邮件|这封信|这封|当前邮件|它)'


def _valid_target(name):
    return (isinstance(name, str) and 0 < len(name) <= 255 and name == name.strip()
            and not re.search(r'[\x00-\x1f，,；;]|(?:吗|呢|么)$', name))


def intent(question):
    text = (question or '').strip().rstrip('。！!.').strip()
    if not text or re.search(r'[?？\r\n]', text):
        return None
    text = re.sub(r'^(?:小邮[，,：:]?\s*)?(?:这封邮件很重要[，,]\s*)?(?:请)?(?:帮我|麻烦你)?(?:把|将|给)?'
                  + MAIL + '?', '', text).strip()
    for op, pattern in COMMANDS.items():
        if re.fullmatch('(?:' + pattern + ')' + (MAIL + '?' if op != 'undo' else ''), text):
            return op, ''
    match = re.fullmatch(r'(?:移动到|移动至|移到|移入|放到|放入|转移到)\s*(.+)', text)
    if not match:
        return None
    name = match[1].strip()
    if name.startswith('文件夹'):
        name = name[3:].strip()
    elif name.endswith('文件夹'):
        name = name[:-3].strip()
    if (name[:1], name[-1:]) in [('“', '”'), ('「', '」'), ('"', '"'), ('《', '》')]:
        name = name[1:-1]
    if not _valid_target(name):
        return None
    if name in ('收件箱', config.INBOX_FOLDER):
        return 'restore', ''
    return 'move', name


def propose(command, ids):
    op, target = command
    if len(ids) > 1:
        return None
    undo = mail_undo.latest_single() if op == 'undo' else None
    if op == 'undo' and (not undo or (ids and ids[0] != undo['id'])):
        return None
    email_id = undo['id'] if undo else (ids[0] if ids else None)
    if type(email_id) is not int or email_id <= 0:
        return None
    row = db.get_email(email_id)
    if not row or row.get('remote_missing') or row.get('cleanup_hold') or row.get('pending_action'):
        return None
    local = bool(row.get('is_local_archive'))
    params = {'op': op, 'email_id': email_id, 'target': target, 'local': local,
              **{key: row.get(key) for key in ('uid', 'folder', 'status', 'message_id', 'subject', 'from_addr')}}
    if op in FLAGS:
        field, value, effect = FLAGS[op]
        if bool(row[field]) == value or (local and field == 'is_starred'):
            return None
    elif op == 'analysis':
        effect = '重新检查本地邮件原件、链接和附件，按当前设置调用模型并更新分析结果，不移动邮件'
        if row.get('review_source') == 'feedback_adjust':
            effect += '，保留人工判定'
        params.update(verdict=row['verdict'], feedback=row.get('feedback'))
    elif op == 'undo':
        effect = undo['label']
        params['token'] = undo['token']
    elif op == 'restore':
        if row['status'] in ('draft', 'sent') or (row['status'] == 'inbox' and (local or row['folder'] == config.INBOX_FOLDER)):
            return None
        effect = '恢复到本地收件箱' if local else '恢复到收件箱'
    elif op == 'move':
        if not _valid_target(target) or target == config.INBOX_FOLDER:
            return None
        if local:
            if target not in ('归档', '本地归档') or row['status'] == 'local_archive':
                return None
            effect = '移到本地归档'
        else:
            if target == row['folder'] or mailbox_role({'name': target}) not in ('folder', 'archive'):
                return None
            effect = f'从「{row["folder"]}」移动到「{target}」'
    else:
        return None
    return {'type': 'mail_operation', 'requires_confirmation': True, 'params': params,
            'summary': f'《{row.get("subject") or "无主题"}》 · {row.get("from_addr") or ""} · {effect}'}


def execute(params):
    op = params.get('op')
    email_id = params.get('email_id')
    if not isinstance(op, str) or (op not in COMMANDS and op != 'move') or type(email_id) is not int:
        raise ValueError('邮件当前无法更新')
    target = params.get('target')
    if not isinstance(target, str) or (op != 'move' and target):
        raise ValueError('目标文件夹无效')
    current = propose((op, target), [email_id])
    if not current or current['params'] != params:
        raise ValueError('邮件已变化或不可用，请重新选择邮件并确认')
    if op == 'analysis':
        from . import mail_analysis
        return {'ok': True, 'task': mail_analysis.start(email_id, force=True, actor=ACTOR)}
    if op == 'undo':
        result = mail_undo.restore(params['token'], actor=ACTOR)
        if not result['ok']:
            raise ValueError('邮件已发生其他变化，请手动处理')
        return result
    undo_token = None
    if op == 'unread':
        before, after = db.queue_seen_sync([email_id], False)
        if not before:
            raise ValueError('邮件当前无法更新')
        undo_token = mail_undo.record('read', before, after)
        db.add_audit_log(email_id, 'mark_unread', actor=ACTOR)
        from .desktop import refresh_dock_badge
        refresh_dock_badge()
    elif op in ('favorite', 'unfavorite'):
        value = int(op == 'favorite')
        with db.conn() as c:
            if not c.execute('UPDATE emails SET is_favorite=? WHERE id=? AND is_favorite=?',
                             (value, email_id, 1-value)).rowcount:
                raise ValueError('邮件当前无法更新')
            undo_token = mail_undo.record('favorite', [{'id': email_id, 'is_favorite': 1-value}],
                             [{'id': email_id, 'is_favorite': value}], connection=c)
            db.add_audit_log(email_id, op, actor=ACTOR, connection=c)
    elif op in ('star', 'unstar'):
        value = op == 'star'
        with MailClient() as mail:
            mail.set_flagged(params['uid'], params['folder'], value)
        db.set_mail_state(email_id, is_starred=value)
        undo_token = mail_undo.record('star', [{'id': email_id, 'is_starred': int(not value)}],
                         [{'id': email_id, 'is_starred': int(value)}])
        db.add_audit_log(email_id, op, actor=ACTOR)
    elif params['local']:
        from . import local_mail
        result = local_mail.move([email_id], '__local_inbox__' if op == 'restore' else '__local_archive__', actor=ACTOR)
        if not result['ok']:
            raise ValueError('邮件当前无法更新')
        undo_token = result.get('undo_token')
    elif op == 'restore' and params['status'] in ('quarantine', 'spam'):
        from . import pipeline
        if not pipeline.restore_email(email_id, actor=ACTOR, reason='小邮确认恢复到收件箱'):
            raise ValueError('邮件当前无法更新')
    else:
        target = config.INBOX_FOLDER if op == 'restore' else target
        with MailClient() as mail:
            folder = next((f for f in mail.list_mailboxes() if f['name'] == target), None)
            if not folder or not folder.get('selectable', True):
                raise ValueError('目标文件夹不存在')
            role = 'inbox' if op == 'restore' else mailbox_role(folder)
            if op == 'move' and role not in ('archive', 'folder'):
                raise ValueError('目标文件夹无效')
            uid = mail.move(params['uid'], params['folder'], target)
        db.set_mail_state(email_id, folder=target, uid=uid)
        db.set_status(email_id, role)
        before = {key: params[key] for key in ('folder', 'uid', 'status')}
        undo_token = mail_undo.record('move', [dict(before, id=email_id)],
                         [dict(id=email_id, folder=target, uid=uid, status=role)])
        db.add_audit_log(email_id, 'move_folder', actor=ACTOR, reason=f'移动到 {target}')
    return {'ok': True, 'undo_token': undo_token}
