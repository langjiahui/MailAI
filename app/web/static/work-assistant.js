/* Work guidance belongs to XiaoYou's existing mail context, never the reader. */
(() => {
  const w = key => mailaiT(`work.${key}`) || MAILAI_UI_COPY[`work.${key}`]?.[0] || key;
  const button = (action, label) => `<button type="button" data-work="${action}" data-i18n="work.${label}">${esc(w(label))}</button>`;
  const post = body => ({headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
  const assistant = document.getElementById('assistant-panel');
  let memoryScheduler=null,scheduledAccount=null;
  const scopePicker = document.getElementById('assistant-scope-picker');
  const eligible = row => !['trash','spam','quarantine','draft','sent'].includes(row?.status);
  const inputPlaceholder = () => target() ? w('talkPlaceholder') : mailaiT('asst.inputPh') || MAILAI_I18N_CHINESE['asst.inputPh'];
  function target() {
    const account = activeMailAccount()?.id;
    const readingId = assistantReadingEmailId();
    const ids = assistantPinnedScope || (document.getElementById('assistant-scope').value === 'selected' && readingId ? [readingId] : null);
    if (!account || document.getElementById('assistant-scope').value !== 'selected' || assistantSearchMode || ids?.length !== 1) return null;
    if (assistantScopeKey) {
      try { if (JSON.parse(assistantScopeKey)[0] !== account) return null; } catch (_) { return null; }
    }
    const id = Number(ids[0]);
    if (!Number.isInteger(id) || id <= 0) return null;
    const row = Number(selectedEmailDetail?.id) === id && (selectedEmailAccountId || account) === account ? selectedEmailDetail :
      allEmails.find(item => Number(item.id) === id && (item._account_id || item.account_id || account) === account);
    if (row && !eligible(row)) return null;
    return {account,id,row,key:`${account}:${id}`,revision:assistantRevision};
  }
  const tools = document.createElement('section');
  tools.id = 'assistant-work-tools'; tools.hidden = true;
  tools.innerHTML = `<button type="button" data-work-context><span data-i18n="work.savedContext">${esc(w('savedContext'))}</span></button>`;
  scopePicker.querySelector('.assistant-scope-options').append(tools);
  const contextPill = document.createElement('button');
  contextPill.id = 'assistant-work-context-pill';
  contextPill.type = 'button';
  contextPill.className = 'assistant-work-context-pill';
  contextPill.dataset.workContext = '1';
  contextPill.hidden = true;
  contextPill.innerHTML = `<span data-i18n="work.savedContext">${esc(w('savedContext'))}</span>`;
  document.getElementById('assistant-skill-trigger')?.before(contextPill);
  let releaseScope;
  scopePicker.addEventListener('toggle',()=>{
    releaseScope?.();
    releaseScope=scopePicker.open?anchorComposerSurface(scopePicker.querySelector('.assistant-scope-options'),scopePicker.querySelector('summary'),true):null;
  });
  function refresh() {
    const account=activeMailAccount()?.id;
    if(account!==scheduledAccount){scheduledAccount=account;memoryScheduler?.();}
    const state = target();
    mailaiBindUI(document.getElementById('assistant-input'),'@placeholder',inputPlaceholder);
    tools.hidden = !state;
    contextPill.hidden = !state;

    const welcome = document.querySelector('#assistant-messages .assistant-welcome');
    if (!welcome) return;
    const different=Boolean(state&&window.assistantMail?.different?.()&&window.assistantMail.id()===state.id);
    const scopeKey=state?state.key+(different?':pinned:'+currentI18nLanguage():''):'';
    if ((welcome.dataset.workScope || '') === scopeKey) return;
    const title = welcome.querySelector('h3'), hint = welcome.querySelector(':scope>p'), quick = welcome.querySelector('.assistant-quick');
    const portrait = welcome.querySelector('.assistant-welcome-portrait');
    portrait.disabled = Boolean(state);
    portrait.setAttribute('aria-hidden', String(Boolean(state)));
    delete welcome.dataset.showGreeting;
    if (state) {
      welcome.dataset.workScope = scopeKey;
      welcome.classList.add('assistant-conversation-guide');
      welcome.querySelector('.assistant-welcome-greeting')?.remove();
      welcome.querySelector('[data-context-hud]')?.replaceChildren();
      welcome.querySelectorAll('.organize-hint').forEach(node=>node.remove());
      const subject=different&&(window.assistantMail.subject(state.id)||state.row?.subject||mailaiText('（无主题）'));
      if(subject){
        delete title.dataset.i18n;
        const chars=Array.from(subject);
        title.textContent=w('boundSubject').replace('{subject}',()=>chars.length>48?chars.slice(0,47).join('')+'…':subject);
      }else{
        title.dataset.i18n='work.welcomeTitle';
        title.textContent=w('welcomeTitle');
      }
      hint.dataset.i18n=different?'work.boundHint':'work.welcomeHint';
      hint.textContent=w(different?'boundHint':'welcomeHint');
      const arrow='<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M4 10h12m-5-5 5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      quick.innerHTML = `<button type="button" data-assistant-question="${esc(w('understandPrompt'))}"><span data-i18n="work.talkUnderstand">${esc(w('talkUnderstand'))}</span>${arrow}</button><button type="button" data-assistant-question="${esc(w('replyPrompt'))}"><span data-i18n="work.talkReply">${esc(w('talkReply'))}</span>${arrow}</button>`;
    } else {
      delete welcome.dataset.workScope;
      welcome.classList.remove('assistant-conversation-guide');
      const template = document.getElementById('assistant-welcome-template').content;
      portrait.after(template.querySelector('.assistant-welcome-greeting').cloneNode(true));
      title.replaceWith(template.querySelector('h3').cloneNode(true));
      hint.replaceWith(template.querySelector('.assistant-welcome>p').cloneNode(true));
      quick.replaceChildren(...template.querySelector('.assistant-quick').cloneNode(true).childNodes);
      window.mailaiRenderGreeting?.();
      window.mailaiRefreshHarnessHud?.();
      window.mailaiDesk?.daily();
    }
    applyI18n(welcome);
  }
  window.mailaiWorkGuide = {refresh, target};
  assistant.addEventListener('click', event => {
    if (!event.target.closest('[data-work-context]')) return;
    const state = target();
    if (!state) return;
    scopePicker.open = false;
    if (assistantController) return toast(mailaiText('请先等待当前回答完成，或停止生成'),'warn');
    askAssistant(w('contextPrompt'),[state.id]);
  });
  const input = document.getElementById('assistant-input');
  input.removeAttribute('data-i18n-placeholder');
  mailaiBindUI(input,'@placeholder',inputPlaceholder);
  document.addEventListener('mailai:language-changed', refresh);
  refresh();

  const memoryControls=document.getElementById('xiaoyou-memory-controls');
  const memoryPanel=document.querySelector('[data-system-panel="xiaoyou"]');
  const systemView=memoryPanel.closest('#system-view');
  const memoryAccountLabel=memoryControls.querySelector('[data-memory-account]');
  const companionSettings=memoryPanel.querySelector('.companion-preferences');
  const memoryUse=memoryControls.querySelector('[data-memory-enabled]'), memoryAuto=memoryControls.querySelector('[data-memory-auto]'), memoryClear=memoryControls.querySelector('[data-memory-clear]'), memoryStatus=memoryControls.querySelector('[data-memory-control-status]');
  let memoryState=null,memoryAccount=null,memoryBusy=false,memoryTicket=0;
  function renderMemoryAccount(){
    const account=activeMailAccount();
    if(!account?.id || account.id!==memoryAccount)return;
    const label=w('memoryAccount')+(account.user||account.id);
    if(memoryAccountLabel.textContent!==label)memoryAccountLabel.textContent=label;
  }
  function updateMemoryPanel(update){
    // On narrow screens the summary loads above the companion controls. Keep
    // a scrolled or pressed control in place, accounting for native anchoring.
    if(!memoryPanel.scrollTop && !companionSettings.matches(':active, :focus-within'))return update();
    const bounds=companionSettings.getBoundingClientRect(), viewport=memoryPanel.getBoundingClientRect();
    if(bounds.top>=viewport.bottom || bounds.bottom<=viewport.top)return update();
    update();
    const shift=companionSettings.getBoundingClientRect().top-bounds.top;
    if(Math.abs(shift)>1)memoryPanel.scrollTop+=shift/(memoryPanel.currentCSSZoom||1);
  }
  function renderMemoryState(data){
    memoryState=data;memoryUse.checked=data.enabled;memoryAuto.checked=data.auto_analyze;
    memoryUse.disabled=false;memoryAuto.disabled=!data.enabled;memoryClear.disabled=false;
    const summary=memoryControls.querySelector('[data-memory-summary]');
    const rows=data.summary;
    summary.innerHTML=`${data.writing_requirements?`<p><small>${esc(w('style'))}</small><br><span class="memory-summary-value">${esc(data.writing_requirements)}</span></p>`:''}${rows.length?rows.slice(0,3).map(row=>`<p><small>${esc(w('kind.'+row.kind))}${row.user_edited?' · '+esc(w('manuallyEdited')):''}</small><br><span class="memory-summary-value">${esc(row.preference)}</span></p>`).join(''):''}${rows.length>3?`<p class="memory-summary-more">${esc(w('summaryMore').replace('{count}',data.total||rows.length))}</p>`:''}${!data.writing_requirements&&!rows.length?`<p>${esc(w('summaryEmpty'))}</p>`:''}`;
  }
  async function loadMemoryState(){
    const account=activeMailAccount()?.id;if(!account)return;
    const ticket=++memoryTicket,switched=memoryAccount!==account;memoryAccount=account;
    renderMemoryAccount();
    if(switched){memoryState=null;memoryControls.querySelector('[data-memory-summary]').textContent='';}
    clearConfirm.hidden=true;
    memoryUse.disabled=memoryAuto.disabled=memoryClear.disabled=true;
    try{
      const data=await api('/api/work/memory/settings',{accountId:account});
      if(ticket!==memoryTicket||activeMailAccount()?.id!==account)return;
      updateMemoryPanel(()=>{renderMemoryState(data);memoryStatus.textContent='';});
    }catch(error){
      if(ticket===memoryTicket && activeMailAccount()?.id===account)
        updateMemoryPanel(()=>{memoryStatus.textContent=mailaiSystemMessage(error.message);});
    }
  }
  // A scrollbar also toggles classes on the panel. Reload only on entry;
  // resetting the controls mid-click can move the gift button in WebKit.
  let memoryVisible=false;
  const memoryVisibility=new MutationObserver(()=>{
    const visible=!systemView.classList.contains('hidden') && !memoryPanel.classList.contains('hidden');
    if(visible && (!memoryVisible || memoryAccount!==activeMailAccount()?.id))void loadMemoryState();
    memoryVisible=visible;
  });
  for(const node of [systemView,memoryPanel])memoryVisibility.observe(node,{attributes:true,attributeFilter:['class']});
  for(const control of[memoryUse,memoryAuto])control.onchange=async()=>{
    if(!memoryState||memoryBusy||activeMailAccount()?.id!==memoryAccount)return;
    const account=memoryAccount,previous=memoryState;
    memoryBusy=true;memoryUse.disabled=memoryAuto.disabled=memoryClear.disabled=true;
    try{
      const data=await api('/api/work/memory/settings',{accountId:account,method:'PUT',...post({enabled:memoryUse.checked,auto_analyze:memoryAuto.checked,revision:previous.revision})});
      if(activeMailAccount()?.id!==account)return;renderMemoryState(data);memoryStatus.textContent=w('memorySettingsSaved');
    }catch(error){if(activeMailAccount()?.id===account){renderMemoryState(previous);memoryStatus.textContent=mailaiSystemMessage(error.message);}}
    finally{memoryBusy=false;}
  };
  const clearConfirm=memoryControls.querySelector('[data-memory-clear-confirm]');
  memoryClear.onclick=()=>{clearConfirm.hidden=false;memoryControls.querySelector('[data-memory-clear-no]').focus();};
  memoryControls.querySelector('[data-memory-clear-no]').onclick=()=>{clearConfirm.hidden=true;memoryClear.focus();};
  memoryControls.querySelector('[data-memory-clear-yes]').onclick=async()=>{
    if(!memoryState||memoryBusy||activeMailAccount()?.id!==memoryAccount)return;
    memoryBusy=true;const account=memoryAccount;
    memoryControls.querySelectorAll('button,input').forEach(node=>node.disabled=true);
    try{
      const data=await api('/api/work/memory/clear',{accountId:account,method:'POST',...post({revision:memoryState.revision})});
      if(activeMailAccount()?.id!==account)return;renderMemoryState(data);clearConfirm.hidden=true;memoryStatus.textContent=w('memoriesCleared');
    }catch(error){if(activeMailAccount()?.id===account){renderMemoryState(memoryState);memoryStatus.textContent=mailaiSystemMessage(error.message);}}
    finally{memoryBusy=false;memoryControls.querySelectorAll('[data-memory-clear-confirm] button').forEach(node=>node.disabled=false);}
  };
  document.addEventListener('mailai:language-changed',()=>{
    renderMemoryAccount();
    if(memoryState)renderMemoryState(memoryState);
  });
  // Run only after a completed conversation, while this window remains idle.
  // The server rechecks switches, account, idle sources and generation revision.
  let learnTimer=null,lastInteraction=Date.now();
  for(const name of['pointerdown','keydown','input'])document.addEventListener(name,()=>{lastInteraction=Date.now();},{passive:true});
  const scheduleLearning=event=>{
    clearTimeout(learnTimer);const account=event.detail?.account||activeMailAccount()?.id;
    const attempt=async()=>{
      if(activeMailAccount()?.id!==account)return;
      const remaining=95000-(Date.now()-lastInteraction);
      if(assistantController||remaining>0){learnTimer=setTimeout(attempt,Math.max(1000,remaining));return;}
      try{const data=await api('/api/work/memory/analyze?idle=true',{accountId:account,method:'POST'});if(data.more)learnTimer=setTimeout(attempt,95000);}catch(_){/* User work must never depend on background learning. */}
    };
    learnTimer=setTimeout(attempt,95000);
  };
  document.addEventListener('mailai:assistant-finished',scheduleLearning);
  memoryScheduler=()=>scheduleLearning({detail:{account:activeMailAccount()?.id}});
  setTimeout(()=>scheduleLearning({detail:{}}),1000);

  document.getElementById('work-style-settings').addEventListener('click', async event => {
    const account = activeMailAccount();
    if (!account?.id) return toast(w('chooseAccount'),'warn');
    const trigger = event.currentTarget, dialog = document.createElement('dialog');
    dialog.id = 'work-preferences-dialog'; dialog.className = 'work-dialog work-memory-dialog';
    dialog.setAttribute('aria-labelledby','work-preferences-title');
    dialog.innerHTML = `<form><header><h2 id="work-preferences-title">${esc(w('settingsTitle'))}</h2><button type="button" data-close aria-label="${esc(w('close'))}" data-dialog-close><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9"/></svg></button></header><p class="work-dialog-source">${esc(account.user || account.id)}</p><p>${esc(w('settingsHint'))}</p><label>${esc(w('style'))}<textarea name="style" maxlength="1000" placeholder="${esc(w('stylePlaceholder'))}" disabled></textarea></label><div class="work-memory-edit-actions"><button type="button" data-reload>${esc(w('reload'))}</button>${button('clear','clear')}<button type="submit" disabled>${esc(w('save'))}</button></div><p role="status" data-status>${esc(w('loadingPreferences'))}</p><section class="work-memory-learning"><div class="work-memory-learning-head"><h3>${esc(w('learningTitle'))}</h3><button type="button" data-analyze>${esc(w('analyze'))}</button></div><p>${esc(w('learningHint'))}</p><div data-memory-list></div><footer class="work-memory-pagination"><button type="button" data-page-prev>${esc(w('previous'))}</button><span data-page-label></span><button type="button" data-page-next>${esc(w('next'))}</button></footer></section></form>`;
    document.body.append(dialog);
    window.mountWritingMemory?.(dialog, account);
    const editor=dialog.querySelector('[name="style"]'), status=dialog.querySelector('[data-status]'), submit=dialog.querySelector('[type="submit"]'), clear=dialog.querySelector('[data-work="clear"]'), reload=dialog.querySelector('[data-reload]'), analyze=dialog.querySelector('[data-analyze]'), list=dialog.querySelector('[data-memory-list]');
    let revision=null, baseStyle='', loading=false, busy=false, filter='adopted', offset=0, pageData=null, ticket=0,learningEnabled=true;
    const active=()=>dialog.isConnected&&dialog.open&&activeMailAccount()?.id===account.id;
    const dirty=()=>editor.value!==baseStyle;
    const updateControls=()=>{
      const editing=list.querySelector('[data-memory-editor]:not([hidden])');
      editor.disabled=submit.disabled=clear.disabled=revision===null||loading||busy||Boolean(editing);
      submit.disabled ||= !dirty();clear.disabled ||= !editor.value;
      reload.disabled=loading||busy||Boolean(editing);analyze.disabled=!learningEnabled||loading||busy||dirty()||Boolean(editing);
      dialog.querySelectorAll('[data-memory-action],[data-page-prev],[data-page-next]').forEach(node=>node.disabled=loading||busy||dirty()||Boolean(editing&&!editing.contains(node)));
      dialog.querySelector('[data-page-prev]').disabled ||= offset===0;
      dialog.querySelector('[data-page-next]').disabled ||= !pageData||offset+pageData.items.length>=pageData.total;
    };
    const applyPreferences=data=>{editor.value=data.style;baseStyle=data.style;revision=data.revision;};
    function renderList(data){
      pageData=data;dialog.querySelector('.work-memory-pagination').hidden=data.total<=20;

      list.innerHTML=data.items.length?data.items.map(row=>`<article class="work-memory-item" data-memory-id="${row.id}"><small>${esc(w('kind.'+row.kind))}${row.user_edited?' · '+esc(w('manuallyEdited')):''}</small><p class="work-memory-value">${esc(row.preference)}</p>${row.reason?`<p class="work-memory-reason">${esc(row.reason)}</p>`:''}<details><summary>${esc(w('evidence'))} · ${row.evidence.length}</summary>${row.evidence.length?row.evidence.map(source=>`<blockquote>${esc(source.quote)}<cite>${esc(source.title||w('confirmedInChat'))} · ${esc(source.created_at||'')}</cite></blockquote>`).join(''):`<p>${esc(w('confirmedInChat'))}</p>`}</details><div class="work-memory-item-actions"><button type="button" data-memory-action="edit">${esc(w('edit'))}</button><button type="button" data-memory-action="delete">${esc(w('deleteMemory'))}</button></div><div data-memory-editor hidden><textarea maxlength="300" aria-label="${esc(w('memoryContent'))}">${esc(row.preference)}</textarea><button type="button" data-memory-action="save">${esc(w('saveEdit'))}</button><button type="button" data-memory-action="cancel">${esc(w('cancelEdit'))}</button></div></article>`).join(''):`<p class="work-memory-empty">${esc(w('noSavedMemories'))}</p>`;
      dialog.querySelector('[data-page-label]').textContent=data.total?`${offset+1}–${offset+data.items.length} / ${data.total}`:'0';
      updateControls();
    }
    const loadList=async()=>{
      const request=++ticket;
      const data=await api(`/api/work/memory?status=${filter}&offset=${offset}&limit=20`,{accountId:account.id});
      if(active()&&request===ticket)renderList(data);
    };
    const load=async()=>{
      if(!active()||loading||busy)return;
      loading=true;updateControls();status.textContent=w('loadingPreferences');
      try{
        const [data,settings]=await Promise.all([api('/api/work/preferences',{accountId:account.id}),api('/api/work/memory/settings',{accountId:account.id}),loadList()]);
        if(!active())return;applyPreferences(data);learningEnabled=settings.enabled;status.textContent=learningEnabled?'':w('memoryPaused');
      }catch(error){if(active())status.textContent=mailaiSystemMessage(error.message);}
      finally{loading=false;if(active())updateControls();}
    };
    editor.oninput=()=>{updateControls();status.textContent=dirty()?w('saveBeforeLearning'):'';};
    clear.onclick=()=>{editor.value='';editor.dispatchEvent(new Event('input'));editor.focus();};
    reload.onclick=load;
    dialog.querySelector('[data-close]').onclick=()=>mailaiDismissDialog(dialog);
    dialog.addEventListener('close',()=>{++ticket;dialog.remove();if(trigger.isConnected)trigger.focus({preventScroll:true});if(!memoryPanel.classList.contains('hidden'))loadMemoryState();},{once:true});
    dialog.querySelector('form').onsubmit=async e=>{
      e.preventDefault();if(!active()||revision===null||busy)return;
      busy=true;updateControls();
      try{
        const data=await api('/api/work/preferences',{accountId:account.id,method:'PUT',...post({style:editor.value,revision})});
        if(!active())return;applyPreferences(data);status.textContent=w('preferencesSaved');await loadList();
      }catch(error){if(active())status.textContent=mailaiSystemMessage(error.message);}
      finally{busy=false;if(active())updateControls();}
    };
    analyze.onclick=async()=>{
      if(!active()||busy||dirty())return;
      busy=true;updateControls();status.textContent=w('analyzing');
      try{
        const data=await api('/api/work/memory/analyze',{accountId:account.id,method:'POST'});
        if(!active())return;filter='adopted';offset=0;await loadList();status.textContent=w(data.more?'analysisMore':data.analyzed?'analysisDone':'noNewConversations');analyze.textContent=w(data.more?'continueAnalysis':'analyze');
      }catch(error){if(active())status.textContent=mailaiSystemMessage(error.message);}
      finally{busy=false;if(active())updateControls();}
    };
    for(const [selector,delta]of[['[data-page-prev]',-20],['[data-page-next]',20]])dialog.querySelector(selector).onclick=async()=>{
      if(busy||dirty())return;offset=Math.max(0,offset+delta);
      try{await loadList();}catch(error){if(active())status.textContent=mailaiSystemMessage(error.message);}
    };
    list.onclick=async event=>{
      const control=event.target.closest('[data-memory-action]'),article=control?.closest('[data-memory-id]');
      if(!control||!article||control.disabled||busy||dirty())return;
      const row=pageData.items.find(item=>item.id===Number(article.dataset.memoryId));if(!row)return;
      const editBox=article.querySelector('[data-memory-editor]');
      if(control.dataset.memoryAction==='edit'){editBox.hidden=false;editBox.querySelector('textarea').focus();updateControls();return;}
      if(control.dataset.memoryAction==='cancel'){editBox.hidden=true;updateControls();return;}
      busy=true;updateControls();
      try{
        const op=control.dataset.memoryAction;
        const data=await api(`/api/work/memory/${row.id}`,{accountId:account.id,method:op==='save'?'PUT':'DELETE',...post(op==='save'?{preference:editBox.querySelector('textarea').value,revision:row.revision,pref_revision:revision}:{revision:row.revision,pref_revision:revision})});
        if(!active())return;applyPreferences(data);status.textContent=w(op==='delete'?'memoryDeleted':'memoryUpdated');if(op==='delete'&&pageData.items.length===1&&offset)offset=Math.max(0,offset-20);await loadList();
      }catch(error){if(active())status.textContent=mailaiSystemMessage(error.message);}
      finally{busy=false;if(active())updateControls();}
    };
    dialog.showModal();await load();
  });

  // Compose controls remain separate from generation, so users can check their
  // own text and retain explicit control over whether to use linked sources.
  const panel = document.getElementById('compose-ai-panel');
  const controls = document.createElement('section');
  controls.className = 'work-compose';
  controls.innerHTML = `<label><input type="checkbox" id="work-use-preferences" checked><span data-i18n="work.useStyle">${esc(w('useStyle'))}</span></label><p data-i18n="work.linkedHint">${esc(w('linkedHint'))}</p>${button('review','review')}<div data-work-review role="status"></div>`;
  panel.querySelector('.compose-ai-scroll').append(controls);
  let reviewSnapshot = null;
  const reviewFingerprint = () => JSON.stringify([composeMessageElement().innerText,
    composeAttachments.map(item => [item.filename || item.name || '', item.size || 0, item.sha256 || ''])]);
  const sameFiles = files => files.length === composeAttachments.length && files.every((item,index) => item === composeAttachments[index]);
  const invalidateReview = () => {
    if (!reviewSnapshot) return;
    if (reviewSnapshot.session !== draftSession) { reviewSnapshot = null; return; }
    if (reviewSnapshot.fingerprint !== reviewFingerprint() || !sameFiles(reviewSnapshot.files)) {
      controls.querySelector('[data-work-review]').textContent = w('edited');
      reviewSnapshot = null;
    }
  };
  new MutationObserver(invalidateReview).observe(document.getElementById('compose-body'),{subtree:true,childList:true,characterData:true});
  new MutationObserver(invalidateReview).observe(document.getElementById('compose-attachments'),{subtree:true,childList:true});
  controls.querySelector('[data-work="review"]').onclick = async event => {
    const session = draftSession, account = composeAccountId, id = composeContext.reply_to_email_id;
    const output = controls.querySelector('[data-work-review]'), control = event.currentTarget;
    if (!id) { output.textContent = w('replyOnly'); return; }
    const body = composeMessageElement().innerText;
    const names = composeAttachments.map(item => item.filename || item.name || '');
    const current = () => session === draftSession && !session.canceled && account === composeAccountId && document.body.classList.contains('compose-open');
    const original = reviewFingerprint(), files = [...composeAttachments];
    reviewSnapshot = null;
    control.disabled = true;
    output.textContent = w('reviewing');
    const finish = globalThis.mailaiCompanionWork?.begin();
    try {
      const result = await api('/api/work/review',{accountId:account,method:'POST',...post({email_id:id,body,attachment_names:names,semantic:true})});
      if (!current()) return;
      if (reviewFingerprint() !== original || !sameFiles(files)) { output.textContent = w('edited'); return; }
      reviewSnapshot = {session,fingerprint:original,files};
      output.innerHTML = result.items.length ? result.items.map(item => `<p>${item.question ? `<q>${esc(item.question)}</q><br>` : ''}${esc(mailaiSystemMessage(item.note))}</p>`).join('') : `<p>${esc(result.model_used ? w('noOmissions') : mailaiSystemMessage(result.note || ''))}</p>`;
      output.insertAdjacentHTML('beforeend',`<small>${esc(w('reviewHint'))}</small>`);
      if (result.limited) output.insertAdjacentHTML('beforeend',`<p>${esc(w('limited'))}</p>`);
    } catch (error) { if (current()) output.textContent = mailaiSystemMessage(error.message); }
    finally { finish?.(); control.disabled = false; }
  };
  new MutationObserver(() => {
    if (!document.body.classList.contains('compose-open')) {
      controls.querySelector('[data-work-review]').textContent = '';
      reviewSnapshot = null;
      document.getElementById('work-use-preferences').checked = true;
    }
  }).observe(document.body,{attributes:true,attributeFilter:['class']});
  window.mailaiPrepareFollowup = async (sentId, account) => {
    const active = activeMailAccount()?.id;
    const seed = await api(`/api/work/followups/${Number(sentId)}/prepare`,{accountId:account});
    if (active !== activeMailAccount()?.id) return;
    const opened = await openCompose({...seed,account_id:account});
    if (opened) {
      document.getElementById('compose-ai-instruction').value = w('followupInstruction');
      toggleComposeAiPanel(true);
      window.mailaiSyncComposePersona?.({seed});
    }
  };
  window.mailaiDraftFollowup = async (sentId, account, options = {}) => {
    if (!document.getElementById('todo-center').classList.contains('hidden')) closeTodoCenter?.();
    if (!await openCompose({account_id:account, assistant_review:true, followup:true})) return false;

    const session = draftSession;
    const controller = new AbortController();
    session.followupController = controller;
    const current = () => session === draftSession && !session.canceled && !controller.signal.aborted && document.body.classList.contains('compose-open');
    const request = {accountId:session.accountId, signal:controller.signal};
    const path = `/api/work/followups/${Number(sentId)}`;
    const language = typeof getI18nLanguage === 'function' ? getI18nLanguage() : 'zh-CN';
    const finish = globalThis.mailaiCompanionWork?.begin();
    try {
      const seed = await api(`${path}/prepare`, request);
      if (!current()) return false;
      const {to_addr, cc_addr, subject, in_reply_to, references, original_text} = seed;
      document.getElementById('compose-to').value = to_addr || '';
      document.getElementById('compose-cc').value = cc_addr || '';
      document.getElementById('compose-subject').value = subject || '';
      document.querySelector('.compose-extra-recipients').open = Boolean(cc_addr);
      Object.assign(composeContext, {in_reply_to, references, original_text});
      session.followupSeed = seed;
      if (signatureState.items.some(item => item.id === seed.signature_id)) renderComposeSignature(seed.signature_id);
      session.initialEdit = draftEditingFingerprint();
      document.getElementById('compose-ai-instruction').value = w('followupInstruction');
      refreshComposeAiContext();
      window.mailaiSyncComposePersona?.({session, seed});
      setComposeFollowupStage('writing');

      const draft = await api(`${path}/draft`, {...request, method:'POST', ...post({
        tone:options.tone || 'auto', instruction:options.instruction || '',
        use_work_preferences:options.useWorkPreferences !== false, language,
      })});
      if (!current()) return false;
      document.getElementById('compose-subject').value = draft.subject || subject || '';
      session.followupController = null;
      setComposeFollowupStage('typing');
      typeComposeAiText(composeMessageElement(), draft.draft_body || '', false, () => {
        setComposeFollowupStage(draft.model_used ? 'ready' : 'fallback');
        refreshComposeAiContext();
        queueDraftSave();
        if (draft.note) toast(mailaiSystemMessage(draft.note), draft.model_used ? 'success' : 'info');
      }, draft.message_html);
      return true;
    } catch (error) {
      if (!current()) return false;
      session.followupController = null;
      setComposeFollowupStage('failed');
      composeMessageElement().focus({preventScroll:true});
      toast(mailaiSystemMessage(error.message), 'error');
      return false;
    } finally {
      finish?.();
    }
  };
  window.mailaiOpenWork = async (id, account) => {
    if (account !== activeMailAccount()?.id) return;
    await revealEmailFromSource(id);
    if (account !== activeMailAccount()?.id || Number(selectedEmailDetail?.id) !== Number(id)) return;
    openAssistantForEmail(selectedEmailDetail);
    await askAssistant(w('understandPrompt'), [Number(id)]);
  };
})();
