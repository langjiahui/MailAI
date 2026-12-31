/* Workspace interaction layer: preferences, task feedback and mail actions. */
let unifiedReaderRevision = 0;
async function selectUnifiedEmail(id, accountId) {
  const matches = item => Number(item.id) === Number(id) && item._account_id === accountId;
  const retained = retainedUnreadReading()?.row;
  const row = (currentFilter.search && searchResults?.find(matches)) || allEmails.find(matches) ||
    (retained && matches(retained) ? retained : null);
  if (!row || !unifiedMailbox) return;
  const navigation = mailboxNavigationRevision;
  const revision = ++unifiedReaderRevision;
  const isCurrent = () => unifiedMailbox && navigation === mailboxNavigationRevision && revision === unifiedReaderRevision;
  const intent = {id, accountId, navigation};
  pendingUnifiedRead = intent;
  syncSelectedEmailVisual(id, intent);
  activateMailAccount.pendingCheck?.abort();
  // The same account-scoped, read-only cache used on hover can fill while
  // activation runs. Only selectEmail may open the mail and mark it as read.
  if (accountId !== activeMailAccount()?.id && globalThis.mailaiDetailCache?.prefetch) {
    const owner = _systemConfig?.accounts?.find(account => account.id === accountId);
    if (owner?.credential_available && !owner.credential_authorization_required) {
      void globalThis.mailaiDetailCache.prefetch(id, accountId);
    }
  }
  const activation = mailboxActivationQueue.then(async () => {
    if (isCurrent() && pendingUnifiedRead === intent && accountId !== activeMailAccount()?.id) {
      await activateMailAccount(accountId, {keepMailbox:true, quiet:true, isCurrent:()=>isCurrent() && pendingUnifiedRead === intent});
    }
  });
  mailboxActivationQueue = activation.catch(() => {});
  try { await activation; }
  catch (err) {
    if (isCurrent() && pendingUnifiedRead === intent) {
      pendingUnifiedRead = null;
      syncSelectedEmailVisual(selectedEmailId, {accountId:selectedEmailAccountId});
      taskNotice(mailaiText('未能切换邮箱') + ' · ' + mailaiSystemMessage(err.message), mailaiText('重试'), async () => {
        hideTaskNotice(document.getElementById('workspace-notice'));
        if (isCurrent()) await selectUnifiedEmail(id, accountId);
      }, 10000);
    }
    return;
  }
  if (!isCurrent() || pendingUnifiedRead !== intent) return;
  pendingUnifiedRead = null;
  if (accountId !== activeMailAccount()?.id) {
    syncSelectedEmailVisual(selectedEmailId, {accountId:selectedEmailAccountId});
    return;
  }
  await selectEmail(id, {accountId});
  if (isCurrent() && selectedEmailDetail && selectedEmailId === id && selectedEmailAccountId === accountId) {
    selectedEmailDetail._account_id = accountId;
    selectedEmailDetail._account_user = row._account_user || '';
  }
}

let undoOperations = [];
let operationRetry = null;
let preferencesAccount = '';
let preferencesLoadRevision = 0;
let preferencesSaving = false;
let taskPollActive = false;
let taskCenterRefreshRequested = null;
let taskCenterPollTimer = 0;
let taskCenterReminders = [];
let taskCenterLastFocus = null;
let taskCenterAccountId = '';
let taskCenterViewRevision = 0;
const taskCenterPendingActions = new Set();
function taskCenterScope() {
  return document.getElementById('task-center')?.classList.contains('hidden')
    ? activeMailAccount()?.id : taskCenterAccountId || activeMailAccount()?.id;
}
function updateWorkspaceToolScope() {
  const account = activeMailAccount();
  // Scope changes refresh four task endpoints. A navigation highlight or
  // unread count doesn't change scope. A reloaded account config does.
  const previous = updateWorkspaceToolScope.previous;
  const language = currentI18nLanguage();
  const changed = !previous || previous.account !== account || previous.activity !== window.mailaiTaskActivity;
  if (changed) window.mailaiTaskActivity?.scopeChanged();
  if (!changed && previous.language === language && previous.user === account?.user) return;
  updateWorkspaceToolScope.previous = {account, language, user:account?.user, activity:window.mailaiTaskActivity};
  for (const [id, name] of [['btn-contacts',mailaiText('联系人')],['btn-attachments',mailaiText('附件')],['btn-todos',mailaiText('待办')],['btn-digest',mailaiText('日报')]]) {
    const button = document.getElementById(id);
    if (button) { mailaiBindUI(button, "title", () => (`${name} · ${account?.user || mailaiText('未选择邮箱')}`)); button.setAttribute('aria-label', button.title); }
  }
}
let latestUndoAction = null;
let undoInProgress = false;
const THEME_MODE_KEY = 'mailai.preferences.theme.v1';
const themeMediaQuery = window.matchMedia?.('(prefers-color-scheme: dark)');

function savedThemeMode() {
  try {
    const value = localStorage.getItem(THEME_MODE_KEY);
    return ['light', 'dark', 'system'].includes(value) ? value : 'system';
  } catch (_) { return 'system'; }
}

function applyTheme(mode = savedThemeMode()) {
  const resolved = mode === 'system' ? (themeMediaQuery?.matches ? 'dark' : 'light') : mode;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themeMode = mode;
  document.dispatchEvent(new CustomEvent('mailai:themechange', {detail:{theme:resolved}}));
  const control = document.getElementById('theme-mode');
  if (control) control.value = mode;
  syncPreferenceChoices();
}

themeMediaQuery?.addEventListener?.('change', () => {
  if (savedThemeMode() === 'system') applyTheme('system');
});

function pauseTaskNotice(host) {
  clearTimeout(host._dismissTimer);
  if(host._dismissAt)host._remaining=Math.max(1,host._dismissAt-Date.now());
  host._dismissAt=0;
}
function scheduleTaskNotice(host) {
  pauseTaskNotice(host);
  if(!host._noticeToken || !host._remaining || host._noticeBusy || host.matches(':hover') || host.contains(document.activeElement))return;
  host._dismissAt=Date.now()+host._remaining;
  host._dismissTimer=setTimeout(()=>hideTaskNotice(host),host._remaining);
}
function hideTaskNotice(host) {
  clearTimeout(host._deadlineTimer);
  clearTimeout(host._dismissTimer);
  clearTimeout(host._hideTimer);
  host._noticeToken=null;
  host.classList.add('is-fading');
  host._hideTimer = setTimeout(() => {
    host.classList.add('hidden');
    host.classList.remove('is-fading');
  }, 360);
}

function taskNotice(message, actionText = '', action = null, dismissAfter = 0) {
  const host = document.getElementById('workspace-notice');
  clearTimeout(host._deadlineTimer);
  const hadFocus=host.contains(document.activeElement);
  clearTimeout(host._dismissTimer);
  clearTimeout(host._hideTimer);
  const ticket={};host._noticeToken=ticket;host._noticeBusy=false;
  host._remaining=dismissAfter;host._dismissAt=0;
  host.removeAttribute('aria-busy');host.dataset.state='ready';
  host.replaceChildren();
  const copy = document.createElement('span'); copy.textContent = message; host.append(copy);
  if (actionText && action) {
    const button=document.createElement('button');button.type='button';button.textContent=actionText;
    button.onclick=async()=>{
      if(host._noticeBusy||host._noticeToken!==ticket)return;
      pauseTaskNotice(host);host._noticeBusy=true;host.dataset.state='working';
      // Keep keyboard focus on the action while the guard blocks repeat presses.
      button.setAttribute('aria-disabled','true');button.setAttribute('aria-busy','true');
      mailaiBindUI(button,'textContent',()=>mailaiText('正在处理…'));
      try {await action();}
      catch(error){
        if(host._noticeToken!==ticket)return;
        host.dataset.state='error';host._remaining=0;
        mailaiBindUI(copy,'textContent',()=>mailaiTemplate`操作未完成，可重试：${mailaiSystemMessage(error.message)}`);
      } finally {
        if(host._noticeToken===ticket){
          host._noticeBusy=false;button.removeAttribute('aria-disabled');button.removeAttribute('aria-busy');
          mailaiBindUI(button,'textContent',()=>actionText);
          if(host.dataset.state!=='error')host.dataset.state='ready';
          scheduleTaskNotice(host);
        }
      }
    };
    host.append(button);
  }
  const close = document.createElement('button'); close.innerHTML = desktopIcon('close'); mailaiBindUI(close, "@aria-label", () => (mailaiText('关闭提示'))); close.onclick = () => hideTaskNotice(host); host.append(close);
  host.classList.remove('is-fading');
  host.classList.remove('hidden');
  window.mailaiMotion?.change(copy, 'receipt');
  if(hadFocus)host.querySelector('button')?.focus({preventScroll:true});
  host.onpointerenter=()=>pauseTaskNotice(host);
  host.onpointerleave=()=>scheduleTaskNotice(host);
  if(!host._noticeFocusBound){
    host._noticeFocusBound=true;
    host.addEventListener('focusin',()=>pauseTaskNotice(host));
    host.addEventListener('focusout',()=>queueMicrotask(()=>{if(host._noticeToken)scheduleTaskNotice(host);}));
  }
  scheduleTaskNotice(host);
}

function describeMailUndo(path, body, result, accountId) {
  let payload = {};
  try { payload = JSON.parse(body || '{}'); } catch (_) {}
  const query = new URLSearchParams(path.split('?')[1] || '');
  const cleanPath = path.split('?')[0];
  const action = payload.action || (/^\/api\/mail\/sent\//.test(cleanPath)
    ? (result.local_removed ? 'sent-trash' : 'trash') : cleanPath.split('/').at(-1));
  const value = payload.value !== false && query.get('value') !== 'false';
  const moveTarget = payload.target || result.folder || query.get('target');
  const moveLabel = result.local_only ? (moveTarget === '__local_archive__' ? mailaiText('本地归档') : mailaiText('收件箱（仅本机）')) : moveTarget;
  const label = {read:value ? mailaiText('标为已读') : mailaiText('标为未读'), star:value ? mailaiText('添加星标') : mailaiText('取消星标'),
    get trash() { return mailaiText('移入已删除'); }, get 'sent-trash'() { return mailaiText('删除邮件'); },
    move:mailaiTemplate`移动到“${moveLabel || mailaiText('目标文件夹')}”`}[action] || mailaiText('邮件操作');
  const account = typeof _systemConfig !== 'undefined' ? _systemConfig?.accounts?.find(item => item.id === accountId) : null;
  return {label, count:Math.max(0, (result.completed ?? 1) - (result.reconciled || 0)), accountLabel:account?.user || accountId || mailaiText('当前邮箱')};
}

function refreshUndoAction() {
  undoOperations = undoOperations.filter(operation => operation.items.some(item => Date.now() - item.at < 120000));
  const latest = undoOperations.at(-1);
  latestUndoAction = latest ? () => performMailUndo(latest) : null;
}

async function performMailUndo(operation) {
  if (undoInProgress) return;
  // A notice always refers to its own operation, even after another one arrives.
  if (!undoOperations.includes(operation)) return;
  const pending = operation.items.filter(item => Date.now() - item.at < 120000);
  const expired = pending.length !== operation.items.length;
  if (!pending.length) {
    refreshUndoAction();
    taskNotice(mailaiText('这次操作的撤销时间已超过 2 分钟'), '', null, 3500);
    return;
  }
  undoInProgress = true;
  let failed = 0;
  const retry = [];
  try {
    for (const item of [...pending].reverse()) {
      try {
        const result = await api(`/api/mail/undo/${item.token}`, {method:'POST', accountId:operation.accountId});
        failed += result.failed.length;
        if (result.retry_token) retry.unshift({token:result.retry_token, at:Date.now()});
      } catch (_) { failed++; retry.unshift(item); }
    }
    const hasNewer = undoOperations.at(-1) !== operation;
    operation.items = retry;
    refreshUndoAction();
    if (!hasNewer) {
      const message = failed ? mailaiTemplate`${operation.description}：${failed} 项未能撤销，请核对邮件状态`
        : expired ? mailaiTemplate`${operation.description}：已撤销有效部分，部分记录已过期` : mailaiTemplate`已撤销：${operation.description}`;
      const next = undoOperations.at(-1);
      const retryAction = retry.length ? () => performMailUndo(operation) : null;
      taskNotice(message, retryAction ? mailaiText('重试本次撤销') : next ? mailaiTemplate`撤销上一步：${next.description}` : '',
        retryAction || latestUndoAction, failed || expired ? 0 : 6500);
    }
    // Refresh failure must not requeue an already completed undo.
    try { await loadData(); }
    catch (_) { if (typeof toast === 'function') toast(mailaiText('撤销已处理，邮件列表暂时未刷新'), 'warn'); }
  } finally { undoInProgress = false; }
}

function offerUndo(tokens, accountId, details = {}) {
  if (!tokens.length) return;
  const description = `${details.accountLabel || accountId || mailaiText('当前邮箱')} · ${details.label || mailaiText('邮件操作')}${details.count ? mailaiTemplate` ${details.count} 封` : ''}`;
  const operation = {accountId, description, items:tokens.map(item => typeof item === 'string' ? {token:item, at:Date.now()} : item)};
  undoOperations.push(operation);
  refreshUndoAction();
  if (!undoOperations.includes(operation)) return;
  const remaining = Math.ceil(Math.min(...operation.items.map(item => item.at + 120000 - Date.now())) / 1000);
  const expiry = remaining > 0 ? mailaiTemplate`约 ${remaining} 秒内可撤销` : mailaiText('部分记录已过期，可撤销有效部分');
  taskNotice(`${description}，${expiry}（⌘Z / Ctrl+Z）`, mailaiText('撤销本次'), () => performMailUndo(operation), 6500);
}

