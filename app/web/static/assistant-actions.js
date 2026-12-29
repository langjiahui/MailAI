/* Decorative only. Never hold up a mailbox refresh or move the user's focus. */
const assistantActionArt = {
  rule: 'M10 2.5h4l.6 2.5 2.1 1.2 2.5-.7 2 3.5-1.9 1.8v2.4l1.9 1.8-2 3.5-2.5-.7-2.1 1.2-.6 2.5h-4L9.4 19l-2.1-1.2-2.5.7-2-3.5 1.9-1.8v-2.4L2.8 9l2-3.5 2.5.7L9.4 5zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  move: 'M2.5 7a2.5 2.5 0 0 1 2.5-2.5h4l2.5 2.5H19a2.5 2.5 0 0 1 2.5 2.5V17a2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 17zM9 13h6m-2.5-2.5L15 13l-2.5 2.5',
  restore: 'M3 13h5l2 3h4l2-3h5M3 13l3-8h1m10 0h1l3 8v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 2.5V11m-3-3 3 3 3-3',
  unread: 'M21 11v6a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17V7.5A2.5 2.5 0 0 1 5.5 5H13M3.5 7l7.3 5a2 2 0 0 0 2.4 0l3.2-2.2M21.5 5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  star: 'm12 2 3 6.5 7 1-5 5 .9 7-5.9-3.4-5.9 3.4.9-7-5-5 7-1Z',
  favorite: 'M5.5 5.5A2.5 2.5 0 0 1 8 3h8a2.5 2.5 0 0 1 2.5 2.5V21L12 17l-6.5 4z',
  undo: 'M9 5 3 11l6 6M3 11h11q7 0 7 8',
  analysis: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6M7 10l2 2 4-4',
  fp: 'M12 2 3 6v5q0 7 9 11 9-4 9-11V6Z M8 11l3 3 5-6',
  fn: 'M12 2 3 6v5q0 7 9 11 9-4 9-11V6Z M12 7v5m0 4v.1',
  draft_reply: 'M11 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-5M17 3a2.8 2.8 0 0 1 4 4l-8 8-5 1 1-5z',
  scanning: 'M21 12a9 9 0 1 1-9-9',
  done: 'M4 12l5 5 11-11',
};

function assistantReceiptIcon(kind) {
  const shape = kind === 'unstar' ? 'star' : kind === 'unfavorite' ? 'favorite' : kind;
  const path = assistantActionArt[shape] || assistantActionArt.done;
  return `<span class="assistant-receipt-icon" data-effect="${esc(kind)}" aria-hidden="true"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path pathLength="1" d="${path}"/></svg></span>`;
}

