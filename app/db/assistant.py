"""小邮助手会话存储与 AI 分析结果缓存。"""
import json
from datetime import datetime

from .core import conn
from .emails import get_email


def get_ai_analysis_cache(cache_key: str) -> dict | None:
    """Return one reusable model result; corrupt cache entries fail closed."""
    with conn() as c:
        row = c.execute(
            "SELECT result FROM ai_analysis_cache WHERE cache_key=?", (cache_key,)
        ).fetchone()
    if not row:
        return None
    try:
        value = json.loads(row["result"])
        return value if isinstance(value, dict) else None
    except (TypeError, ValueError):
        return None


def save_ai_analysis_cache(cache_key: str, kind: str, model: str, result: dict):
    with conn() as c:
        c.execute(
            "INSERT INTO ai_analysis_cache(cache_key,kind,model,result,created_at) VALUES(?,?,?,?,?) "
            "ON CONFLICT(cache_key) DO UPDATE SET result=excluded.result,created_at=excluded.created_at",
            (cache_key, kind, model, json.dumps(result, ensure_ascii=False),
             datetime.now().isoformat(timespec="seconds")),
        )


def create_assistant_conversation(title: str) -> int:
    now = datetime.now().isoformat(timespec="seconds")
    with conn() as c:
        cur = c.execute("INSERT INTO assistant_conversations(title,created_at,updated_at) VALUES(?,?,?)",
                        ((title or "新对话")[:60], now, now))
        return cur.lastrowid


def set_assistant_alert_context(conversation_id: int, ids):
    with conn() as c:
        c.execute('UPDATE assistant_conversations SET alert_email_ids=? WHERE id=?',
                  (json.dumps(list(dict.fromkeys(ids or []))[:20]), conversation_id))


def assistant_alert_context(conversation_id: int, messages) -> dict:
    from ..mail_assistant import needs_risk_attention
    with conn() as c:
        row = c.execute('SELECT alert_email_ids FROM assistant_conversations WHERE id=?', (conversation_id,)).fetchone()
    ids = json.loads(row['alert_email_ids'] or '[]') if row else []
    # Recognize previously generated reminder analyses without touching user chats.
    if not ids and messages and messages[0]['content'].startswith('请只分析这次提醒的新增邮件（共') \
            and sum(m['role'] == 'user' for m in messages) == 1:
        ids = list(dict.fromkeys(s['id'] for m in messages for s in m.get('sources', []) if s.get('id')))[:20]
    pending = []
    for email_id in ids:
        email = get_email(email_id)
        if email and needs_risk_attention(email):
            pending.append(email_id)
    return {'alert_email_ids': ids, 'pending_alert_ids': pending}


def add_assistant_message(conversation_id: int, role: str, content: str, sources: list | None = None, images=None, harness_meta: dict | None = None):
    now = datetime.now().isoformat(timespec="seconds")
    meta_json = json.dumps(harness_meta, ensure_ascii=False) if harness_meta else ""
    with conn() as c:
        cur = c.execute("INSERT INTO assistant_messages(conversation_id,role,content,sources,harness_meta,created_at) VALUES(?,?,?,?,?,?)",
                  (conversation_id, role, content, json.dumps(sources or [], ensure_ascii=False), meta_json, now))
        message_id = cur.lastrowid
        for image in images or []:
            c.execute("INSERT INTO assistant_images(message_id,mime,payload,thumbnail) VALUES(?,?,?,?)",
                      (message_id, image['history_mime'], image['history_data'], image['thumbnail']))
        c.execute("UPDATE assistant_conversations SET updated_at=? WHERE id=?", (now, conversation_id))
        return message_id


def list_assistant_conversations(limit: int = 50):
    with conn() as c:
        return [dict(r) for r in c.execute(
            """SELECT c.*,
                      COUNT(m.id) AS message_count,
                      EXISTS(
                          SELECT 1 FROM assistant_messages am
                          WHERE am.conversation_id=c.id AND am.harness_meta LIKE '%"skill_report"%'
                      ) AS has_report,
                      EXISTS(
                          SELECT 1 FROM assistant_mail_context mc
                          WHERE mc.conversation_id=c.id
                      ) AS has_mail
               FROM assistant_conversations c
               LEFT JOIN assistant_messages m ON m.conversation_id=c.id
               GROUP BY c.id
               ORDER BY c.updated_at DESC LIMIT ?""",
            (max(1, min(limit, 100)),),
        ).fetchall()]


def delete_assistant_conversation(conversation_id: int) -> bool:
    with conn() as c:
        exists = c.execute("SELECT 1 FROM assistant_conversations WHERE id=?", (conversation_id,)).fetchone()
        if not exists:
            return False
        c.execute(
            "DELETE FROM assistant_images WHERE message_id IN (SELECT id FROM assistant_messages WHERE conversation_id=?)",
            (conversation_id,),
        )
        c.execute("DELETE FROM assistant_messages WHERE conversation_id=?", (conversation_id,))
        for table in ("assistant_mail_context", "assistant_attachment_refs", "assistant_search_runs"):
            try:
                c.execute(f"DELETE FROM {table} WHERE conversation_id=?", (conversation_id,))
            except Exception:
                pass
        c.execute("DELETE FROM assistant_conversations WHERE id=?", (conversation_id,))
        return True


