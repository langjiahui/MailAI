"""小邮助手：问答、告警、简报与会话历史。"""
import json
import logging

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse, Response, StreamingResponse

from ...ui_copy import ui_text
from ... import document_tasks, assistant_library, assistant_actions, assistant_mail_context, assistant_plans, assistant_runs, assistant_continuity, config, db, mail_assistant, native_documents
from ...agent import approvals, instruction, reports, skill_chat
from ..helpers import prepare_assistant_images, prepare_assistant_materials
from ..schemas import AssistantRequest, DocumentReplyPlanRequest, DocumentReplyPrepareRequest, DocumentReplyValuesRequest

from .agent_tasks import router as task_router
from .agent_skills import router as skill_router
from .assistant_library import router as library_router

log = logging.getLogger(__name__)
router = APIRouter()
router.include_router(task_router)
router.include_router(skill_router)
router.include_router(library_router)


def _search_context(payload, context=None):
    if context and 'summary_scope' in context:
        return {**context.pop('summary_scope'), 'action':'summarize_results'}
    if not (payload.search_run_id or payload.search_action):
        return None
    if not payload.search_mode or not payload.search_run_id or not payload.conversation_id:
        raise HTTPException(400,'这次检索已不可用，请重新检索')
    from ... import assistant_search
    try:
        value = (payload.search_value or payload.question) if payload.search_action == 'refine_filters' else payload.search_value
        return assistant_search.prepare(payload.search_run_id,payload.conversation_id,payload.search_action,value)
    except ValueError as exc:
        raise HTTPException(400,str(exc)) from exc


@router.post('/api/assistant/document-reply/plan')
def api_document_reply_plan(payload: DocumentReplyPlanRequest):
    from ... import assistant_document_reply
    try:
        return assistant_document_reply.plan(payload.email_id, payload.index, payload.instruction, payload.row_choice)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception:
        log.exception('小邮识别待填表格失败')
        raise HTTPException(502, '表格识别失败，请稍后重试')


@router.post('/api/assistant/document-reply/prepare')
def api_document_reply_prepare(payload: DocumentReplyPrepareRequest):
    from ... import assistant_document_reply
    try:
        return assistant_document_reply.prepare(payload.email_id, payload.index, payload.digest,
                                                payload.fields, payload.instruction, payload.plan_token)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception:
        log.exception('小邮生成填写附件与回复失败')
        raise HTTPException(502, '生成文件失败，未发送邮件')


@router.post('/api/assistant/document-reply/values')
def api_document_reply_values(payload: DocumentReplyValuesRequest):
    from ... import assistant_document_reply
    try:
        return assistant_document_reply.suggest_values(payload.email_id, payload.index, payload.digest,
                                                       payload.fields, payload.plan_token, payload.text)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception:
        log.exception('小邮提取待填信息失败')
        raise HTTPException(502, '信息提取失败，请逐项填写')


@router.get("/api/assistant/alerts")
def api_assistant_alerts():
    return mail_assistant.alerts()


@router.get('/api/assistant/briefing')
def api_assistant_briefing(focus: str = 'execution'):
    from ... import secretary
    try:
        return secretary.briefing(focus)
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@router.post('/api/emails/{email_id}/briefing-dismiss')
def api_briefing_dismiss(email_id: int):
    if not db.get_email(email_id):
        raise HTTPException(404, '邮件不存在')
    with db.conn() as c:
        c.execute('INSERT OR IGNORE INTO briefing_dismissed VALUES(?)', (email_id,))
    return {'ok': True}


@router.delete('/api/emails/{email_id}/briefing-dismiss')
def api_briefing_restore(email_id: int):
    with db.conn() as c:
        c.execute('DELETE FROM briefing_dismissed WHERE email_id=?', (email_id,))
    return {'ok': True}


@router.post("/api/assistant/alerts/seen")
def api_assistant_alerts_seen(payload: dict | None = None):
    return {"ok": True, "seen_at": mail_assistant.mark_risk_alerts_seen((payload or {}).get('ids', []))}


def _skip_mail_reading(payload):
    return bool(not mail_assistant.files_allowed(payload.question, payload.include_mail_attachments) or
                mail_assistant._direct_answer(payload.question) or
                (not payload.images and assistant_actions.is_mail_command(payload.question)))


def _quote_args(payload):
    """Only a single explicitly pinned message can carry a one-turn excerpt."""
    quote = getattr(payload, 'mail_quote', None)
    if not quote:
        return {}
    from ... import assistant_context
    context = payload.mail_context
    if (not context or not context.pinned or context.email_id != quote.email_id
            or payload.email_ids != [quote.email_id] or payload.open_email_id not in (None, quote.email_id)
            or payload.search_mode or payload.search_action or payload.search_run_id or payload.alert_context
            or payload.task_ref or payload.report_message_id or payload.attachments or not payload.include_mail_attachments
            or assistant_context.conflicts_with_quote(payload.question)):
        raise assistant_runs.quote_scope_error()
    return {'mail_quote': quote}


def _references(payload):
    if not payload.library_refs:
        return []
    if (payload.skill_ref or payload.task_ref or payload.search_mode or payload.search_action
            or payload.alert_context or payload.mail_quote or payload.report_message_id):
        raise HTTPException(400, '请在普通对话中引用资料')
    try:
        return assistant_library.materials(payload.library_refs)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


def _capture_exclusions(payload):
    chosen = payload.mail_context
    if chosen and any(ref.email_id == chosen.email_id and ref.index in chosen.excluded
                      for ref in payload.attachments):
        raise HTTPException(400, '同一附件同时被选中和排除，请重新选择。')
    return assistant_mail_context.exclusions(payload)


def _resolve(payload, document, excluded):
    from ... import assistant_context
    if document:
        return native_documents.resolve(payload, document)
    if payload.library_refs:
        return (payload.model_copy(update={'history': []}) if excluded else payload), None
    return assistant_context.resolve(payload)


