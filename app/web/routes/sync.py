"""邮件同步：文件夹管理与拉取任务控制。"""
import logging

from fastapi import APIRouter, HTTPException

from ... import config, db, mail_bootstrap, pipeline
from ...account_guard import start_account_thread
from ...mail_connection import issue_kind
from ..helpers import current_server
from ..schemas import FolderRequest

log = logging.getLogger(__name__)
router = APIRouter()


def _check_restore():
    if (db.get_sync_job() or {}).get("status") == "deferred":
        raise HTTPException(409, "正在等待恢复备份，完成或取消后可继续同步")


@router.post('/api/mail/auto-sync')
def api_auto_sync(paused: bool):
    """Persist the current account's background-poll preference."""
    from ... import system_settings
    account_id = getattr(config, 'ACCOUNT_ID', '')
    registry = system_settings._load_registry()
    account = registry.get('accounts', {}).get(account_id)
    if account is None:
        raise HTTPException(404, '邮箱账号不存在')
    account['auto_sync_paused'] = paused
    system_settings._save_registry(registry)
    if paused:
        pipeline.cancel_fetch()
    else:
        from ...mailbox_jobs import poll_all
        poll_all(force=True, account_id=account_id)
    return {'ok': True, 'paused': paused}


@router.get("/api/mail/folders")
def api_mail_folders():
    try:
        with current_server().MailClient() as mail:
            return mail.list_mailboxes()
    except Exception as exc:
        log.exception("读取邮件文件夹失败")
        raise HTTPException(502, f"读取邮件文件夹失败: {exc}")


@router.post("/api/mail/folders/sync")
def api_sync_mail_folder(folder: str, limit: int = 0, resume: bool = False):
    folder = folder.strip()
    if not folder:
        raise HTTPException(400, "文件夹不能为空")
    if limit < 0:
        raise HTTPException(400, "同步数量不能为负数")
    _check_restore()
    try:
        result = pipeline.sync_mail_folder(folder, limit, resume=resume)
        if not result.get("ok"):
            raise HTTPException(409, result.get("msg") or "同步任务正在运行")
        return result
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc
    except Exception as exc:
        log.exception("同步文件夹失败")
        raise HTTPException(502, f"同步文件夹失败: {exc}")


@router.post("/api/mail/folders")
def api_create_mail_folder(payload: FolderRequest):
    name = payload.name.strip()
    if not name or len(name) > 80:
        raise HTTPException(400, "文件夹名称无效")
    try:
        with current_server().MailClient() as mail:
            mail.create_mailbox(name)
        return {"ok": True, "name": name}
    except Exception as exc:
        raise HTTPException(502, f"创建文件夹失败: {exc}")


@router.delete("/api/mail/folders")
def api_delete_mail_folder(name: str):
    protected = {config.INBOX_FOLDER, config.QUARANTINE_FOLDER, config.SPAM_FOLDER}
    if name in protected:
        raise HTTPException(400, "系统文件夹不能删除")
    try:
        with current_server().MailClient() as mail:
            mail.delete_mailbox(name)
        return {"ok": True}
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(502, f"删除文件夹失败: {exc}")


@router.post("/api/poll")
def api_poll():
    from ...mailbox_jobs import poll_all
    _check_restore()
    db.retry_all_mail_fetch_now(config.INBOX_FOLDER)
    busy = pipeline.get_live_fetch_state()['running']
    result = poll_all(force=True, account_id=getattr(config, 'ACCOUNT_ID', '') or None)
    if not result.get('ok') and not busy:
        raise HTTPException(400, result.get('msg') or '暂时无法同步邮箱')
    busy = busy or result.get('queued', False)
    return {"ok": True, "queued": busy, "msg": "当前同步仍在进行，已安排检查新邮件" if busy else "已开始拉取"}


@router.post("/api/fetch_more")
def api_fetch_more(limit: int = 20):
    _check_restore()
    def _run():
        try:
            pipeline.fetch_more(limit=limit)
        except Exception:
            log.exception("拉取更多历史邮件失败")
    start_account_thread(_run, name="mailai-fetch-more")
    return {"ok": True, "msg": "已开始拉取更多历史邮件"}


@router.post("/api/fetch_all")
def api_fetch_all(resume: bool = False):
    operation = mail_bootstrap.resume_operation() if resume else "fetch_all"
    if not mail_bootstrap.queue(operation, name="mailai-fetch-all"):
        state = pipeline.get_live_fetch_state()
        if state["running"]:
            raise HTTPException(409, "同步任务正在运行")
        raise HTTPException(503, "同步任务未能启动，请稍后重试")
    return {"ok": True, "operation": operation, "msg": "已开始拉取" if resume else
            "已开始完整同步收件箱、已发送、草稿和自定义文件夹，请稍后刷新"}


@router.get("/api/fetch_status")
def api_fetch_status(check_inbox: bool = False):
    from ...mailbox_jobs import poll_pending

    state = pipeline.get_fetch_state()
    state["queued"] = state["phase"] == "queued" or poll_pending(getattr(config, 'ACCOUNT_ID', ''))
    state["issue_kind"] = issue_kind(state.get("error"))
    if not state["running"] and state["operation"]:
        state["deferred_count"] = db.mail_fetch_retry_summary(config.INBOX_FOLDER)["count"]
    if check_inbox:
        with db.conn() as connection:
            state["inbox_ready"] = bool(connection.execute(
                "SELECT 1 FROM emails WHERE status='inbox' AND remote_missing=0 AND processing_complete=1 LIMIT 1"
            ).fetchone())
    return state


@router.post("/api/cancel_fetch")
def api_cancel_fetch(operation: str = "", folder: str = ""):
    pipeline.cancel_fetch(operation, folder)
    return {"ok": True, "msg": "已请求取消拉取"}


from pydantic import BaseModel, Field


class MailRecoveryRequest(BaseModel):
    folder: str = Field(min_length=1, max_length=1024)
    uid: int = Field(gt=0)


@router.get('/api/mail/sync-issues')
def api_sync_issues(offset: int = 0, limit: int = 30):
    from ... import mail_recovery
    return mail_recovery.overview(max(0, offset), max(1, min(limit, 100)))


@router.post('/api/mail/sync-issues/inspect')
def api_sync_issue_inspect(payload: MailRecoveryRequest):
    from ... import mail_recovery
    try:
        return mail_recovery.inspect(payload.folder, payload.uid)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(502, '无法读取邮件信息，请检查邮箱连接后重试') from exc


@router.post('/api/mail/sync-issues/retry')
def api_sync_issue_retry(payload: MailRecoveryRequest):
    from ... import mail_recovery
    try:
        return mail_recovery.start(payload.folder, payload.uid)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
