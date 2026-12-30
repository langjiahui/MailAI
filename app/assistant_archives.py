"""Read a single archive layer in an isolated worker. No extraction to disk."""
import gzip
import io
import re
import stat
import tarfile
import zipfile

from . import assistant_attachments as files
from .preview_worker import preview_isolated

MAX_ENTRIES = 128
MAX_MEMBERS = 48
MAX_EXPANDED = 40 * 1024 * 1024
MAX_IMAGE_BYTES = 8 * 1024 * 1024
BAD_ARCHIVE = '压缩包损坏或格式与扩展名不符。'
LOCKED = '文件已加密，请提供未加密的副本。'
LIMIT = '压缩包超过安全读取上限，请拆分后重试。'
UNSAFE = '已跳过不安全的路径、链接或特殊文件。'
UNSUPPORTED = '压缩包内的文件格式暂不支持。'
NESTED = '暂不展开嵌套压缩包。'
MISSING_READER = '系统缺少 RAR 或 7Z 读取组件，请改用 ZIP。'
INVALID_MEMBER = '文件损坏或压缩方式不受支持。'
NO_CONTENT = '压缩包里没有可读取的文件。'
PARTIAL = '只提取了部分文字，请核对原文件。'


def _chunks(stream):
    while block := stream.read(65536):
        yield block


def _entries(raw, ext):
    if ext == 'zip':
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            for info in z.infolist():
                name = info.orig_filename
                if not info.flag_bits & 0x800 and not name.isascii():
                    # Older Windows zip tools often write GBK without the UTF-8 flag.
                    try:
                        name = name.encode('cp437').decode('gb18030')
                    except UnicodeError:
                        pass
                mode = stat.S_IFMT(info.external_attr >> 16)
                error = (UNSAFE if mode not in (0, stat.S_IFREG, stat.S_IFDIR) else
                         LOCKED if info.flag_bits & 1 else '')
                def blocks(entry=info):
                    with z.open(entry) as stream:
                        yield from _chunks(stream)
                yield name, info.file_size, info.is_dir(), error, blocks
        return
    if ext in ('tar', 'tgz', 'tar.gz'):
        if ext != 'tar':
            with gzip.GzipFile(fileobj=io.BytesIO(raw)) as stream:
                raw = stream.read(MAX_EXPANDED + 1)
            if len(raw) > MAX_EXPANDED:
                raise ValueError(LIMIT)
        with tarfile.open(fileobj=io.BytesIO(raw), mode='r:') as tar:
            for info in tar:
                def blocks(entry=info):
                    with tar.extractfile(entry) as stream:
                        yield from _chunks(stream)
                yield info.name, info.size, info.isdir(), '' if info.isfile() else UNSAFE, blocks
        return
    if not raw.startswith(b'Rar!\x1a\x07' if ext == 'rar' else b'7z\xbc\xaf\x27\x1c'):
        raise ValueError(BAD_ARCHIVE)
    try:
        import libarchive
    except (ImportError, OSError, TypeError, AttributeError) as exc:
        raise ValueError(MISSING_READER) from exc
    # libarchive-c's "rar" registration covers RAR4 only. RAR5 is registered
    # by the full format reader. Never enable external decompression filters.
    fmt = '7zip' if ext == '7z' else 'all' if raw.startswith(b'Rar!\x1a\x07\x01') else 'rar'
    with libarchive.memory_reader(raw, format_name=fmt, filter_name='none') as archive:
        for entry in archive:
            name = entry.pathname or ''
            if isinstance(name, bytes):
                name = name.decode('gb18030', errors='replace')
            regular = entry.isreg and not entry.islnk and not entry.issym
            yield name, entry.size or 0, entry.isdir, '' if regular else UNSAFE, entry.get_blocks


def _reason(exc, default):
    if isinstance(exc, ValueError) and str(exc) in (LIMIT, BAD_ARCHIVE, MISSING_READER):
        return str(exc)
    if re.search('password|passphrase|encrypt', str(exc), re.I):
        return LOCKED
    return default