def _materials(payload, images, defer=False, *, document=None, excluded):
    # Natural language routing may have changed the scope after validation.
    quote = getattr(payload, 'mail_quote', None)
    if quote and (payload.search_mode or payload.email_ids != [quote.email_id]):
        raise assistant_runs.quote_scope_error()
    try:
        # A document follow-up may have restored references after the user chose the scope.
        if any(ref.index in excluded.get(ref.email_id, ()) for ref in payload.attachments):
            raise ValueError('历史附件已被排除，请重新选择。')
        context = assistant_mail_context.resolve(payload, excluded=excluded)
    except ValueError as exc:
        if quote:
            raise assistant_runs.quote_scope_error() from exc
        raise HTTPException(400, str(exc)) from exc
    if quote and (not context or not context['pinned'] or context['email_id'] != quote.email_id):
        raise assistant_runs.quote_scope_error()
    try:
        skip_reading = _skip_mail_reading(payload)
        if context:
            return ([] if defer or skip_reading else assistant_mail_context.prepare(context, images, question=payload.question), context)
        return prepare_assistant_materials(payload, images, allow_partial=bool(document)), None
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


def _ask_options(payload, images, materials, search_context, quote_args, excluded):
    """Ordinary and streamed replies must use the same one-turn file scope."""
    options = dict(quote_args, open_email_id=payload.open_email_id,
                   include_mail_attachments=payload.include_mail_attachments)
    if not payload.search_mode:
        excluded = assistant_mail_context.in_scope(excluded, payload.email_ids)
    if excluded:
        options['excluded'] = excluded
    if images:
        options['images'] = images
    if materials:
        options['materials'] = materials
    if payload.search_mode:
        options['search_mode'] = True
    if search_context:
        options['search_context'] = search_context
    return options


def _report_link(context):
    # Only resolve() can establish a link after verifying the saved scope. A single
    # source can also have an automatically prepared mail/attachment context.
    report_id = context.pop("report_id", None) if context else None
    return {"report_id": report_id} if report_id else None


@router.post("/api/assistant/ask")
def api_assistant_ask(payload: AssistantRequest):
    from ... import assistant_vision, assistant_attachments, assistant_context
    quote_args = _quote_args(payload)
    excluded = _capture_exclusions(payload)
    references = _references(payload)
    if payload.task_ref:
        raise HTTPException(400, "请从持续任务打开分析")
    reply = None if references else skill_chat.respond(payload)
    if reply is not None:
        return reply
    if payload.skill_only:
        raise HTTPException(412, '请先配置并验证模型')
    document = native_documents.route(payload)
    payload, context = _resolve(payload, document, excluded)
    images = prepare_assistant_images(payload)
    materials, mail_context = _materials(payload, images, defer=bool(document and document.check_date),
                                         document=document, excluded=excluded)
    materials = [*materials, *references]
    search_context = _search_context(payload, context)
    try:
        conversation_id = payload.conversation_id
        if not conversation_id or not db.assistant_conversation_exists(conversation_id):
            conversation_id = db.create_assistant_conversation(payload.question.strip()[:36] or "新对话")
        db.set_assistant_attachment_refs(conversation_id, [r.model_dump() for r in payload.attachments])
        db.set_assistant_mail_context(conversation_id, mail_context)
        assistant_context.remember_open_email(conversation_id, payload.open_email_id)
        report_meta = _report_link(context)
        db.add_assistant_message(conversation_id, "user", assistant_attachments.history_text(assistant_vision.history_text(payload.question, images),materials), images=images, harness_meta=report_meta)
        db.set_assistant_alert_context(conversation_id, payload.email_ids if payload.alert_context else [])
        if document:
            result = native_documents.response(document, payload, materials, images)
            if document.pending:
                report_meta = {**(report_meta or {}), 'document_date_review': document.pending}
            if result['artifacts']:
                report_meta = {**(report_meta or {}), 'artifacts': result['artifacts']}
                report_meta['document_task'] = document.task
                if document.plan:
                    report_meta['document_plan'] = document.plan
        else:
            native_documents.attach_receipt(payload, materials)
            result = mail_assistant.ask(
                payload.question, payload.history, payload.email_ids,
                **_ask_options(payload, images, materials, search_context, quote_args, excluded),
            )
        if not document and not result.get('artifacts'):
            result['answer'] = document_tasks.safe_chat(result['answer'])
        if result.get('action'):
            result['action'] = assistant_plans.attach(result['action'])
            plan = result['action'].get('plan')
            if plan and plan.get('token'):
                report_meta = {**(report_meta or {}), 'mail_plan_token': plan['token']}
        snapshot = result.pop('search',None)
        message_id = db.add_assistant_message(conversation_id, "assistant", result["answer"], result.get("sources") or [],
                                              harness_meta=assistant_mail_context.selection_meta(payload, report_meta, excluded))
        if snapshot:
            from ... import assistant_search
            run = assistant_search.create(conversation_id,snapshot)
            result['search'] = assistant_search.public(assistant_search.finish(run['id'],message_id))
        from ...companion_growth import safe_record
        safe_record('tool', key=f'assistant:{message_id}')
        return {**result, "conversation_id": conversation_id, "mail_context":mail_context}
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    except Exception:
        log.exception("邮件助手回答失败")
        raise HTTPException(500, "助手暂时无法处理这次请求，请稍后重试")


@router.post("/api/assistant/ask-stream")
def api_assistant_ask_stream(payload: AssistantRequest):
    return assistant_runs.dispatch(payload, _prepare_stream)


@router.get("/api/assistant/runs")
def assistant_run_list():
    return JSONResponse(assistant_runs.listing(), headers={'Cache-Control':'no-store'})


@router.post("/api/assistant/runs/{key}/stop")
def stop_assistant_run(key: str):
    return assistant_runs.stop(key)


@router.post("/api/assistant/runs/{key}/control")
def control_run(key: str, command: dict):
    return assistant_runs.control(key, command)


