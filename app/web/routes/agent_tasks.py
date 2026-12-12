"""Local work tables. Only explicit requests may create, edit or open a reminder."""

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from ...agent import tasks

router = APIRouter(prefix="/api/assistant/tasks")


class TaskSpec(BaseModel):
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
