"""Account-local report index. Keep the conversation as the single copy of a report."""

import json
from datetime import datetime

from .. import db
from . import skills

NAMES = {"weekly": "工作周报", "project": "项目进展", "quotes": "报价对比",
         "collection": "材料收集", "cleanup": "未读通知", "unread": "未读邮件统计"}


def title(spec):
    return " · ".join(filter(None, (spec.get("recipe_title") or NAMES[spec["skill"]], spec["keyword"])))


def artifact(task, rows, points, label=None):
    ids = [row["email_id"] for row in rows]
    return dict(kind="skill_report", title=label or title(task["spec"]), headers=["结论", "原信 ID"],
                rows=[[p["text"], ", ".join(map(str, p["ids"]))] for p in points],
                ids=list(dict.fromkeys(i for point in points for i in point["ids"])),
                watch_id=task["id"], scope=ids)


def save(c, card, content):
    """Commit the result, its chat and the scheduler receipt in one transaction."""
    at = datetime.now().isoformat(timespec="seconds")
    cid = c.execute("INSERT INTO assistant_conversations(title,created_at,updated_at) VALUES(?,?,?)",
                    (card["title"][:60], at, at)).lastrowid
    c.execute("""INSERT INTO assistant_messages(conversation_id,role,content,sources,harness_meta,created_at)
                 VALUES(?,'assistant',?,'[]',?,?)""",
              (cid, content, json.dumps(dict(artifacts=[card]), ensure_ascii=False), at))
    return cid


def weekly_card(run_id, week, digest):
    return dict(kind="skill_chat", name=skills.WEEKLY, digest=digest,
                title=f"营销周报 · {week}", run_id=run_id)


# Only resume a weekly result in an existing thread when its last message
# still points to this exact run. An older revision may share a chat with a
# newer supplement. Reopening it must not direct follow-ups to that supplement.
_CARDS = """
    WITH cards AS (
        SELECT m.conversation_id cid, m.id mid, m.created_at at, a.value card
        FROM assistant_messages m JOIN assistant_conversations v ON v.id=m.conversation_id,
             json_each(CASE WHEN json_valid(m.harness_meta) THEN m.harness_meta ELSE '{}' END,'$.artifacts') a
        WHERE m.role='assistant' AND a.type='object'
    ), resumable AS (
        SELECT c.cid,c.mid,json_extract(c.card,'$.run_id') run_id
        FROM cards c JOIN cards last ON last.mid=(
            SELECT max(m.id) FROM assistant_messages m WHERE m.conversation_id=c.cid)
        WHERE json_extract(c.card,'$.kind')='skill_chat' AND NOT coalesce(json_extract(c.card,'$.compact'),0)
          AND json_extract(last.card,'$.run_id')=json_extract(c.card,'$.run_id')
    )
"""


def listing(keyword="", offset=0, latest=False):
    with db.conn() as c:
        rows = c.execute(_CARDS + """
            , items AS (
                SELECT cid,mid,at,json_extract(card,'$.title') title, 'report' kind,
                       NULL run_id,0 pinned,'ready' state
                FROM cards WHERE json_extract(card,'$.kind')='skill_report'
                UNION ALL
                SELECT c.cid,c.mid,s.created,'营销周报 · '||json_extract(s.options,'$.week'),'weekly',
                       s.id,coalesce(json_extract(s.options,'$.pinned'),0),s.state
                FROM skill_runs s LEFT JOIN resumable c ON c.mid=(
                    SELECT max(mid) FROM resumable WHERE run_id=s.id)
                WHERE s.name=? AND s.state IN ('ready','waiting')
            )
            SELECT * FROM items WHERE instr(lower(title),lower(?))>0
            ORDER BY CASE WHEN ? THEN 0 ELSE pinned END DESC,at DESC,mid DESC,run_id DESC LIMIT 31 OFFSET ?
        """, (skills.WEEKLY, keyword.strip(), latest, offset)).fetchall()
    return dict(items=[dict(r) for r in rows[:30]], more=len(rows)>30)


def open_run(key):
    with db.conn() as c:
        c.execute("BEGIN IMMEDIATE")
        row = c.execute("""SELECT json_extract(options,'$.week'),digest FROM skill_runs
                           WHERE id=? AND name=? AND state IN ('ready','waiting')""",
                        (key, skills.WEEKLY)).fetchone()
        if not row:
            raise ValueError("运行记录不存在")
        return resume_weekly(c, key, row[0], row[1])


def resume_weekly(c, key, week, digest):
    found = c.execute(_CARDS + "SELECT cid FROM resumable WHERE run_id=? ORDER BY mid DESC LIMIT 1",
                      (key,)).fetchone()
    if found:
        return found[0]
    card = weekly_card(key, week, digest)
    return save(c, card, card["title"])


def preview(key):
    """Bounded, local comparison. Re-read the selected record in the active account."""
    kind, _, ref = key.partition("-")
    with db.conn(notify=False) as c:
        if kind == "weekly" and ref:
            row = c.execute("""SELECT result FROM skill_runs WHERE name=? AND id=?
                               AND state IN ('ready','waiting')""", (skills.WEEKLY, ref)).fetchone()
            if row:
                data = json.loads(row[0])
                notes = data.get("notes", {})
                return dict(excerpt=True, text=(notes.get("briefing") or notes.get("readiness") or data.get("message", ""))[:4000])
        if kind == "report" and ref.isdecimal() and 0 < int(ref) < 2**63:
            row = c.execute("""SELECT harness_meta,content FROM assistant_messages
                               WHERE id=? AND role='assistant'""", (int(ref),)).fetchone()
            if row:
                for card in json.loads(row[0] or "{}").get("artifacts", []):
                    if card.get("kind") == "skill_report":
                        if card.get('markdown'):
                            return dict(text=card['markdown'])
                        # Older table saves only carried the generated receipt.
                        if card.get("saved_table") or ((row[1] or "").startswith("已保存汇总表「")
                                                       and card.get("headers", [])[-1:] == ["原信 ID"]):
                            headers = card["headers"][:-1]
                            rows = [cells[:-1] for cells in card["rows"]]
                            text = "\n".join("\t".join(values) for values in [headers, *rows])
                            return dict(text=text, table=dict(headers=headers, rows=rows))
                        return dict(excerpt=True, text="\n".join(" · ".join(cell for cell in cells[:-1] if cell)
                                                   for cells in card["rows"])[:4000])
    raise ValueError("报告不存在")