document.addEventListener('keydown', event => {
  const target = event.target;
  const editing = target?.matches?.('input, textarea, select, [contenteditable="true"]') || target?.closest?.('[contenteditable="true"]');
  if (!editing && (event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'z' && latestUndoAction) {
    event.preventDefault();
    latestUndoAction();
  }
});

function showOperationFailures(items, retry) {
  operationRetry = retry;
  taskNotice(mailaiTemplate`${items.length} 封未完成：${items.slice(0, 2).map(item => mailaiSystemMessage(item.error)).join('；')}`, mailaiText('仅重试失败项'), retry);
}

function removeTrashedSentRows(ids, accountId) {
  if (!ids.length || activeMailAccount()?.id !== accountId) return false;
  // Invalidate in-flight reads before removing rows already deleted locally.
  ++mailLoadRevision;
  window.mailaiMailboxStore?.invalidate(accountId);
  const removed = new Set(ids.map(Number));
  sentMessages = sentMessages.filter(item => !removed.has(Number(item.id)));
  if (specialMailbox === 'sent') {
    if (Array.isArray(searchResults)) searchResults = searchResults.filter(item => !removed.has(Number(item.id)));
    renderSpecialMailbox({silent:true});
    // Removing a hit shifts the next server offset. Discard the accumulated
    // pages and restart this structured query before a late page can commit.
    if (currentFilter.search && mailSearchState.parsed?.structured && !mailSearchState.projection &&
        mailSearchState.revision === searchRevision && mailSearchState.navigation === mailboxNavigationRevision &&
        mailSearchState.account === accountId) {
      runGlobalSearch({immediate:true, type:'restore'});
    }
  } else if (removed.has(Number(selectedEmailId))) {
    resetReadingPane();
  }
  updateSidebar();
  return true;
}

let sentRefreshRevision = 0;
async function refreshSentMailboxView(accountId, {token = '', nextStatus = '', sentRecordId = null} = {}) {
  try {
    window.mailaiMailboxStore?.invalidate(accountId);
    if (accountId && accountId !== activeMailAccount()?.id) return;
    const revision = ++sentRefreshRevision, draftRevision = ++draftListRevision;
    if ((specialMailbox === 'sent' || specialMailbox === 'drafts') && window.mailaiMailboxStore?.supports()) {
      await loadData({silent:true, requireFresh:true});
    } else {
      const [sentList, draftList] = await Promise.all([api('/api/mail/sent', {accountId}), api('/api/drafts', {accountId})]);
      if (revision !== sentRefreshRevision || accountId && accountId !== activeMailAccount()?.id) return;
      sentMessages = sentList;
      if (draftRevision === draftListRevision) savedDrafts = draftList;
      updateSidebar();
      if (specialMailbox === 'sent' || specialMailbox === 'drafts') renderSpecialMailbox({silent:true});
    }
    if (revision !== sentRefreshRevision || accountId && accountId !== activeMailAccount()?.id) return;
    if (token && specialMailbox === 'sent' && String(selectedEmailId) === 'outbox:' + token) {
      if (nextStatus === 'sent' && sentRecordId) void selectSpecialMessage(sentRecordId);
      else if (nextStatus === 'sending') void selectSpecialMessage('outbox:' + token);
      else if (nextStatus === 'canceled') resetReadingPane();
    }
  } catch (_) {}
}

async function refreshAfterQueuedSend(token, accountId) {
  let lastStatus = 'queued', failures = 0;
  for (let attempt = 0; attempt < 120; attempt++) {
    const delay = failures ? 1000 * 2 ** failures : attempt < 30 ? 1000 : 2500;
    await new Promise(resolve => setTimeout(resolve, delay));
    try {
      const rows = await api('/api/mail/outbox', {accountId, quietConnection:true});
      failures = 0;
      const row = rows.find(item => item.token === token);
      if (!row) continue;
      if (row.status !== lastStatus) {
        lastStatus = row.status;
        if (accountId === activeMailAccount()?.id) {
          await refreshSentMailboxView(accountId, {token, nextStatus: row.status, sentRecordId: row.sent_record_id});
        }
      }
      if (['queued','sending'].includes(row.status)) continue;
      window.mailaiTaskActivity?.refresh();
      if (accountId === activeMailAccount()?.id) void loadData({silent:true});
      return;
    } catch (_) {
      // A transient read failure must not strand a queued mail on screen.
      if (++failures >= 4 || accountId !== activeMailAccount()?.id) return;
    }
  }
}

function showQueuedMail(result, accountId) {
  window.mailaiTaskActivity?.refresh();
  if (result.status !== 'queued') {
    const label = {get sent() { return mailaiText('这封邮件已发送，请勿重复发送'); },get sending() { return mailaiText('这封邮件正在发送'); },get canceled() { return mailaiText('这封邮件已撤销，内容保留在草稿箱'); },get failed() { return mailaiText('发送失败，内容保留在草稿箱'); },get unknown() { return mailaiText('发送结果待确认，请先核对已发送邮件'); }};
    taskNotice(label[result.status] || mailaiText('请查看发件箱状态'), mailaiText('查看发件箱'), openTaskCenter); return;
  }
  if (!result.scheduled) refreshAfterQueuedSend(result.token, accountId);
  const deadline = Date.parse(result.due_at) || Date.now() + (result.delay ?? 10) * 1000;
  const remaining = deadline - Date.now();
  const showStatus = () => taskNotice(mailaiText('请查看发件箱状态'), mailaiText('查看发件箱'), openTaskCenter, 3500);
  if (remaining <= 0) return showStatus();
  taskNotice(result.scheduled ? mailaiTemplate`邮件已安排 ${new Date(result.due_at).toLocaleString(currentI18nLanguage())} 发送；可在发件箱中编辑或调整时间` : mailaiText('邮件已加入发件箱，发送前可撤销'), mailaiText('撤销发送'), async () => {
    try {
      if (Date.now() >= deadline) return showStatus();
      await api(`/api/mail/outbox/${result.token}/cancel`, {method:'POST', accountId});
      window.mailaiTaskActivity?.refresh();
      await refreshSentMailboxView(accountId, {token: result.token, nextStatus: 'canceled'});
      taskNotice(mailaiText('已撤销发送，内容保留在草稿箱'), '', null, 3500);
    }
    catch (error) { taskNotice(mailaiSystemMessage(error.message), mailaiText('查看发件箱'), openTaskCenter); }
  }, Math.min(6500, remaining));
  // Hover and keyboard focus pause dismissal, never the server deadline.
  const host = document.getElementById('workspace-notice');
  const ticket = host._noticeToken;
  if (remaining <= 2147483647) host._deadlineTimer = setTimeout(() => {
    if (host._noticeToken === ticket && !host._noticeBusy) showStatus();
  }, remaining);
}

async function openTaskCenter() {
  window.closeAssistant?.();
  ++taskCenterViewRevision;
  taskCenterLastFocus = document.activeElement;
  taskCenterAccountId = activeMailAccount()?.id || '';
  const selector = document.getElementById('task-center-account');
  selector.innerHTML = (_systemConfig?.accounts || []).map(account => `<option value="${esc(account.id)}">${esc(account.user)}</option>`).join('');
  selector.value = taskCenterAccountId;
  const panel = document.getElementById('task-center');
  const host = document.getElementById('task-center-list');
  if (host.dataset.accountId !== (activeMailAccount()?.id || '')) {
    host.innerHTML = "<div class=\"task-loading\"><i></i><span><span data-i18n=\"ui.801012d91506\">正在读取任务状态…</span></span></div>";
  }
  panel.classList.remove('hidden');
  document.getElementById('task-center-backdrop').classList.remove('hidden');
  document.getElementById('btn-task-center').setAttribute('aria-expanded', 'true');
  window.mailaiTaskActivity?.scopeChanged();
  panel.querySelector('button').focus();
  await refreshTaskCenter();
}

function closeTaskCenter() {
  ++taskCenterViewRevision;
  clearTimeout(taskCenterPollTimer); taskCenterPollTimer = 0;
  document.getElementById('task-center').classList.add('hidden');
  document.getElementById('task-center-backdrop').classList.add('hidden');
  document.getElementById('btn-task-center').setAttribute('aria-expanded', 'false');
  window.mailaiTaskActivity?.scopeChanged();
  (taskCenterLastFocus?.getClientRects().length ? taskCenterLastFocus : document.getElementById('btn-task-center'))?.focus();
}

function scheduleTaskCenterRefresh(enabled) {
  clearTimeout(taskCenterPollTimer); taskCenterPollTimer = 0;
  if (!enabled || document.hidden || (window.mailaiEnergy && !window.mailaiEnergy.active()) || document.getElementById('task-center').classList.contains('hidden')) return;
  taskCenterPollTimer = setTimeout(() => refreshTaskCenter({lightweight:true}), 2500);
}

function outboxWarning(row) {
  if (row.warning) return row.warning;
  try { return JSON.parse(row.result || '{}').warning || ''; } catch (_) { return ''; }
}

function outboxNeedsAttention(row) {
  return row.status === 'sent' && !row.warning_acknowledged && Boolean(outboxWarning(row));
}

const taskCenterActionAttributes = ['data-task-open-sent','data-edit-queue','data-time-queue','data-cancel-queue','data-purge-ack','data-task-refresh','data-sync-retry','data-task-sync-pause','data-task-sync-login','data-outbox-draft','data-reminder-open','data-reminder-dismiss','data-outbox-ack','data-outbox-refused','data-outbox-sent','data-resolve-send','data-action-sync-retry','data-action-sync-pause','data-sync-paused-toggle'];
function taskCenterActionKey(node, accountId) {
  const action = taskCenterActionAttributes.find(name => node.hasAttribute(name));
  return action ? JSON.stringify([accountId, action, node.getAttribute(action)]) : '';
}

function updateTaskCenterPending(host, accountId) {
  if (!host.querySelectorAll) return;
  for (const node of host.querySelectorAll('button')) {
    const row = node.closest('[data-task-row]');
    const pending = taskCenterPendingActions.has(taskCenterActionKey(node, accountId)) ||
      [...(row?.querySelectorAll('button') || [])].some(control => taskCenterPendingActions.has(taskCenterActionKey(control, accountId)));
    if (pending) {
      if (node._taskDisabledBefore === undefined) node._taskDisabledBefore = node.disabled;
      node.disabled = true; node.setAttribute('aria-busy', 'true');
    } else if (node._taskDisabledBefore !== undefined) {
      node.disabled = node._taskDisabledBefore; delete node._taskDisabledBefore;
      node.removeAttribute('aria-busy');
    }
  }
}

function paintTaskCenter(host, html, accountId) {
  // Leave unchanged rows intact, including focused controls and expanded errors.
  if (!host.replaceChildren || !document.createElement) { host.innerHTML = html; return () => {}; }
  const language = currentI18nLanguage();
  const sameScope = host._taskScope === accountId;
  if (sameScope && host._taskMarkup === html && host._taskLanguage === language &&
      host._taskChildren?.length === host.children.length && host._taskChildren.every((node, index) => node === host.children[index])) {
    return () => updateTaskCenterPending(host, accountId);
  }
  const focused = document.activeElement;
  const focusedRow = host.contains(focused) ? focused.closest('[data-task-row]') : null;
  const focusedKey = focusedRow?.dataset.taskRow;
  const controlKey = focusedRow ? taskCenterActionKey(focused, accountId) : '';
  const scroll = sameScope ? host.scrollTop : 0;
  const existing = new Map(sameScope ? [...host.querySelectorAll('[data-task-row]')].map(node => [node.dataset.taskRow, node]) : []);
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const next of template.content.querySelectorAll('[data-task-row]')) {
    const old = existing.get(next.dataset.taskRow);
    const markup = next.outerHTML;
    if (old && old._taskMarkup === markup && old._taskLanguage === language) {
      next.replaceWith(old);
    } else {
      next._taskMarkup = markup;
      next._taskLanguage = language;
      const expanded = [...(old?.querySelectorAll('details') || [])].map(node => node.open);
      next.querySelectorAll('details').forEach((node, index) => { node.open = expanded[index] || false; });
    }
  }
  host.replaceChildren(template.content);
  host._taskScope = accountId; host._taskMarkup = html; host._taskLanguage = language;
  host._taskChildren = [...host.children];
  host.scrollTop = scroll;
  return () => {
    updateTaskCenterPending(host, accountId);
    if (!focusedRow) return;
    const row = [...host.querySelectorAll('[data-task-row]')].find(node => node.dataset.taskRow === focusedKey);
    const replacement = focused?.isConnected ? focused : [...(row?.querySelectorAll('button,summary,a[href]') || [])].find(node => taskCenterActionKey(node, accountId) === controlKey);
    const target = replacement || row?.querySelector('button:not(:disabled),summary') || document.getElementById('task-center')?.querySelector('header button');
    if (target && !target.disabled) target.focus({preventScroll:true});
    host.scrollTop = scroll;
  };
}

function actionableOutboxRows(rows = []) {
  const seenDrafts = new Set();
  return rows.filter(row => {
    if (row.status === 'unknown' || outboxNeedsAttention(row)) return true;
    if (row.draft_id) {
      const key = String(row.draft_id);
      if (seenDrafts.has(key)) return false;
      seenDrafts.add(key);
    }
    return ['queued','sending','failed','unknown'].includes(row.status);
  });
}

function taskSyncNeedsAttention(sync) {
  return !sync.running && !sync.canceled && Boolean(sync.error || sync.resumable);
}

function syncRetryPath(sync) {
  if (sync.operation === 'sync_folder' && sync.folder) {
    return '/api/mail/folders/sync?' + new URLSearchParams({folder:sync.folder, limit:sync.folder_limit || 0, resume:true});
  }
  if (['sync_folders','sync_folder','fetch_all'].includes(sync.operation)) return '/api/fetch_all?resume=true';
  return sync.operation === 'fetch_more' ? '/api/fetch_more' : '/api/poll';
}

function renderTaskSync(sync, account) {
  if (!(sync.running || sync.canceled || taskSyncNeedsAttention(sync))) return '';
  const attention = taskSyncNeedsAttention(sync);
  const folders = Array.isArray(sync.folder_progress) ? sync.folder_progress : [];
  const otherFolders = sync.operation === 'sync_folders';
  const singleFolder = sync.operation === 'sync_folder';
  const retryPath = syncRetryPath(sync);
  const pauseQuery = new URLSearchParams({operation:sync.operation || '', folder:sync.folder || ''});
  const needsLogin = attention && (sync.issue_kind === 'credentials' || account?.credential_available === false);
  const heading = attention ? mailaiText('需要处理') : sync.running ? mailaiText('进行中的任务') : mailaiText('已暂停的任务');
  const status = attention ? mailaiText('需处理') : sync.canceled
    ? (sync.running ? mailaiText('正在暂停…') : mailaiText('已暂停')) : mailaiText('后台同步中');
  const folderLabels = {
    get trash() { return mailaiText('已删除邮件'); },
    get sent() { return mailaiText('已发送'); },
    get draft() { return mailaiText('草稿箱'); },
    get spam() { return mailaiText('垃圾邮件'); },
    get quarantine() { return mailaiText('隔离区'); },
  };
  const folderName = row => folderLabels[row.role] || row.name;
  const phase = otherFolders ? mailaiText('其他文件夹') : singleFolder
    ? (folders[0] ? folderName(folders[0]) : sync.folder || sync.current_folder || mailaiText('同步文件夹'))
    : sync.operation === 'poll' ? mailaiText('拉取新邮件') : mailaiText('收件箱历史邮件');
  const total = Math.max(0, Number(sync.total) || 0);
  const processed = Math.max(0, Number(sync.processed) || 0);
  const error = mailaiSystemMessage(sync.error);
  const message = mailaiSystemMessage(sync.message);
  const waiting = Number(sync.quiet_seconds) >= 90 && !sync.canceled && sync.running;
  const folder = otherFolders ? folders.find(row => row.name === sync.current_folder) : null;
  const folderCount = row => mailaiTemplate`${Number(row.processed) || 0} / ${Number(row.total) || 0} 封`;
  const progress = !attention && total > 0 ? `
    <div class="task-sync-line"><span>${esc(phase)}</span><span>${esc(folderCount(sync))}</span></div>
    <progress class="task-sync-progress" aria-label="${esc(phase)}" max="${total}" value="${Math.min(processed,total)}"></progress>
    ${folder ? `<div class="task-sync-line task-sync-folder"><span>${esc(folderName(folder))}</span><span>${esc(folderCount(folder))}</span></div>` : ''}` : '';
  const detail = folders.length > 1 || folders.some(row => row.error) ? `
    <details class="task-sync-folders"><summary>${esc(mailaiText('查看文件夹详情'))}</summary>
    <ul>${folders.map(row => `<li><div class="task-sync-line"><span>${esc(folderName(row))}</span><span>${esc(folderCount(row))}</span></div>
      ${row.error ? `<small>${esc(mailaiSystemMessage(row.error))}</small>` : ''}</li>`).join('')}</ul>
    ${sync.folder_omitted ? `<small>${esc(mailaiTemplate`另有 ${sync.folder_omitted} 个文件夹`)}</small>` : ''}</details>` : '';
  let action = '';
  if (needsLogin && account) action = `<button type="button" class="primary" data-task-sync-login>${esc(mailaiT('acct.updateBtn') || '更新登录信息')}</button>`;
  else if (!sync.running) action = `<button type="button" class="primary" data-sync-retry="${esc(retryPath)}">${esc(sync.canceled ? mailaiText('继续同步') : mailaiText('重新同步'))}</button>`;
  else action = `<button type="button" data-task-sync-pause="${esc(pauseQuery)}" ${sync.canceled ? 'disabled' : ''}>${esc(mailaiText('暂停同步'))}</button>`;

  const description = needsLogin ? mailaiText('邮箱登录已失效，请重新登录或更新授权码。') : waiting ? mailaiText('等待服务器响应…') : attention
    ? [message, error !== message ? error : ''].filter(Boolean).join(' · ') || mailaiText('同步已中断')
    : !progress && sync.running ? message || phase : '';
  return `<section class="task-section"><h3>${esc(heading)}</h3><article data-task-row="sync" class="task-row task-sync-row ${attention ? 'needs-attention' : ''}">
    <div class="task-row-main"><b>${esc(mailaiText('邮箱同步'))}</b><span class="task-status ${attention ? 'warning' : sync.running && !sync.canceled ? 'running' : ''}">${esc(status)}</span></div>
    ${progress}${description ? `<small>${esc(description)}</small>` : ''}${detail}<div class="task-row-actions">${action}</div></article></section>`;
}

