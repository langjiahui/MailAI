"""主管道：拉取 → 规则检测 → 上下文/行为/LLM 复核 → 处置（隔离/垃圾）→ 入库 → 审计。"""
import logging
import json
import copy
import os
import re
import threading
import time
from datetime import datetime, timezone

from . import config, db, mail_enrichment, parser, profiles, threads
from .imap_client import (MailClient, RawMessageBatch, OversizedMessageError, mailbox_role,
                          message_flags, refresh_inbox_flags)
from .account_guard import account_work
from .llm import analyze as llm_analyze
from .llm import client as llm_client
from .llm import multimodal
from .security import attachments, chains, chain_worker, rules, policy, thread_guard

log = logging.getLogger(__name__)

class _MailboxLock:
    def __init__(self):
        self.locks = {}
        self.guard = threading.Lock()

    def _current(self):
        with self.guard:
            return self.locks.setdefault(config.DB_PATH, threading.RLock())

    def acquire(self, blocking=True):
        lock = self._current()
        if not lock.acquire(blocking=blocking):
            return False
        # Only the reserved worker takes the blocking path. Between scheduling
        # and its first instruction, keep other operations out of this mailbox.
        if not blocking:
            with _fetch_state_lock:
                if _account_fetch_states.get(config.DB_PATH, {}).get("phase") == "queued":
                    lock.release()
                    return False
        return True

    def release(self):
        self._current().release()


_poll_lock = _MailboxLock()
SPAM_RULE_THRESHOLD = 25  # 无 LLM 时，垃圾营销规则分阈值

# 拉取进度状态（供前端轮询）
_fetch_state_lock = threading.Lock()
_fetch_state = {
    "running": False,
    "operation": "",  # poll / fetch_more / fetch_all
    "total": 0,
    "processed": 0,
    "message": "",
    "error": "",
    "canceled": False,
    "phase": "idle",
}
_fetch_cancel = False
_account_fetch_states = {}
_account_cancellations = {}
_action_policy_lock = threading.Lock()
_runtime_action_mode = config.ACTION_MODE
_account_action_modes = {}
_action_guard = {"moved": 0, "blocked": 0, "tripped": False}
_account_action_guards = {}
_MAX_FOLDER_PROGRESS = 100


def _saved_action_mode() -> str:
    mode = _account_action_modes.get(config.DB_PATH)
    if mode not in ("observe", "review", "auto"):
        try:
            mode = db.get_runtime_settings().get("action_mode", config.ACTION_MODE)
        except Exception:
            mode = config.ACTION_MODE
        if mode not in ("observe", "review", "auto"):
            mode = "observe"
        _account_action_modes[config.DB_PATH] = mode
    return mode


def _ordered_history_uids(uids) -> list[int]:
    """IMAP UIDs are normally chronological; import newest mail first."""
    return sorted((int(uid) for uid in uids), reverse=True)


def _history_ai_allowed(email: dict, history_rank: int | None) -> bool:
    """Bound productivity/visual AI for backlog while keeping new mail real-time."""
    if history_rank is None:
        return True
    if config.HISTORY_AI_LIMIT <= 0 or history_rank > config.HISTORY_AI_LIMIT:
        return False
    if config.HISTORY_AI_DAYS <= 0:
        return False
    value = str(email.get("date") or "").strip()
    if not value:
        return False
    try:
        received = datetime.fromisoformat(value.replace("Z", "+00:00"))
        now = datetime.now(received.tzinfo or timezone.utc)
        if received.tzinfo is None:
            now = now.replace(tzinfo=None)
        age_days = max(0.0, (now - received).total_seconds() / 86400)
        return age_days <= config.HISTORY_AI_DAYS
    except (TypeError, ValueError, OverflowError):
        return False


def _current_action_guard():
    from .account_context import current
    if current.get() is None:
        return _action_guard
    return _account_action_guards.setdefault(config.DB_PATH, {"moved": 0, "blocked": 0, "tripped": False})


def get_action_policy() -> dict:
    mode = _saved_action_mode()
    with _action_policy_lock:
        return {
            "mode": mode,
            "max_per_run": config.AUTO_ACTION_MAX_PER_RUN,
            **_current_action_guard(),
        }


def set_action_mode(mode: str) -> dict:
    if mode not in ("observe", "review", "auto"):
        raise ValueError("mode 必须是 observe、review 或 auto")
    global _runtime_action_mode
    db.set_runtime_setting("action_mode", mode)
    with _action_policy_lock:
        _runtime_action_mode = mode
        _account_action_modes[config.DB_PATH] = mode
    db.add_audit_log(None, action="policy_change", actor="user",
                     reason=f"处置模式切换为 {mode}", meta={"mode": mode})
    return get_action_policy()


def _reset_action_guard():
    with _action_policy_lock:
        _current_action_guard().update(moved=0, blocked=0, tripped=False)


def _resolve_action(recommended_status: str) -> tuple[str, bool, str]:
    """将检测建议转换成实际动作；返回 (实际状态, 是否移动, 原因)。"""
    if recommended_status == "inbox":
        return "inbox", False, "无需处置"
    mode = _saved_action_mode()
    with _action_policy_lock:
        action_guard = _current_action_guard()
        if mode == "observe":
            return "inbox", False, "观察模式：仅记录处置建议"
        if mode == "review":
            return "inbox", False, "人工确认模式：等待用户确认"
        if action_guard["moved"] >= config.AUTO_ACTION_MAX_PER_RUN:
            action_guard["blocked"] += 1
            action_guard["tripped"] = True
            return "inbox", False, "自动处置熔断：达到单次移动上限"
        action_guard["moved"] += 1
        return recommended_status, True, "自动处置模式：满足移动条件"


def _set_fetch_state(running: bool, operation: str = "", total: int = 0,
                     processed: int = 0, message: str = "", error: str = "",
                     canceled: bool = False, folder_progress=None,
                     current_folder: str = "", folder_omitted: int = 0,
                     persist: bool = True, folder: str = "", folder_limit: int = 0,
                     phase: str = ""):
    global _fetch_state
    if phase:
        assert phase in {"queued", "preparing", "deferred"}
    elif not running:
        phase = "completed" if not error and not canceled else "paused"
    elif not total:
        phase = "scanning"
    elif processed < total:
        phase = "syncing" if operation in ("sync_folders", "sync_folder") else "analyzing"
    else:
        phase = "finalizing"
    with _fetch_state_lock:
        previous = _account_fetch_states.get(config.DB_PATH, {})
        same_operation = previous.get("operation") == operation
        retry_inbox = bool(operation == "sync_folders" and previous.get("running") and
                           (previous.get("retry_inbox") or (previous.get("operation") == "fetch_all" and error)))
        if previous.get("running") and _is_canceled() and (running or operation in ("fetch_all", "sync_folders")):
            canceled = True
        now = time.monotonic()
        _fetch_state = {
            "running": running,
            "operation": operation,
            "total": total,
            "processed": processed,
            "message": message,
            "error": error,
            "canceled": bool(canceled),
            "retry_inbox": retry_inbox,
            "phase": phase,
            "folder_progress": copy.deepcopy(
                (folder_progress if folder_progress is not None else previous.get("folder_progress", []) if same_operation else [])
                [: _MAX_FOLDER_PROGRESS]
            ),
            "current_folder": current_folder,
            "folder": folder,
            "folder_limit": folder_limit,
            "folder_omitted": max(0, int(folder_omitted or 0)),
            "started_at": previous.get("started_at", now) if previous.get("running") else now,
            "updated_at": now,
        }
        _account_fetch_states[config.DB_PATH] = dict(_fetch_state)
    # 同步状态写入数据库，进程退出后仍可判断是否需要续传。
    if persist:
        try:
            status = {"queued": "pending", "deferred": "deferred"}.get(phase)
            status = status or ("canceled" if canceled else "running" if running else "failed" if error else "completed")
            db.save_sync_job(operation or "fetch_all", status=status, retry_inbox=retry_inbox,
                             total=total, processed=processed, message=message, error=error,
                             folder=folder, folder_limit=folder_limit)
        except Exception:
            log.exception("保存同步任务状态失败")


def fetch_phase(db_path=None):
    """Scheduler fast path: do not copy every folder's progress on every tick."""
    with _fetch_state_lock:
        return _account_fetch_states.get(db_path or config.DB_PATH, {}).get("phase", "idle")


def get_live_fetch_state(db_path=None):
    """Process-local truth, explicitly scoped without activating another account."""
    with _fetch_state_lock:
        state = dict(_account_fetch_states.get(db_path or config.DB_PATH, {
            "running": False, "operation": "", "total": 0, "processed": 0,
            "message": "", "error": "", "canceled": False, "phase": "idle",
            "folder_progress": [], "current_folder": "", "folder_omitted": 0}))
        state["folder_progress"] = copy.deepcopy(state.get("folder_progress") or [])
    now = time.monotonic()
    state['elapsed_seconds'] = int(max(0, now - state.pop('started_at', now)))
    state['quiet_seconds'] = int(max(0, now - state.pop('updated_at', now)))
    if not state['running']:
        state.update(elapsed_seconds=0, quiet_seconds=0)
    return state


