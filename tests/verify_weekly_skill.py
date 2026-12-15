"""Exercise a real pinned ZIP, optionally updating from a second pinned ZIP first."""

import sys
import base64
import io
import time
import tempfile
import zipfile
from pathlib import Path
from datetime import date, timedelta
from email.message import EmailMessage
from xml.etree import ElementTree
from openpyxl import Workbook, load_workbook
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import assistant_search, db, companion_growth, mail_assistant
from app.account_context import use
from app.agent import skills, skill_runs, skill_chat
from app.web.schemas import AssistantRequest
from app.web.routes.agent_skills import Run, submit, download

START = date(2026, 11, 30)
END = START + timedelta(days=6)
VISIT_HEADER = ["营销人员", "走访日期", "客户名称", "区域", "实际走访地点"]
ROSTER = [
    ["姓名", "区域", "邮箱"],
    ["测试甲", "北区", "demo@example.test"],
    ["测试乙", "南区", "b@example.test"],
]


def book(rows):
    workbook = Workbook()
    for row in rows:
        workbook.active.append(row)
    data = io.BytesIO()
    workbook.save(data)
    return data.getvalue()


def seed_mail(root, recipient, *, include_bsms=False, uid_offset=0):
    def add(number, subject, name, rows):
        message = EmailMessage()
        message["From"] = "demo@example.test"
        message["To"] = recipient
        message["Subject"] = subject
        message.set_content("资料见附件")
        message.add_attachment(book(rows), maintype="application", subtype="octet-stream", filename=name)
        uid = uid_offset + number
        path = root / f"{uid}.eml"
        path.write_bytes(message.as_bytes())
        db.upsert_email(dict(
            uid=uid, subject=subject, date=f"2026-12-08T{number + 8:02d}:00:00+08:00",
            status="inbox", from_addr="demo@example.test", raw_path=str(path), attachments=[{"name": name}],
        ))

    if not include_bsms:
        add(1, "人员区域", "人员区域.xlsx", ROSTER)
        add(2, "营销人员周报-测试甲（11.30-12.06）", "营销人员周报-测试甲.xlsx", [
            VISIT_HEADER, ["测试甲", START, "原客户", "北区", "北京"], ["测试甲", END, "删除客户", "北区", "北京"],
        ])
        return
    add(3, "出差计划", "10月19日-12月06日出差计划.xlsx", [
        ["申请单号", "申请人姓名", "申请人工号", "出差人", "出差开始日期", "出差结束日期", "出差地点", "状态"],
        ["A1", "测试甲", "", "测试甲", START, END, "北京", "审批通过"],
    ])
    add(4, "【更正版】营销人员周报-测试甲（11.30-12.06）", "营销人员周报-测试甲.xlsx", [
        VISIT_HEADER, ["测试甲", START + timedelta(days=1), "新客户", "北区", "北京"],
    ])
    add(5, "重点项目跟踪－最终客户清单更新", "重点项目跟踪--最终客户20261208.xlsx", [
        ["项目名称", "责任人", "最终客户名称"], ["测试项目一", "测试甲", "新客户"],
    ])