def _read(raw, ext, read_images):
    from . import assistant_documents
    pieces, issues, images, seen = [], [], [], set()
    expanded = chars = image_bytes = count = pages = 0
    name = ''
    try:
        for ordinal, (path, size, directory, error, blocks) in enumerate(_entries(raw, ext), 1):
            if ordinal > MAX_ENTRIES:
                name = ''
                raise ValueError(LIMIT)
            if directory:
                continue
            path = path.replace('\\', '/').removeprefix('./')
            name = re.sub(r'[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]', '', path)[:240] or f'#{ordinal}'
            if path.startswith('__MACOSX/') or path.rsplit('/', 1)[-1] == '.DS_Store':
                continue
            if path != name or ':' in path or any(p in ('', '.', '..') for p in path.split('/')):
                error = UNSAFE
            if path in seen:
                error = '压缩包内有重名文件，已跳过重复项。'
            seen.add(path)
            kind = files.kind(name)
            if not error and kind in files.ARCHIVE_FORMATS:
                error = NESTED
            if not error and kind not in files.SUPPORTED:
                error = UNSUPPORTED
            if not error and (size < 0 or size > files.MAX_FILE):
                error = '附件超过 10 MB，请先拆分'
            if error:
                issues.append((name, error))
                continue
            if count >= MAX_MEMBERS or expanded + size > MAX_EXPANDED or chars >= files.MAX_LOCAL_LOOKUP_TEXT:
                raise ValueError(LIMIT)
            count += 1
            data = bytearray()
            try:
                for block in blocks():
                    expanded += len(block)
                    if expanded > MAX_EXPANDED or len(data) + len(block) > files.MAX_FILE:
                        raise ValueError(LIMIT)
                    data.extend(block)
                if size != len(data) or not data:
                    issues.append((name, INVALID_MEMBER if size else '文件为空。'))
                    continue
            except Exception as exc:
                reason = _reason(exc, INVALID_MEMBER)
                if reason == LIMIT:
                    raise
                issues.append((name, reason))
                continue
            try:
                if kind == 'pdf':
                    info = assistant_documents._inspect_pdf(bytes(data), 'text', max_pages=assistant_documents.MAX_PAGES - pages)
                    pages += info['page_count']
                    if len(info['empty_pages']) == info['page_count']:
                        issues.append((name, '压缩包内的 PDF 没有可提取文字，请单独提供原文件。'))
                        continue
                    if info['empty_pages']:
                        issues.append((name, '压缩包内的 PDF 部分页面没有可提取文字。'))
                    item = dict(lookup_text=info['text'], lookup_note='')
                else:
                    item = files.extract_content(dict(name=name, payload=bytes(data)), None, None, None,
                                                 include_lookup=True)
            except Exception as exc:
                # Only expose declared validation messages, not parser exceptions.
                safe = isinstance(exc, ValueError) and re.match(r'^[\u4e00-\u9fff]', str(exc))
                issues.append((name, str(exc) if safe else INVALID_MEMBER))
                continue
            if item.get('image'):
                if read_images:
                    image_bytes += len(item['image']['data_url'])
                    if image_bytes <= MAX_IMAGE_BYTES and len(images) < 24:
                        images.append(dict(name=name, _inline_url=item['image']['data_url']))
                    else:
                        issues.append((name, LIMIT))
                else:
                    issues.append((name, '图片将在提问时识别。'))
                continue
            text = item['lookup_text']
            section = f'\n【{name}】\n{text}'
            if len(section) + chars > files.MAX_LOCAL_LOOKUP_TEXT:
                section = section[:files.MAX_LOCAL_LOOKUP_TEXT - chars]
                issues.append((name, PARTIAL))
            elif len(text) >= files.MAX_LOCAL_LOOKUP_TEXT or '后续内容未读取' in item['lookup_note']:
                issues.append((name, PARTIAL))
            pieces.append(section)
            chars += len(section)
    except Exception as exc:
        issues.append((name, _reason(exc, BAD_ARCHIVE)))
    if not pieces and not images and not issues:
        issues.append(('', NO_CONTENT))
    return dict(kind='archive', text=''.join(pieces), count=len(pieces), images=images, issues=issues)


def _worker(output, attachment, read_images):
    try:
        output.send(_read(attachment['payload'], files.kind(attachment['name']), read_images))
    finally:
        output.close()


def _update_note(item):
    from .ui_copy import ui_format, ui_text
    errors = item['_archive_issues']
    item['truncated'] = bool(errors)
    item['unavailable'] = not (item['text'] or item.get('_archive_images'))
    item['note'] = ui_format('压缩包已读取 {0} 个文件。', item['_archive_count'])
    if errors:
        item['note'] += ' ' + ' '.join(f'{path} — {ui_text(reason)}' if path else ui_text(reason)
                                       for path, reason in errors)[:2000]
    if item['unavailable']:
        item['reading'] = 'unavailable'


def extract(name, raw, email_id, index, fingerprint, include_lookup):
    result = preview_isolated(dict(name=name, payload=raw), include_lookup, worker=_worker)
    if result.get('kind') != 'archive':
        raise ValueError(result.get('message') or BAD_ARCHIVE)
    item = dict(email_id=email_id, index=index, digest=fingerprint, name=name, size=len(raw), image=None,
                text=result['text'][:files.MAX_TEXT], _archive_count=result['count'],
                _archive_issues=result['issues'], _archive_images=result['images'])
    _update_note(item)
    if include_lookup:
        item.update(lookup_text=result['text'], lookup_note=item['note'])
    else:
        item['truncated'] |= len(result['text']) > files.MAX_TEXT
        for key in ('_archive_count', '_archive_issues', '_archive_images'):
            item.pop(key)
    return item


def read_images(materials, uploads, connection):
    """Share the turn's image limit and the configured vision service with normal mail."""
    from . import assistant_body, assistant_documents, assistant_vision
    remaining = assistant_vision.MAX_IMAGES - len(uploads) - sum(
        bool(m.get('image') or m.get('_inline_url')) for m in materials)
    for item in materials:
        pictures = item.pop('_archive_images', [])
        if not pictures or item.get('excluded'):
            continue
        batch = pictures[:max(0, remaining)]
        remaining -= len(batch)
        for picture in pictures[len(batch):]:
            item['_archive_issues'].append((picture['name'], '本轮已达到图片读取上限，请取消勾选无关图片后重试。'))
        yield from assistant_body.read_images(batch, connection)
        for picture in batch:
            name = picture['name']
            if picture.get('unavailable'):
                item['_archive_issues'].append((name, picture['note']))
                continue
            section = f"\n【{name}】\n{picture['text']}"
            if len(item['text']) + len(section) > files.MAX_LOCAL_LOOKUP_TEXT:
                item['_archive_issues'].append((name, LIMIT))
                continue
            item['text'] += section
            item['_archive_count'] += 1
            item['_archive_issues'].extend((name, issue) for issue in picture.get('_issues', []))
        text, step = item['text'], assistant_documents.TEXT_CHUNK
        item.update(lookup_text=text, chunks=[text[i:i+step] for i in range(0, len(text), step)])
        _update_note(item)