async function refreshTaskCenter({lightweight = false} = {}) {
  if (document.getElementById('task-center')?.classList.contains?.('hidden') || document.hidden) return;
  if (taskPollActive) {
    // Keep explicit refreshes even when the in-flight response has no live jobs.
    // A full user refresh takes precedence over a background lightweight one.
    taskCenterRefreshRequested = {lightweight: lightweight && (taskCenterRefreshRequested?.lightweight ?? true)};
    return;
  }
  taskPollActive = true;
  const accountId = taskCenterScope();
  const host = document.getElementById('task-center-list');
  try {
    const useCachedReminders = lightweight && host.dataset.accountId === accountId && host.dataset.partial !== '1';
    const requests = [
      [mailaiText('发件箱'), () => api('/api/mail/outbox', {accountId}), []],
      [mailaiText('邮箱同步'), () => api('/api/fetch_status', {accountId}), {}],
      [mailaiText('稍后提醒'), () => useCachedReminders ? taskCenterReminders : api('/api/reminders', {accountId}), []],
      [mailaiText('到期提醒'), () => useCachedReminders ? [] : api('/api/reminders/all', {accountId}), []],
      [mailaiText('删除同步'), () => api('/api/mail/action-sync' + (window.mailaiShowPausedSync ? '?include_paused=true' : ''), {accountId}), {rows:[],total:0}],
      [mailaiText('已删除邮件清理'), () => api('/api/trash/purge/status', {accountId}), {}],
    ];
    const results = await Promise.allSettled(requests.map(([, read]) => Promise.resolve().then(read)));
    const errors = results.flatMap((result, index) => result.status === 'rejected' ? [requests[index][0]] : []);
    const [rows, sync, reminders, allReminders, actions, purge] = results.map((result, index) => result.status === 'fulfilled' ? result.value : requests[index][2]);
    actions.rows = Array.isArray(actions.rows) ? actions.rows : [];
    rows.forEach(row => { try { const result = JSON.parse(row.result || '{}'); row.warning = row.warning || result.warning || ''; row.error = row.error || row.warning; row.sent_record_id = row.sent_record_id || result.sent_record_id; row.refused_recipients = row.refused_recipients || result.refused_recipients || []; } catch (_) {} });
    if (accountId !== taskCenterScope()) return;
    taskCenterReminders = reminders;
    host.dataset.accountId = accountId || '';
    const labels = {get queued() { return mailaiText('等待发送'); }, get sending() { return mailaiText('发送中'); }, get sent() { return mailaiText('已发送'); }, get failed() { return mailaiText('发送失败'); }, get unknown() { return mailaiText('发送结果待确认'); }, get canceled() { return mailaiText('已撤销'); }};
    const visibleRows = actionableOutboxRows(rows);
    const syncBlock = renderTaskSync(sync, _systemConfig?.accounts?.find(account => account.id === accountId));
    const outboxBlock = visibleRows.length ? `<section class="task-section"><h3><span data-i18n="ui.02d55e8b9e34">发件箱</span> <span>${visibleRows.length}</span></h3>${visibleRows.map(row => `<article data-task-row="outbox:${esc(row.token)}" class="task-row ${(['failed','unknown'].includes(row.status) || outboxNeedsAttention(row)) ? 'needs-attention' : ''}" data-outbox-token="${esc(row.token)}"><div class="task-row-main"><b data-user-content>${esc(row.subject || mailaiText('无主题'))}</b><span class="task-status status-${esc(row.status)}" ${outboxNeedsAttention(row) ? 'data-i18n="send.warningTitle"' : ''}>${esc(outboxNeedsAttention(row) ? mailaiText('已发送 · 需处理') : labels[row.status] || row.status)}</span></div><small>${esc(row.to_addr || '')}${row.status === 'queued' ? `<br><span data-i18n="ui.d05a31c6bd88">计划发送：${esc(new Date(row.due_at).toLocaleString(currentI18nLanguage()))}</span>` : ''}${mailaiSystemMessage(row.error) ? ` · ${esc(mailaiSystemMessage(row.error))}` : ''}${row.status === 'unknown' ? "<br><span data-i18n=\"ui.025deda378be\">请核对服务器已发送邮件，避免重复发送。</span>" : ''}</small><div class="task-row-actions">${row.status === 'queued' ? `<button data-edit-queue="${esc(row.token)}"><span data-i18n="ui.51726c4a26ab">编辑邮件</span></button><button data-time-queue="${esc(row.token)}"><span data-i18n="ui.fd094431c8ca">调整时间</span></button><button data-cancel-queue="${esc(row.token)}"><span data-i18n="ui.554bfa5fa81c">取消发送</span></button>` : ''}${row.status === 'failed' && row.draft_id ? `<button class="primary" data-outbox-draft="${esc(row.draft_id)}"><span data-i18n="ui.9a2717984f6e">编辑草稿后重试</span></button>` : ''}${outboxNeedsAttention(row) ? `${row.sent_record_id ? `<button data-outbox-sent="${esc(row.sent_record_id)}"><span data-i18n="ui.c259135be1d3">查看已发送邮件</span></button>` : ''}${row.refused_recipients?.length ? `<button class="primary" data-outbox-refused="${esc(row.token)}" data-i18n="send.retryRefused">${esc(mailaiText('仅向拒收对象补发'))}</button>` : ''}<button data-outbox-ack="${esc(row.token)}" data-i18n="send.warningHandled">${esc(mailaiText('确认已处理'))}</button>` : ''}</div></article>`).join('')}</section>` : '';
    const reminderBlock = reminders.length ? `<section class="task-section"><h3><span data-i18n="ui.879d8543c3f3">稍后提醒</span> <span>${reminders.length}</span></h3>${reminders.map(item => `<article data-task-row="reminder:${esc(item.todo_id || item.email_id)}" class="task-row"><div class="task-row-main"><b data-user-content>${esc(item.subject)}</b><span class="task-status">${esc(fmtDate(item.at))}</span></div><small><span data-i18n="ui.8aa2aaf9660e">到期后提醒你处理这封邮件</span></small><div class="task-row-actions"><button class="primary" data-reminder-open="${item.email_id}"><span data-i18n="ui.ac711aa9178c">查看邮件</span></button><button data-reminder-dismiss="${item.email_id}" data-task-reminder="${item.todo_id || ''}"><span data-i18n="ui.56f252b08c5a">关闭提醒</span></button></div></article>`).join('')}</section>` : '';
    const purgeAttention = Boolean(purge.unacknowledged || purge.cleanup_pending);
    const purgeBlock = purge.pending || purgeAttention ? `<section class="task-section"><h3><span data-i18n="ui.d6fb20548442">已删除邮件清理</span></h3><article data-task-row="purge" class="task-row"><div class="task-row-main"><b><span data-i18n="ui.955433eb5cec">本地邮件已移除</span></b><span class="task-status">${purge.pending ? mailaiText('远端待同步') : mailaiText('仅本地完成')}</span></div><small><span data-i18n="ui.e7dca6979cc1">${purge.pending ? mailaiTemplate`${Number(purge.pending)} 封等待服务器删除，联网后自动退避重试。` : ''}${purge.unacknowledged ? mailaiTemplate`${Number(purge.unacknowledged)} 封无法安全确认远端删除，服务器可能仍保留；可在网页邮箱核对。` : ''}${purge.cleanup_pending ? mailaiTemplate`${Number(purge.cleanup_pending)} 个原文文件待清理，将在后台重试。` : ''}不影响本地邮件查看、搜索与写信。</span></small>${purge.unacknowledged ? `<div class="task-row-actions"><button data-purge-ack="${esc(JSON.stringify(purge.notice_ids || []))}"><span data-i18n="ui.2fd7bd21a2f6">已知晓</span></button></div>` : ''} </article></section>` : '';
    const unavailableBlock = errors.length ? `<div class="task-load-error task-partial-error" role="status"><b><span data-i18n="ui.3234ff9269f3">部分状态暂时无法读取</span></b><span>${esc(errors.join('、'))}<span data-i18n="ui.d1adc449f9bf">未能加载，请重试确认。已加载的事项仍可处理。</span></span><button data-task-refresh><span data-i18n="ui.7bdd5ce1e298">重新加载</span></button></div>` : '';
    const actionBlock = actions.total || actions.paused_count ? `<section class="task-section"><h3><span data-i18n="ui.06be274af039">删除同步</span> <span>${Number(actions.total)}</span></h3>${actions.paused_count ? `<button class="sync-paused-toggle" data-sync-paused-toggle aria-pressed="${!!window.mailaiShowPausedSync}">${window.mailaiShowPausedSync ? mailaiText('收起已暂停') : mailaiText('查看已暂停')}（${Number(actions.paused_count)}）</button>` : ''}${actions.rows.map(row => `<article data-task-row="action:${row.id}" class="task-row"><div class="task-row-main"><b data-user-content>${esc(row.subject || mailaiText('无主题'))}</b><span class="task-status ${row.pending_error && !row.paused ? 'warning' : ''}">${row.paused ? mailaiText('已暂停') : row.pending_error ? mailaiText('同步待处理') : mailaiText('等待服务器同步')}</span></div><small>${row.paused ? mailaiText('已停止自动重试，本地仍保持删除状态。服务器端是否删除尚未确认，可核对网页邮箱后恢复同步。') : row.pending_error ? mailaiText('已在本地删除。后台最多重试两次，仍未成功就自动结束，不影响本地使用。') : mailaiText('本地已移除，服务器操作尚未完成。')} </small>${row.pending_error ? `<details class="sync-error-details"><summary><span data-i18n="ui.c776f5b86412">查看失败详情 · 已尝试 ${Number(row.pending_attempts || 0)} 次</span></summary><small>${esc(row.pending_error)}</small></details>` : ''}${row.pending_error || row.paused ? `<div class="task-row-actions"><button data-action-sync-retry="${row.id}">${row.paused ? mailaiText('恢复同步') : mailaiText('重新核对并重试')}</button>${!row.paused ? `<button data-action-sync-pause="${row.id}"><span data-i18n="ui.052e30e39429">暂停同步</span></button>` : ''}</div>` : ''}</article>`).join('')}</section>` : '';

    const content = unavailableBlock + syncBlock + actionBlock + purgeBlock + outboxBlock + reminderBlock;
    host.dataset.partial = errors.length ? '1' : '0';
    document.getElementById('task-center').classList.toggle('is-empty', !content);
    const attentionCount = visibleRows.filter(row => ['failed','unknown'].includes(row.status) || outboxNeedsAttention(row)).length + (taskSyncNeedsAttention(sync) ? 1 : 0) + (purgeAttention ? 1 : 0) + actions.rows.filter(row => row.pending_error && !row.paused).length;
    const activeCount = visibleRows.filter(row => ['queued','sending'].includes(row.status)).length + (sync.running ? 1 : 0) + (purge.pending ? 1 : 0) + (actions.rows.some(row => !row.paused && !row.pending_error) ? 1 : 0);
    host.dataset.live = activeCount || actions.rows.some(row => !row.paused) ? '1' : '0';
    const finishPaint = paintTaskCenter(host, (content ? `<div class="task-overview"><span><span data-i18n="ui.3b0ab91f6fca">需要你关注的事项</span></span><div class="task-overview-counts">${attentionCount ? `<span class="attention"><span data-i18n="ui.2f107a978338">${attentionCount} 项需处理</span></span>` : ''}${activeCount ? `<span><span data-i18n="ui.03e4c949512a">${activeCount} 项进行中</span></span>` : ''}${reminders.length ? `<span><span data-i18n="ui.8d64726be90c">${reminders.length} 项提醒</span></span>` : ''}${errors.length ? "<span class=\"attention\"><span data-i18n=\"ui.ea1b1f517e26\">状态未完整</span></span>" : ''}</div></div>${content}` : `<div class="task-empty"><span class="task-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m5 12 4.5 4.5L19 7"/></svg></span><div><b><span data-i18n="ui.6d335bd93c50">目前没有待处理事项</span></b><span><span data-i18n="ui.d4584d380fdd">发送中和异常邮件会显示在这里。</span></span></div><button type="button" data-task-open-sent><span data-i18n="ui.c259135be1d3">查看已发送邮件</span> <span aria-hidden="true">${desktopIcon('external')}</span></button></div>`), accountId);
    for (const row of visibleRows.filter(row => row.status === 'unknown')) {
      const article = [...host.querySelectorAll('[data-outbox-token]')].find(item => item.dataset.outboxToken === row.token);
      if (!article) continue;
      const actions = article.querySelector('.task-row-actions');
      if (actions.querySelector('[data-resolve-send]')) continue;
      for (const delivered of [true, false]) {
        const button = document.createElement('button');
        button.type = 'button'; button.dataset.resolveSend = row.token + ':' + delivered;
        mailaiBindUI(button, "textContent", () => (delivered ? mailaiText('确认已送达') : mailaiText('确认未送达')));
        if (!delivered) button.className = 'primary';
        button.onclick = async () => {
          const key = taskCenterActionKey(button, accountId);
          if (button.disabled || taskCenterPendingActions.has(key)) return;
          taskCenterPendingActions.add(key); updateTaskCenterPending(host, accountId);
          try {
            const confirmed = await window.mailaiAsk({
              title: mailaiText('核对发送结果'),
              message: (row.subject || mailaiText('无主题')) + '\n' + (row.to_addr || '') + '\n\n' + (delivered ? mailaiText('已核对服务器或收件人，确认这封邮件已送达？') : mailaiText('已核对服务器或收件人，确认未送达？确认后才允许从草稿重新发送。')),
              confirmText: delivered ? mailaiText('确认已送达') : mailaiText('确认未送达'),
            });
            if (!confirmed || accountId !== taskCenterScope() || document.getElementById('task-center').classList.contains('hidden')) return;
            await api(`/api/mail/outbox/${encodeURIComponent(row.token)}/resolve?delivered=${delivered}`, {accountId, method:'POST'});
            await refreshTaskCenter();
          } catch (error) { toast(mailaiSystemMessage(error.message), 'error'); }
          finally { taskCenterPendingActions.delete(key); updateTaskCenterPending(host, host.dataset.accountId); }
        }; actions.append(button);
      }
    }
    finishPaint();
    const taskButton = document.getElementById('btn-task-center');
    const taskCount = taskButton.querySelector('[data-task-count]');
    if (taskCount && !window.mailaiTaskActivity) { taskCount.textContent = attentionCount; taskCount.hidden = !attentionCount; }
    mailaiBindUI(taskButton, "title", () => (mailaiTemplate`任务与发件箱${attentionCount ? mailaiTemplate` · ${attentionCount} 项需处理` : activeCount ? mailaiTemplate` · ${activeCount} 项进行中` : errors.length ? mailaiText(' · 状态待确认') : ''}`));
    window.mailaiTaskActivity?.update(accountId, {active:activeCount - Number(Boolean(sync.running)),
      attention:attentionCount - Number(taskSyncNeedsAttention(sync)), unknown:Boolean(errors.length)});
    if (results[1].status === 'fulfilled') window.mailaiTaskActivity?.setSync(accountId, sync);

    const freshDue = allReminders.filter(item => new Date(item.at).getTime() <= Date.now()).filter(item => {
      const key=`reminder:${item.account_id}:${item.todo_id || item.email_id}:${item.at}`;
      if(sessionStorage.getItem(key))return false;
      sessionStorage.setItem(key,'1');return true;
    });
    if(freshDue.length)taskNotice(mailaiTemplate`${freshDue.length} 项待办已到提醒时间`, mailaiText('查看提醒'),()=>window.mailaiOpenTaskReminder(),8000);

  } catch (error) { if (accountId !== taskCenterScope()) return; host.dataset.live = '0'; host.innerHTML = `<div class="task-load-error"><b><span data-i18n="ui.643dd66e3037">状态暂时无法更新</span></b><span>${esc(mailaiSystemMessage(error.message))}</span><button data-task-refresh><span data-i18n="ui.7bdd5ce1e298">重新加载</span></button></div>`; }
  finally {
    taskPollActive = false;
    const requested = taskCenterRefreshRequested;
    taskCenterRefreshRequested = null;
    if (requested) {
      clearTimeout(taskCenterPollTimer);
      taskCenterPollTimer = setTimeout(() => refreshTaskCenter(requested), 0);
    } else scheduleTaskCenterRefresh(host.dataset.live === '1');
  }
}