def get_fetch_state():
    state = get_live_fetch_state()
    if state["running"]:
        return state
    with db.conn() as connection:
        return apply_sync_checkpoint(state, db.visible_sync_job(connection))


def apply_sync_checkpoint(state, persisted):
    """A saved task can be resumed, but only a live worker counts as running."""
    if not state["running"]:
        if persisted and persisted.get("status") in ("running", "pending", "failed", "canceled", "deferred"):
            if state["operation"] != persisted["operation"] or state.get("folder") != persisted.get("folder"):
                state.update(current_folder="", folder_progress=[], folder_omitted=0)
            state.update({
                "operation": persisted.get("operation") or "fetch_all",
                "total": persisted.get("total") or 0,
                "processed": persisted.get("processed") or 0,
                "message": "上次同步中断，可重新同步" if persisted.get("status") in ("running", "pending") else persisted.get("message") or "历史邮件尚未同步完成",
                "error": persisted.get("error") or "",
                "canceled": persisted["status"] == "canceled",
                "phase": "deferred" if persisted["status"] == "deferred" else "paused",
                "folder": persisted.get("folder", ""),
                "folder_limit": persisted.get("folder_limit", 0),
                "resumable": True,
            })
        elif state["phase"] in ("paused", "deferred"):
            state["resumable"] = True
    return state


def is_fetch_running() -> bool:
    """只读取内存状态，账号切换/清空存储时不触碰当前数据库。"""
    with _fetch_state_lock:
        return any(state.get("running") for state in _account_fetch_states.values())


def cancel_fetch(operation: str = "", folder: str = ""):
    global _fetch_cancel
    with _fetch_state_lock:
        state = _account_fetch_states.get(config.DB_PATH)
        if not state or not state['running']:
            return
        if operation and operation != state['operation']:
            if {operation, state['operation']} != {'fetch_all', 'sync_folders'}:
                return
        if folder and folder != state.get('folder'):
            return
        _fetch_cancel = True
        _account_cancellations[config.DB_PATH] = True
        state.update(canceled=True, message="正在取消，等待当前步骤结束…")
        history = state["operation"] in ("fetch_all", "sync_folders")
    if history:
        # Persist user intent now, even when the current IMAP read hasn't
        # returned yet. A restart during that read must not undo the pause.
        with db.conn() as connection:
            connection.execute(
                "UPDATE sync_jobs SET status='canceled',message=? WHERE job_key IN ('mailbox','initialization') "
                "AND operation IN ('fetch_all','sync_folders') AND status IN ('running','pending')",
                ("同步已暂停",),
            )


def _reset_cancel():
    global _fetch_cancel
    _fetch_cancel = False
    _account_cancellations[config.DB_PATH] = False


def _is_canceled():
    return _account_cancellations.get(config.DB_PATH, False)


@account_work
def initialize_mailbox(*, preserve_cancel=False, folders_only=False):
    # Keep the inbox and auxiliary stages together even if a scheduled poll is due.
    _poll_lock.acquire()
    try:
        if folders_only:
            return sync_auxiliary_folders(preserve_cancel=preserve_cancel)
        inbox = fetch_all(continue_with_folders=True, preserve_cancel=preserve_cancel)
        if inbox.get("ok") and not inbox.get("canceled"):
            return sync_auxiliary_folders(preserve_cancel=True, inbox_warning=inbox.get("warning", ""),
                                          inbox_error=inbox.get("error", ""))
        return inbox
    finally:
        _poll_lock.release()


def _rule_summary(scan: dict) -> str:
    parts = [f"{f['code']}({f['detail']})" for f in scan["findings"][:8]]
    return f"规则分 {scan['score']}/100: " + ("; ".join(parts) if parts else "无命中")


def _analyze_url_chains(email: dict) -> tuple[list, list]:
    """对可疑 URL 跟踪跳转链，返回 (findings, chain_results)。

    跟踪在子进程中执行（chain_worker），目标 URL 由邮件内容控制，
    防止慢响应/挂起拖垮主处理管道。
    """
    findings = []
    chain_results = []
    if not email.get("urls"):
        return findings, chain_results
    urls = [u for u in email["urls"][:5] if chains.is_suspicious_for_chain(u)]
    if not urls:
        return findings, chain_results
    for item in chain_worker.analyze_urls(urls, email.get("body_html", "")):
        findings.extend(item.get("findings") or [])
        if item.get("result"):
            chain_results.append(item["result"])
    return findings, chain_results


def _analyze_attachments(email: dict) -> tuple[list, list]:
    """对附件做静态分析，返回 (findings, analysis_results)。"""
    results = attachments.analyze_all_attachments(email)
    findings = []
    for r in results:
        findings.extend(r.get("findings", []))
    return findings, results


def _sync_flags(email_id, flags):
    if flags is not None:
        db.sync_mail_flags(email_id, is_read='\\Seen' in flags, is_starred='\\Flagged' in flags)


