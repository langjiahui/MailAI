"""Offline regressions for counts, selections and dates beyond the first result page."""

import json
import re
import sys
import tempfile
from datetime import date, datetime, time, timedelta, timezone
from email.message import EmailMessage
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import assistant_actions, assistant_context, assistant_harness, assistant_search, db
from app import mail_assistant, mail_calendar, periodic_briefing, secretary, sent_followups
from app import remote_briefing, system_settings
from app.account_context import use
from app.agent import evidence, reports, workiq
from app.llm import client
from app.web.schemas import AssistantRequest


def check_selection(ids):
    selected = list(reversed(ids[:45]))
    cid = db.create_assistant_conversation("索引顺序")
    db.add_assistant_message(cid, "assistant", "参考", sources=[dict(id=i) for i in selected])
    for text, scope, expected in (
        ("只看第21封", None, [selected[20]]),
        ("第二十一封说了什么", selected, [selected[20]]),
        ("第二封", selected[:1], []),
        ("第46封", selected, []),
        ("第0封", None, []),
    ):
        payload = AssistantRequest(question=text, conversation_id=cid, email_ids=scope)
        assert assistant_context.resolve(payload)[0].email_ids == expected, text
        assert assistant_context.skill_scope(payload).email_ids == expected, text
    assert mail_assistant._sources("第21封", None) == []
    req = AssistantRequest(question="总结这些邮件", email_ids=selected)
    resolved, context = assistant_context.resolve(req)
    assert resolved.email_ids == selected
    batches = []

    def summarize(messages, **kwargs):
        refs = re.findall(r"\[email_id:(\d+)\]", messages[1]["content"])
        if "合并各组" not in messages[0]["content"]:
            batches.append(list(map(int, refs)))
        return dict(choices=[dict(message=dict(content=f"项目进度 [email_id:{refs[-1]}]"))])

    with patch.object(client, "available", return_value=True), patch.object(client, "chat_completion", summarize):
        assert not assistant_harness.should_use_harness(resolved, context)
        for streaming in (False, True):
            batches.clear()
            if streaming:
                result = dict(mail_assistant.ask_stream(req.question, email_ids=selected))
                text = result["delta"]
            else:
                result = mail_assistant.ask(req.question, email_ids=selected)
                text = result["answer"]
            assert "45 封" in text and "search" not in result
            assert [len(batch) for batch in batches] == [12, 12, 12, 9], batches
            assert sorted(sum(batches, [])) == sorted(selected)
            assert result["sources"][0]["id"] == max(selected)
    assert "45 封" in mail_assistant.ask("这些邮件有多少封", email_ids=selected)["answer"]
    local = mail_assistant.ask(req.question, email_ids=selected)
    assert "摘录" in local["answer"] and "45 封" in local["answer"]
    proposal = assistant_actions.detect_proposal("全部标记为已读", ids)
    assert len(proposal["params"]["email_ids"]) == 200 and "仍有" in proposal["summary"]


def check_batches(ids):
    rows = [dict(subject="进度", date="", email_id=i, excerpt="进展", files=[]) for i in ids[:45]]
    with patch.object(client, "chat_json", return_value=dict(points=[dict(text="结论", sources=[1])])) as model:
        points = reports.analyze("project", rows, None)
        assert [p["ids"][0] for p in points] == [ids[0], ids[20], ids[40]]
        assert [len(json.loads(call.args[1])) for call in model.call_args_list] == [20, 20, 5]
        model.return_value = dict(points=[dict(text="错误引用", sources=[6])])
        try:
            reports.analyze("project", rows, None)
        except ValueError:
            pass
        else:
            raise AssertionError("last batch must reject references outside its five messages")
    with db.conn() as c:
        c.execute("UPDATE emails SET thread_id='chain' WHERE id <= ?", (ids[44],))
    session = assistant_harness._HarnessSession("查看往来")
    thread, _ = session._read_thread(dict(email_id=ids[0]))
    assert thread["count"] == 44 and thread["returned"] == 10 and thread["truncated"]
    session = assistant_harness._HarnessSession("查看往来", scope=ids[:2])
    thread, _ = session._read_thread(dict(email_id=ids[0]))
    assert thread["count"] == 1 and thread["messages"][0]["email_id"] == ids[1]
    page, _ = session._search_emails(dict(limit=1))
    assert page["next_offset"] == 1
    page = dict(emails=[dict(email_id=i, subject="x" * 100) for i in ids[:20]], returned=20, offset=20)
    shown = json.loads(evidence.safe_result(page, 600))
    assert shown["truncated"] and 0 < shown["returned"] < 20
    assert shown["next_offset"] == 20 + len(shown["emails"])