function updateFilterChips() {
  const chipHost = document.getElementById('filter-chips');
  if (!chipHost) return;
  const parsed = window.mailaiGetSearchInterpretation?.();
  const labels = {mailTags:currentFilter.mailTags?.length ? currentFilter.mailTags.join(currentFilter.mailTagMode === 'all' ? ' + ' : ' / ') : '', workflow:window.mailaiWorkflowFilterLabel?.() || '', unread:currentFilter.unread ? mailaiText('未读邮件') : '', days:currentFilter.days !== 9999 ? mailaiTemplate`近 ${currentFilter.days} 天` : '', priority:currentFilter.priority ? (mailaiT('filter.priorityChip') || '{value}优先级').replace('{value}', ({高:mailaiT('filter.high'),中:mailaiT('filter.medium'),低:mailaiT('filter.low')})[currentFilter.priority] || currentFilter.priority) : '', domain:currentFilter.domain, attachments:currentFilter.attachments ? mailaiText('含附件') : '', search:currentFilter.search, category:currentFilter.category, verdict:currentFilter.verdict ? ({get clean() { return mailaiText('正常'); }, get suspicious() { return mailaiText('可疑'); }, get phishing() { return mailaiText('高风险'); }, get unreviewed() { return mailaiT('risk.unreviewed'); }})[currentFilter.verdict] : ''};
  const references=mailSearchState.revision===searchRevision && !!mailSearchState.projection?.ids?.length;
  if (references || parsed?.structured) labels.search = '';
  const tokenNames = {correspondent:mailaiText('往来联系人'),sender:mailaiText('发件人'),recipient:mailaiText('收件人 / 抄送'),subject:mailaiText('主题'),filename:mailaiText('附件名称或类型'),after:mailaiText('开始日期'),before:mailaiText('结束日期'),mailbox:mailaiText('邮件范围'),state:mailaiText('处理状态'),category:mailaiText('AI 分类'),has_attachment:mailaiText('有附件'),unread:mailaiText('仅未读'),text:mailaiText('关键词')};
  const scopes = {all:mailaiText('全部正常邮件（含发件、草稿）'),inbox:mailaiText('收件箱'),sent:mailaiText('已发送'),drafts:mailaiText('草稿'),trash:mailaiText('已删除'),spam:mailaiText('垃圾邮件'),quarantine:mailaiText('隔离区')};
  const conditions = !references && parsed?.structured ? parsed.tokens.map(token => {
    const value = token.field === 'mailbox' ? scopes[token.value] || token.value : token.value;
    const label = token.value === true ? tokenNames[token.field] : `${tokenNames[token.field]}: ${value}`;
    return `<button type="button" data-remove-search-token="${token.field}" title="${esc(label)}" aria-label="${esc((mailaiT('filter.remove') || '移除筛选：{value}').replace('{value}', label))}"><span class="filter-chip-label">${esc(label)}</span><span class="filter-chip-close" aria-hidden="true">${desktopIcon('close')}</span></button>`;
  }).join('') : '';
  const focusedChip = chipHost.contains(document.activeElement) ? document.activeElement.closest('button') : null;
  const focusedIndex = focusedChip ? [...chipHost.children].indexOf(focusedChip) : -1;
  const markup = Object.entries(labels).filter(([,value]) => value).map(([key,value]) => `<button type="button" data-remove-filter="${key}" title="${esc(value)}" aria-label="${esc((mailaiT('filter.remove') || '移除筛选：{value}').replace('{value}', value))}"><span class="filter-chip-label">${esc(value)}</span><span class="filter-chip-close" aria-hidden="true">${desktopIcon('close')}</span></button>`).join('') + conditions;
  if(chipHost._renderedChips !== markup){
    const settle = chipHost._renderedChips !== undefined && !chipHost.closest('.hidden') && window.mailaiMotion?.chipChange(chipHost);
    chipHost.innerHTML=markup;
    chipHost._renderedChips=markup;
    if (settle) settle();
  }
  const count = chipHost.childElementCount;
  if (focusedIndex >= 0) (chipHost.children[Math.min(focusedIndex, count - 1)] || document.getElementById('btn-filter-panel'))?.focus({preventScroll:true});
  const triggerCount = document.querySelector('#btn-filter-panel .filter-trigger-count');
  if (triggerCount) { triggerCount.textContent = count; triggerCount.hidden = count === 0; }
  const triggerLabel = () => count ? (mailaiT('filter.selected') || '筛选，已选 {count} 项').replace('{count}', count) : mailaiT('filter.toggle');
  mailaiBindUI(document.getElementById('btn-filter-panel'), '@aria-label', triggerLabel);
  mailaiBindUI(document.getElementById('btn-filter-panel'), 'title', triggerLabel);
  document.getElementById('filter-chips-clear')?.classList.toggle('hidden', count < 2);
}

let semanticPollTimer = null;
let semanticViewRevision = 0;

function renderSemanticProgress(stats) {
  const wrap = document.getElementById('semantic-progress');
  const status = document.getElementById('semantic-status');
  if (!wrap || !status) return false;
  const p = stats?.progress || {};
  const reindex = document.getElementById('semantic-reindex');
  if (reindex) reindex.disabled = !!p.running;
  if (!p.running) { wrap.classList.add('hidden'); return false; }
  wrap.classList.remove('hidden');
  const fill = wrap.querySelector('i');
  if (p.phase === 'index' && p.total) {
    wrap.classList.add('determinate');
    fill.style.width = `${Math.round(100 * p.done / p.total)}%`;
    mailaiBindUI(status, "textContent", () => ((mailaiT('semantic.progress') || '正在更新索引 {done}/{total}…').replace('{done}', p.done).replace('{total}', p.total)));
  } else if (p.phase === 'queued') {
    mailaiBindUI(status, "textContent", () => (mailaiT('semantic.queued') || '等待后台更新，邮件可正常使用'));
    wrap.classList.remove('determinate');
    fill.style.width = '';
  } else {
    // 首个批次返回前都在下载/加载模型，无法预估进度，用滚动条示意
    wrap.classList.remove('determinate');
    fill.style.width = '';
    mailaiBindUI(status, "textContent", () => (mailaiT('semantic.downloading') || '正在准备本地模型，首次使用需下载…'));
  }
  return true;
}

function pollSemanticProgress() {
  clearInterval(semanticPollTimer);
  const accountId = activeMailAccount()?.id;
  const revision = semanticViewRevision;
  let pending = false;
  semanticPollTimer = setInterval(async () => {
    if (!accountId || accountId !== activeMailAccount()?.id || revision !== semanticViewRevision) return;
    if (pending) return;
    pending = true;
    try {
      const stats = await api('/api/assistant/semantic', {accountId});
      if (accountId !== activeMailAccount()?.id || revision !== semanticViewRevision) return;
      if (!renderSemanticProgress(stats)) {
        clearInterval(semanticPollTimer);
        loadSemanticStatus();
      }
    } catch (_) { /* 状态轮询失败不影响重建本身 */ }
    finally { pending = false; }
  }, 800);
}

function stopSemanticProgress() {
  ++semanticViewRevision;
  clearInterval(semanticPollTimer);
  semanticPollTimer = null;
  document.getElementById('semantic-progress')?.classList.add('hidden');
}

async function loadSemanticStatus() {
  const revision = ++semanticViewRevision;
  const status = document.getElementById('semantic-status');
  const reindex = document.getElementById('semantic-reindex');
  const toggle = document.getElementById('semantic-enabled');
  if (!status || !reindex || !toggle) return;
  const accountId = activeMailAccount()?.id;
  if (!accountId) {
    mailaiBindUI(status, "textContent", () => (mailaiT('semantic.needAccount') || '添加邮箱后即可启用'));
    toggle.checked = false;
    reindex.classList.add('hidden');
    return;
  }
  try {
    const [prefs, stats] = await Promise.all([
      api('/api/preferences', {accountId}),
      api('/api/assistant/semantic', {accountId}),
    ]);
    if (revision !== semanticViewRevision || accountId !== activeMailAccount()?.id) return;
    if (!stats.deps_available) {
      // 依赖缺失时禁止打开开关，避免"开了但静默空转"
      toggle.checked = false;
      toggle.disabled = true;
      mailaiBindUI(toggle.closest('label'), "@title", () => (mailaiT('semantic.noDeps') || '未安装可选依赖（requirements-semantic.txt）'));
      mailaiBindUI(status, "textContent", () => (mailaiT('semantic.noDeps') || '未安装可选依赖（requirements-semantic.txt）'));
      reindex.classList.add('hidden');
      return;
    }
    toggle.disabled = false;
    toggle.closest('label')?.removeAttribute('title');
    toggle.checked = !!prefs.semantic_enabled;
    const formatSemanticStatus = () => {
      if (!stats.indexed) return mailaiT('semantic.notIndexed') || '尚未建立索引';
      if (!prefs.semantic_enabled) return mailaiT('ui.f95ea7f4c063') || '未启用';
      let text = (mailaiT('semantic.indexed') || '可按大意查找 {n} 封邮件').replace('{n}', stats.indexed);
      const files = Number(stats.attachment_files || 0);
      const threads = Number(stats.thread_chunks || 0);
      if (files && threads) {
        text += (mailaiT('semantic.withAttachmentsAndThreads') || '（含 {a} 份附件、{t} 段会话）').replace('{a}', files).replace('{t}', threads);
      } else if (files) {
        text += (mailaiT('semantic.withAttachments') || '（含 {a} 份附件）').replace('{a}', files);
      } else if (threads) {
        text += (mailaiT('semantic.withThreads') || '（含 {t} 段会话）').replace('{t}', threads);
      }
      if (stats.last_indexed_at) text += ` · ${String(stats.last_indexed_at).slice(0, 16).replace('T', ' ')}`;
      return text;
    };
    mailaiBindUI(status, "textContent", formatSemanticStatus);
    if (stats.progress?.error) mailaiBindUI(status, "textContent", () => (mailaiT('semantic.indexFailed') || '索引更新未完成，可重试；关键词搜索仍可使用'));
    reindex.classList.toggle('hidden', !stats.enabled);
    // 重建进行中（例如刚触发后切换了页签再回来）时恢复进度条与轮询
    if (renderSemanticProgress(stats)) pollSemanticProgress();
  } catch (_) {
    if (revision !== semanticViewRevision || accountId !== activeMailAccount()?.id) return;
    mailaiBindUI(status, "textContent", () => (mailaiT('semantic.error') || '暂时无法读取状态'));
  }
}

async function loadWorkspacePreferences() {
  loadSemanticStatus();
  if (preferencesSaving) return;
  const accountId = activeMailAccount()?.id;
  const revision = ++preferencesLoadRevision;
  const options = document.getElementById('notification-options');
  const status = document.getElementById('notification-save-status');
  options.disabled = true;
  mailaiBindUI(document.getElementById('notification-account'), "textContent", () => (activeMailAccount()?.user || mailaiText('尚未连接邮箱')));
  document.getElementById('notification-account').title = activeMailAccount()?.user || '';
  document.getElementById('notification-retry-load').classList.add('hidden');
  if (!accountId) { mailaiBindUI(status, "textContent", () => (mailaiText('添加邮箱后即可设置提醒'))); syncPreferenceChoices(); return; }
  mailaiBindUI(status, "textContent", () => (mailaiText('正在读取设置…')));
  try {
    const prefs = await api('/api/preferences', {accountId});
    if (revision !== preferencesLoadRevision || accountId !== activeMailAccount()?.id) return;
    preferencesAccount = accountId;
    document.getElementById('notification-preference').value = prefs.notifications;
    options.disabled = false;
    mailaiBindUI(status, "textContent", () => (mailaiText('已保存')));
    syncPreferenceChoices();
  } catch (_) {
    if (revision !== preferencesLoadRevision || accountId !== activeMailAccount()?.id) return;
    mailaiBindUI(status, "textContent", () => (mailaiText('暂时无法读取设置，请重试')));
    document.getElementById('notification-retry-load').classList.remove('hidden');
  }
}

function syncPreferenceChoices() {
  for (const [name,id] of [['theme-mode-choice','theme-mode'],['workspace-density-choice','workspace-density'],['mail-list-view-choice','mail-list-view'],['font-size-choice','font-size'],['notification-mode','notification-preference'],['interface-language-choice','interface-language']]) {
    document.querySelectorAll(`input[name="${name}"]`).forEach(input => { input.checked = input.value === document.getElementById(id).value; });
  }
}

function openAssistantForEmail(row, {automatic=false}={}) {
  const ids = [Number(row.id)];
  const scopeKey = JSON.stringify([activeMailAccount()?.id, 'selected', ids, false]);
  // An explicit mail entry starts a new context; reopening the same one keeps
  // its conversation. Invalidate any pending history restore before opening.
  const changed=assistantScopeKey!==scopeKey;
  if (changed) {
    window.mailaiDrafts?.park();
    resetAssistantConversation({focus:false});
  }
  assistantHistoryLoaded = true;
  assistantPinnedScope = ids;
  assistantScopeKey = scopeKey;
  document.getElementById('assistant-scope').value = 'selected';
  updateAssistantScopeControl();
  window.assistantMail?.bind(row,true,changed);
  if(!automatic){
    window.showSecretaryChat?.();
    openAssistant();
  }
}