def process_message(mail: MailClient, uid: int, raw: bytes,
                    history_rank: int | None = None, *, arrival_kind=None, flags=None) -> dict:
    from . import trash_purge
    if trash_purge.suppressed(config.INBOX_FOLDER, uid, raw):
        return {'status': 'purged', 'verdict': 'clean', 'id': 0}
    state = _account_fetch_states.get(config.DB_PATH, {})
    polling = state.get('operation') == 'poll' and state.get('running')
    arrival_kind = arrival_kind or ('new' if polling else 'history')
    if arrival_kind == 'new' and 'assistant_attention_state' not in db.get_runtime_settings():
        from . import mail_assistant
        mail_assistant.alerts()
    email = parser.parse_message(uid, raw)
    from .verification_codes import extract
    is_code = bool(extract(email))
    allow_history_ai = not is_code and _history_ai_allowed(email, history_rank)
    thread_history = db.list_thread_emails(email.get("thread_id"), limit=8) if email.get("thread_id") else []

    # 1) 发件人画像更新（必须在规则扫描前，因为规则会用到 profile 异常）
    profile = profiles.update_profile_from_email(email)

    # 2) 规则扫描（含行为基线异常）
    scan = rules.scan(email)

    # 3) URL 链路与附件深度分析。历史首次导入可能有数千封邮件：全部做
    # 解压、文档解析和网络跳转检查会长期占用 CPU/磁盘。最新一段历史完整
    # 检查；更早邮件先走快速规则，规则已命中风险时仍自动升级为深度检查。
    deep_history = (
        history_rank is None
        or history_rank <= config.HISTORY_DEEP_SCAN_LIMIT
        or scan["score"] >= config.LLM_REVIEW_SCORE
    )
    url_findings, url_chain_results = _analyze_url_chains(email) if deep_history else ([], [])
    att_findings, att_analysis_results = _analyze_attachments(email) if deep_history else ([], [])
    # New/recent mail gets visual review. Old backlog only uses it when cheap
    # local evidence has already crossed the review threshold.
    visual_review = multimodal.analyze_images(email) \
        if allow_history_ai or scan["score"] >= config.LLM_REVIEW_SCORE else None
    visual_findings = multimodal.to_findings(visual_review)
    if visual_review:
        att_analysis_results.append({"type": "multimodal_visual_review", **visual_review})
    scan["findings"].extend(url_findings)
    scan["findings"].extend(att_findings)
    scan["findings"].extend(visual_findings)
    scan["findings"].extend(thread_guard.detect(email, thread_history))
    scan["findings"] = policy.apply(scan["findings"])
    scan["spam_findings"] = policy.apply(scan["spam_findings"])
    scan["findings"] = policy.apply_allowlist(scan["findings"], scan.get("allowlist"))
    if scan.get("allowlist"):
        scan["spam_findings"] = []
    scan["score"] = min(100, sum(f["weight"] for f in scan["findings"]))
    # 重新判定 verdict
    limits = policy.thresholds()
    scan["verdict"] = "phishing" if scan["score"] >= limits["quarantine_score"] else (
        "suspicious" if scan["score"] >= limits["review_score"] else "clean")

    verdict = scan["verdict"]
    status = "inbox"
    llm_phishing, llm_reasons = None, []
    review_source = "rule"

    # 4) 多轮上下文：获取 thread summary
    thread_summary = threads.get_thread_summary(email.get("thread_id"))

    # 5) LLM 安全复核
    if scan["score"] >= config.LLM_REVIEW_SCORE and llm_client.available():
        review = llm_analyze.security_review(email, _rule_summary(scan), thread_summary)
        if review:
            llm_phishing = 1 if review["phishing"] else 0
            llm_reasons = review["reasons"] + review["evidence"]
            review_source = "llm"
            if review["phishing"] and review["confidence"] >= 0.6:
                verdict = "phishing"
            elif not review["phishing"] and review["confidence"] >= 0.8 \
                    and verdict == "suspicious":
                verdict = "clean"
            if review["is_spam"] and not review["phishing"]:
                status = "spam"

    # 6) 无 LLM 或 LLM 未判垃圾时的纯规则垃圾判定
    if status == "inbox" and verdict == "clean" and scan["spam_score"] >= limits["spam_score"]:
        status = "spam"

    # 7) 钓鱼 → 隔离
    if verdict == "phishing":
        status = "quarantine"

    recommended_status = status
    if arrival_kind == 'history':
        # Classify the backlog but never move, delete or create server folders
        # while reconstructing the user's mailbox, even with live filtering on.
        actual_status, action_taken, action_reason = "inbox", False, "历史邮件只读同步，保留处置建议"
    else:
        actual_status, action_taken, action_reason = _resolve_action(recommended_status)

    # Preserve the import budget and code exclusions at ingestion. Only
    # optional work analysis moves off the delivery path, never safety checks.
    analyze = (recommended_status == "inbox" and allow_history_ai and llm_client.available()
               and not email.get("body_decode_warning")
               and (config.LLM_ANALYZE_ALL or scan["spam_score"] < 15))

    # 9) 提取最终落地域/IP（取第一个 URL 链结果）
    final_domain = url_chain_results[0].get("final_domain") if url_chain_results else None
    final_ip = url_chain_results[0].get("final_ip") if url_chain_results else None

    # 10) 入库
    record = {
        'arrival_kind': arrival_kind,
        "uid": uid,
        "folder": config.INBOX_FOLDER,
        "message_id": email["message_id"],
        "in_reply_to": email.get("in_reply_to"),
        "references_header": email.get("references_header"),
        "thread_id": email.get("thread_id"),
        "sender_profile_id": profile.get("id") if profile else None,
        "subject": email["subject"],
        "from_addr": email["from_addr"],
        "from_name": email["from_name"],
        "to_addr": email["to_addr"],
        "cc_addr": email.get("cc_addr", ""),
        "recipient_names": email.get("recipient_names") or {},
        "date": email["date"],
        "snippet": email["snippet"],
        "body_text": email["body_text"],
        "urls": email["urls"],
        "attachments": email["attachments"],
        "attachment_analysis": att_analysis_results,
        "auth": scan["auth"],
        "score": scan["score"],
        "verdict": verdict,
        "findings": scan["findings"] + scan["spam_findings"],
        "spam_score": scan["spam_score"],
        "llm_phishing": llm_phishing,
        "llm_reasons": llm_reasons + ([f"视觉复核：{visual_review.get('summary', '')}"] if visual_review else []),
        "status": actual_status,
        "recommended_status": recommended_status,
        "action_mode": "observe" if arrival_kind == 'history' else get_action_policy()["mode"],
        "action_taken": 1 if action_taken else 0,
        "action_reason": action_reason,
        "url_chain": url_chain_results,
        "final_landing_domain": final_domain,
        "final_landing_ip": final_ip,
        "review_source": review_source,
        "raw_path": email["raw_path"],
        "list_unsubscribe": str(email.get("list_unsubscribe") or "")[:500],
        "is_automated": 1 if (
            email.get("list_unsubscribe")
            or str(email.get("precedence") or "").lower() in ("bulk", "list", "junk")
            or str((email.get("headers") or {}).get("auto-submitted") or "").lower() not in ("", "no")
        ) else 0,
        "processing_complete": 0,
    }
    record['_purge_digest'] = trash_purge.digest(raw)
    email_id = db.upsert_email(record)
    if not email_id:
        try:
            trash_purge.discard_raw(record['raw_path'], record['_purge_digest'])
        except (OSError, ValueError):
            log.warning('已删除邮件的同步原文等待本地清理')
        return {'status': 'purged', 'verdict': 'clean', 'id': 0}

    _sync_flags(email_id, flags)

    # 11) 保存 URL 链详情到 url_chains 表
    for chain_result in url_chain_results:
        db.save_url_chain(
            email_id,
            chain_result["chain"][0]["url"] if chain_result.get("chain") else "",
            chain_result.get("chain", []),
            chain_result.get("final_url"),
            chain_result.get("final_domain"),
            chain_result.get("final_ip"),
            chain_result.get("status", ""),
        )

    # Make local context available to the next message's safety review.
    summarize = False
    try:
        has_context = threads.update_thread(email_id, {**email, "id": email_id}, allow_ai=False)
        summarize = bool(has_context and history_rank is None and not is_code and llm_client.available())
    except Exception:
        log.exception("更新 thread 失败 email_id=%s", email_id)

    # 14) 服务器端移动（隔离/垃圾）；失败时回写为收件箱，避免状态与邮箱不一致
    old_status = "inbox"
    if action_taken:
        try:
            if actual_status == "quarantine":
                target_uid, target_folder = mail.move_to_quarantine(uid, config.INBOX_FOLDER)
                db.set_mail_state(email_id, folder=target_folder, uid=target_uid)
            elif actual_status == "spam":
                target_uid, target_folder = mail.move_to_spam(uid, config.INBOX_FOLDER)
                db.set_mail_state(email_id, folder=target_folder, uid=target_uid)
        except Exception as exc:
            actual_status = "inbox"
            action_taken = False
            action_reason = f"移动失败，已安全降级：{exc}"
            db.set_status(email_id, "inbox", config.INBOX_FOLDER)
            with db.conn() as c:
                c.execute("UPDATE emails SET action_taken=0, action_reason=? WHERE id=?",
                          (action_reason, email_id))
            log.exception("自动移动失败 uid=%s", uid)

    # 15) 审计日志
    if action_taken:
        db.add_audit_log(
            email_id, action=f"move_{actual_status}", old_status=old_status, new_status=actual_status,
            actor="system", reason=_rule_summary(scan),
            meta={"score": scan["score"], "verdict": verdict, "review_source": review_source,
                  "action_mode": get_action_policy()["mode"]},
        )
    elif recommended_status != "inbox":
        db.add_audit_log(
            email_id, action=f"recommend_{recommended_status}", old_status="inbox", new_status="inbox",
            actor="system", reason=action_reason,
            meta={"score": scan["score"], "verdict": verdict, "recommended_status": recommended_status},
        )

    db.finish_email_processing(email_id, analyze=analyze, summarize=summarize)
    if arrival_kind == 'new' and not is_code and recommended_status == 'inbox' and verdict == 'clean':
        from .assistant_plans import route_new
        route_new(mail, email_id)
    if arrival_kind == 'new':
        try:
            from .mailbox_jobs import notify_new_message
            notify_new_message(email_id)
        except Exception:
            log.exception('新邮件通知失败 email_id=%s', email_id)

    if (analyze or summarize) and not polling:
        mail_enrichment.schedule()

    log.info("处理 uid=%s [%s|%s|score=%s] %s",
             uid, actual_status, verdict, scan["score"], email["subject"][:50])
    return {"status": actual_status, "recommended_status": recommended_status,
            "action_taken": action_taken, "verdict": verdict,
            "score": scan["score"], "email_id": email_id}


@account_work
def poll_once(*, preserve_cancel=False) -> dict:
    """拉取并处理一批新邮件。已在运行时返回跳过。"""
    if not _poll_lock.acquire(blocking=False):
        return {"ok": False, "busy": True, "msg": "上一次拉取仍在进行"}
    try:
        if not preserve_cancel:
            _reset_cancel()
        _reset_action_guard()
        _set_fetch_state(True, operation="poll", message="正在拉取新邮件...")
        result = {"ok": True, "fetched": 0, "quarantined": 0, "errors": 0,
                  "oversized": 0, "notifications_delivered": True}
        with MailClient() as mail:
            messages = mail.fetch_new(limit=config.INITIAL_FETCH_LIMIT)
            _set_fetch_state(True, operation="poll", total=len(messages),
                             message=f"发现 {len(messages)} 封新邮件，正在处理...")
            if isinstance(messages, RawMessageBatch):
                download = {'index': 0}
                def on_start(uid, idx, total):
                    download['index'] = idx
                    _set_fetch_state(True, operation="poll", total=total, processed=idx - 1,
                                     message=f"正在下载第 {idx}/{total} 封邮件（UID {uid}）...", persist=False)
                messages.on_start = on_start
                mail.on_download_progress = lambda uid, received, size: _set_fetch_state(
                    True, operation="poll", total=len(messages), processed=download['index'] - 1,
                    message=f"下载邮件 {uid}：{received / 1048576:.1f}/{size / 1048576:.1f} MB", persist=False)
            for idx, (uid, raw) in enumerate(messages, 1):
                if _is_canceled():
                    _set_fetch_state(False, operation="poll", total=len(messages),
                                     processed=idx - 1, canceled=True,
                                     message=f"已取消，处理了 {idx - 1}/{len(messages)} 封")
                    return {**result, "canceled": True}
                if db.already_processed(config.INBOX_FOLDER, uid):
                    db.clear_mail_fetch_retry(config.INBOX_FOLDER, uid)
                    db.set_last_uid(config.INBOX_FOLDER, uid)
                    continue
                try:
                    from .mail_recovery import recover_large, MAX_MANUAL_BYTES
                    history = (isinstance(messages, RawMessageBatch) and
                               messages.history_uid is not None and uid <= messages.history_uid)
                    if isinstance(raw, OversizedMessageError) and raw.size <= MAX_MANUAL_BYTES:
                        r = recover_large(mail, config.INBOX_FOLDER, uid, raw.size, history=history)
                        result['large_recovered'] = True
                    else:
                        if isinstance(raw, Exception):
                            raise raw
                        if raw is None:
                            raise RuntimeError(f'邮件 {uid} 正文暂未返回，将在下次同步重试')
                        _set_fetch_state(True, operation="poll", total=len(messages),
                                         processed=idx,
                                         message=f"正在处理第 {idx}/{len(messages)} 封...", persist=False)
                        flags = None
                        if isinstance(messages, RawMessageBatch):
                            flags = getattr(mail, 'fetched_flags', None) if messages.fetcher else messages.flags
                        r = process_message(mail, uid, raw, arrival_kind='history' if history else 'new',
                                            flags=flags)
                    result['fetched'] += 1
                    if r["status"] == "quarantine":
                        result["quarantined"] += 1
                    db.clear_mail_fetch_retry(config.INBOX_FOLDER, uid)
                except Exception as exc:
                    log.exception("处理邮件失败 uid=%s", uid)
                    if isinstance(exc, OversizedMessageError):
                        result['oversized'] += 1
                    else:
                        result["errors"] += 1
                    db.defer_mail_fetch(config.INBOX_FOLDER, uid, str(exc),
                                        size=raw.size if isinstance(raw, OversizedMessageError) else 0,
                                        retry_after=86400 if isinstance(exc, OversizedMessageError) else None)
                db.set_last_uid(config.INBOX_FOLDER, uid)
        summary = db.mail_fetch_retry_summary(config.INBOX_FOLDER)
        if result.get('large_recovered'):
            db.set_runtime_setting('oversized_mail_count', str(summary.get('oversized', 0)))
        deferred = summary['count'] - summary.get('oversized', 0)
        result['deferred'] = deferred
        final_error = f"{deferred} 封邮件暂未完成，已安排单独重试；其他邮件继续同步" if deferred else ""
        final_message = final_error or (f"完成；{summary['oversized']} 封邮件超过 256 MB，需在原邮箱下载" if summary.get('oversized')
                                        else f"完成，共处理 {result['fetched']} 封")
        _set_fetch_state(False, operation="poll", total=len(messages),
                         processed=len(messages), error=final_error,
                         message=final_message)
        return result
    except Exception as e:
        _set_fetch_state(False, operation="poll", error=str(e), message="拉取失败")
        raise
    finally:
        _poll_lock.release()
        # A single wake-up after the batch leaves arriving bodies their full
        # IO budget. Also recover work after restart or a partial poll.
        mail_enrichment.schedule(recover=True)


