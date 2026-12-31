"""Schedule account-scoped first sync and resume only the operation that stopped."""
import logging
import sqlite3
from contextlib import closing
from pathlib import Path

from . import db, pipeline
from .account_guard import start_account_thread

log = logging.getLogger(__name__)
_HISTORY = {"fetch_all", "sync_folders"}
_PREPARE_ERROR = "无法准备本地邮件，请检查磁盘空间和目录权限后重试"
_START_ERROR = "同步任务未能启动，请稍后重试"
_DEFERRED = "正在等待恢复备份，完成或取消后可继续同步"


def interrupted(job):
    return bool(job and job.get("operation") in _HISTORY and job.get("status") in ("pending", "running"))


def needed(new_account, has_local_mail):
    """An empty inbox alone is not a reason to rescan a known account."""
    if new_account:
        return True
    job = db.get_sync_job("initialization") or db.get_sync_job()
    return interrupted(job) or (not job and not has_local_mail)


def awaiting_restore(db_path):
    """Check before creating an IDLE listener, including a cold desktop start."""
    if not db_path:
        return False
    phase = pipeline.fetch_phase(db_path)
    if phase != "idle":
        return phase == "deferred"
    path = Path(db_path)
    if not path.is_file():
        return False
    try:
        with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=.1)) as c:
            return bool(c.execute(
                "SELECT 1 FROM sync_jobs WHERE job_key='mailbox' AND status='deferred'"
            ).fetchone())
    except (OSError, sqlite3.Error):
        # An older database may need the worker's ordinary migration. That
        # worker rechecks the marker under the account lease before fetching.
        return False


def _run(operation):
    pipeline._poll_lock.acquire()
    try:
        if not pipeline._is_canceled():
            pipeline._set_fetch_state(True, operation, phase="preparing", message="正在准备本地邮件…")
            pipeline.repair_local_mail_data()
        if pipeline._is_canceled():
            pipeline._set_fetch_state(False, operation, canceled=True, message="同步已暂停")
        elif operation == "poll":
            pipeline.poll_once(preserve_cancel=True)
        else:
            pipeline.initialize_mailbox(preserve_cancel=True, folders_only=operation == "sync_folders")
    except Exception as exc:
        # IMAP stages publish their own useful error before raising. Local
        # preparation can contain private file paths: only expose safe advice.
        state = pipeline.get_live_fetch_state()
        if state["running"]:
            error = _PREPARE_ERROR if state["phase"] == "preparing" else _START_ERROR
            pipeline._set_fetch_state(False, operation, error=error, message=error)
        log.warning("邮箱初始化未完成 (%s): %s", operation, type(exc).__name__)
    finally:
        pipeline._poll_lock.release()


def queue(operation, *, launch=None, name="mailai-bootstrap"):
    """Reserve the mailbox before releasing the login lease or returning HTTP 200."""
    if not pipeline._poll_lock.acquire(blocking=False):
        state = pipeline.get_live_fetch_state()
        current = state["operation"]
        return state["running"] and (current == operation or (current in _HISTORY and operation in _HISTORY))
    try:
        pipeline._reset_cancel()
        pipeline._set_fetch_state(True, operation, phase="queued", message="同步已排队", folder_progress=[])
    finally:
        pipeline._poll_lock.release()
    try:
        (launch or start_account_thread)(lambda: _run(operation), name=name)
    except Exception as exc:
        pipeline._set_fetch_state(False, operation, error=_START_ERROR, message=_START_ERROR)
        log.warning("无法启动邮箱初始化: %s", type(exc).__name__)
        return False
    return True


def recover(job, *, launch=None):
    """The scheduler may reach a mailbox before desktop HTTP startup."""
    if not interrupted(job):
        return False
    if pipeline.get_live_fetch_state()["operation"] in _HISTORY:
        return True
    # A failed inbox followed by an interrupted folder pass needs both stages.
    if job["operation"] == "sync_folders":
        job = db.get_sync_job("initialization") or job
    return queue(job["operation"], launch=launch, name="mailai-resume-sync")


def start(result, *, defer=False):
    """Called only after login commits. A sync failure cannot undo authentication."""
    operation = "fetch_all" if result.get("initialization_needed") else "poll"
    try:
        previous = db.get_sync_job()
        if previous and previous["status"] == "deferred":
            defer = True
        elif defer:
            pipeline._set_fetch_state(False, operation, phase="deferred", message=_DEFERRED)
        elif not result.get("auto_sync_paused"):
            if operation == "fetch_all" and not result.get("new_account"):
                job = db.get_sync_job("initialization") or previous
                if interrupted(job):
                    operation = job["operation"]
            return {"initialization_started": queue(operation), "initialization_deferred": False}
    except Exception as exc:
        log.warning("邮箱已连接，准备同步失败: %s", type(exc).__name__)
        pipeline._set_fetch_state(False, operation, error=_PREPARE_ERROR, message=_PREPARE_ERROR)
    return {"initialization_started": False, "initialization_deferred": defer}


def resume_operation():
    job = db.get_sync_job()
    if job and (job["status"] == "deferred" or
                (job["operation"] == "poll" and job["status"] in ("failed", "canceled"))):
        return job["operation"]
    history = db.get_sync_job("initialization") or db.get_sync_job("paused")
    if history and history["operation"] in _HISTORY:
        return history["operation"]
    if job and job["operation"] in _HISTORY and job["status"] != "completed":
        return job["operation"]
    # Do not turn ordinary poll retries or duplicate post-completion requests
    # into a full history scan. Full imports have an explicit non-resume route.
    return "poll"