def get_assistant_messages(conversation_id: int):
    from ..llm.output import has_tool_markup, visible_text
    with conn() as c:
        rows = [dict(r) for r in c.execute(
            "SELECT * FROM assistant_messages WHERE conversation_id=? ORDER BY id", (conversation_id,)
        ).fetchall()]
        images = c.execute("SELECT i.id,i.message_id FROM assistant_images i JOIN assistant_messages m "
                           "ON m.id=i.message_id WHERE m.conversation_id=? ORDER BY i.id", (conversation_id,)).fetchall()
    by_message = {}
    for image in images:
        path = f"/api/assistant/images/{image['id']}"
        by_message.setdefault(image['message_id'], []).append({'url': path, 'thumbnail_url': path + '?thumbnail=true'})
    for row in rows:
        if row["role"] == "assistant" and has_tool_markup(row["content"]):
            row["content"] = visible_text(row["content"]).strip() or "这次查证未生成有效答复，请重新提问。"
        row['images'] = by_message.get(row['id'], [])
        try:
            row["sources"] = json.loads(row.get("sources") or "[]")
        except json.JSONDecodeError:
            row["sources"] = []
        raw_meta = row.pop("harness_meta", "") or ""
        if raw_meta:
            try:
                parsed_meta = json.loads(raw_meta)
                if isinstance(parsed_meta, dict):
                    if parsed_meta.get("mail_plan_token"):
                        row["mail_plan_token"] = parsed_meta["mail_plan_token"]
                    if parsed_meta.get("tool_steps"):
                        row["tool_steps"] = parsed_meta["tool_steps"]
                    if parsed_meta.get("artifacts"):
                        row["artifacts"] = [dict(a, message_id=row["id"]) for a in parsed_meta["artifacts"]]
                    if parsed_meta.get("suggested_actions"):
                        row["suggested_actions"] = parsed_meta["suggested_actions"]
            except json.JSONDecodeError:
                pass
    return rows


def get_assistant_image(image_id: int, thumbnail=False):
    # Select only the requested representation, never all image BLOBs in a chat.
    column = 'thumbnail' if thumbnail else 'payload'
    with conn() as c:
        row = c.execute(f"SELECT mime,{column} AS data FROM assistant_images WHERE id=?", (image_id,)).fetchone()
    return dict(row) if row else None


def assistant_conversation_exists(conversation_id: int) -> bool:
    with conn() as c:
        return c.execute("SELECT 1 FROM assistant_conversations WHERE id=?", (conversation_id,)).fetchone() is not None


def set_assistant_attachment_refs(conversation_id, refs):
    # References are account-local; callers validate digests before writing.
    clean = [{key:r[key] for key in ('email_id','index','digest')} for r in refs]
    with conn() as c:
        c.execute('INSERT INTO assistant_document_refs(conversation_id,refs) VALUES(?,?) '
                  'ON CONFLICT(conversation_id) DO UPDATE SET refs=excluded.refs',
                  (conversation_id, json.dumps(clean)))


def get_assistant_attachment_refs(conversation_id):
    with conn() as c:
        row = c.execute('SELECT refs FROM assistant_document_refs WHERE conversation_id=?', (conversation_id,)).fetchone()
    try:
        refs = json.loads(row['refs'] or '[]') if row else []
        if not isinstance(refs,list):
            return []
        clean = []
        for ref in refs[:24]:
            if not isinstance(ref,dict):
                continue
            email_id,index,digest = ref.get('email_id'),ref.get('index'),ref.get('digest')
            if (type(email_id) is int and email_id>0 and type(index) is int and index>=0
                    and isinstance(digest,str) and len(digest)==64
                    and all(char in '0123456789abcdef' for char in digest)):
                clean.append({'email_id':email_id,'index':index,'digest':digest})
        return clean
    except (ValueError,TypeError):
        return []


def set_assistant_mail_context(conversation_id, context):
    with conn() as c:
        if not context:
            c.execute('DELETE FROM assistant_mail_context WHERE conversation_id=?', (conversation_id,))
        else:
            c.execute('INSERT INTO assistant_mail_context(conversation_id,email_id,excluded) VALUES(?,?,?) '
                      'ON CONFLICT(conversation_id) DO UPDATE SET email_id=excluded.email_id,excluded=excluded.excluded',
                      (conversation_id, context['email_id'], json.dumps({'excluded':context.get('excluded') or [], 'pinned':bool(context.get('pinned'))})))


def latest_assistant_mail_conversation(email_id):
    """Only a saved single-message conversation can follow the reader."""
    with conn() as c:
        row = c.execute("""SELECT c.id, c.title FROM assistant_mail_context mc
                           JOIN assistant_conversations c ON c.id=mc.conversation_id
                           WHERE mc.email_id=? AND EXISTS (
                               SELECT 1 FROM assistant_messages m WHERE m.conversation_id=c.id)
                           ORDER BY c.updated_at DESC, c.id DESC LIMIT 1""", (email_id,)).fetchone()
    return dict(row) if row else None


def get_assistant_mail_context(conversation_id):
    with conn() as c:
        row = c.execute('SELECT email_id,excluded FROM assistant_mail_context WHERE conversation_id=?', (conversation_id,)).fetchone()
    if not row:
        return None
    try:
        stored = json.loads(row['excluded'])
        values = stored.get('excluded') if isinstance(stored,dict) else stored
        return {'email_id':row['email_id'], 'excluded':[i for i in values if type(i) is int and i >= 0][:200],
                'pinned':stored.get('pinned') is True if isinstance(stored,dict) else False} if isinstance(values,list) else None
    except (ValueError,TypeError):
        return None
