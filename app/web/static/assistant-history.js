/* Restore account-bound conversations and their saved result cards. */
async function loadAssistantConversation(id, targetMessage=null) {
  window.mailaiSkillPicker?.dismiss(); assistantLastSkill=null; assistantLastTask=null;
  window.mailaiAssistantSearch?.reset(); assistantLastSearchRequest = null;
  assistantSearchMode = false;
  assistantController?.abort(); assistantController = null;
  assistantLastQuestion = ''; assistantLastScope = null; assistantLastAlertContext = false;
  setAssistantState(assistantNotificationState(assistantAlerts));
  document.getElementById('assistant-send').disabled = false;
  document.getElementById('assistant-stop').classList.add('hidden');
  document.getElementById('assistant-retry').classList.add('hidden');
  window.assistantMail?.clear();
  window.assistantAttachments?.clear(); assistantLastAttachments=[];
  window.assistantImages?.clear(); assistantLastImages = [];
  const revision = ++assistantRevision;
  const owner=activeMailAccount()?.id;
  const data = await api(`/api/assistant/conversations/${id}`);
  if (revision !== assistantRevision||owner!==activeMailAccount()?.id) return;
  assistantReportId=null; assistantReportScope=assistantPinnedScope=null; assistantScopeKey='';
  document.getElementById('assistant-scope').value='account';
  updateAssistantScopeControl();
  let target;
  assistantConversationId = Number(id); assistantHistory = [];
  const wrap = document.getElementById('assistant-messages'); wrap.innerHTML = '';
  window.mailaiAssistantScroll?.follow();
  (data.messages || []).forEach(message => {
    const element = appendAssistantMessage(message.role, message.content, message.sources || []);
    if(message.id===targetMessage)target=element;
    if (message.tool_steps?.length) {
      message.tool_steps.forEach(step => updateHarnessToolStep(element, step));
      const box = element.querySelector('.assistant-harness-steps');
      if (box) box.open = false;
    }
    if (message.artifacts?.length) message.artifacts.forEach(art => renderHarnessArtifact(element, art));
    if (message.search) window.mailaiAssistantSearch?.restore(element,message.search,message.sources || []);
    if (message.images?.length) window.assistantImages?.showSent(element, message.images);
    if(message.artifacts?.some(a=>a.kind==='skill_chat'&&a.run_id)){
      if(assistantHistory.at(-1)?.role==='user')assistantHistory.pop();
    }else assistantHistory.push({role:message.role, content:message.content});
  });
  if (!data.messages?.length) resetAssistantConversation();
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
  if(target)requestAnimationFrame(()=>target.scrollIntoView({block:'start'}));
  assistantAlertContextIds = selected?[]:data.alert_email_ids || [];
  reconcileAssistantRiskAnalysis(data.pending_alert_ids);
  document.getElementById('assistant-history-panel').classList.add('hidden'); assistantHistoryLoaded = true;
}
async function restoreLatestAssistantConversation() {
  const revision = assistantRevision;
  assistantHistoryLoaded = true;
  try { const list = await api('/api/assistant/conversations?limit=1'); if (list.length && revision === assistantRevision) await loadAssistantConversation(list[0].id); }
  catch (_) {}
}
async function showAssistantHistory() {
  window.showSecretaryChat?.();
  const panel = document.getElementById('assistant-history-panel'); panel.classList.remove('hidden');
  const listEl = document.getElementById('assistant-history-list'); listEl.innerHTML = "<div class=\"assistant-history-empty\"><span data-i18n=\"ui.21bd738e0d71\">正在加载…</span></div>";
  try {
    const items = await api('/api/assistant/conversations?limit=50');
    listEl.innerHTML = items.length ? items.map(item => `<button type="button" class="assistant-history-item ${item.id === assistantConversationId ? 'active' : ''}" data-conversation-id="${item.id}"><span>${esc(item.title)}</span><small><span data-i18n="ui.0df316f62416">${fmtDate(item.updated_at)} · ${item.message_count} 条消息</span></small></button>`).join('') : "<div class=\"assistant-history-empty\"><span data-i18n=\"ui.98a3482e9223\">还没有历史对话</span></div>";
  } catch (e) { listEl.innerHTML = `<div class="assistant-history-empty"><span data-i18n="ui.e86014babc04">加载失败：${esc(mailaiSystemMessage(e.message))}</span></div>`; }
}
