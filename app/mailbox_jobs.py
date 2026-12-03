"""Background synchronization for every connected account."""
from concurrent.futures import ThreadPoolExecutor, wait
import threading
import time
from . import config, db, pipeline, system_settings
from .account_context import snapshot, use
from .account_guard import account_work, guard

# Two concurrent mailboxes keep multi-account sync responsive without letting MIME,
# attachment and rule analysis saturate the desktop process on Windows laptops.
_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix='mailbox')
_pending = {}
_lock = threading.Lock()
_next_poll_at = {}
_poll_failures = {}
_poll_again = {}
_stopping = threading.Event()
_outbox_started = False
_outbox_thread = None
_outbox_stop = threading.Event()
_outbox_lock = threading.Lock()


def _delay_after_failure(account_id, now):
    failures = min(_poll_failures.get(account_id, 0) + 1, 7)
    _poll_failures[account_id] = failures
    _next_poll_at[account_id] = now + min(300, 5 * 2 ** (failures - 1))


@account_work
def _poll(values):
    if _stopping.is_set():
        return {'ok': True, 'fetched': 0, 'canceled': True}
    # Refresh after acquiring the lease: queued work must not reuse a removed
    # account or credentials changed while another account occupied the pool.
    with use(snapshot(values['ACCOUNT_ID'])):
        account = system_settings._load_registry().get('accounts', {}).get(values['ACCOUNT_ID'], {})
        if account.get('auto_sync_paused', False) and not values.get('manual_sync', False):
            return {'ok': True, 'fetched': 0, 'canceled': True}
        db.init_db()
        from . import mail_assistant
        mail_assistant.alerts()  # Seed the notification baseline before importing.
        result = pipeline.poll_once()
        if result.get('busy'):
            result['manual_sync'] = values.get('manual_sync', False)
        if result.get('fetched'):
            from . import semantic
            semantic.schedule_missing()
        if result.get('ok') and not result.get('canceled'):
            db.set_runtime_setting('last_sync_success', __import__('datetime').datetime.now().isoformat(timespec='seconds'))
        result['account_user'] = config.IMAP_USER
        return result


def poll_all(force=True, account_id=None, from_idle=False, *, catch_up=False):
    if _stopping.is_set():
        return {'ok': False, 'msg': '邮件服务正在退出'}
    accounts = system_settings._load_registry().get('accounts', {})
    from . import mail_idle
    mail_idle.ensure(accounts)
    if not accounts:
        if not config.IMAP_PASSWORD:
            return {'ok': False, 'msg': '邮箱尚未配置'}
        with _lock:
            if (not force and time.monotonic() < _next_poll_at.get('', 0)
                    and (not catch_up or _poll_failures.get(''))):
                return {'ok': True, 'fetched': 0, 'background': True}
            _next_poll_at[''] = time.monotonic() + config.POLL_INTERVAL_SECONDS
        try:
            result = pipeline.poll_once()
            if result.get('fetched'):
                from . import semantic
                semantic.schedule_missing()
        except Exception:
            with _lock:
                _delay_after_failure('', time.monotonic())
            raise
        if not result.get('ok'):
            with _lock:
                _delay_after_failure('', time.monotonic())
        else:
            with _lock:
                _poll_failures.pop('', None)
        return result
    queued = False
    with _lock:
        for finished_id in list(_pending):
            if _pending[finished_id].done():
                future = _pending.pop(finished_id)
                try:
                    result = future.result()
                    if result.get('busy'):
                        _next_poll_at[finished_id] = 0
                        if result.get('manual_sync'):
                            _poll_again[finished_id] = True
                        continue
                    healthy = result.get('ok') and not result.get('canceled')
                except Exception:
                    healthy = False
                if healthy:
                    _poll_failures.pop(finished_id, None)
                else:
                    _delay_after_failure(finished_id, time.monotonic())
        for key in list(_poll_again):
            if key not in accounts or not accounts[key].get('visible', True):
                _poll_again.pop(key)
        for key, account in accounts.items():
            if account_id is not None and key != account_id:
                continue
            if not account.get('visible', True):
                continue
            manual = force or _poll_again.get(key, False)
            if not manual and account.get('auto_sync_paused', False):
                _poll_again.pop(key, None)
                continue
            if key in _pending:
                if force or from_idle:
                    _poll_again[key] = manual
                    queued = True
                continue
            wake_due = catch_up and key not in _poll_failures
            if (not manual and not from_idle and key not in _poll_again and not wake_due
                    and time.monotonic() < _next_poll_at.get(key, 0)):
                continue
            db_path = account.get('db_path')
            if db_path and pipeline.get_live_fetch_state(db_path)['running']:
                # History and folder operations own the same mailbox lock.
                # Await their completion without consuming a worker or retry.
                if force or from_idle:
                    _poll_again[key] = manual
                    queued = True
                continue
            try:
                values = snapshot(key)
            except ValueError:
                _poll_again.pop(key, None)
                _next_poll_at[key] = time.monotonic() + config.POLL_INTERVAL_SECONDS
                continue
            _poll_again.pop(key, None)
            values['manual_sync'] = manual
            _next_poll_at[key] = time.monotonic() + config.POLL_INTERVAL_SECONDS
            _pending[key] = _executor.submit(_poll, values)
            _pending[key].add_done_callback(_notify)
    return {'ok': True, 'fetched': 0, 'background': True, 'queued': queued}


