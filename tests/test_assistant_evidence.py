"""Account-local search, latest file evidence and invalid gateway markup."""
import asyncio
import base64
import io
import json
import sys
import tempfile
from email.message import EmailMessage
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from openpyxl import Workbook

from app import assistant_context, assistant_harness as harness, attachment_text, companion_growth, db, productivity
from app.account_context import use
from app.llm import client
from app.web.routes import assistant
from app.web.schemas import AssistantRequest


def reply(content=None, **fields):
    return {"choices": [{"message": dict(content=content, **fields)}]}


def search(**args):
    return reply(tool_calls=[dict(id="s", type="function",
                                  function=dict(name="search_emails", arguments=json.dumps(args)))])


async def collect(question, **options):
    response = assistant.api_assistant_ask_stream(AssistantRequest(question=question, **options))
    return [json.loads(line) async for line in response.body_iterator]


def setup_mail(root):
    db.save_contact("buyer@example.test", "周明")
    db.save_contact("copy@example.test", "方宁")
    # The unrelated inbox message deliberately shares its integer id with a local receipt.
    unrelated = db.upsert_email(dict(uid=1, from_addr="buyer@example.test", body_text="不可混入", subject="报价"))
    old = db.upsert_email(dict(uid=2, folder="Sent", status="sent", date="2026-04-01",
                               to_addr="buyer@example.test", subject="报价", attachments=[dict(name="旧版.csv")]))
    book = Workbook()
    book.active.title = "模板"
    book.active.append(["数量", "单价"])
    book.create_sheet("正式报价").append(["含税总价", 7350])
    stream = io.BytesIO()
    book.save(stream)
    message = EmailMessage()
    message.set_content("详见附件")
    message.add_attachment(stream.getvalue(), maintype="application", subtype="octet-stream", filename="正式版.xlsx")
    path = Path(root) / "sent.eml"
    path.write_bytes(message.as_bytes())
    data = dict(from_addr="me@example.test", to_addr="buyer@example.test", cc_addr="copy@example.test",
                subject="产品报价", message_id="<new@example.test>")
    latest = db.upsert_email(dict(**data, uid=3, folder="Sent", status="sent", date="2026-04-02",
                                  body_text="详见附件", attachments=[dict(name="正式版.xlsx")], raw_path=str(path)))
    local = db.create_sent_message(dict(**data, body_html="详见附件", attachments=[dict(filename="正式版.xlsx")]))
    db.finish_sent_message(local, ok=True, message_id=" <NEW@example.test> ")
    with db.conn() as c:
        c.execute("UPDATE sent_messages SET sent_at='2026-04-02' WHERE id=?", (local,))
    assert local == unrelated != latest
    return old, latest


def check_synced(old, latest):
    from app import mail_list, mail_identities
    from app.web.routes.compose import api_sent_message, api_sent_messages
    with patch.object(mail_identities, "schedule"):
        rows = mail_list.page({"special": "sent"})["items"]
        assert next(r for r in rows if r["id"] == 1)["assistant_email_id"] == latest
    assert api_sent_message(1)["assistant_email_id"] == latest
    assert next(r for r in api_sent_messages() if r["id"] == 1)["assistant_email_id"] == latest
    criteria = dict(recipient="周明", mailbox="sent", keywords=["报价"])
    session = harness._HarnessSession("检查")
    page, _ = session.execute("search_emails", criteria)
    assert page["total_matches"] == 2
    assert [r["email_id"] for r in page["emails"]] == [latest, old]
    assert "record_id" not in page["emails"][0] and page["emails"][0]["to_addr"] == "buyer@example.test"
    assert session.execute("search_emails", dict(criteria, recipient="方宁"))[0]["total_matches"] == 1
    assert session.execute("search_emails", dict(criteria, recipient="zhouming"))[0]["total_matches"] == 2
    assert session.execute("search_emails", dict(recipient="周明", mailbox="inbox"))[0]["total_matches"] == 0
    assert session.execute("search_emails", dict(criteria, offset=1))[0]["emails"][0]["email_id"] == old
    scoped = harness._HarnessSession("检查", [old])
    assert scoped.execute("search_emails", criteria)[0]["emails"][0]["email_id"] == old
    assert productivity.search(dict(recipient="周明", mailbox="sent"))["items"][0]["kind"] == "sent"
    question = "最新的那一封报价单，发送给周明的总价是多少？"
    malformed = '<｜｜DSML｜｜calls><｜｜DSML｜｜invoke name="search_emails">private</｜｜DSML｜｜invoke></｜｜DSML｜｜calls>'

    def stream(messages, **kwargs):
        if kwargs["tools"]:
            for char in malformed:
                yield "delta", char
            yield "result", reply(malformed)
        else:
            assert "private" not in str(messages) and "不可混入" not in str(messages)
            assert "正式报价" in str(messages) and "7350" in str(messages)
            answer = f"合计 7350 元 [email_id:{latest}]"
            yield "delta", answer
            yield "result", reply(answer)

    with patch.object(client, "chat_completion", return_value=search(**criteria)) as first, \
         patch.object(client, "chat_completion_tools_stream", side_effect=stream), \
         patch.object(attachment_text, "extract_local", wraps=attachment_text.extract_local) as read:
        events = asyncio.run(collect(question))
        first.assert_called_once()
        read.assert_called_once_with(latest, 0, cache=True)
    assert events[-1]["type"] == "done" and "DSML" not in str(events) and "private" not in str(events)
    steps = [e["step"]["tool"] for e in events if e["type"] == "tool_step" and e["step"]["status"] == "done"]
    assert steps == ["search_emails", "read_email", "read_attachment"], steps
    cid = events[0]["conversation_id"]
    saved = db.get_assistant_messages(cid)[-1]
    assert "7350" in saved["content"] and saved["sources"][0]["id"] == latest
    db.add_assistant_message(cid, "assistant", malformed)
    assert "DSML" not in db.get_assistant_messages(cid)[-1]["content"]
    with patch.object(attachment_text, "extract_local") as read:
        for options in (dict(include_files=False), dict(excluded={latest: [0]})):
            with patch.object(client, "chat_completion", side_effect=[search(**criteria), reply("内容不足")]):
                list(harness.run_stream(question, **options))
        read.assert_not_called()
    # Invalid text is never executed or accepted, even if the retry also fails.
    with patch.object(client, "chat_completion", side_effect=[search(**criteria), reply(malformed), reply(malformed)]) as model:
        result = list(harness.run_stream("查看报价"))
        assert "DSML" not in str(result) and "未能返回有效答复" in str(result)
        assert model.call_count == 3 and model.call_args.kwargs["tools"] is None
    with patch.object(harness, "MAX_STEPS", 2), patch.object(
        client, "chat_completion", side_effect=[search(**criteria), reply(malformed), reply("重新核对完成")]
    ) as model:
        result = list(harness.run_stream("查看报价"))
        assert "重新核对完成" in str(result) and "private" not in str(result)
        assert model.call_args.kwargs["tools"] is None


