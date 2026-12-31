"""Whole-message context: body and attachments share one account-local scope.

Cataloging is local and never invokes a model. Reading happens only on an ask;
failures remain explicit evidence gaps instead of silently dropping a file.
"""
import json
import re

from . import assistant_body, assistant_vision, assistant_attachments as files, assistant_documents as documents, config, db

MAX_FILES = 12
MAX_TOTAL_PAGES = 100
MAX_SELECTIONS = 100  # Same selection window as assistant-mail-context.js.


def _last_exclusions(conversation_id):
    """Read one bounded snapshot, including selections hidden by a scope change."""
    with db.conn(notify=False) as c:
        row = c.execute("""SELECT CASE WHEN json_valid(harness_meta)
                               THEN json_extract(harness_meta, '$.mail_excluded') END FROM assistant_messages
                           WHERE conversation_id=? AND role='assistant' ORDER BY id DESC LIMIT 1""",
                        (conversation_id,)).fetchone()
    try:
        saved = json.loads(row[0]) if row and row[0] else None
        if isinstance(saved, dict):
            return {int(key): set(values) for key, values in saved.items()
                    if key.isdecimal() and isinstance(values, list)
                    and all(type(i) is int and i >= 0 for i in values)}
    except (ValueError, TypeError):
        pass
    return {}


def exclusions(payload):
    """Capture attachment choices before a request can turn into a mailbox search."""
    blocked = {}
    if payload.conversation_id:
        blocked = _last_exclusions(payload.conversation_id)
        saved = db.get_assistant_mail_context(payload.conversation_id)
        if saved:
            blocked.pop(saved['email_id'], None)
            blocked[saved['email_id']] = set(saved['excluded'])
    chosen = payload.mail_context
    if chosen and (payload.email_ids is None or chosen.email_id in payload.email_ids):
        # An explicit empty selection of exclusions means all items are enabled again.
        blocked.pop(chosen.email_id, None)
        blocked[chosen.email_id] = {i for i in chosen.excluded if i >= 0}
    for ref in payload.attachments:
        # A freshly picked file takes precedence over an implicit, older exclusion.
        if ref.email_id in blocked and (not chosen or ref.email_id != chosen.email_id):
            blocked[ref.email_id].discard(ref.index)
    return {eid: sorted(items) for eid, items in blocked.items() if items}


def in_scope(excluded, email_ids):
    """Unrelated files must not restrict a different, explicitly bounded selection."""
    if email_ids is None or not excluded:
        return excluded
    return {eid: excluded[eid] for eid in email_ids if eid in excluded}


def body_only(payload):
    from .agent.evidence import files_allowed
    return not payload.attachments and not files_allowed(payload.question, payload.include_mail_attachments)


def selection_meta(payload, meta, excluded):
    """Remember only file indices, so history can be matched to the same selection."""
    if body_only(payload):
        meta = {**(meta or {}), 'mail_body_only': True}
    if not excluded:
        return meta
    recent = list(excluded.items())[-MAX_SELECTIONS:]
    return {**(meta or {}), 'mail_excluded': {str(eid): items for eid, items in recent}}


def describe(email_id, excluded=None, pinned=False):
    catalog = files.catalog(email_id)
    excluded = {i for i in (excluded or []) if type(i) is int and i >= 0}
    row = db.get_email(email_id)
    limit = max(1800, min(config.LLM_MAX_BODY_CHARS, 20000))
    body_partial = len(row.get('body_text') or '') > limit
    return {'email_id':email_id, 'subject':catalog['subject'],
            'excluded':sorted(excluded), 'pinned':bool(pinned), 'body_partial':body_partial, 'body_limit':limit, 'items':[{**item, 'included':item['index'] not in excluded,
                'status':'pending' if item['supported'] else 'unavailable',
                'detail':item['reason']} for item in [*catalog['items'], *assistant_body.catalog(row)]]}


def resolve(payload, *, excluded=None):
    """Explicit file tasks and mailbox searches retain their existing behavior."""
    if not payload.include_mail_attachments or payload.attachments or payload.search_mode or payload.alert_context or len(payload.email_ids or []) != 1:
        return None
    email_id = payload.email_ids[0]
    chosen = payload.mail_context
    if excluded is None:
        excluded = exclusions(payload)
    if chosen and chosen.email_id != email_id:
        chosen = None
    pinned = chosen.pinned if chosen else False
    if not chosen and payload.conversation_id:
        previous = db.get_assistant_mail_context(payload.conversation_id)
        if previous and previous['email_id']==email_id:
            pinned = previous.get('pinned',False)
    return describe(email_id, excluded.get(email_id, []), pinned)


def _gap(context, item, message):
    return {'email_id':context['email_id'], 'index':item['index'], 'name':item['name'],
            'text':'', 'note':message, 'reading':'unavailable', 'unavailable':True,
            'truncated':True, 'image':None, '_auto_mail':True, 'excluded':not item['included']}


