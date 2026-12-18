"""助手受控操作：白名单动作的提议(proposal)与执行。

设计红线：助手永远不直接执行操作。它在回答中附带一张"建议操作卡片"，
用户在界面明确确认后，前端才把卡片内容提交给
/api/assistant/actions/execute 执行；所有执行都以
actor="assistant_confirmed" 写入审计日志，与真人操作(actor="user")区分。

支持以下需明确确认的动作：
  - create_todo  创建待办
  - draft_reply  创建回复草稿（只是草稿，发送仍需用户在撰写器里手动完成）
  - mail_operation  单封邮件标志、整理、撤销和重新分析
  - mail_feedback  单封邮件误报／漏报反馈，可选择信任发件邮箱
  - mark_read    标记已读
  - save_work_context / save_work_preferences 保存用户明确补充的背景／偏好
执行入口对每个动作的参数做服务端校验，客户端传入的白名单外动作一律拒绝。
"""
from __future__ import annotations

import logging
import re
from datetime import datetime, timedelta

from . import assistant_mail_actions, assistant_plans, assistant_organize, config, db

log = logging.getLogger(__name__)

ACTION_TYPES = ("mail_operation", "mail_feedback", "create_todo", "draft_reply", "mark_read", "archive_batch", "create_triage_rule", "save_work_context", "save_work_preferences", "save_work_memory")
_MAX_MARK_READ = 200
_MAX_TITLE = 200

_TODO_TRIGGER = re.compile(r"(?:帮我|请|麻烦)?(?:创建|新建|添加|加|建|记)个?(待办|任务|提醒)|提醒我")
_MARK_READ_TRIGGER = re.compile(r"(标记|标为|设为|全部|都|全设).{0,4}已读|已读(掉|完|所有|全部)")
_REPLY_TRIGGER = re.compile(r"(帮我|请|麻烦)?(回复|答复|回一封|回个|写封回)")
_FILL_REPLY_TRIGGER = re.compile(
    r"(?:填(?:写|好|一下)?|登记).{0,24}(?:附件|表格|文档|文件|登记表).{0,24}(?:回复|回信|回邮件|发回)"
    r"|(?:附件|表格|文档|文件|登记表).{0,24}(?:填(?:写|好|一下)?|登记).{0,24}(?:回复|回信|回邮件|发回)"
    r"|(?:回复|回信|回邮件|发回).{0,24}(?:填(?:写|好|一下)?|登记).{0,24}(?:附件|表格|文档|文件|登记表)"
)


def requests_document_reply(question: str) -> bool:
    return bool(_FILL_REPLY_TRIGGER.search(question or ''))

_WEEKDAYS = {"一": 0, "二": 1, "三": 2, "四": 3, "五": 4, "六": 5, "日": 6, "天": 6}


def _parse_deadline(text: str) -> str | None:
    """从自然语言里提取截止日期（ISO 日期），识别不到返回 None。"""
    today = datetime.now().date()
    if "后天" in text:
        return (today + timedelta(days=2)).isoformat()
    if "明天" in text:
        return (today + timedelta(days=1)).isoformat()
    if "今天" in text or "今日" in text:
        return today.isoformat()
    m = re.search(r"下?周([一二三四五六日天])", text) or re.search(r"下?星期([一二三四五六日天])", text)
    if m:
        target = _WEEKDAYS[m.group(1)]
        if "下" in m.group(0):
            days = 7 - today.weekday() + target
        else:
            days = (target - today.weekday()) % 7 or 7
        return (today + timedelta(days=days)).isoformat()
    m = re.search(r"(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]", text)
    if m:
        month, day = int(m.group(1)), int(m.group(2))
        year = today.year
        try:
            candidate = datetime(year, month, day).date()
        except ValueError:
            return None
        if candidate < today:
            candidate = datetime(year + 1, month, day).date()
        return candidate.isoformat()
    return None


def _todo_title(question: str) -> str:
    """去掉触发词后剩余的待办内容。"""
    title = _TODO_TRIGGER.sub("", question)
    title = re.sub(r"^(帮我|请|麻烦|一下|把|将)", "", title).strip("，。,.:： ")
    return title[:_MAX_TITLE]


def is_mail_command(question):
    from .assistant_follow import intent
    from . import assistant_cases
    from . import assistant_review
    from . import assistant_desk
    return bool(assistant_desk.intent(question) or assistant_review.intent(question) or assistant_cases.intent(question) or intent(question) or assistant_organize.intent(question) or feedback_intent(question) or assistant_mail_actions.intent(question) or assistant_plans.parse(question))


