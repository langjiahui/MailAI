"""Mailbox-local search over visible turns and deliberately retained copies."""
from datetime import datetime
import difflib
import heapq
import itertools
import json
import re

from . import db
from .llm.output import has_tool_markup, visible_text


def _text(row):
    body = row['content']
    if row['role'] == 'assistant' and has_tool_markup(body):
        return visible_text(body).strip()
    return body


def _artifacts(raw):
    try:
        meta = json.loads(raw or '{}')
    except ValueError:
        return []
    arts = meta.get('artifacts') if isinstance(meta, dict) else None
    return [a for a in arts if isinstance(a, dict)] if isinstance(arts, list) else []


def _files(arts, receipts=None):
    for art in arts:
        if art.get('kind') == 'script_approval' and receipts:
            yield from receipts.get(art.get('id'), ())
        if art.get('kind') == 'skill_files':
            for f in art.get('files') or []:
                if isinstance(f, dict) and f.get('filename') and f.get('id'):
                    yield f


def _report_text(arts):
    for art in arts:
        if art.get('kind') == 'skill_report':
            yield str(art.get('title') or '')
            for cells in [art.get('headers'), *(art.get('rows') or [])]:
                if isinstance(cells, list):
                    yield ' · '.join(map(str, cells))


def _snippet(text, key):
    pos = text.lower().find(key)
    if pos < 0:
        return None
    start = max(0, pos - 44)
    end = pos + len(key) + 80
    return ('…' if start else '') + text[start:end].strip() + ('…' if end < len(text) else '')


def _turns(c, key, scope):
    # Prefilter in SQLite. Never expose tool inputs, raw metadata or hidden reasoning.
    # A title match contributes just one turn, even in a long conversation.
    filters = []
    if scope != 'files':
        filters.append("""instr(xy_lower(m.content),:key) OR
            (instr(m.content,'**') AND instr(xy_lower(replace(m.content,'**','')),:key)) OR
            (m.sources<>'[]' AND instr(xy_lower(m.sources),:key)) OR
            (instr(xy_lower(t.title),:key) AND m.id=(
              SELECT max(id) FROM assistant_messages WHERE conversation_id=t.id))""")
    if scope != 'chat':
        # Approved script filenames live on the receipt, not in the original message.
        # Both tables are bounded. Read metadata only, never file blobs or script inputs.
        available = {r['id']: dict(r) for r in c.execute("SELECT id,filename FROM skill_script_outputs")}
        receipts = {}
        for record in c.execute("SELECT id,evidence FROM skill_script_approvals WHERE state IN ('done','failed')"):
            try:
                keys = json.loads(record['evidence']).get('outputs', [])
                receipts[record['id']] = [available[k] for k in keys if k in available]
            except (TypeError, ValueError, AttributeError):
                continue
        filters.append("(instr(m.harness_meta,'skill_files') AND instr(xy_lower(m.harness_meta),:key))")
        if receipts:
            filters.append("instr(m.harness_meta,'script_approval')")
    if scope != 'files':
        filters.append("(instr(m.harness_meta,'skill_report') AND instr(xy_lower(m.harness_meta),:key))")
    sql = """SELECT m.id,m.created_at,m.role,m.conversation_id,m.harness_meta,m.content,m.sources,t.title FROM assistant_messages m JOIN assistant_conversations t
             ON t.id=m.conversation_id WHERE m.role IN ('assistant','user') AND (""" + \
        ' OR '.join(filters) + ') ORDER BY m.created_at DESC,m.id DESC'
    for row in c.execute(sql, {'key': key}):
        base = dict(cid=row['conversation_id'], mid=row['id'], title=row['title'],
                    date=row['created_at'] or '', role=row['role'])
        arts = _artifacts(row['harness_meta'])
        if scope != 'files':
            body = _text(row)
            snippet = _snippet(body.replace('**',''), key)
            if snippet is None and row['sources']:
                try:
                    sources = json.loads(row['sources'])
                    if isinstance(sources, list):
                        snippet = _snippet('\n'.join(str(s.get('subject') or '') for s in sources
                                                    if isinstance(s, dict)), key)
                except ValueError:
                    pass
            if snippet is None and arts:
                snippet = _snippet('\n'.join(_report_text(arts)), key)
            if snippet is None and key in row['title'].lower():
                snippet = body[:120]
            if snippet is not None:
                yield dict(base, kind='chat', snippet=snippet)
        if scope != 'chat':
            for file in _files(arts, receipts):
                if key in file['filename'].lower():
                    yield dict(base, kind='files', filename=file['filename'], file_id=file['id'],
                               expired=file['id'] not in available)


