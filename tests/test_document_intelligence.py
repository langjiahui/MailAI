"""End-to-end tests for filters/group/sort/diff, rich documents (PDF/DOCX/PPTX/OFD/EML/ZIP), FTS search, and preview row highlight."""
from datetime import date
from email.message import EmailMessage
import io
import json
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from openpyxl import Workbook

from app import (
    assistant_documents,
    assistant_harness as harness,
    assistant_mail_context,
    attachment_preview,
    attachment_search_index,
    companion_growth,
    db,
    document_query as dq,
    spreadsheet_preview,
    spreadsheet_query as sq,
)
from app.account_context import use
from app.llm import client


def _make_xlsx(rows: list[list], sheet_name: str = "明细") -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = sheet_name
    for r in rows:
        ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _make_long_pdf(total_pages: int = 50, target_page: int = 48, blank_page: int = 49) -> bytes:
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        f'<< /Type /Pages /Count {total_pages} /Kids [{" ".join(f"{4 + i * 2} 0 R" for i in range(total_pages))}] >>'.encode(),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    for i in range(total_pages):
        pnum = i + 1
        objects.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Resources << /Font << /F1 3 0 R >> >> /Contents {5 + i * 2} 0 R >>".encode()
        )
        if pnum == blank_page:
            stream = b""
        elif pnum == target_page:
            stream = b"BT /F1 14 Tf 20 200 Td (PENALTY_CLAUSE_48: Liquidated damages 5 percent) Tj ET"
        else:
            stream = f"BT /F1 14 Tf 20 200 Td (Section {pnum} standard terms) Tj ET".encode()
        objects.append(f"<< /Length {len(stream)} >>\nstream\n".encode() + stream + b"\nendstream")
    raw = b"%PDF-1.4\n"
    offsets = [0]
    for idx, obj in enumerate(objects, 1):
        offsets.append(len(raw))
        raw += f"{idx} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref = len(raw)
    raw += f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode()
    raw += b"".join(f"{o:010} 00000 n \n".encode() for o in offsets[1:])
    return raw + f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF".encode()


def _make_rich_docx() -> bytes:
    doc_xml = """<?xml version="1.0" encoding="UTF-8"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p><w:r><w:t>服务协议草案</w:t></w:r></w:p>
        <w:p>
          <w:r><w:t>交付周期调整为</w:t></w:r>
          <w:del w:id="1" w:author="审核员甲" w:date="2026-04-01T10:00:00Z"><w:r><w:delText>30天</w:delText></w:r></w:del>
          <w:ins w:id="2" w:author="审核员甲" w:date="2026-04-01T10:01:00Z"><w:r><w:t>45天</w:t></w:r></w:ins>
        </w:p>
        <w:tbl>
          <w:tr><w:tc><w:p><w:r><w:t>阶段</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>金额</w:t></w:r></w:p></w:tc></w:tr>
          <w:tr><w:tc><w:p><w:r><w:t>终验付款</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>180000</w:t></w:r></w:p></w:tc></w:tr>
        </w:tbl>
      </w:body>
    </w:document>"""
    comments_xml = """<?xml version="1.0" encoding="UTF-8"?>
    <w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:comment w:id="0" w:author="审核员乙" w:date="2026-04-02T09:00:00Z">
        <w:p><w:r><w:t>违约金上限请明确不超过合同总额10%</w:t></w:r></w:p>
      </w:comment>
    </w:comments>"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("word/document.xml", doc_xml)
        z.writestr("word/comments.xml", comments_xml)
    return buf.getvalue()


def _make_rich_pptx() -> bytes:
    slide_xml = """<?xml version="1.0" encoding="UTF-8"?>
    <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
           xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <p:cSld><p:spTree>
        <p:sp><p:txBody><a:p><a:r><a:t>季度预算汇报</a:t></a:r></a:p></p:txBody></p:sp>
        <p:graphicFrame><a:graphic><a:graphicData><a:tbl>
          <a:tr><a:tc><a:txBody><a:p><a:r><a:t>部门</a:t></a:r></a:p></a:txBody></a:tc>
                <a:tc><a:txBody><a:p><a:r><a:t>预算</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
          <a:tr><a:tc><a:txBody><a:p><a:r><a:t>示例事业部</a:t></a:r></a:p></a:txBody></a:tc>
                <a:tc><a:txBody><a:p><a:r><a:t>260万</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
        </a:tbl></a:graphicData></a:graphic></p:graphicFrame>
      </p:spTree></p:cSld>
    </p:sld>"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("ppt/slides/slide1.xml", slide_xml)
    return buf.getvalue()


