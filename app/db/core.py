"""连接管理、Schema 与迁移。每个操作独立连接，线程安全。"""
import json
import os
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime

from .. import config

_init_locks = {}
_init_locks_guard = threading.Lock()

LEGACY_ACCEPTED = """status='sent' AND instr(result,'邮件已被服务器接受，但本地记录更新失败')>0
    AND json_extract(result,'$.ok')=1 AND json_extract(result,'$.sent_record_id') IS NOT NULL"""

SCHEMA = """
CREATE TABLE IF NOT EXISTS mailbox_sequence (id INTEGER PRIMARY KEY, value INTEGER DEFAULT 0);
INSERT OR IGNORE INTO mailbox_sequence VALUES(1,0);
CREATE TABLE IF NOT EXISTS outbox (
    token TEXT PRIMARY KEY, payload TEXT NOT NULL, status TEXT NOT NULL,
    due_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    result TEXT DEFAULT '{}', error TEXT DEFAULT '', warning_acknowledged INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_outbox_status_due ON outbox(status,due_at);
CREATE TABLE IF NOT EXISTS sent_archive_jobs (
    token TEXT PRIMARY KEY, record_id INTEGER NOT NULL, raw BLOB NOT NULL,
    due_at REAL NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sent_archive_due ON sent_archive_jobs(due_at);
CREATE TABLE IF NOT EXISTS assistant_desk (
    token TEXT PRIMARY KEY, created INTEGER NOT NULL, data TEXT NOT NULL, result TEXT
);
CREATE TABLE IF NOT EXISTS collaboration_styles (address TEXT PRIMARY KEY, style TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS assistant_reviews (
    token TEXT PRIMARY KEY, created INTEGER NOT NULL, data TEXT NOT NULL, result TEXT
);
CREATE TABLE IF NOT EXISTS assistant_versions (
    family TEXT PRIMARY KEY, data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_meetings (
    event_id INTEGER PRIMARY KEY, data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_cases (
    id INTEGER PRIMARY KEY, data TEXT NOT NULL, revision INTEGER NOT NULL, updated TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_case_cards (
    token TEXT PRIMARY KEY, data TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL,
    updated INTEGER NOT NULL, result TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_case_queue ON assistant_case_cards(state, updated);
CREATE TABLE IF NOT EXISTS assistant_followups (
    email_id INTEGER PRIMARY KEY, subject TEXT NOT NULL, sender TEXT NOT NULL, identity TEXT NOT NULL,
    goal TEXT NOT NULL, deadline TEXT NOT NULL, interval_days INTEGER NOT NULL, state TEXT NOT NULL,
    revision INTEGER NOT NULL, cursor INTEGER NOT NULL, notified TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_follow_events (
    email_id INTEGER NOT NULL, reply_id INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(email_id,reply_id)
);
CREATE TABLE IF NOT EXISTS assistant_work_cards (
    token TEXT PRIMARY KEY, created INTEGER NOT NULL, data TEXT NOT NULL, used INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_mail_plans (
    token TEXT PRIMARY KEY, state TEXT NOT NULL, data TEXT NOT NULL, updated REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_folder_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT, sender TEXT NOT NULL, keyword TEXT NOT NULL,
    target TEXT NOT NULL, enabled INTEGER DEFAULT 1, hits INTEGER DEFAULT 0,
    UNIQUE(sender,keyword,target)
);
CREATE TABLE IF NOT EXISTS undo_operations (
    token TEXT PRIMARY KEY, payload TEXT NOT NULL, created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL, used INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS emails (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uid INTEGER NOT NULL,
    folder TEXT NOT NULL DEFAULT 'INBOX',
    message_id TEXT,
    in_reply_to TEXT,
    references_header TEXT,
    thread_id TEXT,
    thread_summary TEXT,
    sender_profile_id INTEGER,
    subject TEXT,
    from_addr TEXT,
    from_name TEXT,
    to_addr TEXT,
    recipient_names TEXT DEFAULT '{}',
    cc_addr TEXT,
    date TEXT,
    snippet TEXT,
    body_text TEXT,
    body_html TEXT,
    urls TEXT DEFAULT '[]',
    attachments TEXT DEFAULT '[]',
    attachment_analysis TEXT DEFAULT '[]',
    auth TEXT DEFAULT '{}',
    score INTEGER DEFAULT 0,
    verdict TEXT DEFAULT 'clean',          -- clean / suspicious / phishing
    findings TEXT DEFAULT '[]',            -- 规则命中的证据
    spam_score INTEGER DEFAULT 0,
    category TEXT,                         -- LLM 分类
    priority TEXT,                         -- 高/中/低
    summary TEXT,
    llm_phishing INTEGER,                  -- LLM 复核结论 0/1
    llm_reasons TEXT DEFAULT '[]',
    status TEXT DEFAULT 'inbox',           -- inbox / quarantine / spam
    reviewed INTEGER DEFAULT 0,
    feedback TEXT,                         -- fp 误报 / fn 漏报
    feedback_note TEXT,
    url_chain TEXT DEFAULT '[]',           -- URL 跳转链
    final_landing_domain TEXT,
    final_landing_ip TEXT,
    review_source TEXT,                    -- rule / llm / feedback_adjust
    recommended_status TEXT DEFAULT 'inbox', -- 检测建议 inbox / quarantine / spam
    action_mode TEXT DEFAULT 'auto',       -- observe / review / auto
    action_taken INTEGER DEFAULT 0,
    action_reason TEXT,
    is_read INTEGER DEFAULT 0,
    is_starred INTEGER DEFAULT 0,
    is_favorite INTEGER DEFAULT 0,
    is_local_archive INTEGER DEFAULT 0,
    cleanup_hold TEXT DEFAULT '',
    imap_flags TEXT DEFAULT '[]',
    remote_missing INTEGER DEFAULT 0,
    pending_action TEXT DEFAULT '',
    pending_target TEXT DEFAULT '',
    pending_target_uid INTEGER,
    pending_due_at TEXT,
    pending_attempts INTEGER DEFAULT 0,
    pending_error TEXT DEFAULT '',
    raw_path TEXT,
    processing_complete INTEGER DEFAULT 1,
    created_at TEXT,
    UNIQUE(folder, uid)
);
CREATE TABLE IF NOT EXISTS mail_enrichment_jobs (
    email_id INTEGER PRIMARY KEY REFERENCES emails(id) ON DELETE CASCADE,
    analyze INTEGER NOT NULL,
    summarize INTEGER NOT NULL,
    fresh INTEGER NOT NULL,
    due_at REAL NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    claim TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_mail_enrichment_due ON mail_enrichment_jobs(fresh DESC,due_at,email_id);
CREATE TABLE IF NOT EXISTS seen_sync_jobs (
    email_id INTEGER PRIMARY KEY REFERENCES emails(id) ON DELETE CASCADE,
    desired_value INTEGER NOT NULL,
    generation INTEGER NOT NULL DEFAULT 1,
    attempts INTEGER NOT NULL DEFAULT 0,
    due_at TEXT NOT NULL,
    last_error TEXT DEFAULT '',
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS trash_tombstones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account TEXT NOT NULL, host TEXT NOT NULL,
    folder TEXT NOT NULL, uid INTEGER NOT NULL, uid_validity INTEGER NOT NULL DEFAULT 0,
    raw_digest TEXT NOT NULL DEFAULT '', content_digest TEXT NOT NULL DEFAULT '', raw_path TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
    due_at REAL NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '',
    cleanup_error TEXT NOT NULL DEFAULT '', created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trash_tombstone_identity ON trash_tombstones(account,host,folder,uid,uid_validity);
CREATE INDEX IF NOT EXISTS idx_trash_tombstone_digest ON trash_tombstones(account,host,raw_digest);
CREATE INDEX IF NOT EXISTS idx_trash_tombstone_content ON trash_tombstones(account,host,content_digest);
CREATE INDEX IF NOT EXISTS idx_trash_tombstone_due ON trash_tombstones(account,host,state,due_at,id);
CREATE TABLE IF NOT EXISTS trash_notice_ack (
    tombstone_id INTEGER PRIMARY KEY,
    acknowledged_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_seen_sync_jobs_due ON seen_sync_jobs(due_at);
CREATE TABLE IF NOT EXISTS mail_action_decisions (
    action_key TEXT PRIMARY KEY,
    email_id INTEGER NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
    state TEXT NOT NULL,
    until_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS todos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email_id INTEGER REFERENCES emails(id),
    title TEXT NOT NULL,
    deadline TEXT,
    status TEXT DEFAULT 'open',            -- open / done
    created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_todos_status_id ON todos(status,id DESC);
CREATE INDEX IF NOT EXISTS idx_todos_email ON todos(email_id);
CREATE INDEX IF NOT EXISTS idx_emails_visible_date ON emails(remote_missing,date DESC,id DESC);
CREATE TABLE IF NOT EXISTS sync_state (
    folder TEXT PRIMARY KEY,
    last_uid INTEGER DEFAULT 0,
    history_uid INTEGER,
    uid_validity INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sync_jobs (
    job_key TEXT PRIMARY KEY,
    operation TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    total INTEGER DEFAULT 0,
    processed INTEGER DEFAULT 0,
    message TEXT DEFAULT '',
    error TEXT DEFAULT '',
    folder TEXT NOT NULL DEFAULT '',
    folder_limit INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT
);
-- Only copies which used to belong to a server folder need re-identification.
CREATE TABLE IF NOT EXISTS mail_relink_pending (
    email_id INTEGER PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS mail_fetch_retries (
    folder TEXT NOT NULL,
    uid INTEGER NOT NULL,
    uid_validity INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    due_at REAL NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '',
    size INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(folder, uid)
);
CREATE INDEX IF NOT EXISTS idx_mail_fetch_retries_due ON mail_fetch_retries(folder,due_at);
CREATE TABLE IF NOT EXISTS threads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id TEXT UNIQUE NOT NULL,
    message_ids TEXT DEFAULT '[]',
    participant_domains TEXT DEFAULT '[]',
    summary TEXT,
    last_email_id INTEGER REFERENCES emails(id),
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS sender_profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_key TEXT UNIQUE NOT NULL,
    from_domain TEXT,
    first_seen TEXT,
    last_seen TEXT,
    message_count INTEGER DEFAULT 0,
    internal_count INTEGER DEFAULT 0,
    external_count INTEGER DEFAULT 0,
    hour_histogram TEXT DEFAULT '{}',
    attachment_names TEXT DEFAULT '[]',
    attachment_types TEXT DEFAULT '[]',
    typical_categories TEXT DEFAULT '[]',
    avg_body_length INTEGER DEFAULT 0,
    linguistic_signature TEXT DEFAULT '{}',
    risk_score INTEGER DEFAULT 0,
    created_at TEXT,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email_id INTEGER REFERENCES emails(id),
    action TEXT NOT NULL,
    old_status TEXT,
    new_status TEXT,
    actor TEXT DEFAULT 'system',
    reason TEXT,
    meta TEXT DEFAULT '{}',
    created_at TEXT
);
CREATE TABLE IF NOT EXISTS url_chains (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email_id INTEGER REFERENCES emails(id),
    original_url TEXT NOT NULL,
    chain TEXT DEFAULT '[]',
    final_url TEXT,
    final_domain TEXT,
    final_ip TEXT,
    landing_status TEXT,
    created_at TEXT
);
CREATE TABLE IF NOT EXISTS metric_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    snapshot_date TEXT,
    total_emails INTEGER,
    phishing_count INTEGER,
    suspicious_count INTEGER,
    spam_count INTEGER,
    quarantine_count INTEGER,
    false_positive_count INTEGER,
    false_negative_count INTEGER,
    avg_handle_seconds REAL,
    created_at TEXT
);
CREATE TABLE IF NOT EXISTS digest_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    digest_date TEXT,
    content TEXT,
    created_at TEXT
);
CREATE TABLE IF NOT EXISTS periodic_briefings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    period TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    style TEXT NOT NULL DEFAULT 'leader',
    title TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    metrics_json TEXT NOT NULL DEFAULT '{}',
    source TEXT NOT NULL DEFAULT 'local',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_periodic_briefings_created ON periodic_briefings(created_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS calendar_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,
    all_day INTEGER NOT NULL DEFAULT 0,
    location TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    source_email_id INTEGER REFERENCES emails(id),
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_calendar_events_start ON calendar_events(start_at);
CREATE TABLE IF NOT EXISTS auto_triage_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    match_mode TEXT NOT NULL DEFAULT 'all',
    conditions_json TEXT NOT NULL,
    actions_json TEXT NOT NULL,
    hit_count INTEGER NOT NULL DEFAULT 0,
    last_hit_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rule_settings (
    code TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 1,
    weight INTEGER,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS security_allowlist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    domain TEXT UNIQUE NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    note TEXT DEFAULT '',
    created_at TEXT,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS security_allowlist_addresses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT UNIQUE NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    note TEXT DEFAULT '',
    created_at TEXT,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS runtime_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS drafts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    to_addr TEXT DEFAULT '',
    cc_addr TEXT DEFAULT '',
    bcc_addr TEXT DEFAULT '',
    subject TEXT DEFAULT '',
    body_html TEXT DEFAULT '',
    attachments_json TEXT DEFAULT '[]',
    reply_to_email_id INTEGER REFERENCES emails(id),
    mode TEXT DEFAULT 'compose',
    created_at TEXT,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS draft_attachment_files (
    draft_id INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
    file_ref TEXT NOT NULL,
    data_base64 TEXT NOT NULL,
    PRIMARY KEY (draft_id, file_ref)
);
CREATE TRIGGER IF NOT EXISTS draft_attachment_cleanup AFTER DELETE ON drafts
BEGIN DELETE FROM draft_attachment_files WHERE draft_id=OLD.id; END;
CREATE TABLE IF NOT EXISTS sent_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id TEXT,
    from_addr TEXT,
    to_addr TEXT,
    cc_addr TEXT,
    bcc_addr TEXT,
    subject TEXT,
    body_html TEXT,
    attachments_json TEXT DEFAULT '[]',
    status TEXT DEFAULT 'sending',
    error TEXT,
    smtp_response TEXT,
    sent_folder TEXT,
    created_at TEXT,
    sent_at TEXT,
    local_deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS contacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT DEFAULT '',
    company TEXT DEFAULT '',
    note TEXT DEFAULT '',
    favorite INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'manual',
    hidden INTEGER NOT NULL DEFAULT 0,
    created_at TEXT,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS contact_tags (
    name TEXT PRIMARY KEY COLLATE NOCASE
);
CREATE TABLE IF NOT EXISTS contact_tag_members (
    email TEXT NOT NULL COLLATE NOCASE,
    tag TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY(email,tag)
);
CREATE INDEX IF NOT EXISTS idx_contact_tag_members_tag ON contact_tag_members(tag);
CREATE TABLE IF NOT EXISTS contact_communication_profiles (
    email TEXT PRIMARY KEY COLLATE NOCASE,
    role_key TEXT NOT NULL DEFAULT '',
    salutation TEXT NOT NULL DEFAULT '',
    tone TEXT NOT NULL DEFAULT '',
    writing_hint TEXT NOT NULL DEFAULT '',
    signature_id TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS assistant_conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    created_at TEXT,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS assistant_checkpoint (
    cid INTEGER PRIMARY KEY REFERENCES assistant_conversations(id) ON DELETE CASCADE,
    mid INTEGER NOT NULL, snapshot TEXT NOT NULL, updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_digest (
    cid INTEGER PRIMARY KEY REFERENCES assistant_conversations(id) ON DELETE CASCADE,
    notes TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS assistant_continuity_cleanup AFTER DELETE ON assistant_conversations
BEGIN
    DELETE FROM assistant_checkpoint WHERE cid=OLD.id;
    DELETE FROM assistant_digest WHERE cid=OLD.id;
END;
CREATE TABLE IF NOT EXISTS assistant_mail_context (
    conversation_id INTEGER PRIMARY KEY REFERENCES assistant_conversations(id) ON DELETE CASCADE,
    email_id INTEGER NOT NULL,
    excluded TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS assistant_document_refs (
    conversation_id INTEGER PRIMARY KEY REFERENCES assistant_conversations(id) ON DELETE CASCADE,
    refs TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS assistant_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    sources TEXT DEFAULT '[]',
    harness_meta TEXT DEFAULT '',
    created_at TEXT
);
-- Explicitly saved copies outlive the original chat and the generated file cache.
CREATE TABLE IF NOT EXISTS assistant_saved_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK(kind IN ('favorite','library')),
    message_id INTEGER,
    file_id TEXT NOT NULL DEFAULT '',
    project TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    filename TEXT,
    mime TEXT,
    data BLOB,
    created_at TEXT NOT NULL,
    UNIQUE(kind,message_id,file_id)
);
CREATE INDEX IF NOT EXISTS idx_assistant_saved_created ON assistant_saved_items(created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_assistant_messages_chat ON assistant_messages(conversation_id,id);
CREATE INDEX IF NOT EXISTS idx_assistant_messages_recent ON assistant_messages(created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS assistant_search_runs (
    id TEXT PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
    message_id INTEGER REFERENCES assistant_messages(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'running',
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assistant_search_conversation ON assistant_search_runs(conversation_id,message_id);
CREATE TABLE IF NOT EXISTS assistant_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id INTEGER NOT NULL REFERENCES assistant_messages(id) ON DELETE CASCADE,
    mime TEXT NOT NULL,
    payload BLOB NOT NULL,
    thumbnail BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assistant_images_message ON assistant_images(message_id);
CREATE TABLE IF NOT EXISTS ai_analysis_cache (
    cache_key TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    model TEXT NOT NULL,
    result TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_analysis_cache_kind ON ai_analysis_cache(kind);
CREATE TRIGGER IF NOT EXISTS assistant_message_images_cleanup AFTER DELETE ON assistant_messages
BEGIN DELETE FROM assistant_images WHERE message_id=OLD.id; END;
CREATE TRIGGER IF NOT EXISTS assistant_message_search_cleanup AFTER DELETE ON assistant_messages
BEGIN DELETE FROM assistant_search_runs WHERE message_id=OLD.id; END;
CREATE TRIGGER IF NOT EXISTS assistant_conversation_children_cleanup AFTER DELETE ON assistant_conversations
BEGIN
    DELETE FROM assistant_mail_context WHERE conversation_id=OLD.id;
    DELETE FROM assistant_document_refs WHERE conversation_id=OLD.id;
    DELETE FROM assistant_search_runs WHERE conversation_id=OLD.id;
    DELETE FROM assistant_messages WHERE conversation_id=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS emails_seen_sync_cleanup AFTER DELETE ON emails
BEGIN DELETE FROM seen_sync_jobs WHERE email_id=OLD.id; END;
CREATE TRIGGER IF NOT EXISTS emails_enrichment_cleanup AFTER DELETE ON emails
BEGIN DELETE FROM mail_enrichment_jobs WHERE email_id=OLD.id; END;
"""


