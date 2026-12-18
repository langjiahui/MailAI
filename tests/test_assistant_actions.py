"""助手受控操作：意图识别、白名单校验、执行与审计。"""
import os
import sys
import tempfile
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app import assistant_actions, config, db, mail_assistant


def _insert_email(uid, sender="boss@example.com", subject="合同审批", is_read=0):
    with db.conn() as c:
        c.execute(
            "INSERT INTO emails(uid,folder,from_addr,subject,date,is_read,message_id,"
            "created_at,remote_missing) VALUES(?,?,?,?,?,?,?,?,0)",
            (uid, "INBOX", sender, subject, "2026-09-18T10:00:00", is_read,
             f"<m{uid}@example.com>", "2026-09-18T10:00:00"),
        )
        return c.execute("SELECT id FROM emails WHERE uid=?", (uid,)).fetchone()[0]


def _audit_rows(action=None):
    with db.conn() as c:
        if action:
            return [dict(r) for r in c.execute(
                "SELECT * FROM audit_logs WHERE action=?", (action,)).fetchall()]
        return [dict(r) for r in c.execute("SELECT * FROM audit_logs").fetchall()]


def check_mail_operations(email_id):
    from app import assistant_context, mail_undo
    from app.web.schemas import AssistantRequest

    def card(question, ids=None):
        payload, _ = assistant_context.resolve(AssistantRequest(
            question=question, email_ids=ids, open_email_id=email_id))
        reply = mail_assistant.ask(question, email_ids=payload.email_ids)
        action = reply['action']
        assert action['type'] == 'mail_operation' and action['requires_confirmation'], reply
        return action['params']

    def confirm(params):
        result = assistant_actions.execute_action('mail_operation', params)
        assert result['ok']
        return result

    def reject(params):
        try:
            confirm(params)
        except ValueError:
            return
        raise AssertionError(params)

    for question in ('不要收藏', '可以帮我标记为未读吗', '如何取消星标', '是否要重新分析', '不要移到合同文件夹', '撤销刚才的处理？'):
        assert not assistant_actions.detect_proposal(question, [email_id]), question
    assert not assistant_actions.detect_proposal('收藏', [email_id, email_id + 1])
    assert not assistant_actions.detect_proposal('把这封放到垃圾箱', [email_id])
    action = card('这封我晚点看')
    assert db.get_email(email_id)['is_read']
    confirm(action)
    assert not db.get_email(email_id)['is_read']
    reject(action)
    undo = card('撤销刚才的处理')
    assert '已读' in mail_undo.latest_single()['label']
    confirm(undo)
    assert db.get_email(email_id)['is_read']
    reject(undo)

    action = card('这封邮件很重要，帮我收藏')
    assert not db.get_email(email_id)['is_favorite']
    confirm(action)
    assert db.get_email(email_id)['is_favorite']
    undo = card('撤销上一步')
    confirm(card('取消收藏'))
    reject(undo)
    confirm(card('撤销'))
    assert db.get_email(email_id)['is_favorite']
    confirm(card('取消收藏'))
    undo = card('撤销')
    with db.conn() as c:
        c.execute("UPDATE undo_operations SET expires_at='2000-01-01' WHERE token=?", (undo['token'],))
    reject(undo)
    assert not assistant_actions.detect_proposal('撤销', [email_id])

    with patch('app.assistant_mail_actions.MailClient') as client, patch('app.mail_undo.MailClient', client):
        mail = client.return_value.__enter__.return_value
        mail.list_mailboxes.return_value = [{'name': '合同'}, {'name': config.INBOX_FOLDER},
                                            {'name': 'BinAlias', 'flags': ['\\Trash']}]
        mail.move.side_effect = [101, 102, 103, 104]
        action = card('帮我给这封邮件加星标')
        client.assert_not_called()
        confirm(action)
        assert db.get_email(email_id)['is_starred']
        confirm(card('取消星标'))
        assert not db.get_email(email_id)['is_starred']
        confirm(card('撤销刚才的操作'))
        assert db.get_email(email_id)['is_starred']
        action = card('把这封放到合同文件夹')
        assert action['target'] == '合同'
        reject(dict(action, target='不存在'))
        reject(dict(action, target='BinAlias'))
        mail.move.assert_not_called()
        confirm(action)
        assert db.get_email(email_id)['folder'] == '合同'
        reject(action)
        confirm(card('撤销'))
        assert db.get_email(email_id)['folder'] == config.INBOX_FOLDER
        confirm(card('移到「合同」'))
        confirm(card('帮我恢复到收件箱'))
        assert db.get_email(email_id)['folder'] == config.INBOX_FOLDER
    with patch('app.mail_analysis.start', return_value={'state': 'running'}) as start:
        action = card('重新检查这封邮件的风险')
        start.assert_not_called()
        assert confirm(action)['task']['state'] == 'running'
        start.assert_called_once_with(email_id, force=True, actor='assistant_confirmed')