function animateAssistantMail(card, params, accountId, kind) {
  if (!card.isConnected || !card.animate || (document.body.classList.contains('companion-still') || matchMedia('(prefers-reduced-motion: reduce)').matches) ||
      activeMailAccount()?.id !== accountId || document.hidden) return;
  // Avoid flying to a hidden duplicate in the compact sidebar or behind the chat.
  function visibleCenter(node) {
    if (!node) return null;
    const rect = node.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    return rect.width && rect.height && node.contains(document.elementFromPoint(x, y)) ? {x, y} : null;
  }
  const row = [...document.querySelectorAll(`#email-list .email-item[data-id="${Number(params.email_id)}"]`)]
    .find(el => (!el.dataset.accountId || el.dataset.accountId === accountId) && visibleCenter(el));
  const source = visibleCenter(row);
  const icon = card.querySelector('.assistant-receipt-icon');
  const receipt = visibleCenter(icon);
  if (!receipt) return;
  const reverse = kind === 'reverse';
  const moving = reverse || kind === 'move' || kind === 'restore' || kind === 'fn' ||
    (kind === 'fp' && ['spam','quarantine'].includes(params.status));
  if (!moving) {
    if (source) row.animate([{boxShadow:'inset 4px 0 #3699dc', backgroundColor:'rgba(65,163,231,.19)'}, {}], {duration:540});
    return;
  }
  const role = reverse ? (params.status === 'inbox' ? 'inbox' : '') : kind === 'move' ? (params.local ? 'local_archive' : '') : kind === 'fn' ? 'quarantine' : 'inbox';
  const folderSelector = role
    ? `[data-account-action="${role}"], #folder-nav [data-value="${role}"], [data-rail-folder="${role}"]`
    : '[data-server-folder]';
  const findFolder = () => [...document.querySelectorAll(folderSelector)].find(el => (!el.dataset.accountId || el.dataset.accountId === accountId)
    && (role || el.dataset.serverFolder === (reverse ? params.folder : params.target)) && visibleCenter(el));
  const folderPoint = visibleCenter(findFolder());
  const destination = reverse ? (source || receipt) : (source && folderPoint) || receipt;
  const start = (reverse ? folderPoint : source) || {x:receipt.x + 72, y:receipt.y};
  const dx = destination.x - start.x, dy = destination.y - start.y;
  const lift = Math.min(72, Math.hypot(dx, dy) * .22, Math.max(0, Math.min(start.y, destination.y) - 18));
  const letter = document.createElement('div');
  letter.className = 'assistant-flying-mail';
  letter.style.zoom=String(1/(parseFloat(document.body.style.zoom)||1));
  letter.setAttribute('aria-hidden', 'true');
  letter.innerHTML = '<svg viewBox="0 0 32 24" fill="none"><rect x="1" y="1" width="30" height="22" rx="5" fill="currentColor"/><path d="m4 5 10 8q2 1.5 4 0l10-8" stroke="white" stroke-width="2" stroke-linecap="round"/></svg>';
  const pose = (t, height, angle, scale) =>
    `translate3d(${start.x + dx*t - 16}px,${start.y + dy*t - height - 12}px,0) rotate(${angle}deg) scale(${scale})`;
  const duration = source ? 420 : 320;
  document.body.append(letter);
  setTimeout(() => letter.remove(), duration + 150);
  const flight = letter.animate([
    {transform:pose(0,0,0,.65),opacity:0},
    {transform:pose(.08,lift*.32,-9,1.1),opacity:1,offset:.16},
    {transform:pose(.52,lift,Math.sign(dx)*10,1),opacity:1,offset:.53},
    {transform:pose(.94,lift*.2,0,.75),opacity:1,offset:.84},
    {transform:pose(1,0,0,.2),opacity:0},
  ], {duration, easing:'ease-in-out'});
  flight.oncancel = () => letter.remove();
  flight.onfinish = () => {
    letter.remove();
    if (!card.isConnected || activeMailAccount()?.id !== accountId ||
        (document.body.classList.contains('companion-still') || matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
    // Refresh can replace the sidebar button while the envelope is in flight.
    const arrival = destination === receipt ? icon : reverse ? row : findFolder();
    arrival?.animate([{}, {boxShadow:'0 0 0 5px rgba(51,155,223,.22)'}, {}], {duration:280});
  };
}

/* 助手受控操作确认卡片：助手只提议，用户确认后才提交执行。
   执行结果走 /api/assistant/actions/execute（白名单 + 服务端校验 + 审计）。 */
function renderAssistantActionCard(bubble, action, account) {
  if (!bubble || !action || !action.type) return;
  if (action.type==='work_desk') return window.mailaiDesk.mount(bubble,account?.id,action);
  if (action.type==='quality_review') return window.mailaiReview.mount(bubble,account?.id,action.token);
  if (action.type==='case_center') return window.mailaiCases.mount(bubble,account?.id,action.token);
  if (action.work) return window.mailaiFollow.card(bubble,action.work,account?.id);
  if (action.type==='follow_status') return window.mailaiFollow.list(bubble,account?.id);
  if (action.plan) return renderMailPlan(bubble, action.plan, account?.id);
  const memoryAction = ['save_work_context','save_work_preferences','save_work_memory'].includes(action.type);
  const memoryCopy = key => mailaiT(key) || mailaiText(MAILAI_UI_COPY[key]?.[0] || key);
  const memoryLabel = action.type === 'save_work_memory' ? 'work.confirmPersonalMemory' : action.type === 'save_work_preferences' ? 'work.confirmStyle' :
    !action.params?.project && !action.params?.role && !action.params?.note ? 'work.confirmClearContext' : 'work.confirmContext';
  const card = document.createElement('div');
  card.className = 'assistant-action-card';
  if (card.dataset && action.type==='create_todo') card.dataset.affectsTasks='1';
  if (memoryAction) card.classList.add('work-memory-confirm');
  card.innerHTML = `<div class="assistant-action-copy"><b>${memoryAction ? esc(memoryCopy('work.confirmMemory')) : '<span data-i18n="ui.aa0aa6a5b6a7">建议操作</span>'}</b><span>${esc(action.summary || '')}</span></div>
    <div class="assistant-action-buttons"><button type="button" data-action-confirm>${memoryAction ? esc(memoryCopy(memoryLabel)) : action.type === 'fill_attachment_reply' ? mailaiText('开始填写') : mailaiText('确认执行')}</button><button type="button" data-action-dismiss><span data-i18n="ui.2cd0f3be8738">取消</span></button></div>`;
  if (card.dataset && ['create_todo','draft_reply','mark_read','archive_batch','create_triage_rule'].includes(action.type)){
    card.querySelector('[data-action-confirm]').textContent=runCopy(action.type);
  }
  const feedback = action.type === 'mail_feedback';
  const operation = action.type === 'mail_operation';
  if (operation) card.classList.add('assistant-feedback');
  const normal = feedback && action.params.feedback === 'fp';
  if (feedback) {
    card.classList.add('assistant-feedback');
    card.querySelector('[data-action-confirm]').textContent = normal ? mailaiText('确认标记为正常') : mailaiText('确认标记为风险');
    if (normal && action.params.sender) {
      card.querySelector('.assistant-action-copy').insertAdjacentHTML('beforeend',
        `<label><input type="checkbox" autocomplete="off" data-trust-sender><span>${esc(mailaiText('同时将该发件邮箱加入本机白名单（高危风险仍会提醒）'))}</span></label>`);
    }
  }
  const finish = (html, kind = '', state = 'applied') => {
    if (card.isConnected) card.removeAttribute('aria-busy');
    card.innerHTML = `<p class="assistant-action-result" role="status">${kind ? assistantReceiptIcon(kind) : ''}<span>${html}</span></p>`;
    if (kind !== 'scanning') globalThis.turnAction?.(card, state, card.querySelector('.assistant-action-result').textContent);
    if (kind && kind !== 'scanning') {
      try {
        if(state==='applied'&&action.type==='create_todo')window.mailaiRuns?.motion(card,document.getElementById('btn-todos'));
        else if(state==='applied'&&action.type==='draft_reply')window.mailaiRuns?.motion(card,document.querySelector('[data-value="drafts"]'));
        else animateAssistantMail(card, action.params || {}, account?.id, kind);
      }
      catch (error) { console.debug('Assistant animation unavailable', error); }
    }
  };
  const receiptLink = result => {
    const owner=account?.id, draft=action.type==='draft_reply' && Number(result.draft_id);
    if(!owner || (action.type!=='create_todo' && !(draft>0 && Number.isSafeInteger(draft))))return;
    const link=document.createElement('button');
    link.type='button';
    link.dataset.actionReceipt=draft?'draft':'todo';
    mailaiBindUI(link,'textContent',()=>draft?mailaiText('打开草稿'):mailaiText('查看待办'));
    card.append(link);
    link.onclick=async()=>{
      if(owner!==activeMailAccount()?.id)return toast(mailaiText('邮箱账号已切换，请重新开始。'),'warn');
      link.disabled=true;
      try{
        if(!draft){
          await openTodoCenter();
          if(owner!==activeMailAccount()?.id || todoCenterAccountId!==owner)return;
          const row=todoCenterRows.find(t=>t.title===result.title && (t.deadline||'')===(result.deadline||'')
            && Number(t.email_id||0)===Number(action.params?.email_id||0));
          const item=row&&document.querySelector('#todo-list [data-todo-id="'+Number(row.id)+'"]');
          if(item){
            const group=item.closest('details');
            if(group)group.open=true;
            item.scrollIntoView({block:'nearest'});
            item.querySelector('.todo-title-input')?.focus({preventScroll:true});
          }
          return;
        }
        const data=await api('/api/drafts/'+draft,{accountId:owner});
        if(link.isConnected&&activeMailAccount()?.id===owner&&Number(data.id)===draft)
          await openCompose({...data,account_id:owner,assistant_review:true});
      }catch(error){
        if(owner===activeMailAccount()?.id)toast(mailaiSystemMessage(error.message),'warn');
      }finally{link.disabled=false;}
    };
  };
  card.querySelector('[data-action-dismiss]').addEventListener('click', () => {
    finish(mailaiText('已取消，未执行任何操作。'), '', 'cancelled');
  });
  card.querySelector('[data-action-confirm]').addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      if (memoryAction && activeMailAccount()?.id !== account?.id) throw new Error(memoryCopy('work.accountChanged'));
      if (['create_todo','draft_reply'].includes(action.type) && (!account?.id || activeMailAccount()?.id!==account.id))
        throw new Error(mailaiText('邮箱账号已切换，请重新开始。'));
      if (action.type === 'fill_attachment_reply') {
        await window.startAssistantDocumentReply?.(action.params?.email_id, account?.id || '', action.params?.instruction || '');
        button.disabled = false;
        return;
      }
      let params = action.params || {};
      if (feedback || operation) {
        if (activeMailAccount()?.id !== account?.id) throw new Error(mailaiText('邮箱账号已切换，请重新开始。'));
        const checkbox = card.querySelector('[data-trust-sender]');
        if (feedback) params = {...params, trust_sender: normal && checkbox?.checked === true};
        if (checkbox) checkbox.disabled = true;
        card.querySelector('[data-action-dismiss]').disabled = true;
      }
      if (card.isConnected) {
        card.setAttribute('aria-busy', 'true');
        card.querySelector('[data-action-dismiss]').disabled = true;
      }
      globalThis.turnAction?.(card, 'executing');
      const response = await fetch('/api/assistant/actions/execute', {method:'POST',
        headers:{'Content-Type':'application/json', 'X-MailAI-Account':account?.id || ''},
        body:JSON.stringify({type:action.type, params})});
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : mailaiTemplate`执行失败（${response.status}）`);
      if (result.ok !== true) throw new Error(mailaiText('操作执行失败，请稍后重试。'));
      if (feedback || operation) {
        if (operation && params.op === 'analysis') {
          const key = mailAnalysisKey(params.email_id, account.id);
          finish(esc(mailaiText('正在分析…')), 'scanning');
          mailAnalysisBusy.add(key);
          await watchMailAnalysis(params.email_id, account.id, result.task);
          const state = mailAnalysisStates.get(key);
          finish(esc(mailAnalysisStatusText(state)), state?.state === 'complete' ? 'analysis' : '', state?.state === 'complete' ? 'applied' : 'failed');
          return;
        }
        if (operation) {
          const receipts = {
            unread: mailaiText('已标为未读'), star: mailaiText('已添加星标'), unstar: mailaiText('已取消星标'),
            favorite: mailaiText('已收藏'), unfavorite: mailaiText('已取消收藏'), undo: mailaiText('已撤销'),
            restore: mailaiText('已恢复到收件箱'), move: mailaiTemplate`已移动到「${params.target}」`,
          };
          finish(esc(receipts[params.op] || mailaiText('操作已完成。')), params.op);
        } else finish(result.trusted_sender
          ? mailaiTemplate`已标记为正常，并将 ${esc(result.trusted_sender)} 加入发件人白名单`
          : normal ? mailaiText('已将当前邮件标记为正常') : mailaiText('已将当前邮件标记为风险'), params.feedback);
        if (activeMailAccount()?.id === account?.id) {
          if (selectedEmailId === params.email_id && (!selectedEmailAccountId || selectedEmailAccountId === account?.id)) {
            if (['star', 'unstar', 'favorite', 'unfavorite'].includes(params.op) && selectedEmailDetail?.id === params.email_id) {
              const field = params.op.endsWith('star') ? 'is_starred' : 'is_favorite';
              selectedEmailDetail[field] = !params.op.startsWith('un');
              renderReadingPane(selectedEmailDetail);
            } else resetReadingPane();
          }
          await window.mailaiLifecycle.mailbox(account.id);
        }
        return;
      }
      if (memoryAction) finish(esc(memoryCopy(action.type === 'save_work_context' ? 'work.contextSaved' : action.type === 'save_work_preferences' ? 'work.styleSaved' : 'work.memorySaved')));
      else if (action.type === 'create_todo') finish(mailaiTemplate`已创建待办：${esc(result.title || '')}${result.deadline ? mailaiTemplate`（截止 ${esc(result.deadline)}）` : ''}`, 'done');
      else if (action.type === 'mark_read') finish(mailaiTemplate`已将 ${Number(result.marked) || 0} 封邮件标记为已读。`, 'done');
      else if (action.type === 'draft_reply') finish(mailaiTemplate`回复草稿已创建（收件人 ${esc(result.to_addr || '')}），可在草稿箱中继续编辑。`, 'draft_reply');
      else finish(mailaiText('操作已完成。'));
      if(account?.id===activeMailAccount()?.id){
        if(action.type==='create_todo'||action.type==='draft_reply')receiptLink(result);
        if(action.type==='mark_read')await window.mailaiLifecycle.mailbox(account.id);
        if(action.type==='draft_reply')void refreshDraftList(account.id).catch(()=>{if(activeMailAccount()?.id===account.id)toast(runCopy('syncIssue'),'warn');});
      }
    } catch (error) {
      if (card.isConnected) card.removeAttribute('aria-busy');
      if (memoryAction) {
        globalThis.turnAction?.(card, 'failed', mailaiSystemMessage(error.message));
        let status = card.querySelector('[data-memory-error]');
        if (!status) { status=document.createElement('p'); status.dataset.memoryError=''; status.setAttribute('role','status'); card.append(status); }
        status.textContent = mailaiSystemMessage(error.message);
        button.disabled = false;
        card.querySelector('[data-action-dismiss]').disabled = false;
      } else finish(esc(mailaiSystemMessage(error.message) || mailaiText('操作执行失败，请稍后重试。')), '', 'failed');
    }
  });
  bubble.appendChild(card);
}
