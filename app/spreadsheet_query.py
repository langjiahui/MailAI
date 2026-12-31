"""Bounded, read-only structured spreadsheet querying in isolated worker processes.

Supports full-sheet streaming scans over .xlsx, .xls, .csv and .tsv attachments
with multi-row header folding, vertical merged-cell inheritance, Excel date
conversion, whitespace-insensitive matching, and exact Decimal column totals.
Never executes macros, formulas, or external links.
"""
from __future__ import annotations

import csv
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation
import io
from pathlib import Path
import posixpath
import re
import stat
from xml.etree import ElementTree as ET
import zipfile

from . import config, db, parser
from .preview_worker import preview_isolated
from .security.attachments import analyze_attachment

SPREADSHEET_FORMATS = {"xlsx", "xls", "csv", "tsv"}
MAX_FILE = 10 * 1024 * 1024
MAX_BATCH_BYTES = 24 * 1024 * 1024
MAX_BATCH_FILES = 12
MAX_SHEETS = 50
MAX_ROWS_PER_SHEET = 50_000
MAX_COLS = 120
MAX_CELL_CHARS = 500
MAX_ZIP_ENTRIES = 2000
MAX_ZIP_EXPANDED = 64 * 1024 * 1024
MAX_ZIP_ENTRY = 24 * 1024 * 1024
MAX_ZIP_RATIO = 200
MAX_VERTICAL_MERGE_SPAN = 100
HEADER_SCAN_ROWS = 12
DEFAULT_ROW_LIMIT = 40
MAX_ROW_LIMIT = 100

_XLSX_NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
_REL_NS = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
_BUILTIN_DATE_NUM_FMTS = (
    set(range(14, 23))
    | set(range(27, 37))
    | {45, 46, 47}
    | set(range(50, 59))
)
_NON_SUM_HEADER_RE = re.compile(
    r"工号|员工号|员工编号|编号|代码|编码|项目号|项目编号|单号|订单号|流水号|序号|行号|"
    r"日期|时间|年份|月份|手机|电话|联系方式|身份证|证号|账号|卡号|邮编|邮箱|"
    r"\b(?:id|code|no\.?|num|date|time|phone|tel|mobile|year|month)\b",
    re.I,
)
_PURE_NUMBER_RE = re.compile(r"^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$")
_DATE_LIKE_RE = re.compile(
    r"^(?:19|20)\d{2}(?:"
    r"[-/年](?:0?[1-9]|1[0-2])(?:[-/月](?:0?[1-9]|[12]\d|3[01])日?)?"
    r"|\.(?:0?[1-9]|1[0-2])\.(?:0?[1-9]|[12]\d|3[01])"
    r")(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$"
)
_GENERIC_EMAIL_TOKENS = {
    "mail", "info", "admin", "support", "service", "hr", "it", "finance",
    "sales", "office", "contact", "team", "group", "noreply", "no-reply",
    "postmaster", "root", "user", "test", "hello", "work",
}


def file_ext(name: str) -> str:
    return str(name or "").rsplit(".", 1)[-1].lower() if "." in str(name or "") else ""


def is_spreadsheet(name: str) -> bool:
    return file_ext(name) in SPREADSHEET_FORMATS


def _compact(value: str) -> str:
    return re.sub(r"\s+", "", str(value or "")).casefold()


def _col_to_index(letters: str) -> int:
    idx = 0
    for ch in letters.upper():
        if "A" <= ch <= "Z":
            idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return idx


def _index_to_col(idx: int) -> str:
    out = []
    while idx > 0:
        idx, rem = divmod(idx - 1, 26)
        out.append(chr(ord("A") + rem))
    return "".join(reversed(out)) or "A"


def _parse_cell_ref(ref: str) -> tuple[int, int] | None:
    m = re.match(r"^([A-Za-z]+)(\d+)$", ref or "")
    if not m:
        return None
    return int(m.group(2)), _col_to_index(m.group(1))


def _safe_xml_bytes(raw: bytes) -> bytes:
    head = raw[:4096].upper()
    if b"<!DOCTYPE" in head or b"<!ENTITY" in head or b"<!DOCTYPE" in raw.upper() or b"<!ENTITY" in raw.upper():
        raise ValueError("附件包含不支持的 XML 声明")
    return raw


def _is_date_format_code(code: str) -> bool:
    if not code:
        return False
    cleaned = re.sub(r'"[^"]*"', "", code)
    cleaned = re.sub(r"\[[^\]]*\]", "", cleaned)
    cleaned = re.sub(r"\\.", "", cleaned)
    cleaned = re.sub(r"_.", "", cleaned)
    cleaned = re.sub(r"\*.", "", cleaned)
    low = cleaned.lower()
    if any(ch in cleaned for ch in ("年", "月", "日")):
        return True
    if any(tok in low for tok in ("yy", "dd", "hh", "ss")):
        return True
    if "m" in low and any(sep in low for sep in ("-", "/", ":")):
        return True
    return False


def _format_excel_serial(serial_str: str, *, date1904: bool = False, has_time_fmt: bool = False) -> str:
    try:
        num = float(serial_str)
    except (ValueError, TypeError):
        return serial_str
    if not (0 < num < 2_958_466):
        return serial_str
    days = int(num)
    frac = num - days
    base = datetime(1904, 1, 1) if date1904 else datetime(1899, 12, 30)
    try:
        dt = base + timedelta(days=days, seconds=round(frac * 86400))
    except OverflowError:
        return serial_str
    if frac >= 1e-4 or (has_time_fmt and frac > 0):
        return dt.strftime("%Y-%m-%d %H:%M")
    return dt.strftime("%Y-%m-%d")


def _parse_styles(archive: zipfile.ZipFile) -> tuple[set[int], set[int]]:
    """Return (date_style_indexes, time_style_indexes) from xl/styles.xml."""
    if "xl/styles.xml" not in archive.NameToInfo:
        return set(), set()
    try:
        root = ET.fromstring(_safe_xml_bytes(archive.read("xl/styles.xml")))
    except Exception:
        return set(), set()
    custom_fmts: dict[int, str] = {}
    for nf in root.findall(f".//{_XLSX_NS}numFmts/{_XLSX_NS}numFmt"):
        fid = nf.get("numFmtId")
        code = nf.get("formatCode") or ""
        if fid and fid.isdigit():
            custom_fmts[int(fid)] = code
    date_styles: set[int] = set()
    time_styles: set[int] = set()
    xfs = root.find(f"{_XLSX_NS}cellXfs")
    if xfs is None:
        return date_styles, time_styles
    for idx, xf in enumerate(xfs.findall(f"{_XLSX_NS}xf")):
        fid_s = xf.get("numFmtId") or ""
        if not fid_s.isdigit():
            continue
        fid = int(fid_s)
        code = custom_fmts.get(fid, "")
        if fid in _BUILTIN_DATE_NUM_FMTS or _is_date_format_code(code):
            date_styles.add(idx)
            if fid in (18, 19, 20, 21, 22, 45, 46, 47) or any(ch in code.lower() for ch in ("h", "s")):
                time_styles.add(idx)
    return date_styles, time_styles


def _parse_shared_strings(archive: zipfile.ZipFile) -> list[str]:
    if "xl/sharedStrings.xml" not in archive.NameToInfo:
        return []
    raw = _safe_xml_bytes(archive.read("xl/sharedStrings.xml"))
    strings: list[str] = []
    si_tag = _XLSX_NS + "si"
    t_tag = _XLSX_NS + "t"
    for _, elem in ET.iterparse(io.BytesIO(raw), events=("end",)):
        if elem.tag == si_tag:
            strings.append("".join(n.text or "" for n in elem.iter(t_tag)))
            elem.clear()
    return strings


def _ordered_sheets(archive: zipfile.ZipFile) -> tuple[list[tuple[str, str]], bool]:
    names = set(archive.namelist())
    date1904 = False
    sheets = [
        (n, n.rsplit("/", 1)[-1])
        for n in sorted(names)
        if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", n)
    ]
    if "xl/workbook.xml" in names and "xl/_rels/workbook.xml.rels" in names:
        wb_root = ET.fromstring(_safe_xml_bytes(archive.read("xl/workbook.xml")))
        pr = wb_root.find(f"{_XLSX_NS}workbookPr")
        if pr is not None and str(pr.get("date1904") or "").lower() in ("1", "true"):
            date1904 = True
        rels_root = ET.fromstring(_safe_xml_bytes(archive.read("xl/_rels/workbook.xml.rels")))
        relations = {
            r.get("Id"): r.get("Target", "")
            for r in rels_root
            if r.get("TargetMode") != "External"
        }
        ordered = []
        for sheet in wb_root.iter(_XLSX_NS + "sheet"):
            target = relations.get(sheet.get(_REL_NS + "id"), "")
            if not target:
                continue
            path = posixpath.normpath(target.lstrip("/") if target.startswith("/") else "xl/" + target)
            if path.startswith("xl/worksheets/") and path in names:
                ordered.append((path, sheet.get("name") or path))
        if ordered:
            sheets = ordered
    return sheets, date1904


def _extract_merge_ranges(raw_sheet: bytes) -> list[tuple[int, int, int, int]]:
    """Parse <mergeCell ref="A1:B3"/> coordinates without building a full DOM."""
    idx = raw_sheet.find(b"mergeCells")
    if idx < 0:
        return []
    segment = raw_sheet[idx:].decode("utf-8", errors="ignore")
    ranges: list[tuple[int, int, int, int]] = []
    for ref in re.findall(r'ref="([A-Za-z]+\d+:[A-Za-z]+\d+)"', segment):
        left, right = ref.split(":", 1)
        start = _parse_cell_ref(left)
        end = _parse_cell_ref(right)
        if start and end:
            r1, c1 = start
            r2, c2 = end
            if r1 <= r2 and c1 <= c2:
                ranges.append((r1, c1, r2, c2))
    return ranges


def _is_text_header_cell(value: str) -> bool:
    s = str(value or "").strip()
    if not s:
        return False
    if _PURE_NUMBER_RE.match(s) or _DATE_LIKE_RE.match(s):
        return False
    # Compact dates and employee/project codes aren't header labels.
    if re.fullmatch(r"\d{6,}", s) or re.fullmatch(r"[A-Za-z]{1,4}\d{3,}[A-Za-z0-9-]*", s):
        return False
    return True