@router.get('/api/assistant/checkpoints')
def checkpoints():
    return JSONResponse(assistant_continuity.checkpoints(),headers={'Cache-Control':'no-store'})


@router.delete('/api/assistant/checkpoints/{cid}/{mid}')
def discard_checkpoint(cid:int,mid:int):
    if assistant_runs.active(cid):
        raise HTTPException(409,'请先停止当前对话中的任务。')
    assistant_continuity.forget(cid,mid)
    return {'ok':True}


@router.get('/api/assistant/conversations/{cid}/notes')
def conversation_notes(cid:int):
    return JSONResponse(assistant_continuity.notes(cid),headers={'Cache-Control':'no-store'})


@router.put('/api/assistant/conversations/{cid}/notes')
def edit_notes(cid:int,items:dict):
    if not db.assistant_conversation_exists(cid):
        raise HTTPException(404,'会话不存在')
    try:
        return assistant_continuity.edit_notes(cid,items)
    except ValueError as exc:
        raise HTTPException(409,str(exc))


def _prepare_stream(payload, run):
    def stream(source):
        if run:
            return run.response(source)
        return StreamingResponse(source, media_type='application/x-ndjson')

    from ... import assistant_vision, assistant_attachments, assistant_context
    quote_args = _quote_args(payload)
    excluded = _capture_exclusions(payload)
    references = _references(payload)
    ref = payload.task_ref
    if ref and (not payload.email_ids or payload.skill_ref or payload.images or payload.attachments
                or payload.mail_context or payload.search_mode or payload.alert_context or payload.search_action):
        raise HTTPException(400, reports.STALE)
    reply = None if ref or references else skill_chat.respond(payload, streaming=True)
    if reply is not None:
        events = reply.stream() if isinstance(reply,instruction.Run) else skill_chat.stream(reply)
        return stream(events)
    if payload.skill_only:
        raise HTTPException(412, '请先配置并验证模型')
    document = native_documents.route(payload)
    if ref:
        try:
            analysis = reports.prepare(ref.id, ref.revision, payload.email_ids)
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        context, images, materials, mail_context = None, [], [], None
    else:
        payload, context = _resolve(payload, document, excluded)
        images = prepare_assistant_images(payload)
        materials, mail_context = _materials(payload, images, defer=True, document=document, excluded=excluded)
    search_context = _search_context(payload, context)
    conversation_id = payload.conversation_id
    if not conversation_id or not db.assistant_conversation_exists(conversation_id):
        conversation_id = db.create_assistant_conversation(payload.question.strip()[:36] or "新对话")
    db.set_assistant_attachment_refs(conversation_id, [r.model_dump() for r in payload.attachments])
    db.set_assistant_mail_context(conversation_id, mail_context)
    assistant_context.remember_open_email(conversation_id, payload.open_email_id)
    report_meta = _report_link(context)
    assistant_continuity.compact(payload)
    materials = [*materials, *references]
    user_id = db.add_assistant_message(conversation_id, "user", assistant_attachments.history_text(assistant_vision.history_text(payload.question, images),materials), images=images, harness_meta=report_meta)
    db.set_assistant_alert_context(conversation_id, payload.email_ids if payload.alert_context else [])

    point = assistant_continuity.Checkpoint(conversation_id,user_id,payload) if run else None
    if run:
        run.editable = not (ref or payload.search_action or payload.report_message_id
                            or document and (document.check_date or document.correction))

    def generate():
        answer_parts, sources = [], []
        document_files = None
        tool_steps_by_id, artifacts, suggested_actions = {}, [], []
        plan_token = None
        search_run = None
        fallback = False
        try:
            yield json.dumps({"type": "meta", "conversation_id": conversation_id}, ensure_ascii=False) + "\n"
            yield json.dumps({'type': 'scope', 'label': payload.scope_label or config.IMAP_USER}, ensure_ascii=False) + '\n'
            if run and run.editable:
                yield json.dumps(dict(type="controllable", user_id=user_id))+"\n"
            if mail_context:
                yield json.dumps({'type':'mail-context','context':mail_context}, ensure_ascii=False)+'\n'
            if context:
                yield json.dumps({'type':'status', 'state':'understanding', **context,
                                  'message':'正在衔接邮件上下文…', 'message_en':'Connecting the mail context…'},ensure_ascii=False)+'\n'
            prepared = materials
            from ...agent.evidence import cross_mail, wants_draft
            from ... import assistant_harness
            investigate = bool(not references and not document and mail_context and (cross_mail(payload.question) or wants_draft(payload.question))
                               and assistant_harness.should_use_harness(payload, context))
            body_evidence = []
            if investigate and any(i.get('body_kind') for i in mail_context['items']):
                body_evidence = assistant_mail_context.prepare(mail_context, images, body_only=True, question=payload.question)
                for event, value in assistant_mail_context.read(payload.question, body_evidence, body_evidence[0]['_connection']):
                    yield json.dumps(dict(type=event, **value),ensure_ascii=False)+'\n'
                yield json.dumps(dict(type='materials',items=assistant_mail_context.coverage(body_evidence)),ensure_ascii=False)+'\n'
            if (mail_context and not investigate and not (document and document.check_date)
                    and mail_assistant.files_allowed(payload.question, payload.include_mail_attachments)
                    and (references or document or not _skip_mail_reading(payload))):
                prepared = [*assistant_mail_context.prepare(mail_context, images, question=payload.question), *references]
            direct_pref = (None if (document or images or prepared or mail_context or payload.search_action or payload.search_mode or payload.email_ids is not None)
                           else assistant_harness.try_direct_ui_preference(payload.question))
            use_harness = investigate or (not ref and not document and direct_pref is None and not images and not prepared and not mail_context
                           and assistant_harness.should_use_harness(payload, context))
            stream_iter = None
            if document:
                stream_iter = native_documents.generate(document, payload, prepared, images)
            elif ref:
                stream_iter = reports.chat_stream(*analysis)
            elif direct_pref is not None:
                def _direct_pref_iter(item):
                    yield "artifact", item["artifact"]
                    yield "sources", []
                    yield "delta", item["answer"]
                stream_iter = _direct_pref_iter(direct_pref)
            elif use_harness:
                try:
                    expanded = not quote_args and len(payload.email_ids or []) == 1 and cross_mail(payload.question)
                    active = excluded if expanded else assistant_mail_context.in_scope(excluded, payload.email_ids)
                    harness_events = assistant_harness.run_stream(
                        payload.question, payload.history,
                        open_email_id=payload.open_email_id, email_ids=payload.email_ids,
                        include_files=payload.include_mail_attachments,
                        **({"control":run} if run and run.editable else {}),
                        **({"body_evidence":body_evidence} if body_evidence else {}),
                        **({"excluded": active} if active else {}),
                        **quote_args,
                    )
                    first_event = next(harness_events)
                    if expanded:
                        yield json.dumps(dict(type="scope", expanded=True, label="当前账号 · 已扩展至历史邮件进行比较"),ensure_ascii=False)+"\n"
                    def _chain_harness(first, rest):
                        yield first
                        yield from rest
                    stream_iter = _chain_harness(first_event, harness_events)
                except (assistant_harness.HarnessFallback, StopIteration):
                    stream_iter = None
            if stream_iter is None:
                if investigate and mail_assistant.files_allowed(payload.question, payload.include_mail_attachments):
                    remaining = {**mail_context, 'items':[i for i in mail_context['items'] if not i.get('body_kind')]}
                    prepared = assistant_mail_context.prepare(remaining, images, question=payload.question) + body_evidence
                native_documents.attach_receipt(payload, prepared)
                stream_iter = mail_assistant.ask_stream(
                    payload.question, payload.history, payload.email_ids,
                    **_ask_options(payload, images, prepared, search_context, quote_args, excluded),
                )
            if not document and not (ref or payload.skill_ref or payload.skill_only):
                stream_iter = document_tasks.guard_stream(stream_iter)
            for event, value in stream_iter:
                if point and not run.amendment and not run.stop.is_set() and not (document and event == 'delta'):
                    point.observe(event,value)
                if event == 'document_files' and document:
                    document_files = value
                elif event == 'tool_step':
                    if isinstance(value, dict) and value.get('id'):
                        tool_steps_by_id[value['id']] = value
                    yield json.dumps({'type': 'tool_step', 'step': value}, ensure_ascii=False) + '\n'
                elif event == 'plan':
                    if isinstance(value, list):
                        yield json.dumps({'type': 'plan', 'plan': value}, ensure_ascii=False) + '\n'
                elif event == 'suggested_actions':
                    if isinstance(value, list):
                        suggested_actions = value
                        yield json.dumps({'type': 'suggested_actions', 'actions': value}, ensure_ascii=False) + '\n'
                elif event == 'artifact':
                    if isinstance(value, dict):
                        artifacts.append(approvals.stamp(value))
                elif event == 'search':
                    from ... import assistant_search
                    search_run = assistant_search.create(conversation_id,value)
                    yield json.dumps({'type':'search','search':assistant_search.public(search_run)},ensure_ascii=False)+'\n'
                elif event == "materials":
                    yield json.dumps({"type":"materials", "items":value}, ensure_ascii=False)+"\n"
                elif event == "sources":
                    sources = value
                    yield json.dumps({"type": "sources", "sources": value}, ensure_ascii=False) + "\n"
                elif event == "action":
                    value = assistant_plans.attach(value)
                    plan_token = ((value or {}).get("plan") or {}).get("token")
                    yield json.dumps({"type": "action", "action": value}, ensure_ascii=False) + "\n"
                elif event == "status":
                    fallback = fallback or value.get("state") == "fallback"
                    yield json.dumps({"type": "status", **value}, ensure_ascii=False) + "\n"
                else:
                    answer_parts.append(value)
                    if not document_files:
                        yield json.dumps({"type": "delta", "content": value}, ensure_ascii=False) + "\n"
            if run and not run.seal():
                return
            if document_files:
                artifacts.append(native_documents.save(document_files, document))
            answer = "".join(answer_parts).strip()
            answer = mail_assistant.validated_citations(answer, sources)
            if not answer:
                fallback = True
                answer = mail_assistant._empty_answer(payload.question)
                yield json.dumps({"type": "delta", "content": answer}, ensure_ascii=False) + "\n"
            harness_meta = report_meta
            if tool_steps_by_id or artifacts or suggested_actions:
                harness_meta = {**(report_meta or {}), 'tool_steps': list(tool_steps_by_id.values()), 'artifacts': artifacts, **({'suggested_actions': suggested_actions} if suggested_actions else {})}
            if document_files:
                harness_meta['document_task'] = document.task
            if document_files and document.plan:
                harness_meta['document_plan'] = document.plan
            if document and document.pending:
                harness_meta = {**(harness_meta or {}), 'document_date_review': document.pending}
            failed = bool(document and not (document.check_date or document.clarification or document_files))
            if plan_token:
                harness_meta = {**(harness_meta or {}), 'mail_plan_token': plan_token}
            if point:
                harness_meta = assistant_runs.linked(payload, point.mid, harness_meta, failed=failed)
            message_id = db.add_assistant_message(conversation_id, "assistant", answer, sources,
                                                  harness_meta=assistant_mail_context.selection_meta(payload, harness_meta, excluded))
            if document_files:
                yield json.dumps({"type": "delta", "content": answer}, ensure_ascii=False) + "\n"
            if point:
                if failed:
                    point.fail(message_id)
                else:
                    assistant_continuity.forget(conversation_id,point.mid)
            for artifact in artifacts:
                yield json.dumps(dict(type='artifact',artifact=dict(artifact,message_id=message_id)),ensure_ascii=False)+'\n'
            if search_run:
                yield json.dumps({'type':'search','search':assistant_search.public(assistant_search.finish(search_run['id'],message_id))},ensure_ascii=False)+'\n'
            from ...companion_growth import safe_record
            safe_record('tool', key=f'assistant:{message_id}')
            auto_filter = assistant_context.should_project_answer(payload, context, search_run, sources, answer, fallback)
            yield json.dumps({"type": "done", "auto_filter": auto_filter, **({"failed": True} if failed else {}), **({"message_id":message_id} if run else {})}, ensure_ascii=False) + "\n"
        except Exception as exc:
            if run and not run.seal():
                return
            log.exception("助手流式回答失败")
            message = str(exc) if isinstance(exc, assistant_vision.ImageAnalysisError) else '分析中断，已生成的内容保留，可重试。'
            if document and not artifacts:
                answer_parts.clear()
                message = ui_text('文件未能保存，请重试。')
            if ref:
                message = reports.STALE if str(exc) == reports.STALE else "任务分析未完成，请重新核对材料后重试。"
            answer = mail_assistant.validated_citations(''.join(answer_parts), sources) + '\n\n' + message
            harness_meta = None
            if tool_steps_by_id or artifacts:
                harness_meta = {'tool_steps': list(tool_steps_by_id.values()), 'artifacts': artifacts}
            if point:
                harness_meta = assistant_runs.linked(payload, point.mid, harness_meta, failed=True)
            message_id = db.add_assistant_message(conversation_id, "assistant", answer, sources,
                                                  harness_meta=assistant_mail_context.selection_meta(payload, harness_meta, excluded))
            if point:
                point.fail(message_id)
            if search_run:
                assistant_search.finish(search_run['id'],message_id,'error')
            yield json.dumps({"type": "error", "message": message, **({"message_id":message_id} if run else {})}, ensure_ascii=False) + "\n"
    def controlled():
        nonlocal point, document, payload, mail_context, materials
        export_instruction = payload.question if document else ''
        source = generate()
        try:
            while run.checkpoint():
                text = run.changes()
                if text:
                    source.close()
                    # Re-route the latest instruction, not the discarded run.
                    # A clarification can inherit the active export, but an old
                    # question or a cancelled export must not decide a new one.
                    command = text
                    document = native_documents.route(payload.model_copy(update={'question': command}))
                    if (not document and export_instruction
                            and not native_documents.blocks_export(document_tasks.clean_instruction(text))):
                        command = export_instruction
                        document = native_documents.request(payload.model_copy(update={'question': command}))
                    export_instruction = command if document else ''
                    payload.question += '\n补充要求：'+text
                    # Keep the resolved scope and its exclusions. A newly
                    # requested form may bind the open mail for the first time.
                    if document and (document.current_form or (payload.open_email_id and assistant_context.references_open(text))):
                        previous_ids = payload.email_ids
                        payload, _ = native_documents.resolve(payload, document)
                        if previous_ids != payload.email_ids:
                            prepared, mail_context = _materials(payload, images, defer=True, document=document, excluded=excluded)
                            materials = [*prepared, *references]
                            db.set_assistant_mail_context(conversation_id, mail_context)
                    mid=db.add_assistant_message(conversation_id, 'user', text)
                    point=assistant_continuity.Checkpoint(conversation_id,mid,payload)
                    source = generate()
                    yield json.dumps(dict(type='amended', text=text, question=payload.question))+'\n'
                try:
                    line = next(source)
                except StopIteration:
                    if run.editable and (run.amendment or not run.gate.is_set()):
                        continue
                    break
                if run.checkpoint() and not run.amendment:
                    yield line
        finally:
            source.close()
    return stream(controlled() if run and run.editable else generate())