@contextmanager
def conn(*, notify=True):
    source_path = config.DB_PATH
    c = sqlite3.connect(source_path, timeout=15)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA busy_timeout=15000")
    from ..mail_search import register
    register(c)
    try:
        yield c
        c.commit()
        if notify and c.total_changes:
            from ..energy_scheduler import database_changed
            database_changed()
    finally:
        changed = c.total_changes
        c.close()
    if notify and changed:
        from ..companion_growth import drain_outbox
        drain_outbox(source_path)


def _columns_of(c, table: str) -> set:
    return {row["name"] for row in c.execute(f"PRAGMA table_info({table})")}


def initialization_lock():
    # Startup, outbox and mailbox workers can initialize the same account at
    # once. Serialize the complete setup per database, including initializers
    # that use executescript (which commits an existing SQLite transaction).
    key = os.path.normcase(os.path.realpath(config.DB_PATH))
    with _init_locks_guard:
        return _init_locks.setdefault(key, threading.RLock())


def init_db():
    with initialization_lock():
        from ..system_settings import _recover_interrupted_restore
        _recover_interrupted_restore()
        _initialize_db()


def _initialize_db():
    with conn() as c:
        # WAL lets UI reads continue while background synchronization writes.
        c.execute("PRAGMA journal_mode=WAL")
        c.execute("PRAGMA synchronous=NORMAL")
        c.executescript(SCHEMA)
        # Take the SQLite writer lease before reading migration column lists.
        # This also prevents stale schema decisions in another process, and
        # rolls back migration data/schema together when an upgrade fails.
        c.execute('BEGIN IMMEDIATE')
        _run_migrations(c)
        c.execute('DELETE FROM seen_sync_jobs WHERE NOT EXISTS(SELECT 1 FROM emails e WHERE e.id=seen_sync_jobs.email_id)')
        for child_table in ('assistant_mail_context', 'assistant_document_refs', 'assistant_search_runs', 'assistant_messages'):
            c.execute(f'DELETE FROM {child_table} WHERE NOT EXISTS(SELECT 1 FROM assistant_conversations a WHERE a.id={child_table}.conversation_id)')
        c.execute('DELETE FROM assistant_images WHERE NOT EXISTS(SELECT 1 FROM assistant_messages m WHERE m.id=assistant_images.message_id)')
        c.commit()
        from .mail_tags import initialize as initialize_mail_tags
        initialize_mail_tags(c)
        from ..companion_growth import initialize
        initialize(c)
        from ..productivity import initialize
        initialize(c)
        from ..mail_search import initialize
        initialize(c)
        from ..agent.tasks import initialize as initialize_agent_tasks
        initialize_agent_tasks(c)
        from ..mail_list import initialize
        initialize(c)
        # A restored database can reuse revision values from an older snapshot.
        # Drop process-only name caches whenever initialization/restore finishes.
        from .contacts import clear_caches_for_db
        clear_caches_for_db(config.DB_PATH)
        from ..mail_identities import _completed, _lock
        with _lock:
            _completed.pop(config.DB_PATH, None)


