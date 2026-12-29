/* Preserve the task binding in the same snapshot as the editable draft. */
function draftPayload() {
  finishComposeAiTyping(); // Never save or send a partially animated suggestion.
  return {
    id: currentDraftId, ...(draftSession.collectionRef ? {collection_ref:draftSession.collectionRef} : {}),
    source_draft_email_id: composeContext.source_draft_email_id || null,
    to_addr: normalizeRecipientText(document.getElementById('compose-to').value),
    cc_addr: normalizeRecipientText(document.getElementById('compose-cc').value),
    bcc_addr: normalizeRecipientText(document.getElementById('compose-bcc').value),
    subject: document.getElementById('compose-subject').value.trim(),
    body_html: composeBodyHtml(),
    attachments: [...composeAttachments],
    mode: composeContext.mode,
    reply_to_email_id: composeContext.reply_to_email_id,
    in_reply_to: composeContext.in_reply_to,
    references: composeContext.references,
    send_at: document.getElementById('compose-send-at')?.value || '',
    followup_days: Number(document.getElementById('compose-followup-days')?.value || 0),
    followup_at: document.getElementById('compose-followup-at')?.value || '',
    ...(draftSession.writingSample ? {writing_sample:draftSession.writingSample} : {}),
  };
}

function reviewCollectionDraft(session) {
  const note=document.getElementById('collection-review-note');
  note.classList.toggle('hidden',!session.collectionRef);
  if(!session.collectionRef)return;
  let verdict='collection.review';
  const render=()=>mailaiBindUI(note,'textContent',()=>mailaiT(verdict)||MAILAI_UI_COPY[verdict][0]);
  render();
  const active=()=>session===draftSession&&!session.canceled&&document.body.classList.contains('compose-open');
  async function recheck(){
    if(!active())return;
    try{
      const result=await api('/api/assistant/tasks/collection-review',{
        accountId:session.accountId,method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(session.collectionRef)
      });
      if(!active())return;
      verdict=result.current?'collection.review':'collection.invalid';
      render();
      if(!result.current)return;
    }catch{
      if(!active())return;
      verdict='collection.offline';
      render();
    }
    setTimeout(recheck,45000);
  }
  void recheck();
}

function draftFingerprint(payload) {
  const {id, ...content} = payload;
  // Attachment data is immutable after insertion; don't serialize up to 25 MB
  // of base64 on every keystroke just to detect an editor change.
  content.attachments = (payload.attachments || []).map(draftFileFingerprint);
  return JSON.stringify(content);
}

const draftFileIds = new WeakMap();
let draftFileSequence = 0;
function draftFileFingerprint(item) {
  // Even legacy attachments without digests are immutable in the editor.
  // Replacing one with a same-name, same-size file must invalidate preflight.
  if (!Object.isFrozen(item)) return [item.filename, item.size, item.content_type, item.sha256, item.data_base64];
  if (!draftFileIds.has(item)) draftFileIds.set(item, ++draftFileSequence);
  return draftFileIds.get(item);
}

function rememberDraftFiles(session, files, refs) {
  session.fileRefs = new WeakMap();
  if (!session.id || !session.revision || !Array.isArray(refs) || refs.length !== files.length) return;
  files.forEach((file, index) => {
    if (refs[index] && Object.isFrozen(file)) session.fileRefs.set(file, refs[index]);
  });
}

function draftEditingFingerprint() {
  return JSON.stringify(['compose-to','compose-cc','compose-bcc','compose-subject'].map(id => document.getElementById(id).value.trim())
    .concat([composeMessageElement().innerHTML, draftFingerprint({attachments:composeAttachments})]));
}

function draftHasContent(payload) {
  // A reply may quote an entire HTML thread. Only parse the body if the
  // remaining fields cannot establish that the draft has content.
  if (payload.to_addr || payload.cc_addr || payload.bcc_addr || payload.subject || payload.attachments?.length) return true;
  const content = document.createElement('div');
  content.innerHTML = payload.body_html || '';
  content.querySelectorAll('[data-mailai-signature], [data-mailai-quote], [data-compose-section="quote"]').forEach(node => node.remove());
  return Boolean(content.textContent.replace(/[\s\u200b]/g, '') || content.querySelector('img,table,hr'));
}

function draftNeedsSave(session = draftSession, payload = draftPayload(), force = false, fingerprint = null) {
  if (session.canceled) return false;
  if (!session.id && !session.queued && ((!draftHasContent(payload) && !session.sharedFiles?.length) || (!force && draftEditingFingerprint() === session.initialEdit))) return false;
  fingerprint ??= draftFingerprint(payload);
  return fingerprint !== session.savedFingerprint || Boolean(session.queued && fingerprint !== session.latestQueuedFingerprint);
}

