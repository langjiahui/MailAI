"""入口：初始化 → 启动定时拉取 → 启动 Web 面板。"""
import errno
import socket
import multiprocessing
import os

import sys

# PyInstaller workers must dispatch before loading configuration or starting UI.
if __name__ == "__main__":
    multiprocessing.freeze_support()
    if len(sys.argv) >= 3 and sys.argv[1] == "--mailai-skill-python":
        from app.skill_python_worker import run_entry

        raise SystemExit(run_entry(sys.argv[2:]))

import threading
import time
import webbrowser

import uvicorn
from apscheduler.schedulers.background import BackgroundScheduler

from app.runtime_logging import configure_runtime_logging, mark_clean_shutdown

if __name__ != "__mp_main__":
    configure_runtime_logging()

import logging
logging.getLogger("run").info("启动阶段：正在加载应用模块")
from app import config, db, pipeline, system_settings

log = logging.getLogger("run")


def _poll_if_configured(force=True, *, catch_up=False):
    from app.mailbox_jobs import poll_all
    result = poll_all(force=force, catch_up=catch_up)
    if result.get("background") or not result.get("ok"):
        return result
    if getattr(sys, "frozen", False) and sys.platform == "darwin":
        from app.desktop import notify_poll_result
        notify_poll_result(result)
    elif getattr(sys, "frozen", False) and sys.platform == "win32":
        from app.windows_desktop import notify_poll_result
        notify_poll_result(result)
    return result


def _schedule_mail_poll(scheduler):
    from datetime import datetime

    last_wall, last_monotonic = time.time(), time.monotonic()

    def check_due():
        nonlocal last_wall, last_monotonic
        wall, monotonic = time.time(), time.monotonic()
        # Some monotonic clocks stop during system sleep. A missed interval of
        # wall time still warrants one check as soon as the machine is awake.
        slept = (wall - last_wall) - (monotonic - last_monotonic)
        last_wall, last_monotonic = wall, monotonic
        _poll_if_configured(force=False, catch_up=slept >= config.POLL_INTERVAL_SECONDS)

    # The scheduler wakes the dispatcher. Only the per-account deadlines
    # decide when to make an IMAP connection.
    scheduler.add_job(check_due, "interval", seconds=5, next_run_time=datetime.now(),
                      id="poll", max_instances=1, coalesce=True, misfire_grace_time=None)


def _open_browser():
    time.sleep(1.2)
    webbrowser.open(f"http://{config.WEB_HOST}:{config.WEB_PORT}")


def _start_scheduler():
    from datetime import datetime, timedelta
    from apscheduler.executors.pool import ThreadPoolExecutor
    from app.mailbox_jobs import start_outbox
    from app.automatic_backup import run_due as run_automatic_backups
    from app.automatic_server_cleanup import run_due as run_automatic_cleanup
    from app.writing_memory import run_due as run_writing_memory
    start_outbox()
    scheduler = BackgroundScheduler()
    _schedule_mail_poll(scheduler)
    from app.task_notifications import start_reminders
    start_reminders()
    scheduler.add_job(run_automatic_backups, "interval", minutes=15,
                      next_run_time=datetime.now() + timedelta(minutes=2),
                      id="automatic_backups", max_instances=1, coalesce=True)
    scheduler.add_job(run_automatic_cleanup, "interval", minutes=5,
                      next_run_time=datetime.now() + timedelta(minutes=3),
                      id="automatic_server_cleanup", max_instances=1, coalesce=True)
    scheduler.add_executor(ThreadPoolExecutor(max_workers=1), alias='writing_memory')
    scheduler.add_job(run_writing_memory, 'interval', seconds=20, executor='writing_memory',
                      id='writing_memory', max_instances=1, coalesce=True)
    scheduler.start()
    from app.dingtalk_remote import start as start_remote
    from app.weixin_remote import start as start_weixin
    for channel, start in (('微信', start_weixin), ('钉钉', start_remote)):
        try:
            start()
        except Exception as exc:
            # Optional channel state must not prevent local mail from starting.
            log.warning('%s手机控制未能启动 (%s)，请在设置中检查', channel, type(exc).__name__)
    log.info("定时拉取服务已启动，间隔 %s 秒", config.POLL_INTERVAL_SECONDS)
    return scheduler


def _load_web_app():
    from app.web.server import app
    return app


def _prepare_web_app():
    if not (getattr(sys, "frozen", False) and sys.platform == "darwin"):
        return _load_web_app()

    # Cocoa must initialize on the main thread. Build the HTTP routes in
    # parallel, then join before touching credentials or starting mail workers.
    from concurrent.futures import ThreadPoolExecutor
    from app.desktop import prepare_macos_window
    with ThreadPoolExecutor(max_workers=1, thread_name_prefix="mailai-routes") as pool:
        routes = pool.submit(_load_web_app)
        prepare_macos_window()
        return routes.result()


