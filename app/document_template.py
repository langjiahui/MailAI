"""Edit a copy of an input document using only locally enumerated text locations."""
import io
import re
import zipfile

from lxml import etree as ET

from . import assistant_attachments, document_fill, document_sheet_forms
from .document_export import _text

EDITABLE = {'pptx', 'docx', 'xlsx', 'pdf'}
W = document_fill.W
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
P = '{http://schemas.openxmlformats.org/presentationml/2006/main}'
TOKEN = re.compile(r'\{\{[^{}\n]{1,80}\}\}|\$\{[^{}\n]{1,80}\}|_{3,}|【(?:请填写|待填写|填写|待补充)】')


def _check_package(archive, *, nested=False):
    members = archive.infolist()
    if (len(members) > 1200 or len({m.filename.casefold() for m in members}) != len(members)
            or sum(m.file_size for m in members) > 24 * 1024**2
            or any(m.file_size > min(8 * 1024**2, max(1, m.compress_size) * 200) for m in members)):
        raise ValueError('模板展开后过大或包含重复文件，请拆分后填写')
    types = archive.read('[Content_Types].xml').lower()
    if any(token in types for token in (b'macroenabled', b'vbaproject', b'activex', b'oleobject')):
        raise ValueError('请移除模板中的宏或嵌入对象')
    for m in members:
        name = m.filename.casefold()
        if ('\\' in name or '..' in name.split('/') or name.startswith('/') or m.flag_bits & 1 or
                any(x in name for x in ('vba', 'activex', 'externallinks/', '_xmlsignatures', 'oleobject'))):
            raise ValueError('此模板含签名、宏、外部数据或不受支持的对象，未生成副本')
        if '/embeddings/' in name:
            if nested or not name.endswith('.xlsx'):
                raise ValueError('模板含不支持的嵌入对象')
            with zipfile.ZipFile(io.BytesIO(archive.read(m))) as book:
                _check_package(book, nested=True)
        if name.endswith('.rels'):
            for rel in document_fill._word_root(archive.read(m)):
                if (rel.get('TargetMode', '').lower() == 'external' and not
                        (rel.get('Type', '').endswith('/hyperlink')
                         and re.match(r'^(?:https?://|mailto:)', rel.get('Target', ''), re.I))):
                    raise ValueError('模板含外部引用，请移除外部数据或模板链接后重试')