function addReadingActions() {
  const host = document.querySelector('.reading-header .reading-actions');
  if (!host) return;
  if (host.querySelector('.reading-work-actions')) return;
  const div = document.createElement('div'); div.className = 'reading-work-actions';
  div.innerHTML = `<button type="button" data-reading-action="favorite" aria-pressed="${Boolean(selectedEmailDetail?.is_favorite)}">${desktopIcon('bookmark')}<span data-action-label data-i18n="${selectedEmailDetail?.is_favorite ? 'read.favorited' : 'read.favorite'}">${selectedEmailDetail?.is_favorite ? (mailaiT('read.favorited') || '已收藏') : (mailaiT('read.favorite') || '收藏')}</span></button>
    <button type="button" data-edit-mail-tags aria-haspopup="dialog" aria-label="${mailaiText('设置标签')}" data-i18n-aria="ui.b819b0dd5668">${desktopIcon('tag')}<span data-i18n="ui.1d0fd5f9336d">${mailaiText('标签')}</span></button>
    <button type="button" data-reading-action="todo"><svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12.5 8h8M12.5 17h8"/>
      <path class="reading-todo-check" d="M3.5 7.5 5.5 9.5 9 6" pathLength="1"/>
      <path class="reading-todo-check" d="M3.5 16.5 5.5 18.5 9 15" pathLength="1"/>
    </svg><span data-i18n="read.todo">${mailaiT('read.todo') || '加入待办'}</span></button>
    <button type="button" data-reading-action="remind"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path class="hover-icon-part" d="M12 7v5l3 2"/></svg><span data-i18n="read.remind">${mailaiT('read.remind') || '稍后提醒'}</span></button>`;
  host.querySelector('.reading-mail-controls')?.appendChild(div);
  host.querySelector('.reading-ai-group')?.insertAdjacentHTML('beforeend', `<button type="button" data-reading-action="summary">${desktopIcon('summary')}<span data-i18n="read.summary">${mailaiT('read.summary') || '总结邮件'}</span></button>
    <button type="button" data-reading-action="image">${desktopIcon('image')}<span data-i18n="read.image">${mailaiT('read.image') || '识别邮件图片'}</span></button>
    <button type="button" data-reading-action="ask">${desktopIcon('chat')}<span data-i18n="read.ask">${mailaiT('read.ask') || '问小邮'}</span></button>`);
  const morePanel = host.querySelector('.reading-more-panel');
  if (morePanel) {
    const organize = document.createElement('div');
    organize.className = 'reading-organize-actions';
    for (const selector of ['[data-reading-action="remind"]', '.btn-correspondence']) {
      const button = host.querySelector(selector);
      if (button) organize.append(button);
    }
    const secondary = document.createElement('div');
    secondary.className = 'reading-secondary-actions';
    const image = host.querySelector('[data-reading-action="image"]');
    if (image) secondary.append(image);
    secondary.insertAdjacentHTML('beforeend', renderMailOutputButtons());
    morePanel.prepend(organize, secondary);
    morePanel.querySelector('[data-reading-action="delete-current"]')?.remove();
    if (selectedEmailDetail?.status !== 'trash') {
      morePanel.insertAdjacentHTML('beforeend', `<button type="button" data-reading-action="delete-current" data-action-hint="${esc(mailaiText('将这封邮件移入已删除'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l1 15h10l1-15M10 10v7M14 10v7"/><path class="hover-icon-part" d="M4 6h16M9 6V3h6v3"/></svg><span><span data-i18n="ui.2f9d72d5133f">删除邮件</span></span></button>`);
    }
    const more = morePanel.closest('details');
    more.ontoggle = () => { if (more.open) requestAnimationFrame(() => positionReadingMorePanel(more)); };
  }
  applyI18n(host);
  host.querySelectorAll('button').forEach(button => {
    const label = button.getAttribute('aria-label') || button.textContent.trim();
    if (label) {
      const source = mailaiCopySource(label);
      mailaiBindUI(button, '@aria-label', () => mailaiText(source));
      const hint = mailaiCopySource(button.dataset.actionHint || label);
      mailaiBindUI(button, 'title', () => mailaiText(hint));
    }
  });
  host.onclick = async event => {
    const more = event.target.closest('.reading-more-actions');
    if (more && event.target.closest('button:not(:disabled)')) {
      more.open = false;
      if (event.target.closest('[data-summary-toggle]')) more.querySelector('summary').focus({preventScroll:true});
    }
    const actionButton = event.target.closest('button[data-reading-action]');
    const action = actionButton?.dataset.readingAction;
    if (!action || !selectedEmailDetail) return;
    const row = selectedEmailDetail;
    const accountId = selectedEmailAccountId || activeMailAccount()?.id;
    try {
      if (action === 'delete-current') {
        if (actionButton.disabled || bulkOperationActive) return;
        actionButton.disabled = true;
        try {
          const nextTarget = window.mailaiFindAdjacentEmail?.(row.id, accountId);
          const listItem = mailListItem(row.id, unifiedMailbox ? accountId : '');
          const undoCollector = [];
          const req = api('/api/emails/bulk', {accountId, undoCollector, method:'POST',
            headers:{'Content-Type':'application/json'}, body:JSON.stringify({ids:[Number(row.id)], action:'trash'})});
          window.mailaiMotion?.removing(listItem);
          const result = await req;
          if (result.failed?.length) throw new Error(result.failed[0].error || mailaiText('删除失败，请重试'));
          window.mailaiDetailCache?.invalidate(accountId, row.id);
          if (activeMailAccount()?.id === accountId) {
            selectedMailIds.delete(Number(row.id));
            if (!selectedMailIds.size) mailSelectionExplicit = false;
          }
          if (undoCollector.length) offerUndo(undoCollector.map(({token, at}) => ({token, at})), accountId, undoCollector[0].details);
          if (selectedEmailDetail === row) {
            if (nextTarget && nextTarget.id !== Number(row.id)) {
              if (unifiedMailbox) void selectUnifiedEmail(nextTarget.id, nextTarget.accountId);
              else void selectEmail(nextTarget.id);
            } else {
              resetReadingPane();
            }
          }
          await loadData({silent:true, requireFresh:true});
          if (!undoCollector.length) toast(mailaiText('当前邮件已移入已删除'), 'success');
        } finally { actionButton.disabled = false; }
      } else if (action === 'favorite') {
        const button = actionButton; button.disabled = true;
        const prevFav = Boolean(row.is_favorite);
        const nextFav = !prevFav;
        const applyFav = val => {
          row.is_favorite = val;
          window.mailaiDetailCache?.patch(row.id, accountId, {is_favorite: val});
          for (const item of [...allEmails,...(searchResults || [])]) if (item.id === row.id && (!item._account_id || item._account_id === accountId)) item.is_favorite = val;
          mailaiBindUI(button.querySelector('[data-action-label]'), "textContent", () => (val ? mailaiText('已收藏') : mailaiText('收藏')));
          button.setAttribute('aria-pressed', String(val));
          applyFilters({silent:true});
          window.mailaiMotion?.check(button.querySelector('svg'));
          if (val) window.mailaiMotion?.check(mailListItem(row.id, unifiedMailbox ? accountId : '')?.querySelector('.mail-state-bookmark'));
        };
        applyFav(nextFav);
        try {
          const result = await api(`/api/emails/${row.id}/favorite?value=${nextFav}`, {accountId,method:'POST'});
          if (Boolean(result.is_favorite) !== nextFav) applyFav(Boolean(result.is_favorite));
          toast(result.is_favorite ? mailaiText('已加入我的收藏') : mailaiText('已取消收藏'), 'success');
        } catch (error) {
          applyFav(prevFav);
          throw error;
        } finally { button.disabled = false; }
      } else if (action === 'summary') { openAssistantForEmail(row); askAssistant(mailaiText('总结这封邮件的重点和需要我处理的事项'), [row.id]); }
      else if (action === 'image') { openAssistantForEmail(row); askAssistant(mailaiText('请读取这封邮件内嵌图片中可辨识的文字、表格和关键信息；看不清的内容请明确说明。'), [row.id]); }
      else if (action === 'ask') {
        if (!window.mailaiInbox?.inline(row, accountId, actionButton)) openAssistantForEmail(row);
      }
      else if (action === 'todo') { await window.openTaskPlanner({emailId:row.id,title:row.subject}); }
      else if (action === 'remind') {
        await window.openTaskPlanner({emailId:row.id,title:row.subject,remind:true});
      }
    } catch (error) { toast(mailaiSystemMessage(error.message), 'error'); }
  };
}

function assistantFilteredMailIds(){
  const owner=activeMailAccount()?.id;
  return [...document.querySelectorAll('#email-list .email-item')]
    .filter(node=>!node.dataset.accountId||node.dataset.accountId===owner)
    .map(node=>assistantReadingEmailId(node.dataset.id)).filter(Boolean);
}

function updateAssistantScopeControl() {
  const mode = document.getElementById('assistant-scope').value;
  const selectedEmailId = assistantReadingEmailId();
  const ids = assistantPinnedScope || (mode === 'selected' && selectedEmailId ? [selectedEmailId] : null);
  const scopeLabel = () => {
    let label = mode === 'filtered' ? mailaiText('当前列表 · 本邮箱') : mode === 'selected' ? mailaiText('正在阅读的邮件') : mailaiText('当前邮箱');
    const account=activeMailAccount();
    if(account?.id && account.user && mode!=='selected'){
      const name=account.user.split('@')[0];
      const duplicate=_systemConfig.accounts.some(a=>a.id!==account.id&&a.user?.split('@')[0]===name);
      const key=mode==='filtered'?'questionDraft.filtered':'questionDraft.account';
      label=(mailaiT(key)||MAILAI_UI_COPY[key][0]).replace('{name}',()=>duplicate?account.user:name);
    }
    if (ids?.length === 1) {
      const row = selectedEmailDetail?.id === ids[0] && (typeof selectedEmailAccountId==='undefined'||!selectedEmailAccountId||selectedEmailAccountId===account?.id) ? selectedEmailDetail : allEmails.find(item => {
        const owner = item._account_id || item.account_id;
        return item.id === ids[0] && (!owner || owner === activeMailAccount()?.id);
      });
      label = row?.subject || window.assistantMail?.subject(ids[0]) || mailaiText('这封邮件');
    } else if (ids?.length) label = mailaiTemplate`${ids.length} 封指定邮件`;
    return label;
  };
  const node = document.getElementById('assistant-scope-label');
  node.removeAttribute('data-i18n');
  mailaiBindUI(node, 'textContent', scopeLabel);
  mailaiBindUI(node, "title", () => (`${activeMailAccount()?.user || mailaiText('当前邮箱')} · ${scopeLabel()}`));
  const note = document.getElementById('assistant-scope-note');
  const following=ids?.length===1 && window.assistantMail?.id()===ids[0] && !window.assistantMail.locked();
  if (note) mailaiBindUI(note, "textContent", () => (mailaiTemplate`${activeMailAccount()?.user || mailaiText('当前邮箱')} · ${following ? mailaiT('mailContext.following') : ids?.length ? mailaiTemplate`已固定 ${ids.length} 封邮件` : mode === 'filtered' ? mailaiText('列表中属于本邮箱的邮件') : mailaiText('全部已同步邮件')} · 可缩小参考范围再提问`));
  mailaiBindUI(document.querySelector('#assistant-scope-picker summary'), "@aria-label", () => (mailaiTemplate`参考范围：${scopeLabel()}，点击更改`));
  document.getElementById('assistant-scope-clear').classList.toggle('hidden', mode === 'account');
  document.querySelectorAll('[data-assistant-scope]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.assistantScope === mode));
    button.disabled = button.dataset.assistantScope === 'selected' && !selectedEmailId && !assistantPinnedScope;
  });
  window.mailaiWorkGuide?.refresh();
}

// Sent and draft list keys belong to their own tables. Only server copies
// have an email id suitable for a pinned assistant scope or attachment API.
function assistantReadingEmailId(id = selectedEmailId) {
  if (!arguments.length && window.mailaiSourceVisit?.active()) return window.mailaiSourceVisit.context();
  if (!id) return null;
  if (!specialMailbox) return Number(id) > 0 ? Number(id) : null;
  if (Number(id) < 0) return -Number(id);
  if (specialMailbox !== 'sent') return null;
  const detail = document.querySelector('#reading-content > .special-mail-detail');
  if (detail?.dataset?.receiptId === String(id)) return Number(detail.dataset.assistantEmailId) || null;
  const rows = currentFilter.search && searchResults ? searchResults : sentMessages;
  return rows.find(row => String(row.id) === String(id))?.assistant_email_id || null;
}

// The user's chat layout lasts for this opening only. A source visit or a
// floating window temporarily borrows the normal mail surface.
let assistantView = 'parallel';
let assistantReadingScroll = null;
let assistantListScroll = null;
function setAssistantView(view) {
  if (view !== 'parallel' && window.mailaiSourceVisit?.active()) window.mailaiSourceVisit.finish(true);
  assistantView = view;
  window.mailaiLayoutPicker?.sync(view);
  window.mailaiAssistantDivider?.setExpanded(false);
  if (document.body.classList.contains('assistant-floating')) {
    document.body.classList.remove('assistant-floating');
    localStorage.setItem('mailai-assistant-floating', 'false');
  }
  updateAssistantPlacement();
}