def prepare(context, images=None, *, body_only=False, question="", prior_images=0):
    connection = documents.connection_snapshot()
    result, size, pages, count, characters = [], 0, 0, 0, 0
    image_count = len(images or []) + prior_images
    body = None
    skip_images = re.search(r'(?:只|仅)(?:看|读|读取|用|根据|分析)?(?:正文|邮件)?(?:纯)?文[字本]|(?:不要|不用|别|不|跳过|忽略)(?:看|读|读取|用|分析|识别|参考)?(?:正文)?(?:图片|插图|附图)|text only|without images', question, re.I)
    for item in context['items']:
        kind = item.get('body_kind')
        if kind:
            value = dict(email_id=context['email_id'], index=item['index'], name=item['name'],
                         body_kind=kind, _auto_mail=True, text='', image=None, truncated=False)
            if not item['included'] or (kind == assistant_body.IMAGE and skip_images):
                value.update(excluded=True, unavailable=True, note='本次已排除此项。')
            else:
                try:
                    if body is None:
                        body = assistant_body.scan(db.get_email(context['email_id']) or {})
                    if kind == assistant_body.IMAGE and image_count >= assistant_vision.MAX_IMAGES:
                        raise ValueError('本轮已达到图片读取上限，请取消勾选无关图片后重试。')
                    value.update(assistant_body.prepare(item,body.get(item['index']),connection))
                    image_count += int(kind == assistant_body.IMAGE)
                except ValueError as exc:
                    value.update(unavailable=True, truncated=True, note=str(exc))
            result.append(value)
            continue
        if body_only:
            continue
        if not item['included']:
            item.update(status='excluded', detail='用户已排除此附件，本轮未读取。')
            result.append(_gap(context, item, item['detail']))
            continue
        try:
            if not item['supported']:
                raise ValueError(item['reason'])
            visual = files.kind(item['name']) in ('png','jpg','jpeg','webp')
            if count >= MAX_FILES and not visual:
                raise ValueError('本轮附件读取数量已达上限，余下文件未读取；可排除其他文件后继续核对。')
            ref = documents.reference(context['email_id'], item['index'])
            if size + ref['size'] > files.MAX_TOTAL:
                raise ValueError('本轮附件超过合计 20 MB 的读取范围，此文件未读取。')
            if pages + (ref.get('page_count') or 0) > MAX_TOTAL_PAGES:
                raise ValueError('本轮 PDF 超过合计 100 页的读取范围，此文件未读取。')
            if visual and (not connection['vision'] or image_count >= assistant_vision.MAX_IMAGES):
                raise ValueError('当前模型无法读取此图片，或本轮图片已达上限；图片内容未读取。')
            value = documents.prepare([{key:ref[key] for key in ('email_id','index','digest')}], context=connection)[0]
            if characters + len(value.get('text') or '') > documents.MAX_SOURCE_TEXT:
                raise ValueError('本轮附件文字超过合计 30 万字符的读取范围，此文件未读取。')
            characters += len(value.get('text') or '')
            size += ref['size']; pages += ref.get('page_count') or 0; count += int(not visual)
            image_count += int(visual)
            value['_auto_mail'] = True
            item.update(status='prepared', detail=value['note'])
            result.append(value)
        except ValueError as exc:
            item.update(status='unavailable', detail=str(exc))
            result.append(_gap(context, item, str(exc)))
    # No original bytes, extracted text or credentials are part of the catalog.
    for value in result:
        value['_connection'] = connection
    return result


def coverage(materials):
    return [{'index':item['index'], 'name':item['name'],
             'status':'excluded' if item.get('excluded') else 'unavailable' if item.get('unavailable') else 'partial' if item.get('truncated') else 'read',
             'detail':item['note'], 'reason':item.get('reading_reason','')} for item in materials if item.get('_auto_mail')]


def reading_gaps(materials):
    """List unread sources without exposing payloads or provider exceptions."""
    from .ui_copy import ui_text
    lines = []
    for item in materials:
        if item.get('excluded'):
            continue
        issues = list(item.get('_archive_issues', ()))
        if (item.get('unavailable') and (not issues or item.get('_archive_count'))) or item.get('reading') == 'partial' or item.get('_incomplete'):
            issues.append(('', item.get('reading_reason') or item['note']))
        for member, reason in issues:
            name = item['name'] + (' / ' + member if member else '')
            name = re.sub(r'[\x00-\x1f\x7f\x60\u202a-\u202e\u2066-\u2069]', '', name)
            lines.append(f'- `{name}` — {ui_text(reason)}')
    if not lines:
        return ''
    return ui_text('未能完整读取的材料') + '\n' + '\n'.join(lines)


def read(question, materials, connection):
    """A failed automatic file must not discard successfully read materials."""
    has_body = any(m.get('body_kind') and not m.get('_body_read') for m in materials)
    if has_body:
        yield assistant_body.status(materials)
        yield from assistant_body.read_images(materials, connection)
    for number, item in enumerate(materials, 1):
        if item.get('unavailable'):
            continue
        try:
            if item.get('body_kind'):
                if not item.get('_body_read'):
                    assistant_body.read(item)
                continue
            yield from documents.read_for_question(question, [item], connection, start=number)
        except Exception as exc:
            if item.get('body_kind'):
                detail = '表格行列不一致或内容无法完整解析，请核对原件。'
                item.update(unavailable=True, truncated=True, text='', note=detail)
                continue
            # Do not expose provider transport details or claim the file was read.
            explained = isinstance(exc, documents.DocumentReadingError)
            item.update(text='', note=str(exc) if explained or isinstance(exc, documents.IncompleteSegment)
                        else '此附件读取未完成，本轮不能据此下结论；请重试或单独核对原件。',
                        reading_reason=exc.reason if explained else '',
                        unavailable=True, truncated=True, reading='unavailable', image=None)
            for key in ('_pdf','_spreadsheet_item','_rich_doc_item','chunks','lookup_text','file_part'):
                item.pop(key, None)