class Template:
    """One per request. Plans use opaque IDs; model output never selects a path or XML node."""

    def __init__(self, raw, fmt):
        if fmt not in EDITABLE or not 0 < len(raw) <= assistant_attachments.MAX_FILE:
            raise ValueError('此模板格式或大小不支持原位填写')
        self.raw, self.fmt = raw, fmt
        self.fields, self.parts, self.targets = {}, {}, {}
        self._slot = 0
        if fmt == 'pdf':
            targets, _ = document_fill.inspect(raw, '.pdf')
            for key, item in targets.items():
                self._field('PDF', item['label'], '', item, True)
        else:
            with zipfile.ZipFile(io.BytesIO(raw)) as archive:
                _check_package(archive)
                if fmt == 'xlsx':
                    document_sheet_forms.discover(self)
                else:
                    paths = assistant_attachments.slide_paths(archive) if fmt == 'pptx' else ['word/document.xml']
                    for number, path in enumerate(paths, 1):
                        root = document_fill._word_root(archive.read(path))
                        self.parts[path] = root
                        self._paragraphs(root, number, path)
        if not self.fields:
            raise ValueError('模板没有可编辑的文字或表单字段，请选择含文本框或占位符的模板')

    def _field(self, page, label, text, target, blank=False, *, caption=''):
        if (self.fmt == 'pdf' or blank) and document_sheet_forms.PROTECTED.search(label):
            return
        if self._slot >= 4000:
            raise ValueError('模板字段过多，请拆分文件')
        # Saved revisions address fields by ID. Never reassign a newly
        # protected slot to the next editable placeholder in the document.
        self._slot += 1
        if caption and (document_sheet_forms.PROTECTED.search(caption)
                        or document_sheet_forms.PROTECTED.search(document_sheet_forms.plain(caption))):
            return
        key = f'F{self._slot}'
        self.fields[key] = dict(page=page, label=label[:100], text=text[:1200], blank=blank)
        self.targets[key] = target

    def _paragraphs(self, root, page, path):
        ns = A if self.fmt == 'pptx' else W
        for par in root.iter(ns+'p'):
            if ns == A:
                shape = next(par.iterancestors(P+'sp'), None)
                if shape is None and next(par.iterancestors(A+'tc'), None) is None:
                    continue
                descriptor = shape.find('./'+P+'nvSpPr/'+P+'cNvPr') if shape is not None else None
                label = descriptor.get('name', '') if descriptor is not None else '表格'
            else:
                if par.find('.//'+W+'fldChar') is not None or par.find('.//'+W+'instrText') is not None:
                    continue
                label = '表格' if next(par.iterancestors(W+'tc'), None) is not None else '段落'
            nodes = par.findall('./'+ns+'r/'+ns+'t')
            text = ''.join(t.text or '' for t in nodes)
            if not text.strip() and label != '表格' and not (ns == A and shape is not None and (
                    shape.find('.//'+P+'ph') is not None or shape.find('.//'+P+'cNvSpPr[@txBox="1"]') is not None)):
                continue
            tokens = list(TOKEN.finditer(text))
            if tokens:
                start = 0
                for match in tokens:
                    # A generic {{姓名}} or ____ can sit after a signature
                    # caption. Check only its own caption, even across runs.
                    caption = re.split(r'[。；;|\n]', text[start:match.start()])[-1]
                    start = match.end()
                    self._field(page, label + ' ' + match.group(), text, (path, par, nodes, match.span()), True,
                                caption=caption)
            elif len(text) <= 1200 and not document_sheet_forms.PROTECTED.search(text):
                self._field(page, label, text, (path, par, nodes, (0, len(text))), not text.strip())

    def batches(self):
        group, length = {}, 0
        for key, item in self.fields.items():
            size = len(item['text']) + len(item['label']) + 80
            if group and (len(group) >= 48 or length + size > 8500):
                yield group
                group, length = {}, 0
            group[key] = item
            length += size
        if group:
            yield group

    def apply(self, changes, *, allow_empty=False):
        if not changes and allow_empty and self.fmt == 'xlsx':
            return document_sheet_forms.render(self, {})
        if not changes or not changes.keys() <= self.fields.keys():
            raise ValueError('未找到有依据的可填写位置，请说明要修改的页码或字段')
        values = {k: _text(v, 1200) for k, v in changes.items()}
        if not all(values.values()):
            raise ValueError('字段值为空，已保留原文件')
        if self.fmt == 'xlsx':
            return document_sheet_forms.render(self, values)
        if self.fmt == 'pdf':
            from .assistant_document_reply import _filled
            fields = [dict(self.targets[k], value=v) for k, v in values.items()]
            return _filled(self.raw, '.'+self.fmt, fields)
        changed, expected = set(), {}
        # Apply placeholders right-to-left so original character offsets stay valid.
        for k in reversed(self.targets):
            if k not in values:
                continue
            path, par, nodes, (start, end) = self.targets[k]
            ns = A if self.fmt == 'pptx' else W
            if not nodes:
                run = ET.Element(ns+'r')
                par.insert(len(par) - int(par.find(ns+'endParaRPr') is not None), run)
                nodes = [ET.SubElement(run, ns+'t')]
            old = ''.join(n.text or '' for n in nodes)
            expected[par] = old[:start] + values[k] + old[end:]
            offset, inserted = 0, False
            for node in nodes:
                s = node.text or ''
                if (offset + len(s) > start and offset < end) or start == end == offset == 0 and not inserted:
                    node.text = s[:max(0, start-offset)] + ('' if inserted else values[k]) + s[max(0, end-offset):]
                    if ns == W:
                        node.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
                    inserted = True
                offset += len(s)
            changed.add(path)
        out = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(self.raw)) as src, zipfile.ZipFile(out, 'w') as dst:
            for member in src.infolist():
                name = member.filename
                if name not in changed:
                    dst.writestr(member, src.read(member))
                    continue
                root = self.parts[name]
                data = ET.tostring(root, encoding='utf-8', xml_declaration=True, standalone=True)
                restored = document_fill._word_root(data)
                for original, saved in zip(root.iter(ns+'p'), restored.iter(ns+'p'), strict=True):
                    if original in expected and ''.join(n.text or '' for n in saved.findall('./'+ns+'r/'+ns+'t')) != expected[original]:
                        raise ValueError('模板文字回读校验失败，未生成副本')
                dst.writestr(member, data)
        return out.getvalue()
