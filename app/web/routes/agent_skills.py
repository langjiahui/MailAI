"""Explicit, account-bound imports, Skill controls and downloads."""

from typing import Literal
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field

from ...agent import skills, skill_runs, skill_chat, workiq

router = APIRouter(prefix="/api/assistant/skills")


class File(BaseModel):
    name: str = Field(max_length=130)
    content: str = Field(max_length=16 * 1024 * 1024)


class Control(BaseModel):
    digest: str = Field(max_length=64)
    action: Literal["enable", "disable", "remove"]


class CatalogInstall(BaseModel):
    digest: str = Field(pattern=r"^[0-9a-f]{64}$")


class Run(BaseModel):
    name: str = Field(max_length=64)
    digest: str = Field(max_length=64)
    week: str = Field(max_length=10)
    mode: Literal["both", "excel"] = "both"
    verify: bool = False
    conversation_id: int | None = Field(default=None, gt=0)
    resume: str = Field(default="", max_length=32)
    bsms_from: str = Field(default="", max_length=10)
    bsms_to: str = Field(default="", max_length=10)
    files: dict[str, File | None] = Field(default_factory=dict, max_length=5)


def _call(fn, *args):
    try:
        return fn(*args)
    except ValueError as e:
        raise HTTPException(
            409, str(e) if any("\u4e00" <= ch <= "\u9fff" for ch in str(e)) else skills.INVALID
        ) from e


@router.get("")
def catalog():
    return skills.listing()


@router.get("/catalog")
def recommendations():
    return [workiq.manifest(name) for name in workiq.CATALOG]


@router.post("/catalog/{name}")
def install_recommendation(name: str, data: CatalogInstall):
    raw = _call(workiq.package, name, data.digest)
    # A recommendation cannot replace an existing install or turn it back on.
    return _call(skills.install, raw, data.digest, "")


@router.post("/import")
async def upload(request: Request, digest: str = "", previous: str = "", folder: bool = False):
    from starlette.concurrency import run_in_threadpool

    buf = bytearray()
    limit = 12 * 1024 * 1024 if folder else skills.LIMIT
    async for chunk in request.stream():
        if len(buf) + len(chunk) > limit:
            raise HTTPException(413, "技能包不能超过 8 MB")
        buf.extend(chunk)
    if folder:
        buf = await run_in_threadpool(_call, skills.pack_folder, bytes(buf))
    if not digest:
        return await run_in_threadpool(_call, skills.inspect_package, bytes(buf))
    return await run_in_threadpool(_call, skills.install, bytes(buf), digest, previous)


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
    return _call(skills.manage, name, data.digest, data.action)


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
