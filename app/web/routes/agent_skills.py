"""Explicit, account-bound imports, Skill controls and downloads."""

import json
from contextvars import copy_context
import queue
import threading
from typing import Literal
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from ... import config
from ...agent import github_skills
from ...agent import skill_runtime, weekly_review, community_skills, script_runner, skills, skill_runs, skill_chat, workiq

router = APIRouter(prefix="/api/assistant/skills")


class File(BaseModel):
    name: str = Field(max_length=130)
    content: str = Field(max_length=16 * 1024 * 1024)


class Control(BaseModel):
    review_candidate: str = Field(default="", max_length=64)
    digest: str = Field(max_length=64)
    action: Literal["enable", "disable", "remove", "allow_scripts", "revoke_scripts", "allow_network", "revoke_network",
                    "allow_review", "revoke_review", "auto_check", "stop_check"]


class ScriptApprovalAction(BaseModel):
    always: bool = False


class CatalogInstall(BaseModel):
    digest: str = Field(pattern=r"^[0-9a-f]{64}$")
    previous: str = Field(default="", pattern=r"^(?:[0-9a-f]{64})?$")
    allow_scripts: bool = False


class Run(BaseModel):
    name: str = Field(max_length=64)
    digest: str = Field(max_length=64)
    week: str = Field(max_length=10)
    mode: Literal["both", "excel"] = "both"
    verify: bool = False
    ai_review: bool = Field(default=False, strict=True)
    conversation_id: int | None = Field(default=None, gt=0)
    resume: str = Field(default="", max_length=32)
    bsms_from: str = Field(default="", max_length=10)
    bsms_to: str = Field(default="", max_length=10)
    files: dict[str, File | None] = Field(default_factory=dict, max_length=5)


def _call(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except ValueError as e:
        raise HTTPException(
            409, str(e) if any("\u4e00" <= ch <= "\u9fff" for ch in str(e)) else skills.INVALID
        ) from e


def _describe(item):
    return dict(item, compatibility=skill_runtime.report(item))


@router.get("")
def catalog():
    items = skills.listing()
    previous = skills.previous_versions()
    for item in items:
        item["compatibility"] = skill_runtime.report(item)
        if item["name"] in previous:
            item["previous"] = previous[item["name"]]
        if item.get("supports_review"):
            try:
                item["review_candidate"] = weekly_review.target()
                item["review_model"] = config.LLM_MODEL
            except ValueError:
                item["review_candidate"] = ""
    return items


@router.get("/catalog")
def recommendations():
    return [workiq.manifest(name) for name in workiq.CATALOG]


@router.post("/catalog/{name}")
def install_recommendation(name: str, data: CatalogInstall):
    raw = _call(workiq.package, name, data.digest)
    return _call(skills.install, raw, data.digest, data.previous, catalog_base="workiq")


@router.get("/community")
def community_catalog():
    return [_describe(item) for item in community_skills.catalog()]


@router.post("/community/{name}")
def install_community(name: str, data: CatalogInstall):
    raw = _call(community_skills.package, name, data.digest)
    return _call(
        skills.install, raw, data.digest, data.previous,
        allow_scripts=data.allow_scripts, catalog_base="instruction",
    )


class GitHubImport(BaseModel):
    url: str = Field(max_length=1024)
    directory: str | None = Field(default=None, max_length=512)
    digest: str = Field(default="", pattern=r"^(?:[0-9a-f]{64})?$")
    previous: str = Field(default="", pattern=r"^(?:[0-9a-f]{64})?$")
    allow_scripts: bool = False
    auto: bool = False
    refresh: bool = False
    instructions_only: bool = False


@router.post("/github")
def github(data: GitHubImport):
    path, root = _call(github_skills.source, data.url)
    raw = _call(github_skills.archive_for, path, refresh=data.refresh)
    directory, package = _call(github_skills.extract, raw, root, data.directory,
                               instructions_only=data.instructions_only)
    if package is None:
        if data.digest:
            raise HTTPException(409, skills.STALE)
        return {"choices": directory}
    info = _call(skills.inspect_package, package)
    if info["base"] != "instruction":
        raise HTTPException(409, "GitHub 导入仅支持通用指令技能")
    source = dict(url=data.url.strip(), directory=directory, auto=data.auto,
                  instructions_only=data.instructions_only)
    if not data.digest:
        return _describe(dict(info, github=source))
    return _call(skills.install, package, data.digest, data.previous,
                 allow_scripts=data.allow_scripts, github=source, catalog_base="instruction")


@router.post("/import")
async def upload(
    request: Request,
    digest: str = "",
    previous: str = "",
    folder: bool = False,
    directory: str | None = None,
    instructions_only: bool = False,
    allow_scripts: bool = False,
):
    from starlette.concurrency import run_in_threadpool

    buf = bytearray()
    limit = 12 * 1024 * 1024 if folder else github_skills.MAX_ARCHIVE
    async for chunk in request.stream():
        if len(buf) + len(chunk) > limit:
            raise HTTPException(413, "技能包不能超过 8 MB" if folder else "ZIP 文件不能超过 24 MB")
        buf.extend(chunk)
    if folder:
        buf = await run_in_threadpool(_call, skills.pack_folder, bytes(buf))
    elif directory is not None:
        _, buf = await run_in_threadpool(_call, github_skills.extract, bytes(buf), "", directory,
                                         instructions_only=instructions_only)
        if buf is None:
            raise HTTPException(409, skills.INVALID)
    elif not digest and buf.startswith(b"PK"):
        try:
            return await run_in_threadpool(lambda: _describe(_call(skills.inspect_package, bytes(buf))))
        except HTTPException as exc:
            # Preserve signed and pinned packages byte-for-byte. Only offer
            # directory selection when the original ZIP is not a valid skill.
            if exc.detail not in (skills.INVALID, skills.UNSUPPORTED):
                raise
            try:
                choices, _ = await run_in_threadpool(
                    _call, github_skills.extract, bytes(buf), list_only=True)
            except HTTPException:
                raise exc
            return {"choices": choices}
    if not digest:
        return await run_in_threadpool(lambda: _describe(_call(skills.inspect_package, bytes(buf))))
    return await run_in_threadpool(
        lambda: _call(skills.install, bytes(buf), digest, previous, allow_scripts=allow_scripts)
    )


@router.post("/restore/{name}")
def restore(name: str, data: CatalogInstall, preview: bool = True):
    item = _call(skills.restore, name, data.previous, data.digest, preview=preview)
    return _describe(item)


@router.post("/runs")
def submit(data: Run):
    if data.conversation_id:
        return _call(skill_chat.supplement, data.model_dump())
    return _call(skill_runs.submit, data.model_dump())


@router.get("/runs/{key}")
def single(key: str):
    return _call(skill_runs.get, key)


@router.get("/runs")
def history(name: str):
    return skill_runs.history(name)


@router.post("/runs/{key}/{action}")
def change(key: str, action: Literal["cancel", "remove", "pin", "unpin"]):
    return _call(skill_runs.change, key, action)


@router.get("/runs/{key}/{role}")
def download(key: str, role: Literal["xlsx", "pptx"]):
    filename, body = _call(skill_runs.download, key, role)
    kind = "spreadsheetml.sheet" if role == "xlsx" else "presentationml.presentation"
    return Response(
        body,
        media_type="application/vnd.openxmlformats-officedocument." + kind,
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": "attachment; filename*=UTF-8''" + quote(filename, safe=""),
        },
    )


