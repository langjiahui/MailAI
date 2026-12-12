"""Commit a reviewed subset and its durable receipt in the same account transaction."""

import json
import time
import uuid
from datetime import date

from .. import db, assistant_actions, triage_rules


def stamp(artifact):
    if artifact.get("kind") in ("action_batch", "triage_rule"):
        artifact.update(proposal_id=uuid.uuid4().hex, expires_at=int(time.time()) + 86400)
    return artifact


def confirm(payload):
    message_id, key = payload.get("message_id"), payload.get("proposal_id")
    ids = payload.get("email_ids", [])
    if (
        type(message_id) is not int
        or not isinstance(key, str)
        or not key
        or not isinstance(ids, list)
        or any(type(n) is not int for n in ids)
        or len(set(ids)) != len(ids)
    ):
        raise ValueError("Invalid proposal selection")
    with db.conn() as c:
        c.execute("BEGIN IMMEDIATE")
        row = c.execute(
            "SELECT harness_meta FROM assistant_messages WHERE id=? AND role='assistant'", (message_id,)
        ).fetchone()
        meta = json.loads(row[0] or "{}") if row else {}
        item = next((a for a in meta.get("artifacts", []) if a.get("proposal_id") == key), None)
        if not item:
            raise ValueError("Proposal unavailable")
        if item.get("receipt"):
            if ids != item["receipt"]["email_ids"]:
                raise ValueError("Selection changed after confirmation")
            return item["receipt"]
        if time.time() >= item["expires_at"]:
            raise ValueError("Proposal expired")
        if (
            item.get("task_id")
            and not c.execute(
                "SELECT 1 FROM agent_tasks WHERE id=? AND revision=? AND state='active' AND dirty=0",
                (item["task_id"], item["task_revision"]),
            ).fetchone()
        ):
            raise ValueError("Task changed")
        receipt = dict(ok=True, email_ids=ids, count=0, skipped=[], applied=[], unavailable=[])
        if item["kind"] == "triage_rule" and not ids:
            action = "create_triage_rule"
            saved = triage_rules.save_rule(
                dict(name=item["name"], conditions=item["conditions"], actions=item["actions"], enabled=True),
                connection=c,
            )
            receipt.update(count=1, rule_id=saved["id"])
        elif item["kind"] == "action_batch" and ids:
            action = item["action"]
            targets = {v["id"]: v for v in item["items"]}
            if not set(ids) <= targets.keys():
                raise ValueError("Outside proposed selection")
            active = []
            for eid in ids:
                email = c.execute(
                    "SELECT subject,from_addr,message_id,status FROM emails WHERE id=? AND remote_missing=0",
                    (eid,),
                ).fetchone()
                if not email or list(email) != targets[eid]["snapshot"]:
                    receipt["unavailable"].append(eid)
                else:
                    active.append(eid)
            if action == "create_todo":
                deadline = item.get("deadline") or None
                if deadline:
                    deadline = date.fromisoformat(deadline).isoformat()
                for eid in active:
                    title = item["title"] or targets[eid]["subject"]
                    created = db.add_todos(
                        eid, [dict(title=title, deadline=deadline)], user_edited=True, connection=c
                    )
                    receipt["applied" if created else "skipped"].append(eid)
            elif action == "archive_batch":
                receipt["applied"] = assistant_actions.mark_done(c, active)
            elif action == "mark_read":
                _, rows = db.queue_seen_sync(active, True, connection=c)
                receipt["applied"] = [r["id"] for r in rows]
            else:
                raise ValueError("Invalid proposal action")
            receipt["count"] = len(receipt["applied"])
        else:
            raise ValueError("Invalid proposal selection")
        item["receipt"] = receipt
        db.add_audit_log(
            None,
            action="assistant_" + action,
            actor="assistant_confirmed",
            meta=dict(receipt, proposal_id=key),
            connection=c,
        )
        c.execute(
            "UPDATE assistant_messages SET harness_meta=? WHERE id=?",
            (json.dumps(meta, ensure_ascii=False), message_id),
        )
        return receipt
