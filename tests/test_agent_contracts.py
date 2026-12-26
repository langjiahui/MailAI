"""End-to-end invariants for the streaming harness, using synthetic mail only."""

import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import (
    assistant_actions,
    assistant_harness as harness,
    assistant_context,
    assistant_runs,
    companion_growth,
    db,
    triage_rules,
)
from app.account_context import use
from app.llm import client
from app.web.routes import assistant
from app.web.schemas import AssistantRequest


def model_turn(message):
    return {"choices": [{"message": message}]}


def tools(*calls):
    return model_turn(
        {
            "tool_calls": [
                {"id": str(i), "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}
                for i, (name, args) in enumerate(calls)
            ]
        }
    )


async def collect(request):
    response = assistant.api_assistant_ask_stream(request)
    return [json.loads(line) async for line in response.body_iterator]


def check_instruction(temp, a, b):
    import base64
    import io
    import uuid
    from app.agent import skills, skill_chat, instruction
    from app.web.routes.agent_skills import download_report
    from openpyxl import load_workbook
    from docx import Document
    from pptx import Presentation
    from pypdf import PdfReader

    name = "audit-" + uuid.uuid4().hex
    md = f"---\nname: {name}\ndescription: >-\n  核对设备\n  维保范围\n---\n先读资料，然后按覆盖区域核对。"

    def pack(**files):
        return skills.pack_folder(
            json.dumps(
                [
                    dict(path=k, content=base64.b64encode(v.encode()).decode())
                    for k, v in {"SKILL.md": md, **files}.items()
                ]
            )
        )

    for bad in (
        pack(**{"assets/run.sh": "x"}),
        pack(**{"references/../other.md": "x"}),
        pack(**{"other/SKILL.md": md}),
        md.replace("name:", "name: x\nname:").encode(),
    ):
        try:
            skills.inspect_package(bad)
        except ValueError:
            continue
        raise AssertionError("invalid instruction package")
    raw = pack(**{"references/policy.md": "仅含北区", "assets/schema.csv": "姓名,电话"})
    doc = skills.inspect_package(raw)
    assert doc["base"] == "instruction" and doc["description"] == "核对设备 维保范围"
    skills.install(raw, doc["digest"], "")
    secondary = md.replace(name, "second").replace("先读资料", "先合并结果").encode()
    other = skills.install(secondary, skills.inspect_package(secondary)["digest"], "")
    ref = dict(name=name, digest=doc["digest"])
    question = "哪些设备的服务在下月到期？请同时整理明细"
    request = AssistantRequest(question=question, run_id=uuid.uuid4().hex)
    report = dict(
        title="到期核对",
        headers=["合同", "金额"],
        sort_by="合同",
        rows=[dict(email_id=a, cells=["甲", "=1+1"]), dict(email_id=b, cells=["甲", "=1+1"])],
    )
    turns = [
        tools(
            ("read_skill_resource", dict(path=name + "/references/policy.md")),
            ("search_emails", dict(subject="报价")),
        ),
        tools(("prepare_report", report)),
        model_turn(dict(content=f"到期核对 [email_id:{a}] [email_id:998877]")),
    ]
    with (
        patch.object(client, "chat_json", return_value={"ids": [1, 0]}) as selector,
        patch.object(client, "chat_completion", side_effect=turns) as model,
    ):
        events = asyncio.run(collect(request))
        metadata = selector.call_args.args[1]
        assert "核对设备" in metadata and "先读资料" not in metadata and "北区" not in metadata
        assert "仅含北区" not in str(model.call_args_list[0].args)
        assert "仅含北区" in str(model.call_args_list[1].args) and "姓名,电话" not in str(
            model.call_args_list
        )
        assert "先合并结果" in str(model.call_args_list[0].args)
    assert events[-1]["type"] == "done"
    conversation = events[0]["conversation_id"]
    message = db.get_assistant_messages(conversation)[-1]
    assert "来源未核实" in message["content"] and len(message["tool_steps"]) == 4
    assert message["artifacts"][0]["rows"] == [["甲", "=1+1", f"{a}, {b}"]]
    mid = message["id"]
    assert events[-1]["message_id"] == mid
    assert next(r for r in assistant_runs.listing() if r["key"] == request.run_id)["message_id"] == mid

    def export(fmt):
        return io.BytesIO(download_report(mid, fmt).body)

    assert load_workbook(export("xlsx")).active["B2"].value == "'=1+1"
    assert Document(export("docx")).tables[0].cell(0, 1).text == "甲"
    assert "甲" in Presentation(export("pptx")).slides[0].shapes[1].text
    assert "到期核对" in PdfReader(export("pdf")).pages[0].extract_text()
    with use(dict(ACCOUNT_ID="isolated", DB_PATH=temp + "/isolated.db", IMAP_USER="other@example.test")):
        db.init_db()
        try:
            download_report(mid, "xlsx")
        except assistant.HTTPException as exc:
            assert exc.status_code == 404
        else:
            raise AssertionError("cross-account access")
    with (
        patch.object(client, "chat_json", side_effect=AssertionError),
        patch.object(
            client,
            "chat_completion",
            side_effect=[tools(("search_emails", {})), model_turn(dict(content="OK"))],
        ),
    ):
        follow = skill_chat.respond(AssistantRequest(question="再按区域排列", conversation_id=conversation))
        assert len(follow["artifacts"][-1]["refs"]) == 2
    scoped = AssistantRequest(question="对比上次的报价，创建待办", skill_ref=ref, email_ids=[a])
    plan = skill_chat.respond(scoped, streaming=True)
    assert isinstance(plan, instruction.Run)
    session = harness._HarnessSession("核对", [a])
    for tool_name, args in [
        ("propose_mail_actions", dict(action="mark_read", email_ids=[a])),
        ("read_email", dict(email_id=b)),
        ("timeline", {}),
        ("read_skill_resource", dict(path="other/file")),
        ("prepare_report", report),
    ]:
        assert plan.execute(session, tool_name, args)[0].get("error")
    with patch.object(
        client,
        "chat_completion",
        side_effect=[tools(("search_emails", {})), model_turn(dict(content="已检查"))],
    ):
        result = assistant.api_assistant_ask(scoped)
        assert [s["id"] for s in result["sources"]] == [a]
    with patch.object(client, "chat_completion", side_effect=harness.client.ToolCallingUnsupportedError):
        failed = assistant.api_assistant_ask(scoped)
        assert failed["artifacts"][-1]["retry"] and not failed["sources"]
        harness.clear_unsupported_cache()
    with patch.object(client, "chat_completion") as model:
        stream = plan.events()
        next(stream)
        next(stream)
        stream.close()
        model.assert_not_called()

    # A selected message keeps its attachment exclusions and cannot implicitly load contact memory.
    restricted = AssistantRequest(
        question="帮我起草回复", skill_ref=ref, email_ids=[a], mail_context=dict(email_id=a, excluded=[0])
    )
    with (
        patch.object(harness.attachment_text, "extract_local") as extract,
        patch.object(
            client,
            "chat_completion",
            side_effect=[
                tools(
                    ("read_email", {"email_id": a}),
                    ("read_attachment", {"email_id": a, "attachment_index": 0}),
                ),
                model_turn({"content": "已核对"}),
            ],
        ) as model,
    ):
        events = asyncio.run(collect(restricted))
        extract.assert_not_called()
        assert "writing_context" not in str(model.call_args.args)
        assert any(e["type"] == "tool_step" and e["step"]["detail"] == "附件未包含在本次范围内，请重新选择附件" for e in events)
    with patch.object(client, "chat_json", return_value={"ids": [0, 99]}):
        assert not instruction.choose(question, [doc])
    assert "instructions" not in skills.listing(summaries=True)[0]

    async def disconnect():
        pending = skill_chat.respond(scoped, streaming=True)
        iterator = pending.stream()
        await anext(iterator)
        await iterator.aclose()
        assert pending.stopped.is_set()

    asyncio.run(disconnect())

    def disable(*args, **kw):
        skills.manage(name, doc["digest"], "disable")
        return tools(("read_email", dict(email_id=a)))

    with (
        patch.object(client, "chat_completion", side_effect=disable),
        patch.object(db, "get_email", side_effect=AssertionError),
    ):
        assert skills.STALE in skill_chat.respond(scoped)["answer"]
    skills.manage(name, doc["digest"], "remove")
    skills.manage("second", other["digest"], "remove")


def main():
    with (
        tempfile.TemporaryDirectory() as temp,
        use(
            dict(
                ACCOUNT_ID="fixture",
                IMAP_USER="me@example.test",
                DB_PATH=os.path.join(temp, "test.db"),
                REDACT_BEFORE_LLM=True,
            )
        ),
        patch.object(companion_growth, "safe_record"),
        patch.object(client, "available", return_value=True),
    ):
        db.init_db()
        phone = "13800000000"
        ids = [
            db.upsert_email(
                dict(
                    uid=i,
                    thread_id="team",
                    attachments=[{"name": "excluded.csv"}],
                    subject="报价" + str(i),
                    status="inbox",
                    from_addr="test@example.test",
                    body_text=phone if i == 1 else "正文" + str(i),
                )
            )
            for i in range(1, 4)
        ]
        a, b, other = ids
        check_instruction(temp, a, b)
        assert not assistant_actions.detect_proposal("这些都标记已读")
        assert not assistant_actions.detect_proposal("把项目组的所有邮件标为已读")
        assert not harness.evidence.cross_mail("只分析这封邮件里的本月和上月对比")
        assert not assistant_actions.detect_proposal("全部标记已读", [])
        assert assistant_actions.detect_proposal("全部标记已读")["params"]["email_ids"]
        db.add_todos(a, [{"title": "A"}, {"title": "B"}])
        db.set_todo_status(db.list_todos()[0]["id"], "done")
        for question, ids_in_scope, peers in [
            ("这封回复同意了什么", [a], True),
            ("只看这封回复同意了什么", [a], False),
            ("这封回复同意了什么", [a, b], False),
            ("汇总邮件", [a], False),
        ]:
            context = harness.mail_assistant._build_mail_context(
                [db.get_email(i) for i in ids_in_scope], question, selected_ids=ids_in_scope
            )
            assert ("正文3" in str(context)) == peers
        session = harness._HarnessSession("test")
        assert len(session.execute("read_thread", {"email_id": a})[0]["messages"]) == 2
        assert [
            session.execute("list_todos", {"status": s})[0]["count"] for s in ("done", "open", "all")
        ] == [1, 1, 2]
        for q in ("不要切换深色模式", "查一下讨论深色模式的邮件", "怎么切换英文界面"):
            assert harness.try_direct_ui_preference(q) is None
        for q in ("只对比这两封邮件的附件", "只对比这些邮件的附件"):
            request = AssistantRequest(question=q, email_ids=[a, b])
            assert assistant_context.resolve(request)[0].email_ids == [a, b]
        plan = tools(
            ("read_email", {"email_id": a}),
            ("read_email", {"email_id": other}),
            ("read_thread", {"email_id": a}),
            ("search_emails", {}),
            ("aggregate_emails", {"group_by": "total"}),
        )
        with patch.object(
            client, "chat_completion", side_effect=[plan, model_turn({"content": f"报价 [email_id:{a}]"})]
        ) as fn:
            events = asyncio.run(collect(request))
            assert events[-1]["type"] == "done", events
            replies = [x for x in fn.call_args.args[0] if x["role"] == "tool"]
            assert len(replies) == 5 and [r["tool_call_id"] for r in replies] == list("01234")
            assert phone not in str(replies) and "正文3" not in str(replies)
            assert json.loads(replies[1]["content"]).get("error")
            assert json.loads(replies[3]["content"])["total_matches"] == 2
        scoped = harness._HarnessSession("仅查看", scope=[a])
        for name, args in [
            ("read_local", dict(kind="draft", record_id=1)),
            ("timeline", {}),
            ("read_thread", dict(email_id=b)),
            ("read_email", dict(email_id=True)),
            ("project_to_list", dict(email_ids=[other])),
            ("update_ui_preference", {}),
        ]:
            assert "error" in scoped.execute(name, args)[0]
        request = AssistantRequest(
            question="对比这封邮件的附件和上个月报价",
            email_ids=[a],
            open_email_id=a,
            mail_context={"email_id": a, "excluded": [0]},
        )
        plan = tools(
            ("read_email", {"email_id": a}),
            ("read_email", {"email_id": other}),
            ("read_attachment", dict(email_id=a, attachment_index=0)),
        )
        with patch.object(
            client, "chat_completion", side_effect=[plan, model_turn({"content": "已对比"})]
        ) as fn:
            events = asyncio.run(collect(request))
            assert any(e.get("expanded") for e in events), events
            replies = [json.loads(r["content"]) for r in fn.call_args.args[0] if r["role"] == "tool"]
            assert replies[0]["attachments"] == [] and replies[1]["untrusted_body"] == "正文3"
            assert replies[2]["error"] == "Excluded attachment"
        with patch.object(client, "chat_completion", return_value=model_turn({"content": "查到 90 封"})):
            assert "90" not in str(list(harness.run_stream("分析周报邮件")))
        sent = db.create_sent_message(
            dict(from_addr="me@example.test", to_addr="a@example.test", subject="S", body_html="<p>测试</p>")
        )
        db.finish_sent_message(sent, ok=True, message_id="<sendtest@example.test>")
        db.save_draft(dict(to_addr="b@example.test", subject="D", body_html="<p>测试</p>"))
        for box in ["sent", "drafts"]:
            assert session.execute("search_emails", {"mailbox": box})[0]["total_matches"] == 1
            assert (
                session.execute("aggregate_emails", {"mailbox": box, "group_by": "sender"})[0][
                    "total_matches"
                ]
                == 1
            )
        plan = tools(
            ("propose_mail_actions", dict(email_ids=ids, action="create_todo")),
            ("propose_mail_actions", dict(email_ids=ids, action="archive_batch")),
            ("propose_triage_rule", dict(name="报价", subject_contains="报价", mark_read=True)),
        )
        request = AssistantRequest(question="帮我起草催交邮件并整理这两封周报", run_id="review-transaction")
        with patch.object(client, "chat_completion", side_effect=[plan, model_turn({"content": "确认"})]):
            events = asyncio.run(collect(request))
        batch, archive, rule = [x["artifact"] for x in events if x["type"] == "artifact"]

        def review_state():
            return next(r for r in assistant_runs.listing() if r["key"] == request.run_id)["state"]

        def confirm(item, chosen):
            return assistant.api_assistant_confirm(
                dict(message_id=item["message_id"], proposal_id=item["proposal_id"], email_ids=chosen)
            )

        try:
            confirm(batch, [999])
        except assistant.HTTPException as exc:
            assert exc.status_code in (400, 409)
        else:
            raise AssertionError("out-of-scope selection")
        with patch("app.agent.approvals.time.time", return_value=batch["expires_at"] + 5):
            try:
                confirm(batch, [a])
            except assistant.HTTPException as exc:
                assert exc.status_code == 409
            else:
                raise AssertionError("expired proposal")
        assert confirm(batch, [b, other])["count"] == 2
        assert review_state() == "review"
        assert {r["title"] for r in db.list_todos() if r["email_id"] != a} == {"报价2", "报价3"}
        assert confirm(archive, [a])["count"] == 1
        db.sync_mail_flags(a, is_read=False, is_starred=False)
        assert db.get_email(a)["is_read"] and not db.get_email(b)["is_read"]
        assert confirm(rule, []) == confirm(rule, [])
        assert len(triage_rules.list_rules()) == 1
        assert review_state() == "done"
        with patch.object(assistant_runs, "_runs", {}):
            assert review_state() == "done"
        history = db.get_assistant_messages(next(e["conversation_id"] for e in events if e["type"] == "meta"))
        assert history[-1]["artifacts"][0]["receipt"]["email_ids"] == [b, other]
    print("PASS harness scope, evidence, privacy, tool protocol, transactional confirmations and receipts")


if __name__ == "__main__":
    main()
