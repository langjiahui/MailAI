"""Exercise decisions and real MIME with local databases. No network or live credentials."""

import os
import sys
import tempfile
from datetime import datetime, timedelta
from email.message import EmailMessage
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import (
    config,
    db,
    mail_calendar,
    parser,
    sent_followups,
    smtp_client,
    task_planner,
    verification_codes,
)
from app import mail_actions_todo as insights
from app.llm.client import outbound_messages


def run(root):
    now = datetime.now().replace(microsecond=0)
    uid = 0

    def add(subject, body="", **kwargs):
        nonlocal uid
        uid += 1
        fields = dict(
            uid=uid,
            subject=subject,
            body_text=body,
            message_id=f"<msg{uid}@example.test>",
            date=now.isoformat(),
            from_addr="team@example.test",
            arrival_kind="new",
        )
        return db.upsert_email({**fields, **kwargs})

    def cards(kind):
        return [a for a in insights.overview()["cards"] if a["kind"] == kind]

    def send(data, ok=True):
        i = db.create_sent_message(
            dict(to_addr="team@example.test", **{k: v for k, v in data.items() if k != "to_addr"})
        )
        db.finish_sent_message(i, ok=ok, message_id=f"<sent{i}@example.test>")
        return i

    add("验证码：123456", "5 分钟内有效")
    latest = add("Your verification code is 807932", "Valid for 60 seconds")
    add("验证码 123321", verdict="suspicious")
    add("验证码 561231", status="quarantine")
    add("验证码 666555", arrival_kind="history")
    assert [r["email_id"] for r in verification_codes.recent(now)] == [latest]
    assert not verification_codes.recent(now + timedelta(seconds=61))
    assert not verification_codes.extract({"subject": "2026 年合同，编号 123456"})
    assert not verification_codes.extract({"subject": "验证码 123456 或验证码 333444"})
    assert verification_codes.extract({"subject": "385 126 is your verification code"})[0] == "385126"
    with patch.object(config, "REDACT_BEFORE_LLM", False):
        assert "807932" not in str(outbound_messages([{"content": "验证码为 807932"}]))
    assert "807932" not in str(insights.overview())
    add("请确认到货时间", verdict="phishing")
    add("请确认到货时间", status="trash")
    add("请确认到货时间", processing_complete=0)
    add("仅供参考", "谢谢\n> 请确认周五能否交付")
    assert not cards("reply")
    first = add("请确认时间", message_id="<root@example.test>")
    second = add("回复", "请回复是否可以？", in_reply_to="<root@example.test>")
    (item,) = cards("reply")
    assert item["email_id"] == second and item["related"] == [first]
    insights.decide(item["key"], "dismiss")
    assert cards("reply")[0]["state"] == "dismiss" and not db.list_todos()
    insights.decide(item["key"], "later")
    assert cards("reply")[0]["state"] == "later"
    assert any(
        c["state"] == "open"
        for c in insights.overview(now + timedelta(hours=2))["cards"]
        if c["kind"] == "reply"
    )
    insights.decide(item["key"], "restore")
    send(dict(reply_to_email_id=second), False)
    assert cards("reply")
    partial = db.create_sent_message(dict(to_addr="team@example.test", reply_to_email_id=second))
    db.finish_sent_message(partial, ok=True, smtp_response="partially accepted")
    wrong = db.create_sent_message(dict(to_addr="other@example.test", reply_to_email_id=second))
    db.finish_sent_message(wrong, ok=True)
    assert cards("reply")
    send(dict(reply_to_email_id=second))
    assert not cards("reply")
    third = add("补充", "能否再确认人数？", references_header="<root@example.test>")
    assert cards("reply")[0]["email_id"] == third
    parcel = add("顺丰快递已发货", "运单号：SF123456789012")
    assert cards("parcel")[0]["number"] == "SF123456789012"
    real = task_planner.save(email_id=parcel, title="跟踪包裹", deadline=now.date().isoformat())
    assert any(t["id"] == real["id"] for t in insights.overview()["due"])
    db.set_todo_status(real["id"], "done")
    assert cards("parcel")[0]["state"] == "completed"
    db.set_todo_status(real["id"], "open")
    assert cards("parcel")[0]["state"] == "open"
    old = add("采购合同 V1", "付款期限 30 天。")
    new = add("采购合同 V2", "付款期限 15 天。违约责任另定。")
    card = next(a for a in cards("contract") if a["email_id"] == new)
    result = insights.contract(card["key"], f"{new}.-1", f"{old}.-1")
    assert "-付款期限 30 天" in result["diff"] and "+付款期限 15 天" in result["diff"]
    try:
        insights.contract(card["key"], f"{new}.-1", f"{parcel}.-1")
        raise AssertionError("unrelated version accepted")
    except ValueError:
        pass
    # Real attachment bytes and the isolated document worker, including fallback.
    msg = EmailMessage()
    msg.set_content("附件见合同")
    msg.add_attachment(
        "乙方应于 7 天内交付。付款期限 45 天。".encode(),
        maintype="text",
        subtype="plain",
        filename="terms.txt",
    )
    path = root / "contract.eml"
    path.write_bytes(msg.as_bytes())
    attached = add("采购合同 V3", raw_path=str(path), attachments=parser.attachment_metadata(msg.as_bytes()))
    key = next(c["key"] for c in cards("contract") if c["email_id"] == attached)
    change = insights.contract(key, f"{attached}.0", f"{new}.-1")
    assert "+付款期限 45 天" in change["diff"] and "乙方" in change["terms"][0]
    insights.decide(key, "resolved")
    assert insights.selected(key)["state"] == "resolved"
    add("项目进度", "请反馈接口联调进展。")
    assert cards("project")
    sent = send(dict(subject="项目交付进度"))
    sent_followups.register(sent, days=1)
    reply = add(
        "收到",
        "稍后处理",
        date=(now + timedelta(minutes=2)).isoformat(),
        in_reply_to=f"<sent{sent}@example.test>",
    )
    assert cards("review")[0]["email_id"] == reply
    text_id = add("会议邀请", "请明天参会")
    assert not cards("meeting")[0].get("uid")

    event = dict(source_email_id=text_id, title="会面", start=(now + timedelta(days=1)).isoformat())
    saved = mail_calendar.create_custom_event(event)
    assert mail_calendar.create_custom_event(event)["id"] == saved["id"]
    assert not cards("meeting")
    mail_calendar.delete_custom_event(saved["id"])
    assert cards("meeting")

    def invite(seq, at, cancel=False):
        start = (now + timedelta(days=1)).replace(hour=at, minute=0, second=0)
        msg = EmailMessage()
        msg.set_content("Invitation")
        raw = "\r\n".join(
            [
                "BEGIN:VCALENDAR",
                "METHOD:" + ("CANCEL" if cancel else "REQUEST"),
                "BEGIN:VEVENT",
                "UID:project",
                "SUMMARY:Meeting",
                "SEQUENCE:" + str(seq),
                "" if cancel else "DTSTART:" + start.strftime("%Y%m%dT%H%M%S"),
                "END:VEVENT",
                "END:VCALENDAR",
            ]
        )
        if seq == 0:
            msg.add_alternative(raw, subtype="calendar")
        else:
            msg.add_attachment(raw.encode(), maintype="text", subtype="calendar", filename="invite.ics")
        path = root / f"invite-{seq}.eml"
        path.write_bytes(msg.as_bytes())
        return add("邀请", raw_path=str(path), attachments=parser.attachment_metadata(msg.as_bytes()))

    def formal():
        return [a for a in cards("meeting") if a.get("uid")]

    original = invite(0, 10)
    key = formal()[0]["key"]
    draft = insights.response(key, "tentative")
    assert draft["reply_to_email_id"] == original
    with (
        patch.object(smtp_client, "configured", return_value=True),
        patch.object(smtp_client, "identity_matches_current_mailbox", return_value=True),
    ):
        outgoing, recipients = smtp_client.build_message({**draft, "body_html": draft["body"]})
        assert recipients == ["team@example.test"]
        assert b"PARTSTAT=TENTATIVE" in list(outgoing.iter_attachments())[0].get_payload(decode=True)
    assert formal()
    send(draft, False)
    assert formal()
    send(draft)
    assert not formal()
    moved = invite(1, 11)
    assert formal()[0]["email_id"] == moved
    assert len([e for e in mail_calendar.timeline()["items"] if e["kind"] == "ics"]) == 1
    send(insights.response(formal()[0]["key"], "declined"))
    assert not formal()
    assert not [e for e in mail_calendar.timeline()["items"] if e["kind"] == "ics"]
    invite(2, 13)
    assert formal()
    invite(3, 13, True)
    assert not formal()
    with patch.object(config, "DB_PATH", str(root / "other.db")):
        db.init_db()
        assert not insights.overview()["cards"] and not verification_codes.recent()


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory() as root,
        patch.object(config, "DB_PATH", os.path.join(root, "test.db")),
        patch.object(config, "IMAP_USER", "me@example.test"),
    ):
        db.init_db()
        run(Path(root))
    print("PASS todo insights, verification privacy, contracts, projects, deliveries and calendar lifecycle")