class _InboxPriority:
    """Cooperatively check arrivals while a history task owns the mailbox lock.

    The history cursor is deliberately untouched: older failed UIDs must still
    be retried. Each checkpoint is bounded so history continues to make progress.
    """
    def __init__(self, ceiling=None):
        if ceiling is None:
            with db.conn() as c:
                ceiling = c.execute("SELECT COALESCE(MAX(uid),0) FROM emails WHERE folder=? AND typeof(uid)='integer' AND is_local_archive=0",
                                    (config.INBOX_FOLDER,)).fetchone()[0]
            # A large, failed or intentionally skipped newest history item may
            # have no row. Auxiliary-folder work must not announce it as new.
            ceiling = max(ceiling, db.history_uid(config.INBOX_FOLDER) or 0,
                          db.get_last_uid(config.INBOX_FOLDER))
        self.ceiling = int(ceiling)
        self.checked_at = time.monotonic()

    def check(self, mail):
        now = time.monotonic()
        if _is_canceled() or now - self.checked_at < 30:
            return
        self.checked_at = now
        try:
            mail.select_folder(config.INBOX_FOLDER, readonly=True)
            uids = sorted(int(uid) for uid in mail.client.search(['UID', f'{self.ceiling + 1}:*'])
                          if int(uid) > self.ceiling and not db.already_processed(config.INBOX_FOLDER, int(uid)))[:10]
            blocked = False
            arrivals = RawMessageBatch(mail.client, config.INBOX_FOLDER, uids, tolerate_missing=True)
            for uid, raw in arrivals:
                if _is_canceled():
                    return
                try:
                    if raw is None:
                        raise RuntimeError(f'邮件 {uid} 正文暂未返回')
                    process_message(mail, uid, raw, arrival_kind='new', flags=arrivals.flags)
                    if not blocked:
                        self.ceiling = uid
                except Exception:
                    blocked = True
                    log.exception('优先收信暂未完成 uid=%s，将重试并继续处理其他邮件', uid)
        except Exception:
            log.exception('历史同步期间检查新邮件失败，将继续重试')


@account_work
def fetch_all(batch: int = 50, continue_with_folders: bool = False, *, preserve_cancel: bool = False) -> dict:
    """拉取收件箱全部未处理邮件（历史补全）。后台分批执行。"""
    if not _poll_lock.acquire(blocking=False):
        return {"ok": False, "msg": "上一次拉取仍在进行"}
    try:
        if not preserve_cancel:
            _reset_cancel()
        _reset_action_guard()
        _set_fetch_state(True, operation="fetch_all", message="正在扫描未处理邮件...")
        result = {"ok": True, "fetched": 0, "quarantined": 0, "errors": 0, "oversized": 0}
        with MailClient() as mail:
            mail.select_folder(config.INBOX_FOLDER, readonly=True, reset_generation=True)
            server_uids = list(mail.client.search(["ALL"]))
            ceiling = max(server_uids, default=0)
            priority = _InboxPriority(ceiling)
            # Avoid opening one SQLite connection per server UID before the
            # first readable message appears. Interrupted rows still need work.
            known = db.folder_uids(config.INBOX_FOLDER, processed_only=True)
            if not refresh_inbox_flags(mail, [uid for uid in server_uids if uid in known]):
                _set_fetch_state(False, operation="fetch_all", canceled=True, message="同步已暂停")
                return {**result, "canceled": True}
            boundary = db.history_uid(config.INBOX_FOLDER)
            if boundary is None:
                boundary = db.legacy_inbox_boundary(config.INBOX_FOLDER) or ceiling
                db.begin_inbox_history(config.INBOX_FOLDER, boundary)
            all_uids = [u for u in server_uids if u not in known]
            if not all_uids:
                db.set_runtime_setting("oversized_mail_count", "0")
                db.reconcile_folder(config.INBOX_FOLDER, server_uids)
                _set_fetch_state(bool(continue_with_folders), operation="sync_folders" if continue_with_folders else "fetch_all",
                                 message="收件箱已完成，正在准备其他文件夹…" if continue_with_folders else "没有更多未处理邮件")
                return {**result, "msg": "没有更多未处理邮件"}
            all_uids = _ordered_history_uids(all_uids)
            total = len(all_uids)
            log.info("fetch_all 发现 %s 封未处理邮件", total)
            _set_fetch_state(True, operation="fetch_all", total=total,
                             message=f"发现 {total} 封未处理邮件，正在分批处理...")
            processed = 0
            history_offset = db.count_history_imported(max(config.HISTORY_AI_LIMIT, config.HISTORY_DEEP_SCAN_LIMIT))
            batch = max(1, min(batch, 50))
            for i in range(0, total, batch):
                if _is_canceled():
                    _set_fetch_state(False, operation="fetch_all", total=total,
                                     processed=processed, canceled=True,
                                     message=f"已取消，处理了 {processed}/{total} 封")
                    return {**result, "canceled": True}
                batch_uids = all_uids[i:i + batch]
                mail.select_folder(config.INBOX_FOLDER, readonly=True)
                sizes = mail.client.fetch(batch_uids, ["RFC822.SIZE"])
                for uid in _ordered_history_uids(batch_uids):
                    priority.check(mail)
                    if _is_canceled():
                        _set_fetch_state(False, operation="fetch_all", total=total,
                                         processed=processed, canceled=True,
                                         message=f"已取消，处理了 {processed}/{total} 封")
                        return {**result, "canceled": True}
                    size_item = sizes.get(uid, {})
                    raw_size = int(size_item.get(b"RFC822.SIZE") or size_item.get("RFC822.SIZE") or 0)
                    if raw_size > 50 * 1024 * 1024:
                        from .mail_recovery import recover_large, MAX_MANUAL_BYTES
                        processed += 1
                        if raw_size > MAX_MANUAL_BYTES:
                            result["oversized"] += 1
                            db.defer_mail_fetch(config.INBOX_FOLDER, uid,
                                '邮件超过 256 MB，请在原邮箱下载原件', size=raw_size, retry_after=86400)
                        else:
                            try:
                                recover_large(mail, config.INBOX_FOLDER, uid, raw_size, history=uid <= boundary)
                                result["fetched"] += 1
                            except Exception as exc:
                                result["errors"] += 1
                                db.defer_mail_fetch(config.INBOX_FOLDER, uid, '历史大邮件下载失败：' + str(exc), size=raw_size)
                                log.exception("大邮件分段下载失败 uid=%s", uid)
                        continue
                    mail.select_folder(config.INBOX_FOLDER, readonly=True)
                    data = mail.client.fetch([uid], ["BODY.PEEK[]", "FLAGS"])
                    if uid not in data or b"BODY[]" not in data[uid]:
                        result["errors"] += 1
                        processed += 1
                        continue
                    processed += 1
                    try:
                        _set_fetch_state(True, operation="fetch_all", total=total,
                                         processed=processed,
                                         message=f"正在解析并进行安全与 AI 分析：{processed}/{total}",
                                         persist=processed % 25 == 0)
                        raw = data[uid][b"BODY[]"]
                        flags = message_flags(data[uid])
                        if uid > boundary:
                            r = process_message(mail, uid, raw, arrival_kind='new', flags=flags)
                        else:
                            r = process_message(mail, uid, raw, history_offset + processed, flags=flags)
                        result["fetched"] += 1
                        if r["status"] == "quarantine":
                            result["quarantined"] += 1
                    except Exception:
                        log.exception("处理邮件失败 uid=%s", uid)
                        result["errors"] += 1
            priority.check(mail)
            if not result["errors"] and not result["oversized"]:
                # Priority checks may have imported mail after the first scan.
                mail.select_folder(config.INBOX_FOLDER, readonly=True)
                db.reconcile_folder(config.INBOX_FOLDER, list(mail.client.search(['ALL'])))
        final_error = f"仍有 {result['errors']} 封处理失败，可点击继续同步重试" if result["errors"] else ""
        warning = f"{result['oversized']} 封邮件超过 256 MB，请在原邮箱下载原件" if result["oversized"] else ""
        result["error"] = final_error
        result["warning"] = warning
        db.set_runtime_setting("oversized_mail_count", str(result["oversized"]))
        final_message = "；".join(part for part in (final_error, warning) if part)
        _set_fetch_state(bool(continue_with_folders),
                         operation="sync_folders" if continue_with_folders else "fetch_all", total=total,
                         processed=processed, error=final_error,
                         message=(f"收件箱已检查 {processed}/{total} 封，正在准备其他文件夹…" if continue_with_folders
                                  else final_message or f"完成，共处理 {result['fetched']} 封"))
        log.info("fetch_all 完成: %s", result)
        return result
    except Exception as e:
        _set_fetch_state(False, operation="fetch_all", error=str(e), message="拉取失败")
        raise
    finally:
        _poll_lock.release()