function updateAssistantPlacement() {
  const visible = document.body.classList.contains('assistant-visible');
  const floating = document.body.classList.contains('assistant-floating');
  const pane = document.querySelector('.reading-pane');
  const layout = document.querySelector('.layout');
  const panel = document.getElementById('assistant-panel');
  // Keep the current surface geometry until the outgoing panel is hidden.
  if (layout.classList?.contains('pane-resize-preview') || panel.classList?.contains('closing')) return;
  const reading = !document.getElementById('reading-content').classList.contains('hidden');
  const workspaceVisible = layout.getClientRects().length > 0;
  // Use the rendered zoom, not just the saved font preference. During native
  // preference restoration those values can differ and push the fixed panel offscreen.
  const bodyStyle = getComputedStyle(document.body);
  const scale = Number.parseFloat(bodyStyle.zoom) ||
    (layout.offsetWidth ? layout.getBoundingClientRect().width / layout.offsetWidth : 0) ||
    Number.parseFloat(bodyStyle.getPropertyValue('--fz')) || 1;
  const viewport = window.visualViewport;
  const viewportLeft = viewport?.offsetLeft || 0, viewportTop = viewport?.offsetTop || 0;
  const viewportRight = viewportLeft + Math.min(innerWidth, viewport?.width || innerWidth);
  const viewportBottom = viewportTop + Math.min(innerHeight, viewport?.height || innerHeight);
  panel.style.setProperty('--assistant-viewport-width', `${viewportRight / scale}px`);
  panel.style.setProperty('--assistant-viewport-height', `${viewportBottom / scale}px`);
  const width = (viewportRight - viewportLeft) / scale;
  window.mailaiSourceVisit?.position(width);
  const automatic = visible && !floating && workspaceVisible;
  const visiting = document.body.classList.contains('source-reading');
  if (!visible && assistantView !== 'parallel') {
    assistantView = 'parallel';
    window.mailaiLayoutPicker?.sync(assistantView);
  }
  const chat = automatic && !visiting && assistantView !== 'parallel';
  const chatHome = chat && innerWidth > 1024 && width >= 760;
  const focus = chatHome && assistantView === 'focus';
  const wasChat = document.body.classList.contains('assistant-chat');
  const wasFocus = document.body.classList.contains('assistant-focus');
  const changingView = wasChat !== chat || wasFocus !== focus;
  const messages = changingView && window.mailaiAssistantScroll?.isFollowing() === false
    ? document.getElementById('assistant-messages') : null;
  const heldTop = messages?.scrollTop;
  const readingNode = document.getElementById('reading-content').firstElementChild;
  let readingTop = pane.scrollTop;
  if (chat && !wasChat) assistantReadingScroll = {node:readingNode, top:readingTop};
  if (!chat && wasChat) {
    if (assistantReadingScroll?.node === readingNode && readingNode) readingTop = assistantReadingScroll.top;
    assistantReadingScroll = null;
  }
  // Reserve the rail, list, two handles, reader and minimum dock before docking.
  const railMinimum = reading && !visiting ? 1080 : 1200;
  const autoRail = automatic && !chat && innerWidth > 1024 && width < 1600 && (visiting || (reading && width >= 1024));
  window.mailaiMailboxRail?.setAssistantCompact(chatHome || autoRail, autoRail && width >= railMinimum ? width : 0,
    !automatic || chatHome ? width : undefined, chatHome);
  const rail = innerWidth > 1024 && layout.classList?.contains('sidebar-compact');
  const railOverlay = automatic && !chat && rail && width < railMinimum && !visiting;
  // At the compact CSS breakpoint the empty reader has no box to dock into,
  // even when a smaller font makes the zoom-adjusted width exceed 1024.
  const home = chatHome || (automatic && !chat && !rail && !reading && innerWidth > 1024 && width > 1024);
  const docked = automatic && !chat && (rail ? width >= railMinimum : reading && width >= 1600);
  const split = automatic && !chat && (!rail || (visiting && width < railMinimum)) && reading && width >= 1024 && width < 1600;
  const compact = chat ? !chatHome : automatic && !rail && reading && width < 1024;
  const wasSplit = document.body.classList.contains('assistant-split');
  const list = document.getElementById('email-list');
  if ((split || focus) && !wasSplit && !wasFocus && list) assistantListScroll = {top:list.scrollTop, account:activeMailAccount()?.id};
  const modeChanged = wasChat !== chat || wasSplit !== split || document.body.classList.contains('assistant-docked') !== docked ||
    document.body.classList.contains('assistant-compact') !== compact || document.body.classList.contains('assistant-rail-overlay') !== railOverlay;
  for (const [name, enabled] of [['assistant-chat',chat],['assistant-focus',focus],['assistant-home',home],['assistant-docked',docked],['assistant-split',split],
    ['assistant-split-narrow',split && innerWidth <= 1024],['assistant-compact',compact],['assistant-rail-overlay',railOverlay]]) {
    if (document.body.classList.contains(name) !== enabled) document.body.classList.toggle(name, enabled);
  }
  if (!split && !focus && (wasSplit || wasFocus) && list && assistantListScroll) {
    const saved = assistantListScroll; assistantListScroll = null;
    requestAnimationFrame(() => { if (!document.body.classList.contains('assistant-split') && !document.body.classList.contains('assistant-focus') && saved.account === activeMailAccount()?.id) list.scrollTop = saved.top; });
  }
  if (docked || split || railOverlay) panel.style.setProperty('--assistant-dock-top', `${layout.getBoundingClientRect().top / scale}px`);
  if (home) {
    const rect = pane.getBoundingClientRect();
    const left = Math.max(viewportLeft, Math.min(rect.left, viewportRight));
    const top = Math.max(viewportTop, Math.min(rect.top, viewportBottom));
    const width = Math.max(0, Math.min(rect.right ?? rect.left + rect.width, viewportRight) - left);
    const height = Math.max(0, Math.min(rect.bottom ?? rect.top + rect.height, viewportBottom) - top);
    for (const [key,value] of Object.entries({left,top,width,height})) {
      panel.style.setProperty('--assistant-home-' + key, `${value / scale}px`);
    }
  }
  const displayButton = document.getElementById('assistant-float');
  const displayLabel = floating ? mailaiText('恢复自动布局') : mailaiText('切换为浮动窗口');
  if (displayButton.title !== displayLabel) {
    displayButton.title = displayLabel;
    displayButton.setAttribute('aria-label', displayLabel);
  }
  window.mailaiAssistantDivider?.update();
  if (modeChanged) window.mailaiFitReadingActions?.();
  // Wait for the dock to apply its width before restoring scroll anchors.
  if ((modeChanged && readingNode) || messages) requestAnimationFrame(() => {
    if (modeChanged && readingNode && document.getElementById('reading-content').firstElementChild === readingNode)
      pane.scrollTop = readingTop;
    if (messages && !window.mailaiAssistantScroll.isFollowing()) window.mailaiAssistantScroll.restore(heldTop);
  });
}

async function returnToMailFromAssistant() {
  const returnToList = document.body.classList.contains('assistant-split');
  if (!await closeAssistant()) return;
  requestAnimationFrame(() => {
    const target = returnToList ? document.querySelector('#email-list .email-item.selected') : null;
    (target || document.querySelector('.reading-pane'))?.focus({preventScroll:true});
  });
}

function initializeAssistantPolish() {
  const scope = document.getElementById('assistant-scope');
  scope.onchange = () => {
    const selectedEmailId = assistantReadingEmailId();
    const skill=window.mailaiSkillPicker?.draft();
    assistantPinnedScope = scope.value === 'selected' && selectedEmailId ? [selectedEmailId] : null;
    assistantScopeKey = '';
    resetAssistantConversation();
    if(skill)window.mailaiSkillPicker.restoreDraft(skill);
    if (scope.value==='selected'&&selectedEmailDetail) window.assistantMail?.bind(selectedEmailDetail,true,true);
    window.mailaiDrafts?.scopeChosen();
    updateAssistantScopeControl();
  };
  document.querySelectorAll('[data-assistant-scope]').forEach(button => button.onclick = () => {
    scope.value = button.dataset.assistantScope; scope.onchange();
    document.getElementById('assistant-scope-picker').open = false;
    document.getElementById('assistant-input').focus();
  });
  document.getElementById('assistant-scope-clear').onclick = () => { scope.value = 'account'; scope.onchange(); };
  document.getElementById('assistant-scope-picker').addEventListener('toggle', updateAssistantScopeControl);
  // Explicit mailbox navigation should expose its results even from chat only.
  const revealList = () => {
    if (document.body.classList.contains('assistant-focus')) setAssistantView('mail');
  };
  document.getElementById('global-search').addEventListener('focus', revealList);
  document.getElementById('mailbox-rail').addEventListener('click', event => {
    if (event.target.closest('[data-rail-folder],[data-rail-account-id],[data-rail-all-inboxes],[data-rail-facet]')) revealList();
  }, true);
  document.getElementById('assistant-float').onclick = () => {
    const panel = document.getElementById('assistant-panel');
    const animate = panel && !panel.classList.contains('hidden') && document.documentElement.dataset.perfTier !== 'low' && !matchMedia('(prefers-reduced-motion: reduce)').matches && typeof panel.animate === 'function';
    const before = animate ? panel.getBoundingClientRect() : null;
    const floating = document.body.classList.toggle('assistant-floating');
    localStorage.setItem('mailai-assistant-floating', String(floating));
    updateAssistantPlacement();
    if (before && before.width > 0 && before.height > 0) {
      const after = panel.getBoundingClientRect();
      const scale = parseFloat(getComputedStyle(document.body).zoom) || 1;
      const dx = (before.left - after.left) / scale;
      const dy = (before.top - after.top) / scale;
      const sx = after.width ? before.width / after.width : 1;
      const sy = after.height ? before.height / after.height : 1;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2 || Math.abs(sx - 1) > 0.02 || Math.abs(sy - 1) > 0.02) {
        panel.animate([
          {transformOrigin:'top left', transform:`translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`, opacity:.85},
          {transformOrigin:'top left', transform:'translate3d(0, 0, 0) scale(1, 1)', opacity:1},
        ], {duration:210, easing:'cubic-bezier(.2,.8,.2,1)'});
      }
    }
  };
  document.getElementById('btn-digest-open-outcomes')?.addEventListener('click', () => {
    document.getElementById('digest-modal')?.classList.add('hidden');
    openAssistant();
    window.showSecretaryOutcomes?.();
  });
  document.addEventListener('click', event => {
    document.querySelectorAll('.account-menu[open], .assistant-menu[open], .assistant-scope-picker[open]').forEach(menu => {
      if (!menu.contains(event.target) || event.target.closest('.assistant-menu-items button')) menu.open = false;
    });
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    document.querySelectorAll('.account-menu[open], .assistant-menu[open], .assistant-scope-picker[open]').forEach(menu => { menu.open = false; menu.querySelector('summary').focus(); });
  });
  const layout = document.querySelector('.layout');
  const reader = document.getElementById('reading-content');
  const observer = new MutationObserver(records => {
    // The reader only changes docking while the assistant is open. Keep
    // body/layout changes (including panel close and rail changes) immediate.
    if (!document.body.classList.contains('assistant-visible') &&
        records.every(record => record.target === reader)) return;
    updateAssistantPlacement();
  });
  observer.observe(document.body, {attributes:true,attributeFilter:['class']});
  observer.observe(layout, {attributes:true,attributeFilter:['class']});
  observer.observe(reader, {attributes:true,attributeFilter:['class']});
  new MutationObserver(updateAssistantScopeControl).observe(reader, {childList:true});
  let placementFrame=0;
  const schedulePlacement=()=>{
    if (layout.classList.contains('pane-resize-preview')) return;
    if(!placementFrame)placementFrame=requestAnimationFrame(()=>{placementFrame=0;updateAssistantPlacement();});
  };
  new ResizeObserver(schedulePlacement).observe(document.querySelector('.reading-pane'));
  window.visualViewport?.addEventListener('resize', updateAssistantPlacement);
  window.visualViewport?.addEventListener('scroll', updateAssistantPlacement);
  window.addEventListener('resize', updateAssistantPlacement);
  updateAssistantPlacement(); updateAssistantScopeControl();
}

const SIDEBAR_ACCOUNT_ORDER_KEY = 'mailai.sidebar.accountOrder.v1';

function orderedSidebarAccounts(accounts) {
  let order;
  try { order = JSON.parse(localStorage.getItem(SIDEBAR_ACCOUNT_ORDER_KEY)); }
  catch (_) { return accounts; }
  if (!Array.isArray(order)) return accounts;
  if (accounts.length > 0) {
    const known = new Set(accounts.map(account => account.id));
    const pruned = order.filter(id => known.has(id));
    if (pruned.length !== order.length && pruned.length > 0) {
      order = pruned;
      try { localStorage.setItem(SIDEBAR_ACCOUNT_ORDER_KEY, JSON.stringify(order)); } catch (_) {}
    }
  }
  const rank = new Map(order.map((id, index) => [id, index]));
  return [...accounts].sort((left, right) => (rank.get(left.id) ?? order.length) - (rank.get(right.id) ?? order.length));
}

