"""Bounded, read-only structured document querying in isolated worker processes.

Covers long PDFs (up to 300 pages), Word (.docx tables, comments & tracked changes +
legacy .doc), PowerPoint (.pptx slides & tables), OFD electronic invoices/documents,
nested forwarded .eml messages, and single-layer .zip archives.
"""
from __future__ import annotations

from email import policy as email_policy
from email.parser import BytesParser
import io
import re
import stat
from xml.etree import ElementTree as ET
import zipfile

from . import parser, spreadsheet_query
from .preview_worker import preview_isolated

MAX_FILE = 10 * 1024 * 1024
MAX_PDF_PAGES = 300
MAX_ZIP_ENTRIES = 128
MAX_ZIP_EXPANDED = 40 * 1024 * 1024
MAX_DOC_ZIP_ENTRIES = 2000
MAX_DOC_ZIP_EXPANDED = 64 * 1024 * 1024
MAX_DOC_ZIP_ENTRY = 24 * 1024 * 1024
MAX_ZIP_RATIO = 200

RICH_DOC_FORMATS = {"pdf", "docx", "pptx", "ofd", "eml", "zip"}
_W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_A_NS = "{http://schemas.openxmlformats.org/drawingml/2006/main}"


class _DocumentText:
    """Collect complete text for reading/indexing independently of tool result sampling."""

    def __init__(self, max_chars: int):
        self.remaining = min(300_000, max(0, max_chars))
        self.lines: list[str] = []
        self.truncated = False

    def add(self, line: str):
        if not line:
            return
        if self.remaining <= 0:
            self.truncated = True
            return
        self.lines.append(line[:self.remaining])
        self.truncated |= len(line) > self.remaining
        self.remaining -= len(line) + 1


def file_ext(name: str) -> str:
    return str(name or "").rsplit(".", 1)[-1].lower() if "." in str(name or "") else ""


def is_rich_document(name: str) -> bool:
    return file_ext(name) in RICH_DOC_FORMATS


def _compact(text: str) -> str:
    return re.sub(r"\s+", "", str(text or "")).casefold()


def _safe_xml(raw: bytes) -> ET.Element:
    head = raw[:4096].upper()
    if b"<!DOCTYPE" in head or b"<!ENTITY" in head or b"<!DOCTYPE" in raw.upper() or b"<!ENTITY" in raw.upper():
        raise ValueError("附件包含不支持的 XML 声明")
    return ET.fromstring(raw)


def _check_zip_bounds(z: zipfile.ZipFile, *, max_entries=MAX_DOC_ZIP_ENTRIES, max_expanded=MAX_DOC_ZIP_EXPANDED,
                      max_entry=MAX_DOC_ZIP_ENTRY):
    infos = z.infolist()
    if (
        len(infos) > max_entries
        or sum(i.file_size for i in infos) > max_expanded
        or any(
            i.file_size > max_entry or i.file_size > max(i.compress_size, 1) * MAX_ZIP_RATIO
            for i in infos
        )
    ):
        raise ValueError("文档展开后过大，请先拆分")
    if any("vbaproject" in i.filename.lower() for i in infos):
        raise ValueError("暂不分析含宏的附件，请导出为无宏文档或 PDF")
    return infos


def _check_office_bounds(z: zipfile.ZipFile, output: _DocumentText | None):
    if output is not None:
        # Preserve the original limits for selected Office attachments.
        _check_zip_bounds(z, max_entries=1200, max_expanded=24 * 1024 * 1024, max_entry=8 * 1024 * 1024)
    else:
        _check_zip_bounds(z)


def _match_excerpts(text: str, queries: list[str], *, max_excerpts: int = 4, radius: int = 140) -> list[str]:
    """Find whitespace-tolerant excerpts around matched keywords in a page or section."""
    if not text or not queries:
        return []
    compact_str = _compact(text)
    hits: list[tuple[int, int]] = []
    for q in queries:
        cq = _compact(q)
        if not cq:
            continue
        start = 0
        while len(hits) < max_excerpts * 3:
            found = compact_str.find(cq, start)
            if found < 0:
                break
            hits.append((found, found + len(cq) - 1))
            start = found + len(cq)
    if not hits:
        return []
    # Map only the matched offsets. A per-character table is expensive for
    # long messages and case folding may expand one character into several.
    offsets = iter(sorted({offset for hit in hits for offset in hit}))
    target = next(offsets)
    pos_map = {}
    compact_pos = 0
    for idx, ch in enumerate(text):
        if ch.isspace():
            continue
        compact_pos += len(ch.casefold())
        while target is not None and target < compact_pos:
            pos_map[target] = idx
            target = next(offsets, None)
        if target is None:
            break
    spans = [(max(0, pos_map[s] - radius), min(len(text), pos_map[e] + 1 + radius)) for s, e in hits]
    spans.sort()
    merged: list[tuple[int, int]] = []
    for s, e in spans:
        if merged and s <= merged[-1][1] + 20:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e))
        else:
            merged.append((s, e))
    excerpts = []
    for s, e in merged[:max_excerpts]:
        chunk = re.sub(r"\s+", " ", text[s:e]).strip()
        prefix = "…" if s > 0 else ""
        suffix = "…" if e < len(text) else ""
        excerpts.append(f"{prefix}{chunk}{suffix}")
    return excerpts


def _first_heading(text: str) -> str:
    for line in str(text or "").splitlines():
        clean = re.sub(r"\s+", " ", line).strip()
        if 2 <= len(clean) <= 60:
            return clean
    return ""


