"""Curated GitHub-inspired document & chart script skills for one-click install.

Inspired by Apache-2.0 skills in anthropics/skills (pdf, pptx, xlsx) and adapted
to run offline out-of-the-box with MailAI's bundled Python libraries (pypdf,
reportlab, python-pptx, openpyxl) inside the isolated script_runner workspace.
"""

import hashlib
import io
import zipfile

from . import skills

ANTHROPIC_REPO = "https://github.com/anthropics/skills"
ANTHROPIC_REV = "c82f95bc9d46711013adb11f692bcd915f559ce0"

PDF_SKILL_MD = """---
name: attachment-pdf-studio
title: PDF 附件处理与报告生成
version: 1.0.0
description: 提取或合并邮件中的 PDF 附件，或根据邮件内容生成带表格的自定义 PDF 报告
---
你正在使用「PDF 附件处理与报告生成」技能（基于 GitHub `anthropics/skills/pdf` 思路适配）。

## 可用脚本
`attachment-pdf-studio/scripts/pdf_tool.py`

## 使用方式
1. 先用 `search_emails` / `read_email` 定位相关邮件并获取 `email_ids`。
2. 调用 `run_skill_script` 运行 `attachment-pdf-studio/scripts/pdf_tool.py`：
   - **提取 PDF 附件全文**：`args: ["extract"]`，传入 `email_ids`。输出结果保存在 `$MAILAI_OUTPUT_DIR/extracted_pdfs.md`。
   - **合并多个 PDF 附件**：`args: ["merge"]`，传入 `email_ids`。输出结果保存在 `$MAILAI_OUTPUT_DIR/merged.pdf`。
   - **生成自定义 PDF 报告**：`args: ["create"]`，传入 `input_json`（JSON 字符串）：
     ```json
     {
       "filename": "report.pdf",
       "title": "报告标题",
       "subtitle": "副标题或日期范围",
       "sections": [
         {"heading": "一、核心结论", "paragraphs": ["正文段落"], "bullets": ["要点1", "要点2"]},
         {"heading": "二、明细表", "table": {"headers": ["列1", "列2"], "rows": [["值1", "值2"]]}}
       ]
     }
     ```
3. 运行后向用户总结结果，并提示在下方文件卡片中直接下载生成的 PDF 或 Markdown。
"""