def table_xlsx(payload):
    """Render only structured cells. Task rows come from the reviewed server snapshot."""
    import io
    from itertools import chain
    from openpyxl import Workbook
    from openpyxl.cell import WriteOnlyCell
    from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
    from openpyxl.styles import Font, PatternFill
    from openpyxl.utils import get_column_letter

    if not isinstance(payload, dict):
        raise ValueError("表格内容为空")
    title = str(payload.get("title") or "小邮汇总表").strip()[:60] or "小邮汇总表"
    headers = payload.get("headers", [])
    rows = payload.get("rows", [])
    if "task_id" in payload:
        from ...agent import tasks
        if not isinstance(payload["task_id"], str) or type(payload.get("revision")) is not int:
            raise ValueError(reports.STALE)
        task = tasks.get(payload["task_id"])
        if task["spec"].get("materials") and task["state"] == "active":
            task = tasks.refresh(task["id"])
        result = task["result"]
        if (task["revision"] != payload.get("revision") or result.get("partial") or result.get("pending")
                or (task["state"] == "active" and task["dirty"])):
            raise ValueError(reports.STALE)
        labels = payload.get("labels")
        if not isinstance(labels, dict) or any(not isinstance(v, str) or len(v) > 128 for v in labels.values()):
            raise ValueError("表格内容为空")
        rows = []
        for row in result.get("rows", []):
            parts = [row.get("excerpt")]
            for item in row.get("materials", []):
                line = item["name"] + " · " + labels.get(item["state"], item["state"])
                if "email_id" in item:
                    line += " · " + item["filename"] + " #" + str(item["email_id"])
                parts.append(line)
            for f in row["files"]:
                parts.append(f["name"] + " · " + (f.get("excerpt") or labels.get(f["state"], f["state"])))
            sources = ", ".join(map(str, row.get("source_ids", []))) or str(row.get("email_id", ""))
            rows.append([row["address"], labels.get(row["state"], row["state"]), row.get("subject"),
                         "\n".join(filter(None, parts)), sources])
    if not isinstance(headers, list) or not isinstance(rows, list) or not (headers or rows):
        raise ValueError("表格内容为空")
    if len(rows) + bool(headers) > 1048576:
        raise ValueError("表格过大，请缩小范围后重试")
    widths = {}

    def cell(value):
        text = ILLEGAL_CHARACTERS_RE.sub("", str(value if value is not None else ""))
        return "'" + text if text.lstrip().startswith(("=", "+", "-", "@")) else text

    for group in chain([headers], rows):
        if not isinstance(group, list) or len(group) > 30:
            raise ValueError("表格格式无效")
        for i, value in enumerate(group, 1):
            if value is not None and not isinstance(value, (str, int, float)):
                raise ValueError("表格格式无效")
            size = len(cell(value))
            if size > 32767:
                raise ValueError("表格过大，请缩小范围后重试")
            widths[i] = max(widths.get(i, 0), size)

    wb = Workbook(write_only=True)
    ws = wb.create_sheet("汇总")
    for i, width in widths.items():
        ws.column_dimensions[get_column_letter(i)].width = min(max(width + 4, 12), 48)
    if headers:
        font = Font(bold=True)
        fill = PatternFill(start_color="EAF3EE", end_color="EAF3EE", fill_type="solid")
        heading = [WriteOnlyCell(ws, value=cell(value)) for value in headers]
        for item in heading:
            item.font, item.fill = font, fill
        ws.append(heading)
    for row in rows:
        ws.append([cell(value) for value in row])
    buf = io.BytesIO()
    wb.save(buf)
    return title, buf.getvalue()


