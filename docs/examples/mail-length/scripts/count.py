"""Count only the exported copies. Never include email contents in the output."""
import csv
import json
import os
from pathlib import Path

root = Path(os.environ["MAILAI_INPUT_DIR"])
messages = json.loads((root / "emails.json").read_text("utf-8"))
target = Path(os.environ["MAILAI_OUTPUT_DIR"]) / "邮件字数统计.csv"
with target.open("w", encoding="utf-8-sig", newline="") as stream:
    rows = csv.writer(stream)
    rows.writerow(["邮件编号", "正文字符数", "导出附件数"])
    for message in messages:
        body = Path(message["body_path"]).read_text("utf-8")
        rows.writerow([int(message["id"]), len(body), len(message["attachments"])])
print(f"已统计 {len(messages)} 封邮件。")
