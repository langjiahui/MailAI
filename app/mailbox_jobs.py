"""Background synchronization for every connected account."""
from concurrent.futures import ThreadPoolExecutor, wait
import sys
import threading
import time
from . import config, db, mail_bootstrap, pipeline, system_settings
from .account_context import snapshot, use
from .account_guard import account_work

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
        # The user is selecting a backup. Respect the deferred login across
        # scheduler wakeups and restarts, even for a previously queued poll.
        job = db.get_sync_job()
        phase = pipeline.fetch_phase()
        if (job and job['status'] == 'deferred') or phase == 'deferred':
            return {'ok': True, 'fetched': 0, 'deferred': True}
        if not values.get('manual_sync') and phase == 'idle':
            if mail_bootstrap.recover(job):
                return {'ok': True, 'fetched': 0, 'resumed': True}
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
    restoring = {key for key, account in accounts.items()
                 if account.get('visible', True) and not account.get('auto_sync_paused')
                 and mail_bootstrap.awaiting_restore(account.get('db_path'))}
    mail_idle.ensure({key: account for key, account in accounts.items() if key not in restoring})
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
            if not account.get('visible', True) or key in restoring:
                _poll_again.pop(key, None)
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
        if not getattr(sys, 'frozen', False) or sys.platform not in ('darwin', 'win32'):
            accepted = True  # Source/browser builds use application-owned alerts.
            return
        prefs = mail_assistant.preferences()
        allowed = mail_assistant.notification_allowed(email, prefs) and not (retry and email.get('is_read'))
        if (not allowed and prefs['notifications'] == 'important' and email.get('priority') is None
                and not email.get('is_read')
                and mail_assistant.notification_allowed({**email, 'priority': '高'}, prefs, set())):
            # Only a model-dependent alert waits. Risk, favorite senders and
            # muted threads retain their normal delivery path.
            if db.await_mail_priority(email_id, token):
                token = None
                return
            # The analysis may have committed between the read and transfer.
            email = db.get_email(email_id)
            if not email:
                return
            allowed = mail_assistant.notification_allowed(email, prefs) and not email.get('is_read')
        result = dict(ok=True, received=1, fetched=int(allowed),
                      quarantined=int(allowed and mail_assistant.needs_risk_attention(email)),
                      account_user=config.IMAP_USER, account_id=getattr(config, 'ACCOUNT_ID', ''),
                      mail={key: email.get(key) for key in ('id', 'subject', 'from_name', 'from_addr')})
        if sys.platform == 'darwin':
            from .desktop import notify_poll_result
        else:
            from .windows_desktop import notify_poll_result
        accepted = bool(notify_poll_result(result))
    finally:
        # A queue submission is not delivery. Persist only the native acknowledgement;
        # failed submissions retain a durable retry deadline, including across restart.
        if token:
            db.finish_mail_notification(email_id, token, accepted)


@account_work
def retry_mail_notifications(account_id, account):
    if not getattr(sys, 'frozen', False) or sys.platform not in ('darwin', 'win32'):
        return
    with use({'ACCOUNT_ID': account_id, 'DB_PATH': account['db_path'], 'IMAP_USER': account['user']}):
        for email_id in db.pending_mail_notifications():
            notify_new_message(email_id, retry=True)


def _sync_account(account_id):
    """Run flag and trash work outside the delivery pool, with fresh credentials."""
    from . import seen_sync, trash_purge, trash_queue
    healthy = True
    try:
        with use(snapshot(account_id)):
            for operation in (trash_purge.schedule, trash_queue.process_due, seen_sync.process_due):
                try:
                    operation()
                except Exception:
                    healthy = False
                    __import__('logging').getLogger(__name__).exception('后台邮箱同步暂不可用，将稍后重试')
    except ValueError:
        # The account may have been removed while waiting for a worker.
        return False
    return healthy