PDF_SCRIPT = '''"""MailAI PDF attachment processor & report builder (pypdf + reportlab)."""
import json
import os
import sys
from pathlib import Path
from pypdf import PdfReader, PdfWriter


def _input_dir():
    return Path(os.environ["MAILAI_INPUT_DIR"])


def _output_dir():
    return Path(os.environ["MAILAI_OUTPUT_DIR"])


def _find_pdfs():
    att = _input_dir() / "attachments"
    if not att.exists():
        return []
    return sorted(p for p in att.rglob("*") if p.is_file() and p.suffix.lower() == ".pdf")


def cmd_extract():
    pdfs = _find_pdfs()
    if not pdfs:
        print("未在选中邮件中找到 PDF 附件。")
        return
    lines = ["# PDF 附件文本提取", ""]
    for p in pdfs:
        reader = PdfReader(str(p))
        lines.append(f"## {p.name}（共 {len(reader.pages)} 页）")
        lines.append("")
        for i, page in enumerate(reader.pages, 1):
            text = (page.extract_text() or "").strip()
            lines.append(f"### 第 {i} 页")
            lines.append(text or "（本页无可提取文本，可能为扫描图片）")
            lines.append("")
    out = _output_dir() / "extracted_pdfs.md"
    out.write_text("\\n".join(lines), encoding="utf-8")
    print(f"已提取 {len(pdfs)} 份 PDF 附件 -> {out.name}")


def cmd_merge():
    pdfs = _find_pdfs()
    if not pdfs:
        print("未在选中邮件中找到可合并的 PDF 附件。")
        return
    writer = PdfWriter()
    pages = 0
    for p in pdfs:
        reader = PdfReader(str(p))
        for page in reader.pages:
            writer.add_page(page)
            pages += 1
    out = _output_dir() / "merged.pdf"
    with out.open("wb") as f:
        writer.write(f)
    print(f"已合并 {len(pdfs)} 份 PDF（共 {pages} 页）-> {out.name}")


def _register_cjk_font():
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont

    try:
        pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
        return "STSong-Light"
    except Exception:
        return "Helvetica"


def cmd_create():
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    payload_file = _input_dir() / "payload.json"
    if not payload_file.is_file():
        raise SystemExit("缺少 payload.json 输入数据")
    data = json.loads(payload_file.read_text("utf-8"))
    fname = Path(str(data.get("filename") or "report.pdf")).name
    if not fname.lower().endswith(".pdf"):
        fname += ".pdf"
    out = _output_dir() / fname
    font = _register_cjk_font()
    styles = getSampleStyleSheet()
    s_title = ParagraphStyle("T", parent=styles["Title"], fontName=font, fontSize=18, leading=24, textColor=colors.HexColor("#1e293b"))
    s_sub = ParagraphStyle("Sub", parent=styles["Normal"], fontName=font, fontSize=10, leading=14, textColor=colors.HexColor("#64748b"))
    s_h = ParagraphStyle("H", parent=styles["Heading2"], fontName=font, fontSize=13, leading=18, spaceBefore=10, spaceAfter=4, textColor=colors.HexColor("#0f172a"))
    s_p = ParagraphStyle("P", parent=styles["Normal"], fontName=font, fontSize=10.5, leading=16, spaceAfter=4, textColor=colors.HexColor("#334155"))

    def esc(v):
        return str(v or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    story = [Paragraph(esc(data.get("title") or "MailAI 报告"), s_title)]
    if data.get("subtitle"):
        story.append(Paragraph(esc(data["subtitle"]), s_sub))
    story.append(Spacer(1, 10))
    for sec in data.get("sections") or []:
        if sec.get("heading"):
            story.append(Paragraph(esc(sec["heading"]), s_h))
        for p in sec.get("paragraphs") or []:
            story.append(Paragraph(esc(p), s_p))
        for b in sec.get("bullets") or []:
            story.append(Paragraph("• " + esc(b), s_p))
        tbl = sec.get("table")
        if isinstance(tbl, dict) and tbl.get("headers"):
            rows = [[Paragraph(esc(h), s_p) for h in tbl["headers"]]]
            for r in tbl.get("rows") or []:
                rows.append([Paragraph(esc(c), s_p) for c in r])
            t = Table(rows, repeatRows=1)
            t.setStyle(TableStyle([
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#eff6ff")),
                ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#cbd5e1")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]))
            story.append(Spacer(1, 4))
            story.append(t)
            story.append(Spacer(1, 8))
    doc = SimpleDocTemplate(str(out), pagesize=A4, leftMargin=42, rightMargin=42, topMargin=42, bottomMargin=42)
    doc.build(story)
    print(f"已生成 PDF 报告 -> {out.name}")


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "extract"
    if mode == "extract":
        cmd_extract()
    elif mode == "merge":
        cmd_merge()
    elif mode == "create":
        cmd_create()
    else:
        raise SystemExit(f"未知命令: {mode}")
'''

