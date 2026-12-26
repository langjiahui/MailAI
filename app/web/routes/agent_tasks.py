"""Local work tables. Only explicit requests may create, edit or open a reminder."""

from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from ...agent import tasks, outcomes, reports, outcome_library
from ... import db
from ..schemas import CollectionRef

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
    deadline: str = Field(default="", max_length=19)
    origin_mid: int | None = Field(default=None, ge=1, le=2**63 - 1, strict=True)
    origin_mail_id: int | None = Field(default=None, ge=1, le=2**63 - 1, strict=True)
    roster: str = Field(default="", max_length=26000)
    materials: list[str] = Field(default_factory=list, max_length=12)
    notice_id: int | None = Field(default=None, ge=1, le=2**63 - 1)


class Preview(TaskSpec):
    ids: list[int] = Field(default_factory=list, max_length=100)


class Mutation(BaseModel):
    revision: int = Field(ge=1)
    action: str
    data: TaskSpec | None = None
    email_id: int | None = Field(default=None, ge=1)
    address: str = Field(default="", max_length=254)
    language: Literal["zh-CN", "en"] = "zh-CN"


@router.get("")
def list_tasks():
    return tasks.listing()


@router.get("/links")
def task_links():
    """Account-local progress for the original message, without rosters or task contents."""
    links = []
    for row in tasks.listing():
        spec = row["spec"]
        mail_id = spec.get("notice_id") or spec.get("origin_mail_id")
        answer = spec.get("origin_mid")
        if mail_id or answer:
            links.append(dict(
                id=row["id"], mail_id=mail_id, answer=answer, state=row["state"],
                checklist=bool(spec.get("materials")), keyword=spec["keyword"], counts=row["counts"],
                due=row["due"], checking=row["dirty"] or row["partial"] or row["pending"],
            ))
    return links


@router.post("/preview")
def preview_scope(payload: Preview):
    try:
        return tasks.preview_scope(payload.model_dump())
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/collection-review")
def review_collection(payload: CollectionRef):
    try:
        tasks.validate_collection_ref(payload.model_dump())
    except ValueError:
        return {"current": False}
    return {"current": True}


@router.get("/notice/{email_id}")
def from_notice(email_id: int):
    try:
        return tasks.notice(email_id)
    except (ValueError, OverflowError) as exc:
        raise HTTPException(400, "邮件不存在") from exc


@router.get("/preferences")
def report_preferences():
    return reports.preferences()


class SaveTableOutcome(BaseModel):
    markdown: str = Field(default='',max_length=100000)
    restore: bool = False
    parent_mid: int | None = Field(default=None,gt=0,lt=2**63)

    title: str = Field(default="小邮汇总表", max_length=120)
    headers: list[str] = Field(default_factory=list, max_length=12)
    rows: list[list[str]] = Field(default_factory=list, max_length=80)
    ids: list[int] = Field(default_factory=list, max_length=60)


@router.post("/outcomes/save-table")
def save_table_outcome(payload: SaveTableOutcome):
    title = payload.title.strip()[:80] or "小邮汇总表"
    if payload.markdown.strip() or (payload.parent_mid and payload.restore):
        text=payload.markdown.strip()
        with db.conn() as c:
            c.execute("BEGIN IMMEDIATE")
            series=None
            if payload.parent_mid:
                try:
                    _,parent=outcome_library._report(c,payload.parent_mid)
                except ValueError as exc:
                    raise HTTPException(409,str(exc))
                title=parent['title']
                series=parent.get('series') or c.execute(
                    "SELECT json_array('report',coalesce(?,conversation_id),?) FROM assistant_messages WHERE id=?",
                    (parent.get('watch_id'),title,payload.parent_mid)).fetchone()[0]
            ids=list(dict.fromkeys(i for i in payload.ids if 0<i<2**63))
            rows=[[str(i+1),text[i:i+400],""] for i in range(0,len(text),400)]
            card=dict(kind='skill_report',inline=True,title=title,headers=['位置','内容','原信 ID'],rows=rows,
                      ids=ids,scope=ids,markdown=text,series=series,parent_mid=payload.parent_mid)
            if payload.restore and payload.parent_mid:
                card={k:parent[k] for k in ('title','kind','headers','rows','scope','ids','markdown','inline','saved_table') if k in parent}
                card.update(series=series,parent_mid=payload.parent_mid)
                text=c.execute('SELECT content FROM assistant_messages WHERE id=?',(payload.parent_mid,)).fetchone()[0]
            cid=outcomes.save(c,card,text)
            mid=c.execute('SELECT id FROM assistant_messages WHERE conversation_id=?',(cid,)).fetchone()[0]
        return dict(ok=True,conversation_id=cid,mid=mid,title=title)
    headers = payload.headers
    rows = payload.rows
    if any(len(row) != len(headers) for row in rows):
        raise HTTPException(400, "表格格式无效")
    cells = [*headers, *(value for row in rows for value in row)]
    if any(len(value) > 32766 for value in cells) or sum(map(len, cells)) > 400000:
        raise HTTPException(400, "表格过大，请缩小范围后重试")
    if not headers or not rows:
        raise HTTPException(400, "表格内容为空")
    ids = list(dict.fromkeys(int(i) for i in payload.ids if isinstance(i, int) and i > 0))[:60]
    card = dict(
        kind="skill_report",
        title=title,
        saved_table=True,
        headers=[*headers, "原信 ID"],
        rows=[[*r, ""] for r in rows],
        ids=ids,
        scope=ids,
    )
    summary = f"已保存汇总表「{title}」（共 {len(rows)} 行）。"
    with db.conn() as c:
        cid = outcomes.save(c, card, summary)
        mid = c.execute("SELECT id FROM assistant_messages WHERE conversation_id=? ORDER BY id LIMIT 1",
                        (cid,)).fetchone()[0]
    return dict(ok=True, conversation_id=cid, mid=mid, title=title)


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
            return tasks.draft(key, payload.revision, payload.address, language=payload.language)
        if payload.action == "edit" and not payload.data:
            raise HTTPException(400, "请填写任务的主题关键词")
        return tasks.change(
            key,
            payload.revision,
            payload.action,
            data=payload.data.model_dump(
                exclude={"materials", "deadline"} - payload.data.model_fields_set
            ) if payload.data else None,
            email_id=payload.email_id,
        )
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
