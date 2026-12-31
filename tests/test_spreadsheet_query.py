"""End-to-end tests for structured spreadsheet querying across Harness, Ask Xiaoyou, and fallback paths."""
import asyncio
from datetime import date
from email.message import EmailMessage
import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from openpyxl import Workbook

from app import (
    assistant_documents,
    assistant_harness as harness,
    assistant_mail_context,
    companion_growth,
    db,
    spreadsheet_query as sq,
)
from app.account_context import use
from app.llm import client
from app.web.routes import assistant
from app.web.schemas import AssistantRequest


def _build_reimbursement_xlsx(
    title: str,
    sheet_name: str,
    filler_rows: int = 2050,
    extra_rows: list[list] | None = None,
    merge_tail_person: bool = True,
    add_uncached_formula: bool = False,
) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = sheet_name
    ws.merge_cells("A1:H1")
    ws["A1"] = title
    ws["A2"] = "工号"
    ws["B2"] = "姓名"
    ws["C2"] = "项目编号"
    ws.merge_cells("D2:E2")
    ws["D2"] = "出差时间"
    ws["F2"] = "地点"
    ws["G2"] = "交通费"
    ws["H2"] = "合计"
    ws["D3"] = "开始日期"
    ws["E3"] = "结束日期"

    for i in range(filler_rows):
        ws.append([f"E{i + 1:05d}", f"同事{i}", "DEMO23P0000", date(2025, 5, 5), date(2025, 5, 8), "甲市", 100.0, 300.0])

    rows_to_add = extra_rows or [
        ["T00421", "林 小明", "DEMO24P0111", date(2025, 5, 29), "20250604", "丙市", 301.0, 3123.4],
        [None, None, "DEMO24P0222", date(2025, 6, 10), "20250612", "乙市", 56.6, 456.6],
    ]
    start_r = ws.max_row + 1
    for r in rows_to_add:
        ws.append(r)
    end_r = ws.max_row
    if merge_tail_person and end_r > start_r:
        ws.merge_cells(start_row=start_r, start_column=1, end_row=end_r, end_column=1)
        ws.merge_cells(start_row=start_r, start_column=2, end_row=end_r, end_column=2)
    if add_uncached_formula:
        ws[f"H{end_r}"] = f"=G{end_r}+400"

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _write_eml(root: Path, filename: str, subject: str, body: str, attachments: list[tuple[str, bytes]]) -> str:
    msg = EmailMessage()
    msg["Subject"] = subject
    msg.set_content(body)
    for name, raw in attachments:
        msg.add_attachment(raw, maintype="application", subtype="octet-stream", filename=name)
    path = root / filename
    path.write_bytes(msg.as_bytes())
    return str(path)