PPTX_SKILL_MD = """---
name: attachment-pptx-builder
title: 演示文稿 PPT 生成
version: 1.0.0
description: 根据邮件内容与附件数据生成 16:9 商务演示文稿，支持要点页、数据表格页与原生柱状图/折线图
---
你正在使用「演示文稿 PPT 生成」技能（基于 GitHub `anthropics/skills/pptx` 思路适配）。

## 可用脚本
`attachment-pptx-builder/scripts/build_deck.py`

## 使用方式
1. 先用邮箱工具核实邮件与附件数据，整理成清晰的分页结构。
2. 调用 `run_skill_script` 运行 `attachment-pptx-builder/scripts/build_deck.py`，传入 `input_json`：
```json
{
  "filename": "presentation.pptx",
  "title": "主标题",
  "subtitle": "副标题 / 汇报人 / 日期",
  "slides": [
    {"type": "bullets", "title": "核心进展", "items": ["要点1", "要点2"]},
    {"type": "table", "title": "关键指标", "headers": ["项目", "进度", "负责人"], "rows": [["A", "已完成", "张三"]]},
    {"type": "chart", "title": "月度趋势", "chart_type": "bar", "categories": ["10月", "11月", "12月"], "series": [{"name": "数量", "values": [12, 18, 25]}]}
  ]
}
```
3. 脚本会在 `$MAILAI_OUTPUT_DIR` 输出 `.pptx` 文件，界面会自动展示下载卡片。
"""

PPTX_SCRIPT = '''"""MailAI widescreen PPTX generator with native tables & charts (python-pptx)."""
import json
import os
from pathlib import Path
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE
from pptx.util import Inches, Pt

NAVY = RGBColor(0x16, 0x3A, 0x6B)
INK = RGBColor(0x1E, 0x29, 0x3B)
MUTED = RGBColor(0x64, 0x74, 0x8B)
ACCENT = RGBColor(0x25, 0x63, 0xEB)
SOFT_BG = RGBColor(0xF1, 0xF5, 0xF9)


def _header(slide, title):
    box = slide.shapes.add_textbox(Inches(0.7), Inches(0.45), Inches(11.9), Inches(0.7))
    p = box.text_frame.paragraphs[0]
    p.text = str(title or "")
    p.font.size = Pt(26)
    p.font.bold = True
    p.font.color.rgb = NAVY


def main():
    inp = Path(os.environ["MAILAI_INPUT_DIR"]) / "payload.json"
    out_dir = Path(os.environ["MAILAI_OUTPUT_DIR"])
    if not inp.is_file():
        raise SystemExit("缺少 payload.json")
    data = json.loads(inp.read_text("utf-8"))
    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)
    blank = prs.slide_layouts[6]

    cover = prs.slides.add_slide(blank)
    tbox = cover.shapes.add_textbox(Inches(0.9), Inches(2.2), Inches(11.5), Inches(1.5))
    tp = tbox.text_frame.paragraphs[0]
    tp.text = str(data.get("title") or "工作汇报")
    tp.font.size = Pt(40)
    tp.font.bold = True
    tp.font.color.rgb = NAVY
    if data.get("subtitle"):
        sbox = cover.shapes.add_textbox(Inches(0.9), Inches(3.8), Inches(11.5), Inches(0.8))
        sp = sbox.text_frame.paragraphs[0]
        sp.text = str(data["subtitle"])
        sp.font.size = Pt(18)
        sp.font.color.rgb = MUTED

    for spec in data.get("slides") or []:
        slide = prs.slides.add_slide(blank)
        _header(slide, spec.get("title"))
        kind = spec.get("type") or "bullets"
        if kind == "table" and spec.get("headers"):
            headers = spec["headers"]
            rows = spec.get("rows") or []
            shape = slide.shapes.add_table(len(rows) + 1, len(headers), Inches(0.7), Inches(1.4), Inches(11.9), Inches(min(5.3, 0.55 * (len(rows) + 1))))
            tbl = shape.table
            for c, h in enumerate(headers):
                cell = tbl.cell(0, c)
                cell.text = str(h)
                cell.fill.solid()
                cell.fill.fore_color.rgb = NAVY
                for p in cell.text_frame.paragraphs:
                    p.font.size = Pt(13)
                    p.font.bold = True
                    p.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
            for r_idx, row in enumerate(rows, 1):
                for c_idx, val in enumerate(row[:len(headers)]):
                    cell = tbl.cell(r_idx, c_idx)
                    cell.text = str(val)
                    if r_idx % 2 == 0:
                        cell.fill.solid()
                        cell.fill.fore_color.rgb = SOFT_BG
                    for p in cell.text_frame.paragraphs:
                        p.font.size = Pt(12)
                        p.font.color.rgb = INK
        elif kind == "chart" and spec.get("categories") and spec.get("series"):
            cdata = CategoryChartData()
            cdata.categories = [str(c) for c in spec["categories"]]
            for ser in spec["series"]:
                cdata.add_series(str(ser.get("name") or "数据"), [float(v) for v in ser.get("values") or []])
            ctype = XL_CHART_TYPE.LINE_MARKERS if spec.get("chart_type") == "line" else XL_CHART_TYPE.COLUMN_CLUSTERED
            slide.shapes.add_chart(ctype, Inches(0.8), Inches(1.4), Inches(11.7), Inches(5.3), cdata)
        else:
            body = slide.shapes.add_textbox(Inches(0.85), Inches(1.45), Inches(11.6), Inches(5.3))
            tf = body.text_frame
            tf.word_wrap = True
            for idx, item in enumerate(spec.get("items") or []):
                p = tf.paragraphs[0] if idx == 0 else tf.add_paragraph()
                p.text = "• " + str(item)
                p.font.size = Pt(18)
                p.font.color.rgb = INK
                p.space_after = Pt(12)

    fname = Path(str(data.get("filename") or "presentation.pptx")).name
    if not fname.lower().endswith(".pptx"):
        fname += ".pptx"
    out = out_dir / fname
    prs.save(str(out))
    print(f"已生成 PPT（共 {len(prs.slides)} 页）-> {out.name}")


if __name__ == "__main__":
    main()
'''