class _OutboxWorkers:
    """At most one outstanding job per account in each pool. Only the scheduler mutates state."""
    def __init__(self, wake=None):
        self.delivery = ThreadPoolExecutor(max_workers=2, thread_name_prefix='outbox-send')
        self.maintenance = ThreadPoolExecutor(max_workers=2, thread_name_prefix='outbox-sync')
        self.sending = {}
        self.syncing = {}
        self.wake = wake
        self.send_after = {}
        self.sync_after = {}

    def submit(self, jobs, key, pool, function, *args):
        future = pool.submit(function, key, *args)
        jobs[key] = future
        if self.wake is not None:
            # A commit by this worker does not signal the scheduler. One
            # completion wake covers new arrivals and all retry deadlines.
            future.add_done_callback(lambda _: self.wake.set())

    def reap(self, accounts, initialized, retries, now):
        for key, job in list(self.syncing.items()):
            if job.done():
                del self.syncing[key]
                if key in accounts and (job.cancelled() or job.exception() or job.result() is False):
                    # A missing credential or unavailable database cannot set
                    # its own per-item backoff. Leave sending independent.
                    self.sync_after[key] = now + 30
        for key, job in list(self.sending.items()):
            if not job.done():
                continue
            del self.sending[key]
            if key not in accounts:
                continue
            try:
                initialized[key] = job.result()
                retries.pop(key, None)
                if self.wake is None and key not in self.syncing:
                    self.submit(self.syncing, key, self.maintenance, account_work(_sync_account))
            except Exception:
                failures = retries.get(key, (0, 0))[0]
                retries[key] = (min(failures + 1, 7), now + min(300, 5 * 2 ** min(failures, 6)))
                __import__('logging').getLogger(__name__).exception('检查发件箱失败，将稍后重试')

    def close(self):
        self.delivery.shutdown(wait=True, cancel_futures=True)
        self.maintenance.shutdown(wait=True, cancel_futures=True)


@account_work
def _deliver_account(account_id, initialized_path, send):
    from . import outbox
    # snapshot rechecks visibility and credentials once the account lease is held.
    with use(snapshot(account_id)):
        if initialized_path != config.DB_PATH:
            db.init_db()
        outbox.process(send)
        return config.DB_PATH


def _check_outboxes(initialized, retries, now, send, workers=None):
    from .energy_scheduler import outbox_plan
    accounts = {key: account for key, account in system_settings._load_registry().get('accounts', {}).items()
                if account.get('visible', True)}
    single_pass = workers is None
    workers = workers or _OutboxWorkers()
    try:
        for cache in (initialized, retries, workers.send_after, workers.sync_after):
            for key in list(cache):
                if key not in accounts:
                    del cache[key]
        workers.reap(accounts, initialized, retries, now)
        if workers.wake is not None:
            due_send, due_sync, delay = outbox_plan(accounts, retries=retries, workers=workers,
                                                    initialized=initialized)
            # Bound retries if another process owns the outbox or a due job
            # could not advance. Never apply a maintenance delay to SMTP.
            for due, after in ((due_send, workers.send_after), (due_sync, workers.sync_after)):
                for key in list(due):
                    if now < after.get(key, 0):
                        delay = min(delay, after[key] - now)
                        due.remove(key)
                    else:
                        after[key] = now + 1
            for key in due_send:
                workers.submit(workers.sending, key, workers.delivery, _deliver_account, initialized.get(key), send)
            for key in due_sync:
                workers.submit(workers.syncing, key, workers.maintenance, account_work(_sync_account))
            return delay

        # Explicit one-shot callers still request a full pass for every mailbox.
        for key in accounts:
            if key not in workers.sending and now >= retries.get(key, (0, 0))[1]:
                workers.submit(workers.sending, key, workers.delivery, _deliver_account, initialized.get(key), send)
        if workers.sending:
            wait(workers.sending.values(), timeout=None if single_pass else .075)
        workers.reap(accounts, initialized, retries, now)
        if single_pass and workers.syncing:
            wait(workers.syncing.values())
    finally:
        if single_pass:
            workers.close()


def start_outbox():
    global _outbox_started, _outbox_thread
    def run():
        global _outbox_started
        from .energy_scheduler import outbox_changed, next_delay
        initialized, retries = {}, {}
        workers = _OutboxWorkers(outbox_changed)
        try:
            from .web.server import api_send_mail, SendMailRequest
            while not _outbox_stop.is_set():
                outbox_changed.clear()  # Preserve commits that arrive during a pass.
                try:
                    delay = _check_outboxes(initialized, retries, time.monotonic(),
                                            lambda data: api_send_mail(SendMailRequest(**data)), workers)
                    if delay is None:  # A synchronous dispatcher may have serviced the entire pass.
                        accounts = system_settings._load_registry().get('accounts', {})
                        delay = next_delay(accounts, 'outbox', retries=retries)
                except Exception:
                    delay = 30
                    __import__('logging').getLogger(__name__).exception('发件箱检查暂不可用，将稍后重试')
                if not _outbox_stop.is_set() and outbox_changed.wait(delay):
                    _outbox_stop.wait(.15)  # Coalesce writes and worker completions.
        finally:
            workers.close()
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