function initializeWorkspace() {
  document.getElementById('account-mailbox-nav').addEventListener('click', async event => {
    const move = event.target.closest('[data-account-move]');
    if (move) {
      const accountId = move.closest('[data-sidebar-account]').dataset.sidebarAccount;
      const order = orderedSidebarAccounts(_systemConfig?.accounts || []).map(account => account.id);
      const index = order.indexOf(accountId);
      const target = index + (move.dataset.accountMove === 'up' ? -1 : 1);
      if (index < 0 || target < 0 || target >= order.length) return;
      [order[index], order[target]] = [order[target], order[index]];
      try { localStorage.setItem(SIDEBAR_ACCOUNT_ORDER_KEY, JSON.stringify(order)); }
      catch (_) { return; }
      renderSidebarAccounts();
      event.currentTarget.querySelector(`[data-sidebar-account="${CSS.escape(accountId)}"] .account-menu summary`)?.focus();
      return;
    }
    const id = event.target.closest('[data-account-collapse]')?.dataset.accountCollapse;
    if (id) {
      const section = event.target.closest('.sidebar-account');
      const start = window.mailaiMotion?.reduce() ? 0 : section?.offsetHeight;
      const closing = localStorage.getItem('collapsed:' + id) !== '1';
      localStorage.setItem('collapsed:' + id, closing ? '1' : '0');
      renderSidebarAccounts();
      const toggle = [...document.querySelectorAll('[data-account-collapse]')].find(button => button.dataset.accountCollapse === id);
      const account = toggle?.closest('.sidebar-account');
      if (start && account) {
        const end = account.offsetHeight;
        const folders = account.querySelector('.sidebar-account-folders');
        if (closing && folders) folders.inert = true;
        const duration = closing ? 155 : 210;
        window.mailaiMotion?.play(account, 'account', [
          {height:start+'px', overflow:'clip'}, {height:end+'px', overflow:'clip'}
        ], duration);
        window.mailaiMotion?.play(folders, 'folders', [
          {opacity:closing ? 1 : 0, display:'flex'}, {opacity:closing ? 0 : 1, display:'flex'}
        ], duration);
        window.mailaiMotion?.play(toggle.querySelector('svg'), 'chevron', [
          {transform:closing ? 'rotate(90deg)' : 'rotate(0deg)'}, {transform:closing ? 'rotate(0deg)' : 'rotate(90deg)'}
        ], duration);
      }
      toggle?.focus({preventScroll:true});
    }
    const managedId = event.target.closest('[data-account-manage]')?.dataset.accountManage;
    if (managedId) { showSystemView('account'); selectedManagedAccountId = managedId; renderAccountSelection(); }
    const aliasId = event.target.closest('[data-account-alias]')?.dataset.accountAlias;
    if (aliasId) { const value = await mailaiAsk({get title() { return mailaiText('修改邮箱显示名称'); }, get message() { return mailaiText('只更改本机显示，不影响邮箱地址。留空可恢复邮箱地址。'); }, get label() { return mailaiText('显示名称'); }, value:localStorage.getItem('alias:' + aliasId) || '', maxLength:40, get confirmText() { return mailaiText('保存名称'); }}); if (value !== null) { localStorage.setItem('alias:' + aliasId, value.trim().slice(0,40)); renderSidebarAccounts(); } }
  });
  document.body.insertAdjacentHTML('beforeend', `<div id="workspace-notice" class="workspace-notice hidden" role="status" aria-live="polite"></div>
    <div id="task-center-backdrop" class="task-center-backdrop hidden"></div>
    <section id="task-center" class="task-center hidden" role="dialog" aria-modal="true" aria-labelledby="task-center-title"><header><div class="task-center-heading"><span aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 4h14v16H5zM8 8h8M8 12h8M8 16h5"/></svg></span><div><h2 id="task-center-title" data-i18n="task.title">任务与发件箱</h2><p data-i18n="task.subtitle">只展示进行中或需要你处理的事项</p></div></div><button type="button" id="close-task-center" aria-label="关闭任务与发件箱" data-i18n-aria="task.close" data-dialog-close><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9"/></svg></button></header><label class="task-account-picker"><span data-i18n="ui.c0b982db77ae">查看邮箱</span><select id="task-center-account" aria-label="任务与发件箱所属邮箱" data-i18n-aria="ui.4dbe539ef7cc"></select></label><div id="task-center-list"><div class="task-loading"><i></i><span data-i18n="task.loading">正在读取任务状态…</span></div></div></section>
    <dialog id="reminder-dialog"><form method="dialog"><header class="dialog-dismiss-heading"><h3 data-i18n="task.remindTitle">稍后提醒</h3><button value="cancel" formnovalidate aria-label="关闭" data-i18n-aria="dlg.close" data-dialog-close><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9"/></svg></button></header><label><span data-i18n="task.remindTime">提醒时间</span> <input type="datetime-local" autofocus id="reminder-time" required></label><p><button value="cancel" data-i18n="common.cancel">取消</button><button type="button" id="save-reminder" data-i18n="task.remindSave">保存提醒</button></p></form></dialog>`);
  const listHeader = document.querySelector('.list-header');
  listHeader.insertAdjacentHTML('afterend', `<div class="list-workspace-tools"><button id="btn-filter-panel" aria-expanded="false" aria-controls="workspace-filters" data-i18n="filter.toggle">筛选</button><div id="filter-chips"></div><button id="btn-task-center" aria-expanded="false" aria-controls="task-center" data-i18n="task.title">任务与发件箱</button></div>`);
  const filters = document.querySelector('.mail-filter-group');
  filters.id = 'workspace-filters'; filters.classList.add('hidden'); document.querySelector('.list-workspace-tools').after(filters);
  filters.setAttribute('aria-hidden', 'true'); filters.inert = true;
  const filterHeader = document.createElement('div');
  filterHeader.className = 'filter-panel-header';
  filterHeader.append(filters.querySelector('.filter-heading'), filters.querySelector('#btn-reset-filter'));
  const filterBody = document.createElement('div');
  filterBody.className = 'filter-panel-content';
  filterBody.append(filters.querySelector('.filter-form'));
  const filterSelection = document.createElement('div');
  filterSelection.className = 'filter-panel-selection';
  const filterFooter = document.createElement('div');
  filterFooter.className = 'filter-panel-footer';
  filterFooter.innerHTML = '<span class="filter-instant"><i aria-hidden="true"></i><span data-i18n="filter.instant">自动应用</span></span><span id="filter-result-count" role="status" aria-live="polite" aria-atomic="true"></span>';
  filters.append(filterHeader, filterSelection, filterBody, filterFooter);
  const filterButton = document.getElementById('btn-filter-panel');
  filterButton.removeAttribute('data-i18n');
  filterButton.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3.5 4.5h13l-5 6v4l-3 1v-5z"/></svg><span class="filter-trigger-count" hidden aria-hidden="true"></span>';
  const filterClose = document.createElement('button');
  filterClose.type = 'button'; filterClose.id = 'btn-collapse-filters';
  filterClose.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 12 5-5 5 5"/></svg>';
  filterClose.setAttribute('data-i18n-aria', 'filter.collapse');
  filterClose.setAttribute('aria-label', mailaiT('filter.collapse'));
  filterClose.setAttribute('data-i18n-title', 'filter.collapse');
  filterClose.setAttribute('title', mailaiT('filter.collapse'));
  filterHeader.append(filterClose);
  filterClose.onclick = () => { filterButton.click(); filterButton.focus({preventScroll:true}); };
  const filterTools = document.querySelector('.list-workspace-tools');
  const chipHost = document.getElementById('filter-chips');
  filterTools.insertAdjacentHTML('beforeend', '<button type="button" id="filter-chips-clear" class="hidden" data-i18n="filter.resetShort">清除</button>');
  document.getElementById('filter-chips-clear').onclick = () => document.getElementById('btn-reset-filter').click();
  const updateFilterResult = () => {
    const text = document.getElementById('list-count').textContent;
    document.getElementById('filter-result-count').textContent = text;
  };
  new MutationObserver(updateFilterResult).observe(document.getElementById('list-count'), {childList:true, characterData:true, subtree:true});
  updateFilterResult();
  filters.querySelectorAll('.filter-block,.filter-select-row,.filter-switch-row').forEach(row => {
    const hint = row.querySelector('small');
    if (!hint) return;
    hint.id ||= 'filter-hint-' + (row.querySelector('input,select,[role="group"]')?.id || 'scope');
    row.querySelector('input,select,[role="group"]')?.setAttribute('aria-describedby', hint.id);
    const hintKey = hint.dataset.i18n || hint.querySelector('[data-i18n]')?.dataset.i18n;
    if (hintKey) mailaiBindUI(row, 'title', () => mailaiT(hintKey));
  });
  filters.addEventListener('keydown', event => {
    if (event.key === 'Escape' && filterButton.getAttribute('aria-expanded') === 'true') {
      event.preventDefault(); event.stopPropagation(); filterButton.click();
    }
  });
  let filterOpen = false, filterAnimation = null, filterContentAnimation = null;
  filterButton.onclick = () => {
    const opening = !filterOpen;
    const previousHeight = filterAnimation ? filters.getBoundingClientRect().height : opening ? 0 : filters.getBoundingClientRect().height;
    const previousOpacity = filterAnimation ? Number(getComputedStyle(filters).opacity) : opening ? 0 : 1;
    const previousContentTransform = filterContentAnimation ? getComputedStyle(filterBody).transform : opening ? 'translateY(-10px)' : 'translateY(0)';
    const previousContentOpacity = filterContentAnimation ? Number(getComputedStyle(filterBody).opacity) : opening ? .65 : 1;
    filterAnimation?.cancel(); filterContentAnimation?.cancel();
    filterOpen = opening;
    filterButton.setAttribute('aria-expanded', String(opening));
    if (!opening && filters.contains(document.activeElement)) filterButton.focus({preventScroll:true});
    document.querySelector('.list-pane').classList.toggle('filters-open', opening);
    if (opening) filterSelection.append(chipHost);
    else filterTools.prepend(chipHost);
    if (opening) { filters.classList.remove('hidden'); filters.inert = false; filters.setAttribute('aria-hidden', 'false'); }
    else { filters.inert = true; filters.setAttribute('aria-hidden', 'true'); }
    filters.style.height = 'auto'; filters.style.opacity = '1';
    const targetHeight = opening ? filters.getBoundingClientRect().height : 0;
    filters.style.height = `${previousHeight}px`;
    filters.style.opacity = String(previousOpacity);
    const finish = () => {
      filters.style.height = ''; filters.style.opacity = '';
      if (!opening) { filters.classList.add('hidden'); filters.inert = true; filters.setAttribute('aria-hidden', 'true'); }
      filterAnimation = null;
    };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !filters.animate) { finish(); return; }
    const animation = filters.animate([
      {height:`${previousHeight}px`, opacity:previousOpacity},
      {height:`${targetHeight}px`, opacity:opening ? 1 : 0},
    ], {duration:opening ? 340 : 260, easing:'cubic-bezier(.22,.8,.24,1)', fill:'forwards'});
    filterAnimation = animation;
    filterContentAnimation = filterBody.animate([
      {transform:previousContentTransform, opacity:previousContentOpacity},
      {transform:opening ? 'translateY(0)' : 'translateY(-8px)', opacity:opening ? 1 : .55},
    ], {duration:opening ? 340 : 260, easing:'cubic-bezier(.22,.8,.24,1)', fill:'forwards'});
    animation.onfinish = () => {
      if (filterAnimation !== animation) return;
      finish(); animation.cancel(); filterContentAnimation?.cancel(); filterContentAnimation = null;
    };
  };
  updateWorkspaceToolScope();
  document.getElementById('task-center-account').onchange = event => {
    ++taskCenterViewRevision;
    taskCenterAccountId = event.target.value;
    window.mailaiTaskActivity?.scopeChanged();
    const host = document.getElementById('task-center-list');
    host.dataset.live = '0';
    host.innerHTML = "<div class=\"task-loading\"><i></i><span><span data-i18n=\"ui.801012d91506\">正在读取任务状态…</span></span></div>";
    refreshTaskCenter();
  };
  document.getElementById('btn-task-center').onclick = openTaskCenter;
  document.getElementById('close-task-center').onclick = closeTaskCenter;
  document.addEventListener('mailai:language-changed', () => {
    void refreshTaskCenter({lightweight:true});
    renderFolderSyncHint();
  });
  document.getElementById('task-center-backdrop').onclick = closeTaskCenter;
  document.getElementById('task-center').addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); closeTaskCenter(); } });
  document.getElementById('filter-chips').onclick = event => {
    const token = event.target.closest('button[data-remove-search-token]');
    if (token) { window.mailaiRemoveSearchToken?.(token.dataset.removeSearchToken); return; }
    const key = event.target.closest('button[data-remove-filter]')?.dataset.removeFilter; if (!key) return;
    if (key === 'workflow') window.mailaiClearWorkflowFilter?.();
    currentFilter[key] = key === 'mailTags' ? [] : key === 'days' ? 9999 : ['attachments','unread'].includes(key) ? false : '';
    setSegmentedFilter('filter-days', String(currentFilter.days)); setSegmentedFilter('filter-priority', currentFilter.priority);
    document.getElementById('filter-unread').checked = Boolean(currentFilter.unread);
    document.getElementById('filter-domain').value = currentFilter.domain; document.getElementById('filter-attachments').checked = currentFilter.attachments;
    document.getElementById('global-search').value = currentFilter.search;
    const projection = mailSearchState.revision === searchRevision ? mailSearchState.projection : null;
    searchResults = null; advanceMailSearchRevision();
    if (currentFilter.search) runGlobalSearch({projection});
    else applySidebarFilter(key === 'days');
    updateFilterChips();
  };
  const mailView = document.getElementById('mail-list-view');
  mailView.value = localStorage.getItem('mailai-mail-list-view') === 'table' ? 'table' : 'cards';
  document.body.dataset.mailListView = mailView.value;
  mailView.onchange = () => {
    localStorage.setItem('mailai-mail-list-view', mailView.value);
    document.body.dataset.mailListView = mailView.value;
    window.dispatchEvent(new Event('mailai:list-view-changed'));
    syncPreferenceChoices();
    applyFilters({silent:true});
  };
  const linkThreads = document.getElementById('inbox-link-threads');
  linkThreads.checked = localStorage.getItem('mailai-link-threads') === 'true';
  linkThreads.onchange = () => {
    try { localStorage.setItem('mailai-link-threads', String(linkThreads.checked)); }
    catch { linkThreads.checked = !linkThreads.checked; return; }
    applyFilters({silent:true});
  };
  const mailAvatars = document.getElementById('show-mail-list-avatars');
  mailAvatars.checked = localStorage.getItem('mailai-mail-list-avatars') !== 'false';
  document.body.dataset.mailListAvatars = String(mailAvatars.checked);
  mailAvatars.onchange = () => {
    try { localStorage.setItem('mailai-mail-list-avatars', String(mailAvatars.checked)); }
    catch (_) { mailAvatars.checked = document.body.dataset.mailListAvatars !== 'false'; return; }
    document.body.dataset.mailListAvatars = String(mailAvatars.checked);
  };
  const density = document.getElementById('workspace-density'); density.value = localStorage.getItem('mailai-density') || 'comfortable';
  document.body.dataset.density = density.value;
  density.onchange = () => { document.body.dataset.density = density.value; localStorage.setItem('mailai-density', density.value); syncPreferenceChoices(); };
  // 界面字号：用 CSS zoom 整体等比缩放（布局随文字一起放大，样式不走样），仅保存本机。
  // zoom 不缩放 vw/vh，浮层的视口单位统一写成 calc(Nvw / var(--fz,1))，这里同步 --fz 补偿
  const fontSize = document.getElementById('font-size');
  const applyFontScale = value => {
    const scale = parseFloat(value);
    const valid = Number.isFinite(scale) && scale > 0;
    document.body.style.zoom = valid ? String(scale) : '';
    document.documentElement.style.setProperty('--fz', valid ? String(scale) : '1');
  };
  fontSize.value = localStorage.getItem('mailai-font-scale') || '1';
  applyFontScale(fontSize.value);
  fontSize.onchange = () => { applyFontScale(fontSize.value); window.mailaiMotion?.change(fontSize.closest('[data-system-panel]'), 'font'); localStorage.setItem('mailai-font-scale', fontSize.value); syncPreferenceChoices(); };
  const themeMode = document.getElementById('theme-mode');
  themeMode.value = savedThemeMode();
  themeMode.onchange = () => {
    const mode = themeMode.value;
    try { localStorage.setItem(THEME_MODE_KEY, mode); } catch (_) {}
    applyTheme(mode);
    window.mailaiMotion?.change(document.querySelector('#system-view [data-system-panel]:not(.hidden)'), 'theme');
    toast(mode === 'system' ? mailaiText('已改为跟随系统主题') : mailaiTemplate`已切换为${mode === 'dark' ? mailaiText('暗色') : mailaiText('浅色')}主题`, 'success');
  };
  for (const [name,id] of [['theme-mode-choice','theme-mode'],['workspace-density-choice','workspace-density'],['mail-list-view-choice','mail-list-view'],['font-size-choice','font-size'],['notification-mode','notification-preference'],['interface-language-choice','interface-language']]) {
    document.querySelectorAll(`input[name="${name}"]`).forEach(input => input.onchange = () => {
      const control = document.getElementById(id); control.value = input.value;
      if (typeof control.onchange === 'function') control.onchange({target:control}); else control.dispatchEvent(new Event('change'));
    });
  }
  syncPreferenceChoices();
  document.getElementById('notification-retry-load').onclick = loadWorkspacePreferences;
  document.getElementById('semantic-enabled').onchange = async event => {
    const accountId = activeMailAccount()?.id;
    if (!accountId) { event.target.checked = false; return; }
    const enabledValue = event.target.checked;
    const status = document.getElementById('semantic-status');
    mailaiBindUI(status, "textContent", () => (mailaiT('semantic.saving') || '正在保存…'));
    try {
      const prefs = await api('/api/preferences', {accountId});
      await api('/api/preferences', {accountId, method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({...prefs, semantic_enabled:enabledValue})});
      toast(enabledValue ? (mailaiT('semantic.enabledToast') || '已开启。小邮可以按大意查找已建立索引的邮件。') : (mailaiT('semantic.disabledToast') || '已关闭语义检索'), 'success');
      loadSemanticStatus();
    } catch (error) {
      event.target.checked = !enabledValue;
      mailaiBindUI(status, "textContent", () => (mailaiT('semantic.saveFailed') || '保存失败，请重试'));
      toast(mailaiSystemMessage(error.message), 'error');
    }
  };
  document.getElementById('semantic-reindex').onclick = async event => {
    const button = event.currentTarget;
    const status = document.getElementById('semantic-status');
    setLoading(button, true, mailaiT('semantic.reindexingShort') || '重建中…');
    mailaiBindUI(status, "textContent", () => (mailaiT('semantic.reindexing') || '正在重建索引（首次需下载模型，请稍候）…'));
    const accountId = activeMailAccount()?.id;
    try {
      await api('/api/assistant/semantic/reindex', {accountId, method:'POST'});
      if (accountId === activeMailAccount()?.id) toast(mailaiT('semantic.queued') || '等待后台更新，邮件可正常使用', 'success');
    } catch (error) {
      if (accountId === activeMailAccount()?.id) toast(mailaiSystemMessage(error.message), 'error');
    } finally {
      setLoading(button, false);
      loadSemanticStatus();
    }
  };
  document.getElementById('notification-preference').onchange = async event => {
    const accountId = activeMailAccount()?.id; const notification = event.target.value;
    if (!accountId || preferencesSaving || preferencesAccount !== accountId) return loadWorkspacePreferences();
    preferencesSaving = true; ++preferencesLoadRevision;
    document.getElementById('notification-options').disabled = true;
    mailaiBindUI(document.getElementById('notification-save-status'), "textContent", () => (mailaiText('正在保存…')));
    try {
      const prefs = await api('/api/preferences', {accountId});
      await api('/api/preferences', {accountId, method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({...prefs, notifications:notification})});
      if (accountId === activeMailAccount()?.id) { mailaiBindUI(document.getElementById('notification-save-status'), "textContent", () => (mailaiText('已保存'))); loadAssistantAlerts(); }
    } catch (error) {
      if (accountId === activeMailAccount()?.id) {
        mailaiBindUI(document.getElementById('notification-save-status'), "textContent", () => (mailaiText('保存失败，请重新读取后再试')));
        document.getElementById('notification-retry-load').classList.remove('hidden');
        toast(mailaiSystemMessage(error.message), 'error');
        return;
      }
    } finally {
      preferencesSaving = false;
      if (accountId !== activeMailAccount()?.id) loadWorkspacePreferences();
      else if (document.getElementById('notification-retry-load').classList.contains('hidden')) document.getElementById('notification-options').disabled = false;
      syncPreferenceChoices();
    }
  };
  document.getElementById('assistant-stop').onclick = () => assistantController?.abort();
  document.getElementById('assistant-retry').onclick = () => {
    if (assistantController || !assistantLastQuestion) return;
    askAssistant(assistantLastQuestion, assistantLastScope, assistantLastImages, assistantLastAttachments, assistantLastAlertContext, {retry:true,libraryRefs:assistantLastRefs,quote:assistantLastQuote,searchMode:assistantSearchMode,searchRequest:assistantLastSearchRequest,skill:assistantLastSkill,taskRef:assistantLastTask});
  };
  document.body.classList.toggle('assistant-floating', localStorage.getItem('mailai-assistant-floating') === 'true');
  initializeAssistantPolish();
  document.getElementById('task-center-list').onclick = async event => {
    const node = event.target.closest('button');
    if (!node || node.disabled || !event.currentTarget.contains(node)) return;
    if (!node.matches('[data-task-open-sent],[data-edit-queue],[data-time-queue],[data-cancel-queue],[data-purge-ack],[data-task-refresh],[data-sync-retry],[data-task-sync-pause],[data-task-sync-login],[data-outbox-draft],[data-reminder-open],[data-reminder-dismiss],[data-outbox-ack],[data-outbox-refused],[data-outbox-sent]')) return;
    const accountId = event.currentTarget.dataset.accountId;
    const viewRevision = taskCenterViewRevision;
    const currentView = () => viewRevision === taskCenterViewRevision && accountId === taskCenterScope() && !document.getElementById('task-center').classList.contains('hidden');
    const pendingKey = taskCenterActionKey(node, accountId);
    if (taskCenterPendingActions.has(pendingKey)) return;
    taskCenterPendingActions.add(pendingKey);
    updateTaskCenterPending(event.currentTarget, accountId);
    try {
      if (node.hasAttribute('data-task-open-sent') || node.dataset.outboxSent) {
        await openAccountMailbox(accountId, 'sent');
        if (!currentView()) return;
        closeTaskCenter();
        if (node.dataset.outboxSent) await selectSpecialMessage(Number(node.dataset.outboxSent));
        return;
      }
      if (node.dataset.editQueue) {
        const result = await api(`/api/mail/outbox/${encodeURIComponent(node.dataset.editQueue)}/edit`, {accountId, method:'POST'});
        const draft = await api(`/api/drafts/${result.draft_id}`, {accountId});
        if (!currentView()) { toast(mailaiText('发送任务已暂停，内容保留在原邮箱草稿箱'), 'success'); return; }
        closeTaskCenter();
        await openCompose({...draft, account_id:accountId});
        toast(mailaiText('发送任务已暂停，请编辑后重新确认发送安排'), 'success');
        return;
      }
      if (node.dataset.timeQueue) { await window.mailaiProductivity?.scheduleTime(node.dataset.timeQueue, accountId); return; }
      if (node.dataset.cancelQueue) await api(`/api/mail/outbox/${encodeURIComponent(node.dataset.cancelQueue)}/cancel`, {accountId, method:'POST'});
      if (node.dataset.purgeAck) await api('/api/trash/purge/acknowledge', {accountId, method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ids:JSON.parse(node.dataset.purgeAck)})});
      if (node.dataset.outboxAck) await api(`/api/mail/outbox/${encodeURIComponent(node.dataset.outboxAck)}/acknowledge`, {accountId, method:'POST'});
      if (node.dataset.outboxRefused) {
        const draft = await api(`/api/mail/outbox/${encodeURIComponent(node.dataset.outboxRefused)}/retry-draft`, {accountId});
        if (!currentView()) return;
        closeTaskCenter();
        await openCompose({...draft, account_id:accountId});
        return;
      }
      if (node.hasAttribute('data-task-refresh')) return await refreshTaskCenter();
      if (node.hasAttribute('data-task-sync-login')) {
        const account = _systemConfig?.accounts?.find(item => item.id === accountId);
        if (!account || !currentView()) return;
        closeTaskCenter();
        showSystemView('account');
        openMailAddPanel(account);
        return;
      }
      if (node.hasAttribute('data-task-sync-pause')) {
        await api('/api/cancel_fetch?' + node.dataset.taskSyncPause, {accountId, method:'POST'});
        if (accountId === activeMailAccount()?.id) startFetchMonitor();
      }
      if (node.dataset.syncRetry) {
        const request = api(node.dataset.syncRetry, {accountId, method:'POST'});
        if (node.dataset.syncRetry.startsWith('/api/mail/folders/sync?')) {
          scheduleTaskCenterRefresh(true);
        }
        const result = await request;
        if (accountId === activeMailAccount()?.id) monitorMailboxLogin({account_id:accountId,
          initialization_needed:['fetch_all','sync_folders'].includes(result.operation)});
      }
      if (node.dataset.outboxDraft) {
        const draft = await api(`/api/drafts/${node.dataset.outboxDraft}`, {accountId});
        if (!currentView()) return;
        if (await openCompose({...draft,account_id:accountId}) && currentView()) closeTaskCenter();
        return;
      }
      if (node.dataset.reminderOpen) { await openAccountMailbox(accountId, 'inbox'); if (!currentView()) return; await revealEmailFromSource(Number(node.dataset.reminderOpen)); if (currentView()) closeTaskCenter(); return; }
      if (node.dataset.reminderDismiss) {
        await api(node.dataset.taskReminder ? `/api/task-reminders/${node.dataset.taskReminder}` : `/api/reminders/${node.dataset.reminderDismiss}`, {accountId, method:'DELETE'});
        window.mailaiTasksChanged?.(accountId);
      }
      if (currentView()) await refreshTaskCenter();
    } catch (error) { toast(mailaiSystemMessage(error.message), 'error'); }
    finally { taskCenterPendingActions.delete(pendingKey); updateTaskCenterPending(document.getElementById('task-center-list'), taskCenterScope()); }
  };
  document.getElementById('save-reminder').onclick = async () => {
    const dialog = document.getElementById('reminder-dialog');
    try { await api(`/api/emails/${dialog.dataset.emailId}/remind`, {accountId:dialog.dataset.accountId, method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({at:document.getElementById('reminder-time').value})}); window.mailaiTasksChanged?.(dialog.dataset.accountId); dialog.close(); toast(mailaiText('提醒已保存；MailAI 运行时会提示'), 'success'); }
    catch (error) { toast(mailaiSystemMessage(error.message), 'error'); }
  };
  initializeContactGroups();
  new MutationObserver(addReadingActions).observe(document.getElementById('reading-content'), {childList:true});
  const listTitle = document.getElementById('list-title');
  new MutationObserver(() => {
    listTitle.title = listTitle.textContent;
    updateFilterChips();
  }).observe(listTitle, {childList:true});
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !document.querySelector('dialog[open]') && !document.getElementById('task-center').classList.contains('hidden')) closeTaskCenter();
    if (event.key === 'Tab') {
      if (document.querySelector('dialog[open]')) return; // Native modal dialogs own their focus trap.
      const dialog = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].reverse().find(node => !node.closest('.hidden,[inert]') && node.getClientRects().length);
      if (!dialog) return;
      const focus = [...dialog.querySelectorAll('button,input,select,textarea,[tabindex="0"]')].filter(node => !node.disabled && node.getClientRects().length);
      const first = focus[0], last = focus.at(-1);
      if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) { event.preventDefault(); first?.focus(); }
    }
  });
  const refreshWorkspace = () => {
    if (activeMailAccount()) {
      if (!document.getElementById('task-center').classList.contains('hidden')) refreshTaskCenter();
      if (preferencesAccount !== activeMailAccount()?.id) loadWorkspacePreferences();
    }
  };
  if (window.mailaiEnergy) window.mailaiEnergy.register('workspace', refreshWorkspace, 60000,
    () => Boolean(activeMailAccount()) && (!document.getElementById('task-center').classList.contains('hidden') || preferencesAccount !== activeMailAccount()?.id));
  else setInterval(() => { if (!document.hidden) refreshWorkspace(); }, 60000);
  initialLoad.then(() => { loadWorkspacePreferences(); });
  updateFilterChips();
}