def _run_app(server_socket=None):
    web_app = _prepare_web_app()
    log.info("启动阶段：初始化数据库")
    db.init_db()
    log.info("启动阶段：恢复账号配置")
    system_settings.initialize_current_account()
    prepared = None
    if getattr(sys, "frozen", False) and sys.platform in ("darwin", "win32"):
        # Capture interrupted work before the scheduler's immediate poll can
        # overwrite it or itself look like an interrupted history import.
        prepared = (config.DB_PATH, db.get_sync_job())

    if not config.IMAP_PASSWORD:
        log.warning("未配置 IMAP_PASSWORD，邮件拉取将不可用（请先复制 .env.example 为 .env 并填写）")
    if not config.LLM_API_KEY:
        log.warning("未配置 LLM_API_KEY，将只使用规则引擎检测，无 AI 分析")

    log.info("启动阶段：启动后台调度")
    scheduler = _start_scheduler()
    try:
        if prepared is not None:
            web_app.state.desktop_startup = prepared
        if getattr(sys, "frozen", False) and sys.platform == "darwin":
            from app.desktop import run_macos_window
            run_macos_window(web_app, config.WEB_PORT, _poll_if_configured)
            return

        if getattr(sys, "frozen", False) and sys.platform == "win32":
            from app.windows_desktop import run_windows_window
            run_windows_window(web_app, config.WEB_PORT, _poll_if_configured)
            return

        log.info("Web 面板: http://%s:%s", config.WEB_HOST, config.WEB_PORT)
        if getattr(sys, "frozen", False) and config.AUTO_OPEN_BROWSER:
            threading.Thread(target=_open_browser, daemon=True).start()
        server = uvicorn.Server(uvicorn.Config(web_app, host=config.WEB_HOST, port=config.WEB_PORT, log_level="warning"))
        server.run(sockets=[server_socket] if server_socket is not None else None)
    finally:
        # A failed listener may never reach ASGI startup. A later launch must
        # initialize its own account and read the current sync job.
        if prepared is not None and getattr(web_app.state, "desktop_startup", None) is prepared:
            del web_app.state.desktop_startup
        from app.dingtalk_remote import stop as stop_remote
        stop_remote()
        from app.weixin_remote import stop as stop_weixin
        stop_weixin(notify=True)
        from app.task_notifications import stop_reminders
        stop_reminders()
        scheduler.shutdown(wait=False)
        from app.mailbox_jobs import stop_mailbox, stop_outbox
        if not stop_mailbox(timeout=5):
            log.warning("邮件同步任务尚在结束；重启后会重新核对同步进度")
        if not stop_outbox(timeout=5):
            log.warning("发件后台任务未能在 5 秒内停止；当前发送结果将在下次启动时核对")


def _reserve_local_port():
    """Keep the chosen socket open so another process cannot take the port."""
    preferred = config.WEB_PORT
    family = socket.AF_INET6 if ":" in config.WEB_HOST else socket.AF_INET
    candidates = list(range(preferred, min(preferred + 20, 65536))) if preferred else []
    for port in [*candidates, 0]:
        try:
            listener = socket.create_server((config.WEB_HOST, port), family=family)
        except OSError as exc:
            if exc.errno != errno.EADDRINUSE:
                raise
            continue
        config.WEB_PORT = listener.getsockname()[1]
        if preferred and config.WEB_PORT != preferred:
            log.info("端口 %s 已被占用，已自动切换到 %s", preferred, config.WEB_PORT)
        return listener
    raise OSError("无法分配本地服务端口")


def main():
    from app.outbox import _process_lock
    ran = False
    try:
        with _process_lock(os.path.join(config.DATA_DIR, ".instance.lock")) as owns_instance:
            if not owns_instance:
                log.warning("MailAI 已在运行，本次启动已停止")
                return
            # Reserve the source server port before starting any mail workers.
            # Installed and source builds may use different data-directory locks.
            listener = None
            if not getattr(sys, "frozen", False):
                listener = _reserve_local_port()
            ran = True
            try:
                _run_app(listener)
            finally:
                if listener is not None:
                    listener.close()
    except KeyboardInterrupt:
        # Ctrl+C is an explicit exit request. _run_app's finally block has
        # already stopped the workers; do not report a crash or leave a stale
        # marker that falsely flags the next startup as an abnormal shutdown.
        log.info("MailAI 已收到退出请求")
        if ran:
            mark_clean_shutdown()
    except BaseException:
        log.critical("MailAI 主进程异常退出", exc_info=True)
        raise
    else:
        if not ran:
            return
        log.info("MailAI 已正常退出")
        mark_clean_shutdown()


if __name__ == "__main__":
    main()