def test_engine_large_xlsx_merges_dates_pagination_and_security():
    raw = _build_reimbursement_xlsx(
        "示例报销明细（2025年度10月）",
        "10月明细",
        filler_rows=2050,
        add_uncached_formula=True,
    )
    res = sq.query_attachment_bytes({"name": "示例报销明细（2025年度）.xlsx", "payload": raw}, ["林小明"], row_limit=1)
    assert res["total_rows_scanned"] == 2055
    assert res["total_matched_rows"] == 2
    sheet = res["sheets"][0]
    assert sheet["headers"] == [
        "A:工号", "B:姓名", "C:项目编号", "D:出差时间/开始日期", "E:出差时间/结束日期", "F:地点", "G:交通费", "H:合计"
    ]
    # Pagination returns 1 row, sets next_row_offset=1, yet column_sums stays exact across ALL matched rows!
    assert sheet["returned_count"] == 1
    assert sheet["next_row_offset"] == 1
    assert sheet["rows"][0]["row_number"] == 2054
    assert sheet["rows"][0]["cells"]["D:出差时间/开始日期"] == "2025-05-29"
    assert sheet["rows"][0]["cells"]["E:出差时间/结束日期"] == "20250604"
    assert sheet["column_sums"]["G:交通费"] == "357.6"
    assert "E:出差时间/结束日期" not in sheet["column_sums"]
    assert sheet["uncached_formula_cells"] == ["H2055"]
    assert res["scan_incomplete"]

    # Page 2 returns the vertically merged second row with merged_from provenance
    page2 = sq.query_attachment_bytes(
        {"name": "示例报销明细（2025年度）.xlsx", "payload": raw}, ["林小明"], row_offset=1, row_limit=5
    )
    row2 = page2["sheets"][0]["rows"][0]
    assert row2["row_number"] == 2055
    assert row2["cells"]["A:工号"] == "T00421"
    assert row2["cells"]["B:姓名"] == "林 小明"
    assert row2["merged_from"] == {"A:工号": "R2054", "B:姓名": "R2054"}
    assert "公式未缓存" in row2["cells"]["H:合计"]

    # CSV GB18030 support
    csv_raw = "工号,姓名,金额\nB00100,张三,100\nT00421,林小明,888.50\n".encode("gb18030")
    csv_res = sq.query_attachment_bytes({"name": "明细.csv", "payload": csv_raw}, ["T00421"])
    assert csv_res["total_matched_rows"] == 1
    assert csv_res["sheets"][0]["column_sums"]["C:金额"] == "888.5"

    # Legacy .xls vertical merge inheritance (with formatting_info=True)
    class _Cell:
        def __init__(self, value, ctype=1):
            self.value = value
            self.ctype = ctype

    class _Sheet:
        name = "报销表"
        nrows = 3
        ncols = 3
        merged_cells = [(1, 3, 0, 1), (1, 3, 1, 2)]  # rows 2..3 merged on col A and B
        _grid = [
            [_Cell("工号"), _Cell("姓名"), _Cell("合计")],
            [_Cell("T00421"), _Cell("林小明"), _Cell(100.5, 2)],
            [_Cell("", 0), _Cell("", 0), _Cell(200.5, 2)],
        ]

        def cell(self, r, c):
            return self._grid[r][c]

    class _Book:
        nsheets = 1
        datemode = 0

        def sheet_by_index(self, idx):
            return _Sheet()

        def unload_sheet(self, idx):
            pass

        def release_resources(self):
            pass

    fake_xlrd = SimpleNamespace(
        open_workbook=lambda **kwargs: _Book(),
        XL_CELL_DATE=3,
        XL_CELL_BOOLEAN=4,
        XL_CELL_EMPTY=0,
        XL_CELL_BLANK=6,
        xldate_as_datetime=lambda v, d: v,
    )
    with patch.dict(sys.modules, {"xlrd": fake_xlrd}):
        xls_res = sq.scan_spreadsheet_bytes("legacy.xls", b"dummy-xls", ["林小明"])
        consumed = []
        sq._scan_xls(b"dummy-xls", "legacy.xls", "", [], row_consumer=lambda *row: consumed.append(row))
        assert consumed == [("报销表", 1, {1: "工号", 2: "姓名", 3: "合计"})]
    assert xls_res["total_matched_rows"] == 2
    assert xls_res["sheets"][0]["column_sums"]["C:合计"] == "301"
    assert xls_res["sheets"][0]["rows"][1]["merged_from"] == {"A:工号": "R2", "B:姓名": "R2"}

    # Security: DTD / macro / zip bomb must be rejected
    dtd_buf = io.BytesIO()
    with zipfile.ZipFile(dtd_buf, "w") as z:
        z.writestr("xl/worksheets/sheet1.xml", '<!DOCTYPE x [<!ENTITY a "bad">]><worksheet/>')
    try:
        sq.scan_spreadsheet_bytes("evil.xlsx", dtd_buf.getvalue(), ["bad"])
    except ValueError:
        pass
    else:
        raise AssertionError("DTD XML was accepted")

    macro_buf = io.BytesIO()
    with zipfile.ZipFile(macro_buf, "w") as z:
        z.writestr("xl/vbaProject.bin", b"macro")
        z.writestr("xl/worksheets/sheet1.xml", "<worksheet/>")
    try:
        sq.scan_spreadsheet_bytes("macro.xlsx", macro_buf.getvalue(), ["a"])
    except ValueError as exc:
        assert "宏" in str(exc)
    else:
        raise AssertionError("Macro workbook was accepted")

    bomb_buf = io.BytesIO()
    with zipfile.ZipFile(bomb_buf, "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr("xl/worksheets/sheet1.xml", "A" * 500_000)
    try:
        sq.scan_spreadsheet_bytes("bomb.xlsx", bomb_buf.getvalue(), ["A"])
    except ValueError:
        pass
    else:
        raise AssertionError("Zip bomb was accepted")


def test_date_filters_directory_headers_and_question_options():
    multiline = '姓名\t说明\r\n张三\t"甲\r\n乙"\r\n李四\t丙\r\n'.encode("utf-16")
    assert list(sq.delimited_rows(multiline, "tsv")) == [["姓名", "说明"], ["张三", "甲\r\n乙"], ["李四", "丙"]]
    match = sq.scan_spreadsheet_bytes("说明.tsv", multiline, ["李四"])
    assert match["sheets"][0]["rows"][0]["row_number"] == 3
    ledger = (
        "编号,日期,金额\n"
        "A01,2026-12-01,1\nA02,2026年12月15日,20\nA03,2026/12/18 14:05,30\n"
        "A04,20261231,4\nA05,2026-12-150,5\nA06,2026-12-15无效,6\nA07,2026-12-32,7\n"
    ).encode()
    exact = sq.scan_spreadsheet_bytes(
        "账单.csv", ledger, filters=[{"column": "日期", "op": "eq", "value": "2026-12-15"}],
    )
    assert exact["total_matched_rows"] == 1
    assert exact["sheets"][0]["rows"][0]["cells"]["A:编号"] == "A02"
    between = sq.scan_spreadsheet_bytes(
        "账单.csv", ledger,
        filters=[{"column": "日期", "op": "between", "value": "2026.12.15", "value2": "20261231"}],
        sort_by={"column": "日期", "order": "desc"},
    )
    assert [r["cells"]["A:编号"] for r in between["sheets"][0]["rows"]] == ["A04", "A03", "A02"]
    assert sq._normalize_date_key("2024-02-29 23:59:00") == "20240229"
    assert sq._normalize_date_key("2025-02-29") is None
    assert sq._normalize_date_key("2026-12-15 25:00") is None

    directory = "姓名,部门,岗位\n张三,甲部,开发\n李四,乙部,测试\n王五,甲部,设计\n".encode()
    search = sq.question_options("请帮我查张三的金额", include_self=False)
    assert search["queries"] == ["张三"]
    assert sq.question_options("查询表格中张三的记录")["queries"] == ["张三"]
    result = sq.scan_spreadsheet_bytes("通讯录.csv", directory, **search)
    sheet = result["sheets"][0]
    assert sheet["headers"] == ["A:姓名", "B:部门", "C:岗位"] and sheet["data_rows"] == 3
    assert sheet["matched_count"] == 1 and sheet["rows"][0]["row_number"] == 2
    amounts = "姓名,部门,合计\n张三,甲部,30\n李四,乙部,50\n王五,甲部,60\n周六,甲部,10\n".encode()
    for question in ("按部门汇总金额", "按部门分组统计报销金额", "统计各部门报销金额", "按部门分组，分别计算金额之和"):
        opts = sq.question_options(question)
        assert opts["group_by"] == "部门" and not opts["queries"], opts
        grouped = sq.scan_spreadsheet_bytes("明细.csv", amounts, **opts)["sheets"][0]
        assert grouped["groups"] == [
            {"group": "甲部", "row_count": 3, "column_sums": {"C:合计": "100"}},
            {"group": "乙部", "row_count": 1, "column_sums": {"C:合计": "50"}},
        ]
    assert not sq.question_options("请计算总金额")["queries"]
    top = sq.question_options("金额最高的三笔是多少")
    assert top["sort_by"] == {"column": "金额", "order": "desc"} and top["row_limit"] == 3
    assert top == sq.question_options("请列出金额最大的三笔报销")
    assert top == sq.question_options("报销金额排名前3")
    ranked = sq.scan_spreadsheet_bytes("明细.csv", amounts, **top)["sheets"][0]
    assert [r["cells"]["C:合计"] for r in ranked["rows"]] == ["60", "50", "30"]
    assert ranked["column_sums"] == {"C:合计": "150"}


def test_status_counts_grouping_and_source_requests():
    rows = "编号,状态,备注\n" + "".join(f"A{i},审批通过,正常\n" for i in range(60))
    data = (rows + "B1,待审批,审批通过\nB2,未审批通过,补件\nB3,,审批通过\n").encode()
    for question in (
        "按状态分组统计行数", "分别按状态汇总，注明来源", "按状态分组，统计各组数量",
        "按状态统计数量", "状态为未审批通过和审批通过的行数分别是多少",
        "审批通过、待审批各有几条？", "状态是“待审批”和“审批通过”的各有多少行？",
        "分别统计这两封邮件附件中各状态的行数",
        "分别按状态统计这两封邮件中同名附件的行数，标明来源",
        "这两份同名附件按状态分组，分别统计一下行数并注明来源",
    ):
        options = sq.question_options(question)
        assert options["group_by"] == "状态" and not options["queries"] and not options.get("filters"), options
        result = sq.scan_spreadsheet_bytes("明细.csv", data, **options)
        counts = {g["group"]: g["row_count"] for g in result["sheets"][0]["groups"]}
        assert counts == {"审批通过": 60, "待审批": 1, "未审批通过": 1, "（空）": 1}

    for question in (
        "两份同名附件中，状态是审批通过的各有多少条？请分别标出本期和上期及对应的来源邮件编号。",
        "分别统计这两封邮件附件中审批通过的行数",
        "两份同名表格里状态为“审批通过”的记录各有几行？",
        "统计状态列等于审批通过的条数",
        "这两份同名附件里，审批通过的记录分别有多少条？请注明来源邮件和附件名。",
        "重新统计表格里审批通过的有多少条",
        "这张表中有多少条是审批通过的",
        "本期和上期表格中状态为审批通过的分别有多少条？",
        "只看表格，统计审批通过的总条数。",
        "只看所选两封邮件，分别统计两份表格中审批通过的行数，并给出合计和来源。",
        "重新统计审批通过的数量",
        "已选邮件中，两份附件审批通过各有几行",
        "统计这两份文件里审批通过的条数，给出来源和合计",
    ):
        options = sq.question_options(question)
        assert not options["queries"] and not options["group_by"], options
        assert options.get("filters") == [{"column": "状态", "op": "eq", "value": "审批通过"}], options
        result = sq.scan_spreadsheet_bytes("明细.csv", data, **options)
        assert result["total_matched_rows"] == 60 and result["sheets"][0]["returned_count"] < 60
        assert not result["scan_incomplete"] and result["truncated"]
        assert sq.count_only(question, options)
        formatted = sq.format_query_result_text(result)
        assert "状态=审批通过" in formatted and "共命中 60 行" in formatted and "明细" in formatted
        other = sq.scan_spreadsheet_bytes("明细.csv", "编号,状态,备注\nC1,待审批,审批通过\n".encode(), **options)
        assert other["total_matched_rows"] == 0 and "共命中 0 行" in sq.format_query_result_text(other)

    negative = sq.question_options("统计未审批通过的行数")
    assert negative["filters"][0]["value"] == "未审批通过"
    assert sq.scan_spreadsheet_bytes("明细.csv", data, **negative)["total_matched_rows"] == 1
    assert sq.question_options("统计张三的行数")["queries"] == ["张三"]
    assert sq.question_options("请查这封邮件附件里张三的金额")["queries"] == ["张三"]
    assert sq.question_options("请查表格中的邮件编号")["queries"] == ["邮件编号"]
    assert sq.question_options("按部门分组统计张三的行数")["queries"] == ["张三"]
    ranked = sq.question_options("按状态分组，哪组的行数最多？")
    assert not ranked["queries"] and ranked["sort_by"] == {"column": "行数", "order": "desc"}
    assert not sq.question_options("审批状态是什么").get("filters")
    assert not sq.question_options("请问状态是否审批通过").get("filters")
    for question in ("这张表共有几行", "当前附件里有多少行数据？", "这张表共有几行数据？不含表头。"):
        plain = sq.question_options(question)
        assert not plain["queries"] and sq.count_only(question, plain)
    for question in ("重新计算金额", "计算合计", "再算一下这张表的金额"):
        options = sq.question_options(question)
        assert not options["queries"] and not options.get("filters") and not sq.count_only(question, options)


def test_count_only_formats_totals_without_detail_or_sums():
    question = "按状态分组统计行数"
    options = sq.question_options(question)
    assert sq.wants_row_count(question) and sq.count_only(question, options)
    for mixed in ("按状态分组统计金额和行数", "按状态分组统计行数并列出明细", "分别按状态汇总，注明来源",
                  "统计张三的行数", "有几条记录并给出行号", "按部门汇总数量"):
        assert not sq.count_only(mixed, sq.question_options(mixed)), mixed
    data = ("编号,状态,金额\n" + "P1001,审批通过,90\n" * 30 + "P1002,待审批,20\n").encode()
    result = sq.scan_spreadsheet_bytes("明细.csv", data, **options)
    result["email_id"] = 42
    summary = sq.format_query_result_text(result, count_only=True)
    assert "来源邮件编号：42" in summary and "共命中 31 行" in summary
    assert "审批通过（30 行）" in summary and "待审批（1 行）" in summary and "B:状态" in summary
    assert not any(term in summary for term in ("P1001", "P1002", "未展开", "本页明细", "求和", "C:金额="))
    for header in ("状态说明,备注", "付款状态,审批状态", "状态,状态"):
        ambiguous = sq.scan_spreadsheet_bytes(
            "明细.csv", f"{header}\n审批通过,审批通过\n".encode(), **sq.question_options("统计审批通过的行数"),
        )
        assert ambiguous["scan_incomplete"] and not ambiguous["total_matched_rows"]
        assert "未找到指定列" in sq.format_query_result_text(ambiguous, count_only=True)


def test_blank_sheets_and_missing_columns():
    wb = Workbook()
    wb.active.title = "明细"
    wb.active.append(["编号", "状态"])
    wb.active.append(["A1", "审批通过"])
    wb.create_sheet("备用")
    wb.create_sheet("空格")["C5"] = "  "
    wb.create_sheet("仅表头").append(["编号", "状态"])

    def scan(**kwargs):
        buf = io.BytesIO()
        wb.save(buf)
        return sq.scan_spreadsheet_bytes("审批.xlsx", buf.getvalue(), **kwargs)

    criteria = dict(filters=[{"column": "状态", "op": "eq", "value": "审批通过"}])
    for opts in (criteria, {"group_by": "状态"}, {"sort_by": {"column": "状态", "order": "asc"}}):
        result = scan(**opts)
        assert result["total_matched_rows"] == 1
        assert "未找到指定列" not in result["note"] and not result["truncated"], result
    header = scan(sheet_filter="仅表头", group_by="状态")
    assert header["sheets"][0]["headers"] == ["A:编号", "B:状态"] and header["total_matched_rows"] == 0
    missing = wb.create_sheet("缺少状态")
    missing.append(["编号", "备注"])
    assert "未找到指定列" in scan(**criteria)["note"]
    missing.append(["A2", "审批通过"])
    incomplete = scan(**criteria)
    assert incomplete["total_matched_rows"] == 1 and incomplete["truncated"]
    assert "未找到指定列" in incomplete["note"] and "缺少状态" in incomplete["note"]


def test_merged_amount_and_sheet_selection():
    wb = Workbook()
    ws = wb.active
    ws.title = "1月"
    ws.append(["姓名", "项目", "合计"])
    ws.append(["张三", "A001", 1000])
    ws.append(["张三", "A002", None])
    ws.merge_cells("C2:C3")
    other = wb.create_sheet("11月")
    other.append(["姓名", "项目", "合计"])
    other.append(["张三", "A003", 3000])
    buf = io.BytesIO()
    wb.save(buf)
    raw = buf.getvalue()
    consumed = []
    sq._scan_xlsx(raw, [], row_consumer=lambda *row: consumed.append(row))
    assert consumed == [("1月", 1, {1: "姓名", 2: "项目", 3: "合计"})]
    result = sq.scan_spreadsheet_bytes("项目.xlsx", raw, ["张三"], sheet_filter="1月", group_by="姓名")
    assert result["scanned_sheets"] == 1 and result["total_sheets"] == 2
    sheet = result["sheets"][0]
    assert sheet["matched_count"] == 2 and sheet["column_sums"] == {"C:合计": "1000"}
    assert sheet["groups"] == [{"group": "张三", "row_count": 2, "column_sums": {"C:合计": "1000"}}]
    assert sheet["rows"][1]["merged_from"] == {"C:合计": "R2"}
    subset = sq.scan_spreadsheet_bytes("项目.xlsx", raw, ["A002"])
    assert subset["total_matched_rows"] == 1 and subset["sheets"][0]["column_sums"] == {"C:合计": "1000"}
    split = sq.scan_spreadsheet_bytes("项目.xlsx", raw, sheet_filter="1月", group_by="项目")
    assert "跨越多个组" in split["note"]
    assert all(not g["column_sums"] for g in split["sheets"][0]["groups"])


def test_global_sort_pagination_and_bounded_output():
    raw = ("编号,金额\nA0000,\n" + "".join(f"A{i:04d},{i}\n" for i in range(1, 2004)) + "B2003,2003\n").encode()
    options = {"sort_by": {"column": "金额", "order": "desc"}, "row_limit": 2}
    first = sq.scan_spreadsheet_bytes("排名.csv", raw, **options)
    sheet = first["sheets"][0]
    assert first["truncated"] and sheet["matched_count"] == 2005
    assert [r["cells"]["A:编号"] for r in sheet["rows"]] == ["A2003", "B2003"]
    assert sheet["next_row_offset"] == 2
    late = sq.scan_spreadsheet_bytes("排名.csv", raw, row_offset=2002, **options)
    assert [r["cells"]["A:编号"] for r in late["sheets"][0]["rows"]] == ["A0002", "A0001"]
    assert "其余 1 行未展开" in sq.format_query_result_text(late)
    last = sq.scan_spreadsheet_bytes("排名.csv", raw, row_offset=2004, **options)["sheets"][0]
    assert last["rows"][0]["cells"] == {"A:编号": "A0000"} and last["next_row_offset"] is None
    wide = ("部门,金额,备注\n" + "".join(f"甲部,1,{'字' * 300}\n" for _ in range(5))).encode()
    groups = sq.scan_spreadsheet_bytes("统计.csv", wide, group_by="部门")
    limited = sq.format_query_result_text(groups, max_chars=500)
    assert "B:金额=5" in limited and "甲部（5 行）" in limited and "已截断" in limited


def test_diff_late_changes_and_explicit_boundaries():
    common = "编号,金额\n" + "".join(f"A{i:05d},2\n" for i in range(1, 20_001))
    base = (common + "B00001,10\n").encode()
    target = (common + "B00001,5010\n").encode()
    diff = sq.diff_spreadsheets_bytes("旧.csv", base, "新.csv", target, key_columns=["编号"])
    assert not diff["truncated"]
    sheet = diff["sheet_diffs"][0]
    assert sheet["summary"] == {
        "base_rows": 20_001, "target_rows": 20_001, "added": 0, "removed": 0, "changed": 1, "unchanged": 20_000,
    }
    assert sheet["changed_rows"][0]["target_row"] == 20_002
    assert sheet["column_sum_deltas"]["金额"]["delta"] == sheet["changed_rows"][0]["changes"][0]["delta"] == "5000"
    small = "编号,金额\nA01,1\nA02,2\nA03,3\n".encode()
    changed = "编号,金额\nA01,5\nA02,6\nA03,3\n".encode()
    display = sq.diff_spreadsheets_bytes("旧.csv", small, "新.csv", changed, max_changes=1)
    assert display["truncated"] and "最多显示 1 行" in display["note"]
    assert display["sheet_diffs"][0]["summary"]["changed"] == 2
    assert len(display["sheet_diffs"][0]["changed_rows"]) == 1
    for setting, cap in (("MAX_ROWS_PER_SHEET", 3), ("MAX_COLS", 1), ("MAX_CELL_CHARS", 2)):
        with patch.object(sq, setting, cap):
            assert sq.scan_spreadsheet_bytes("旧.csv", small)["truncated"]
            try:
                sq.diff_spreadsheets_bytes("旧.csv", small, "新.csv", changed)
            except ValueError as exc:
                assert "比对范围超限" in str(exc)
            else:
                raise AssertionError(f"Partial comparison accepted for {setting}")


def test_zip_overview_batch_reporting():
    with tempfile.TemporaryDirectory() as td:
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("资料/明细.csv", "编号,金额\nX01,100")
            z.writestr("资料/预算.csv", "编号,金额\nY01,200")
        name = "汇总.zip"
        path = _write_eml(Path(td), "archive.eml", "表格测试", "", [(name, buf.getvalue())])
        row = {"id": 10, "raw_path": path, "attachments": [{"name": name}]}
        with patch.object(db, "get_email", return_value=row):
            with patch.object(sq, "MAX_BATCH_FILES", 1):
                overview = sq.query_email_spreadsheets_batch([10], overview=True)
                assert overview["truncated"] and "扫描上限" in overview["skipped"][0]["reason"]
                assert overview["results"][0]["archive_member"] == "资料/明细.csv"
                assert overview["results"][0]["filename"] == "汇总.zip / 资料/明细.csv"
            found = sq.query_email_spreadsheets_batch([10], ["Y01"])
            assert not found["truncated"] and found["scanned_files"] == 2 and found["matched_files"] == 1
            assert found["results"][0]["archive_member"] == "资料/预算.csv"
            assert found["unmatched_files"][0]["archive_member"] == "资料/明细.csv"


def test_same_named_attachments_preserve_zero_and_incomplete_sources():
    question = "分别统计这两封邮件附件中审批通过的行数"
    options = sq.question_options(question)
    with tempfile.TemporaryDirectory() as td:
        name = "审批.csv"
        sources = {}
        for eid, subject, content in (
            (101, "本期", "编号,状态\n" + "A,审批通过\n" * 30),
            (102, "上期", "编号,状态\nB,未审批通过\n"),
            (103, "额外附件", "编号,备注\nC,审批通过\n"),
        ):
            path = _write_eml(Path(td), f"{eid}.eml", subject, "", [(name, content.encode())])
            sources[eid] = {"id": eid, "subject": subject, "raw_path": path, "attachments": [{"name": name}]}
        with patch.object(db, "get_email", side_effect=sources.get):
            batch = sq.query_email_spreadsheets_batch([101, 102], filters=options["filters"])
            assert batch["total_matched_rows"] == 30 and batch["truncated"] and not batch["scan_incomplete"]
            current, previous = batch["results"][0], batch["unmatched_files"][0]
            assert current["email_id"] == 101 and current["total_matched_rows"] == 30
            assert previous["email_id"] == 102 and previous["total_matched_rows"] == 0
            text = sq.format_query_result_text({**options, **previous}, count_only=True)
            assert "来源邮件编号：102" in text and "已扫描的 1 个工作表" in text and "共命中 0 行" in text
            incomplete = sq.query_email_spreadsheets_batch([103], filters=options["filters"])
            assert incomplete["scan_incomplete"] and incomplete["unmatched_files"][0]["scan_incomplete"]
            text = sq.format_query_result_text({**options, **incomplete["unmatched_files"][0]}, count_only=True)
            assert "未找到指定列" in text and "未找到匹配行" not in text


def test_harness_single_mail_and_fallback_flows():
    with tempfile.TemporaryDirectory() as td, use(
        {
            "ACCOUNT_ID": "reimburse-test",
            "IMAP_USER": "reader_t00421@example.com",
            "DB_PATH": str(Path(td) / "mail.db"),
        }
    ), patch.object(companion_growth, "safe_record"):
        db.init_db()
        db.save_contact("reader_t00421@example.com", "林小明")
        root = Path(td)

        oct_xlsx = _build_reimbursement_xlsx("示例报销明细（2025年度10月）", "10月明细", filler_rows=2050)
        jan_xlsx = _build_reimbursement_xlsx(
            "示例报销明细（2026年度1月）",
            "1月明细",
            filler_rows=30,
            extra_rows=[["T00421", "林小明", "DEMO25P0333", date(2026, 1, 5), "20260108", "丁市", 110.0, 810.0]],
            merge_tail_person=False,
        )

        p_oct = _write_eml(root, "oct.eml", "示例报销明细（2025年度10月）", "发送2025年10月报销明细，请查收", [("示例报销明细（2025年度）.xlsx", oct_xlsx)])
        p_jan = _write_eml(root, "jan.eml", "示例报销明细（2026年度1月）", "发送2026年1月报销明细，请查收", [("示例报销明细（2026年1月）.xlsx", jan_xlsx)])

        eid_oct = db.upsert_email(
            dict(
                uid=10,
                subject="示例报销明细（2025年度10月）",
                from_addr="sender@example.com",
                from_name="陈小禾",
                date="2025-10-29 08:25",
                body_text="发送2025年10月示例报销明细清单，纸质单据已快递寄出，请查收。",
                raw_path=p_oct,
                attachments=[{"name": "示例报销明细（2025年度）.xlsx", "size": len(oct_xlsx)}],
            )
        )
        eid_jan = db.upsert_email(
            dict(
                uid=11,
                subject="示例报销明细（2026年度1月）",
                from_addr="sender@example.com",
                from_name="陈小禾",
                date="2026-02-04 09:00",
                body_text="发送2026年1月示例报销明细，请查收。",
                raw_path=p_jan,
                attachments=[{"name": "示例报销明细（2026年1月）.xlsx", "size": len(jan_xlsx)}],
            )
        )

        # 1. Self identity extraction from IMAP_USER + contacts
        ident = sq.self_identity_terms()
        assert "林小明" in ident["terms"] and "T00421" in ident["terms"], ident
        entities = sq.extract_question_entities("报销明细里面，我的有哪几条，梳理下")
        assert "林小明" in entities and "T00421" in entities, entities

        # 2. Harness tools: read_attachment (with & without query) & batch query_spreadsheets & scope/exclude guards
        session = harness._HarnessSession("梳理我的报销明细")
        plain_res, _ = session.execute("read_attachment", {"email_id": eid_oct, "attachment_index": 0})
        assert plain_res.get("spreadsheet_overview")
        assert plain_res["spreadsheet_overview"]["sheets"][0]["total_rows"] == 2055
        assert "D:出差时间/开始日期" in plain_res["spreadsheet_overview"]["sheets"][0]["headers"]
        assert "query" in plain_res.get("spreadsheet_tip", "")

        ra_res, ra_detail = session.execute(
            "read_attachment", {"email_id": eid_oct, "attachment_index": 0, "query": "林小明"}
        )
        assert ra_res["untrusted_spreadsheet"]["total_matched_rows"] == 2
        assert ra_res["untrusted_spreadsheet"]["sheets"][0]["column_sums"]["H:合计"] == "3580"
        assert "命中 2 行" in ra_detail

        batch_res, batch_detail = session.execute(
            "query_spreadsheets", {"email_ids": [eid_oct, eid_jan], "queries": ["林小明", "T00421"]}
        )
        assert batch_res["scanned_files"] == 2
        assert batch_res["matched_files"] == 2
        assert batch_res["total_matched_rows"] == 3
        assert "扫描 2 份表格，命中 3 行" == batch_detail
        try:
            sq.query_email_spreadsheets_batch([eid_jan])
        except ValueError as exc:
            assert "检索关键词" in str(exc)
        else:
            raise AssertionError("Batch without criteria requires an explicit overview")
        full = sq.query_email_spreadsheets_batch([eid_jan], overview=True)
        assert full["overview_mode"] and full["total_rows_scanned"] == 34
        assert full["total_matched_rows"] == 31 and full["results"][0]["overview_mode"]
        assert full["results"][0]["sheets"][0]["column_sums"]["H:合计"] == "9810"
        criteria = {
            "filters": [{"column": "合计", "op": "gte", "value": "800"}],
            "group_by": "地点", "sort_by": {"column": "合计", "order": "desc"},
        }
        custom = sq.query_email_spreadsheets_batch([eid_jan], **criteria)
        assert custom["total_matched_rows"] == 1 and not custom["overview_mode"]
        for field, value in criteria.items():
            assert custom[field] == custom["results"][0][field] == value

        # Scope and include_files guards
        scoped = harness._HarnessSession("查表", scope=[eid_oct])
        assert "error" in scoped.execute("query_spreadsheets", {"email_ids": [eid_oct, eid_jan], "queries": ["林小明"]})[0]
        no_files = harness._HarnessSession("查表", include_files=False)
        assert "error" in no_files.execute("query_spreadsheets", {"email_ids": [eid_oct], "queries": ["林小明"]})[0]
        excluded_session = harness._HarnessSession("查表", excluded={eid_oct: [0]})
        ex_res, _ = excluded_session.execute("query_spreadsheets", {"email_ids": [eid_oct], "queries": ["林小明"]})
        assert ex_res["scanned_files"] == 0

        # 3. Harness run_stream injects open_email_id attachment details & self identity hints, emits attachment_index
        seen_prompts = []

        def fake_chat(messages, **kwargs):
            seen_prompts.append(messages)
            if len(seen_prompts) == 1:
                return {
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": None,
                                "tool_calls": [
                                    {
                                        "id": "call_qs",
                                        "type": "function",
                                        "function": {
                                            "name": "query_spreadsheets",
                                            "arguments": json.dumps(
                                                {"email_ids": [eid_oct], "queries": ["林小明", "T00421"]}
                                            ),
                                        },
                                    }
                                ],
                            }
                        }
                    ]
                }
            return {
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "content": f"共找到 2 条报销记录，合计 3580 元 [email_id:{eid_oct}]。",
                        }
                    }
                ]
            }

        with patch.object(client, "available", return_value=True), patch.object(
            client, "chat_completion", side_effect=fake_chat
        ):
            events = list(
                harness.run_stream(
                    "报销明细里面，我的有哪几条，梳理下",
                    open_email_id=eid_oct,
                )
            )
        user_prompt = seen_prompts[0][-1]["content"]
        assert f"email_id={eid_oct}" in user_prompt and "示例报销明细（2025年度）.xlsx" in user_prompt
        assert "林小明" in user_prompt and "T00421" in user_prompt
        qs_steps = [v for k, v in events if k == "tool_step" and v["tool"] == "query_spreadsheets" and v["status"] == "done"]
        assert len(qs_steps) == 1 and qs_steps[0]["email_id"] == eid_oct and qs_steps[0]["attachment_index"] == 0

        # 4. Single-mail 「问小邮」 uses full-sheet spreadsheet_query directly (no 20-call chunk loop!)
        ctx = assistant_mail_context.describe(eid_oct)
        prepared = assistant_mail_context.prepare(ctx, question="报销明细里面，我（林小明）的有那几条，梳理下")
        with patch.object(assistant_documents, "_answer", side_effect=AssertionError("Should not run multi-chunk LLM loop")):
            read_events = list(assistant_mail_context.read("报销明细里面，我（林小明）的有那几条，梳理下", prepared, prepared[0]["_connection"]))
        assert any("全表扫描" in ev[1].get("detail", "") for ev in read_events if ev[0] == "status")
        sheet_mat = prepared[0]
        assert "_spreadsheet_item" not in sheet_mat
        assert "DEMO24P0111" in sheet_mat["text"] and "DEMO24P0222" in sheet_mat["text"] and "3580" in sheet_mat["text"]

        # 5. Offline / model-failure fallback with open_email_id directly returns verified matched rows
        with patch.object(client, "available", return_value=False):
            req = AssistantRequest(question="报销明细里面，我（林小明）的有那几条，梳理下", open_email_id=eid_oct)
            resp = assistant.api_assistant_ask_stream(req)

            async def _collect():
                return [json.loads(line) async for line in resp.body_iterator]

            stream_events = asyncio.run(_collect())
        answer_text = "".join(e.get("content", "") for e in stream_events if e.get("type") == "delta")
        assert "| 行号 |" in answer_text and "| ---: |" in answer_text
        assert "DEMO24P0111" in answer_text and "DEMO24P0222" in answer_text
        assert "3123.4" in answer_text and "3580" in answer_text
        assert f"[email_id:{eid_oct}]" in answer_text
        assert "其他期同类表格邮件" in answer_text

        # 6. Offline / single-turn broad overview on currently open large spreadsheet (no entity keyword)
        with patch.object(client, "available", return_value=False):
            ov_req = AssistantRequest(question="总结一下这张报销表", open_email_id=eid_oct)
            ov_resp = assistant.api_assistant_ask_stream(ov_req)

            async def _collect_ov():
                return [json.loads(line) async for line in ov_resp.body_iterator]

            ov_events = asyncio.run(_collect_ov())
        ov_text = "".join(e.get("content", "") for e in ov_events if e.get("type") == "delta")
        assert "结构概览" in ov_text and "2055" in ov_text and "| 行号 |" in ov_text and "全表数值列本地求和" in ov_text


def main():
    test_engine_large_xlsx_merges_dates_pagination_and_security()
    test_date_filters_directory_headers_and_question_options()
    test_status_counts_grouping_and_source_requests()
    test_count_only_formats_totals_without_detail_or_sums()
    test_blank_sheets_and_missing_columns()
    test_merged_amount_and_sheet_selection()
    test_global_sort_pagination_and_bounded_output()
    test_diff_late_changes_and_explicit_boundaries()
    test_zip_overview_batch_reporting()
    test_same_named_attachments_preserve_zero_and_incomplete_sources()
    test_harness_single_mail_and_fallback_flows()
    print("PASS spreadsheet_query: dates, merged totals, ranking, 20001-row diff, ZIP, Harness batch and offline fallback")


if __name__ == "__main__":
    main()