@router.post("/api/assistant/export-table")
def api_assistant_export_table(payload: dict):
    """将小邮汇总生成的结构化表格导出为 .xlsx 文件。"""
    import urllib.parse

    try:
        title, content = table_xlsx(payload)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    encoded = urllib.parse.quote(title + ".xlsx", safe="")
    return Response(
        content=content,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename=\"summary.xlsx\"; filename*=UTF-8''{encoded}"},
    )


@router.post("/api/assistant/actions/confirm")
def api_assistant_confirm(payload: dict):
    try:
        return approvals.confirm(payload)
    except (ValueError, OverflowError) as exc:
        raise HTTPException(409, "操作已失效或选择发生变化，请重新生成建议") from exc


@router.get("/api/assistant/follow/alerts")
def follow_alerts():
    from ... import assistant_follow
    return assistant_follow.alerts()


@router.get("/api/assistant/follow")
def follow_list():
    from ... import assistant_follow
    return {**assistant_follow.listing(), 'suggested':assistant_follow.pattern()}


@router.post("/api/assistant/follow")
def follow_proposal(data: dict):
    from ... import assistant_follow
    try:
        kind=data.get('kind')
        if not isinstance(kind,str) or kind=='files':
            raise ValueError(assistant_follow.STALE)
        return assistant_follow.propose(kind,[data.get('email_id')],suggested=data.get('suggested') is True)
    except ValueError as exc:
        raise HTTPException(400,str(exc))