def main():
    with (
        tempfile.TemporaryDirectory() as tmp,
        use(
            dict(
                ACCOUNT_ID="offline-test",
                IMAP_USER="team@example.test",
                DB_PATH=tmp + "/db.sqlite",
                RAW_DIR=tmp,
            )
        ),
        patch.object(companion_growth, "safe_record"),
    ):
        p = Path(tmp)
        db.init_db()
        package = Path(sys.argv[1]).read_bytes()
        digest = skills.inspect_package(package)["digest"]
        assert digest in skills.WEEKLY_RELEASES
        previous = ""
        if len(sys.argv) == 3:
            old_package = Path(sys.argv[2]).read_bytes()
            previous = skills.inspect_package(old_package)["digest"]
            assert previous != digest
            old = skills.install(old_package, previous, "")
            print(f"Updating {old['version']} → {skills.WEEKLY_RELEASES[digest]}")
        installed = skills.install(package, digest, previous)
        assert skills.listing() == [installed] and installed["enabled"]
        seed_mail(p, "team@example.test")

        def report(**kw):
            run_id = submit(Run(name=skills.WEEKLY, digest=digest, week=str(START), **kw))["id"]
            return wait(run_id)

        def wait(run_id):
            for _ in range(500):
                row = skill_runs.history(skills.WEEKLY)[0]
                assert row["id"] == run_id
                if row["state"] != "running" and not skill_runs._active:
                    break
                time.sleep(0.1)
            print(row["state"], row["result"].get("status"), row["result"].get("message", ""))
            assert row["state"] in ("ready", "waiting")
            return row

        def ask(question, conversation=None):
            return skill_chat.respond(
                AssistantRequest(question=question, conversation_id=conversation, skill_only=True)
            )

        assert ask("查找上周的营销周报邮件") is None
        assert ask("查找上周销售团队的周报邮件") is None
        assert ask("不用分析上周销售团队的周报") is None
        assert ask("帮我写一封邮件催交销售团队的周报") is None
        assert ask("销售团队的周报交齐了没有")["artifacts"][0]["waiting"]
        with patch.object(skill_runs, "submit", return_value={"id": "preview"}) as submit_run:
            artifact = ask("看看上周销售团队的周报交齐了没有，顺便帮我做个汇报材料")["artifacts"][0]
            assert artifact["topic"] == "response" and artifact["name"] == skills.WEEKLY
            assert submit_run.call_args.args[0]["mode"] == "both"
            assert not submit_run.call_args.args[0]["verify"]
            assert ask("帮我做一份上周销售团队的周报")["artifacts"][0]["name"] == skills.WEEKLY
        assert ask("帮我发送上周营销周报")["artifacts"] == []
        assert not skill_runs.history(skills.WEEKLY)
        con = ask("请帮我生成营销周报")["conversation_id"]
        first = ask(str(START), con)["artifacts"][0]["run_id"]
        run = wait(first)
        assert run["options"]["week"] == str(START) and not run["options"]["verify"]
        assert run["result"]["status"] == "waiting_for_bsms" and [r["role"] for r in run["outputs"]] == [
            "xlsx"
        ]
        seed_mail(p, "team@example.test", include_bsms=True)
        roster = book(ROSTER)
        response = submit(
            Run(
                name=skills.WEEKLY,
                digest=digest,
                week=str(START),
                resume=first,
                conversation_id=con,
                files={"roster": {"name": "测试人员区域.xlsx", "content": base64.b64encode(roster).decode()}},
            )
        )
        run = wait(response["artifacts"][0]["run_id"])
        assert run["state"] == "ready", run["result"]
        assert run["options"]["uploads"] == {"roster": "测试人员区域.xlsx"}
        for q in ("出差核对怎么样？", "重点客户覆盖怎么样", "取数依据呢？", "谁没交"):
            answer = ask(q, con)
            assert "本机预览" in answer["answer"] and "看完整明细" not in answer["answer"]
            assert answer["artifacts"][0]["run_id"] == run["id"]
        assert len(skill_runs.history(skills.WEEKLY)) == 2

        assert run["result"]["pages"] >= 7
        w = load_workbook(io.BytesIO(download(run["id"], "xlsx").body), read_only=True)
        records = str(list(w["营销人员周报明细数据"].values))
        assert "新客户" in records and not any(n in records for n in ["原客户", "删除客户"])
        assert "审批通过" in records and "重点客户覆盖" in w.sheetnames and "个人周报更正核对" in w.sheetnames
        with zipfile.ZipFile(io.BytesIO(download(run["id"], "pptx").body)) as z:
            assert z.testzip() is None
            slides = [name for name in z.namelist() if name.startswith("ppt/slides/slide") and name.endswith(".xml")]
            assert len(slides) == run["result"]["pages"]
            slide = ElementTree.fromstring(z.read("ppt/slides/slide1.xml"))
            assert slide.findall(".//{http://schemas.openxmlformats.org/drawingml/2006/main}t")
        print(
            "PASS",
            len(w.sheetnames),
            "sheets",
            run["result"]["pages"],
            "slides",
            list(run["result"]["notes"]),
        )
        assert run["result"]["sources"]
        assert report(mode="excel")["outputs"][0]["role"] == "xlsx"

        # Push the corrected workbook beyond the first page of a real search.
        for uid in range(6, 27):
            msg = EmailMessage()
            msg["Subject"] = f"周报格式通知 {uid}"
            msg["From"] = "notice@example.test"
            msg.set_content("请使用新版模板")
            path = p / f"{uid}.eml"
            path.write_bytes(msg.as_bytes())
            db.upsert_email(
                dict(
                    uid=uid,
                    subject=str(msg["Subject"]),
                    status="inbox",
                    date="2026-12-08T18:00:00+08:00",
                    raw_path=str(path),
                )
            )
        cid = db.create_assistant_conversation("从检索切换到营销周报")
        found = mail_assistant.ask("主题包含周报", search_mode=True)
        assert len(found["sources"]) == 20 and all("格式通知" in x["subject"] for x in found["sources"])
        search = assistant_search.create(cid, found["search"])
        assistant_search.finish(search["id"], db.add_assistant_message(cid, "assistant", found["answer"]))
        reply = skill_chat.respond(
            AssistantRequest(
                question="生成 2026-11-30 的营销周报",
                conversation_id=cid,
                search_mode=True,
                search_run_id=search["id"],
                skill_only=True,
            )
        )
        full = wait(reply["artifacts"][0]["run_id"])
        assert full["result"]["scanned"] == 26
        workbook = load_workbook(io.BytesIO(download(full["id"], "xlsx").body), read_only=True)
        details = str(list(workbook["营销人员周报明细数据"].values))
        assert "新客户" in details and "原客户" not in details
        print("PASS weekly skill includes corrected workbook outside the 20 search candidates")


if __name__ == "__main__":
    main()
