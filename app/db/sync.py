"""持久化同步任务与文件夹同步状态（last_uid / UIDVALIDITY）。"""
import time
from datetime import datetime

from .core import conn

MAX_AUTOMATIC_RETRY_BYTES = 256 * 1024 * 1024

# ---------- durable sync jobs ----------

def save_sync_job(operation: str, *, status: str, total: int = 0, processed: int = 0,
                  message: str = "", error: str = "", folder: str = "", folder_limit: int = 0,
                  retry_inbox: bool = False):
    operation = operation or "fetch_all"
    now = datetime.now().isoformat(timespec="seconds")
    with conn() as c:
        if operation not in ("fetch_all", "sync_folders"):
            # Upgrade a legacy failure in place before the first normal poll
            # replaces the only checkpoint older versions wrote.
            c.execute(
                "INSERT OR IGNORE INTO sync_jobs(job_key,operation,status,total,processed,message,error,folder,folder_limit,updated_at) "
                "SELECT 'initialization',operation,status,total,processed,message,error,folder,folder_limit,updated_at "
                "FROM sync_jobs WHERE job_key='mailbox' AND operation IN ('fetch_all','sync_folders') AND status='failed'"
            )
        c.execute(
            "INSERT INTO sync_jobs(job_key,operation,status,total,processed,message,error,folder,folder_limit,updated_at) "
            "VALUES('mailbox',?,?,?,?,?,?,?,?,?) ON CONFLICT(job_key) DO UPDATE SET "
            "operation=excluded.operation,status=excluded.status,total=excluded.total,"
            "processed=excluded.processed,message=excluded.message,error=excluded.error,"
            "folder=excluded.folder,folder_limit=excluded.folder_limit,updated_at=excluded.updated_at",
            (operation, status, total, processed, message, error, folder, folder_limit, now),
        )
        # New mail is polled independently of a suspended history import. A
        # successful poll must never discard an unfinished initialization.
        if operation in ("fetch_all", "sync_folders"):
            if status == "completed":
                c.execute("DELETE FROM sync_jobs WHERE job_key='initialization'")
                # A pause, failure, or new-mail poll cannot establish which
                # unmatched archives now exist only locally.
                if operation == "sync_folders" and c.execute("DELETE FROM mail_relink_pending").rowcount:
                    c.execute("UPDATE mailbox_sequence SET value=value+1 WHERE id=1")
            else:
                c.execute(
                    "INSERT OR REPLACE INTO sync_jobs(job_key,operation,status,total,processed,message,error,folder,folder_limit,updated_at) "
                    "SELECT 'initialization',?,status,total,processed,message,error,folder,folder_limit,updated_at "
                    "FROM sync_jobs WHERE job_key='mailbox'",
                    ("fetch_all" if retry_inbox else operation,),
                )
        if operation != 'poll' and status == 'canceled':
            c.execute(
                "INSERT OR REPLACE INTO sync_jobs(job_key,operation,status,total,processed,message,error,folder,folder_limit,updated_at) "
                "SELECT 'paused',operation,status,total,processed,"
                "message,error,folder,folder_limit,updated_at FROM sync_jobs WHERE job_key='mailbox'"
            )
        elif status in ('pending', 'running') and operation != 'poll':
            c.execute(
                "DELETE FROM sync_jobs WHERE job_key='paused' AND "
                "((operation=? AND folder=?) OR (?='fetch_all' AND operation='sync_folders'))",
                (operation, folder, operation),
            )


def visible_sync_job(connection) -> dict | None:
    """Use the same checkpoint in /fetch_status and the account sidebar."""
    row = connection.execute(
        "SELECT * FROM sync_jobs WHERE job_key IN ('mailbox','initialization','paused') "
        "ORDER BY CASE WHEN job_key='mailbox' AND status<>'completed' THEN 0 "
        "WHEN job_key='paused' THEN 1 WHEN job_key='initialization' THEN 2 ELSE 3 END LIMIT 1"
    ).fetchone()
    return dict(row) if row else None