def main():
    with tempfile.TemporaryDirectory() as root, \
            patch.object(config, "DB_PATH", os.path.join(root, "mail.db")), \
            patch.object(config, "IMAP_USER", "me@example.com"), \
            patch.object(config, "LLM_API_KEY", ""), \
            patch.object(mail_assistant.client, "available", return_value=False):
        db.init_db()
        email_id = _insert_email(1)

        # ---- 意图识别 ----
        p = assistant_actions.detect_proposal("帮我建个待办：周五前确认合同交期")
        assert p and p["type"] == "create_todo" and p["requires_confirmation"]
        assert "确认合同交期" in p["params"]["title"]
        assert p["params"]["deadline"] is not None
        weekday = datetime.fromisoformat(p["params"]["deadline"]).weekday()
        assert weekday == 4, p["params"]["deadline"]  # 周五

        p = assistant_actions.detect_proposal("把这几封标记已读", [email_id])
        assert p and p["type"] == "mark_read" and p["params"]["email_ids"] == [email_id]

        p = assistant_actions.detect_proposal("帮我回复这封邮件", [email_id])
        assert p and p["type"] == "draft_reply" and "boss@example.com" in p["summary"]

        assert assistant_actions.detect_proposal("帮我回复这封邮件") is None  # 无上下文邮件
        assert assistant_actions.detect_proposal("这周有什么重要邮件？") is None
        assert assistant_actions.detect_proposal("") is None

        # ---- create_todo 执行 + 审计 ----
        result = assistant_actions.execute_action("create_todo", dict(p and {"title": "确认合同交期", "deadline": "2026-09-25", "email_id": email_id} or {}))
        assert result["ok"] and result["deadline"] == "2026-09-25"
        with db.conn() as c:
            todos = [dict(r) for r in c.execute("SELECT * FROM todos").fetchall()]
        assert len(todos) == 1 and todos[0]["title"] == "确认合同交期"
        assert todos[0]["email_id"] == email_id
        logs = _audit_rows("assistant_create_todo")
        assert len(logs) == 1 and logs[0]["actor"] == "assistant_confirmed"

        # ---- mark_read 执行 + 审计 ----
        result = assistant_actions.execute_action("mark_read", {"email_ids": [email_id]})
        assert result["ok"] and result["marked"] == 1
        assert db.get_email(email_id)["is_read"] == 1
        logs = _audit_rows("assistant_mark_read")
        assert logs and logs[0]["actor"] == "assistant_confirmed"

        # ---- draft_reply：收件人/主题由服务端推导，篡改参数无效 ----
        result = assistant_actions.execute_action("draft_reply", {
            "email_id": email_id, "to_addr": "evil@attacker.test", "subject": "tampered"})
        assert result["ok"] and result["to_addr"] == "boss@example.com"
        draft = db.get_draft(result["draft_id"])
        assert draft["to_addr"] == "boss@example.com"
        assert draft["subject"] == "Re: 合同审批"
        assert draft["mode"] == "reply" and draft["reply_to_email_id"] == email_id
        logs = _audit_rows("assistant_draft_reply")
        assert logs and logs[0]["actor"] == "assistant_confirmed"

        # ---- 白名单与参数校验 ----
        for bad_type in ("delete_email", "send_mail", "move_folder", "quarantine"):
            try:
                assistant_actions.execute_action(bad_type, {"email_id": email_id})
                raise AssertionError(f"{bad_type} 不应通过白名单")
            except ValueError as e:
                assert "白名单" in str(e)
        for bad_call in (
            lambda: assistant_actions.execute_action("create_todo", {"title": ""}),
            lambda: assistant_actions.execute_action("create_todo", {"title": "x", "deadline": "2026-13-99"}),
            lambda: assistant_actions.execute_action("mark_read", {"email_ids": []}),
            lambda: assistant_actions.execute_action("mark_read", {"email_ids": [99999]}),
            lambda: assistant_actions.execute_action("draft_reply", {"email_id": 99999}),
        ):
            try:
                bad_call()
                raise AssertionError("非法参数应被拒绝")
            except ValueError:
                pass

        # ---- ask() 附带 action 提议 ----
        answer = mail_assistant.ask("帮我建个待办：明天跟进合同")
        assert answer.get("action", {}).get("type") == "create_todo"
        answer = mail_assistant.ask("本周有什么风险邮件？")
        assert "action" not in answer

        # ---- ask_stream 先下发 action 事件 ----
        events = list(mail_assistant.ask_stream("把这几封标记已读", [], [email_id]))
        kinds = [k for k, _ in events]
        assert "action" in kinds and kinds.index("action") < kinds.index("sources"), kinds

        # 单封安全反馈只提议，确认时才写入。使用与聊天窗口相同的整封邮件上下文。
        import asyncio
        import json
        from app.web.routes import assistant
        from app.web.schemas import AssistantRequest

        async def stream_feedback():
            request = AssistantRequest(question="这是正常订阅", email_ids=[email_id],
                                       open_email_id=email_id, include_mail_attachments=True)
            stream = assistant.api_assistant_ask_stream(request)
            return [json.loads(chunk) async for chunk in stream.body_iterator]

        with patch("app.assistant_mail_context.prepare", side_effect=AssertionError("不应重读附件")), \
                patch("app.companion_growth.safe_record"):
            events = asyncio.run(stream_feedback())
        proposals = [event["action"] for event in events if event["type"] == "action"]
        assert len(proposals) == 1, events
        action = proposals[0]
        params = action["params"]
        assert action["type"] == "mail_feedback" and action["requires_confirmation"]
        assert params["sender"] == "boss@example.com" and not params.get("trust_sender")
        assert not db.get_email(email_id)["feedback"] and not db.list_security_allowlist()
        for question in ("这是正常订阅吗？", "不要标记为正常", "如果这是正常订阅怎么办", "邮件说：这是正常订阅"):
            assert not assistant_actions.detect_proposal(question, [email_id])
        assert not assistant_actions.detect_proposal("标记为正常", [email_id, 999])
        assert not assistant_actions.detect_proposal("标记为正常", [])
        result = assistant.api_assistant_action_execute(action)
        assert not result["trusted_sender"] and not db.list_security_allowlist()
        assert db.get_email(email_id)["verdict"] == "clean"
        assert _audit_rows("feedback_fp")[-1]["actor"] == "assistant_confirmed"
        risk = mail_assistant.ask("帮我把这封邮件标记为风险", email_ids=[email_id])["action"]
        for invalid in (params, dict(risk["params"], trust_sender=True),
                        dict(risk["params"], trust_sender="false"), dict(risk["params"], sender="x@y.com")):
            try:
                assistant_actions.execute_action("mail_feedback", invalid)
                raise AssertionError("应拒绝失效卡片或非法参数")
            except ValueError:
                pass
        with patch("app.pipeline.MailClient") as client:
            move = client.return_value.__enter__.return_value.move
            move.return_value = 71
            assistant.api_assistant_action_execute(risk)
            assert db.get_email(email_id)["status"] == "quarantine"
            safe = mail_assistant.ask("标记为正常", email_ids=[email_id])["action"]
            safe["params"]["trust_sender"] = True
            move.return_value = 72
            assert assistant.api_assistant_action_execute(safe)["trusted_sender"] == "boss@example.com"
            assert db.get_email(email_id)["status"] == "inbox"
            assert _audit_rows("allowlist_change")[-1]["actor"] == "assistant_confirmed"

        check_mail_operations(email_id)

    print("✅ 助手受控操作：意图识别、白名单、执行与审计测试通过")


if __name__ == "__main__":
    main()