@router.post("/api/assistant/follow/{token}")
def follow_confirm(token: str, data: dict):
    from ... import assistant_follow
    try:
        result=assistant_follow.confirm(token,data)
    except ValueError as exc:
        raise HTTPException(409,str(exc))
    if isinstance(result,bytes):
        return Response(content=result,media_type='application/zip',headers={
            'Content-Disposition':'attachment; filename="MailAI-attachments.zip"','Cache-Control':'no-store'})
    return result


@router.get("/api/assistant/organize/suggestion")
def organize_suggestion():
    from ...assistant_organize import suggestion
    return suggestion()


@router.post("/api/assistant/organize")
def organize_request(data: dict):
    from ... import assistant_organize
    try:
        return {'plan':assistant_organize.request(data)}
    except ValueError as exc:
        raise HTTPException(409,str(exc))


@router.post("/api/assistant/organize/{token}")
def organize_confirm(token: str, data: dict):
    from ... import assistant_organize
    try:
        if 'undo' in data:
            return assistant_organize.undo(token,data['undo'])
        return assistant_organize.execute(token,data)
    except ValueError as exc:
        raise HTTPException(409,str(exc))


@router.get("/api/assistant/mail-plans")
def mail_plan_history():
    return assistant_plans.history()


@router.get("/api/assistant/mail-plans/{token}/check")
def check_mail_selection(token: str, keyword: str | None = Query(None,max_length=100)):
    try:
        return JSONResponse(assistant_plans.check_selection(token, keyword), headers={'Cache-Control':'no-store'})
    except ValueError as exc:
        raise HTTPException(409, str(exc))


@router.get("/api/assistant/mail-plans/{token}/status")
def mail_plan_status(token: str, review: bool = False):
    try:
        return assistant_plans.status(token, review=review)
    except ValueError as exc:
        raise HTTPException(409, str(exc))


@router.get("/api/assistant/mail-plans/{token}")
def mail_plan_preview(token: str, keyword: str = Query('', max_length=100)):
    try:
        return assistant_plans.preview(token, keyword)
    except ValueError as exc:
        raise HTTPException(409, str(exc))


@router.post("/api/assistant/mail-plans/{token}/undo-proposal")
def propose_mail_undo(token: str):
    try:
        return assistant_plans.propose_undo(token)
    except ValueError as exc:
        raise HTTPException(409, str(exc))


@router.post("/api/assistant/mail-plans/{token}")
def confirm_mail_plan(token: str, data: dict):
    try:
        return assistant_plans.confirm(token, data)
    except ValueError as exc:
        raise HTTPException(409, str(exc))


@router.post("/api/assistant/folder-rules/{rule_id}/disable")
def disable_folder_rule(rule_id: int):
    with db.conn() as c:
        if not c.execute("UPDATE assistant_folder_rules SET enabled=0 WHERE id=? AND enabled=1",(rule_id,)).rowcount:
            raise HTTPException(409, assistant_plans.STALE)
        db.add_audit_log(None,'disable_folder_rule',actor='user',reason=str(rule_id),connection=c)
    return {"ok":True}


@router.post("/api/assistant/actions/execute")
def api_assistant_action_execute(payload: dict):
    """执行用户已确认的助手建议操作，包括背景／偏好保存。

    助手本身从不执行操作——这里处理的是界面上用户点击"确认执行"后的提交，
    审计日志以 actor="assistant_confirmed" 记录。
    """
    action_type = str(payload.get("type") or "")
    if action_type in ("archive_batch", "create_triage_rule"):
        raise HTTPException(400, "请通过建议卡片确认操作")
    params = payload.get("params") if isinstance(payload.get("params"), dict) else {}
    try:
        return assistant_actions.execute_action(action_type, params)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    except Exception:
        log.exception("助手受控操作执行失败")
        raise HTTPException(500, "操作执行失败，请稍后重试")