function setDraftStatus(session, state) {
  if (session !== draftSession) return;
  const status = document.getElementById('draft-state');
  const labels = {get idle() { return mailaiText('草稿自动保存'); }, get pending() { return mailaiText('有修改 · 等待保存'); }, get saving() { return mailaiText('正在保存…'); }, get saved() { return mailaiText('已存至本地草稿'); }, get error() { return mailaiText('保存失败 · 点击重试'); }};
  mailaiBindUI(status, "textContent", () => labels[state]);
  if (state === 'saved' && status.dataset.state === 'saving') window.mailaiMotion?.change(status, 'saved');
  status.dataset.state = state;
  status.disabled = state !== 'error';
  mailaiBindUI(status, "title", () => (state === 'error' ? mailaiText('内容仍在当前窗口，请重试保存') : mailaiText('草稿仅保存在本机，不会同步到邮箱服务器')));
}

function clearDraftSaveTimers() {
  clearTimeout(draftSaveTimer); draftSaveTimer = null;
  clearTimeout(draftMaxSaveTimer); draftMaxSaveTimer = null;
}

async function refreshDraftList(accountId) {
  if (activeMailAccount()?.id !== accountId) return;
  const revision = ++draftListRevision;
  const rows = await api('/api/drafts', {accountId});
  if (activeMailAccount()?.id !== accountId || revision !== draftListRevision) return;
  savedDrafts = rows; updateSidebar();
  if (specialMailbox === 'drafts') applyFilters();
}

async function saveCurrentDraft({force = false} = {}) {
  clearDraftSaveTimers();
  const session = draftSession;
  const accountId = session.accountId || composeAccountId;
  if (session.canceled || session.busy) return;
  const currentPayload = draftPayload();
  const fingerprint = draftFingerprint(currentPayload);
  if (!draftNeedsSave(session, currentPayload, force, fingerprint) && !session.queued) {
    await session.pending.catch(() => {});
    setDraftStatus(session, session.id ? 'saved' : 'idle');
    return;
  }
  const {attachments = [], ...fields} = currentPayload;
  const payload = JSON.parse(JSON.stringify(fields));
  payload.attachments = attachments.map(item => Object.isFrozen(item) ? item : Object.freeze({...item}));
  session.queued = (session.queued || 0) + 1;
  session.latestQueuedFingerprint = fingerprint;
  session.pending = session.pending.catch(() => {}).then(async () => {
    if (session.canceled) return;
    if (fingerprint === session.savedFingerprint) return;
    const indicator = setTimeout(() => setDraftStatus(session, 'saving'), 800);
    payload.id = session.id;
    payload.expected_revision = session.revision || null;
    session.saving = true;
    try {
      const isNew = !session.id;
      // Resolve after the previous save, so an edit queued during the first
      // upload can already reuse its files. A new account has a fresh session.
      const files = payload.attachments.map(item => {
        const ref = session.fileRefs?.get(item);
        return ref ? {draft_file_ref:ref} : item;
      });
      const result = await api('/api/drafts', {accountId, method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({...payload, attachments:files})});
      session.id = result.id;
      session.revision = result.revision || session.revision;
      rememberDraftFiles(session, payload.attachments, result.attachment_refs);
      session.savedFingerprint = fingerprint;
      if (session !== draftSession || session.canceled) return;
      currentDraftId = result.id;
      ++draftListRevision;
      if (activeMailAccount()?.id === accountId) {
        const metadata = payload.attachments.map(({data_base64, ...item}) => item);
        const row = {...payload, attachments:metadata, id:result.id, revision:session.revision, updated_at:new Date().toISOString()};
        const index = savedDrafts.findIndex(item => item.id === result.id);
        if (index === -1) savedDrafts = [row, ...savedDrafts];
        else savedDrafts = savedDrafts.map(item => item.id === result.id ? {...item, ...row} : item);
        if (isNew) updateSidebar();
      }
      setDraftStatus(session, draftNeedsSave(session) ? 'pending' : 'saved');
      // Keep the cached draft current without rebuilding the mailbox while typing.
    } catch (error) {
      setDraftStatus(session, 'error');
      throw error;
    } finally { clearTimeout(indicator); session.saving = false; }
  }).finally(() => { session.queued -= 1; });
  return session.pending;
}

function queueDraftSave({typing = false} = {}) {
  if (draftSession.canceled || draftSession.busy || draftSession.switching) return;
  // Don't serialize the message, signature and quoted thread on each key.
  // Undo, programmatic edits and every actual save still compare live content.
  if (!typing && !draftNeedsSave()) {
    clearDraftSaveTimers();
    setDraftStatus(draftSession, draftSession.id ? 'saved' : 'idle');
    return;
  }
  clearTimeout(draftSaveTimer);
  const state = document.getElementById('draft-state').dataset.state;
  if (state !== 'error' && state !== 'pending') setDraftStatus(draftSession, 'pending');
  const save = () => saveCurrentDraft().catch(() => {}); // Persistent retry status, no repeated toast.
  draftSaveTimer = setTimeout(save, 3000);
  if (!draftMaxSaveTimer) draftMaxSaveTimer = setTimeout(save, 15000);
}
