"""Render saved, validated report rows on demand. No model calls or filesystem templates."""

import io
import json
import textwrap

from .. import db


def load(message_id):
    with db.conn() as c:
        row = c.execute(
            "SELECT harness_meta FROM assistant_messages WHERE id=? AND role='assistant'", (message_id,)
        ).fetchone()
    if row:
        return next(
            (a for a in json.loads(row[0] or "{}").get("artifacts", []) if a.get("kind") == "skill_report"),
            None,
        )


def _word(report, buf):
    from docx import Document
    from docx.shared import Pt
    from docx.oxml.ns import qn

    doc = Document()
    style = doc.styles["Normal"]
    style.font.name = "Arial"
    style.font.size = Pt(11)
    style.element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
    doc.add_heading(report["title"], 0)
    for idx, row in enumerate(report["rows"], 1):
        doc.add_heading(f"{idx:02d}  ·  {row[0]}", level=2)
        table = doc.add_table(rows=0, cols=2)
        table.style = "Light Shading Accent 1"
        for key, value in zip(report["headers"], row):
            cells = table.add_row().cells
            cells[0].text = key
            cells[1].text = value
    doc.save(buf)


def _slides(report, buf):
    from pptx import Presentation
    from pptx.dml.color import RGBColor
    from pptx.util import Inches, Pt

    deck = Presentation()
    deck.slide_width = Inches(13.33)

    def label(slide, text, x, y, w, h, size, color):
        shape = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
        frame = shape.text_frame
        frame.word_wrap = True
        frame.text = text
        for paragraph in frame.paragraphs:
            paragraph.font.size = Pt(size)
            paragraph.font.color.rgb = RGBColor.from_string(color)

    for idx, row in enumerate(report["rows"], 1):
        lines = []
        for key, value in zip(report["headers"], row):
            for line in (key + "  ·  " + value).splitlines():
                lines.extend(textwrap.wrap(line, 34) or [""])
        for start in range(0, len(lines), 10):
            slide = deck.slides.add_slide(deck.slide_layouts[6])
            label(slide, report["title"], 0.7, 0.35, 12, 1.55, 19, "12644E")
            label(slide, "\n".join(lines[start : start + 10]), 0.7, 2, 12, 4.65, 17, "18362D")
            label(
                slide,
                f"{idx:02d}  /  {len(report['rows'])}     ·     {len(deck.slides)}",
                0.7,
                6.85,
                11,
                0.4,
                11,
                "417264",
            )
    deck.save(buf)


def _pdf(report, buf):
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.pdfgen import canvas
    from reportlab.lib.pagesizes import A4

    font = "STSong-Light"
    pdfmetrics.registerFont(UnicodeCIDFont(font))
    page = canvas.Canvas(buf, pagesize=A4)
    page.setTitle(report["title"])
    y = A4[1] - 60

    def draw(text, size, color):
        nonlocal y
        for line in text.splitlines():
            for part in textwrap.wrap(line, int((A4[0] - 110) / size)):
                if y < 52:
                    page.showPage()
                    y = A4[1] - 60
                page.setFont(font, size)
                page.setFillColor(color)
                page.drawString(50, y, part)
                y -= size * 1.65

    draw(report["title"], 18, "#12644E")
    for idx, row in enumerate(report["rows"], 1):
        y -= 12
        draw(f"{idx:02d}  ·  {row[0]}", 13, "#12644E")
        for key, value in zip(report["headers"], row):
            draw(key + "    " + value, 11, "#18362D")
    page.save()


FORMATS = {
    "docx": (_word, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    "pptx": (_slides, "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
    "pdf": (_pdf, "application/pdf"),
}


def render(report, fmt):
    buf = io.BytesIO()
    build, mime = FORMATS[fmt]
    build(report, buf)
    return buf.getvalue(), mime