def _run_migrations(c):
    """对旧数据库增量添加列/表。"""
    for column, definition in {'folder': "TEXT NOT NULL DEFAULT ''", 'folder_limit': 'INTEGER NOT NULL DEFAULT 0'}.items():
        if column not in _columns_of(c, 'sync_jobs'):
            c.execute(f'ALTER TABLE sync_jobs ADD COLUMN {column} {definition}')
    c.execute('CREATE TABLE IF NOT EXISTS briefing_dismissed(email_id INTEGER PRIMARY KEY)')
    if 'user_edited' not in _columns_of(c, 'todos'):
        c.execute('ALTER TABLE todos ADD COLUMN user_edited INTEGER DEFAULT 0')
        c.execute('UPDATE todos SET user_edited=1')  # Legacy edits cannot be distinguished; preserve them all.
    for column, definition in {'stage': "TEXT DEFAULT 'active'", 'kind': "TEXT DEFAULT 'execution'", 'remind_at': 'TEXT'}.items():
        if column not in _columns_of(c, 'todos'):
            c.execute(f'ALTER TABLE todos ADD COLUMN {column} {definition}')
    if 'warning_acknowledged' not in _columns_of(c, 'outbox'):
        c.execute('ALTER TABLE outbox ADD COLUMN warning_acknowledged INTEGER NOT NULL DEFAULT 0')
    c.execute("CREATE INDEX IF NOT EXISTS idx_outbox_pending_warning ON outbox(created_at DESC) "
              "WHERE status='sent' AND warning_acknowledged=0 AND COALESCE(json_extract(result,'$.warning'),'')<>''")
    # Older builds could persist acceptance while the linked receipt and draft
    # were left behind. Repair the receipt, but keep potentially edited text.
    c.execute(f"""CREATE INDEX IF NOT EXISTS idx_outbox_receipt_recovery
        ON outbox(json_extract(payload,'$.id')) WHERE {LEGACY_ACCEPTED}""")
    for row in c.execute(f"SELECT result,updated_at FROM outbox WHERE {LEGACY_ACCEPTED}"):
        receipt = json.loads(row['result'])
        c.execute("""UPDATE sent_messages SET status='sent',sent_at=COALESCE(sent_at,?,created_at),
                  error=?,smtp_response=?,sent_folder=?
                  WHERE id=? AND status='sending' AND message_id=?""",
                  (row['updated_at'], receipt.get('warning', ''),
                   'partially accepted' if receipt.get('refused_recipients') else 'accepted',
                   receipt.get('sent_folder', ''), receipt.get('sent_record_id'),
                   receipt.get('message_id')))
    # Preserve legacy reminders as task reminders, once, in this transaction.
    legacy = c.execute("SELECT value FROM runtime_settings WHERE key='mail_reminders'").fetchone()
    if legacy:
        try:
            reminders = json.loads(legacy['value'])
        except (ValueError, TypeError):
            reminders = {}
        remaining = dict(reminders) if isinstance(reminders, dict) else {}
        for email_id, reminder in list(remaining.items()):
            if not str(email_id).isdigit() or not isinstance(reminder, dict) or not reminder.get('at'):
                continue
            email = c.execute('SELECT subject FROM emails WHERE id=?', (email_id,)).fetchone()
            if not email:
                continue
            task = c.execute("SELECT id,remind_at FROM todos WHERE email_id=? AND status='open' ORDER BY id LIMIT 1", (email_id,)).fetchone()
            if task and task['remind_at'] and task['remind_at'] != reminder['at']:
                task = None  # Preserve a distinct reminder instead of overwriting it.
            if task:
                c.execute('UPDATE todos SET remind_at=?,user_edited=1 WHERE id=?', (reminder['at'], task['id']))
            else:
                c.execute("INSERT INTO todos(email_id,title,status,created_at,remind_at,user_edited) VALUES(?,?,'open',?,?,1)", (email_id, reminder.get('subject') or email['subject'] or '邮件提醒', datetime.now().isoformat(), reminder['at']))
            remaining.pop(email_id)
        c.execute("UPDATE runtime_settings SET value=? WHERE key='mail_reminders'", (json.dumps(remaining, ensure_ascii=False),))
    for column in ("in_reply_to", "references_header"):
        if column not in _columns_of(c, "drafts"):
            c.execute(f"ALTER TABLE drafts ADD COLUMN {column} TEXT DEFAULT ''")
    if 'collection_ref' not in _columns_of(c, 'drafts'):
        c.execute('ALTER TABLE drafts ADD COLUMN collection_ref TEXT')
    if 'document_reply_key' not in _columns_of(c, 'drafts'):
        c.execute('ALTER TABLE drafts ADD COLUMN document_reply_key TEXT')
    if 'revision' not in _columns_of(c, 'drafts'):
        c.execute('ALTER TABLE drafts ADD COLUMN revision INTEGER NOT NULL DEFAULT 1')
    if 'send_at' not in _columns_of(c, 'drafts'):
        c.execute("ALTER TABLE drafts ADD COLUMN send_at TEXT NOT NULL DEFAULT ''")
    for column, definition in {'followup_days':'INTEGER NOT NULL DEFAULT 0', 'followup_at':"TEXT NOT NULL DEFAULT ''"}.items():
        if column not in _columns_of(c,'drafts'):
            c.execute(f'ALTER TABLE drafts ADD COLUMN {column} {definition}')
    c.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_drafts_document_reply_key ON drafts(document_reply_key)')
    for column, definition in {'reply_to_email_id': 'INTEGER', 'in_reply_to': "TEXT DEFAULT ''", 'references_header': "TEXT DEFAULT ''", 'local_deleted_at': 'TEXT'}.items():
        if column not in _columns_of(c, 'sent_messages'):
            c.execute(f'ALTER TABLE sent_messages ADD COLUMN {column} {definition}')
    c.execute("""CREATE INDEX IF NOT EXISTS idx_deleted_sent_message_id
        ON sent_messages(lower(trim(message_id))) WHERE local_deleted_at IS NOT NULL""")
    emails_cols = _columns_of(c, "emails")
    new_email_cols = {
        'arrival_kind': "TEXT DEFAULT ''",
        "in_reply_to": "TEXT",
        "references_header": "TEXT",
        "thread_id": "TEXT",
        "thread_summary": "TEXT",
        "sender_profile_id": "INTEGER",
        "attachment_analysis": "TEXT DEFAULT '[]'",
        "feedback": "TEXT",
        "feedback_note": "TEXT",
        "url_chain": "TEXT DEFAULT '[]'",
        "final_landing_domain": "TEXT",
        "final_landing_ip": "TEXT",
        "review_source": "TEXT",
        "recommended_status": "TEXT DEFAULT 'inbox'",
        "action_mode": "TEXT DEFAULT 'auto'",
        "action_taken": "INTEGER DEFAULT 0",
        "action_reason": "TEXT",
        "is_read": "INTEGER DEFAULT 0",
        "is_starred": "INTEGER DEFAULT 0",
        "is_favorite": "INTEGER DEFAULT 0",
        "is_local_archive": "INTEGER DEFAULT 0",
        "cleanup_hold": "TEXT DEFAULT ''",
        "imap_flags": "TEXT DEFAULT '[]'",
        "body_html": "TEXT",
        "remote_missing": "INTEGER DEFAULT 0",
        "pending_action": "TEXT DEFAULT ''",
        "pending_target": "TEXT DEFAULT ''",
        "pending_target_uid": "INTEGER",
        "pending_due_at": "TEXT",
        "pending_attempts": "INTEGER DEFAULT 0",
        "pending_error": "TEXT DEFAULT ''",
        "recipient_names": "TEXT DEFAULT '{}'",
        "cc_addr": "TEXT",
        "processing_complete": "INTEGER DEFAULT 1",
        "notification_sent": "INTEGER NOT NULL DEFAULT 0",
        "notification_claim": "TEXT NOT NULL DEFAULT ''",
        "notification_retry_at": "REAL NOT NULL DEFAULT 0",
        "list_unsubscribe": "TEXT NOT NULL DEFAULT ''",
        "is_automated": "INTEGER NOT NULL DEFAULT 0",
    }
    for col, dtype in new_email_cols.items():
        if col not in emails_cols:
            c.execute(f"ALTER TABLE emails ADD COLUMN {col} {dtype}")
            if col == 'notification_sent':
                c.execute('UPDATE emails SET notification_sent=1')
    # Skip local MBOX/EML batches entirely when finding recent server mail.
    c.execute('CREATE INDEX IF NOT EXISTS idx_server_inbox_window ON emails(remote_missing,id DESC,arrival_kind) '
              'WHERE is_local_archive=0')
    c.execute('CREATE INDEX IF NOT EXISTS idx_archive_rebind ON emails(folder,message_id) '
              'WHERE is_local_archive=1')
    c.execute('CREATE INDEX IF NOT EXISTS idx_email_notification_retry ON emails(notification_retry_at,id) '
              'WHERE notification_sent=0 AND notification_retry_at>0')
    if 'branch_root' not in _columns_of(c, 'assistant_conversations'):
        c.execute('ALTER TABLE assistant_conversations ADD COLUMN branch_root INTEGER')
    if 'alert_email_ids' not in _columns_of(c, 'assistant_conversations'):
        c.execute("ALTER TABLE assistant_conversations ADD COLUMN alert_email_ids TEXT DEFAULT '[]'")
    if 'open_email_id' not in _columns_of(c, 'assistant_conversations'):
        c.execute('ALTER TABLE assistant_conversations ADD COLUMN open_email_id INTEGER')
    if 'harness_meta' not in _columns_of(c, 'assistant_messages'):
        c.execute("ALTER TABLE assistant_messages ADD COLUMN harness_meta TEXT DEFAULT ''")
    c.execute("""CREATE INDEX IF NOT EXISTS idx_assistant_run_key
        ON assistant_messages(json_extract(harness_meta,'$.assistant_run.key'))
        WHERE role='assistant' AND instr(harness_meta,'"assistant_run"')>0 AND json_valid(harness_meta)""")
    if 'uid_validity' not in _columns_of(c, 'sync_state'):
        c.execute('ALTER TABLE sync_state ADD COLUMN uid_validity INTEGER DEFAULT 0')
    if 'history_uid' not in _columns_of(c, 'sync_state'):
        c.execute('ALTER TABLE sync_state ADD COLUMN history_uid INTEGER')
    if "source_draft_email_id" not in _columns_of(c, "drafts"):
        c.execute("ALTER TABLE drafts ADD COLUMN source_draft_email_id INTEGER")
    for table in ("drafts", "sent_messages"):
        if "attachments_json" not in _columns_of(c, table):
            c.execute(f"ALTER TABLE {table} ADD COLUMN attachments_json TEXT DEFAULT '[]'")
        if 'writing_sample' not in _columns_of(c, table):
            c.execute(f"ALTER TABLE {table} ADD COLUMN writing_sample TEXT NOT NULL DEFAULT ''")
    if 'writing_scene' not in _columns_of(c, 'sent_messages'):
        c.execute("ALTER TABLE sent_messages ADD COLUMN writing_scene TEXT NOT NULL DEFAULT ''")
    for table in ('emails', 'sent_messages'):
        for column in ('message_id', 'in_reply_to'):
            c.execute(f'CREATE INDEX IF NOT EXISTS idx_{table}_progress_{column} ON {table}(lower({column}))')
    c.execute("""CREATE INDEX IF NOT EXISTS idx_emails_sent_trash_message ON emails(lower(trim(message_id)))
        WHERE status IN ('sent','trash') OR pending_action LIKE 'trash%'""")
    c.execute("""CREATE INDEX IF NOT EXISTS idx_emails_pending_trash_due ON emails(pending_due_at)
        WHERE pending_action IN ('trash','trash_copying','trash_copied','trash_locating')""")
    from ..writing_memory import initialize as initialize_writing_memory
    initialize_writing_memory(c)
    c.execute('CREATE INDEX IF NOT EXISTS idx_emails_progress_thread ON emails(lower(thread_id))')
    c.execute('CREATE INDEX IF NOT EXISTS idx_sent_progress_reply ON sent_messages(reply_to_email_id)')
    if 'group_name' not in _columns_of(c, 'contacts'):
        c.execute("ALTER TABLE contacts ADD COLUMN group_name TEXT DEFAULT ''")
    if 'completed_at' not in _columns_of(c, 'todos'):
        c.execute("ALTER TABLE todos ADD COLUMN completed_at TEXT")
    for column, definition in {'recurrence': "TEXT DEFAULT ''", 'recurrence_source_id': 'INTEGER'}.items():
        if column not in _columns_of(c, 'todos'):
            c.execute(f'ALTER TABLE todos ADD COLUMN {column} {definition}')
    c.execute("CREATE TABLE IF NOT EXISTS server_cleanup_jobs(token TEXT PRIMARY KEY,payload TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL,expires_at TEXT NOT NULL,result TEXT DEFAULT '{}')")
    from ..contact_directory import init_schema as init_directory_schema
    init_directory_schema(c)
    c.execute('CREATE TABLE IF NOT EXISTS contact_groups(name TEXT PRIMARY KEY)')
    c.execute("INSERT OR IGNORE INTO contact_groups SELECT DISTINCT group_name FROM contacts WHERE group_name<>''")
    _merge_legacy_cleanup_archives(c)
    c.execute('CREATE TRIGGER IF NOT EXISTS email_revision_update AFTER UPDATE ON emails BEGIN UPDATE mailbox_sequence SET value=value+1 WHERE id=1; END')