XLSX_SKILL_MD = """---
name: attachment-xlsx-charts
title: Excel 附件整理与原生图表
version: 1.0.0
description: 合并清洗邮件中的 Excel/CSV 附件，或生成带样式和原生柱状图/折线图/饼图的 Excel 工作簿
---
你正在使用「Excel 附件整理与原生图表」技能（基于 GitHub `anthropics/skills/xlsx` 思路适配）。

## 可用脚本
`attachment-xlsx-charts/scripts/xlsx_chart.py`

## 使用方式
1. 先用邮箱工具查找邮件与附件。
2. 调用 `run_skill_script` 运行 `attachment-xlsx-charts/scripts/xlsx_chart.py`：
   - **合并多个 CSV/Excel 附件**：`args: ["merge"]`，传入 `email_ids`。脚本会将附件分别汇入工作表输出 `merged_workbooks.xlsx`。
   - **生成带原生图表的自定义 Excel**：`args: ["create"]`，传入 `input_json`：
     ```json
     {
       "filename": "analysis.xlsx",
       "sheet_name": "数据汇总",
       "headers": ["月份", "成交额", "目标"],
       "rows": [["10月", 120, 100], ["11月", 150, 140], ["12月", 180, 160]],
       "chart": {"type": "bar", "title": "月度趋势"}
     }
     ```
     `chart.type` 支持 `bar`（柱状图）、`line`（折线图）、`pie`（饼图）。
"""