def check_stats():
    for text, expected in (("总结本周邮件", 1205), ("汇总本周收到的合同邮件", 27), ("帮我总结一下本周的未读邮件", 1205)):
        _, context = assistant_context.resolve(AssistantRequest(question=text))
        scope = context["summary_scope"]
        result = mail_assistant.ask(text, search_context=dict(scope, action="summarize_results"))
        assert result["search"]["total_matches"] == expected, result
    for query in ("本周合同邮件按发件人统计", "本周有多少封合同邮件", "合同邮件按天统计", "合同邮件按分类统计"):
        result = mail_assistant.ask(query, search_mode=True)
        snapshot = result["search"]
        assert snapshot["total_matches"] == 27 and len(result["sources"]) == 20, snapshot
        assert snapshot["criteria"]["terms"] == ["合同"]
        if "统计" in query:
            assert snapshot["ranking"][0]["count"] == 27
    cid = db.create_assistant_conversation("日期筛选")
    run = assistant_search.create(cid, snapshot)
    assistant_search.finish(run["id"], db.add_assistant_message(cid, "assistant", result["answer"], sources=result["sources"]))
    request = AssistantRequest(question="第21封说了什么", conversation_id=cid, search_run_id=run["id"], search_mode=True)
    tail = result["sources"][-1]
    page, _ = assistant_search.more_results(run["id"], tail["date"], tail["id"])
    assert page[0]["id"] != 21
    assert assistant_context.resolve(request)[0].email_ids == [page[0]["id"]]
    assert assistant_context.resolve(request.model_copy(update={"email_ids": [21]}))[0].email_ids == []
    context = assistant_search.prepare(run["id"], cid, "show_results")
    followup = mail_assistant.ask("列出这些邮件", search_mode=True, search_context=context)
    assert followup["search"]["total_matches"] == 27
    with db.conn() as con:
        con.execute("INSERT INTO emails(uid,date,status,subject) VALUES(1500,?,'inbox','合同')", (str(date.today()),))
    assert assistant_context.resolve(request)[0].email_ids == []
    with db.conn() as con:
        con.execute("DELETE FROM emails WHERE uid=1500")
        con.execute("UPDATE emails SET is_read=1 WHERE id=1")
    assert assistant_context.resolve(request)[0].email_ids == []
    with db.conn() as con:
        con.execute("UPDATE emails SET is_read=0 WHERE id=1")
    assert not workiq.matches("本周合同邮件谁给我发的邮件最多", [dict(base="workiq", name=workiq.STATS)])
    report = periodic_briefing.collect_summary()
    assert report["metrics"]["received_count"] == 1205, report["metrics"]
    brief = secretary.briefing()
    assert brief["scanned"] == 300 and brief["truncated"]
    assert any("1205 封" in item["label"] for item in brief["opportunities"]), brief["opportunities"]
    assert not any(item["kind"] == "cleanup" for item in brief["opportunities"])
    session = assistant_harness._HarnessSession("查找")
    contacts, _ = session._lookup_contact({"query": "example.test"})
    assert contacts["count"] == 1179 and contacts["truncated"] and contacts["returned"] == 20
    files = assistant_harness._compact_email_row(
        dict(id=1, attachments=[dict(name=str(i)) for i in range(14)]), {1: [0]}
    )
    assert files["attachment_count"] == 13 and files["attachments_truncated"]
    assert files["attachments"][-1]["index"] == 12