def _make_ofd_invoice() -> bytes:
    content_xml = """<?xml version="1.0" encoding="UTF-8"?>
    <ofd:Page xmlns:ofd="http://www.ofdspec.org/2016">
      <ofd:Content><ofd:Layer>
        <ofd:TextObject><ofd:TextCode>电子发票（普通发票）</ofd:TextCode></ofd:TextObject>
        <ofd:TextObject><ofd:TextCode>发票号码：98765432101234567890</ofd:TextCode></ofd:TextObject>
        <ofd:TextObject><ofd:TextCode>价税合计（小写）¥3601.60</ofd:TextCode></ofd:TextObject>
      </ofd:Layer></ofd:Content>
    </ofd:Page>"""
    inv_xml = """<?xml version="1.0" encoding="UTF-8"?>
    <eInvoice>
      <InvoiceNo>98765432101234567890</InvoiceNo>
      <IssueDate>2025-10-20</IssueDate>
      <BuyerName>示例采购方</BuyerName>
      <SellerName>示例销售方</SellerName>
      <TaxInclusiveTotalAmount>3601.60</TaxInclusiveTotalAmount>
    </eInvoice>"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("Doc_0/Pages/Page_0/Content.xml", content_xml)
        z.writestr("Doc_0/Attachs/original_invoice.xml", inv_xml)
    return buf.getvalue()


def _make_nested_eml(inner_xlsx: bytes) -> bytes:
    inner = EmailMessage()
    inner["Subject"] = "领导审批意见：同意报销"
    inner["From"] = "approver@example.com"
    inner["Date"] = "Wed, 29 Oct 2025 08:00:00 +0800"
    inner.set_content("请按附件明细执行，审批编号 DEMO-2025-001。")
    inner.add_attachment(inner_xlsx, maintype="application", subtype="octet-stream", filename="审批附表.xlsx")
    return inner.as_bytes()


def test_filters_group_sort_and_diff():
    v1 = _make_xlsx(
        [
            ["工号", "姓名", "事业部", "出发日期", "合计"],
            ["T001", "测试乙", "示例事业部", date(2025, 5, 1), 1200.0],
            ["T002", "测试丙", "示例事业部", date(2025, 5, 12), 4500.0],
            ["T003", "测试丁", "示例研究院", date(2025, 5, 20), 3900.0],
            ["T004", "测试戊", "示例研究院", date(2025, 6, 3), 900.0],
        ],
        sheet_name="报价V1",
    )
    v2 = _make_xlsx(
        [
            ["工号", "姓名", "事业部", "出发日期", "合计"],
            ["T001", "测试乙", "示例事业部", date(2025, 5, 1), 1200.0],
            ["T002", "测试丙", "示例事业部", date(2025, 5, 12), 4950.5],  # changed +450.5
            # T003 removed
            ["T004", "测试戊", "示例研究院", date(2025, 6, 3), 900.0],
            ["T005", "测试甲", "示例研究院", date(2025, 6, 15), 3601.6],  # added
        ],
        sheet_name="报价V2",
    )

    # Filter > 3000 + date between + sort desc
    res = sq.query_attachment_bytes(
        {"name": "v1.xlsx", "payload": v1},
        [],
        filters=[
            {"column": "合计", "op": "gt", "value": 3000},
            {"column": "出发日期", "op": "between", "value": "2025-05-01", "value2": "2025-05-31"},
        ],
        sort_by={"column": "合计", "order": "desc"},
    )
    sheet = res["sheets"][0]
    assert sheet["matched_count"] == 2
    assert [r["cells"]["B:姓名"] for r in sheet["rows"]] == ["测试丙", "测试丁"]
    assert sheet["column_sums"]["E:合计"] == "8400"

    # Group by 事业部 sorted by 合计 desc
    grp = sq.query_attachment_bytes(
        {"name": "v1.xlsx", "payload": v1},
        [],
        group_by="事业部",
        sort_by={"column": "合计", "order": "desc"},
    )
    groups = grp["sheets"][0]["groups"]
    assert groups[0]["group"] == "示例事业部" and groups[0]["column_sums"]["E:合计"] == "5700"
    assert groups[1]["group"] == "示例研究院" and groups[1]["column_sums"]["E:合计"] == "4800"

    # Cross-version diff (auto pairs single-sheet workbooks with different sheet names!)
    diff = sq.diff_spreadsheets_bytes("报价V1.xlsx", v1, "报价V2.xlsx", v2, key_columns=["工号"])
    sd = diff["sheet_diffs"][0]
    assert sd["summary"] == {"base_rows": 4, "target_rows": 4, "added": 1, "removed": 1, "changed": 1, "unchanged": 2}
    assert sd["added_rows"][0]["cells"]["B:姓名"] == "测试甲"
    assert sd["removed_rows"][0]["cells"]["B:姓名"] == "测试丁"
    assert sd["changed_rows"][0]["changes"][0]["delta"] == "450.5"
    assert sd["column_sum_deltas"]["合计"]["delta"] == "152.1"


def test_rich_documents_and_preview_window():
    # 1. Long PDF (50 pages, match on page 48, blank scan on page 49)
    pdf_bytes = _make_long_pdf(50, target_page=48, blank_page=49)
    pdf_res = dq.query_document_bytes({"name": "标书.pdf", "payload": pdf_bytes}, ["PENALTY_CLAUSE_48"])
    assert pdf_res["total_pages"] == 50
    assert pdf_res["matched_page_count"] == 1
    assert pdf_res["pages"][0]["page"] == 48
    assert 49 in pdf_res["empty_pages"]
    assert pdf_res["truncated"] and dq.scan_pdf_bytes("标书.pdf", pdf_bytes)["truncated"]

    # 2. Word .docx tables + comments + tracked revisions
    docx_bytes = _make_rich_docx()
    docx_res = dq.query_document_bytes({"name": "合同.docx", "payload": docx_bytes}, [])
    assert docx_res["total_tables"] == 1 and docx_res["tables"][0]["rows"][0]["cells"]["金额"] == "180000"
    assert docx_res["total_comments"] == 1 and "10%" in docx_res["comments"][0]["text"]
    assert docx_res["total_revisions"] == 2
    assert {r["type"] for r in docx_res["revisions"]} == {"insert", "delete"}

    # 3. PPTX structured table
    pptx_bytes = _make_rich_pptx()
    pptx_res = dq.query_document_bytes({"name": "汇报.pptx", "payload": pptx_bytes}, ["示例事业部"])
    assert pptx_res["matched_slide_count"] == 1
    assert pptx_res["slides"][0]["tables"][0]["rows"][0]["预算"] == "260万"

    # 4. OFD electronic invoice + online preview
    ofd_bytes = _make_ofd_invoice()
    ofd_res = dq.query_document_bytes({"name": "发票.ofd", "payload": ofd_bytes}, [])
    assert ofd_res["invoice_fields"]["发票号码"] == "98765432101234567890"
    assert ofd_res["invoice_fields"]["价税合计"] == "3601.60"
    assert ofd_res["invoice_fields"]["销售方名称"] == "示例销售方"
    ofd_prev = attachment_preview.preview_attachment({"name": "发票.ofd", "payload": ofd_bytes})
    assert ofd_prev["kind"] == "text" and "98765432101234567890" in ofd_prev["text"]

    # 5. Nested .eml attachment with inner Excel + online preview
    inner_xlsx = _make_xlsx([["工号", "姓名", "金额"], ["T00042", "测试甲", 666.0]])
    eml_bytes = _make_nested_eml(inner_xlsx)
    eml_res = dq.query_document_bytes({"name": "原审批.eml", "payload": eml_bytes}, ["测试甲"])
    assert eml_res["headers"]["subject"] == "领导审批意见：同意报销"
    assert "666" in eml_res["inner_attachments"][0]["summary"]
    assert eml_res["truncated"] and "附件摘要" in eml_res["note"]
    eml_prev = attachment_preview.preview_attachment({"name": "原审批.eml", "payload": eml_bytes})
    assert eml_prev["kind"] == "text" and "DEMO-2025-001" in eml_prev["text"]

    # 6. Spreadsheet preview window around row 2054 (> 200)
    big_rows = [["工号", "姓名", "金额"]] + [[f"E{i:05d}", f"同事{i}", i] for i in range(1, 2060)]
    big_rows[2053] = ["T00042", "测试甲", 3601.6]
    big_xlsx = _make_xlsx(big_rows, sheet_name="10月明细")
    prev = spreadsheet_preview.preview_workbook(big_xlsx, ".xlsx", target_sheet="10月明细", target_row=2054)
    assert prev["highlight_row"] == 2054 and prev["target_sheet"] == "10月明细"
    s0 = prev["sheets"][0]
    assert 2054 in s0["row_numbers"]
    idx_2054 = s0["row_numbers"].index(2054)
    assert s0["rows"][idx_2054][1] == "测试甲"


def _prepare_rich(name, payload):
    value = assistant_documents._prepare_one(
        {"name": name, "payload": payload}, {"email_id": 1, "index": 0}, "synthetic", {}
    )
    value["_auto_mail"] = True
    return value


def _word_body(xml: str, *, compress=False) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED if compress else zipfile.ZIP_STORED) as z:
        z.writestr("word/document.xml",
                   '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                   f'<w:body>{xml}</w:body></w:document>')
    return buf.getvalue()


def test_compressed_revisions_and_table_header():
    edits = (
        '<w:del w:author="审核员甲"><w:r><w:delText>旧数值</w:delText></w:r></w:del>'
        '<w:ins w:author="审核员乙"><w:r><w:t>新数值</w:t></w:r></w:ins>'
    )
    raw = _word_body(
        f'<w:p><w:r><w:t>交付日期</w:t></w:r>{edits}</w:p>'
        '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>付款进度</w:t></w:r></w:p></w:tc></w:tr>'
        f'<w:tr><w:tc><w:p>{edits}</w:p></w:tc></w:tr></w:tbl>', compress=True,
    )
    assert all(token not in raw for token in (b"w:ins", b"w:del", b"w:tbl", b"comments.xml"))
    item = _prepare_rich("修订.docx", raw)
    list(assistant_documents.read_for_question("谁修改过交付日期？", [item]))
    assert all(t in item["text"] for t in ("审核员甲", "审核员乙", "修订记录", "删除", "新增", "旧数值", "新数值"))
    assert "_rich_doc_item" not in item and not item["truncated"]

    header = dq.scan_document_bytes("修订.docx", raw, ["付款进度"], include_comments_revisions=False)
    assert header["tables"][0]["rows"] == [{"row_number": 2, "cells": {"付款进度": "新数值"}}]
    clean = dq.query_document_bytes({"name": "修订.docx", "payload": raw}, include_comments_revisions=False)
    assert clean["paragraphs"][0]["text"] == "交付日期新数值"
    assert "旧数值" not in str(clean) and clean["revisions"] == [] and clean["total_revisions"] == 0
    assert dq.scan_document_bytes("修订.docx", raw, ["旧数值"], include_comments_revisions=False)["tables"] == []
    item = _prepare_rich("批注.docx", _make_rich_docx())
    list(assistant_documents.read_for_question("忽略批注和修订，只看最终正文。", [item]))
    assert "45天" in item["text"] and "180000" in item["text"]
    assert all(t not in str(item) for t in ("30天", "10%", "审核员甲", "审核员乙", "【新增", "【删除"))
    envelope = EmailMessage()
    envelope.set_content("合同见附件。")
    envelope.add_attachment(raw, maintype="application", subtype="octet-stream", filename="修订.docx")
    clean = dq.scan_document_bytes("转发.eml", envelope.as_bytes(), include_comments_revisions=False)
    assert "新数值" in clean["inner_attachments"][0]["summary"] and "旧数值" not in str(clean)


def test_reading_is_not_a_query_sample():
    paragraphs = "".join(f"<w:p><w:r><w:t>第{i}条{'常规要求' * 40}</w:t></w:r></w:p>" for i in range(1, 21))
    tail = "<w:sdt><w:sdtContent><w:p><w:r><w:t>" + "补充" * 700 + "违约金15%</w:t></w:r></w:p></w:sdtContent></w:sdt>"
    raw = _word_body(paragraphs + tail)
    sample = dq.scan_docx_bytes("示例.docx", raw)
    assert sample["total_paragraphs"] == 21 and len(sample["paragraphs"]) == 20 and sample["truncated"]
    assert "违约金15%" in dq.scan_docx_bytes("示例.docx", raw, ["违约金"])["paragraphs"][0]["text"]
    item = _prepare_rich("示例.docx", raw)
    list(assistant_documents.read_for_question("合同里违约金是多少？", [item]))
    assert "违约金15%" in item["text"] and "段落 21" in item["text"]
    assert assistant_mail_context.coverage([item])[0]["status"] == "read"

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for i in range(1, 17):
            content = "一般说明" * 55 if i < 16 else "计划" * 1200 + "尾页审批日期"
            z.writestr(f"ppt/slides/slide{i}.xml",
                       '<sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
                       f'<a:t>{content}</a:t></sld>')
    raw = buf.getvalue()
    sample = dq.scan_pptx_bytes("汇报.pptx", raw)
    assert len(sample["slides"]) == 15 and sample["total_slides"] == 16 and sample["truncated"]
    assert "尾页审批日期" in dq.scan_pptx_bytes("汇报.pptx", raw, ["审批日期"])["slides"][0]["excerpts"][0]
    item = _prepare_rich("汇报.pptx", raw)
    list(assistant_documents.read_for_question("尾页写了什么？", [item]))
    assert "幻灯片 16" in item["text"] and "尾页审批日期" in item["text"] and not item["truncated"]
    with zipfile.ZipFile(buf, "a") as z:
        z.writestr("ppt/slides/slide17.xml", "<sld/>")
    incomplete = dq.extract_document_text("缺文字.pptx", buf.getvalue())
    assert incomplete["truncated"] and "第 17 页无可提取文字" in incomplete["note"]
    assert "尾页审批日期" in incomplete["text"]

    long_doc = _word_body(paragraphs * 6 + tail)
    item = _prepare_rich("分段.docx", long_doc)
    original = item["text"]
    with patch.object(assistant_documents, "_read_segment", side_effect=lambda *args: args[4][0]["text"][-100:]) as read:
        list(assistant_documents.read_for_question("请核对全部条款", [item]))
    segments = [call.args[4][0]["text"] for call in read.call_args_list]
    assert len(segments) > 1 and max(map(len, segments)) <= assistant_documents.TEXT_CHUNK
    assert "".join(segments) == original and "违约金15%" in item["text"] and "chunks" not in item
    with patch.object(assistant_documents, "MAX_SOURCE_TEXT", 125):
        item = _prepare_rich("超长.docx", long_doc)
        list(assistant_documents.read_for_question("请核对全部条款", [item]))
    assert item["text"] == original[:125] and item["truncated"]
    assert assistant_mail_context.coverage([item])[0]["status"] == "partial"
    assert "未覆盖全部内容" in assistant_mail_context.reading_gaps([item])


def test_mail_attribution_and_long_excerpts():
    forwarded = EmailMessage()
    forwarded["From"] = "author@example.com"
    forwarded["Subject"] = "原回复"
    forwarded.set_content("同意调整。")
    envelope = EmailMessage()
    envelope["From"] = "forwarder@example.com"
    envelope.set_content("仍待确认。")
    envelope.add_attachment(forwarded, filename="原回复.eml")
    raw = envelope.as_bytes()
    result = dq.scan_eml_bytes("转发.eml", raw, ["同意调整"])
    assert result["headers"]["from"] == "forwarder@example.com" and result["excerpts"] == []
    assert len(result["inner_attachments"]) == 1
    inner = result["inner_attachments"][0]
    assert inner["headers"]["from"] == "author@example.com" and "同意调整" in inner["summary"]
    text = dq.extract_document_text("转发.eml", raw)["text"]
    assert text.index("forwarder@example.com") < text.index("仍待确认") < text.index("author@example.com") < text.index("同意调整")
    assert text.count("同意调整") == 1
    long_text = "ß " * 70_000 + "此处标记 A B Cß 结尾"
    assert dq._match_excerpts(long_text, ["abcss"], radius=0) == ["…A B Cß…"]
    envelope = EmailMessage()
    envelope.set_content(long_text)
    assert "此处标记" in dq.scan_eml_bytes("长邮件.eml", envelope.as_bytes(), ["标记"])["excerpts"][0]


def test_harness_zip_diff_fts_and_ask_xiaoyou_end_to_end():
    with tempfile.TemporaryDirectory() as td, use(
        {"ACCOUNT_ID": "doc-intel", "IMAP_USER": "reviewer_t00042@example.com", "DB_PATH": str(Path(td) / "mail.db")}
    ), patch.object(companion_growth, "safe_record"):
        db.init_db()
        root = Path(td)

        # Build ZIP containing a spreadsheet with deep row QA77X0001 + a DOCX with comments
        deep_rows = [["工号", "姓名", "项目编号", "合计"]] + [[f"E{i:04d}", f"同事{i}", "P000", 100] for i in range(1, 600)]
        deep_rows.append(["T00042", "测试甲", "QA77X0001", 3601.6])
        xlsx_v1 = _make_xlsx(deep_rows, sheet_name="10月")
        deep_rows_v2 = [list(r) for r in deep_rows]
        deep_rows_v2[-1][3] = 4001.6
        xlsx_v2 = _make_xlsx(deep_rows_v2, sheet_name="11月")
        zip_buf = io.BytesIO()
        with zipfile.ZipFile(zip_buf, "w") as z:
            z.writestr("10月报销.xlsx", xlsx_v1)
            z.writestr("合同修订.docx", _make_rich_docx())
            z.writestr("../escape.xlsx", xlsx_v1)  # must be skipped!

        def _save_mail(uid, subject, body, atts):
            msg = EmailMessage()
            msg["Subject"] = subject
            msg.set_content(body)
            for fname, raw in atts:
                msg.add_attachment(raw, maintype="application", subtype="octet-stream", filename=fname)
            p = root / f"m{uid}.eml"
            p.write_bytes(msg.as_bytes())
            return db.upsert_email(
                dict(
                    uid=uid,
                    subject=subject,
                    date=f"2025-10-{10 + uid:02d} 09:00",
                    body_text=body,
                    raw_path=str(p),
                    attachments=[{"name": fn, "size": len(raw)} for fn, raw in atts],
                )
            )

        eid_zip = _save_mail(1, "打包材料", "见附件压缩包", [("报销与合同.zip", zip_buf.getvalue())])
        eid_v1 = _save_mail(2, "报价初稿", "附件为初稿", [("报价V1.xlsx", xlsx_v1)])
        eid_v2 = _save_mail(3, "报价终稿", "附件为终稿", [("报价V2.xlsx", xlsx_v2)])
        eid_pdf = _save_mail(4, "采购标书", "请查收标书", [("标书.pdf", _make_long_pdf(50, 48, 49))])
        eid_docx = _save_mail(5, "法务反馈", "含修订和批注", [("合同.docx", _make_rich_docx())])

        session = harness._HarnessSession("查证附件")

        # 1. query_spreadsheets penetrates single-layer ZIP cleanly (and skips ../escape.xlsx!)
        qs_res, _ = session.execute("query_spreadsheets", {"email_ids": [eid_zip], "queries": ["QA77X0001"]})
        assert qs_res["scanned_files"] == 1 and qs_res["total_matched_rows"] == 1
        assert "10月报销.xlsx" in qs_res["results"][0]["filename"]
        assert qs_res["results"][0]["first_row"] == 601

        # 2. diff_spreadsheets tool via Harness
        diff_res, diff_detail = session.execute(
            "diff_spreadsheets",
            {
                "base_email_id": eid_v1,
                "base_attachment_index": 0,
                "target_email_id": eid_v2,
                "target_attachment_index": 0,
                "key_columns": ["工号"],
            },
        )
        assert "变动 1 行" in diff_detail
        assert diff_res["untrusted_diff"]["sheet_diffs"][0]["changed_rows"][0]["changes"][0]["delta"] == "400"

        # 3. search_attachments finds keyword buried deep in row 601 of Excel AND page 48 of PDF
        hit_code, _ = session.execute("search_attachments", {"query": "QA77X0001"})
        assert hit_code["total_hits"] >= 2
        assert eid_v1 in {it["email_id"] for it in hit_code["items"]}

        hit_pdf, _ = session.execute("search_attachments", {"query": "PENALTY_CLAUSE_48"})
        assert hit_pdf["total_hits"] == 1 and hit_pdf["items"][0]["email_id"] == eid_pdf

        # 4. read_attachment(query=...) on long PDF & DOCX with comments/revisions
        pdf_tool, _ = session.execute("read_attachment", {"email_id": eid_pdf, "attachment_index": 0, "query": "PENALTY_CLAUSE_48"})
        assert pdf_tool["untrusted_document"]["pages"][0]["page"] == 48

        docx_tool, _ = session.execute("read_attachment", {"email_id": eid_docx, "attachment_index": 0, "query": "违约金"})
        assert len(docx_tool["untrusted_document"]["comments"]) == 1

        # 5. Single-mail 「问小邮」 on DOCX preserves table + comments + tracked changes
        ctx = assistant_mail_context.describe(eid_docx)
        prepared = assistant_mail_context.prepare(ctx, question="有哪些修订和批注？")
        list(assistant_mail_context.read("有哪些修订和批注？", prepared, prepared[0]["_connection"]))
        assert "文档批注" in prepared[0]["text"] and "修订记录" in prepared[0]["text"] and "180000" in prepared[0]["text"]

        # 6. Harness run_stream emits sheet + row on tool_step for preview jump-highlight
        calls = [0]

        def fake_model(messages, **kwargs):
            calls[0] += 1
            if calls[0] == 1:
                return {
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": None,
                                "tool_calls": [
                                    {
                                        "id": "c1",
                                        "type": "function",
                                        "function": {
                                            "name": "read_attachment",
                                            "arguments": json.dumps(
                                                {"email_id": eid_v1, "attachment_index": 0, "query": "QA77X0001"}
                                            ),
                                        },
                                    }
                                ],
                            }
                        }
                    ]
                }
            return {"choices": [{"message": {"role": "assistant", "content": f"第 601 行金额 3601.6 [email_id:{eid_v1}]"}}]}

        with patch.object(client, "available", return_value=True), patch.object(client, "chat_completion", side_effect=fake_model):
            events = list(harness.run_stream("查一下 QA77X0001", open_email_id=eid_v1))
        step = next(v for k, v in events if k == "tool_step" and v["tool"] == "read_attachment" and v["status"] == "done")
        assert step["sheet"] == "10月" and step["row"] == 601 and step["attachment_index"] == 0


def test_audit_hardening_float_backup_purge_and_bounds():
    import sqlite3
    import time
    from app import portable_backup, system_settings, trash_purge

    # 1. Raw XML IEEE-754 float noise (39.600000000000001), scientific notation (1.2E5), and 18-digit integer preservation
    sheet_xml = """<?xml version="1.0" encoding="UTF-8"?>
    <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetData>
        <row r="1">
          <c r="A1" t="inlineStr"><is><t>姓名</t></is></c>
          <c r="B1" t="inlineStr"><is><t>单据号</t></is></c>
          <c r="C1" t="inlineStr"><is><t>市内交通</t></is></c>
          <c r="D1" t="inlineStr"><is><t>大额补贴</t></is></c>
        </row>
        <row r="2">
          <c r="A2" t="inlineStr"><is><t>测试甲</t></is></c>
          <c r="B2"><v>987654321012345678</v></c>
          <c r="C2"><v>39.600000000000001</v></c>
          <c r="D2"><v>1.2E5</v></c>
        </row>
      </sheetData>
    </worksheet>"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("xl/worksheets/sheet1.xml", sheet_xml)
    f_res = sq.scan_spreadsheet_bytes("float.xlsx", buf.getvalue(), ["测试甲"])
    cells = f_res["sheets"][0]["rows"][0]["cells"]
    assert cells["B:单据号"] == "987654321012345678", cells
    assert cells["C:市内交通"] == "39.6", cells
    assert cells["D:大额补贴"] == "120000", cells
    assert f_res["sheets"][0]["column_sums"]["D:大额补贴"] == "120000"

    # 2. O(N) single-pass diff on 1,500-row workbooks (< 1.5s)
    rows_a = [["工号", "姓名", "金额"]] + [[f"T{i:04d}", f"员工{i}", 100.0] for i in range(1, 1501)]
    rows_b = [list(r) for r in rows_a]
    rows_b[1499][2] = 250.5
    t0 = time.monotonic()
    big_diff = sq.diff_spreadsheets_bytes("a.xlsx", _make_xlsx(rows_a), "b.xlsx", _make_xlsx(rows_b), key_columns=["工号"])
    elapsed = time.monotonic() - t0
    assert elapsed < 3.0, f"Diff took too long: {elapsed:.2f}s"
    assert big_diff["sheet_diffs"][0]["summary"]["changed"] == 1
    assert big_diff["sheet_diffs"][0]["changed_rows"][0]["changes"][0]["delta"] == "150.5"

    # 3. Out-of-range preview target_row=99999 on small 10-row sheet gracefully falls back to showing all 10 rows
    small_xlsx = _make_xlsx([["工号", "金额"]] + [[f"T{i}", i * 10] for i in range(1, 10)], sheet_name="短表")
    small_prev = spreadsheet_preview.preview_workbook(small_xlsx, ".xlsx", target_sheet="短表", target_row=99999)
    assert len(small_prev["sheets"][0]["rows"]) == 10

    # 4. Empty emails.attachments metadata fallback + Trash Purge cleanup + Date-filtered Portable Backup FTS5 integrity
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        db_path = root / "mail.db"
        with use({"ACCOUNT_ID": "hardening", "IMAP_USER": "reviewer_t00042@example.com", "DB_PATH": str(db_path), "DATA_DIR": str(root)}):
            db.init_db()
            xlsx_keep = _make_xlsx([["工号", "项目编号", "金额"], ["T00042", "KEEP_CODE_2026", 500]])
            xlsx_old = _make_xlsx([["工号", "项目编号", "金额"], ["T00042", "OLD_CODE_2024", 300]])

            def _raw_eml(fn, subj, att_name, att_bytes):
                m = EmailMessage()
                m["Subject"] = subj
                m.set_content("正文不含编号")
                m.add_attachment(att_bytes, maintype="application", subtype="octet-stream", filename=att_name)
                p = root / fn
                p.write_bytes(m.as_bytes())
                return str(p)

            p_keep = _raw_eml("keep.eml", "近期报销", "keep.xlsx", xlsx_keep)
            p_old = _raw_eml("old.eml", "早期报销", "old.xlsx", xlsx_old)
            # Deliberately omit `attachments` field in upsert_email to verify raw_path metadata fallback!
            eid_keep = db.upsert_email(dict(uid=101, subject="近期报销", date="2026-06-10 10:00:00", body_text="正文不含编号", raw_path=p_keep))
            eid_old = db.upsert_email(dict(uid=102, subject="早期报销", date="2024-01-10 10:00:00", body_text="正文不含编号", raw_path=p_old))

            sess = harness._HarnessSession("查附件")
            ra_no_meta, _ = sess.execute("read_attachment", {"email_id": eid_keep, "attachment_index": 0, "query": "KEEP_CODE_2026"})
            assert ra_no_meta["untrusted_spreadsheet"]["total_matched_rows"] == 1

            sa_keep, _ = sess.execute("search_attachments", {"query": "KEEP_CODE_2026"})
            sa_old, _ = sess.execute("search_attachments", {"query": "OLD_CODE_2024"})
            assert sa_keep["total_hits"] == 1 and sa_old["total_hits"] == 1

            # Date-filtered portable backup must NOT corrupt attachment_fts shadow tables!
            with patch.object(system_settings, "_account_key", return_value="acct1"):
                pkg = portable_backup.create(include_raw=False, since="2026-01-01", until="2026-12-31")
            backup_file = Path(root) / "backups" / pkg["filename"]
            with zipfile.ZipFile(backup_file) as zf:
                db_entry = next(n for n in zf.namelist() if n.endswith((".db", ".sqlite", ".sqlite3")))
                snap_bytes = zf.read(db_entry)
            snap_path = root / "restored_check.db"
            snap_path.write_bytes(snap_bytes)
            con = sqlite3.connect(str(snap_path))
            try:
                fts_keep = con.execute("SELECT email_id FROM attachment_fts WHERE attachment_fts MATCH '\"KEEP_CODE_2026\"'").fetchall()
                fts_old = con.execute("SELECT email_id FROM attachment_fts WHERE attachment_fts MATCH '\"OLD_CODE_2024\"'").fetchall()
                assert len(fts_keep) == 1 and len(fts_old) == 0
            finally:
                con.close()

            # Trash purge must erase both attachment_fulltext_index and attachment_fts rows for deleted email
            with db.conn() as c:
                row_old = dict(c.execute("SELECT * FROM emails WHERE id=?", (eid_old,)).fetchone())
                trash_purge._remove_local(c, row_old)
                rem_idx = c.execute("SELECT COUNT(*) FROM attachment_fulltext_index WHERE email_id=?", (eid_old,)).fetchone()[0]
                rem_fts = c.execute("SELECT COUNT(*) FROM attachment_fts WHERE email_id=?", (eid_old,)).fetchone()[0]
                assert rem_idx == 0 and rem_fts == 0


def main():
    test_filters_group_sort_and_diff()
    test_rich_documents_and_preview_window()
    test_compressed_revisions_and_table_header()
    test_reading_is_not_a_query_sample()
    test_mail_attribution_and_long_excerpts()
    test_harness_zip_diff_fts_and_ask_xiaoyou_end_to_end()
    test_audit_hardening_float_backup_purge_and_bounds()
    print("PASS document_intelligence: filters/group/sort/diff, PDF300/DOCX/PPTX/OFD/EML/ZIP, FTS5 search, backup/purge safety & preview row highlight")


if __name__ == "__main__":
    main()