XLSX_SCRIPT = '''"""MailAI Excel attachment merger & native chart builder (openpyxl)."""
import csv
import json
import os
import sys
from pathlib import Path
from openpyxl import Workbook, load_workbook
from openpyxl.chart import BarChart, LineChart, PieChart, Reference
from openpyxl.styles import Alignment, Font, PatternFill


def _style_sheet(ws):
    fill = PatternFill("solid", fgColor="1E3A5F")
    font = Font(bold=True, color="FFFFFF", size=11)
    for cell in ws[1]:
        cell.fill = fill
        cell.font = font
        cell.alignment = Alignment(horizontal="center", vertical="center")
    for col in ws.columns:
        width = max((len(str(c.value or "")) for c in col), default=8)
        ws.column_dimensions[col[0].column_letter].width = min(max(width + 4, 12), 42)


def cmd_merge():
    att_dir = Path(os.environ["MAILAI_INPUT_DIR"]) / "attachments"
    files = sorted(p for p in att_dir.rglob("*") if p.is_file() and p.suffix.lower() in (".csv", ".xlsx")) if att_dir.exists() else []
    if not files:
        print("未找到可合并的 CSV 或 XLSX 附件。")
        return
    wb = Workbook()
    wb.remove(wb.active)
    for idx, p in enumerate(files, 1):
        title = p.stem[:26] or f"Sheet{idx}"
        if p.suffix.lower() == ".csv":
            ws = wb.create_sheet(title=f"{idx}_{title}"[:31])
            with p.open("r", encoding="utf-8-sig", errors="replace") as f:
                for row in csv.reader(f):
                    ws.append(row)
            if ws.max_row >= 1:
                _style_sheet(ws)
        else:
            src = load_workbook(str(p), data_only=True)
            for sname in src.sheetnames[:5]:
                ws = wb.create_sheet(title=f"{idx}_{sname}"[:31])
                for row in src[sname].iter_rows(values_only=True):
                    ws.append(list(row))
                if ws.max_row >= 1:
                    _style_sheet(ws)
    out = Path(os.environ["MAILAI_OUTPUT_DIR"]) / "merged_workbooks.xlsx"
    wb.save(str(out))
    print(f"已合并 {len(files)} 个表格附件（共 {len(wb.sheetnames)} 个工作表）-> {out.name}")


def cmd_create():
    inp = Path(os.environ["MAILAI_INPUT_DIR"]) / "payload.json"
    if not inp.is_file():
        raise SystemExit("缺少 payload.json")
    data = json.loads(inp.read_text("utf-8"))
    wb = Workbook()
    ws = wb.active
    ws.title = str(data.get("sheet_name") or "数据汇总")[:31]
    headers = data.get("headers") or []
    rows = data.get("rows") or []
    if headers:
        ws.append(headers)
    for r in rows:
        ws.append(r)
    if ws.max_row >= 1:
        _style_sheet(ws)

    chart_cfg = data.get("chart")
    if isinstance(chart_cfg, dict) and ws.max_row >= 2 and ws.max_column >= 2:
        ctype = chart_cfg.get("type") or "bar"
        chart = LineChart() if ctype == "line" else PieChart() if ctype == "pie" else BarChart()
        chart.title = str(chart_cfg.get("title") or "数据图表")
        max_col = 2 if ctype == "pie" else ws.max_column
        ref_data = Reference(ws, min_col=2, min_row=1, max_col=max_col, max_row=ws.max_row)
        cats = Reference(ws, min_col=1, min_row=2, max_row=ws.max_row)
        chart.add_data(ref_data, titles_from_data=True)
        chart.set_categories(cats)
        chart.width = 16
        chart.height = 10
        ws.add_chart(chart, f"A{ws.max_row + 3}")

    fname = Path(str(data.get("filename") or "analysis.xlsx")).name
    if not fname.lower().endswith(".xlsx"):
        fname += ".xlsx"
    out = Path(os.environ["MAILAI_OUTPUT_DIR"]) / fname
    wb.save(str(out))
    print(f"已生成 Excel 工作簿 -> {out.name}")


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "create"
    if mode == "merge":
        cmd_merge()
    else:
        cmd_create()
'''