def feedback_intent(question):
    # Only complete user statements, never snippets quoted in an analysis request.
    text = re.sub(r"\s+", "", question or "").rstrip("。！!.")
    if re.fullmatch(r"(?:我(?:已)?确认[，,]?)?(?:这(?:封(?:邮件)?)?是)?"
                    r"(?:我(?:自己)?订阅的(?:邮件|推送)?|正常的?(?:订阅(?:邮件|推送)?|邮件)|误报|正常的)", text):
        return "fp"
    match = re.fullmatch(
        r"(?:请)?(?:帮我)?(?:把|将)?(?:这封邮件|这封|当前邮件|它)?(?:标记为?|标为|设为)(正常|风险|钓鱼)(?:邮件)?", text)
    if match:
        return "fp" if match[1] == "正常" else "fn"
    if re.fullmatch(r"(?:请)?(?:帮我)?(?:隔离这封邮件|(?:把|将)?(?:这封邮件|这封|当前邮件|它)移入隔离区)", text):
        return "fn"


def _feedback_proposal(email_id, kind):
    from .security.policy import normalize_address

    row = db.get_email(email_id)
    if (not row or row.get("status") not in ("inbox", "quarantine", "spam")
            or any(row.get(k) for k in ("remote_missing", "cleanup_hold", "is_local_archive"))):
        return None
    sender = normalize_address(row.get("from_addr"))
    restore = (row["status"] in ("spam", "quarantine")
               or row["folder"] in (config.SPAM_FOLDER, config.QUARANTINE_FOLDER))
    effect = "标记为风险邮件并移入隔离区"
    if kind == "fp":
        effect = "标记为正常并恢复到收件箱" if restore else "标记为正常，保留在当前文件夹"
    return {
        "type": "mail_feedback", "requires_confirmation": True,
        "summary": f"《{row.get('subject') or '无主题'}》 · {sender or '无法识别发件地址'} · {effect}",
        "params": {"email_id": email_id, "feedback": kind, "sender": sender,
                   "uid": row["uid"], "folder": row["folder"], "status": row["status"],
                   "previous_feedback": row.get("feedback"), "message_id": row.get("message_id")},
    }


def _execute_feedback(params):
    from . import pipeline

    email_id, kind = params.get("email_id"), params.get("feedback")
    trust = params.get("trust_sender", False)
    if type(email_id) is not int or email_id <= 0 or kind not in ("fp", "fn"):
        raise ValueError("邮件或反馈类型无效")
    if type(trust) is not bool or (trust and kind != "fp"):
        raise ValueError("只有标记为正常时才能信任发件人")
    current = _feedback_proposal(email_id, kind)
    if not current or current["params"] != {k: v for k, v in params.items() if k != "trust_sender"}:
        raise ValueError("邮件已变化或不可用，请重新选择邮件并确认")
    result = pipeline.record_feedback(email_id, kind, "小邮确认卡片", trust_sender=trust,
                                      actor="assistant_confirmed")
    if not result:
        raise ValueError("邮件不存在")
    return result


