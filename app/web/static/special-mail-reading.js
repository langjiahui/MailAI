// Reading and actions for the local and server drafts, outbox and sent folders.
async function cancelSentOutboxItem(token, button = null) {
  if (!token) return;
  if (button) {
    if (button.disabled) return;
    button.disabled = true;
  }
  const accountId = activeMailAccount()?.id;
  try {
    await api(`/api/mail/outbox/${encodeURIComponent(token)}/cancel`, {method:'POST', accountId});
    window.mailaiTaskActivity?.refresh();
    if (typeof refreshSentMailboxView === 'function') {
      await refreshSentMailboxView(accountId, {token, nextStatus:'canceled'});
    } else {
      [sentMessages, savedDrafts] = await Promise.all([api('/api/mail/sent', {accountId}), api('/api/drafts', {accountId})]);
      updateSidebar();
      if (specialMailbox === 'sent' || specialMailbox === 'drafts') renderSpecialMailbox({silent:true});
    }
    toast(mailaiText('已撤销发送，内容保留在草稿箱'), 'success');
  } catch (error) {
    if (typeof refreshSentMailboxView === 'function') void refreshSentMailboxView(accountId, {token});
    toast(mailaiSystemMessage(error.message), 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

async function selectSpecialMessage(id, suppliedRow = null) {
  const kind = specialMailbox;
  let row = suppliedRow || (currentFilter.search && searchResults?.find(x => String(x.id) === String(id))) || (kind === 'drafts' ? savedDrafts.find(x => String(x.id) === String(id)) : sentMessages.find(x => String(x.id) === String(id)));
  if (!row) return;
  const revision = ++readingLoadRevision;
  readingLoadController?.abort();
  readingLoadController = null;
  if ((!row._remote || row._search_summary) && !suppliedRow) {
    const requestAccount = activeMailAccount()?.id, navigation = mailboxNavigationRevision;
    const controller = new AbortController();
    readingLoadController = controller;
    const current = () => revision === readingLoadRevision && kind === specialMailbox &&
      requestAccount === activeMailAccount()?.id && navigation === mailboxNavigationRevision;
    try {
      const detailPath = row._outbox
        ? `/api/mail/outbox/${encodeURIComponent(row.outbox_token)}`
        : row._remote ? `/api/emails/${row.remote_email_id}`
        : kind === 'drafts' ? `/api/drafts/${id}` : `/api/mail/sent/${id}`;
      const full = await api(detailPath, {accountId:requestAccount, signal:controller.signal});
      if (!current()) return;
      if (row._outbox && full.status === 'sent' && full.sent_record_id) {
        if (typeof refreshSentMailboxView === 'function') await refreshSentMailboxView(requestAccount);
        if (current()) return selectSpecialMessage(full.sent_record_id);
        return;
      }
      if (row._outbox && full.status === 'canceled') {
        if (typeof refreshSentMailboxView === 'function') await refreshSentMailboxView(requestAccount, {token:row.outbox_token, nextStatus:'canceled'});
        if (!current()) return;
        toast(mailaiText('已撤销发送，内容保留在草稿箱'), 'success');
        return;
      }
      row = {...row,...full,id,remote_email_id:row.remote_email_id,_remote:row._remote,_outbox:row._outbox,outbox_token:row.outbox_token};
    } catch (error) {
      if (!current() || controller.signal.aborted) return;
      toast(mailaiText('加载邮件详情失败：') + mailaiSystemMessage(error.message), 'error');
      return;
    } finally {
      if (readingLoadController === controller) readingLoadController = null;
    }
  }
  readingTransition?.cancel();
  const changingMail = globalThis.mailaiMotion && selectedEmailId !== id;
  selectedEmailId = id;
  selectedEmailAccountId = '';
  selectedEmailDetail = null;
  syncSelectedEmailVisual(id);
  const readingPane = document.querySelector('.reading-pane');
  showReadingPane(readingPane);
  readingPane.scrollTop = 0;
  document.getElementById('reading-empty').classList.add('hidden');
  const pane = document.getElementById('reading-content');
  pane.classList.remove('hidden');
  if (changingMail) window.mailaiMotion?.change(pane, 'reading');
  const displayRecipientField = value => {
    const addresses = recipientEmails(value);
    if (!addresses.length) return value || '';
    return addresses.map(address => {
      const name = row.recipient_names?.[address.toLowerCase()];
      return name ? `${name} <${address}>` : address;
    }).join(', ');
  };
  const recipientMeta = [
    [kind === 'drafts' ? 'compose.to' : 'ui.f482cb6fc793', row.to_addr],
    ['compose.cc', row.cc_addr],
    ['compose.bcc', row.bcc_addr],
  ].filter(([, address], index) => index === 0 || address).map(([key, address]) => {
    const label = mailaiT(key) || MAILAI_I18N_CHINESE[key] || MAILAI_UI_COPY[key][0];
    const value = displayRecipientField(address);
    const recipient = value ? esc(value) : `<span data-i18n="ui.1c64182187de">${esc(mailaiText('尚未填写'))}</span>`;
    return `<div class="special-mail-meta-row"><dt data-i18n="${key}">${esc(label)}</dt><dd>${recipient}</dd></div>`;
  }).join('');
  const failed = kind === 'sent' && row.status === 'failed';
  const isOutboxQueued = Boolean(kind === 'sent' && row._outbox && row.status === 'queued');
  const canOutput = kind === 'sent' && !row._outbox;
  const canEditSent = canOutput && (row._remote || ['sent', 'accepted'].includes(row.status));
  const canDeleteSent = canEditSent || (canOutput && failed);
  const originLabel = () => row._remote ? (kind === 'drafts' ? mailaiText('服务器草稿') : mailaiText('服务器已发送邮件'))
    : (kind === 'drafts' ? mailaiText('本地草稿')
      : isOutboxQueued ? (row.scheduled ? `${mailaiText('定时发送')}${row.due_at ? ' · ' + fmtDate(row.due_at) : ''}` : mailaiText('等待发送'))
      : failed ? mailaiText('发送失败')
      : row.status === 'unknown' ? mailaiText('发送结果待确认，请在任务与发件箱中核对')
      : row.status === 'sending' ? mailaiText('正在发送')
      : mailaiText('已发送邮件'));
  const specialAttachments = (row.attachments || []).length ? `<div class="special-mail-attachments">
    <b><span data-i18n="ui.c7225dbf105e">附件</span><span class="special-mail-attachment-count">${row.attachments.length}</span></b><div class="special-mail-attachment-list">${row.attachments.map((item, index) => {
      const name = item.filename || item.name || mailaiText('未命名附件');
      if (row._outbox) {
        return `<span class="attachment-row"><span class="special-mail-attachment-item">${attachmentFileIcon({...item, name})}<span class="special-mail-file-copy"><span class="special-mail-attachment-name">${esc(name)}</span><small>${formatFileSize(item.size || 0)}</small></span></span></span>`;
      }
      const url = mailboxResourceUrl(row._remote ? `/api/emails/${row.remote_email_id}/attachments/${index}` : kind === 'sent' ? `/api/mail/sent/${row.id}/attachments/${index}` : `/api/drafts/${row.id}/attachments/${index}`);
      return `<span class="attachment-row"><a class="special-mail-attachment-item" href="${url}" download="${esc(name)}" title="${esc(mailaiText('用默认应用打开'))}">${attachmentFileIcon({...item, name})}<span class="special-mail-file-copy"><span class="special-mail-attachment-name">${esc(name)}</span><small>${formatFileSize(item.size || 0)}</small></span></a>${attachmentPreviewAction(url, name)}${attachmentDownloadAction(url, name)}</span>`;
    }).join('')}</div>
    </div>` : '';
  const specialActionButtons = kind === 'drafts'
    ? "<button class=\"action-btn action-primary compact\" id=\"btn-edit-special\"><svg viewBox=\"0 0 20 20\"><path d=\"m4 14.5-.5 2 2-.5L15 6.5 13.5 5 4 14.5ZM12 6.5l1.5 1.5\"/></svg><span data-i18n=\"ui.fd4b9e3b6c68\">继续编辑</span></button><button class=\"action-btn compact\" id=\"btn-delete-special\"><svg viewBox=\"0 0 20 20\"><path d=\"M4 6h12M8 6V4h4v2m-6 0 1 10h6l1-10M9 9v4m2-4v4\"/></svg><span data-i18n=\"ui.855f17276246\">舍弃草稿</span></button>"
    : isOutboxQueued
      ? `<button type="button" class="action-btn action-primary compact" id="btn-cancel-outbox-special"><span data-i18n="ui.dd8e7a3dcc88">${esc(mailaiText('撤销发送'))}</span></button>${row.draft_id ? `<button type="button" class="action-btn compact" id="btn-edit-outbox-special"><span data-i18n="ui.51726c4a26ab">${esc(mailaiText('编辑邮件'))}</span></button>` : ''}`
      : failed ? "<button class=\"action-btn action-primary compact\" id=\"btn-edit-special\"><svg viewBox=\"0 0 20 20\"><path d=\"m4 14.5-.5 2 2-.5L15 6.5 13.5 5 4 14.5Z\"/></svg><span data-i18n=\"ui.1532ca4d4634\">重新编辑</span></button>"
      : canEditSent ? `<button type="button" class="action-btn action-primary compact" id="btn-edit-special"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m4 14.5-.5 2 2-.5L15 6.5 13.5 5 4 14.5ZM12 6.5l1.5 1.5"/></svg><span data-i18n="ui.6b10f1cab097">再次编辑</span></button>`
      : '';
  const moreActions = canOutput ? renderReadingMoreActions(`<div class="reading-secondary-actions">${renderMailOutputButtons({
    id:row._remote ? row.remote_email_id : row.id,
    source:row._remote ? 'email' : 'sent', accountId:activeMailAccount()?.id,
  })}</div>${canDeleteSent ? `<div class="reading-secondary-actions"><button type="button" class="special-delete" aria-label="删除邮件" title="删除邮件" data-i18n-aria="ui.2f9d72d5133f" data-i18n-title="ui.2f9d72d5133f">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l1 15h10l1-15M10 10v7M14 10v7"/><path class="hover-icon-part" d="M4 6h16M9 6V3h6v3"/></svg>
    <span data-i18n="ui.2f9d72d5133f">删除邮件</span></button></div>` : ''}`) : '';
  const actionBar = `<div class="special-mail-actions">${specialActionButtons}${moreActions}${canOutput ? '<div class="special-mail-direct-actions"></div>' : ''}</div>`;
  const date = row.sent_at || row.updated_at || row.created_at;
  const subject = `<h1>${esc(String(row.subject ?? '').trim() || mailaiText('（无主题）'))}</h1>`;
  const meta = `<dl class="special-mail-meta">${recipientMeta}<div class="special-mail-meta-row"><dt data-i18n="read.timeShort">时间</dt><dd class="special-mail-date">${esc(fmtDate(date))}</dd></div></dl>`;
  pane.innerHTML = `<div class="special-mail-detail" data-mailbox="${kind}" data-receipt-id="${esc(String(id))}" data-assistant-email-id="${Number(row.assistant_email_id) || ''}">
    <header class="special-mail-header">
      <div class="special-mail-toolbar">
        <span class="eyebrow">${esc(originLabel())}</span>
        ${kind === 'drafts' ? actionBar : ''}
      </div>
      <div class="special-mail-summary">${subject}<div class="special-mail-letterhead" aria-hidden="true"><i class="letterhead-art"></i></div>${meta}</div>
      ${kind === 'sent' ? actionBar : ''}
    </header>
    ${failed ? `<div class="special-mail-error"><b><span data-i18n="ui.48ef62f16b21">失败原因：</span></b>${esc(mailaiSystemMessage(row.error) || mailaiText('未知错误'))}</div>` : ''}
    ${!failed && row.error ? `<div class="special-mail-error" role="status"><b data-i18n="send.warning">${esc(mailaiText('发送提示'))}：</b>${esc(mailaiSystemMessage(row.error))}</div>` : ''}
    ${specialAttachments}
    <article class="special-mail-body" id="special-mail-body"></article>
  </div>`;
  mailaiBindUI(pane.querySelector('.special-mail-toolbar .eyebrow'), 'textContent', originLabel);
  mailaiBindUI(pane.querySelector('.special-mail-date'), 'textContent', () => fmtDate(date));
  const bodyHost = document.getElementById('special-mail-body');
  if (row.body_html) {
    const frame = document.createElement('iframe');
    frame.className = 'rich-email-frame';
    frame.setAttribute('sandbox', 'allow-same-origin allow-top-navigation-to-custom-protocols');
    mailaiBindUI(frame, "@title", () => (originLabel() + mailaiText('正文')));
    frame.setAttribute('scrolling', 'no');
    autoSizeRichEmailFrame(frame);
    frame.srcdoc = richEmailDocument(row.body_html, true);
    bodyHost.replaceChildren(frame);
  } else {
    mailaiBindUI(bodyHost, "textContent", () => (row.body_text || mailaiText('暂无正文')));
  }
  const more = pane.querySelector('.reading-more-actions');
  if (more) more.ontoggle = () => { if (more.open) requestAnimationFrame(() => positionReadingMorePanel(more)); };
  document.getElementById('btn-cancel-outbox-special')?.addEventListener('click', event => {
    void cancelSentOutboxItem(row.outbox_token, event.currentTarget);
  });
  document.getElementById('btn-edit-outbox-special')?.addEventListener('click', async event => {
    const btn = event.currentTarget;
    if (btn.disabled) return;
    btn.disabled = true;
    const accountId = activeMailAccount()?.id;
    try {
      const res = await api(`/api/mail/outbox/${encodeURIComponent(row.outbox_token)}/edit`, {method:'POST', accountId});
      window.mailaiTaskActivity?.refresh();
      if (typeof refreshSentMailboxView === 'function') await refreshSentMailboxView(accountId, {token:row.outbox_token, nextStatus:'canceled'});
      const draft = await api('/api/drafts/' + res.draft_id, {accountId});
      openCompose({...draft, account_id:accountId, id:draft.id});
      toast(mailaiText('已撤销发送，内容保留在草稿箱'), 'success');
    } catch (error) {
      if (typeof refreshSentMailboxView === 'function') void refreshSentMailboxView(accountId, {token:row.outbox_token});
      toast(mailaiSystemMessage(error.message), 'error');
    } finally {
      btn.disabled = false;
    }
  });
  document.getElementById('btn-edit-special')?.addEventListener('click', async () => {
    if (kind === 'sent') {
      const accountId = activeMailAccount()?.id, revision = readingLoadRevision;
      const editButton = document.getElementById('btn-edit-special');
      if (editButton.disabled) return;
      editButton.disabled = true;
      try {
        const attachments = [];
        for (const [index, item] of (row.attachments || []).entries()) {
          if (!row._remote) {
            if (typeof item.data_base64 !== 'string') throw new Error(mailaiText('附件内容缺失，请下载核对后重新添加'));
            attachments.push({...item});
          } else {
            const response = await fetch(mailboxResourceUrl(`/api/emails/${row.remote_email_id}/attachments/${index}`, accountId));
            if (!response.ok) throw new Error(mailaiText('原附件读取失败，请重试'));
            const file = await response.blob();
            attachments.push({filename:item.name || item.filename, size:file.size, content_type:file.type, data_base64:await readFileAsBase64(file)});
          }
        }
        if (accountId !== activeMailAccount()?.id || revision !== readingLoadRevision) return;
        openCompose({...row, account_id:accountId, id:null, source_draft_email_id:null, attachments, mode:'compose'});
        toast(mailaiText('已打开新邮件，请修改并核对收件人后发送'), 'success');
      } catch (error) { toast(mailaiSystemMessage(error.message), 'error'); }
      finally { editButton.disabled = false; }
      return;
    }
    if (row._remote && (row.attachments || []).length) toast(mailaiText('服务器草稿的原附件不会自动带入，请重新添加后再发送'), 'warn');
    openCompose({...row, attachments:row._remote ? [] : row.attachments,
      source_draft_email_id:kind === 'drafts' && row._remote ? row.remote_email_id : row.source_draft_email_id,
      id:kind === 'drafts' && !row._remote ? row.id : null});
  });
  document.getElementById('btn-delete-special')?.addEventListener('click', async () => {
    if (!(await mailaiAsk({get title() { return mailaiText('舍弃草稿'); }, message:row._remote ? mailaiText('这封服务器草稿将移入垃圾箱。') : mailaiText('这封本地草稿将删除，无法撤销。'), get confirmText() { return mailaiText('舍弃草稿'); }, danger:true}))) return;
    try {
      await api('/api/drafts/' + row.id, {method:'DELETE'});
      savedDrafts = await api('/api/drafts');
      resetReadingPane();
      renderSpecialMailbox(); updateSidebar();
      toast(row._remote ? mailaiText('服务器草稿已移入垃圾箱') : mailaiText('草稿已舍弃'), 'success');
    } catch (err) { toast(mailaiText('舍弃草稿失败：') + mailaiSystemMessage(err.message), 'error'); }
  });
  if (canEditSent && !row._remote && row.message_id) {
    const accountId = activeMailAccount()?.id;
    const nudgeBtn = document.createElement('button');
    nudgeBtn.type = 'button'; nudgeBtn.className = 'action-btn compact'; nudgeBtn.id = 'btn-sent-ai-followup';
    nudgeBtn.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 4h10a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H8l-4 2.5V15a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2Z"/><path d="M7 8h6m-6 3h4"/></svg><span></span>`;
    mailaiBindUI(nudgeBtn.querySelector('span'), 'textContent', () => mailaiText('AI 催办'));
    nudgeBtn.onclick = async () => {
      if (nudgeBtn.disabled) return;
      nudgeBtn.disabled = true;
      try { await window.mailaiDraftFollowup?.(row.id, accountId); }
      catch (err) { toast(mailaiSystemMessage(err.message), 'error'); }
      finally { nudgeBtn.disabled = false; }
    };
    const scheduleBtn = document.createElement('button');
    scheduleBtn.type = 'button'; scheduleBtn.className = 'action-btn compact'; scheduleBtn.id = 'btn-sent-schedule-followup';
    scheduleBtn.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path class="hover-icon-part" d="M10 6v4l2.5 1.5"/></svg><span></span>`;
    const scheduleLabel = scheduleBtn.querySelector('span');
    mailaiBindUI(scheduleLabel, 'textContent', () => mailaiText('安排跟进'));
    const receipt = document.createElement('div');
    receipt.className = 'sent-followup-receipt';
    receipt.hidden = true;
    receipt.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="4" y="3" width="12" height="14" rx="2"/><path d="m7 10 2 2 4-4"/></svg><span role="status"></span><button type="button" data-i18n="followup.manageInTodo">${esc(mailaiText('在待办中心管理'))}</button>`;
    const shortcut = receipt.querySelector('button');
    shortcut.onclick = () => openTodoCenter({view:'followups'});
    let scheduleError;
    scheduleBtn.onclick = async () => {
      if (scheduleBtn.disabled) return;
      scheduleError?.parentElement?.classList.add('hidden');
      scheduleBtn.disabled = true;
      scheduleBtn.setAttribute('aria-busy', 'true');
      mailaiBindUI(scheduleLabel, 'textContent', () => mailaiText('正在安排跟进…'));
      try {
        const {at} = await api('/api/productivity/followups/' + row.id, {accountId, method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({days:3})});
        window.mailaiTasksChanged?.(accountId);
        if (receipt.isConnected && accountId === activeMailAccount()?.id) {
          receipt.hidden = false;
          mailaiBindUI(receipt.querySelector('[role="status"]'), 'textContent', () => mailaiTemplate`已加入待办 · ${fmtDate(at)} 提醒`);
          window.mailaiDeliverFollowup?.(scheduleBtn, shortcut).catch(error => console.debug('Follow-up delivery animation:', error));
        } else toast(mailaiText('已加入发信跟进（待办中心可查看）'), 'success');
      } catch (err) {
        toast(mailaiSystemMessage(err.message), 'error');
        scheduleError = document.querySelector('#toast .toast-message');
      }
      finally {
        scheduleBtn.disabled = false;
        scheduleBtn.removeAttribute('aria-busy');
        mailaiBindUI(scheduleLabel, 'textContent', () => mailaiText('安排跟进'));
      }
    };
    more.before(nudgeBtn, scheduleBtn);
    more.closest('.special-mail-actions').after(receipt);
  }
  const button = more?.querySelector('.special-delete');
  if (button) {
    const accountId = activeMailAccount()?.id;
    button.onclick = async () => {
      if (button.disabled || bulkOperationActive) return;
      if (more.contains(button)) {
        more.open = false;
        more.querySelector('summary').focus({preventScroll:true});
      }
      button.disabled = true;
      try {
        const result = await api('/api/mail/sent/' + row.id, {accountId, method:'DELETE'});
        if (result.failed?.length) throw new Error(result.failed[0].error || mailaiText('删除失败'));
        if (removeTrashedSentRows([row.id], accountId)) void loadData({silent:true, requireFresh:true});
        toast(result.local_removed ? localSentRemovalMessage(result.local_removed) :
          mailaiText('已发送邮件已移入已删除，稍后同步服务器'), 'success');
      } catch (error) { toast(mailaiSystemMessage(error.message), 'error'); }
      finally { button.disabled = false; }
    };
  }
}
