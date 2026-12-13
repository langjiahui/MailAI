"""Deterministic local schedules. Never send notifications or make network requests."""

import json
import sys
import tempfile
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import assistant_context, companion_growth, db, work_memory
from app.web.schemas import AssistantRequest
from app.web.routes import assistant
from app.account_context import use
from app.agent import outcomes, recurring, reports, skill_exports, skill_runs, skills, tasks, skill_chat


def reject(fn, *args, **kwargs):
    try:
        fn(*args, **kwargs)
    except ValueError:
        return
    raise AssertionError("Expected schedule rejection")


def slot(key):
    return datetime.fromisoformat(tasks.get(key)["plan"]["slot"])


def main():
    with (
        tempfile.TemporaryDirectory() as root,
        use(dict(ACCOUNT_ID="demo", DB_PATH=root + "/a.db", IMAP_USER="demo@example.test")),
        patch.object(companion_growth, "safe_record"),
        patch("app.task_notifications.deliver") as notify,
        patch.object(reports.client, "chat_json") as model,
    ):
        db.init_db()
        plan = dict(mode="local", day=4, time="17:30", confirmed=True)
        data = dict(skill="weekly", keyword="项目", start="2020-01-01", schedule=plan)
        for change in [dict(day=7), dict(confirmed=False), dict(mode="native")]:
            reject(tasks.create, dict(data, schedule=dict(plan, **change)))
        reject(tasks.create, dict(data, end="2020-01-02"))
        assert not tasks.listing()
        task = tasks.create(data)
        key = task["id"]
        first = slot(key)
        assert first.weekday() == 4 and first.strftime("%H:%M") == "17:30"
        recurring.run_one(key, first - timedelta(seconds=1))
        assert not notify.called
        latest = first + timedelta(days=14)
        with db.conn() as c:
            c.executemany(
                "INSERT INTO emails(uid,subject,date,status,body_text) VALUES(?,'项目',?,'inbox','进展')",
                [(n, str(latest.date())) for n in range(1, 306)] + [(306, str(first.date()))],
            )
        db.init_db()
        recurring.run_one(key, latest)
        recurring.run_one(key, latest)
        assert notify.call_count == 1 and notify.call_args.args[2]["accountId"] == "demo"
        assert not model.called and slot(key) == latest + timedelta(days=7)
        result, = outcomes.listing("项目")["items"]
        assert result["cid"] == tasks.get(key)["plan"]["conversation_id"]
        card = skill_exports.load(result["mid"])
        assert card["rows"][0][1] == "305" and len(card["scope"]) == 305
        assert assistant_context._scoped_history(result["cid"], card["scope"])[1]["content"].startswith("已收到")
        assert not assistant_context._scoped_history(result["cid"], card["scope"][:-1])
        with use(dict(ACCOUNT_ID="other", DB_PATH=root + "/b.db")):
            db.init_db()
            assert not outcomes.listing()["items"] and not tasks.listing()
            recurring.run_one(key, latest)
        # The original message must continue to anchor follow-ups even when a
        # newer report about the very same emails is present in that conversation.
        db.add_assistant_message(result["cid"], "assistant", "新报告", harness_meta=dict(
            artifacts=[dict(card, rows=[["另一份", "1", ""]])]))
        assert "305" in assistant_context._scoped_history(result["cid"], card["scope"], result["mid"])[1]["content"]
        assert not assistant_context._scoped_history(result["cid"], card["scope"][:-1], result["mid"])
        link = dict(report_id=result["mid"])
        for _ in range(7):
            db.add_assistant_message(result["cid"], "user", "追问", harness_meta=link)
            db.add_assistant_message(result["cid"], "assistant", "部分引用", [{"id": card["scope"][0]}], harness_meta=link)
        history = assistant_context._scoped_history(result["cid"], card["scope"], result["mid"])
        assert len(history) == 2 and "305" in history[1]["content"]
        assert not assistant_context._scoped_history(result["cid"], card["scope"][:-1], result["mid"])
        claimed = recurring._claim(key, slot(key))
        task = tasks.change(key, tasks.get(key)["revision"], "pause")
        reject(recurring._renew, claimed)
        assert not task["plan"]
        daily = dict(data, schedule=dict(plan, day=-1, mode="ai"))
        with patch.object(recurring.system_settings, "_current_model_verified", return_value=False):
            reject(tasks.create, daily)
        with patch.object(recurring.system_settings, "_current_model_verified", return_value=True):
            ai = tasks.create(daily)
            aid = ai["id"]
            when = slot(aid)
            with db.conn() as c:
                c.execute("INSERT INTO emails(uid,subject,date,status,body_text) VALUES(500,'项目',?,'inbox','进展')",
                          (str(when.date()),))
                c.execute("INSERT INTO emails(uid,subject,date,status,is_read) VALUES(501,'天气',?,'inbox',0)",
                          (str(when.date()),))
            model.return_value = dict(points=[dict(text="项目完成", sources=[1])])
            # Changing global settings cannot redirect an in-flight model retry.
            pinned = recurring.config.LLM_BASE_URL
            def check_endpoint(*args, **kwargs):
                with patch.dict(vars(recurring.config), {"LLM_BASE_URL": "https://changed.example.test"}):
                    assert recurring.config.LLM_BASE_URL == pinned
                with db.conn() as c:
                    c.execute("UPDATE emails SET is_read=1 WHERE uid=501")
                return model.return_value
            model.side_effect = check_endpoint
            recurring.run_one(aid, when)
            assert model.call_count == 1 and slot(aid) == when + timedelta(days=1)
            ai = tasks.get(aid)
            assert ai["plan"]["state"] == "ready"
            with patch.object(recurring.config, "LLM_MODEL", "other-model"):
                second = slot(aid)
                recurring.run_one(aid, second)
                assert tasks.get(aid)["plan"]["state"] == "retry"
                recurring.run_one(aid, second + timedelta(minutes=5))
                assert tasks.get(aid)["plan"]["state"] == "failed" and model.call_count == 1
                reject(tasks.change, aid, ai["revision"], "retry")
                ai = tasks.change(aid, ai["revision"], "pause")
                reject(tasks.change, aid, ai["revision"], "resume")
            retry_task = tasks.create(daily)
            rid = retry_task["id"]
            def edit_source(*args, **kwargs):
                with db.conn() as c:
                    c.execute("UPDATE emails SET body_text=body_text||'补' WHERE uid=500")
                return model.return_value
            model.side_effect = edit_source
            recurring.run_one(rid, when)
            assert tasks.get(rid)["plan"]["state"] == "retry"
            recurring.run_one(rid, when + timedelta(minutes=6))
            assert tasks.get(rid)["plan"]["state"] == "failed"
            model.side_effect = None
            tasks.change(rid, retry_task["revision"], "retry")
            reject(tasks.change, rid, retry_task["revision"], "retry")
            recurring.run_one(rid, when + timedelta(minutes=7))
            completed = tasks.get(rid)
            assert completed["plan"]["state"] == "ready"
            runs = completed["runs"]
            assert [(r["state"], r["reason"]) for r in runs] == [
                ("ready", ""), ("failed", "changed"), ("retry", "changed")]
            assert runs[0]["conversation_id"] == completed["plan"]["conversation_id"]
            assert runs[0]["mid"] and runs[0]["scanned"] and not runs[1]["mid"]
            assert len({r["slot"] for r in runs}) == 1
        with db.conn() as c:
            c.execute("UPDATE emails SET is_read=1")
            c.execute("UPDATE emails SET is_read=0 WHERE uid=500")
            c.execute("UPDATE emails SET subject='未读' WHERE uid=501")
        unread = tasks.create(dict(data, keyword="", skill="unread", schedule=dict(plan, day=-1)))
        assert unread["result"]["total"] == 1 and unread["result"]["rows"][0]["subject"] == "项目"
        before = model.call_count
        recurring.run_one(unread["id"], slot(unread["id"]))
        receipt = outcomes.listing("未读邮件统计")["items"][0]
        assert skill_exports.load(receipt["mid"])["rows"][0][1] == "1" and model.call_count == before
        # A one-mail report automatically acquires mail context on follow-up.
        scope = skill_exports.load(receipt["mid"])["scope"]
        question = AssistantRequest(question="这份报告反映了什么？", conversation_id=receipt["cid"],
                                    email_ids=scope, report_message_id=receipt["mid"])
        answer = dict(answer="测试追问", sources=[dict(id=scope[0])])
        with patch.object(assistant.mail_assistant, "ask", return_value=answer):
            assert assistant.api_assistant_ask(question)["mail_context"]["email_id"] == scope[0]
        turns = assistant_context._scoped_history(receipt["cid"], scope, receipt["mid"])
        assert len(turns) == 4 and turns[-1]["content"] == answer["answer"]
        digest = next(sha for sha, version in skills.WEEKLY_RELEASES.items() if version == "1.10.0")
        with db.conn() as c:
            c.execute("INSERT INTO agent_skills VALUES(?,?,?,1,?)",
                      (skills.WEEKLY, digest, json.dumps(dict(base="native", title="营销周报")), b""))
        native = dict(data, keyword="", recipe=skills.WEEKLY, recipe_digest=digest,
                      schedule=dict(plan, mode="native"))
        reject(tasks.change, key, task["revision"], "edit", data=native)
        native_task = tasks.create(native)
        nid = native_task["id"]
        when = slot(nid)
        with patch.object(skill_runs, "start_account_thread") as worker, patch.object(skill_runs, "_active", {}):
            recurring.run_one(nid, when)
            assert worker.call_count == 1
            skill_runs._active.clear()
            db.init_db()
            recurring.run_one(nid, when + timedelta(seconds=20))
            assert worker.call_count == 2
            with db.conn() as c:
                assert c.execute("SELECT count(*) FROM skill_runs WHERE state='failed'").fetchone()[0] == 1
                run = c.execute("SELECT * FROM skill_runs WHERE state='running'").fetchone()
                assert run["digest"] == digest
                options = json.loads(run["options"])
                assert options["mode"] == "both" and not options["verify"]
                assert options["week"] == str(when.date() - timedelta(days=4))
                c.execute("UPDATE skill_runs SET state='waiting' WHERE state='running'")
            recurring.run_one(nid, when + timedelta(seconds=30))
            item, = outcomes.listing("营销周报")["items"]
            assert item["state"] == "waiting" and item["cid"] == outcomes.open_run(run["id"])
            assert item["cid"] == tasks.get(nid)["plan"]["conversation_id"]
            assert db.get_assistant_messages(item["cid"])[-1]["artifacts"][0]["digest"] == digest
            # A later supplement in the same chat must never replace the chosen run.
            db.add_assistant_message(item["cid"], "assistant", "补件后",
                                     harness_meta=dict(artifacts=[outcomes.weekly_card("newer", options["week"], run["digest"])]))
            assert outcomes.listing("营销周报")["items"][0]["cid"] is None
            original = outcomes.open_run(run["id"])
            assert original != item["cid"] and original == outcomes.open_run(run["id"])
            restored = db.get_assistant_messages(original)[-1]["artifacts"][0]
            assert restored["run_id"] == run["id"] and restored["digest"] == digest
            assert len(outcomes.listing("营销周报")["items"]) == 1
            with db.conn() as c:
                skills._pause(c, skills.WEEKLY)
            assert not tasks.get(nid)["plan"]
            records = tasks.get(nid)["runs"]
            assert [r["state"] for r in records] == ["waiting", "retry"]
            assert records[0]["run_id"] == run["id"] and not records[1]["run_id"]
        # Monday-Friday is a calendar rule, not a public holiday calendar.
        weekday = dict(data, schedule=dict(plan, day=-1, weekdays=True))
        fri = datetime(2035, 1, 5, 17, 30)
        assert fri.weekday() == 4
        spec = tasks._spec(weekday)
        assert recurring._next(spec, fri) == "2035-01-08T17:30:00"
        assert recurring._next(spec, fri + timedelta(days=1)) == "2035-01-08T17:30:00"
        wkey = tasks.create(weekday)["id"]
        recurring.run_one(wkey, fri + timedelta(days=2))
        assert slot(wkey) == fri + timedelta(days=3)
        assert outcomes.preview("report-" + str(receipt["mid"]))["text"] == "未读邮件 · 1"
        reject(outcomes.preview, "report-0")
        response = skill_chat.respond(AssistantRequest(question="记住，以后项目周报先列风险和负责人", skill_only=True))
        assert response["answer"] and not response["artifacts"]
        assert work_memory.listing()["items"][0]["evidence"][0]["message_id"]
        pref, = reports.preferences()
        pref_ref = dict(id=pref["id"], revision=pref["revision"])
        personal = tasks.create(dict(data, report_preference=pref_ref))
        assert pref["preference"] not in json.dumps(personal["spec"], ensure_ascii=False)
        assert pref["preference"] in reports._personalize(personal, None)["instructions"]
        assert reports._personalize(task, None) is None
        with use(dict(ACCOUNT_ID="other", DB_PATH=root + "/b.db")):
            assert not reports.preferences() and not reports._personalize(personal, None)
            reject(outcomes.preview, "report-" + str(receipt["mid"]))
        state = work_memory.settings()
        work_memory.save_settings(False, False, state["revision"])
        assert not reports.preferences() and not reports._personalize(personal, None)
        reject(tasks.create, dict(data, report_preference=pref_ref))
        work_memory.save_settings(True, False, work_memory.settings()["revision"])
        work_memory.edit(pref["id"], "以后按项目分组", pref["revision"], None)
        assert not reports._personalize(personal, None)
        reject(tasks.create, dict(data, report_preference=pref_ref))
        general = dict(keyword="合同", base="project")
        specific = dict(keyword="采购合同", base="project")
        assert skill_chat._infer("分析采购合同", [general, specific]) == [specific]
        assert not db.list_drafts()
    print("PASS recurring local, AI and native reports, catch-up, receipts, model consent, pause and account isolation")


if __name__ == "__main__":
    main()
