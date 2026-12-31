"""Regression checks for mailbox attachment index coverage, scope and lifecycle."""
from contextlib import closing
from email.message import EmailMessage
import io
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from openpyxl import Workbook
import xlwt

from app import attachment_search_index as index, companion_growth, db, mail_merge, parser
from app.account_context import use


def archive(files):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, body in files.items():
            zf.writestr(name, body)
    return output.getvalue()


class AttachmentIndex(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(use(dict(ACCOUNT_ID="index-test", DATA_DIR=str(self.root),
                                   DB_PATH=str(self.root / "mail.db"), IMAP_USER="reader@example.test")))
        self.enterContext(patch.object(companion_growth, "safe_record"))
        db.init_db()

    def mail(self, uid, *files, metadata=True):
        message = EmailMessage()
        message.set_content("请查收")
        for name, data in files:
            message.add_attachment(data, maintype="application", subtype="octet-stream", filename=name)
        path = self.root / f"{uid}.eml"
        path.write_bytes(message.as_bytes())
        return db.upsert_email(dict(uid=uid, subject=f"邮件{uid}", date="2026-11-02 08:30:00",
                                    raw_path=str(path), attachments=[
                                        dict(name=name, size=len(data)) for name, data in files
                                    ] if metadata else []))

    def test_exclusion_before_extraction_and_cache_search(self):
        eid = self.mail(1, ("skip.txt", b"token private"), ("use.txt", b"token public"))
        self.mail(2, ("other.txt", b"token"))
        with patch.object(parser, "extract_attachment", wraps=parser.extract_attachment) as extract:
            first = index.search_mailbox_attachments("token", scope=[eid], excluded={eid: [0]})
            self.assertEqual([call.args[1] for call in extract.call_args_list], [1])
            self.assertEqual(first["indexed_files"], 1)
            self.assertEqual(first["pending_emails"], 0)
            self.assertEqual(first["items"][0]["filename"], "use.txt")
            with db.conn(notify=False) as c:
                for table in ("attachment_fulltext_index", "attachment_fts"):
                    self.assertEqual(c.execute(f"SELECT count(*) FROM {table} WHERE body LIKE '%private%'").fetchone()[0], 0)
            self.assertEqual(index.warm_attachments(scope=[eid]), 1)
            self.assertEqual(index.warm_attachments(scope=[eid]), 0)
            self.assertEqual([call.args[1] for call in extract.call_args_list], [1, 0])
        cached = index.search_mailbox_attachments("private", scope=[eid], excluded={eid: [0]}, warm_limit=0)
        self.assertEqual((cached["total_hits"], cached["indexed_files"]), (0, 1))
        self.assertEqual(index.search_mailbox_attachments("token", filename="SKIP", warm_limit=0)["indexed_files"], 1)
        self.assertEqual(index.search_mailbox_attachments("token", after="2026-12-01")["indexed_files"], 0)

    def test_missing_metadata_does_not_decode_excluded_file(self):
        eid = self.mail(1, ("skip.txt", b"private"), ("use.txt", b"public"), metadata=False)
        with patch.object(parser, "_attachment_payload", wraps=parser._attachment_payload) as decode:
            result = index.search_mailbox_attachments("public", excluded={eid: [0]})
            self.assertEqual([call.args[0]["filename"] for call in decode.call_args_list], ["use.txt"])
            self.assertEqual(result["total_hits"], 1)

    def test_worker_timeout_does_not_block_next_batch(self):
        self.mail(1, ("older.txt", b"older"))
        self.mail(2, ("recent.txt", b"recent"))
        with patch.object(index, "preview_isolated", return_value={"kind": "unsupported"}):
            response = index.search_mailbox_attachments("older", warm_limit=1)
            self.assertEqual(response["pending_emails"], 2)
        self.assertEqual(index.search_mailbox_attachments("older", warm_limit=1)["total_hits"], 1)

    def test_old_mail_after_multiple_batches_and_missing_metadata(self):
        old = self.mail(1, ("archive.txt", b"oldest"), metadata=False)
        for uid in range(2, 38):
            self.mail(uid, ("data.txt", b"recent"), metadata=False)
        results = [index.search_mailbox_attachments("oldest") for _ in range(4)]
        self.assertTrue(results[0]["coverage_incomplete"])
        self.assertEqual([r["pending_emails"] for r in results], [25, 13, 1, 0])
        self.assertEqual(results[-1]["items"][0]["email_id"], old)

    def test_content_beyond_display_samples(self):
        xls, xlsx = xlwt.Workbook(), Workbook()
        sheet = xls.add_sheet("明细")
        rows = [f"record{i}" for i in range(300)]
        for i, value in enumerate(rows):
            sheet.write(i, 0, value)
            xlsx.active.append([value])
        xlsx.active.append(["a" * 501])
        old, new = io.BytesIO(), io.BytesIO()
        xls.save(old)
        xlsx.save(new)
        csv = "\n".join(rows).encode()
        docx = archive({"word/document.xml":
                        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
                        + "".join(f"<w:p><w:r><w:t>{v}</w:t></w:r></w:p>" for v in rows)
                        + "</w:body></w:document>"})
        pptx = archive({f"ppt/slides/slide{i}.xml":
                        '<a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
                        f'<a:r><a:t>{value}</a:t></a:r></a:p>' for i, value in enumerate(rows[200:240], 1)})
        zip_data = archive({"../bad.txt": "unsafe", "details/data.csv": csv})
        self.mail(1, ("book.xls", old.getvalue()), ("book.xlsx", new.getvalue()), ("rows.csv", csv),
                  ("doc.docx", docx), ("deck.pptx", pptx), ("detail.zip", zip_data))
        results = index.search_mailbox_attachments("record222")
        self.assertEqual({item["filename"] for item in results["items"]},
                         {"book.xls", "book.xlsx", "rows.csv", "doc.docx", "deck.pptx", "detail.zip"})
        self.assertTrue(next(item["partial"] for item in results["items"] if item["filename"] == "book.xlsx"))
        self.assertEqual(index.search_mailbox_attachments("unsafe", warm_limit=0)["total_hits"], 0)

    def test_late_excerpt_and_character_budget(self):
        self.mail(1, ("long.txt", b"a " * 65000 + b"visible " + b"x " * 20000 + b"beyond"))
        response = index.search_mailbox_attachments("visible")
        self.assertIn("visible", response["items"][0]["excerpts"][0])
        self.assertEqual(response["partial_files"], 1)
        self.assertEqual(index.search_mailbox_attachments("beyond")["total_hits"], 0)

    def test_refresh_invalidates_old_text_and_purge_removes_fts(self):
        eid = self.mail(1, ("sample.txt", b"before"))
        self.assertEqual(index.warm_attachments(), 1)
        self.mail(1, ("sample.txt", b"after!"))
        self.assertEqual(index.search_mailbox_attachments("before")["total_hits"], 0)
        self.assertEqual(index.search_mailbox_attachments("after")["total_hits"], 1)
        with db.conn(notify=False) as c:
            self.assertIsNone(c.execute("SELECT 1 FROM attachment_fts WHERE attachment_fts MATCH 'before'").fetchone())
            c.execute("DELETE FROM emails WHERE id=?", (eid,))
            for table in ("attachment_index_scan", "attachment_fulltext_index", "attachment_fts"):
                self.assertIsNone(c.execute(f"SELECT 1 FROM {table}").fetchone())

    def test_merge_creates_index_and_maps_fts_ids(self):
        eid = self.mail(1, ("sample.txt", b"retained"))
        index.warm_attachments()
        with db.conn(notify=False) as source, closing(sqlite3.connect(":memory:")) as target:
            target.execute("CREATE TABLE emails(id INTEGER PRIMARY KEY, attachments TEXT)")
            target.execute("INSERT INTO emails(id) VALUES(42)")
            mail_merge._relations(source, target, {eid: 42})
            self.assertEqual(target.execute("SELECT email_id FROM attachment_fulltext_index").fetchall(), [(42,)])
            self.assertEqual(target.execute(
                "SELECT email_id FROM attachment_fts WHERE attachment_fts MATCH 'retained'").fetchall(), [(42,)])
            target.execute("UPDATE emails SET attachments='[]' WHERE id=42")
            self.assertIsNone(target.execute("SELECT 1 FROM attachment_fts").fetchone())

    def test_old_cache_migrates_without_original_and_realigns_fts(self):
        with closing(sqlite3.connect(":memory:")) as c:
            c.executescript("""
                CREATE TABLE emails(id INTEGER PRIMARY KEY, attachments TEXT);
                INSERT INTO emails(id) VALUES(4);
                CREATE TABLE attachment_fulltext_index(email_id,attachment_index,digest,name,body,updated_at,
                                                      PRIMARY KEY(email_id,attachment_index));
                INSERT INTO attachment_fulltext_index VALUES(4,1,'old','text.txt','retained','2026-12-01');
                CREATE VIRTUAL TABLE attachment_fts USING fts5(email_id UNINDEXED,attachment_index UNINDEXED,name,body);
                INSERT INTO attachment_fts(rowid,email_id,attachment_index,name,body)
                    VALUES(31,4,1,'text.txt','outdated');
            """)
            index.ensure_schema(c)
            index.ensure_schema(c)
            self.assertEqual(c.execute("SELECT body,partial FROM attachment_fulltext_index").fetchall(), [("retained", 1)])
            self.assertEqual(c.execute("SELECT rowid,body FROM attachment_fts").fetchall(), [(1, "retained")])
            c.execute("DELETE FROM emails")
            self.assertIsNone(c.execute("SELECT 1 FROM attachment_fts").fetchone())


if __name__ == "__main__":
    unittest.main()
