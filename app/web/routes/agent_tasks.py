"""Local work tables. Only explicit requests may create, edit or open a reminder."""

from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from ...agent import tasks, outcomes, reports, outcome_library
from ... import db

router = APIRouter(prefix="/api/assistant/tasks")


class Schedule(BaseModel):
    mode: Literal["ai", "local", "native"]
    day: int = Field(ge=-1, le=6, strict=True)
    time: str = Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    confirmed: bool = Field(strict=True)
    weekdays: bool = Field(default=False, strict=True)


class ReportPreference(BaseModel):
    id: int = Field(ge=1, le=2**63 - 1, strict=True)
    revision: int = Field(ge=1, le=2**63 - 1, strict=True)


class TaskSpec(BaseModel):
    report_preference: ReportPreference | None = None
    schedule: Schedule | None = None
    skill: str = Field(max_length=30)
    recipe: str = Field(default="", max_length=64)
    recipe_digest: str = Field(default="", max_length=64)
    keyword: str = Field(default="", max_length=120)
    start: str = Field(max_length=10)
    end: str = Field(default="", max_length=10)
    due: str = Field(default="", max_length=19)
    roster: str = Field(default="", max_length=26000)
    notice_id: int | None = Field(default=None, ge=1, le=2**63 - 1)


class Mutation(BaseModel):
    revision: int = Field(ge=1)
    action: str
    data: TaskSpec | None = None
    email_id: int | None = Field(default=None, ge=1)
    address: str = Field(default="", max_length=254)


@router.get("")
def list_tasks():
    return tasks.listing()


@router.get("/notice/{email_id}")
def from_notice(email_id: int):
    try:
        return tasks.notice(email_id)
    except (ValueError, OverflowError) as exc:
        raise HTTPException(400, "邮件不存在") from exc


@router.get("/preferences")
def report_preferences():
    return reports.preferences()


@router.get("/outcomes/library")
def outcome_groups(q: str = Query("", max_length=120),
                   category: Literal["all", "report", "weekly", "pinned"] = "all",
                   anchor: str = Query("", max_length=40), offset: int = Query(0, ge=0, le=2**63 - 1)):
    return outcome_library.listing(q, category, anchor, offset)


@router.get("/outcomes/report/{mid}")
def outcome_details(mid: int):
    try:
        return outcome_library.details(mid)
    except (ValueError, OverflowError) as exc:
        raise HTTPException(404, "报告不存在") from exc


@router.post("/outcomes/report/{mid}/{action}")
def change_outcome(mid: int, action: Literal["pin", "unpin", "remove"]):
    try:
        return outcome_library.change(mid, action)
    except (ValueError, OverflowError) as exc:
        raise HTTPException(404, "报告不存在") from exc


@router.get("/outcomes/preview")
def preview_outcome(key: str = Query(max_length=40)):
    try:
        return outcomes.preview(key)
    except ValueError as exc:
        raise HTTPException(404, "报告不存在") from exc


@router.get("/outcomes")
def list_outcomes(q: str = Query("", max_length=120), offset: int = Query(0, ge=0), latest: bool = False):
    return outcomes.listing(q, offset, latest)


@router.post("/outcomes/run/{key}")
def open_run(key: str):
    try:
        return dict(conversation_id=outcomes.open_run(key))
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.get("/notices")
def notices():
    with db.conn() as c:
        return [dict(r) for r in c.execute("""SELECT task_id,conversation_id,last_at,state
            FROM agent_schedules WHERE last_at IS NOT NULL
            AND state IN ('ready','waiting','failed') ORDER BY last_at DESC LIMIT 20""")]


@router.get("/{key}")
def read_task(key: str):
    try:
        return tasks.get(key)
    except ValueError as exc:
        raise HTTPException(404, "任务不存在") from exc


@router.post("")
def create_task(spec: TaskSpec):
    try:
        return tasks.create(spec.model_dump())
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/{key}")
def task_action(key: str, payload: Mutation):
    try:
        if payload.action == "cleanup":
            return tasks.prepare_cleanup(key, payload.revision)
        if payload.action == "report":
            from ...agent import reports

            return reports.generate(key, payload.revision)
        if payload.action == "draft":
            return tasks.draft(key, payload.revision, payload.address)
        if payload.action == "edit" and not payload.data:
            raise HTTPException(400, "请填写任务的主题关键词")
        return tasks.change(
            key,
            payload.revision,
            payload.action,
            data=payload.data.model_dump() if payload.data else None,
            email_id=payload.email_id,
        )
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
