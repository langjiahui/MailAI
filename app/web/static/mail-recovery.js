/* Account-pinned sync repair. Closing the dialog keeps a requested download alive. */
function syncFailureReason(error, issueKind) {
  if (!error) return '';
  if (issueKind === 'dns') return mailaiText('无法解析邮箱服务器域名（DNS）。请检查网络连接和邮箱服务器地址，再重试同步。');
  if (issueKind === 'credentials') return mailaiText('邮箱登录已失效，请重新登录或更新授权码。');
  if (issueKind === 'certificate') return mailaiText('邮箱服务器的安全证书验证失败。请核对服务器地址和系统时间。');
  return mailaiSystemMessage(error);
}

async function syncActiveMailbox() {
  const btn = document.getElementById('btn-poll');
  if (!btn || btn.disabled) return;
  const account = activeMailAccount(), accountId = account?.id;
  const resume = canResumeMailboxHistory(account);
  const path = resume ? syncRetryPath({operation:account.sync_operation}) : '/api/poll';
  setLoading(btn, true, resume ? mailaiText('同步中') : mailaiText('拉取中…'));
  try {
    const result = await api(path, {method:'POST', accountId});
    if (accountId !== activeMailAccount()?.id) {
      setLoading(btn, false);
      renderSidebarAccounts();
      return;
    }
    if (result.queued) toast(result.msg);
    if (resume) {
      // Resume is a background task. Keep the toolbar available while the
      // task indicator and the account monitor report progress.
      setLoading(btn, false);
      mergeAccountSyncState(accountId, {operation:result.operation || account.sync_operation, running:true, phase:'queued'});
      renderSidebarAccounts();
    }
    monitorMailboxLogin({account_id:accountId, initialization_needed:resume && result.operation !== 'poll'});
  } catch (error) {
    if (accountId === activeMailAccount()?.id) toast(mailaiText('拉取失败：') + mailaiSystemMessage(error.message), 'error');
    setLoading(btn, false);
    renderSidebarAccounts();
  }
}