def stop_mailbox(timeout=5):
    """Cancel queued polls, request cooperative stop, and bound shutdown wait."""
    _stopping.set()
    from . import mail_idle
    mail_idle.stop()
    with _lock:
        jobs = list(_pending.items())
    for account_id, future in jobs:
        future.cancel()
        if future.running():
            try:
                with use(snapshot(account_id)):
                    pipeline.cancel_fetch()
            except (ValueError, KeyError):
                pass  # Removed credentials must not block shutdown.
    _executor.shutdown(wait=False, cancel_futures=True)
    _, unfinished = wait([future for _, future in jobs], timeout=max(0, timeout)) if jobs else (set(), set())
    return not unfinished


def notify_new_message(email_id, *, retry=False):
    """Deliver once per completed new message, including manual/history-priority polls."""
    from . import mail_assistant
    email = db.get_email(email_id)
    if not email:
        return
    token = db.claim_mail_notification(email_id)
    if not token:
        return
    accepted = False
    try:
        allowed = mail_assistant.notification_allowed(email) and not (retry and email.get('is_read'))
        result = dict(ok=True, received=1, fetched=int(allowed),
                      quarantined=int(allowed and mail_assistant.needs_risk_attention(email)),
                      account_user=config.IMAP_USER, account_id=getattr(config, 'ACCOUNT_ID', ''),
                      mail={key: email.get(key) for key in ('id', 'subject', 'from_name', 'from_addr')})
        import sys
        if not getattr(sys, 'frozen', False) or sys.platform not in ('darwin', 'win32'):
            accepted = True  # Source/browser builds use application-owned alerts.
            return
        if sys.platform == 'darwin':
            from .desktop import notify_poll_result
        else:
            from .windows_desktop import notify_poll_result
        accepted = bool(notify_poll_result(result))
    finally:
        # A queue submission is not delivery. Persist only the native acknowledgement;
        # failed submissions retain a durable retry deadline, including across restart.
        db.finish_mail_notification(email_id, token, accepted)


@account_work
def retry_mail_notifications(account_id, account):
    import sys
    if not getattr(sys, 'frozen', False) or sys.platform not in ('darwin', 'win32'):
        return
    with use({'ACCOUNT_ID': account_id, 'DB_PATH': account['db_path'], 'IMAP_USER': account['user']}):
        for email_id in db.pending_mail_notifications():
            notify_new_message(email_id, retry=True)


