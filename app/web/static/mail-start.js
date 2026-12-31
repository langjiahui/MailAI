/* The welcome screen owns the transition from an unknown account to a usable
 * workspace. A confirmed login is never replayed to recover a failed read. */
(() => {
  const el = id => document.getElementById(id);
  const text = key => mailaiT('first.' + key) || MAILAI_UI_COPY['first.' + key][0];
  const bind = (node, key) => mailaiBindUI(node, 'textContent', () => text(key));
  const overlay = el('onboarding-overlay'), login = el('first-login'), stage = el('first-stage');
  const address = el('first-address'), form = el('onboarding-form'), bird = el('first-bird');
  const visible = () => !overlay.classList.contains('hidden');
  const credentials = () => !form.classList.contains('mail-login-await-provider');
  let restoring = false, generation = 0, pendingRestore = '', syncView, greetingTimer;
  const isolated = new Set();

  function isolate() {
    if (visible()) {
      for (const node of overlay.parentElement.children) {
        if (node === overlay || node.inert || node.matches('dialog,#toast')) continue;
        node.inert = true;
        isolated.add(node);
      }
    } else {
      for (const node of isolated) node.inert = false;
      isolated.clear();
    }
  }
  new MutationObserver(isolate).observe(overlay, {attributes:true, attributeFilter:['class']});
  function reveal(id, focus) {
    overlay.setAttribute('aria-labelledby', id);
    overlay.classList.remove('hidden');
    isolate();
    focus?.focus({preventScroll:true});
  }
  function leave() {
    syncView = null;
    restoring = false;
    clearTimeout(greetingTimer);
    window.mailaiMailLogin.reset('onboarding');
    overlay.classList.add('hidden');
    isolate();
  }

  // The character responds to focus and workflow events only.
  bird.innerHTML = window.mailaiCompanionArt;
  function speak(key, expression = '') {
    clearTimeout(greetingTimer);
    bird.parentElement.dataset.scene = key;
    bind(el('first-speech'), key);
    bird.querySelector('.mail-companion').dataset.expression = expression;
  }
  function prompt() {
    if (login.hidden || !visible()) return;
    const privateStep = document.activeElement === el('onboarding-password') || el('onboarding-password').type === 'text';
    bird.classList.toggle('first-private', privateStep);
    speak(privateStep ? 'private' : credentials() ? 'codeHint' : restoring ? 'backup' : 'intro', privateStep ? 'joy' : '');
  }
  bird.onclick = () => {
    if (bird.disabled || bird.classList.contains('first-private')) return;
    speak('greeting','joy');
    greetingTimer = setTimeout(prompt, 2600);
  };
  new MutationObserver(prompt).observe(el('onboarding-password'), {attributes:true, attributeFilter:['type']});
  new MutationObserver(prompt).observe(form, {attributes:true, attributeFilter:['class']});
  el('onboarding-password').addEventListener('focus', prompt);
  el('onboarding-password').addEventListener('blur', () => queueMicrotask(prompt));

  function showAddress(restore) {
    restoring = restore;
    window.mailaiMailLogin.reset('onboarding');
    el('onboarding-error').classList.add('hidden');
    el('onboarding-session').checked = false;
    el('first-restore').hidden = !restore;
    el('first-card').hidden = login.hidden = bird.disabled = false;
    stage.hidden = true;
    login.scrollTop = 0;
    form.querySelector('.first-fields').scrollTop = 0;
    reveal(restore ? 'first-restore-title' : 'onboarding-title', address);
    prompt();
  }
  function welcome(cfg) {
    pendingRestore = '';
    setMailboxStartupPhase(false);
    window.mailOnboarding.disconnected(cfg);
    const manage = el('onboarding-manage-accounts'), count = cfg.accounts?.length || 0;
    manage.classList.toggle('hidden', !count);
    mailaiBindUI(manage, 'textContent', () => count ? mailaiTemplate`管理已保存账号（${count}）` : mailaiText('管理已保存账号'));
    showAddress(false);
  }
  el('first-address-form').onsubmit = event => {
    event.preventDefault();
    const value = address.value.trim();
    const saved = _systemConfig?.accounts?.find(a => a.user.toLowerCase() === value.toLowerCase());
    if (saved && !restoring) return manageAccount(saved.id);
    window.mailaiMailLogin.start(value);
  };
  function back() {
    if (form.dataset.loginBusy === 'true') return;
    if (credentials()) address.value = el('onboarding-user').value.trim();
    showAddress(restoring);
  }
  el('onboarding-back').onclick = back;
  el('first-review').onclick = () => {
    const detail = form.querySelector('.onboarding-advanced');
    detail.open = true;
    detail.querySelector('summary').focus({preventScroll:true});
    detail.scrollIntoView({block:'start'});
  };
  el('onboarding-restore').onclick = () => showAddress(true);
  el('first-restore-cancel').onclick = () => showAddress(false);
  el('onboarding-manage-accounts').onclick = () => manageAccount('');
  el('first-try').onclick = () => {
    window.mailaiMailLogin.reset('onboarding');
    el('first-card').hidden = true;
    window.mailaiExample.open(() => {
      showAddress(false);
      el('first-try').focus();
    });
    reveal('example-title', el('example-title'));
  };
  // Clicking a button in WebKit may put focus on the document body.
  // Keep escape and traversal within this screen even in that state.
  window.addEventListener('keydown', event => {
    if (!visible() || event.isComposing || event.keyCode === 229 || document.querySelector('dialog[open]')) return;
    if (!overlay.contains(event.target) && event.target !== document.body) return;
    if (event.key !== 'Escape' && event.key !== 'Tab') return;
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!el('example-mailbox').hidden) window.mailaiExample.close();
      else if (!login.hidden && credentials()) back();
      else if (!login.hidden && restoring) showAddress(false);
      return;
    }
    window.mailaiMailLogin.cycleTab(event, overlay);
  }, true);

  function manageAccount(id) {
    leave();
    selectedManagedAccountId = id;
    showSystemView('account');
    renderAccountSelection();
    (selectedManagedAccount() ? el('btn-manage-mail') : el('btn-add-mail')).focus();
  }
  const smtpNotice = document.createElement('p');
  smtpNotice.id = 'first-smtp-notice';
  el('account-selection-actions').querySelector('.account-primary-actions').before(smtpNotice);
  bind(smtpNotice, 'repairHint');
  function accountStatus(account) {
    smtpNotice.hidden = account.smtp_verified !== false || !account.credential_available;
  }
  function action(id, label, callback, icon, primary = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = id;
    button.className = primary ? 'onboarding-submit' : 'first-link';
    button.innerHTML = desktopIcon(icon) + '<span></span>';
    bind(button.lastElementChild, label);
    button.onclick = callback;
    el('first-actions').append(button);
    return button;
  }
  function screen(title, detail, speech = 'waiting') {
    syncView = null;
    login.hidden = bird.disabled = true;
    bird.classList.remove('first-private');
    el('first-card').hidden = stage.hidden = false;
    el('first-capabilities').hidden = true;
    el('first-actions').replaceChildren();
    el('first-progress').replaceChildren();
    bind(el('first-title'), title);
    bind(el('first-detail'), detail);
    speak(speech);
    stage.scrollTop = 0;
    reveal('first-title', el('first-title'));
  }

  // Authentication and workspace loading have separate retry boundaries.
  function retryScreen(retry, error, confirmed, slow = false) {
    screen(confirmed ? 'connected' : slow ? 'slow' : 'unavailable',
      confirmed ? 'reloadHint' : slow ? 'slowHint' : 'unavailableHint', 'retryHint');
    action('first-retry', 'retry', retry, 'refresh', true);
    if (!slow) {
      const details = document.createElement('details'), summary = document.createElement('summary');
      bind(summary, 'diagnose');
      const code = error?.status ? 'HTTP ' + Number(error.status) : text(error?.code === 'REQUEST_TIMEOUT' ? 'timeout' : 'local');
      details.append(summary, document.createTextNode(code));
      el('first-progress').append(details);
    }
    el('app-preloader')?.remove();
  }

  async function workspace(fresh, ticket) {
    const id = activeMailAccount()?.id;
    setMailboxStartupPhase(true);
    void Promise.allSettled([loadMailboxFolders(), loadActionPolicy(), loadAssistantAlerts(), loadSignatures()]);
    api('/api/mail/send-capability',{accountId:id}).then(cap => {
      if (ticket === generation && id === activeMailAccount()?.id) sendCapability = cap;
    }).catch(() => {});
    const loaded = await loadData();
    if (ticket !== generation) return;
    if (fresh && loaded === false) throw new Error('workspace');
    startMailboxAutoRefresh();
    void window.mailOnboarding.connected(fresh);
  }
  async function boot() {
    const ticket = ++generation;
    if (visible()) screen('reading', 'slowHint');
    const timeout = setTimeout(() => {
      if (ticket === generation) retryScreen(boot, null, false, true);
    }, 6000);
    try {
      const cfg = await fetchSystemConfig();
      if (ticket !== generation) return;
      if (typeof cfg?.mail?.logged_in !== 'boolean') throw new Error('config');
      clearTimeout(timeout);
      await loadSystemConfig(cfg);
      if (ticket !== generation) return;
      if (!cfg.mail.logged_in) return welcome(cfg);
      if (visible()) leave();
      const fallback = setTimeout(() => el('app-preloader')?.remove(), 6000);
      try { await workspace(false, ticket); } finally { clearTimeout(fallback); }
      if (ticket !== generation) return;
      const account = activeMailAccount();
      if (account?.sync_phase === 'deferred') {
        pendingRestore = account.id;
        leftMaintenance();
      } else {
        void api('/api/fetch_status').then(st => {
          if (account?.id !== activeMailAccount()?.id || ticket !== generation) return;
          if (st.running || st.queued) monitorMailboxLogin({account_id:account?.id, initialization_needed:['fetch_all','sync_folders'].includes(st.operation)});
          else if (account && account.sync_status === 'running') {
            mergeAccountSyncState(account.id, st);
            renderSidebarAccounts();
            void refreshSyncWindow(account.id);
          }
        }).catch(() => {});
      }
    } catch (error) {
      if (ticket === generation) retryScreen(boot, error, false);
    } finally { clearTimeout(timeout); }
  }

  async function connected(result, source) {
    const first = !_systemConfig?.mail?.logged_in || source === 'onboarding' || source === 'unlock';
    const previous = activeMailAccount()?.id;
    const restore = restoring || result.initialization_deferred;
    const id = result.account_id || result.managedAccountId;
    window.mailaiMailLogin.reset('onboarding');
    if (!el('mail-add-panel').classList.contains('hidden')) closeMailAddPanel();
    if (first) {
      hideSystemView(true);
      address.value = '';
    }
    async function finish(config) {
      const ticket = ++generation;
      if (first || visible()) screen('connected','loading');
      try {
        const cfg = config || await fetchSystemConfig();
        if (ticket !== generation) return;
        if (!cfg?.mail?.logged_in || (id && !cfg.accounts?.some(a => a.id === id))) throw new Error('account');
        selectedManagedAccountId = id || '';
        if (first && id) {
          browsingAccountId = selectedMailboxAccountId = id;
          unifiedMailbox = false;
          currentFilter.status = 'inbox';
          localStorage.setItem('mailai-browsing-account', id);
          sessionStorage.setItem(MAILBOX_SCOPE_KEY,id);
        } else if (!first && previous) {
          // A background addition must not reassign the visible conversation.
          browsingAccountId = previous;
        }
        await loadSystemConfig(cfg);
        if (ticket !== generation) return;
        if (!first) {
          if (visible()) leave();
          if (!result.managedAccountId) monitorMailboxLogin(result);
          else if (activeMailAccount()?.id === id) {
            void api('/api/mail/send-capability',{accountId:id}).then(cap => {
              if (id === activeMailAccount()?.id) sendCapability = cap;
            }).catch(() => {});
          }
          toast(result.smtp_warning || result.credential_warning || text(result.managedAccountId ? 'updated' : 'connected'),
            result.smtp_warning || result.credential_warning ? 'warn' : 'success');
          return;
        }
        await workspace(true, ticket);
        if (ticket !== generation) return;
        if (restore || activeMailAccount()?.sync_phase === 'deferred') return openRestore();
        showSync(result);
      } catch (err) {
        if (ticket === generation) retryScreen(() => finish(), err, true);
      }
    }
    await finish(result.config);
  }

  function openRestore() {
    pendingRestore = activeMailAccount()?.id || '';
    leave();
    showSystemView('maintenance');
    el('btn-import-portable').scrollIntoView({block:'center'});
    el('btn-import-portable').focus({preventScroll:true});
  }
  function leftMaintenance() {
    if (!pendingRestore || pendingRestore !== activeMailAccount()?.id || !el('system-view').classList.contains('hidden')) return;
    screen('deferred','deferredHint','backup');
    const view = syncView = {id:pendingRestore};
    action('first-resume','resume', () => changeSync(view, false), 'refresh', true);
    action('first-to-restore','selectBackup',openRestore,'file');
    action('first-enter','enter', leave, 'forward');
  }
  function capability(id, icon, key) {
    const node = el(id);
    node.innerHTML = desktopIcon(icon) + '<span></span>';
    bind(node.lastElementChild, key);
  }
  function showSync(result) {
    const account = activeMailAccount();
    const id = account?.id;
    screen('connected','background','waiting');
    const needsRepair = result.smtp?.ok === false || result.smtp_warning || account?.smtp_verified === false;
    const session = result.credential_warning || account?.credential_storage === 'session';
    el('first-capabilities').hidden = false;
    capability('first-send', needsRepair ? 'warning' : 'send', needsRepair ? 'sendIssue' :
      result.smtp?.ok || account?.smtp_verified ? 'send' : 'sendUnknown');
    capability('first-storage','lock',session ? 'sessionOnly' : 'stored');
    const view = syncView = {id, paused:result.auto_sync_paused, failed:result.initialization_started === false};
    action('first-enter','enter',leave,'forward',true);
    action('first-sync-toggle','pause',() => changeSync(view, view.running),'refresh').hidden = true;
    if (needsRepair) action('first-repair','repair',() => manageAccount(id),'warning');
    bind(el('first-progress'), 'checking');
    monitorMailboxLogin({...result,account_id:id});
    el('first-enter').focus({preventScroll:true});
  }
  async function changeSync(view, pause) {
    if (view !== syncView || view.pending || view.pausing || view.resuming || view.id !== activeMailAccount()?.id) return;
    const button = el('first-sync-toggle') || el('first-resume');
    button.disabled = view.pending = true;
    if (pause) bind(el('first-progress'), 'pausing');
    try {
      const result = await api(pause ? '/api/cancel_fetch?operation=' + encodeURIComponent(view.operation || '') :
        '/api/fetch_all?resume=true', {accountId:view.id, method:'POST'});
      if (view.id !== activeMailAccount()?.id || (syncView && view !== syncView)) return;
      // A status read that began before this command is no longer authoritative.
      if (_fetchPollAccount === view.id && _fetchPollTimer) stopFetchMonitor();
      if (pause) {
        view.pausing = true;
        bind(button.lastElementChild, 'pausing');
      } else {
        pendingRestore = '';
        view.failed = view.paused = false;
        if (view === syncView && el('first-resume')) {
          showSync({account_id:view.id, initialization_needed:result.operation !== 'poll'});
          return;
        }
        if (result.operation !== 'poll') firstInboxSync.add(view.id);
        // The POST only confirms acceptance. Don't send the same resume twice
        // while the first status read (or list refresh) is still pending.
        view.resuming = true;
        bind(button.lastElementChild, 'checking');
        mergeAccountSyncState(view.id, {running:true, operation:result.operation || view.operation, phase:'queued'});
        renderSidebarAccounts();
      }
      if (view === syncView && !pause) bind(el('first-progress'), 'checking');
      startFetchMonitor();
    } catch (error) {
      if (view === syncView) el('first-progress').textContent = mailaiSystemMessage(error.message);
    } finally {
      view.pending = false;
      button.disabled = !!(view.pausing || view.resuming);
    }
  }
  function syncUnavailable(id) {
    if (id === syncView?.id && syncView && pendingRestore !== id) bind(el('first-progress'), 'offline');
  }
  function sync(id, st) {
    const view = syncView;
    if (id && pendingRestore === id && st.running && st.phase !== 'deferred') pendingRestore = '';
    if (!view || view.id !== id || pendingRestore === id || view.pending || !el('first-sync-toggle')) return;
    view.resuming = false;
    const running = view.running = !!(st.running || st.queued);
    view.operation = st.operation;
    const canResume = !running && (st.error || st.canceled || st.resumable || view.failed || view.paused);
    const pausing = view.pausing = running && !!st.canceled;
    const ready = !!el('email-list').querySelector('.email-item');
    if (ready && !view.delivered) {
      view.delivered = true;
      speak('letter','joy');
      bind(el('first-enter').lastElementChild,'read');
    }
    const toggle = el('first-sync-toggle');
    toggle.disabled = pausing;
    toggle.hidden = !canResume && !running;
    if (!toggle.hidden) bind(toggle.lastElementChild, pausing ? 'pausing' : running ? 'pause' : st.error ? 'retrySync' : 'resume');
    const key = pausing ? 'pausing' : running ? st.phase === 'queued' ? 'queued' : st.phase === 'preparing' ? 'preparing'
      : st.operation === 'sync_folders' ? 'folders' : st.operation === 'poll' ? 'polling' : ready ? 'history' : 'receiving'
      : canResume ? st.error || view.failed && !view.paused ? 'failed' : 'paused'
      : st.folder_omitted || st.deferred_count ? 'partial' : ready || st.inbox_ready ? 'done' : 'empty';
    bind(el('first-detail'), running && !pausing ? 'background' : 'openHint');
    if (!ready && !view.delivered) {
      const speech = canResume && st.error ? 'retryHint' : running && !pausing ? 'waiting' : 'openSpeech';
      if (bird.parentElement.dataset.scene !== speech) speak(speech);
    }
    mailaiBindUI(el('first-progress'), 'textContent', () => {
      const parts = [text(key)];
      if (st.error) parts.push(syncFailureReason(st.error, st.issue_kind));
      if (running && st.current_folder) parts.push(st.current_folder);
      if (running && Number(st.total) > 0 && Number.isFinite(st.processed)) parts.push(st.processed + ' / ' + st.total);
      return parts.join(' · ');
    });
  }

  function payloadFor(prefix) {
    const field = name => el(prefix + '-' + name);
    return {
      host:field('host').value.trim(), port:Number(field('port').value),
      user:field('user').value.trim(), password:field('password').value,
      ssl:field('imap-security').value === 'tls', verify_ssl:field('verify-ssl').checked,
      smtp_host:field('smtp-host').value.trim(), smtp_port:Number(field('smtp-port').value),
      smtp_ssl:field('smtp-security').value === 'tls', smtp_starttls:field('smtp-security').value === 'starttls',
      smtp_verify_ssl:field('smtp-verify-ssl').checked, allow_session_fallback:field('session').checked,
      ...(restoring ? {defer_initialization:true} : {}),
    };
  }
  // Timeout or loss of a POST response is ambiguous. Reconcile against a
  // newly connected identity. A pre-existing login cannot prove an update.
  async function authenticate(payload, id) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    const wasConnected = _systemConfig?.mail?.logged_in;
    const existing = new Set(_systemConfig?.accounts?.map(a => a.id));
    try {
      return await api(id ? '/api/system/mail/account/update' : '/api/system/mail/login', {
        method:'POST', headers:{'Content-Type':'application/json'}, signal:controller.signal,
        body:JSON.stringify(id ? {...payload,account_id:id} : payload),
      });
    } catch (error) {
      if (error.status && error.status < 500) throw error;
      const config = await fetchSystemConfig().catch(() => null);
      const account = config?.accounts?.find(a => a.user.toLowerCase() === payload.user.toLowerCase() &&
        a.host === payload.host && a.credential_available);
      if (config?.mail?.logged_in && account && (!wasConnected || !existing.has(account.id))) {
        return {config,account_id:account.id,initialization_needed:!existing.has(account.id)};
      }
      throw new Error(text('uncertain'));
    } finally { clearTimeout(timer); }
  }
  async function submit(prefix) {
    const onboarding = prefix === 'onboarding';
    const button = el(onboarding ? 'onboarding-submit' : 'btn-connect-mail');
    const provider = window.mailaiMailLogin;
    if (button.disabled || !provider.beforeSubmit(prefix)) return;
    const id = !onboarding && _systemConfig?.mail?.logged_in && el('mail-add-panel').dataset.accountId;
    const label = button.querySelector('span'), previous = label.textContent;
    const payload = payloadFor(prefix);
    const error = el('onboarding-error');
    provider.connectionState(prefix);
    provider.connectionPending(prefix,true);
    if (onboarding) el('first-restore-cancel').disabled = true;
    error.classList.add('hidden');
    button.disabled = true;
    label.textContent = text('verifying');
    if (!onboarding) bind(el('mail-status'),'verifying');
    let result;
    try {
      result = await authenticate(payload,id);
    } catch (err) {
      provider.connectionState(prefix, mailaiSystemMessage(err.message), err.credentialRejected);
      if (err.storageFailed) el(prefix + '-session').closest('details').open = true;
      if (onboarding) {
        mailaiBindUI(error, 'textContent', () => mailaiSystemMessage(err.message) || text('failedLogin'));
        error.classList.remove('hidden');
        error.scrollIntoView({block:'nearest'});
        speak('retryHint');
      } else {
        bind(el('mail-status'),'failedLogin');
        el('mail-status').className = 'connection-status failed';
        toast(mailaiSystemMessage(err.message),'error');
      }
    } finally {
      payload.password = '';
      provider.connectionPending(prefix,false);
      if (onboarding) el('first-restore-cancel').disabled = false;
      button.disabled = false;
      if (onboarding) mailaiBindUI(label, 'textContent', () => mailaiText('连接邮箱'));
      else label.textContent = previous;
    }
    if (result) await connected({...result,managedAccountId:id}, prefix);
  }
  for (const prefix of ['mail','onboarding']) {
    el(prefix === 'mail' ? 'mail-config-form' : 'onboarding-form').addEventListener('submit', event => {
      event.preventDefault();
      void submit(prefix);
    });
  }
  window.addEventListener('pagehide', () => {
    for (const prefix of ['mail','onboarding']) window.mailaiMailLogin.clearSecret(prefix);
  });
  window.mailaiStart = {boot, welcome, connected, leave, sync, syncUnavailable, leftMaintenance, accountStatus,
    get pendingRestore() { return pendingRestore; }, get restoring() { return restoring; }, get visible() { return visible(); }};
})();