def scan_pdf_bytes(
    name: str,
    raw: bytes,
    queries: list[str] | None = None,
    *,
    page_offset: int = 0,
    page_limit: int = 12,
) -> dict:
    from pypdf import PdfReader, filters

    for key in ("ZLIB_MAX_OUTPUT_LENGTH", "LZW_MAX_OUTPUT_LENGTH", "RUN_LENGTH_MAX_OUTPUT_LENGTH", "JBIG2_MAX_OUTPUT_LENGTH"):
        setattr(filters, key, 8 * 1024 * 1024)
    reader = PdfReader(io.BytesIO(raw), strict=True)
    if reader.is_encrypted:
        raise ValueError("加密 PDF 暂不支持，请提供解密后的副本")
    total_pages = len(reader.pages)
    scan_limit = min(total_pages, MAX_PDF_PAGES)
    clean_queries = [str(q).strip()[:80] for q in (queries or []) if str(q).strip()][:8]
    empty_pages: list[int] = []
    matched_pages: list[dict] = []
    headings: list[dict] = []
    clipped = False

    for idx in range(scan_limit):
        pnum = idx + 1
        text = (reader.pages[idx].extract_text() or "").strip()
        if not text:
            empty_pages.append(pnum)
            continue
        heading = _first_heading(text)
        if not clean_queries:
            clipped |= len(matched_pages) >= 5 or len(text) > 420
            if len(headings) < 30 and heading:
                headings.append({"page": pnum, "heading": heading})
            if len(matched_pages) < 5:
                matched_pages.append({"page": pnum, "heading": heading, "excerpts": [re.sub(r"\s+", " ", text)[:420]]})
            continue
        excerpts = _match_excerpts(text, clean_queries)
        if excerpts:
            matched_pages.append({"page": pnum, "heading": heading, "excerpts": excerpts})

    offset = max(0, int(page_offset))
    limit = max(1, min(int(page_limit), 25))
    paged = matched_pages[offset : offset + limit]
    next_offset = offset + len(paged) if offset + len(paged) < len(matched_pages) else None
    note_parts = [f"已扫描前 {scan_limit}/{total_pages} 页文字层"]
    if empty_pages:
        note_parts.append(f"第 {','.join(map(str, empty_pages[:12]))}{' 等' if len(empty_pages) > 12 else ''} 页无可提取文字（可能为扫描件，可打开原邮件用视觉模式核对）")
    if clipped:
        note_parts.append("仅返回前几页的文字摘录，可按关键词查找其他页")
    return {
        "kind": "document_query",
        "format": "pdf",
        "filename": str(name)[:240],
        "queries": clean_queries,
        "total_pages": total_pages,
        "scanned_pages": scan_limit,
        "empty_pages": empty_pages[:40],
        "matched_page_count": len(matched_pages) if clean_queries else 0,
        "returned_page_count": len(paged),
        "truncated": clipped or bool(empty_pages) or scan_limit < total_pages or next_offset is not None,
        "next_page_offset": next_offset,
        "pages": paged,
        **({"outline": headings} if headings and not clean_queries else {}),
        "note": "；".join(note_parts) + "。",
    }


def _para_text_and_revisions(p_elem: ET.Element, revisions: list[dict] | None) -> str:
    parts: list[str] = []

    def _walk(node: ET.Element) -> None:
        tag = node.tag
        if tag in (_W_NS + "ins", _W_NS + "del", _W_NS + "moveFrom", _W_NS + "moveTo"):
            deleted = tag in (_W_NS + "del", _W_NS + "moveFrom")
            if revisions is None:
                if not deleted:
                    for child in node:
                        _walk(child)
                return
            txt = "".join(n.text or "" for n in node.iter() if n.tag in (_W_NS + "t", _W_NS + "delText"))
            if txt:
                author = node.get(_W_NS + "author") or ""
                dt = (node.get(_W_NS + "date") or "")[:16]
                revisions.append({"type": "delete" if deleted else "insert", "author": author[:60], "date": dt, "text": txt})
                parts.append(f"【{'删除' if deleted else '新增'}:{txt}】")
            return
        if tag == _W_NS + "t" and node.text:
            parts.append(node.text)
            return
        if tag == _W_NS + "tab":
            parts.append("\t")
            return
        if tag == _W_NS + "br":
            parts.append("\n")
            return
        for child in node:
            _walk(child)

    _walk(p_elem)
    return "".join(parts).strip()


def _row_cells(headers, values):
    """Retain every value when several table columns have the same label."""
    cells = {}
    for idx, value in enumerate(values):
        if not value:
            continue
        key = headers[idx][:300] if idx < len(headers) and headers[idx] else f"列{idx + 1}"
        if key in cells:
            key += f"（列{idx + 1}）"
        cells[key] = value
    return cells