def check_mailboxes(root, ids):
    registry = dict(accounts={
        "a": dict(db_path=str(root / "db"), user="a@test"),
        "gone": dict(db_path=str(root / "missing"), user="b@test"),
        "hidden": dict(db_path=str(root / "db"), user="c@test", visible=False),
    })
    with patch.object(system_settings, "_load_registry", return_value=registry):
        result = mail_assistant.ask("所有收件箱本周有多少封合同邮件", search_mode=True)
        summary = result["search"]["account_summary"]
        assert summary["total"] == 27 and summary["unavailable"] == 1 and len(summary["accounts"]) == 1
        assert "尚未核实总数" in result["answer"]
        unified = system_settings.list_unified_inbox(days=7, limit=3)
        assert len(unified) == 3 and all("_sort_at" not in row for row in unified)
    assert db.stats_today()["today"] == 1205
    assert db.daily_trend()[str(date.today())]["clean"] == 1205
    assert db.stats_range()["total"] == 1205
    with db.conn() as c:
        c.execute("UPDATE emails SET is_read=(id>?), priority='高' WHERE id>0", (ids[0],))
        c.execute("UPDATE emails SET score=75 WHERE id<=?", (ids[26],))
        c.execute("UPDATE emails SET reviewed=1 WHERE id=?", (ids[0],))
    risk = mail_assistant.ask("今天有多少封高风险邮件")
    assert "26 封" in risk["answer"] and len(risk["sources"]) == 20
    important = dict(mail_assistant.ask_stream("本周重要邮件有多少封"))
    assert "1205 封" in important["delta"] and len(important["sources"]) == 20
    rows, totals, _ = remote_briefing.mail_window(latest=True, unread_only=True)
    assert totals["total"] == 1 and rows[0]["id"] == ids[0]
    assert mail_assistant.ask("收件箱里还有几封未读邮件", search_mode=True)["search"]["total_matches"] == 1
    assert remote_briefing.mail_window(start=f"{date.today()}T00:00:00")[1]["total"] == 1205


def check_calendar(root, ids):
    today = date.today()
    message = EmailMessage()
    message.set_content("Meeting")
    blocks = [
        f"BEGIN:VEVENT\nUID:{i}\nSUMMARY:meeting-{i}\nDTSTART;VALUE=DATE:{day:%Y%m%d}\nEND:VEVENT"
        for i, day in enumerate([today - timedelta(days=90)] * 30 + [today])
    ]
    message.add_attachment("\n".join(blocks), subtype="calendar", filename="meeting.ics")
    path = root / "meeting.eml"
    path.write_bytes(message.as_bytes())
    with db.conn() as c:
        c.execute("UPDATE emails SET attachments=? WHERE id<=?", (json.dumps([dict(name="meeting.ics")]), ids[40]))
        c.execute("UPDATE emails SET raw_path=? WHERE id=?", (str(path), ids[0]))
        c.execute("INSERT INTO todos(title,deadline) VALUES('older task',?)", (str(today),))
        c.executemany("INSERT INTO todos(title,deadline,status) VALUES('done',?,'done')", [(str(today),)] * 501)
        c.executemany(
            "INSERT INTO sent_messages(message_id,from_addr,to_addr,subject,body_html,status,created_at,sent_at) "
            "VALUES(?, 'a@test','b@test','sent','hello','sent',?,?)",
            [(str(i), str(today), str(today)) for i in range(605)],
        )
        c.execute("INSERT INTO sent_followups(sent_id,at,created_at) SELECT id,?,? FROM sent_messages WHERE id<=205",
                  (str(today), str(today)))
    result = mail_calendar.timeline(today=today)
    titles = {item["title"] for item in result["items"]}
    assert {"meeting-30", "older task"} <= titles, titles
    assert len(sent_followups.items(refresh_state=False)) == 205
    metrics = periodic_briefing.collect_summary()["metrics"]
    assert metrics["sent_count"] == 605 and metrics["followups_waiting_count"] == 205, metrics
    session = assistant_harness._HarnessSession("跟进")
    for payload, _ in (session._timeline({}), session._followups({})):
        assert payload["truncated"] and len(payload["items"]) == payload["returned"] == 30


def main():
    with tempfile.TemporaryDirectory() as folder, patch.object(client, "available", return_value=False):
        root = Path(folder)
        with use(dict(ACCOUNT_ID="coverage", DB_PATH=str(root / "db"), DATA_DIR=folder, IMAP_USER="me@test")):
            db.init_db()
            stamp = datetime.combine(date.today(), time(0, 5)).astimezone(timezone.utc).isoformat()
            assert mail_assistant._qualified_rows("今天", [dict(date=stamp)])
            with db.conn() as c:
                c.executemany(
                    "INSERT INTO emails(uid,date,status,verdict,subject,from_addr,category,priority,is_read) "
                    "VALUES(?,?,'inbox','clean',?,?,'其他','低',0)",
                    [(i, stamp, "合同" if i < 28 else "例会", f"{max(27,i)}@example.test") for i in range(1, 1206)],
                )
                ids = [row[0] for row in c.execute("SELECT id FROM emails ORDER BY id")]
            check_selection(ids)
            check_batches(ids)
            check_stats()
            check_calendar(root, ids)
            check_mailboxes(root, ids)
    print("PASS mailbox coverage across selected mail, search, briefing, calendar and tools")


if __name__ == "__main__":
    main()