def _detect_headers(
    buffered: list[tuple[int, dict[int, str]]],
    merges: list[tuple[int, int, int, int]],
) -> tuple[int, dict[int, str]]:
    """Detect 1..3 header rows from initial non-empty rows and return (last_header_row_num, col->header)."""
    if not buffered:
        return 0, {}

    # Propagate merges inside the header scan window so merged parent headers cover child columns.
    window_max_row = buffered[-1][0]
    row_map = {rnum: dict(cells) for rnum, cells in buffered}
    header_merges = [m for m in merges if m[0] <= window_max_row and (m[2] - m[0]) <= 5 and (m[3] - m[1]) <= 40]
    for r1, c1, r2, c2 in header_merges:
        top_val = (row_map.get(r1) or {}).get(c1, "").strip()
        if not top_val:
            continue
        for r in range(r1, min(r2, window_max_row) + 1):
            if r in row_map:
                for c in range(c1, min(c2, MAX_COLS) + 1):
                    if not row_map[r].get(c):
                        row_map[r][c] = top_val

    def _row_stats(rnum: int) -> tuple[int, int, int, float]:
        cells = row_map.get(rnum) or {}
        vals = [v.strip() for v in cells.values() if v.strip()]
        distinct = len(set(vals))
        total = len(vals)
        text_cnt = sum(1 for v in vals if _is_text_header_cell(v))
        num_cnt = sum(1 for v in vals if _PURE_NUMBER_RE.match(v))
        return total, distinct, num_cnt, (text_cnt / total if total else 0.0)

    # Check if there is a multi-column horizontal merge in a row (common for 2-row grouped headers).
    horiz_merge_rows = {r1 for r1, c1, r2, c2 in header_merges if c2 > c1 and (c2 - c1) < 12}

    start_idx = None
    max_distinct = max((_row_stats(r)[1] for r, _ in buffered), default=0)
    min_cols_needed = 2 if max_distinct >= 2 else 1
    for i, (rnum, _) in enumerate(buffered):
        total, distinct, num_cnt, text_ratio = _row_stats(rnum)
        # Skip single-cell or title banner rows when wider rows exist below.
        if distinct < min_cols_needed:
            continue
        # Skip a title and date above a wider table.
        if max_distinct >= 5 and distinct <= 2 and i < len(buffered) - 1:
            continue
        if text_ratio >= 0.6 and num_cnt <= max(1, total // 3):
            start_idx = i
            break

    if start_idx is None:
        return 0, {}

    header_indices = [start_idx]
    for step in (1, 2):
        nxt = start_idx + step
        if nxt >= len(buffered):
            break
        prev_rnum = buffered[header_indices[-1]][0]
        nxt_rnum = buffered[nxt][0]
        if nxt_rnum - prev_rnum > 1:
            break
        total, distinct, num_cnt, text_ratio = _row_stats(nxt_rnum)
        # Text-only data (names, departments, etc.) look like headers. Only
        # fold a second tier when a merged parent actually spans child labels.
        if prev_rnum in horiz_merge_rows and total >= 2 and not num_cnt and text_ratio >= 0.8:
            children = row_map[nxt_rnum]
            if any(
                r1 == prev_rnum and r2 == prev_rnum and c2 > c1
                and len({children.get(c) for c in range(c1, c2 + 1) if children.get(c)}) >= 2
                for r1, c1, r2, c2 in header_merges
            ):
                header_indices.append(nxt)
                continue
        break

    header_rnums = [buffered[i][0] for i in header_indices]
    all_cols = sorted({c for r in header_rnums for c in (row_map.get(r) or {})})
    headers: dict[int, str] = {}
    for c in all_cols:
        parts: list[str] = []
        for r in header_rnums:
            v = re.sub(r"\s+", " ", (row_map.get(r) or {}).get(c, "")).strip()
            if v and (not parts or parts[-1] != v):
                parts.append(v)
        label = "/".join(parts)[:40]
        if label:
            headers[c] = label
    return header_rnums[-1], headers


def _parse_numeric_for_sum(raw: str, header_label: str) -> Decimal | None:
    if not raw or _NON_SUM_HEADER_RE.search(header_label or ""):
        return None
    s = str(raw).strip()
    if not s or _DATE_LIKE_RE.match(s):
        return None
    # Strip optional currency symbols/spaces
    s_clean = re.sub(r"^[¥￥$]|^(?:RMB|CNY|USD)\s*", "", s, flags=re.I).strip()
    if not s_clean or s_clean.endswith("%"):
        return None
    # Skip compact dates and leading-zero IDs.
    digits_only = s_clean.replace(",", "")
    if re.fullmatch(r"20\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])", digits_only):
        return None
    if re.fullmatch(r"0\d{3,}", digits_only):
        return None
    if not re.fullmatch(r"[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?", s_clean):
        return None
    try:
        return Decimal(digits_only)
    except InvalidOperation:
        return None


def _fmt_decimal(value: Decimal) -> str:
    if value == value.to_integral_value():
        return str(int(value))
    normalized = value.normalize()
    s = format(normalized, "f")
    return s


def _col_key(col_idx: int, headers: dict[int, str]) -> str:
    letter = _index_to_col(col_idx)
    label = headers.get(col_idx, "")
    return f"{letter}:{label}" if label else letter


def _normalize_date_key(raw: str) -> str | None:
    s = str(raw or "").strip()
    if not s.startswith(("19", "20")):
        return None
    if re.fullmatch(r"\d{8}", s):
        y, m, d = s[:4], s[4:6], s[6:]
    else:
        matched = re.fullmatch(
            r"(\d{4})([-/.年])(\d{1,2})([-/.月])(\d{1,2})(日?)"
            r"(?:[ T](?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?", s,
        )
        if not matched:
            return None
        y, sep1, m, sep2, d, suffix = matched.groups()
        if (sep1, sep2) != ("年", "月") and (sep1 != sep2 or suffix):
            return None
    try:
        return datetime(int(y), int(m), int(d)).strftime("%Y%m%d")
    except ValueError:
        return None


def _parse_comparable_decimal(raw: str) -> Decimal | None:
    s = str(raw or "").strip()
    if not s:
        return None
    s_clean = re.sub(r"^[¥￥$]|^(?:RMB|CNY|USD)\s*", "", s, flags=re.I).strip().rstrip("%")
    digits = s_clean.replace(",", "")
    if not re.fullmatch(r"[+-]?\d+(?:\.\d+)?", digits):
        return None
    try:
        return Decimal(digits)
    except InvalidOperation:
        return None


def _match_column(col_spec: str, headers: dict[int, str], seen_cols: set[int]) -> int | None:
    spec = str(col_spec or "").strip()
    if not spec:
        return None
    spec_low = spec.casefold()
    spec_compact = _compact(spec)
    # 1. Exact col_letter:label or exact column letter
    for c in sorted(seen_cols | set(headers.keys())):
        if _col_key(c, headers).casefold() == spec_low:
            return c
    if re.fullmatch(r"[A-Za-z]{1,3}", spec):
        idx = _col_to_index(spec)
        if idx in headers or idx in seen_cols:
            return idx
    # 2. Exact header label match
    if spec_compact.endswith("状态"):
        # A status field can be qualified (e.g. 审批状态), but 状态说明 is
        # not a status. Do not guess when several fields match.
        exact = [c for c, lbl in headers.items() if _compact(lbl) == spec_compact]
        candidates = exact or [c for c, lbl in headers.items() if _compact(lbl).endswith(spec_compact)]
        return candidates[0] if len(candidates) == 1 else None
    for c, lbl in sorted(headers.items()):
        if _compact(lbl) == spec_compact:
            return c
    if spec_compact in ("金额", "总金额", "总额"):
        for alias in ("合计", "总金额", "总额", "金额"):
            for c, lbl in sorted(headers.items()):
                if _compact(lbl) == alias:
                    return c
    # 3. Substring header label match
    for c, lbl in sorted(headers.items()):
        if spec_compact and spec_compact in _compact(lbl):
            return c
    return None


def _eval_filter(cell_val: str, op: str, value, value2=None) -> bool:
    op = str(op or "eq").strip().lower()
    raw = str(cell_val or "").strip()
    target = "" if value is None else str(value).strip()
    if op == "contains":
        return bool(_compact(target)) and _compact(target) in _compact(raw)
    if op == "not_contains":
        return not (bool(_compact(target)) and _compact(target) in _compact(raw))
    if op in ("eq", "neq"):
        d1, d2 = _parse_comparable_decimal(raw), _parse_comparable_decimal(target)
        if d1 is not None and d2 is not None:
            same = d1 == d2
        else:
            dt1, dt2 = _normalize_date_key(raw), _normalize_date_key(target)
            if dt1 and dt2:
                same = dt1 == dt2
            else:
                same = _compact(raw) == _compact(target)
        return same if op == "eq" else not same

    # Ordering ops: try date first when both look like dates, else Decimal
    dt_cell = _normalize_date_key(raw)
    dt_val = _normalize_date_key(target)
    if dt_cell and dt_val:
        if op == "gt":
            return dt_cell > dt_val
        if op == "gte":
            return dt_cell >= dt_val
        if op == "lt":
            return dt_cell < dt_val
        if op == "lte":
            return dt_cell <= dt_val
        if op == "between":
            dt_val2 = _normalize_date_key("" if value2 is None else str(value2))
            return bool(dt_val2 and dt_val <= dt_cell <= dt_val2)
        return False

    num_cell = _parse_comparable_decimal(raw)
    num_val = _parse_comparable_decimal(target)
    if num_cell is None or num_val is None:
        return False
    if op == "gt":
        return num_cell > num_val
    if op == "gte":
        return num_cell >= num_val
    if op == "lt":
        return num_cell < num_val
    if op == "lte":
        return num_cell <= num_val
    if op == "between":
        num_val2 = _parse_comparable_decimal("" if value2 is None else str(value2))
        return num_val2 is not None and num_val <= num_cell <= num_val2
    return False


def _sort_key_value(raw: str, descending: bool):
    # Missing values and uncached formulas must never outrank real amounts.
    if not raw.strip() or raw.startswith("公式未缓存"):
        return (-2 if descending else 3, "")
    dt = _normalize_date_key(raw)
    if dt:
        return (0, dt)
    num = _parse_comparable_decimal(raw)
    if num is not None:
        return (1, num)
    return (-1 if descending else 2, _compact(raw))


MAX_GROUPS = 50
MAX_ZIP_ARCHIVE_ENTRIES = 128
MAX_ZIP_ARCHIVE_EXPANDED = 40 * 1024 * 1024


class _DiffBudget:
    """Bound all retained rows across one workbook, including repeated shared strings."""

    def __init__(self):
        self.rows = 100_000
        self.cells = 600_000
        self.characters = 16_000_000

    def consume(self, cells: dict[int, str]) -> None:
        self.rows -= 1
        self.cells -= len(cells)
        self.characters -= sum(map(len, cells.values()))
        if min(self.rows, self.cells, self.characters) < 0:
            raise ValueError("表格比对范围超限，请拆分后再比对")


def _normalize_xlsx_number(raw_val: str) -> str:
    """Clean IEEE-754 float noise (39.600000000000001 -> 39.6) and scientific notation (1.2E5 -> 120000) while preserving pure integer strings."""
    s = str(raw_val or "").strip()
    if not s or re.fullmatch(r"[+-]?\d+", s):
        return s
    if "." not in s and "e" not in s.lower():
        return s
    try:
        f = float(s)
        d = Decimal(f"{f:.15g}")
        return _fmt_decimal(d)
    except (ValueError, OverflowError, InvalidOperation):
        return s


class _SheetAccumulator:
    """Streams rows of a single sheet, resolves headers/merges, filters matches, groups, sorts, and sums numeric columns."""

    def __init__(
        self,
        sheet_name: str,
        queries: list[str],
        match_mode: str,
        row_offset: int,
        row_limit: int,
        merges: list[tuple[int, int, int, int]] | None = None,
        *,
        filters: list[dict] | None = None,
        group_by: str = "",
        sort_by: dict | None = None,
        max_row_cap: int = MAX_ROW_LIMIT,
        diff_budget: _DiffBudget | None = None,
    ):
        self.sheet_name = sheet_name
        self.compact_queries = [_compact(q) for q in queries if _compact(q)]
        self.match_mode = match_mode if match_mode in ("any", "all") else "any"
        self.row_offset = max(0, int(row_offset))
        self.row_limit = max(1, min(int(row_limit), max(MAX_ROW_LIMIT, int(max_row_cap))))
        self.merges = merges or []
        self.filters = [f for f in (filters or []) if isinstance(f, dict) and f.get("column")][:8]
        self.group_by = str(group_by or "").strip()
        self.sort_by = sort_by if isinstance(sort_by, dict) and sort_by.get("column") else None
        self._descending = str((self.sort_by or {}).get("order") or "desc").lower() != "asc"
        self._diff_budget = diff_budget
        self.total_rows = 0
        self.data_rows_scanned = 0
        self.row_limit_reached = False
        self.cells_truncated = False
        self.uncached_formulas: list[str] = []

        # Vertical merge index: top_left (r1, c1) -> (r2, c2) and column lookup for active merges
        self._vmerge_starts: dict[tuple[int, int], tuple[int, int]] = {}
        self._vmerge_active: dict[int, tuple[int, int, int, str]] = {}  # col -> (r2, src_row, src_col, value)
        self._summed_merges: dict[int, tuple[int, str]] = {}
        self._ambiguous_group_cols: set[int] = set()
        for r1, c1, r2, c2 in self.merges:
            if r2 > r1 and (r2 - r1) <= MAX_VERTICAL_MERGE_SPAN and (c2 - c1) <= 1:
                self._vmerge_starts[(r1, c1)] = (r2, c2)

        self._buffered: list[tuple[int, dict[int, str]]] = []
        self._header_resolved = False
        self.last_header_row = 0
        self.headers: dict[int, str] = {}
        self.seen_cols: set[int] = set()
        self._resolved_filters: list[tuple[int | None, str, object, object]] = []
        self._group_col: int | None = None
        self._sort_col: int | None = None

        self.matched_count = 0
        self.matched_rows: list[dict] = []
        self._sortable_rows: list[tuple[tuple, int, dict, dict]] = []
        self.sample_tail: list[dict] = []
        self._col_sums: dict[int, Decimal] = {}
        self._col_num_counts: dict[int, int] = {}
        self._groups: dict[str, dict] = {}

    def record_uncached_formula(self, ref: str) -> None:
        if len(self.uncached_formulas) < 20:
            self.uncached_formulas.append(ref)

    def _apply_vertical_merges(self, row_num: int, cells: dict[int, str]) -> dict[int, int]:
        inherited: dict[int, int] = {}
        # Drop expired active merges
        for col in [c for c, (r2, _, _, _) in self._vmerge_active.items() if row_num > r2]:
            del self._vmerge_active[col]
        # Register newly started merges at this row
        for col, val in list(cells.items()):
            span = self._vmerge_starts.get((row_num, col))
            if span and val.strip():
                r2, c2 = span
                for c in range(col, min(c2, MAX_COLS) + 1):
                    self._vmerge_active[c] = (r2, row_num, col, val)
        # Fill inherited values into empty slots on subsequent rows
        for col, (r2, src_row, _, val) in self._vmerge_active.items():
            if row_num > src_row and row_num <= r2 and not cells.get(col, "").strip():
                cells[col] = val
                inherited[col] = src_row
        return inherited

    def _format_row(self, row_num: int, cells: dict[int, str], inherited: dict[int, int]) -> dict:
        formatted = {
            _col_key(col, self.headers): cells[col].strip()[:MAX_CELL_CHARS]
            for col in sorted(cells) if cells[col].strip()
        }
        entry = {"row_number": row_num, "cells": formatted}
        if inherited:
            entry["merged_from"] = {
                _col_key(col, self.headers): f"R{src}" for col, src in sorted(inherited.items())
            }
        return entry

    def _rank_rows(self):
        # Keep the requested prefix after each batch. A later match can still
        # displace the current best row. Stable ties retain original row order.
        self._sortable_rows.sort(key=lambda row: row[0], reverse=self._descending)
        del self._sortable_rows[self.row_offset + self.row_limit:]

    def _process_data_row(self, row_num: int, cells: dict[int, str], inherited: dict[int, int]) -> None:
        if not any(v.strip() for v in cells.values()):
            return
        self.data_rows_scanned += 1
        self.seen_cols.update(cells.keys())

        if self.compact_queries:
            compact_cells = [_compact(v) for v in cells.values() if v]
            if self.match_mode == "all":
                hit = all(any(q in cv for cv in compact_cells) for q in self.compact_queries)
            else:
                hit = any(q in cv for q in self.compact_queries for cv in compact_cells)
            if not hit:
                return

        if self._resolved_filters:
            for col_idx, op, val, val2 in self._resolved_filters:
                if col_idx is None:
                    return
                if not _eval_filter(cells.get(col_idx, ""), op, val, val2):
                    return

        idx = self.matched_count
        self.matched_count += 1
        gval = ""
        if self._group_col is not None:
            gval = re.sub(r"\s+", " ", cells.get(self._group_col, "")).strip() or "（空）"

        # Exact numeric column sums across ALL matched rows (never truncated by pagination!)
        row_nums: dict[int, Decimal] = {}
        for col, val in cells.items():
            dec = _parse_numeric_for_sum(val, self.headers.get(col, ""))
            if dec is not None:
                # Inheritance is necessary for filters but a merged amount is
                # one physical cell. Count it once, even for a filtered subset.
                if col in self._vmerge_active:
                    _, src_row, src_col, _ = self._vmerge_active[col]
                    if col != src_col:
                        continue
                    prev = self._summed_merges.get(col)
                    if prev and prev[0] == src_row:
                        if prev[1] != gval:
                            self._ambiguous_group_cols.add(col)
                        continue
                    self._summed_merges[col] = (src_row, gval)
                row_nums[col] = dec
                self._col_sums[col] = self._col_sums.get(col, Decimal(0)) + dec
                self._col_num_counts[col] = self._col_num_counts.get(col, 0) + 1

        if self._group_col is not None:
            bucket = self._groups.get(gval)
            if bucket is None:
                bucket = {"count": 0, "sums": {}}
                self._groups[gval] = bucket
            bucket["count"] += 1
            for col, dec in row_nums.items():
                bucket["sums"][col] = bucket["sums"].get(col, Decimal(0)) + dec

        if self.sort_by and not self.group_by and self._sort_col is not None:
            key = _sort_key_value(cells.get(self._sort_col, ""), self._descending)
            self._sortable_rows.append((key, row_num, cells, inherited))
            if len(self._sortable_rows) >= 2 * max(128, self.row_offset + self.row_limit):
                self._rank_rows()
        elif self.row_offset <= idx < self.row_offset + self.row_limit:
            if self._diff_budget:
                self._diff_budget.consume(cells)
            self.matched_rows.append(self._format_row(row_num, cells, inherited))
        elif not self.compact_queries and not self._resolved_filters:
            # In overview mode (no query/filter), keep last 5 rows as tail sample
            self.sample_tail.append(self._format_row(row_num, cells, inherited))
            if len(self.sample_tail) > 5:
                self.sample_tail.pop(0)

    def _flush_buffer(self) -> None:
        if self._header_resolved:
            return
        self._header_resolved = True
        self.last_header_row, self.headers = _detect_headers(self._buffered, self.merges)
        self.seen_cols.update(self.headers.keys())
        for _, cdict in self._buffered:
            self.seen_cols.update(cdict.keys())
        if self.filters:
            self._resolved_filters = [
                (
                    _match_column(str(f.get("column") or ""), self.headers, self.seen_cols),
                    str(f.get("op") or "eq"),
                    f.get("value"),
                    f.get("value2"),
                )
                for f in self.filters
            ]
        if self.group_by:
            self._group_col = _match_column(self.group_by, self.headers, self.seen_cols)
        if self.sort_by:
            self._sort_col = _match_column(str(self.sort_by.get("column") or ""), self.headers, self.seen_cols)
        for rnum, cells in self._buffered:
            if rnum <= self.last_header_row:
                continue
            inherited = self._apply_vertical_merges(rnum, cells)
            self._process_data_row(rnum, cells, inherited)
        self._buffered.clear()

    def feed_row(self, row_num: int, cells: dict[int, str]) -> bool:
        """Feed one row. Returns False if MAX_ROWS_PER_SHEET has been exceeded."""
        self.total_rows += 1
        if self.total_rows > MAX_ROWS_PER_SHEET:
            self.row_limit_reached = True
            return False
        if not any(v.strip() for v in cells.values()):
            return True
        if not self._header_resolved:
            self._buffered.append((row_num, cells))
            if len(self._buffered) >= HEADER_SCAN_ROWS:
                self._flush_buffer()
            return True
        inherited = self._apply_vertical_merges(row_num, cells)
        self._process_data_row(row_num, cells, inherited)
        return True

    def finish(self) -> dict:
        self._flush_buffer()
        ordered_cols = sorted(self.seen_cols | set(self.headers.keys()))
        header_list = [_col_key(c, self.headers) for c in ordered_cols[:MAX_COLS]]
        col_sums = {
            _col_key(col, self.headers): _fmt_decimal(total)
            for col, total in sorted(self._col_sums.items())
            if self._col_num_counts.get(col, 0) > 0
        }
        if self._sortable_rows:
            self._rank_rows()
            self.matched_rows = [
                self._format_row(num, cells, inherited)
                for _, num, cells, inherited in self._sortable_rows[self.row_offset:]
            ]
            self._sortable_rows.clear()
        next_offset = (
            self.row_offset + len(self.matched_rows)
            if self.matched_rows and self.row_offset + len(self.matched_rows) < self.matched_count
            else None
        )
        result = {
            "sheet_name": self.sheet_name,
            "total_rows": min(self.total_rows, MAX_ROWS_PER_SHEET),
            "data_rows": self.data_rows_scanned,
            "row_limit_reached": self.row_limit_reached,
            "headers": header_list,
            "matched_count": self.matched_count,
            "returned_count": len(self.matched_rows),
            "next_row_offset": next_offset,
            "rows": self.matched_rows,
            "column_sums": col_sums,
        }
        if self.cells_truncated:
            result["cells_truncated"] = True
        unresolved = [
            str(f["column"]) for f, (idx, _, _, _) in zip(self.filters, self._resolved_filters) if idx is None
        ]
        if self.group_by and self._group_col is None:
            unresolved.append(self.group_by)
        if self.sort_by and self._sort_col is None and not (
            self.group_by and str(self.sort_by["column"]).casefold() in ("count", "row_count", "行数", "条数")
        ):
            unresolved.append(str(self.sort_by["column"]))
        # Styled or whitespace-only rows can exist on a blank worksheet.
        # A header-only sheet still has columns and must be validated.
        if unresolved and ordered_cols:
            result["unresolved_columns"] = unresolved
        if self._ambiguous_group_cols:
            result["ambiguous_group_columns"] = [_col_key(c, self.headers) for c in sorted(self._ambiguous_group_cols)]
        if self.group_by and self._group_col is not None:
            sort_spec = str((self.sort_by or {}).get("column") or "").strip()
            sort_col = (
                None
                if sort_spec.casefold() in ("", "count", "row_count", "行数", "条数")
                else _match_column(sort_spec, self.headers, self.seen_cols)
            )
            if sort_col in self._ambiguous_group_cols:
                sort_col = None
            ranked = sorted(
                self._groups.items(),
                key=lambda kv: (
                    kv[1]["sums"].get(sort_col, Decimal(0)) if sort_col is not None else kv[1]["count"],
                    kv[1]["count"],
                    kv[0],
                ),
                reverse=self._descending,
            )
            result["group_by"] = _col_key(self._group_col, self.headers)
            result["total_groups"] = len(ranked)
            result["groups"] = [
                {
                    "group": gname,
                    "row_count": info["count"],
                    "column_sums": {
                        _col_key(c, self.headers): _fmt_decimal(tot)
                        for c, tot in sorted(info["sums"].items())
                        if c not in self._ambiguous_group_cols
                    },
                }
                for gname, info in ranked[:MAX_GROUPS]
            ]
        if self.sample_tail and not self.compact_queries and not self._resolved_filters:
            result["tail_sample_rows"] = self.sample_tail
        if self.uncached_formulas:
            result["uncached_formula_cells"] = self.uncached_formulas
        return result


def _scan_xlsx(
    raw: bytes,
    queries: list[str],
    *,
    sheet_filter: str = "",
    match_mode: str = "any",
    row_offset: int = 0,
    row_limit: int = DEFAULT_ROW_LIMIT,
    filters: list[dict] | None = None,
    group_by: str = "",
    sort_by: dict | None = None,
    max_row_cap: int = MAX_ROW_LIMIT,
    row_consumer=None,
    diff_budget: _DiffBudget | None = None,
) -> dict:
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        infos = z.infolist()
        if (
            len(infos) > MAX_ZIP_ENTRIES
            or sum(i.file_size for i in infos) > MAX_ZIP_EXPANDED
            or any(
                i.file_size > MAX_ZIP_ENTRY or i.file_size > max(i.compress_size, 1) * MAX_ZIP_RATIO
                for i in infos
            )
        ):
            raise ValueError("文档展开后过大，请先拆分")
        if any("vbaproject" in i.filename.lower() for i in infos):
            raise ValueError("暂不分析含宏的附件，请导出为无宏文档或 PDF")

        strings = _parse_shared_strings(z)
        date_styles, time_styles = _parse_styles(z)
        sheets, date1904 = _ordered_sheets(z)
        total_sheets = len(sheets)
        sf_low = sheet_filter.strip().casefold()
        if sf_low:
            exact = [(p, t) for p, t in sheets if sf_low == t.casefold()]
            sheets = exact or [(p, t) for p, t in sheets if sf_low in t.casefold()]

        row_tag = _XLSX_NS + "row"
        c_tag = _XLSX_NS + "c"
        v_tag = _XLSX_NS + "v"
        f_tag = _XLSX_NS + "f"
        t_tag = _XLSX_NS + "t"

        sheet_results: list[dict] = []
        for path, title in sheets[:MAX_SHEETS]:
            raw_sheet = _safe_xml_bytes(z.read(path))
            merges = _extract_merge_ranges(raw_sheet)
            acc = _SheetAccumulator(
                title, queries, match_mode, row_offset, row_limit, merges,
                filters=filters, group_by=group_by, sort_by=sort_by, max_row_cap=max_row_cap,
                diff_budget=diff_budget,
            )
            auto_row = 0
            for _, elem in ET.iterparse(io.BytesIO(raw_sheet), events=("end",)):
                if elem.tag != row_tag:
                    continue
                r_attr = elem.get("r")
                row_num = int(r_attr) if r_attr and r_attr.isdigit() else auto_row + 1
                auto_row = row_num
                cells: dict[int, str] = {}
                auto_col = 0
                for cell in elem:
                    if cell.tag != c_tag:
                        continue
                    ref = cell.get("r") or ""
                    parsed = _parse_cell_ref(ref)
                    col_idx = parsed[1] if parsed else auto_col + 1
                    auto_col = col_idx
                    if col_idx > MAX_COLS:
                        acc.cells_truncated = True
                        continue
                    ctype = cell.get("t") or ""
                    style_s = cell.get("s") or ""
                    style_idx = int(style_s) if style_s.isdigit() else -1
                    v_node = cell.find(v_tag)
                    f_node = cell.find(f_tag)
                    val = v_node.text if (v_node is not None and v_node.text is not None) else ""
                    if ctype == "s":
                        val = strings[int(val)] if val.isdigit() and int(val) < len(strings) else ""
                    elif ctype == "inlineStr":
                        val = "".join(n.text or "" for n in cell.iter(t_tag))
                    elif ctype == "b":
                        val = "TRUE" if val == "1" else "FALSE"
                    elif ctype not in ("str", "e") and val:
                        if style_idx in date_styles:
                            val = _format_excel_serial(
                                val, date1904=date1904, has_time_fmt=style_idx in time_styles
                            )
                        else:
                            val = _normalize_xlsx_number(val)
                    if f_node is not None and not val.strip():
                        formula_txt = (f_node.text or "").strip()
                        val = f"公式未缓存(={formula_txt[:60]})" if formula_txt else "公式未缓存"
                        acc.record_uncached_formula(ref or f"{_index_to_col(col_idx)}{row_num}")
                    if val:
                        if len(val) > MAX_CELL_CHARS:
                            acc.cells_truncated = True
                        cells[col_idx] = val[:MAX_CELL_CHARS]
                elem.clear()
                if row_consumer is not None:
                    if not row_consumer(title, row_num, cells):
                        return {}
                elif not acc.feed_row(row_num, cells):
                    break
            sheet_results.append(acc.finish())

    return {
        "total_sheets": total_sheets,
        "scanned_sheets": len(sheet_results),
        "sheet_limit_reached": len(sheets) > MAX_SHEETS,
        "sheets": sheet_results,
    }


def _scan_xls(
    raw: bytes,
    name: str,
    content_type: str,
    queries: list[str],
    *,
    sheet_filter: str = "",
    match_mode: str = "any",
    row_offset: int = 0,
    row_limit: int = DEFAULT_ROW_LIMIT,
    filters: list[dict] | None = None,
    group_by: str = "",
    sort_by: dict | None = None,
    max_row_cap: int = MAX_ROW_LIMIT,
    row_consumer=None,
    diff_budget: _DiffBudget | None = None,
) -> dict:
    if analyze_attachment(name, content_type, raw).get("has_macro"):
        raise ValueError("暂不分析含宏的旧版 XLS，请另存为无宏 XLSX 或 PDF")
    import xlrd

    try:
        book = xlrd.open_workbook(file_contents=raw, on_demand=True, formatting_info=True)
    except Exception:
        book = xlrd.open_workbook(file_contents=raw, on_demand=True)
    try:
        total_sheets = int(book.nsheets)
        sf_low = sheet_filter.strip().casefold()
        exact = sf_low and any(sf_low == t.casefold() for t in book.sheet_names())
        sheet_results: list[dict] = []
        scanned = 0
        limited = False
        for s_idx in range(total_sheets):
            sheet = book.sheet_by_index(s_idx)
            title = str(sheet.name)
            if sf_low and (sf_low != title.casefold() if exact else sf_low not in title.casefold()):
                book.unload_sheet(s_idx)
                continue
            if scanned >= MAX_SHEETS:
                limited = True
                break
            scanned += 1
            raw_merges = getattr(sheet, "merged_cells", None) or []
            merges = [
                (int(rlo) + 1, int(clo) + 1, int(rhi), int(chi))
                for rlo, rhi, clo, chi in raw_merges
                if rhi > rlo and chi > clo
            ]
            acc = _SheetAccumulator(
                title, queries, match_mode, row_offset, row_limit, merges,
                filters=filters, group_by=group_by, sort_by=sort_by, max_row_cap=max_row_cap,
                diff_budget=diff_budget,
            )
            nrows = int(sheet.nrows)
            ncols = min(int(sheet.ncols), MAX_COLS)
            acc.cells_truncated = int(sheet.ncols) > MAX_COLS
            for r in range(nrows):
                cells: dict[int, str] = {}
                for c in range(ncols):
                    cell = sheet.cell(r, c)
                    val = cell.value
                    if cell.ctype == xlrd.XL_CELL_DATE:
                        try:
                            dt = xlrd.xldate_as_datetime(val, book.datemode)
                            val = dt.strftime("%Y-%m-%d %H:%M") if (dt.hour or dt.minute) else dt.strftime("%Y-%m-%d")
                        except (ValueError, OverflowError):
                            val = str(val)
                    elif cell.ctype == xlrd.XL_CELL_BOOLEAN:
                        val = "TRUE" if val else "FALSE"
                    elif cell.ctype in (xlrd.XL_CELL_EMPTY, xlrd.XL_CELL_BLANK):
                        val = ""
                    elif isinstance(val, float) and val.is_integer():
                        val = str(int(val))
                    else:
                        val = str(val)
                    if val:
                        if len(val) > MAX_CELL_CHARS:
                            acc.cells_truncated = True
                        cells[c + 1] = val[:MAX_CELL_CHARS]
                if row_consumer is not None:
                    if not row_consumer(title, r + 1, cells):
                        return {}
                elif not acc.feed_row(r + 1, cells):
                    break
            book.unload_sheet(s_idx)
            sheet_results.append(acc.finish())
    finally:
        book.release_resources()
    return {
        "total_sheets": total_sheets,
        "scanned_sheets": len(sheet_results),
        "sheet_limit_reached": limited,
        "sheets": sheet_results,
    }


def delimited_rows(raw: bytes, ext: str):
    """Decode CSV/TSV records identically for queries and row-level previews."""
    for encoding in ("utf-8-sig", "utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "gb18030"):
        try:
            text = raw.decode(encoding)
        except UnicodeError:
            continue
        if "\x00" not in text:
            return csv.reader(io.StringIO(text, newline=""), delimiter="\t" if ext == "tsv" else ",")
    raise ValueError("文本编码不支持或内容不是纯文本，请另存为 UTF-8")


def _scan_csv(
    raw: bytes,
    ext: str,
    queries: list[str],
    *,
    match_mode: str = "any",
    row_offset: int = 0,
    row_limit: int = DEFAULT_ROW_LIMIT,
    filters: list[dict] | None = None,
    group_by: str = "",
    sort_by: dict | None = None,
    max_row_cap: int = MAX_ROW_LIMIT,
    diff_budget: _DiffBudget | None = None,
) -> dict:
    reader = delimited_rows(raw, ext)
    acc = _SheetAccumulator(
        "Sheet1", queries, match_mode, row_offset, row_limit,
        filters=filters, group_by=group_by, sort_by=sort_by, max_row_cap=max_row_cap,
        diff_budget=diff_budget,
    )
    for row_num, row in enumerate(reader, 1):
        if len(row) > MAX_COLS or any(len(v) > MAX_CELL_CHARS for v in row):
            acc.cells_truncated = True
        cells = {c + 1: str(v)[:MAX_CELL_CHARS] for c, v in enumerate(row[:MAX_COLS]) if str(v).strip()}
        if not acc.feed_row(row_num, cells):
            break
    return {"total_sheets": 1, "scanned_sheets": 1, "sheets": [acc.finish()]}


def iter_zip_spreadsheets(raw_zip: bytes, filename_filter: str = "", *, warnings: list[str] | None = None) -> list[dict]:
    """Safely extract single-layer spreadsheet members from a ZIP archive in memory."""
    if not raw_zip or len(raw_zip) > MAX_FILE:
        return []
    fn_low = str(filename_filter or "").strip().casefold()
    members: list[dict] = []
    expanded = 0

    def warn(reason: str) -> None:
        if warnings is not None and reason not in warnings:
            warnings.append(reason)

    try:
        with zipfile.ZipFile(io.BytesIO(raw_zip)) as z:
            infos = z.infolist()
            if len(infos) > MAX_ZIP_ARCHIVE_ENTRIES:
                raise ValueError("压缩包超过安全读取上限，请拆分后重试。")
            for info in infos:
                if info.is_dir():
                    continue
                name = info.orig_filename
                if not info.flag_bits & 0x800 and not name.isascii():
                    try:
                        name = name.encode("cp437").decode("gb18030")
                    except UnicodeError:
                        pass
                clean = name.replace("\\", "/").removeprefix("./")
                if (
                    clean.startswith("__MACOSX/")
                    or clean.rsplit("/", 1)[-1] == ".DS_Store"
                    or ":" in clean
                    or any(p in ("", ".", "..") for p in clean.split("/"))
                ):
                    continue
                if not is_spreadsheet(clean):
                    continue
                if fn_low and fn_low not in clean.casefold():
                    continue
                mode = stat.S_IFMT(info.external_attr >> 16)
                if info.flag_bits & 1 or mode not in (0, stat.S_IFREG):
                    warn("部分表格已加密或文件类型不受支持")
                    continue
                if len(clean) >= 240:
                    warn("部分表格路径过长，无法准确定位")
                    continue
                if not 0 < info.file_size <= min(MAX_FILE, max(info.compress_size, 1) * MAX_ZIP_RATIO):
                    warn("部分表格为空或超过安全读取上限")
                    continue
                if len(members) >= MAX_BATCH_FILES:
                    warn(f"达到单次批量扫描上限（{MAX_BATCH_FILES} 份表格）")
                    break
                if expanded + info.file_size > MAX_ZIP_ARCHIVE_EXPANDED:
                    warn("压缩包内表格展开后过大，请拆分后重试")
                    break
                try:
                    data = z.read(info)
                except (NotImplementedError, RuntimeError, zipfile.BadZipFile):
                    warn("部分表格无法解压，请检查压缩格式或文件是否损坏")
                    continue
                if len(data) > MAX_FILE:
                    warn("部分表格超过安全读取上限")
                    continue
                expanded += len(data)
                members.append({"member": clean, "name": clean.rsplit("/", 1)[-1], "payload": data})
    except zipfile.BadZipFile as exc:
        raise ValueError("压缩包损坏或格式与扩展名不符。") from exc
    return members


def scan_spreadsheet_bytes(
    name: str,
    raw: bytes,
    queries: list[str] | None = None,
    *,
    content_type: str = "",
    sheet_filter: str = "",
    match_mode: str = "any",
    row_offset: int = 0,
    row_limit: int = DEFAULT_ROW_LIMIT,
    filters: list[dict] | None = None,
    group_by: str = "",
    sort_by: dict | None = None,
    max_row_cap: int = MAX_ROW_LIMIT,
    _diff_budget: _DiffBudget | None = None,
) -> dict:
    """In-process spreadsheet scan (call via preview_isolated in production)."""
    if not raw or len(raw) > MAX_FILE:
        raise ValueError("附件为空或超过 10 MB，请先拆分")
    ext = file_ext(name)
    clean_queries = [str(q).strip()[:80] for q in (queries or []) if str(q).strip()][:8]
    clean_filters = [f for f in (filters or []) if isinstance(f, dict) and f.get("column")][:8]
    params = dict(
        match_mode=match_mode, row_offset=row_offset, row_limit=row_limit,
        filters=clean_filters, group_by=group_by, sort_by=sort_by,
        max_row_cap=max_row_cap, diff_budget=_diff_budget,
    )
    if ext == "xlsx":
        data = _scan_xlsx(raw, clean_queries, sheet_filter=sheet_filter, **params)
    elif ext == "xls":
        data = _scan_xls(raw, name, content_type, clean_queries, sheet_filter=sheet_filter, **params)
    elif ext in ("csv", "tsv"):
        data = _scan_csv(raw, ext, clean_queries, **params)
    else:
        raise ValueError("仅支持 XLSX、XLS、CSV、TSV 表格文件")

    all_sheets = data["sheets"]
    total_matched = sum(s["matched_count"] for s in all_sheets)
    total_rows_scanned = sum(s["total_rows"] for s in all_sheets)
    truncated_rows = any(s.get("row_limit_reached") for s in all_sheets)
    truncated_cells = any(s.get("cells_truncated") for s in all_sheets)
    limited = bool(data.get("sheet_limit_reached") or truncated_rows or truncated_cells)
    if limited and _diff_budget is not None:
        raise ValueError("表格比对范围超限，请拆分后再比对")
    if clean_queries or clean_filters:
        matched_sheets = [s for s in all_sheets if s["matched_count"] > 0]
        empty_sheet_names = [s["sheet_name"] for s in all_sheets if s["matched_count"] == 0]
    else:
        matched_sheets = all_sheets
        empty_sheet_names = []

    note_parts = [
        f"已扫描 {data['scanned_sheets']}/{data['total_sheets']} 个工作表（共 {total_rows_scanned} 行）",
        "公式仅读已缓存值，不执行宏或外部链接",
    ]
    if truncated_rows:
        note_parts.append(f"单表最多扫描前 {MAX_ROWS_PER_SHEET} 行")
    if truncated_cells:
        note_parts.append(f"仅扫描每行前 {MAX_COLS} 列、单元格前 {MAX_CELL_CHARS} 字符，部分内容未读取")
    if data.get("sheet_limit_reached"):
        note_parts.append(f"仅扫描前 {MAX_SHEETS} 个符合条件的工作表")
    unresolved = sorted({col for s in all_sheets for col in s.get("unresolved_columns", [])})
    if unresolved:
        missing = [s["sheet_name"] for s in all_sheets if s.get("unresolved_columns")]
        names = "、".join(f"「{name}」" for name in missing[:5]) + ("等" if len(missing) > 5 else "")
        note_parts.append(f"工作表{names}未找到指定列或列名有歧义，未能完整执行条件：" + "、".join(col[:40] for col in unresolved[:8]))
    if any(s.get("ambiguous_group_columns") for s in all_sheets):
        note_parts.append("部分合并金额跨越多个组，相关列仅提供全表命中合计，不显示分组合计")
    if any(s.get("total_groups", 0) > MAX_GROUPS for s in all_sheets):
        note_parts.append(f"分组仅展示前 {MAX_GROUPS} 组")
    uncached = any(s.get("uncached_formula_cells") for s in all_sheets)
    if uncached:
        note_parts.append("含未缓存公式单元格，其值未读取")
    if (clean_queries or clean_filters or group_by) and any(s.get("column_sums") for s in matched_sheets):
        note_parts.append("column_sums 为本地精确数值列求和，请结合表头区分分项列与合计列，避免重复相加")

    return {
        "kind": "spreadsheet_query",
        "filename": str(name)[:240],
        "queries": clean_queries,
        "filters": clean_filters,
        "group_by": group_by,
        "sort_by": sort_by,
        "scan_incomplete": bool(limited or unresolved or uncached),
        "truncated": bool(limited or unresolved or any(
            s.get("next_row_offset") is not None or s.get("total_groups", 0) > MAX_GROUPS
            for s in all_sheets
        )),
        "match_mode": match_mode,
        "total_sheets": data["total_sheets"],
        "scanned_sheets": data["scanned_sheets"],
        "total_rows_scanned": total_rows_scanned,
        "total_matched_rows": total_matched,
        "sheets": matched_sheets,
        "unmatched_sheets": empty_sheet_names[:20],
        "note": "；".join(note_parts) + "。",
    }


def _single_worker(output, attachment, options):
    try:
        res = scan_spreadsheet_bytes(
            attachment["name"],
            attachment["payload"],
            options.get("queries"),
            content_type=attachment.get("content_type") or "",
            sheet_filter=options.get("sheet") or "",
            match_mode=options.get("match_mode") or "any",
            row_offset=int(options.get("row_offset") or 0),
            row_limit=int(options.get("row_limit") or DEFAULT_ROW_LIMIT),
            filters=options.get("filters"),
            group_by=options.get("group_by") or "",
            sort_by=options.get("sort_by"),
        )
        output.send(res)
    except Exception as exc:
        output.send(
            {
                "kind": "unsupported",
                "message": str(exc) if isinstance(exc, ValueError) else "表格解析失败，请核对文件格式或加密状态",
            }
        )
    finally:
        output.close()


def _batch_worker(output, items, options):
    results = []
    try:
        for item in items:
            meta = {k: v for k, v in item.items() if k not in ("payload", "content_type")}
            try:
                res = scan_spreadsheet_bytes(
                    item["name"],
                    item["payload"],
                    options.get("queries"),
                    content_type=item.get("content_type") or "",
                    sheet_filter=options.get("sheet") or "",
                    match_mode=options.get("match_mode") or "any",
                    row_offset=int(options.get("row_offset") or 0),
                    row_limit=int(options.get("row_limit") or DEFAULT_ROW_LIMIT),
                    filters=options.get("filters"),
                    group_by=options.get("group_by") or "",
                    sort_by=options.get("sort_by"),
                )
                results.append({**meta, **res})
            except Exception as exc:
                results.append(
                    {
                        **meta,
                        "kind": "error",
                        "error": str(exc) if isinstance(exc, ValueError) else "表格解析失败，请核对文件格式或加密状态",
                    }
                )
        output.send({"kind": "spreadsheet_batch", "items": results})
    except Exception as exc:
        output.send({"kind": "unsupported", "message": str(exc) if isinstance(exc, ValueError) else "批量表格解析失败"})
    finally:
        output.close()


def query_attachment_bytes(
    attachment: dict,
    queries: list[str] | None = None,
    *,
    sheet: str = "",
    match_mode: str = "any",
    row_offset: int = 0,
    row_limit: int = DEFAULT_ROW_LIMIT,
    filters: list[dict] | None = None,
    group_by: str = "",
    sort_by: dict | None = None,
) -> dict:
    """Run bounded spreadsheet scan in an isolated subprocess."""
    opts = {
        "queries": list(queries or []),
        "sheet": sheet,
        "match_mode": match_mode,
        "row_offset": row_offset,
        "row_limit": row_limit,
        "filters": list(filters or []),
        "group_by": str(group_by or ""),
        "sort_by": sort_by,
    }
    res = preview_isolated(attachment, opts, timeout=20, worker=_single_worker, wait=5)
    if res.get("kind") != "spreadsheet_query":
        raise ValueError(res.get("message") or "表格解析未完成，请稍后重试")
    return res


def _load_email_attachment(email_id: int, index: int, *, allow_inactive: bool = False) -> tuple[dict, dict]:
    row = db.get_email(email_id)
    blocked = ("quarantine",) if allow_inactive else ("trash", "spam", "quarantine")
    if not row or row.get("remote_missing") or row.get("status") in blocked:
        raise ValueError("请先恢复或核对来源邮件")
    path = Path(row.get("raw_path") or "")
    if not path.is_file():
        raise ValueError("本地原始邮件未就绪")
    if path.stat().st_size > 40 * 1024 * 1024:
        raise ValueError("原始邮件超过 40 MB")
    att = parser.extract_attachment(str(path), index)
    if not att:
        raise ValueError("附件不存在或已变化")
    payload = att.get("payload") or b""
    if not payload:
        raise ValueError("附件为空")
    if len(payload) > MAX_FILE:
        raise ValueError("附件超过 10 MB，请先拆分")
    return row, att


def query_email_attachment(
    email_id: int,
    index: int,
    queries: list[str] | None = None,
    *,
    sheet: str = "",
    match_mode: str = "any",
    row_offset: int = 0,
    row_limit: int = DEFAULT_ROW_LIMIT,
    filters: list[dict] | None = None,
    group_by: str = "",
    sort_by: dict | None = None,
) -> dict:
    row, att = _load_email_attachment(email_id, index)
    res = query_attachment_bytes(
        att, queries, sheet=sheet, match_mode=match_mode, row_offset=row_offset, row_limit=row_limit,
        filters=filters, group_by=group_by, sort_by=sort_by,
    )
    res.update(email_id=email_id, attachment_index=index, subject=str(row.get("subject") or "")[:200], date=str(row.get("date") or "")[:35])
    return res


def query_sent_attachment(
    record_id: int,
    index: int,
    queries: list[str] | None = None,
    *,
    sheet: str = "",
    match_mode: str = "any",
    row_offset: int = 0,
    row_limit: int = DEFAULT_ROW_LIMIT,
    filters: list[dict] | None = None,
    group_by: str = "",
    sort_by: dict | None = None,
) -> dict:
    with db.conn() as c:
        visible = c.execute(
            """
            SELECT 1 FROM sent_messages s WHERE id=? AND status='sent' AND local_deleted_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM emails e WHERE trim(e.message_id)<>''
                AND lower(trim(e.message_id))=lower(trim(s.message_id))
                AND (e.status='trash' OR e.pending_action LIKE 'trash%'))
            """,
            (record_id,),
        ).fetchone()
    att = db.get_sent_attachment(record_id, index) if visible else None
    if not att:
        raise ValueError("附件不存在或已变化")
    if not 0 < att["size"] <= MAX_FILE:
        raise ValueError("附件为空" if not att["size"] else "附件超过 10 MB")
    res = query_attachment_bytes(
        att, queries, sheet=sheet, match_mode=match_mode, row_offset=row_offset, row_limit=row_limit,
        filters=filters, group_by=group_by, sort_by=sort_by,
    )
    res.update(kind="sent", record_id=record_id, attachment_index=index)
    return res


def query_email_spreadsheets_batch(
    email_ids: list[int],
    queries: list[str] | None = None,
    *,
    filename: str = "",
    match_mode: str = "any",
    excluded: dict[int, list[int]] | None = None,
    row_limit_per_sheet: int = 20,
    filters: list[dict] | None = None,
    group_by: str = "",
    sort_by: dict | None = None,
    overview: bool = False,
) -> dict:
    """Scan spreadsheet attachments (including single-layer ZIP members) across multiple emails."""
    clean_queries = [str(q).strip()[:80] for q in (queries or []) if str(q).strip()][:8]
    clean_filters = [f for f in (filters or []) if isinstance(f, dict) and f.get("column")][:8]
    group_by = str(group_by or "").strip()
    sort_by = sort_by if isinstance(sort_by, dict) and sort_by.get("column") else None
    if not (overview or clean_queries or clean_filters or group_by or sort_by):
        raise ValueError("请提供至少一个检索关键词")
    fn_filter = str(filename or "").strip().casefold()
    excluded = excluded or {}

    criteria = {
        "queries": clean_queries,
        "filters": clean_filters,
        "group_by": group_by,
        "sort_by": sort_by,
        "match_mode": match_mode,
        "overview_mode": bool(overview),
    }
    candidates: list[dict] = []
    skipped: list[dict] = []
    for position, eid in enumerate(dict.fromkeys(map(int, email_ids))):
        if position >= MAX_BATCH_FILES:
            skipped.append({"email_id": eid, "reason": f"达到单次邮件扫描上限（{MAX_BATCH_FILES} 封）"})
            continue
        row = db.get_email(eid)
        if not row or row.get("remote_missing") or row.get("status") in ("trash", "spam", "quarantine"):
            skipped.append({"email_id": eid, "reason": "邮件不可用或已移至垃圾箱/隔离区"})
            continue
        raw_path = Path(row.get("raw_path") or "")
        if not raw_path.is_file() or raw_path.stat().st_size > 40 * 1024 * 1024:
            skipped.append({"email_id": eid, "subject": str(row.get("subject") or "")[:120], "reason": "本地原始邮件未就绪或超过 40 MB"})
            continue
        attachments = row.get("attachments") or []
        if not attachments:
            try:
                attachments = parser.attachment_metadata_from_path(str(raw_path)) or []
            except OSError:
                attachments = []
        ex_set = set(excluded.get(eid) or ())
        for idx, meta in enumerate(attachments):
            if len(candidates) >= MAX_BATCH_FILES:
                skipped.append({"email_id": eid, "attachment_index": idx, "reason": f"达到单次批量扫描上限（{MAX_BATCH_FILES} 份表格）"})
                break
            if not isinstance(meta, dict) or idx in ex_set:
                continue
            name = str(meta.get("name") or meta.get("filename") or "")
            ext = file_ext(name)
            if not is_spreadsheet(name) and ext != "zip":
                continue
            if ext != "zip" and fn_filter and fn_filter not in name.casefold():
                continue
            att = parser.extract_attachment(str(raw_path), idx)
            payload = (att or {}).get("payload") or b""
            if not payload or len(payload) > MAX_FILE:
                skipped.append({"email_id": eid, "attachment_index": idx, "filename": name[:120], "reason": "附件为空或超过 10 MB"})
                continue
            if ext == "zip":
                warnings: list[str] = []
                try:
                    zip_fn_filter = "" if (fn_filter and fn_filter in name.casefold()) else fn_filter
                    inner = iter_zip_spreadsheets(payload, filename_filter=zip_fn_filter, warnings=warnings)
                except ValueError as exc:
                    skipped.append({"email_id": eid, "attachment_index": idx, "filename": name[:120], "reason": str(exc)})
                    continue
                if warnings:
                    skipped.append({"email_id": eid, "attachment_index": idx, "filename": name[:120], "reason": "；".join(warnings)})
                for mem in inner:
                    if len(candidates) >= MAX_BATCH_FILES:
                        skipped.append({"email_id": eid, "attachment_index": idx, "filename": f"{name} / {mem['member']}"[:160], "reason": f"达到单次批量扫描上限（{MAX_BATCH_FILES} 份表格）"})
                        break
                    candidates.append(
                        {
                            "email_id": eid,
                            "subject": str(row.get("subject") or "")[:160],
                            "date": str(row.get("date") or "")[:35],
                            "attachment_index": idx,
                            "archive_name": str(att.get("name") or name)[:160],
                            "archive_member": mem["member"],
                            "name": mem["name"],
                            "content_type": "",
                            "payload": mem["payload"],
                        }
                    )
                continue
            candidates.append(
                {
                    "email_id": eid,
                    "subject": str(row.get("subject") or "")[:160],
                    "date": str(row.get("date") or "")[:35],
                    "attachment_index": idx,
                    "name": str(att.get("name") or name)[:240],
                    "content_type": str(att.get("content_type") or ""),
                    "payload": payload,
                }
            )

    if not candidates:
        return {
            **criteria,
            "scan_incomplete": bool(skipped),
            "truncated": bool(skipped),
            "scanned_files": 0,
            "matched_files": 0,
            "total_rows_scanned": 0,
            "total_matched_rows": 0,
            "results": [],
            "unmatched_files": [],
            "skipped": skipped,
        }

    # Chunk candidates by MAX_BATCH_BYTES so each isolated subprocess stays bounded in memory.
    batches: list[list[dict]] = []
    cur: list[dict] = []
    cur_bytes = 0
    for item in candidates:
        sz = len(item["payload"])
        if cur and cur_bytes + sz > MAX_BATCH_BYTES:
            batches.append(cur)
            cur = []
            cur_bytes = 0
        cur.append(item)
        cur_bytes += sz
    if cur:
        batches.append(cur)

    opts = {
        **criteria,
        "row_offset": 0,
        "row_limit": max(1, min(int(row_limit_per_sheet), MAX_ROW_LIMIT)),
    }
    all_items: list[dict] = []
    for batch in batches:
        out = preview_isolated(batch, opts, timeout=25, worker=_batch_worker, wait=5)
        if out.get("kind") == "spreadsheet_batch":
            all_items.extend(out.get("items") or [])
        else:
            msg = out.get("message") or "批量表格解析失败"
            for item in batch:
                skipped.append(
                    {
                        "email_id": item["email_id"],
                        "attachment_index": item["attachment_index"],
                        "filename": item["name"],
                        "reason": msg,
                    }
                )

    results = []
    unmatched_files = []
    total_matched_rows = 0
    total_rows_scanned = 0
    for item in all_items:
        location = {
            "email_id": item["email_id"],
            "subject": item.get("subject") or "",
            "attachment_index": item["attachment_index"],
            "filename": item.get("filename") or item.get("name") or "",
        }
        if item.get("archive_name") and item.get("archive_member"):
            location["filename"] = f"{item['archive_name']} / {item['archive_member']}"
            location["archive_member"] = item["archive_member"]
        if item.get("kind") == "error":
            skipped.append(
                {
                    **location,
                    "reason": item.get("error") or "表格解析失败",
                }
            )
            continue
        cnt = int(item.get("total_matched_rows") or 0)
        total_matched_rows += cnt
        total_rows_scanned += int(item.get("total_rows_scanned") or 0)
        # A valid zero is evidence too. Keep scope and coverage for every
        # source so the caller can distinguish it from an unresolved query.
        summary = {
            **location,
            "date": item.get("date") or "",
            "total_rows_scanned": item.get("total_rows_scanned") or 0,
            "total_matched_rows": cnt,
            "total_sheets": item.get("total_sheets") or 0,
            "scanned_sheets": item.get("scanned_sheets") or 0,
            "scan_incomplete": bool(item.get("scan_incomplete")),
            "truncated": bool(item.get("truncated")),
            "note": item.get("note") or "",
        }
        if cnt > 0 or overview:
            results.append({**criteria, **summary, "sheets": item.get("sheets") or []})
        else:
            unmatched_files.append(summary)

    return {
        **criteria,
        "scanned_files": len(results) + len(unmatched_files),
        "matched_files": len(results),
        "total_rows_scanned": total_rows_scanned,
        "total_matched_rows": total_matched_rows,
        "scan_incomplete": bool(skipped) or any(item.get("scan_incomplete") for item in all_items),
        "truncated": bool(skipped) or any(item.get("truncated") for item in all_items),
        "results": results,
        "unmatched_files": unmatched_files,
        "skipped": skipped,
    }


def self_identity_terms() -> dict:
    """Derive safe local identity clues (name & employee ID) for the active account only."""
    email = str(config.IMAP_USER or "").strip()
    employee_ids: list[str] = []
    aliases: list[str] = []
    display_name = ""

    if "@" in email:
        local = email.split("@", 1)[0].strip()
        for part in re.split(r"[._\-]+", local):
            tok = part.strip()
            if not tok or tok.lower() in _GENERIC_EMAIL_TOKENS:
                continue
            if re.fullmatch(r"[A-Za-z]{0,4}\d{3,10}[A-Za-z0-9]{0,2}", tok):
                up = tok.upper()
                if up not in employee_ids:
                    employee_ids.append(up)
            elif re.fullmatch(r"[A-Za-z]{4,24}", tok):
                low = tok.lower()
                if low not in aliases:
                    aliases.append(low)

    if email:
        try:
            with db.conn(notify=False) as c:
                # 1. Contacts table matching active account's own email
                if c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='contacts'").fetchone():
                    row = c.execute(
                        "SELECT trim(name) AS name FROM contacts WHERE hidden=0 AND lower(trim(email))=lower(?) AND trim(name)<>'' LIMIT 1",
                        (email,),
                    ).fetchone()
                    if row and row["name"] and "@" not in row["name"]:
                        display_name = str(row["name"]).strip()[:30]
                # 2. Recent emails sent by active account carrying a clean display name
                if not display_name:
                    row = c.execute(
                        "SELECT trim(from_name) AS name FROM emails WHERE remote_missing=0 AND lower(trim(from_addr))=lower(?) AND trim(from_name)<>'' ORDER BY date DESC, id DESC LIMIT 1",
                        (email,),
                    ).fetchone()
                    if row and row["name"] and "@" not in row["name"]:
                        cand = str(row["name"]).strip()[:30]
                        if re.search(r"[\u4e00-\u9fff]{2,6}", cand) or len(cand) >= 2:
                            display_name = cand
        except Exception:
            pass

    terms: list[str] = []
    if display_name:
        terms.append(display_name)
    for eid in employee_ids:
        if eid not in terms:
            terms.append(eid)
    return {
        "email": email,
        "display_name": display_name,
        "employee_ids": employee_ids,
        "aliases": aliases,
        "terms": terms,
    }


def extract_question_entities(question: str, *, include_self: bool = True) -> list[str]:
    """Extract focused entity query terms (names, IDs, project codes) from a user's spreadsheet question."""
    raw = str(question or "").strip()
    terms: list[str] = []

    def _add(val: str) -> None:
        v = str(val or "").strip()
        if len(v) >= 2 and v.casefold() not in {t.casefold() for t in terms}:
            terms.append(v)

    # Explicit parenthesized or quoted identifiers.
    for m in re.finditer(r"[（(「“\"]([^）)」”\"\s]{2,24})[）)」”\"]", raw):
        cand = m.group(1).strip()
        if not re.fullmatch(r"\d{4}年度?|\d{1,2}月|含税|不含税|人民币|元", cand):
            _add(cand)

    # Code boundaries must also work beside Chinese characters.
    for m in re.finditer(r"(?<![A-Za-z0-9])[A-Za-z]{1,6}\d{2,}[A-Za-z0-9_-]*(?![A-Za-z0-9])", raw):
        _add(m.group(0))

    # 3. If user refers to themselves ("我 / 我的 / 本人"), augment with active account identity
    if include_self and re.search(r"(?<![自你他她它])(?:我的|我[（(]|本人|我自己|属于我|涉及我|有我|看我)", raw):
        ident = self_identity_terms()
        for t in ident["terms"]:
            _add(t)

    # 4. Remaining meaningful Chinese / Latin tokens after removing common boilerplate
    cleaned = re.sub(
        r"请问|麻烦|帮我|帮忙|查一下|查看|查询|查找|看一下|看看|告诉我|梳理一下|梳理下|梳理|整理一下|整理下|整理|"
        r"汇总一下|汇总下|汇总|统计一下|统计下|统计|分析一下|分析下|分析|列出|列一下|核对一下|核对|"
        r"总结一下|总结下|总结|概括一下|概括下|概括|归纳一下|归纳|概述|概览|大意|整体情况|整体|大致|主要内容|主要讲|主要|"
        r"讲了什么|说了什么|写了什么|是什么|是多少|有没有|这张|这份|这个|那张|那份|该份|此份|"
        r"报销明细|报销表|明细表|明细|数据表|清单表|考勤表|排班表|报价表|表格|附件|文件|工作表|表里|"
        r"里面|里的|中有|有哪些|有哪几条|有那几条|有几条|哪几条|那几条|多少条|"
        r"一共|总共|合计|总计|多少钱|金额|记录|数据|内容|情况|全部|所有|今年|去年|本月|上月|最近|我的|本人|一下|的是|的|呢|吗|吧|下",
        " ",
        raw,
        flags=re.I,
    )
    for tok in re.findall(r"[\u3400-\u9fff]{2,12}|[A-Za-z0-9_@.+-]{3,40}", cleaned):
        _add(tok)

    return terms[:8]


_ROW_COUNT_RE = re.compile(
    r"(?:各组|每组|各自|分别|各)?(?:的)?(?:一共|总共|共)?"
    r"(?:总?行数|总?条数|记录数|有?(?:多少|几)(?:行|条|笔)(?:记录|数据)?)"
    r"|(?:各组|每组|记录)(?:的)?数量"
)
_STATUS_EQUALS_RE = re.compile(
    r"((?:审批|审核|流程|单据)?状态)(?:列)?\s*(?:是|为|等于|[=＝:：])\s*(?!什么|否|不是|哪|几)"
    r"(?:[“「\"']([^”」\"'\n]{1,40})[”」\"']|"
    r"([\u3400-\u9fffA-Za-z0-9_-]{1,24}?)(?=的?(?:记录|数据)?(?:[\s，,。？！?!；;]|$)))"
)
_APPROVAL_STATES = {
    "审批通过", "未审批通过", "审批未通过", "审批不通过", "待审批", "审批中", "审批驳回",
    "审核通过", "审核未通过", "审核不通过", "待审核", "审核中", "审核驳回",
}
_STATE_QUANTITY_RE = re.compile(r"(" + "|".join(sorted(_APPROVAL_STATES)) + r")(?:的)?数量")
# When two states are requested together, use the actual per-state groups.
# An equality comparison against the entire phrase would silently return zero.
_STATE_VALUE = "(?:" + "|".join(sorted(_APPROVAL_STATES | {"提交", "已提交"}, key=lambda s: (-len(s), s))) + ")"
_STATE_LIST_RE = re.compile(
    rf"(?:(?P<column>(?:审批|审核|流程|单据)?状态)(?:列)?\s*(?:是|为|等于|[=＝:：])\s*)?"
    rf"[“「\"']?{_STATE_VALUE}[”」\"']?(?:\s*(?:和|与|或|、|及)\s*[“「\"']?{_STATE_VALUE}[”」\"']?)+"
)
_SOURCE_SUFFIX_RE = re.compile(
    r"(?:[，,。；;！？?!]\s*|\s|(?=并))(?:请|并)?(?:分别)?(?:标出|标明|注明|列出|附上?|给出|标注)"
    r"(?:本期|上期|对应|各自|及|和|与|的|、|合计|总数|数据|来源|邮件|附件|工作表|文件|名称|名|编号|ID|行号|\s){1,32}"
    r"[。！？!?\s]*$", re.I,
)


def wants_row_count(question: str) -> bool:
    """Distinguish explicit row counts from a request to sum a 数量 column."""
    text = str(question or "")
    return bool(_ROW_COUNT_RE.search(text) or _STATE_QUANTITY_RE.search(text))


def count_only(question: str, options: dict) -> bool:
    """Omit row samples only for unambiguous counts with no additional request."""
    if not wants_row_count(question) or options.get("queries") or options.get("sort_by"):
        return False
    if "合计" in _SOURCE_SUFFIX_RE.sub("", question):
        return False
    return not re.search(
        r"金额|总额|求和|费用|单价|均值|平均|占比|比例|对比|差异|变化|"
        r"明细|详情|详细|列出|列明|列举|展开|行号|哪几|哪些|样例|示例|举例|原因|说明",
        question,
    )


def question_options(question: str, *, include_self: bool = True) -> dict:
    """Parse common spreadsheet operations separately from values to look up."""
    text = re.sub(r"报销(?:总金|金)?额", "金额", str(question or "").strip())
    # Source attribution and attachment scope describe the answer and the
    # selected files, not values that need to occur in each spreadsheet row.
    text = _SOURCE_SUFFIX_RE.sub(" ", text)
    text = re.sub(r"(?:只看|仅看|只在|仅在|仅限|本期(?:和|与|、)上期|上期(?:和|与|、)本期)"
                  r"的?(?=同名附件|附件|表格|工作表|工作簿|文件)", " ", text)
    text = re.sub(
        r"(?:只看|仅看|只在|仅在|仅限)?"
        r"(?:(?:这|那|上述|(?:当前|已选|所选|选中)的?)?[一二两三四五六七八九十\d]{1,3}[份封个张]"
        r"|(?:当前|已选|所选|选中)的?|[这那][份封个张])(?:同名)?"
        r"(?:邮件(?:(?:中|里)?的?(?:同名)?(?:附件|表格|工作簿|文件))?|附件|表格|工作表|工作簿|文件)(?:中|里)?",
        " ", text,
    )
    text = re.sub(r"(?:重新|再次?)\s*(?=统计|计算|算一下|求和|汇总|查询|核对|分析)", " ", text)
    text = _STATE_QUANTITY_RE.sub(r"\1的行数", text)
    row_count = wants_row_count(text)
    if row_count:
        text = re.sub(r"(?:不含|不包含|不计入?|去掉|去除|除去|排除)表头(?:行)?(?:和空(?:白)?行)?", " ", text)
    group = re.search(
        r"按(?:照)?\s*([\u4e00-\u9fffA-Za-z]{1,12}?)\s*(?:分组|汇总|统计|合计|求和)"
        r"|(?:各|每个|哪个)(部门|事业部|公司|区域|项目|员工|月份|城市|审批状态|审核状态|状态)", text,
    )
    group_by = ""
    if group:
        group_by = group[1] or group[2]
        text = text.replace(group[0], " ")

    rank = re.search(
        r"最高|最低|最大|最小|最多|最少|降序|升序|从高到低|从低到高|从大到小|从小到大|"
        r"排名|排行|前\s*(?=[一二两三四五六七八九十\d])", text,
    )
    sort_by = None
    limit = None
    if rank:
        column = re.search(r"总金额|金额|总额|合计|销售额|费用|支出|收入|单价|数量|销量|价格|报价|日期|时间", text)
        sort_by = {
            "column": column[0] if column else ("行数" if group_by and row_count else "金额"),
            "order": "asc" if rank[0] in ("最低", "最小", "最少", "升序", "从低到高", "从小到大") else "desc",
        }
        count = re.search(
            r"(?:前\s*)?(?<!\d)(\d{1,3}|[一二两三四五六七八九十])\s*(?:笔|条|个|项|名|行|位)"
            r"|前\s*(\d{1,3})(?!\d)", text,
        )
        if count:
            value = (count[1] or count[2]).replace("两", "二")
            n = int(value) if value.isdecimal() else "零一二三四五六七八九十".index(value)
            limit = max(1, min(n, MAX_ROW_LIMIT))
            text = text.replace(count[0], " ")
        if column:
            text = text.replace(column[0], " ")
        if group_by:
            text = text.replace(group_by, " ")
        text = text.replace(rank[0], " ")

    if row_count and not group_by and (states := _STATE_LIST_RE.search(text)):
        group_by = states['column'] or '状态'
        text = text[:states.start()] + ' ' + text[states.end():]
    text = _ROW_COUNT_RE.sub(" ", text)
    if row_count:
        text = re.sub(rf"(?<![\u3400-\u9fff])(?:是|为)(?={_STATE_VALUE})", "", text)
    filters = []
    status = _STATUS_EQUALS_RE.search(text)
    if status:
        filters.append({"column": status[1], "op": "eq", "value": status[2] or status[3]})
        text = text[:status.start()] + " " + text[status.end():]
    text = re.sub(
        r"请问|劳驾|请|给我|帮我|替我|查询|查找|查看|查一下|查(?!询)|算一下|计算|求和|"
        r"总金额|总额|分组|排序|排个序|分别|各自|之和|哪几笔|有?多少行|有?几行|根据|"
        r"这封邮件|(?:附件|表格|这张表|这份表|表)(?:中|里)|这张表|这份表|"
        r"(?<![A-Za-z0-9])(?:excel|xlsx?|csv|tsv)(?![A-Za-z0-9])",
        " ", text, flags=re.I,
    )
    queries = extract_question_entities(text, include_self=include_self)
    if row_count and not filters:
        # Only infer an omitted status column from a standalone workflow
        # value. A free-text substring can match a note or a negative status.
        values = [q for q in queries if q in _APPROVAL_STATES]
        if len(values) == 1:
            filters.append({"column": "状态", "op": "eq", "value": values[0]})
            queries.remove(values[0])
    if group_by and queries == ["数量"]:
        # Supply both row counts and sums of numeric columns (including 数量).
        queries = []
    if group_by or sort_by:
        queries = [q for q in queries if q not in ("报销", "给谁", "分别是", "哪些", "哪几", "哪组")]
    options = {"queries": queries, "group_by": group_by, "sort_by": sort_by, "row_limit": limit or (50 if queries else 25)}
    if filters:
        options["filters"] = filters
    return options


def format_query_result_text(result: dict, *, max_chars: int = 18_000, count_only: bool = False) -> str:
    """Format structured spreadsheet_query output into compact, model-ready text with headers & row numbers."""
    lines: list[str] = []
    fn = result.get("filename") or "表格"
    queries = result.get("queries") or []
    filters = result.get("filters") or []
    header_line = f"【表格全表检索结果】文件：{fn}"
    if result.get("email_id"):
        header_line += f"｜来源邮件编号：{result['email_id']}"
    if queries:
        header_line += f"｜检索词：{'、'.join(queries)}"
    if filters:
        conditions = []
        for f in filters:
            op = f.get("op") or "eq"
            value = f.get("value", "")
            if op == "between":
                value = f"{value} 至 {f.get('value2', '')}"
            operator = "=" if op == "eq" else f" {op} "
            conditions.append(f"{f['column']}{operator}{value}")
        header_line += "｜筛选条件：" + " 且 ".join(conditions)
    matched = result.get("total_matched_rows", 0)
    if result.get("scan_incomplete"):
        header_line += f"｜已核对部分命中 {matched} 行，无法确定完整总数"
    else:
        header_line += f"｜已扫描数据共命中 {matched} 行"
    lines.append(header_line)
    note = str(result.get("note") or "")
    if count_only:
        note = note.partition("；column_sums ")[0]
    if note:
        lines.append("说明：" + note)

    sheets = result.get("sheets") or []
    if not sheets and (queries or filters) and not result.get("scan_incomplete"):
        lines.append(f"在已扫描的 {result.get('scanned_sheets', 0)} 个工作表（共 {result.get('total_rows_scanned', 0)} 行）中未找到匹配行。")

    for s in sheets:
        scope = f"数据 {s['data_rows']} 行" if "data_rows" in s else f"共 {s['total_rows']} 行"
        page = "" if count_only else f"，本页明细 {s['returned_count']} 行"
        lines.append(f"\n工作表「{s['sheet_name']}」（{scope}，命中 {s['matched_count']} 行{page}）")
        if not count_only and s.get("column_sums"):
            sums_str = "，".join(f"{k}={v}" for k, v in s["column_sums"].items())
            lines.append(f"命中行数值列本地精确求和（共 {s['matched_count']} 行）：{sums_str}")
        if s.get("uncached_formula_cells"):
            lines.append("未缓存公式单元格：" + "、".join(s["uncached_formula_cells"][:10]))
        if s.get("headers"):
            lines.append("表头：" + " | ".join(s["headers"][:40]))
        if not count_only and s.get("next_row_offset") is not None:
            lines.append(f"…其余 {s['matched_count'] - s['next_row_offset']} 行未展开（可用 row_offset={s['next_row_offset']} 继续查看）。")

    # Keep totals and group results ahead of potentially very wide sample rows.
    for s in sheets:
        if s.get("groups"):
            lines.append(f"工作表「{s['sheet_name']}」按「{s.get('group_by', '')}」分组统计（共 {s.get('total_groups', len(s['groups']))} 组）：")
            for grp in s["groups"]:
                gsums = "" if count_only else "，".join(f"{k}={v}" for k, v in (grp.get("column_sums") or {}).items())
                lines.append(f"- {grp['group']}（{grp['row_count']} 行）" + (f"：{gsums}" if gsums else ""))
    size = sum(len(line) + 1 for line in lines)
    for s in ([] if count_only else sheets):
        for key, label in (("rows", "明细"), ("tail_sample_rows", "末尾样本行")):
            if not s.get(key):
                continue
            lines.append(f"工作表「{s['sheet_name']}」{label}：")
            size += len(lines[-1]) + 1
            for row in s[key]:
                cells_str = " | ".join(f"{k}={v}" for k, v in (row.get("cells") or {}).items())
                inh = row.get("merged_from")
                suffix = f"（合并单元格继承：{', '.join(f'{k}←{v}' for k, v in inh.items())}）" if inh else ""
                lines.append(f"- 第 {row['row_number']} 行：{cells_str}{suffix}")
                size += len(lines[-1]) + 1
                if size > max_chars + 1:
                    return "\n".join(lines)[:max_chars] + "\n…（输出达到长度上限，已截断）"

    text = "\n".join(lines)
    if len(text) > max_chars:
        text = text[:max_chars] + "\n…（输出达到长度上限，已截断）"
    return text


_KEY_COL_HINT_RE = re.compile(
    r"工号|员工号|员工编号|项目号|项目编号|物料编码|物料号|编码|编号|单号|订单号|合同号|序号|姓名|名称|\b(?:id|code|sku|no\.?|name)\b",
    re.I,
)


def _header_label(col_key: str) -> str:
    return col_key.split(":", 1)[1] if ":" in col_key else col_key


def _extract_rows_for_diff(name: str, raw: bytes, sheet_filter: str = "") -> list[dict]:
    """Use the same coverage for row changes and totals, failing closed on overflow."""
    res = scan_spreadsheet_bytes(
        name, raw, [], sheet_filter=sheet_filter, row_offset=0,
        row_limit=MAX_ROWS_PER_SHEET, max_row_cap=MAX_ROWS_PER_SHEET, _diff_budget=_DiffBudget(),
    )
    return list(res.get("sheets") or [])


def diff_spreadsheets_bytes(
    base_name: str,
    base_raw: bytes,
    target_name: str,
    target_raw: bytes,
    *,
    key_columns: list[str] | None = None,
    sheet_filter: str = "",
    max_changes: int = 40,
) -> dict:
    """Compare two spreadsheets by key columns, reporting added/removed/changed rows and numeric deltas."""
    base_sheets = _extract_rows_for_diff(base_name, base_raw, sheet_filter=sheet_filter)
    target_sheets = _extract_rows_for_diff(target_name, target_raw, sheet_filter=sheet_filter)
    base_map = {s["sheet_name"]: s for s in base_sheets}
    target_map = {s["sheet_name"]: s for s in target_sheets}

    pairs: list[tuple[dict, dict]] = []
    paired_base, paired_target = set(), set()
    for sname, bs in base_map.items():
        if sname in target_map:
            pairs.append((bs, target_map[sname]))
            paired_base.add(sname)
            paired_target.add(sname)
    if not pairs and len(base_sheets) == 1 and len(target_sheets) == 1:
        pairs.append((base_sheets[0], target_sheets[0]))
        paired_base.add(base_sheets[0]["sheet_name"])
        paired_target.add(target_sheets[0]["sheet_name"])

    sheet_diffs: list[dict] = []
    truncated = False
    for bs, ts in pairs:
        b_headers = bs.get("headers") or []
        t_headers = ts.get("headers") or []
        b_by_label = {_compact(_header_label(h)): h for h in b_headers}
        t_by_label = {_compact(_header_label(h)): h for h in t_headers}
        shared_labels = [lbl for lbl in b_by_label if lbl in t_by_label]

        # Resolve key column labels
        chosen_labels: list[str] = []
        for kc in (key_columns or [])[:4]:
            kc_c = _compact(kc)
            for lbl in shared_labels:
                if lbl == kc_c or (kc_c and kc_c in lbl):
                    if lbl not in chosen_labels:
                        chosen_labels.append(lbl)
                    break
        if not chosen_labels:
            for lbl in shared_labels:
                orig_label = _header_label(b_by_label[lbl])
                if _KEY_COL_HINT_RE.search(orig_label):
                    chosen_labels.append(lbl)
                    if len(chosen_labels) >= 2:
                        break
        if not chosen_labels:
            chosen_labels = shared_labels[:2]

        def _index_rows(rows: list[dict], by_label: dict[str, str]) -> dict[str, dict]:
            indexed: dict[str, dict] = {}
            dup_counts: dict[str, int] = {}
            for r in rows:
                cells = r.get("cells") or {}
                parts = [
                    _compact(cells.get(by_label[lbl], ""))
                    for lbl in chosen_labels
                    if lbl in by_label
                ]
                base_key = " | ".join(parts) if any(parts) else f"row#{r['row_number']}"
                dup_counts[base_key] = dup_counts.get(base_key, 0) + 1
                key = base_key if dup_counts[base_key] == 1 else f"{base_key} #{dup_counts[base_key]}"
                indexed[key] = r
            return indexed

        b_idx = _index_rows(bs.get("rows") or [], b_by_label)
        t_idx = _index_rows(ts.get("rows") or [], t_by_label)

        added, removed, changed = [], [], []
        unchanged = 0
        for key, trow in t_idx.items():
            if key not in b_idx:
                if len(added) < max_changes:
                    added.append({"key": key, "row_number": trow["row_number"], "cells": trow["cells"]})
                continue
            brow = b_idx[key]
            diffs = []
            for lbl in shared_labels:
                bcol, tcol = b_by_label[lbl], t_by_label[lbl]
                bval = str((brow.get("cells") or {}).get(bcol, "")).strip()
                tval = str((trow.get("cells") or {}).get(tcol, "")).strip()
                if _compact(bval) == _compact(tval):
                    continue
                d1, d2 = _parse_comparable_decimal(bval), _parse_comparable_decimal(tval)
                if d1 is not None and d2 is not None and d1 == d2:
                    continue
                item = {"column": _header_label(tcol), "before": bval, "after": tval}
                if d1 is not None and d2 is not None:
                    item["delta"] = _fmt_decimal(d2 - d1)
                diffs.append(item)
            if diffs:
                if len(diffs) > 16:
                    truncated = True
                if len(changed) < max_changes:
                    changed.append(
                        {
                            "key": key,
                            "base_row": brow["row_number"],
                            "target_row": trow["row_number"],
                            "changes": diffs[:16],
                        }
                    )
            else:
                unchanged += 1

        total_added = sum(1 for k in t_idx if k not in b_idx)
        total_removed = 0
        for key, brow in b_idx.items():
            if key not in t_idx:
                total_removed += 1
                if len(removed) < max_changes:
                    removed.append({"key": key, "row_number": brow["row_number"], "cells": brow["cells"]})
        total_changed = len(t_idx) - total_added - unchanged
        if max(total_added, total_removed, total_changed) > max_changes:
            truncated = True

        b_sums = {_compact(_header_label(k)): (k, v) for k, v in (bs.get("column_sums") or {}).items()}
        t_sums = {_compact(_header_label(k)): (k, v) for k, v in (ts.get("column_sums") or {}).items()}
        sum_deltas = {}
        for lbl in shared_labels:
            if lbl in b_sums or lbl in t_sums:
                bv = _parse_comparable_decimal(b_sums[lbl][1]) if lbl in b_sums else Decimal(0)
                tv = _parse_comparable_decimal(t_sums[lbl][1]) if lbl in t_sums else Decimal(0)
                if bv is not None and tv is not None:
                    col_name = _header_label((t_sums.get(lbl) or b_sums[lbl])[0])
                    sum_deltas[col_name] = {
                        "base_sum": _fmt_decimal(bv),
                        "target_sum": _fmt_decimal(tv),
                        "delta": _fmt_decimal(tv - bv),
                    }

        sheet_diffs.append(
            {
                "base_sheet": bs["sheet_name"],
                "target_sheet": ts["sheet_name"],
                "key_columns": [_header_label(b_by_label[lbl]) for lbl in chosen_labels if lbl in b_by_label],
                "summary": {
                    "base_rows": len(b_idx),
                    "target_rows": len(t_idx),
                    "added": total_added,
                    "removed": total_removed,
                    "changed": total_changed,
                    "unchanged": unchanged,
                },
                "added_rows": added,
                "removed_rows": removed,
                "changed_rows": changed,
                "column_sum_deltas": sum_deltas,
            }
        )

    return {
        "kind": "spreadsheet_diff",
        "truncated": truncated,
        "base_filename": str(base_name)[:240],
        "target_filename": str(target_name)[:240],
        "sheet_diffs": sheet_diffs,
        "only_in_base_sheets": [s["sheet_name"] for s in base_sheets if s["sheet_name"] not in paired_base],
        "only_in_target_sheets": [s["sheet_name"] for s in target_sheets if s["sheet_name"] not in paired_target],
        "note": (
            "按主键对齐，比较同名列；公式仅对比已缓存值。"
            + (f"统计包含全部差异，各类明细最多显示 {max_changes} 行，每行最多显示 16 列。" if truncated else "")
        ),
    }


def _diff_worker(output, payload, options):
    try:
        res = diff_spreadsheets_bytes(
            payload["base_name"],
            payload["base_raw"],
            payload["target_name"],
            payload["target_raw"],
            key_columns=options.get("key_columns"),
            sheet_filter=options.get("sheet") or "",
            max_changes=int(options.get("max_changes") or 30),
        )
        output.send(res)
    except Exception as exc:
        output.send(
            {
                "kind": "unsupported",
                "message": str(exc) if isinstance(exc, ValueError) else "表格解析失败，请核对文件格式或加密状态",
            }
        )
    finally:
        output.close()


def diff_email_spreadsheets(
    base_email_id: int,
    base_att_index: int,
    target_email_id: int,
    target_att_index: int,
    *,
    key_columns: list[str] | None = None,
    sheet: str = "",
) -> dict:
    base_row, base_att = _load_email_attachment(base_email_id, base_att_index)
    target_row, target_att = _load_email_attachment(target_email_id, target_att_index)
    if not is_spreadsheet(base_att.get("name") or "") or not is_spreadsheet(target_att.get("name") or ""):
        raise ValueError("仅支持 XLSX、XLS、CSV、TSV 表格文件")
    payload = {
        "name": f"{base_att['name']} vs {target_att['name']}",
        "payload": b"",
        "base_name": base_att["name"],
        "base_raw": base_att["payload"],
        "target_name": target_att["name"],
        "target_raw": target_att["payload"],
    }
    res = preview_isolated(
        payload,
        {"key_columns": list(key_columns or []), "sheet": sheet, "max_changes": 30},
        timeout=25,
        worker=_diff_worker,
        wait=5,
    )
    if res.get("kind") != "spreadsheet_diff":
        raise ValueError(res.get("message") or "表格解析未完成，请稍后重试")
    res.update(
        base_email_id=base_email_id,
        base_attachment_index=base_att_index,
        base_subject=str(base_row.get("subject") or "")[:160],
        target_email_id=target_email_id,
        target_attachment_index=target_att_index,
        target_subject=str(target_row.get("subject") or "")[:160],
    )
    return res