initializeWorkspace();

// Keep the disclosure inside its reading pane, including short/zoomed windows.
function positionReadingMorePanel(more) {
  if (!more?.isConnected || !more.open) return;
  const panel = more.querySelector('.reading-more-panel');
  const trigger = more.querySelector('summary').getBoundingClientRect();
  const pane = more.closest('.reading-pane')?.getBoundingClientRect();
  const left = Math.max(12, (pane?.left || 0) + 8);
  const right = Math.min(innerWidth - 12, pane?.right ?? innerWidth);
  const top = Math.max(12, (pane?.top || 0) + 8);
  const bottom = Math.min(innerHeight - 12, pane?.bottom ?? innerHeight);
  if (trigger.bottom < top || trigger.top > bottom) { more.open = false; return; }
  panel.style.transform = 'none';
  panel.style.top = 'calc(100% + 7px)';
  panel.style.bottom = 'auto';
  const scale = panel.getBoundingClientRect().width / panel.offsetWidth || 1;
  const below = Math.max(0, bottom - trigger.bottom - 7 * scale);
  const above = Math.max(0, trigger.top - top - 7 * scale);
  const upward = panel.scrollHeight * scale > below && above > below;
  panel.style.maxHeight = `${Math.min(440, (upward ? above : below) / scale)}px`;
  if (upward) { panel.style.top = 'auto'; panel.style.bottom = 'calc(100% + 7px)'; }
  const rect = panel.getBoundingClientRect();
  const x = Math.max(left, Math.min(rect.left, right - rect.width));
  panel.style.transform = `translateX(${(x - rect.left) / scale}px)`;
}
const repositionReadingMore = () => positionReadingMorePanel(document.querySelector('.reading-more-actions[open]'));
window.addEventListener('resize', () => requestAnimationFrame(repositionReadingMore));
document.addEventListener('scroll', event => {
  const more = document.querySelector('.reading-more-actions[open]');
  if (more && !more.contains(event.target)) positionReadingMorePanel(more);
}, true);

// Dismiss only this disclosure; Escape returns the keyboard to its trigger.
document.addEventListener('keydown', event => {
  const more = event.target.closest('.reading-more-actions') || document.querySelector('.reading-more-actions[open]');
  if (event.key === 'Escape' && more) {
    more.open = false;
    more.querySelector('summary')?.focus();
  } else if (more?.contains(event.target) && ['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
    event.preventDefault();
    more.open = true;
    positionReadingMorePanel(more);
    const buttons = [...more.querySelectorAll('button:not(:disabled)')].filter(button => button.getClientRects().length);
    if (!buttons.length) return;
    const current = buttons.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : event.key === 'ArrowDown' ? (current + 1) % buttons.length : (current < 0 ? buttons.length - 1 : (current - 1 + buttons.length) % buttons.length);
    // Native focus scrolling can move the reading pane horizontally after the
    // disclosure has been clamped to the viewport. Scroll only its own panel.
    buttons[next].focus({preventScroll:true});
    const panel=more.querySelector('.reading-more-panel'),rect=buttons[next].getBoundingClientRect(),bounds=panel.getBoundingClientRect();
    const scale=bounds.width/panel.offsetWidth || 1;
    if(rect.bottom>bounds.bottom-6*scale)panel.scrollTop+=(rect.bottom-bounds.bottom)/scale+6;
    else if(rect.top<bounds.top+6*scale)panel.scrollTop+=(rect.top-bounds.top)/scale-6;
    positionReadingMorePanel(more);
  }
});
document.addEventListener('focusin', event => {
  const more = document.querySelector('.reading-more-actions[open]');
  // WebKit focuses the reading-pane ancestor on mouse-down on a button.
  // Keep the disclosure mounted until that button receives its click.
  if (more && !more.contains(event.target) && !event.target.contains(more)) more.open = false;
});
document.addEventListener('click', event => {
  const more = document.querySelector('.reading-more-actions[open]');
  if (more && !more.contains(event.target)) more.open = false;
});

document.getElementById('task-center-list').addEventListener('click', async event => {
  const button = event.target.closest('[data-action-sync-retry]');
  if (!button || button.disabled) return;
  const host = document.getElementById('task-center-list'), accountId = host.dataset.accountId;
  const key = taskCenterActionKey(button, accountId);
  if (taskCenterPendingActions.has(key)) return;
  taskCenterPendingActions.add(key); updateTaskCenterPending(host, accountId);
  try {
    await api(`/api/mail/action-sync/${Number(button.dataset.actionSyncRetry)}/retry`, {accountId, method:'POST'});
    if (accountId === taskCenterScope()) { toast(mailaiText('已安排后台重试，可继续处理其他邮件'), 'info'); await refreshTaskCenter(); }
  } catch (error) { if (accountId === taskCenterScope()) toast(mailaiSystemMessage(error.message), 'error'); }
  finally { taskCenterPendingActions.delete(key); updateTaskCenterPending(host, taskCenterScope()); }
});

document.getElementById('task-center-list').addEventListener('click', async event => {
  if (event.target.closest('[data-sync-paused-toggle]')) { window.mailaiShowPausedSync = !window.mailaiShowPausedSync; await refreshTaskCenter(); return; }
  const button = event.target.closest('[data-action-sync-pause]');
  if (!button || button.disabled) return;
  const host = document.getElementById('task-center-list'), accountId = host.dataset.accountId, id = Number(button.dataset.actionSyncPause);
  const key = taskCenterActionKey(button, accountId), viewRevision = taskCenterViewRevision;
  if (taskCenterPendingActions.has(key)) return;
  taskCenterPendingActions.add(key); updateTaskCenterPending(host, accountId);
  try {
    if (!await mailaiAsk({get title() { return mailaiText('暂停这封邮件的删除同步？'); }, get message() { return mailaiText('停止自动重试并移出待处理列表。本地仍保持删除状态；服务器邮件可能仍在原文件夹或垃圾箱。你可以在“已暂停”中恢复同步。'); },get confirmText() { return mailaiText('暂停同步'); }})) return;
    if (viewRevision !== taskCenterViewRevision || accountId !== taskCenterScope()) return;
    await api(`/api/mail/action-sync/${id}/pause`,{accountId,method:'POST'});
    if (accountId === taskCenterScope()) { await refreshTaskCenter(); toast(mailaiText('已暂停，可在已暂停列表恢复'),'info'); }
  } catch(error) { toast(mailaiSystemMessage(error.message),'error'); } finally { taskCenterPendingActions.delete(key); updateTaskCenterPending(host, taskCenterScope()); }
});

async function openCampaignEmail(emailId) {
  toggleSecurityAnalysis(false);
  await revealEmailFromSource(Number(emailId));
}