def get_sync_job(job_key: str = 'mailbox') -> dict | None:
    with conn() as c:
        row = c.execute("SELECT * FROM sync_jobs WHERE job_key=?", (job_key,)).fetchone()
        return dict(row) if row else None


def defer_mail_fetch(folder: str, uid: int, error: str, *, size: int = 0,
                     retry_after: int | None = None) -> dict:
    """Persist a failed UID before the mailbox cursor is allowed past it."""
    now = time.time()
    with conn() as c:
        previous = c.execute(
            "SELECT attempts FROM mail_fetch_retries WHERE folder=? AND uid=?", (folder, uid)
        ).fetchone()
        attempts = int(previous['attempts'] or 0) + 1 if previous else 1
        delay = retry_after if retry_after is not None else min(3600, 30 * (2 ** min(attempts - 1, 7)))
        validity = c.execute("SELECT uid_validity FROM sync_state WHERE folder=?", (folder,)).fetchone()
        generation = int(validity['uid_validity'] or 0) if validity else 0
        c.execute(
            "INSERT INTO mail_fetch_retries(folder,uid,uid_validity,attempts,due_at,error,size,updated_at) "
            "VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(folder,uid) DO UPDATE SET "
            "uid_validity=excluded.uid_validity,attempts=excluded.attempts,due_at=excluded.due_at,"
            "error=excluded.error,size=excluded.size,updated_at=excluded.updated_at",
            (folder, uid, generation, attempts, now + delay, str(error)[:500], int(size or 0),
             datetime.now().isoformat(timespec='seconds')),
        )
    return {'uid': uid, 'attempts': attempts, 'due_at': now + delay}


def due_mail_fetch_retries(folder: str, *, limit: int = 20) -> list[int]:
    with conn() as c:
        return [int(row['uid']) for row in c.execute(
            "SELECT uid FROM mail_fetch_retries WHERE folder=? AND due_at<=? AND size<=? "
            "ORDER BY due_at,uid LIMIT ?",
            (folder, time.time(), MAX_AUTOMATIC_RETRY_BYTES, limit),
        )]


def mail_fetch_retry_summary(folder: str) -> dict:
    with conn() as c:
        row = c.execute(
            "SELECT COUNT(*) AS count,"
            "SUM(CASE WHEN size>? THEN 1 ELSE 0 END) AS oversized,"
            "MIN(CASE WHEN size<=? THEN due_at END) AS next_retry_at "
            "FROM mail_fetch_retries WHERE folder=?",
            (MAX_AUTOMATIC_RETRY_BYTES, MAX_AUTOMATIC_RETRY_BYTES, folder),
        ).fetchone()
        return {'count': int(row['count'] or 0), 'oversized': int(row['oversized'] or 0),
                'next_retry_at': row['next_retry_at']}


def clear_mail_fetch_retry(folder: str, uid: int):
    with conn() as c:
        c.execute("DELETE FROM mail_fetch_retries WHERE folder=? AND uid=?", (folder, uid))


def retry_all_mail_fetch_now(folder: str) -> int:
    with conn() as c:
        result = c.execute("UPDATE mail_fetch_retries SET due_at=0 WHERE folder=? AND size<=?",
                           (folder, MAX_AUTOMATIC_RETRY_BYTES))
        return result.rowcount


# ---------- sync_state ----------

def get_last_uid(folder: str) -> int:
    with conn() as c:
        row = c.execute("SELECT last_uid FROM sync_state WHERE folder=?", (folder,)).fetchone()
        return row["last_uid"] if row else 0


def history_uid(folder: str) -> int | None:
    """First inbox snapshot for this generation. Zero is a valid empty snapshot."""
    with conn() as c:
        row = c.execute("SELECT history_uid FROM sync_state WHERE folder=?", (folder,)).fetchone()
        return row["history_uid"] if row else None