(() => {
  const dialog = document.createElement('dialog');
  dialog.id = 'mail-recovery-dialog'; dialog.className = 'mail-import-dialog';
  dialog.setAttribute('aria-labelledby','mail-recovery-title');
  dialog.innerHTML = `<header><div><h2 id="mail-recovery-title">${esc(mailaiText('同步与问题邮件'))}</h2><p>${esc(mailaiText('查看原因、定位邮件并重试，不影响其他邮箱。'))}</p></div><button type="button" data-recovery-close aria-label="${esc(mailaiText('关闭'))}" data-dialog-close><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9"/></svg></button></header><div class="mail-import-body"><label class="mail-import-destination"><span>${esc(mailaiText('查看邮箱'))}</span><select data-recovery-account></select></label><div class="mail-recovery-status"><i class="mail-recovery-spinner" aria-hidden="true"></i><p data-recovery-sync role="status"></p></div><p data-recovery-error role="alert"></p><div class="mail-recovery-actions"><button type="button" data-recovery-poll>${esc(mailaiText('重新同步此邮箱'))}</button><button type="button" data-recovery-full>${esc(mailaiText('完整同步所有文件夹'))}</button><button type="button" data-recovery-manage>${esc(mailaiText('管理此邮箱'))}</button></div><p>${esc(mailaiText('大邮件会自动分段下载，单封最多 256 MB。失败会保留问题记录并重试；下载仅保存本机副本，不修改服务器邮件。'))}</p><section data-recovery-task role="status" aria-live="polite"></section><div class="mail-recovery-queue" hidden><span data-recovery-queue-count></span><small data-recovery-queue-state></small></div><div data-recovery-items></div><button type="button" data-recovery-more hidden>${esc(mailaiText('查看更多问题'))}</button></div><footer><span class="mail-recovery-live" data-i18n="recovery.live">状态自动更新</span><button type="button" data-recovery-refresh><i class="mail-recovery-spinner" aria-hidden="true"></i><span>${esc(mailaiText('刷新状态'))}</span></button><button type="button" data-recovery-close>${esc(mailaiText('关闭'))}</button></footer>`;
  document.body.append(dialog);
  dialog.querySelectorAll('h2,header p,label > span,button:not([data-recovery-refresh]),[data-recovery-refresh]>span,.mail-import-body > p:not([data-recovery-sync]):not([data-recovery-error])').forEach(node=>{
    const value=node.textContent;
    const source=Object.values(MAILAI_UI_COPY).find(pair=>pair.includes(value))?.[0] || value;
    if(source.trim()) mailaiBindUI(node,'textContent',()=>mailaiText(source));
  });
  const $ = query => dialog.querySelector(query);
  let accountId = '', state = null, rows = [], metadata = new Map(), generation = 0, working = false, renderedRows = '', returnFocus;
  let refreshRequest, closing = false, queueCleared = false;
  const request = (path, options={}) => api(path, {accountId,...options});
  const post = (path, body) => request(path,{method:'POST', ...(body ? {headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {})});
  function retryPath() {
    const sync = state?.sync;
    return sync && (sync.canceled || sync.resumable || sync.error) ? syncRetryPath(sync) : '/api/poll';
  }
  const key = row => JSON.stringify([row.folder,row.uid]);
  function paintQueue(account, sync) {
    const count = state?.total || 0;
    const queue = $('.mail-recovery-queue');
    queue.hidden = !count;
    if (!count) return;
    $('[data-recovery-queue-count]').textContent = mailaiTemplate`问题邮件队列 · ${count} 封`;
    const retryAt = state.retry_at;
    let label = '';
    if (retryAt != null) {
      if (account?.auto_sync_paused) label = mailaiText('此邮箱的自动同步已暂停。');
      else if (retryAt * 1000 <= Date.now()) label = mailaiText('已排队，将在后台同步时重试。');
      else {
        const time = new Date(retryAt * 1000).toLocaleTimeString(currentI18nLanguage(), {hour:'2-digit',minute:'2-digit'});
        label = mailaiTemplate`${time} 后随后台同步重试。`;
      }
    }
    $('[data-recovery-queue-state]').textContent = label;
    queue.toggleAttribute('data-retrying', Boolean(sync.running && retryAt != null && !account?.auto_sync_paused));
  }

  function paint() {
    const task = state?.task || {}, sync = state?.sync || {};
    const account = _systemConfig?.accounts?.find(row=>row.id===accountId);
    $('[data-recovery-account]').disabled = working;
    const syncError = Object.prototype.hasOwnProperty.call(sync, 'error') ? sync.error : account?.sync_error;
    const issue = sync.issue_kind || account?.sync_issue_kind;
    $('[data-recovery-manage]').textContent = issue === 'credentials' ? mailaiText('重新连接邮箱') : mailaiText('管理此邮箱');
    if (sync.running) {
      $('[data-recovery-sync]').textContent = mailaiSystemMessage(sync.message) || mailaiText('正在同步，请稍候…');
    } else if (syncError) {
      const detail = mailaiText('同步失败：') + syncFailureReason(syncError, issue);
      const retry = issue === 'connection' && !account?.auto_sync_paused
        ? mailaiText('正在重新连接，状态会自动更新。') : '';
      $('[data-recovery-sync]').textContent = [detail, retry].filter(Boolean).join(' ');
    } else {
      $('[data-recovery-sync]').textContent = mailaiSystemMessage(sync.message) || mailaiText('当前没有正在运行的同步任务。');
    }
    for (const selector of ['[data-recovery-poll]','[data-recovery-full]']) $(selector).disabled = working || Boolean(task.running) || Boolean(sync.running);
    const retry = $('[data-recovery-poll]');
    retry.disabled ||= !state;
    mailaiBindUI(retry, 'textContent', () => retryPath() === '/api/poll' ? mailaiText('重新同步此邮箱')
      : sync.canceled ? mailaiText('继续同步') : mailaiText('重试同步'));
    dialog.toggleAttribute('data-recovery-syncing', Boolean(sync.running || task.running));
    $('[data-recovery-refresh]').disabled = working;
    paintQueue(account, sync);
    const taskRegion = $('[data-recovery-task]');
    if (task.running) {
      if (!taskRegion.querySelector('progress')) {
        taskRegion.innerHTML = '<p></p><progress></progress><button type="button" data-recovery-stop></button>';
      }
      const text = mailaiTemplate`正在补下载：${formatFileSize(task.received || 0)} / ${formatFileSize(task.size || 0)}。关闭窗口后会继续。`;
      const description = taskRegion.querySelector('p');
      if (description.textContent !== text) description.textContent = text;
      const progress = taskRegion.querySelector('progress');
      progress.max = task.size || 1;
      progress.value = task.received || 0;
      progress.setAttribute('aria-label',mailaiText('补下载进度'));
      const stop = taskRegion.querySelector('button');
      stop.textContent = mailaiText('停止补下载');
      stop.disabled = working;
    } else {
      const content = task.error ? esc(mailaiSystemMessage(task.error)) : task.email_id
        ? `<p>${esc(mailaiText('补下载完成，问题记录已移除。'))} <button type="button" data-recovery-open="${Number(task.email_id)}">${esc(mailaiText('打开邮件'))}</button></p>` : '';
      if (taskRegion.innerHTML !== content) taskRegion.innerHTML = content;
    }
    const signature = JSON.stringify([rows,[...metadata],working,task.running,sync.running,Boolean(state),queueCleared]);
    if (signature !== renderedRows) {
      $('[data-recovery-items]').innerHTML = rows.length ? rows.map((row,index)=>{
        const details=metadata.get(key(row));
        return `<article class="mail-recovery-item"><h3>${esc(details?.subject || mailaiText('未下载邮件'))}</h3>${details ? `<p>${esc(details.sender)} · ${esc(details.date)}</p>` : ''}<p>${esc(row.folder)} · ${esc(mailaiTemplate`邮件编号 ${row.uid}`)} · ${esc(row.size ? formatFileSize(row.size) : mailaiText('大小待确认'))}</p><p>${esc(mailaiSystemMessage(row.error))}</p><div><button type="button" data-recovery-inspect="${index}" ${working?'disabled':''}>${esc(mailaiText('查看邮件信息'))}</button><button type="button" data-recovery-retry="${index}" ${working || task.running || sync.running || row.size>256*1024**2?'disabled':''}>${esc(mailaiText('补下载这封邮件'))}</button></div>${row.size>256*1024**2?`<p>${esc(mailaiText('超过 256 MB，请在原邮箱下载原件，另存较小副本后通过导入邮件补入。'))}</p>`:''}</article>`;
      }).join('') : `<p role="status">${esc(!state ? '' : queueCleared ? mailaiText('问题邮件队列已清空。') : mailaiText('没有待补下载的邮件。'))}</p>`;
      renderedRows=signature;
    }
    $('[data-recovery-more]').hidden = rows.length >= (state?.total || 0);
    $('[data-recovery-more]').disabled = working;
  }
  async function load({more = false, replace = false} = {}) {
    if (!dialog.open || closing || (refreshRequest && !replace)) return;
    refreshRequest?.abort();
    const controller = new AbortController(), version = generation;
    refreshRequest = controller;
    dialog.toggleAttribute('data-recovery-refreshing', true);
    const live = () => version === generation && refreshRequest === controller;
    const read = (offset, limit) => request('/api/mail/sync-issues?offset='+offset+'&limit='+limit, {signal:controller.signal});
    try {
      let result, append = false;
      if (more) {
        const page = await read(rows.length, 30);
        if (!live()) return;
        if (page.total === state?.total) {
          result = page;
          append = true;
        }
      }
      if (!result) {
        const items = [];
        const limit = Math.max(30, rows.length);
        for (let offset = 0; offset < limit; offset += 100) {
          const page = await read(offset, Math.min(100, limit - offset));
          if (!live()) return;
          result = page;
          items.push(...page.items);
          if (items.length >= page.total) break;
        }
        result = {...result,items};
      }
      if (!live()) return;
      const finished = state?.task?.running && !result.task?.running && result.task?.email_id;
      const syncFinished = state?.sync?.running && !result.sync?.running || state?.sync?.error && !result.sync?.error;
      const fewerIssues = result.total < (state?.total || 0);
      if (fewerIssues && !result.total) queueCleared = true;
      else if (result.total) queueCleared = false;
      state = result;
      rows = append ? [...rows,...result.items] : result.items;
      if ($('[data-recovery-error]').dataset.refreshError) {
        $('[data-recovery-error]').textContent = '';
        delete $('[data-recovery-error]').dataset.refreshError;
      }
      paint();
      if (finished || syncFinished || fewerIssues) {
        await loadSystemConfig();
        if (live() && activeMailAccount()?.id === accountId) await loadData({silent:true});
      }
    } catch (error) {
      if (live()) {
        $('[data-recovery-error]').textContent = mailaiSystemMessage(error.message);
        $('[data-recovery-error]').dataset.refreshError = 'true';
      }
    } finally {
      if (live()) {
        refreshRequest = null;
        dialog.removeAttribute('data-recovery-refreshing');
        mailaiEnergy.reschedule('mail-recovery', 2500);
      }
    }
  }
  function stopRefreshing() {
    generation++;
    refreshRequest?.abort();
    refreshRequest = null;
    dialog.removeAttribute('data-recovery-refreshing');
    mailaiEnergy.refresh();
  }
  async function open(id) {
    stopRefreshing();
    closing = false;state=null;rows=[];metadata=new Map();renderedRows='';working=false;queueCleared=false;
    accountId=id || activeMailAccount()?.id || _systemConfig?.accounts?.[0]?.id || '';
    $('[data-recovery-account]').innerHTML=(_systemConfig?.accounts || []).map(row=>`<option value="${esc(row.id)}">${esc(row.user)}</option>`).join('');
    $('[data-recovery-account]').value=accountId;
    $('[data-recovery-error]').textContent='';
    if(!dialog.open){returnFocus=document.activeElement;dialog.showModal();}
    paint();await load();
  }
  function close() {
    closing = true;
    stopRefreshing();
    mailaiDismissDialog(dialog).then(closed=>{if(closed)returnFocus?.focus({preventScroll:true});});
  }
  mailaiEnergy.register('mail-recovery', () => load(), 2500, () => dialog.open && !closing && !working);
  dialog.querySelectorAll('[data-recovery-close]').forEach(n=>n.onclick=close);
  dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
  $('[data-recovery-account]').onchange=()=>open($('[data-recovery-account]').value);
  $('[data-recovery-refresh]').onclick=()=>load({replace:true});
  $('[data-recovery-more]').onclick=()=>load({more:true,replace:true});
  async function operate(action) {
    if(working)return;
    const version=generation;working=true;$('[data-recovery-error]').textContent='';delete $('[data-recovery-error]').dataset.refreshError;paint();
    try {await action();if(version===generation){await load({replace:true});await loadSystemConfig();}}
    catch(error){if(version===generation)$('[data-recovery-error]').textContent=mailaiSystemMessage(error.message);}
    finally{if(version===generation){working=false;paint();}}
  }
  async function startSync(path) {
    const id = accountId;
    const result = await post(path);
    if (id === activeMailAccount()?.id) monitorMailboxLogin({account_id:id,
      initialization_needed:path.startsWith('/api/fetch_all') && result.operation !== 'poll'});
  }
  $('[data-recovery-poll]').onclick=()=>operate(()=>startSync(retryPath()));
  $('[data-recovery-full]').onclick=()=>operate(()=>startSync('/api/fetch_all'));
  $('[data-recovery-manage]').onclick=()=>{const id=accountId;close();showSystemView('account');selectedManagedAccountId=id;renderAccountSelection();};
  $('[data-recovery-items]').onclick=event=>{
    const inspect=event.target.closest('[data-recovery-inspect]'), retry=event.target.closest('[data-recovery-retry]');
    const row=rows[Number(inspect?.dataset.recoveryInspect ?? retry?.dataset.recoveryRetry)];
    if(!row)return;
    void operate(async()=>{const payload={folder:row.folder,uid:row.uid};if(inspect)metadata.set(key(row),await post('/api/mail/sync-issues/inspect',payload));else await post('/api/mail/sync-issues/retry',payload);});
  };
  $('[data-recovery-task]').onclick=async event=>{
    if(event.target.closest('[data-recovery-stop]')) { void operate(()=>post('/api/cancel_fetch')); return; }
    const node=event.target.closest('[data-recovery-open]');if(!node)return;
    const id=accountId, emailId=Number(node.dataset.recoveryOpen);close();hideSystemView(true);
    await openAccountMailbox(id,'inbox');await selectEmail(emailId,{accountId:id});
  };
  document.getElementById('btn-poll').addEventListener('click', () => {
    const active = activeMailAccount();
    if (canResumeMailboxHistory(active)) return void syncActiveMailbox();
    const affected = active && accountNeedsSyncAttention(active) ? active
      : _systemConfig?.accounts?.find(accountNeedsSyncAttention);
    if (affected) void open(affected.id);
    else void syncActiveMailbox();
  });
  document.addEventListener('click',event=>{
    const node=event.target.closest('[data-account-recovery]');
    if(node){event.preventDefault();node.closest('details')?.removeAttribute('open');void open(node.dataset.accountRecovery || activeMailAccount()?.id);}
  });
  document.addEventListener('mailai:language-changed',()=>{renderedRows='';if(dialog.open)paint();});
  window.mailaiMailRecovery={open};
})();