def _copies(c, key, scope, project):
    for row in c.execute("""SELECT s.id,s.kind,s.project,s.message_id IS NOT NULL AS has_source,s.title,s.content,s.filename,s.created_at,
                    m.conversation_id AS cid,m.id AS mid
                    FROM assistant_saved_items s LEFT JOIN assistant_messages m ON m.id=s.message_id
                    WHERE (:scope='all' OR s.kind=:scope OR (:scope='files' AND s.filename IS NOT NULL))
                    AND (:project='' OR s.project=:project)
                    AND (instr(xy_lower(s.title),:key) OR instr(xy_lower(s.content),:key) OR instr(xy_lower(s.project),:key))
                    ORDER BY s.created_at DESC,s.id DESC""", {'scope': scope, 'key': key, 'project': project}):
        yield dict(id=row['id'], project=row['project'], kind=row['kind'], title=row['title'], date=row['created_at'],
                   filename=row['filename'], cid=row['cid'], mid=row['mid'],
                   snippet=_snippet(row['content'], key) or row['content'][:120])


def _tasks(c, key):
    if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_tasks'").fetchone():
        return
    names = dict(collection='材料收集与催交', quotes='供应商报价对比', project='项目进展跟踪',
                 weekly='工作周报', unread='未读邮件统计', cleanup='未读通知整理')
    for row in c.execute('SELECT id,spec,updated_at FROM agent_tasks ORDER BY updated_at DESC,id DESC'):
        spec = json.loads(row['spec'])
        name = spec.get('recipe_title') or names.get(spec.get('skill')) or spec.get('skill')
        title = ' · '.join(filter(None, [name, spec.get('keyword')]))
        if key in title.lower() or key in str(spec.get('skill', '')).lower():
            yield dict(id=row['id'], kind='tasks', title=title, snippet='', date=row['updated_at'])


def search(q='', scope='all', offset=0, limit=30, project=''):
    key = q.strip().lower()
    with db.conn() as c:
        c.create_function('xy_lower', 1, lambda text: (text or '').lower(), deterministic=True)
        projects = [r[0] for r in c.execute(
            "SELECT DISTINCT project FROM assistant_saved_items WHERE kind='library' AND project<>'' ORDER BY project"
        )] if scope == 'library' else []
        streams = []
        if scope in ('all', 'chat', 'files'):
            streams.append(_turns(c, key, scope))
        if scope in ('all', 'favorite', 'library', 'files'):
            streams.append(_copies(c, key, scope, project))
        if scope in ('all', 'tasks'):
            streams.append(_tasks(c, key))
        hits = heapq.merge(*streams, key=lambda item: item['date'], reverse=True)
        page = list(itertools.islice(hits, offset, offset + limit + 1))
    return dict(items=page[:limit], more=len(page) > limit, projects=projects)


def _store(kind, title, body, mid=None, file_id='', filename=None, mime=None, data=None):
    now = datetime.now().isoformat(timespec='seconds')
    with db.conn() as c:
        cur = c.execute("""INSERT INTO assistant_saved_items
            (kind,title,content,message_id,file_id,filename,mime,data,created_at)
            VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(kind,message_id,file_id) DO NOTHING""",
                        (kind, title, body, mid, file_id, filename, mime, data, now))
        if cur.rowcount:
            return dict(id=cur.lastrowid, created=True)
        row = c.execute('SELECT id FROM assistant_saved_items WHERE kind=? AND message_id=? AND file_id=?',
                        (kind, mid, file_id)).fetchone()
        return dict(id=row['id'], created=False)


def _file_text(name, data):
    from .attachment_text import _extract_text, AttachmentReadError
    attachment = {'name': name, 'payload': data}
    if name.lower().endswith('.pdf'):
        from .assistant_documents import _inspect
        try:
            pdf = _inspect(attachment, 'text')
            return pdf['text'] if len(pdf['empty_pages']) < pdf['page_count'] else ''
        except ValueError:
            return ''
    try:
        return _extract_text(attachment, expanded=True)['text']
    except AttachmentReadError:
        return ''


def save_message(kind, mid, file_id=''):
    with db.conn() as c:
        saved = c.execute("SELECT id FROM assistant_saved_items WHERE kind=? AND message_id=? AND file_id=?",
                          (kind, mid, file_id)).fetchone()
        if saved:
            return dict(id=saved['id'], created=False)
        row = c.execute("""SELECT m.*,t.title FROM assistant_messages m
                        JOIN assistant_conversations t ON t.id=m.conversation_id
                        WHERE m.id=? AND m.role IN ('user','assistant')""", (mid,)).fetchone()
    if not row:
        raise ValueError('原消息已不存在')
    arts = _artifacts(row['harness_meta'])
    if file_id:
        from .agent.script_runner import load_output
        if any(a.get('kind') == 'script_approval' for a in arts):
            from .assistant_runs import restore_scripts
            restore_scripts([{'artifacts': arts}])
            arts.extend([dict(kind='skill_files', files=a.get('outputs', [])) for a in arts
                         if a.get('kind') == 'script_approval'])
        if not any(f['id'] == file_id for f in _files(arts)):
            raise ValueError('文件不属于这条消息')
        name, mime, data = load_output(file_id)
        return _store(kind, name, _file_text(name, data), mid, file_id, name, mime, data)
    body = _text(row).strip()
    report = '\n'.join(_report_text(arts)).strip()
    if report and report not in body:
        body = (body + '\n\n' + report).strip()
    if not body:
        raise ValueError('这条消息没有可保存的文字，请单独保存文件')
    return _store(kind, row['title'], body, mid)


