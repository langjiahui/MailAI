/* A reply can have a Reply-To distinct from From. Only the current draft may
 * accept the lookup. Never silently rewrite a saved reply-all. */
const mailaiReplyGuard = (() => {
  const to = document.getElementById('compose-to');
  const cc = document.getElementById('compose-cc');
  const extra = document.querySelector('.compose-extra-recipients');
  const bar = document.createElement('div');
  bar.id = 'compose-reply-check';
  bar.hidden = true;
  bar.innerHTML = `<span role="status" aria-live="polite" tabindex="-1" id="reply-check-status"></span>
    <button type="button" data-reply-check="retry"></button>
    <button type="button" data-reply-check="review"></button>
    <button type="button" data-reply-check="confirm"></button>
    <details><summary></summary><div></div><div></div></details>`;
  const fields = extra.closest('.compose-fields');
  fields.after(bar);
  const status = bar.querySelector('[role=status]');
  const retry = bar.querySelector('[data-reply-check=retry]');
  const review = bar.querySelector('[data-reply-check=review]');
  const confirm = bar.querySelector('[data-reply-check=confirm]');
  const list = bar.querySelector('details');
  const [sourceTo, sourceCc] = list.querySelectorAll('div');
  mailaiBindUI(retry, 'textContent', () => mailaiText('重试'));
  mailaiBindUI(review, 'textContent', () => mailaiText('手动核对'));
  mailaiBindUI(confirm, 'textContent', () => mailaiText('已核对名单'));
  mailaiBindUI(list.querySelector('summary'), 'textContent', () => mailaiText('查看原邮件名单'));

  function syncButtons() {
    const send = document.getElementById('btn-send-mail');
    const schedule = document.getElementById('productivity-schedule-button');
    const blocked = Boolean(draftSession.replyCheck);
    send.disabled = blocked || !draftSession.sendConfigured || send.classList.contains('loading');
    if (schedule) schedule.disabled = blocked;
    for (const button of [send, schedule]) {
      if (blocked) button?.setAttribute('aria-describedby', status.id);
      else button?.removeAttribute('aria-describedby');
    }
  }

  function render() {
    syncButtons();
    const check = draftSession.replyCheck;
    bar.hidden = !check;
    const state = check?.state || '';
    bar.dataset.state = state;
    mailaiBindUI(status, 'textContent', () => {
      if (state === 'checking') return mailaiText('正在核对收件人，可继续写信或保存草稿');
      if (state === 'failed') return mailaiText('收件人未核全');
      if (state === 'different') return mailaiText('已保留现有地址，请核对名单');
      if (state === 'manual') return mailaiText('请检查收件人、抄送和密送，再确认名单');
      return '';
    });
    retry.hidden = state !== 'failed' || !check.emailId;
    review.hidden = state !== 'failed' && state !== 'different';
    confirm.hidden = state !== 'manual';
    list.hidden = !check?.resolved;
    if (list.hidden) list.open = false;
    const resolved = check?.resolved;
    mailaiBindUI(sourceTo, 'textContent', () => resolved?.to_addr ? mailaiText('收件人') + ' ' + resolved.to_addr : '');
    mailaiBindUI(sourceCc, 'textContent', () => resolved?.cc_addr ? mailaiText('抄送') + ' ' + resolved.cc_addr : '');
    if (!document.getElementById('compose-preview-modal').classList.contains('hidden')) refreshComposePreviewMeta();
  }

  function finish(restoreFocus = bar.contains(document.activeElement)) {
    draftSession.replyCheck = null;
    render();
    if (restoreFocus) composeMessageElement().focus();
  }

  async function verify() {
    const session = draftSession, check = session.replyCheck;
    check.controller?.abort();
    const controller = check.controller = new AbortController();
    check.state = 'checking';
    render();
    let resolved;
    try {
      resolved = await api(`/api/emails/${check.emailId}/reply-recipients?reply_all=${check.all}`,
        {accountId:session.accountId, signal:controller.signal, timeoutMs:12000});
    } catch (_) {
      // Keep the local draft and offer a retry or an explicit manual review.
    }
    if (controller.signal.aborted || session !== draftSession || session.replyCheck !== check ||
        session.accountId !== composeAccountId || session.attachmentsClosed) return;
    if (session.switching || session.canceled || session.closing ||
        typeof resolved?.to_addr !== 'string' || typeof resolved?.cc_addr !== 'string' ||
        (!resolved.to_addr.trim() && !resolved.cc_addr.trim())) {
      check.state = 'failed';
      render();
      return;
    }
    if (!check.all) {
      // A direct reply resolves To only. A user-added Cc must neither be
      // cleared nor prevent an untouched To from receiving Reply-To.
      if (check.edited || to.value !== check.to) return finish();
      resolved.cc_addr = cc.value;
    }
    if (normalizeRecipientText(to.value) === normalizeRecipientText(resolved.to_addr) &&
        normalizeRecipientText(cc.value) === normalizeRecipientText(resolved.cc_addr)) {
      finish();
      return;
    }
    if (check.all && (check.edited || to.value !== check.to || cc.value !== check.cc)) {
      check.resolved = resolved;
      check.state = 'different';
      render();
      return;
    }
    const pristine = !session.id && !session.queued && draftEditingFingerprint() === session.initialEdit;
    to.value = resolved.to_addr;
    cc.value = resolved.cc_addr;
    if (cc.value) extra.open = true;
    syncContactPicker();
    for (const field of [to, cc]) {
      // A field can have rendered provisional chips simply by losing focus.
      if (field.closest('.compose-recipient-field').querySelector('.productivity-recipient-list button')) {
        field.dispatchEvent(new Event('change', {bubbles:true}));
      }
    }
    // Resolving the initial addresses alone must not create an unwanted draft.
    if (pristine) session.initialEdit = draftEditingFingerprint();
    else queueDraftSave();
    clearComposePreflight();
    refreshComposeAiContext();
    window.mailaiScheduleComposePersona?.(40);
    finish();
  }

  function start(resolveReply = false) {
    const all = composeContext.mode === 'reply_all';
    if (all || resolveReply) {
      // Keep recovery visible even when expanded Cc/Bcc fields scroll internally.
      if (bar.previousElementSibling !== fields) fields.after(bar);
      const emailId = composeContext.reply_to_email_id;
      draftSession.replyCheck = {emailId, all, state:'failed', edited:Boolean(draftSession.id), to:to.value, cc:cc.value};
      if (emailId) return void verify();
    }
    render();
  }

  function resume() {
    if (draftSession.replyCheck?.state === 'checking') return void verify();
    render();
  }

  function blocked() {
    if (!draftSession.replyCheck) return false;
    status.scrollIntoView({block:'nearest'});
    return true;
  }

  for (const input of [to, cc]) {
    const markEdited = () => {
      const check = draftSession.replyCheck;
      if (check && (check.all || input === to)) check.edited = true;
    };
    input.addEventListener('input', markEdited);
    input.addEventListener('change', markEdited);
  }
  // Blurring an address can add chips and shift the button between press and
  // release. Let the explicit click or keyboard action decide where focus goes.
  bar.addEventListener('mousedown', event => {
    if (event.target.closest('button,summary') && document.activeElement?.matches('.contact-input')) event.preventDefault();
  });
  retry.onclick = () => {
    if (draftSession.replyCheck?.state !== 'failed') return;
    void verify();
    status.focus();
  };
  review.onclick = () => {
    const check = draftSession.replyCheck;
    if (!['failed','different'].includes(check?.state)) return;
    check.state = 'manual';
    extra.open = true;
    render();
    to.focus();
    hideContactSuggestions();
  };
  confirm.onclick = () => {
    if (draftSession.replyCheck?.state !== 'manual') return;
    finish(true);
  };

  return {start, resume, syncButtons, blocked};
})();