def detect_proposal(question: str, email_ids: list[int] | None = None) -> dict | None:
    """识别用户问题里的可操作意图，返回建议操作卡片；识别不到返回 None。

    一次只提议一个动作，优先级：创建待办 > 标记已读 > 回复草稿。
    """
    question = (question or "").strip()
    if not question:
        return None
    if re.search(r'(?:不要|不需要|不用|先别|先不|暂不)(?:帮我)?(?:创建|新建|添加|标记|回复|发送)|只(?:需|要)?(?:分析|总结|梳理|列出|提炼|整理)', question):
        return None
    if re.search(r'(?:是否|要不要|该不该|需不需要|需要|用不用|应该).{0,10}(?:回复|答复|创建|标记)|(?:怎么|如何)(?:创建|新建|添加|回复|答复|回信)|先(?:聊聊|讨论|沟通)', question):
        return None
    ids = [int(i) for i in (email_ids or []) if isinstance(i, int) or str(i).isdigit()]

    commands = assistant_plans.parse(question)
    if commands:
        return assistant_plans.combo(commands, ids)
    command = assistant_mail_actions.intent(question)
    if command:
        return assistant_mail_actions.propose(command, ids)

    kind = feedback_intent(question)
    if kind:
        return _feedback_proposal(ids[0], kind) if len(ids) == 1 else None

    wants_document_reply = requests_document_reply(question)
    if wants_document_reply and len(ids) == 1:
        row = db.get_email(ids[0])
        if row and not row.get('remote_missing') and row.get('status') not in ('trash', 'quarantine'):
            return {"type": "fill_attachment_reply", "summary": "填写当前邮件的文档附件并准备回复",
                    "params": {"email_id": ids[0], "instruction": question[:1000]}, "requires_confirmation": False}

    if wants_document_reply:
        return None  # Never turn an attachment-fill request into a plain reply draft.

    if _TODO_TRIGGER.search(question):
        title = _todo_title(question)
        if not title:
            return None
        deadline = _parse_deadline(question)
        params = {"title": title}
        if deadline:
            params["deadline"] = deadline
        if ids:
            params["email_id"] = ids[0]
        summary = f"创建待办：{title}" + (f"（截止 {deadline}）" if deadline else "")
        return {"type": "create_todo", "summary": summary, "params": params,
                "requires_confirmation": True}

    if _MARK_READ_TRIGGER.search(question):
        if ids:
            targets = list(dict.fromkeys(ids))[:_MAX_MARK_READ + 1]
        elif email_ids is None and re.fullmatch(
                r"(?:请|帮我|把|将|收件箱(?:里|中|的)?)*(?:全部|所有)(?:的)?(?:未读)?(?:邮件)?(?:都)?(?:标记|标为|设为|设置为)?(?:为)?已读[！。!]?", question):
            with db.conn() as c:
                targets = [r[0] for r in c.execute(
                    "SELECT id FROM emails WHERE remote_missing=0 AND is_read=0 "
                    "AND status='inbox' ORDER BY date DESC,id DESC LIMIT ?", (_MAX_MARK_READ + 1,))]
        else:
            targets = ids[:_MAX_MARK_READ]
        if not targets:
            return None
        limited = len(targets) > _MAX_MARK_READ
        targets = targets[:_MAX_MARK_READ]
        summary = f"将 {len(targets)} 封邮件标记为已读"
        if limited:
            summary += "（本次仅处理前一批，仍有其他邮件）"
        return {"type": "mark_read",
                "summary": summary,
                "params": {"email_ids": targets}, "requires_confirmation": True}

    if _REPLY_TRIGGER.search(question) and ids:
        row = db.get_email(ids[0])
        if row:
            return {"type": "draft_reply",
                    "summary": f"创建回复草稿给 {row.get('from_addr') or '发件人'}",
                    "params": {"email_id": ids[0]}, "requires_confirmation": True}
    return None


def _execute_create_todo(params: dict) -> dict:
    title = str(params.get("title") or "").strip()[:_MAX_TITLE]
    if not title:
        raise ValueError("待办内容不能为空")
    deadline = params.get("deadline")
    if deadline:
        deadline = str(deadline)[:10]
        try:
            datetime.strptime(deadline, "%Y-%m-%d")
        except ValueError:
            raise ValueError("截止日期格式应为 YYYY-MM-DD")
    email_id = params.get("email_id")
    if email_id is not None:
        email_id = int(email_id)
        if not db.get_email(email_id):
            raise ValueError("关联邮件不存在")
    db.add_todos(email_id, [{"title": title, "deadline": deadline}], user_edited=True)
    db.add_audit_log(email_id, action="assistant_create_todo", actor="assistant_confirmed",
                     reason=f"用户确认助手建议：创建待办「{title}」")
    return {"ok": True, "title": title, "deadline": deadline}


def _execute_mark_read(params: dict) -> dict:
    raw_ids = params.get("email_ids")
    if not isinstance(raw_ids, list) or not raw_ids:
        raise ValueError("缺少要标记的邮件")
    ids = []
    for value in raw_ids[:_MAX_MARK_READ]:
        try:
            ids.append(int(value))
        except (TypeError, ValueError):
            raise ValueError("邮件 id 无效")
    existing = [i for i in ids if db.get_email(i)]
    if not existing:
        raise ValueError("邮件不存在")
    before, after = db.queue_seen_sync(existing, True)
    if before:
        from .mail_undo import record
        record('read', before, after)
    db.add_audit_log(None, action="assistant_mark_read", actor="assistant_confirmed",
                     reason=f"用户确认助手建议：标记 {len(existing)} 封邮件已读",
                     meta={"email_ids": existing})
    return {"ok": True, "marked": len(existing)}