def import_file(name, data):
    from .assistant_attachments import kind, OFFICE_FORMATS, TEXT_FORMATS
    if (not data or kind(name) not in OFFICE_FORMATS | TEXT_FORMATS | {'pdf', 'xls'}
            or re.search(r'[/\\:\x00-\x1f]', name)):
        raise ValueError('请选择非空的文档、表格、演示文稿、PDF 或文本文件')
    return _store('library', name, _file_text(name, data), filename=name,
                  mime='application/octet-stream', data=data)


def detail(item_id):
    with db.conn() as c:
        row = c.execute("""SELECT s.id,s.kind,s.project,s.message_id IS NOT NULL AS has_source,s.title,s.content,s.filename,s.created_at,
                          m.id AS mid,m.conversation_id AS cid FROM assistant_saved_items s
                          LEFT JOIN assistant_messages m ON m.id=s.message_id
                          WHERE s.id=?""", (item_id,)).fetchone()
        return dict(row) if row else None


def download(item_id):
    with db.conn() as c:
        row = c.execute('SELECT filename,mime,data FROM assistant_saved_items WHERE id=? AND data IS NOT NULL',
                        (item_id,)).fetchone()
    if not row:
        raise ValueError('文件不存在')
    return tuple(row)


def remove(item_id):
    with db.conn() as c:
        return bool(c.execute('DELETE FROM assistant_saved_items WHERE id=?', (item_id,)).rowcount)


def attach_saved(messages, cid):
    by_id = {m['id']: m for m in messages}
    with db.conn() as c:
        output_ids = {r[0] for r in c.execute('SELECT id FROM skill_script_outputs')}
        for message in messages:
            for file in _files(message.get('artifacts', [])):
                if file['id'] not in output_ids:
                    file['expired'] = True
        for row in c.execute("""SELECT s.id,s.kind,s.message_id,s.file_id FROM assistant_saved_items s
                JOIN assistant_messages m ON m.id=s.message_id WHERE m.conversation_id=?""", (cid,)):
            if message := by_id.get(row['message_id']):
                message.setdefault('saved', []).append(dict(row))


def set_project(item_id, name):
    with db.conn() as c:
        return bool(c.execute("UPDATE assistant_saved_items SET project=? WHERE id=? AND kind='library'",
                              (name.strip(), item_id)).rowcount)


def compare(left, right):
    before, after = detail(left), detail(right)
    if not before or not after or left == right or not before['content'] or not after['content']:
        raise ValueError('请选择两份可读取的不同资料')
    # Keep the exact inputs accessible. Limit diff complexity on machine-generated tables.
    a, b = [item['content'].splitlines() for item in (before, after)]
    if max(len(a), len(b)) > 5000 or max(len(before['content']), len(after['content'])) > 300000:
        raise ValueError('内容过长，请分段对比')
    lines = list(difflib.unified_diff(a, b, n=2, lineterm=''))
    return dict(before=before['title'], after=after['title'], lines=lines[2:],
                added=sum(line.startswith('+') for line in lines[2:]),
                removed=sum(line.startswith('-') for line in lines[2:]))


def materials(refs):
    """Resolve IDs in the active mailbox only; never inject a saved item as an instruction."""
    from . import assistant_documents, parser
    result = []
    for ref in refs:
        truncated = False
        if ref.source == 'message':
            with db.conn() as c:
                row = c.execute("""SELECT t.title,m.content,m.role,m.harness_meta FROM assistant_messages m
                                   JOIN assistant_conversations t ON t.id=m.conversation_id
                                   WHERE m.id=? AND m.role IN ('user','assistant')""", (ref.id,)).fetchone()
            if not row:
                raise ValueError('引用的历史消息已删除，请重新选择')
            body = _text(row)
            report = '\n'.join(_report_text(_artifacts(row['harness_meta'])))
            if report and report not in body:
                body += '\n' + report
            name = '对话 · ' + row['title']
            note = '用户选中的历史消息'
        else:
            item = detail(ref.id)
            if not item:
                raise ValueError('引用的资料已移除，请重新选择')
            name = item['filename'] or item['title']
            body = item['content']
            note = '用户选中的资料副本' + ('，项目为' + item['project'] if item['project'] else '')
            if item['filename']:
                note += '，仅包含可提取的文字，不含图片、版式或未读取的内容'
                truncated = len(body) >= assistant_documents.MAX_SOURCE_TEXT
                if truncated:
                    note += '，已达到文字提取上限，请核对原文件'
        if not body.strip():
            raise ValueError('引用的材料没有可读取文字，请选择其他资料')
        body = parser.redact(body)
        step = assistant_documents.TEXT_CHUNK
        chunks = [body[i:i+step] for i in range(0, len(body), step)]
        result.append(dict(name=name, note=note, text=chunks[0], chunks=chunks, truncated=truncated,
                           _library=ref.model_dump()))
    if sum(len(item['chunks']) for item in result) > 24:
        raise ValueError('所选资料过长，请减少引用数量后再试')
    return result