@router.get("/api/assistant/semantic")
def api_assistant_semantic_status():
    from ... import semantic
    return semantic.index_stats()


@router.post("/api/assistant/semantic/reindex")
def api_assistant_semantic_reindex():
    """重建语义索引。首次会联网下载嵌入模型（约 100MB），由用户显式触发。"""
    from ... import semantic
    if not semantic.deps_available():
        raise HTTPException(400, "未安装语义检索依赖（fastembed），请安装 requirements-semantic.txt 后重启")
    if not semantic.enabled():
        raise HTTPException(400, "请先启用语义检索")
    try:
        semantic.schedule_missing(rebuild=True)
        return {"scheduled": True}
    except Exception:
        log.exception("语义索引重建失败")
        raise HTTPException(500, "语义索引重建未启动，请稍后重试")


@router.get("/api/assistant/conversations")
def api_assistant_conversations(limit: int = 50):
    return db.list_assistant_conversations(limit)


@router.post('/api/assistant/conversations/{conversation_id}/branch')
def branch_conversation(conversation_id: int, message_id: int):
    # Copy only the visible prefix. Never clone approvals, action tokens or executable artifacts.
    from datetime import datetime
    now = datetime.now().isoformat(timespec='seconds')
    with db.conn() as c:
        row = c.execute("""SELECT a.title,coalesce(a.branch_root,a.id) root,m.role
            FROM assistant_conversations a JOIN assistant_messages m ON m.conversation_id=a.id
            WHERE a.id=? AND m.id=?""",(conversation_id,message_id)).fetchone()
        if not row:
            raise HTTPException(404, '会话不存在')
        c.execute('UPDATE assistant_conversations SET branch_root=? WHERE id=?',(row['root'],conversation_id))
        cid = c.execute("""INSERT INTO assistant_conversations(title,created_at,updated_at,branch_root)
            VALUES(?,?,?,?)""",('↳ '+row['title'][:56],now,now,row['root'])).lastrowid
        end = message_id if row['role']=='assistant' else message_id-1
        c.execute("""INSERT INTO assistant_messages(conversation_id,role,content,sources,created_at)
            SELECT ?,role,content,sources,created_at FROM assistant_messages
            WHERE conversation_id=? AND id<=? ORDER BY id""",(cid,conversation_id,end))
        return dict(id=cid)


def branch_ids(cid):
    with db.conn() as c:
        return [r[0] for r in c.execute("""SELECT id FROM assistant_conversations WHERE branch_root=
            (SELECT branch_root FROM assistant_conversations WHERE id=?) ORDER BY id""",(cid,))]


@router.delete("/api/assistant/conversations/{conversation_id}")
def api_assistant_conversation_delete(conversation_id: int):
    if assistant_runs.active(conversation_id):
        raise HTTPException(409, '请先停止当前对话中的任务。')
    if not db.delete_assistant_conversation(conversation_id):
        raise HTTPException(404, "会话不存在")
    assistant_runs.forget(conversation_id)
    return {"ok": True}