def _execute_draft_reply(params: dict) -> dict:
    try:
        email_id = int(params.get("email_id"))
    except (TypeError, ValueError):
        raise ValueError("缺少要回复的邮件")
    row = db.get_email(email_id)
    if not row:
        raise ValueError("邮件不存在")
    # 收件人/主题一律由服务端从原邮件推导，防止卡片参数被篡改投向其他地址
    to_addr = row.get("from_addr") or ""
    if not to_addr:
        raise ValueError("原邮件缺少发件人地址")
    subject = row.get("subject") or ""
    if not subject.lower().startswith("re:"):
        subject = f"Re: {subject}"
    draft_id = db.save_draft({
        "to_addr": to_addr, "subject": subject,
        "body_html": "<p><br></p>",
        "reply_to_email_id": email_id, "mode": "reply",
        "in_reply_to": row.get("message_id") or "",
        "references": " ".join(x for x in (row.get("references_header"), row.get("message_id")) if x),
    })
    db.add_audit_log(email_id, action="assistant_draft_reply", actor="assistant_confirmed",
                     reason=f"用户确认助手建议：创建回复草稿给 {to_addr}",
                     meta={"draft_id": draft_id})
    return {"ok": True, "draft_id": draft_id, "to_addr": to_addr}


def execute_action(action_type: str, params: dict | None) -> dict:
    """校验并执行用户已确认的白名单动作。"""
    params = params or {}
    if action_type == 'mail_operation':
        return assistant_mail_actions.execute(params)
    if action_type == 'mail_feedback':
        return _execute_feedback(params)
    if action_type == 'save_work_memory':
        from .work_memory import save_personal
        result = save_personal(params)
        db.add_audit_log(None,action='assistant_save_work_memory',actor='assistant_confirmed',reason='用户确认长期协作记忆')
        return {'ok':True,'revision':result['revision']}
    if action_type in ('save_work_context', 'save_work_preferences'):
        from . import work_assistant
        revision = params.get('revision')
        if type(revision) is not int or revision < 0:
            raise ValueError('保存版本无效，请重新核对后保存')
        if action_type == 'save_work_preferences':
            from .work_memory import save_confirmed
            result = save_confirmed(params)
            email_id = None
        else:
            email_id = params.get('email_id')
            if type(email_id) is not int or email_id <= 0:
                raise ValueError('原邮件无效，请重新选择')
            result = work_assistant.save_context(email_id, project=params.get('project', ''),
                role=params.get('role', ''), note=params.get('note', ''), revision=revision)
        db.add_audit_log(email_id, action='assistant_' + action_type, actor='assistant_confirmed', reason='用户确认保存背景或写作偏好')
        return {'ok': True, 'revision': result['revision']}
    if action_type == "create_todo":
        return _execute_create_todo(params)
    if action_type == "mark_read":
        return _execute_mark_read(params)
    if action_type == "archive_batch":
        return _execute_archive_batch(params)
    if action_type == "create_triage_rule":
        return _execute_create_triage_rule(params)
    if action_type == "draft_reply":
        return _execute_draft_reply(params)
    raise ValueError(f"不支持的操作类型（白名单：{', '.join(ACTION_TYPES)}）")


def _execute_archive_batch(params: dict) -> dict:
    raw_ids = params.get("email_ids") or []
    if not isinstance(raw_ids, list) or not raw_ids:
        raise ValueError("请至少选择一封邮件")
    ids = [eid for eid in raw_ids[:50] if type(eid) is int and eid > 0]
    with db.conn() as c:
        c.execute('BEGIN IMMEDIATE')
        updated = mark_done(c, ids)
    if not updated:
        raise ValueError("所选邮件已不可用")
    db.add_audit_log(updated[0], action="assistant_archive_batch", actor="assistant_confirmed",
                     reason=f"用户确认助手建议：批量标记完成/已读 {len(updated)} 封邮件",
                     meta={"email_ids": updated})
    return {"ok": True, "count": len(updated), "email_ids": updated}


def _execute_create_triage_rule(params: dict) -> dict:
    from . import triage_rules
    name = str(params.get("name") or "").strip()[:100]
    conditions = params.get("conditions") or []
    actions = params.get("actions") or {}
    rule = triage_rules.save_rule({
        "name": name or "小邮建议规则",
        "match_mode": "all",
        "conditions": conditions,
        "actions": actions,
        "enabled": True,
    })
    db.add_audit_log(None, action="assistant_create_triage_rule", actor="assistant_confirmed",
                     reason=f"用户确认助手建议：创建自动分流规则「{rule.get('name')}」",
                     meta={"rule_id": rule.get("id")})
    return {"ok": True, "rule": rule}


def mark_done(connection, ids):
    _, changed = db.queue_seen_sync(ids, True, connection=connection)
    updated = [row['id'] for row in changed]
    now = datetime.now().isoformat(timespec='seconds')
    connection.executemany("UPDATE emails SET handle_state='done',workflow_updated_at=? WHERE id=?",
                           [(now, eid) for eid in updated])
    return updated