def _store_folder_message(folder: str, role: str, uid: int, raw: bytes, flags: list[str] | None) -> int:
    from . import trash_purge
    if trash_purge.suppressed(folder, uid, raw):
        return 0
    existing = db.get_email_by_folder_uid(folder, uid)
    if existing:
        # 即使邮件已同步，也刷新附件元数据，让新版 MIME 规则能修正历史签名图片。
        attachments = parser.attachment_metadata(raw)
        if attachments != (existing.get("attachments") or []):
            db.update_attachment_metadata(existing["id"], attachments)
        _sync_flags(existing["id"], flags)
        with db.conn() as connection:
            connection.execute(
                "UPDATE emails SET remote_missing=0 WHERE id=? AND COALESCE(pending_action,'')=''",
                (existing["id"],),
            )
            if existing.get("status") != role:
                connection.execute("UPDATE emails SET status=?,folder=? WHERE id=?", (role, folder, existing["id"]))
            if role == 'sent':
                db.queue_discovered_sent_copy(connection, existing["id"])
        return existing["id"]
    parsed = parser.parse_message(uid, raw, folder=folder)
    record = {
        "uid": uid, "folder": folder, "message_id": parsed.get("message_id"),
        "in_reply_to": parsed.get("in_reply_to"), "references_header": parsed.get("references_header"),
        "thread_id": parsed.get("thread_id"), "subject": parsed.get("subject"),
        "from_addr": parsed.get("from_addr"), "from_name": parsed.get("from_name"),
        "to_addr": parsed.get("to_addr"), "recipient_names": parsed.get("recipient_names") or {},
        "cc_addr": parsed.get("cc_addr", ""),
        "date": parsed.get("date"),
        "snippet": parsed.get("snippet"), "body_text": parsed.get("body_text"),
        "body_html": parsed.get("body_html"), "urls": parsed.get("urls"),
        "attachments": parsed.get("attachments"), "summary": parsed.get("snippet"),
        "score": 0, "verdict": "clean", "findings": [], "status": role,
        "recommended_status": role, "review_source": "folder_sync",
        "action_mode": "observe", "action_taken": 0,
        "action_reason": "服务端文件夹只读同步，不执行安全移动", "raw_path": parsed.get("raw_path"),
    }
    record['_purge_digest'] = trash_purge.digest(raw)
    email_id = db.upsert_email(record)
    if not email_id:
        try:
            trash_purge.discard_raw(record['raw_path'], record['_purge_digest'])
        except (OSError, ValueError):
            log.warning('已删除邮件的同步原文等待本地清理')
        return 0
    _sync_flags(email_id, flags)
    return email_id


def repair_inline_attachment_metadata() -> dict:
    """一次性修复历史邮件中被误当作附件的正文/签名图片。"""
    action = "repair_inline_attachment_metadata_v1"
    if db.audit_action_exists(action):
        return {"ok": True, "checked": 0, "updated": 0, "skipped": True}
    checked = updated = 0
    for row in db.list_inline_attachment_candidates():
        metadata = parser.attachment_metadata_from_path(row.get("raw_path"))
        if metadata is None:
            continue
        checked += 1
        if metadata != (row.get("attachments") or []):
            db.update_attachment_metadata(row["id"], metadata)
            updated += 1
    db.add_audit_log(None, action, actor="system", reason="修正正文内嵌图片的附件分类",
                     meta={"checked": checked, "updated": updated})
    return {"ok": True, "checked": checked, "updated": updated, "skipped": False}


def repair_mojibake_bodies() -> dict:
    """修复历史乱码正文，并移除明确由乱码诱发的模型证据后重算风险。"""
    action = "repair_mojibake_bodies_v1"
    if db.audit_action_exists(action):
        return {"ok": True, "checked": 0, "updated": 0, "skipped": True}
    checked = updated = 0
    encoding_terms = re.compile(r"乱码|编码(?:错误|异常|攻击)|乱码注入|恶意混淆")
    limits = policy.thresholds()
    for row in db.iter_emails():
        old_body = row.get("body_text") or ""
        raw_path = row.get("raw_path") or ""
        if not parser.looks_corrupted(old_body) or not os.path.isfile(raw_path):
            continue
        checked += 1
        try:
            with open(raw_path, "rb") as source:
                parsed = parser.parse_message(
                    int(row.get("uid") or 0), source.read(), save_raw=False,
                    folder=row.get("folder") or config.INBOX_FOLDER,
                )
        except Exception:
            log.exception("历史乱码正文重解析失败 email_id=%s", row.get("id"))
            continue
        if parsed.get("body_decode_warning") or parser.looks_corrupted(parsed.get("body_text", "")):
            continue

        findings = []
        for finding in row.get("findings") or []:
            detail = str(finding.get("detail") or "")
            if finding.get("code") == "VISION_SOCIAL_ENGINEERING" and encoding_terms.search(detail):
                continue
            findings.append(finding)
        score = min(100, sum(max(0, int(item.get("weight") or 0)) for item in findings))
        verdict = "phishing" if score >= limits["quarantine_score"] else (
            "suspicious" if score >= limits["review_score"] else "clean"
        )
        summary = row.get("summary") or ""
        if not summary or parser.looks_corrupted(summary):
            summary = parsed.get("snippet") or "正文已完成编码修复"
        recommended = "quarantine" if verdict == "phishing" else "inbox"
        with db.conn() as connection:
            connection.execute(
                "UPDATE emails SET snippet=?,body_text=?,body_html=?,urls=?,summary=?,score=?,verdict=?,"
                "findings=?,llm_phishing=NULL,llm_reasons='[]',review_source='encoding_repair',"
                "recommended_status=?,action_reason=? WHERE id=?",
                (parsed.get("snippet"), parsed.get("body_text"), parsed.get("body_html"),
                 json.dumps(parsed.get("urls") or [], ensure_ascii=False), summary, score, verdict,
                 json.dumps(findings, ensure_ascii=False), recommended,
                 "正文编码已修复并重新计算风险；未自动移动服务器邮件", row["id"]),
            )
        updated += 1
    db.add_audit_log(None, action, actor="system", reason="修复历史正文乱码并撤销乱码诱发的模型证据",
                     meta={"checked": checked, "updated": updated})
    return {"ok": True, "checked": checked, "updated": updated, "skipped": False}


def repair_html_style_bodies() -> dict:
    """Reparse historical HTML-only mail whose stored preview contains CSS."""
    action = "repair_html_style_bodies_v1"
    if db.audit_action_exists(action):
        return {"ok": True, "checked": 0, "updated": 0, "skipped": True}
    checked = updated = 0
    for row in db.iter_emails():
        if not any(parser.has_css_leak(row.get(key)) for key in ("body_text", "snippet", "summary")):
            continue
        raw_path = row.get("raw_path") or ""
        if not os.path.isfile(raw_path):
            continue
        checked += 1
        try:
            with open(raw_path, "rb") as source:
                parsed = parser.parse_message(
                    int(row.get("uid") or 0), source.read(), save_raw=False,
                    folder=row.get("folder") or config.INBOX_FOLDER,
                )
        except Exception:
            log.exception("历史 HTML 正文重解析失败 email_id=%s", row.get("id"))
            continue
        if not parsed.get("body_text") or parser.has_css_leak(parsed["body_text"]):
            continue
        summary = "" if parser.has_css_leak(row.get("summary")) else row.get("summary")
        with db.conn() as connection:
            connection.execute(
                "UPDATE emails SET snippet=?,body_text=?,body_html=?,urls=?,summary=? WHERE id=?",
                (parsed["snippet"], parsed["body_text"], parsed["body_html"],
                 json.dumps(parsed.get("urls") or [], ensure_ascii=False), summary, row["id"]),
            )
            if connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='email_vectors'"
            ).fetchone():
                connection.execute("DELETE FROM email_vectors WHERE email_id=?", (row["id"],))
        updated += 1
    db.add_audit_log(None, action, actor="system", reason="修复历史邮件正文混入 CSS 样式",
                     meta={"checked": checked, "updated": updated})
    return {"ok": True, "checked": checked, "updated": updated, "skipped": False}


