/* Search follow-through: reliable refinements, visible conditions and reader return. */
function extractAssistantFollowups(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length < 40) return [];
  const tail = raw.slice(-420);
  const offers = [];
  const add = (label, prompt) => {
    if (!label || !prompt || offers.some(item => item.label === label)) return;
    offers.push({label, prompt});
  };
  if (/(?:生成|创建|起草|建一条).{0,26}(?:分流规则|自动归档|自动规则)/.test(tail)) {
    const m = tail.match(/[“"「]([^”"」]{2,24})[”"」]/);
    add(m ? mailaiText('生成「{0}」分流规则').replace('{0}', m[1]) : mailaiText('生成自动分流规则'),
      m ? mailaiText('请帮我生成“{0}”的自动分流规则确认卡').replace('{0}', m[1]) : mailaiText('请帮我生成对应的自动分流规则确认卡'));
  }
  if (/(?:批量|全部).{0,14}(?:标记?为?已读|归档|移入)/.test(tail)) {
    const isArchive = /归档/.test(tail) && !/已读/.test(tail);
    add(isArchive ? mailaiText('生成批量归档确认卡') : mailaiText('生成批量标已读确认卡'),
      isArchive ? mailaiText('请把上面提到的这些邮件生成批量归档确认卡') : mailaiText('请把上面提到的这些邮件生成批量标记为已读确认卡'));
  }
  if (/(?:起草|写一封|帮你回复|拟一封).{0,24}(?:邮件|回复|询问|核实|催办|说明)/.test(tail)) {
    add(mailaiText('帮我起草这封邮件'), mailaiText('请按刚才的建议帮我起草一封简短得体的邮件草稿'));
  }
  if (/(?:创建|加入|转为).{0,12}(?:待办|跟进|持续任务|提醒)/.test(tail)) {
    add(mailaiText('转为待办 / 持续跟进'), mailaiText('请帮我把上面需要跟进的事项整理成待办或持续任务'));
  }
  if (/(?:汇总|整理|导出).{0,12}(?:表格|Excel|清单)/.test(tail) && !raw.includes('|---')) {
    add(mailaiText('整理成结构化表格'), mailaiText('请把上面的结果整理成一张清晰的对比表格，方便导出 Excel'));
  }
  return offers.slice(0, 3);
}
function decorateAssistantBotTurn(node, rawText = '', structuredActions = null) {
  if (!node || !node.classList.contains('bot')) return;
  const bubble = node.querySelector('.assistant-bubble');
  if (!bubble) return;
  const clean = String(rawText || '').trim();
  node.dataset.rawAnswer = clean;
  bubble.querySelector('.assistant-followup-bar')?.remove();
  bubble.querySelector('.assistant-turn-footer')?.remove();
  if (!clean) return;
  const isEn = String(currentI18nLanguage?.() || '').toLowerCase().startsWith('en');
  const followups = Array.isArray(structuredActions) && structuredActions.length
    ? structuredActions.map(a => ({
        label: isEn && a.label_en ? a.label_en : a.label,
        prompt: a.prompt,
        emailIds: Array.isArray(a.email_ids) && a.email_ids.length ? a.email_ids : null,
      }))
    : extractAssistantFollowups(clean);
  if (followups.length) {
    const bar = document.createElement('div');
    bar.className = 'assistant-followup-bar';
    bar.innerHTML = followups.map(item => `<button type="button" class="assistant-followup-chip" data-followup-prompt="${esc(item.prompt)}"${item.emailIds ? ` data-followup-email-ids="${esc(JSON.stringify(item.emailIds))}"` : ''}>${esc(item.label)}</button>`).join('');
    bubble.appendChild(bar);
  }
  const canSave = clean.length >= 120;
  const footer = document.createElement('div');
  footer.className = 'assistant-turn-footer';
  footer.innerHTML = `
    <button type="button" class="assistant-turn-btn" data-turn-copy title="${esc(mailaiText('复制全文'))}"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="7" y="7" width="9" height="9" rx="1.8"/><path d="M5 13H4.5A1.5 1.5 0 0 1 3 11.5v-7A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5V5"/></svg><span>${esc(mailaiText('复制'))}</span></button>
    ${canSave ? `<button type="button" class="assistant-turn-btn" data-turn-save title="${esc(mailaiText('保存到成果中心'))}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 3.5h10a1 1 0 0 1 1 1V17l-6-3.5L4 17V4.5a1 1 0 0 1 1-1Z"/></svg><span>${esc(mailaiText('存入成果'))}</span></button>` : ''}
    ${canSave ? `<button type="button" class="assistant-turn-btn" data-turn-task title="${esc(mailaiText('将本次查证设为持续任务'))}"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="6.8"/><path d="M10 6.5V10l2.4 1.6"/></svg><span>${esc(mailaiText('设为持续任务'))}</span></button>` : ''}
    <button type="button" class="assistant-turn-btn" data-turn-retry title="${esc(mailaiText('重新生成'))}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.5 7.5A6 6 0 1 1 5 13.5"/><path d="M4.5 3.8v3.7h3.7"/></svg><span>${esc(mailaiText('重新生成'))}</span></button>
  `;
  bubble.appendChild(footer);
}
(() => {
  const wrap = typeof document !== 'undefined' ? document.getElementById('assistant-messages') : null;
  if (!wrap) return;
  wrap.addEventListener('click', async event => {
    const follow = event.target.closest('[data-followup-prompt]');
    if (follow) {
      if (assistantController) return toast(mailaiText('请先等待当前回答完成，或停止生成'), 'warn');
      let followEmailIds = null;
      try { if (follow.dataset.followupEmailIds) followEmailIds = JSON.parse(follow.dataset.followupEmailIds); } catch (_) {}
      askAssistant(follow.dataset.followupPrompt, followEmailIds, [], [], false, {displayQuestion: follow.textContent.trim()});
      return;
    }
    const codeCopy = event.target.closest('[data-copy-code]');
    if (codeCopy) {
      const codeText = codeCopy.closest('.assistant-code-block')?.querySelector('code')?.textContent || '';
      try {
        await navigator.clipboard.writeText(codeText);
        const prev = codeCopy.textContent;
        codeCopy.textContent = mailaiText('已复制 ✓');
        setTimeout(() => { codeCopy.textContent = prev; }, 1600);
      } catch (_) { toast(mailaiText('复制失败'), 'error'); }
      return;
    }
    const turnCopy = event.target.closest('[data-turn-copy]');
    if (turnCopy) {
      const msg = turnCopy.closest('.assistant-message.bot');
      const raw = msg?.dataset.rawAnswer || msg?.querySelector('.assistant-answer')?.innerText || '';
      try {
        await navigator.clipboard.writeText(raw.trim());
        const span = turnCopy.querySelector('span');
        const prev = span?.textContent || '';
        turnCopy.classList.add('is-done');
        if (span) span.textContent = mailaiText('已复制 ✓');
        setTimeout(() => { turnCopy.classList.remove('is-done'); if (span) span.textContent = prev; }, 1600);
      } catch (_) { toast(mailaiText('复制失败'), 'error'); }
      return;
    }
    const turnSave = event.target.closest('[data-turn-save]');
    if (turnSave) {
      const msg = turnSave.closest('.assistant-message.bot');
      const raw = msg?.dataset.rawAnswer || '';
      if (!raw || turnSave.disabled) return;
      turnSave.disabled = true;
      const firstLine = raw.split('\n').map(l => l.replace(/^[#*>\-\d.\s]+/, '').trim()).find(Boolean) || mailaiText('小邮分析结论');
      const title = firstLine.slice(0, 48);
      try {
        await api('/api/assistant/tasks/outcomes/save-table', {method: 'POST', body: JSON.stringify({title, markdown: raw})});
        const span = turnSave.querySelector('span');
        turnSave.classList.add('is-done');
        if (span) span.textContent = mailaiText('已存入成果 ✓');
        toast(mailaiText('已保存到成果中心'), 'success');
      } catch (err) {
        turnSave.disabled = false;
        toast(err.message || mailaiText('保存失败'), 'error');
      }
      return;
    }
    const turnTask = event.target.closest('[data-turn-task]');
    if (turnTask) {
      let prev = turnTask.closest('.assistant-message.bot')?.previousElementSibling;
      while (prev && !prev.classList.contains('user')) prev = prev.previousElementSibling;
      const q = (prev?.querySelector('.assistant-bubble')?.textContent || assistantLastQuestion || '').trim();
      const keyword = q.slice(0, 60);
      window.mailaiWatches?.open('new', keyword ? {keyword} : {});
      return;
    }
    const turnRetry = event.target.closest('[data-turn-retry]');
    if (turnRetry) {
      if (assistantController) return toast(mailaiText('请先等待当前回答完成，或停止生成'), 'warn');
      let prev = turnRetry.closest('.assistant-message.bot')?.previousElementSibling;
      while (prev && !prev.classList.contains('user')) prev = prev.previousElementSibling;
      const q = prev?.querySelector('.assistant-bubble')?.textContent?.trim() || assistantLastQuestion;
      if (q) askAssistant(q);
    }
  });
  let pop = null, hideTimer = null;
  const ensurePop = () => {
    if (!pop) {
      pop = document.createElement('div');
      pop.id = 'assistant-citation-popover';
      pop.setAttribute('role', 'tooltip');
      document.body.appendChild(pop);
    }
    return pop;
  };
  const showCitation = target => {
    clearTimeout(hideTimer);
    const subject = target.dataset.sourceSubject || target.title || '';
    if (!subject) return;
    const from = target.dataset.sourceFrom || '';
    const date = target.dataset.sourceDate || '';
    const reason = target.dataset.sourceReason || '';
    const meta = [from, date].filter(Boolean).join(' · ');
    const el = ensurePop();
    el.innerHTML = `<div class="cite-pop-subject">${esc(subject)}</div>${meta ? `<div class="cite-pop-meta">${esc(meta)}</div>` : ''}${reason ? `<div class="cite-pop-reason">${esc(reason)}</div>` : ''}<div class="cite-pop-hint">${esc(mailaiText('点击查看原邮件 ↗'))}</div>`;
    const rect = target.getBoundingClientRect();
    el.style.left = '0px'; el.style.top = '0px';
    el.classList.add('is-open');
    const pw = el.offsetWidth || 260, ph = el.offsetHeight || 72;
    const left = Math.max(10, Math.min(window.innerWidth - pw - 10, rect.left + rect.width / 2 - pw / 2));
    const top = rect.top > ph + 14 ? rect.top - ph - 8 : rect.bottom + 8;
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  };
  const hideCitation = () => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => pop?.classList.remove('is-open'), 90);
  };
  wrap.addEventListener('mouseover', e => { const t = e.target.closest('.assistant-source-link'); if (t) showCitation(t); });
  wrap.addEventListener('mouseout', e => { if (e.target.closest('.assistant-source-link')) hideCitation(); });
  wrap.addEventListener('focusin', e => { const t = e.target.closest('.assistant-source-link'); if (t) showCitation(t); });
  wrap.addEventListener('focusout', e => { if (e.target.closest('.assistant-source-link')) hideCitation(); });
  wrap.addEventListener('scroll', () => pop?.classList.remove('is-open'), {passive: true});

  /* Vertical Turn-Rail Timeline & Hover Preview Card */
  const panel = document.getElementById('assistant-panel');
  if (panel) {
    const rail = document.createElement('nav');
    rail.id = 'assistant-turn-rail';
    rail.className = 'assistant-turn-rail hidden';
    rail.setAttribute('aria-label', mailaiText('对话轮次导航'));
    panel.appendChild(rail);
    let preview = null, previewHideTimer = null, rafSync = 0;
    const ensurePreview = () => {
      if (!preview) {
        preview = document.createElement('div');
        preview.id = 'assistant-turn-preview';
        preview.className = 'assistant-turn-preview';
        preview.setAttribute('role', 'tooltip');
        document.body.appendChild(preview);
      }
      return preview;
    };
    const hidePreview = () => {
      clearTimeout(previewHideTimer);
      previewHideTimer = setTimeout(() => preview?.classList.remove('is-open'), 80);
    };
    const turnSummary = (userEl, botEl) => {
      const q = (userEl.querySelector('.assistant-bubble')?.textContent || '').replace(/\s+/g, ' ').trim();
      let a = '';
      if (botEl) {
        const raw = botEl.dataset.rawAnswer || botEl.querySelector('.assistant-answer')?.textContent || '';
        a = raw
          .replace(/\[email_id:\d+\]/g, '')
          .replace(/```[\s\S]*?```/g, '')
          .replace(/[#>*`|]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
      }
      const stamp = userEl.dataset.turnAt || botEl?.dataset.turnAt || '';
      let timeText = '';
      if (stamp) {
        const d = new Date(stamp);
        if (!Number.isNaN(d.getTime())) {
          const now = new Date();
          const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
          const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
          timeText = sameDay ? hhmm : `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hhmm}`;
        }
      }
      return {q, a, timeText};
    };
    const getUserTurns = () => [...wrap.querySelectorAll(':scope > .assistant-message.user')];
    const updateActiveDot = () => {
      const turns = getUserTurns();
      const dots = [...rail.querySelectorAll('.assistant-turn-dot')];
      if (!turns.length || turns.length !== dots.length) return;
      const threshold = wrap.scrollTop + Math.min(120, wrap.clientHeight * 0.28);
      let activeIdx = 0;
      for (let i = 0; i < turns.length; i += 1) {
        if (turns[i].offsetTop <= threshold) activeIdx = i;
      }
      dots.forEach((dot, idx) => dot.classList.toggle('is-active', idx === activeIdx));
    };
    const syncTurnRail = () => {
      const inChat = !panel.classList.contains('hidden')
        && !panel.classList.contains('secretary-show-briefing')
        && !panel.classList.contains('secretary-show-tasks')
        && !panel.classList.contains('secretary-show-skills')
        && !panel.classList.contains('secretary-show-outcomes')
        && document.getElementById('assistant-history-panel')?.classList.contains('hidden');
      const turns = inChat ? getUserTurns() : [];
      if (turns.length < 2) {
        rail.classList.add('hidden');
        rail.replaceChildren();
        wrap.classList.remove('has-turn-rail');
        hidePreview();
        return;
      }
      wrap.classList.add('has-turn-rail');
      rail.classList.remove('hidden');
      const msgRect = wrap.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      if (msgRect.height > 80) {
        rail.style.top = `${Math.round(msgRect.top - panelRect.top + msgRect.height / 2)}px`;
        rail.style.maxHeight = `${Math.max(90, Math.round(msgRect.height - 24))}px`;
      }
      if (rail.childElementCount !== turns.length) {
        rail.innerHTML = turns.map((_, i) => `<button type="button" class="assistant-turn-dot" data-turn-index="${i}" aria-label="${esc(mailaiText('跳转到第 {0} 轮对话').replace('{0}', i + 1))}"><i aria-hidden="true"></i></button>`).join('');
      }
      updateActiveDot();
    };
    const showPreview = dot => {
      clearTimeout(previewHideTimer);
      const idx = Number(dot.dataset.turnIndex);
      const turns = getUserTurns();
      const userEl = turns[idx];
      if (!userEl) return;
      let botEl = userEl.nextElementSibling;
      while (botEl && !botEl.classList.contains('bot') && !botEl.classList.contains('user')) botEl = botEl.nextElementSibling;
      if (botEl && !botEl.classList.contains('bot')) botEl = null;
      const {q, a, timeText} = turnSummary(userEl, botEl);
      const el = ensurePreview();
      const countLabel = mailaiText('{0} / {1} 轮').replace('{0}', idx + 1).replace('{1}', turns.length);
      el.innerHTML = `
        <div class="turn-preview-q">${esc(q || mailaiText('（空提问）'))}</div>
        ${a ? `<div class="turn-preview-a">${esc(a)}</div>` : ''}
        <div class="turn-preview-foot"><span>${esc(countLabel)}</span>${timeText ? `<time>${esc(timeText)}</time>` : ''}</div>
      `;
      const rect = dot.getBoundingClientRect();
      el.style.left = '0px'; el.style.top = '0px';
      el.classList.add('is-open');
      const pw = el.offsetWidth || 276, ph = el.offsetHeight || 110;
      const left = Math.min(window.innerWidth - pw - 12, rect.right + 10);
      const top = Math.max(12, Math.min(window.innerHeight - ph - 12, rect.top + rect.height / 2 - ph / 2));
      el.style.left = `${Math.round(left)}px`;
      el.style.top = `${Math.round(top)}px`;
    };
    rail.addEventListener('mouseover', e => { const d = e.target.closest('.assistant-turn-dot'); if (d) showPreview(d); });
    rail.addEventListener('mouseout', e => { if (e.target.closest('.assistant-turn-dot')) hidePreview(); });
    rail.addEventListener('focusin', e => { const d = e.target.closest('.assistant-turn-dot'); if (d) showPreview(d); });
    rail.addEventListener('focusout', e => { if (e.target.closest('.assistant-turn-dot')) hidePreview(); });
    rail.addEventListener('click', e => {
      const d = e.target.closest('.assistant-turn-dot');
      if (!d) return;
      const target = getUserTurns()[Number(d.dataset.turnIndex)];
      if (!target) return;
      hidePreview();
      wrap.scrollTo({top: Math.max(0, target.offsetTop - 12), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
    });
    const scheduleSync = () => {
      cancelAnimationFrame(rafSync);
      rafSync = requestAnimationFrame(syncTurnRail);
    };
    wrap.addEventListener('scroll', () => {
      hidePreview();
      cancelAnimationFrame(rafSync);
      rafSync = requestAnimationFrame(updateActiveDot);
    }, {passive: true});
    new MutationObserver(scheduleSync).observe(wrap, {childList: true});
    new MutationObserver(scheduleSync).observe(panel, {attributes: true, attributeFilter: ['class']});
    const histPanel = document.getElementById('assistant-history-panel');
    if (histPanel) new MutationObserver(scheduleSync).observe(histPanel, {attributes: true, attributeFilter: ['class']});
    new ResizeObserver(scheduleSync).observe(wrap);
    document.addEventListener('mailai:language-changed', () => {
      rail.setAttribute('aria-label', mailaiText('对话轮次导航'));
      rail.replaceChildren();
      scheduleSync();
    });
    requestAnimationFrame(syncTurnRail);
  }

  /* AI-Native Context Pulse (empty reading pane), Welcome Context HUD, and /技能 count badge */
  const readingEmpty = document.getElementById('reading-empty');
  readingEmpty?.addEventListener('click', event => {
    const card = event.target.closest('[data-reading-dispatch]');
    if (!card) return;
    if (typeof assistantController !== 'undefined' && assistantController) {
      return toast(mailaiText('请先等待当前回答完成，或停止生成'), 'warn');
    }
    openAssistant();
    window.showSecretaryChat?.();
    const label = card.querySelector('b')?.textContent?.trim() || card.dataset.readingDispatchLabel || '';
    askAssistant(card.dataset.readingDispatch, null, [], [], false, label ? {displayQuestion: label} : {});
  });

  let hudAccount = '', hudSkills = null, hudTasks = null, hudFetching = false;
  const currentMailCount = () => {
    const raw = document.getElementById('nav-count-inbox')?.textContent || document.getElementById('nav-count-all')?.textContent || '';
    const n = Number.parseInt(raw.replace(/[^\d]/g, ''), 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const renderHarnessHud = () => {
    const mailCount = currentMailCount();
    const skillCount = typeof hudSkills === 'number' ? hudSkills : null;
    const taskCount = typeof hudTasks === 'number' ? hudTasks : null;
    const badge = document.getElementById('assistant-skill-count');
    if (badge) {
      if (skillCount !== null && skillCount > 0) {
        badge.textContent = String(skillCount);
        badge.hidden = false;
      } else {
        badge.hidden = true;
      }
    }
    const pulse = document.getElementById('reading-agent-pulse');
    if (pulse) {
      const parts = [];
      if (mailCount > 0) parts.push(mailaiText('已同步 {0} 封邮件').replace('{0}', mailCount));
      if (skillCount !== null && skillCount > 0) parts.push(mailaiText('{0} 个技能就绪').replace('{0}', skillCount));
      if (taskCount !== null && taskCount > 0) parts.push(mailaiText('{0} 个持续任务').replace('{0}', taskCount));
      if (parts.length) {
        pulse.innerHTML = `<span class="reading-agent-pulse-dot" aria-hidden="true"></span>` + parts.map(p => `<span>${esc(p)}</span>`).join('<span class="reading-agent-pulse-sep" aria-hidden="true">·</span>');
        pulse.hidden = false;
      } else {
        pulse.hidden = true;
      }
    }
    const hud = wrap.querySelector('[data-context-hud]');
    if (hud) {
      const pills = [];
      pills.push(`<span class="assistant-hud-pill is-static">${esc(mailCount > 0 ? mailaiText('当前邮箱 {0} 封').replace('{0}', mailCount) : mailaiText('当前邮箱'))}</span>`);
      if (skillCount !== null) pills.push(`<button type="button" class="assistant-hud-pill" data-hud-go="skills">${esc(mailaiText('{0} 个技能').replace('{0}', skillCount))}</button>`);
      if (taskCount !== null) pills.push(`<button type="button" class="assistant-hud-pill" data-hud-go="tasks">${esc(mailaiText('{0} 个持续任务').replace('{0}', taskCount))}</button>`);
      pills.push(`<button type="button" class="assistant-hud-pill" data-hud-go="memory">${esc(mailaiText('工作记忆'))}</button>`);
      hud.innerHTML = pills.join('');
    }
  };
  wrap.addEventListener('click', event => {
    const pill = event.target.closest('[data-hud-go]');
    if (!pill) return;
    const dest = pill.dataset.hudGo;
    if (dest === 'skills') window.showSecretarySkills?.();
    else if (dest === 'tasks') window.showSecretaryTasks?.();
    else if (dest === 'memory') document.getElementById('assistant-work-context-pill')?.click() || window.openSystemView?.('xiaoyou');
  });
  const refreshHarnessHud = async (force = false) => {
    const acct = typeof activeMailAccount === 'function' ? (activeMailAccount()?.id || '') : '';
    renderHarnessHud();
    if (!acct || (acct === hudAccount && !force) || hudFetching) return;
    hudAccount = acct;
    hudFetching = true;
    try {
      const [skillsRes, tasksRes] = await Promise.allSettled([
        api('/api/assistant/skills', {accountId: acct}),
        api('/api/assistant/tasks', {accountId: acct}),
      ]);
      if (acct !== (typeof activeMailAccount === 'function' ? (activeMailAccount()?.id || '') : '')) return;
      if (skillsRes.status === 'fulfilled') {
        const list = skillsRes.value?.skills || skillsRes.value?.items || (Array.isArray(skillsRes.value) ? skillsRes.value : []);
        hudSkills = list.filter(s => s && s.enabled !== false).length;
      }
      if (tasksRes.status === 'fulfilled') {
        const list = tasksRes.value?.tasks || tasksRes.value?.items || (Array.isArray(tasksRes.value) ? tasksRes.value : []);
        hudTasks = list.filter(t => t && t.status !== 'completed' && t.status !== 'cancelled').length;
      }
      renderHarnessHud();
    } catch (_) {}
    finally { hudFetching = false; }
  };
  window.mailaiRefreshHarnessHud = refreshHarnessHud;
  new MutationObserver(() => {
    if (wrap.querySelector('[data-context-hud]')) refreshHarnessHud();
  }).observe(wrap, {childList: true});
  document.addEventListener('mailai:language-changed', () => renderHarnessHud());
  document.addEventListener('mailai:assistant-finished', () => refreshHarnessHud(true));
  setTimeout(() => refreshHarnessHud(), 1200);
})();
function updateHarnessPlan(node, items) {
  if (!node || !Array.isArray(items) || !items.length) return;
  const bubble = node.querySelector('.assistant-bubble');
  if (!bubble) return;
  let card = bubble.querySelector('.assistant-plan-card');
  if (!card) {
    card = document.createElement('div');
    card.className = 'assistant-plan-card';
    card.innerHTML = `<div class="assistant-plan-head"><b>${esc(mailaiText('执行计划'))}</b><small class="assistant-plan-count"></small></div><ol class="assistant-plan-list"></ol>`;
    const stepsBox = bubble.querySelector('.assistant-harness-steps');
    if (stepsBox) stepsBox.after(card);
    else bubble.prepend(card);
  }
  const isEn = String(currentI18nLanguage?.() || '').toLowerCase().startsWith('en');
  const doneCount = items.filter(it => it.status === 'done').length;
  const countEl = card.querySelector('.assistant-plan-count');
  if (countEl) countEl.textContent = `${doneCount} / ${items.length}`;
  const list = card.querySelector('.assistant-plan-list');
  if (list) {
    list.innerHTML = items.map(it => {
      const status = it.status || 'pending';
      const mark = status === 'done' ? '✓' : status === 'error' ? '!' : status === 'running' ? '·' : '';
      const label = isEn && it.title_en ? it.title_en : (it.title || '');
      return `<li class="assistant-plan-item" data-status="${esc(status)}"><i class="assistant-plan-check" aria-hidden="true">${mark}</i><span>${esc(label)}</span></li>`;
    }).join('');
  }
  window.mailaiAssistantScroll?.changed();
}
function updateHarnessToolStep(node, step) {
  if (!node || !step) return;
  const bubble = node.querySelector('.assistant-bubble');
  if (!bubble) return;
  let box = bubble.querySelector('.assistant-harness-steps');
  if (!box) {
    box = document.createElement('details');
    box.className = 'assistant-harness-steps';
    box.open = true;
    box.dataset.startedAt = String(Date.now());
    box.innerHTML = '<summary><span class="assistant-harness-dot" aria-hidden="true"></span><span class="assistant-harness-summary"></span><span class="assistant-harness-elapsed"></span><svg class="assistant-harness-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg></summary><ol class="assistant-harness-list"></ol>';
    box.querySelector('summary').addEventListener('click', () => { box.dataset.userToggled = '1'; });
    bubble.prepend(box);
  }
  const list = box.querySelector('.assistant-harness-list');
  const id = String(step.id || '');
  let row = id ? list.querySelector(`[data-step-id="${CSS.escape(id)}"]`) : null;
  if (!row) {
    row = document.createElement('li');
    row.className = 'assistant-harness-step';
    if (id) row.dataset.stepId = id;
    list.append(row);
  }
  const status = step.status || 'running';
  row.dataset.status = status;
  const isEn = String(currentI18nLanguage?.() || '').toLowerCase().startsWith('en');
  const title = isEn && step.title_en ? step.title_en : (step.title || step.tool || '');
  const mark = status === 'done' ? '✓' : status === 'error' ? '!' : '·';
  const stepLink = step.email_id && status === 'done'
    ? `<button type="button" class="assistant-harness-step-link" data-email-id="${Number(step.email_id)}" title="${esc(mailaiText('查看原邮件'))}">${esc(mailaiText('原信'))} ↗</button>`
    : '';
  const stepLog = step.log
    ? `<details class="assistant-harness-log" ${status === 'running' ? 'open' : ''}><summary>${esc(mailaiText('运行日志'))}</summary><pre>${esc(step.log)}</pre></details>`
    : '';
  row.innerHTML = `<i class="assistant-harness-mark" aria-hidden="true">${mark}</i><span class="assistant-harness-step-body"><b>${esc(title)}</b>${step.detail ? `<small>${esc(step.detail)}</small>` : ''}${stepLog}</span>${stepLink}`;
  const rows = [...list.children];
  const running = rows.some(r => r.dataset.status === 'running');
  box.dataset.running = running ? 'true' : 'false';
  const summary = box.querySelector('.assistant-harness-summary');
  const elapsed = box.querySelector('.assistant-harness-elapsed');
  if (summary) {
    if(step.tool==='load_skills'&&step.status!=='error')box.dataset.skills=step.detail||'';
    const prefix=box.dataset.skills?box.dataset.skills+' · ':'';
    const activeRow = rows.find(r => r.dataset.status === 'running');
    const activeTitle = activeRow?.querySelector('b')?.textContent || '';
    summary.textContent = prefix+(running
      ? (activeTitle ? `${activeTitle} (${rows.length})` : mailaiText('正在查证邮箱（第 {0} 步）…').replace('{0}', rows.length))
      : mailaiText('已完成 {0} 步查证').replace('{0}', rows.length)
    );
  }
  if (elapsed && box.dataset.startedAt) {
    const sec = Math.max(0.1, (Date.now() - Number(box.dataset.startedAt)) / 1000);
    if (sec >= 0.4) elapsed.textContent = `${sec.toFixed(1)}s`;
  }
  window.mailaiAssistantScroll?.changed();
}

function startSearchInAssistant() {
  const query = String(currentFilter.search || '').trim();
  if (!query) return;
  if (assistantController) {
    openAssistant();
    toast(mailaiText('小邮正在处理其他问题，完成后可再次点击帮你查找'), 'info');
    return;
  }
  if (unifiedMailbox) {
    window.mailaiAssistantSearch?.chooseScope(query);
    return;
  }
  // A fresh, read-only mailbox search must not inherit a selected-message pin,
  // a filtered empty list, old attachments, or a previous action conversation.
  resetAssistantConversation({focus:false});
  assistantPinnedScope = null; assistantScopeKey = ''; assistantSearchMode = true;
  document.getElementById('assistant-scope').value = 'account';
  updateAssistantScopeControl();
  const input = document.getElementById('assistant-input');
  input.value = query; resizeAssistantInput();
  openAssistant();
  askAssistant(query, null, [], [], false, {searchMode:true});
  if (assistantController) { input.value=''; resizeAssistantInput(); }
}

(() => {
  const runs=new Map(), messages=new Map();
  let latest='', reader=null, failedNode=null, opening=null;
  let pendingDelivery=null;
  const owner=()=>activeMailAccount()?.id || '';
  const t=key=>mailaiText(MAILAI_UI_COPY['searchLoop.'+key][0]);
  const actionNames={exclude_results:'wrong',relax_dates:'dates',relax_keywords:'keywords',undo:'undo',retry:'retry'};
  function current(run){return run && run.account===owner() && run.conversation_id===assistantConversationId;}
  function clearReader(){reader=null;document.querySelector('.assistant-search-return')?.remove();}
  function reset(){pendingDelivery?.cancel();runs.clear();messages.clear();latest='';failedNode=null;opening=null;clearReader();}
  function base(){const run=runs.get(latest);return current(run)&&run.status==='complete'&&!run.clarification?{search_run_id:run.id}:null;}
  function listView(){
    return {account:owner(),unified:unifiedMailbox,selectedAccount:selectedMailboxAccountId,
      folder:currentServerFolder,special:specialMailbox,filter:{...currentFilter,mailTags:[...(currentFilter.mailTags||[])]},
      workflow:window.mailaiProductivityQuery?.().workflow || 'all'};
  }
  function viewKey(){
    return JSON.stringify([listView(),mailboxNavigationRevision,searchRevision,selectedEmailId]);
  }
  function filterChips(){
    return [...document.querySelectorAll('#filter-chips button')].map(node=>({
      field:node.dataset.removeSearchToken || node.dataset.removeFilter, label:node.title, node,
    }));
  }
  // Measure only visible controls. A scrolled-away result can hand off from the panel portrait.
  function visibleAnchor(node){
    if(!node)return null;
    const rect=node.getBoundingClientRect();
    const x=rect.left+rect.width/2, y=rect.top+rect.height/2;
    return rect.width && rect.height && node.contains(document.elementFromPoint(x,y))?{x,y}:null;
  }
  function motionEnabled(){
    return !document.hidden && !matchMedia('(prefers-reduced-motion: reduce)').matches &&
      !document.documentElement.hasAttribute('data-ui-motion-paused');
  }
  async function waitForMotion(animation,maxMs){
    if(!animation)return;
    let timer;
    try{
      await Promise.race([animation.finished,new Promise(resolve=>{timer=setTimeout(resolve,maxMs);})]);
    }catch{ /* Cancellation also releases the waiter. The delivery checks ownership before continuing. */ }
    finally{clearTimeout(timer);}
  }
  function deliverPaper(start,end,letter,quick,taskArt=''){
    if(!motionEnabled())return;
    if(!start || !end || Math.hypot(end.x-start.x,end.y-start.y)<=60)return;
    const kind=taskArt?'assistant-task-delivery':'assistant-filter-delivery';
    document.querySelector('.'+kind)?.remove();
    const layer=document.createElement('div');
    layer.className=`assistant-paper-delivery ${kind} in-flight`;
    layer.setAttribute('aria-hidden','true');
    // A viewport layer outside the zoomed application keeps both endpoints aligned.
    document.documentElement.append(layer);
    layer.style.setProperty('--landing-x',end.x+'px');
    layer.style.setProperty('--landing-y',end.y+'px');
    const dx=end.x-start.x;
    const crest=Math.max(24,Math.min(start.y,end.y)-Math.min(96,Math.abs(dx)*.13));
    const route=`M ${start.x} ${start.y} C ${start.x+dx*.26} ${start.y-48}, ${end.x-dx*.25} ${crest}, ${end.x} ${end.y}`;
    layer.style.setProperty('--delivery-path',`path("${route}")`);
    layer.classList.toggle('quick',quick);
    const inkId=`${kind}-ink`;
    layer.innerHTML=`<svg width="100%" height="100%" fill="none" aria-hidden="true"><defs>
      <linearGradient id="${inkId}"><stop stop-color="#5fbdaa"/><stop offset=".52" stop-color="#87acae"/><stop offset="1" stop-color="#c4b3d9"/></linearGradient>
      </defs><g stroke="url(#${inkId})" stroke-linecap="round">
      <path d="${route}" pathLength="1" class="delivery-halo"/><path d="${route}" pathLength="1" class="delivery-thread"/>
      </g></svg><i class="delivery-star"></i><i class="delivery-star"></i><i class="delivery-star"></i><i class="delivery-envelope"></i>`;
    if(letter || taskArt){
      const envelope=layer.querySelector('.delivery-envelope');
      envelope.classList.add('from-wing');
      if(letter){
        envelope.style.setProperty('--paper-scale',String(letter.width/30));
        envelope.style.setProperty('--paper-angle',letter.angle+'deg');
      }
      envelope.innerHTML=`<svg viewBox="0 0 28 19" width="30" height="21">${letter?.art || taskArt}</svg>`;
    }
    layer.addEventListener('animationend',event=>{
      if(event.animationName==='assistant-delivery-land')layer.remove();
    });
    setTimeout(()=>layer.remove(),2200);
    return layer;
  }
  let pendingTaskDelivery;
  window.mailaiDeliverFollowup = async (source, shortcut) => {
    if(!motionEnabled())return;
    const findDestination=()=>visibleAnchor(document.querySelector('#btn-todos .nav-icon')) || visibleAnchor(shortcut);
    const end=findDestination();
    if(!end)return;
    pendingTaskDelivery?.cancel();
    const pet=[document.querySelector('#assistant-panel .assistant-mini'),document.getElementById('assistant-orb')].find(visibleAnchor);
    const taskArt='<rect x="2" y="1" width="24" height="17" rx="3" fill="#fff9e5" stroke="#5b9380" stroke-width="1.2"/><path d="m6 8 2 2 4-4m2 2h7m-7 4h5" fill="none" stroke="#377a63" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>';
    const gesture=pet && window.mailaiCompanionMotion?.post(pet,end,true,taskArt);
    let layer;
    const delivery={cancel(){gesture?.cancel();layer?.remove();}};
    pendingTaskDelivery=delivery;
    try {
      const task=await gesture?.released;
      if(pendingTaskDelivery!==delivery || !source.isConnected)return;
      layer=deliverPaper(task || visibleAnchor(source),findDestination(),task,true,taskArt);
      await waitForMotion(layer?.querySelector('.delivery-envelope')?.getAnimations()[0],1650);
    } finally {
      if(pendingTaskDelivery===delivery)pendingTaskDelivery=null;
    }
  };
  function clearFilterFeedback(ownerDelivery){
    if(pendingDelivery!==ownerDelivery)pendingDelivery?.cancel();
    document.querySelector('#search-progress .assistant-filter-feedback')?.remove();
    const bar=document.getElementById('assistant-filter-bar');
    if(bar){const restore=document.getElementById('assistant-restore-mail-list');bar.hidden=!restore||restore.hidden;}
  }
  function showFilterFeedback(before){
    const host=document.getElementById('search-progress');
    let bar=document.getElementById('assistant-filter-bar');
    if(!bar&&host){bar=document.createElement('div');bar.id='assistant-filter-bar';bar.className='assistant-filter-bar';host.append(bar);}
    const chips=filterChips();
    const changed=chips.filter(chip=>!before.some(old=>old.field===chip.field && old.label===chip.label));
    const removed=before.filter(old=>!chips.some(chip=>chip.field===old.field));
    const primary=changed.filter(chip=>chip.field!=='mailbox');
    const note=document.createElement('small');
    note.className='assistant-filter-feedback';
    note.textContent=primary.length===1?t('appliedFilter').replace('{0}',primary[0].label):
      !changed.length && removed.length===1?t('removedFilter').replace('{0}',removed[0].label):t('updatedList');
    if(bar){bar.hidden=false;bar.prepend(note);}
    else host?.append(note);
  }
  function showListView(view, projection, delivery){
    if(view.account!==owner()||bulkOperationActive)return;
    clearMailSelection();
    ++mailboxNavigationRevision;
    unifiedMailbox=view.unified;selectedMailboxAccountId=view.selectedAccount;
    specialMailbox=view.special;currentServerFolder=view.folder;currentFilter={...view.filter};
    window.mailaiSetWorkflowFilter?.(view.workflow);
    setSegmentedFilter('filter-days', String(currentFilter.days));
    setSegmentedFilter('filter-priority',currentFilter.priority);
    document.getElementById('filter-domain').value=currentFilter.domain;
    document.getElementById('filter-attachments').checked=currentFilter.attachments;
    document.getElementById('filter-unread').checked=currentFilter.unread;
    document.getElementById('list-sort').value=currentFilter.sort;
    document.getElementById('global-search').value=currentFilter.search;
    updateActiveNav();renderSidebarAccounts();
    runGlobalSearch({projection,type:'assistant',delivery});
  }
  async function showInList(run, ids, source){
    if(bulkOperationActive || (run && !current(run)))return;
    const handoff=run?.handoff;
    if(handoff?.all_accounts && handoff.criteria.mailbox!=='inbox')return;
    const view=listView();
    const old=mailSearchState.revision===searchRevision && mailSearchState.projection;
    const quick=Boolean(old?.runId && run?.previous_run_id===old.runId);
    const previous=old?.account===owner()?old.previous:view;
    const query=ids?t('referenceFilter').replace('{0}',ids.length):run.list_query;
    if(!query)return;
    const mailbox=handoff?.criteria.mailbox || run?.conditions?.find(item=>item.field==='mailbox')?.value;
    const status=!ids && !handoff?.all_accounts && ['inbox','trash','spam','quarantine'].includes(mailbox)?mailbox:'';
    const before=filterChips();
    const message=source || messages.get(run?.id);
    pendingDelivery?.cancel();
    const originalView=viewKey(), conversation=assistantConversationId;
    const selection=new Set(selectedMailIds);
    const portrait=document.querySelector('#assistant-panel .assistant-mini');
    const list=document.getElementById('email-list');
    let layer,gesture,outgoing;
    const card=message?.querySelector('.assistant-search-result');
    const progress=document.createElement('strong');
    progress.className='assistant-delivery-status';
    progress.setAttribute('role','status');
    card?.querySelector('header')?.after(progress);
    card?.classList.add('is-delivering');
    const delivery={
      finish(){
        card?.classList.remove('is-delivering');
        progress.remove();
        if(pendingDelivery===delivery){
          list.classList.remove('assistant-list-loading');
          pendingDelivery=null;
        }
      },
      cancel(){gesture?.cancel();outgoing?.cancel();layer?.remove();delivery.finish();},
      chipsChanged(prior){
        if(pendingDelivery!==delivery || !motionEnabled())return;
        const chips=filterChips();
        for(const chip of chips){
          const oldChip=prior.find(old=>old.field===chip.field && old.label===chip.label);
          const rect=chip.node.getBoundingClientRect();
          if(oldChip){
            const dx=oldChip.rect.left-rect.left,dy=oldChip.rect.top-rect.top;
            if(dx || dy)chip.node.animate([{transform:`translate(${dx}px,${dy}px)`},{transform:'none'}],{duration:220});
          }else{
            chip.node.animate([{boxShadow:'inset 0 0 0 2px var(--accent)',opacity:.55},{boxShadow:'inset 0 0 0 0 transparent',opacity:1}],{duration:750});
          }
        }
        for(const old of prior.filter(old=>!chips.some(chip=>chip.field===old.field && chip.label===old.label))){
          const ghost=old.node.cloneNode(true);
          ghost.inert=true;ghost.setAttribute('aria-hidden','true');
          ghost.className='assistant-chip-leaving';
          Object.assign(ghost.style,{left:old.rect.x+'px',top:old.rect.y+'px',width:old.rect.width+'px',height:old.rect.height+'px'});
          document.documentElement.append(ghost);
          const fade=ghost.animate([{opacity:.95},{opacity:0,transform:'translateY(-6px)'}],{duration:260,fill:'both'});
          fade.finished.finally(()=>ghost.remove());
        }
      },
      captureChips(){return filterChips().map(chip=>({...chip,rect:chip.node.getBoundingClientRect()}));},
      applied(){
        if(pendingDelivery!==delivery)return;
        showFilterFeedback(before);
        list.classList.remove('assistant-list-loading');
        if(motionEnabled() && list.getClientRects().length)list.animate([
          {opacity:0,transform:'translateY(5px)'},{opacity:1,transform:'none'},
        ],{id:'assistant-list-arrive',duration:300,easing:'cubic-bezier(.2,.75,.3,1)'});
      },
    };
    pendingDelivery=delivery;
    function stillCurrent(){
      if(pendingDelivery!==delivery)return false;
      const panel=document.getElementById('assistant-panel');
      if(originalView===viewKey() && conversation===assistantConversationId && !bulkOperationActive &&
         selection.size===selectedMailIds.size && [...selection].every(id=>selectedMailIds.has(id)) &&
         !panel.inert && !panel.classList.contains('hidden'))return true;
      delivery.cancel();return false;
    }
    const target=visibleAnchor(document.getElementById('btn-filter-panel'));
    let letter=null;
    if(motionEnabled() && target && visibleAnchor(portrait)){
      gesture=window.mailaiCompanionMotion?.post(portrait,target,quick);
      if(gesture)letter=await gesture.released;
      if(!stillCurrent())return;
    }
    progress.textContent=t('deliveringFilters');
    layer=deliverPaper(letter || visibleAnchor(portrait) || visibleAnchor(message?.querySelector('[data-search-list], .assistant-list-link')),
      visibleAnchor(document.getElementById('btn-filter-panel')),letter,quick);
    const flight=layer?.querySelector('.delivery-envelope')?.getAnimations()[0];
    if(flight)await waitForMotion(flight,1650);
    if(!stillCurrent())return;
    progress.textContent=t('applyingFilters');
    if(motionEnabled() && list.getClientRects().length){
      outgoing=list.animate([{opacity:1,transform:'none'},{opacity:0,transform:'translateY(-3px)'}],
        {id:'assistant-list-leave',duration:160,easing:'ease-in',fill:'forwards'});
      await waitForMotion(outgoing,350);
      outgoing.cancel();
      if(!stillCurrent())return;
      list.classList.add('assistant-list-loading');
    }
    showListView({...view,unified:Boolean(handoff?.all_accounts),selectedAccount:handoff?.all_accounts?'':owner(),
      folder:'',special:['sent','drafts'].includes(mailbox)?mailbox:'',workflow:'all',
      filter:{...view.filter,status,verdict:'',category:'',mailTags:[],days:9999,priority:'',domain:'',
        attachments:false,unread:false,search:query}},
      {query,runId:run?.id,canonical:ids?null:run?.list_canonical,ids,excluded:run?.excluded_ids,account:owner(),previous},delivery);
  }
  function restoreList(){
    const projection=mailSearchState.projection;
    if(mailSearchState.revision===searchRevision && projection?.account===owner())showListView(projection.previous,null);
  }
  function canProject(run){
    return run.list_query && (!run.handoff?.all_accounts || run.handoff.criteria.mailbox==='inbox');
  }
  function canAutoApply(node){
    return node._listViewKey===viewKey() && !selectedMailIds.size &&
      !document.getElementById('assistant-panel').classList.contains('hidden');
  }
  function completeReferences(node,sources){
    if(canAutoApply(node))showInList(null,sources.map(source=>source.id),node);
  }
  function idle(){
    if(!assistantController)document.querySelectorAll('[data-search-pending]').forEach(node=>delete node.dataset.searchPending);
    document.querySelectorAll('[data-search-loop-action],[data-search-edit],[data-search-remove],[data-search-pick-sender],[data-search-pick-action],[data-search-followup],[data-search-switch-account],[data-search-loop-clue],[data-search-loop-more],[data-search-loop-source],[data-search-loop-retry],.assistant-search-clue :is(input,select,button)').forEach(button=>{button.disabled=Boolean(assistantController||opening);});
    for(const [id,node] of messages){
      node.querySelectorAll('[data-search-loop-source]').forEach(button=>{
        const busy=opening?.runId===id && opening.emailId===Number(button.dataset.searchLoopSource);
        button.classList.toggle('is-opening',busy);
        if(busy)button.setAttribute('aria-busy','true');else button.removeAttribute('aria-busy');
        const label=button.querySelector('[data-search-open-label]');if(label)label.textContent=busy?t('openingMail'):t('openMail');
        if(runs.get(id)?.reviewedId===Number(button.dataset.searchLoopSource))button.setAttribute('aria-current','true');else button.removeAttribute('aria-current');
      });
      const status=node.querySelector('.assistant-search-open-status');
      node.querySelectorAll('[data-search-source-details]').forEach(button=>{
        if(runs.get(id)?.reviewedId===Number(button.dataset.searchSourceDetails))button.setAttribute('aria-current','true');else button.removeAttribute('aria-current');
      });
      if(status)status.hidden=opening?.runId!==id;
    }
  }
  function summary(run,editable){
    const labels={correspondent:t('correspondent'),sender:t('sender'),recipient:t('recipient'),subject:t('subject'),filename:t('filename'),after:t('after'),before:t('before'),state:t('state'),category:t('category'),mailbox:mailaiText('邮件范围')};
    const mailboxes={inbox:mailaiText('收件箱'),sent:mailaiText('已发送'),drafts:mailaiText('草稿'),trash:mailaiText('已删除'),spam:mailaiText('垃圾邮件'),quarantine:mailaiText('隔离区')};
    const states={unhandled:mailaiText('待处理'),reply:mailaiText('待回复'),waiting:mailaiText('等待反馈'),later:mailaiText('稍后处理'),done:mailaiText('已完成'),due:mailaiText('等待反馈已到期'),focus:mailaiText('重点邮件')};
    const removeBtn=(field,text)=>`<button type="button" class="assistant-search-chip-remove" data-search-remove="${esc(field)}" data-search-remove-label="${esc(text)}" aria-label="${esc(t('removeCondition')+': '+text)}" title="${esc(t('removeCondition')+': '+text)}">×</button>`;
    const chips=(run.conditions || []).filter(c=>c.field!=='mailbox'||c.value!=='all').map(c=>{
      const value=c.field==='state' ? states[c.value] || c.value : c.field==='mailbox'?mailboxes[c.value] || c.value:c.value;
      const text=c.field==='has_attachment'?t('withAttachments'):c.field==='unread'?t('unread'):`${labels[c.field] || c.field}: ${value}`;
      if(editable&&c.field==='sender')return `<span class="assistant-search-chip"><button type="button" class="assistant-search-condition" data-search-edit="set_sender" aria-expanded="false" aria-controls="search-clue-${esc(run.id)}" aria-label="${esc(t('editSender'))}" title="${esc(t('editSender')+' · '+text)}"><span>${esc(text)}</span><span aria-hidden="true">✎</span></button>${removeBtn(c.field,text)}</span>`;
      if(editable)return `<span class="assistant-search-chip" title="${esc(text)}"><span>${esc(text)}</span>${removeBtn(c.field,text)}</span>`;
      return `<span title="${esc(text)}">${esc(text)}</span>`;
    });
    if(run.keywords?.length){
      const text=`${t('keywordsLabel')}: ${run.keywords.join(' · ')}`;
      chips.push(editable?`<span class="assistant-search-chip"><button type="button" class="assistant-search-condition" data-search-edit="set_keywords" aria-expanded="false" aria-controls="search-clue-${esc(run.id)}" aria-label="${esc(t('editKeywords'))}" title="${esc(t('editKeywords')+' · '+text)}"><span>${esc(text)}</span><span aria-hidden="true">✎</span></button>${removeBtn('keywords',text)}</span>`:`<span title="${esc(text)}">${esc(text)}</span>`);
    }
    return chips.join('');
  }
  function formatCountHeading(run){
    const byField=Object.fromEntries((run.conditions||[]).map(item=>[item.field,item.value]));
    const keys=Object.keys(byField).filter(k=>k!=='mailbox'||byField[k]!=='all');
    if(byField.sender && keys.every(k=>k==='sender')){
      return {simple:true, line:t('senderCount').replace('{sender}',byField.sender).replace('{count}',run.total_matches)};
    }
    const allowed=new Set(['after','before','mailbox','unread','has_attachment']);
    if(keys.length && keys.every(k=>allowed.has(k)) && (!byField.mailbox || byField.mailbox==='inbox' || byField.mailbox==='all')){
      const period=byField.after&&byField.before?(byField.after===byField.before?byField.after:t('periodRange').replace('{0}',byField.after).replace('{1}',byField.before)):
        byField.after?t('periodSince').replace('{0}',byField.after):
        byField.before?t('periodThrough').replace('{0}',byField.before):'';
      const flagParts=[];
      if(byField.unread)flagParts.push(t('flagUnread'));
      if(byField.has_attachment)flagParts.push(t('flagAttachment'));
      const flags=flagParts.length?t('flagsPrefix').replace('{flags}',flagParts.join(t('flagsJoin'))):'';
      const inbox=byField.mailbox==='inbox';
      const template=period?(inbox?'periodInboxCount':'periodCount'):(inbox?'inboxCount':'flagCount');
      return {simple:false, line:t(template).replace('{period}',period).replace('{count}',run.total_matches).replace('{flags}',flags)};
    }
    return {simple:false, line:t('filteredCount').replace('{count}',run.total_matches)};
  }
  function syncBoundaryHtml(run){
    return run.sync_earliest_date?`<small class="assistant-search-boundary">${esc(t('syncBoundary').replace('{0}',run.sync_earliest_date))}</small>`:'';
  }
  function quickFollowupsHtml(run, active){
    if(!active || !Number.isInteger(run.total_matches) || run.total_matches<=0)return '';
    const hasField=f=>(run.conditions||[]).some(c=>c.field===f);
    const pills=[
      `<button type="button" class="assistant-search-followup-chip" data-search-followup="summarize">${esc(t('followupSummarize'))}</button>`,
      `<button type="button" class="assistant-search-followup-chip" data-search-followup="todos">${esc(t('followupTodos'))}</button>`,
    ];
    if(!hasField('unread'))pills.push(`<button type="button" class="assistant-search-followup-chip" data-search-followup="unread">${esc(t('followupUnread'))}</button>`);
    else if(!hasField('has_attachment'))pills.push(`<button type="button" class="assistant-search-followup-chip" data-search-followup="attachment">${esc(t('followupAttachment'))}</button>`);
    return `<div class="assistant-search-quick-followups">${pills.join('')}</div>`;
  }
  function clueVisibility(node,visible,trigger){
    const form=node.querySelector('.assistant-search-clue');if(!form)return;
    if(trigger)form._returnFocus=trigger;
    form.hidden=!visible;
    node.querySelectorAll('[data-search-edit],[data-search-loop-clue]').forEach(button=>button.setAttribute('aria-expanded',String(visible&&button===form._returnFocus)));
    if(visible){form.querySelector('input').focus();form.querySelector('input').select();}
    else if(form._returnFocus?.isConnected)form._returnFocus.focus({preventScroll:true});
  }
  function openClue(node,run,trigger,action){
    const form=node.querySelector('.assistant-search-clue');if(!form)return;
    const sender=action?action==='set_sender':!(run.conditions||[]).some(c=>c.field==='sender');
    form.querySelector('select').value=sender?'set_sender':'set_keywords';
    form.querySelector('.assistant-search-clue-label').textContent=t(sender?'sender':'topicWord');
    const input=form.querySelector('input');input.placeholder=t(sender?'senderPlaceholder':'keywordPlaceholder');
    input.value=action?(sender?(run.conditions||[]).find(c=>c.field==='sender')?.value||'':(run.keywords||[]).join(' ')):'';
    form.dataset.originalValue=input.value.trim();form.dataset.originalAction=form.querySelector('select').value;
    clueVisibility(node,true,trigger);
  }
  function sourceTime(value){
    const date=new Date(value);
    return Number.isNaN(date.getTime())?String(value).slice(0,16):date.toLocaleString(currentI18nLanguage(),{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
  }
  function disclosureLabel(run, expanded, hiddenCount) {
    const exact=Number.isInteger(run.total_matches);
    if (expanded) return t(exact?'collapseMatches':'collapseSources');
    return t(exact&&run.hasMore?'expandLoaded':'more').replace('{0}',hiddenCount);
  }
  function render(id){
    const run=runs.get(id),node=messages.get(id);if(!run||!node?.isConnected)return;
    node.dataset.searchRunId=id;
    if(run.presentation==='summary'){
      node.querySelector('[data-retry-summary]')?.remove();
      if(run.summary_retry && run.status==='complete'){
        const button=document.createElement('button');
        button.type='button';button.dataset.retrySummary='';button.className='assistant-list-link';button.textContent=t('retrySummary');
        node.querySelector('.assistant-bubble').append(button);
      }
      return;
    }
    node.querySelector('.assistant-sources')?.remove();
    node.querySelector('.assistant-search-result')?.remove();
    if(run.clarification)return;
    if(run.handoff){
      if(run.account_summary){
        if(run.status==='complete')node.querySelector('.assistant-answer')?.remove();
        const items=run.account_summary.accounts || [];
        const maxCount=Math.max(1, ...items.map(item=>item.count||0));
        const rowsHtml=items.length?`<div class="assistant-search-ranking">${items.map((item,idx)=>{
          const pct=item.count?Math.max(8, Math.round((item.count/maxCount)*100)):0;
          return `<button type="button" class="assistant-search-rank-row" data-search-switch-account="${esc(item.account_id)}" title="${esc(item.user)}">
            <span class="assistant-search-rank-index">${idx+1}</span>
            <span class="assistant-search-rank-main"><b>${esc(item.user)}</b>${pct?`<i class="assistant-search-rank-bar" style="width:${pct}%"></i>`:''}</span>
            <strong class="assistant-search-rank-count">${esc(t('rankingCount').replace('{0}',item.count))}</strong>
          </button>`;
        }).join('')}</div><small class="assistant-search-scope">${esc(t('accountSummaryHint'))}</small>`:'';
        node.querySelector('.assistant-bubble').insertAdjacentHTML('beforeend',`<section class="assistant-search-result ranking-only" aria-label="${esc(t('results'))}">
          <header><b>${esc(t('accountSummaryHeading').replace('{0}',run.account_summary.total))}</b></header>
          <div class="assistant-search-conditions">${summary(run,false)}</div>
          ${rowsHtml}
          <div class="assistant-search-actions">${canProject(run)?`<button type="button" data-search-list>${esc(t('showList'))}</button>`:''}<button type="button" data-search-open-advanced>${esc(t('openAdvanced'))}</button></div>
        </section>`);
        const advBtn=node.querySelector('[data-search-open-advanced]');
        if(advBtn){
          advBtn.disabled=!current(run)||run.status!=='complete';
          advBtn.onclick=()=>{if(current(run))window.mailaiProductivity.openSearch(run.handoff.criteria,run.handoff.all_accounts);};
        }
        idle();
        return;
      }
      const section=document.createElement('section');
      section.className='assistant-search-result';
      const button=document.createElement('button');
      button.type='button';
      button.textContent=t('openAdvanced');
      button.disabled=!current(run)||run.status!=='complete';
      button.onclick=()=>{if(current(run))window.mailaiProductivity.openSearch(run.handoff.criteria,run.handoff.all_accounts);};
      section.append(button);
      if(canProject(run)){
        const listButton=document.createElement('button');
        listButton.type='button';listButton.dataset.searchList='';listButton.textContent=t('showList');
        section.append(listButton);
      }
      node.querySelector('.assistant-bubble').append(section);
      return;
    }
    const sources=run.sources || [];
    const found=sources.find(source=>Number(source.id)===Number(run.found_id));
    const exact=Number.isInteger(run.total_matches);
    if(exact && run.status==='complete' && !node.querySelector('.assistant-harness-steps'))node.querySelector('.assistant-answer')?.remove();
    const heading=found?t('found'):exact?t('matchCount').replace('{0}',run.total_matches):sources.length?t('candidates'):t('empty');
    const active=id===latest && run.status==='complete';
    if(run.presentation==='ranking' && run.status==='complete'){
      const items=run.ranking || [];
      const kind=run.ranking_kind || 'sender';
      const headingKey=kind==='date'?'dateRankingHeading':kind==='category'?'categoryRankingHeading':'rankingHeading';
      const hintKey=kind==='date'?'dateRankingHint':kind==='category'?'categoryRankingHint':'rankingHint';
      const maxCount=Math.max(1, ...items.map(item=>item.count||0));
      const rowsHtml=items.length?`<div class="assistant-search-ranking">${items.map((item,idx)=>{
        const pct=Math.max(8, Math.round((item.count/maxCount)*100));
        const action=item.pick_action !== undefined ? item.pick_action : 'set_sender';
        const val=item.pick_value !== undefined ? item.pick_value : (item.addr || item.label);
        const inner=`<span class="assistant-search-rank-index">${idx+1}</span>
          <span class="assistant-search-rank-main"><b>${esc(item.label)}</b><i class="assistant-search-rank-bar" style="width:${pct}%"></i></span>
          <strong class="assistant-search-rank-count">${esc(t('rankingCount').replace('{0}',item.count))}</strong>`;
        if(!action || !val)return `<div class="assistant-search-rank-row is-static">${inner}</div>`;
        const attrs=action==='set_sender'?`data-search-pick-sender="${esc(val)}"`:`data-search-pick-action="${esc(action)}" data-search-pick-value="${esc(val)}" data-search-pick-label="${esc(item.label)}"`;
        return `<button type="button" class="assistant-search-rank-row" ${attrs} title="${esc(item.label+(item.addr&&item.addr!==item.label?' · '+item.addr:''))}">${inner}</button>`;
      }).join('')}</div><small class="assistant-search-scope">${esc(t(hintKey))}</small>`:`<p class="assistant-search-open-error">${esc(t('rankingEmpty'))}</p>`;
      node.querySelector('.assistant-bubble').insertAdjacentHTML('beforeend',`<section class="assistant-search-result ranking-only" aria-label="${esc(t('results'))}">
        <header><b>${esc(t(headingKey).replace('{0}',run.total_matches))}</b></header>
        <div class="assistant-search-conditions">${summary(run,active)}</div>
        ${syncBoundaryHtml(run)}
        ${rowsHtml}
        ${canProject(run)?`<button type="button" class="assistant-list-link" data-search-list>${esc(t('viewCount'))}</button>`:''}
      </section>`);
      idle();
      return;
    }
    if(run.presentation==='count' && run.status==='complete'){
      const {simple, line}=formatCountHeading(run);
      node.querySelector('.assistant-bubble').insertAdjacentHTML('beforeend',`<section class="assistant-search-result count-only"><header>${esc(line)}</header>
        ${simple?'':`<div class="assistant-search-conditions">${summary(run,active)}</div>`}
        ${syncBoundaryHtml(run)}
        <button type="button" class="assistant-list-link" data-search-list>${esc(t('viewCount'))}</button>
        ${quickFollowupsHtml(run,active)}</section>`);
      idle();
      return;
    }
    const scope=exact?t(run.conditions?.some(condition=>condition.field==='mailbox' && condition.value!=='all')?'syncedScope':'normalScope'):t('localScope');
    const shown=found?[found]:sources;
    const expanded=Boolean(run.expanded)&&!found;
    const adjustment={relax_dates:'datesChanged',relax_keywords:'keywordsChanged',set_sender:'senderChanged',set_keywords:'clueChanged',remove_condition:'conditionRemoved',undo:'undone'}[run.adjustment];
    const actions=(run.actions || []).filter(action=>action!=='undo').slice(0,2);
    const clueIsSender=!(run.conditions || []).some(condition=>condition.field==='sender');
    const sourceRows=shown.map((source,index)=>{
      const details=run.details?.has(Number(source.id))||false,subject=source.subject||mailaiText('（无主题）');
      const detailId=`search-source-${run.id}-${Number(source.id)}`;
      return `<div class="assistant-search-candidate" ${index>=3&&!expanded?'hidden':''}>
        <button type="button" class="assistant-search-source" data-search-source-details="${Number(source.id)}" aria-expanded="${details}" aria-controls="${esc(detailId)}" aria-label="${esc((details?t('hideDetails'):t('showDetails'))+': '+subject)}" title="${esc([subject,source.match_reason,source.from_name,source.from_addr].filter(Boolean).join('\n'))}" ${index>=3&&!expanded?'hidden':''}>
          <span class="assistant-search-source-index">${index+1}</span><span><b>${esc(subject)}</b><small>${esc([source.from_name || source.from_addr,String(source.date || '').slice(0,10)].filter(Boolean).join(' · '))}</small>${source.match_reason?`<em class="assistant-search-match-tag">${esc(source.match_reason)}</em>`:''}</span><span class="assistant-search-source-chevron" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="m6 8 4 4 4-4"/></svg></span>
        </button>
        <div class="assistant-search-detail" id="${esc(detailId)}" ${details?'':'hidden'}>
          ${source.match_reason?`<p class="assistant-search-match-reason"><span>${esc(source.match_reason)}</span></p>`:''}
          <dl><dt>${esc(t('sender'))}</dt><dd>${esc(source.from_addr||source.from_name||'')}</dd>${source.date?`<dt>${esc(t('date'))}</dt><dd><time datetime="${esc(source.date)}">${esc(sourceTime(source.date))}</time></dd>`:''}</dl>
          ${source.preview?`<p class="assistant-search-excerpt"><strong>${esc(t('preview'))}</strong>${esc(source.preview)}</p>`:''}
          <footer class="assistant-search-detail-actions"><button type="button" class="assistant-search-open-mail" data-search-loop-source="${Number(source.id)}" aria-label="${esc(t('openMail')+': '+subject)}" title="${esc(subject)}"><span data-search-open-label>${esc(t('openMail'))}</span><span class="assistant-search-source-open" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="M4 10h12m-5-5 5 5-5 5"/></svg></span></button></footer>
        </div>
      </div>`;
    }).join('');
    const html=`<section class="assistant-search-result${found?' is-found':''}" aria-label="${esc(t('results'))}">
      <header><b>${esc(heading)}</b>${sources.length&&!found&&!exact?`<small>${sources.length}</small>`:''}</header>
      <div class="assistant-search-conditions">${summary(run,active&&!found)}</div>
      <small class="assistant-search-scope">${esc(run.account_user)} · ${esc(scope)}</small>
      ${syncBoundaryHtml(run)}
      ${run.status==='complete'&&(canProject(run)||sources.length)?`<button type="button" class="assistant-list-link" data-search-list>${esc(t(canProject(run)?'showList':'showReferences'))}</button>`:''}
      ${adjustment?`<small class="assistant-search-change" role="status">${esc(t(adjustment))}</small>`:''}
      ${run.excluded_count?`<small class="assistant-search-skipped">${esc(t('skipped').replace('{0}',run.excluded_count))}</small>`:''}
      <p class="assistant-search-open-status" role="status" hidden>${esc(t('opening'))}</p>
      <div class="assistant-search-source-list">${sourceRows}</div>
      ${shown.length>3?`<button type="button" class="assistant-search-more" data-search-loop-more data-expanded="${expanded}" aria-expanded="${expanded}">${esc(disclosureLabel(run,expanded,shown.length-3))}</button>`:''}
      ${run.hasMore&&!found?`<button type="button" data-search-next-page ${run.loadingPage?'disabled aria-busy="true"':''}>${esc(t(run.loadingPage?'loadingMatches':'moreMatches'))}</button>`:''}
      ${!found?quickFollowupsHtml(run,active):''}
      ${active?`<div class="assistant-search-controls">${found?`<button type="button" data-search-loop-action="resume">${esc(t('continue'))}</button>`:
      `<div class="assistant-search-actions">${actions.map(action=>`<button type="button" data-search-loop-action="${action}" title="${esc(action==='exclude_results'?t('wrongHint'):t(actionNames[action]))}">${esc(t(actionNames[action]))}</button>`).join('')}<button type="button" data-search-loop-clue aria-expanded="false" aria-controls="search-clue-${esc(run.id)}">${esc(t('clue'))}</button></div>
      <form id="search-clue-${esc(run.id)}" class="assistant-search-clue" hidden><label><span>${esc(t('clueType'))}</span><select aria-label="${esc(t('clueType'))}"><option value="set_sender" ${clueIsSender?'selected':''}>${esc(t('sender'))}</option><option value="set_keywords" ${clueIsSender?'':'selected'}>${esc(t('topicWord'))}</option></select></label><label><span class="assistant-search-clue-label">${esc(t(clueIsSender?'sender':'topicWord'))}</span><input maxlength="250" placeholder="${esc(t(clueIsSender?'senderPlaceholder':'keywordPlaceholder'))}" required></label><div><button type="submit">${esc(t('searchAgain'))}</button><button type="button" data-search-loop-cancel>${esc(t('cancel'))}</button></div></form>`}
      <div class="assistant-search-secondary">${!found&&run.actions?.includes('undo')?`<button type="button" data-search-loop-action="undo">${esc(t('undo'))}</button>`:''}<button type="button" data-search-loop-action="new">${esc(t('new'))}</button></div></div>`:
      run.status==='error'?`<button type="button" data-search-loop-action="retry">${esc(t('retry'))}</button>`:`<small>${esc(t('previous'))}</small>`}
    </section>`;
    node.querySelector('.assistant-bubble').insertAdjacentHTML('beforeend',html);
    if(!found){const controls=node.querySelector('.assistant-search-controls');if(controls)node.querySelector('.assistant-search-source-list').before(controls);}
    idle();
  }
  function remember(node,meta,sources){
    const previous=runs.get(meta.id);
    const run={...meta,account:owner(),sources,details:previous?.details,expanded:previous?.expanded,
      hasMore:Number.isInteger(meta.total_matches) && meta.total_matches>sources.length};runs.set(run.id,run);messages.set(run.id,node);
    if(run.status==='complete')latest=run.id;
    render(run.id);
  }
  function focusLatest(){const node=messages.get(latest);if(!node?.isConnected)return;window.mailaiAssistantScroll?.pause();const host=document.getElementById('assistant-messages');const box=host.getBoundingClientRect();host.scrollTop+=(node.getBoundingClientRect().top-box.top)/(box.height/host.clientHeight || 1);}
  function complete(node,meta,sources,autoFilter){
    const follow=window.mailaiAssistantScroll?.isFollowing()??true;
    remember(node,meta,sources);
    const run=runs.get(meta.id);
    if(autoFilter && run.status==='complete' && !run.clarification && canAutoApply(node)){
      if(canProject(run))showInList(run);
      else if(!run.handoff && !run.clarification)showInList(run,run.sources.map(source=>source.id));
    }
    for(const id of runs.keys())if(id!==meta.id)render(id);
    if(follow)queueMicrotask(focusLatest);
  }
  function restore(node,meta,sources){const previous=latest;remember(node,meta,sources);if(previous&&previous!==latest)render(previous);}
  function begin(node,mode){pendingDelivery?.cancel();node._listViewKey=viewKey();failedNode=null;document.querySelectorAll('[data-search-loop-retry]').forEach(button=>button.remove());if(mode)node.dataset.searchPending='true';idle();}
  function failed(node){failedNode=node;node.querySelector('.assistant-bubble').insertAdjacentHTML('beforeend',`<button type="button" class="assistant-search-inline-retry" data-search-loop-retry>${esc(t('retry'))}</button>`);}
  function refine(run,action,value='',label=''){
    if(!current(run)||assistantController||opening)return;
    if(action==='new'){
      resetAssistantConversation();assistantSearchMode=true;assistantPinnedScope=null;
      document.getElementById('assistant-scope').value='account';
      const input=document.getElementById('assistant-input');input.value='';input.placeholder=t('newPlaceholder');
      window.resizeAssistantInput?.();input.focus();return;
    }
    const question=action==='set_sender'?t('senderQuestion').replace('{0}',value):action==='set_keywords'?t('keywordQuestion').replace('{0}',value):action==='remove_condition'?t('removeQuestion').replace('{0}',label||value):action==='refine_filters'?(label||value):t(actionNames[action]);
    askAssistant(question,null,[],[],false,{searchMode:true,searchRequest:{search_run_id:run.id,search_action:action,search_value:value}});
  }
  async function mark(run,emailId){
    const account=owner();
    const meta=await api(`/api/assistant/search-runs/${run.id}/found`,{accountId:account,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email_id:emailId})});
    if(account!==owner()||!current(run))return;
    runs.set(run.id,{...run,...meta});render(run.id);return true;
  }
  async function restorePosition(context){
    await new Promise(resolve=>requestAnimationFrame(resolve));
    if(context.account!==owner()||context.conversation!==assistantConversationId)return;
    const node=messages.get(context.runId),run=runs.get(context.runId);
    if(!node||!run)return;
    let changed=false;
    if(context.expanded&&!run.expanded&&!run.found_id){run.expanded=true;changed=true;}
    if(context.detailsExpanded&&!run.details?.has(context.emailId)){if(!run.details)run.details=new Set();run.details.add(context.emailId);changed=true;}
    if(changed)render(run.id);
    const source=node.querySelector(`[data-search-source-details="${context.emailId}"]`);
    source?.focus({preventScroll:true});
    window.mailaiAssistantScroll?.restore(context.scrollTop);
  }
  async function returnToResults(){
    const context=reader;if(!context||context.account!==owner())return;
    if(assistantConversationId!==context.conversation)await loadAssistantConversation(context.conversation);
    if(context.account!==owner())return;
    openAssistant();await restorePosition(context);
  }
  async function openSource(run,emailId){
    if(!current(run)||assistantController||opening)return;
    const account=owner(),conversation=assistantConversationId;
    const ticket={account,conversation,emailId,runId:run.id,expanded:Boolean(run.expanded),detailsExpanded:Boolean(run.details?.has(emailId)),scrollTop:host.scrollTop};opening=ticket;idle();
    try{
      await goToAssistantEmail(emailId);
      if(opening!==ticket||account!==owner()||conversation!==assistantConversationId||selectedEmailId!==emailId)return;
      if(!selectedEmailDetail){
        openAssistant();const node=messages.get(run.id);node?.querySelector('.assistant-search-open-error')?.remove();
        node?.querySelector('.assistant-search-source-list')?.insertAdjacentHTML('beforebegin',`<p class="assistant-search-open-error" role="alert">${esc(t('openFailed'))}</p>`);
        await restorePosition(ticket);return;
      }
      if(run.status!=='complete')return;
      run.reviewedId=emailId;
      reader=ticket;
      const bar=document.createElement('div');bar.className='assistant-search-return';
      const canConfirm=run.source_ids?.includes(emailId);
      bar.innerHTML=`<span>${esc(t('reviewing'))}</span><div><button type="button" data-search-return>${esc(t('back'))}</button>${canConfirm?`<button type="button" data-search-found>${esc(t('thisOne'))}</button>`:''}</div>`;
      document.getElementById('reading-content').before(bar);
      bar.querySelector('[data-search-return]').onclick=returnToResults;
      bar.querySelector('[data-search-found]')?.addEventListener('click',async()=>{
        const context=reader;if(!context)return;
        bar.querySelectorAll('button').forEach(button=>button.disabled=true);
        try{if(await mark(run,emailId) && reader===context){await returnToResults();clearReader();}}
        catch(error){if(account===owner())toast(mailaiSystemMessage(error.message),'error');}
        finally{bar.querySelectorAll('button').forEach(button=>button.disabled=false);}
      });
    }catch(error){if(account===owner()&&conversation===assistantConversationId){openAssistant();await restorePosition(ticket);toast(mailaiSystemMessage(error.message),'error');}}
    finally{if(opening===ticket)opening=null;idle();}
  }
  async function loadMore(run, button) {
    if (!current(run) || assistantController || opening || run.loadingPage || !run.hasMore) return;
    const tail=run.sources.at(-1);
    if (!tail) return;
    run.loadingPage=true;
    button.disabled=true;
    button.setAttribute('aria-busy','true');
    button.textContent=t('loadingMatches');
    try {
      const query=new URLSearchParams({cursor_date:tail.date||'',cursor_id:tail.id});
      const page=await api(`/api/assistant/search-runs/${run.id}/results?${query}`,{accountId:run.account});
      if(!current(run) || runs.get(run.id)!==run) return;
      const shown=new Set(run.sources.map(source=>source.id));
      const added=page.sources.filter(source=>!shown.has(source.id));
      run.sources.push(...added);
      run.hasMore=page.has_more && added.length>0;
      run.expanded=true;
      run.loadingPage=false;
      render(run.id);
      const node=messages.get(run.id);
      window.mailaiAssistantScroll?.pause();
      (added.length ? node?.querySelector(`[data-search-source-details="${Number(added[0].id)}"]`) :
        node?.querySelector('[data-search-loop-more]'))?.focus();
    } catch(error) {
      if(current(run))toast(mailaiSystemMessage(error.message),'error');
    } finally {
      run.loadingPage=false;
      if(runs.get(run.id)===run){
        const control=messages.get(run.id)?.querySelector('[data-search-next-page]');
        if(control){control.disabled=false;control.removeAttribute('aria-busy');control.textContent=t('moreMatches');}
      }
    }
  }
  const host=document.getElementById('assistant-messages');
  host.addEventListener('click',async event=>{
    const references=event.target.closest('[data-list-references]');
    if(references){
      if(references.dataset.sourceAccount===owner())showInList(null,[...references.closest('.assistant-sources').querySelectorAll('[data-email-id]')].map(button=>Number(button.dataset.emailId)),references.closest('.assistant-sources'));
      return;
    }
    const node=event.target.closest('[data-search-run-id]'),run=runs.get(node?.dataset.searchRunId);
    if(node&&!run&&assistantController&&event.target.closest('[data-email-id]')){event.preventDefault();event.stopImmediatePropagation();return;}
    if(event.target.closest('[data-search-loop-retry]')){event.stopImmediatePropagation();if(failedNode===event.target.closest('.assistant-message')&&!assistantController)document.getElementById('assistant-retry').click();return;}
    if(!run)return;
    if(event.target.closest('[data-retry-summary]')){
      if(current(run) && !assistantController)askAssistant(t('retrySummary'),null,[],[],false,{searchMode:true,searchRequest:{search_run_id:run.id,search_action:'summarize_results'}});
      return;
    }
    if(event.target.closest('[data-search-list]')){
      showInList(run,canProject(run)?null:run.sources.map(source=>source.id));return;
    }
    const nextPage=event.target.closest('[data-search-next-page]');
    if(nextPage){void loadMore(run,nextPage);return;}
    const detail=event.target.closest('[data-search-source-details]');
    if(detail){
      event.preventDefault();event.stopImmediatePropagation();
      const id=Number(detail.dataset.searchSourceDetails),expanded=detail.getAttribute('aria-expanded')!=='true';
      if(!run.details)run.details=new Set();if(expanded)run.details.add(id);else run.details.delete(id);
      detail.focus({preventScroll:true});
      window.mailaiAssistantScroll?.pause();detail.setAttribute('aria-expanded',String(expanded));
      const source=run.sources.find(source=>Number(source.id)===id);
      detail.setAttribute('aria-label',(expanded?t('hideDetails'):t('showDetails'))+': '+(source?.subject||mailaiText('（无主题）')));
      document.getElementById(detail.getAttribute('aria-controls')).hidden=!expanded;
      window.mailaiAssistantScroll?.changed();return;
    }
    const edit=event.target.closest('[data-search-edit]');
    if(edit){if(!assistantController&&!opening)openClue(node,run,edit,edit.dataset.searchEdit);return;}
    const remove=event.target.closest('[data-search-remove]');
    if(remove){if(!assistantController&&!opening)refine(run,'remove_condition',remove.dataset.searchRemove,remove.dataset.searchRemoveLabel);return;}
    const pickSender=event.target.closest('[data-search-pick-sender]');
    if(pickSender){if(!assistantController&&!opening)refine(run,'set_sender',pickSender.dataset.searchPickSender);return;}
    const pickAction=event.target.closest('[data-search-pick-action]');
    if(pickAction){if(!assistantController&&!opening)refine(run,pickAction.dataset.searchPickAction,pickAction.dataset.searchPickValue,pickAction.dataset.searchPickLabel);return;}
    const followup=event.target.closest('[data-search-followup]');
    if(followup){
      if(!current(run)||assistantController||opening)return;
      const kind=followup.dataset.searchFollowup;
      if(kind==='summarize')askAssistant(t('followupSummarize'),null,[],[],false,{searchMode:true,searchRequest:{search_run_id:run.id,search_action:'summarize_results'}});
      else if(kind==='todos')askAssistant(t('followupTodos'),null,null,[],false,{});
      else if(kind==='unread')refine(run,'refine_filters','',t('followupUnread'));
      else if(kind==='attachment')refine(run,'refine_filters','',t('followupAttachment'));
      return;
    }
    const switchAcc=event.target.closest('[data-search-switch-account]');
    if(switchAcc){
      const accountId=switchAcc.dataset.searchSwitchAccount;
      if(accountId && typeof openAccountMailbox==='function'){
        await openAccountMailbox(accountId,'inbox');
        if(run.list_query){
          currentFilter.search=run.list_query;
          document.getElementById('global-search').value=run.list_query;
          runGlobalSearch({type:'assistant'});
        }
      }
      return;
    }
    const source=event.target.closest('[data-search-loop-source],[data-email-id]');
    if(source){event.preventDefault();event.stopImmediatePropagation();openSource(run,Number(source.dataset.searchLoopSource || source.dataset.emailId));return;}
    if(event.target.closest('[data-search-loop-more]')){
      const button=event.target.closest('button'),expanded=button.dataset.expanded==='true';
      const sources=[...node.querySelectorAll('.assistant-search-source')];
      sources.forEach((source,index)=>{if(index>=3){source.hidden=expanded;source.closest('.assistant-search-candidate').hidden=expanded;}});
      run.expanded=!expanded;
      button.dataset.expanded=String(!expanded);button.setAttribute('aria-expanded',String(!expanded));button.textContent=disclosureLabel(run,!expanded,sources.length-3);
      if(expanded)button.scrollIntoView({block:'nearest'});return;
    }
    const button=event.target.closest('[data-search-loop-action]');
    if(button){
      if(assistantController||!current(run))return;
      const action=button.dataset.searchLoopAction;
      if(action==='resume'){try{if(await mark(run,null))render(run.id);}catch(error){toast(mailaiSystemMessage(error.message),'error');}return;}
      refine(run,action);return;
    }
    const clue=node.querySelector('.assistant-search-clue');
    const trigger=event.target.closest('[data-search-loop-clue]');
    if(trigger&&clue){if(clue.hidden)openClue(node,run,trigger);else clueVisibility(node,false);}
    if(event.target.closest('[data-search-loop-cancel]')&&clue)clueVisibility(node,false);
  },true);
  host.addEventListener('change',event=>{
    const form=event.target.closest('.assistant-search-clue');if(!form||event.target.tagName!=='SELECT')return;
    const sender=event.target.value==='set_sender';form.querySelector('.assistant-search-clue-label').textContent=t(sender?'sender':'topicWord');form.querySelector('input').placeholder=t(sender?'senderPlaceholder':'keywordPlaceholder');form.querySelector('input').focus();
  });
  host.addEventListener('submit',event=>{
    const form=event.target.closest('.assistant-search-clue');if(!form)return;event.preventDefault();
    const run=runs.get(form.closest('[data-search-run-id]').dataset.searchRunId);
    const value=form.querySelector('input').value.trim(),action=form.querySelector('select').value;
    if(value&&value===form.dataset.originalValue&&action===form.dataset.originalAction){clueVisibility(form.closest('.assistant-message'),false);return;}
    if(value)refine(run,action,value);
  });
  host.addEventListener('keydown',event=>{
    if(event.isComposing||event.keyCode===229)return;
    const form=event.target.closest('.assistant-search-clue');
    if(form&&event.key==='Escape'){event.preventDefault();clueVisibility(form.closest('.assistant-message'),false);event.stopPropagation();return;}
    const detail=event.target.closest('.assistant-search-candidate')?.querySelector('[data-search-source-details][aria-expanded=true]');
    if(detail&&event.key==='Escape'){event.preventDefault();event.stopPropagation();detail.click();detail.focus({preventScroll:true});return;}
    const source=event.target.closest('[data-search-source-details]');
    if(!source||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
    const rows=[...source.closest('.assistant-search-source-list').querySelectorAll('[data-search-source-details]')].filter(button=>!button.disabled&&!button.hidden);
    const index=rows.indexOf(source),next=event.key==='Home'?0:event.key==='End'?rows.length-1:Math.max(0,Math.min(rows.length-1,index+(event.key==='ArrowDown'?1:-1)));
    event.preventDefault();event.stopPropagation();rows[next]?.focus({preventScroll:true});rows[next]?.scrollIntoView({block:'nearest',inline:'nearest'});
  });
  document.addEventListener('mailai:language-changed',()=>{
    const top=host.scrollTop,following=window.mailaiAssistantScroll?.isFollowing();
    const focused=document.activeElement,focusRun=focused?.closest('[data-search-run-id]')?.dataset.searchRunId;
    const focusAttribute=['data-search-source-details','data-search-loop-source','data-search-edit','data-search-loop-action','data-search-loop-clue','data-search-loop-more','data-search-loop-cancel'].find(name=>focused?.hasAttribute(name));
    const focusValue=focusAttribute?focused.getAttribute(focusAttribute):null;
    const focusField=focused?.closest('.assistant-search-clue')?focused.tagName.toLowerCase():null;
    const selection=focused?.matches('.assistant-search-clue input')?[focused.selectionStart,focused.selectionEnd,focused.selectionDirection]:null;
    for(const id of runs.keys()){
      const node=messages.get(id),form=node?.querySelector('.assistant-search-clue');
      const draft=form&&!form.hidden?{
        action:form.querySelector('select').value,value:form.querySelector('input').value,
        originalAction:form.dataset.originalAction,originalValue:form.dataset.originalValue,
        edit:form._returnFocus?.dataset.searchEdit,
      }:null;
      render(id);
      if(!draft)continue;
      const next=node.querySelector('.assistant-search-clue');if(!next)continue;
      const sender=draft.action==='set_sender';
      next.hidden=false;next.querySelector('select').value=draft.action;next.querySelector('input').value=draft.value;
      next.querySelector('.assistant-search-clue-label').textContent=t(sender?'sender':'topicWord');
      next.querySelector('input').placeholder=t(sender?'senderPlaceholder':'keywordPlaceholder');
      next.dataset.originalAction=draft.originalAction;next.dataset.originalValue=draft.originalValue;
      next._returnFocus=draft.edit?node.querySelector(`[data-search-edit="${draft.edit}"]`):node.querySelector('[data-search-loop-clue]');
      next._returnFocus?.setAttribute('aria-expanded','true');
    }
    const node=messages.get(focusRun);
    const target=focusAttribute?[...node?.querySelectorAll(`[${focusAttribute}]`)||[]].find(element=>element.getAttribute(focusAttribute)===focusValue):focusField?node?.querySelector('.assistant-search-clue '+focusField):null;
    target?.focus({preventScroll:true});if(selection&&target?.tagName==='INPUT')target.setSelectionRange(...selection);
    if(following)window.mailaiAssistantScroll?.follow();else if(window.mailaiAssistantScroll)window.mailaiAssistantScroll.restore(top);else host.scrollTop=top;
  });
  let scopeDialog=null;
  function chooseScope(query){
    if(scopeDialog?.open){scopeDialog.focus();return;}
    const previous=[document.activeElement,document.getElementById('search-ai-assist'),document.querySelector('[data-search-recover=assistant]')].find(node=>node?.tagName==='BUTTON'&&node.getClientRects().length)||document.activeElement;
    const dialog=document.createElement('dialog');scopeDialog=dialog;
    dialog.className='mailai-question assistant-search-scope';
    dialog.setAttribute('aria-labelledby','assistant-search-scope-title');
    const accounts=()=>_systemConfig?.accounts || [];
    const options=accounts().map(account=>`<option value="${esc(account.id)}">${esc(account.user)}${Number.isFinite(account.inbox)?' · '+esc(t('scopeInbox').replace('{0}',account.inbox)):''}</option>`).join('');
    dialog.innerHTML=`<form><header class="dialog-dismiss-heading"><h2 id="assistant-search-scope-title" data-i18n="searchLoop.scopeTitle">${esc(t('scopeTitle'))}</h2><button type="button" data-search-scope-cancel aria-label="关闭" data-i18n-aria="dlg.close" data-dialog-close><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9"/></svg></button></header><p class="question-message" data-i18n="searchLoop.scopeHelp">${esc(t('scopeHelp'))}</p><label class="question-field"><span data-i18n="searchLoop.scopeAccount">${esc(t('scopeAccount'))}</span><select required aria-label="${esc(t('scopeAccount'))}"><option value="">${esc(t('scopePlaceholder'))}</option>${options}</select></label><p class="assistant-search-open-error" role="alert" hidden></p><footer><button type="button" data-search-scope-all data-confirm>${esc(t('scopeAll'))}</button><button type="submit" data-search-scope-submit>${esc(t('scopeContinue'))}</button><button type="button" data-search-scope-cancel>${esc(t('cancel'))}</button></footer></form>`;
    document.body.append(dialog);dialog.showModal();dialog.querySelector('[data-search-scope-all]').focus();
    dialog.addEventListener('close',()=>{if(scopeDialog===dialog)scopeDialog=null;dialog.remove();if(previous?.isConnected&&!document.querySelector('dialog[open]'))previous.focus({preventScroll:true});},{once:true});
    dialog.querySelectorAll('[data-search-scope-cancel]').forEach(button=>button.onclick=()=>mailaiDismissDialog(dialog));
    dialog.querySelector('[data-search-scope-all]').onclick=()=>{
      dialog.close();
      window.mailaiProductivity.openSearch({query,mailbox:'inbox'},true);
      document.getElementById('productivity-search-form')?.requestSubmit();
    };
    dialog.querySelector('form').onsubmit=async event=>{
      event.preventDefault();
      const id=dialog.querySelector('select').value;
      const error=dialog.querySelector('[role=alert]');
      if(!accounts().some(account=>account.id===id)){error.hidden=false;error.textContent=t('scopeMissing');return;}
      const controls=dialog.querySelectorAll('select,[data-search-scope-submit],[data-search-scope-all]');
      controls.forEach(control=>control.disabled=true);error.hidden=true;
      const revision=mailboxNavigationRevision+1;
      try{
        await openAccountMailbox(id,'inbox');
        // Cancel, failed activation and a newer navigation must not start a
        // request against an old account merely because its ID is still cached.
        if(!dialog.open||mailboxNavigationRevision!==revision||unifiedMailbox||activeMailAccount()?.id!==id)return;
        dialog.close();
        document.getElementById('global-search').value=query;
        runGlobalSearch();
        startSearchInAssistant();
      }catch(failure){if(dialog.open){error.hidden=false;error.textContent=mailaiSystemMessage(failure.message);}}
      finally{controls.forEach(control=>control.disabled=false);}
    };
  }

  window.mailaiAssistantSearch={chooseScope,reset,base,begin,idle,complete,restore,failed,clearReader,clearFilterFeedback,focusLatest,restoreList,completeReferences};
})();


function paintAssistantAnswer(bubble, html) {
  bubble.classList.remove('assistant-progress-bubble');
  const steps = bubble.querySelector('.assistant-harness-steps');
  const cards = bubble.querySelectorAll('.assistant-harness-card');
  bubble.innerHTML = html;
  if (steps) bubble.prepend(steps);
  bubble.append(...cards);
}

function bindHarnessApproval(card, artifact, accountId) {
  const button = card.querySelector('footer button');
  const boxes = [...card.querySelectorAll('input[type=checkbox]')];
  const selected = () => boxes.filter(el => el.checked).map(el => Number(el.value));
  const update = () => {
    if (boxes.length) {
      card.querySelector('header small').textContent = mailaiTemplate`已选 ${selected().length} 封`;
      button.disabled = !selected().length;
    }
  };
  function receipt(result) {
    card.classList.add('is-done');
    for (const el of boxes) {
      const id = Number(el.value);
      el.checked = result.email_ids.includes(id);
      el.disabled = true;
      if (el.checked) el.closest('label').querySelector('small').textContent =
        result.applied.includes(id) ? mailaiText('已执行') :
        result.skipped.includes(id) ? mailaiText('已存在') : mailaiText('来源已变化，未执行');
    }
    update();
    button.disabled = true;
    button.textContent = boxes.length ? mailaiTemplate`已执行 ${result.count} 项，共选择 ${result.email_ids.length} 项` : mailaiText('规则已启用');
    const toggleAll = card.querySelector('[data-harness-toggle-all]');
    if (toggleAll) toggleAll.hidden = true;
    if (!boxes.length && artifact.kind === 'triage_rule' && !card.querySelector('[data-harness-manage-rules]')) {
      const manage = document.createElement('button');
      manage.type = 'button';
      manage.className = 'assistant-harness-secondary';
      manage.dataset.harnessManageRules = '1';
      manage.textContent = mailaiText('管理分流规则 →');
      manage.onclick = () => window.openTriageCenter?.('rules');
      card.querySelector('footer')?.prepend(manage);
    }
  }
  if (artifact.receipt) return receipt(artifact.receipt);
  if (!artifact.proposal_id || Date.now() >= artifact.expires_at * 1000) {
    button.disabled = true;
    button.textContent = mailaiText('建议已过期，请重新生成');
    boxes.forEach(el => el.disabled = true);
    return;
  }
  card.addEventListener('change', update);
  button.onclick = async () => {
    if (accountId !== activeMailAccount()?.id || button.disabled) return;
    button.disabled = true;
    boxes.forEach(el => el.disabled = true);
    try {
      const result = await api('/api/assistant/actions/confirm', {method:'POST', accountId,
        headers:{'Content-Type':'application/json'}, body:JSON.stringify({message_id:artifact.message_id,
          proposal_id:artifact.proposal_id, email_ids:selected()})});
      receipt(result);
      if (accountId !== activeMailAccount()?.id) return;
      if (artifact.action === 'create_todo') window.mailaiTasksChanged?.(accountId);
      if (typeof refreshCurrentView === 'function') refreshCurrentView();
    } catch (err) {
      button.disabled = false;
      boxes.forEach(el => el.disabled = false);
      toast(mailaiSystemMessage(err.message), 'error');
    }
  };
}

function renderHarnessArtifact(node, artifact, {live = false} = {}) {
  if (!node || !artifact || typeof artifact !== 'object') return;
  const bubble = node.querySelector('.assistant-bubble');
  if (!bubble) return;
  if(artifact.kind==='skill_session'){
    if(live&&artifact.retry)document.getElementById('assistant-retry').classList.remove('hidden');
    return;
  }
  if(['skill_chat','skill_menu','skill_report','skill_files','script_approval'].includes(artifact.kind))return window.mailaiSkills?.renderChat(bubble,artifact);
  const card = document.createElement('section');
  const accountId = activeMailAccount()?.id;
  card.className = `assistant-harness-card kind-${artifact.kind || 'generic'}`;
  if (artifact.kind === 'draft') {
    card.innerHTML = `<header><b>${esc(mailaiText('邮件草稿预览'))}</b><small>${esc(mailaiText('仅预览，未发送'))}</small></header>
      <dl class="assistant-draft-meta">
        ${artifact.to_addr ? `<dt>${esc(mailaiText('收件人'))}</dt><dd>${esc(artifact.to_addr)}</dd>` : ''}
        ${artifact.cc_addr ? `<dt>${esc(mailaiText('抄送'))}</dt><dd>${esc(artifact.cc_addr)}</dd>` : ''}
        <dt>${esc(mailaiText('主题'))}</dt><dd>${esc(artifact.subject || '')}</dd>
      </dl>
      <pre class="assistant-draft-body">${esc(artifact.body_text || '')}</pre>
      <footer><button type="button" class="assistant-harness-secondary" data-harness-copy-draft>${esc(mailaiText('复制正文'))}</button><button type="button" class="assistant-harness-primary" data-harness-open-draft>${esc(mailaiText('在写信窗口打开'))}</button></footer>`;
    card.querySelector('[data-harness-copy-draft]').onclick = async () => {
      try {
        await navigator.clipboard.writeText(artifact.body_text || '');
        toast(mailaiText('已复制草稿正文'), 'success');
      } catch (_) {
        toast(mailaiText('复制失败，请手动选中复制'), 'warn');
      }
    };
    card.querySelector('[data-harness-open-draft]').onclick = () => {
      if (accountId === activeMailAccount()?.id && typeof openCompose === 'function') {
        openCompose({
          account_id: activeMailAccount()?.id || '',
          to_addr: artifact.to_addr || '',
          cc_addr: artifact.cc_addr || '',
          subject: artifact.subject || '',
          message_html: esc(artifact.body_text || '').replace(/\r?\n/g,'<br>'),
          assistant_review:true, in_reply_to:artifact.in_reply_to || '', references:artifact.references || '',
          mode: artifact.reply_to_email_id ? 'reply' : 'compose',
          reply_to_email_id: artifact.reply_to_email_id || null,
        });
      }
    };
  } else if (artifact.kind === 'action_batch') {
    const actionLabels = {mark_read: mailaiText('批量标为已读'), archive_batch: mailaiText('批量标记完成并已读'), create_todo: mailaiText('创建待办事项')};
    const items = Array.isArray(artifact.items) ? artifact.items : [];
    const rows = items.map(item => `<div class="assistant-batch-row"><label class="assistant-batch-item"><input type="checkbox" checked value="${Number(item.id)}"><span><b>${esc(item.subject || mailaiText('（无主题）'))}</b><small>${esc([item.from_name, item.date].filter(Boolean).join(' · '))}</small></span></label><button type="button" class="assistant-batch-open" data-email-id="${Number(item.id)}" title="${esc(mailaiText('查看原邮件'))}">${esc(mailaiText('原信'))}</button></div>`).join('');
    card.innerHTML = `<header><b>${esc(actionLabels[artifact.action] || mailaiText('批量操作建议'))}</b><div class="assistant-batch-head-right"><small>${esc(mailaiTemplate`已选 ${items.length} 封`)}</small>${items.length >= 2 ? `<button type="button" class="assistant-batch-toggle" data-harness-toggle-all>${esc(mailaiText('全不选'))}</button>` : ''}</div></header>
      ${artifact.title ? `<p class="assistant-batch-meta">${esc(mailaiText('待办标题：') + artifact.title + (artifact.deadline ? ' · ' + artifact.deadline : ''))}</p>` : ''}
      <div class="assistant-batch-list">${rows}</div>
      <footer><button type="button" class="assistant-harness-primary" data-harness-confirm-batch>${esc(mailaiText('确认执行'))}</button></footer>`;
    const toggleAll = card.querySelector('[data-harness-toggle-all]');
    if (toggleAll) {
      const syncToggle = () => {
        const boxes = [...card.querySelectorAll('input[type=checkbox]')];
        const allChecked = boxes.length > 0 && boxes.every(b => b.checked);
        toggleAll.textContent = allChecked ? mailaiText('全不选') : mailaiText('全选');
      };
      toggleAll.onclick = () => {
        const boxes = [...card.querySelectorAll('input[type=checkbox]:not(:disabled)')];
        if (!boxes.length) return;
        const nextState = !boxes.every(b => b.checked);
        boxes.forEach(b => { b.checked = nextState; });
        card.dispatchEvent(new Event('change'));
        syncToggle();
      };
      card.addEventListener('change', syncToggle);
    }
    bindHarnessApproval(card, artifact, accountId);
  } else if (artifact.kind === 'triage_rule') {
    const conds = (artifact.conditions || []).map(c => `${c.field === 'sender' ? mailaiText('发件人包含') : mailaiText('主题包含')}「${c.value}」`).join(` ${mailaiText('且')} `);
    const acts = [artifact.actions?.mark_read ? mailaiText('自动标为已读') : '', artifact.actions?.handle_state === 'done' ? mailaiText('设为已完成') : artifact.actions?.handle_state === 'later' ? mailaiText('设为稍后处理') : artifact.actions?.handle_state === 'reply' ? mailaiText('设为待回复') : ''].filter(Boolean).join('、');
    card.innerHTML = `<header><b>${esc(mailaiText('自动分流规则建议'))}</b><small>${esc(mailaiText('确认后启用'))}</small></header>
      <p class="assistant-batch-meta"><b>${esc(artifact.name || '')}</b>：${esc(conds)} → ${esc(acts)}</p>
      <p class="assistant-rule-preview-badge" hidden></p>
      <footer><button type="button" class="assistant-harness-primary" data-harness-confirm-rule>${esc(mailaiText('确认创建规则'))}</button></footer>`;
    bindHarnessApproval(card, artifact, accountId);
    if (!artifact.receipt && artifact.proposal_id && accountId && (artifact.conditions || []).length) {
      const badge = card.querySelector('.assistant-rule-preview-badge');
      api('/api/productivity/triage/rules/preview', {
        accountId, method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({match_mode:'all', conditions:artifact.conditions}),
      }).then(res => {
        if (!card.isConnected || accountId !== activeMailAccount()?.id || !badge) return;
        const count = Number(res?.matched ?? res?.total ?? res?.count);
        if (Number.isFinite(count)) {
          badge.textContent = mailaiTemplate`当前收件箱预计命中 ${count} 封邮件`;
          badge.hidden = false;
        }
      }).catch(() => {});
    }
  } else if (artifact.kind === 'ui_preference') {
    const scales = ['0.92', '1', '1.12', '1.25'];
    let prevValue = artifact.previous ?? '';
    let appliedValue = artifact.value;
    if (live && artifact.auto_apply !== false) {
      if (artifact.setting === 'theme_mode' && typeof applyTheme === 'function') {
        prevValue = typeof savedThemeMode === 'function' ? savedThemeMode() : (localStorage.getItem('mailai-theme') || 'system');
        localStorage.setItem('mailai-theme', appliedValue);
        applyTheme(appliedValue);
        if (typeof syncPreferenceChoices === 'function') syncPreferenceChoices();
      } else if (artifact.setting === 'font_scale' && typeof applyFontScale === 'function') {
        prevValue = localStorage.getItem('mailai-font-scale') || '1';
        if (appliedValue === 'larger' || appliedValue === 'smaller') {
          const idx = Math.max(0, scales.indexOf(prevValue));
          appliedValue = scales[Math.max(0, Math.min(scales.length - 1, idx + (appliedValue === 'larger' ? 1 : -1)))];
        }
        localStorage.setItem('mailai-font-scale', appliedValue);
        applyFontScale(appliedValue);
        const sel = document.getElementById('font-size');
        if (sel) sel.value = appliedValue;
        if (typeof syncPreferenceChoices === 'function') syncPreferenceChoices();
      } else if (artifact.setting === 'language' && typeof setI18nLanguage === 'function') {
        prevValue = typeof currentI18nLanguage === 'function' ? currentI18nLanguage() : 'zh-CN';
        setI18nLanguage(appliedValue);
      } else if (artifact.setting === 'reward_theme') {
        window.mailaiPet?.refresh?.();
      }
    }
    card.innerHTML = `<header><b>${esc(mailaiText('界面偏好已调整'))}</b><small>${esc(artifact.label || '')}</small></header>
      <footer><button type="button" class="assistant-harness-primary" data-harness-undo-pref>${esc(mailaiText('撤销'))}</button></footer>`;
    const undoBtn = card.querySelector('[data-harness-undo-pref]');
    if (!live && artifact.previous === undefined) undoBtn.hidden = true;
    undoBtn.onclick = async () => {
      undoBtn.disabled = true;
      try {
        if (artifact.setting === 'theme_mode' && typeof applyTheme === 'function') {
          localStorage.setItem('mailai-theme', prevValue || 'system');
          applyTheme(prevValue || 'system');
          if (typeof syncPreferenceChoices === 'function') syncPreferenceChoices();
        } else if (artifact.setting === 'font_scale' && typeof applyFontScale === 'function') {
          localStorage.setItem('mailai-font-scale', prevValue || '1');
          applyFontScale(prevValue || '1');
          const sel = document.getElementById('font-size');
          if (sel) sel.value = prevValue || '1';
          if (typeof syncPreferenceChoices === 'function') syncPreferenceChoices();
        } else if (artifact.setting === 'language' && typeof setI18nLanguage === 'function') {
          setI18nLanguage(prevValue || 'zh-CN');
        } else if (artifact.setting === 'reward_theme') {
          await api('/api/companion/equip', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({slot:'theme', item: prevValue || ''})});
          window.mailaiPet?.refresh?.();
        }
        undoBtn.textContent = mailaiText('已撤销');
        card.classList.add('is-done');
        toast(mailaiText('已恢复之前的界面设置'), 'info');
      } catch (err) {
        undoBtn.disabled = false;
        toast(mailaiSystemMessage(err.message), 'error');
      }
    };
  } else if (artifact.kind === 'shop_prompt') {
    const shortfall = Number(artifact.shortfall) || 0;
    const detail = shortfall > 0
      ? mailaiTemplate`需要 ${Number(artifact.cost)} 积分，当前 ${Number(artifact.points)} 积分（还差 ${shortfall} 积分），请前往商店购买或赚取积分。`
      : mailaiTemplate`需要 ${Number(artifact.cost)} 积分，当前 ${Number(artifact.points)} 积分，前往商店即可一键购买。`;
    card.innerHTML = `<header><b>${esc(artifact.item_name || mailaiText('主题尚未解锁'))}</b><small>${esc(shortfall > 0 ? mailaiText('积分不足') : mailaiText('前往购买'))}</small></header>
      <p class="assistant-batch-meta">${esc(detail)}</p>
      <footer><button type="button" class="assistant-harness-primary" data-harness-open-shop>${esc(mailaiText('打开主题商店'))}</button></footer>`;
    card.querySelector('[data-harness-open-shop]').onclick = () => window.mailaiPet?.openThemes?.();
    if (live && artifact.auto_open) {
      setTimeout(() => window.mailaiPet?.openThemes?.(), 150);
    }
  } else {
    return;
  }
  bubble.append(card);
  window.mailaiAssistantScroll?.changed();
}

function extractAssistantTableData(wrap) {
  const table = wrap?.querySelector('table');
  if (!table) return null;
  const headers = [...table.querySelectorAll('thead th')].map(th => th.innerText.trim());
  const rows = [...table.querySelectorAll('tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(td => td.innerText.trim()));
  return {headers, rows};
}

document.getElementById('assistant-messages')?.addEventListener('click', async event => {
  const copyBtn = event.target.closest('[data-table-copy]');
  if (copyBtn) {
    const data = extractAssistantTableData(copyBtn.closest('.assistant-table-card') || copyBtn.closest('.assistant-table-wrap'));
    if (!data) return;
    const tsv = [data.headers, ...data.rows].filter(r => r.length).map(r => r.map(c => c.replace(/[\t\r\n]/g, ' ').replace(/^\s*[=+@-]/, "'$&")).join('\t')).join('\n');
    try {
      await navigator.clipboard.writeText(tsv);
      toast(mailaiText('已复制表格，可直接粘贴到 Excel'), 'success');
    } catch (_) {
      toast(mailaiText('复制失败，请手动选中复制'), 'warn');
    }
    return;
  }
  const expandBtn = event.target.closest('[data-table-expand]');
  if (expandBtn) {
    const next = !window.mailaiAssistantDivider?.isExpanded?.();
    window.mailaiAssistantDivider?.setExpanded?.(next);
    expandBtn.textContent = next ? mailaiText('恢复窄栏') : mailaiText('宽屏查看');
    return;
  }
  const saveOutcomeBtn = event.target.closest('[data-table-save-outcome]');
  if (saveOutcomeBtn) {
    if (saveOutcomeBtn.dataset.saved === '1') {
      window.showSecretaryOutcomes?.();
      return;
    }
    const card = saveOutcomeBtn.closest('.assistant-table-card');
    const data = extractAssistantTableData(card);
    if (!data || !data.headers.length || !data.rows.length) return;
    const accountId = activeMailAccount()?.id;
    if (!accountId) return;
    const heading = card?.previousElementSibling?.matches('h1,h2,h3,h4,p') ? card.previousElementSibling.textContent.trim().slice(0, 60) : '';
    const title = heading || mailaiText('小邮汇总表');
    const msg = card?.closest('.assistant-message');
    const ids = [...new Set([...(msg?.querySelectorAll('[data-email-id]') || [])].map(n => Number(n.dataset.emailId)).filter(n => n > 0))];
    saveOutcomeBtn.disabled = true;
    saveOutcomeBtn.textContent = mailaiText('正在保存…');
    try {
      await api('/api/assistant/tasks/outcomes/save-table', {
        accountId, method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({title, headers:data.headers, rows:data.rows, ids}),
      });
      saveOutcomeBtn.dataset.saved = '1';
      saveOutcomeBtn.textContent = mailaiText('已存入成果 · 查看 →');
      toast(mailaiText('已保存到「成果」页，可随时检索、固定或对比'), 'success');
    } catch (err) {
      saveOutcomeBtn.textContent = mailaiText('存入成果');
      toast(mailaiSystemMessage(err.message), 'warn');
    } finally {
      saveOutcomeBtn.disabled = false;
    }
    return;
  }
  const exportBtn = event.target.closest('[data-table-export]');
  if (exportBtn) {
    const data = extractAssistantTableData(exportBtn.closest('.assistant-table-card') || exportBtn.closest('.assistant-table-wrap'));
    if (!data) return;
    const accountId = activeMailAccount()?.id;
    await saveAssistantTable(exportBtn,accountId,{title:mailaiText('小邮汇总表'),...data},
      ()=>accountId===activeMailAccount()?.id && exportBtn.isConnected);
  }
});


function assistantTableBlock(lines, start, inline) {
  const headers = assistantTableCells(lines[start]);
  const separators = assistantTableCells(lines[start + 1]);
  if (!headers || !separators || headers.length !== separators.length || headers.length > 12) return null;
  if (!separators.every(cell => /^:?-{3,}:?$/.test(cell.replace(/\s/g, '')))) return null;
  const alignments = separators.map(cell => {
    const compact = cell.replace(/\s/g, '');
    return compact.startsWith(':') && compact.endsWith(':') ? 'center' : compact.endsWith(':') ? 'right' : 'left';
  });
  const rows = [];
  let cursor = start + 2;
  while (cursor < lines.length && rows.length < 80) {
    if (!String(lines[cursor] || '').trim()) break;
    const cells = assistantTableCells(lines[cursor]);
    if (!cells) break;
    // Model-generated tables can contain an unescaped extra pipe. Preserve the
    // excess text in the last cell instead of silently dropping information.
    rows.push(headers.map((_, index) => index === headers.length - 1 ? cells.slice(index).join(' | ') : cells[index] || ''));
    cursor += 1;
  }
  const cell = (tag, value, index) => `<${tag} class="align-${alignments[index]}"${tag === 'th' ? ' scope="col"' : ''}>${inline(value)}</${tag}>`;
  const head = `<thead><tr>${headers.map((value, index) => cell('th', value, index)).join('')}</tr></thead>`;
  const body = rows.length ? `<tbody>${rows.map(row => `<tr>${row.map((value, index) => cell('td', value, index)).join('')}</tr>`).join('')}</tbody>` : '';
  return {html:`<div class="assistant-table-card"><div class="assistant-table-wrap" role="region" tabindex="0" aria-label="表格，可横向滚动" data-i18n-aria="ui.fe9486a3216d"><table>${head}${body}</table></div><div class="assistant-table-actions"><button type="button" data-table-expand>${esc(mailaiText('宽屏查看'))}</button><button type="button" data-table-save-outcome>${esc(mailaiText('存入成果'))}</button><button type="button" data-table-copy>${esc(mailaiText('复制表格'))}</button><button type="button" data-table-export>${esc(mailaiText('导出 Excel'))}</button></div></div>`, next:cursor};
}