def _check_outboxes(initialized, retries, now, send):
    """One bounded pass; a broken account must not spin or starve other accounts."""
    from . import outbox
    accounts = {key: account for key, account in
                system_settings._load_registry().get('accounts', {}).items()
                if account.get('visible', True)}
    for cache in (initialized, retries):
        for account_id in list(cache):
            if account_id not in accounts:
                del cache[account_id]
    for account_id in accounts:
        failures, due = retries.get(account_id, (0, 0))
        if now < due:
            continue
        guard.acquire_work()
        try:
            with use(snapshot(account_id)):
                if initialized.get(account_id) != config.DB_PATH:
                    db.init_db()
                    initialized[account_id] = config.DB_PATH
                from . import trash_purge
                try:
                    trash_purge.schedule()
                except Exception:
                    __import__('logging').getLogger(__name__).exception('远端删除调度暂不可用，不影响发件箱')
                outbox.process(send)
                from . import trash_queue
                try:
                    trash_queue.process_due()
                except Exception:
                    # Mail deletion retries are independently persisted. A
                    # provider-specific failure must not pause the send queue
                    # or prevent another account from being serviced.
                    __import__('logging').getLogger(__name__).exception(
                        '后台垃圾箱同步暂不可用，将稍后重试'
                    )
                from . import seen_sync
                try:
                    seen_sync.process_due()
                except Exception:
                    # Read markers are optimistic and durable. Connectivity
                    # failures must not pause outgoing mail or trash retries.
                    __import__('logging').getLogger(__name__).exception(
                        '后台已读状态同步暂不可用，将稍后重试'
                    )
            retries.pop(account_id, None)
        except Exception:
            retries[account_id] = (min(failures + 1, 7), now + min(300, 5 * 2 ** min(failures, 6)))
            __import__('logging').getLogger(__name__).exception('检查发件箱失败，将稍后重试')
        finally:
            guard.release()


def start_outbox():
    global _outbox_started, _outbox_thread
    def run():
        global _outbox_started
        import time
        initialized, retries = {}, {}
        try:
            from .web.server import api_send_mail, SendMailRequest
            from .energy_scheduler import outbox_changed, next_delay
            changed = True
            while not _outbox_stop.is_set():
                outbox_changed.clear()  # Preserve commits that arrive during a pass.
                try:
                    accounts = system_settings._load_registry().get('accounts', {})
                    if changed or next_delay(accounts, 'outbox', retries=retries) <= 1:
                        _check_outboxes(initialized, retries, time.monotonic(), lambda data: api_send_mail(SendMailRequest(**data)))
                    delay = next_delay(accounts, 'outbox', retries=retries)
                except Exception:
                    delay = 30
                    __import__('logging').getLogger(__name__).exception('发件箱检查暂不可用，将稍后重试')
                if not _outbox_stop.is_set():
                    changed = outbox_changed.wait(delay)
                    if changed: _outbox_stop.wait(.15)  # Coalesce batch writes without delaying a due send.
        finally:
            with _outbox_lock:
                _outbox_started = False
    with _outbox_lock:
        if _outbox_started:
            return
        _outbox_started = True
        _outbox_stop.clear()
        _outbox_thread = threading.Thread(target=run, daemon=True, name='outbox')
        _outbox_thread.start()


def stop_outbox(timeout=5):
    """Interrupt the idle wait; never replay an interrupted SMTP send."""
    with _outbox_lock:
        _outbox_stop.set()
        from .energy_scheduler import outbox_changed
        outbox_changed.set()
        worker = _outbox_thread
    if worker and worker is not threading.current_thread():
        worker.join(timeout=timeout)
    return not (worker and worker.is_alive())


def _notify(future):
    try:
        result = future.result()
        # Batch completion is also a list-refresh fallback. The native shells
        # suppress duplicate system banners when per-message delivery is used.
        if result.get('notifications_delivered') and not result.get('fetched'):
            return
        import sys
        if getattr(sys, 'frozen', False):
            if sys.platform == 'darwin':
                from .desktop import notify_poll_result
            elif sys.platform == 'win32':
                from .windows_desktop import notify_poll_result
            else:
                return
            notify_poll_result(result)
    except Exception:
        __import__('logging').getLogger(__name__).exception('邮箱后台同步失败')


def poll_future(account_id):
    """Observe the current job without issuing another poll or touching mailbox state."""
    with _lock:
        return _pending.get(account_id)


def poll_pending(account_id):
    """Keep manual progress visible while an account waits for a worker."""
    with _lock:
        if account_id in _poll_again:
            return True
        future = _pending.get(account_id)
        if future is None:
            return False
        if not future.done():
            return True
        if future.cancelled() or future.exception() is not None:
            return False
        result = future.result()
        return bool(result.get('busy') and result.get('manual_sync'))