def repair_retired_security_signals() -> dict:
    """Remove retired AUTH_NONE and reapply built-in business-domain trust.

    Existing rows keep their server folder. Only local evidence, score, verdict and
    recommendation are corrected, so startup repair cannot move user mail.
    """
    action = "retire_auth_none_and_trust_business_domains_v1"
    if db.audit_action_exists(action):
        return {"ok": True, "checked": 0, "updated": 0, "skipped": True}
    checked = updated = 0
    limits = policy.thresholds()
    non_blocking_url_codes = {
        "URL_IP", "URL_AT", "URL_PUNYCODE", "URL_SHORT", "URL_TLD", "URL_ANCHOR",
        "URL_LOOKALIKE", "URL_CHAIN_ERROR", "URL_REDIRECT_CHAIN", "URL_FINAL_LOOKALIKE",
        "URL_SHORT_EXPANDED", "URL_ANOMALY",
    }
    for row in db.iter_emails():
        original = row.get("findings") or []
        trusted_sender = policy.allowlist_match(row.get("from_addr", ""))
        trusted_landing = policy.is_trusted_domain(row.get("final_landing_domain", ""))
        findings = [item for item in original if item.get("code") != "AUTH_NONE"]
        if trusted_sender:
            findings = policy.apply_allowlist(findings, trusted_sender)
            if trusted_sender.get("id") == 0:
                findings = [item for item in findings if item.get("code") not in {
                    "DOMAIN_LOOKALIKE", "SENDER_LOOKALIKE", "DISPLAY_SPOOF", "DNS_MX", "DNS_SPF",
                }]
        if trusted_landing:
            findings = [item for item in findings if item.get("code") not in non_blocking_url_codes]
        if findings == original:
            continue
        checked += 1
        score = min(100, sum(max(0, int(item.get("weight") or 0)) for item in findings))
        verdict = row.get("verdict") or "clean"
        if row.get("review_source") != "llm" and row.get("feedback") not in ("fp", "fn"):
            verdict = "phishing" if score >= limits["quarantine_score"] else (
                "suspicious" if score >= limits["review_score"] else "clean"
            )
        recommended = row.get("recommended_status") or "inbox"
        if recommended == "quarantine" and verdict != "phishing":
            recommended = "inbox"
        with db.conn() as connection:
            connection.execute(
                "UPDATE emails SET findings=?,score=?,verdict=?,recommended_status=?,action_reason=? WHERE id=?",
                (json.dumps(findings, ensure_ascii=False), score, verdict, recommended,
                 "已移除无效认证缺失信号并应用可信业务域名；未移动服务器邮件", row["id"]),
            )
        updated += 1
    db.add_audit_log(None, action, actor="system", reason="移除 AUTH_NONE 并应用内置业务域名白名单",
                     meta={"checked": checked, "updated": updated})
    return {"ok": True, "checked": checked, "updated": updated, "skipped": False}


def repair_local_mail_data() -> dict:
    from .mail_originals import compact_legacy_copies
    compact_legacy_copies()
    return {
        "attachments": repair_inline_attachment_metadata(),
        "encoding": repair_mojibake_bodies(),
        "html_style": repair_html_style_bodies(),
        "security_rules": repair_retired_security_signals(),
    }


def _sync_one_folder(mail: MailClient, mailbox: dict, limit: int = 0,
                     progress_callback=None) -> int:
    folder = mailbox["name"]
    role = mailbox_role(mailbox)
    imported, seen_uids = 0, []
    known_uids = db.folder_uids(folder)
    priority = getattr(mail, '_mailai_inbox_priority', None)
    if not isinstance(priority, _InboxPriority):
        priority = mail._mailai_inbox_priority = _InboxPriority()
    for uid, raw, flags in mail.fetch_folder(folder, limit, known_uids):
        if folder != config.INBOX_FOLDER:
            priority.check(mail)
        if _is_canceled():
            break
        if raw is None:
            existing = db.get_email_by_folder_uid(folder, uid)
            if existing:
                _sync_flags(existing["id"], flags)
                with db.conn() as connection:
                    connection.execute(
                        "UPDATE emails SET remote_missing=0 WHERE id=? AND COALESCE(pending_action,'')=''",
                        (existing["id"],),
                    )
                    if role == 'sent':
                        db.queue_discovered_sent_copy(connection, existing["id"])
        else:
            _store_folder_message(folder, role, uid, raw, flags)
        seen_uids.append(uid)
        imported += 1
        if progress_callback:
            progress_callback(imported)
    missing = db.reconcile_folder(folder, seen_uids) if limit == 0 and not _is_canceled() else 0
    db.add_audit_log(None, "folder_sync", actor="system", reason=f"同步文件夹 {folder}",
                     meta={"imported": imported, "remote_missing": missing, "role": role})
    return imported


@account_work
def sync_mail_folder(folder: str, limit: int = 0, *, resume: bool = False) -> dict:
    """Synchronize one server folder without running phishing analysis or moving mail."""
    if not _poll_lock.acquire(blocking=False):
        return {"ok": False, "msg": "上一次同步仍在进行"}
    detail = []
    folder_total = 0
    try:
        if not resume:
            paused = db.get_sync_job("paused")
            if paused and paused["operation"] == "sync_folder" and paused["folder"] == folder:
                return {"ok": True, "folder": folder, "paused": True}
        _reset_cancel()
        with MailClient() as mail:
            mailbox = next((item for item in mail.list_mailboxes() if item["name"] == folder), None)
            if not mailbox or not mailbox.get("selectable", True):
                raise ValueError("服务端文件夹不存在或不可读取")
            folder_total = min(int(mailbox.get("messages") or 0), limit) if limit else int(mailbox.get("messages") or 0)
            detail = [{"name": folder[:160], "role": mailbox_role(mailbox), "total": folder_total,
                       "processed": 0, "status": "running", "error": ""}]
            _set_fetch_state(True, operation="sync_folder", total=folder_total,
                             message=f"正在同步 {folder}...", folder_progress=detail,
                             current_folder=folder[:160], folder=folder, folder_limit=limit)
            last_update = [0.0]
            def report(count):
                now = time.monotonic()
                if count < folder_total and now - last_update[0] < .25:
                    return
                last_update[0] = now
                detail[0]["processed"] = count
                _set_fetch_state(True, operation="sync_folder", total=folder_total,
                                 processed=count, message=f"正在同步 {folder}：{count}/{folder_total}",
                                 folder_progress=detail, current_folder=folder[:160], persist=False,
                                 folder=folder, folder_limit=limit)
            imported = _sync_one_folder(mail, mailbox, limit, report)
            detail[0].update(processed=imported, status="completed" if not _is_canceled() else "canceled")
        _set_fetch_state(False, operation="sync_folder", total=folder_total, processed=imported,
                         canceled=_is_canceled(), folder_progress=detail, current_folder=folder[:160],
                         folder=folder, folder_limit=limit,
                         message=f"{folder} 同步完成，共 {imported} 封" if not _is_canceled() else f"{folder} 同步已取消")
        return {"ok": True, "folder": folder, "role": mailbox_role(mailbox), "imported": imported}
    except Exception as exc:
        if detail:
            detail[0].update(status="failed", error=str(exc)[:160])
        _set_fetch_state(False, operation="sync_folder", error=str(exc), message=f"{folder} 同步失败",
                         folder_progress=detail, folder=folder, folder_limit=limit)
        raise
    finally:
        _poll_lock.release()