def check_incoming():
    eid = db.upsert_email(dict(uid=7, from_addr="supplier@example.test", from_name="陆青",
                               subject="验收", date="2026-04-06", body_text="见附件",
                               attachments=[dict(name="说明.pdf"), dict(name="验收计划.docx")]))
    args = dict(sender="陆青", keywords=["验收"], mailbox="inbox")
    question = "陆青发来的最新邮件里，验收日期是哪天？"
    with patch.object(attachment_text, "extract_local", return_value=dict(name="验收计划.docx", text="周五")) as read, \
         patch.object(client, "chat_completion", side_effect=[search(**args), reply("周五")]):
        events = asyncio.run(collect(question))
        assert events[-1]["type"] == "done"
        read.assert_called_once_with(eid, 1, cache=True)
    with patch.object(attachment_text, "extract_local") as read, \
         patch.object(client, "chat_completion", side_effect=[search(**args), reply("请核对正文")]):
        list(harness.run_stream(question + "只看正文"))
        read.assert_not_called()


def check_local():
    payload = base64.b64encode("交货日期,六月五日".encode()).decode()
    rid = db.create_sent_message(dict(from_addr="me@example.test", to_addr="buyer@example.test", subject="合同",
                                      attachments=[dict(filename="交付.csv", data_base64=payload)]))
    db.finish_sent_message(rid, ok=True)
    question = "查一下最近一封发给周明的合同邮件，交付期限是什么时候？"
    args = dict(record_id=rid, attachment_index=0)
    criteria = dict(mailbox="sent", recipient="周明", keywords=["合同"])
    session = harness._HarnessSession(question)
    assert session.execute("read_sent_attachment", args)[0].get("error")
    page = session.execute("search_emails", criteria)[0]
    assert payload not in str(page) and page["emails"][0]["record_id"] == rid
    assert session.execute("read_email", dict(email_id=rid))[0].get("error")
    assert harness._HarnessSession(question, [rid]).execute("read_sent_attachment", args)[0].get("error")
    with patch.object(client, "chat_completion", side_effect=[search(**criteria), reply("六月五日")]) as model:
        events = asyncio.run(collect(question))
        assert events[-1]["type"] == "done", events
        assert "六月五日" in str(model.call_args.args) and payload not in str(model.call_args.args)
        assert next(e for e in events if e["type"] == "sources")["sources"] == []
    with db.conn() as c:
        c.execute("UPDATE sent_messages SET local_deleted_at='removed' WHERE id=?", (rid,))
    assert session.execute("read_sent_attachment", args)[0].get("error")


def main():
    with tempfile.TemporaryDirectory() as root, \
         use(dict(ACCOUNT_ID="test", IMAP_USER="me@example.test", DB_PATH=str(Path(root) / "mail.db"))), \
         patch.object(companion_growth, "safe_record"), patch.object(client, "available", return_value=True):
        db.init_db()
        check_synced(*setup_mail(root))
        check_local()
        check_incoming()
        assert assistant_context.resolve(AssistantRequest(question="最新邮件有多少封"))[0].search_mode
    print("PASS recipient aliases, readable sent copies, account-local attachments, latest facts and safe retry")


if __name__ == "__main__":
    main()