def scan_docx_bytes(
    name: str,
    raw: bytes,
    queries: list[str] | None = None,
    *,
    include_comments_revisions: bool = True,
    _text: _DocumentText | None = None,
) -> dict:
    clean_queries = [str(q).strip()[:80] for q in (queries or []) if str(q).strip()][:8]
    paragraphs: list[dict] = []
    tables: list[dict] = []
    revisions: list[dict] = []
    comments: list[dict] = []
    changes = revisions if include_comments_revisions else None
    limited = False

    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        _check_office_bounds(z, _text)
        if "word/document.xml" not in z.NameToInfo:
            raise ValueError("Word 文档结构不完整")
        root = _safe_xml(z.read("word/document.xml"))
        body = root.find(_W_NS + "body")
        if body is None:
            body = root
        p_idx = 0
        t_idx = 0
        # Word content controls and custom XML can wrap ordinary paragraphs
        # and tables. Do not emit table cell paragraphs again as body text.
        def blocks(parent):
            for elem in parent:
                if elem.tag in (_W_NS + "p", _W_NS + "tbl"):
                    yield elem
                elif elem.tag in (_W_NS + "sdt", _W_NS + "sdtContent", _W_NS + "customXml"):
                    yield from blocks(elem)

        for child in blocks(body):
            if child.tag == _W_NS + "p":
                txt = _para_text_and_revisions(child, changes)
                if txt:
                    p_idx += 1
                    if _text is not None:
                        _text.add(f"段落 {p_idx}：{txt}")
                    else:
                        paragraphs.append({"index": p_idx, "text": txt})
            elif child.tag == _W_NS + "tbl":
                t_idx += 1
                raw_rows: list[tuple[int, list[str]]] = []
                for row_number, tr in enumerate(child.findall(_W_NS + "tr"), 1):
                    if changes is None and tr.find(f"./{_W_NS}trPr/{_W_NS}del") is not None:
                        continue
                    cells = []
                    for tc in tr.findall(_W_NS + "tc"):
                        ctext = " / ".join(
                            filter(None, (_para_text_and_revisions(p, changes) for p in tc.iter(_W_NS + "p")))
                        ).strip()
                        cells.append(ctext)
                    if _text is not None:
                        _text.add(f"表格 {t_idx} 第 {row_number} 行：" + " | ".join(cells))
                    else:
                        raw_rows.append((row_number, cells))
                if raw_rows:
                    headers = raw_rows[0][1]
                    data_rows = []
                    for rnum, rvals in raw_rows[1:]:
                        row_dict = _row_cells(headers, rvals)
                        if row_dict:
                            data_rows.append({"row_number": rnum, "cells": row_dict})
                    tables.append(
                        {
                            "table_index": t_idx,
                            "headers": headers,
                            "total_rows": len(raw_rows),
                            "rows": data_rows,
                        }
                    )
        if include_comments_revisions and "word/comments.xml" in z.NameToInfo:
            croot = _safe_xml(z.read("word/comments.xml"))
            for cnode in croot.findall(_W_NS + "comment"):
                ctext = "\n".join(
                    filter(
                        None,
                        ("".join(t.text or "" for t in p.iter(_W_NS + "t")).strip() for p in cnode.findall(_W_NS + "p")),
                    )
                ).strip()
                if ctext:
                    comments.append(
                        {
                            "id": cnode.get(_W_NS + "id") or "",
                            "author": (cnode.get(_W_NS + "author") or "")[:60],
                            "date": (cnode.get(_W_NS + "date") or "")[:16],
                            "text": ctext,
                        }
                    )

    if _text is not None:
        if comments:
            _text.add("文档批注")
        for comment in comments:
            _text.add(f"[{comment['author']} {comment['date']}] {comment['text']}")
        if revisions:
            _text.add("修订记录")
        for rev in revisions:
            kind = "删除" if rev["type"] == "delete" else "新增"
            _text.add(f"[{kind} · {rev['author']} {rev['date']}] {rev['text']}")

    cqs = [_compact(q) for q in clean_queries if _compact(q)]

    def matches(value):
        folded = _compact(value)
        return any(q in folded for q in cqs)

    def excerpt(value, size):
        nonlocal limited
        if len(value) <= size:
            return value
        limited = True
        hit = _match_excerpts(value, clean_queries, max_excerpts=1, radius=min(120, size // 4))
        return (hit[0] if hit else value)[:size]

    def select(records, count, size):
        nonlocal limited
        if _text is not None:
            return []
        result = []
        for record in records:
            if cqs and not (matches(record["text"]) or matches(record.get("author", ""))):
                continue
            if len(result) >= count:
                limited = True
                break
            result.append({**record, "text": excerpt(record["text"], size)})
        return result

    matched_paras = select(paragraphs, 25 if cqs else 20, 1200)
    matched_comments = select(comments, 20, 400)
    matched_revisions = select(revisions, 30, 240)
    matched_tables = []
    for tbl in tables:
        header_hit = not cqs or any(matches(h) for h in tbl["headers"])
        rows = [row for row in tbl["rows"] if header_hit or any(matches(v) for v in row["cells"].values())]
        if not header_hit and not rows:
            continue
        if len(matched_tables) >= 8:
            limited = True
            break
        row_cap = 30 if cqs else 12
        limited |= len(rows) > row_cap or len(tbl["headers"]) > 30
        selected = []
        for row in rows[:row_cap]:
            cells = list(row["cells"].items())
            if len(cells) > 30:
                limited = True
                if cqs:
                    cells.sort(key=lambda pair: not any(matches(value) for value in pair))
            selected.append({**row, "cells": {k: excerpt(v, 300) for k, v in cells[:30]}})
        matched_tables.append({
            **tbl, "headers": [excerpt(h, 300) for h in tbl["headers"][:30]],
            "matched_count": len(rows),
            "rows": selected,
        })
    note_parts = [f"共 {p_idx} 个段落、{t_idx} 个表格"]
    if comments:
        note_parts.append(f"含 {len(comments)} 条批注")
    if revisions:
        note_parts.append(f"含 {len(revisions)} 处修订记录（新增/删除）")
    if limited:
        note_parts.append("仅返回部分段落、表格或修订内容，请缩小检索范围")
    return {
        "kind": "document_query",
        "format": "docx",
        "filename": str(name)[:240],
        "queries": clean_queries,
        "total_paragraphs": p_idx,
        "total_tables": t_idx,
        "truncated": limited,
        "total_comments": len(comments),
        "total_revisions": len(revisions),
        "paragraphs": matched_paras,
        "tables": matched_tables,
        "comments": matched_comments if include_comments_revisions else [],
        "revisions": matched_revisions if include_comments_revisions else [],
        "note": "；".join(note_parts) + "。",
    }


def scan_doc_bytes(name: str, raw: bytes, queries: list[str] | None = None) -> dict:
    from .document_preview import legacy_doc_text

    text = legacy_doc_text(raw)
    clean_queries = [str(q).strip()[:80] for q in (queries or []) if str(q).strip()][:8]
    paras = [
        {"index": i, "text": line.strip()[:1000]}
        for i, line in enumerate(text.splitlines(), 1)
        if line.strip()
    ]
    if clean_queries:
        cqs = [_compact(q) for q in clean_queries if _compact(q)]
        matched = [p for p in paras if any(cq in _compact(p["text"]) for cq in cqs)][:30]
    else:
        matched = paras[:25]
    return {
        "kind": "document_query",
        "format": "doc",
        "filename": str(name)[:240],
        "queries": clean_queries,
        "total_paragraphs": len(paras),
        "paragraphs": matched,
        "note": f"旧版 DOC 只读文字提取，共 {len(paras)} 段；不含宏、批注和复杂排版。",
    }


def _slide_lines(node: ET.Element):
    """Follow presentation order, emitting a table row only once."""
    if node.tag == _A_NS + "tbl":
        for row_number, tr in enumerate(node.findall(_A_NS + "tr"), 1):
            cells = ["".join(t.text or "" for t in tc.iter(_A_NS + "t")) for tc in tr.findall(_A_NS + "tc")]
            if any(cells):
                yield f"表格第 {row_number} 行：" + " | ".join(cells)
    elif node.tag.rsplit("}", 1)[-1] == "t" and node.text and node.text.strip():
        yield node.text
    else:
        for child in node:
            yield from _slide_lines(child)


def _slide_tables(root: ET.Element) -> tuple[list[dict], bool]:
    tables = []
    limited = False
    for tbl in root.iter(_A_NS + "tbl"):
        if len(tables) >= 8:
            limited = True
            break
        rows = []
        for tr in tbl.findall(_A_NS + "tr"):
            cells = [
                " ".join(t.text.strip() for t in tc.iter(_A_NS + "t") if t.text and t.text.strip())
                for tc in tr.findall(_A_NS + "tc")
            ]
            if not any(cells):
                continue
            if len(rows) >= 31:
                limited = True
                break
            limited |= len(cells) > 20 or any(len(c) > 240 for c in cells)
            rows.append([cell[:240] for cell in cells[:20]])
        if rows:
            headers = rows[0]
            data = [_row_cells(headers, row) for row in rows[1:]]
            tables.append({"headers": headers, "rows": data})
    return tables, limited


def scan_pptx_bytes(name: str, raw: bytes, queries: list[str] | None = None, *, _text: _DocumentText | None = None) -> dict:
    from .assistant_attachments import slide_paths, _slide_details

    clean_queries = [str(q).strip()[:80] for q in (queries or []) if str(q).strip()][:8]
    matched = []
    matched_count = scanned = 0
    empty = []
    limited = False
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        _check_office_bounds(z, _text)
        paths = slide_paths(z)
        visited: set[str] = set()
        for num, spath in enumerate(paths, 1):
            root = _safe_xml(z.read(spath))
            notes = list(_slide_details(z, spath, visited))
            if _text is not None:
                _text.add(f"幻灯片 {num}")
                lines = len(_text.lines)
                for line in _slide_lines(root):
                    _text.add(line)
                for note in notes:
                    _text.add(note)
                if _text.truncated:
                    break
                if len(_text.lines) == lines:
                    empty.append(num)
                    _text.add("（无可提取文字）")
                scanned += 1
                continue

            scanned += 1
            texts = [n.text.strip() for n in root.findall(".//{*}t") if n.text and n.text.strip()]
            joined = "\n".join([*texts, *notes])
            if not joined:
                empty.append(num)
            excerpts = _match_excerpts(joined, clean_queries, max_excerpts=3) if clean_queries else [joined[:300]]
            if not excerpts:
                continue
            matched_count += 1
            if len(matched) >= (25 if clean_queries else 15):
                limited = True
                continue
            tables, clipped = _slide_tables(root)
            limited |= clipped or len(notes) > 10 or (not clean_queries and len(joined) > 300)
            matched.append({
                "slide_number": num,
                "title": texts[0][:100] if texts else "",
                "excerpts": excerpts,
                "tables": tables,
                **({"notes": notes[:10]} if clean_queries else {}),
            })

    note = f"按页序提取 {scanned}/{len(paths)} 页文字，含可读取的演讲备注和图表缓存。"
    if empty:
        note += f"第 {','.join(map(str, empty[:12]))}{' 等' if len(empty) > 12 else ''} 页无可提取文字。"
    if limited:
        note += "仅返回部分幻灯片或文字，请缩小检索范围。"
    return {
        "kind": "document_query",
        "format": "pptx",
        "filename": str(name)[:240],
        "queries": clean_queries,
        "total_slides": len(paths),
        "matched_slide_count": matched_count,
        "slides": matched,
        "truncated": limited or bool(empty) or scanned < len(paths),
        "note": note,
    }


def _extract_ofd_invoice_fields(xml_texts: list[tuple[str, bytes]], full_text: str) -> dict:
    fields: dict[str, str] = {}
    tag_map = {
        "InvoiceCode": "发票代码",
        "InvoiceNo": "发票号码",
        "IssueDate": "开票日期",
        "BuyerName": "购买方名称",
        "BuyerTaxID": "购买方税号",
        "SellerName": "销售方名称",
        "SellerTaxID": "销售方税号",
        "TaxExclusiveTotalAmount": "合计金额（不含税）",
        "TaxTotalAmount": "合计税额",
        "TaxInclusiveTotalAmount": "价税合计",
        "ItemName": "货物或服务名称",
        "Note": "备注",
    }
    for path, raw_xml in xml_texts:
        try:
            root = _safe_xml(raw_xml)
        except Exception:
            continue
        for elem in root.iter():
            local = elem.tag.rsplit("}", 1)[-1]
            if local in tag_map and (elem.text or "").strip():
                fields.setdefault(tag_map[local], elem.text.strip()[:200])
            elif local == "CustomData":
                cname = (elem.get("Name") or "").strip()
                cval = (elem.text or "").strip()
                if cname and cval and len(fields) < 25:
                    fields.setdefault(cname[:40], cval[:200])

    # Fallback regex extraction from visible page text (common Chinese VAT invoice labels)
    for label, pat in (
        ("发票号码", r"发票号码[：:\s]*([0-9]{8,20})"),
        ("发票代码", r"发票代码[：:\s]*([0-9]{10,12})"),
        ("开票日期", r"开票日期[：:\s]*(\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日|\d{4}[-/]\d{1,2}[-/]\d{1,2})"),
        ("价税合计", r"(?:价税合计|（小写）|\(小写\))[：:\s¥￥]*([0-9,]+\.\d{2})"),
    ):
        if label not in fields:
            m = re.search(pat, full_text)
            if m:
                fields[label] = re.sub(r"\s+", "", m.group(1))
    return fields


def scan_ofd_bytes(name: str, raw: bytes, queries: list[str] | None = None, *, _text: _DocumentText | None = None) -> dict:
    clean_queries = [str(q).strip()[:80] for q in (queries or []) if str(q).strip()][:8]
    pages: list[dict] = []
    meta_xmls: list[tuple[str, bytes]] = []

    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        infos = _check_zip_bounds(z)
        names = [i.filename for i in infos if not i.is_dir()]
        content_files = sorted(
            n for n in names if re.search(r"(?:^|/)Content\.xml$", n, re.I)
        )
        for pnum, cpath in enumerate(content_files[:100], 1):
            root = _safe_xml(z.read(cpath))
            pieces = [
                (node.text or "").strip()
                for node in root.iter()
                if node.tag.rsplit("}", 1)[-1] == "TextCode" and (node.text or "").strip()
            ]
            page_text = " ".join(pieces).strip()
            if page_text:
                pages.append({"page": pnum, "text": page_text})
        for n in names:
            if n.lower().endswith(".xml") and len(meta_xmls) < 20 and (
                "invoice" in n.lower() or "ofd.xml" in n.lower() or "custom" in n.lower() or "attach" in n.lower()
            ):
                meta_xmls.append((n, z.read(n)))

    full_text = "\n".join(p["text"] for p in pages)
    invoice_fields = _extract_ofd_invoice_fields(meta_xmls, full_text)
    limited = len(content_files) > len(pages)
    matched_pages = []
    if _text is not None:
        for k, v in invoice_fields.items():
            _text.add(f"{k}：{v}")
        for p in pages:
            _text.add(f"第 {p['page']} 页：{p['text']}")
    elif clean_queries:
        for p in pages:
            excerpts = _match_excerpts(p["text"], clean_queries)
            if not excerpts:
                continue
            if len(matched_pages) >= 20:
                limited = True
                break
            matched_pages.append({"page": p["page"], "excerpts": excerpts})
    else:
        matched_pages = [{"page": p["page"], "excerpts": [p["text"][:1200]]} for p in pages[:10]]
        limited |= len(pages) > 10 or any(len(p["text"]) > 1200 for p in pages)

    note = f"OFD 只读提取 {len(pages)}/{len(content_files)} 页文字"
    note += f"，识别到 {len(invoice_fields)} 项发票/元数据字段。" if invoice_fields else "。"
    if limited:
        note += "部分页面无可提取文字或未完整返回。"
    return {
        "kind": "document_query",
        "format": "ofd",
        "filename": str(name)[:240],
        "queries": clean_queries,
        "total_pages": len(content_files),
        "truncated": limited,
        "invoice_fields": invoice_fields,
        "pages": matched_pages,
        "note": note,
    }


def _message_parts(msg):
    """Stay in this message. Message/rfc822 is multipart in the email API."""
    pending = [msg]
    while pending:
        part = pending.pop()
        if part.get_content_maintype() == "multipart" and part.is_multipart():
            pending.extend(reversed(part.get_payload()))
        else:
            yield part


def _message_headers(msg) -> dict:
    return {key: str(msg.get(key) or "")[:limit] for key, limit in (
        ("subject", 240), ("from", 200), ("to", 300), ("cc", 300), ("date", 60)
    )}


def _message_heading(headers: dict) -> str:
    return f"主题：{headers['subject']}｜发件人：{headers['from']}｜时间：{headers['date']}"


def _message_body(msg) -> tuple[str, list, bool]:
    plain, html, attachments = [], [], []
    limited = False
    for part in _message_parts(msg):
        ctype = part.get_content_type()
        if part.get_filename() or part.get_content_disposition() == "attachment" or ctype.startswith("message/"):
            attachments.append(part)
        elif ctype in ("text/plain", "text/html"):
            try:
                content = str(part.get_content()).strip()
                if content:
                    (plain if ctype == "text/plain" else html).append(content)
            except (LookupError, ValueError, KeyError):
                limited = True
    return "\n".join(plain or [parser.strip_html(t) for t in html]), attachments, limited


def scan_eml_bytes(
    name: str, raw: bytes, queries: list[str] | None = None, *,
    include_comments_revisions: bool = True, _text: _DocumentText | None = None,
) -> dict:
    clean_queries = [str(q).strip()[:80] for q in (queries or []) if str(q).strip()][:8]
    msg = BytesParser(policy=email_policy.default).parsebytes(raw)
    headers = _message_headers(msg)
    body, parts, limited = _message_body(msg)
    if _text is not None:
        _text.add("原信" + _message_heading(headers))
        _text.add(body)
    elif not clean_queries and len(body) > 2400:
        limited = True

    inner_attachments: list[dict] = []
    for part in parts:
        is_message = part.get_content_type() in ("message/rfc822", "message/global")
        safe_name = str(part.get_filename() or ("forwarded.eml" if is_message else f"part-{len(inner_attachments)}"))[:200]
        payload = part.get_payload(decode=True) or b""
        info: dict = {"name": safe_name, "size": len(payload)}
        ext = file_ext(safe_name)
        if _text is not None:
            _text.add(f"内嵌附件：{safe_name}")
        # Inspect only the first layer. In particular, do not attach the
        # forwarded author's body or attachments to the enclosing sender.
        if len(payload) <= MAX_FILE and len(inner_attachments) < 6:
            try:
                if is_message or (ext == "eml" and payload):
                    if is_message and part.is_multipart():
                        inner = part.get_payload(0)
                        info["size"] = len(inner.as_bytes())
                    else:
                        inner = BytesParser(policy=email_policy.default).parsebytes(payload)
                    info["headers"] = _message_headers(inner)
                    inner_body, nested, failed = _message_body(inner)
                    heading = "内嵌邮件" + _message_heading(info["headers"])
                    excerpts = _match_excerpts(inner_body, clean_queries) if clean_queries else [inner_body[:2000]]
                    info["summary"] = "\n".join([heading, *excerpts])
                    if _text is not None:
                        _text.add(heading)
                        _text.add(inner_body)
                    elif not clean_queries and len(inner_body) > 2000:
                        limited = True
                    limited |= bool(nested) or failed
                elif payload and spreadsheet_query.is_spreadsheet(safe_name):
                    sub = spreadsheet_query.scan_spreadsheet_bytes(safe_name, payload, clean_queries, row_limit=15)
                    info["summary"] = spreadsheet_query.format_query_result_text(sub, max_chars=2400)
                elif payload and ext in ("pdf", "docx", "pptx", "ofd"):
                    sub = scan_document_bytes(safe_name, payload, clean_queries,
                                              include_comments_revisions=include_comments_revisions)
                    info["summary"] = format_document_result_text(sub, max_chars=2000)
            except Exception as exc:
                info["error"] = str(exc)[:120]
        if not info.get("headers"):
            limited = True
            if _text is not None and info.get("summary"):
                _text.add(info["summary"])
        inner_attachments.append(info)
    excerpts = _match_excerpts(body, clean_queries, max_excerpts=5) if clean_queries else [body[:2400]]
    return {
        "kind": "document_query",
        "format": "eml",
        "filename": str(name)[:240],
        "queries": clean_queries,
        "headers": headers,
        "excerpts": excerpts,
        "inner_attachments": inner_attachments,
        "truncated": limited,
        "note": f"嵌套转发邮件单层只读解析，含 {len(inner_attachments)} 个内嵌附件。"
                + ("部分正文或内嵌附件未完整读取，附件摘要仅供定位。" if limited else ""),
    }


def scan_zip_bytes(name: str, raw: bytes, queries: list[str] | None = None, *, include_comments_revisions=True) -> dict:
    clean_queries = [str(q).strip()[:80] for q in (queries or []) if str(q).strip()][:8]
    manifest: list[dict] = []
    matched_members: list[dict] = []
    expanded = 0
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        infos = z.infolist()
        if len(infos) > MAX_ZIP_ENTRIES:
            raise ValueError("压缩包超过安全读取上限，请拆分后重试。")
        for info in infos:
            if info.is_dir():
                continue
            member_name = info.orig_filename
            if not info.flag_bits & 0x800 and not member_name.isascii():
                try:
                    member_name = member_name.encode("cp437").decode("gb18030")
                except UnicodeError:
                    pass
            clean = member_name.replace("\\", "/").removeprefix("./")
            if clean.startswith("__MACOSX/") or clean.rsplit("/", 1)[-1] == ".DS_Store":
                continue
            mode = stat.S_IFMT(info.external_attr >> 16)
            if (
                info.flag_bits & 1
                or mode not in (0, stat.S_IFREG)
                or ":" in clean
                or any(p in ("", ".", "..") for p in clean.split("/"))
            ):
                manifest.append({"member": clean[:180], "status": "skipped"})
                continue
            manifest.append({"member": clean[:180], "size": info.file_size})
            ext = file_ext(clean)
            if ext == "zip" or info.file_size <= 0 or info.file_size > MAX_FILE:
                continue
            if info.file_size > max(info.compress_size, 1) * MAX_ZIP_RATIO:
                continue
            if expanded + info.file_size > MAX_ZIP_EXPANDED or len(matched_members) >= 12:
                continue
            data = z.read(info)
            expanded += len(data)
            try:
                if spreadsheet_query.is_spreadsheet(clean):
                    sub = spreadsheet_query.scan_spreadsheet_bytes(clean, data, clean_queries, row_limit=15)
                    if not clean_queries or int(sub.get("total_matched_rows") or 0) > 0:
                        matched_members.append(
                            {
                                "member": clean[:180],
                                "format": ext,
                                "matched_count": sub.get("total_matched_rows", 0),
                                "content": spreadsheet_query.format_query_result_text(sub, max_chars=2400),
                            }
                        )
                elif ext in ("pdf", "docx", "pptx", "ofd", "eml"):
                    sub = scan_document_bytes(clean, data, clean_queries, include_comments_revisions=include_comments_revisions)
                    txt = format_document_result_text(sub, max_chars=2200)
                    has_hit = not clean_queries or bool(
                        sub.get("pages") or sub.get("paragraphs") or sub.get("tables")
                        or sub.get("slides") or sub.get("comments") or sub.get("revisions") or sub.get("excerpts")
                    )
                    if has_hit:
                        matched_members.append({"member": clean[:180], "format": ext, "content": txt})
            except Exception:
                continue
    return {
        "kind": "document_query",
        "format": "zip",
        "filename": str(name)[:240],
        "queries": clean_queries,
        "total_members": len(manifest),
        "manifest": manifest[:40],
        "matched_members": matched_members,
        "note": f"单层 ZIP 内存只读扫描，共 {len(manifest)} 个文件，命中 {len(matched_members)} 个支持解析的文件（不展开嵌套压缩包）。",
    }


def scan_document_bytes(
    name: str,
    raw: bytes,
    queries: list[str] | None = None,
    *,
    page_offset: int = 0,
    include_comments_revisions: bool = True,
) -> dict:
    if not raw or len(raw) > MAX_FILE:
        raise ValueError("附件为空或超过 10 MB，请先拆分")
    ext = file_ext(name)
    if ext == "pdf":
        return scan_pdf_bytes(name, raw, queries, page_offset=page_offset)
    if ext == "docx":
        return scan_docx_bytes(name, raw, queries, include_comments_revisions=include_comments_revisions)
    if ext == "pptx":
        return scan_pptx_bytes(name, raw, queries)
    if ext == "ofd":
        return scan_ofd_bytes(name, raw, queries)
    if ext == "eml":
        return scan_eml_bytes(name, raw, queries, include_comments_revisions=include_comments_revisions)
    if ext == "zip":
        return scan_zip_bytes(name, raw, queries, include_comments_revisions=include_comments_revisions)
    raise ValueError("暂不支持此文档格式的深度检索")


def extract_document_text(name: str, raw: bytes, *, max_chars=300_000, include_comments_revisions=True) -> dict:
    """Collect bounded text in a disposable worker, without the query tool's sampling."""
    if not raw or len(raw) > MAX_FILE:
        raise ValueError("附件为空或超过 10 MB，请先拆分")
    output = _DocumentText(max_chars)
    ext = file_ext(name)
    if ext == "docx":
        result = scan_docx_bytes(name, raw, include_comments_revisions=include_comments_revisions, _text=output)
        result["note"] += "仅提取正文和表格等文字，不含图片、页眉页脚或版式。"
    elif ext == "pptx":
        result = scan_pptx_bytes(name, raw, _text=output)
        result["note"] += "未识别图片或页面布局。"
    elif ext == "ofd":
        result = scan_ofd_bytes(name, raw, _text=output)
    elif ext == "eml":
        result = scan_eml_bytes(name, raw, include_comments_revisions=include_comments_revisions, _text=output)
    else:
        raise ValueError("暂不支持此文档格式的深度检索")
    text = "\n".join(output.lines)
    note = result["note"]
    if output.truncated:
        note += "仅提供部分可提取文字，未覆盖全部内容。"
    return {"kind": "document_query", "text": text, "note": note,
            "truncated": output.truncated or result["truncated"]}


def _doc_worker(output, attachment, options):
    try:
        if "text_limit" in options:
            output.send(extract_document_text(
                attachment["name"], attachment["payload"], max_chars=options["text_limit"],
                include_comments_revisions=options.get("include_comments_revisions", True),
            ))
            return
        res = scan_document_bytes(
            attachment["name"],
            attachment["payload"],
            options.get("queries"),
            page_offset=int(options.get("page_offset") or 0),
            include_comments_revisions=bool(options.get("include_comments_revisions", True)),
        )
        output.send(res)
    except Exception as exc:
        output.send(
            {
                "kind": "unsupported",
                "message": str(exc) if isinstance(exc, ValueError) else "文档无法解析，请核对文件是否损坏或加密",
            }
        )
    finally:
        output.close()


def query_document_text(attachment: dict, *, max_chars=300_000, include_comments_revisions=True) -> dict:
    opts = {"text_limit": max_chars, "include_comments_revisions": include_comments_revisions}
    res = preview_isolated(attachment, opts, timeout=22, worker=_doc_worker, wait=5)
    if res.get("kind") != "document_query":
        raise ValueError(res.get("message") or "文档读取失败，请重试")
    if not res["text"].strip():
        raise ValueError("附件未提取到文字；若内容为图片，请提供截图")
    return res


def query_document_bytes(
    attachment: dict,
    queries: list[str] | None = None,
    *,
    page_offset: int = 0,
    include_comments_revisions: bool = True,
) -> dict:
    opts = {
        "queries": list(queries or []),
        "page_offset": page_offset,
        "include_comments_revisions": include_comments_revisions,
    }
    res = preview_isolated(attachment, opts, timeout=22, worker=_doc_worker, wait=5)
    if res.get("kind") != "document_query":
        raise ValueError(res.get("message") or "文档读取失败，请重试")
    return res


def query_email_document(
    email_id: int,
    index: int,
    queries: list[str] | None = None,
    *,
    page_offset: int = 0,
    include_comments_revisions: bool = True,
) -> dict:
    row, att = spreadsheet_query._load_email_attachment(email_id, index)
    res = query_document_bytes(
        att, queries, page_offset=page_offset, include_comments_revisions=include_comments_revisions
    )
    res.update(
        email_id=email_id,
        attachment_index=index,
        subject=str(row.get("subject") or "")[:200],
        date=str(row.get("date") or "")[:35],
    )
    return res


def format_document_result_text(result: dict, *, max_chars: int = 16_000) -> str:
    fmt = result.get("format") or ""
    fn = result.get("filename") or "文档"
    queries = result.get("queries") or []
    lines = [f"【文档结构化检索结果】文件：{fn}（{fmt.upper()}）" + (f"｜检索词：{'、'.join(queries)}" if queries else "")]
    if result.get("note"):
        lines.append("说明：" + str(result["note"]))

    if fmt == "pdf":
        for p in result.get("pages") or []:
            hd = f"（{p['heading']}）" if p.get("heading") else ""
            lines.append(f"\n第 {p['page']} 页{hd}：")
            for ex in p.get("excerpts") or []:
                lines.append(f"- {ex}")
        if result.get("outline"):
            lines.append("\n目录／页首概览：" + "；".join(f"P{h['page']}:{h['heading']}" for h in result["outline"][:15]))
    elif fmt == "docx":
        for p in result.get("paragraphs") or []:
            lines.append(f"- 段落 {p['index']}：{p['text']}")
        for t in result.get("tables") or []:
            lines.append(f"\n表格 {t['table_index']}（表头：{' | '.join(t.get('headers') or [])}）：")
            for r in t.get("rows") or []:
                lines.append(f"- 第 {r['row_number']} 行：" + " | ".join(f"{k}={v}" for k, v in (r.get("cells") or {}).items()))
        if result.get("comments"):
            lines.append("\n文档批注：")
            for c in result["comments"]:
                lines.append(f"- [{c.get('author') or '批注'} {c.get('date') or ''}]：{c['text']}")
        if result.get("revisions"):
            lines.append("\n修订记录：")
            for r in result["revisions"]:
                kind_lbl = "新增" if r["type"] == "insert" else "删除"
                lines.append(f"- [{kind_lbl} · {r.get('author') or ''} {r.get('date') or ''}]：{r['text']}")
    elif fmt == "doc":
        for p in result.get("paragraphs") or []:
            lines.append(f"- 段落 {p['index']}：{p['text']}")
    elif fmt == "pptx":
        for s in result.get("slides") or []:
            lines.append(f"\n幻灯片 {s['slide_number']}（{s.get('title') or ''}）：")
            for ex in s.get("excerpts") or []:
                lines.append(f"- {ex}")
            for tbl in s.get("tables") or []:
                lines.append("表格：" + " | ".join(tbl.get("headers") or []))
                for r in (tbl.get("rows") or [])[:10]:
                    lines.append("- " + " | ".join(f"{k}={v}" for k, v in r.items()))
    elif fmt == "ofd":
        if result.get("invoice_fields"):
            lines.append("\n识别到的发票／元数据字段：")
            for k, v in result["invoice_fields"].items():
                lines.append(f"- {k}：{v}")
        for p in result.get("pages") or []:
            lines.append(f"\n第 {p['page']} 页：" + " ".join(p.get("excerpts") or []))
    elif fmt == "eml":
        hdr = result.get("headers") or {}
        lines.append(f"原信主题：{hdr.get('subject', '')}｜发件人：{hdr.get('from', '')}｜时间：{hdr.get('date', '')}")
        for ex in result.get("excerpts") or []:
            lines.append(ex)
        for att in result.get("inner_attachments") or []:
            lines.append(f"\n内嵌附件：{att['name']}（{att.get('size', 0)} 字节）")
            if att.get("summary"):
                lines.append(att["summary"])
    elif fmt == "zip":
        for m in result.get("matched_members") or []:
            lines.append(f"\n压缩包内文件「{m['member']}」：\n{m['content']}")

    text = "\n".join(lines)
    return (text[:max_chars] + "\n…（输出达到长度上限，已截断）") if len(text) > max_chars else text