@account_work
def sync_auxiliary_folders(limit_per_folder: int = 0, preserve_cancel: bool = False,
                           inbox_warning: str = "", inbox_error: str = "") -> dict:
    """Complete first-run IMAP initialization for Sent, Drafts and custom folders."""
    if not _poll_lock.acquire(blocking=False):
        return {"ok": False, "msg": "上一次同步仍在进行"}
    progress, omitted, total, processed = [], 0, 0, 0
    try:
        if not preserve_cancel:
            _reset_cancel()
        elif _is_canceled():
            _set_fetch_state(False, operation="sync_folders", canceled=True,
                             message="完整初始化已取消")
            return {"ok": True, "folders": 0, "imported": 0, "errors": [], "canceled": True}
        result = {"ok": True, "folders": 0, "imported": 0, "errors": []}
        with MailClient() as mail:
            # Special-use quarantine/junk folders are first-class mailboxes and
            # must be imported too; otherwise their server counts have no rows.
            excluded = {config.INBOX_FOLDER}
            mailboxes = [item for item in mail.list_mailboxes()
                         if item.get("selectable", True) and item["name"] not in excluded
                         and mailbox_role(item) != "all"]
            progress = [{"name": str(item["name"])[:160], "role": mailbox_role(item),
                         "total": min(int(item.get("messages") or 0), limit_per_folder) if limit_per_folder else int(item.get("messages") or 0),
                         "processed": 0, "status": "pending", "error": ""}
                        for item in mailboxes[:_MAX_FOLDER_PROGRESS]]
            omitted = max(0, len(mailboxes) - len(progress))
            total = sum(min(int(item.get("messages") or 0), limit_per_folder)
                        if limit_per_folder else int(item.get("messages") or 0) for item in mailboxes)
            processed = 0
            _set_fetch_state(True, operation="sync_folders", total=total,
                             message=f"正在同步 {len(mailboxes)} 个其他文件夹...",
                             folder_progress=progress, folder_omitted=omitted)
            for index, mailbox in enumerate(mailboxes):
                if _is_canceled():
                    result["canceled"] = True
                    break
                detail = progress[index] if index < len(progress) else None
                folder_total = min(int(mailbox.get("messages") or 0), limit_per_folder) if limit_per_folder else int(mailbox.get("messages") or 0)
                if detail:
                    detail["status"] = "running"
                _set_fetch_state(True, operation="sync_folders", total=total, processed=processed,
                                 message=f"正在同步 {mailbox['name']}…", folder_progress=progress,
                                 current_folder=str(mailbox["name"])[:160], folder_omitted=omitted)
                base_processed = processed
                last_update = [0.0]
                last_count = [0]
                def report(count):
                    last_count[0] = count
                    now = time.monotonic()
                    if count < folder_total and now - last_update[0] < .25:
                        return
                    last_update[0] = now
                    if detail:
                        detail["processed"] = count
                    _set_fetch_state(True, operation="sync_folders", total=total,
                                     processed=min(total, base_processed + count),
                                     message=f"正在同步 {mailbox['name']}：{count}/{folder_total}",
                                     folder_progress=progress, current_folder=str(mailbox["name"])[:160],
                                     folder_omitted=omitted, persist=False)
                try:
                    count = _sync_one_folder(mail, mailbox, limit_per_folder, report)
                    result["folders"] += 1
                    result["imported"] += count
                    processed += count
                    if _is_canceled():
                        result["canceled"] = True
                    if detail:
                        detail.update(processed=count, status="canceled" if _is_canceled() else "completed")
                    if _is_canceled():
                        break
                    _set_fetch_state(True, operation="sync_folders", total=total, processed=processed,
                                     message=f"已同步 {mailbox['name']}，继续处理其他文件夹...",
                                     folder_progress=progress, folder_omitted=omitted)
                except Exception as exc:
                    log.exception("同步服务端文件夹失败 folder=%s", mailbox["name"])
                    result["errors"].append({"folder": mailbox["name"], "error": str(exc)[:160]})
                    processed += last_count[0]
                    if detail:
                        detail.update(status="failed", error=str(exc)[:160])
            if result.get("canceled"):
                for item in progress:
                    if item["status"] in ("pending", "running"):
                        item["status"] = "canceled"
        folder_error = f"{len(result['errors'])} 个文件夹同步失败，可稍后单独重试" if result["errors"] else ""
        error = "；".join(part for part in (inbox_error, folder_error) if part)
        final_message = "；".join(part for part in (error, inbox_warning) if part)
        _set_fetch_state(False, operation="sync_folders", total=total, processed=processed,
                         canceled=result.get("canceled", False), error=error,
                         message=final_message or f"完整初始化完成，共同步 {result['imported']} 封其他文件夹邮件",
                         folder_progress=progress, folder_omitted=omitted)
        result["ok"] = not error
        return result
    except Exception as exc:
        _set_fetch_state(False, operation="sync_folders", error=str(exc), message="其他文件夹同步失败",
                         folder_progress=progress, folder_omitted=omitted)
        raise
    finally:
        _poll_lock.release()


@account_work
def fetch_more(limit: int = 20) -> dict:
    """翻页拉取更早的历史邮件。"""
    if not _poll_lock.acquire(blocking=False):
        return {"ok": False, "msg": "上一次拉取仍在进行"}
    try:
        _reset_cancel()
        _reset_action_guard()
        _set_fetch_state(True, operation="fetch_more", message="正在加载更早邮件...")
        result = {"ok": True, "fetched": 0, "quarantined": 0, "errors": 0, "has_more": False}
        with MailClient() as mail:
            before_uid = db.get_first_uid(config.INBOX_FOLDER)
            if before_uid <= 1:
                _set_fetch_state(False, operation="fetch_more", message="没有更早的邮件了")
                return {**result, "msg": "没有更早的邮件了"}
            messages = mail.fetch_older(before_uid, limit)
            result["fetched"] = len(messages)
            result["has_more"] = len(messages) >= limit
            total = len(messages)
            _set_fetch_state(True, operation="fetch_more", total=total,
                             message=f"发现 {total} 封更早邮件，正在处理...")
            ordered = messages.newest_first() if hasattr(messages, 'newest_first') else sorted(messages, key=lambda x: x[0], reverse=True)
            idx = 0
            history_offset = db.count_history_imported(max(config.HISTORY_AI_LIMIT, config.HISTORY_DEEP_SCAN_LIMIT))
            for idx, (uid, raw) in enumerate(ordered, 1):
                if _is_canceled():
                    _set_fetch_state(False, operation="fetch_more", total=total,
                                     processed=idx - 1, canceled=True,
                                     message=f"已取消，处理了 {idx - 1}/{total} 封")
                    return {**result, "canceled": True}
                if db.already_processed(config.INBOX_FOLDER, uid):
                    continue
                try:
                    _set_fetch_state(True, operation="fetch_more", total=total,
                                     processed=idx,
                                     message=f"正在处理第 {idx}/{total} 封...")
                    flags = ordered.flags if isinstance(ordered, RawMessageBatch) else None
                    r = process_message(mail, uid, raw, history_offset + idx, flags=flags)
                    if r["status"] == "quarantine":
                        result["quarantined"] += 1
                except Exception:
                    log.exception("处理历史邮件失败 uid=%s", uid)
                    result["errors"] += 1
                    # Do not lower MIN(uid) past a failed older message.
                    break
        final_error = "历史邮件处理失败，已暂停；下次加载更多将重试" if result["errors"] else ""
        _set_fetch_state(False, operation="fetch_more", total=total,
                         processed=idx if messages else 0, error=final_error,
                         message=final_error or f"完成，共处理 {result['fetched']} 封")
        return result
    except Exception as e:
        _set_fetch_state(False, operation="fetch_more", error=str(e), message="拉取失败")
        raise
    finally:
        _poll_lock.release()


def restore_email(email_id: int, *, actor: str = "user", reason: str = "误报恢复",
                  audit_action: str = "restore") -> bool:
    """误报恢复：从隔离区/垃圾邮件移回收件箱。
    注意：邮件移动后 UID 会变（UID 是按文件夹分配的），
    所以用 Message-ID 在源文件夹里重新定位。"""
    row = db.get_email(email_id)
    if row and (row.get('is_local_archive') or row.get('cleanup_hold')):
        raise ValueError('仅本地保留或正在清理的邮件不能执行服务器操作')
    if not row or row["status"] == "inbox":
        return False
    # The provider may call its special-use folder "Junk E-mail", "Spam", etc.
    # Always restore from the exact folder recorded after the successful move.
    src_folder = row["folder"]
    with MailClient() as mail:
        mail.client.select_folder(src_folder)
        uids = []
        if row.get("message_id"):
            uids = mail.client.search(["HEADER", "Message-ID", row["message_id"]])
        if len(uids) != 1:
            raise RuntimeError("无法唯一定位原邮件，恢复已停止；请同步源文件夹后重试")
        target_uid = mail.move(uids[0], src_folder, config.INBOX_FOLDER)
    old_status = row["status"]
    db.set_mail_state(email_id, folder=config.INBOX_FOLDER, uid=target_uid)
    db.set_status(email_id, "inbox", config.INBOX_FOLDER)
    db.set_reviewed(email_id)
    with db.conn() as c:
        c.execute("UPDATE emails SET action_taken=0, action_reason=? WHERE id=?",
                  (reason, email_id))
    db.add_audit_log(
        email_id, action=audit_action, old_status=old_status, new_status="inbox",
        actor=actor, reason=reason,
    )
    return True


def rollback_recent_auto_actions(limit: int = 10) -> dict:
    """回滚最近一批仍有效的自动移动；单封失败不影响其他邮件。"""
    candidates = db.list_auto_action_candidates(limit)
    result = {"requested": len(candidates), "restored": 0, "failed": 0, "items": []}
    for row in candidates:
        try:
            ok = restore_email(
                row["id"], actor="system", audit_action="batch_rollback",
                reason="用户触发最近自动处置批量回滚",
            )
            result["restored"] += 1 if ok else 0
            result["failed"] += 0 if ok else 1
            result["items"].append({"email_id": row["id"], "ok": ok})
        except Exception as exc:
            log.exception("批量回滚失败 email_id=%s", row["id"])
            result["failed"] += 1
            result["items"].append({"email_id": row["id"], "ok": False, "error": str(exc)})
    db.add_audit_log(
        None, action="batch_rollback_summary", actor="user",
        reason=f"批量回滚完成：成功 {result['restored']}，失败 {result['failed']}",
        meta={"limit": limit, **result},
    )
    return result


