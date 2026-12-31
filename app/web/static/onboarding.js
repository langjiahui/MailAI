/* Local learning progress contains no account data or credentials. */
(() => {
  const key = 'mailai.onboarding.v2';
  let state = {};
  try { state = JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (_) {}
  if (typeof state !== 'object' || Array.isArray(state)) state = {};
  if (state.aiDone) state.assistantUsed = true;
  const copy = key => mailaiT(key) || MAILAI_UI_COPY[key]?.[0] || '';
  const progress = () => ({mail:!!_systemConfig?.mail?.logged_in, read:!!state.readDone, ai:!!state.assistantUsed, model:ready()});
  const notify = () => document.dispatchEvent(new CustomEvent('mailai:learning-progress'));
  const save = () => { try { localStorage.setItem(key, JSON.stringify(state)); } catch (_) {} notify(); };
  const el = id => document.getElementById(id);
  const ready = () => !!(_systemConfig?.model?.available && _systemConfig?.model?.verified);
  let mailboxRunning = false, aiRunning = false, assistantHistoryChecked = false, busy = false, modelHome, priorFocus;
  const readingTip = el('reading-assistant-tip');

  const card = document.createElement('aside');
  card.className = 'start-card hidden'; mailaiBindUI(card, "@aria-label", () => (mailaiText('快速上手')));
  // Keep the coach mark in the app stacking context so application dialogs
  // (compose, settings, previews) always remain above it and receive clicks.
  (document.getElementById('app') || document.body).append(card);
  const modal = document.createElement('div');
  modal.id = 'start-model'; modal.className = 'start-model hidden';
  modal.innerHTML = `<section class="start-model-panel" role="dialog" aria-modal="true" aria-labelledby="start-model-title"><div class="start-model-head"><header class="dialog-dismiss-heading"><span class="onboarding-step"><span data-i18n="ui.8b17d932e60d">设置小邮 · 可稍后完成</span></span><button id="start-model-close" type="button" aria-label="关闭" data-i18n-aria="dlg.close" data-dialog-close>${desktopIcon('close')}</button></header><h2 id="start-model-title"><span data-i18n="ui.aa3a10fddb9f">为小邮连接 AI 模型</span></h2><p><span data-i18n="ui.91b6c88a8772">邮箱和模型分别配置。启用后，小邮可多步查证邮件与附件、调用技能生成 PPT/PDF/Excel 与图表、创建持续任务并辅助写信。</span></p></div><div class="start-model-body"><details><summary><span data-i18n="ui.6e48e41be7f4">没有 API Key？</span></summary><p><span data-i18n="ui.b04994f584b9">API Key 是模型服务的访问密钥，与邮箱授权码不同。请向企业管理员获取服务地址、模型名称和 API Key，或从所选模型服务商获取。</span></p></details><div id="start-model-form"></div><p class="start-model-privacy"><span data-i18n="learn.modelPrivacy">启用后，邮件自动分析、小邮问答和空闲记忆整理会按任务将所需内容发送至当前模型服务，可在设置中调整。验证连接会发送测试请求，可能产生服务费用。</span></p></div><footer class="start-model-footer"><div id="start-model-result" class="start-model-result" data-state="idle" role="status" aria-live="polite" aria-atomic="true" tabindex="-1"><span class="start-model-result-icon" aria-hidden="true"></span><div><strong id="start-model-result-title"></strong><p id="start-model-result-detail"></p><p id="start-model-result-help" hidden></p></div></div><div class="start-actions"><button id="start-enable" class="action-btn action-primary"><span data-i18n="ui.4e634e80bcff">验证并启用</span></button><button id="start-model-later" class="btn-ghost"><span data-i18n="ui.17c7b357d97f">稍后设置，进入邮箱</span></button></div></footer></section>`;
  document.body.append(modal);

  function modelResult(phase, message) {
    const result = el('start-model-result');
    result.dataset.state = phase;
    result.setAttribute('role', phase === 'error' ? 'alert' : 'status');
    result.setAttribute('aria-live', phase === 'error' ? 'assertive' : 'polite');
    result.querySelector('.start-model-result-icon').innerHTML = desktopIcon({idle:'info', loading:'running', error:'warning', success:'complete'}[phase]);
    const titles = {idle:() => mailaiText('模型连接'), loading:() => mailaiText('正在验证模型连接…'),
      error:() => mailaiText('连接验证失败'), success:() => mailaiText('连接成功，小邮已就绪。')};
    mailaiBindUI(el('start-model-result-title'), 'textContent', titles[phase]);
    mailaiBindUI(el('start-model-result-detail'), 'textContent', () => mailaiSystemMessage(
      typeof message === 'function' ? message() : message || ''));
    const help = el('start-model-result-help');
    help.hidden = phase !== 'error';
    mailaiBindUI(help, 'textContent', () => phase === 'error' ? (/401|API Key 无效/i.test(String(message))
      ? mailaiText('请检查 API Key 是否正确，并确认它属于当前服务地址。')
      : mailaiText('请检查服务地址、模型名称和 API Key，修改后重新验证。')) : '');
    if (phase === 'error') {
      result.focus({preventScroll:true});
      result.scrollIntoView({block:'nearest'});
    }
  }

  function clearHighlight() { document.querySelectorAll('.start-highlight').forEach(n => n.classList.remove('start-highlight')); }
  function hideCard() { clearHighlight(); card.classList.add('hidden'); }
  function show(title, text, primary, action, secondary = mailaiText('稍后')) {
    card.replaceChildren();
    delete card.dataset.invite;
    const brand = document.createElement('small'); mailaiBindUI(brand, "textContent", () => (mailaiText('MailAI · 和小邮一起上手')));
    const h = document.createElement('h3'); h.textContent = title;
    const p = document.createElement('p'); p.textContent = text;
    const actions = document.createElement('div'); actions.className = 'start-actions';
    const button = document.createElement('button'); button.className = 'action-btn action-primary'; button.textContent = primary; button.onclick = () => action(button);
    const later = document.createElement('button'); later.className = 'btn-ghost'; later.textContent = secondary;
    later.onclick = () => { mailboxRunning = aiRunning = false; state.deferred = true; save(); hideCard(); };
    actions.append(button, later);
    const help = document.createElement('button'); help.type = 'button'; help.className = 'start-guide-link';
    mailaiBindUI(help, 'textContent', () => copy('learn.library'));
    help.onclick = () => { hideCard(); showSystemView('guide'); };
    card.append(brand, h, p, actions, help); card.classList.remove('hidden');
  }

  function welcomeMessage() {
    const account = activeMailAccount?.();
    if (account?.sync_pausing) return copy('first.pausing');
    if (canResumeMailboxHistory(account)) return copy('first.guideResume');
    if (account?.sync_status === 'running') {
      if (account.sync_operation === 'poll') return copy('first.polling');
      return copy('first.guideRunning');
    }
    if (['failed','interrupted'].includes(account?.sync_status)) return copy('first.guideError');
    if (account?.sync_status === 'canceled') return copy('first.guidePaused');
    if (account?.sync_status === 'completed' && ['fetch_all','sync_folders'].includes(account.sync_operation))
      return copy(account.sync_folder_omitted || account.sync_deferred_count ? 'first.partial' : 'first.guideDone');
    return ready() ? window.mailaiInbox.text('welcome') : copy('first.guideWelcome');
  }
  function inviteMailbox() {
    if (state.mailboxDone || state.deferred) return inviteAi();
    show(mailaiText('邮箱已连接'), welcomeMessage(), state.mailboxStep || state.mailboxRunning ? mailaiText('继续引导') : mailaiText('开始引导'), () => {
      hideSystemView(); mailboxRunning = state.mailboxRunning = true; state.deferred = false; save(); mailboxStep();
    });
    card.dataset.invite = 'mailbox';
    card.querySelector('p').setAttribute('role','status');
  }
  function finishMailbox() {
    state.mailboxDone = true; state.mailboxStep = 0; mailboxRunning = state.mailboxRunning = false; save(); hideCard();
    if (ready()) inviteAi();
  }
  function mailboxStep() {
    clearHighlight();
    const n = state.mailboxStep || 0;
    if (n === 0) {
      el('folder-nav')?.classList.add('start-highlight');
      show(mailaiText('1 / 3 · 认识工作台'), window.mailaiInbox.text('tour'), mailaiText('下一步'), () => { state.mailboxStep = 1; save(); mailboxStep(); });
    } else if (n === 1) {
      el('email-list')?.classList.add('start-highlight');
      show(mailaiText('2 / 3 · 打开一封邮件'), '', '', () => {
        if (!el('email-list')?.querySelector('.email-item')) return finishMailbox();
        if (!selectedEmailDetail) return toast(mailaiText('请先打开一封邮件'), 'warn');
        state.mailboxStep = 2; save(); mailboxStep();
      });
      syncChanged();
    } else {
      el('reading-pane')?.classList.add('start-highlight');
      show(mailaiText('3 / 3 · 看懂邮件内容'), window.mailaiInbox.text(ready()?'discover':'begin'), mailaiText('完成邮箱引导'), finishMailbox);
    }
  }
  // Keep the actual controls (and keyboard focus) while the list changes.
  function syncChanged() {
    if (card.classList.contains('hidden')) return;
    const p = card.querySelector('p');
    if (card.dataset.invite === 'mailbox') {
      const text = welcomeMessage();
      if (p.textContent !== text) p.textContent = text;
      return;
    }
    if (!mailboxRunning || state.mailboxStep !== 1) return;
    const hasMail = !!el('email-list')?.querySelector('.email-item');
    const account = activeMailAccount(), status = account?.sync_status;
    const message = hasMail ? mailaiText('点击列表中任意邮件，再继续查看阅读区。')
      : account?.sync_pausing || canResumeMailboxHistory(account) || status === 'canceled' ? welcomeMessage()
      : status === 'running' ? mailaiText('邮件正在后台同步，出现后即可打开。你也可以先完成邮箱引导。')
      : ['failed', 'interrupted'].includes(status) ? copy('first.guideError')
      : mailaiText('邮箱当前没有可供演示的邮件。收到邮件后仍可正常阅读。');
    const button = card.querySelector('.action-primary');
    p.setAttribute('role','status');
    if (p.textContent !== message) p.textContent = message;
    const label = hasMail ? mailaiText('已打开，继续') : mailaiText('完成邮箱引导');
    if (button.textContent !== label) button.textContent = label;
  }
  new MutationObserver(syncChanged).observe(el('email-list'), {childList:true, subtree:true});
  document.addEventListener('mailai:language-changed', syncChanged);
  function inviteAi() {
    readingTip.hidden = !(assistantHistoryChecked && state.mailboxDone && !state.aiDone &&
      !state.deferred && _systemConfig?.mail?.logged_in && ready() && selectedEmailDetail &&
      !String(selectedEmailDetail.summary ?? '').trim());
  }
  el('reading-assistant-try').onclick = async ({currentTarget:button}) => {
    if (readingTip.hidden || !selectedEmailDetail) return;
    if (aiRunning || el('assistant-send')?.disabled) return;
    aiRunning = true;
    button.disabled = true;
    openAssistant();
    try { await askAssistant(mailaiText('请总结当前邮件的重点和待办。'), [selectedEmailId]); }
    finally { aiRunning = false; button.disabled = false; }
  };
  el('reading-assistant-dismiss').onclick = () => {
    state.deferred = true;
    save();
    inviteAi();
    el('assistant-orb').focus({preventScroll:true});
  };

  const historyLookups=new Map();
  async function hasAssistantHistory() {
    const owner=activeMailAccount()?.id;
    if (!owner) return false;
    if (!historyLookups.has(owner)) {
      const lookup=api('/api/assistant/conversations?limit=10',{accountId:owner})
        .then(items=>Array.isArray(items) && items.some(item=>Number(item.message_count) >= 2))
        .catch(()=>false).finally(()=>historyLookups.delete(owner));
      historyLookups.set(owner,lookup);
    }
    return historyLookups.get(owner);
  }

  function closeModel() {
    if (busy) return;
    if (modelHome) { modelHome.replaceWith(el('model-config-form')); modelHome = null; }
    modal.classList.add('hidden'); priorFocus?.focus();
    if (mailboxRunning) mailboxStep(); else if (_systemConfig?.mail?.logged_in) inviteMailbox();
  }
  function openModel() {
    if (!modal.classList.contains('hidden')) return;
    hideCard(); priorFocus = document.activeElement;
    const form = el('model-config-form'); modelHome = document.createComment('model form home');
    form.before(modelHome); el('start-model-form').append(form);
    modelResult('idle', () => ready() ? mailaiText('当前模型已经过验证。') : _systemConfig?.model?.available ? mailaiText('已保存模型配置，请验证当前连接。') : mailaiText('填写模型服务信息后，验证并启用。'));
    modal.classList.remove('hidden'); el('model-provider').focus();
  }
  el('start-model-later').onclick = el('start-model-close').onclick = closeModel;
  el('start-enable').onclick = async () => {
    const form = el('model-config-form'); if (!form.reportValidity() || busy) return;
    busy = true; el('start-enable').disabled = true; el('start-model-later').disabled = el('start-model-close').disabled = true;
    const controls = [...form.elements]; controls.forEach(n => n.disabled = true);
    modelResult('loading', () => mailaiText('请稍候，正在检查当前服务地址和模型。'));
    try {
      const payload = modelFormPayload();
      const options = {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)};
      const result = await api('/api/system/model/test', options);
      if (!result.ok) throw new Error(result.message || mailaiText('连接失败，请检查服务地址、模型名称和 API Key'));
      const vision = result.multimodal;
      if (vision?.checked && !vision.supported && !vision.text_only) throw new Error(vision.message || mailaiT('model.visionFailed'));
      await api('/api/system/model', options); await loadSystemConfig();
      modelResult('success', () => mailaiText('连接成功，小邮已就绪。')); toast(vision?.text_only ? mailaiT('model.visionTextOnly') : mailaiText('连接成功，小邮已就绪'), vision?.text_only ? 'warn' : 'success');
      busy = false; closeModel(); refreshAssistant();
    } catch (error) { modelResult('error', error.message || mailaiText('连接失败，请检查服务地址、模型名称和 API Key')); }
    finally { busy = false; controls.forEach(n => n.disabled = false); el('start-enable').disabled = false; el('start-model-later').disabled = el('start-model-close').disabled = false; }
  };
  modal.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); closeModel(); }
    if (event.key !== 'Tab') return;
    const items = [...modal.querySelectorAll('button,input,select,textarea,summary')].filter(n => !n.disabled && n.getClientRects().length);
    const first = items[0], last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  });

  function refreshAssistant() {
    const enabled = ready(); let note = el('start-assistant');
    if (!note) {
      note = document.createElement('form');
      note.id='start-assistant';
      note.innerHTML='<input type="search" maxlength="300" data-i18n-aria="inboxUx.search" data-i18n-placeholder="inboxUx.search" autocomplete="off">' +
        `<button type="submit" data-i18n-aria="inboxUx.localtip" data-i18n-title="inboxUx.localtip">${desktopIcon('search')}</button>` +
        '<button type="button" data-i18n="inboxUx.now"></button>';
      const field=note.querySelector('input');
      note.onsubmit=event=>{
        event.preventDefault();
        const query=field.value.trim();
        if(!query)return field.focus();
        if(query.startsWith('/') && window.mailaiSkills?.command(query))return;
        if(window.mailaiWatches?.command(query))return;
        closeAssistant();
        const target=el('global-search');
        target.value=query;
        runGlobalSearch({immediate:true});
        target.focus();
      };
      note.lastElementChild.onclick=()=>openTodoCenter();
      el('assistant-form').before(note);
      applyI18n(note);
      // An explicit skill uses the existing editor and server-side skill checks.
      new MutationObserver(refreshAssistant).observe(el('skill-selection'),{attributes:true,attributeFilter:['hidden']});
    }
    const owner=activeMailAccount()?.id || '';
    if(note.dataset.owner!==owner){note.querySelector('input').value='';note.dataset.owner=owner;}
    const local = !enabled && el('skill-selection').hidden;
    note.classList.toggle('hidden', !local);
    el('assistant-panel').classList.toggle('local-assistant', !enabled);
    el('assistant-form').classList.toggle('hidden', local);
    window.mailaiRuns?.setMailTools();
    el('assistant-messages').classList.remove('hidden');
    mailaiBindUI(el('assistant-orb'), "title", () => mailaiText('打开小邮'));
  }
  let onboardingRevision=0;
  function disconnected(cfg) {
    onboardingRevision++;
    readingTip.hidden = true;
    const returning = state.connected || cfg.accounts?.length;
    mailaiBindUI(el('onboarding-title'), "textContent", () => (returning ? mailaiText('重新连接邮箱') : mailaiText('欢迎使用 MailAI')));
    mailboxRunning = false; hideCard();
  }
  async function connected(fresh) {
    // On reinstall, existing mailboxes skip the tour. Explicit unfinished
    // steps survive a reload even if the user previously explored offline.
    if (!fresh && !state.connected && !state.mailboxStep && !state.mailboxStarted) state.mailboxDone = true;
    state.connected = true;
    delete state.browsed;
    if (fresh && !state.mailboxDone) state.mailboxStarted = true;
    save(); refreshAssistant();
    const ticket=++onboardingRevision;
    const owner=activeMailAccount()?.id;
    assistantHistoryChecked=false;
    if (!state.aiDone && ready()) {
      // Mail and local import controls render before looking up returning users.
      await new Promise(resolve=>window.requestIdleCallback
        ? window.requestIdleCallback(()=>resolve(),{timeout:800}) : setTimeout(resolve,80));
      if (ticket!==onboardingRevision || owner!==activeMailAccount()?.id) return;
    }
    // Reinstalling can reset WebView storage while retaining the mailbox DB.
    // Conversation history is stronger evidence than a local tutorial flag.
    const returning=!state.aiDone && ready() && await hasAssistantHistory();
    if (ticket!==onboardingRevision || owner!==activeMailAccount()?.id) return;
    if (returning) {
      state.aiDone = state.assistantUsed = true; aiRunning = false; save(); hideCard();
    }
    assistantHistoryChecked = true;
    inviteMailbox();
  }
  el('onboarding-later').onclick = () => {
    window.mailaiStart.leave();
    show(mailaiText('尚未连接邮箱'), mailaiText('连接邮箱后即可同步邮件并启用四层安全检测；小邮 Agent 工作台与模型服务可稍后按需配置，你也可以先在设置中浏览功能。'), mailaiText('连接邮箱'), () => window.mailaiStart.welcome(_systemConfig));
    card.querySelector('.action-primary').focus();
  };
  document.querySelectorAll('[data-learn-step] .help-step-number').forEach(number => {
    number.insertAdjacentHTML('beforeend', desktopIcon('check'));
  });
  const replay = document.createElement('button'); replay.className = 'guide-replay-action'; replay.type = 'button';
  replay.innerHTML = `${desktopIcon('refresh')}<span data-i18n="guide.replay">重新体验引导</span>`;
  replay.onclick = () => { state.mailboxDone = state.aiDone = state.deferred = false; state.mailboxStep = 0; save(); if (!_systemConfig?.mail?.logged_in) return window.mailaiStart.welcome(_systemConfig); hideSystemView(); mailboxRunning = true; mailboxStep(); };
  document.querySelector('[data-system-panel="guide"] .guide-intro-actions').append(replay);
  applyI18n(replay);
  window.mailOnboarding = {openModel, refreshAssistant, disconnected, connected, progress, syncChanged, opened: () => {
    if (!state.readDone) { state.readDone = true; save(); }
    inviteAi();
  }, configChanged: () => setTimeout(() => { refreshAssistant(); inviteAi(); syncChanged(); notify(); }, 0), answered: () => {
    const guided = aiRunning; state.aiDone = true; state.assistantUsed = true; aiRunning = false; save();
    if (state.mailboxDone) hideCard();
    inviteAi();
    if (guided) toast(mailaiText('准备好了，开始处理邮件吧'), 'success');
    notify();
  }};
})();