def legacy_inbox_boundary(folder: str) -> int:
    """Infer a pre-upgrade snapshot from the cursor and newest history row.

    Priority arrivals can be ahead of gaps in the incremental stream. They
    must not move the cutoff past a message we have yet to receive.
    """
    with conn() as c:
        return c.execute("""
            SELECT max(coalesce((SELECT last_uid FROM sync_state WHERE folder=?), 0),
                       coalesce((SELECT max(uid) FROM emails WHERE folder=? AND uid>0
                                 AND typeof(uid)='integer' AND is_local_archive=0 AND arrival_kind='history'), 0))
        """, (folder, folder)).fetchone()[0]


def begin_inbox_history(folder: str, ceiling: int, *, advance=True):
    """Keep the incremental cursor off historical UIDs, including while paused.

    Full and resumed history scans enumerate all UIDs independently. The initial
    boundary is immutable until UIDVALIDITY changes or a portable import resets
    sync_state, so a later scan cannot swallow arrivals during an interruption.
    """
    with conn() as c:
        c.execute(
            "INSERT INTO sync_state(folder,history_uid,last_uid) VALUES(?,?,?) "
            "ON CONFLICT(folder) DO UPDATE SET history_uid=excluded.history_uid,"
            "last_uid=MAX(sync_state.last_uid,excluded.last_uid) WHERE sync_state.history_uid IS NULL",
            (folder, ceiling, ceiling if advance else 0),
        )


def get_uid_validity(folder: str) -> int:
    with conn() as c:
        row = c.execute("SELECT uid_validity FROM sync_state WHERE folder=?", (folder,)).fetchone()
        return int(row["uid_validity"] or 0) if row else 0


def observe_uid_validity(folder: str, value: int, *, reset: bool = False) -> bool:
    """Record a mailbox generation; detach stale UID identities on an approved resync."""
    value = int(value or 0)
    if value <= 0:
        return False
    with conn() as c:
        row = c.execute("SELECT uid_validity FROM sync_state WHERE folder=?", (folder,)).fetchone()
        old = int(row["uid_validity"] or 0) if row else 0
        if old == value:
            return False  # Repeated SELECTs must not wake every local writer.
        if old and old != value:
            if not reset:
                raise RuntimeError("服务器邮件编号已变化，请先重新同步文件夹")
            c.execute("DELETE FROM seen_sync_jobs WHERE email_id IN (SELECT id FROM emails WHERE folder=?)", (folder,))
            c.execute("DELETE FROM mail_fetch_retries WHERE folder=?", (folder,))
            c.execute(
                "UPDATE emails SET uid=-id,is_local_archive=1,remote_missing=0,"
                "pending_action='',pending_target='',pending_target_uid=NULL,pending_due_at=NULL,"
                "pending_attempts=0,pending_error='' WHERE folder=? AND is_local_archive=0",
                (folder,),
            )
            c.execute(
                "INSERT INTO sync_state(folder,last_uid,uid_validity) VALUES(?,0,?) "
                "ON CONFLICT(folder) DO UPDATE SET last_uid=0,history_uid=NULL,uid_validity=excluded.uid_validity",
                (folder, value),
            )
            return True
        c.execute(
            "INSERT INTO sync_state(folder,last_uid,uid_validity) VALUES(?,0,?) "
            "ON CONFLICT(folder) DO UPDATE SET uid_validity=excluded.uid_validity",
            (folder, value),
        )
    return False


def get_first_uid(folder: str) -> int:
    """当前已处理的最小 UID，用于翻页拉取更早邮件。"""
    with conn() as c:
        row = c.execute(
            "SELECT MIN(uid) AS uid FROM emails WHERE folder=? AND uid>0 AND typeof(uid)='integer' AND is_local_archive=0", (folder,)
        ).fetchone()
        return row["uid"] if row and row["uid"] else 0


def set_last_uid(folder: str, uid: int):
    with conn() as c:
        c.execute(
            "INSERT INTO sync_state(folder,last_uid) VALUES(?,?) "
            "ON CONFLICT(folder) DO UPDATE SET last_uid=MAX(sync_state.last_uid,excluded.last_uid)",
            (folder, uid),
        )