@router.post("/manage/{name}")
def manage(name: str, data: Control):
    return _call(skills.manage, name, data.digest, data.action, data.review_candidate)


@router.get("/outputs/{output_id}")
def download_script_output(output_id: str):
    try:
        filename, mime, body = script_runner.load_output(output_id)
    except ValueError as e:
        raise HTTPException(404, str(e)) from e
    return Response(
        body,
        media_type=mime,
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": "attachment; filename*=UTF-8''" + quote(filename, safe=""),
        },
    )


@router.post("/approvals/{approval_id}/approve")
def approve_script(approval_id: str, data: ScriptApprovalAction):
    # Validate existence/state before starting NDJSON stream
    req = _call(script_runner.get_approval, approval_id)
    if req["state"] != "pending":
        raise HTTPException(409, "该脚本确认请求已处理")

    context = copy_context()

    def _stream():
        q: queue.Queue = queue.Queue()

        def _worker():
            try:
                res = script_runner.approve_and_run(
                    approval_id,
                    always=data.always,
                    on_log=lambda txt: q.put({"type": "log", "log": txt}),
                )
                q.put({"type": "done", "result": res})
            except Exception as exc:
                q.put({"type": "error", "detail": str(exc)})
            finally:
                q.put(None)

        t = threading.Thread(target=context.run, args=(_worker,), daemon=True)
        t.start()
        while True:
            item = q.get()
            if item is None:
                break
            yield json.dumps(item, ensure_ascii=False) + "\n"
        t.join()

    return StreamingResponse(_stream(), media_type="application/x-ndjson")


@router.post("/approvals/{approval_id}/deny")
def deny_script(approval_id: str):
    return _call(script_runner.deny_approval, approval_id)


@router.get("/reports/{message_id}/{fmt}")
def download_report(message_id: int, fmt: Literal["xlsx", "docx", "pptx", "pdf"]):
    from ...agent import skill_exports

    report = skill_exports.load(message_id) if 0 < message_id < 2**63 else None
    if not report:
        raise HTTPException(404, "报告不存在")
    return report_response(report, fmt)


def report_response(report, fmt):
    from ...agent import skill_exports
    from .assistant import api_assistant_export_table

    if fmt == "xlsx":
        response = api_assistant_export_table(report)
    else:
        data, mime = skill_exports.render(report, fmt)
        response = Response(
            data, media_type=mime, headers={"Content-Disposition": f'attachment; filename="report.{fmt}"'}
        )
    response.headers["Cache-Control"] = "no-store"
    return response