class RemoteMessageUnavailable(RuntimeError):
    """The local evidence exists, but the corresponding server message is gone."""


def confirm_email(email_id: int) -> dict | bool:
    """确认检测结果；人工确认模式下执行尚未落地的处置建议。"""
    row = db.get_email(email_id)
    if row and (row.get('is_local_archive') or row.get('cleanup_hold')):
        raise ValueError('仅本地保留或正在清理的邮件不能执行服务器操作')
    if not row:
        return False
    recommended = row.get("recommended_status") or row["status"]
    if row["status"] == "inbox" and recommended in ("quarantine", "spam"):
        with MailClient() as mail:
            move = mail.move_to_spam if recommended == "spam" else mail.move_to_quarantine
            try:
                target_uid, target_folder = move(row["uid"], row["folder"])
                recovered = ""
            except Exception as exc:
                if "源邮件已不存在" not in str(exc):
                    raise
                # UIDs may change after a server folder rebuild. Message-ID is stable,
                # so first retry the exact source folder with its current UID.
                source_uid = mail.find_message_uid(row["folder"], row.get("message_id") or "")
                if source_uid:
                    target_uid, target_folder = move(source_uid, row["folder"])
                    recovered = "stale_uid"
                else:
                    target_folder = (mail.ensure_spam_folder() if recommended == "spam"
                                     else mail.ensure_quarantine_folder())
                    target_uid = mail.find_message_uid(target_folder, row.get("message_id") or "")
                    if target_uid:
                        # A previous attempt or another client already completed the move.
                        recovered = "already_moved"
                    else:
                        db.set_remote_missing(email_id)
                        db.add_audit_log(
                            email_id, action="confirm_remote_missing", old_status=row["status"],
                            new_status=row["status"], actor="user",
                            reason="确认处置时服务端源邮件已不存在",
                            meta={"recommended_status": recommended, "folder": row["folder"], "uid": row["uid"]},
                        )
                        raise RemoteMessageUnavailable(
                            "服务器中已找不到这封邮件，可能已被其他客户端移动或删除；本地列表已刷新"
                        ) from exc
        db.set_mail_state(email_id, folder=target_folder, uid=target_uid)
        db.set_status(email_id, recommended, target_folder)
        with db.conn() as c:
            c.execute("UPDATE emails SET action_taken=1, action_reason=? WHERE id=?",
                      ("用户人工确认后执行处置", email_id))
        db.set_reviewed(email_id)
        db.add_audit_log(
            email_id, action=f"approve_{recommended}", old_status="inbox", new_status=recommended,
            actor="user", reason="用户人工确认处置建议",
            meta={"recommended_status": recommended},
        )
        return {"ok": True, "moved": True, "status": recommended, "folder": target_folder,
                "recovered": recovered}
    db.set_reviewed(email_id)
    db.add_audit_log(
        email_id, action="confirm", old_status=row["status"], new_status=row["status"],
        actor="user", reason="确认处置",
    )
    return {"ok": True, "moved": False, "status": row["status"], "folder": row["folder"]}


def record_feedback(email_id: int, feedback: str, note: str = "", trust_sender: bool = False, *, actor: str = "user") -> dict | bool:
    """用户反馈误报(fp)或漏报(fn)。"""
    if feedback not in ("fp", "fn"):
        return False
    if trust_sender and feedback != "fp":
        raise ValueError("只有标记为正常时才能信任发件人")
    note = str(note or "").strip()[:500]
    row = db.get_email(email_id)
    if row and (row.get('is_local_archive') or row.get('cleanup_hold')):
        raise ValueError('仅本地保留或正在清理的邮件不能执行服务器操作')
    if not row:
        return False
    trusted_address = policy.normalize_address(row.get("from_addr", "")) if trust_sender else ""
    if trust_sender and not trusted_address:
        raise ValueError("无法识别有效的发件邮箱地址，未添加白名单")
    existing_address = next(
        (item for item in db.list_security_allowlist()
         if item.get("kind") == "address" and policy.normalize_address(item.get("value", "")) == trusted_address),
        None,
    ) if trusted_address else None
    old_status = row["status"]
    if feedback == "fn":
        new_status = "quarantine"
        target_folder = config.QUARANTINE_FOLDER
        verdict = "phishing"
    elif feedback == "fp":
        # 正常的归档邮件留在原文件夹，只恢复隔离/垃圾文件夹中的误报。
        should_restore = (row["status"] in ("quarantine", "spam") or
                          row["folder"] in (config.QUARANTINE_FOLDER, config.SPAM_FOLDER))
        target_folder = config.INBOX_FOLDER if should_restore else row["folder"]
        new_status = "inbox" if target_folder == config.INBOX_FOLDER else old_status
        verdict = "clean"
    target_uid = row["uid"]
    if row["folder"] != target_folder:
        with MailClient() as mail:
            target_uid = mail.move(row["uid"], row["folder"], target_folder)
    # 服务端成功后一次性提交本地结果；失败时不伪造已恢复/已隔离状态。
    allowlist_entry = None
    with db.conn() as c:
        c.execute(
            "UPDATE emails SET folder=?,uid=?,status=?,verdict=?,reviewed=1,"
            "feedback=?,feedback_note=?,recommended_status=?,action_taken=?,"
            "action_reason=?,score=?,review_source='feedback_adjust',"
            "llm_phishing=? WHERE id=?",
            (target_folder, target_uid, new_status, verdict, feedback, note,
             new_status, int(feedback == "fn"), note or "用户反馈",
             int(row.get("score") or 0) if feedback == "fp" else max(int(row.get("score") or 0), 50),
             0 if feedback == "fp" else 1, email_id),
        )
        if trusted_address:
            allowlist_note = ((existing_address or {}).get("note") or "由误报反馈添加：发件人可信")
            allowlist_entry = db.upsert_security_allowlist_address(
                trusted_address, enabled=True, note=allowlist_note, connection=c,
            )
    db.add_audit_log(
        email_id, action=f"feedback_{feedback}", old_status=old_status, new_status=new_status,
        actor=actor, reason=note or "用户反馈",
        meta={"feedback": feedback, "scope": "current_email_only",
              "trusted_sender": trusted_address or None},
    )
    if allowlist_entry:
        db.add_audit_log(
            email_id, action="allowlist_change", actor=actor,
            reason=f"由误报反馈启用可信邮箱 {trusted_address}",
            meta={"kind": "address", "value": trusted_address, "enabled": True,
                  "source": "false_positive_feedback"},
        )
    return {"ok": True, "calibrated": 0, "trusted_sender": trusted_address or None,
            "allowlist_entry": allowlist_entry}


def _digest_items() -> list[dict]:
    """汇总今天邮件与所有未完成待办，供日报生成（一次性/流式共用）。"""
    from datetime import date, datetime
    today = date.today()

    def _todo_status(deadline_str):
        if not deadline_str:
            return "未指定"
        try:
            s = deadline_str.replace(" ", "T").split("+")[0].split("Z")[0]
            dl = datetime.fromisoformat(s).date()
            if dl < today:
                return "⚠️过期"
            if dl == today:
                return "今日"
            return "近期"
        except Exception:
            return "未指定"

    # 1) 今天邮件（需要关注的主要来源）
    today_emails = db.list_emails(days=1, limit=100)
    today_ids = {e["id"] for e in today_emails}

    # 2) 所有未完成待办，可能来自更早邮件
    open_todos = db.list_todos(include_done=False)
    todo_email_ids = {t.get("email_id") for t in open_todos if t.get("email_id")}

    # 3) 把有待办的旧邮件也拉进来，避免过期待办被漏掉
    old_ids = todo_email_ids - today_ids
    old_emails = []
    if old_ids:
        old_emails = [e for email_id in old_ids if (e := db.get_email(email_id)) and not e.get('remote_missing')]

    emails_map = {e["id"]: e for e in old_emails}
    for e in today_emails:
        emails_map[e["id"]] = e

    todos_by_email = {}
    for t in open_todos:
        todos_by_email.setdefault(t.get("email_id"), []).append({
            "title": t["title"],
            "email_id": t.get("email_id"),
            "deadline": t.get("deadline"),
            "status": _todo_status(t.get("deadline")),
        })

    items = []
    for e in emails_map.values():
        items.append({
            "email_id": e["id"],
            "from_addr": e["from_addr"], "subject": e["subject"],
            "category": e.get("category"), "priority": e.get("priority"),
            "score": e.get("score"),
            "summary": e.get("summary") or e.get("snippet", "")[:80],
            "date": e.get("date"),
            "todos": todos_by_email.get(e["id"], []),
        })
    return items


def today_digest() -> str:
    return llm_analyze.daily_digest(_digest_items())


def today_digest_stream():
    """流式生成今日日报，逐段产出文本 delta。"""
    yield from llm_analyze.daily_digest_stream(_digest_items())