CHART_SKILL_MD = """---
name: mail-visual-charts
title: 自定义可视化图表（SVG / HTML）
version: 1.0.0
description: 根据邮件统计数据生成高清矢量 SVG 图表与可交互 HTML 看板，支持柱状图、折线图、饼图
---
你正在使用「自定义可视化图表」技能。

## 可用脚本
`mail-visual-charts/scripts/render_chart.py`

## 使用方式
1. 先用邮箱工具核实要展示的真实数据。
2. 调用 `run_skill_script` 运行 `mail-visual-charts/scripts/render_chart.py`，传入 `input_json`：
```json
{
  "filename": "chart",
  "title": "图表标题",
  "subtitle": "数据说明",
  "chart_type": "bar",
  "labels": ["周一", "周二", "周三", "周四", "周五"],
  "series": [{"name": "收件量", "values": [12, 19, 15, 24, 18]}]
}
```
`chart_type` 支持 `bar`（柱状图）、`line`（折线图）、`pie`（饼图）。
脚本会同时输出 `.svg` 矢量图和 `.html` 独立看板供下载查看。
"""

CHART_SCRIPT = '''"""Zero-dependency SVG & HTML chart generator for MailAI."""
import html
import json
import math
import os
from pathlib import Path

PALETTE = ["#2563eb", "#0ea5e9", "#10b981", "#f59e0b", "#8b5cf6", "#ef4444", "#ec4899"]


def render_bar(labels, series, width=760, height=380):
    ml, mr, mt, mb = 60, 28, 34, 62
    cw, ch = width - ml - mr, height - mt - mb
    vals = [float(v) for s in series for v in (s.get("values") or [])] or [1.0]
    vmax = max(vals) or 1.0
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}">']
    parts.append('<rect width="100%" height="100%" rx="14" fill="#ffffff"/>')
    for i in range(5):
        y = mt + ch - ch * i / 4
        gv = vmax * i / 4
        parts.append(f'<line x1="{ml}" y1="{y:.1f}" x2="{width - mr}" y2="{y:.1f}" stroke="#e2e8f0" stroke-dasharray="3 3"/>')
        parts.append(f'<text x="{ml - 8}" y="{y + 4:.1f}" text-anchor="end" font-size="11" fill="#64748b">{gv:.0f}</text>')
    n = max(len(labels), 1)
    g_w = cw / n
    s_n = max(len(series), 1)
    bar_w = min(38, (g_w * 0.72) / s_n)
    for i, lbl in enumerate(labels):
        gx = ml + i * g_w + (g_w - bar_w * s_n) / 2
        for j, ser in enumerate(series):
            val = float((ser.get("values") or [0])[i]) if i < len(ser.get("values") or []) else 0.0
            bh = (val / vmax) * ch
            x = gx + j * bar_w
            y = mt + ch - bh
            color = PALETTE[j % len(PALETTE)]
            parts.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{max(bar_w - 4, 4):.1f}" height="{bh:.1f}" rx="4" fill="{color}"/>')
            parts.append(f'<text x="{x + (bar_w - 4) / 2:.1f}" y="{y - 6:.1f}" text-anchor="middle" font-size="11" fill="#334155">{val:g}</text>')
        parts.append(f'<text x="{ml + (i + 0.5) * g_w:.1f}" y="{height - 24}" text-anchor="middle" font-size="11.5" fill="#475569">{html.escape(str(lbl)[:14])}</text>')
    parts.append("</svg>")
    return "".join(parts)


def render_line(labels, series, width=760, height=380):
    ml, mr, mt, mb = 60, 28, 34, 62
    cw, ch = width - ml - mr, height - mt - mb
    vals = [float(v) for s in series for v in (s.get("values") or [])] or [1.0]
    vmax = max(vals) or 1.0
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}">']
    parts.append('<rect width="100%" height="100%" rx="14" fill="#ffffff"/>')
    for i in range(5):
        y = mt + ch - ch * i / 4
        parts.append(f'<line x1="{ml}" y1="{y:.1f}" x2="{width - mr}" y2="{y:.1f}" stroke="#e2e8f0" stroke-dasharray="3 3"/>')
        parts.append(f'<text x="{ml - 8}" y="{y + 4:.1f}" text-anchor="end" font-size="11" fill="#64748b">{vmax * i / 4:.0f}</text>')
    n = max(len(labels), 1)
    step = cw / max(n - 1, 1)
    for j, ser in enumerate(series):
        color = PALETTE[j % len(PALETTE)]
        pts = []
        for i in range(len(labels)):
            val = float((ser.get("values") or [0])[i]) if i < len(ser.get("values") or []) else 0.0
            x = ml + (i * step if n > 1 else cw / 2)
            y = mt + ch - (val / vmax) * ch
            pts.append((x, y, val))
        if pts:
            d = " ".join(f"{'M' if idx == 0 else 'L'}{x:.1f},{y:.1f}" for idx, (x, y, _) in enumerate(pts))
            parts.append(f'<path d="{d}" fill="none" stroke="{color}" stroke-width="2.6" stroke-linecap="round"/>')
            for x, y, val in pts:
                parts.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="4.2" fill="{color}" stroke="#fff" stroke-width="1.5"/>')
                parts.append(f'<text x="{x:.1f}" y="{y - 9:.1f}" text-anchor="middle" font-size="11" fill="#334155">{val:g}</text>')
    for i, lbl in enumerate(labels):
        x = ml + (i * step if n > 1 else cw / 2)
        parts.append(f'<text x="{x:.1f}" y="{height - 24}" text-anchor="middle" font-size="11.5" fill="#475569">{html.escape(str(lbl)[:14])}</text>')
    parts.append("</svg>")
    return "".join(parts)


def render_pie(labels, series, width=760, height=380):
    vals = [max(float(v), 0.0) for v in (series[0].get("values") if series else [])]
    total = sum(vals) or 1.0
    cx, cy, r = 210, 190, 130
    angle = -math.pi / 2
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}">']
    parts.append('<rect width="100%" height="100%" rx="14" fill="#ffffff"/>')
    for i, val in enumerate(vals):
        frac = val / total
        end = angle + frac * 2 * math.pi
        color = PALETTE[i % len(PALETTE)]
        if frac >= 0.999:
            parts.append(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{color}"/>')
        elif frac > 0:
            x1, y1 = cx + r * math.cos(angle), cy + r * math.sin(angle)
            x2, y2 = cx + r * math.cos(end), cy + r * math.sin(end)
            large = 1 if frac > 0.5 else 0
            parts.append(f'<path d="M{cx},{cy} L{x1:.1f},{y1:.1f} A{r},{r} 0 {large},1 {x2:.1f},{y2:.1f} Z" fill="{color}"/>')
        ly = 68 + i * 28
        lbl = labels[i] if i < len(labels) else f"项 {i + 1}"
        parts.append(f'<rect x="390" y="{ly - 11}" width="12" height="12" rx="3" fill="{color}"/>')
        parts.append(f'<text x="410" y="{ly}" font-size="13" fill="#334155">{html.escape(str(lbl))} · {val:g} ({frac * 100:.1f}%)</text>')
        angle = end
    parts.append("</svg>")
    return "".join(parts)


def main():
    inp = Path(os.environ["MAILAI_INPUT_DIR"]) / "payload.json"
    out_dir = Path(os.environ["MAILAI_OUTPUT_DIR"])
    if not inp.is_file():
        raise SystemExit("缺少 payload.json")
    data = json.loads(inp.read_text("utf-8"))
    labels = data.get("labels") or []
    series = data.get("series") or []
    ctype = data.get("chart_type") or "bar"
    svg = render_line(labels, series) if ctype == "line" else render_pie(labels, series) if ctype == "pie" else render_bar(labels, series)
    stem = Path(str(data.get("filename") or "chart")).stem or "chart"
    (out_dir / f"{stem}.svg").write_text(svg, encoding="utf-8")
    title = html.escape(str(data.get("title") or "可视化图表"))
    sub = html.escape(str(data.get("subtitle") or ""))
    page = f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>{title}</title>
<style>body{{margin:0;padding:32px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#0f172a}}
.card{{max-width:840px;margin:0 auto;background:#fff;border-radius:16px;padding:24px 28px;box-shadow:0 8px 30px rgba(15,23,42,.06)}}
h1{{margin:0 0 6px;font-size:20px}}p{{margin:0 0 18px;color:#64748b;font-size:13px}}svg{{width:100%;height:auto}}</style>
</head><body><div class="card"><h1>{title}</h1><p>{sub}</p>{svg}</div></body></html>"""
    (out_dir / f"{stem}.html").write_text(page, encoding="utf-8")
    print(f"已生成图表 -> {stem}.svg, {stem}.html")


if __name__ == "__main__":
    main()
'''