@router.get("/api/assistant/images/{image_id}")
def api_assistant_image(image_id: int, thumbnail: bool = False):
    item = db.get_assistant_image(image_id, thumbnail)
    if not item:
        raise HTTPException(404, "图片不存在或已清理")
    return Response(item['data'], media_type='image/jpeg' if thumbnail else item['mime'],
                    headers={'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})


@router.get("/api/assistant/conversations/{conversation_id}")
def api_assistant_conversation(conversation_id: int):
    if not db.assistant_conversation_exists(conversation_id):
        raise HTTPException(404, "会话不存在")
    messages = db.get_assistant_messages(conversation_id)
    from ... import assistant_search
    assistant_library.attach_saved(messages, conversation_id)
    assistant_search.restore(messages,conversation_id)
    assistant_plans.restore(messages)
    assistant_runs.restore_scripts(messages)
    from ... import assistant_documents
    attachments = []
    for ref in db.get_assistant_attachment_refs(conversation_id):
        try:
            attachments.append(assistant_documents.reference(**ref))
        except (ValueError, TypeError, KeyError):
            attachments.append({**ref, 'unavailable':True, 'name':'来源附件已不可用，请重新选择'})
    context = db.get_assistant_mail_context(conversation_id)
    if context:
        try:
            context = assistant_mail_context.describe(context['email_id'], context['excluded'], context.get('pinned',False))
        except ValueError:
            context = {**context, 'unavailable':True, 'subject':'', 'items':[]}
    return {"id": conversation_id, "branches":branch_ids(conversation_id), "messages": messages, 'attachments':attachments, 'mail_context':context,
            **db.assistant_alert_context(conversation_id, messages)}


@router.get('/api/assistant/search-runs/{run_id}/results')
def api_more_search_results(run_id: str, cursor_date: str = Query(default='', max_length=64),
                            cursor_id: int = Query(gt=0)):
    from ... import assistant_search
    try:
        rows, more = assistant_search.more_results(run_id, cursor_date, cursor_id)
        return JSONResponse({'sources':mail_assistant._source_citations(rows, with_preview=True),
                             'has_more':more}, headers={'Cache-Control':'no-store'})
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post('/api/assistant/search-runs/{run_id}/found')
def api_search_found(run_id: str,payload: dict):
    from ... import assistant_search
    try:
        value = payload.get('email_id')
        if value is not None and (not isinstance(value,int) or isinstance(value,bool)):
            raise ValueError('请从这次检索结果中选择邮件')
        return assistant_search.confirm(run_id,value)
    except ValueError as exc:
        raise HTTPException(400,str(exc)) from exc


@router.get('/api/emails/{email_id}/assistant-attachments')
def api_assistant_attachment_catalog(email_id:int):
    from ... import assistant_attachments
    try:return assistant_attachments.catalog(email_id)
    except ValueError as exc:raise HTTPException(400,str(exc))


@router.get('/api/emails/{email_id}/assistant-attachments/{index}')
def api_assistant_attachment_preview(email_id:int,index:int):
    from ... import assistant_attachments
    try:
        item=assistant_attachments.extract(email_id,index)
        item['text']=item['text'][:2200]
        return JSONResponse(item, headers={'Cache-Control':'no-store'})
    except ValueError as exc:raise HTTPException(400,str(exc))


@router.get('/api/emails/{email_id}/assistant-attachments/{index}/reference')
def api_assistant_attachment_reference(email_id:int, index:int):
    from ... import assistant_documents
    try:
        return JSONResponse(assistant_documents.reference(email_id,index), headers={'Cache-Control':'no-store'})
    except ValueError as exc:
        raise HTTPException(400,str(exc))


@router.put('/api/assistant/conversations/{conversation_id}/attachments')
def api_assistant_attachment_refs(conversation_id:int, payload:dict):
    from ... import assistant_documents
    from ..schemas import AssistantAttachmentRef
    if not db.assistant_conversation_exists(conversation_id):
        raise HTTPException(404,'会话不存在')
    try:
        refs = payload.get('attachments')
        if not isinstance(refs,list) or len(refs)>24:
            raise ValueError('附件数量超限')
        refs = [AssistantAttachmentRef.model_validate(ref).model_dump() for ref in refs]
        if sum(assistant_documents.reference(**ref)['reading'] != 'image' for ref in refs)>3:
            raise ValueError('非图片附件数量超限')
        db.set_assistant_attachment_refs(conversation_id, refs)
        return {'ok':True}
    except (ValueError,TypeError) as exc:
        raise HTTPException(400,'附件引用无效，请重新选择') from exc


@router.get('/api/emails/{email_id}/assistant-context')
def api_assistant_mail_context(email_id:int):
    from ...db.assistant import latest_assistant_mail_conversation
    try:
        context = assistant_mail_context.describe(email_id)
        context['latest'] = latest_assistant_mail_conversation(email_id)
        return JSONResponse(context, headers={'Cache-Control':'no-store'})
    except ValueError as exc:
        raise HTTPException(404,str(exc)) from exc


@router.put('/api/assistant/conversations/{conversation_id}/mail-context')
def api_assistant_mail_context_update(conversation_id:int, payload:dict):
    from ..schemas import AssistantMailContext
    if not db.assistant_conversation_exists(conversation_id):
        raise HTTPException(404,'会话不存在')
    try:
        chosen = AssistantMailContext.model_validate(payload)
        previous = db.get_assistant_mail_context(conversation_id)
        if not previous or previous['email_id'] != chosen.email_id:
            raise ValueError('会话邮件已变化，请重新打开邮件对话')
        if payload.get('remove') is True:
            db.set_assistant_mail_context(conversation_id,None)
            return {'ok': True}
        context = assistant_mail_context.describe(chosen.email_id, chosen.excluded, previous.get('pinned',False))
        db.set_assistant_mail_context(conversation_id,context)
        return {'ok':True}
    except ValueError as exc:
        raise HTTPException(400,str(exc)) from exc


@router.get('/api/assistant/cases')
def case_center():
    from ... import assistant_cases
    return assistant_cases.center()


@router.post('/api/assistant/cases')
def case_proposal(data: dict):
    from ... import assistant_cases
    try:
        return assistant_cases.propose(data)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post('/api/assistant/cases/{token}')
def case_confirmation(token: str, data: dict):
    from ... import assistant_cases
    try:
        return assistant_cases.confirm(token, data)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.get('/api/assistant/cases/signals')
def case_signals():
    from ... import assistant_cases
    return assistant_cases.signals()



@router.post('/api/assistant/cases/{case_id}/attachments')
def case_attachments(case_id: int):
    from ... import assistant_cases, assistant_follow
    try:
        with db.conn() as c:
            item=assistant_cases.case(c,case_id)
            rows=assistant_cases.sources(c,item['ids'])
            ids=[i for i in item['ids'] if i>0 and i in rows and rows[i]['files']
                 and rows[i]['stamp']==item['stamps'][str(i)]]
        return assistant_follow.propose('files',ids)
    except ValueError as exc:
        raise HTTPException(400,str(exc)) from exc


@router.post('/api/assistant/reviews')
def quality_proposal(data: dict):
    from ... import assistant_review
    try:
        return assistant_review.propose(data.get('ids'),data.get('mode','check'))
    except ValueError as exc:
        raise HTTPException(400,str(exc)) from exc


@router.get('/api/assistant/reviews/{token}')
def quality_card(token: str):
    from ... import assistant_review
    try:
        return assistant_review.read(token)
    except ValueError as exc:
        raise HTTPException(409,str(exc)) from exc


@router.post('/api/assistant/reviews/{token}')
def quality_confirm(token: str, data: dict):
    from ... import assistant_review
    try:
        return assistant_review.act(token,data)
    except ValueError as exc:
        raise HTTPException(409,str(exc)) from exc


@router.get('/api/assistant/desk')
def desk_overview():
    from ... import assistant_desk
    return assistant_desk.overview()


@router.post('/api/assistant/desk')
def desk_propose(data: dict):
    from ... import assistant_desk
    try:
        return assistant_desk.proposal(data)
    except ValueError as exc:
        raise HTTPException(400,str(exc)) from exc


@router.post('/api/assistant/desk/{token}')
def desk_confirm(token: str,data: dict):
    from ... import assistant_desk
    try:
        value,result=assistant_desk.confirm(token,data)
        if isinstance(value,bytes):
            return Response(value,media_type='application/zip',headers={'X-Draft':str(result.get('draft',''))})
        return value
    except ValueError as exc:
        raise HTTPException(409,str(exc)) from exc
