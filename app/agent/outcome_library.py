"""Versioned, mailbox-local views over saved report cards and weekly runs."""

import json
from collections import Counter

from .. import db
from . import outcomes, skills


# Do not group unrelated tasks with the same display name. The date suffix of
# a scheduled report is part of its title, so each reporting period stays separate.
_INDEX = outcomes._CARDS + """
    , versions AS (
        SELECT 'report-'||mid AS key, 'report' AS kind, mid, cid, NULL AS run_id,
               at, mid AS seq, NULL AS digest, NULL AS version, json_extract(card,'$.title') AS title,
               coalesce(json_extract(card,'$.pinned'),0) AS pinned, 'ready' AS state,
               coalesce(json_extract(card,'$.series'),json_array('report', coalesce(json_extract(card,'$.watch_id'),cid),
                          json_extract(card,'$.title'))) AS family
        FROM cards WHERE json_extract(card,'$.kind')='skill_report'
        UNION ALL
        SELECT 'weekly-'||s.id, 'weekly', NULL, NULL, s.id, s.created, s.rowid, s.digest, json_extract(s.options,'$.skill_version'),
               '营销周报 · '||json_extract(s.options,'$.week'),
               coalesce(json_extract(s.options,'$.pinned'),0), s.state,
               json_array('weekly',json_extract(s.options,'$.week'))
        FROM skill_runs s WHERE s.name=? AND s.state IN ('ready','waiting')
    ), ranked AS (
        SELECT *, count(*) OVER (PARTITION BY family) AS total,
               row_number() OVER (PARTITION BY family ORDER BY at DESC,seq DESC) AS position
        FROM versions
    )
"""


def listing(keyword="", category="all", anchor="", offset=0):
    """Page the groups, or page the individual versions of one selected group."""
    if anchor:
        where = "family=(SELECT family FROM ranked WHERE key=?)"
        params = (anchor,)
    else:
        where = """instr(lower(title),lower(?))>0 AND
                   (?='all' OR kind=? OR (?='pinned' AND pinned=1))"""
        params = (keyword.strip(), category, category, category)
    # With a pinned filter show the latest *pinned* item, retaining its actual
    # position and count. Expanding the family will show all original versions.
    query = _INDEX + f"""
        , filtered AS (
            SELECT *, row_number() OVER (PARTITION BY family ORDER BY position) AS visible
            FROM ranked WHERE {where}
        )
        SELECT key,kind,mid,cid,run_id,at,title,pinned,state,total,position,digest,version FROM filtered
        WHERE (? OR visible=1)
        ORDER BY at DESC,seq DESC,key DESC LIMIT 31 OFFSET ?"""
    with db.conn(notify=False) as c:
        rows = c.execute(query, (skills.WEEKLY, *params, bool(anchor), offset)).fetchall()
        # Only compare saved Markdown on the requested page, including its next row.
        texts = {}
        if anchor and len(rows) > 1 and rows[0]["kind"] == "report":
            ids = json.dumps([row["mid"] for row in rows])
            for mid, meta in c.execute("""SELECT id,harness_meta FROM assistant_messages
                                          WHERE id IN (SELECT value FROM json_each(?))""", (ids,)):
                card = next((a for a in json.loads(meta or "{}").get("artifacts", [])
                             if a.get("kind") == "skill_report"), {})
                if card.get("markdown"):
                    texts[mid] = card["markdown"]
    items = []
    for i, row in enumerate(rows[:30]):
        item = dict(row)
        item["version"] = skills.WEEKLY_RELEASES.get(item.pop("digest"), item["version"])
        if item["mid"] in texts and i + 1 < len(rows) and rows[i + 1]["mid"] in texts:
            newer, older = (Counter(filter(None, texts[r["mid"]].split("\n"))) for r in rows[i:i + 2])
            item["delta"] = dict(added=sum((newer - older).values()), removed=sum((older - newer).values()))
        items.append(item)
    return dict(items=items, more=len(rows) > 30)


def _report(c, mid):
    record = c.execute("""SELECT harness_meta FROM assistant_messages
                          WHERE id=? AND role='assistant'""", (mid,)).fetchone()
    meta = json.loads(record[0] or "{}") if record else {}
    for card in meta.get("artifacts", []):
        if card.get("kind") == "skill_report":
            return meta, card
    raise ValueError("报告不存在")


def details(mid):
    with db.conn(notify=False) as c:
        meta, card = _report(c, mid)
        ids = card.get("scope", card.get("ids", []))
        sources = c.execute("""SELECT j.value AS id,e.subject FROM json_each(?) j
                               LEFT JOIN emails e ON e.id=j.value ORDER BY j.key LIMIT 100""",
                            (json.dumps(ids),)).fetchall()
        recipe = c.execute("SELECT json_extract(spec,'$.recipe_title') FROM agent_tasks WHERE id=?",
                           (card.get("watch_id"),)).fetchone()
    names = [ref["title"] for a in meta["artifacts"] if a.get("kind") == "skill_session"
             for ref in a.get("refs", []) if ref.get("title")]
    if recipe and recipe[0]:
        names.append(recipe[0])
    return dict(names=names, count=len(ids), sources=[dict(r) for r in sources],
                watch=bool(card.get("watch_id")))


def change(mid, action):
    # Remove only this report card. Retain chat text, other artifacts and mail.
    with db.conn() as c:
        c.execute("BEGIN IMMEDIATE")
        meta, card = _report(c, mid)
        if action == "remove":
            meta["artifacts"].remove(card)
            # A manual report can also be the latest result on a task. Clear its
            # preview and shortcuts only if they still point to this result.
            if card.get("watch_id"):
                cid = c.execute("SELECT conversation_id FROM assistant_messages WHERE id=?", (mid,)).fetchone()[0]
                c.execute("""UPDATE agent_tasks SET result=json_remove(result,'$.report')
                             WHERE id=? AND json_extract(result,'$.report.conversation_id')=?""",
                          (card["watch_id"], cid))
                for table in ("agent_schedule_history", "agent_schedules"):
                    c.execute(f"UPDATE {table} SET conversation_id=NULL WHERE task_id=? AND conversation_id=?",
                              (card["watch_id"], cid))
        elif action in ("pin", "unpin"):
            card["pinned"] = action == "pin"
        else:
            raise ValueError(skills.INVALID)
        c.execute("UPDATE assistant_messages SET harness_meta=? WHERE id=?",
                  (json.dumps(meta, ensure_ascii=False), mid))
    return {"ok": True}