def _build_zip(name, skill_md, script_rel, script_code):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as z:
        for path, body in (
            (f"{name}/SKILL.md", skill_md.encode("utf-8")),
            (f"{name}/{script_rel}", script_code.encode("utf-8")),
        ):
            info = zipfile.ZipInfo(path, date_time=(2026, 12, 14, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, body)
    return buf.getvalue()


_SPECS = [
    dict(
        name="attachment-pdf-studio",
        skill_md=PDF_SKILL_MD,
        script_rel="scripts/pdf_tool.py",
        script_code=PDF_SCRIPT,
        source=f"{ANTHROPIC_REPO}/tree/{ANTHROPIC_REV}/skills/pdf",
        license="Apache-2.0",
        examples=["把这几封邮件的 PDF 附件合并成一个文件", "提取这封邮件 PDF 附件的文字内容并总结"],
    ),
    dict(
        name="attachment-pptx-builder",
        skill_md=PPTX_SKILL_MD,
        script_rel="scripts/build_deck.py",
        script_code=PPTX_SCRIPT,
        source=f"{ANTHROPIC_REPO}/tree/{ANTHROPIC_REV}/skills/pptx",
        license="Apache-2.0",
        examples=["把本周项目进展邮件整理成一份 5 页汇报 PPT", "根据这封邮件数据做一页带柱状图的 PPT"],
    ),
    dict(
        name="attachment-xlsx-charts",
        skill_md=XLSX_SKILL_MD,
        script_rel="scripts/xlsx_chart.py",
        script_code=XLSX_SCRIPT,
        source=f"{ANTHROPIC_REPO}/tree/{ANTHROPIC_REV}/skills/xlsx",
        license="Apache-2.0",
        examples=["合并本周邮件里的 CSV/Excel 附件", "把这些邮件数据汇总成带柱状图的 Excel"],
    ),
    dict(
        name="mail-visual-charts",
        skill_md=CHART_SKILL_MD,
        script_rel="scripts/render_chart.py",
        script_code=CHART_SCRIPT,
        source=f"{ANTHROPIC_REPO}/tree/{ANTHROPIC_REV}/skills",
        license="Apache-2.0",
        examples=["把最近 7 天各发件人邮件数画成柱状图", "按分类统计本周邮件并生成饼图"],
    ),
]

_PACKS = {}
_MANIFESTS = {}
for _spec in _SPECS:
    _raw = _build_zip(_spec["name"], _spec["skill_md"], _spec["script_rel"], _spec["script_code"])
    _info = skills.inspect_package(_raw)
    _info["source"] = _spec["source"]
    _info["license"] = _spec["license"]
    _info["examples"] = _spec["examples"]
    _info["community"] = True
    _PACKS[_spec["name"]] = _raw
    _MANIFESTS[_spec["name"]] = _info


def catalog():
    return [dict(item) for item in _MANIFESTS.values()]


def package(name, digest):
    if name not in _PACKS or _MANIFESTS[name]["digest"] != digest:
        raise ValueError("推荐技能已变更，请刷新后重试")
    return _PACKS[name]
