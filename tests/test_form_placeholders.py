"""Offline checks for editable fields in Office templates and PDF forms."""
import io
import sys
from pathlib import Path

from docx import Document
from pptx import Presentation
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, NameObject, RectangleObject, TextStringObject

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import document_fields, document_tasks
from app.document_template import Template


def office(fmt, *lines):
    doc = Document() if fmt == 'docx' else Presentation()
    for line in lines:
        if fmt == 'docx':
            paragraph = doc.add_paragraph()
            for part in line.split('|'):
                paragraph.add_run(part)
        else:
            doc.slides.add_slide(doc.slide_layouts[5]).shapes.title.text = line
    out = io.BytesIO()
    doc.save(out)
    return Template(out.getvalue(), fmt)


def pdf():
    writer = PdfWriter()
    page = writer.add_blank_page(300, 300)
    fields = ArrayObject()
    for i, label in enumerate(('申请部门', '接收部门')):
        field = DictionaryObject({
            NameObject('/Type'): NameObject('/Annot'), NameObject('/Subtype'): NameObject('/Widget'),
            NameObject('/FT'): NameObject('/Tx'), NameObject('/T'): TextStringObject(f'dept{i}'),
            NameObject('/TU'): TextStringObject(label), NameObject('/V'): TextStringObject(''),
            NameObject('/Rect'): RectangleObject((40, 240-40*i, 250, 265-40*i)),
        })
        fields.append(writer._add_object(field))
    page[NameObject('/Annots')] = fields
    writer._root_object[NameObject('/AcroForm')] = writer._add_object(DictionaryObject({NameObject('/Fields'): fields}))
    out = io.BytesIO()
    writer.write(out)
    return Template(out.getvalue(), 'pdf')


def changes(form, question, prior=None, proposed=None):
    return document_fields.reconcile(form, proposed or {}, prior or {}, question, '', document_tasks.clock()[1], {})[0]


def test_signature_captions():
    for fmt in ('docx', 'pptx'):
        title = '申请人签字：{{姓名}}  部门：{{部门}}  审批：____'
        form = office(fmt, title.replace('签字', '签|字') if fmt == 'docx' else title, '审核：{{姓名}}')
        # Neither protected-only paragraphs nor old field IDs may expose a writable slot.
        assert document_fields.labels(form) == {'F2': '部门'}
        saved = io.BytesIO(form.apply(changes(form, '姓名是林甲，部门是研发组')))
        if fmt == 'docx':
            text = [p.text for p in Document(saved).paragraphs]
        else:
            text = [slide.shapes.title.text for slide in Presentation(saved).slides]
        assert text == [title.replace('{{部门}}', '研发组'), '审核：{{姓名}}'], text


def test_similar_labels():
    for form in (office('docx', '{{申请部门}}', '{{接收部门}}'), pdf()):
        first = changes(form, '申请部门是Dev，接收部门是Arch')
        assert first == {'F1': 'Dev', 'F2': 'Arch'}, first
        updated = changes(form, '申请部门改为QA', first)
        saved = io.BytesIO(form.apply(updated))
        if form.fmt == 'docx':
            values = [p.text for p in Document(saved).paragraphs]
        else:
            fields = PdfReader(saved).get_fields()
            values = [fields[key]['/V'] for key in ('dept0', 'dept1')]
        assert values == ['QA', 'Arch'], values


def test_slide_scope():
    form = office('pptx', '{{部门}}', '{{部门}}')
    first = changes(form, '把附件填好，第2页部门是开发部', proposed={'F2': '开发部'})
    assert first == {'F2': '开发部'}, first
    revised = changes(form, '第2页部门改为技术部', first)
    deck = Presentation(io.BytesIO(form.apply(revised)))
    assert [s.shapes.title.text for s in deck.slides] == ['{{部门}}', '技术部']


if __name__ == '__main__':
    test_signature_captions()
    test_similar_labels()
    test_slide_scope()
    print('PASS protected captions, distinct department fields and targeted slide edits')
