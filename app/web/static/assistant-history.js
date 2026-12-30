/* Restore account-bound conversations and their saved result cards. */
async function loadAssistantConversation(id, targetMessage=null, resuming=false, savedTitle='', prepared=null) {
  window.mailaiLibrary?.clearMatch();
  window.mailaiLibrary?.clearRefs();
  assistantLastRefs=[];
  if(!resuming)window.mailaiDrafts?.park();
  window.mailaiSkillPicker?.dismiss(); assistantLastSkill=null; assistantLastTask=null;
  window.mailaiAssistantSearch?.reset(); assistantLastSearchRequest = null;
  assistantSearchMode = false;
  window.mailaiRuns?.leave(); assistantController?.abort(); assistantController = null; window.mailaiLifecycle?.reset();
  assistantLastQuestion = ''; assistantLastQuote = null; assistantLastScope = null; assistantLastAlertContext = false;
  setAssistantState(assistantNotificationState(assistantAlerts));
  document.getElementById('assistant-send').disabled = false;
  document.getElementById('assistant-stop').classList.add('hidden');
  document.getElementById('assistant-retry').classList.add('hidden');
  window.assistantMail?.clear();
  window.assistantAttachments?.clear(); assistantLastAttachments=[];
  window.assistantImages?.clear(); assistantLastImages = [];
  const revision = ++assistantRevision;
  const owner=activeMailAccount()?.id;
  const data = prepared || await api(`/api/assistant/conversations/${id}`,{accountId:owner});
  if (revision !== assistantRevision||owner!==activeMailAccount()?.id) return;
  assistantReportId=null; assistantReportScope=assistantPinnedScope=null; assistantScopeKey='';
  document.getElementById('assistant-scope').value='account';
  updateAssistantScopeControl();
  let target;
  // The conversation list carries the saved title even when the detail only has messages.
  const listed = assistantHistoryItems.find(item => Number(item.id) === Number(id));
  const title = data.title || savedTitle || listed?.title;
  if (title || assistantConversationId !== Number(id)) setAssistantConversationTitle(title);
  assistantConversationId = Number(id); assistantHistory = [];
  const wrap = document.getElementById('assistant-messages'); wrap.innerHTML = '';
  window.mailaiAssistantScroll?.follow();
  (data.messages || []).forEach(message => {
    const element = appendAssistantMessage(message.role, message.content, message.sources || []);
    if (message.id) element.dataset.messageId=message.id;
    if(message.role==='assistant')window.mailaiTaskLinks?.bind(element,'answer',message.id,owner);
    if (message.created_at) element.dataset.turnAt = message.created_at;
    if(message.id===targetMessage)target=element;
    if (message.tool_steps?.length) {
      message.tool_steps.forEach(step => updateHarnessToolStep(element, step));
      const box = element.querySelector('.assistant-harness-steps');
      if (box) {
        box.open = false;
        box.dataset.running = 'false';
        box.querySelector('.assistant-harness-summary').textContent = [box.dataset.skills, turnFlowText('history')].filter(Boolean).join(' · ');
        turnActivitySummary(box);
      }
    }
    if (message.mail_plan) window.mailaiLifecycle?.restore(element.querySelector('.assistant-bubble'),owner,message.mail_plan);
    if (message.artifacts?.length) message.artifacts.forEach(art => renderHarnessArtifact(element, art));
    if (message.search) window.mailaiAssistantSearch?.restore(element,message.search,message.sources || []);
    if (message.role==='assistant' && (message.tool_steps?.length||message.artifacts?.length||message.suggested_actions?.length))
      decorateAssistantBotTurn(element, message.content, message.suggested_actions);
    if (message.images?.length) window.assistantImages?.showSent(element, message.images);
    window.mailaiLibrary?.restore(element, message.saved);
    if(message.artifacts?.some(a=>a.kind==='skill_chat'&&a.run_id)){
      if(assistantHistory.at(-1)?.role==='user')assistantHistory.pop();
    }else assistantHistory.push({role:message.role, content:message.content});
  });
  if (!data.messages?.length && !data.branches?.length) resetAssistantConversation();
  const selected=data.messages?.find(m=>m.id===targetMessage)?.artifacts?.find(a=>a.kind==='skill_report');
  const card=selected||data.messages?.flatMap(m=>m.artifacts||[]).reverse().find(a=>a.kind==='skill_report'||a.kind==='skill_chat');
  const ids=card?.kind==='skill_report'?(card.scope||card.ids):null;
  if(ids?.length || (selected&&Array.isArray(ids))){
    assistantReportId=card.message_id;
    assistantReportScope=assistantPinnedScope=[...ids];
    document.getElementById('assistant-scope').value='selected';
    assistantScopeKey=JSON.stringify([owner,'selected',assistantPinnedScope,false]);
    updateAssistantScopeControl();
  }
  if (selected)window.mailaiAssistantSearch?.reset();
  if (!selected&&window.mailaiAssistantSearch?.base()) {
    assistantSearchMode = true; assistantPinnedScope = null;
    document.getElementById('assistant-scope').value='account';
    assistantScopeKey=JSON.stringify([activeMailAccount()?.id,'account',null,true]);
    window.mailaiAssistantSearch.focusLatest();
  }
  if (!selected&&data.mail_context) {
    window.assistantMail?.restore(data.mail_context, assistantConversationId);
    assistantPinnedScope = [data.mail_context.email_id];
    document.getElementById('assistant-scope').value='selected';
    assistantScopeKey=JSON.stringify([activeMailAccount()?.id,'selected',assistantPinnedScope,false]);
    updateAssistantScopeControl();
  }
  if (!selected&&data.attachments?.length) {
    window.assistantMail?.filesOnly();
    window.assistantAttachments?.restore(data.attachments, assistantConversationId);
    assistantPinnedScope = [...new Set(data.attachments.map(r=>r.email_id))];
    document.getElementById('assistant-scope').value='selected';
    assistantScopeKey=JSON.stringify([activeMailAccount()?.id,'selected',assistantPinnedScope,false]);
    updateAssistantScopeControl();
  }
  window.mailaiReading?.digestLink();
  window.mailaiRuns?.versions(data.branches||[]);
  window.mailaiRuns?.focus(Number(id),targetMessage);
  if(target)requestAnimationFrame(()=>{
    if(revision===assistantRevision && target.isConnected)target.scrollIntoView({block:'start'});
  });
  assistantAlertContextIds = selected?[]:data.alert_email_ids || [];
  reconcileAssistantRiskAnalysis(data.pending_alert_ids);
  document.getElementById('assistant-history-panel').classList.add('hidden'); assistantHistoryLoaded = true;
  if(!resuming)await window.mailaiDrafts?.forHistory(Number(id));
}
async function restoreLatestAssistantConversation() {
  const revision = assistantRevision;
  assistantHistoryLoaded = true;
  try {
    const list = await api('/api/assistant/conversations?limit=1');
    if (list.length && revision === assistantRevision && !window.mailaiDrafts?.hasInput()) {
      await loadAssistantConversation(list[0].id, null, false, list[0].title);
    }
  }
  catch (_) {}
}
let assistantHistoryItems = [];
function clearAssistantHistoryList() {
  window.mailaiLibrary?.reset();
  window.mailaiLibrary?.clearRefs();
  assistantLastRefs=[];
  assistantHistoryItems = [];
  document.getElementById('assistant-history-panel').classList.add('hidden');
  document.getElementById('assistant-history-list').replaceChildren();
  document.getElementById('assistant-history-count').textContent = '';
  document.getElementById('assistant-history-search').value = '';
}
function historyTimeBucket(dateStr) {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return 'earlier';
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diffDays = (startToday - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400000;
  if (diffDays <= 0) return 'today';
  if (diffDays <= 7) return 'week';
  return 'earlier';
}
function renderAssistantHistoryList() {
  const listEl = document.getElementById('assistant-history-list');
  const countEl = document.getElementById('assistant-history-count');
  if (!listEl) return;
  if (countEl) countEl.textContent = assistantHistoryItems.length ? String(assistantHistoryItems.length) : '';
  if (!assistantHistoryItems.length) {
    listEl.innerHTML = `<div class="assistant-history-empty"><span>${esc(mailaiText('还没有历史对话'))}</span></div>`;
    return;
  }
  const bucketLabels = { today: mailaiText('今天'), week: mailaiText('近 7 天'), earlier: mailaiText('更早') };
  const groups = { today: [], week: [], earlier: [] };
  for (const item of assistantHistoryItems) groups[historyTimeBucket(item.updated_at)].push(item);
  const renderRow = item => {
    const active = item.id === assistantConversationId;
    const runStatus = window.mailaiRuns?.status(item.id);
    const badge = item.has_report
      ? `<em class="assistant-history-tag is-report">${esc(mailaiText('报告'))}</em>`
      : item.has_mail
        ? `<em class="assistant-history-tag">${esc(mailaiText('单信'))}</em>`
        : '';
    return `<div class="assistant-history-row ${active ? 'active' : ''}">
      <button type="button" class="assistant-history-item ${active ? 'active' : ''}" data-conversation-id="${item.id}">
        <span class="assistant-history-item-title">${esc(item.title)}</span>
        <small class="assistant-history-item-meta"><span title="${esc(item.updated_at)}">${esc(fmtDate(item.updated_at))} · ${item.message_count} ${esc(mailaiText('条消息'))}</span>${badge}</small>${runStatus?`<small class="run-history">${esc(runStatus)}</small>`:''}
      </button>
      <button type="button" class="assistant-history-delete" data-history-delete="${item.id}" aria-label="${esc(mailaiText('删除历史对话'))}" title="${esc(mailaiText('删除对话'))}">${xiaoyouIcon('trash')}</button>
    </div>`;
  };
  listEl.innerHTML = ['today', 'week', 'earlier']
    .filter(k => groups[k].length)
    .map(k => `<section class="assistant-history-group"><header class="assistant-history-group-label">${esc(bucketLabels[k])}</header>${groups[k].map(renderRow).join('')}</section>`)
    .join('');
}
document.getElementById('assistant-history-search')?.addEventListener('input', event => {
  window.mailaiLibrary.historySearch();
});
document.getElementById('assistant-history-list')?.addEventListener('click', async event => {
  const del = event.target.closest('[data-history-delete]');
  if (!del) return;
  event.stopPropagation();
  const id = Number(del.dataset.historyDelete);
  if (!id) return;
  if (window.mailaiRuns?.blocked(id)) return toast(mailaiT('runs.busy')||MAILAI_UI_COPY['runs.busy'][0],'warn');
  if (del.dataset.armed !== '1') {
    del.dataset.armed = '1';
    del.textContent = mailaiText('确认');
    del.setAttribute('aria-label', del.textContent + ' ' + mailaiText('删除历史对话'));
    del.classList.add('is-armed');
    setTimeout(() => {
      if (del.isConnected && del.dataset.armed === '1') {
        delete del.dataset.armed;
        del.innerHTML = xiaoyouIcon('trash');
        del.setAttribute('aria-label', mailaiText('删除历史对话'));
        del.classList.remove('is-armed');
      }
    }, 3500);
    return;
  }
  del.disabled = true;
  try {
    await api(`/api/assistant/conversations/${id}`, {method: 'DELETE'});
    window.mailaiRuns?.forget(id);
    assistantHistoryItems = assistantHistoryItems.filter(item => item.id !== id);
    if (assistantConversationId === id) resetAssistantConversation({focus: false});
    if(!document.getElementById('assistant-history-list').hidden) renderAssistantHistoryList();
    toast(mailaiText('已删除历史对话'), 'info');
  } catch (err) {
    del.disabled = false;
    toast(mailaiSystemMessage(err.message), 'warn');
  }
});
async function showAssistantHistory() {
  window.showSecretaryChat?.();
  window.mailaiLibrary?.history();
  const panel = document.getElementById('assistant-history-panel');
  panel.classList.remove('hidden', 'assistant-view-enter');
  void panel.offsetWidth;
  panel.classList.add('assistant-view-enter');
  const searchInput = document.getElementById('assistant-history-search');
  if (searchInput) searchInput.value = '';
  const listEl = document.getElementById('assistant-history-list'); listEl.innerHTML = "<div class=\"assistant-history-empty\"><span data-i18n=\"ui.21bd738e0d71\">正在加载…</span></div>";
  const owner = activeMailAccount()?.id;
  assistantHistoryItems = [];
  try {
    const items = await api('/api/assistant/conversations?limit=50');
    if (owner !== activeMailAccount()?.id) return;
    assistantHistoryItems = items;
    if (!listEl.hidden) renderAssistantHistoryList();
  } catch (e) { listEl.innerHTML = `<div class="assistant-history-empty"><span data-i18n="ui.e86014babc04">加载失败：${esc(mailaiSystemMessage(e.message))}</span></div>`; }
}
