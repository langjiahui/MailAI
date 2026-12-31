"""Keep global account configuration stable for requests and background work.

Shared leases allow parallel operations; account changes require an exclusive lease.
Leases do not depend on thread identity, so streaming ASGI responses are covered.
"""
import threading
from functools import wraps


class AccountBusy(RuntimeError):
    pass


class AccountGuard:
    def __init__(self):
        self._lock = threading.Lock()
        self._available = threading.Condition(self._lock)
        self._readers = 0
        self._changing = False
        self._stopping = False

    def acquire(self, exclusive=False):
        with self._lock:
            if self._stopping or self._changing or (exclusive and self._readers):
                return False
            if exclusive:
                self._changing = True
            else:
                self._readers += 1
            return True

    def release(self, exclusive=False):
        with self._lock:
            if exclusive:
                self._changing = False
            else:
                self._readers -= 1
            self._available.notify_all()

    def acquire_work(self):
        with self._available:
            self._available.wait_for(lambda: self._stopping or not self._changing)
            if self._stopping:
                raise AccountBusy("邮件服务正在退出")
            self._readers += 1

    def reserve_work(self):
        """Called while the scheduler owns a request/startup account lease.

        Reserve before thread startup, including within the login exclusive lease.
        This closes the gap in which another request could switch accounts.
        """
        with self._lock:
            if self._stopping:
                raise AccountBusy("邮件服务正在退出")
            self._readers += 1

    def wait_ready(self):
        with self._available:
            self._available.wait_for(lambda: self._stopping or not self._changing)
            if self._stopping:
                raise AccountBusy("邮件服务正在退出")

    def set_stopping(self, stopping):
        """Wake queued work so it cannot keep an updating process alive."""
        with self._available:
            self._stopping = stopping
            self._available.notify_all()


guard = AccountGuard()


def start_account_thread(target, *, name=None):
    """Pin the scheduling account until a background task finishes."""
    guard.reserve_work()
    from .account_context import current, use
    scoped = current.get()
    def run():
        try:
            guard.wait_ready()
            if scoped is not None:
                with use(scoped):
                    target()
            else:
                target()
        finally:
            guard.release()
    thread = threading.Thread(target=run, daemon=True, name=name)
    try:
        thread.start()
    except BaseException:
        guard.release()
        raise
    return thread


def account_work(function):
    @wraps(function)
    def wrapped(*args, **kwargs):
        from .account_context import current
        if current.get() is not None:
            return function(*args, **kwargs)
        guard.acquire_work()
        try:
            return function(*args, **kwargs)
        finally:
            guard.release()
    return wrapped


def start_account_task(target, *args):
    """Keep a detached upload pinned until its actual thread exits, even on abort."""
    import asyncio
    from concurrent.futures import Future
    future = Future()
    def run():
        try:
            value = target(*args)
        except BaseException as exc:
            if not future.done():
                future.set_exception(exc)
        else:
            if not future.done():
                future.set_result(value)
    start_account_thread(run, name='mailai-account-task')
    return asyncio.wrap_future(future)


class AccountGuardMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        from .credential_store import prompt_policy
        # ContextVars flow through FastAPI's worker threads but are not inherited
        # by independent scheduler/IDLE threads. GET/status loads stay quiet.
        path=scope.get('path','')
        credential_actions={
            '/api/system/mail/login','/api/system/mail/logout','/api/system/mail/switch',
            '/api/system/mail/preferred','/api/system/mail/account/update',
            '/api/system/model','/api/system/model/test','/api/oauth/clients','/api/oauth/start','/api/oauth/complete',
            '/api/system/remote-control','/api/system/remote-control/reconnect',
            '/api/system/remote-control/weixin','/api/system/remote-control/weixin/login',
            '/api/system/remote-control/weixin/reconnect','/api/share-storage/config',
        }
        foreground=scope.get('method')=='POST' and (path in credential_actions or (
            path.startswith('/api/system/remote-control/weixin/login/') and path.endswith('/poll')))
        with prompt_policy(foreground):
            return await self._request(scope, receive, send)

    async def _request(self, scope, receive, send):
        path = scope.get("path", "")
        if scope["type"] != "http" or not path.startswith("/api/"):
            return await self.app(scope, receive, send)
        # Device UI preferences contain no mail data and must remain writable
        # before login and while an account is switching. Origin checks still
        # run in the outer LocalOriginMiddleware.
        if path in {"/api/ui-preferences", "/api/ui-preferences.js"}:
            return await self.app(scope, receive, send)
        # A pending login owns the exclusive account lease. Its flow controls
        # use a separate lock and must stay reachable during IMAP verification.
        if path in {"/api/oauth/status", "/api/oauth/cancel"}:
            return await self.app(scope, receive, send)
        # QR polling and channel configuration touch their own database only.
        # Keep a slow platform handshake from blocking desktop mailbox switching;
        # actual remote mail commands acquire account-scoped work separately.
        if path.startswith('/api/system/remote-control'):
            return await self.app(scope, receive, send)
        public = path in {
            "/api/system/config", "/api/system/mail/discover",
            "/api/system/mail/login", "/api/system/mail/logout",
            "/api/system/mail/switch", "/api/system/mail/preferred", "/api/system/model",
            "/api/system/model/test", "/api/health",
        }
        public = public or path.startswith('/api/oauth/')
        headers = dict(scope.get('headers', []))
        account_id = headers.get(b'x-mailai-account', b'').decode('ascii', errors='ignore')
        if not account_id and scope.get('method') == 'GET':
            from urllib.parse import parse_qs
            account_id = parse_qs(scope.get('query_string', b'').decode()).get('mailai_account', [''])[0]
        if not public and not account_id:
            from . import config
            if not (config.IMAP_USER and config.IMAP_PASSWORD):
                from starlette.responses import JSONResponse
                response = JSONResponse({"detail": "请先登录邮箱账号"}, status_code=401)
                return await response(scope, receive, send)
        exclusive = path in {
            '/api/oauth/complete',
            '/api/system/mail/account/update',
            '/api/system/portable-backups/restore',
            "/api/system/server-cleanup/execute",
            "/api/system/mail/login", "/api/system/mail/logout", "/api/system/mail/switch"
        } or (path == '/api/system/server-cleanup/automation' and scope.get('method') == 'POST') or (path.startswith("/api/system/backups/") and path.endswith("/restore"))
        if not guard.acquire(exclusive):
            from starlette.responses import JSONResponse
            response = JSONResponse({"detail": "邮箱仍有操作或对话正在进行，请完成后重试切换或恢复。"}, status_code=409)
            return await response(scope, receive, send)
        try:
            global_settings = path in {'/api/system/config', '/api/system/mail/login', '/api/system/mail/logout',
                                      '/api/system/mail/switch', '/api/system/mail/account/update',
                                      '/api/system/mail/preferred',
                                      '/api/system/mail/discover', '/api/system/model', '/api/system/model/test'}
            global_settings = global_settings or path.startswith('/api/oauth/')
            if account_id and not global_settings:
                from .account_context import snapshot, use
                try:
                    values = snapshot(account_id)
                except ValueError as exc:
                    from starlette.responses import JSONResponse
                    return await JSONResponse({'detail': str(exc)}, status_code=409)(scope, receive, send)
                with use(values):
                    return await self.app(scope, receive, send)
            # Hold through the final streaming chunk, not just response headers.
            await self.app(scope, receive, send)
        finally:
            guard.release(exclusive)
