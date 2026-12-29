/* Focused workspaces: retain existing operations and move their entry points. */
(() => {
  const center = document.getElementById('attachment-center'), grid = document.getElementById('attachment-grid');
  const switcher = document.createElement('div'); switcher.className='attachment-view-switch'; switcher.setAttribute('role','group'); mailaiBindUI(switcher, "@aria-label", () => (mailaiText('附件显示方式')));
  switcher.innerHTML="<button type=\"button\" data-file-view=\"cards\"><span data-i18n=\"ui.fb5640f8e12e\">卡片</span></button><button type=\"button\" data-file-view=\"list\"><span data-i18n=\"ui.a92bf42ee499\">紧凑列表</span></button>";
  const filters=document.getElementById('attachment-type-filters'), bar=document.createElement('div');bar.className='attachment-view-bar';filters.before(bar);bar.append(filters,switcher);
  function fileView(view, save=false) {
    const top=grid.childElementCount ? grid.scrollTop : 0;
    center.dataset.fileView=view==='list'?'list':'cards';
    switcher.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.fileView===center.dataset.fileView)));
    if (top) grid.scrollTop=top;
    if(save) try { localStorage.setItem('mailai.attachments.view.v1',center.dataset.fileView); } catch {}
  }
  const columns=document.createElement('div');columns.className='attachment-list-columns';columns.setAttribute('aria-hidden','true');
  columns.innerHTML="<div><span><span data-i18n=\"ui.273c65ddc3f1\">文件名称</span></span><span><span data-i18n=\"ui.dff425d08a89\">来源邮件</span></span><span><span data-i18n=\"ui.50db7447b966\">大小</span></span><span><span data-i18n=\"ui.6b14580ef1bc\">邮件时间</span></span></div><span><span data-i18n=\"ui.ed31fbb483ee\">操作</span></span>";grid.before(columns);
  let saved;try{saved=localStorage.getItem('mailai.attachments.view.v1')}catch{}
  fileView(saved || 'list');
  switcher.onclick=e=>{const b=e.target.closest('[data-file-view]');if(b)fileView(b.dataset.fileView,true)};
  document.getElementById('attachment-hide-inactive')?.addEventListener('change', () => { if (typeof renderAttachmentCenter === 'function') renderAttachmentCenter(); });

  // Layered Escape close for Contact Editor, Contact Center, Attachment Center, and Todo Center.
  document.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented || event.key !== 'Escape') return;
    if (document.querySelector('dialog[open]')) return;
    const visible = id => { const node = document.getElementById(id); return node && !node.classList.contains('hidden'); };
    if (visible('correspondence-drawer') || visible('feedback-modal') || visible('digest-email-drawer') || visible('digest-modal')) return;
    if (visible('contact-editor')) {
      event.preventDefault();
      if (window.mailaiContactEditor?.collapse()) return;
      if (typeof closeContactEditor === 'function') closeContactEditor();
      return;
    }
    if (visible('contact-center')) {
      event.preventDefault();
      if (typeof closeContactCenter === 'function') closeContactCenter();
      document.getElementById('btn-contacts')?.focus({ preventScroll: true });
      return;
    }
    if (visible('attachment-center')) {
      event.preventDefault();
      if (typeof closeAttachmentCenter === 'function') closeAttachmentCenter();
      document.getElementById('btn-attachments')?.focus({ preventScroll: true });
      return;
    }
    if (visible('todo-center')) {
      event.preventDefault();
      if (typeof closeTodoCenter === 'function') closeTodoCenter();
      return;
    }
    const target = event.target;
    const editing = target instanceof HTMLElement && (target.matches('input,textarea,select,[contenteditable="true"]') || !!target.closest('[contenteditable="true"]'));
    if (editing || document.querySelector('.compose-modal:not(.hidden), .modal:not(.hidden), .drawer:not(.hidden), #task-center:not(.hidden), .top-menu-popover:not(.hidden)')) return;
    if (visible('system-view') && typeof hideSystemView === 'function') {
      event.preventDefault();
      hideSystemView();
      return;
    }
    if (visible('dashboard-view') && typeof hideDashboard === 'function') {
      event.preventDefault();
      hideDashboard();
      return;
    }
    if (visible('rules-view') && typeof hideRulesView === 'function') {
      event.preventDefault();
      hideRulesView();
    }
  });
  document.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || !document.body.classList.contains('compose-open')) return;
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key === 'Enter') {
      if (document.querySelector('dialog[open], .compose-subdialog:not(.hidden), #contact-suggestions:not(.hidden), #contact-center:not(.hidden)')) return;
      if (document.body.classList.contains('productivity-compose-minimized')) return;
      if (mailaiReplyGuard.blocked()) { event.preventDefault(); return; }
      const sendBtn = document.getElementById('btn-send-mail');
      if (sendBtn && !sendBtn.disabled) { event.preventDefault(); sendBtn.click(); }
    }
  });

  const todo=document.getElementById('todo-center'), list=document.getElementById('todo-list');
  const tabs=document.createElement('nav');tabs.className='todo-view-tabs';mailaiBindUI(tabs, "@aria-label", () => (mailaiText('待办视图')));
  const names={get all() { return mailaiText('全部待办'); },get insights() { return mailaiText('待确认建议'); },get today() { return mailaiText('今天'); },get overdue() { return mailaiText('已逾期'); },get later() { return mailaiText('以后'); },get unplanned() { return mailaiText('未安排'); },get followups() { return mailaiText('发信跟进'); }};
  tabs.innerHTML=Object.entries(names).map(([key,label])=>`<button type="button" data-todo-view="${key}" aria-pressed="${key==='all'}"><span>${label}</span><small></small></button>`).join('');
  todo.querySelector('.todo-center-tools').before(tabs);
  const noticeButton=document.getElementById('btn-task-notices');noticeButton.setAttribute('aria-pressed','false');
  let view='all';
  function group(item) {
    const dates=[item.deadline,item.remind_at].filter(Boolean).map(d=>String(d).slice(0,10)).sort();
    if(!dates.length)return 'unplanned';const now=localDateKey();return dates[0]<now?'overdue':dates[0]===now?'today':'later';
  }
  window.mailaiTodoEmpty=()=>{
    const titles={get all() { return mailaiText('还没有待办事项'); },get today() { return mailaiText('今天没有待办'); },get overdue() { return mailaiText('没有逾期待办'); },get later() { return mailaiText('没有安排以后的待办'); },get unplanned() { return mailaiText('没有未安排的待办'); },get followups() { return mailaiText('暂无待跟进的已发送邮件'); }};
    return `<div class="todo-empty-state">${todoIcon(view==='followups'?'sent':'check')}<b>${titles[view] || titles.all}</b><p>${view==='all'?mailaiText('可以从邮件中添加待办，再设置截止时间与提醒。'):view==='followups'?mailaiText('写信时在“发送安排”中设置未回复提醒，或打开已发送邮件点击“安排跟进”，这里会自动汇总并在到期时提示一键催办。'):mailaiText('其他任务可在全部待办中查看。')}</p>${view==='all'||view==='followups'?'':"<button type=\"button\" data-todo-empty-all><span data-i18n=\"ui.0f1f3c58fd43\">查看全部待办</span></button>"}</div>`;
  };
  list.addEventListener('click',e=>{if(e.target.closest('[data-todo-empty-all]'))window.mailaiTodoTab('all')});
  window.mailaiTodoCurrentView=()=>view;
  window.mailaiTodoMatches=item=>view==='all'||view==='reminders'||view==='followups'||(item.status!=='done'&&group(item)===view);
  window.mailaiTodoCounts=()=>{
    const followupRows=Array.isArray(window.mailaiFollowupRows)?window.mailaiFollowupRows:[];
    for(const [key,label] of Object.entries(names)){
      const count=key==='insights' ? (window.todoInsights?.count() ?? '–') : key==='followups'
        ? followupRows.filter(r=>r.state==='scheduled').length
        : todoCenterRows.filter(r=>r.status!=='done'&&(key==='all'||group(r)===key)).length;
      // An insights response can arrive while a tab is pressed. Keep both
      // pointer targets attached so the browser still dispatches the click.
      const button=tabs.querySelector(`[data-todo-view="${key}"]`);
      const title=button.querySelector('span'),badge=button.querySelector('small');
      if(title.textContent!==label)title.textContent=label;
      if(badge.textContent!==String(count))badge.textContent=count;
    }
    syncTodoTabUnderline(true);
  };
  function revealTodoTab() {
    if(tabs.scrollWidth<=tabs.clientWidth)return;
    const current=tabs.querySelector('[aria-pressed=true]');
    if(current)current.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  new ResizeObserver(revealTodoTab).observe(tabs);
  let syncTodoTabUnderline = () => {};
  const tabGlideBound = new WeakSet();
  const tabGlideHistory = new Map();
  function bindTabGlide(nav, { activeSelector, mode = 'pill', key = '' } = {}) {
    if (!nav || tabGlideBound.has(nav)) return () => {};
    tabGlideBound.add(nav);
    nav.classList.add('has-tab-glide');
    nav.dataset.tabGlide = mode;
    const glide = document.createElement('span');
    glide.className = 'mailai-tab-glide';
    glide.setAttribute('aria-hidden', 'true');
    nav.prepend(glide);
    let ready = false, lastActive = null, lastTop = null, lastNavWidth = 0, lastNavHeight = 0, frame = 0, pendingInstant = false;
    const measure = active => {
      if (mode === 'underline') {
        const style = getComputedStyle(glide);
        const thickness = parseFloat(style.height) || 3;
        const insetBottom = parseFloat(style.getPropertyValue('--tab-glide-inset-bottom')) || 0;
        return { left: active.offsetLeft, top: active.offsetTop + active.offsetHeight - thickness - insetBottom, width: active.offsetWidth, height: thickness };
      }
      return { left: active.offsetLeft, top: active.offsetTop, width: active.offsetWidth, height: active.offsetHeight };
    };
    const applyRect = rect => {
      glide.style.width = `${rect.width}px`;
      if (mode !== 'underline') glide.style.height = `${rect.height}px`;
      glide.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
    };
    const sync = (instant = false) => {
      if (!nav.isConnected) { cleanup(); return; }
      if (!glide.isConnected) nav.prepend(glide);
      const active = nav.querySelector(activeSelector);
      if (!active || !active.offsetWidth || !nav.offsetWidth) {
        if (glide.style.opacity !== '0') glide.style.opacity = '0';
        if (nav.classList.contains('is-glide-ready')) nav.classList.remove('is-glide-ready');
        ready = false;
        lastActive = null;
        lastTop = null;
        return;
      }
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.perfTier === 'low' || document.documentElement.classList.contains('windows-performance');
      const next = measure(active);
      const prev = !ready && key ? tabGlideHistory.get(key) : null;
      const canHandOff = Boolean(prev && !reduced && typeof glide.animate === 'function' && Date.now() - prev.ts < 800 && Math.abs(next.top - prev.top) <= 4 && (Math.abs(next.left - prev.left) > 1 || Math.abs(next.width - prev.width) > 1));
      if (canHandOff) {
        glide.style.transition = 'none';
        applyRect(next);
        glide.style.opacity = '1';
        if (!nav.classList.contains('is-glide-ready')) nav.classList.add('is-glide-ready');
        void glide.offsetWidth;
        glide.style.removeProperty('transition');
        const from = { transform: `translate3d(${prev.left}px, ${prev.top}px, 0)`, width: `${prev.width}px` };
        const to = { transform: `translate3d(${next.left}px, ${next.top}px, 0)`, width: `${next.width}px` };
        if (mode !== 'underline') { from.height = `${prev.height}px`; to.height = `${next.height}px`; }
        glide.animate([from, to], { duration: 220, easing: 'cubic-bezier(.22, 1, .36, 1)' });
      } else {
        const activeChanged = lastActive !== null && active !== lastActive;
        const rowChanged = lastTop !== null && Math.abs(next.top - lastTop) > 4;
        const animating = Boolean(glide.getAnimations?.().length);
        const snap = !ready || rowChanged || reduced || (!activeChanged && instant && !animating);
        if (snap) glide.style.transition = 'none';
        applyRect(next);
        if (glide.style.opacity !== '1') glide.style.opacity = '1';
        if (!nav.classList.contains('is-glide-ready')) nav.classList.add('is-glide-ready');
        if (snap) {
          void glide.offsetWidth;
          glide.style.removeProperty('transition');
        }
      }
      if (key) tabGlideHistory.set(key, { ...next, ts: Date.now() });
      ready = true;
      lastActive = active;
      lastTop = next.top;
    };
    const schedule = (instant = false) => {
      pendingInstant = pendingInstant || instant;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        const snap = pendingInstant;
        frame = 0;
        pendingInstant = false;
        sync(snap);
      });
    };
    const mo = new MutationObserver(records => {
      const relevant = records.some(r => {
        if (r.target === glide) return false;
        if (r.type === 'attributes') return r.target !== nav;
        return [...r.addedNodes, ...r.removedNodes].some(n => n !== glide);
      });
      if (relevant) schedule(false);
    });
    mo.observe(nav, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'aria-pressed', 'aria-selected'] });
    const ro = new ResizeObserver(() => {
      if (!nav.isConnected) { cleanup(); return; }
      if (nav.clientWidth !== lastNavWidth || nav.clientHeight !== lastNavHeight) {
        lastNavWidth = nav.clientWidth;
        lastNavHeight = nav.clientHeight;
        schedule(true);
      }
    });
    ro.observe(nav);
    const onLang = () => schedule(true);
    document.addEventListener('mailai:language-changed', onLang);
    function cleanup() {
      mo.disconnect();
      ro.disconnect();
      document.removeEventListener('mailai:language-changed', onLang);
    }
    schedule(true);
    return schedule;
  }
  window.mailaiBindTabGlide = bindTabGlide;
  syncTodoTabUnderline = bindTabGlide(tabs, { activeSelector: '[data-todo-view][aria-pressed="true"]', mode: 'underline', key: 'todo-view-tabs' });
  bindTabGlide(document.querySelector('#todo-center .todo-view-switch'), { activeSelector: 'button[aria-pressed="true"]', mode: 'pill', key: 'todo-view-switch' });
  bindTabGlide(document.querySelector('#digest-modal .digest-mode-tabs'), { activeSelector: 'button.is-active, button[aria-selected="true"]', mode: 'pill', key: 'digest-mode-tabs' });
  bindTabGlide(document.querySelector('#digest-modal .periodic-view-switch'), { activeSelector: 'button.is-active', mode: 'pill', key: 'periodic-view-switch' });
  bindTabGlide(document.querySelector('#triage-rules-modal .triage-tabs'), { activeSelector: 'button.is-active, button[aria-selected="true"]', mode: 'pill', key: 'triage-tabs' });
  bindTabGlide(document.querySelector('#secretary-briefing .secretary-focus'), { activeSelector: 'button[aria-pressed="true"]', mode: 'tonal', key: 'secretary-focus' });
  bindTabGlide(document.querySelector('#system-view [data-system-panel="guide"] .help-categories'), { activeSelector: 'button[aria-pressed="true"]', mode: 'tonal', key: 'help-categories' });
  bindTabGlide(document.querySelector('#attachment-center .attachment-type-filters'), { activeSelector: 'button.active', mode: 'tonal', key: 'attachment-type-filters' });
  const dynamicGlideRules = [
    { host: '#outcome-library', selector: 'nav', activeSelector: 'button[aria-pressed="true"]', mode: 'tonal', key: 'outcome-nav' },
    { host: '#productivity-dialog', selector: '.productivity-tabs', activeSelector: 'button[aria-selected="true"], button[aria-pressed="true"]', mode: 'tonal', key: 'productivity-tabs' },
    { host: '#productivity-dialog', selector: '.diff-mode-toggle', activeSelector: 'button[aria-pressed="true"]', mode: 'tonal', keyOf: el => el.querySelector('[data-diff-view]') ? 'diff-view-toggle' : 'diff-mode-toggle' },
    { host: '#mail-tags-dialog', selector: '.mail-tags-tabs', activeSelector: '[role="tab"][aria-selected="true"]', mode: 'underline', key: 'mail-tags-tabs' },
    { host: '#companion-growth-dialog', selector: '.pet-primary-nav', activeSelector: 'button[aria-pressed="true"]', mode: 'underline', key: 'pet-primary-nav', guard: host => host.hasAttribute('data-pet-space') },
    { host: '#companion-growth-dialog', selector: '.pet-tabs .pet-task-nav', activeSelector: 'button[aria-pressed="true"]', mode: 'pill', key: 'pet-task-nav', guard: host => host.hasAttribute('data-pet-space') },
    { host: '#companion-growth-dialog', selector: '.pet-stage-routes', activeSelector: 'button[aria-pressed="true"]', mode: 'pill', key: 'pet-stage-routes' },
    { host: '#companion-growth-dialog', selector: '.pet-shop-filters', activeSelector: 'button[aria-pressed="true"]', mode: 'tonal', key: 'pet-shop-filters', guard: host => host.hasAttribute('data-pet-space') },
  ];
  const observedDynamicHosts = new WeakSet();
  const scanDynamicHost = (hostEl, rules) => {
    for (const rule of rules) {
      if (rule.guard && !rule.guard(hostEl)) continue;
      hostEl.querySelectorAll(rule.selector).forEach(el => {
        bindTabGlide(el, { activeSelector: rule.activeSelector, mode: rule.mode, key: rule.keyOf ? rule.keyOf(el) : rule.key });
      });
    }
  };
  const attachDynamicHosts = () => {
    const byHost = new Map();
    for (const rule of dynamicGlideRules) {
      if (!byHost.has(rule.host)) byHost.set(rule.host, []);
      byHost.get(rule.host).push(rule);
    }
    for (const [hostSel, rules] of byHost.entries()) {
      const hostEl = document.querySelector(hostSel);
      if (!hostEl || observedDynamicHosts.has(hostEl)) continue;
      observedDynamicHosts.add(hostEl);
      scanDynamicHost(hostEl, rules);
      new MutationObserver(() => scanDynamicHost(hostEl, rules)).observe(hostEl, { childList: true, subtree: true });
    }
  };
  attachDynamicHosts();
  new MutationObserver(() => attachDynamicHosts()).observe(document.body, { childList: true });
  window.mailaiTodoTab=next=>{
    const changed=next!==view&&!todo.classList.contains('hidden');
    view=next;const reminders=next==='reminders', followups=next==='followups';
    todo.dataset.todoView=next;
    if(next!=='insights')window.todoInsights?.closeSettings();
    list.classList.toggle('hidden',reminders);todo.querySelector('.todo-center-tools').classList.toggle('hidden',reminders||followups||next==='insights');
    tabs.querySelectorAll('[data-todo-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.todoView===next)));
    noticeButton.setAttribute('aria-pressed',String(reminders));
    renderTodoCenter();
    revealTodoTab();
    if(changed&&!reminders)window.mailaiMotion?.reveal(list);
  };
  tabs.addEventListener('click',e=>{const b=e.target.closest('button[data-todo-view]');if(!b)return;document.getElementById('task-notices').close();window.mailaiTodoTab(b.dataset.todoView)});
  const tools=todo.querySelector('.todo-center-tools');
  const batch=document.createElement('button');batch.type='button';batch.id='todo-batch-toggle';mailaiBindUI(batch, "textContent", () => (mailaiText('批量管理')));batch.setAttribute('aria-pressed','false');tools.append(batch);
  batch.onclick=()=>{
    const enabled=todo.dataset.batch!=='true';todo.dataset.batch=String(enabled);batch.setAttribute('aria-pressed',String(enabled));mailaiBindUI(batch, "textContent", () => (enabled?mailaiText('退出批量'):mailaiText('批量管理')));
    if(!enabled)selectedTodoIds.clear();
    renderTodoCenter();
  };
  const options=document.getElementById('todo-options');
  document.addEventListener('pointerdown',event=>{
    if(!options.contains(event.target))options.open=false;
    document.querySelectorAll('#todo-list .todo-followup-reschedule[open]').forEach(node=>{if(!node.contains(event.target))node.open=false;});
  });
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&options.open){event.preventDefault();event.stopPropagation();options.open=false;options.querySelector('summary').focus();}
    const openReschedule=event.key==='Escape'&&document.querySelector('#todo-list .todo-followup-reschedule[open]');
    if(openReschedule){event.preventDefault();event.stopPropagation();openReschedule.open=false;openReschedule.querySelector('summary').focus();}
  },true);
  document.getElementById('todo-extra-actions').addEventListener('click',event=>{if(event.target.closest('button'))options.open=false;});
  mailaiBindUI(document.getElementById('todo-complete-all'), "textContent", () => (mailaiText('完成当前视图')));
  document.getElementById('todo-complete-all').removeAttribute('data-i18n');

  // Move the actual buttons, keeping their handlers and accessible names.
  let observedHost, resize, readingLayoutFrame=0, moving=[];
  const narrowReader = matchMedia('(max-width:760px)');
  let sentHost, sentActionsWidth=0;
  const sentResize = new ResizeObserver(() => requestAnimationFrame(layoutSentActions));
  function layoutSentActions() {
    if (!sentHost?.isConnected) return;
    const more = sentHost.querySelector('.reading-more-actions');
    const summary = more.querySelector('summary');
    const panel = more.querySelector('.reading-more-panel');
    const direct = sentHost.querySelector('.special-mail-direct-actions');
    const focused = document.activeElement;
    const focusedInMenu = panel.contains(focused);
    const focusedInline = direct.contains(focused);
    if (!sentActionsWidth) {
      sentHost.classList.add('measuring-actions');
      direct.append(...panel.children);
      const last = direct.querySelector('.reading-secondary-actions:last-child button:last-child');
      sentActionsWidth = last.offsetLeft + last.offsetWidth + 1;
      sentHost.classList.remove('measuring-actions');
    }
    const compact = sentHost.clientWidth < sentActionsWidth;
    more.classList.toggle('hidden', !compact);
    if (compact && direct.children.length) {
      if (focusedInline) summary.focus({preventScroll:true});
      panel.append(...direct.children);
      if (focusedInMenu && more.open) focused.focus({preventScroll:true});
    } else if (!compact) {
      direct.append(...panel.children);
      more.open = false;
      if (focusedInMenu) focused.focus({preventScroll:true});
      if (focused === summary) direct.querySelector('button').focus({preventScroll:true});
    }
    if (more.open) positionReadingMorePanel(more);
  }
  document.addEventListener('mailai:language-changed', () => {
    sentActionsWidth = 0;
    layoutSentActions();
    scheduleReadingLayout();
  });
  // Leave the real links in place so opening, previewing and locating a file
  // all refer to the same node, even after the reading pane changes width.
  let fileToggle, files;
  function layoutReadingFiles() {
    if (!fileToggle || !files?.offsetWidth) return;
    const wraps = files.lastElementChild.offsetTop !== files.firstElementChild.offsetTop;
    if (wraps === !fileToggle.hidden) return;
    const focused = document.activeElement === fileToggle;
    if (wraps && files.contains(document.activeElement)) fileToggle.setAttribute('aria-expanded','true');
    fileToggle.hidden = !wraps;
    if (!wraps && focused) files.querySelector('a')?.focus({preventScroll:true});
  }
  function scheduleReadingLayout() {
    if(readingLayoutFrame)return;
    // Moving toolbar buttons changes the observed toolbar's own height. Commit
    // those moves in the next frame, outside ResizeObserver delivery.
    readingLayoutFrame=requestAnimationFrame(()=>{readingLayoutFrame=0;layoutReading();});
  }
  function layoutReading() {
    const host=observedHost;if(!host?.isConnected)return;
    layoutReadingFiles();
    const width=host.clientWidth;
    const compact = narrowReader.matches && width <= 440;
    const english = currentI18nLanguage().startsWith('en');
    const more = host.querySelector('.reading-more-actions');
    for (const {node, home, before, threshold, englishThreshold} of moving) {
      const overflow = width < (english ? englishThreshold : threshold) || compact;
      const anchor = overflow ? before : home;
      if (node.parentNode !== anchor.parentNode) {
        const focused = document.activeElement === node;
        if (overflow) anchor.before(node);
        else anchor.after(node);
        if (focused) (overflow && !more.open ? more.querySelector('summary') : node).focus({preventScroll:true});
      }
    }
    host.classList.add('prioritized-actions');
    host.querySelectorAll('.reading-action-group').forEach(group=>group.classList.toggle('empty-actions',!group.querySelector('button')));
    if (more?.open) positionReadingMorePanel(more);
  }
  // A dock switch changes both column widths and available actions. Move the
  // real buttons before that frame is painted. Keep regular resizes deferred
  // so a height change inside ResizeObserver cannot create a resize loop.
  window.mailaiFitReadingActions = () => {
    cancelAnimationFrame(readingLayoutFrame);
    readingLayoutFrame = 0;
    layoutReading();
    layoutSentActions();
  };
  const observer=new MutationObserver(()=>{
    const nextSentHost = document.querySelector('.special-mail-actions:has(> .special-mail-direct-actions)');
    if (nextSentHost !== sentHost) {
      sentResize.disconnect();
      sentHost = nextSentHost;
      sentActionsWidth = 0;
      if (sentHost) {
        sentResize.observe(sentHost);
        layoutSentActions();
      }
    }
    const host=document.querySelector('.reading-header .reading-actions');if(host===observedHost||host && !host.querySelector('.reading-work-actions'))return;
    resize?.disconnect();cancelAnimationFrame(readingLayoutFrame);readingLayoutFrame=0;observedHost=host;moving=[];
    fileToggle = document.querySelector('#reading-content .reading-attachment-toggle');
    files = fileToggle?.nextElementSibling.querySelector('.attachments');
    if (!host) return;
    if (fileToggle) {
      const button = fileToggle;
      button.addEventListener('click', () => button.setAttribute('aria-expanded',String(button.getAttribute('aria-expanded') !== 'true')));
      button.parentNode.addEventListener('keydown',event=>{
        if(event.key !== 'Escape' || button.hidden || button.getAttribute('aria-expanded') !== 'true') return;
        if(event.target !== button && !button.nextElementSibling.contains(event.target)) return;
        event.stopPropagation();
        button.setAttribute('aria-expanded','false');
        button.focus();
      });
    }
    const remind = host.querySelector('.reading-organize-actions [data-reading-action="remind"]');
    const image = host.querySelector('.reading-secondary-actions [data-reading-action="image"]');
    // Thresholds are the unscaled pane widths for each set of visible labels.
    for (const [selector, threshold, englishThreshold, before] of [
      ['[data-reading-action="favorite"]', 850, 935, remind],
      ['[data-reading-action="todo"]', 740, 810, remind],
      ['[onclick*="reply_all"]', 660, 710, remind],
      ['.reading-forward', 340, 396, remind],
      ['[data-edit-mail-tags]', 500, 590, remind],
      ['[data-summary-toggle]', 460, 515, image],
      ['[data-reading-action="summary"]', 980, 1080, image],
    ]) {
      const node = host.querySelector(selector);
      if (node && before) {
        const home = document.createComment('toolbar position');
        node.before(home);
        moving.push({node, home, before, threshold, englishThreshold});
      }
    }
    // Apply pending responsive moves before keyboard navigation selects a row.
    host.addEventListener('keydown',layoutReading);
    resize=new ResizeObserver(scheduleReadingLayout);resize.observe(host);
    if(files)resize.observe(files);
    layoutReading();
  });
  observer.observe(document.getElementById('reading-content'),{childList:true,subtree:true});
  narrowReader.addEventListener('change', scheduleReadingLayout);

  const output=document.getElementById('compose-ai-output');
  output.addEventListener('click',e=>{
    const b=e.target.closest('[data-ai-fill]');if(!b||b.disabled||!composeAiSuggestion||document.getElementById('compose-ai-panel').classList.contains('is-thinking'))return;
    applyComposeAiSuggestion(b.dataset.aiFill);
  });
  let syncingPreviewButtons = false;
  const updatePreviewButtons=()=>{
    if (syncingPreviewButtons) return;
    syncingPreviewButtons = true;
    try {
      if (typeof window.syncComposeAiApplyControls === 'function') {
        window.syncComposeAiApplyControls();
        return;
      }
      const busy=document.getElementById('compose-ai-panel').classList.contains('is-thinking');
      output.querySelectorAll('[data-ai-fill]').forEach(b=>b.disabled=busy||!composeAiSuggestion);
    } finally {
      syncingPreviewButtons = false;
    }
  };
  new MutationObserver(updatePreviewButtons).observe(output,{childList:true});
  new MutationObserver(updatePreviewButtons).observe(document.getElementById('compose-ai-panel'),{attributes:true,attributeFilter:['class']});

  function formatReleaseNotesText(value) {
    return String(value || '')
      .replace(/\s*\[发布说明\]\([^\s)]+\)\s*(?:·\s*\[完整版本历史\]\([^\s)]+\))?/g, '')
      .replace(/\[([^\]]+)\]\([^\s)]+\)/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .trim();
  }
  function inferHighlightKind(title, detail) {
    for (const text of [title, detail]) {
      if (!text) continue;
      if (/修复|解决|避免|防[止误]|竞态|异常|报错|错误|拦截|闪退|卡死|错位|遮挡|\bfix(?:ed|es)?\b/i.test(text)) return 'fix';
      if (/优化|完善|改进|统一|重构|调整|精简|\bimprov(?:ed|es|ement)?\b|\bpolish/i.test(text)) return 'improve';
      if (/新增|支持|扩展|引入|上线|汇总|排行|统计|快捷|\bnew\b|\badd(?:ed|s)?\b|\bsupport/i.test(text)) return 'feature';
    }
    return 'improve';
  }
  function parseFallbackHighlights(notes) {
    const text = formatReleaseNotesText(notes);
    if (!text) return [];
    const rawLines = text.split(/\n+/).map(s => s.replace(/^[-*•]\s*/, '').trim()).filter(Boolean);
    if (rawLines.length > 8) return [];
    let segments = rawLines;
    if (rawLines.length === 1) {
      const split = rawLines[0]
        .split(/[；;]+|(?<=。)(?=\S)|，(?=(?:新增|支持|优化|修复|改进|完善|并(?:支持|新增|优化|修复|标明)))/)
        .map(s => s.replace(/^并(?=支持|新增|优化|修复|标明)/, '').trim())
        .filter(Boolean);
      if (split.length > 1) segments = split;
    }
    return segments.slice(0, 6).map(seg => {
      const colon = seg.match(/^([^：:]{2,24})[：:]\s*(.+)$/);
      const title = colon ? colon[1].trim() : '';
      const detail = colon ? colon[2].trim() : seg;
      return { kind: inferHighlightKind(title, detail), title, detail };
    });
  }
  function buildHighlightsNode(highlights, notes) {
    const items = Array.isArray(highlights) && highlights.length ? highlights : parseFallbackHighlights(notes);
    if (!items.length) {
      const plain = document.createElement('span');
      plain.className = 'update-dialog-notes-plain';
      const fallback = formatReleaseNotesText(notes);
      mailaiBindUI(plain, 'textContent', () => fallback || mailaiText('本版本暂未提供发布说明。'));
      return plain;
    }
    const list = document.createElement('ul');
    list.className = 'update-highlights-list';
    const kindKeys = { feature: 'kindFeature', improve: 'kindImprove', fix: 'kindFix' };
    items.forEach(item => {
      const kind = kindKeys[item.kind] ? item.kind : inferHighlightKind(item.title, item.detail);
      const li = document.createElement('li');
      li.className = 'update-highlight-item';
      li.dataset.kind = kind;
      const badge = document.createElement('span');
      badge.className = 'update-kind-badge';
      badge.dataset.kind = kind;
      mailaiBindUI(badge, 'textContent', () => updateFlowText(kindKeys[kind]));
      const body = document.createElement('div');
      body.className = 'update-highlight-body';
      if (item.title) {
        const strong = document.createElement('strong');
        strong.className = 'update-highlight-title';
        strong.textContent = item.title;
        body.append(strong);
      }
      if (item.detail) {
        const p = document.createElement('p');
        p.className = 'update-highlight-detail';
        p.textContent = item.detail;
        body.append(p);
      }
      li.append(badge, body);
      list.append(li);
    });
    return list;
  }
  function renderReleaseHighlights(container, highlights, notes) {
    container.replaceChildren(buildHighlightsNode(highlights, notes));
  }
  function renderReleaseNotesList(container, history, {latestVersion = '', truncated = false, releasesUrl = ''} = {}) {
    const list = document.createElement('div');
    list.className = 'update-history-list';
    history.forEach((item, index) => {
      const row = document.createElement('article');
      row.className = 'update-history-item';
      const meta = document.createElement('div');
      meta.className = 'update-history-meta';
      const version = document.createElement('strong');
      version.className = 'update-history-version';
      version.textContent = `v${String(item.version).replace(/^v/i, '')}`;
      meta.append(version);
      if (index === 0 || (latestVersion && String(item.version).replace(/^v/i, '') === String(latestVersion).replace(/^v/i, ''))) {
        const badge = document.createElement('span');
        badge.className = 'update-history-badge';
        mailaiBindUI(badge, 'textContent', () => updateFlowText('latestBadge'));
        meta.append(badge);
      }
      row.append(meta);
      if (Array.isArray(item.highlights) && item.highlights.length) {
        row.append(buildHighlightsNode(item.highlights, item.notes));
      } else {
        const copy = document.createElement('p');
        copy.className = 'update-history-copy';
        copy.textContent = formatReleaseNotesText(item.notes);
        row.append(copy);
      }
      list.append(row);
    });
    if (truncated) {
      const more = document.createElement('p');
      more.className = 'update-history-more';
      const hint = document.createElement('span');
      mailaiBindUI(hint, 'textContent', () => updateFlowText('historyMore', history.length));
      more.append(hint);
      if (releasesUrl) {
        more.append(document.createTextNode(' '));
        const link = document.createElement('a');
        link.className = 'update-history-more-link';
        link.href = releasesUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        mailaiBindUI(link, 'textContent', () => updateFlowText('historyLink'));
        more.append(link);
      }
      list.append(more);
    }
    container.replaceChildren(list);
  }
  window.mailaiFormatReleaseNotesText = formatReleaseNotesText;
  window.mailaiRenderReleaseHighlights = renderReleaseHighlights;
  window.mailaiRenderReleaseNotesList = renderReleaseNotesList;

  // Search box ergonomics: IME commit triggers search, Enter flushes debounce at 0ms, Escape clears query.
  const searchInput = document.getElementById('global-search');
  if (searchInput && !searchInput.dataset.fluiditySearchBound) {
    searchInput.dataset.fluiditySearchBound = '1';
    searchInput.addEventListener('compositionend', () => { if (typeof runGlobalSearch === 'function') runGlobalSearch(); });
    searchInput.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (searchInput.value.trim() && typeof runGlobalSearch === 'function') {
          event.preventDefault();
          runGlobalSearch({immediate:true});
        }
      } else if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && searchInput.value) {
        event.preventDefault(); event.stopPropagation();
        searchInput.value = '';
        if (typeof runGlobalSearch === 'function') runGlobalSearch({immediate:true});
      }
    });
  }

  // Instant local contact autocomplete cache + AbortController refresh for compose recipients.
  const contactCache = new Map();
  const CONTACT_TTL_MS = 300000;
  let contactAbort = null;
  function mergeContactCache(accountId, items) {
    if (!Array.isArray(items)) return;
    const key = String(accountId || '');
    const entry = contactCache.get(key) || {byEmail:new Map(), at:0};
    for (const item of items) {
      const email = String(item?.email || '').trim().toLowerCase();
      if (email) entry.byEmail.set(email, item);
    }
    if (entry.byEmail.size > 160) {
      const sorted = [...entry.byEmail.values()].sort((a, b) => (Number(b.favorite) - Number(a.favorite)) || ((b.count || 0) - (a.count || 0))).slice(0, 120);
      entry.byEmail = new Map(sorted.map(x => [String(x.email).toLowerCase(), x]));
    }
    entry.at = Date.now();
    contactCache.set(key, entry);
  }
  window.mailaiContactCache = {
    warm(accountId) {
      const key = String(accountId || '');
      const hit = contactCache.get(key);
      if (hit && Date.now() - hit.at < CONTACT_TTL_MS && hit.byEmail.size) return;
      if (typeof api !== 'function') return;
      api('/api/mail/contacts?q=&limit=60', {accountId:key}).then(items => mergeContactCache(key, items)).catch(() => {});
    },
    match(accountId, token, limit) {
      const hit = contactCache.get(String(accountId || ''));
      if (!hit || Date.now() - hit.at > CONTACT_TTL_MS || !hit.byEmail.size) return null;
      const q = String(token || '').trim().toLowerCase();
      const rows = [...hit.byEmail.values()].filter(item => !q || String(item.email || '').toLowerCase().includes(q) || String(item.name || '').toLowerCase().includes(q));
      rows.sort((a, b) => (Number(b.favorite) - Number(a.favorite)) || ((b.count || 0) - (a.count || 0)));
      return rows.slice(0, limit);
    },
    merge: mergeContactCache,
    abortPrevious() {
      contactAbort?.abort();
      contactAbort = new AbortController();
      return contactAbort.signal;
    },
    invalidate(accountId) {
      if (accountId === undefined) contactCache.clear();
      else contactCache.delete(String(accountId || ''));
    },
  };

  // Throttle compose AI context DOM recomputation during rapid body typing.
  let composeAiCtxTimer = 0;
  window.mailaiScheduleComposeAiContext = () => {
    if (composeAiCtxTimer) return;
    composeAiCtxTimer = setTimeout(() => {
      composeAiCtxTimer = 0;
      if (document.body.classList.contains('compose-open') && typeof refreshComposeAiContext === 'function') refreshComposeAiContext();
    }, 120);
  };

  // Live rich-text formatting toolbar active state + selection-aware polish action via rAF.
  const STATEFUL_COMPOSE_CMDS = new Set(['bold','italic','underline','strikeThrough','insertUnorderedList','insertOrderedList','justifyLeft','justifyCenter','justifyRight']);
  let toolbarSyncFrame = 0;
  function syncComposeToolbarState() {
    toolbarSyncFrame = 0;
    const toolbar = document.querySelector('.compose-toolbar');
    if (!document.body.classList.contains('compose-open')) {
      toolbar?.classList.remove('has-selection');
      return;
    }
    const body = document.getElementById('compose-message');
    const buttons = document.querySelectorAll('.compose-toolbar [data-command]');
    if (!body) return;
    const sel = window.getSelection();
    const inside = Boolean(sel && sel.rangeCount && body.contains(sel.getRangeAt(0).commonAncestorContainer));
    const hasTextSel = Boolean(inside && !sel.getRangeAt(0).collapsed && sel.toString().trim().length > 0);
    toolbar?.classList.toggle('has-selection', hasTextSel);
    if (!buttons.length) return;
    buttons.forEach(btn => {
      const cmd = btn.dataset.command;
      if (!STATEFUL_COMPOSE_CMDS.has(cmd)) return;
      let active = false;
      if (inside) { try { active = Boolean(document.queryCommandState(cmd)); } catch (_) {} }
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }
  const scheduleToolbarSync = () => {
    if (!document.body.classList.contains('compose-open') || toolbarSyncFrame) return;
    toolbarSyncFrame = requestAnimationFrame(syncComposeToolbarState);
  };
  document.addEventListener('selectionchange', scheduleToolbarSync);
  const composeMsg = document.getElementById('compose-message');
  if (composeMsg) {
    composeMsg.addEventListener('keyup', scheduleToolbarSync);
    composeMsg.addEventListener('mouseup', scheduleToolbarSync);
  }
  document.querySelector('.compose-toolbar')?.addEventListener('click', scheduleToolbarSync);

  // Subtle GPU-composited reveal on email switch and <details> disclosures (gated for low-end/reduced-motion).
  const polishMotionOk = () => !document.body.classList.contains('companion-still')
    && !matchMedia('(prefers-reduced-motion: reduce)').matches
    && document.documentElement.dataset.perfTier !== 'low'
    && !document.documentElement.classList.contains('windows-performance');

  const readingHost = document.getElementById('reading-content');
  if (readingHost) {
    let lastShownMailKey = '';
    new MutationObserver(() => {
      if (readingHost.classList.contains('hidden')) { lastShownMailKey = ''; return; }
      const mailKey = (typeof selectedEmailId !== 'undefined' && selectedEmailId != null)
        ? String(selectedEmailId)
        : (readingHost.querySelector('.reading-subject')?.textContent || '');
      if (!mailKey || mailKey === lastShownMailKey) return;
      lastShownMailKey = mailKey;
      if (!polishMotionOk()) return;
      for (const el of readingHost.querySelectorAll('.reading-header-inner, .reading-workspace')) {
        if (!el.animate) continue;
        el.animate(
          [
            { opacity: 0.72, transform: 'translate3d(0, 4px, 0)' },
            { opacity: 1, transform: 'translate3d(0, 0, 0)' },
          ],
          { duration: 150, easing: 'cubic-bezier(.22, 1, .36, 1)' }
        );
      }
    }).observe(readingHost, { childList: true });
  }

  document.addEventListener('toggle', event => {
    const details = event.target;
    if (!(details instanceof HTMLDetailsElement) || !details.open || !polishMotionOk()) return;
    if (details.matches('details.assistant-sources')) {
      const listEl = details.querySelector('.assistant-source-list');
      if (listEl?.animate) {
        listEl.animate(
          [
            { opacity: 0, transform: 'translate3d(0, -4px, 0)' },
            { opacity: 1, transform: 'translate3d(0, 0, 0)' },
          ],
          { duration: 170, easing: 'cubic-bezier(.22, 1, .36, 1)' }
        );
      }
    } else if (details.matches('details.compose-extra-recipients')) {
      for (const row of details.querySelectorAll(':scope > .compose-recipient-field')) {
        if (row.animate) {
          row.animate(
            [
              { opacity: 0, transform: 'translate3d(0, -5px, 0)' },
              { opacity: 1, transform: 'translate3d(0, 0, 0)' },
            ],
            { duration: 170, easing: 'cubic-bezier(.22, 1, .36, 1)' }
          );
        }
      }
    }
  }, true);

  // Passive scroll-edge indicators (data-scroll-top / data-scroll-bottom) so
  // scrollable surfaces stay flat at rest and feather gently once scrolled.
  const scrollEdgeBound = new WeakSet();
  function bindScrollEdges(node) {
    if (!node || scrollEdgeBound.has(node)) return () => {};
    scrollEdgeBound.add(node);
    let raf = 0;
    const update = () => {
      raf = 0;
      if (!node.isConnected) return;
      const top = node.scrollTop > 4 ? '1' : '';
      const suppressBottom = node.id === 'assistant-messages' &&
        Boolean(node.querySelector('.assistant-message.is-streaming')) &&
        window.mailaiAssistantScroll?.isFollowing?.() !== false;
      const bottom = !suppressBottom && node.scrollHeight - node.clientHeight - node.scrollTop > 6 ? '1' : '';
      if (top) { if (node.dataset.scrollTop !== '1') node.dataset.scrollTop = '1'; }
      else if ('scrollTop' in node.dataset) delete node.dataset.scrollTop;
      if (bottom) { if (node.dataset.scrollBottom !== '1') node.dataset.scrollBottom = '1'; }
      else if ('scrollBottom' in node.dataset) delete node.dataset.scrollBottom;
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    node.addEventListener('scroll', schedule, { passive: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(node);
    schedule();
    return schedule;
  }
  window.mailaiBindScrollEdges = bindScrollEdges;
  for (const selector of ['#email-list', '#assistant-messages', '.reading-pane', '#todo-list']) {
    bindScrollEdges(document.querySelector(selector));
  }

  const ct = key => mailaiT(key) || (typeof MAILAI_UI_COPY === 'object' ? MAILAI_UI_COPY[key]?.[currentI18nLanguage() === 'en' ? 1 : 0] : '') || key;
  function normalizeComposeCompareText(value) {
    return String(value || '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  function syncComposeAiApplyControls(values = composeAiAvailability()) {
    const panel = document.getElementById('compose-ai-panel');
    if (!panel) return;
    const setLabel = (el, key, fn) => {
      if (!el || el.dataset.aiLabelKey === key) return;
      el.dataset.aiLabelKey = key;
      mailaiBindUI(el, "textContent", fn);
    };
    const mode = composeContext.mode;
    const scene = ['reply','reply_all'].includes(mode) ? mailaiText('回复') : (mode === 'forward' ? mailaiText('转发说明') : mailaiText('正文'));
    const sceneKey = ['reply','reply_all'].includes(mode) ? 'reply' : (mode === 'forward' ? 'forward' : 'body');
    const busy = panel.classList.contains('is-thinking') || !composeAiSuggestion;
    const suggestion = typeof composeAiSuggestion === 'string' ? {body:composeAiSuggestion} : (composeAiSuggestion || {});
    const suggestedSubject = String(suggestion.subject || '').trim();
    const currentSubject = String(values?.subject ?? document.getElementById('compose-subject')?.value ?? '').trim();
    const subjectBtn = document.querySelector('#compose-ai-output [data-ai-fill="subject"]');
    if (subjectBtn) {
      const subjectSynced = !busy && Boolean(suggestedSubject) && currentSubject === suggestedSubject;
      const nextDisabled = busy || !suggestedSubject || subjectSynced;
      const nextState = busy ? 'busy' : (subjectSynced ? 'synced' : 'apply');
      if (subjectBtn.disabled !== nextDisabled) subjectBtn.disabled = nextDisabled;
      if (subjectBtn.dataset.aiState !== nextState) subjectBtn.dataset.aiState = nextState;
      const subjectKey = subjectSynced ? 'synced' : (currentSubject ? 'use' : 'fill');
      setLabel(subjectBtn, subjectKey, () => (
        subjectSynced
          ? ct('copilot.subjectSynced')
          : (currentSubject ? ct('copilot.useSubject') : ct('copilot.fillSubject'))
      ));
    }
    const currentBody = normalizeComposeCompareText(values?.body ?? composeMessageText());
    const suggestedBody = normalizeComposeCompareText(suggestion.body || '');
    const bodyApplied = !busy && Boolean(suggestedBody) && currentBody === suggestedBody;
    const undoBtn = document.getElementById('compose-ai-undo');
    const edit = draftSession?.aiUndo;
    const nowSnapshot = edit ? composeAiEditSnapshot() : null;
    const canUndo = Boolean(edit && !draftSession.canceled && !draftSession.busy &&
      !edit.fields.some(key => nowSnapshot[key] !== edit.after[key]));
    if (undoBtn) {
      undoBtn.classList.toggle('hidden', !canUndo);
      if (undoBtn.disabled !== busy) undoBtn.disabled = busy;
      setLabel(undoBtn, 'undo', () => ct('copilot.undoFill'));
    }
    const appendBtn = document.getElementById('btn-ai-append');
    if (appendBtn) {
      setLabel(appendBtn, `append:${sceneKey}`, () => (mailaiTemplate`追加到${scene}`));
      appendBtn.classList.toggle('hidden', !currentBody || bodyApplied);
      if (appendBtn.disabled !== busy) appendBtn.disabled = busy;
    }
    const replaceBtn = document.getElementById('btn-ai-replace');
    if (replaceBtn) {
      replaceBtn.classList.toggle('is-applied', bodyApplied);
      const nextState = busy ? 'busy' : (bodyApplied ? 'applied' : (currentBody ? 'different' : 'empty'));
      if (replaceBtn.dataset.aiState !== nextState) replaceBtn.dataset.aiState = nextState;
      const nextDisabled = busy || bodyApplied;
      if (replaceBtn.disabled !== nextDisabled) replaceBtn.disabled = nextDisabled;
      const replaceKey = `${bodyApplied ? 'applied' : (currentBody ? 'replace' : 'fill')}:${sceneKey}`;
      setLabel(replaceBtn, replaceKey, () => {
        if (bodyApplied) {
          return sceneKey === 'reply'
            ? ct('copilot.appliedReply')
            : (sceneKey === 'forward' ? ct('copilot.appliedForward') : ct('copilot.appliedBody'));
        }
        return `${currentBody ? mailaiText('替换') : mailaiText('填入')}${scene}`;
      });
    }
    const statusEl = document.getElementById('compose-ai-status');
    if (panel.classList.contains('has-result') && !busy) {
      setLabel(statusEl, bodyApplied ? 'status:applied' : 'status:ready', () => (
        bodyApplied
          ? ct('copilot.appliedHint')
          : mailaiText('先核对内容，再用底部按钮填入邮件。')
      ));
    } else if (statusEl) {
      delete statusEl.dataset.aiLabelKey;
    }
  }
  window.normalizeComposeCompareText = normalizeComposeCompareText;
  window.syncComposeAiApplyControls = syncComposeAiApplyControls;
  window.composeAiEditSnapshot = () => ({
    subject: document.getElementById('compose-subject').value,
    body: composeMessageElement().innerHTML,
    signature: document.getElementById('compose-signature-content').innerHTML,
    signatureId: currentSignatureId,
  });
  window.rememberComposeAiEdit = (before, fields, label) => {
    const after = window.composeAiEditSnapshot();
    fields = fields.filter(key => before[key] !== after[key]);
    if (!fields.length) return;
    draftSession.aiUndo = {before, after, fields, writingSample: draftSession.writingSample};
    const button = document.getElementById('compose-ai-undo');
    mailaiBindUI(button, 'textContent', () => ct('copilot.undoFill'));
    button.classList.remove('hidden');
  };
  window.undoComposeAiEdit = () => {
    finishComposeAiTyping();
    const edit = draftSession.aiUndo;
    if (!edit || draftSession.canceled || draftSession.busy) return;
    const now = window.composeAiEditSnapshot();
    if (edit.fields.some(key => now[key] !== edit.after[key]))
      return toast(mailaiText('这部分内容已有新的修改，为保留你的编辑，不能撤销上次 AI 填入'), 'warn');
    if (edit.fields.includes('subject')) document.getElementById('compose-subject').value = edit.before.subject;
    if (edit.fields.includes('body')) composeMessageElement().innerHTML = edit.before.body;
    if (edit.fields.includes('signature')) renderComposeSignature(edit.before.signatureId, edit.before.signature);
    draftSession.writingSample = edit.writingSample;
    draftSession.aiUndo = null;
    document.getElementById('compose-ai-undo').classList.add('hidden');
    clearComposePreflight(); queueDraftSave(); refreshComposeAiContext();
    toast(mailaiText('已撤销上次 AI 修改'), 'success');
  };
})();

function showPostUpdateWhatsNew(outcome) {
  if (typeof document === 'undefined' || !window.mailaiRenderReleaseHighlights) return;
  document.getElementById('update-whats-new')?.remove();
  const card = document.createElement('aside');
  card.id = 'update-whats-new';
  card.className = 'update-whats-new';
  card.setAttribute('role', 'status');
  const head = document.createElement('div');
  head.className = 'update-whats-new-head';
  const title = document.createElement('strong');
  mailaiBindUI(title, 'textContent', () => updateFlowText('whatsNewTitle', outcome.version));
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'update-whats-new-close';
  close.innerHTML = desktopIcon('close');
  close.onclick = () => card.remove();
  head.append(title, close);
  const sub = document.createElement('p');
  sub.className = 'update-whats-new-sub';
  mailaiBindUI(sub, 'textContent', () => updateFlowText('whatsNewSub'));
  const body = document.createElement('div');
  body.className = 'update-whats-new-body';
  window.mailaiRenderReleaseHighlights(body, outcome.highlights || [], outcome.notes || '');
  const actions = document.createElement('div');
  actions.className = 'update-whats-new-actions';
  const tryBtn = document.createElement('button');
  tryBtn.type = 'button';
  tryBtn.className = 'update-whats-new-primary';
  mailaiBindUI(tryBtn, 'textContent', () => updateFlowText('whatsNewTry'));
  tryBtn.onclick = () => { card.remove(); if (typeof openAssistant === 'function') openAssistant(); };
  const okBtn = document.createElement('button');
  okBtn.type = 'button';
  okBtn.className = 'update-whats-new-dismiss';
  mailaiBindUI(okBtn, 'textContent', () => updateFlowText('whatsNewGotIt'));
  okBtn.onclick = () => card.remove();
  actions.append(tryBtn, okBtn);
  card.append(head, sub, body, actions);
  (document.getElementById('app') || document.body).append(card);
}