def _merge_legacy_cleanup_archives(c):
    """Restore legacy cleanup copies to their original records, idempotently.

    Leave copies on disk and old IDs readable; only retire their duplicate list
    entries once their original record has been positively identified.
    """
    import os
    for job in c.execute("SELECT token,payload,result FROM server_cleanup_jobs WHERE status<>'preview'").fetchall():
        try:
            payload, result = json.loads(job['payload']), json.loads(job['result'])
        except (ValueError, TypeError):
            continue
        planned = {item['id']: item for item in payload.get('items', [])}
        for item in result.get('items', []):
            if not item.get('archive_id') or item['archive_id'] == item.get('id'):
                continue
            archive = c.execute("SELECT * FROM emails WHERE id=? AND status='local_archive' AND is_local_archive=1", (item['archive_id'],)).fetchone()
            original = c.execute('SELECT * FROM emails WHERE id=?', (item.get('id'),)).fetchone()
            plan = planned.get(item.get('id'))
            if (not archive or not original or not plan or original['folder'] != payload.get('folder')
                    or original['uid'] not in (plan['uid'], -original['id'])
                    or original['message_id'] != archive['message_id']
                    or (not original['message_id'] and any(original[key] != archive[key] for key in ('subject','from_addr','date')))):
                continue
            raw_path = archive['raw_path']
            if not raw_path or not os.path.isfile(raw_path):
                continue
            # Preserve edits made to the visible legacy copy, including favorites.
            retained = item.get('status') in ('deleted', 'uncertain') or bool(original['cleanup_hold'])
            c.execute('UPDATE emails SET uid=?,is_local_archive=?,remote_missing=0,raw_path=?,is_read=?,is_favorite=?,is_starred=? WHERE id=?',
                      (-original['id'] if retained else original['uid'], int(retained), raw_path, archive['is_read'],
                       int(bool(original['is_favorite'] or archive['is_favorite'])), archive['is_starred'], original['id']))
            c.execute("UPDATE emails SET remote_missing=1,status='local_archive_merged' WHERE id=?", (archive['id'],))
            c.execute('DELETE FROM seen_sync_jobs WHERE email_id IN (?,?)', (original['id'], archive['id']))
