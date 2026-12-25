const API = '';

// Windows 桌面端由 WebView2 承载。多层毛玻璃、阴影和持续动画会让集成显卡
// 在长列表重绘时产生明显卡顿；桌面端默认采用等价但更轻的视觉效果。
const isWindowsDesktop = /Windows/i.test(navigator.userAgent || '');
if (isWindowsDesktop) document.documentElement.classList.add('windows-performance');

// ===== 全局状态 =====
let allEmails = [];
let mailSearchState = {revision:0, phase:'idle'};
let mailSearchController = null;
let allTodos = [];
let currentFilter = {
  status: '',
  verdict: '',
  category: '',
  mailTags: [],
  mailTagMode: 'any',
  days: 9999,
  priority: '',
  domain: '',
  search: '',
  attachments: false,
  unread: false,
  sort: 'date-desc',
};
let selectedEmailId = null;
let pendingUnifiedRead = null;
let selectedEmailDetail = null;
let _fetchPollTimer = null;
let _fetchPollController = null;
let _fetchPollAccount;
let currentDraftId = null;
let draftSaveTimer = null;
let draftMaxSaveTimer = null;
let draftListRevision = 0;
let composeAiRevision = 0;
let composeAiController = null;
let draftSession = {id: null, pending: Promise.resolve(), canceled: false, busy: false};
let sendCapability = {configured: false, from_addr: ''};
let signatureState = {items: [], default_id: '', profile: {}, ai_available: false};
let currentSignatureId = '';
let editingSignatureId = '';
let savedComposeRange = null;
let specialMailbox = '';
let currentServerFolder = '';
let sentMessages = [];
let mailboxLocalCounts = null;
let savedDrafts = [];
let composeContext = {mode: 'compose', reply_to_email_id: null, in_reply_to: '', references: '', original_text: ''};
let composeAttachments = [];
let composeAiSuggestion = '';
let composePreflightPending = null;
let assistantHistory = [];
let assistantAlertContextIds = [];
let assistantAlerts = null;
let assistantConversationId = null;
let assistantHistoryLoaded = false;
let assistantController = null;
let assistantRevision = 0;
let assistantLastQuestion = '';
let assistantLastSkill = null, assistantLastTask = null;
let assistantLastScope = null;
let assistantLastImages = [];
let assistantLastAttachments = [];
let assistantLastAlertContext = false;
let assistantSearchMode = false;
let assistantLastSearchRequest = null;
let assistantPinnedScope = null;
let assistantReportScope = null, assistantReportId = null;
let assistantNoticeKey = '';
let assistantScopeKey = '';
let browsingAccountId = localStorage.getItem('mailai-browsing-account') || '';
let composeAccountId = '';
let contactInput = null;
let contactTimer = null;
let contactItems = [];
let contactIndex = -1;
let contactSuggestionRevision = 0;
let contactCenterItems = [];
let contactCenterFilter = 'all';
let contactPickerTarget = '';
let contactCenterAccountId = '';
let contactCenterSession = null;
let contactPickerContacts = new Map();
let contactEditorSession = null;
let selectedContactEmails = new Set();
let selectedMailIds = new Set();
let mailSelectionExplicit = false;
let renderedEmailIds = [];
let mailRenderLimit = 240;
let bulkVisualRevision = 0;
let selectionAnchorId = null;
let bulkStackFocusId = null;
let bulkStackPreviewController = null;
const bulkStackPreviewCache = new Map();
let bulkOperationActive = false;
let mailboxFolders = [];
let mailboxFoldersAccountId = '';
let attachmentItems = [];
let attachmentTypeFilter = 'all';
let selectedManagedAccountId = '';
let globalSearchTimer = null;
let searchResults = null;
let searchRevision = 0;
let sourceFocusTimer = null;
let mailboxRevisionToken = null;
let mailboxRefreshTimer = null;
let mailboxRefreshInFlight = false;
let mailboxConfigCheckedAt = 0;
let emailListRenderSignature = '';
let readingLoadRevision = 0;
let readingLoadController = null;
let readingTransition = null;
let readSyncQueue = [];
let readSyncRunning = false;
let readSyncSequence = 0;
const readSyncJobs = new Map();
let unifiedMailbox = false;
let selectedMailboxAccountId = '';
let selectedEmailAccountId = '';
let mailboxNavigationRevision = 0;
let mailboxActivationQueue = Promise.resolve();
let mailboxTransitionStartedAt = 0;
const SERVER_FOLDER_VISIBILITY_KEY = 'mailai.preferences.showServerFolders.v1';
const MAILBOX_SCOPE_KEY = 'mailai.mailbox.scope';

function serverFoldersVisible() {
  try { return localStorage.getItem(SERVER_FOLDER_VISIBILITY_KEY) === 'true'; }
  catch (_) { return false; }
}

function applyServerFolderVisibility() {
  const visible = serverFoldersVisible();
  const group = document.getElementById('server-folder-group');
  group?.classList.toggle('hidden', !visible);
  group?.classList.toggle('mailbox-unified', unifiedMailbox);
  const control = document.getElementById('show-server-folders');
  if (control) control.checked = visible;
  return visible;
}

applyServerFolderVisibility();

function setSegmentedFilter(id, value) {
  const group = document.getElementById(id);
  if (!group) return;
  group.dataset.value = String(value);
  group.querySelectorAll('[data-value]').forEach(button => {
    const active = button.dataset.value === String(value);
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

function updateFilterSummary() {
  const criteria = window.mailaiGetSearchInterpretation?.()?.criteria;
  document.getElementById('filter-attachments').checked = Boolean(currentFilter.attachments || criteria?.has_attachment);
  document.getElementById('filter-unread').checked = Boolean(currentFilter.unread || criteria?.unread);
  const active = [
    currentFilter.days !== 9999, Boolean(currentFilter.priority), Boolean(currentFilter.domain),
    currentFilter.attachments, currentFilter.unread, Boolean(currentFilter.search), Boolean(currentFilter.status),
    Boolean(currentFilter.verdict), Boolean(currentFilter.category), Boolean(currentFilter.mailTags?.length), Boolean(window.mailaiWorkflowFilterLabel?.()), Boolean(specialMailbox), Boolean(currentServerFolder),
  ].filter(Boolean).length;
  const badge = document.getElementById('filter-active-count');
  if (badge) { badge.textContent = active; badge.classList.toggle('hidden', !active); }
  const clear = document.getElementById('btn-reset-filter');
  if (clear) clear.disabled = active === 0;
  window.updateFilterChips?.();
}

function lastRecipientSeparatorIndex(value) {
  let index = -1;
  let quoted = false, escaped = false, angleDepth = 0;
  const text = String(value || '');
  for (let position = 0; position < text.length; position += 1) {
    const char = text[position];
    if (escaped) { escaped = false; continue; }
    if (char === '\\' && quoted) { escaped = true; continue; }
    if (char === '"') { quoted = !quoted; continue; }
    if (!quoted && char === '<') { angleDepth += 1; continue; }
    if (!quoted && char === '>') { angleDepth = Math.max(0, angleDepth - 1); continue; }
    if (!quoted && !angleDepth && /[,;，；\n\r]/.test(char)) index = position;
  }
  return index;
}

function splitRecipientTokens(value) {
  const text = String(value || '');
  const tokens = [];
  let current = '', quoted = false, escaped = false, angleDepth = 0;
  for (const char of text) {
    if (escaped) { current += char; escaped = false; continue; }
    if (char === '\\' && quoted) { current += char; escaped = true; continue; }
    if (char === '"') { current += char; quoted = !quoted; continue; }
    if (!quoted && char === '<') angleDepth += 1;
    else if (!quoted && char === '>') angleDepth = Math.max(0, angleDepth - 1);
    if (!quoted && !angleDepth && /[,;，；\n\r]/.test(char)) {
      if (current.trim()) tokens.push(current.trim());
      current = '';
    } else current += char;
  }
  if (current.trim()) tokens.push(current.trim());
  return tokens;
}

function normalizeRecipientText(value) {
  return splitRecipientTokens(value).join(', ');
}

function contactRecipientValue(item) {
  const email = String(item?.email || item || '').trim();
  const name = String(item?.name || '').trim().replace(/[<>\r\n]/g, ' ').replace(/\s+/g, ' ');
  const localPart = email.split('@', 1)[0].toLowerCase();
  const usefulName = name && !name.includes('@') && name.toLowerCase() !== localPart && name.toLowerCase() !== email.toLowerCase();
  if (!usefulName) return email;
  const safeName = /[,;"，；():@\[\]\\]/.test(name) ? `"${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : name;
  return `${safeName} <${email}>`;
}

function currentContactToken(input) {
  return input.value.slice(lastRecipientSeparatorIndex(input.value) + 1).trim();
}

function hideContactSuggestions() {
  clearTimeout(contactTimer); contactTimer = null;
  contactSuggestionRevision += 1;
  document.getElementById('contact-suggestions').classList.add('hidden');
  contactItems = []; contactIndex = -1;
}

function positionContactSuggestions(input) {
  const popup = document.getElementById('contact-suggestions');
  const card = document.querySelector('.compose-card').getBoundingClientRect();
  const rect = input.getBoundingClientRect();
  popup.style.left = `${rect.left - card.left}px`;
  popup.style.top = `${rect.bottom - card.top + 5}px`;
  popup.style.width = `${rect.width}px`;
}

function renderContactSuggestions(items) {
  const popup = document.getElementById('contact-suggestions');
  contactItems = items; contactIndex = items.length ? 0 : -1;
  if (!items.length || !contactInput) return hideContactSuggestions();
  popup.innerHTML = items.map((item, index) => `<button type="button" role="option" class="contact-option ${index === 0 ? 'active' : ''}" data-index="${index}">
    <span class="contact-avatar">${esc((item.name || item.email).charAt(0).toUpperCase())}</span>
    <span><b>${item.favorite ? '<i class="contact-favorite-mark">★</i>' : ''}${esc(item.name || item.email)}</b>${item.name ? `<small>${esc(item.email)}</small>` : ''}</span>
    <em>${item.count ? mailaiTemplate`往来 ${item.count} 次` : mailaiText('个人联系人')}</em></button>`).join('');
  positionContactSuggestions(contactInput);
  popup.classList.remove('hidden');
}

async function loadContactSuggestions(input) {
  const revision = ++contactSuggestionRevision; contactInput = input;
  const token = currentContactToken(input), accountId = composeAccountId || activeMailAccount()?.id || '', limit = token ? 12 : 8;
  const cache = globalThis.mailaiContactCache, cached = cache?.match(accountId, token, limit);
  const cachedSig = cached?.length ? cached.map(i => i.email).join('|') : '';
  if (cachedSig) renderContactSuggestions(cached);
  const signal = cache?.abortPrevious?.();
  try {
    const items = await api(`/api/mail/contacts?q=${encodeURIComponent(token)}&limit=${limit}`, signal ? {accountId, signal} : {accountId});
    cache?.merge?.(accountId, items);
    if (revision !== contactSuggestionRevision || contactInput !== input || currentContactToken(input) !== token || (composeAccountId || activeMailAccount()?.id || '') !== accountId) return;
    if (!cachedSig || (Array.isArray(items) ? items.map(i => i.email).join('|') : '') !== cachedSig) renderContactSuggestions(items);
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) return;
    if (revision === contactSuggestionRevision && !cachedSig) hideContactSuggestions();
  }
}

function chooseContact(index) {
  const item = contactItems[index];
  if (!item || !contactInput) return;
  const value = contactInput.value;
  const split = lastRecipientSeparatorIndex(value);
  const prefix = split >= 0 ? normalizeRecipientText(value.slice(0, split)) : '';
  contactInput.value = [prefix, contactRecipientValue(item)].filter(Boolean).join(', ');
  contactInput.focus();
  contactInput.dispatchEvent(new Event('change', {bubbles:true}));
  hideContactSuggestions(); queueDraftSave(); refreshComposeAiContext(); window.mailaiScheduleComposePersona?.(40);
}

function highlightContact(index) {
  if (!contactItems.length) return;
  contactIndex = (index + contactItems.length) % contactItems.length;
  document.querySelectorAll('.contact-option').forEach((el, i) => el.classList.toggle('active', i === contactIndex));
  document.querySelector(`.contact-option[data-index="${contactIndex}"]`)?.scrollIntoView({block:'nearest'});
}

function recipientEmails(value) {
  return splitRecipientTokens(value).map(part => {
    const match = part.match(/<([^<>\s]+@[^<>\s]+)>/) || part.match(/([^\s<>]+@[^\s<>]+)/);
    return (match?.[1] || '').replace(/[)>]+$/, '').toLowerCase();
  }).filter(Boolean);
}

function appendRecipients(input, contacts) {
  const existingText = normalizeRecipientText(input.value);
  const seen = new Set(recipientEmails(existingText));
  const additions = [];
  for (const contact of contacts) {
    const email = String(contact?.email || contact || '').trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    additions.push(contactRecipientValue(contact));
    seen.add(email);
  }
  input.value = [existingText, ...additions].filter(Boolean).join(', ');
  input.dispatchEvent(new Event('input', {bubbles:true}));
}

function contactInitial(item) {
  return (item.name || item.email || '?').trim().charAt(0).toUpperCase();
}

function renderContactCenter() {
  const list = document.getElementById('contact-center-list');
  const picker = Boolean(contactPickerTarget);
  const selectedGroup = document.getElementById('contact-group-filter')?.value || '';
  const visibleContacts = selectedGroup ? contactCenterItems.filter(item => selectedGroup === '__ungrouped__' ? !item.group_name : item.group_name === selectedGroup) : contactCenterItems;
  if (!visibleContacts.length && selectedGroup && selectedGroup !== '__ungrouped__') {
    list.innerHTML = `<div class="contact-empty"><span>◎</span><b>${mailaiT('contact.groupEmpty') || '当前分组暂无匹配人员'}</b><small>${mailaiT('contact.groupEmptyHint') || '点击“添加人员”，从已有联系人中选择加入'}</small><button type="button" data-open-group-members>＋ ${mailaiT('contact.addMembers') || '添加人员'}</button></div>`;
  } else if (!visibleContacts.length) {
    list.innerHTML = `<div class="contact-empty"><span>◎</span><b>${contactCenterFilter === 'favorite' ? (mailaiT('contact.noFavorites') || '还没有常用联系人') : (mailaiT('contact.notFound') || '没有找到联系人')}</b><small>${contactCenterFilter === 'favorite' ? (mailaiT('contact.noFavoritesHint') || '点击联系人右侧的星标，即可固定到常用') : (mailaiT('contact.notFoundHint') || '可以新建联系人，邮件往来后也会自动出现在这里')}</small></div>`;
  } else {
    list.innerHTML = visibleContacts.map(item => {
      const checked = selectedContactEmails.has(item.email);
      return `<article class="contact-center-item ${checked ? 'selected' : ''}" data-contact-email="${esc(item.email)}">
        ${picker ? `<button type="button" class="contact-pick-check" data-contact-pick="${esc(item.email)}" aria-label="${checked ? mailaiText('取消选择') : mailaiText('选择')} ${esc(item.email)}"><span>${checked ? '✓' : ''}</span></button>` : ''}
        <span class="contact-center-avatar">${esc(contactInitial(item))}</span>
        <div class="contact-center-main"><b>${esc(item.name || item.email)}</b><small>${item.name ? `${esc(item.email)}${item.company ? ` · ${esc(item.company)}` : ''}` : (item.company ? esc(item.company) : mailaiText('从邮件往来自动识别'))}</small>${window.mailaiDirectoryContactLabel?.(item) || ''}</div>
        ${picker ? `<div class="contact-frequency"><b>${item.correspondence_count ?? item.count ?? 0}</b><small>${mailaiT('contact.exchanges') || '往来次数'}</small></div>` : `<button type="button" class="contact-frequency contact-correspondence-trigger" data-contact-correspondence="${esc(item.email)}" aria-label="查看与${esc(item.name || item.email)}的往来邮件" data-i18n-aria="ui.005faf59bfff"><b>${item.correspondence_count ?? item.count ?? 0}</b><small>${mailaiT('contact.exchanges') || '往来次数'}</small></button>`}
        <button type="button" class="contact-star ${item.favorite ? 'active' : ''}" data-contact-favorite="${esc(item.email)}" data-favorite="${item.favorite ? '1' : '0'}" aria-pressed="${Boolean(item.favorite)}" aria-label="${item.favorite ? mailaiText('取消常用') : mailaiText('设为常用')}">★</button>
        <div class="contact-row-actions">${picker ? '' : `<button type="button" data-contact-compose="${esc(item.email)}">${mailaiT('contact.compose') || '写邮件'}</button><button type="button" data-contact-edit="${esc(item.email)}">${mailaiT('contact.edit') || '编辑'}</button>${selectedGroup && selectedGroup !== '__ungrouped__' ? `<button type="button" data-group-remove-member="${esc(item.email)}">${mailaiT('contact.removeFromGroup') || '移出分组'}</button>` : ''}<button type="button" class="danger" data-contact-delete="${esc(item.email)}">${mailaiT('contact.remove') || '移除'}</button>`}</div>
      </article>`;
    }).join('');
  }
  if (contactCenterHasMore) list.insertAdjacentHTML('beforeend',"<button type=\"button\" class=\"directory-load-more\" data-directory-more><span data-i18n=\"ui.a686781a05b6\">加载更多联系人</span></button>");
  const footer = document.getElementById('contact-picker-footer');
  footer.classList.toggle('hidden', !picker);
  mailaiBindUI(document.getElementById('contact-picker-count'), "textContent", () => (selectedContactEmails.size ? mailaiTemplate`已选择 ${selectedContactEmails.size} 位联系人` : mailaiText('尚未选择')));
  document.getElementById('btn-apply-contacts').disabled = false;
  window.mailaiContactFiltersRendered?.();
}

function contactAccountId() { return contactCenterAccountId || activeMailAccount()?.id || ''; }

function applyContactSelection(input, selected, contacts) {
  // Preserve typed display names and incomplete input; remove only explicitly
  // deselected addresses, even when their row is hidden by a search/filter.
  const kept = splitRecipientTokens(input.value).filter(token => {
    const email = recipientEmails(token)[0];
    return !email || selected.has(email);
  });
  input.value = kept.join(', ');
  appendRecipients(input, [...selected].map(email => contacts.get(email) || email));
}

let contactLoadRevision = 0;
let contactCenterHasMore = false;
let contactFilterTransitionDirection = 0;
let contactFilterAnimation = null;
function updateContactCenterFilter() {
  const filters = document.getElementById('contact-center-filters');
  filters.dataset.filter = contactCenterFilter;
  filters.querySelectorAll('[data-contact-filter]').forEach(button => {
    const active = button.dataset.contactFilter === contactCenterFilter;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

function finishContactFilterTransition(animate = true) {
  const list = document.getElementById('contact-center-list');
  const direction = contactFilterTransitionDirection;
  contactFilterTransitionDirection = 0;
  list.classList.remove('is-filter-switching');
  list.removeAttribute('aria-busy');
  contactFilterAnimation?.cancel();
  contactFilterAnimation = null;
  if (animate && direction && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    contactFilterAnimation = list.animate([
      {opacity:.55, transform:`translateX(${direction * 8}px)`},
      {opacity:1, transform:'translateX(0)'}
    ], {duration:190, easing:'cubic-bezier(.2,.7,.2,1)'});
  }
}

function selectContactCenterFilter(button) {
  if (!contactCenterSession || !button || button.dataset.contactFilter === contactCenterFilter) return;
  contactCenterFilter = button.dataset.contactFilter;
  updateContactCenterFilter();
  contactFilterAnimation?.cancel();
  contactFilterTransitionDirection = contactCenterFilter === 'favorite' ? 1 : -1;
  const list = document.getElementById('contact-center-list');
  list.setAttribute('aria-busy', 'true');
  list.classList.add('is-filter-switching');
  loadContactCenter();
}

async function loadContactCenter(more = false) {
  if (!contactCenterSession) return;
  const revision = ++contactLoadRevision;
  const accountId = contactAccountId();
  const query = document.getElementById('contact-center-search').value.trim();
  const favorite = contactCenterFilter === 'favorite';
  const group = document.getElementById('contact-group-filter')?.value || '';
  const selectAll = document.getElementById('group-select-all');
  if (selectAll) selectAll.disabled = true;
  try {
    const items = await api(`/api/mail/contacts?q=${encodeURIComponent(query)}&limit=300&favorites_only=${favorite}&group_name=${encodeURIComponent(group)}&offset=${more ? contactCenterItems.length : 0}${window.mailaiDirectoryQuery?.() || ''}`, {accountId});
    if (revision !== contactLoadRevision || accountId !== contactAccountId()) return;
    contactCenterItems = more ? [...new Map([...contactCenterItems,...items].map(row=>[row.email,row])).values()] : items;
    contactCenterHasMore = items.length === 300;
    items.forEach(item => contactPickerContacts.set(item.email.toLowerCase(), item));
    await window.refreshContactGroups?.();
    await window.mailaiDirectoryRefresh?.();
    if (revision !== contactLoadRevision) return;
    renderContactCenter();
    finishContactFilterTransition();
  } catch (error) {
    if (revision === contactLoadRevision) {
      document.getElementById('contact-center-list').innerHTML = `<div class="contact-empty"><b><span data-i18n="ui.c86bef9ec60d">通讯录加载失败</span></b><small>${esc(mailaiSystemMessage(error.message))}</small></div>`;
      finishContactFilterTransition();
    }
  } finally {
    if (selectAll && revision === contactLoadRevision) selectAll.disabled = false;
  }
}

async function openContactCenter(target = '') {
  closeAssistant();
  hideContactSuggestions();
  contactPickerTarget = target;
  contactCenterAccountId = (target ? composeAccountId : activeMailAccount()?.id) || '';
  contactCenterSession = {accountId:contactCenterAccountId, draft:target ? draftSession : null};
  window.mailaiContactFiltersReset?.();
  contactEditorSession = null;
  document.getElementById('contact-editor').classList.add('hidden');
  if (document.getElementById('contact-group-filter')) document.getElementById('contact-group-filter').innerHTML = `<option value="">${mailaiT('contact.allGroups') || '全部分组'}</option>`;
  if (document.getElementById('contact-group-options')) document.getElementById('contact-group-options').innerHTML = '';
  window.updateContactGroupControls?.();
  contactPickerContacts = new Map();
  contactCenterItems = [];
  mailaiBindUI(document.getElementById('contact-center-list'), "textContent", () => (mailaiText('正在加载联系人…')));
  selectedContactEmails = new Set(target ? recipientEmails(document.getElementById(target).value) : []);
  contactCenterFilter = 'all';
  if (document.getElementById('contact-group-filter')) document.getElementById('contact-group-filter').value = '';
  mailaiBindUI(document.getElementById('contact-center-title'), "textContent", () => (target ? (mailaiT('contact.pickPrefix') || '选择') + (target === 'compose-to' ? (mailaiT('contact.pickTo') || '收件人') : target === 'compose-cc' ? (mailaiT('contact.pickCc') || '抄送人') : (mailaiT('contact.pickBcc') || '密送人')) : (mailaiT('contact.title') || '通讯录')));
  mailaiBindUI(document.getElementById('contact-center-eyebrow'), "textContent", () => (target ? (mailaiT('contact.pickHint') || '从常用和历史往来中选择') : (mailaiT('contact.eyebrow') || '自动学习邮件往来')));
  const owner = (_systemConfig?.accounts || []).find(account => account.id === contactCenterAccountId);
  mailaiBindUI(document.getElementById('contact-center-description'), "textContent", () => (`${owner?.user || (mailaiT('contact.currentAccount') || '当前邮箱')} · ` + (target ? (mailaiT('contact.descPick') || '勾选或取消勾选后点击应用；未完成的手输内容会保留') : (mailaiT('contact.desc') || '常用联系人优先显示，可补充姓名和公司'))));
  document.getElementById('contact-center-search').value = '';
  updateContactCenterFilter();
  finishContactFilterTransition(false);
  document.getElementById('contact-center').classList.remove('hidden');
  document.body.classList.add('modal-open');
  await loadContactCenter();
}

function closeContactCenter() {
  ++contactLoadRevision;
  finishContactFilterTransition(false);
  clearTimeout(contactSearchTimer);
  contactCenterSession = null; contactEditorSession = null;
  contactCenterAccountId = '';
  ['group-dialog','group-members-dialog'].forEach(id => { const dialog = document.getElementById(id); if (dialog?.open) dialog.close(); });
  document.getElementById('contact-center').classList.add('hidden');
  document.getElementById('contact-editor').classList.add('hidden');
  if (!document.querySelector('.modal:not(.hidden), .attachment-center:not(.hidden)')) document.body.classList.remove('modal-open');
  contactPickerTarget = '';
  selectedContactEmails.clear();
}

function openContactEditor(item = null) {
  contactEditorSession = contactCenterSession;
  if (document.getElementById('contact-group-name')) document.getElementById('contact-group-name').value = item?.group_name || (document.getElementById('contact-group-filter')?.value === '__ungrouped__' ? '' : document.getElementById('contact-group-filter')?.value) || '';
  mailaiBindUI(document.getElementById('contact-editor-title'), "textContent", () => (item ? mailaiText('编辑联系人') : mailaiText('新建联系人')));
  document.getElementById('contact-name').value = item?.name || '';
  document.getElementById('contact-email').value = item?.email || '';
  document.getElementById('contact-email').readOnly = Boolean(item);
  document.getElementById('contact-company').value = item?.company || '';
  document.getElementById('contact-note').value = item?.note || '';
  document.getElementById('contact-favorite').checked = Boolean(item?.favorite);
  window.mailaiDirectoryEdit?.(item);
  document.getElementById('contact-editor').classList.remove('hidden');
  (item ? document.getElementById('contact-name') : document.getElementById('contact-email')).focus();
}

function closeContactEditor() { document.getElementById('contact-editor').classList.add('hidden'); }

// ===== MailAI 智能助手 =====
function assistantSourceItems(sources = []) {
  const seen = new Set();
  return sources.filter(source => {
    const id = Number(source?.id);
    if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) return false;
    seen.add(id); return true;
  });
}
function assistantSourcesHtml(sources = [], accountId = '') {
  const items = assistantSourceItems(sources);
  if (!items.length) return '';
  return `<details class="assistant-sources">
    <summary><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h14v11H3zM3 5l7 6 7-6"/></svg><span><span data-i18n="ui.17f30557fb63">参考邮件</span></span><em><span data-i18n="ui.eca498c1d243">${items.length} 封</span></em><span class="source-disclosure"><span class="source-expand"><span data-i18n="ui.00bd3960fea8">展开</span></span><span class="source-collapse"><span data-i18n="ui.afd4b783536b">收起</span></span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m5 6 3 3 3-3"/></svg></span></summary>
    <div class="assistant-source-list" role="list" aria-label="本次回答的参考邮件" data-i18n-aria="ui.e127c0657d05">${items.map((source, index) => {
      const title = source.subject || mailaiText('（无主题）');
      const meta = [source.match_reason, source.from_addr, source.date ? String(source.date).slice(0, 10) : ''].filter(Boolean).join(' · ');
      return `<div role="listitem"><button type="button" data-email-id="${Number(source.id)}" data-source-account="${esc(accountId)}" aria-label="查看参考邮件 ${index + 1}：${esc(title)}" data-i18n-aria="ui.5084aca82354"><span class="source-index">${index + 1}</span><span class="source-copy"><span class="source-subject">${esc(title)}</span>${meta ? `<small>${esc(meta)}</small>` : ''}</span><span class="source-open" aria-hidden="true">↗</span></button></div>`;
    }).join('')}</div><button type="button" class="assistant-list-link" data-list-references data-source-account="${esc(accountId)}" data-i18n="searchLoop.showReferences">${esc(mailaiText('在列表中查看这些邮件'))}</button></details>`;
}

function assistantTableCells(value) {
  const source = String(value || '').trim();
  if (!source.includes('|')) return null;
  const cells = [''];
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    const closing = character === '`' ? source.indexOf('`', index + 1) : -1;
    if (closing > index) {
      cells[cells.length - 1] += source.slice(index, closing + 1); index = closing;
    } else if (character === '\\' && source[index + 1] === '|') {
      cells[cells.length - 1] += '|'; index += 1;
    } else if (character === '|') cells.push('');
    else cells[cells.length - 1] += character;
  }
  if (source.startsWith('|')) cells.shift();
  let slashCount = 0;
  for (let index = source.length - 2; index >= 0 && source[index] === '\\'; index -= 1) slashCount += 1;
  if (source.endsWith('|') && slashCount % 2 === 0) cells.pop();
  const normalized = cells.map(cell => cell.trim());
  return normalized.length >= 2 ? normalized : null;
}
function assistantAnswerHtml(text, sources = [], accountId = '') {
  const references = assistantSourceItems(sources);
  const inline = value => {
    const tokens = [];
    const protect = html => '\u0000' + (tokens.push(html) - 1) + '\u0000';
    const plain = String(value || '').trim().replace(/\u0000/g, '')
      .replace(/`([^`]+)`/g, (_, code) => protect('<code>' + esc(code) + '</code>'))
      .replace(/https?:\/\/(?:(?!\[email_id:)[^\s<>"'，。；）)*\u0000])+/g, url => protect(mdToHtml(url).replace(/^<p>|<\/p>$/g, '')))
      .replace(/(\[email_id:(\d+)\])(?:\s*\[email_id:\2\])+/g, '$1');
    const formatted = esc(plain).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>').replace(/~~([^~]+)~~/g, '<del>$1</del>')
      .replace(/(风险等级[：:]\s*(?:<\/strong>\s*)?(?:<strong>)?)(高危|钓鱼邮件|钓鱼|可疑|中高风险|中高|中低风险|中低|高风险|中风险|低风险|正常|安全|高|中|低)(?=$|[\s<（(，。；、,.;\u0000])/g, (_, prefix, level) => {
        const cls = /^(高|钓鱼)/.test(level) ? 'is-high' : /^(可疑|中高|中$|中风险)/.test(level) ? 'is-warn' : /低/.test(level) ? 'is-low' : 'is-safe';
        return prefix + '<span class="assistant-risk-pill ' + cls + '">' + level + '</span>';
      });
    return formatted.replace(/\u0000(\d+)\u0000|\[email_id:(\d+)\]/g, (match, token, id) => {
      if (token !== undefined) return tokens[token];
      const index = references.findIndex(source => Number(source.id) === Number(id));
      if (index < 0) return mailaiText('（来源未核实）');
      const src = references[index], title = src.subject || mailaiText('（无主题）');
      const from = src.from_addr || '', date = src.date ? String(src.date).slice(0, 10) : '', reason = src.match_reason || '';
      return `<button type="button" class="assistant-source-link" data-email-id="${Number(id)}" data-source-account="${esc(accountId)}" data-source-subject="${esc(title)}" data-source-from="${esc(from)}" data-source-date="${esc(date)}" data-source-reason="${esc(reason)}" aria-label="查看参考邮件 ${index + 1}：${esc(title)}" data-i18n-aria="ui.e0ee95a1ea84">${index + 1}</button>`;
    });
  };
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  let html = '', paragraph = [], listType = '', items = [], quote = [];
  const flushParagraph = () => {
    if (!paragraph.length) return;
    html += `<p>${inline(paragraph.join(' '))}</p>`;
    paragraph = [];
  };
  const flushQuote = () => {
    if (!quote.length) return;
    html += `<blockquote>${quote.map(q => `<p>${inline(q)}</p>`).join('')}</blockquote>`;
    quote = [];
  };
  const flushList = () => {
    if (!listType || !items.length) return;
    html += `<${listType}>${items.map(item => `<li>${inline(item.join(' '))}</li>`).join('')}</${listType}>`;
    listType = ''; items = [];
  };
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const raw = lines[lineIndex];
    const line = raw.trim();
    const fence = line.match(/^```([a-zA-Z0-9_+-]*)\s*$/);
    if (fence) {
      flushParagraph(); flushList(); flushQuote();
      const codeLines = [];
      for (lineIndex += 1; lineIndex < lines.length && !/^```\s*$/.test(lines[lineIndex].trim()); lineIndex += 1) codeLines.push(lines[lineIndex]);
      html += `<div class="assistant-code-block"><header><span>${esc(fence[1] || 'text')}</span><button type="button" data-copy-code>${esc(mailaiText('复制'))}</button></header><pre><code>${esc(codeLines.join('\n'))}</code></pre></div>`;
      continue;
    }
    if (!line) { flushParagraph(); flushList(); flushQuote(); continue; }
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(line)) {
      flushParagraph(); flushList(); flushQuote();
      html += '<hr>';
      continue;
    }
    const table = assistantTableBlock(lines, lineIndex, inline);
    if (table) {
      flushParagraph(); flushList(); flushQuote(); html += table.html; lineIndex = table.next - 1; continue;
    }
    const mdHeading = line.match(/^#{1,6}\s+(.+)$/);
    const content = mdHeading ? mdHeading[1].replace(/\s+#+$/, '') : line;
    const heading = content.replace(/^\*\*([^*]+)\*\*(.*)$/, '$1$2')
      .match(/^(?:\*\*)?(结论|建议动作|行动建议|分析理由|关键依据|需要确认|待确认信息|下一步|风险提示|处理顺序|优先级)(?:[：:]|$)\s*(.*)$/);
    if (mdHeading && !heading) {
      flushParagraph(); flushList(); flushQuote();
      html += `<h3>${inline(content)}</h3>`;
      continue;
    }
    if (heading) {
      flushParagraph(); flushList(); flushQuote();
      const [, label, rest] = heading;
      const calloutClass = /^结论$/.test(label) ? 'is-conclusion' : /^风险提示$/.test(label) ? 'is-warn' : /^(?:待确认信息|需要确认)$/.test(label) ? 'is-info' : '';
      html += calloutClass && rest ? `<div class="assistant-callout ${calloutClass}"><span class="assistant-callout-label">${esc(label)}</span><p>${inline(rest)}</p></div>` : `<h3>${inline(label)}</h3>${rest ? `<p>${inline(rest)}</p>` : ''}`;
      continue;
    }
    const bq = line.match(/^>\s?(.*)$/);
    if (bq) {
      flushParagraph(); flushList();
      if (bq[1]) quote.push(bq[1]);
      continue;
    }
    flushQuote();
    const numbered = line.match(/^\d+(?:\.(?!\d)|、|\))\s*(.+)$/);
    const bullet = line.match(/^[-*•+]\s+(.+)$/);
    if (numbered || bullet) {
      flushParagraph();
      const nextType = numbered ? 'ol' : 'ul';
      if (listType && listType !== nextType) flushList();
      listType = nextType; items.push([numbered ? numbered[1] : bullet[1]]);
      continue;
    }
    if (listType && items.length) items[items.length - 1].push(line);
    else paragraph.push(line);
  }
  flushParagraph(); flushList(); flushQuote();
  return `<div class="assistant-answer">${html}</div>`;
}
function setAssistantState(state) {
  const root = document.getElementById('mail-assistant');
  if (window.mailaiLifecycle) window.mailaiLifecycle.sync();
  else window.mailaiFollow?.mood(state);
  root.classList.remove('state-calm', 'state-thinking', 'state-warn', 'state-danger');
  root.classList.add(`state-${state}`);
}
function renderAssistantWelcome() {
  const wrap = document.getElementById('assistant-messages');
  wrap.replaceChildren(document.getElementById('assistant-welcome-template').content.cloneNode(true));
  wrap.classList.add('is-welcome');
  window.mailaiOrganizeHint?.();
  globalThis.mailaiDesk?.daily();
  window.mailaiWorkGuide?.refresh();
  // The welcome portrait is the start of this view, even in a short floating window.
  wrap.scrollTop = 0;
  window.mailaiAssistantScroll?.restore(0);
}
function appendAssistantMessage(role, content, sources = []) {
  if (role === 'user') content = String(content || '').replace(/\n?（本次附图 \d+ 张；原图不存入历史，后续核对图片细节请重新上传。）/g, '');
  if (role !== 'user') content = String(content || '').replace(/\[email_id:(\d+)\]/g, (match, id) => sources.some(source => String(source.id) === id) ? match : mailaiText('（来源未核实）'));
  const wrap = document.getElementById('assistant-messages');
  if (role === 'user') window.mailaiAssistantScroll?.follow();
  wrap.querySelector('.assistant-welcome')?.remove();
  wrap.classList.remove('is-welcome');
  if (role !== 'user' && !String(content || '').trim()) content = mailaiText('这次分析没有完整返回。你可以把刚才的问题再发一次，我会重新帮你查。');
  const el = document.createElement('div'); el.className = `assistant-message ${role === 'user' ? 'user' : 'bot'}`; el.dataset.turnAt = new Date().toISOString();
  const accountId = activeMailAccount()?.id || '';
  const sourceHtml = role !== 'user' ? assistantSourcesHtml(sources, accountId) : '';
  el.innerHTML = `<div class="assistant-bubble">${role === 'user' ? esc(content) : assistantAnswerHtml(content, sources, accountId)}${sourceHtml}</div>`;
  wrap.appendChild(el); window.mailaiRuns?.branchLink(el,role,content);
  if (role !== 'user') decorateAssistantBotTurn(el, content);
  if (window.mailaiAssistantScroll) window.mailaiAssistantScroll.changed();
  else wrap.scrollTop = wrap.scrollHeight;
  return el;
}
function assistantProgressHtml(title = '') {
  return `<span class="assistant-progress-copy"><b class="assistant-harness-summary" role="status" aria-live="polite">${esc(title)}</b></span>`;
}
function assistantStreamStatusCopy(event, emailIds) {
  const english = typeof currentI18nLanguage === 'function' && currentI18nLanguage() === 'en';
  if (event.state === 'searching' && emailIds?.length) {
    return [mailaiT('asst.readingMail') || '正在读取所选邮件…',
      (mailaiT('asst.readingMailDetail') || '共 {count} 封，正在准备上下文').replace('{count}', emailIds.length)];
  }
  return [english ? (event.message_en || event.message) : event.message,
    english ? (event.detail_en || event.detail) : event.detail];
}
let assistantCloseAnimation = null;
let assistantCloseResult = null;
let assistantOpener = null;
let assistantOpenTimer = null;
let assistantPollTimer = null;
const ASSISTANT_LAYOUT_KEY = 'mailai-assistant-layout-v1';
const ASSISTANT_BREAKPOINT = 760;

function assistantDesktopLayout() {
  return window.innerWidth > ASSISTANT_BREAKPOINT;
}

function assistantLayoutViewport() {
  const scale = Number.parseFloat(getComputedStyle(document.body).zoom) || 1;
  return {width:window.innerWidth / scale, height:window.innerHeight / scale, scale};
}

function defaultAssistantLayout() {
  const {width:viewportWidth, height:viewportHeight} = assistantLayoutViewport();
  const margin = 16;
  const width = Math.min(420, viewportWidth - margin * 2);
  const height = Math.min(690, viewportHeight - margin * 2);
  return {x: viewportWidth - width - 26, y: viewportHeight - height - 24, width, height};
}

function clampAssistantLayout(layout) {
  const {width:viewportWidth, height:viewportHeight} = assistantLayoutViewport();
  const margin = 8;
  const minWidth = Math.min(340, viewportWidth - margin * 2);
  const minHeight = Math.min(430, viewportHeight - margin * 2);
  const width = Math.min(Math.max(Number(layout.width) || 420, minWidth), viewportWidth - margin * 2);
  const height = Math.min(Math.max(Number(layout.height) || 690, minHeight), viewportHeight - margin * 2);
  const x = Math.min(Math.max(Number(layout.x) || margin, margin), viewportWidth - width - margin);
  const y = Math.min(Math.max(Number(layout.y) || margin, margin), viewportHeight - height - margin);
  return {x, y, width, height};
}

function readAssistantLayout() {
  try { return clampAssistantLayout({...defaultAssistantLayout(), ...JSON.parse(localStorage.getItem(ASSISTANT_LAYOUT_KEY) || '{}')}); }
  catch (_) { return clampAssistantLayout(defaultAssistantLayout()); }
}

function applyAssistantLayout(layout, persist = false) {
  const panel = document.getElementById('assistant-panel');
  if (!assistantDesktopLayout()) {
    panel.style.removeProperty('left'); panel.style.removeProperty('top');
    panel.style.removeProperty('right'); panel.style.removeProperty('bottom');
    panel.style.removeProperty('width'); panel.style.removeProperty('height');
    return layout;
  }
  const value = clampAssistantLayout(layout);
  panel.style.left = `${value.x}px`; panel.style.top = `${value.y}px`;
  panel.style.right = 'auto'; panel.style.bottom = 'auto';
  panel.style.width = `${value.width}px`; panel.style.height = `${value.height}px`;
  if (persist) localStorage.setItem(ASSISTANT_LAYOUT_KEY, JSON.stringify(value));
  return value;
}

function openAssistant(event) {
  const panel = document.getElementById('assistant-panel');
  const orb = document.getElementById('assistant-orb');
  if (document.body.classList.contains('assistant-visible') && !panel.classList.contains('hidden')) {
    document.getElementById('assistant-input').focus({preventScroll:true});
    return;
  }
  if (panel.classList.contains('hidden')) {
    const current = event?.currentTarget instanceof HTMLElement ? event.currentTarget : document.activeElement;
    assistantOpener = current instanceof HTMLElement && current !== document.body && !panel.contains(current) ? current : orb;
  }
  assistantCloseAnimation?.cancel();
  assistantCloseAnimation = null;
  assistantCloseResult = null;
  orb?.setAttribute('aria-expanded', 'true');
  clearTimeout(assistantOpenTimer);
  applyAssistantLayout(readAssistantLayout());
  panel.inert = false;
  panel.classList.remove('hidden', 'closing', 'layout-stable'); document.getElementById('assistant-nudge').classList.add('hidden');
  assistantOpenTimer = setTimeout(() => panel.classList.add('layout-stable'), 320);
  document.body.classList.add('assistant-visible');
  window.mailOnboarding?.refreshAssistant();
  window.mailaiRuns?.restore();
  if (!assistantHistoryLoaded) restoreLatestAssistantConversation();
  window.mailaiOrganizeHint?.();
  globalThis.mailaiDesk?.daily();
  document.getElementById('assistant-input').focus();
}
async function markAssistantAlertsSeen() {
  const accountId = activeMailAccount()?.id;
  const ids = (assistantAlerts?.new_items || []).map(item => item.id);
  if (!ids.length) return;
  ++assistantAlertRevision;
  try {
    await api('/api/assistant/alerts/seen', {accountId, method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ids})});
    if (accountId === activeMailAccount()?.id) await loadAssistantAlerts();
  } catch (_) {
    if (accountId === activeMailAccount()?.id) toast(mailaiText('提醒未能标记为已查看，请重试'), 'warn');
  }
}
function closeAssistant() {
  window.mailaiSourceVisit?.finish();
  globalThis.mailaiSheet?.close();
  document.body.classList.remove('assistant-visible');
  document.getElementById('assistant-orb')?.setAttribute('aria-expanded', 'false');
  const panel = document.getElementById('assistant-panel');
  if (panel.classList.contains('hidden')) return true;
  if (panel.classList.contains('closing')) return assistantCloseResult;
  clearTimeout(assistantOpenTimer);
  const {opacity, transform} = getComputedStyle(panel);
  panel.classList.remove('layout-stable');
  panel.classList.add('closing');
  panel.inert = true;
  const finish = () => {
    panel.classList.add('hidden');
    panel.classList.remove('closing');
    assistantCloseAnimation?.cancel();
    assistantCloseAnimation = null;
    assistantCloseResult = null;
    updateAssistantPlacement();
    return true;
  };
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.hasAttribute('data-ui-motion-paused') || !panel.animate) return finish();
  const exit = document.body.classList.contains('assistant-floating') || !assistantDesktopLayout()
    ? 'translateY(8px)' : 'translateX(10px)';
  const animation = panel.animate([{opacity, transform}, {opacity:0, transform:exit}], {duration:160, easing:'ease-out', fill:'both'});
  assistantCloseAnimation = animation;
  assistantCloseResult = animation.finished.then(() => assistantCloseAnimation === animation && finish(), () => false);
  return assistantCloseResult;
}
function resetAssistantConversation({focus = true} = {}) {
  window.mailaiSourceVisit?.finish();
  globalThis.mailaiRuns?.leave();
  if(assistantReportScope && assistantPinnedScope===assistantReportScope){
    assistantPinnedScope=null; assistantScopeKey='';
    document.getElementById('assistant-scope').value='account';
    updateAssistantScopeControl();
  }
  assistantReportScope=null; assistantReportId=null;
  window.mailaiAssistantSearch?.reset(); assistantLastSearchRequest = null;
  assistantSearchMode = false;
  window.assistantMail?.clear();
  window.assistantAttachments?.clear(); assistantLastAttachments=[];
  window.assistantImages?.clear(); assistantLastImages = [];
  if (focus) window.showSecretaryChat?.();
  window.mailaiSkillPicker?.reset(); assistantLastSkill=null; assistantLastTask=null;
  assistantController?.abort(); assistantController = null; ++assistantRevision; globalThis.mailaiLifecycle?.reset();
  assistantLastQuestion = ''; assistantLastScope = null; assistantLastAlertContext = false;
  setAssistantState(assistantNotificationState(assistantAlerts));
  document.getElementById('assistant-stop').classList.add('hidden');
  document.getElementById('assistant-retry').classList.add('hidden');
  document.getElementById('assistant-send').disabled = false;
  assistantConversationId = null; assistantHistory = []; assistantHistoryLoaded = true; globalThis.mailaiRuns?.render();
  assistantAlertContextIds = [];
  renderAssistantWelcome();
  document.getElementById('assistant-history-panel').classList.add('hidden');
  if (focus) document.getElementById('assistant-input').focus();
}
function assistantQuestionRequestsDocumentReply(value) {
  const question = String(value || '').toLowerCase().replace(/[\s，。！？?!、；;：:]/g, '');
  return /(?:填|填写|登记).*(?:附件|表格|文档|文件|登记表).*(?:回复|回信|回邮件|发回)/.test(question)
    || /(?:附件|表格|文档|文件|登记表).*(?:填|填写|登记).*(?:回复|回信|回邮件|发回)/.test(question)
    || /(?:回复|回信|回邮件|发回).*(?:填|填写|登记).*(?:附件|表格|文档|文件|登记表)/.test(question);
}

function assistantQuestionReferencesOpenEmail(value) {
  const question = String(value || '').toLowerCase().replace(/[\s，。！？?!、；;：:]/g, '');
  if (!question) return false;
  return /(?:这|此|本|当前|正在(?:阅读|查看|看|打开)|刚刚?(?:阅读|查看|看|打开))(?:的)?(?:一封|封|个)?(?:电子)?邮件/.test(question)
    || assistantQuestionRequestsDocumentReply(question)
    || /(?:这|此|本)(?:一)?封信/.test(question)
    || /^(?:它|这封|本封)(?:说|讲|写|提到|要求|主要|内容|重点|风险)/.test(question)
    || /(?:this|current|open)email/.test(question);
}

function assistantQuestionReferencesEmailImage(value) {
  const question = String(value || '').toLowerCase();
  return /截图|截屏|图片|图中|图里|看图|读图|识图|图像|图表|表格|image|screenshot|table/.test(question);
}

function assistantImageDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(mailaiText('邮件内嵌图片读取失败')));
    reader.readAsDataURL(blob);
  });
}

function assistantImageMetrics(dataUrl) {
  return new Promise(resolve => {
    const image = new Image();
    image.onload = () => resolve({data_url:dataUrl, area:image.naturalWidth * image.naturalHeight});
    image.onerror = () => resolve(null);
    image.src = dataUrl;
  });
}

async function currentEmailInlineImages(emailId, accountId) {
  const email = selectedEmailDetail?.id === emailId ? selectedEmailDetail : null;
  if (!email?.body_html) return [];
  const documentBody = new DOMParser().parseFromString(email.body_html, 'text/html');
  const localPrefix = `/api/emails/${encodeURIComponent(emailId)}/inline/`;
  const sources = [...new Set([...documentBody.querySelectorAll('img[src]')].map(node => node.getAttribute('src') || '').filter(Boolean))];
  const candidates = [];
  for (const source of sources) {
    if (/^data:image\/(png|jpeg|webp);base64,/i.test(source)) {
      candidates.push(source);
      continue;
    }
    let url;
    try { url = new URL(source, location.origin); } catch (_) { continue; }
    // Never retrieve remote image URLs from a mail body. Only MIME resources
    // already stored with this exact email may be handed to the configured model.
    if (url.origin !== location.origin || !url.pathname.startsWith(localPrefix)) continue;
    try {
      const response = await fetch(mailboxResourceUrl(url.pathname, accountId), {headers:accountId ? {'X-MailAI-Account':accountId} : {}});
      const blob = await response.blob();
      if (!response.ok || blob.size > 5 * 1024 * 1024 || !/^image\/(png|jpeg|webp)$/i.test(blob.type)) continue;
      candidates.push(await assistantImageDataUrl(blob));
    } catch (_) { /* A broken inline image should not block the email conversation. */ }
  }
  const measured = (await Promise.all(candidates.slice(0, 8).map(assistantImageMetrics))).filter(Boolean);
  // Ignore tracking pixels and signature dots; retain the largest useful images.
  return measured.filter(item => item.area >= 12_000).sort((left, right) => right.area - left.area).slice(0, 3).map(item => ({data_url:item.data_url}));
}

async function askAssistant(question, explicitIds = null, images = [], attachments = [], alertContext = false, options = {}) {
  if (!options.skill && !images.length && !attachments.length && !alertContext && !options.searchMode && (window.mailaiSkills?.command(question)||window.mailaiWatches?.command(question))) return;
  const skillOnly=!(_systemConfig?.model?.available && _systemConfig?.model?.verified);
  if(skillOnly&&(images.length||attachments.length||alertContext||options.searchMode)){window.mailOnboarding?.openModel();return;}
  if(attachments.length && !String(question || '').trim())question=mailaiText('请结合所选附件与邮件正文，总结重点和待确认事项。');
  if(images.length && !String(question || '').trim())question=mailaiText('请提炼这些图片的重点，区分明确事实、待确认信息和建议下一步。');
  question = String(question || '').trim(); if (!question || assistantController || globalThis.mailaiRuns?.busy()) return;
  window.showSecretaryChat?.();
  const account = activeMailAccount();
  const searchMode = !options.skill && !images.length && !attachments.length && Boolean(options.searchMode || (assistantSearchMode && !explicitIds?.length && document.getElementById('assistant-scope').value === 'account'));
  if(attachments.length)explicitIds=[...new Set(attachments.map(r=>r.email_id))];
  let mode = document.getElementById('assistant-scope').value;
  const selectedEmailId = assistantReadingEmailId();
  if (searchMode) {
    explicitIds = null; assistantPinnedScope = null;
    mode = document.getElementById('assistant-scope').value = 'account';
  }
  if (explicitIds?.length) {
    assistantPinnedScope = [...explicitIds];
    mode = document.getElementById('assistant-scope').value = 'selected';
  }
  let emailIds = explicitIds || assistantPinnedScope;
  // An attachment-fill request acts on the mail visibly open in this account.
  // An older pinned scope must not silently redirect it to another message.
  if (!searchMode && !explicitIds?.length && assistantQuestionRequestsDocumentReply(question)
      && selectedEmailId && (!selectedEmailAccountId || selectedEmailAccountId === account?.id)) {
    assistantPinnedScope = [selectedEmailId];
    emailIds = [...assistantPinnedScope];
    mode = document.getElementById('assistant-scope').value = 'selected';
  }
  // Pin explicit references to the open email for follow-up questions.
  if (!searchMode && !emailIds && selectedEmailId && assistantQuestionReferencesOpenEmail(question)) {
    assistantPinnedScope = [selectedEmailId];
    emailIds = [...assistantPinnedScope];
    mode = document.getElementById('assistant-scope').value = 'selected';
  }
  if (!emailIds && mode === 'selected') {
    if (!selectedEmailId) return toast(mailaiText('请先选择一封邮件'), 'warn');
    assistantPinnedScope = [selectedEmailId];
    emailIds = [...assistantPinnedScope];
  } else if (!emailIds && mode === 'filtered') {
    emailIds = [...document.querySelectorAll('#email-list .email-item')].filter(node => !node.dataset.accountId || node.dataset.accountId === account?.id).map(node => assistantReadingEmailId(node.dataset.id)).filter(Boolean);
  }
  if(images.length && !emailIds) emailIds=[];
  let inlineImageCount = 0;
  if (!images.length && emailIds?.length === 1 && assistantQuestionReferencesEmailImage(question)) {
    const emailImages = await currentEmailInlineImages(emailIds[0], account?.id || '');
    if (emailImages.length) { images = emailImages; inlineImageCount = images.length; }
  }
  const imageScope = inlineImageCount ? mailaiTemplate`邮件内嵌图片 ${inlineImageCount} 张 · ` : images.length ? mailaiTemplate`${images.length} 张图片 · ` : '';
  let scope = `${account?.user || mailaiText('当前邮箱')} · ${attachments.length ? attachments.length+mailaiText(' 个附件 · ') : ''}${imageScope}${emailIds ? (emailIds.length ? mailaiText('所选范围 ') + emailIds.length + mailaiText(' 封') : mailaiText('未附邮件')) : mailaiText('全部已同步邮件')}`;
  const scopeKey = JSON.stringify([account?.id, mode, emailIds, searchMode]);
  if (assistantScopeKey && assistantScopeKey !== scopeKey) {
    const prevCid = assistantConversationId;
    const prevCount = assistantHistory.length;
    resetAssistantConversation();
    if (prevCid && prevCount > 0 && typeof taskNotice === 'function') {
      taskNotice(mailaiText('已切换参考范围并开启新对话'), mailaiText('返回上一对话'), () => loadAssistantConversation(prevCid));
    }
  }
  assistantScopeKey = scopeKey; assistantLastQuestion = question; assistantLastSkill=options.skill||null; assistantLastTask=options.taskRef||null;
  assistantSearchMode = searchMode;
  const searchRequest = searchMode ? (options.searchRequest || window.mailaiAssistantSearch?.base() || {}) : {};
  assistantLastSearchRequest = searchMode ? {...searchRequest} : null;
  assistantAlertContextIds = alertContext ? [...(emailIds || [])] : [];
  assistantLastAlertContext = alertContext;
  assistantLastScope = emailIds;
  assistantLastImages = images;
  assistantLastAttachments=attachments;
  if(attachments.length)window.assistantAttachments?.retain(attachments);
  else window.assistantAttachments?.clear();
  const mailContext = options.taskRef ? null : window.assistantMail?.request(emailIds,attachments,searchMode||alertContext);
  if(images.length)window.assistantImages?.clear();
  if (typeof updateAssistantScopeControl === 'function') updateAssistantScopeControl();
  const revision = ++assistantRevision;
  const controller = new AbortController(); assistantController = controller;
  const historyQuestion=question+(inlineImageCount?mailaiText('\n（本次已传入当前邮件的内嵌图片 ')+inlineImageCount+mailaiText(' 张，仅用于本次识图，后续核对请重新选择邮件图片。）'):'')+(attachments.length?mailaiText('\n（本次参考附件：')+attachments.map((r,i)=>`${i+1}. ${r.name}`).join('；')+mailaiText('。已在本轮重新读取附件，可继续追问。）'):'');
  const retrying = Boolean(options.retry);
  const visibleQuestion = options.displayQuestion || (attachments.length ? question : historyQuestion);
  const userMessage = retrying ? null : appendAssistantMessage('user', visibleQuestion);
  if(images.length && userMessage)window.assistantImages?.showSent(userMessage,images);
  if (!retrying) assistantHistory.push({role:'user', content:historyQuestion});
  const previousTurn = retrying && document.querySelector('#assistant-messages .assistant-message.bot:last-child');
  const thinking = appendAssistantMessage('assistant', '');
  window.mailaiReading?.bindVersion(thinking);
  window.mailaiAssistantSearch?.begin(thinking,searchMode);
  const bubble = thinking.querySelector('.assistant-bubble');
  bubble.classList.add('assistant-progress-bubble');
  const initialProgress = attachments.length
    ? [mailaiT('asst.readingAttachments') || '正在读取所选附件…', (mailaiT('asst.readingAttachmentsDetail') || '{count} 个附件，完成后将结合邮件分析').replace('{count}', attachments.length)]
    : inlineImageCount
      ? [mailaiT('asst.readingInlineImages') || '正在读取邮件内嵌图片…', (mailaiT('asst.readingImagesDetail') || '{count} 张图片，正在准备分析内容').replace('{count}', inlineImageCount)]
      : images.length
        ? [mailaiT('asst.readingImages') || '正在读取图片…', (mailaiT('asst.readingImagesDetail') || '{count} 张图片，正在准备分析内容').replace('{count}', images.length)]
        : emailIds?.length
          ? [mailaiT('asst.readingMail') || '正在读取所选邮件…', (mailaiT('asst.readingMailDetail') || '共 {count} 封，正在准备上下文').replace('{count}', emailIds.length)]
          : [mailaiT('asst.understanding') || '正在理解你的问题…', mailaiT('asst.understandingDetail') || '将在当前邮箱范围内查找所需信息'];
  bubble.replaceChildren();
  turnPhase(bubble, emailIds?.length || attachments.length || images.length ? 'reading' : 'understanding', ...initialProgress);
  if (previousTurn) window.mailaiLifecycle?.retain(previousTurn,bubble);
  document.getElementById('assistant-scope-note').textContent = scope;
  document.getElementById('assistant-stop').classList.remove('hidden');
  document.getElementById('assistant-retry').classList.add('hidden');
  setAssistantState('thinking'); document.getElementById('assistant-send').disabled = true;
  document.getElementById('mail-assistant').dataset.answerComplete = 'false';
  let localSkill=false, firstPaintAt=0;
  let answer = '', sources = [], completed = false, pendingAction = null, searchMeta = null, autoFilter = false, suggestedActions = [];
  let paintTimer = null;
  let timedOut = false;
  const timeout = () => { timedOut = true; controller.abort(); };
  let streamDeadline = setTimeout(timeout, 360000);
  const validAnswer = () => answer.replace(/\[email_id:(\d+)\]/g, (match, id) => sources.some(s => String(s.id) === id) ? match : mailaiText('（来源未核实）'));
  const paint = (final=false) => {
    paintAssistantAnswer(bubble, assistantAnswerHtml(final?validAnswer():window.mailaiReading.stable(answer), sources, account?.id || ''));
    window.mailaiAssistantScroll?.changed();
  };
  try {
    const response = await window.mailaiRuns.begin(controller,account?.id,{question, task_ref:options.taskRef,
        report_message_id:assistantReportScope&&emailIds===assistantReportScope?assistantReportId:undefined, skill_ref:options.skill, skill_only:skillOnly, history:assistantHistory.slice(0, -1).slice(-6), conversation_id:assistantConversationId, email_ids:emailIds, mail_context:mailContext, include_mail_attachments:window.assistantMail?.include()!==false, open_email_id:mailContext?.pinned?mailContext.email_id:(selectedEmailId>0&&(!selectedEmailAccountId||selectedEmailAccountId===account?.id)?Number(selectedEmailId):null), scope_label:scope, images, attachments, alert_context:alertContext, search_mode:searchMode, ...searchRequest});
    if(response.status===412&&skillOnly&&revision===assistantRevision){thinking.remove();window.mailaiLifecycle?.sync();userMessage?.remove();if(!retrying)assistantHistory.pop();assistantInput.value=question;window.mailOnboarding?.openModel();return;}
    if (!response.ok || !response.body) {const detail=await response.json().catch(()=>({}));throw new Error(typeof detail.detail==='string'?detail.detail:mailaiTemplate`请求未完成（${response.status}），请检查图片格式、大小和模型连接`);}
    const reader = response.body.getReader(); const decoder = new TextDecoder();
    let pending = '';
    const consumeLine = line => {
      if (!line.trim()) return;
      const event = JSON.parse(line);
      window.mailaiRuns.observe(controller,event);
      clearTimeout(streamDeadline);
      streamDeadline=setTimeout(timeout,360000);
      if (revision !== assistantRevision) return;
      if(event.type==='amended'){clearTimeout(paintTimer);paintTimer=null;answer='';sources=[];pendingAction=null;suggestedActions=[];searchMeta=null;assistantLastQuestion=event.question;assistantHistory.at(-1).content=event.question;if(userMessage)userMessage.querySelector('.assistant-bubble').textContent=event.question;bubble.replaceChildren();turnPhase(bubble,'understanding',runCopy('revising'));return;}
      if(event.user_id&&userMessage)userMessage.dataset.messageId=event.user_id;
      if(event.message_id&&event.type==='done')thinking.dataset.messageId=event.message_id;
      if (event.type === 'meta') { assistantConversationId = event.conversation_id; window.assistantAttachments?.conversation(assistantConversationId); window.assistantMail?.conversation(assistantConversationId); }
      else if (event.type === 'scope' && event.expanded) { scope = mailaiText('当前账号 · 已扩展至历史邮件进行比较'); document.getElementById('assistant-scope-note').textContent = scope; }
      else if (event.type === 'mail-context') { window.assistantMail?.restore(event.context, assistantConversationId); updateAssistantScopeControl(); }
      else if (event.type === 'materials') { window.assistantMail?.coverage(event.items||[]); }
      else if (event.type === 'tool_step') { updateHarnessToolStep(thinking, event.step); }
      else if (event.type === 'plan') { updateHarnessPlan(thinking, event.plan); }
      else if (event.type === 'suggested_actions') { suggestedActions = Array.isArray(event.actions) ? event.actions : []; }
      else if (event.type === 'artifact') {
        if(event.artifact.kind==='skill_chat'&&event.artifact.run_id)localSkill=true;
        renderHarnessArtifact(thinking, event.artifact, {live: true});
      }
      else if (event.type === 'search') { searchMeta=event.search; thinking.dataset.searchRunId=searchMeta.id; }
      else if (event.type === 'sources') {
        sources = event.sources || [];
        if (options.taskRef || searchMeta?.presentation) return;
        if (sources.length) mailaiBindUI(document.getElementById('assistant-scope-note'), "textContent", () => ((mailaiT('asst.runScope') || '{scope} · 本次引用 {count} 封').replace('{scope}', scope).replace('{count}', sources.length)));
      } else if (event.type === 'delta') {
        const firstDelta = !answer.trim();
        answer += event.content || '';
        window.mailaiLifecycle?.heartbeat(bubble);
        if (answer.length > 100000) throw new Error(mailaiText('回复过长，请缩小范围后分批分析'));
        // Rebuilding the entire Markdown/table DOM for every token can monopolize
        // the UI thread. Batch tokens, but always paint the final answer below.
        if (Number.isInteger(searchMeta?.total_matches) && !thinking.querySelector('.assistant-harness-steps')) return; // The completed result card presents the count.
        thinking.classList.add('is-streaming');
        if (event.content?.trim() && bubble.querySelector('.turn-flow')?.dataset.state !== 'writing') turnPhase(bubble, 'writing');
        const harnessDetails = thinking.querySelector('.turn-flow');
        if (firstDelta && harnessDetails && !harnessDetails.dataset.userToggled) harnessDetails.open = false;
        if (firstDelta) { firstPaintAt=performance.now(); paint(); }
        else if (!paintTimer) paintTimer = setTimeout(() => {
          paintTimer = null;
          if (revision === assistantRevision) paint();
        }, answer.length < 4000 ? 40 : 80);
      }
      else if (event.type === 'status') {

        if (['context','mailbox','search'].includes(event.intent)) {
          const ids = Array.isArray(event.email_ids) ? event.email_ids : null;
          assistantSearchMode = event.intent === 'search';
          if(assistantReportScope&&ids&&JSON.stringify(assistantReportScope)===JSON.stringify(ids)){
            assistantPinnedScope=assistantReportScope;
          }else{
            assistantReportScope=null; assistantReportId=null;
            assistantPinnedScope=ids?.length?ids:null;
          }
          assistantLastScope = ids;
          assistantLastSearchRequest = null;
          mode = ids?.length ? 'selected' : 'account';
          document.getElementById('assistant-scope').value = mode;
          assistantScopeKey = JSON.stringify([account?.id, mode, assistantPinnedScope, assistantSearchMode]);
          scope = `${account?.user || mailaiText('当前邮箱')} · ${ids ? (ids.length ? mailaiText('所选范围 ') + ids.length + mailaiText(' 封') : mailaiText('未附邮件')) : mailaiText('全部已同步邮件')}`;
          document.getElementById('assistant-scope-note').textContent = scope;
          if (!ids?.length || ids.length!==1) window.assistantMail?.clear();
          updateAssistantScopeControl();
        }
        if (event.intent === 'help') {
          assistantSearchMode = false;
          assistantLastSearchRequest = null;
          assistantScopeKey = JSON.stringify([account?.id, mode, emailIds, false]);
        }
        if (!answer.trim() || event.progress) {
          const [statusTitle, statusDetail] = assistantStreamStatusCopy(event, emailIds);
          if (!answer.trim()) bubble.classList.add('assistant-progress-bubble');
          const phase = ['searching','analyzing','understanding'].includes(event.state) ? event.state : 'reading';
          turnPhase(bubble, phase, statusTitle || mailaiText('正在分析…'), statusDetail || '', event.progress);
        }
      }
      else if (event.type === 'done') { completed = true; autoFilter = event.auto_filter === true; }
      else if (event.type === 'action') pendingAction = event.action || null;
      else if (event.type === 'error') throw new Error(event.message || mailaiText('分析中断'));
    };
    while (true) {
      const {value, done} = await reader.read();
      if (revision !== assistantRevision && !window.mailaiRuns.detached(controller)) { await reader.cancel(); return; }
      pending += decoder.decode(value || new Uint8Array(), {stream:!done});
      if (pending.length > 2 * 1024 * 1024) throw new Error(mailaiText('响应数据异常，请重试'));
      const lines = pending.split('\n'); pending = lines.pop() || '';
      lines.forEach(consumeLine);
      if (done) break;
    }
    if (pending.trim()) consumeLine(pending);
    if (revision !== assistantRevision) return;
    if (!answer.trim() || !completed) throw new Error(mailaiText('分析未完成'));
    window.mailOnboarding?.answered();
    document.getElementById('mail-assistant').dataset.answerComplete = 'true';
    thinking.classList.remove('is-streaming');
    paint(true); if (firstPaintAt && performance.now()-firstPaintAt<90) bubble.classList.add('quick-answer');
    if (!searchMeta || searchMeta.presentation==='summary') bubble.insertAdjacentHTML('beforeend', assistantSourcesHtml(sources, account?.id || ''));
    if (searchMeta) window.mailaiAssistantSearch?.complete(thinking,searchMeta,sources,autoFilter);
    else if(autoFilter && sources.length) window.mailaiAssistantSearch?.completeReferences(thinking,sources);
    if (pendingAction && !globalThis.mailaiSheet?.offer(bubble,pendingAction,account)) renderAssistantActionCard(bubble, pendingAction, account);
    const needsApproval = pendingAction?.plan || bubble.querySelector('[data-action-confirm]:enabled,[data-approval=pending],[data-approve=once]:enabled');
    const issues = bubble.querySelector('.turn-flow [data-status="error"],.turn-flow [data-status="running"]');
    if (!bubble.querySelector('[data-turn-busy],[data-turn-result]')) {
      turnPhase(bubble, needsApproval ? 'review' : pendingAction ? 'proposal' : issues ? 'partial' : 'answered');
    } else window.mailaiLifecycle?.endStream(bubble);
    decorateAssistantBotTurn(thinking, validAnswer(), suggestedActions);
    if(localSkill){if(assistantHistory.at(-1)?.role==='user')assistantHistory.pop();}
    else assistantHistory.push({role:'assistant', content:validAnswer()});
    document.dispatchEvent(new CustomEvent('mailai:assistant-finished',{detail:{account:account?.id}}));
  } catch (error) {
    if (revision !== assistantRevision) return;
    thinking.classList.remove('is-streaming');
    paint(true);
    const stopped = controller.signal.aborted && !timedOut;
    turnPhase(bubble, stopped ? 'stopped' : 'interrupted');
    bubble.insertAdjacentHTML('beforeend', assistantSourcesHtml(sources, account?.id || ''));
    bubble.insertAdjacentHTML('beforeend', `<p class="operation-note">${timedOut ? esc(turnFlowText('timeout')) : stopped ? mailaiText('已停止，已生成内容保留。') : esc(mailaiSystemMessage(error.message) || mailaiText('分析中断，已生成内容保留。可以重试。'))}</p>`);
    document.getElementById('assistant-retry').classList.remove('hidden');
    window.mailaiLifecycle?.retryLink(bubble, revision);
    if (assistantSearchMode) window.mailaiAssistantSearch?.failed(thinking);
  } finally {
    thinking.classList.remove('is-streaming');
    clearTimeout(paintTimer);
    clearTimeout(streamDeadline);
    window.mailaiRuns.finish(controller,timedOut);
    controller.abort();
    if (assistantController === controller) assistantController = null;
    if (revision === assistantRevision) {
      document.getElementById('assistant-send').disabled = false;
      document.getElementById('assistant-stop').classList.add('hidden');
      setAssistantState(assistantNotificationState(assistantAlerts));
      window.mailaiAssistantSearch?.idle();
      window.assistantMail?.refresh();
    }
  }
}
let assistantAlertRevision = 0;
const assistantMailNoticeCursor = new Map();
let assistantNudgeTimer = null;
function reconcileAssistantRiskAnalysis(pendingIds) {
  if (!Array.isArray(pendingIds) || !assistantAlertContextIds.length) return;
  const pending = new Set(pendingIds.map(Number));
  if (assistantAlertContextIds.some(id => pending.has(Number(id)))) return;
  const wrap = document.getElementById('assistant-messages');
  const history = document.createElement('details');
  history.className = 'assistant-resolved-analysis';
  const title = document.createElement('summary');
  mailaiBindUI(title, "textContent", () => (mailaiText('相关邮件已处理 · 查看历史分析')));
  history.appendChild(title);
  while (wrap.firstChild) history.appendChild(wrap.firstChild);
  resetAssistantConversation({focus:false});
  assistantPinnedScope = null; assistantScopeKey = '';
  document.getElementById('assistant-scope').value = 'account';
  if (typeof updateAssistantScopeControl === 'function') updateAssistantScopeControl();
  wrap.querySelector('.assistant-welcome')?.remove();
  wrap.classList.remove('is-welcome');
  wrap.appendChild(history);
}

function showAssistantNudge(text) {
  clearTimeout(assistantNudgeTimer);
  const nudge = document.getElementById('assistant-nudge');
  nudge.textContent = text; nudge.classList.remove('hidden');
  assistantNudgeTimer = setTimeout(() => nudge.classList.add('hidden'), 7000);
}
function assistantNotificationState(data) {
  return Number(data?.new_risk_count) > 0 && ['warn', 'danger'].includes(data?.alert_level) ? data.alert_level : 'calm';
}
async function loadAssistantAlerts() {
  const revision = ++assistantAlertRevision;
  try {
    const accountId = activeMailAccount()?.id;
    const data = await api('/api/assistant/alerts', {accountId});
    if (revision !== assistantAlertRevision || accountId !== activeMailAccount()?.id) return;
    globalThis.todoInsights?.arrival(accountId, data.latest_mail_id);
    assistantAlerts = data; if (!assistantController) setAssistantState(assistantNotificationState(data));
    reconcileAssistantRiskAnalysis(data.pending_risk_ids);
    const previousMail = assistantMailNoticeCursor.get(accountId);
    const incoming = previousMail === undefined ? [] : (data.recent_mail_items || []).filter(item => Number(item.id) > previousMail);
    assistantMailNoticeCursor.set(accountId, Math.max(previousMail || 0, Number(data.latest_mail_id || 0)));
    const count = data.new_risk_count || 0;
    const highCount = data.new_high_risk_count || 0;
    const suspiciousCount = data.new_suspicious_count || 0;
    const alertText = highCount && suspiciousCount
      ? mailaiTemplate`${count} 封新增需关注邮件（${highCount} 封高风险）`
      : highCount ? mailaiTemplate`${highCount} 封新增高风险邮件` : mailaiTemplate`${suspiciousCount} 封新增可疑邮件`;
    const badge = document.getElementById('assistant-badge'); badge.textContent = count > 99 ? '99+' : count; badge.title = count ? alertText : ''; badge.classList.toggle('hidden', !count);
    const strip = document.getElementById('assistant-alert-strip');
    clearTimeout(assistantAlertTimer);
    if (count) {
      strip.className = `assistant-alert-strip ${data.alert_level || 'warn'}`;
      strip.innerHTML = `<b>${alertText}</b><button type="button" data-analyze-alert><span data-i18n="ui.856cba05337d">查看原因</span></button><button type="button" data-dismiss-alert title="${esc(mailaiText('已查看'))}" aria-label="标记这些提醒为已查看" data-i18n-aria="ui.1aa13906077f">×</button>`;
      strip.classList.remove('hidden');
      const key = JSON.stringify([accountId, data.new_items]);
      if (assistantNoticeKey !== key) {
        assistantNoticeKey = key;
        showAssistantNudge(alertText);
      }
    } else {
      strip.classList.add('hidden');
      if (assistantNoticeKey) {
        clearTimeout(assistantNudgeTimer);
        document.getElementById('assistant-nudge').classList.add('hidden');
      }
      assistantNoticeKey = '';
      if (incoming.length) showAssistantNudge(mailaiTemplate`收到 ${incoming.length} 封新邮件`);
    }
  } catch (_) {}
}

function analyzeNewAssistantAlerts() {
  if (assistantController) return;
  const items = assistantAlerts?.new_items || [];
  if (!items.length) {
    loadAssistantAlerts();
    return;
  }
  const refs = items.map((item, index) => {
    const subject = item.subject || mailaiText('（无主题）');
    const sender = item.from_name || item.from_addr || mailaiText('未知发件人');
    const received = item.date ? fmtDate(item.date) : mailaiText('时间未知');
    const risk = getRiskLabel(Number(item.score || 0), item.verdict, item).text;
    const rawSummary = String(item.summary || '').replace(/\s+/g, ' ').trim();
    const summary = rawSummary.length > 60 ? rawSummary.slice(0, 60) + '…' : rawSummary;
    return `${index + 1}. 《${subject}》｜${sender}｜${received}｜${risk}${summary ? `｜${summary}` : ''}`;
  }).join('\n');
  resetAssistantConversation();
  askAssistant(`请只分析这次提醒的新增邮件（共 ${items.length} 封）：\n${refs}\n请按上面的 1、2、3 等当次编号分别说明风险等级、触发原因和建议动作，不要带入其他历史邮件或待办。`, items.map(item => item.id), [], [], true);
  markAssistantAlertsSeen();
}
async function goToAssistantEmail(emailId, options) {
  return window.mailaiSourceVisit.open(Number(emailId),options);
}

function syncSelectedEmailVisual(id, {emphasize = false, scroll = false, accountId = ''} = {}) {
  const list = document.getElementById('email-list');
  const target = id == null ? null : mailListItem(id, accountId);
  for (const previous of list.querySelectorAll('.email-item.selected')) {
    if (previous === target) continue;
    previous.classList.remove('selected');
    previous.removeAttribute('aria-current');
  }
  if (!target) return null;
  if (!target.classList.contains('selected')) {
    target.classList.add('selected');
    target.setAttribute('aria-current', 'true');
  }
  if (scroll) target.scrollIntoView({behavior:'smooth', block:'center'});
  if (emphasize) {
    clearTimeout(sourceFocusTimer);
    target.classList.remove('source-focus');
    void target.offsetWidth;
    target.classList.add('source-focus');
    sourceFocusTimer = setTimeout(() => target.classList.remove('source-focus'), 1800);
  }
  return target;
}

function resetReadingPane() {
  window.mailaiSourceVisit?.finish();
  pendingUnifiedRead = null;
  window.mailaiMailboxStore?.remember();
  window.mailaiAssistantSearch?.clearReader();
  readingTransition?.cancel();
  mailSelectionExplicit = false;
  readingLoadRevision += 1;
  readingLoadController?.abort();
  readingLoadController = null;
  selectedEmailId = null;
  selectedEmailAccountId = '';
  selectedEmailDetail = null;
  unreadReadingRow = null;
  removeSecurityFlyout();
  syncSelectedEmailVisual(null);
  const pane = document.querySelector('.reading-pane');
  const empty = document.getElementById('reading-empty');
  const content = document.getElementById('reading-content');
  pane?.classList.remove('show');
  empty?.classList.remove('hidden');
  if (content) {
    content.classList.add('hidden');
    content.replaceChildren();
  }
}

function reconcileReadingPane(emails) {
  if (pendingUnifiedRead && unifiedMailbox && pendingUnifiedRead.navigation === mailboxNavigationRevision) {
    if (emails.some(item => String(item.id) === String(pendingUnifiedRead.id) && item._account_id === pendingUnifiedRead.accountId)) {
      syncSelectedEmailVisual(pendingUnifiedRead.id, pendingUnifiedRead);
      return pendingUnifiedRead;
    }
    pendingUnifiedRead = null;
  }
  if (selectedEmailId === null) return;
  const stillVisible = emails.some(item => String(item.id) === String(selectedEmailId) && (!selectedEmailAccountId || item._account_id === selectedEmailAccountId));
  if (stillVisible) syncSelectedEmailVisual(selectedEmailId, {accountId:selectedEmailAccountId});
  else resetReadingPane();
}

async function revealEmailFromSource(emailId) {
  if (!Number.isFinite(Number(emailId))) return;
  let target = document.querySelector(`.email-item[data-id="${emailId}"]`);
  if (!target) {
    const requiresReload = Boolean(currentServerFolder) || currentFilter.days !== 9999 || !allEmails.some(item => item.id === Number(emailId));
    specialMailbox = '';
    currentServerFolder = '';
    currentFilter.status = '';
    currentFilter.verdict = '';
    currentFilter.category = ''; currentFilter.mailTags = [];
    currentFilter.priority = '';
    currentFilter.domain = '';
    currentFilter.search = '';
    currentFilter.attachments = false;
    currentFilter.days = 9999;
    searchResults = null;
    document.getElementById('global-search').value = '';
    setSegmentedFilter('filter-days', '9999');
    setSegmentedFilter('filter-priority', '');
    document.getElementById('filter-domain').value = '';
    document.getElementById('filter-attachments').checked = false;
  currentFilter.unread = false; document.getElementById('filter-unread').checked = false;
    updateActiveNav();
    if (requiresReload) await loadData();
    else applyFilters();
  }
  if (window.mailaiMailboxStore?.supports()) await window.mailaiMailboxStore.reveal(Number(emailId));
  await selectEmail(Number(emailId), {emphasize:true, scroll:true});
  target = document.querySelector(`.email-item[data-id="${emailId}"]`);
  toast(target ? mailaiText('已定位到来源邮件') : mailaiText('来源邮件已打开'), 'success');
}

function draftPayload() {
  finishComposeAiTyping(); // Never save or send a partially animated suggestion.
  return {
    id: currentDraftId,
    source_draft_email_id: composeContext.source_draft_email_id || null,
    to_addr: normalizeRecipientText(document.getElementById('compose-to').value),
    cc_addr: normalizeRecipientText(document.getElementById('compose-cc').value),
    bcc_addr: normalizeRecipientText(document.getElementById('compose-bcc').value),
    subject: document.getElementById('compose-subject').value.trim(),
    body_html: composeBodyHtml(),
    attachments: composeAttachments,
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

function composeMessageElement() {
  return document.getElementById('compose-message');
}

function composeMessageText() {
  return composeMessageElement().innerText.trim();
}

function composeBodyHtml() {
  const message = composeMessageElement().innerHTML.trim();
  const signature = document.getElementById('compose-signature-content').innerHTML.trim();
  const quote = document.getElementById('compose-quote-content').innerHTML.trim();
  const sections = [message];
  if (signature) sections.push(`<div data-mailai-signature="${esc(currentSignatureId)}" style="margin-top:22px">${signature}</div>`);
  if (quote) sections.push(`<div data-mailai-quote="true" style="margin-top:18px;border-left:2px solid #cfd9d4;padding:4px 0 4px 16px;color:#6f7f78">${quote}</div>`);
  return sections.filter(Boolean).join('<br><br>');
}

function renderSignatureSelect() {
  const select = document.getElementById('compose-signature-select');
  if (!select) return;
  const generatedSignoff = !currentSignatureId && Boolean(document.getElementById('compose-signature-content')?.innerText.trim());
  select.innerHTML = `<option value="">${generatedSignoff ? mailaiText('AI 落款') : mailaiText('不使用签名')}</option>` + signatureState.items.map(item => `<option value="${esc(item.id)}">${esc(item.name)}${item.id === signatureState.default_id ? mailaiText('（默认）') : ''}</option>`).join('');
  select.value = currentSignatureId && signatureState.items.some(item => item.id === currentSignatureId) ? currentSignatureId : '';
}

let composeSignatureRevision = 0;
function renderComposeSignature(signatureId, fallbackHtml = '') {
  composeSignatureRevision++;
  currentSignatureId = signatureId || '';
  const item = signatureState.items.find(row => row.id === currentSignatureId);
  const html = item?.html || fallbackHtml || '';
  const host = document.getElementById('compose-signature');
  document.getElementById('compose-signature-content').innerHTML = html;
  host.classList.toggle('hidden', !html);
  renderSignatureSelect();
}

async function loadSignatures() {
  const accountId = document.body.classList.contains('compose-open') ? composeAccountId : activeMailAccount()?.id;
  const state = await api('/api/mail/signatures', {accountId});
  if (accountId !== (document.body.classList.contains('compose-open') ? composeAccountId : activeMailAccount()?.id)) return state;
  signatureState = state;
  renderSignatureSelect();
  return signatureState;
}

function stripTrailingBreaks(host) {
  while (host.lastChild && (host.lastChild.nodeName === 'BR' || (!host.lastChild.textContent.trim() && host.lastChild.nodeType === Node.TEXT_NODE))) host.lastChild.remove();
}

function hydrateComposeBody(seed) {
  const message = composeMessageElement();
  const quoteHost = document.getElementById('compose-quote');
  const quoteContent = document.getElementById('compose-quote-content');
  let messageHtml = seed.message_html;
  let quoteHtml = seed.quote_html || '';
  let signatureHtml = '';
  let signatureId = seed.signature_id || '';
  if (messageHtml === undefined) {
    const parsed = document.createElement('div');
    parsed.innerHTML = seed.body_html || '';
    const storedSignature = parsed.querySelector('[data-mailai-signature=""], [data-mailai-signature]');
    if (storedSignature) {
      signatureHtml = storedSignature.innerHTML;
      signatureId = storedSignature.getAttribute('data-mailai-signature') || '';
      storedSignature.remove();
    }
    let storedQuote = parsed.querySelector('[data-mailai-quote="true"], [data-compose-section="quote"]');
    if (!storedQuote && composeContext.mode !== 'compose') {
      storedQuote = [...parsed.querySelectorAll('div')].find(node => (node.getAttribute('style') || '').includes('border-left')) || null;
    }
    if (storedQuote) {
      quoteHtml = storedQuote.innerHTML;
      storedQuote.remove();
      stripTrailingBreaks(parsed);
    }
    messageHtml = parsed.innerHTML;
  }
  message.innerHTML = messageHtml || '';
  if (!signatureId && !signatureHtml && !seed.id) signatureId = signatureState.default_id || '';
  renderComposeSignature(signatureId, signatureHtml);
  quoteContent.innerHTML = quoteHtml;
  if (!composeContext.original_text && quoteHtml) composeContext.original_text = quoteContent.innerText.trim();
  quoteHost.classList.toggle('hidden', !quoteHtml);
  quoteHost.classList.remove('collapsed');
  document.getElementById('compose-quote-toggle').setAttribute('aria-expanded', 'true');
  const labels = {get reply() { return mailaiText('引用的原邮件'); }, get reply_all() { return mailaiText('引用的原邮件'); }, get forward() { return mailaiText('转发的原邮件'); }};
  mailaiBindUI(document.getElementById('compose-quote-label'), "textContent", () => (labels[composeContext.mode] || mailaiText('引用的原邮件')));
}

let composeReturnFocus = null;
function setComposeFollowupStage(stage = '') {
  const status = document.getElementById('compose-followup-progress');
  const loading = stage === 'preparing' || stage === 'writing';
  status.hidden = !stage;
  status.dataset.stage = stage;
  mailaiBindUI(status.querySelector('span'), 'textContent', () => stage ? mailaiT(`work.followup.${stage}`) || MAILAI_UI_COPY[`work.followup.${stage}`][0] : '');
  document.querySelectorAll('.compose-card > :is(.compose-fields,.compose-toolbar,.compose-editor), #btn-send-mail')
    .forEach(element => { element.inert = loading; });
}

async function openCompose(seed = {}) {
  if (document.body.classList.contains('compose-open')) {
    if (!await closeCompose()) return false;
  }
  composeReturnFocus = document.activeElement;
  closeAssistant();
  hideContactSuggestions();
  composeAccountId = seed.account_id || activeMailAccount()?.id || '';
  window.mailaiContactCache?.warm(composeAccountId);
  window.mailaiProductivityComposeReset?.(seed);
  draftSession = {id: seed.id || null, revision:seed.revision || null, accountId:composeAccountId, pending: Promise.resolve(), canceled: false, busy: false, assistantReview: Boolean(seed.assistant_review)};
  if (seed.id && seed.writing_sample) {
    try { draftSession.writingSample = JSON.parse(seed.writing_sample); } catch (_) {}
  }
  currentDraftId = seed.id || null;
  signatureState = {items:[], default_id:''};
  composeContext = {source_draft_email_id:seed.source_draft_email_id || null, mode: seed.mode || 'compose', reply_to_email_id: seed.reply_to_email_id || null, in_reply_to: seed.in_reply_to || '', references: seed.references || '', original_text: seed.original_text || ''};
  const titles = {get reply() { return mailaiText('回复邮件'); }, get reply_all() { return mailaiText('回复全部'); }, get forward() { return mailaiText('转发邮件'); }, get compose() { return mailaiText('写邮件'); }};
  mailaiBindUI(document.getElementById('compose-title'), "textContent", () => (seed.followup ? mailaiT('work.followup.title') || MAILAI_UI_COPY['work.followup.title'][0] : titles[composeContext.mode] || mailaiText('写邮件')));
  document.getElementById('assistant-prepared-note').classList.toggle('hidden', !draftSession.assistantReview || Boolean(seed.followup));
  document.getElementById('compose-to').value = seed.to_addr || '';
  document.getElementById('compose-cc').value = seed.cc_addr || '';
  document.getElementById('compose-bcc').value = seed.bcc_addr || '';
  document.querySelector('.compose-extra-recipients').open = Boolean(seed.cc_addr || seed.bcc_addr);
  document.getElementById('compose-subject').value = seed.subject || '';
  hydrateComposeBody(seed);
  composeAttachments = Array.isArray(seed.attachments) ? seed.attachments : [];
  clearComposePreflight();
  renderComposeAttachments();
  draftSession.initialEdit = draftEditingFingerprint();
  draftSession.savedFingerprint = seed.id ? draftFingerprint(draftPayload()) : null;
  setDraftStatus(draftSession, seed.id ? 'saved' : 'idle');
  renderComposeAccountPicker(seed.account_id || activeMailAccount()?.id || '');
  const send = document.getElementById('btn-send-mail');
  send.disabled = !sendCapability.configured;
  mailaiBindUI(send, "textContent", () => (sendCapability.configured ? (draftSession.assistantReview ? mailaiText('确认发送') : mailaiText('发送')) : (sendCapability.identity_matched === false && sendCapability.smtp_configured ? mailaiText('发送（发件账号不匹配）') : mailaiText('发送（当前邮箱未配置）'))));
  mailaiBindUI(send, "title", () => (sendCapability.reason || mailaiText('发送邮件')));
  setComposeFollowupStage(seed.followup ? 'preparing' : '');
  document.getElementById('compose-modal').classList.remove('hidden');
  document.body.classList.add('compose-open');
  globalThis.MailAIState?.set('compose', {open:true, accountId:composeAccountId, mode:composeContext.mode, draftId:currentDraftId});
  const session = draftSession;
  restoreSharedFileTasks(session, composeAccountId);
  send.disabled = true;
  api('/api/mail/send-capability', {accountId:composeAccountId}).then(capability => {
    if (session !== draftSession) return;
    sendCapability = capability; send.disabled = !capability.configured;
    mailaiBindUI(send, "textContent", () => (capability.configured ? (session.assistantReview ? mailaiText('确认发送') : mailaiText('发送')) : mailaiText('发送（当前邮箱未配置）'))); mailaiBindUI(send, "title", () => (capability.reason || mailaiText('发送邮件')));
  }).catch(error => { if (session === draftSession) { send.disabled = true; send.title = mailaiSystemMessage(error.message); } });
  const initialSignatureRevision = composeSignatureRevision;
  loadSignatures().then(state => {
    // A late default must not replace a signature/AI signoff chosen while loading.
    if (session === draftSession && !session.canceled && !seed.id &&
        composeSignatureRevision === initialSignatureRevision &&
        !document.getElementById('compose-signature-content').innerText.trim()) {
      renderComposeSignature(session.followupSeed?.signature_id || currentSignatureId || state.default_id || '');
    }
    if (session === draftSession && !session.canceled) window.mailaiSyncComposePersona?.({session, seed:session.followupSeed || seed});
  }).catch(() => {});
  window.mailaiSyncComposePersona?.({session, seed});
  try { document.execCommand('styleWithCSS', false, true); } catch (_) {}
  resetComposeAiPanel();
  (seed.followup ? document.getElementById('btn-close-compose') : composeContext.mode === 'forward' ? document.getElementById('compose-to') : composeMessageElement()).focus();
  return true;
}

function rememberComposeSelection() {
  const selection = window.getSelection();
  if (!selection || !selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  if (composeMessageElement().contains(range.commonAncestorContainer)) savedComposeRange = range.cloneRange();
}

function restoreComposeSelection() {
  const body = composeMessageElement();
  body.focus();
  if (!savedComposeRange || !body.contains(savedComposeRange.commonAncestorContainer)) return;
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(savedComposeRange);
}

function normalizeComposeLink(value) {
  const link = String(value || '').trim();
  if (!link) return '';
  if (/^(https?:|mailto:)/i.test(link)) return link;
  return `https://${link}`;
}

function runComposeCommand(command, value = null) {
  restoreComposeSelection();
  if (command === 'createLink') {
    value = normalizeComposeLink(window.prompt(mailaiText('请输入网页或邮箱地址'), 'https://'));
    if (!value) return;
    restoreComposeSelection();
  }
  document.execCommand(command, false, value);
  rememberComposeSelection();
  queueDraftSave();
  refreshComposeAiContext();
}

async function insertComposeImage(file) {
  if (!file) return;
  if (!/^image\/(png|jpeg|gif|webp)$/i.test(file.type)) return toast(mailaiText('支持 PNG、JPEG、GIF 或 WebP 图片'), 'warn');
  if (file.size > 5 * 1024 * 1024) return toast(mailaiText('单张正文图片不能超过 5MB'), 'warn');
  const session = draftSession;
  const accountId = composeAccountId;
  if (session.busy || session.canceled) return;
  session.attachmentReads = (session.attachmentReads || 0) + 1;
  try {
    const src = `data:${file.type};base64,${await readFileAsBase64(file)}`;
    if (session !== draftSession || accountId !== composeAccountId || session.canceled || session.attachmentsClosed) return;
    restoreComposeSelection();
    document.execCommand('insertHTML', false, `<img src="${src}" alt="${esc(file.name)}" style="display:block;max-width:100%;height:auto;margin:12px 0;border-radius:8px">`);
    rememberComposeSelection(); clearComposePreflight(); queueDraftSave();
  } catch (error) {
    if (session === draftSession) toast(mailaiText('正文图片读取失败，请重试'), 'error');
  } finally { session.attachmentReads -= 1; }

}

function openComposePreview() {
  const from = document.getElementById('compose-from');
  mailaiBindUI(document.getElementById('compose-preview-from'), "textContent", () => (from.selectedOptions[0]?.textContent?.trim() || from.value || mailaiText('（尚未选择）')));
  mailaiBindUI(document.getElementById('compose-preview-to'), "textContent", () => (document.getElementById('compose-to').value.trim() || mailaiText('（尚未填写）')));
  mailaiBindUI(document.getElementById('compose-preview-subject'), "textContent", () => (document.getElementById('compose-subject').value.trim() || mailaiText('（无主题）')));
  document.getElementById('compose-preview-note').classList.toggle('hidden', Boolean(composeMessageText()));
  document.getElementById('compose-preview-frame').srcdoc = richEmailDocument(composeBodyHtml() || "<p><span data-i18n=\"ui.04667c5e6313\">正文为空</span></p>", true, true);
  document.getElementById('compose-preview-modal').classList.remove('hidden');
  document.querySelector('#compose-preview-modal header [data-close-compose-preview]').focus({preventScroll:true});
}

function closeComposePreview() {
  document.getElementById('compose-preview-modal').classList.add('hidden');
  document.getElementById('compose-preview-frame').srcdoc = '';
}

// 大附件共享、签名编辑器逻辑已模块化拆分至 share-links.js 与 signature-manager.js

function quoteOriginal(e, mode) {
  const originalBody = e.quote_html || mdToHtml(e.body_text || '');
  if (mode === 'forward') {
    return `<div style="font-size:13px;line-height:1.65"><b><span data-i18n="ui.d4476b5c1353">---------- 转发邮件 ----------</span></b><br><span data-i18n="ui.8796a9151af8">发件人：${esc(e.from_addr || '')}</span><br><span data-i18n="ui.de6efa2b42f8">发送时间：${esc(fmtDate(e.date))}</span><br><span data-i18n="ui.6267824f440d">收件人：${esc(e.to_addr || '')}</span><br><span data-i18n="ui.5b5cf9de34ac">主题：${esc(e.subject || '')}</span></div><div style="margin-top:14px">${originalBody}</div>`;
  }
  return `<div style="font-size:13px;line-height:1.65"><span data-i18n="ui.37e2d55dbc42">在 ${esc(fmtDate(e.date))}，${esc(e.from_addr || '')} 写道：</span></div><div style="margin-top:12px">${originalBody}</div>`;
}

async function composeFromEmail(mode) {
  const e = selectedEmailDetail;
  if (!e) return;
  if (e._account_id && e._account_id !== activeMailAccount()?.id) {
    try { await activateMailAccount(e._account_id, {keepMailbox:true, quiet:true}); }
    catch (err) { toast(mailaiText('无法使用该邮件所属账号回复：') + mailaiSystemMessage(err.message), 'error'); return; }
  }
  const replySubject = /^(re|回复)\s*:/i.test(e.subject || '') ? e.subject : `Re: ${e.subject || ''}`;
  const forwardSubject = /^(fw|fwd|转发)\s*:/i.test(e.subject || '') ? e.subject : `Fwd: ${e.subject || ''}`;
  let recipients = {to_addr: '', cc_addr: ''};
  let recipientsPromise = null;
  if (mode !== 'forward') {
    const optimisticTo = String(e.reply_to || e.from_addr || '').trim();
    const optimisticCc = mode === 'reply_all' ? String(e.cc_addr || '').trim() : '';
    recipients = {to_addr: optimisticTo, cc_addr: optimisticCc};
    recipientsPromise = api(`/api/emails/${e.id}/reply-recipients?reply_all=${mode === 'reply_all'}`);
  }
  const opened = await openCompose({mode, ...recipients, subject: mode === 'forward' ? forwardSubject : replySubject,
    message_html: '', quote_html: quoteOriginal(e, mode), reply_to_email_id: e.id, in_reply_to: e.message_id || '',
    references: [e.references_header, e.message_id].filter(Boolean).join(' '), original_text: e.body_text || '', account_id:e._account_id || activeMailAccount()?.id});
  if (!opened) return;
  if (recipientsPromise) {
    const replySession = draftSession, initialTo = document.getElementById('compose-to').value, initialCc = document.getElementById('compose-cc').value;
    recipientsPromise.then(resolved => {
      if (replySession !== draftSession || replySession.canceled) return;
      const toEl = document.getElementById('compose-to'), ccEl = document.getElementById('compose-cc');
      if (toEl.value === initialTo && typeof resolved.to_addr === 'string') toEl.value = resolved.to_addr;
      if (ccEl.value === initialCc && typeof resolved.cc_addr === 'string') { ccEl.value = resolved.cc_addr; if (resolved.cc_addr) document.querySelector('.compose-extra-recipients')?.setAttribute('open', ''); }
      refreshComposeAiContext();
    }).catch(() => {});
  }
  if (mode === 'forward' && Array.isArray(e.attachments) && e.attachments.length) {
    const forwardSession = draftSession;
    forwardSession.attachmentReads = (forwardSession.attachmentReads || 0) + 1;
    const attHost = document.getElementById('compose-attachments');
    attHost.classList.remove('hidden');
    attHost.innerHTML = `<span class="compose-attachment-chip" data-motion-pending>${esc(mailaiText('正在载入原邮件附件…'))}</span>`;
    try {
    const files = [];
    let total = 0;
    for (const [index, attachment] of e.attachments.entries()) {
      const size = Number(attachment.size || 0);
      if (size > 20 * 1024 * 1024 || total + size > 25 * 1024 * 1024) {
        toast(mailaiText('原邮件附件超过发送大小限制，请手动选择需要转发的文件'), 'warn');
        return;
      }
      try {
        const response = await fetch(mailboxResourceUrl(`/api/emails/${e.id}/attachments/${index}`, e._account_id || activeMailAccount()?.id));
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        total += blob.size;
        if (blob.size > 20 * 1024 * 1024 || total > 25 * 1024 * 1024) {
          toast(mailaiText('原邮件附件超过发送大小限制，请手动选择需要转发的文件'), 'warn');
          return;
        }
        files.push(new File([blob], attachment.name || mailaiTemplate`附件-${index + 1}`, {type:attachment.content_type || blob.type}));
      } catch (error) {
        toast(mailaiText('原附件读取失败，请检查后手动添加再发送：') + mailaiSystemMessage(error.message), 'warn');
        return;
      }
    }
    if (forwardSession !== draftSession || forwardSession.canceled) return;
    await addComposeAttachments(files);
    } finally {
      forwardSession.attachmentReads -= 1;
      if (forwardSession === draftSession && !forwardSession.canceled && !composeAttachments.length) renderComposeAttachments();
    }
  }
}

function hideCompose() {
  window.mailaiProductivityComposeClosed?.();
  composeDropHost.classList.remove('attachment-drag-over');
  draftSession.followupController?.abort();
  draftSession.attachmentsClosed = true;
  ++composeAiRevision;
  composeAiController?.abort(); composeAiController = null;
  hideContactSuggestions();
  closeComposePreview();
  closeShareLinkDialog();
  closeSignatureManager();
  document.getElementById('compose-modal').classList.add('hidden');
  document.body.classList.remove('compose-open', 'compose-ai-active');
  globalThis.MailAIState?.set('compose', {open:false, draftId:null});
  toggleComposeAiPanel(false);
  clearComposePreflight();
  const returnFocus = composeReturnFocus;
  composeReturnFocus = null;
  (returnFocus !== document.body && returnFocus?.isConnected && returnFocus.getClientRects().length
    ? returnFocus : document.getElementById('btn-compose'))?.focus({preventScroll:true});
}

async function closeCompose() {
  const session = draftSession;
  if (session.busy || session.closing || session.switching) return false;
  if (session.attachmentReads) { toast(mailaiText('附件正在读取，请稍候再关闭'), 'warn'); return false; }
  if (!checkUnresolvedSharedFiles()) return false;
  session.followupController?.abort();
  session.closing = true;
  try {
    await saveCurrentDraft();
    if (session !== draftSession) return false;
    // Typing can continue while disk I/O is pending. Never close over a newer edit.
    if (draftNeedsSave(session)) { toast(mailaiText('还有新修改，请稍后再关闭'), 'warn'); return false; }
    hideCompose();
    refreshDraftList(session.accountId || composeAccountId).catch(() => {});
    return true;
  } catch (error) {
    toast(mailaiText('草稿未保存，写信窗口已保留。请重试：') + mailaiSystemMessage(error.message), 'error');
    return false;
  } finally { session.closing = false; }
}

function formatFileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function localDateKey(value = new Date()) {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
}

function renderComposeAttachments() {
  const host = document.getElementById('compose-attachments');
  host.classList.toggle('hidden', !composeAttachments.length);
  host.innerHTML = composeAttachments.map((item, index) => `<span class="compose-attachment-chip"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7.2 10.7 12 5.9a2.5 2.5 0 0 1 3.5 3.5l-6.3 6.3a4 4 0 0 1-5.7-5.7l6-6"/></svg><button type="button" class="compose-attachment-open" data-open-compose-attachment="${index}" title="${esc(mailaiText('用默认应用打开'))}"><b>${esc(item.filename)}</b><small>${formatFileSize(item.size || 0)}</small></button><button type="button" class="attachment-preview-action" data-preview-compose-attachment="${index}" title="${esc(mailaiText('预览附件'))}" aria-label="${esc(mailaiText('预览附件'))}">${attachmentEyeIcon()}</button><button type="button" data-remove-attachment="${index}" aria-label="移除 ${esc(item.filename)}" data-i18n-aria="ui.5ec00cbabf0b">×</button></span>`).join('');
  renderSharedFileCards();
  refreshComposeAiContext();
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] || '');
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function addComposeAttachments(files) {
  const session = draftSession;
  const accountId = composeAccountId;
  const selected = [...files];
  let available = 25 * 1024 * 1024 - composeAttachments.reduce((sum, item) => sum + (item.size || 0), 0) - (session.attachmentBytes || 0);
  const direct = [], shared = [];
  for (const file of selected) {
    if (file.size <= 20 * 1024 * 1024 && file.size <= available) { direct.push(file); available -= file.size; }
    else shared.push(file);
  }
  const reserved = direct.reduce((sum, file) => sum + file.size, 0);
  if (session.busy || session.canceled) return;
  if (!direct.length && !shared.length) return;
  session.attachmentBytes = (session.attachmentBytes || 0) + reserved;
  session.attachmentReads = (session.attachmentReads || 0) + 1;
  const current = () => session === draftSession && accountId === composeAccountId && !session.canceled && !session.attachmentsClosed;
  try {
    const batch = [];
    for (const file of direct) {
      const data = await readFileAsBase64(file);
      if (!current()) return;
      const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
      if (bytes.length !== file.size) throw new Error(mailaiText('附件读取不完整'));
      const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
      if (!current()) return;
      batch.push({sha256, filename:file.name, content_type:file.type || 'application/octet-stream', size:file.size, data_base64:data});
    }
    if (!current()) return;
    composeAttachments.push(...batch);
    clearComposePreflight(); renderComposeAttachments(); queueDraftSave();
  } catch (error) {
    if (current()) toast(mailaiText('附件读取失败，请重新选择文件'), 'error');
  } finally {
    session.attachmentBytes -= reserved;
    session.attachmentReads -= 1;
  }
  if (shared.length && current()) await addLargeSharedFiles(shared);
}

function checkUnresolvedSharedFiles() {
  if (!draftSession.sharedFiles?.some(item => item.state === 'failed' && !item.taskId)) return true;
  document.getElementById('compose-shared-files').scrollIntoView({block:'nearest'});
  toast(mailaiText('有大附件尚未上传成功，文件不会随草稿保存。请在附件区重试，或移除后继续。'), 'warn');
  return false;
}

async function restoreSharedFileTasks(session, accountId) {
  if (!session.id) return;
  session.attachmentReads = (session.attachmentReads || 0) + 1;
  try {
    const tasks = await api(`/api/share-storage/tasks?draft_id=${session.id}`, {accountId});
    if (session !== draftSession || session.canceled) return;
    session.sharedFiles = tasks.map(task => ({taskId:task.id, name:task.name, size:task.size, days:task.days,
      state:'failed', remoteUploading:task.state === 'uploading', error:task.state === 'done' ? mailaiText('上传已完成，点击重试恢复下载链接') : task.state === 'uploading' ? mailaiText('后台仍在上传，稍后点击刷新状态') : task.error || mailaiText('上次任务尚未完成，点击重试继续')}));
    renderSharedFileCards();
  } catch (error) {
    if (session === draftSession) toast(mailaiTemplate`无法读取大附件任务：${mailaiSystemMessage(error.message)}`, 'error');
  } finally { session.attachmentReads--; }
}

function renderSharedFileCards() {
  const host = document.getElementById('compose-shared-files');
  const items = draftSession.sharedFiles || [];
  host.classList.toggle('hidden', !items.length);
  host.innerHTML = items.map((item, index) => {
    const labels = {waiting:item.taskId ? mailaiText('已保存到本机 · 等待上传') : mailaiText('等待保存到本机'), uploading:mailaiTemplate`保存到本机 ${item.progress || 0}%`, get saving() { return mailaiText('正在保存至云端…'); }, get done() { return mailaiText('上传完成'); }, failed:item.remoteUploading ? mailaiText('云端上传中') : mailaiText('等待继续上传')};
    const detail = item.state === 'failed' ? `${mailaiSystemMessage(item.error)}${item.taskId ? mailaiText(' · 已保存本机，可关闭后继续') : ''}` : item.expiresAt ? mailaiTemplate`有效至 ${new Date(item.expiresAt).toLocaleString(currentI18nLanguage())}` : mailaiText('大附件 · 通过下载链接分享');
    return `<div class="shared-file-card" data-state="${item.state}"><div class="shared-file-info"><b>${esc(item.name)}</b><small>${formatFileSize(item.size)} · ${labels[item.state]}</small><small>${esc(detail)}</small></div>${['failed','waiting'].includes(item.state) ? `<div class="shared-file-actions"><button type="button" data-retry-share="${index}" ${draftSession.sharing ? 'disabled' : ''}>${item.remoteUploading ? mailaiText('刷新状态') : mailaiText('重试')}</button><button type="button" data-dismiss-share="${index}"><span data-i18n="ui.6135d4159e89">移除</span></button></div>` : ''}${['uploading','saving'].includes(item.state) ? `<progress max="100" value="${item.progress || 0}" aria-label="${esc(item.name)}传输进度" data-i18n-aria="ui.305ffc83933f"></progress>` : ''}</div>`;
  }).join('');
}

async function uploadSharedFileWithCard(file, days, session, accountId, onProgress = () => {}, existing = null) {
  const current = () => session === draftSession && accountId === composeAccountId && !session.canceled;
  if (!current()) return false;
  const item = existing || {file, name:file.name, size:file.size, days};
  if (!existing) (session.sharedFiles ||= []).push(item);
  item.state = 'uploading'; item.remoteUploading = false; item.error = ''; item.progress = 0;
  renderSharedFileCards();
  try {
    if (!item.taskId) {
      await saveCurrentDraft({force:true});
      if (!current()) return false;
      if (!session.id) throw new Error(mailaiText('草稿未保存，请先填写主题或正文后重试'));
      const task = await uploadCosFile(file, days, accountId, percent => {
        if (!current()) return;
        item.progress = percent; renderSharedFileCards(); onProgress(percent);
      }, `/api/share-storage/tasks?draft_id=${session.id}&days=${days}`);
      item.taskId = task.id;
      item.file = null;
    }
    if (!current()) return false;
    item.state = 'saving'; renderSharedFileCards();
    const result = await api(`/api/share-storage/tasks/${item.taskId}/upload`, {accountId, method:'POST'});
    if (!current()) return false;
    const alreadyInserted = [...composeMessageElement().querySelectorAll('[data-mailai-share-task]')].find(node => node.dataset.mailaiShareTask === item.taskId);
    if (!alreadyInserted || alreadyInserted.querySelector('a')?.href !== result.url) {
      insertSharedLink(result.name || item.name, result.url, result.expires_at, false);
      composeMessageElement().lastElementChild.dataset.mailaiShareTask = item.taskId;
      alreadyInserted?.remove();
    }
    // Retain the task result until its link is durably saved in the draft.
    await saveCurrentDraft({force:true});
    if (!current()) return false;
    await api(`/api/share-storage/tasks/${item.taskId}`, {accountId, method:'DELETE'});
    item.state = 'done'; item.expiresAt = result.expires_at; item.file = null; item.taskId = null;
    return true;
  } catch (error) {
    if (current()) { item.state = 'failed'; item.error = error.message || mailaiText('连接中断，请重试'); }
    return false;
  } finally { if (current()) renderSharedFileCards(); }
}

async function addLargeSharedFiles(files) {
  const accountId = composeAccountId, session = draftSession;
  const current = () => session === draftSession && accountId === composeAccountId && !session.canceled;
  if (!current() || session.busy) return;
  if (session.sharing) return toast(mailaiText('大附件正在上传，请完成后再添加'), 'warn');
  if (files.some(file => !file.size || file.size > 2 * 1024 * 1024 * 1024)) return toast(mailaiText('共享文件须非空且不超过 2 GB'), 'warn');
  session.attachmentReads = (session.attachmentReads || 0) + 1;
  session.sharing = true;
  try {
    let configured = false;
    try {
      const config = await api('/api/share-storage/config', {accountId});
      configured = Boolean(config.credential_available);
    } catch (_) {}
    if (!current()) return;
    if (!configured) {
      await openShareLinkDialog();
      if (!current()) return;
      document.getElementById('share-cos-file').files = createFileList(files);
      mailaiBindUI(document.getElementById('share-cos-status'), "textContent", () => (mailaiTemplate`${files.length} 个附件超过普通附件限制。连接存储后可上传并自动插入链接。`));
      return;
    }
    const cards = files.map(file => ({file, name:file.name, size:file.size, days:7, state:'waiting'}));
    (session.sharedFiles ||= []).push(...cards); renderSharedFileCards();
    let failed = 0;
    for (const [index, file] of files.entries()) {
      if (!current()) return;
      if (!await uploadSharedFileWithCard(file, 7, session, accountId, () => {}, cards[index])) failed++;
    }
    if (current()) toast(failed ? mailaiTemplate`${failed} 个文件上传失败，请在附件区重试或移除` : mailaiText('大附件已上传，下载链接已加入正文'), failed ? 'warn' : 'success');
  } catch (error) { if (current()) toast(mailaiTemplate`大附件上传失败：${mailaiSystemMessage(error.message)}`, 'error'); }
  finally { session.attachmentReads -= 1; session.sharing = false; if (current()) renderSharedFileCards(); }
}

function createFileList(files) {
  const transfer = new DataTransfer();
  files.forEach(file => transfer.items.add(file));
  return transfer.files;
}

function draftFingerprint(payload) {
  const {id, ...content} = payload;
  // Attachment data is immutable after insertion; don't serialize up to 25 MB
  // of base64 on every keystroke just to detect an editor change.
  content.attachments = (payload.attachments || []).map(item => [item.sha256 || '', item.filename, item.size, item.content_type, item.data_base64?.length]);
  return JSON.stringify(content);
}

function draftEditingFingerprint() {
  return JSON.stringify(['compose-to','compose-cc','compose-bcc','compose-subject'].map(id => document.getElementById(id).value.trim())
    .concat([composeMessageElement().innerHTML, draftFingerprint({attachments:composeAttachments})]));
}

function draftHasContent(payload) {
  const content = document.createElement('div');
  content.innerHTML = payload.body_html || '';
  content.querySelectorAll('[data-mailai-signature], [data-mailai-quote], [data-compose-section="quote"]').forEach(node => node.remove());
  return Boolean(payload.to_addr || payload.cc_addr || payload.bcc_addr || payload.subject || payload.attachments?.length ||
    content.textContent.replace(/[\s\u200b]/g, '') || content.querySelector('img,table,hr'));
}

function draftNeedsSave(session = draftSession, payload = draftPayload(), force = false) {
  if (session.canceled) return false;
  if (!session.id && !session.queued && ((!draftHasContent(payload) && !session.sharedFiles?.length) || (!force && draftEditingFingerprint() === session.initialEdit))) return false;
  const fingerprint = draftFingerprint(payload);
  return fingerprint !== session.savedFingerprint || Boolean(session.queued && fingerprint !== session.latestQueuedFingerprint);
}

function setDraftStatus(session, state) {
  if (session !== draftSession) return;
  const status = document.getElementById('draft-state');
  const labels = {get idle() { return mailaiText('草稿自动保存'); }, get pending() { return mailaiText('有修改 · 等待保存'); }, get saving() { return mailaiText('正在保存…'); }, get saved() { return mailaiText('已存至本地草稿'); }, get error() { return mailaiText('保存失败 · 点击重试'); }};
  mailaiBindUI(status, "textContent", () => labels[state]);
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
  if (!draftNeedsSave(session, currentPayload, force) && !session.queued) {
    await session.pending.catch(() => {});
    setDraftStatus(session, session.id ? 'saved' : 'idle');
    return;
  }
  const payload = JSON.parse(JSON.stringify(currentPayload));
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
      const result = await api('/api/drafts', {accountId, method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)});
      session.id = result.id;
      session.revision = result.revision || session.revision;
      session.savedFingerprint = fingerprint;
      if (session !== draftSession || session.canceled) return;
      currentDraftId = result.id;
      ++draftListRevision;
      if (activeMailAccount()?.id === accountId) {
        const row = {...payload, id:result.id, revision:session.revision, updated_at:new Date().toISOString()};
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

function queueDraftSave() {
  if (draftSession.canceled || draftSession.busy || draftSession.switching) return;
  if (!draftNeedsSave()) {
    clearDraftSaveTimers();
    setDraftStatus(draftSession, draftSession.id ? 'saved' : 'idle');
    return;
  }
  clearTimeout(draftSaveTimer);
  if (document.getElementById('draft-state').dataset.state !== 'error') setDraftStatus(draftSession, 'pending');
  const save = () => saveCurrentDraft().catch(() => {}); // Persistent retry status, no repeated toast.
  draftSaveTimer = setTimeout(save, 3000);
  if (!draftMaxSaveTimer) draftMaxSaveTimer = setTimeout(save, 15000);
}

function composeRecipientFields() {
  return Object.fromEntries(['to','cc','bcc'].map(field => [field + '_addr', normalizeRecipientText(document.getElementById('compose-' + field).value)]));
}

function composeWritingAudience(fields = composeRecipientFields()) {
  const seen = new Set();
  return ['to_addr','cc_addr','bcc_addr'].map(field => {
    const group = [...new Set(recipientEmails(fields[field]).map(address => address.toLowerCase()))].sort();
    const unique = group.filter(address => !seen.has(address));
    group.forEach(address => seen.add(address));
    return unique;
  });
}

function composeRecipientContext() {
  const rows = [
    [mailaiText('收件人'), document.getElementById('compose-to').value.trim()],
    [mailaiText('抄送'), document.getElementById('compose-cc').value.trim()],
    [mailaiText('密送'), document.getElementById('compose-bcc').value.trim()],
  ].filter(([, value]) => value);
  return rows.map(([label, value]) => `${label}：${value}`).join('\n');
}

function composeAiAvailability() {
  return {
    subject: document.getElementById('compose-subject').value.trim(),
    recipients: composeRecipientContext(),
    original: composeContext.original_text.trim(),
    body: composeMessageText(),
    attachments: composeAttachments.map(item => item.filename).filter(Boolean),
  };
}

function refreshComposeAiContext() {
  const panel = document.getElementById('compose-ai-panel');
  if (!panel) return;
  const values = composeAiAvailability();
  const memoryStatus = document.getElementById('compose-ai-writing-memory');
  if (memoryStatus) {
    const staleAudience = composeAiSuggestion?.audience && JSON.stringify(composeAiSuggestion.audience) !== JSON.stringify(composeWritingAudience());
    const rules = Object.entries(composeAiSuggestion?.writingRules || {});
    mailaiBindUI(memoryStatus, 'textContent', () => {
      if (staleAudience) return mailaiT('writingMemory.audienceChanged') || MAILAI_UI_COPY['writingMemory.audienceChanged'][0];
      if (!rules.length) return '';
      const label = key => mailaiT(key) || MAILAI_UI_COPY[key][0];
      const hints = rules.slice(0, 3).map(([field, item]) => field === 'salutation' ? item.value : label('writingMemory.value.' + item.value));
      return label('writingMemory.applied').replace('{style}', hints.join(' · '));
    });
  }
  const bodyLabel = ['reply','reply_all'].includes(composeContext.mode) ? mailaiText('已有回复') : (composeContext.mode === 'forward' ? mailaiText('转发说明') : mailaiText('已有正文'));
  const labels = {get subject() { return mailaiText('主题'); }, get recipients() { return mailaiText('收件人'); }, get original() { return mailaiText('原邮件'); }, body:bodyLabel, get attachments() { return mailaiText('附件名称'); }};
  const selected = [];
  panel.querySelectorAll('.compose-ai-context-options input').forEach(input => {
    const available = Array.isArray(values[input.value]) ? values[input.value].length > 0 : Boolean(values[input.value]);
    input.disabled = !available;
    input.closest('label').classList.toggle('unavailable', !available);
    if (available && input.checked) selected.push(labels[input.value]);
  });
  const explicit = document.getElementById('compose-ai-instruction').value.trim();
  mailaiBindUI(document.getElementById('compose-ai-basis'), "textContent", () => (selected.length ? mailaiTemplate`将参考：${selected.join('、')}` : (explicit ? mailaiText('仅依据你的写作要求') : mailaiText('请填写写作要求或邮件内容'))));
  const scene = ['reply','reply_all'].includes(composeContext.mode) ? '回复' : (composeContext.mode === 'forward' ? '转发说明' : '正文');
  mailaiBindUI(document.getElementById('compose-ai-scene-title'), "textContent", () => (scene === '回复' ? mailaiText('一起写好这封回复') : (scene === '转发说明' ? mailaiText('一起补充清楚转发说明') : mailaiText('告诉我这封邮件想达到什么目的'))));
  mailaiBindUI(document.getElementById('btn-ai-generate'), "textContent", () => (scene === '回复' ? mailaiText('生成回复草稿') : (scene === '转发说明' ? mailaiText('生成转发说明') : mailaiText('生成邮件草稿'))));
  mailaiBindUI(composeMessageElement(), "@data-placeholder", () => (scene === '回复' ? mailaiText('在这里输入回复内容…') : (scene === '转发说明' ? mailaiText('在这里输入转发说明…') : mailaiText('输入邮件正文…'))));
  window.syncComposeAiApplyControls?.(values);
}

function resetComposeAiPanel() {
  ++composeAiRevision;
  document.getElementById('compose-ai-error').classList.add('hidden');
  document.getElementById('compose-ai-undo').classList.add('hidden');
  draftSession.aiUndo = null; draftSession.aiRetry = null;
  draftSession.writingLengthTouched = false;
  composeAiController?.abort(); composeAiController = null;
  document.querySelectorAll('#btn-ai-generate, #btn-ai-regenerate, [data-ai-compose]').forEach(button => setLoading(button, false));
  composeAiSuggestion = '';
  document.getElementById('compose-ai-instruction').value = '';
  document.getElementById('compose-ai-tone').value = '正式';
  document.getElementById('compose-ai-length').value = '适中';
  document.querySelectorAll('.compose-ai-context-options input').forEach(input => { input.checked = true; });
  document.getElementById('compose-ai-output').textContent = '';
  document.getElementById('btn-ai-replace-subject').classList.add('hidden');
  document.querySelectorAll('#btn-ai-replace-subject,#btn-ai-append,#btn-ai-replace').forEach(button => { button.disabled = true; });
  mailaiBindUI(document.getElementById('compose-ai-status'), "textContent", () => (mailaiText('草稿先进入预览，确认后再分别填写主题、正文和落款。')));
  document.getElementById('compose-ai-panel').classList.remove('is-thinking', 'has-result');
  document.getElementById('compose-ai-preview').classList.add('hidden');
  document.querySelector('.compose-ai-panel > .compose-ai-preview-actions').classList.add('hidden');
  document.getElementById('btn-ai-regenerate').disabled = false;
  toggleComposeAiPanel(false);
  refreshComposeAiContext();
}

function toggleComposeAiPanel(force) {
  const panel = document.getElementById('compose-ai-panel');
  const trigger = document.getElementById('btn-compose-ai');
  if (!panel || !trigger) return;
  const open = typeof force === 'boolean' ? force : panel.classList.contains('hidden');
  panel.classList.toggle('hidden', !open);
  document.body.classList.toggle('compose-ai-active', open);
  trigger.classList.toggle('active', open);
  trigger.setAttribute('aria-expanded', String(open));
  if (!open && panel.contains(document.activeElement)) trigger.focus({preventScroll:true});
  if (open) {
    refreshComposeAiContext();
    const scrollHost = panel.querySelector('.compose-ai-scroll');
    if (scrollHost) scrollHost.scrollTop = 0;
    setTimeout(() => {
      if (scrollHost) scrollHost.scrollTop = 0;
      document.getElementById('compose-ai-instruction').focus({preventScroll:true});
    }, 0);
  }
}

function normalizeComposeAiSuggestion(result, separateSections, hasSignature) {
  let body = String(result.content || '').trim();
  if (!separateSections) {
    if (hasSignature) {
      const lines = body.split(/\r?\n/);
      for (let index = Math.max(0, lines.length - 7); index < lines.length; index++) {
        if (/^\s*(?:此致|此致敬礼|敬礼[！!]?|顺颂(?:商祺)?|Best regards,?|Regards,?)\s*$/i.test(lines[index])) {
          body = lines.slice(0, index).join('\n').trim();
          break;
        }
      }
    }
    return {subject:'', body, signoff:''};
  }
  let subject = String(result.subject || '').trim();
  let signoff = String(result.signoff || '').trim();
  if (body.startsWith('{')) {
    try {
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        subject ||= String(parsed.subject || '').trim();
        signoff ||= String(parsed.signoff || '').trim();
        body = String(parsed.body || parsed.content || '').trim();
      }
    } catch (_) {}
  }
  const lines = body.split(/\r?\n/);
  const first = lines.findIndex(line => line.trim());
  if (first >= 0) {
    const match = lines[first].trim().match(/^(?:\*\*)?\s*(?:邮件主题|主题|Subject)\s*[:：]\s*(.*?)\s*(?:\*\*)?$/i);
    if (match) {
      subject ||= match[1].replace(/\*\*$/, '').trim();
      lines.splice(first, 1);
    }
  }
  for (let index = Math.max(0, lines.length - 8); index < lines.length; index++) {
    if (/^\s*(?:此致|此致敬礼|敬礼[！!]?|顺颂(?:商祺)?|Best regards,?|Regards,?)\s*$/i.test(lines[index])) {
      signoff ||= lines.slice(index).join('\n').trim();
      lines.splice(index);
      break;
    }
  }
  if (hasSignature || /[Xx]{2,}|[（(][^）)]*(?:姓名|部门|单位|日期)[^）)]*[）)]|发件人姓名|YYYY|XXXX/.test(signoff)) signoff = '';
  return {subject:subject.slice(0, 300), body:lines.join('\n').trim(), signoff};
}

async function streamComposeAssist(payload, onDelta, current) {
  const controller = new AbortController();
  composeAiController = controller;
  const finishCompanionWork = globalThis.mailaiCompanionWork?.begin(controller.signal);
  try {
    const response = await fetch('/api/mail/compose/assist-stream', {method:'POST', signal:controller.signal,
      headers:{'Content-Type':'application/json', 'X-MailAI-Account':composeAccountId || ''}, body:JSON.stringify(payload)});
    if (!response.ok || !response.body) {
      const detail = await response.json().catch(() => ({}));
      const error = new Error(typeof detail.detail === 'string' ? detail.detail : mailaiTemplate`生成请求失败（${response.status}）`);
      error.unsupported = response.status === 404 || response.status === 405;
      throw error;
    }
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let pending = '', raw = '', completed = null, deltaFrame = 0;
    const flushDelta = () => { deltaFrame = 0; if (current() && raw) onDelta(raw); };
    const consume = line => {
      if (!line.trim()) return;
      const event = JSON.parse(line);
      if (event.type === 'delta') {
        raw += event.content || '';
        if (raw.length > 120000) throw new Error(mailaiText('生成内容过长，请缩小写作范围'));
        if (typeof requestAnimationFrame === 'function') { if (!deltaFrame) deltaFrame = requestAnimationFrame(flushDelta); } else onDelta(raw);
      } else if (event.type === 'done') { if (deltaFrame) { cancelAnimationFrame(deltaFrame); flushDelta(); } completed = event; }
      else if (event.type === 'error') throw new Error(event.message || mailaiText('生成中断，请重试'));
    };
    while (true) {
      const {value, done} = await reader.read();
      if (!current()) { await reader.cancel(); return null; }
      pending += decoder.decode(value || new Uint8Array(), {stream:!done});
      if (pending.length > 2 * 1024 * 1024) throw new Error(mailaiText('生成响应异常，请重试'));
      const lines = pending.split('\n'); pending = lines.pop() || '';
      lines.forEach(consume);
      if (done) break;
    }
    if (pending.trim()) consume(pending);
    if (!completed || !String(completed.content || '').trim()) throw new Error(mailaiText('生成未完成，请重试'));
    return completed;
  } finally {
    controller.abort();
    finishCompanionWork?.();
    if (composeAiController === controller) composeAiController = null;
  }
}

async function aiCompose(operation, button) {
  composeAiController?.abort();
  const session = draftSession;
  const revision = ++composeAiRevision;
  const current = () => session === draftSession && revision === composeAiRevision && !session.canceled && document.body.classList.contains('compose-open');
  const body = composeMessageElement();
  const quickRewrite = ['polish','shorten','translate_en','translate_zh'].includes(operation);
  if (quickRewrite && !body.innerText.trim()) {
    const editor = document.getElementById('compose-body');
    editor.classList.remove('needs-body');
    void editor.offsetWidth;
    editor.classList.add('needs-body');
    editor.scrollIntoView({block:'nearest', behavior:'smooth'});
    body.focus();
    setTimeout(() => editor.classList.remove('needs-body'), 2400);
    return toast(mailaiText('请先在左侧填写邮件正文，再使用此功能'), 'warn');
  }
  const values = composeAiAvailability();
  const selected = new Set([...document.querySelectorAll('.compose-ai-context-options input:checked')].map(input => input.value)
    .filter(key => Array.isArray(values[key]) ? values[key].length : values[key]));
  const instructionInput = document.getElementById('compose-ai-instruction');
  const hasReference = instructionInput.value.trim() || (quickRewrite && values.body) ||
    ['subject','recipients','original','body'].some(key => selected.has(key) && values[key]) ||
    (selected.has('attachments') && values.attachments.length);
  if (!hasReference) {
    mailaiBindUI(document.getElementById('compose-ai-status'), "textContent", () => (mailaiText('请先填写写作要求、主题或正文。')));
    document.getElementById('compose-ai-output').textContent = '';
    document.getElementById('compose-ai-preview-basis').textContent = '';
    document.getElementById('compose-ai-preview').classList.add('hidden');
    document.querySelector('.compose-ai-panel > .compose-ai-preview-actions').classList.add('hidden');
    instructionInput.focus({preventScroll:true});
    return toast(mailaiText('请先填写写作要求、主题或正文'), 'warn');
  }
  const previousSuggestion = composeAiSuggestion;
  const previousPreview = document.getElementById('compose-ai-output').innerHTML;
  const previousBasis = document.getElementById('compose-ai-preview-basis').textContent;
  document.getElementById('compose-ai-error').classList.add('hidden');
  session.aiRetry = () => aiCompose(operation, button);
  composeAiSuggestion = '';
  document.querySelectorAll('#btn-ai-replace-subject,#btn-ai-append,#btn-ai-replace').forEach(control => { control.disabled = true; });
  document.getElementById('btn-ai-replace-subject').classList.add('hidden');
  mailaiBindUI(document.getElementById('compose-ai-output'), "textContent", () => (mailaiText('正在连接模型…')));
  mailaiBindUI(document.getElementById('compose-ai-preview-basis'), "textContent", () => (mailaiText('生成中')));
  document.getElementById('compose-ai-preview').classList.remove('hidden');
  document.querySelector('.compose-ai-panel > .compose-ai-preview-actions').classList.remove('hidden');
  document.getElementById('btn-ai-regenerate').disabled = true;
  setLoading(button, true, mailaiText('生成中…'));
  const panel = document.getElementById('compose-ai-panel');
  panel.classList.add('is-thinking'); panel.classList.remove('has-result');
  mailaiBindUI(document.getElementById('compose-ai-status'), "textContent", () => (mailaiText('我正在结合你勾选的邮件上下文组织内容…')));
  try {
    const recipientFields = composeRecipientFields();
    const audience = composeWritingAudience(recipientFields);
    const request = {
      operation,
      user_instruction: document.getElementById('compose-ai-instruction').value.trim(),
      subject: selected.has('subject') ? values.subject : '',
      recipients: selected.has('recipients') ? values.recipients : '',
      recipient_fields: selected.has('recipients') ? recipientFields : null,
      automatic_tone: !session.personaTouchedTone,
      automatic_length: !session.writingLengthTouched,
      original_text: selected.has('original') ? values.original : '',
      source_email_id: selected.has('original') && operation === 'reply' ? composeContext.reply_to_email_id : null,
      use_work_preferences: Boolean(document.getElementById('work-use-preferences')?.checked),
      body_text: quickRewrite || selected.has('body') ? values.body : '',
      attachment_names: selected.has('attachments') ? values.attachments : [],
      tone: document.getElementById('compose-ai-tone').value,
      length: document.getElementById('compose-ai-length').value,
      has_signature: Boolean(currentSignatureId || document.getElementById('compose-signature-content').innerText.trim()),
    };
    const assist = async payload => {
      const finishWork = globalThis.mailaiCompanionWork?.begin();
      try { return await api('/api/mail/compose/assist', {accountId:composeAccountId,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}); }
      finally { finishWork?.(); }
    };
    const renderPreview = suggestion => {
      const previewParts = [];
      if (suggestion.subject) previewParts.push(`<section class="ai-result-section ai-result-subject"><header><b><span data-i18n="ui.95f3addc578e">建议主题</span></b><button type="button" data-ai-fill="subject"><span data-i18n="ui.0e6065f49212">填入主题</span></button></header><p>${esc(suggestion.subject)}</p></section>`);
      previewParts.push("<section class=\"ai-result-section ai-result-body\"><header><b><span data-i18n=\"ui.d661c3d96d53\">正文</span></b></header>");
      previewParts.push(...suggestion.body.split(/\n{2,}/).filter(Boolean).map(block => `<p>${esc(block).replace(/\n/g, '<br>')}</p>`));
      previewParts.push('</section>');
      if (suggestion.signoff && !currentSignatureId && !document.getElementById('compose-signature-content').innerText.trim())
        previewParts.push(`<section class="ai-result-section ai-result-signoff"><header><b><span data-i18n="ui.61053c05e5cd">落款</span></b><small><span data-i18n="ui.6436d367ed2a">填入正文时一并补充</span></small></header><p>${esc(suggestion.signoff).replace(/\n/g, '<br>')}</p></section>`);
      else if (currentSignatureId || document.getElementById('compose-signature-content').innerText.trim()) previewParts.push("<p class=\"ai-signature-note\"><span data-i18n=\"ui.4247611eaa50\">已保留当前签名，不重复生成落款</span></p>");
      document.getElementById('compose-ai-output').innerHTML = previewParts.join('');
      syncComposeAiApplyControls();
    };
    let result;
    try {
      result = await streamComposeAssist(request, raw => {
        if (!current()) return;
        const partial = normalizeComposeAiSuggestion({content:raw}, !quickRewrite, request.has_signature);
        renderPreview(partial);
        mailaiBindUI(document.getElementById('compose-ai-preview-basis'), "textContent", () => (mailaiText('正在生成')));
        document.getElementById('compose-ai-preview').classList.remove('hidden');
        mailaiBindUI(document.getElementById('compose-ai-status'), "textContent", () => (mailaiText('正在生成草稿，完成后即可使用。')));
      }, current);
    } catch (error) {
      if (!error.unsupported || !current()) throw error;
      try { result = await assist(request); }
      catch (legacyError) {
        if (operation !== 'translate_zh' || !/不支持的 AI 写信操作/.test(legacyError.message) || !current()) throw legacyError;
        result = await assist({operation:'polish',
          user_instruction:'只把下方已有正文忠实翻译为简体中文。不要润色、总结、扩写或增删事实；保留段落、列表、数字、链接和专有名词。只输出译文正文。' +
            (request.has_signature ? '邮件已经选择独立签名，不要生成落款或签名。' : ''),
          subject:'', recipients:'', original_text:'', body_text:values.body,
          attachment_names:[], tone:request.tone, length:request.length, has_signature:request.has_signature});
      }
    }
    if (!result) return;
    if (!current()) return;
    composeAiSuggestion = normalizeComposeAiSuggestion(result, !quickRewrite,
      Boolean(currentSignatureId || document.getElementById('compose-signature-content').innerText.trim()));
    composeAiSuggestion.audience = audience;
    composeAiSuggestion.writingEpoch = result.writing_memory?.epoch || '';
    composeAiSuggestion.writingRules = result.writing_memory?.rules || {};
    renderPreview(composeAiSuggestion);
    window.mailaiShowComposeChecks?.(result.checks || []);
    document.getElementById('btn-ai-replace-subject').classList.toggle('hidden', !composeAiSuggestion.subject);
    document.querySelectorAll('#btn-ai-replace-subject,#btn-ai-append,#btn-ai-replace').forEach(control => { control.disabled = false; });
    mailaiBindUI(document.getElementById('compose-ai-preview-basis'), "textContent", () => (mailaiTemplate`依据：${(result.basis || []).join('、')}`));
    document.getElementById('compose-ai-preview').classList.remove('hidden');
    panel.classList.remove('is-thinking');
    panel.classList.add('has-result');
    refreshComposeAiContext();
    const scroll = panel.querySelector('.compose-ai-scroll');
    const preview = document.getElementById('compose-ai-preview');
    scroll.scrollTo({top:scroll.scrollTop + preview.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 16, behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
  } catch (err) {
    if (!current()) return;
    if (err instanceof TypeError) window.mailaiConnectionFailed?.();
    else if (/连接|服务暂|network|fetch|timeout|超时/i.test(err.message || '')) window.mailaiServiceFailed?.('model',composeAccountId);
    composeAiSuggestion = previousSuggestion;
    document.getElementById('compose-ai-output').innerHTML = previousSuggestion ? previousPreview : '';
    document.getElementById('compose-ai-preview-basis').textContent = previousSuggestion ? previousBasis : '';
    document.getElementById('compose-ai-preview').classList.toggle('hidden', !previousSuggestion);
    document.querySelector('.compose-ai-panel > .compose-ai-preview-actions').classList.toggle('hidden', !previousSuggestion);
    document.getElementById('btn-ai-replace-subject').classList.toggle('hidden', !previousSuggestion?.subject);
    document.querySelectorAll('#btn-ai-replace-subject,#btn-ai-append,#btn-ai-replace').forEach(control => { control.disabled = !previousSuggestion; });
    panel.classList.remove('is-thinking');
    panel.classList.toggle('has-result', Boolean(previousSuggestion));
    syncComposeAiApplyControls();
    mailaiBindUI(document.getElementById('compose-ai-status'), "textContent", () => (previousSuggestion ? mailaiText('本次生成失败，已保留上一份可用草稿。') : mailaiText('生成未完成，你的邮件内容没有改变。')));
    mailaiBindUI(document.getElementById('compose-ai-error-text'), "textContent", () => (mailaiSystemMessage(err.message) || mailaiText('连接暂时不可用，请稍后重试')));
    document.getElementById('compose-ai-error').classList.remove('hidden');
  }
  finally { if (current()) { panel.classList.remove('is-thinking'); setLoading(button, false); document.getElementById('btn-ai-regenerate').disabled = false; syncComposeAiApplyControls(); } }
}

function highlightComposeAiTarget(element) {
  if (!element?.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  element.getAnimations().filter(animation => animation.id === 'ai-applied').forEach(animation => animation.cancel());
  const animation = element.animate([
    {backgroundColor:'rgba(67, 151, 116, .16)'},
    {backgroundColor:getComputedStyle(element).backgroundColor}
  ], {duration:450, easing:'ease-out'});
  animation.id = 'ai-applied';
}

// Compose AI undo snapshot helpers live in experience-polish.js.

// The typing effect is brief, local to this draft, and settles before user actions.
let composeAiTyping = null;
function finishComposeAiTyping() { composeAiTyping?.finish(); }

function typeComposeAiText(target, text, append, complete, finalHtml) {
  finishComposeAiTyping();
  const session = draftSession;
  const isSubject = target.tagName === 'INPUT';
  const characters = typeof Intl.Segmenter === 'function'
    ? Array.from(new Intl.Segmenter(undefined, {granularity:'grapheme'}).segment(text), item => item.segment)
    : Array.from(text);
  if (isSubject) target.value = '';
  else if (append && target.innerText.trim()) target.insertAdjacentHTML('beforeend', '<br><br>');
  else target.replaceChildren();
  let written = 0, frame = 0, textNode = null;
  const value = () => isSubject ? target.value : target.innerHTML;
  let lastWritten = value();
  const controller = new AbortController();
  const valid = () => draftSession === session && !session.canceled && target.isConnected && document.body.classList.contains('compose-open');
  const moveCaretToEnd = () => {
    if (document.activeElement !== target) return;
    if (isSubject) target.setSelectionRange(target.value.length, target.value.length);
    else {
      const range = document.createRange(); range.selectNodeContents(target); range.collapse(false);
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    }
  };
  const write = count => {
    const chunk = characters.slice(written, count).join('');
    written = count;
    if (isSubject) target.value += chunk;
    else chunk.split('\n').forEach((part, index) => {
      if (index) { target.append(document.createElement('br')); textNode = null; }
      if (!textNode) { textNode = document.createTextNode(''); target.append(textNode); }
      textNode.appendData(part);
    });
    lastWritten = value();
    moveCaretToEnd();
  };
  const cleanup = () => {
    cancelAnimationFrame(frame); controller.abort(); target.removeAttribute('aria-busy');
    if (composeAiTyping === task) composeAiTyping = null;
  };
  const task = {finish() {
    cleanup();
    if (!valid() || value() !== lastWritten) return;
    if (finalHtml === undefined) write(characters.length);
    else { target.innerHTML = finalHtml; moveCaretToEnd(); }
    complete();
  }};
  composeAiTyping = task;
  // Capture before editing, formatting, switching accounts, closing or sending.
  ['pointerdown', 'keydown', 'beforeinput', 'compositionstart', 'click'].forEach(event =>
    document.addEventListener(event, finishComposeAiTyping, {capture:true, signal:controller.signal}));
  document.addEventListener('visibilitychange', finishComposeAiTyping, {signal:controller.signal});
  // Programmatic edits must also stop the animation without overwriting new text.
  target.addEventListener('input', () => { cleanup(); complete(); }, {capture:true, signal:controller.signal});
  target.focus({preventScroll:true});
  target.scrollIntoView({block:'nearest', behavior:'instant'});
  target.setAttribute('aria-busy', 'true');
  if (!characters.length || matchMedia('(prefers-reduced-motion: reduce)').matches) { task.finish(); return; }
  const started = performance.now();
  const duration = Math.min(1400, Math.max(420, characters.length * 9));
  const tick = now => {
    if (!valid() || value() !== lastWritten) { cleanup(); return; }
    const count = Math.min(characters.length, Math.floor(characters.length * (now - started) / duration));
    if (count === characters.length) { task.finish(); return; }
    if (count > written) write(count);
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
}

function rememberWritingSample(field, suggestion, value, prefix = '') {
  const sample = {...draftSession.writingSample};
  const limit = field === 'body' ? 3000 : 300;
  if (suggestion.writingEpoch && value && value.length <= limit && prefix.length <= limit &&
      JSON.stringify(suggestion.audience) === JSON.stringify(composeWritingAudience())) {
    sample[field] = {value, prefix, epoch:suggestion.writingEpoch, audience:suggestion.audience};
  } else {
    delete sample[field];
  }
  draftSession.writingSample = Object.keys(sample).length ? sample : null;
}

function applyComposeAiSuggestion(mode) {
  finishComposeAiTyping();
  if (!composeAiSuggestion || draftSession.canceled || draftSession.busy) return;
  const suggestion = typeof composeAiSuggestion === 'string' ? {body:composeAiSuggestion} : composeAiSuggestion;
  const before = composeAiEditSnapshot();
  if (mode === 'subject') {
    if (!suggestion.subject) return;
    typeComposeAiText(document.getElementById('compose-subject'), suggestion.subject, false, () => {
      rememberComposeAiEdit(before, ['subject'], mailaiText('主题'));
      if (before.subject !== document.getElementById('compose-subject').value) {
        rememberWritingSample('subject', suggestion, document.getElementById('compose-subject').value.trim());
      }
      clearComposePreflight(); queueDraftSave(); refreshComposeAiContext();
      toast(mailaiText('AI 主题已填入主题栏'), 'success');
    });
    return;
  }
  const body = composeMessageElement();
  const prefix = mode === 'append' ? composeMessageText() : '';
  const subjectInput = document.getElementById('compose-subject');
  const autoFillSubject = mode === 'replace' && Boolean(suggestion.subject) && !subjectInput.value.trim();
  if (autoFillSubject) {
    subjectInput.value = suggestion.subject;
    highlightComposeAiTarget(subjectInput);
  }
  typeComposeAiText(body, suggestion.body || '', mode === 'append', () => {
    if (suggestion.signoff && !currentSignatureId && !document.getElementById('compose-signature-content').innerText.trim())
      renderComposeSignature('', esc(suggestion.signoff).replace(/\n/g, '<br>'));
    rememberComposeAiEdit(before, autoFillSubject ? ['subject', 'body', 'signature', 'signatureId'] : ['body', 'signature', 'signatureId'], mode === 'append' ? mailaiText('追加内容') : mailaiText('正文'));
    if (autoFillSubject && before.subject !== subjectInput.value) {
      rememberWritingSample('subject', suggestion, subjectInput.value.trim());
    }
    if (before.body !== body.innerHTML) {
      const filled = composeMessageText();
      const applied = prefix ? (filled.startsWith(prefix + '\n') ? filled.slice(prefix.length).trim() : '') : filled;
      rememberWritingSample('body', suggestion, applied, prefix);
    }
    clearComposePreflight(); queueDraftSave(); refreshComposeAiContext();
    const target = ['reply','reply_all'].includes(composeContext.mode) ? mailaiText('回复') : (composeContext.mode === 'forward' ? mailaiText('转发说明') : mailaiText('正文'));
    toast(mode === 'append' ? mailaiTemplate`AI 草稿已追加到${target}` : mailaiTemplate`AI 草稿已填入${target}，请核对后发送`, 'success');
  });
}

async function runMailPreflight(payload) {
  const session = draftSession;
  const accountId = composeAccountId;
  const fingerprint = composePreflightFingerprint(payload);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let result;
  try {
  result = await api('/api/mail/preflight', {accountId, signal:controller.signal, method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
    to_addr:payload.to_addr,cc_addr:payload.cc_addr,bcc_addr:payload.bcc_addr,subject:payload.subject,
    body_text:composeMessageText(),attachment_count:composeAttachments.length,
    attachment_digests:composeAttachments.map(item=>item.sha256||''),
          attachment_names:composeAttachments.map(item => item.filename || item.name || ''),mode:composeContext.mode,
    reply_to_email_id:composeContext.reply_to_email_id,original_text:composeContext.original_text || ''
  })});
  } catch (error) {
    if (controller.signal.aborted) throw new Error(mailaiText('安全检查超时，邮件尚未发送，请稍后重试'));
    throw error;
  } finally { clearTimeout(timer); }
  if (session !== draftSession || session.canceled || accountId !== composeAccountId ||
      !document.body.classList.contains('compose-open') || composePreflightFingerprint() !== fingerprint) {
    throw new Error(mailaiText('检查期间邮件或发件账号发生了变化，请重新检查后发送'));
  }
  if (result.recipients) {
    ['to_addr','cc_addr','bcc_addr'].forEach(key => {
      payload[key] = result.recipients[key] || '';
      document.getElementById(`compose-${key.replace('_addr','').replace('_','-')}`).value = payload[key];
    });
  }
  globalThis.mailaiReview?.preflight(result);
  const blockingIssues = (result.issues || []).filter(item => item.level === 'danger');
  const displayIssues = blockingIssues.length ? (result.issues || []) : [];
  const host = document.getElementById('compose-preflight');
  host.classList.toggle('hidden', !blockingIssues.length);
  host.innerHTML = blockingIssues.length ? `<button type="button" class="preflight-backdrop" data-preflight-edit aria-label="返回修改邮件" data-i18n-aria="ui.1ef1f8681805"></button><section class="preflight-dialog" role="dialog" aria-modal="true" aria-labelledby="preflight-dialog-title">
  <header class="preflight-summary"><span class="preflight-heading"><small><span data-i18n="ui.50350a2e5829">发送前提醒</span></small><strong id="preflight-dialog-title"><span data-i18n="ui.7da5b6514066">请核对这 ${blockingIssues.length} 项</span></strong><em><span data-i18n="ui.0a2b5b9ee428">发现可能影响发送安全或完整性的问题</span></em></span><button type="button" data-preflight-edit aria-label="关闭发送提醒" data-i18n-aria="ui.7f7099756572" data-dialog-close><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9"/></svg></button></header>
  <div class="preflight-list">` + displayIssues.map(item => `<div class="preflight-item ${item.level}">
    <span class="preflight-icon" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="M10 3.2l7 12.3H3z"/><path d="M10 7.2v4.2M10 14.1h.01"/></svg></span>
    <span><b>${esc(mailaiSystemMessage(item.message))}</b>${item.reason ? `<small>${esc(item.reason)}</small>` : ''}</span><em>${esc(item.source || mailaiText('发送检查'))}</em>
  </div>`).join('') + `</div><footer class="preflight-decision">
    <span class="preflight-decision-note"><span data-i18n="ui.2e60ad595940">核对后可以返回修改，或选择仍要发送</span></span>
    <div><button type="button" data-preflight-edit><span data-i18n="ui.3160fc9159f0">返回修改</span></button><button type="button" class="preflight-confirm-send" data-preflight-send><span data-i18n="ui.c639208ade99">仍要发送</span></button></div>
  </footer></section>` : '';
  if (blockingIssues.length) toggleComposeAiPanel(false);
  composePreflightPending = blockingIssues.length ? {payload: {...payload}, fingerprint: composePreflightFingerprint(payload)} : null;
  return {...result, blockingIssues};
}

function composePreflightFingerprint(payload = draftPayload()) {
  return JSON.stringify({
    account_id:composeAccountId,
    send_at:payload.send_at || '',
    followup_days:payload.followup_days || 0, followup_at:payload.followup_at || '',
    to_addr:payload.to_addr, cc_addr:payload.cc_addr, bcc_addr:payload.bcc_addr,
    subject:payload.subject, body_html:payload.body_html, mode:payload.mode,
    reply_to_email_id:payload.reply_to_email_id,
    attachments:(payload.attachments || []).map(item => [item.filename || item.name || '', item.size || 0, item.data_base64 || '']),
  });
}

function clearComposePreflight(keepForTransition = false) {
  composePreflightPending = null;
  globalThis.mailaiReview?.clear();
  if (typeof window.clearComposeGuardBanner === 'function') window.clearComposeGuardBanner();
  const host = document.getElementById('compose-preflight');
  if (!host) return;
  host.classList.add('hidden');
  if (!keepForTransition) { host.replaceChildren(); return; }
  const first = host.firstChild;
  Promise.allSettled(host.getAnimations().map(animation => animation.finished)).then(() => {
    if (host.classList.contains('hidden') && host.firstChild === first) host.replaceChildren();
  });
}

// ===== 手动同步与首次接入的列表刷新 =====
const firstInboxSync = new Set();

function monitorMailboxLogin(result) {
  if (result.initialization_needed && result.account_id &&
      !localStorage.getItem('inbox-ready:' + result.account_id)) {
    firstInboxSync.add(result.account_id);
  }
  if (!result.account_id || result.account_id === activeMailAccount()?.id) startFetchMonitor();
}

function startFetchMonitor() {
  const accountId = activeMailAccount()?.id;
  if (_fetchPollTimer && _fetchPollAccount === accountId) return;
  if (_fetchPollTimer) stopFetchMonitor();
  _fetchPollAccount = accountId;
  let inFlight = false;
  const timer = _fetchPollTimer = setInterval(async () => {
    if (inFlight) return;
    if (accountId !== activeMailAccount()?.id) { stopFetchMonitor(); return; }
    inFlight = true;
    const controller = _fetchPollController = new AbortController();
    try {
      const checkInbox = firstInboxSync.has(accountId);
      const st = await api('/api/fetch_status' + (checkInbox ? '?check_inbox=true' : ''), {accountId, signal:controller.signal});
      if (_fetchPollTimer !== timer || accountId !== activeMailAccount()?.id) return;
      mergeAccountSyncState(accountId, st);
      const previousSync = window.mailaiTaskActivity?.syncState(accountId);
      window.mailaiTaskActivity?.setSync(accountId, st);
      const taskCenter = document.getElementById('task-center');
      if (taskCenter && !taskCenter.classList.contains('hidden') && taskCenterScope() === accountId &&
          (previousSync?.running !== st.running || previousSync?.operation !== st.operation || previousSync?.canceled !== st.canceled)) {
        void refreshTaskCenter({lightweight:true});
      }
      if (checkInbox && st.running && st.inbox_ready && ['fetch_all','sync_folders'].includes(st.operation)) {
        firstInboxSync.delete(accountId);
        localStorage.setItem('inbox-ready:' + accountId, '1');
        void refreshMailboxIfChanged(true);
        showInboxReadyNotice();
      }
      if (!st.running && !st.queued) {
        const manualPollFailed = st.operation === 'poll' && st.error &&
          document.getElementById('btn-poll')?.classList.contains('loading');
        stopFetchMonitor();
        renderSidebarAccounts();
        if (manualPollFailed) toast(mailaiText('同步失败：') + syncFailureReason(st.error, st.issue_kind), 'error');
        if (!st.resumable) firstInboxSync.delete(accountId);
        document.getElementById('inbox-ready-notice')?.classList.add('hidden');
        // Refresh both sources before repainting the local/server count pair.
        await Promise.all([loadData(), loadMailboxFolders()]);
        if (accountId !== activeMailAccount()?.id) return;
        applyFilters({silent:true});
      }
    } catch (e) {
      // 忽略轮询中的网络抖动
    } finally {
      inFlight = false;
      if (_fetchPollController === controller) _fetchPollController = null;
    }
  }, 1200);
}

function stopFetchMonitor() {
  _fetchPollController?.abort();
  _fetchPollController = null;
  if (_fetchPollTimer) {
    clearInterval(_fetchPollTimer);
    _fetchPollTimer = null;
  }
  ['btn-poll', 'btn-fetch-more', 'btn-fetch-all'].forEach(id => {
    const btn = document.getElementById(id);
    if (btn) setLoading(btn, false);
  });
}

function showInboxReadyNotice() {
  const notice = document.getElementById('inbox-ready-notice');
  notice.classList.remove('hidden');
  clearTimeout(notice.dismissTimer);
  notice.dismissTimer = setTimeout(() => {
    if (!notice.contains(document.activeElement)) notice.classList.add('hidden');
  }, 12000);
}

for (const button of document.querySelectorAll('[data-inbox-sync-task]')) {
  button.onclick = async () => {
    await openTaskCenter();
    if (button.closest('#inbox-ready-notice')) document.getElementById('inbox-ready-notice').classList.add('hidden');
  };
}

function renderFolderSyncHint() {
  const hint = document.getElementById('folder-sync-hint');
  if (!hint) return;
  const sync = window.mailaiTaskActivity?.syncState(activeMailAccount()?.id);
  const role = specialMailbox === 'drafts' ? 'draft' : specialMailbox || currentFilter.status;
  const visibleRole = !unifiedMailbox && ['trash','sent','draft'].includes(role) ? role : '';
  const folderName = currentServerFolder || (visibleRole && serverFolderForRole(visibleRole === 'draft' ? 'drafts' : visibleRole)?.name);
  const folder = sync?.folder_progress?.find(row => folderName ? row.name === folderName : visibleRole && row.role === visibleRole);
  const singleFolder = folderName && sync?.folder === folderName;
  const pending = singleFolder || (folder && ['running','pending'].includes(folder.status));
  const paused = sync?.canceled && (pending || folder?.status === 'canceled' ||
    singleFolder);
  hint.classList.toggle('hidden', !(sync?.running && pending) && !paused);
  mailaiBindUI(hint.querySelector('span'), 'textContent', () => paused
    ? mailaiText('此文件夹的同步已暂停，可查看已下载的邮件。')
    : mailaiText('此文件夹正在后台同步，可查看已下载的邮件。'));
}

// ===== Markdown 渲染 =====
function mdToHtml(text) {
  if (!text) return '';
  let html = esc(text);
  html = html.replace(/```([\s\S]*?)```/g, (_, code) => `<pre><code>${code.trim()}</code></pre>`);
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/^#### (.*$)/gim, '<h4>$1</h4>');
  html = html.replace(/^### (.*$)/gim, '<h3>$1</h3>');
  html = html.replace(/^## (.*$)/gim, '<h2>$1</h2>');
  html = html.replace(/^# (.*$)/gim, '<h1>$1</h1>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  html = html.replace(/https?:\/\/[^\s<>"'，。；）)]+/g, url =>
    `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`
  );
  html = html.replace(/\n\n/g, '</p><p>');
  html = html.replace(/\n/g, '<br/>');
  return `<p>${html}</p>`;
}

// 日报专用渲染：把 [email_id:123] 转成可点击链接
function renderDigest(text) {
  text = String(text || '').replace(/\[\s*⚠️?\s*过期\s*\]/g, '%%OVERDUE%%');
  let html = mdToHtml(text);
  html = window.mailaiDigestSources ? window.mailaiDigestSources.replace(html) : html.replace(/\[email_id:(\d+)\]/g, "<a class=\"digest-email-link\" data-email-id=\"$1\" href=\"#\" title=\"查看来源邮件\" data-i18n-title=\"ui.afa0010e45c4\"><svg viewBox=\"0 0 20 20\"><path d=\"M3.5 5.5h13v9h-13zM4 6l6 5 6-5\"/></svg><span data-i18n=\"ui.209d1459723d\">查看来源</span></a>");
  const overdueIcon = '<span class="digest-status-icon warn"><svg viewBox="0 0 20 20"><path d="M10 3 17 16H3L10 3ZM10 8v3M10 14h.01"/></svg></span>';
  html = html.replace(/%%OVERDUE%%/g, overdueIcon + mailaiText('过期')).replace(/⚠️?/g, overdueIcon);
  return html;
}

function setDigestTitle(label) {
  document.getElementById('digest-title').innerHTML = `<span class="digest-title-icon"><svg viewBox="0 0 20 20"><path d="M5 3.5h10v13H5zM7.5 7h5M7.5 10h5M7.5 13h3"/></svg></span><span>${esc(label)}</span>`;
}


let _digestSelectedEmailId = null;

async function openDigestEmailDrawer(emailId) {
  _digestSelectedEmailId = emailId;
  document.getElementById('digest-email-drawer').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  document.getElementById('digest-email-body').innerHTML = "<div class=\"reading-loading\"><span data-i18n=\"ui.29195a6a9070\">加载邮件详情…</span></div>";
  try {
    const e = await api('/api/emails/' + emailId);
    document.getElementById('digest-email-body').innerHTML = renderDigestEmailDetail(e);
    if (e.has_rich_body && e.body_html) mountDigestRichEmailBody(e);
  } catch (err) {
    document.getElementById('digest-email-body').innerHTML = `<div class="reading-error"><span data-i18n="ui.e86014babc04">加载失败：${esc(mailaiSystemMessage(err.message))}</span></div>`;
  }
}

function closeDigestEmailDrawer() {
  const drawer = document.getElementById('digest-email-drawer');
  drawer.classList.add('hidden');
  document.body.style.overflow = '';
  _digestSelectedEmailId = null;
}

document.addEventListener('click', event => {
  const button = event.target.closest?.('[data-summary-toggle]');
  if (!button) return;
  const content = document.getElementById(button.getAttribute('aria-controls'));
  const card = content?.closest('.optional-mail-summary');
  if (!card) return;
  const expanded = !card.classList.contains('is-expanded');
  card.classList.toggle('is-expanded', expanded);
  button.classList.toggle('is-active', expanded);
  button.setAttribute('aria-expanded', String(expanded));
  content.setAttribute('aria-hidden', String(!expanded));
  content.inert = !expanded;
  localStorage.setItem('mailai-summary-expanded', expanded ? '1' : '0');
});

function mailSummaryToolbarButton(e) {
  const expanded = localStorage.getItem('mailai-summary-expanded') === '1';
  const hasSummary = Boolean(String(e.summary ?? '').trim());
  const title = hasSummary ? (mailaiT('read.summaryTitle') || 'AI 摘要') : (mailaiT('read.previewTitle') || '正文预览');
  return `<button type="button" class="reading-summary-control ${expanded ? 'is-active' : ''}" data-summary-toggle aria-expanded="${expanded}" aria-controls="primary-summary-reveal"><span data-i18n="${hasSummary ? 'read.summaryTitle' : 'read.previewTitle'}">${title}</span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button>`;
}

function mailSummaryDisclosure(e, {drawer = false} = {}) {
  const expanded = localStorage.getItem('mailai-summary-expanded') === '1';
  const id = drawer ? 'drawer-summary-content' : 'primary-summary-content';
  const revealId = drawer ? 'drawer-summary-reveal' : 'primary-summary-reveal';
  const summary = String(e.summary ?? ''), snippet = String(e.snippet ?? '');
  const title = summary.trim() ? (mailaiT('read.summaryTitle') || 'AI 摘要') : (mailaiT('read.previewTitle') || '正文预览');
  return `<section class="reading-section ${drawer ? 'drawer-summary-section' : 'summary-section primary-summary'} optional-mail-summary ${expanded ? 'is-expanded' : ''}">
    ${drawer ? `<button type="button" class="summary-toggle" data-summary-toggle aria-expanded="${expanded}" aria-controls="${revealId}">
      <span class="summary-toggle-copy"><strong>${title}</strong><small>${mailaiT('read.optionalSummary') || '需要时查看'}</small></span>
      <span class="summary-toggle-action"><span class="summary-expand-label">${mailaiT('common.expand') || '展开'}</span><span class="summary-collapse-label">${mailaiT('common.collapse') || '收起'}</span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></span>
    </button>` : ''}
    <div id="${revealId}" class="summary-reveal" aria-hidden="${!expanded}" ${expanded ? '' : 'inert'}><div class="summary-reveal-inner">
      <div id="${id}" class="markdown-body summary-box">${mdToHtml(summary.trim() ? summary : snippet.trim() ? snippet : (mailaiT('read.noSummary') || '暂无摘要'))}</div>
    </div></div>
  </section>`;
}

function renderDigestEmailDetail(e) {
  const parseArr = (v) => {
    if (Array.isArray(v)) return v;
    if (typeof v === 'string') { try { return JSON.parse(v); } catch { return []; } }
    return [];
  };
  e.findings = parseArr(e.findings);
  e.attachments = parseArr(e.attachments);
  const risk = getRiskLabel(e.score, e.verdict, e);
  const findings = renderFindings(e.findings);
  return `
    <div class="drawer-email-header">
      <h2 class="reading-subject">${esc(String(e.subject ?? '').trim() || mailaiText('（无主题）'))}</h2>
      <div class="reading-meta">
        <div class="meta-avatar" data-avatar-tone="${mailAvatarTone(e.from_name, e.from_addr)}">${esc((e.from_name || e.from_addr || '?').charAt(0).toUpperCase())}</div>
        <div class="meta-fields">
          <div class="drawer-meta-row"><span class="meta-label">${mailaiT('read.fromShort') || '发件人'}</span>${renderSenderContact(e.from_name, e.from_addr)}</div>
          ${renderMessageRecipients(e)}
          <div class="drawer-meta-row"><span class="meta-label">${mailaiT('read.timeShort') || '时间'}</span><span>${fmtDate(e.date)}</span></div>
        </div>
        <span class="drawer-risk tag tag-${risk.class}">${risk.text}${risk.class === 'muted' ? '' : `<b>${e.score || 0}</b>`}</span>
      </div>
    </div>
    <div class="drawer-email-body">
      ${mailSummaryDisclosure(e, {drawer:true})}
      <div class="reading-section drawer-body-section"><div class="section-title"><span data-i18n="read.body">${mailaiT('read.body') || '邮件正文'}</span></div>
        ${e.has_rich_body ? "<div id=\"digest-rich-email-body\" class=\"email-body rich-email-body\"><div class=\"reading-loading\"><span data-i18n=\"ui.14219f870d0c\">正在还原邮件排版…</span></div></div>" : `<div class="markdown-body email-body plain-email-body">${mdToHtml(e.body_text || '')}</div>`}
      </div>
      <div class="reading-section drawer-findings-section"><div class="section-title"><span>${mailaiT('read.security') || '安全分析'}</span><small>${(mailaiT('read.ruleScore') || '规则分 {n}').replace('{n}', e.score || 0)}</small></div>
        <ul class="findings">${findings}</ul>
      </div>
    </div>
  `;
}

function mountDigestRichEmailBody(e) {
  const host = document.getElementById('digest-rich-email-body');
  if (!host || !e.body_html) return;
  const frame = document.createElement('iframe');
  frame.className = 'rich-email-frame';
  frame.setAttribute('sandbox', 'allow-same-origin allow-top-navigation-to-custom-protocols');
  mailaiBindUI(frame, "@title", () => (mailaiText('来源邮件 HTML 正文')));
  frame.setAttribute('scrolling', 'no');
  autoSizeRichEmailFrame(frame);
  frame.srcdoc = richEmailDocument(e.body_html, true);
  host.replaceChildren(frame);
}

// ===== 工具函数 =====
function toast(msg, type = 'info') {
  const el = document.getElementById('toast');
  const source = mailaiCopySource(msg);
  const icons = {
    success: '<path d="m5.5 10.2 3 3 6-6"/>',
    error: '<path d="M10 5.5v5M10 14.2h.01"/>',
    warn: '<path d="M10 3.5 17 16H3L10 3.5ZM10 8v3M10 13.7h.01"/>',
    info: '<path d="M10 9v5M10 6h.01"/>',
  };
  el.innerHTML = `<span class="toast-icon"><svg viewBox="0 0 20 20" aria-hidden="true">${icons[type] || icons.info}</svg></span><span class="toast-message">${esc(mailaiSystemMessage(source))}</span>`;
  mailaiBindUI(el.querySelector('.toast-message'), 'textContent', () => mailaiSystemMessage(source));
  el.className = 'toast ' + type;
  el.classList.remove('hidden');
  clearTimeout(el._timer);
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  if (type === 'error') {
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'toast-dismiss'; close.textContent = '×';
    mailaiBindUI(close, "@aria-label", () => (mailaiText('关闭错误提示')));
    close.onclick = () => el.classList.add('hidden');
    el.append(close);
  } else el._timer = setTimeout(() => el.classList.add('hidden'), 3000);
}

async function api(path, opts = {}) {
  const composePath = /^\/api\/mail\/(?:send|outbox|preflight|contacts|signatures|compose)/.test(path) || (path.startsWith('/api/drafts') && opts.method);
  const accountId = opts.accountId || (composePath && document.body.classList.contains('compose-open') ? composeAccountId : '') || activeMailAccount()?.id;
  opts = {...opts, headers:{...(opts.headers || {}), ...(accountId ? {'X-MailAI-Account':accountId} : {})}};
  const undoCollector = opts.undoCollector;
  delete opts.undoCollector;
  delete opts.accountId;
  // Read-only polling must finish even when the local service is unresponsive.
  // Do not time out mutations here: an accepted send/move must not be retried
  // merely because its response was slow.
  const controller = new AbortController();
  const parentSignal = opts.signal;
  const relayAbort = () => controller.abort();
  if (parentSignal?.aborted) controller.abort();
  else parentSignal?.addEventListener('abort', relayAbort, {once:true});
  // 慢检查（如运行诊断需要真实连接邮箱/模型）可通过 timeoutMs 放宽
  const timeoutMs = opts.timeoutMs || 20000;
  delete opts.timeoutMs;
  const isGet = !opts.method || opts.method === 'GET';
  const timeout = isGet ? setTimeout(() => controller.abort(), timeoutMs) : null;
  if (isGet) window.mailaiTrackGetRequest?.(controller, true);
  opts.signal = controller.signal;
  try {
  const res = await fetch(API + path, opts);
  window.mailaiConnectionRestored?.();
  if (!res.ok) {
    const text = await res.text();
    let message = text;
    try { message = JSON.parse(text).detail || text; } catch (_) {}
    if ([502,503,504].includes(res.status)) {
      if (/^\/api\/(?:mail\/compose\/assist|assistant\/ask|digest)/.test(path)) window.mailaiServiceFailed?.('model',accountId);
      else if (/^\/api\/(?:mail\/(?:folders|sync|send)|emails\/\d+\/(?:move|star|feedback)|drafts\/\d+)/.test(path)) window.mailaiServiceFailed?.('mail',accountId);
    }
    const failure = new Error(message || `HTTP ${res.status}`);
    failure.status = res.status;
    throw failure;
  }
  const data = await res.json();
  if (opts.method && /^\/api\/system\/mail\/(?:login|logout|account\/update)/.test(path)) { window.mailaiMailboxStore?.invalidate(); window.mailaiDetailCache?.invalidate(); }
  if (opts.method && !['GET','HEAD'].includes(opts.method) && path.split('?')[0]!=='/api/mail/tags/snapshot' && /^\/api\/(?:emails(?:\/|$)|mail\/(?:tags|tag-rules|bulk|send|sent|outbox|undo|folders\/sync|client-imports)|drafts|trash\/purge\/execute|productivity\/(?!search)|system\/(?:server-cleanup|backups\/.*restore|portable-backups\/restore))/.test(path)) {
    window.mailaiMailboxStore?.invalidate(accountId);
    if (!/^\/api\/emails\/\d+\/(?:read|star|favorite)(?:\?|$)/.test(path)) window.mailaiDetailCache?.invalidate(accountId);
    if (path.startsWith('/api/mail/contacts')) window.mailaiContactCache?.invalidate(accountId);
  }
  if (data.undo_token && typeof offerUndo === 'function') {
    const details = describeMailUndo(path, opts.body, data, accountId);
    const item = {token:data.undo_token, at:Date.now()};
    if (undoCollector) undoCollector.push({...item, details});
    else offerUndo([item], accountId, details);
  }
  return data;
  } catch (err) {
    if (!parentSignal?.aborted && (err instanceof TypeError || controller.signal.aborted)) window.mailaiConnectionFailed?.();
    // 内部超时中断翻译成可读文案；外部调用方主动 abort 则原样抛出
    if (controller.signal.aborted && !parentSignal?.aborted && (err?.name === 'AbortError' || /aborted/i.test(err?.message || ''))) {
      const failure = new Error(mailaiT('common.timeout') || '请求超时，请稍后重试');
      failure.code = 'REQUEST_TIMEOUT'; failure.retryable = true;
      throw failure;
    }
    throw err;
  } finally {
    if (isGet) window.mailaiTrackGetRequest?.(controller, false);
    clearTimeout(timeout);
    parentSignal?.removeEventListener('abort', relayAbort);
  }
}

async function postWithAccountGuardRetry(path, options) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await api(path, options);
    } catch (error) {
      // This response comes from the guard before the mutation handler runs.
      if (error?.status === 409 && attempt < 5 && /^邮箱仍有操作或对话正在进行，请完成后重试切换或恢复。$/.test(error.message)) {
        await new Promise(resolve => setTimeout(resolve, 160 * (attempt + 1)));
        continue;
      }
      throw error;
    }
  }
}

function setLoading(el, loading, text) {
  if (loading) {
    if (!el.classList.contains('loading')) {
      el.dataset.originalHtml = el.innerHTML;
      if (el.hasAttribute('data-i18n')) el.dataset.originalI18n = el.getAttribute('data-i18n');
    }
    const source = mailaiCopySource(text || '');
    const labels = [...el.children].filter(child => child.tagName === 'SPAN');
    const label = labels.find(child => getComputedStyle(child).display !== 'none') || labels.at(-1);
    if (label) mailaiBindUI(label, "textContent", () => (mailaiSystemMessage(source) || mailaiText('处理中…')));
    else mailaiBindUI(el, "textContent", () => (mailaiSystemMessage(source) || mailaiText('处理中…')));
    el.disabled = true;
    el.classList.add('loading');
    el.setAttribute('aria-busy', 'true');
  } else {
    if (Object.prototype.hasOwnProperty.call(el.dataset, 'originalHtml')) {
      el.innerHTML = el.dataset.originalHtml;
      delete el.dataset.originalHtml;
    }
    if (el.dataset.originalI18n) {
      el.setAttribute('data-i18n',el.dataset.originalI18n);
      delete el.dataset.originalI18n;
    }
    applyI18n(el);
    el.disabled = false;
    el.classList.remove('loading');
    el.removeAttribute('aria-busy');
  }
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function mailDateGroup(value, now = new Date()) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return {key:'unknown', label: mailaiT('list.dateUnknown') || '未知时间'};
  const keyOf = item => [item.getFullYear(), String(item.getMonth() + 1).padStart(2, '0'), String(item.getDate()).padStart(2, '0')].join('-');
  const key = keyOf(date);
  const today = keyOf(now);
  const yesterdayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterday = keyOf(yesterdayDate);
  if (key === today) return {key, label: mailaiT('list.dateToday') || '今天'};
  if (key === yesterday) return {key, label: mailaiT('list.dateYesterday') || '昨天'};
  const label = date.getFullYear() === now.getFullYear()
    ? (mailaiT('list.dateShort') || '{m}月{d}日').replace('{m}', date.getMonth() + 1).replace('{d}', date.getDate())
    : (mailaiT('list.dateFull') || '{y}年{m}月{d}日').replace('{y}', date.getFullYear()).replace('{m}', date.getMonth() + 1).replace('{d}', date.getDate());
  return {key, label};
}

// 数字变化滚动过渡：只对模板里的数字做 tween，文字框架保持不变
const _countFrom = new WeakMap();
function animateCountText(el, target, render) {
  if (!el) return;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  const from = _countFrom.get(el) ?? 0;
  _countFrom.set(el, target);
  if (reduced || from === target) { el.textContent = render(target); return; }
  const start = performance.now();
  const tick = now => {
    const t = Math.min(1, (now - start) / 380);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = render(Math.round(from + (target - from) * eased));
    if (t < 1 && _countFrom.get(el) === target) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// 加载占位：列表与阅读区用扫光骨架代替干等文字
function skeletonRows(n = 6) {
  return Array.from({length: n}, () =>
    '<div class="skeleton-row"><div class="skeleton-bar w60"></div><div class="skeleton-bar w85"></div><div class="skeleton-bar w40"></div></div>').join('');
}

function fmtDate(s) {
  if (!s) return '-';
  const d = new Date(s);
  if (isNaN(d)) return s.slice(0, 16);
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  const isYesterday = new Date(now - 86400000).toDateString() === d.toDateString();
  const en = Boolean(mailaiT('list.dateToday'));
  const locale = en ? 'en-US' : 'zh-CN';
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  if (isToday) return (mailaiT('list.dateToday') || '今天') + ' ' + time;
  if (isYesterday) return (mailaiT('list.dateYesterday') || '昨天') + ' ' + time;
  return d.toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function getDomain(addr) {
  if (!addr) return '';
  const m = addr.match(/@([^\s>]+)/);
  return m ? m[1].toLowerCase() : '';
}

function getRiskLabel(score, verdict, email = {}) {
  if (email.feedback === 'fp' && email.reviewed) return {text: mailaiT('risk.fp') || '已确认误报', class:'success', reviewed:true};
  if (email.feedback === 'fn') return {text: mailaiT('risk.fn') || '已举报漏报', class:'danger', reviewed:true};
  if (verdict === 'unreviewed') return {text: mailaiT('risk.unreviewed') || '未分析', class:'muted'};
  if (verdict === 'phishing' || score >= 70) return { text: mailaiT('risk.phishing') || '钓鱼', class: 'danger' };
  if (verdict === 'suspicious' || score >= 35) return { text: mailaiT('risk.suspicious') || '可疑', class: 'warn' };
  return { text: mailaiT('risk.clean') || '正常', class: 'success' };
}

// Keep sidebar risk groups identical to the badge shown on each mail card.
// This also respects manual false-positive/false-negative review results.
function mailVerdictKey(email = {}) {
  const risk = getRiskLabel(Number(email.score || 0), email.verdict || 'clean', email);
  if (risk.class === 'danger') return 'phishing';
  if (risk.class === 'warn') return 'suspicious';
  if (risk.class === 'muted') return 'unreviewed';
  return 'clean';
}

// 风险环形仪表（SVG gauge，带描边动画）
function buildRiskGauge(score, risk) {
  const colorMap = { danger: '#ef4444', warn: '#f59e0b', success: '#10b981', muted:'#85958f' };
  const color = colorMap[risk.class];
  const R = 34, C = 2 * Math.PI * R;
  const frac = Math.max(0, Math.min(100, score)) / 100;
  const dash = C * frac;
  return `
    <div class="gauge-wrap" title="${risk.reviewed ? mailaiText('原始自动评分，当前结论以人工反馈为准') : mailaiText('风险评分')} ${score}/100">
      <svg width="84" height="84" viewBox="0 0 84 84" class="gauge-svg">
        <circle cx="42" cy="42" r="${R}" fill="none" stroke="#eef0f4" stroke-width="8"/>
        <circle cx="42" cy="42" r="${R}" fill="none" stroke="${color}" stroke-width="8"
          stroke-linecap="round" stroke-dasharray="${dash} ${C}"
          transform="rotate(-90 42 42)" class="gauge-arc"/>
      </svg>
      <div class="gauge-center">
        <span class="gauge-score" style="color:${color}">${score}</span>
        <span class="gauge-label">${risk.text}</span>
      </div>
    </div>`;
}

function needsRiskAttention(email = {}) {
  if (email.processing_complete === 0 || email.reviewed || email.remote_missing || email.status === 'trash' || String(email.pending_action || '').startsWith('trash')) return false;
  if (email.feedback === 'fn') return true;
  return ['phishing', 'suspicious'].includes(email.verdict) || Number(email.score || 0) >= 35;
}

// ===== 数据加载 =====
let mailLoadRevision = 0;

async function loadMailPages(path, isCurrent = () => true, maxRows = Number.POSITIVE_INFINITY, signal) {
  const rows = new Map();
  let offset = 0;
  while (isCurrent()) {
    const page = await api(`${path}&offset=${offset}`, signal ? {signal} : {});
    if (!isCurrent()) return null;
    for (const row of page) {
      if (rows.size >= maxRows) break;
      rows.set(`${row._account_id || ''}:${row.id}`, row);
    }
    offset += page.length;
    if (rows.size >= maxRows || page.length < 1000) return [...rows.values()];
  }
  return null;
}

async function loadData({includeAncillary = true, silent = false, requireFresh = false, fromStart = false} = {}) {
  if (typeof window !== 'undefined' && window.mailaiMailboxStore?.supports()) {
    return window.mailaiMailboxStore.load({silent, requireFresh, fromStart});
  }
  const revision = ++mailLoadRevision;
  const navigationRevision = mailboxNavigationRevision;
  const accountId = typeof activeMailAccount === 'function' ? activeMailAccount()?.id : '';
  const folder = currentServerFolder;
  const status = currentFilter.status;
  const mailbox = specialMailbox;
  const days = currentFilter.days;
  const unified = typeof unifiedMailbox !== 'undefined' && unifiedMailbox;
  const isCurrent = () => revision === mailLoadRevision && navigationRevision === mailboxNavigationRevision &&
    accountId === (typeof activeMailAccount === 'function' ? activeMailAccount()?.id : '') &&
    folder === currentServerFolder && status === currentFilter.status && mailbox === specialMailbox &&
    days === currentFilter.days && unified === (typeof unifiedMailbox !== 'undefined' && unifiedMailbox);
  // 空列表加载时给骨架屏；已有内容时保留旧列表，避免刷新闪烁
  const listNode = document.getElementById('email-list');
  if (!silent && listNode && !listNode.querySelector('.email-item')) listNode.innerHTML = skeletonRows();
  try {
    const mailPath = unified
      ? `/api/system/mail/unified-inbox?days=${days === 9999 ? 365000 : days}&limit=1000`
      : currentFilter.status === 'local_archive' ? '/api/emails?days=365000&status=local_archive'
      : currentFilter.status === 'favorites' ? '/api/emails?days=365000&status=favorites'
      : currentFilter.status === 'trash' ? '/api/emails?days=365000&status=trash'
      : (folder ? `/api/emails?days=9999&folder=${encodeURIComponent(folder)}` : '/api/emails?days=' + (days === 9999 ? 365000 : days));
    const draftsRevision = draftListRevision;
    const readSeq = typeof window !== 'undefined' ? (window.mailaiReadMutationSeq?.() || 0) : 0;
    const tagCatalog = typeof window !== 'undefined' ? window.mailaiRefreshTags?.(accountId) : null;
    const requests = [loadMailPages(mailPath, isCurrent), api('/api/mailbox/counts').catch(() => null)];
    if (includeAncillary) requests.push(api('/api/todos'), api('/api/mail/sent'), api('/api/drafts'));
    const [emails, localCounts, todos, sent, drafts] = await Promise.all(requests);
    if (!isCurrent() || !emails) return null;
    if (typeof window !== 'undefined') window.mailaiPreserveLocalReadState?.(emails, accountId, readSeq);
    allEmails = emails;
    mailboxLocalCounts = unified ? null : localCounts;
    if (includeAncillary) {
      allTodos = todos;
      sentMessages = sent;
      globalThis.mailaiCases?.updateBadge(accountId);
      if (draftsRevision === draftListRevision) savedDrafts = drafts;
    }
    updateSidebar();
    updateDomainFilter();
    applyFilters({silent});
    if (fromStart) listNode.scrollTop = 0;
    // Mail remains readable even if the optional label catalogue is slow.
    void tagCatalog?.then(() => { if(isCurrent())applyFilters({silent:true}); });
    loadAssistantAlerts();
    return true;
  } catch (e) {
    if (!isCurrent()) return null;
    toast(mailaiText('加载数据失败：') + mailaiSystemMessage(e.message), 'error');
    return false;
  }
}

function showMailboxLoadFailure() {
  // Loading failure is not an empty mailbox. Keep its count out of the UI and
  // give the user a direct retry, while never rendering another account's rows.
  mailaiBindUI(document.getElementById('list-count'), "textContent", () => (mailaiText('加载失败')));
  emailListRenderSignature = '';
  renderedEmailIds = [];
  clearMailSelection();
  document.getElementById('email-list').innerHTML = `<div class="email-empty"><div class="empty-text"><strong><span data-i18n="ui.198c025655b1">邮件列表加载失败</span></strong><small><span data-i18n="ui.0a5bcdbd81a7">邮件仍保存在邮箱中，请重试加载。</span></small></div><div class="search-empty-actions"><button type="button" data-mailbox-retry><span data-i18n="ui.7bdd5ce1e298">重新加载</span></button></div></div>`;
}

// ===== 侧边栏统计 =====
function serverFolderForRole(role) {
  const flagPatterns = {
    trash: /\\trash/i, inbox: /\\inbox/i, sent: /\\sent/i, drafts: /\\drafts/i,
    spam: /\\(?:junk|spam)/i, quarantine: /\\quarantine/i,
  };
  const namePatterns = {
    trash: /^(?:trash|deleted(?: items| messages)?|bin|已删除|已删除邮件|垃圾箱|废纸篓)$/i,
    inbox: /^(?:inbox|收件箱)$/i,
    sent: /^(?:sent(?: items| messages)?|已发送|已发邮件)$/i,
    drafts: /^(?:drafts?|草稿箱)$/i,
    spam: /^(?:junk(?: e-mail)?|spam|垃圾邮件)$/i,
    quarantine: /^(?:quarantine|隔离区)$/i,
  };
  return mailboxFolders.find(folder => (folder.flags || []).some(flag => flagPatterns[role]?.test(flag))) ||
    mailboxFolders.find(folder => namePatterns[role]?.test(String(folder.name || '').trim()));
}

function serverMailboxCounts() {
  if (!mailboxFolders.length) return null;
  const trashFolder = serverFolderForRole('trash');
  const count = role => Number(serverFolderForRole(role)?.messages || 0);
  return {
    all: mailboxFolders.filter(folder => folder.selectable !== false && folder !== trashFolder)
      .reduce((sum, folder) => sum + Number(folder.messages || 0), 0),
    inbox: count('inbox'), sent: count('sent'), drafts: count('drafts'),
    quarantine: count('quarantine'), spam: count('spam'), trash: count('trash'),
  };
}

function updateSidebar() {
  // This function may run after the slower server-folder request finishes.
  // Keep it limited to mailbox badges so it cannot overwrite the facet counts
  // that applyFilters() calculated for the selected mailbox and filters.
  const counts = {
    all: allEmails.length,
    inbox: allEmails.filter(e => e.status === 'inbox').length,
    quarantine: allEmails.filter(e => e.status === 'quarantine').length,
    spam: allEmails.filter(e => e.status === 'spam').length,
    trash: allEmails.filter(e => e.status === 'trash').length,
    sent: sentMessages.length,
    drafts: savedDrafts.length,
    local_archive: mailboxLocalCounts?.totals?.local_archive || 0,
  };
  if (mailboxLocalCounts) {
    counts.all = mailboxLocalCounts.all;
    for (const key of ['inbox', 'quarantine', 'spam', 'trash']) counts[key] = mailboxLocalCounts.totals[key] || 0;
    counts.sent = Math.max(counts.sent, mailboxLocalCounts.totals.sent || 0);
  }
  const serverCounts = serverMailboxCounts();
  if (serverCounts) {
    for (const key of ['all', 'inbox', 'sent', 'drafts', 'quarantine', 'spam', 'trash']) {
      const local = mailboxLocalCounts?.local || {};
      const extra = key === 'all'
        ? Object.entries(local).reduce((sum, [status, n]) => status === 'trash' ? sum : sum + n, 0)
        : Number(local[key] || 0);
      counts[key] = Math.max(counts[key] || 0, (serverCounts[key] || 0) + extra);
    }
    // Junk is a real server mailbox. Its badge must describe that mailbox,
    // not a larger historical count of locally classified messages.
    if (serverFolderForRole('spam')) counts.spam = serverCounts.spam + Number(mailboxLocalCounts?.local?.spam || 0);
    if (serverFolderForRole('quarantine')) counts.quarantine = serverCounts.quarantine + Number(mailboxLocalCounts?.local?.quarantine || 0);
  }
  for (const [k, v] of Object.entries(counts)) {
    const el = document.getElementById('count-' + k);
    if (el) {
      el.textContent = v;
      if (serverCounts && Object.hasOwn(serverCounts, k)) mailaiBindUI(el, "title", () => (mailaiTemplate`服务器共 ${serverCounts[k]} 封` + (mailboxLocalCounts?.local?.[k] ? ' · ' + mailaiTemplate`本机导入 ${mailboxLocalCounts.local[k]} 封` : '')));
    }
  }

}

function currentMailboxScopeLabel() {
  if (specialMailbox === 'sent') return mailaiText('已发送内');
  if (specialMailbox === 'drafts') return mailaiText('草稿箱内');
  if (currentServerFolder) {
    if (serverFolderForRole('spam')?.name === currentServerFolder) return mailaiText('垃圾邮件内');
    if (serverFolderForRole('quarantine')?.name === currentServerFolder) return mailaiText('隔离区内');
    return mailaiTemplate`${currentServerFolder}内`;
  }
  if (currentFilter.status === 'trash') return mailaiText('已删除内');
  if (currentFilter.status === 'favorites') return mailaiText('我的收藏内');
  if (currentFilter.status === 'local_archive') return mailaiText('本地归档内');
  if (unifiedMailbox) return mailaiText('所有收件箱内');
  if (currentFilter.status === 'inbox') return mailaiText('收件箱内');
  if (currentFilter.status === 'quarantine') return mailaiText('隔离区内');
  if (currentFilter.status === 'spam') return mailaiText('垃圾邮件内');
  return mailaiText('全部邮件内');
}

function updateFacetScopeLabels() {
  const label = currentMailboxScopeLabel();
  document.querySelectorAll('.facet-scope-label').forEach(node => {
    mailaiBindUI(node, "textContent", currentMailboxScopeLabel);
    mailaiBindUI(node, "title", () => (mailaiTemplate`数量统计范围：${currentMailboxScopeLabel()}`));
  });
}

function renderCategoryNav(filteredRows, counts = null) {
  const cats = counts || {};
  filteredRows.forEach(e => {
    const c = e.category || '未分类';
    cats[c] = (cats[c] || 0) + 1;
  });
  const catNav = document.getElementById('category-nav');
  const categoryRows = Object.entries(cats)
    .sort((a, b) => a[0].localeCompare(b[0], 'zh-CN'))
    .map(([cat, count]) => `
      <button type="button" class="nav-item ${currentFilter.category === cat ? 'active' : ''}" data-filter="category" data-value="${esc(cat)}">
        <span class="icon">${categoryIcon(cat)}</span> ${esc(mailCategoryLabel(cat))}
        <span class="count">${count}</span>
      </button>
    `).join('');
  const hasActiveScope = currentFilter.days !== 9999 || Boolean(currentFilter.priority) ||
    Boolean(currentFilter.domain) || currentFilter.attachments || currentFilter.unread || Boolean(currentFilter.search) ||
    Boolean(currentFilter.status) || Boolean(currentFilter.verdict) || Boolean(currentFilter.category) ||
    Boolean(specialMailbox) || Boolean(currentServerFolder);
  catNav.innerHTML = categoryRows || `<div class="category-empty-state">
    <span class="category-empty-icon" aria-hidden="true">${categoryIcon(mailaiText('未分类'))}</span>
    <b>${hasActiveScope ? mailaiText('当前条件下没有邮件') : mailaiText('还没有可分类的邮件')}</b>
    <small>${hasActiveScope ? mailaiText('清除筛选后可查看全部分类') : mailaiText('同步邮件后会自动整理到这里')}</small>
    <button type="button" data-category-empty-action="${hasActiveScope ? 'clear' : 'sync'}">${hasActiveScope ? mailaiText('查看全部分类') : mailaiText('同步邮件')}</button>
  </div>`;
  bindNavItems();
}

async function onNavClick(e) {
  if (bulkOperationActive) return toast(mailaiText('批量操作正在执行，请稍候'), 'warn');
  const emptyAction = e.target.closest('[data-category-empty-action]');
  if (emptyAction) {
    e.preventDefault();
    e.stopPropagation();
    if (emptyAction.dataset.categoryEmptyAction === 'sync') void syncActiveMailbox();
    else document.getElementById('btn-reset-filter')?.click();
    return;
  }
  const btn = e.target.closest('.nav-item');
  if (!btn) return;
  e.preventDefault();
  e.stopPropagation();
  resetReadingPane();
  const filter = btn.dataset.filter;
  const value = btn.dataset.value || '';
  if (specialMailbox && (filter === 'verdict' || filter === 'category')) {
    return toast(mailaiText('风险等级和 AI 分类用于收件邮件，请先选择收件箱'), 'warn');
  }
  const transitionRevision = filter === 'status' || filter === 'special' ? ++mailboxNavigationRevision : 0;
  if (transitionRevision) beginMailboxTransition(transitionRevision, btn.textContent.trim().split(/\s+/)[0]);
  if (btn.closest('#folder-nav')) {
    unifiedMailbox = false;
    selectedMailboxAccountId = activeMailAccount()?.id || '';
  }
  const changingMailbox = filter === 'status' || filter === 'special';
  if (changingMailbox) currentServerFolder = '';
  console.log('[nav click]', filter, value);
  if (filter === 'status' && value === 'trash') { await openTrashMailbox({transitionRevision}); updateActiveNav(); return; }
  if (filter === 'status' && ['quarantine', 'spam'].includes(value)) {
    const serverFolder = serverFolderForRole(value);
    if (serverFolder?.name) {
      await loadServerFolder(serverFolder.name, {transitionRevision});
      updateActiveNav();
      return;
    }
  }
  if (filter === 'special') {
    specialMailbox = value;
    currentFilter.status = ''; currentFilter.verdict = ''; currentFilter.category = ''; currentFilter.mailTags = [];
  } else if (filter === 'status') {
    specialMailbox = '';
    currentFilter.status = value;
    currentFilter.verdict = '';
    currentFilter.category = ''; currentFilter.mailTags = [];
  } else if (filter === 'verdict') {
    // Risk is a facet inside the current mailbox scope, not a new mailbox.
    currentFilter.verdict = currentFilter.verdict === value ? '' : value;
  } else if (filter === 'category') {
    // AI category and risk can be combined while preserving Inbox/folder scope.
    currentFilter.category = currentFilter.category === value ? '' : value;
  }
  const openingMailbox = filter === 'status' && ['', 'inbox', 'quarantine', 'spam', 'trash', 'local_archive'].includes(value);
  if (openingMailbox && currentFilter.days !== 9999) {
    currentFilter.days = 9999;
    setSegmentedFilter('filter-days', '9999');
  }
  // Selection is click feedback: move the glass plate before the mailbox
  // request starts, while the list and reading pane load independently.
  updateActiveNav();
  // A previous mailbox may have loaded only Trash, Favorites or a server folder.
  // Reload before filtering its rows into the new mailbox.
  let loaded = true;
  if (changingMailbox) {
    const options = {fromStart: filter === 'status' && value === 'inbox'};
    loaded = await loadData(options);
    if (loaded === null && transitionRevision === mailboxNavigationRevision) loaded = await loadData(options);
  }
  if (transitionRevision && transitionRevision !== mailboxNavigationRevision) return;
  updateActiveNav();
  if (loaded !== true) showMailboxLoadFailure();
  else if (loaded === true && !changingMailbox) applyFilters();
  if (transitionRevision) finishMailboxTransition(transitionRevision);
  if (loaded !== true) return;
  const label = btn.textContent.trim().split(/\s+/)[0];
  toast(mailaiTemplate`已切换到：${label}`);
}

function bindNavItems() {
  ['folder-nav', 'risk-nav', 'category-nav'].forEach(id => {
    const nav = document.getElementById(id);
    if (!nav) return;
    nav.removeEventListener('click', onNavClick);
    nav.addEventListener('click', onNavClick);
  });
}

function updateActiveNav() {
  document.querySelectorAll('.nav-item').forEach(btn => {
    const f = btn.dataset.filter;
    const v = btn.dataset.value;
    let active = false;
    if (f === 'status' && currentFilter.status === v) active = true;
    if (f === 'verdict' && currentFilter.verdict === v) active = true;
    if (f === 'category' && currentFilter.category === v) active = true;
    if (f === 'special' && specialMailbox === v) active = true;
    if (btn.dataset.accountAction === 'unified' && unifiedMailbox) active = true;
    if (specialMailbox && f !== 'special') active = false;
    if (currentServerFolder && (f === 'status' || f === 'special')) active = false;
    if (currentServerFolder && f === 'status' && v === 'spam' &&
        serverFolderForRole('spam')?.name === currentServerFolder) active = true;
    if (currentServerFolder && f === 'status' && v === 'quarantine' &&
        serverFolderForRole('quarantine')?.name === currentServerFolder) active = true;
    btn.classList.toggle('active', active);
  });
  updateFacetScopeLabels();
  window.mailaiMailboxRail?.sync();
}

function updateDomainFilter() {
  const domains = [...new Set(allEmails.map(e => getDomain(e.from_addr)).filter(Boolean))].sort();
  const select = document.getElementById('filter-domain');
  if (!select) return;
  const current = currentFilter.domain;
  select.innerHTML = "<option value=\"\" data-i18n=\"ui.790b4b3e9a17\">不限域名</option>" +
    domains.map(d => `<option value="${esc(d)}">${esc(d)}</option>`).join('');
  if (domains.includes(current) || !current) select.value = current;
  else { currentFilter.domain = ''; select.value = ''; }
}

// ===== 统计看板 =====
let _dashboardDays = 7;
let _dashboardAttention = [];
let _dashboardData = null;

async function loadDashboard(days = 7) {
  _dashboardDays = days;
  try {
    const data = await api('/api/dashboard?days=' + days);
    renderDashboard(data);
  } catch (e) {
    toast(mailaiText('加载看板失败：') + mailaiSystemMessage(e.message), 'error');
  }
}

// KPI 数字滚动动画与看板图表已模块化拆分至 dashboard-charts.js

function renderDashboard(data) {
  _dashboardData = data;
  const ops = data.operations || {};
  _dashboardAttention = ops.attention || [];
  animateValue(document.getElementById('kpi-pending'), ops.pending_review || 0);
  animateValue(document.getElementById('kpi-risk-count'), ops.risk_count || 0);
  animateValue(document.getElementById('kpi-auto-handled'), ops.auto_handled || 0);
  animateValue(document.getElementById('kpi-feedback'), ops.feedback_count || 0);
  document.getElementById('kpi-risk-rate').textContent = `${Number(ops.risk_rate || 0).toFixed(1)}%`;
  mailaiBindUI(document.getElementById('kpi-pending-note'), "textContent", () => (ops.today_risk ? (mailaiT('dash.todayRisk') || '今天新增 {n} 封风险邮件').replace('{n}', ops.today_risk) : (mailaiT('dash.noTodayRisk') || '当前没有今日新增风险')));
  const modeLabels = {observe: mailaiT('dash.modeObserve') || '仅观察', review: mailaiT('dash.modeReview') || '人工确认', auto: mailaiT('dash.modeAuto') || '自动处置'};
  mailaiBindUI(document.getElementById('kpi-policy-mode'), "textContent", () => ((mailaiT('dash.policyMode') || '当前策略：{mode}').replace('{mode}', modeLabels[data.action_policy?.mode] || '--')));
  mailaiBindUI(document.getElementById('dashboard-updated'), "textContent", () => ((mailaiT('dash.updatedLine') || '更新于 {time} · 统计邮件 {n} 封').replace('{time}', new Date().toLocaleTimeString(currentI18nLanguage(), {hour:'2-digit', minute:'2-digit'})).replace('{n}', data.total || 0)));

  const priority = document.getElementById('dashboard-priority');
  const delta = Number(ops.risk_rate_delta || 0);
  let state = 'calm', title = mailaiT('dash.calmTitle') || '当前运行平稳', copy = mailaiT('dash.calmCopy') || '没有待确认风险，可以查看趋势和处置成效。';
  if (ops.pending_review > 0) {
    state = 'danger';
    title = (mailaiT('dash.pendingTitle') || '有 {n} 封风险邮件等待判断').replace('{n}', ops.pending_review);
    copy = (mailaiT('dash.pendingCopy') || '优先核对高分邮件；本期风险占比 {rate}%，{delta}。')
      .replace('{rate}', Number(ops.risk_rate || 0).toFixed(1))
      .replace('{delta}', delta > 0 ? (mailaiT('dash.deltaUp') || '较上一周期上升 {n} 个百分点').replace('{n}', delta.toFixed(1)) : (mailaiT('dash.deltaFlat') || '未出现明显上升'));
  } else if (delta > 2) {
    state = 'warn';
    title = mailaiT('dash.risingTitle') || '风险占比正在上升';
    copy = (mailaiT('dash.risingCopy') || '较上一周期上升 {n} 个百分点，建议检查近期高风险来源。').replace('{n}', delta.toFixed(1));
  }
  priority.className = `dashboard-priority ${state}`;
  mailaiBindUI(document.getElementById('dashboard-status-title'), 'textContent', () => title);
  mailaiBindUI(document.getElementById('dashboard-status-copy'), 'textContent', () => copy);
  document.getElementById('btn-dashboard-review').disabled = !_dashboardAttention.length;

  renderDashboardAttention(_dashboardAttention);
  renderDashboardCampaigns(data.campaigns || []);
  renderDashboardQuality(data.evaluation);
  renderDashboardOutcome(data, ops);
  renderTrendChart(data.trend || {});
  renderSenderChart(ops.risky_senders || []);
  const trendInsight = delta > 2 ? (mailaiT('dash.trendUp') || '↑ 上升 {n} 个百分点').replace('{n}', delta.toFixed(1)) : delta < -2 ? (mailaiT('dash.trendDown') || '↓ 下降 {n} 个百分点').replace('{n}', Math.abs(delta).toFixed(1)) : (mailaiT('dash.trendFlat') || '与上一周期基本持平');
  const trendNode = document.getElementById('dashboard-trend-insight');
  trendNode.textContent = trendInsight;
  trendNode.className = delta > 2 ? 'up' : delta < -2 ? 'down' : '';
}

function renderDashboardAttention(items) {
  const host = document.getElementById('dashboard-attention-list');
  mailaiBindUI(document.getElementById('dashboard-attention-count'), "textContent", () => (items.length ? (mailaiT('dash.attentionCount') || '优先显示 {n} 封').replace('{n}', items.length) : ''));
  if (!items.length) {
    host.innerHTML = `<div class="dashboard-empty-state"><span>✓</span><div><b>${mailaiT('dash.queueEmpty') || '待确认队列已清空'}</b><small>${mailaiT('dash.queueEmptyHint') || '新的风险邮件会自动出现在这里。'}</small></div></div>`;
    return;
  }
  host.innerHTML = items.map(item => `<button type="button" class="dashboard-attention-item ${item.verdict === 'phishing' ? 'danger' : 'warn'}" data-dashboard-email="${item.id}">
    <span class="dashboard-attention-score"><b>${item.score || 0}</b><small>${item.verdict === 'phishing' ? (mailaiT('risk.phishing') || '钓鱼') : (mailaiT('risk.suspicious') || '可疑')}</small></span>
    <span class="dashboard-attention-main"><b>${esc(item.subject || (mailaiT('att.noSubject') || '（无主题）'))}</b><small>${esc(item.from_name || item.from_addr || (mailaiT('att.unknownSender') || '未知发件人'))} · ${fmtDate(item.date || item.created_at)}</small></span>
    <span class="dashboard-attention-action">${mailaiT('dash.viewEvidence') || '查看证据'}<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10h12m-5-5 5 5-5 5"/></svg></span>
  </button>`).join('');
}

function setTopMenuLabel(id, label) {
  const button = document.getElementById(id);
  const labelNode = button?.querySelector('.top-menu-label');
  const source = mailaiCopySource(label);
  if (labelNode) mailaiBindUI(labelNode, 'textContent', () => mailaiText(source));
  else if (button) mailaiBindUI(button, 'textContent', () => mailaiText(source));
}

function showDashboard() {
  closeAssistant();
  hideSystemView(true);
  hideRulesView(false);
  document.querySelector('.layout').classList.add('hidden');
  document.getElementById('dashboard-view').classList.remove('hidden');
  globalThis.MailAIState?.set('ui', {view:'dashboard'});
  setTopMenuLabel('btn-dashboard', mailaiT('nav.backToMailList') || '返回邮件列表');
  mailaiBindUI(document.getElementById('btn-dashboard'), "title", () => (mailaiT('dash.backTitle') || '返回邮件列表'));
  loadDashboard(_dashboardDays);
}

function hideDashboard() {
  document.getElementById('dashboard-view').classList.add('hidden');
  document.querySelector('.layout').classList.remove('hidden');
  globalThis.MailAIState?.set('ui', {view:'mailbox'});
  setTopMenuLabel('btn-dashboard', mailaiT('security.dashboard') || '安全看板');
  mailaiBindUI(document.getElementById('btn-dashboard'), "title", () => (mailaiT('dash.openTitle') || '查看安全看板'));
}

// ===== 筛选与排序 =====
function applyFilters({silent = false, paged = false} = {}) {
  updateFilterSummary();
  window.mailaiMailboxRail?.sync();
  if (!paged && window.mailaiMailboxStore?.filterChanged()) return;
  renderMailSearchStatus();
  document.getElementById('list-footer').classList.toggle('hidden', Boolean(specialMailbox || currentFilter.search));
  for (const id of ['filter-priority','filter-domain']) document.getElementById(id).closest('label, fieldset')?.classList.toggle('hidden', Boolean(specialMailbox));
  mailaiBindUI(document.getElementById('global-search'), "placeholder", () => (currentFilter.status === 'trash' ? (mailaiT('search.trash') || '搜索已删除邮件的主题、发件人、摘要…') : specialMailbox === 'sent' ? (mailaiT('search.sent') || '搜索当前已发送邮件…') : specialMailbox === 'drafts' ? (mailaiT('search.drafts') || '搜索当前草稿…') : currentServerFolder ? (mailaiT('search.folder') || '搜索当前文件夹或姓名拼音…') : (mailaiT('search.all') || '搜索主题、发件人、正文或姓名拼音…')));
  document.querySelector('#list-sort option[value="score-desc"]').disabled = Boolean(specialMailbox);
  if (specialMailbox && currentFilter.sort === 'score-desc') { currentFilter.sort = 'date-desc'; document.getElementById('list-sort').value = 'date-desc'; }
  document.getElementById('filter-unread').closest('label').classList.toggle('hidden', Boolean(specialMailbox));
  if (specialMailbox) { currentFilter.unread = false; document.getElementById('filter-unread').checked = false; }
  if (!currentFilter.search) document.getElementById('search-error').classList.add('hidden');
  const scope = document.getElementById('search-scope');
  scope.textContent = currentMailboxScopeLabel().replace(/内$/, '');
  mailaiBindUI(scope, "title", () => (mailaiTemplate`搜索范围：${currentMailboxScopeLabel()}，仅搜索已同步到本机的邮件`));
  document.getElementById('mail-tag-group').hidden = Boolean(specialMailbox);
  if (specialMailbox) {
    for (const verdict of ['phishing','suspicious','clean','unreviewed']) {
      const badge = document.getElementById('count-' + verdict);
      if (badge) { badge.textContent = '0'; mailaiBindUI(badge, "title", () => (mailaiTemplate`${currentMailboxScopeLabel()}暂不提供风险分类`)); }
    }
    updateFacetScopeLabels();
    document.getElementById('category-nav').innerHTML = "<small><span data-i18n=\"ui.17a632f05fec\">当前文件夹不提供 AI 分类</span></small>";
    renderSpecialMailbox({silent});
    return;
  }
  let list = [...(currentFilter.search && searchResults !== null ? searchResults : allEmails)];
  const retained = resolveUnreadReadingRow(list);
  if (!paged) list = window.mailaiProductivityFilter?.(list) || list;

  // 全局搜索返回完整历史；仍要遵守用户当前选择的时间范围。
  const mailTs = globalThis.mailaiMailTimestamp || (item => Date.parse(item?.date || item?.created_at || '') || 0);
  if (currentFilter.days !== 9999) {
    const cutoff = Date.now() - currentFilter.days * 86400000;
    list = list.filter(e => { const received = mailTs(e); return received > 0 && received >= cutoff; });
  }

  if (currentFilter.status === 'trash' && currentFilter.search && searchResults === null) {
    const terms = currentFilter.search.toLowerCase().split(/\s+/).filter(Boolean);
    list = list.filter(e => terms.every(term => [e.subject,e.from_addr,e.from_name,e.summary,e.snippet].join(' ').toLowerCase().includes(term)));
  }
  if (currentFilter.status === 'favorites') list = list.filter(e => e.is_favorite);
  else if (currentFilter.status) list = list.filter(e => e.status === currentFilter.status);
  if (currentFilter.priority) list = list.filter(e => e.priority === currentFilter.priority);
  if (currentFilter.domain) list = list.filter(e => getDomain(e.from_addr) === currentFilter.domain);
  if (currentFilter.unread) list = list.filter(e => !e.is_read && !e._kind && e.direction !== 'outgoing');
  if (currentFilter.attachments) list = list.filter(e => e.attachments && e.attachments.length > 0);
  if (currentFilter.search && searchResults === null) {
    const q = currentFilter.search.toLowerCase();
    list = list.filter(e => (e.subject || '').toLowerCase().includes(q) || (e.from_addr || '').toLowerCase().includes(q) || (e.body_text || '').toLowerCase().includes(q));
  }

  // AI 分类是一个分面：统计必须遵守其他筛选条件，但不先套用分类自身，
  // 这样选中某一分类后，用户仍可看到并切换到同一筛选范围内的其他分类。
  window.mailaiRenderMailTags?.(list.filter(e => (!currentFilter.verdict || mailVerdictKey(e) === currentFilter.verdict) &&
    (!currentFilter.category || (e.category || '未分类') === currentFilter.category)));
  list = list.filter(e => window.mailaiMatchMailTags?.(e) !== false);
  const riskRows = currentFilter.category ? list.filter(e => (e.category || '未分类') === currentFilter.category) : list;
  for (const verdict of ['phishing','suspicious','clean','unreviewed']) {
    const badge = document.getElementById('count-' + verdict);
    if (badge) {
      badge.textContent = riskRows.filter(e => mailVerdictKey(e) === verdict).length;
      mailaiBindUI(badge, "title", () => (mailaiTemplate`${currentMailboxScopeLabel()}、当前其他条件下的邮件数量`));
    }
  }
  if (currentFilter.verdict) list = list.filter(e => mailVerdictKey(e) === currentFilter.verdict);
  renderCategoryNav(list);
  if (currentFilter.category) list = list.filter(e => (e.category || '未分类') === currentFilter.category);
  const count = list.length, retainedRead = retained?.is_read ? retained : null;
  if (retainedRead) list.push(retainedRead);
  list.sort((a, b) => currentFilter.sort === 'date-desc' ? mailTs(b) - mailTs(a) : currentFilter.sort === 'date-asc' ? mailTs(a) - mailTs(b) : currentFilter.sort === 'score-desc' ? (b.score || 0) - (a.score || 0) : 0);

  renderEmailList(list, {silent, retainedRead});
  updateListTitle(count);
}

function updateListTitle(count) {
  mailaiBindUI(document.getElementById('list-title'), 'textContent', () => {
    let title = currentServerFolder && serverFolderForRole('spam')?.name === currentServerFolder
      ? mailaiText('垃圾邮件') : currentServerFolder && serverFolderForRole('quarantine')?.name === currentServerFolder
        ? (mailaiT('side.quarantine') || '隔离区') : (currentServerFolder || (mailaiT('side.all') || '全部邮件'));
    if (currentServerFolder && currentServerFolder === serverFolderForRole('trash')?.name) title = mailaiT('side.trash') || '已删除';
    if (unifiedMailbox) title = mailaiT('list.allInboxes') || '所有收件箱';
    else if (currentFilter.status === 'local_archive') title = mailaiT('list.localArchive') || '本地归档';
    else if (currentFilter.status === 'favorites') title = mailaiT('side.favorites') || '我的收藏';
    else if (currentFilter.status === 'inbox') title = mailaiT('side.inbox') || '收件箱';
    else if (currentFilter.status === 'quarantine') title = mailaiT('side.quarantine') || '隔离区';
    else if (currentFilter.status === 'spam') title = mailaiT('side.spam') || '垃圾邮件';
    else if (currentFilter.status === 'trash') title = mailaiT('side.trash') || '已删除';
    const riskTitle = {phishing:mailaiT('risk.phishing') || '钓鱼邮件', suspicious:mailaiT('risk.suspicious') || '可疑邮件', clean:mailaiT('risk.clean') || '正常邮件', unreviewed:mailaiT('risk.unreviewed') || '待分析'}[currentFilter.verdict];
    if (riskTitle) title += ` · ${riskTitle}`;
    if (currentFilter.mailTags?.length) title += ` · ${currentFilter.mailTags.join(currentFilter.mailTagMode === 'all' ? ' + ' : ' / ')}`;
    if (currentFilter.category) title += ` · ${mailCategoryLabel(currentFilter.category)}`;
    return typeof window !== 'undefined' ? window.mailaiProductivityTitle?.(title) || title : title;
  });
  const serverCounts = serverMailboxCounts();
  const totalKey = currentFilter.status || (!currentFilter.verdict && !currentFilter.category ? 'all' : '');
  const selectedServerMailbox = currentServerFolder
    ? mailboxFolders.find(folder => folder.name === currentServerFolder) : null;
  const serverTotal = unifiedMailbox ? 0 : selectedServerMailbox
    ? Number(selectedServerMailbox.messages || 0)
    : totalKey ? Number(serverCounts?.[totalKey] || 0) : 0;
  const hasFacet = Boolean(currentFilter.mailTags?.length || currentFilter.verdict || currentFilter.category || currentFilter.priority ||
    currentFilter.domain || currentFilter.attachments || currentFilter.unread || currentFilter.search || currentFilter.days !== 9999);
  const countNode = document.getElementById('list-count');
  const countUnit = mailaiT('list.countMail') || ' 封';
  countNode.textContent = count + countUnit;
  if (currentFilter.search) renderMailSearchStatus(count);
  mailaiBindUI(countNode, "title", () => (serverTotal > count && hasFacet
    ? (mailaiT('list.countScopedTitle') || '当前筛选结果 {count} 封；邮箱范围共 {total} 封').replace('{count}', count).replace('{total}', serverTotal)
    : ''));
  const fetchHint = document.getElementById('fetch-hint');
  if (fetchHint) {
    mailaiBindUI(fetchHint, "textContent", () => (serverTotal > count && !hasFacet
      ? (mailaiT('list.loadedRange') || '已载入 {count} 封，共 {total} 封').replace('{count}', count).replace('{total}', serverTotal)
      : (!hasFacet && count ? (mailaiT('list.loadedCount') || '已载入 {count} 封').replace('{count}', count) : '')));
  }
}

function specialMailboxRows() {
  const source = currentFilter.search && searchResults !== null ? searchResults : specialMailbox === 'drafts' ? savedDrafts : sentMessages;
  if (specialMailbox === 'drafts') return source.map(d => ({
    ...d, _kind:'draft', date:d.updated_at, get from_name() { return mailaiText('草稿'); }, from_addr:d.to_addr || mailaiText('尚未填写收件人'),
    direction:'outgoing', get direction_label() { return mailaiText('发给'); }, counterpart_addr:d.to_addr || mailaiText('尚未填写收件人'),
    summary:d._search_summary ? d.summary : (d.body_html || '').replace(/<[^>]+>/g, ' '), score:0, verdict:'clean', status:'draft',
  }));
  return source.map(s => ({
    ...s, _kind:'sent', is_read:1, date:s.sent_at || s.created_at,
    from_name:s.status === 'queued' ? (s.scheduled ? mailaiText('定时发送') : mailaiText('等待发送')) : s.status === 'sending' ? mailaiText('发送中') : s.status === 'unknown' ? mailaiText('待确认') : s.status === 'failed' ? mailaiText('发送失败') : mailaiText('已发送'),
    from_addr:s.to_addr || s.cc_addr || s.bcc_addr,
    direction:'outgoing', get direction_label() { return mailaiText('发给'); }, counterpart_name:s.counterpart_name || '',
    counterpart_addr:s.counterpart_addr || s.to_addr || s.cc_addr || s.bcc_addr,
    counterpart_count:s.counterpart_count || (String([s.to_addr,s.cc_addr,s.bcc_addr].filter(Boolean).join(', ')).match(/@/g) || []).length,
    summary:s._search_summary ? s.summary : (s.body_html || '').replace(/<[^>]+>/g, ' '), score:0, verdict:'clean', status:s.status,
  }));
}

function renderSpecialMailbox({silent = false} = {}) {
  let rows = specialMailboxRows();
  const query = (currentFilter.search || '').toLowerCase();
  if (query && searchResults === null) rows = rows.filter(row => [row.subject,row.to_addr,row.cc_addr,row.bcc_addr,row.counterpart_name,Object.values(row.recipient_names || {}).join(' '),row.summary].some(value => String(value || '').toLowerCase().includes(query)));
  const mailTs = typeof window !== 'undefined' && window.mailaiMailTimestamp ? window.mailaiMailTimestamp : (item => Date.parse(item?.date || item?.created_at || '') || 0);
  if (currentFilter.days !== 9999) rows = rows.filter(row => mailTs(row) >= Date.now() - currentFilter.days * 86400000);
  if (currentFilter.attachments) rows = rows.filter(row => row.attachments?.length);
  rows.sort((a,b) => (currentFilter.sort === 'date-asc' ? 1 : -1) * (mailTs(a) - mailTs(b)));
  renderEmailList(rows, {silent});
  mailaiBindUI(document.getElementById('list-title'), "textContent", () => (specialMailbox === 'drafts' ? (mailaiT('side.drafts') || '草稿箱') : (mailaiT('side.sent') || '已发送')));
  mailaiBindUI(document.getElementById('list-count'), "textContent", () => (rows.length + (specialMailbox === 'drafts' ? (mailaiT('list.countDraft') || ' 封草稿') : (mailaiT('list.countMail') || ' 封'))));
  if (query) renderMailSearchStatus(rows.length);
}

// ===== 渲染邮件列表 =====
function renderEmailList(emails, {silent = false, retainedRead = null} = {}) {
  emails = groupMailListRows(emails, retainedRead);
  const container = document.getElementById('email-list');
  renderedEmailIds = emails.filter(item => specialMailbox === 'sent'
    ? !item._outbox && ['sent','accepted','failed'].includes(item.status) && Number.isSafeInteger(Number(item.id)) && Number(item.id) !== 0
    : !item._kind).map(item => Number(item.id));
  const selectableIds = new Set(renderedEmailIds);
  const visibleEmails = emails.slice(0, mailRenderLimit);
  const pendingSelection = reconcileReadingPane(emails);
  const visibleIds = new Set(renderedEmailIds);
  selectedMailIds.forEach(id => { if (!visibleIds.has(Number(id))) selectedMailIds.delete(id); });
  const signature = mailListSignature(emails);
  if (silent && signature === emailListRenderSignature) {
    syncRenderedReadStates(container, visibleEmails);
    updateBulkToolbar();
    return;
  }
  const scrollTop = silent ? container.scrollTop : 0;
  const focused = silent ? document.activeElement?.closest?.('#email-list .email-item') : null;
  const focusedId = focused?.dataset.id || '';
  const focusedAccountId = focused?.dataset.accountId || '';
  container.classList.toggle('silent-refresh', silent);
  emailListRenderSignature = signature;
  if (!emails.length && currentFilter.search && mailSearchState.revision === searchRevision && mailSearchState.phase === 'loading') {
    container.innerHTML = "<div class=\"email-empty\"><div class=\"empty-text\"><span data-i18n=\"ui.ec18026a6ac6\">正在搜索，请稍候…</span></div></div>"; updateBulkToolbar(); return;
  }
  if (!emails.length && currentFilter.search && mailSearchState.revision === searchRevision && mailSearchState.phase === 'error') {
    container.innerHTML = '<div class="email-empty"><div class="empty-text"><strong data-i18n="search.failed">搜索未完成</strong><small data-i18n="search.failedHelp">请重试；本次结果尚不能判断是否有匹配的邮件。</small></div><div class="search-empty-actions"><button type="button" data-search-recover="retry" data-i18n="search.retry">重试搜索</button></div></div>';
    updateBulkToolbar(); return;
  }
  if (!emails.length && currentFilter.search && mailSearchState.revision === searchRevision && mailSearchState.projection) {
    container.innerHTML = '<div class="email-empty"><div class="empty-text"><strong data-i18n="search.noResults">没有符合这些条件的邮件</strong><small data-i18n="searchLoop.emptyListHelp">可以移除筛选条件，或在小邮里继续调整。</small></div></div>';
    updateBulkToolbar(); return;
  }
  if (!emails.length) {
    container.innerHTML = `<div class="email-empty">
      <div class="empty-icon empty-mail-icon" aria-hidden="true"><svg viewBox="0 0 64 64"><rect x="10" y="16" width="44" height="34" rx="10"/><path d="m14 22 18 14 18-14M17 46l10-9M47 46l-10-9"/><path class="empty-mail-spark" d="M49 9v6M46 12h6"/></svg></div>
      <div class="empty-text"><strong>${currentFilter.search ? mailaiText('没有找到匹配的邮件') : mailaiText('这里暂时没有邮件')}</strong><small>${currentFilter.search ? mailaiTemplate`已在${esc(currentMailboxScopeLabel())}搜索“${esc(currentFilter.search)}”` : mailaiText('可以调整筛选条件或切换文件夹')}</small></div>
      ${currentFilter.search ? '<p class="search-empty-help" data-i18n="search.quickAdvice">试试姓名、邮箱或主题中的关键词；也可以扩大范围继续查找。</p>' : ''}
      <div class="search-empty-actions">${currentFilter.search?'<button type="button" data-search-recover="edit" data-i18n="searchLoop.editQuery">修改关键词</button>':'<button type="button" data-search-recover="clear" data-i18n="ui.b2f09a6bba8d">清除搜索和筛选</button>'}${!unifiedMailbox && (specialMailbox || currentServerFolder || currentFilter.status) ? "<button type=\"button\" data-search-recover=\"broaden\"><span data-i18n=\"ui.1e62738ff5c6\">搜索当前账号全部邮件</span></button>" : ''}</div>
      ${currentFilter.search ? `<div class="search-empty-ai"><b data-i18n="searchLoop.entryTitle">记得大概内容，也可以继续找</b><p data-i18n="searchLoop.entryHelp">小邮会理解你的描述，再找相关邮件。原问题会自动带入。</p><button type="button" data-search-recover="assistant" data-i18n="searchLoop.entryButton">让小邮帮我找</button><small>${esc(mailaiText(MAILAI_UI_COPY['searchLoop.entryScope'][0]).replace('{0}',activeMailAccount()?.user || mailaiText('当前邮箱')))}</small></div>` : ''}
    </div>`;
    updateBulkToolbar();
    if (silent) container.scrollTop = scrollTop;
    return;
  }

  // 完整年月日作为身份，避免不同年份的同月同日被合并。
  const groups = new Map();
  visibleEmails.forEach(e => {
    const group = mailDateGroup(e.date || e.created_at || '');
    if (!groups.has(group.key)) groups.set(group.key, {label:group.label, items:[]});
    groups.get(group.key).items.push(e);
  });

  const selectionPlate = silent && container.querySelector('.selection-glass-plate');
  container.innerHTML = mailTableHeader() + [...groups.values()].map(group => {
    const items = group.items;
    return `
      <div class="email-group">
        <div class="group-header">
          <span class="group-title">${esc(group.label)}</span>
          <span class="group-count">${items.length}${items.some(item => item._conversationCount) ? mailaiText(' 组') : mailaiT('list.countMail') || ' 封'}</span>
        </div>
        ${items.map((e, i) => renderEmailItem(e, i)).join('')}
      </div>
    `;
  }).join('') + (emails.length > visibleEmails.length ? `
    <button type="button" class="email-render-more" data-render-more-mail>
      ${mailaiT('list.showMore') || '显示更多'} <small>${(mailaiT('list.showMoreCount') || '还有 {n} 封').replace('{n}', emails.length - visibleEmails.length)}</small>
    </button>` : '');

  if (selectionPlate) container.appendChild(selectionPlate);
  if (pendingSelection) syncSelectedEmailVisual(pendingSelection.id, pendingSelection);
  const parseRowId = raw => { const n = Number(raw); return raw !== '' && !Number.isNaN(n) ? n : String(raw); };
  container.querySelectorAll('.email-item').forEach(item => {
    item.addEventListener('click', event => {
      const cancelOutboxBtn = event?.target?.closest?.('[data-cancel-outbox]');
      if (cancelOutboxBtn) { event.stopPropagation(); void cancelSentOutboxItem(cancelOutboxBtn.dataset.cancelOutbox, cancelOutboxBtn); return; }
      const id = specialMailbox ? parseRowId(item.dataset.id) : Number(item.dataset.id);
      if (specialMailbox === 'sent' && bulkOperationActive) return;
      if (canSelectMailboxMail() && (event.metaKey || event.ctrlKey || event.shiftKey)) {
        event.preventDefault(); if (!selectableIds.has(id)) return;
        if (event.shiftKey) selectMailRange(id, event.metaKey || event.ctrlKey); else toggleMailSelection(id); return;
      }
      if (selectedMailIds.size || mailSelectionExplicit) clearMailSelection();
      if (canSelectMailboxMail()) selectionAnchorId = selectableIds.has(id) ? id : null;
      specialMailbox ? selectSpecialMessage(id) : unifiedMailbox ? selectUnifiedEmail(id, item.dataset.accountId) : selectEmail(id);
    });
    item.addEventListener('contextmenu', event => {
      const id = Number(item.dataset.id);
      if (!canSelectMailboxMail() || !selectableIds.has(id) || bulkOperationActive) return;
      event.preventDefault();
      if (!selectedMailIds.has(id)) { if (!(event.metaKey || event.ctrlKey)) selectedMailIds.clear(); selectedMailIds.add(id); selectionAnchorId = id; bulkStackFocusId = id; syncBulkSelectionVisuals(); }
      showMailContextMenu(event.clientX, event.clientY, id);
    });
  });
  container.querySelector('[data-render-more-mail]')?.addEventListener('click', () => {
    mailRenderLimit += 240;
    if (window.mailaiMailboxStore?.supports()) window.mailaiMailboxStore.rendered(); else applyFilters();
  });
  if (silent) {
    container.scrollTop = scrollTop;
    if (focusedId) container.querySelector(`.email-item[data-id="${CSS.escape(focusedId)}"][data-account-id="${CSS.escape(focusedAccountId)}"]`)?.focus({preventScroll:true});
  }
  syncBulkSelectionVisuals();
}

function shouldShowMailDirection() {
  if (currentFilter.status === 'inbox') return false;
  if (specialMailbox === 'sent' || specialMailbox === 'drafts') return false;
  if (!currentServerFolder) return true;
  return !['inbox', 'sent', 'drafts'].some(role =>
    serverFolderForRole(role)?.name === currentServerFolder
  );
}

// 后端 LLM 分类结果以固定中文枚举入库（见 app/llm/prompts.py），
// 英文界面在这里映射为译文；不在表内的自定义值原样展示。
function mailCategoryLabel(c) {
  const keys = {'项目工作':'cat.work','会议安排':'cat.meeting','审批流程':'cat.approval','系统通知':'cat.system','外部客户':'cat.client','人事行政':'cat.hr','订阅推送':'cat.subscription','个人':'cat.personal','其他':'cat.other'};
  return (keys[c] && mailaiT(keys[c])) || c;
}
function mailPriorityLabel(p) {
  const keys = {'高':'prio.high','中':'prio.medium','低':'prio.low'};
  return (keys[p] && mailaiT(keys[p])) || `${p}优先级`;
}

function renderSearchPreview(email) {
  const match = currentFilter.search && email.search_match;
  if (!match) return esc((String(email.summary ?? '').trim() || String(email.snippet ?? '').trim()).slice(0, 120));
  const labels = {get subject() { return mailaiText('主题匹配'); },get from_addr() { return mailaiText('发件人匹配'); },get from_name() { return mailaiText('发件人匹配'); },get summary() { return mailaiText('摘要匹配'); },get snippet() { return mailaiText('内容匹配'); },get body_text() { return mailaiText('正文匹配'); },get category() { return mailaiText('分类匹配'); },get semantic() { return mailaiText('相关邮件'); }};
  const text = String(match.text || '');
  const terms = currentFilter.search.toLowerCase().split(/\s+/).filter(Boolean);
  if (match.highlight) terms.push(String(match.highlight).toLowerCase());
  // Escape each fragment before adding markup, including content from email HTML.
  let output = '', position = 0;
  const lower = text.toLowerCase();
  while (position < text.length) {
    const found = terms.map(term => ({term, index:lower.indexOf(term, position)})).filter(hit => hit.index >= 0).sort((a,b) => a.index-b.index || b.term.length-a.term.length)[0];
    if (!found) { output += esc(text.slice(position)); break; }
    output += esc(text.slice(position, found.index)) + '<mark>' + esc(text.slice(found.index, found.index + found.term.length)) + '</mark>';
    position = found.index + found.term.length;
  }
  return `<span class="search-match-label">${labels[match.field] || mailaiText('内容匹配')}${match.pinyin ? mailaiText(' · 拼音') : ''}</span>${output}`;
}

function renderEmailItem(e, idx = 0) {
  const risk = getRiskLabel(e.score, e.verdict, e);
  const subject = String(e.subject ?? '').trim() || mailaiText('（无主题）');
  const selected = selectedEmailId !== null && String(selectedEmailId) === String(e.id) && (!selectedEmailAccountId || e._account_id === selectedEmailAccountId) ? 'selected' : '';
  const bulkSelected = selectedMailIds.has(Number(e.id)) ? 'bulk-selected' : '';
  const hasAtt = e.attachments && e.attachments.length > 0;
  const outgoing = e.direction === 'outgoing';
  // “已读/未读”只描述收到的邮件。服务端有时会给已发送文件夹返回
  // 未设置 Seen 的记录，不能据此把用户自己发出的邮件画成未读。
  const unread = !e._kind && !outgoing && !e.is_read;
  const counterpartyAddr = e.counterpart_addr || (outgoing ? e.to_addr || e.cc_addr || e.bcc_addr : e.from_addr) || '';
  const counterparty = e.counterpart_name || (outgoing ? counterpartyAddr : e.from_name || counterpartyAddr) || (outgoing ? mailaiText('尚未填写收件人') : mailaiText('未知联系人'));
  const directionBadge = outgoing
    ? "<span class=\"mail-direction-label\"><span data-i18n=\"ui.c7378a8741ff\">发给</span></span>" : '';
  const moreRecipients = outgoing && Number(e.counterpart_count || 0) > 1
    ? `<span class="recipient-more"><span data-i18n="ui.97521ee87be0">等 ${Number(e.counterpart_count)} 人</span></span>` : '';
  if (document.body.dataset.mailListView === 'table') return renderMailTableItem(e, {selected, bulkSelected, risk, unread, hasAtt, outgoing});
  const date=mailCardDate(e.date || e.created_at);
  const sentBadgeClass = ['failed','unknown'].includes(e.status) ? 'high' : ['queued','sending'].includes(e.status) ? 'warn' : 'normal';
  const sentBadgeLabel = e.status === 'queued'
    ? (e.scheduled ? mailaiText('定时发送') : mailaiText('发送中'))
    : ({get failed() { return mailaiText('失败'); },get unknown() { return mailaiText('待确认'); },get sending() { return mailaiText('发送中'); },get sent() { return mailaiText('已发送'); },get accepted() { return mailaiText('已接受'); }})[e.status] || mailaiText('待确认');
  return `
    <div class="email-item ${selected} ${bulkSelected} ${e.status} ${outgoing ? 'outgoing-mail' : ''} ${unread ? 'unread' : ''} risk-${risk.class}" data-id="${esc(String(e.id))}" data-account-id="${esc(e._account_id || '')}" data-read-state="${outgoing ? 'not-applicable' : unread ? 'unread' : 'read'}" tabindex="0" aria-selected="${bulkSelected ? 'true' : 'false'}"${selected ? ' aria-current="true"' : ''} style="animation-delay:${Math.min(idx, 12) * 0.035}s">
      ${mailSenderAvatar(counterparty,counterpartyAddr)}
      <div class="email-row-top">
        <div class="email-sender">
          ${unread ? "<span class=\"unread-marker\" title=\"未读邮件\" aria-label=\"未读\" data-i18n-title=\"ui.ef3356ba548c\" data-i18n-aria=\"ui.4d0680f9efae\"></span>" : ''}
          ${directionBadge}
          <span class="sender-name" title="${esc(counterpartyAddr || counterparty)}">${esc(counterparty)}</span>
          ${moreRecipients}
        </div>
        <div class="email-meta">
          <span class="mail-state-icons">${e.is_favorite ? "<span class=\"mail-state-star\" title=\"已收藏\" data-i18n-title=\"ui.471dd4d7f869\">★</span>" : ''}${e.is_starred ? "<span class=\"mail-state-star\" title=\"已加星标\" data-i18n-title=\"ui.0cd7bd093269\">★</span>" : ''}</span>
          ${e._kind === 'draft' ? "<span class=\"risk-badge normal\"><span data-i18n=\"ui.2a2fd29bd27a\">草稿</span></span>" : e._kind === 'sent' ? `<span class="risk-badge ${sentBadgeClass}">${sentBadgeLabel}</span>` : `<span class="risk-badge ${risk.class}">${risk.class === 'danger' ? '<i class="risk-alert-dot" aria-hidden="true">!</i>' : ''}${risk.text}${risk.class === 'muted' ? '' : ` ${e.score}`}</span>`}${e.pending_action ? `<span class="tag">${e.pending_action === 'trash_local' ? mailaiText('已在本地删除') : e.pending_error ? mailaiText('后台重试中') : e.pending_action === 'trash' ? mailaiText('待同步删除 · 可取消') : mailaiText('正在同步删除')}</span>` : ''}
          ${hasAtt ? `<span class="mail-list-attachment tag-attachment" title="${esc(mailaiT('list.tagAttachment') || '附件')}" aria-label="${esc(mailaiT('list.tagAttachment') || '附件')}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m7 10 5-5a3 3 0 0 1 4 4l-7 7a4.5 4.5 0 0 1-6-6l7-7m-5 9 7-7"/></svg></span>` : ''}
          <time class="email-date" ${date.iso?`datetime="${date.iso}"`:''} title="${esc(date.title)}">${esc(date.text)}</time>
        </div>
      </div>
      <div class="email-subject">${esc(subject)}</div>
      <div class="email-preview ${currentFilter.search && e.search_match ? 'search-match-preview' : ''}">${renderSearchPreview(e)}</div>
      <div class="email-tags">
        ${e._kind === 'sent' && e._outbox && e.status === 'queued' && e.outbox_token ? `<button type="button" class="tag sent-inline-undo" data-cancel-outbox="${esc(e.outbox_token)}"><span data-i18n="ui.dd8e7a3dcc88">${esc(mailaiText('撤销发送'))}</span></button>` : ''}
        ${e._kind === 'sent' && e._outbox && e.status === 'queued' && e.scheduled && e.due_at ? `<span class="tag">${esc(fmtDate(e.due_at))}</span>` : ''}
        ${e.is_local_archive && e.folder?.startsWith('LOCAL_IMPORT/') ? `<span class="tag mail-import-origin" title="本地归档 / ${esc(e.folder.slice('LOCAL_IMPORT/'.length))}" data-i18n-title="ui.5b919f20e24b"><span data-i18n="ui.d8b9213d566b">归档 / ${esc(e.folder.slice('LOCAL_IMPORT/'.length))}</span></span>` : ''}
        ${typeof window !== 'undefined' ? window.mailaiProductivityTags?.(e) || '' : ''}
        ${unifiedMailbox && e._account_user ? `<span class="mail-account-tag" title="所属邮箱 ${esc(e._account_user)}" data-i18n-title="ui.49e516857c90">${esc(e._account_user)}</span>` : ''}
        ${typeof window !== 'undefined' ? window.mailaiMailTagChips?.(e, 3) || '' : ''}
        ${e.category ? `<span class="tag mail-category">${esc(mailCategoryLabel(e.category))}</span>` : ''}
        ${e.priority ? `<span class="tag mail-priority tag-priority-${e.priority}">${esc(mailPriorityLabel(e.priority))}</span>` : ''}
        ${e.status === 'quarantine' ? "<span class=\"tag tag-danger\"><span data-i18n=\"ui.0603e9908fa2\">已隔离</span></span>" : ''}
        ${e.status === 'spam' ? "<span class=\"tag tag-warn\"><span data-i18n=\"ui.73c996531fe0\">垃圾邮件</span></span>" : ''}
        ${e.status === 'inbox' && needsRiskAttention(e) && e.recommended_status === 'quarantine' ? "<span class=\"tag tag-danger\"><span data-i18n=\"ui.87c999a1a97b\">待确认隔离</span></span>" : ''}
        ${e.status === 'inbox' && needsRiskAttention(e) && e.recommended_status === 'spam' ? "<span class=\"tag tag-warn\"><span data-i18n=\"ui.720aa801f6a9\">待确认垃圾</span></span>" : ''}
      </div>
    </div>
  `;
}

// ===== 阅读区 =====
function renderMailOutputButtons(reference) {
  const attributes = reference
    ? `data-mail-output-id="${Number(reference.id)}" data-mail-output-source="${reference.source === 'sent' ? 'sent' : 'email'}" data-mail-output-account="${esc(reference.accountId || '')}"`
    : '';
  return `<button type="button" data-mail-output="print" ${attributes}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 8V3h10v5M7 17H4a1 1 0 0 1-1-1v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1h-3M17 11h.01"/><path class="hover-icon-part" d="M7 14h10v7H7z"/></svg>
      <span data-i18n="mailOutput.print">${esc(mailaiText('打印邮件'))}</span>
    </button><button type="button" data-mail-output="share" ${attributes}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m9 10 6-4M9 14l6 4"/></svg>
      <span data-i18n="mailOutput.share">${esc(mailaiText('分享邮件'))}</span>
    </button>`;
}

function renderReadingMoreActions(actions) {
  return `<details class="reading-more-actions">
    <summary aria-label="更多邮件操作" data-i18n-aria="ui.e8ee3628b5cc">
      <svg class="reading-more-symbol" viewBox="0 0 20 20" aria-hidden="true"><g stroke-width="3"><path d="M4 10h.01"/><path d="M10 10h.01"/><path d="M16 10h.01"/></g></svg>
      <span><span data-i18n="ui.38844b135cf7">更多</span></span>
      <svg class="reading-more-chevron" viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 7.5 4.5 4.5 4.5-4.5"/></svg>
    </summary>
    <div class="reading-more-panel">${actions}</div>
  </details>`;
}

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

async function selectSpecialMessage(id, suppliedRow = null) {  const kind = specialMailbox;
  let row = suppliedRow || (currentFilter.search && searchResults?.find(x => String(x.id) === String(id))) || (kind === 'drafts' ? savedDrafts.find(x => String(x.id) === String(id)) : sentMessages.find(x => String(x.id) === String(id)));
  if (!row) return;
  if ((!row._remote || row._search_summary) && !suppliedRow) {
    const requestAccount = activeMailAccount()?.id, navigation = mailboxNavigationRevision;
    try {
      const detailPath = row._outbox
        ? `/api/mail/outbox/${encodeURIComponent(row.outbox_token)}`
        : row._remote ? `/api/emails/${row.remote_email_id}`
        : kind === 'drafts' ? `/api/drafts/${id}` : `/api/mail/sent/${id}`;
      const full = await api(detailPath, {accountId:requestAccount});
      if (kind !== specialMailbox || requestAccount !== activeMailAccount()?.id || navigation !== mailboxNavigationRevision) return;
      if (row._outbox && full.status === 'sent' && full.sent_record_id) {
        if (typeof refreshSentMailboxView === 'function') await refreshSentMailboxView(requestAccount);
        return selectSpecialMessage(full.sent_record_id);
      }
      if (row._outbox && full.status === 'canceled') {
        if (typeof refreshSentMailboxView === 'function') await refreshSentMailboxView(requestAccount, {token:row.outbox_token, nextStatus:'canceled'});
        toast(mailaiText('已撤销发送，内容保留在草稿箱'), 'success');
        return;
      }
      row = {...row,...full,id,remote_email_id:row.remote_email_id,_remote:row._remote,_outbox:row._outbox,outbox_token:row.outbox_token};
    } catch (error) {
      toast(mailaiText('加载邮件详情失败：') + mailaiSystemMessage(error.message), 'error');
      return;
    }
  }
  readingLoadRevision += 1;
  readingTransition?.cancel();
  readingLoadController?.abort();
  readingLoadController = null;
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

function clearMailSelection() {
  if (bulkOperationActive) return;
  mailSelectionExplicit = false;
  selectedMailIds.clear();
  selectionAnchorId = null;
  bulkStackFocusId = null;
  syncBulkSelectionVisuals();
}

function toggleMailSelection(id) {
  if (bulkOperationActive) return;
  // A normal click is the initial selection. Seed it only once per selection
  // session; an explicitly emptied selection must remain empty.
  const initial = selectionAnchorId ?? Number(selectedEmailId);
  if (!mailSelectionExplicit && !selectedMailIds.size &&
      renderedEmailIds.includes(initial) &&
      (!selectedEmailAccountId || selectedEmailAccountId === activeMailAccount()?.id)) {
    selectedMailIds.add(initial);
  }
  mailSelectionExplicit = true;
  if (selectedMailIds.has(id)) selectedMailIds.delete(id);
  else selectedMailIds.add(id);
  selectionAnchorId = id;
  bulkStackFocusId = id;
  syncBulkSelectionVisuals();
}

function selectMailRange(id, additive = false) {
  if (bulkOperationActive) return;
  const end = renderedEmailIds.indexOf(Number(id));
  let start = renderedEmailIds.indexOf(Number(selectionAnchorId));
  if (end < 0) return;
  if (start < 0) { start = end; selectionAnchorId = id; }
  if (!additive) selectedMailIds.clear();
  const [from, to] = start <= end ? [start, end] : [end, start];
  renderedEmailIds.slice(from, to + 1).forEach(mailId => selectedMailIds.add(mailId));
  if (selectionAnchorId === null) selectionAnchorId = id;
  bulkStackFocusId = id;
  syncBulkSelectionVisuals();
}

function selectAllVisibleMail() {
  if (unifiedMailbox) return toast(mailaiText('请先选择左侧的具体邮箱，再批量处理邮件'), 'warn');
  if (bulkOperationActive || !canSelectMailboxMail() || !renderedEmailIds.length) return;
  renderedEmailIds.forEach(id => selectedMailIds.add(id));
  selectionAnchorId = renderedEmailIds[0];
  bulkStackFocusId = renderedEmailIds[0];
  syncBulkSelectionVisuals();
}

function canSelectMailboxMail() {
  return !unifiedMailbox && (!specialMailbox || specialMailbox === 'sent');
}

function mailContextIcon(path) {
  return `<svg viewBox="0 0 20 20" aria-hidden="true">${path}</svg>`;
}

function hideMailContextMenu({restoreFocus=false}={}) {
  const menu = document.getElementById('mail-context-menu');
  if (!menu || menu.classList.contains('hidden')) return;
  menu.classList.add('hidden');
  menu.setAttribute('aria-hidden', 'true');
  let target=menu._returnFocus;
  const scope=menu._returnScope;
  if(restoreFocus&&!target?.isConnected&&scope?.accountId===(activeMailAccount()?.id||'')&&scope.unified===unifiedMailbox){
    target=[...document.querySelectorAll('#email-list .email-item')].find(row=>Number(row.dataset.id)===Number(menu.dataset.contextId)&&(row.dataset.accountId||'')===scope.rowAccount);
  }
  if(restoreFocus&&target?.isConnected)target.focus({preventScroll:true});
  menu._returnFocus=null;
  menu._returnScope=null;
}

function positionMailContextMenu(menu,x,y) {
  const scale=Number.parseFloat(getComputedStyle(document.body).zoom)||1;
  menu.style.left='0px';menu.style.top='0px';
  const rect=menu.getBoundingClientRect();
  menu.style.left=`${Math.max(8,Math.min(x,window.innerWidth-rect.width-8))/scale}px`;
  menu.style.top=`${Math.max(8,Math.min(y,window.innerHeight-rect.height-8))/scale}px`;
}

function positionMailFolderMenu(menu) {
  const group=menu.querySelector('.mail-context-folders'), trigger=menu.querySelector('[data-context-action=folders]');
  if (!group || group.classList.contains('hidden') || !trigger) return;
  const scale=Number.parseFloat(getComputedStyle(document.body).zoom)||1;
  const menuRect=menu.getBoundingClientRect(), triggerRect=trigger.getBoundingClientRect();
  group.style.maxHeight=`${Math.max(80,(window.innerHeight-16)/scale)}px`;
  const groupRect=group.getBoundingClientRect(), gap=4*scale;
  const left=menuRect.right+gap+groupRect.width<=window.innerWidth-8 ? menuRect.right+gap : Math.max(8,menuRect.left-gap-groupRect.width);
  const top=Math.max(8,Math.min(triggerRect.top,window.innerHeight-groupRect.height-8));
  group.style.left=`${(left-menuRect.left)/scale}px`;
  group.style.top=`${(top-menuRect.top)/scale}px`;
}

function ensureMailContextMenu() {
  let menu = document.getElementById('mail-context-menu');
  if (menu) return menu;
  menu = document.createElement('div');
  menu.id = 'mail-context-menu';
  menu.className = 'mail-context-menu hidden';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-hidden', 'true');
  document.body.appendChild(menu);
  let folderCloseTimer;
  const folders=(open,focus=false)=>{
    clearTimeout(folderCloseTimer);
    const group=menu.querySelector('.mail-context-folders'),trigger=menu.querySelector('[data-context-action=folders]');
    if(!group||trigger?.disabled)return;
    group.classList.toggle('hidden',!open);trigger.setAttribute('aria-expanded',String(open));
    if(open) positionMailFolderMenu(menu);
    if(focus)(open?group.querySelector('button:not(:disabled)'):trigger)?.focus();
  };
  menu.addEventListener('pointerover',event=>{
    if(event.pointerType==='touch')return;
    if(event.target.closest('[data-context-action=folders]')) folders(true);
    else if(event.target.closest('.mail-context-folders')) clearTimeout(folderCloseTimer);
    else if(event.target.closest('[role=menuitem]')) { clearTimeout(folderCloseTimer); folderCloseTimer=setTimeout(()=>folders(false),250); }
  });
  menu.addEventListener('pointerleave',event=>{
    if(event.pointerType!=='touch') { clearTimeout(folderCloseTimer); folderCloseTimer=setTimeout(()=>folders(false),250); }
  });
  menu.addEventListener('pointerenter',()=>clearTimeout(folderCloseTimer));
  menu.addEventListener('scroll',()=>positionMailFolderMenu(menu),true);
  menu.addEventListener('keydown',event=>{
    if(event.isComposing||event.keyCode===229||event.ctrlKey||event.metaKey||event.altKey)return;
    const inFolders=Boolean(event.target.closest('.mail-context-folders'));
    if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation();
      if(inFolders||menu.querySelector('[data-context-action=folders]')?.getAttribute('aria-expanded')==='true')folders(false,true);else hideMailContextMenu({restoreFocus:true});return;
    }
    if(event.key==='Tab'){hideMailContextMenu({restoreFocus:true});return;}
    if(event.key==='ArrowRight'&&event.target.matches('[data-context-action=folders]')){event.preventDefault();folders(true,true);return;}
    if(event.key==='ArrowLeft'&&inFolders){event.preventDefault();folders(false,true);return;}
    if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
    const buttons=[...menu.querySelectorAll('[role=menuitem]:not(:disabled)')].filter(button=>button.getClientRects().length);
    const index=buttons.indexOf(document.activeElement),next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;
    event.preventDefault();event.stopPropagation();buttons[next]?.focus();
  });
  menu.addEventListener('click', async event => {
    const folderButton = event.target.closest('[data-context-folder]');
    if (folderButton) {
      const folder = folderButton.dataset.contextFolder;
      hideMailContextMenu();
      await runBulkAction('move', folder);
      return;
    }
    const button = event.target.closest('[data-context-action]');
    if (!button) return;
    const action = button.dataset.contextAction;
    const id = Number(menu.dataset.contextId);
    if (action === 'folders') {
      const closed=menu.querySelector('.mail-context-folders')?.classList.contains('hidden');
      folders(event.detail && matchMedia('(hover: hover)').matches ? true : closed);
      button.focus({preventScroll:true});
      return;
    }
    hideMailContextMenu();
    if (action === 'open') { await (specialMailbox === 'sent' ? selectSpecialMessage(id) : selectEmail(id)); return; }
    if (['reply', 'reply_all', 'forward'].includes(action)) {
      await selectEmail(id);
      await composeFromEmail(action);
      return;
    }
    if (action === 'select-all') { selectAllVisibleMail(); return; }
    if (action === 'clear') { clearMailSelection(); return; }
    await runBulkAction(action);
  });
  return menu;
}

function localMailSelection() {
  const rows = [...selectedMailIds].map(id => allEmails.find(row => Number(row.id) === Number(id)));
  return {any:rows.some(row => row?.is_local_archive), all:rows.length > 0 && rows.every(row => row?.is_local_archive)};
}

function availableMailMoveFolders() {
  const local = localMailSelection();
  if (local.all) return [{name:'__local_sent__', label:mailaiText('已发送（仅本机）')}, {name:'__local_inbox__', label:mailaiText('收件箱（仅本机）')}, {name:'__local_archive__', label:mailaiText('本地归档')}];
  if (local.any) return [];
  return mailboxFolders.filter(folder => folder.selectable !== false);
}

function renderMailMoveFolders() {
  const select = document.getElementById('bulk-folder');
  if (!select) return;
  const html = `<option value="">${mailaiText('移动到…')}</option>` + availableMailMoveFolders().map(folder => `<option value="${esc(folder.name)}">${esc(folder.label || folder.name)}</option>`).join('');
  if (select._optionsHtml !== html) { select.innerHTML = html; select._optionsHtml = html; }
}

function showMailContextMenu(x, y, id) {
  const menu = ensureMailContextMenu();
  const sentView = specialMailbox === 'sent';
  const row = allEmails.find(item => Number(item.id) === Number(id)) || {};
  const count = selectedMailIds.size;
  const localSelection = Boolean(row.is_local_archive) || [...selectedMailIds].some(selected => allEmails.find(item => Number(item.id) === Number(selected))?.is_local_archive);
  const inTrash = currentFilter.status === 'trash' || row.status === 'trash';
  const pendingTrash = row.pending_action || (inTrash && [...selectedMailIds].some(id => allEmails.find(e => Number(e.id) === Number(id))?.pending_action));
  const folderOptions = availableMailMoveFolders().map(folder =>
    `<button type="button" role="menuitem" data-context-folder="${esc(folder.name)}">${mailContextIcon('<path d="M3.5 6h5l1.5 2h6.5v8h-13z"/>')}<span>${esc(folder.label || folder.name)}</span></button>`
  ).join('');
  const readStateActions = count > 1
    ? `<button type="button" role="menuitem" data-context-action="read">${mailContextIcon('<path d="M3.5 5.5h13v9h-13zM4.5 7l5.5 4 5.5-4"/>')}<span><span data-i18n="ui.1b4bc8cfe06c">标记为已读</span></span></button>
       <button type="button" role="menuitem" data-context-action="unread">${mailContextIcon('<path d="M3.5 5.5h13v9h-13zM4.5 7l5.5 4 5.5-4M14.5 3.5h2"/>')}<span><span data-i18n="ui.2312be9fcfa0">标记为未读</span></span></button>`
    : `<button type="button" role="menuitem" data-context-action="${row.is_read ? 'unread' : 'read'}">${mailContextIcon('<path d="M3.5 5.5h13v9h-13zM4.5 7l5.5 4 5.5-4"/>')}<span>${row.is_read ? mailaiText('标记为未读') : mailaiText('标记为已读')}</span></button>`;
  menu.dataset.contextId = id;
  menu._returnFocus=document.querySelector(`#email-list .email-item[data-id="${Number(id)}"]`);
  menu._returnScope={accountId:activeMailAccount()?.id||'',unified:unifiedMailbox,rowAccount:menu._returnFocus?.dataset.accountId||''};
  const list=document.getElementById('email-list');
  menu._listScrollTop=list.scrollTop;menu._listScrollLeft=list.scrollLeft;
  menu.innerHTML = sentView ? `
    <div class="mail-context-summary">${count > 1 ? mailaiTemplate`已选 ${count} 封邮件` : mailaiText('邮件操作')}</div>
    ${count === 1 ? `<button type="button" role="menuitem" data-context-action="open">${mailContextIcon('<path d="M3.5 5.5h13v9h-13zM5 7l5 4 5-4"/>')}<span><span data-i18n="ui.5507fbd6970f">打开邮件</span></span><kbd>↵</kbd></button>` : ''}
    <button type="button" class="danger" role="menuitem" data-context-action="trash">${mailContextIcon('<path d="M4 6h12M7 6V4h6v2M6 8l.7 8h6.6l.7-8M8.5 9.5v4M11.5 9.5v4"/>')}<span><span data-i18n="ui.0beae53e661c">移入已删除</span></span></button>
    <div class="mail-context-separator"></div>
    <button type="button" role="menuitem" data-context-action="select-all">${mailContextIcon('<path d="M4 4h12v12H4zM7 10l2 2 4-4"/>')}<span><span data-i18n="ui.70b25d866a2e">全选当前列表</span></span><kbd>⌘A</kbd></button>
    ${count > 1 ? `<button type="button" role="menuitem" data-context-action="clear">${mailContextIcon('<path d="m6 6 8 8M14 6l-8 8"/>')}<span><span data-i18n="ui.74966e20df2e">取消选择</span></span><kbd>Esc</kbd></button>` : ''}` : `
    <div class="mail-context-summary">${count > 1 ? mailaiTemplate`已选 ${count} 封邮件` : mailaiText('邮件操作')}<small>${localSelection ? mailaiText('本地邮件仅在本机整理，不上传服务器；请与服务器邮件分开选择') : count > 1 ? mailaiText('以下操作将应用到所选邮件') : mailaiText('右键快捷操作')}</small></div>
    ${count === 1 ? `
      <button type="button" role="menuitem" data-context-action="open">${mailContextIcon('<path d="M3.5 5.5h13v9h-13zM5 7l5 4 5-4"/>')}<span><span data-i18n="ui.5507fbd6970f">打开邮件</span></span><kbd>↵</kbd></button>
      <button type="button" role="menuitem" data-context-action="reply">${mailContextIcon('<path d="M8 5 3.5 9 8 13M4 9h6c3.5 0 5.5 1.8 6.5 5"/>')}<span><span data-i18n="ui.cf945e21ddef">回复</span></span></button>
      <button type="button" role="menuitem" data-context-action="reply_all">${mailContextIcon('<path d="m9 5-4 4 4 4M5 9h5c3.5 0 5.5 1.8 6.5 5M5.5 5 2 8.2l2 1.7"/>')}<span><span data-i18n="ui.6053deabe328">回复全部</span></span></button>
      <button type="button" role="menuitem" data-context-action="forward">${mailContextIcon('<path d="m12 5 4.5 4-4.5 4M16 9h-6c-3.5 0-5.5 1.8-6.5 5"/>')}<span><span data-i18n="ui.02107ba378e2">转发</span></span></button>
      <div class="mail-context-separator"></div>` : ''}
    ${inTrash ? `<button type="button" role="menuitem" ${pendingTrash ? 'data-context-action="cancel_trash"' : `data-context-folder="${esc(serverFolderForRole('inbox')?.name || 'INBOX')}"`}><span>${row.pending_action === 'trash_local' ? mailaiText('恢复本地邮件') : pendingTrash ? mailaiText('取消删除（恢复原位置）') : mailaiText('恢复到收件箱')}</span></button>` : ''}
    ${readStateActions}
    <button type="button" role="menuitem" data-context-action="star" ${localSelection ? mailaiText('disabled title="星标需要同步服务器，本地归档请使用收藏"') : ''}>${mailContextIcon('<path d="m10 3 2.1 4.2 4.7.7-3.4 3.3.8 4.7-4.2-2.2-4.2 2.2.8-4.7-3.4-3.3 4.7-.7z"/>')}<span><span data-i18n="ui.e817525bedb9">添加星标</span></span></button>
    <div class="mail-context-separator"></div>
    <button type="button" role="menuitem" data-context-action="folders" aria-expanded="false" aria-controls="mail-context-folders" ${localSelection && !localMailSelection().all ? 'disabled' : ''}>${mailContextIcon('<path d="M3.5 6h5l1.5 2h6.5v8h-13z"/>')}<span><span data-i18n="ui.711c5507708d">移动到文件夹</span></span><b>›</b></button>
    <div id="mail-context-folders" class="mail-context-folders hidden" role="group" aria-label="${esc(mailaiText('移动到文件夹'))}">${folderOptions || "<small><span data-i18n=\"ui.aefd65f9a2a4\">暂无可用文件夹</span></small>"}</div>
    ${!inTrash ? `<button type="button" class="danger" role="menuitem" data-context-action="trash">${mailContextIcon('<path d="M4 6h12M7 6V4h6v2M6 8l.7 8h6.6l.7-8M8.5 9.5v4M11.5 9.5v4"/>')}<span><span data-i18n="ui.0beae53e661c">移入已删除</span></span></button>` : "<button type=\"button\" class=\"danger\" role=\"menuitem\" data-context-action=\"purge\"><span><span data-i18n=\"ui.4ee7d3299549\">彻底删除…</span></span></button>"}
    <div class="mail-context-separator"></div>
    <button type="button" role="menuitem" data-context-action="select-all">${mailContextIcon('<path d="M4 4h12v12H4zM7 10l2 2 4-4"/>')}<span><span data-i18n="ui.70b25d866a2e">全选当前列表</span></span><kbd>⌘A</kbd></button>
    ${count > 1 ? `<button type="button" role="menuitem" data-context-action="clear">${mailContextIcon('<path d="m6 6 8 8M14 6l-8 8"/>')}<span><span data-i18n="ui.74966e20df2e">取消选择</span></span><kbd>Esc</kbd></button>` : ''}`;
  const group=menu.querySelector('.mail-context-folders');
  const items=document.createElement('div');items.className='mail-context-items';
  while(menu.firstChild) items.appendChild(menu.firstChild);
  menu.append(items);
  if (group) menu.append(group);
  menu.classList.remove('hidden');
  menu.setAttribute('aria-hidden', 'false');
  positionMailContextMenu(menu,x,y);
  menu.querySelector('button')?.focus();
}

function updateBulkToolbar() {
  const toolbar = document.getElementById('bulk-toolbar');
  const sentView = specialMailbox === 'sent';
  const localSelection = !sentView && [...selectedMailIds].some(id => allEmails.find(item => Number(item.id) === Number(id))?.is_local_archive);
  if (!sentView) renderMailMoveFolders();
  for (const control of toolbar.querySelectorAll('[data-bulk-action="read"], [data-bulk-action="unread"], [data-bulk-action="star"], [data-bulk-mail-tags], #bulk-folder')) {
    control.classList.toggle('hidden', sentView);
  }
  for (const control of [toolbar.querySelector('[data-bulk-action="star"]'), document.getElementById('bulk-folder')]) {
    if (!control) continue;
    control.disabled = bulkOperationActive || (localSelection && (control.id !== 'bulk-folder' || !localMailSelection().all));
    mailaiBindUI(control, "title", () => (localSelection ? (control.id === 'bulk-folder' && localMailSelection().all ? mailaiText('仅在 MailAI 本地整理，不上传服务器') : mailaiText('请分别选择本地邮件和服务器邮件；本地邮件可使用收藏')) : control.id === 'bulk-folder' ? mailaiText('移动所选邮件') : ''));
  }
  const trashView = currentFilter.status === 'trash' && !unifiedMailbox && !specialMailbox;
  toolbar.querySelector('[data-bulk-action="purge"]')?.classList.toggle('hidden', !trashView);
  document.getElementById('btn-empty-trash')?.classList.toggle('hidden', !trashView);
  const trash = toolbar.querySelector('[data-bulk-action="trash"]');
  trash?.classList.toggle('hidden', !sentView && currentFilter.status === 'trash');
  if (trash) trash.disabled = bulkOperationActive || (sentView && !selectedMailIds.size);
  toolbar.classList.toggle('hidden', (!selectedMailIds.size && !mailSelectionExplicit && !bulkOperationActive) || !canSelectMailboxMail());
  if (!bulkOperationActive) mailaiBindUI(document.getElementById('bulk-count'), "textContent", () => (mailaiTemplate`已选 ${selectedMailIds.size} 封`));
  document.querySelector('.list-pane')?.classList.toggle('selection-active', (!!selectedMailIds.size || mailSelectionExplicit) && canSelectMailboxMail());
  syncReadingSelectionStack();
}

function setBulkOperationState(active, label = '', count = selectedMailIds.size) {
  bulkOperationActive = active;
  const toolbar = document.getElementById('bulk-toolbar');
  toolbar.classList.toggle('busy', active);
  toolbar.setAttribute('aria-busy', active ? 'true' : 'false');
  toolbar.querySelectorAll('button, select').forEach(control => { control.disabled = active; });
  if (active) {
    toolbar.classList.remove('hidden');
    mailaiBindUI(document.getElementById('bulk-count'), "textContent", () => (mailaiTemplate`${label} ${count} 封…`));
  } else {
    updateBulkToolbar();
  }
}

function localSentRemovalMessage(count) {
  return mailaiTemplate`已从本机移除 ${count} 封，可撤销`;
}

async function runBulkAction(action, target = '') {
  if (action === 'purge') return purgeTrash(false);
  if (unifiedMailbox) return toast(mailaiText('请先选择具体邮箱，再批量处理邮件'), 'warn');
  if (bulkOperationActive || !selectedMailIds.size) return;
  const sentView = specialMailbox === 'sent';
  if (specialMailbox && !(sentView && action === 'trash')) return;
  if (!sentView && action === 'trash' && (currentFilter.status === 'trash' || [...selectedMailIds].some(id => allEmails.find(e => Number(e.id) === Number(id))?.status === 'trash'))) return toast(mailaiText('邮件已在已删除中，请使用恢复操作'), 'warn');
  const localMove = action === 'move' && localMailSelection().all;
  const targetLabel = action === 'move' ? (availableMailMoveFolders().find(folder => folder.name === target)?.label || target) : target;
  const payload = {ids:[...selectedMailIds], action:action === 'unread' ? 'read' : action,
                   value:action === 'unread' ? false : true, target};
  const count = selectedMailIds.size;
  const actionLabel = action === 'read' ? mailaiText('正在标为已读') : action === 'unread' ? mailaiText('正在标为未读') :
    action === 'star' ? mailaiText('正在添加星标') : action === 'trash' ? mailaiText('正在移入垃圾箱') : mailaiTemplate`正在移动到“${targetLabel}”`;
  setBulkOperationState(true, actionLabel, count);
  const accountId = activeMailAccount()?.id;
  const undoCollector = [];
  const result = {completed:0, localRemoved:0, failed:[], removed:[]};
  let undoPublished = false;
  const publishUndo = () => {
    if (undoPublished || !undoCollector.length) return;
    undoPublished = true;
    offerUndo(undoCollector.map(({token, at}) => ({token, at})), accountId,
      {...undoCollector[0].details, label:result.localRemoved ? mailaiText('删除邮件') : undoCollector[0].details.label,
        count:undoCollector.reduce((sum, item) => sum + item.details.count, 0)});
  };
  try {
    for (let start = 0; start < payload.ids.length; start += 100) {
      const batch = payload.ids.slice(start, start + 100);
      setBulkOperationState(true, `${actionLabel} · ${start}/${count}`, count);
      try {
        const part = await api(sentView ? '/api/mail/sent/bulk-trash' : '/api/emails/bulk', {accountId, undoCollector, method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(sentView ? {ids:batch} : {...payload, ids:batch})});
        result.completed += part.completed; result.failed.push(...part.failed);
        if (sentView) {
          result.localRemoved += part.local_removed || 0;
          const failedIds = new Set(part.failed.map(item => Number(item.id)));
          result.removed.push(...batch.filter(id => !failedIds.has(id)));
        }
        if (action === 'read' || action === 'unread') {
          const failedIds = new Set((part.failed || []).map(item => Number(item.id)));
          for (const id of batch) {
            if (!failedIds.has(Number(id))) setLocalEmailReadState(id, accountId, action === 'read');
          }
        }
      } catch (error) { result.failed.push(...batch.map(id => ({id, error:error.message}))); }
    }
    publishUndo();
    const movedToTrash = result.completed - result.localRemoved;
    const completedText = action === 'trash'
      ? [
        movedToTrash || !result.localRemoved ? mailaiTemplate`已移入已删除 ${movedToTrash} 封，可在那里取消删除；稍后同步服务器` : '',
        result.localRemoved ? localSentRemovalMessage(result.localRemoved) : '',
      ].filter(Boolean).join(' · ')
      : action === 'read' || action === 'unread'
        ? mailaiTemplate`已标记 ${result.completed} 封邮件，服务器将在后台同步`
        : action === 'move' ? (localMove ? mailaiTemplate`已在本机移动 ${result.completed} 封邮件，未上传服务器` : mailaiTemplate`服务器已移动 ${result.completed} 封邮件，本地状态已更新`) : mailaiTemplate`已处理 ${result.completed} 封邮件`;
    toast(`${completedText}${result.failed.length ? mailaiTemplate`，失败 ${result.failed.length} 封` : ''}`, result.failed.length ? 'warn' : 'success');
    selectedMailIds = new Set(result.failed.map(item => item.id));
    mailSelectionExplicit = !!selectedMailIds.size;
    selectionAnchorId = null;
    syncBulkSelectionVisuals();
    if (sentView) removeTrashedSentRows(result.removed, accountId);
    await loadData(sentView ? {silent:true, requireFresh:true} : undefined); if (!sentView && result.completed > 0 && typeof refreshMailboxAccountSummaries === 'function') void refreshMailboxAccountSummaries().catch(() => {});
    if (result.failed.length && typeof showOperationFailures === 'function') showOperationFailures(result.failed, async () => {
      if (activeMailAccount()?.id !== accountId || (sentView && specialMailbox !== 'sent')) {
        await openAccountMailbox(accountId, sentView ? 'sent' : 'inbox');
        if (activeMailAccount()?.id !== accountId || (sentView && specialMailbox !== 'sent')) return;
      }
      selectedMailIds = new Set(result.failed.map(item => item.id));
      return runBulkAction(payload.action === 'read' && payload.value === false ? 'unread' : payload.action, target);
    });
  } catch (err) {
    toast(mailaiText('批量操作失败：') + mailaiSystemMessage(err.message), 'error');
  } finally {
    publishUndo();
    setBulkOperationState(false);
  }
}

async function purgeTrash(empty) {
  if (unifiedMailbox || specialMailbox || currentFilter.status !== 'trash' || bulkOperationActive) return;
  const accountId = activeMailAccount()?.id;
  const ids = [...selectedMailIds];
  if (!empty && !ids.length) return;
  const button = document.getElementById('btn-empty-trash');
  button.disabled = true;
  setBulkOperationState(true, mailaiText('正在核对已删除邮件'), ids.length);
  try {
    const request = (path, body) => api(`/api/trash/purge/${path}`, {
      accountId, method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
    });
    const preview = await request('preview', {ids, empty});
    if (!preview.count) return toast(mailaiText('没有可删除的本地邮件；受保护的邮件暂时保留'), 'info');
    if (activeMailAccount()?.id !== accountId) return;
    const scope = empty ? mailaiText('当前邮箱本地已删除邮件（包括未展示的本地记录，不受搜索条件限制；不包含仅存在于服务器的邮件）') : mailaiText('选中的本地已删除邮件');
    if (!window.confirm(mailaiTemplate`${empty ? mailaiText('清空本地已删除') : mailaiText('彻底删除所选邮件')}？\n\n邮箱：${preview.account}\n范围：${scope}\n数量：${preview.count} 封${preview.skipped ? mailaiTemplate`\n另有 ${preview.skipped} 封正在处理，暂时保留` : ''}\n\n本地邮件和原文将删除，无法撤销。服务器删除将在后台尽力同步；失败不影响本地使用，远端可能仍保留邮件。`)) return;
    setBulkOperationState(true, mailaiText('正在删除本地邮件'), preview.count);
    const result = await request('execute', {token:preview.token, confirmed:true});
    toast(mailaiTemplate`本地已删除 ${result.completed} 封${result.pending ? mailaiText('，服务器待同步') : ''}${result.blocked ? mailaiText('；部分远端邮件仍可能保留') : ''}${result.cleanup_pending ? mailaiText('；部分原文文件待清理') : ''}${result.errors.length ? '；' + result.errors.join('；') : ''}`, result.errors.length || result.cleanup_pending ? 'warn' : 'success');
    if (typeof refreshTaskCenter === 'function') refreshTaskCenter({lightweight:true});
    if (activeMailAccount()?.id === accountId) {
      selectedMailIds.clear(); mailSelectionExplicit = false; selectionAnchorId = null;
      resetReadingPane();
      await loadData();
    }
  } catch (error) { toast(mailaiText('彻底删除未完成：') + mailaiSystemMessage(error.message), 'error'); }
  finally { button.disabled = false; setBulkOperationState(false); }
}

function readSyncKey(id, accountId) {
  return `${accountId || 'default'}:${Number(id)}`;
}

let mailReadMutationSeq = 0;
const localReadMutations = new Map();
const MAX_LOCAL_READ_MUTATIONS = 500;

function recordLocalReadMutation(id, accountId, isRead) {
  const key = readSyncKey(id, accountId);
  localReadMutations.delete(key);
  localReadMutations.set(key, { accountId, value: isRead ? 1 : 0, seq: ++mailReadMutationSeq });
  if (localReadMutations.size > MAX_LOCAL_READ_MUTATIONS) {
    localReadMutations.delete(localReadMutations.keys().next().value);
  }
}

window.mailaiReadMutationSeq = () => mailReadMutationSeq;

window.mailaiReadMutationFor = (id, accountId = '', sinceSeq = 0) => {
  const m = localReadMutations.get(readSyncKey(id, accountId));
  return m && m.seq > sinceSeq ? m : null;
};

window.mailaiPreserveLocalReadState = (rows, ownerId = '', sinceSeq = 0) => {
  if (!Array.isArray(rows) || !rows.length) return rows;
  const fallbackOwner = ownerId || activeMailAccount()?.id || '';
  for (const row of rows) {
    if (!row || row.id == null) continue;
    const key = readSyncKey(row.id, row._account_id || fallbackOwner);
    if (readSyncJobs.has(key)) {
      row.is_read = 1;
      continue;
    }
    const mutation = localReadMutations.get(key);
    if (mutation && mutation.seq > sinceSeq) {
      row.is_read = mutation.value;
    }
  }
  return rows;
};

function setLocalEmailReadState(id, accountId, isRead) {
  recordLocalReadMutation(id, accountId, isRead);
  const activeAccountId = activeMailAccount()?.id || '';
  const stillInAccount = activeAccountId === accountId;
  const matchesMail = item => Number(item.id) === Number(id) &&
    (item._account_id ? item._account_id === accountId : stillInAccount);
  const local = allEmails.find(matchesMail);
  const searchRows = searchResults?.filter(matchesMail) || [];
  const selectedMatchesAccount = selectedEmailAccountId ? selectedEmailAccountId === accountId : stillInAccount;
  const detail = Number(selectedEmailId) === Number(id) && selectedMatchesAccount ? selectedEmailDetail : null;
  // A notification or source link can open a detail that isn't in the loaded list window.
  const previous = local || searchRows[0] || detail;
  const inboxChanged = previous?.status === 'inbox' && !previous.remote_missing && Boolean(previous.is_read) !== isRead;
  const value = isRead ? 1 : 0;
  for (const row of [local, detail, ...searchRows]) {
    if (row) row.is_read = value;
  }
  globalThis.mailaiDetailCache?.patch(id, accountId, {is_read: value});
  updateUnreadReadingState(id, accountId, isRead);
  if (!unifiedMailbox && !stillInAccount) return;
  paintEmailReadState(mailListItem(id, unifiedMailbox ? accountId : ''), isRead);
  if (inboxChanged && _systemConfig?.accounts) {
    const account = _systemConfig.accounts.find(item => item.id === accountId) ||
      (stillInAccount ? _systemConfig.accounts.find(item => item.active) : null);
    if (account) {
      const delta = isRead ? -1 : 1;
      account.unread = Math.max(0, Number(account.unread || 0) + delta);
      renderSidebarAccounts();
    }
  }
  if (currentFilter.unread) applyFilters({silent:true});
}

async function drainEmailReadSyncQueue() {
  if (readSyncRunning) return;
  readSyncRunning = true;
  let settled = false;
  try {
    while (readSyncQueue.length) {
      const job = readSyncQueue.shift();
      const key = readSyncKey(job.id, job.accountId);
      if (readSyncJobs.get(key)?.token !== job.token) continue;
      job.attempt += 1;
      try {
        await api(`/api/emails/${job.id}/read?value=true`, {method:'POST', accountId:job.accountId});
        readSyncJobs.delete(key);
        settled = true;
      } catch (error) {
        if (job.attempt < 3) {
          if (job.attempt === 1) toast(mailaiText('邮箱服务器暂时无法同步已读，将自动重试'), 'warn');
          job.timer = setTimeout(() => {
            job.timer = null;
            readSyncQueue.push(job);
            void drainEmailReadSyncQueue();
          }, job.attempt * 5000);
          continue;
        }
        readSyncJobs.delete(key);
        setLocalEmailReadState(job.id, job.accountId, false);
        settled = true;
        toast(mailaiText('已读状态同步失败，网络恢复后重新打开该邮件即可重试'), 'error');
      }
    }
  } finally {
    readSyncRunning = false;
    if (readSyncQueue.length) void drainEmailReadSyncQueue();
    // The local database can also contain mail that arrived after the last sidebar refresh.
    if (settled) void refreshMailboxAccountSummaries().catch(() => { mailboxConfigCheckedAt = 0; });
  }
}

function queueEmailReadSync(id, accountId) {
  const key = readSyncKey(id, accountId);
  if (readSyncJobs.has(key)) {
    setLocalEmailReadState(id, accountId, true);
    return readSyncJobs.get(key);
  }
  const job = {id:Number(id), accountId, attempt:0, timer:null, token:++readSyncSequence};
  readSyncJobs.set(key, job);
  setLocalEmailReadState(job.id, accountId, true);
  readSyncQueue.push(job);
  void drainEmailReadSyncQueue();
  return job;
}

function requestWasAborted(error, controller) {
  return Boolean(controller?.signal.aborted || error?.name === 'AbortError' ||
    /fetch is aborted|aborted/i.test(String(error?.message || '')));
}

// Start fetching immediately; short local reads never flash a skeleton between messages.
function beginReadingTransition(revision) {
  readingTransition?.cancel();
  removeSecurityFlyout();
  const content = document.getElementById('reading-content');
  const empty = document.getElementById('reading-empty');
  const pane = document.querySelector('.reading-pane');
  const preserve = !content.classList.contains('hidden') &&
    Boolean(content.querySelector('.reading-header,.special-mail-detail'));
  let timer;
  const state = {
    cancel() {
      clearTimeout(timer);
      content.inert = false;
      content.removeAttribute('aria-busy');
      if (readingTransition === state) readingTransition = null;
    },
    finish(render) {
      if (readingTransition !== state || revision !== readingLoadRevision) return;
      clearTimeout(timer);
      render();
      content.inert = false;
      content.removeAttribute('aria-busy');
      content.classList.remove('hidden');
      empty.classList.add('hidden');
      pane.scrollTop = 0;
    }
  };
  readingTransition = state;
  content.setAttribute('aria-busy','true');
  content.inert = true;
  if (!preserve) { content.classList.add('hidden'); empty.classList.remove('hidden'); }
  timer = setTimeout(() => {
    if (revision !== readingLoadRevision) { state.cancel(); return; }
    if (readingTransition !== state) return;
    content.innerHTML = `<div class="reading-loading-skeleton" style="padding:22px">${skeletonRows(3)}</div>`;
    content.classList.remove('hidden');
    empty.classList.add('hidden');
    pane.scrollTop = 0;
  }, 160);
  return state;
}

async function selectEmail(id, options = {}) {
  if (!options.sourceVisit) window.mailaiSourceVisit?.finish();
  window.mailaiAssistantSearch?.clearReader();
  const animateArrival = selectedEmailId !== id || selectedEmailAccountId !== (options.accountId || '');
  const requestRevision = ++readingLoadRevision;
  const requestAccountId = options.accountId || activeMailAccount()?.id || '';
  const readSeqAtStart = typeof window !== 'undefined' ? (window.mailaiReadMutationSeq?.() || 0) : 0;
  readingLoadController?.abort();
  const controller = new AbortController();
  readingLoadController = controller;
  selectedEmailId = id;
  selectedEmailAccountId = options.accountId || '';
  selectedEmailDetail = null;
  syncSelectedEmailVisual(id, options);
  // A click is the user's read intent. Queue it before loading the detail so
  // rapid navigation cannot cancel the read action with the previous request.
  const matchesClick = item => Number(item.id) === Number(id) &&
    (!item._account_id || item._account_id === requestAccountId);
  const clickedRow = (currentFilter.search && searchResults?.find(matchesClick)) || allEmails.find(matchesClick);
  updateUnreadReadingSelection(clickedRow, requestAccountId, animateArrival);
  if (clickedRow && !clickedRow.is_read) queueEmailReadSync(id, requestAccountId);
  const readingPane = document.querySelector('.reading-pane');
  showReadingPane(readingPane);
  const cached = !options.forceFresh ? window.mailaiDetailCache?.get(id, requestAccountId) : null;
  window.mailaiDetailCache?.cancelPrefetch?.(id, requestAccountId);
  const finishOpen = (raw, transition = null, fromCache = false) => {
    const e = {...raw};
    const readOverride = typeof window !== 'undefined' ? window.mailaiReadMutationFor?.(id, requestAccountId, fromCache ? 0 : readSeqAtStart) : null;
    if (readOverride) e.is_read = readOverride.value;
    selectedEmailDetail = e; window.mailOnboarding?.opened(); globalThis.mailaiPet?.openedEmail(id, requestAccountId);
    if (animateArrival) window.mailaiCompanionMotion?.wake();
    const mount = () => { renderReadingPane(e); options.onSourceReady?.(); };
    if (transition) transition.finish(mount);
    else {
      readingTransition?.cancel(); removeSecurityFlyout(); mount();
      const content = document.getElementById('reading-content');
      content.inert = false; content.removeAttribute('aria-busy'); content.classList.remove('hidden');
      document.getElementById('reading-empty').classList.add('hidden'); readingPane.scrollTop = 0;
    }
    if (!e.is_read && !(readOverride && !readOverride.value)) queueEmailReadSync(id, requestAccountId);
    window.mailaiDetailCache?.prefetchAdjacent(id, requestAccountId);
  };
  if (cached) { finishOpen(cached, null, true); if (readingLoadController === controller) readingLoadController = null; return; }
  const transition = beginReadingTransition(requestRevision);
  try {
    const inflight = !options.forceFresh ? window.mailaiDetailCache?.inflight(id, requestAccountId) : null;
    const raw = (inflight ? await inflight : null) || await api('/api/emails/' + id, {accountId:requestAccountId, signal:controller.signal});
    if (requestRevision !== readingLoadRevision || selectedEmailId !== id) return;
    window.mailaiDetailCache?.set(id, requestAccountId, raw);
    finishOpen(raw, transition);
  } catch (err) {
    if (requestWasAborted(err, controller)) return;
    if (requestRevision !== readingLoadRevision || selectedEmailId !== id) return;
    transition.finish(() => {
      document.getElementById('reading-content').innerHTML = `<div class="reading-error"><span data-i18n="ui.e86014babc04">加载失败：${esc(mailaiSystemMessage(err.message))}</span></div>`;
    });
  } finally {
    if (readingLoadController === controller) readingLoadController = null;
  }
}

function categoryIcon(category) {
  const c = String(category || '');
  let path;
  if (/项目|工作/.test(c)) path = '<path d="M3.5 6.5h13v9h-13zM7 6.5V4.2h6v2.3M3.5 10h13M8 10v1.5h4V10"/>';
  else if (/人事|行政/.test(c)) path = '<path d="M7.2 9a2.6 2.6 0 1 0 0-5.2A2.6 2.6 0 0 0 7.2 9ZM2.8 16c.3-3 2-4.6 4.4-4.6s4.1 1.6 4.4 4.6M13 7h4M15 5v4M13.2 12h3.6M13.2 15h3.6"/>';
  else if (/会议/.test(c)) path = '<path d="M4 5h12v10H4zM7 3.5v3M13 3.5v3M4 8h12M7 11h2M11 11h2"/>';
  else if (/系统|通知/.test(c)) path = '<path d="M5.2 8.2a4.8 4.8 0 0 1 9.6 0c0 4 1.5 4.4 1.5 5.4H3.7c0-1 1.5-1.4 1.5-5.4ZM8.2 16h3.6"/>';
  else if (/审批|流程/.test(c)) path = '<path d="M5 3.5h10v13H5zM8 3.5h4v2H8zM7.5 9.5l1.4 1.4 3.4-3.4M7.5 14h5"/>';
  else if (/客户|外部/.test(c)) path = '<path d="M6.5 9a2.6 2.6 0 1 0 0-5.2A2.6 2.6 0 0 0 6.5 9ZM2.5 16c.3-3 1.8-4.6 4-4.6s3.7 1.6 4 4.6M13.2 6.5h3.3M14.8 4.8v3.4M12.5 11.5h4v4h-4z"/>';
  else if (/订阅|推送/.test(c)) path = '<path d="M4 13.5A2.5 2.5 0 0 1 6.5 16M4 9a7 7 0 0 1 7 7M4 4.5A11.5 11.5 0 0 1 15.5 16"/>';
  else if (/未分类/.test(c)) path = '<path d="M3.5 6h5l1.5 2h6.5v8h-13zM3.5 6V4h5L10 6M10 11v2M10 15h.01"/>';
  else path = '<path d="M3.5 6h5l1.5 2h6.5v8h-13zM3.5 6V4h5L10 6"/>';
  return `<svg viewBox="0 0 20 20" aria-hidden="true">${path}</svg>`;
}

// ===== 规则中心 =====
let _rulesData = [];
let _ruleCategory = '全部';
let _allowlistData = [];
let _ruleScenarioData = [];

async function loadRules() {
  const data = await api('/api/rules');
  _rulesData = data.rules || [];
  _allowlistData = data.allowlist || [];
  _ruleScenarioData = data.categories || [];
  const t = data.thresholds || {};
  document.getElementById('threshold-review').value = t.review_score ?? 35;
  document.getElementById('threshold-quarantine').value = t.quarantine_score ?? 70;
  document.getElementById('threshold-spam').value = t.spam_score ?? 25;
  renderRuleTabs();
  renderRules();
  renderAllowlist();
  renderRuleScenarios();
}

function renderAllowlist() {
  const host = document.getElementById('allowlist-list');
  if (!host) return;
  host.innerHTML = _allowlistData.length ? _allowlistData.map(item => {
    const value = item.value || item.domain || item.email || '';
    const isAddress = item.kind === 'address';
    const readonly = item.readonly === true;
    return `
    <article class="allowlist-item ${item.enabled ? '' : 'disabled'} ${readonly ? 'readonly' : ''}" data-id="${esc(item.id)}" data-kind="${esc(item.kind || 'domain')}">
      <span class="allowlist-status" aria-hidden="true">${isAddress ? '@' : (item.enabled ? '✓' : '—')}</span>
      <div><b>${esc(value)}</b><small>${isAddress ? mailaiText('仅此邮箱') : mailaiText('整个域名及其子域名')} · ${esc(item.note || mailaiText('未填写备注'))}</small></div>
      ${readonly
        ? `<span class="allowlist-source" title="此项由系统配置提供，只能在对应配置中修改" data-i18n-title="ui.0064b3b262db">${esc(item.source || mailaiText('系统配置'))}</span>`
        : `<label class="switch" title="启用或停用该白名单" data-i18n-title="ui.9c65aaf552e3"><input class="allowlist-enabled" type="checkbox" ${item.enabled ? 'checked' : ''}><i></i></label>
           <button type="button" class="allowlist-delete" title="删除 ${esc(value)}" data-i18n-title="ui.2037b4fb4d85"><span data-i18n="ui.2f9daa828907">删除</span></button>`}
    </article>`;
  }).join('') : "<div class=\"allowlist-empty\"><span data-i18n=\"ui.682c45ba1f45\">尚未添加可信发件人。添加后，新收到的匹配邮件会减少常规误报。</span></div>";
}

async function saveAllowlistEntry(value, enabled = true, note = '', kind = 'domain') {
  const result = await api('/api/rules/allowlist', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({domain:value, kind, enabled, note})});
  const index = _allowlistData.findIndex(item => item.id === result.entry.id && item.kind === result.entry.kind);
  if (index >= 0) _allowlistData[index] = result.entry; else _allowlistData.push(result.entry);
  renderAllowlist();
  return result.entry;
}

// 规则名称/说明/命中条件来自后端中文目录（app/security/policy.py），
// 英文界面按规则编码映射译文；未收录的新规则回退原文。
const RULE_CATEGORY_KEYS = {'身份认证':'auth','发件身份':'identity','链接链路':'links','附件载荷':'attachments','社工话术':'social','行为画像':'behavior','会话变化':'thread','视觉内容':'visual','垃圾营销':'spam'};
function ruleCategoryLabel(name) { const k = RULE_CATEGORY_KEYS[name]; return (k && mailaiT('ruleCat.' + k)) || name; }
function ruleName(r) { return mailaiT('rule.name.' + r.code) || r.name; }
function ruleDesc(r) { return mailaiT('rule.desc.' + r.code) || r.description; }
function ruleTrigger(r) { return mailaiT('rule.trigger.' + r.code) || r.trigger || r.description; }
function ruleScenarioField(item, field) {
  const k = RULE_CATEGORY_KEYS[item.category];
  return (k && mailaiT(`ruleScenario.${field}.${k}`)) || item[field];
}

function renderRuleScenarios() {
  const host = document.getElementById('rule-scenario-grid');
  if (!host) return;
  const icons = {get '身份认证'() { return mailaiText('证'); },get '发件身份'() { return mailaiText('人'); },get '链接链路'() { return mailaiText('链'); },get '附件载荷'() { return mailaiText('附'); },get '社工话术'() { return mailaiText('话'); },get '行为画像'() { return mailaiText('习'); },get '视觉内容'() { return mailaiText('图'); },get '垃圾营销'() { return mailaiText('邮'); }};
  host.innerHTML = _ruleScenarioData.map(item => {
    const enabled = item.enabled_count > 0;
    const state = item.enabled_count === item.total ? (mailaiT('rules.allOn') || '全部开启') : (enabled ? (mailaiT('rules.partialOn') || '{on}/{total} 开启').replace('{on}', item.enabled_count).replace('{total}', item.total) : (mailaiT('rules.allOff') || '已关闭'));
    return `<article class="rule-scenario-card ${enabled ? '' : 'disabled'}" data-category="${esc(item.category)}">
      <div class="scenario-card-head"><span>${icons[item.category] || mailaiText('检')}</span><label class="switch" title="${(mailaiT('rules.toggleTitle') || '开启或关闭{name}').replace('{name}', esc(ruleScenarioField(item, 'title')))}"><input class="scenario-enabled" type="checkbox" ${enabled ? 'checked' : ''}><i></i></label></div>
      <h4>${esc(ruleScenarioField(item, 'title'))}</h4><p>${esc(ruleScenarioField(item, 'description'))}</p><small>${esc(ruleScenarioField(item, 'example'))}</small>
      <div class="scenario-control"><label>${mailaiT('rules.sensitivity') || '提醒敏感度'}<select class="scenario-sensitivity" ${enabled ? '' : 'disabled'}><option value="relaxed" ${item.sensitivity === 'relaxed' ? 'selected' : ''}>${mailaiT('rules.sensRelaxed') || '宽松 · 少提醒'}</option><option value="balanced" ${item.sensitivity === 'balanced' ? 'selected' : ''}>${mailaiT('rules.sensBalanced') || '均衡 · 推荐'}</option><option value="strict" ${item.sensitivity === 'strict' ? 'selected' : ''}>${mailaiT('rules.sensStrict') || '严格 · 多提醒'}</option></select></label><em>${state}</em></div>
    </article>`;
  }).join('');
}

async function saveRuleScenario(card) {
  const category = card.dataset.category;
  const enabled = card.querySelector('.scenario-enabled').checked;
  const sensitivity = card.querySelector('.scenario-sensitivity').value;
  const result = await api(`/api/rules/categories/${encodeURIComponent(category)}`, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled, sensitivity})});
  (result.rules || []).forEach(updated => {
    const index = _rulesData.findIndex(item => item.code === updated.code);
    if (index >= 0) _rulesData[index] = updated;
  });
  _ruleScenarioData = result.categories || _ruleScenarioData;
  renderRuleScenarios(); renderRules();
  toast((mailaiT('rules.savedToast') || '{category}已{state}，敏感度为{sens}').replace('{category}', ruleCategoryLabel(category)).replace('{state}', enabled ? (mailaiT('rules.stateOn') || '开启') : (mailaiT('rules.stateOff') || '关闭')).replace('{sens}', {relaxed: mailaiT('rules.sensRelaxedShort') || '宽松', balanced: mailaiT('rules.sensBalancedShort') || '均衡', strict: mailaiT('rules.sensStrictShort') || '严格'}[sensitivity]), 'success');
}

function renderRuleTabs() {
  const categories = ['全部', ...new Set(_rulesData.map(r => r.category))];
  document.getElementById('rule-category-tabs').innerHTML = categories.map(c =>
    `<button class="rule-tab ${c === _ruleCategory ? 'active' : ''}" data-category="${esc(c)}">${esc(c === '全部' ? (mailaiT('rules.tabAll') || '全部') : ruleCategoryLabel(c))}</button>`
  ).join('');
}

function renderRules() {
  const query = document.getElementById('rule-search').value.trim().toLowerCase();
  const filtered = _rulesData.filter(r =>
    (_ruleCategory === '全部' || r.category === _ruleCategory) &&
    (!query || `${r.name} ${r.code} ${r.description} ${r.trigger || ''}`.toLowerCase().includes(query))
  );
  const enabled = _rulesData.filter(r => r.enabled).length;
  mailaiBindUI(document.getElementById('rule-summary'), "textContent", () => ((mailaiT('rules.enabledCount') || '{on}/{total} 条已启用').replace('{on}', enabled).replace('{total}', _rulesData.length)));
  document.getElementById('rules-grid').innerHTML = filtered.map(r => `
    <article class="rule-card ${r.enabled ? '' : 'disabled'}" data-code="${esc(r.code)}">
      <div class="rule-card-head">
        <span class="rule-category">${esc(ruleCategoryLabel(r.category))}</span>
        ${r.customized ? `<span class="rule-customized">${mailaiT('rules.customized') || '已自定义'}</span>` : ''}
        <button type="button" class="rule-help" aria-label="${(mailaiT('rules.helpAria') || '查看{name}的命中说明').replace('{name}', esc(ruleName(r)))}" aria-describedby="rule-detail-${esc(r.code)}">?</button>
        <div id="rule-detail-${esc(r.code)}" class="rule-detail-popover" role="tooltip">
          <strong>${mailaiT('rules.whenHit') || '什么时候会命中？'}</strong>
          <p>${esc(ruleTrigger(r))}</p>
          <dl>
            <div><dt>${mailaiT('rules.scoreImpact') || '计分影响'}</dt><dd>${(mailaiT('rules.scoreLine') || '当前 +{w} {kind}（默认 +{dw}）').replace('{w}', Number(r.weight || 0)).replace('{kind}', r.category === '垃圾营销' ? (mailaiT('rules.spamScore') || '垃圾营销分') : (mailaiT('rules.riskScore') || '风险分')).replace('{dw}', Number(r.default_weight || 0))}</dd></div>
            <div><dt>${mailaiT('rules.allowlist') || '白名单'}</dt><dd>${esc(mailaiT('rules.allowlist.' + (r.allowlist_behavior === '白名单邮件仍会检查此项' ? 'blocking' : 'normal')) || r.allowlist_behavior || '按系统白名单策略处理')}</dd></div>
            <div><dt>${mailaiT('rules.techId') || '技术标识'}</dt><dd><code>${esc(r.code)}</code></dd></div>
          </dl>
        </div>
        <label class="switch" title="${mailaiT('rules.toggleRule') || '启用或停用该规则'}">
          <input class="rule-enabled" type="checkbox" ${r.enabled ? 'checked' : ''}>
          <i></i>
        </label>
      </div>
      <h3>${esc(ruleName(r))}</h3>
      <code>${esc(r.code)}</code>
      <p>${esc(ruleDesc(r))}</p>
      <div class="rule-weight-row">
        <label>${mailaiT('rules.weight') || '风险权重'} <input class="rule-weight" type="number" min="0" max="100" value="${r.weight}"></label>
        <span>${(mailaiT('rules.defaultWeight') || '默认 {n}').replace('{n}', r.default_weight)}</span>
        <button class="btn-save-rule">${mailaiT('rules.save') || '保存'}</button>
      </div>
    </article>`).join('') || `<div class="rules-empty">${mailaiT('rules.noMatch') || '没有匹配的规则'}</div>`;
}

function refreshRulesLanguage() {
  if (!_rulesData.length) return;
  const view = document.getElementById('rules-view');
  const fields = [...view.querySelectorAll('input,select')];
  const focused = fields.indexOf(document.activeElement);
  const draft = fields.map(node => ({value:node.value, checked:node.checked, disabled:node.disabled,
    start:node.selectionStart, end:node.selectionEnd}));
  renderRuleTabs(); renderRules(); renderAllowlist(); renderRuleScenarios();
  [...view.querySelectorAll('input,select')].forEach((node, index) => {
    const saved = draft[index];
    if (!saved) return;
    node.value = saved.value; node.checked = saved.checked; node.disabled = saved.disabled;
    if (index === focused) {
      node.focus({preventScroll:true});
      if (saved.start !== null && typeof node.setSelectionRange === 'function') {
        try { node.setSelectionRange(saved.start, saved.end); } catch (_) {}
      }
    }
  });
}

async function saveRuleCard(card) {
  const code = card.dataset.code;
  const enabled = card.querySelector('.rule-enabled').checked;
  const weight = Number(card.querySelector('.rule-weight').value);
  if (!Number.isInteger(weight) || weight < 0 || weight > 100) {
    toast(mailaiText('规则权重必须是 0 到 100 的整数'), 'error');
    return;
  }
  await api(`/api/rules/${encodeURIComponent(code)}?enabled=${enabled}&weight=${weight}`, {method: 'POST'});
  const item = _rulesData.find(r => r.code === code);
  if (item) Object.assign(item, {enabled, weight, customized: true});
  renderRules();
  toast(mailaiTemplate`${code} 已保存`, 'success');
}

function showRulesView() {
  closeAssistant();
  hideSystemView(true);
  hideDashboard();
  document.querySelector('.layout').classList.add('hidden');
  document.getElementById('rules-view').classList.remove('hidden');
  globalThis.MailAIState?.set('ui', {view:'rules'});
  setTopMenuLabel('btn-rules', mailaiT('nav.backToMailList') || '返回邮件列表');
  loadRules().catch(e => toast(mailaiText('加载规则失败：') + mailaiSystemMessage(e.message), 'error'));
}

function hideRulesView(showLayout = true) {
  const view = document.getElementById('rules-view');
  if (!view) return;
  view.classList.add('hidden');
  setTopMenuLabel('btn-rules', mailaiT('security.rules') || '规则中心');
  if (showLayout && document.getElementById('dashboard-view').classList.contains('hidden')) {
    document.querySelector('.layout').classList.remove('hidden');
    globalThis.MailAIState?.set('ui', {view:'mailbox'});
  }
}

// ===== 后台收信后的列表自动刷新 =====
async function refreshMailboxIfChanged(force = false) {
  if (!document.getElementById('app')) return;
  if (mailboxRefreshInFlight) {
    if (force) refreshMailboxIfChanged.pendingForce = true;
    return;
  }
  if (typeof window !== 'undefined' && window.mailaiEnergy &&
      (!window.mailaiEnergy.active() || document.body.classList.contains('compose-open') ||
       document.querySelector('.layout')?.classList.contains('hidden'))) {
    if (force) window.mailaiEnergy.run('mailbox', true);
    return;
  }
  const navigationRevision = mailboxNavigationRevision;
  mailboxRefreshInFlight = true;
  try {
    if (typeof window !== 'undefined' && window.mailaiMailboxStore?.supports()) {
      const result = await window.mailaiMailboxStore.heartbeat(force);
      if (force || result?.changed || Date.now() - mailboxConfigCheckedAt >= 60000) {
        mailboxConfigCheckedAt = Date.now();
        await refreshMailboxAccountSummaries();
      }
      return;
    }
    const state = await api('/api/mailbox/revision');
    if (navigationRevision !== mailboxNavigationRevision || document.querySelector('.list-pane')?.getAttribute('aria-busy') === 'true') return;
    const changed = mailboxRevisionToken !== null && state.revision !== mailboxRevisionToken;
    if (force || changed) {
      // 邮件变化只刷新本地轻量列表。文件夹读取会建立 IMAP 连接，待办、草稿与
      // 已发送也有各自的刷新入口，不能在每次 AI 分析写库后一起重载。
      const loaded = await loadData({includeAncillary:false, silent:true});
      if (loaded !== true) return;
    }
    if ((force || changed) && typeof window !== 'undefined') window.mailaiWorkflowChanged?.();
    mailboxRevisionToken = state.revision;
    // 账户任务状态变化不一定修改邮件，但无需每 15 秒读取完整系统配置。
    const now = Date.now();
    if (force || changed || now - mailboxConfigCheckedAt >= 60000) {
      mailboxConfigCheckedAt = now;
      await refreshMailboxAccountSummaries();
    }
  } catch (_) {
    // 后台心跳失败不打扰阅读；下次心跳或窗口重新获得焦点时重试。
  } finally {
    mailboxRefreshInFlight = false;
    if (refreshMailboxIfChanged.pendingForce) {
      refreshMailboxIfChanged.pendingForce = false;
      if (typeof window !== 'undefined' && window.mailaiEnergy) window.mailaiEnergy.run('mailbox', true);
      else refreshMailboxIfChanged(true);
    }
  }
}

function startMailboxAutoRefresh() {
  if (mailboxRefreshTimer) return;
  refreshMailboxIfChanged();
  const revisionInterval = 15000;
  if (window.mailaiEnergy) {
    mailboxRefreshTimer = 1;
    window.mailaiEnergy.register('mailbox', refreshMailboxIfChanged, revisionInterval,
      () => !document.body.classList.contains('compose-open') && !document.querySelector('.layout')?.classList.contains('hidden'));
  } else {
    mailboxRefreshTimer = setInterval(() => { if (!document.hidden) refreshMailboxIfChanged(); }, revisionInterval);
  }
}

window.mailaiMailboxUpdated = () => refreshMailboxIfChanged(true);
// Serialize native clicks so a slower account switch cannot open a same-ID
// message in a different mailbox. Only explicit clicks mark a message read.
let mailNotificationQueue = Promise.resolve();
window.mailaiOpenMailNotification = (target) => {
  if (!target || typeof target.accountId !== 'string' || !target.accountId ||
      !Number.isSafeInteger(target.emailId) || target.emailId <= 0) return Promise.resolve(false);
  const {accountId, emailId} = target;
  const open = async () => {
    try {
      if (bulkOperationActive) {
        toast(mailaiText('批量操作正在执行，请稍候'), 'warn');
        return false;
      }
      if (!_systemConfig) await loadSystemConfig();
      if (!(_systemConfig?.accounts || []).some(account => account.id === accountId))
        throw new Error(mailaiText('邮箱账号不存在'));
      await openAccountMailbox(accountId, 'inbox');
      if (activeMailAccount()?.id !== accountId || selectedMailboxAccountId !== accountId) return false;
      hideDashboard();
      hideRulesView(false);
      hideSystemView(true);
      await revealEmailFromSource(emailId);
      return selectedEmailId === emailId && Boolean(selectedEmailDetail);
    } catch (error) {
      toast(mailaiText('来源邮件打开失败：') + mailaiSystemMessage(error.message), 'error');
      return false;
    }
  };
  mailNotificationQueue = mailNotificationQueue.catch(() => {}).then(open);
  return mailNotificationQueue;
};
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !window.mailaiEnergy) refreshMailboxIfChanged();
});
window.addEventListener('focus', () => { if (!window.mailaiEnergy) refreshMailboxIfChanged(); });

// ===== 系统中心 =====
let _systemConfig = null;
let _systemTab = 'preferences';

function activeMailAccount() {
  return (_systemConfig?.accounts || []).find(account => account.active) || null;
}

function accountMark(account) {
  const domain = (account?.user || '').split('@')[1]?.toLowerCase() || '';
  if (domain === 'qq.com') return 'QQ';
  if (domain.includes('outlook') || domain.includes('hotmail')) return 'MS';
  if (domain.includes('gmail')) return 'G';
  return ((account?.user || '@').match(/[a-z]/i)?.[0] || '@').toUpperCase();
}

function renderComposeAccountPicker(preferredId = '') {
  const select = document.getElementById('compose-from');
  if (!select) return;
  const accounts = (_systemConfig?.accounts || []).filter(account => account.credential_available);
  select.innerHTML = accounts.map(account => `<option value="${esc(account.id)}">${esc(account.user)}${account.active ? mailaiText('（当前）') : ''}</option>`).join('');
  const chosen = accounts.find(account => account.id === preferredId) || accounts.find(account => account.active) || accounts[0];
  if (chosen) select.value = chosen.id;
  select.disabled = accounts.length < 2;
  select.closest('.compose-from-picker')?.classList.toggle('hidden', !accounts.length);
}

function accountSyncLabel(account) {
  if (account.credential_authorization_required) return mailaiText('点击邮箱解锁凭据');
  if (!account.credential_available) return mailaiText('需要重新登录');
  if (account.sync_status === 'running') {
    if (Number(account.sync_quiet_seconds) >= 90) return mailaiText('等待服务器响应…');
    if (account.sync_total > 0) {
      const action = {get poll() { return mailaiText('同步'); }, get fetch_all() { return mailaiText('初始化'); }, get fetch_more() { return mailaiText('加载'); }, get sync_folders() { return mailaiText('同步文件夹'); }, get sync_folder() { return mailaiText('同步文件夹'); }}[account.sync_operation] || mailaiText('同步');
      return `${action} ${account.sync_processed || 0}/${account.sync_total}`;
    }
    return {get poll() { return mailaiText('正在检查新邮件'); }, get fetch_all() { return mailaiText('正在扫描历史邮件'); }, get fetch_more() { return mailaiText('正在加载更多邮件'); }, get sync_folders() { return mailaiText('正在同步文件夹'); }, get sync_folder() { return mailaiText('正在同步文件夹'); }}[account.sync_operation] || mailaiText('正在连接邮箱');
  }
  if (account.sync_error && account.sync_issue_kind === 'dns') return mailaiText('域名解析失败');
  if (account.auto_sync_paused) return mailaiText('自动收信已暂停');
  if (account.sync_status === 'interrupted') return mailaiText('上次同步中断');
  if (Number(account.sync_deferred_count) > 0) return mailaiTemplate`${account.sync_deferred_count} 封待重试`;
  if (account.sync_error) {
    if (account.sync_issue_kind === 'credentials') return mailaiText('需要重新登录');
    if (account.sync_issue_kind === 'connection') return mailaiText('自动重连中');
    if (account.sync_issue_kind === 'certificate') return mailaiText('检查连接');
    return mailaiText('同步失败');
  }
  if (account.sync_status === 'canceled') return mailaiText('同步已暂停');
  if (Number(account.sync_oversized_count) > 0) return mailaiTemplate`${account.sync_oversized_count} 封超大邮件未下载`;
  if (Number(account.oversized_mail_count) > 0) return mailaiTemplate`${account.oversized_mail_count} 封超大邮件未下载`;
  return '';
}

function accountNeedsSyncAttention(account) {
  return Boolean(account.sync_error || Number(account.sync_deferred_count) > 0 ||
    Number(account.sync_oversized_count) > 0 || Number(account.oversized_mail_count) > 0 ||
    !account.credential_available || account.sync_status === 'interrupted');
}

function mergeAccountSyncState(accountId, state) {
  const account = (_systemConfig?.accounts || []).find(item => item.id === accountId);
  if (!account || !state) return;
  account.sync_status = state.running ? 'running' : state.canceled ? 'canceled' : state.error ? 'failed' : 'completed';
  ['message','error','issue_kind','operation','phase','processed','total','elapsed_seconds','quiet_seconds','current_folder','folder_progress','folder_omitted'].forEach(key => {
    account['sync_' + key] = state[key] ?? (key === 'folder_progress' ? [] : '');
  });
}

function renderSidebarAccounts() {
  window.mailaiMailboxRail?.sync();
  applyServerFolderVisibility();
  if (typeof updateWorkspaceToolScope === 'function') updateWorkspaceToolScope();
  const accounts = _systemConfig?.accounts || [];
  const pausedControl = document.getElementById('auto-sync-paused');
  const currentPaused = !!accounts.find(account => account.id === activeMailAccount()?.id)?.auto_sync_paused;
  if (pausedControl) pausedControl.checked = currentPaused;
  const syncButton = document.getElementById('btn-poll');
  if (syncButton) {
    const attention = accounts.some(accountNeedsSyncAttention);
    syncButton.classList.toggle('attention', attention);
    mailaiBindUI(syncButton, 'title', () => attention ? mailaiText('查看同步问题')
      : currentPaused ? mailaiText('自动收信已暂停；点击可手动同步') : mailaiText('立即从服务器拉取邮件'));
    mailaiBindUI(syncButton, '@aria-label', () => attention ? mailaiText('查看同步问题')
      : currentPaused ? mailaiText('手动同步（自动收信已暂停）') : mailaiText('同步邮件'));
    if (attention) syncButton.setAttribute('aria-haspopup', 'dialog');
    else syncButton.removeAttribute('aria-haspopup');
  }
  const group = document.getElementById('account-mailbox-group');
  const primary = document.getElementById('primary-folder-group');
  const host = document.getElementById('account-mailbox-nav');
  const multiple = accounts.length > 1;
  group?.classList.toggle('hidden', !multiple);
  primary?.classList.toggle('hidden', multiple);
  if (!host || !multiple) return;
  const inboxTotal = accounts.reduce((sum, account) => sum + Number(account.inbox || 0), 0);
  host.innerHTML = `<button type="button" class="nav-item unified-inbox-button ${unifiedMailbox ? 'active' : ''}" data-account-action="unified"${unifiedMailbox ? ' aria-current="page"' : ''}>
    <span class="icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#mailbox-icon-all-inboxes"/></svg></span><span>${mailaiT('list.allInboxes') || '所有收件箱'}</span><span class="count">${inboxTotal}</span></button>` + orderedSidebarAccounts(accounts).map((account, index) => {
      const selectedAccount = selectedMailboxAccountId === account.id && !unifiedMailbox;
      const collapsed = localStorage.getItem('collapsed:' + account.id) === '1';
      const syncing = account.credential_available && account.sync_status === 'running';
      const status = accountSyncLabel(account);
      const statusVisible = Boolean(status) && !syncing && (account.auto_sync_paused || accountNeedsSyncAttention(account));
      const accountOversizedCount = Math.max(Number(account.oversized_mail_count || 0), Number(account.sync_oversized_count || 0));
      const oversizedDetail = accountOversizedCount > 0 ? mailaiTemplate`${accountOversizedCount} 封邮件超过 256 MB，请在原邮箱下载原件` : '';
      const retryAt = account.sync_next_retry_at ? new Date(Number(account.sync_next_retry_at) * 1000).toLocaleTimeString(currentI18nLanguage(), {hour:'2-digit',minute:'2-digit'}) : '';
      const deferredDetail = Number(account.sync_deferred_count) > 0 ? mailaiTemplate`${account.sync_deferred_count} 封邮件待重试${account.sync_deferred_detail?.uid ? mailaiTemplate`（邮件编号 ${account.sync_deferred_detail.uid}：${mailaiSystemMessage(account.sync_deferred_detail.error) || mailaiText('下载失败')}）` : ''}；${retryAt ? mailaiTemplate`预计 ${retryAt} 自动重试，` : ''}点击查看详情或重试` : '';
      const syncDetail = [syncFailureReason(account.sync_error, account.sync_issue_kind) || oversizedDetail || mailaiSystemMessage(account.sync_message) || account.user, deferredDetail].filter(Boolean).join(' · ');
      return `<section class="sidebar-account ${selectedAccount ? 'active' : ''} ${collapsed ? 'collapsed' : ''}" data-sidebar-account="${esc(account.id)}">
        <div class="sidebar-account-heading">
        <button type="button" class="account-collapse" data-account-collapse="${esc(account.id)}" aria-label="${collapsed ? mailaiText('展开') : mailaiText('收起')} ${esc(account.user)}" aria-expanded="${!collapsed}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg></button>
        <button type="button" class="sidebar-account-head" data-account-action="inbox" data-account-id="${esc(account.id)}" title="查看 ${esc(account.user)} 的收件箱" data-i18n-title="ui.81208a9b139f">
          <span class="sidebar-account-avatar" data-avatar-tone="${mailAvatarTone('', account.user)}">${esc(accountMark(account))}</span><span class="sidebar-account-identity"><b>${esc(localStorage.getItem('alias:' + account.id) || account.user.split('@')[0])}</b><small>${esc(account.user.split('@')[1] || (mailaiT('acct.stateReady') || '已连接'))}</small></span>
        </button>
        ${statusVisible ? `<button type="button" data-account-recovery="${esc(account.id)}" class="account-sync-state warning" aria-haspopup="dialog" title="${esc(syncDetail)}">${esc(status)}</button>` : ''}
        <details class="account-menu"><summary aria-label="管理 ${esc(account.user)}" title="${mailaiT('side.accountOptions') || '邮箱选项'}" data-i18n-aria="ui.01040917d2fe">⋯</summary><div>
          ${index > 0 ? `<button type="button" data-account-move="up">${mailaiT('side.moveAccountUp') || '上移邮箱'}</button>` : ''}
          ${index < accounts.length - 1 ? `<button type="button" data-account-move="down">${mailaiT('side.moveAccountDown') || '下移邮箱'}</button>` : ''}
          <button type="button" data-account-recovery="${esc(account.id)}">${esc(mailaiText('同步与问题邮件'))}</button>
          <button type="button" data-account-alias="${esc(account.id)}">${mailaiT('side.renameAccount') || '修改显示名称'}</button>
          <button type="button" data-account-manage="${esc(account.id)}">${mailaiT('side.manageAccount') || '管理此邮箱'}</button>
        </div></details>
        </div>
        <div class="sidebar-account-folders">${[['favorites', mailaiT('side.favorites') || '我的收藏','m10 2 2.4 5 5.6.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.6-.8Z'],['inbox', mailaiT('side.inbox') || '收件箱'],['sent', mailaiT('side.sent') || '已发送','m3 9 14-6-5 14-3-6-6-2Zm6 2 8-8'],['drafts', mailaiT('side.drafts') || '草稿箱','M5 2h7l4 4v12H5zM12 2v5h4M8 11h5M8 14h4'],['local_archive', mailaiText('本地归档'),'M3 4h14v4H3zM4 8v9h12V8M8 11h4'],['trash', mailaiT('side.trash') || '已删除','M4 6h12M7 6V3h6v3M6 8l1 9h6l1-9']].map(([action,label,path]) => `<button type="button" class="${selectedAccount && (action === 'local_archive' ? currentFilter.status === 'local_archive' : action === 'favorites' ? currentFilter.status === 'favorites' : action === 'trash' ? currentFilter.status === 'trash' || Boolean(currentServerFolder && currentServerFolder === serverFolderForRole('trash')?.name) : action === 'inbox' ? currentFilter.status === 'inbox' && !specialMailbox && !currentServerFolder : specialMailbox === action) ? 'active' : ''}" data-account-action="${action}" data-account-id="${esc(account.id)}">${action === 'inbox' ? '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#mailbox-icon-inbox"/></svg>' : `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="${path}"/></svg>`}<span>${label}</span>${action === 'inbox' && Number(account.unread) ? `<em title="未读邮件" data-i18n-title="ui.ef3356ba548c">${Number(account.unread)}</em>` : ''}</button>`).join('')}</div>
      </section>`;
    }).join('');
}

async function activateMailAccount(accountId, {keepMailbox = false, quiet = false} = {}) {
  let account = (_systemConfig?.accounts || []).find(item => item.id === accountId);
  let preferenceSaved = false;
  if (!account) throw new Error(mailaiText('邮箱账号不存在'));
  if (account.credential_authorization_required) {
    await api('/api/system/mail/preferred', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({account_id:accountId})});
    preferenceSaved = true;
    await loadSystemConfig();
    account = (_systemConfig?.accounts || []).find(item => item.id === accountId);
  }
  if (!account.credential_available) {
    showSystemView('account');
    selectedManagedAccountId = account.id;
    renderAccountSelection();
    throw new Error(mailaiText('该邮箱需要重新登录'));
  }
  if (!account.active) {
    if (!preferenceSaved) await api('/api/system/mail/preferred', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({account_id:accountId})});
    window.assistantMail?.clear();
    window.assistantAttachments?.clear(); assistantLastAttachments=[];
    window.assistantImages?.clear(); assistantLastImages = []; assistantLastQuestion = ''; assistantLastScope = null; assistantLastAlertContext = false;
    globalThis.mailaiRuns?.leave(); assistantController?.abort(); assistantController = null; ++assistantRevision; globalThis.mailaiLifecycle?.reset();
    ++mailLoadRevision; ++readingLoadRevision; advanceMailSearchRevision();
    readingLoadController?.abort(); readingLoadController = null;
    document.getElementById('assistant-send').disabled = false;
    document.getElementById('assistant-stop').classList.add('hidden');
    document.getElementById('assistant-retry').classList.add('hidden');
    mailaiBindUI(document.getElementById('assistant-scope-note'), "textContent", () => (account.user + mailaiText(' · 全部已同步邮件')));
    assistantHistory = []; assistantConversationId = null; assistantHistoryLoaded = false; assistantAlertContextIds = [];
    globalThis.todoInsights?.reset();
    assistantAlerts = null; assistantNoticeKey = ''; assistantScopeKey = ''; assistantSearchMode = false;
    ++assistantAlertRevision;
    setAssistantState('calm');
    document.getElementById('assistant-nudge').classList.add('hidden');
    assistantPinnedScope = null;
    document.getElementById('assistant-scope').value = 'account';
    if (typeof updateAssistantScopeControl === 'function') updateAssistantScopeControl();
    renderAssistantWelcome();
    document.getElementById('assistant-alert-strip').classList.add('hidden');
    document.getElementById('assistant-badge').classList.add('hidden');
    window.mailaiSkillPicker?.switchAccount(accountId);
    browsingAccountId = accountId;
    localStorage.setItem('mailai-browsing-account', accountId);
    _systemConfig.accounts.forEach(item => { item.active = item.id === accountId; });
    _systemConfig.mail.user = account.user;
    resetDigestAccountView();
    assistantLastSkill=null; assistantLastTask=null;
    window.refreshSecretaryAccount?.();
    const capability = await api('/api/mail/send-capability', {accountId});
    if (activeMailAccount()?.id !== accountId) return account;
    sendCapability = capability;
    loadAssistantAlerts();
    renderSidebarAccounts();
    if (!quiet) toast(mailaiTemplate`正在使用 ${account.user}`);
  }
  if (!keepMailbox && activeMailAccount()?.id === accountId) selectedMailboxAccountId = accountId;
  if (firstInboxSync.has(accountId)) startFetchMonitor();
  globalThis.MailAIState?.set('account', {id:accountId, user:account.user || '', unified:Boolean(unifiedMailbox)});
  return (_systemConfig?.accounts || []).find(item => item.id === accountId);
}

function beginMailboxTransition(revision, label) {
  const overlay = document.getElementById('mailbox-transition');
  if (!overlay) return;
  mailboxTransitionStartedAt = performance.now();
  overlay.dataset.revision = String(revision);
  clearTimeout(overlay._loadWatchdog);
  overlay._loadWatchdog = setTimeout(() => {
    if (overlay.hidden || overlay.dataset.revision !== String(revision)) return;
    window.mailaiMailboxStore?.report('transition', {code:'REQUEST_TIMEOUT'}, mailboxTransitionStartedAt);
    finishMailboxTransition(revision);
    if (!document.querySelector('#email-list .email-item')) showMailboxLoadFailure();
    toast(mailaiText('加载数据失败：') + mailaiSystemMessage(mailaiT('common.timeout') || '请求超时，请稍后重试'), 'error');
  }, 22000);
  document.getElementById('mailbox-transition-account').textContent = label;
  overlay.hidden = false;
  document.querySelector('.list-pane')?.setAttribute('aria-busy', 'true');
  const list = document.getElementById('email-list');
  overlay.style.top = `${list.offsetTop}px`;
  overlay.style.height = `${list.clientHeight}px`;
}

function finishMailboxTransition(revision) {
  const overlay = document.getElementById('mailbox-transition');
  if (!overlay || overlay.hidden || overlay.dataset.revision !== String(revision)) return;
  clearTimeout(overlay._loadWatchdog);
  overlay.hidden = true;
  document.querySelector('.list-pane')?.removeAttribute('aria-busy');
  renderFolderSyncHint();
}

function applyInboxShortcutFilter(unread) {
  if (unread === undefined) return;
  currentFilter.unread = unread;
  document.getElementById('filter-unread').checked = unread;
  if (!unread) return;
  currentFilter.days = 9999; currentFilter.priority = ''; currentFilter.domain = ''; currentFilter.attachments = false;
  setSegmentedFilter('filter-days', '9999');
  setSegmentedFilter('filter-priority', '');
  document.getElementById('filter-domain').value = '';
  document.getElementById('filter-attachments').checked = false;
}

function rememberMailboxScope(accountId) {
  try {
    if (accountId) sessionStorage.setItem(MAILBOX_SCOPE_KEY, accountId);
    else sessionStorage.removeItem(MAILBOX_SCOPE_KEY);
  } catch (_) {}
}

async function openAccountMailbox(accountId, mailbox, {fromStart = false, unread} = {}) {
  if (bulkOperationActive) return toast(mailaiText('批量操作正在执行，请稍候'), 'warn');
  const navigationRevision = ++mailboxNavigationRevision;
  beginMailboxTransition(navigationRevision, `${{get inbox() { return mailaiText('收件箱'); },get sent() { return mailaiText('已发送'); },get drafts() { return mailaiText('草稿箱'); },get favorites() { return mailaiText('我的收藏'); },get trash() { return mailaiText('已删除'); },get local_archive() { return mailaiText('本地归档'); }}[mailbox] || mailbox} · ${(_systemConfig?.accounts || []).find(item => item.id === accountId)?.user || ''}`);
  resetReadingPane();
  // 乐观高亮：账号和文件夹状态必须一起切换，不等账号激活或列表加载。
  // 否则侧栏首次重绘仍会使用旧的 specialMailbox/currentFilter.status。
  const previousMailboxState = {
    selectedMailboxAccountId, unifiedMailbox, specialMailbox, currentServerFolder,
    status: currentFilter.status,
  };
  unifiedMailbox = false;
  selectedMailboxAccountId = accountId;
  specialMailbox = ['sent', 'drafts'].includes(mailbox) ? mailbox : '';
  currentServerFolder = '';
  currentFilter.status = ['inbox','trash','favorites','local_archive'].includes(mailbox) ? mailbox : '';
  updateActiveNav(); renderSidebarAccounts();
  try {
    const activation = mailboxActivationQueue.catch(() => {}).then(async () => {
      if (navigationRevision !== mailboxNavigationRevision) return false;
      // Keep the optimistic mailbox highlight owned by this navigation. A stale
      // activation may still finish on the server, but must not repaint or toast
      // over a newer click while the queue switches to the final account.
      await activateMailAccount(accountId, {keepMailbox:true, quiet:true});
      return navigationRevision === mailboxNavigationRevision;
    });
    mailboxActivationQueue = activation.then(() => {}, () => {});
    if (!await activation) return;
  } catch (err) {
    if (navigationRevision !== mailboxNavigationRevision) return;
    selectedMailboxAccountId = previousMailboxState.selectedMailboxAccountId;
    unifiedMailbox = previousMailboxState.unifiedMailbox;
    specialMailbox = previousMailboxState.specialMailbox;
    currentServerFolder = previousMailboxState.currentServerFolder;
    currentFilter.status = previousMailboxState.status;
    updateActiveNav(); renderSidebarAccounts();
    finishMailboxTransition(navigationRevision);
    throw err;
  }
  if (navigationRevision !== mailboxNavigationRevision || activeMailAccount()?.id !== accountId) return;
  rememberMailboxScope(accountId);
  currentFilter.search = ''; searchResults = null; advanceMailSearchRevision(); clearTimeout(globalSearchTimer);
  document.getElementById('global-search').value = '';
  currentFilter.verdict = ''; currentFilter.category = ''; currentFilter.mailTags = [];
  if (currentFilter.days !== 9999) { currentFilter.days = 9999; setSegmentedFilter('filter-days', '9999'); }
  applyInboxShortcutFilter(unread);
  if (mailbox === 'trash') {
    await openTrashMailbox({resetPane:false, transitionRevision:navigationRevision});
    return;
  }
  // Observe folder failures immediately while the list can finish first.
  const foldersPromise = loadMailboxFolders().then(() => null, error => error);
  const options = {fromStart};
  let loaded = await loadData(options);
  if (loaded === null && navigationRevision === mailboxNavigationRevision) loaded = await loadData(options);
  if (loaded !== true && navigationRevision === mailboxNavigationRevision) showMailboxLoadFailure();
  finishMailboxTransition(navigationRevision);
  const folderError = await foldersPromise;
  if (folderError) throw folderError;
  if (navigationRevision !== mailboxNavigationRevision || activeMailAccount()?.id !== accountId) return;
  updateActiveNav(); renderSidebarAccounts();
}

async function openTrashMailbox({resetPane = true, transitionRevision = 0} = {}) {
  if (resetPane) resetReadingPane();
  clearMailSelection();
  specialMailbox = ''; currentServerFolder = ''; unifiedMailbox = false;
  currentFilter.status = 'trash'; currentFilter.days = 9999;
  currentFilter.search = ''; currentFilter.verdict = ''; currentFilter.category = ''; currentFilter.mailTags = [];
  currentFilter.priority = ''; currentFilter.domain = ''; currentFilter.attachments = false;
  searchResults = null; advanceMailSearchRevision(); clearTimeout(globalSearchTimer);
  document.getElementById('global-search').value = '';
  setSegmentedFilter('filter-days', '9999');
  setSegmentedFilter('filter-priority', '');
  document.getElementById('filter-domain').value = '';
  document.getElementById('filter-attachments').checked = false;
  currentFilter.unread = false; document.getElementById('filter-unread').checked = false;
  const accountId = activeMailAccount()?.id;
  const navigationRevision = mailboxNavigationRevision;
  const isCurrent = () => navigationRevision === mailboxNavigationRevision &&
    currentFilter.status === 'trash' && !unifiedMailbox && !specialMailbox &&
    activeMailAccount()?.id === accountId;
  updateActiveNav();
  renderSidebarAccounts();
  mailaiBindUI(document.getElementById('list-title'), "textContent", () => (mailaiT('side.trash') || '已删除'));
  document.getElementById('email-list').innerHTML = `<div class="email-empty"><div class="empty-text">${mailaiT('list.loadingTrash') || '正在读取已删除邮件…'}</div></div>`;
  // Local browsing must not wait for IMAP LIST/STATUS or a slow remote sync.
  let loaded = await loadData();
  if (loaded === null && isCurrent()) loaded = await loadData();
  if (loaded !== true && isCurrent()) showMailboxLoadFailure();
  if (transitionRevision) finishMailboxTransition(transitionRevision);
  if (!isCurrent() || loaded !== true) return;
  const foldersLoaded = await loadMailboxFolders({quiet:true});
  if (!isCurrent()) return;
  if (!foldersLoaded) {
    toast(mailaiText('已显示本地已删除邮件；服务器暂时无法连接，可稍后刷新同步'), 'warn');
    return;
  }
  const folder = serverFolderForRole('trash')?.name;
  if (folder) {
    try { await api(`/api/mail/folders/sync?folder=${encodeURIComponent(folder)}`, {method:'POST',accountId}); }
    catch (err) {
      if (!isCurrent()) return;
      if (err.status === 409) window.mailaiTaskActivity?.refresh();
      else toast(mailaiText('已显示本地已删除邮件；服务器同步暂未完成：') + mailaiSystemMessage(err.message), 'warn');
      return;
    }
  }
  if (folder && isCurrent()) await loadData();
}

async function openUnifiedInbox({unread} = {}) {
  if (bulkOperationActive) return toast(mailaiText('批量操作正在执行，请稍候'), 'warn');
  const navigationRevision = ++mailboxNavigationRevision;
  beginMailboxTransition(navigationRevision, mailaiT('list.allInboxes') || '所有收件箱');
  resetReadingPane(); clearMailSelection();
  unifiedMailbox = true; selectedMailboxAccountId = '';
  rememberMailboxScope('');
  specialMailbox = ''; currentServerFolder = '';
  currentFilter.status = ''; currentFilter.verdict = ''; currentFilter.category = ''; currentFilter.mailTags = [];
  applyInboxShortcutFilter(unread);
  updateActiveNav(); renderSidebarAccounts(); // 乐观高亮，不等加载完成
  currentFilter.search = ''; searchResults = null; advanceMailSearchRevision(); clearTimeout(globalSearchTimer);
  document.getElementById('global-search').value = '';
  const options = {fromStart: true};
  let loaded = await loadData(options);
  if (loaded === null && navigationRevision === mailboxNavigationRevision) loaded = await loadData(options);
  if (loaded !== true && navigationRevision === mailboxNavigationRevision) showMailboxLoadFailure();
  finishMailboxTransition(navigationRevision);
  if (navigationRevision !== mailboxNavigationRevision) return;
  updateActiveNav(); renderSidebarAccounts();
}

function selectSystemTab(name) {
  _systemTab = name;
  document.querySelectorAll('[data-system-tab]').forEach(b => { const active = b.dataset.systemTab === name; b.classList.toggle('active', active); if (active) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  document.querySelectorAll('[data-system-panel]').forEach(p => p.classList.toggle('hidden', p.dataset.systemPanel !== name));
  const selected = document.querySelector('#system-tabs [aria-current="page"]');
  if (selected && selected.parentElement.scrollWidth > selected.parentElement.clientWidth) {
    selected.scrollIntoView({block:'nearest', inline:'nearest'});
  }
}

let availableAppUpdate = null;
let appUpdateCheckRevision = 0;
let appUpdateInstalling = false;
let appUpdateTask = {status:'idle', phase:'idle', running:false};
let appUpdateMonitor = null;
let appUpdateStatusRevision = 0;
let appUpdateLastCheck = null;
const MAILAI_SHARE_URL = 'https://github.com/langjiahui/MailAI/releases/latest';

function openAppShare() {
  const dialog = document.getElementById('share-app-dialog');
  document.getElementById('btn-native-share-app')?.classList.toggle('hidden', typeof navigator.share !== 'function');
  if (dialog && !dialog.open) dialog.showModal();
}

async function copyAppShareUrl() {
  const input = document.getElementById('share-app-url');
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(MAILAI_SHARE_URL);
    else throw new Error('clipboard unavailable');
    toast(mailaiText('下载页链接已复制，可以分享给朋友'), 'success');
    return;
  } catch (_) {
    // Older desktop webviews may not expose the async clipboard API.
  }
  input.focus();
  input.select();
  let copied = false;
  try { copied = !!document.execCommand?.('copy'); } catch (_) {}
  toast(copied ? mailaiText('下载页链接已复制，可以分享给朋友') : mailaiText('复制失败，已选中链接，请手动复制'), copied ? 'success' : 'warn');
}

async function shareAppWithSystem() {
  if (typeof navigator.share !== 'function') return;
  try {
    await navigator.share({title:'MailAI', get text() { return mailaiText('MailAI 邮件安全与效率助手'); }, url:MAILAI_SHARE_URL});
  } catch (error) {
    if (error?.name !== 'AbortError') toast(mailaiText('系统分享未完成，请使用复制链接'), 'warn');
  }
}

function appDeviceName(device) {
  return ({'windows-x64':'Windows x64', 'macos-x64':'macOS · Intel', get 'macos-arm64'() { return mailaiText('macOS · Apple 芯片'); }})[device] || device || mailaiText('暂未识别');
}

function renderAppVersion(result) {
  const label = document.getElementById('app-version-label');
  const status = document.getElementById('app-update-status');
  const device = document.getElementById('app-device-label');
  const releaseLink = document.getElementById('app-release-link');
  if (label) {
    label.replaceChildren(document.createTextNode('MailAI'));
    if (result.current_version) {
      const version=document.createElement('span');version.className='app-version-number';
      version.textContent=String(result.current_version);
      label.append(document.createTextNode(' '),version);
    }
  }
  if (device) {
    device.removeAttribute('data-i18n');
    mailaiBindUI(device, 'textContent', () => appDeviceName(result.device));
  }
  if (releaseLink && result.release_url) releaseLink.href = result.release_url;
  if (status) status.dataset.updateState = result.development || !result.supported ? 'neutral' : result.available ? 'available' : 'latest';
  const published = new Date(result.published_at || '');
  const publishedMeta = document.getElementById('app-release-date-meta');
  const publishedLabel = document.getElementById('app-release-date');
  const hasPublished = /^\d{4}-\d{2}-\d{2}T/.test(result.published_at || '') && Number.isFinite(published.getTime());
  if (publishedMeta) publishedMeta.hidden = !hasPublished;
  if (publishedLabel && hasPublished) {
    publishedLabel.dateTime = published.toISOString();
    mailaiBindUI(publishedLabel, 'textContent', () => new Intl.DateTimeFormat(document.documentElement.lang || 'zh-CN', {year:'numeric',month:'short',day:'numeric'}).format(published));
  }

  const releaseSummary = document.getElementById('app-release-summary');
  const releaseTitle = document.getElementById('app-release-summary-title');
  const releaseNotes = document.getElementById('app-release-summary-notes');
  const formatNotes = text => typeof window !== 'undefined' && window.mailaiFormatReleaseNotesText
    ? window.mailaiFormatReleaseNotesText(text)
    : String(text || '').trim();
  const notes = formatNotes(result.notes || '');
  const history = Array.isArray(result?.history) ? result.history.filter(item => item && item.version && item.notes) : [];
  const historyUrl = /^https:\/\//i.test(String(result?.releases_url || result?.release_url || '').trim())
    ? String(result.releases_url || result.release_url).trim()
    : '';
  if (releaseSummary) releaseSummary.classList.toggle('hidden', !notes && !history.length);
  if (releaseTitle && (notes || history.length)) {
    mailaiBindUI(releaseTitle, "textContent", () => (result.available
      ? (history.length > 1
        ? updateFlowText('aboutMulti', result.latest_version, history.length)
        : mailaiTemplate`新版本 ${result.latest_version} 更新内容`)
      : mailaiText('查看更新内容')));
  }
  if (releaseNotes) {
    if (result.available && history.length > 1 && typeof window !== 'undefined' && window.mailaiRenderReleaseNotesList && typeof document.createElement === 'function') {
      window.mailaiRenderReleaseNotesList(releaseNotes, history, {
        latestVersion: result.latest_version,
        truncated: Boolean(result.history_truncated),
        releasesUrl: historyUrl,
      });
    } else {
      releaseNotes.textContent = notes;
    }
  }
  if (!status) return;
  if (result.development) mailaiBindUI(status, "textContent", () => (mailaiText('源码运行模式；安装包版本会自动检查更新。')));
  else if (!result.supported) mailaiBindUI(status, "textContent", () => (mailaiTemplate`当前设备 ${result.device || ''} 暂无对应安装包。`));
  else if (result.available) mailaiBindUI(status, "textContent", () => (mailaiTemplate`新版本 ${result.latest_version} 可以安装。`));
  else mailaiBindUI(status, "textContent", () => (mailaiText('当前已是最新版本。')));
}

function appUpdateMessage(value) {
  const source = String(value ?? '');
  const parts = source.match(/^(检查更新失败：|更新失败：)?(无法连接更新服务。|更新清单校验失败，已停止更新。)国内源：(.+)；GitHub：(.+)$/);
  if (!parts) return mailaiSystemMessage(source);
  const message = updateFlowText(parts[2].startsWith(MAILAI_UI_COPY['updateFlow.manifestFailed'][0]) ? 'sourceValidation' : 'sourceConnection',
    mailaiSystemMessage(parts[3]), mailaiSystemMessage(parts[4]));
  return parts[1] ? updateFlowText(parts[1] === MAILAI_UI_COPY['updateFlow.checkError'][0].split('{')[0] ? 'checkError' : 'updateError', message) : message;
}

function updateFlowText(name, ...values) {
  const key = `updateFlow.${name}`;
  return (mailaiT(key) || MAILAI_UI_COPY[key]?.[0] || name).replace(/\{(\d+)\}/g, (_, i) => String(values[i] ?? ''));
}

function renderAppUpdateDialog() {
  const result = availableAppUpdate;
  if (!result) return;
  const title = document.getElementById('update-dialog-title');
  title.removeAttribute('data-i18n');
  mailaiBindUI(title, 'textContent', () => `${result.current_version} → ${result.latest_version}`);
  mailaiBindUI(document.getElementById('update-dialog-device'), "textContent", () => (mailaiTemplate`已为这台设备匹配 ${appDeviceName(result.device)} 安装包。`));
  const history = Array.isArray(result?.history) ? result.history.filter(item => item && item.version && item.notes) : [];
  const rawHistoryUrl = String(result?.releases_url || result?.release_url || '').trim();
  const historyUrl = /^https:\/\//i.test(rawHistoryUrl) ? rawHistoryUrl : '';
  const historyLink = document.getElementById('update-dialog-history-link');
  if (historyLink) {
    if (historyUrl) {
      historyLink.href = historyUrl;
      historyLink.classList.remove('hidden');
      mailaiBindUI(historyLink, 'textContent', () => updateFlowText('historyLink'));
    } else {
      historyLink.removeAttribute('href');
      historyLink.classList.add('hidden');
    }
  }
  const notesTitle = document.getElementById('update-dialog-notes-title');
  const notesHost = document.getElementById('update-dialog-notes');
  if (history.length > 1 && typeof window !== 'undefined' && window.mailaiRenderReleaseNotesList && typeof document.createElement === 'function') {
    mailaiBindUI(notesTitle, 'textContent', () => updateFlowText('notesMulti', history.length));
    window.mailaiRenderReleaseNotesList(notesHost, history, {
      latestVersion: result.latest_version,
      truncated: Boolean(result.history_truncated),
      releasesUrl: historyUrl,
    });
  } else {
    mailaiBindUI(notesTitle, 'textContent', () => updateFlowText('notesSingle', result.latest_version));
    const formatNotes = typeof window !== 'undefined' && window.mailaiFormatReleaseNotesText
      ? window.mailaiFormatReleaseNotesText
      : text => String(text || '').replace(/\[([^\]]+)\]\([^\s)]+\)/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').trim();
    const summary = formatNotes(history[0]?.notes || result.notes);
    const highlights = history[0]?.highlights || result.highlights || [];
    if (typeof window !== 'undefined' && window.mailaiRenderReleaseHighlights && typeof notesHost?.replaceChildren === 'function') {
      window.mailaiRenderReleaseHighlights(notesHost, highlights, summary);
    } else if (typeof document.createElement === 'function' && typeof notesHost?.replaceChildren === 'function') {
      const plain = document.createElement('span');
      plain.className = 'update-dialog-notes-plain';
      mailaiBindUI(plain, 'textContent', () => summary || mailaiText('本版本暂未提供发布说明。'));
      notesHost.replaceChildren(plain);
    } else {
      mailaiBindUI(notesHost, 'textContent', () => summary || mailaiText('本版本暂未提供发布说明。'));
    }
  }
  mailaiBindUI(document.getElementById('update-dialog-warning'), 'textContent', () => appUpdateMessage(result.unsigned_warning));
}

function renderAppUpdateControls() {
  const phase = appUpdateTask.phase, running = appUpdateTask.running || appUpdateInstalling;
  const ready = phase === 'ready', opened = ['installer_opened','launched'].includes(phase);
  const [restarts, diskImage] = ['mac-app', 'mac-dmg'].map(method => availableAppUpdate?.install_method === method);
  const install = document.getElementById('btn-install-update');
  const later = document.getElementById('btn-defer-update');
  if (install) {
    install.removeAttribute('data-i18n');
    install.disabled = running || phase === 'restarting' || !availableAppUpdate?.installable;
    mailaiBindUI(install, 'textContent', () => running
      ? phase === 'downloading' ? updateFlowText('downloading', appUpdateTask.percent || 0) : updateFlowText('working')
      : phase === 'restarting' ? updateFlowText('restarting')
      : diskImage && (ready || opened) ? updateFlowText(opened ? 'dmgReopen' : 'dmgOpen')
      : ready ? updateFlowText(restarts ? 'restart' : 'install') : opened ? mailaiText('重新打开安装器')
      : phase === 'failed' ? updateFlowText(restarts ? 'restartRetry' : 'retry') : updateFlowText('download'));
  }
  if (later) {
    later.removeAttribute('data-i18n');
    mailaiBindUI(later, 'textContent', () => running && appUpdateTask.action === 'download' ? updateFlowText('background')
      : ready ? updateFlowText('laterInstall') : opened || running ? updateFlowText('return') : updateFlowText('later'));
  }
  const hint = document.getElementById('update-dialog-next-step');
  if (hint) mailaiBindUI(hint, 'textContent', () => ready ? updateFlowText(restarts ? 'restartHint' : diskImage ? 'dmgReady' : 'readyHint')
    : phase === 'restarting' ? updateFlowText('restarting')
    : restarts && running && appUpdateTask.action === 'install' ? updateFlowText('restartHint')
    : opened ? updateFlowText(diskImage ? 'dmgOpened' : 'openedHint') : running && appUpdateTask.action === 'install' ? updateFlowText('installHint') : updateFlowText('downloadHint'));
  const resume = document.getElementById('btn-continue-update'), pending = !!availableAppUpdate?.available;
  if (resume) {
    resume.classList.toggle('hidden', !pending);
    resume.removeAttribute('data-i18n');
    mailaiBindUI(resume, 'textContent', () => appUpdateTask.running ? updateFlowText('viewProgress')
      : ready && restarts ? updateFlowText('restart') : ready || opened ? updateFlowText('continueInstall') : updateFlowText('continue'));
  }
  const check = document.getElementById('btn-check-update')?.classList;
  check?.toggle('action-primary', !pending);
  check?.toggle('action-secondary', pending);
  renderCompanionUpdate();
  const status = document.getElementById('app-update-status');
  if (status && pending && phase !== 'idle') {
    status.dataset.updateState = phase === 'failed' ? 'error' : 'available';
    mailaiBindUI(status, 'textContent', () => ready ? updateFlowText('readyStatus', availableAppUpdate.latest_version)
      : appUpdateTask.running && appUpdateTask.action === 'download' ? updateFlowText('downloadStatus', appUpdateTask.percent || 0)
      : opened ? updateFlowText(diskImage ? 'dmgTitle' : 'openedStatus') : appUpdateMessage(appUpdateTask.error || appUpdateTask.message) || updateFlowText('working'));
  }
}

function renderCompanionUpdate() {
  const chip = document.getElementById('companion-update');
  if (!chip) return;
  const {phase, running} = appUpdateTask;
  const [restarts, diskImage] = ['mac-app', 'mac-dmg'].map(method => availableAppUpdate?.install_method === method);
  const ready = phase === 'ready', failed = phase === 'failed';
  const pending = !!availableAppUpdate?.available;
  const shown = pending && phase !== 'idle' && !document.getElementById('update-dialog')?.open;
  const wasHidden = chip.hidden, previousPhase = chip.dataset.phase;
  chip.hidden = !shown;
  chip.dataset.phase = running ? 'downloading' : phase;
  // The mascot keeps its normal assistant action; only this small badge opens updates.
  const label = () => phase === 'restarting' ? updateFlowText('restarting')
    : ready ? updateFlowText(restarts ? 'petRestart' : 'petReady') : failed ? updateFlowText('petFailed')
    : running && appUpdateTask.action === 'download' ? updateFlowText('petDownloading', appUpdateTask.percent || 0)
    : running ? updateFlowText('petInstalling') : updateFlowText('petOpened');
  mailaiBindUI(document.getElementById('companion-update-copy'), 'textContent', label);
  mailaiBindUI(chip, '@aria-label', () => `${label()} · ${updateFlowText('openUpdate')}`);
  mailaiBindUI(chip, 'title', () => updateFlowText(ready ? (restarts ? 'restartHint' : diskImage ? 'dmgReady' : 'readyHint')
    : phase === 'restarting' ? 'restarting' : ['installer_opened','launched'].includes(phase) ? (diskImage ? 'dmgOpened' : 'openedHint') : 'downloadHint'));
  const meter = document.getElementById('companion-update-fill');
  if (meter) meter.style.width = `${ready ? 100 : Math.min(100, Math.max(0, Number(appUpdateTask.percent) || 0))}%`;
  document.getElementById('app-update-indicator')?.classList.toggle('hidden', !pending || phase === 'idle');
  if (shown && !document.hidden && (wasHidden || previousPhase !== chip.dataset.phase)) {
    window.mailaiCompanionMotion?.react(ready ? 'happy' : 'greet', document.getElementById('assistant-orb'));
  }
}

function applyAppUpdateTask(state) {
  if (!state || (state.updated_at && appUpdateTask.updated_at > state.updated_at)) return;
  // A ready package for an older release is not an install action for a newer one.
  if (!state.running && appUpdateLastCheck && (!appUpdateLastCheck.available ||
      (state.release && state.release.install_method !== appUpdateLastCheck.install_method) ||
      (state.version && state.version !== appUpdateLastCheck.latest_version))) {
    state = {status:'idle', phase:'idle', running:false, updated_at:state.updated_at};
    availableAppUpdate = appUpdateLastCheck.available ? appUpdateLastCheck : null;
  }
  appUpdateTask = state;
  if (state.release && (state.running || !availableAppUpdate)) {
    availableAppUpdate = state.release;
    renderAppUpdateDialog();
  }
  if (state.phase !== 'idle') renderUpdateProgress(state);
  else document.getElementById('update-download-progress')?.classList.add('hidden');
  renderAppUpdateControls();
}

async function refreshAppUpdateTask() {
  const revision = ++appUpdateStatusRevision;
  const state = await api('/api/system/update/install/status');
  if (revision === appUpdateStatusRevision) applyAppUpdateTask(state);
  return appUpdateTask;
}

function showAppUpdate(result) {
  availableAppUpdate = result;
  const dialog = document.getElementById('update-dialog');
  if (!dialog) return;
  renderAppUpdateDialog();
  renderAppUpdateControls();
  if (!dialog.open) dialog.showModal();
  renderCompanionUpdate();
  // Opening a dialog must neither reset a live task nor start another download.
  void refreshAppUpdateTask().then(state => {
    if (state.running) void monitorAppUpdateInstall().catch(() => {});
  }).catch(() => {});
}

function deferAppUpdate() {
  if (!availableAppUpdate) return;
  try { localStorage.setItem('mailai-update-deferred', JSON.stringify({version:availableAppUpdate.latest_version, until:Date.now()+24*60*60*1000})); } catch (_) {}
  renderAppUpdateControls();
}

function appUpdateWasDeferred(version) {
  try { const saved=JSON.parse(localStorage.getItem('mailai-update-deferred') || 'null'); return saved?.version===version && saved.until>Date.now(); } catch (_) { return false; }
}

function formatUpdateBytes(value) {
  const size = Math.max(0, Number(value) || 0);
  if (size < 1024) return `${size} B`;
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 ** 2).toFixed(1)} MB`;
}

function renderUpdateProgress(state) {
  const box = document.getElementById('update-download-progress');
  if (!box) return;
  const phase = state.phase || 'queued';
  const total = Math.max(0, Number(state.total) || 0);
  const downloaded = Math.max(0, Number(state.downloaded) || 0);
  const percent = total ? Math.min(100, Math.max(0, Number(state.percent) || Math.round(downloaded * 100 / total))) : 0;
  const labels = {
    get queued() { return mailaiText('正在准备更新'); }, get checking() { return mailaiText('正在确认版本'); }, get downloading() { return mailaiText('正在下载安装包'); },
    get verifying() { return mailaiText('正在校验安装包'); }, get verified() { return mailaiText('校验完成'); }, get launching() { return mailaiText('正在启动安装程序'); },
    get installing() { return mailaiText('等待授权并安装'); }, get installed() { return mailaiText('安装完成'); }, get launched() { return mailaiText('安装程序已启动'); }, get failed() { return mailaiText('更新未完成'); },
    get installer_opened() { return availableAppUpdate?.install_method === 'mac-dmg' ? updateFlowText('dmgTitle') : mailaiText('macOS 安装器已打开'); },
    get restarting() { return updateFlowText('restarting'); },
    get ready() { return updateFlowText('ready'); },
  };
  box.classList.remove('hidden');
  box.classList.toggle('running', !!state.running);
  box.classList.toggle('indeterminate', !total && state.running);
  box.classList.toggle('verifying', phase === 'verifying' || phase === 'verified');
  box.classList.toggle('complete', phase === 'ready' || phase === 'launched' || phase === 'installed' || phase === 'installer_opened');
  box.setAttribute('aria-valuenow', String(percent));
  mailaiBindUI(document.getElementById('update-progress-label'), "textContent", () => (labels[phase] || appUpdateMessage(state.message) || mailaiText('正在更新')));
  mailaiBindUI(document.getElementById('update-progress-percent'), "textContent", () => (total ? `${percent}%` : state.running ? mailaiText('连接中') : ''));
  document.getElementById('update-progress-fill').style.width = `${total ? percent : 36}%`;
  mailaiBindUI(document.getElementById('update-progress-detail'), 'textContent', () => {
    let detail = state.message || '';
    // A stalled dialog must explain itself: "更新未完成" alone leaves the cause invisible.
    if (phase === 'failed' && state.error) detail = state.error;
    if (phase === 'downloading' && total) {
      detail = `${formatUpdateBytes(downloaded)} / ${formatUpdateBytes(total)}`;
      if (state.speed_bps) detail += mailaiTemplate` · ${formatUpdateBytes(state.speed_bps)}/秒`;
    } else if (phase === 'verifying') detail = mailaiText('正在核对 SHA-256，确保安装包完整且未被篡改…');
    else if (phase === 'ready') detail = `${formatUpdateBytes(total)} · ${mailaiText('安装包已下载并校验通过')}`;
    else if (phase === 'installing') detail = mailaiText('请在 macOS 弹出的授权窗口中确认；安装完成后 MailAI 会重新打开。');
    else if (phase === 'installed') detail = mailaiText('安装完成，正在重新打开 MailAI。');
    else if (phase === 'launched') detail = mailaiText('请按系统提示完成安装；完成后将尝试自动打开 MailAI。');
    else if (phase === 'installer_opened') detail = availableAppUpdate?.install_method === 'mac-dmg' ? updateFlowText('dmgOpened') : mailaiText('安装包已下载并校验。请在 macOS 安装器中继续安装；取消安装不会更改当前版本。');
    return appUpdateMessage(detail);
  });
}

function waitForUpdateProgress() {
  const visible = document.getElementById('update-dialog')?.open;
  return new Promise(resolve => setTimeout(resolve, document.hidden ? 10000 : visible ? 400 : 2500));
}

function monitorAppUpdateInstall() {
  if (appUpdateMonitor) return appUpdateMonitor;
  appUpdateMonitor = (async () => {
    while (appUpdateTask.running) {
      await waitForUpdateProgress();
      const state = await refreshAppUpdateTask();
      if (!state.running) return state;
    }
    return appUpdateTask;
  })().finally(() => { appUpdateMonitor = null; });
  return appUpdateMonitor;
}

async function checkForAppUpdate(manual = false) {
  const revision = ++appUpdateCheckRevision;
  const button = document.getElementById('btn-check-update');
  if (manual && button) setLoading(button, true, mailaiText('检查中…'));
  const status = document.getElementById('app-update-status');
  if (manual && status) {
    status.dataset.updateState = 'neutral';
    mailaiBindUI(status, 'textContent', () => mailaiText(MAILAI_UI_COPY['update.checking'][0]));
  }
  try {
    const result = await api(`/api/system/update${manual ? '?force=true' : ''}`, {timeoutMs:35000});
    if (revision !== appUpdateCheckRevision) return result;
    appUpdateLastCheck = result;
    availableAppUpdate = result.available ? result : null;
    renderAppVersion(result);
    try { await refreshAppUpdateTask(); } catch (_) {}
    if (revision !== appUpdateCheckRevision) return result;
    if (appUpdateTask.running) void monitorAppUpdateInstall().catch(() => {});
    const newlyAvailable = result.available && appUpdateTask.phase === 'idle' && !appUpdateWasDeferred(result.latest_version);
    if (newlyAvailable && !manual && result.install_method === 'mac-app') {
      void installAppUpdate();
    } else if (result.available && (manual || newlyAvailable)) showAppUpdate(result);
    else if (result.available) renderAppUpdateControls();
    else if (manual) toast(appUpdateMessage(result.message) || (result.supported ? mailaiText('当前已是最新版本') : mailaiText('当前设备暂无对应安装包')), result.development ? 'info' : 'success');
    return result;
  } catch (error) {
    if (revision !== appUpdateCheckRevision) return;
    // Discovery may be offline while a previously accepted download is still
    // running, or a verified package is already waiting on disk.
    try {
      const state = await refreshAppUpdateTask();
      if (state.running) void monitorAppUpdateInstall().catch(() => {});
    } catch (_) {}
    if (revision !== appUpdateCheckRevision) return;
    if (status && appUpdateTask.phase === 'idle') {
      status.dataset.updateState = 'error';
      mailaiBindUI(status, 'textContent', () => mailaiText(MAILAI_UI_COPY['update.checkFailed'][0]));
    }
    if (manual) toast(appUpdateMessage(error.message), 'warn');
  } finally {
    if (manual && button) setLoading(button, false);
  }
}

async function installAppUpdate(event) {
  event?.preventDefault();
  if (appUpdateInstalling || appUpdateTask.running || appUpdateTask.phase === 'restarting' || !availableAppUpdate?.installable) return;
  const prepared = ['ready','installer_opened','launched'].includes(appUpdateTask.phase);
  const version = availableAppUpdate.latest_version;
  let accepted = false;
  appUpdateInstalling = true;
  appUpdateTask = {status:'running', phase:'queued', running:true, action:prepared ? 'install' : 'download', percent:0};
  renderAppUpdateControls();
  try {
    const started = await api(prepared ? `/api/system/update/install/ready?version=${encodeURIComponent(version)}` : '/api/system/update/download', {method:'POST'});
    accepted = true;
    applyAppUpdateTask(started);
    const result = await monitorAppUpdateInstall();
    if (result.status === 'failed') throw new Error(result.error || mailaiText('更新未完成'));
    if (result.status === 'completed' && !['ready','restarting'].includes(result.phase)) {
      if (result.phase !== 'installer_opened') document.getElementById('update-dialog').close();
      toast(appUpdateMessage(result.message) || mailaiText('更新已完成'), result.phase === 'installer_opened' ? 'info' : 'success');
    }
  } catch (error) {
    // A failed POST may still have reached the server. Recover its real state
    // before allowing retry; the shared backend guard also prevents duplicates.
    if (!accepted) {
      let recovered = null;
      try { recovered = await refreshAppUpdateTask(); } catch (_) {}
      if (!recovered || recovered.phase === 'idle') {
        applyAppUpdateTask({status:'failed', phase:'failed', running:false, action:prepared ? 'install' : 'download', error:error.message});
      } else if (recovered.running) void monitorAppUpdateInstall().catch(() => {});
    }
    toast(appUpdateMessage(error.message), 'error');
  } finally {
    appUpdateInstalling = false;
    renderAppUpdateControls();
  }
}

async function showInterruptedAppUpdateOutcome() {
  // Confirm the running version after macOS Installer replaces and reopens
  // the app. Also consume completion markers from older update versions.
  for (let attempt = 0; attempt < 90; attempt++) {
    let outcome;
    try { outcome = await api('/api/system/update/install/outcome'); }
    catch (_) { return; }
    if (outcome.status === 'success') {
      toast(appUpdateMessage(outcome.message) || mailaiText('MailAI 已更新'), 'success');
      if (outcome.version && (outcome.highlights?.length || outcome.notes)) {
        showPostUpdateWhatsNew(outcome);
      }
      return;
    }
    if (outcome.status === 'failed') {
      toast(appUpdateMessage(outcome.message) || mailaiText('更新未完成'), 'error');
      return;
    }
    if (!outcome.pending) return;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

async function loadSystemConfig(prefetched=null) {
  const data = prefetched || await fetchSystemConfig();
  if (prefetched) preserveSidebarUnreadCounts(data);
  let restoredAccount;
  if (!_systemConfig && !selectedMailboxAccountId && !unifiedMailbox) {
    try {
      const savedAccountId = sessionStorage.getItem(MAILBOX_SCOPE_KEY);
      restoredAccount = data.accounts?.find(account => account.id === savedAccountId && account.credential_available && !account.credential_authorization_required);
    } catch (_) {}
    if (restoredAccount) browsingAccountId = restoredAccount.id;
  }
  if (data.accounts?.some(account => account.id === browsingAccountId)) {
    data.accounts.forEach(account => { account.active = account.id === browsingAccountId; });
    data.mail.user = data.accounts.find(account => account.active).user;
  }
  _systemConfig = data;
  window.assistantAttachments?.refresh();
  window.mailOnboarding?.configChanged(data);
  const model = data.model || {};
  if (!window.mailaiModelForm?.retainDraft()) {
    document.getElementById('model-provider').value = model.provider || 'custom';
    document.getElementById('model-extra-params').value = JSON.stringify(model.extra_params || {}, null, 2);
    document.getElementById('model-multimodal-enabled').checked = model.multimodal_enabled !== false;
    document.getElementById('model-document-input').value = model.document_input_mode || 'auto';
    document.getElementById('model-base-url').value = model.base_url || '';
    document.getElementById('model-name').value = model.model || '';
    document.getElementById('multimodal-model').value = model.multimodal_model || '';
    document.getElementById('model-api-key').value = '';
    mailaiBindUI(document.getElementById('model-api-key'), "placeholder", () => (model.api_key_masked ? mailaiTemplate`已配置 ${model.api_key_masked}，留空保持不变` : mailaiText('请输入 API Key')));
    document.getElementById('model-verify-ssl').checked = model.verify_ssl !== false;
    renderModelDataNotice(model.provider || 'custom', model.base_url || '');
    const modelStatus = document.getElementById('model-status');
    mailaiBindUI(modelStatus, "textContent", () => (model.verified ? mailaiText('已验证') : model.available ? mailaiText('已配置 · 待验证') : mailaiText('未配置')));
    modelStatus.className = `connection-status ${model.verified ? 'connected' : ''}`;
    window.mailaiModelForm?.loaded();
  }

  const mail = data.mail || {};
  const mailStatus = document.getElementById('mail-status');
  mailaiBindUI(mailStatus, "textContent", () => (mail.logged_in ? mailaiTemplate`已登录 · ${mail.user}` : mailaiText('未登录')));
  mailStatus.className = `connection-status ${mail.logged_in ? 'connected' : ''}`;
  const accountsHost = document.getElementById('saved-accounts');
  const accounts = data.accounts || [];
  const defaultMailbox = !selectedMailboxAccountId && !specialMailbox && !currentServerFolder && !currentFilter.status;
  if (restoredAccount && defaultMailbox) {
    selectedMailboxAccountId = restoredAccount.id;
    currentFilter.status = 'inbox';
  } else if (accounts.length < 2) {
    if (accounts.length === 1 && (defaultMailbox || unifiedMailbox)) {
      selectedMailboxAccountId = accounts[0].id;
      currentFilter.status = 'inbox';
    }
    unifiedMailbox = false;
  } else if (defaultMailbox) unifiedMailbox = true;
  renderSidebarAccounts();
  if (!accounts.some(account => account.id === selectedManagedAccountId)) {
    selectedManagedAccountId = (accounts.find(account => account.active) || accounts[0] || {}).id || '';
  }
  document.getElementById('account-count').textContent = String(accounts.length);
  accountsHost.classList.toggle('hidden', accounts.length < 1);
  accountsHost.innerHTML = accounts.length ? `<div class="saved-account-list">${accounts.map(account => {
    const state = account.credential_authorization_required ? mailaiText('等待解锁') : account.active ? (mailaiT('acct.stateActive') || '当前发件账号') : account.credential_available ? (mailaiT('acct.stateReady') || '已连接') : (mailaiT('acct.stateReauth') || '需重新登录');
    const stateClass = account.active ? 'current' : account.credential_available ? 'ready' : 'reauth';
    const selected = account.id === selectedManagedAccountId;
    return `<button type="button" class="saved-account ${account.active ? 'active' : ''} ${selected ? 'selected' : ''}" data-account-id="${esc(account.id)}" aria-pressed="${selected}" title="管理 ${esc(account.user)}" data-i18n-title="ui.e3ee2c47a190">
      <span class="saved-account-avatar">${esc(accountMark(account))}</span>
      <span class="saved-account-identity"><b>${esc(account.user)}</b><small><i></i>${esc(account.host)}</small></span>
      <span class="saved-account-state ${stateClass}"><i></i>${mailaiLabelHTML(state)}</span>
      <svg class="saved-account-chevron" viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 10 3 3 6-6"/></svg>
    </button>`;
  }).join('')}</div>` : '';
  renderAccountSelection();
  return data;
}

function selectedManagedAccount() {
  return (_systemConfig?.accounts || []).find(account => account.id === selectedManagedAccountId) || null;
}

function renderAccountSelection() {
  const account = selectedManagedAccount();
  const panel = document.getElementById('account-selection-actions');
  const status = document.getElementById('mail-status');
  const editing = !document.getElementById('mail-add-panel').classList.contains('hidden');
  panel.classList.toggle('hidden', !account || editing);
  document.getElementById('account-empty-state').classList.toggle('hidden', Boolean(account) || editing);
  document.querySelectorAll('.saved-account').forEach(button => {
    const selected = button.dataset.accountId === selectedManagedAccountId;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  mailaiBindUI(status, "textContent", () => (account?.credential_authorization_required ? mailaiText('等待解锁') : account ? (account.credential_available ? (mailaiT('acct.credOk') || '授权码可用') : (mailaiT('acct.credNeeded') || '需要登录')) : (mailaiT('acct.notConnected') || '未连接')));
  status.className = `connection-status ${account?.credential_available ? 'connected' : account ? 'failed' : ''}`;
  if (!account) return;
  document.getElementById('selected-account-avatar').textContent = accountMark(account);
  mailaiBindUI(document.getElementById('selected-account-role'), "textContent", () => (account.active ? (mailaiT('acct.stateActive') || '当前发件账号') : (mailaiT('acct.roleConnected') || '已连接邮箱')));
  mailaiBindUI(document.getElementById('selected-account-name'), 'textContent', () => account.user);
  mailaiBindUI(document.getElementById('selected-account-help'), "textContent", () => (account.credential_authorization_required ? mailaiText('点击解锁。已迁移凭据共用保险库，取消后可再次尝试；完成旧凭据迁移或钥匙串锁定时可能需要系统确认。普通升级会复用授权。') : account.credential_available
    ? (account.credential_migrated ? mailaiText('已迁入加固后的统一保险库，其他已迁移邮箱共用一次解锁。') : account.credential_storage === 'session' ? (mailaiT('acct.helpSession') || '授权码仅本次运行有效，退出软件后需要重新登录') : (mailaiT('acct.helpSaved') || '连接信息已保存，可随时更新授权码'))
    : (mailaiT('acct.helpMissing') || '本机没有可用授权码，请重新登录')));
  mailaiBindUI(document.getElementById('btn-manage-mail'), "textContent", () => (account.credential_authorization_required ? mailaiText('解锁凭据') : account.credential_available ? (mailaiT('acct.updateBtn') || '更新登录信息') : (mailaiT('acct.reloginBtn') || '重新登录')));
  mailaiBindUI(document.getElementById('selected-account-state'), "textContent", () => (mailaiSystemMessage(account.sync_error) ? (mailaiT('acct.syncFailed') || '最近同步失败') : account.last_sync ? (mailaiT('acct.lastSync') || '最近同步：') + fmtDate(account.last_sync) : (mailaiT('acct.noSync') || '尚无成功同步记录')));
  mailaiBindUI(document.getElementById('selected-account-host'), "textContent", () => (account.host || (mailaiT('acct.autoHost') || '自动识别')));
}

function resetMailAddForm(account = null) {
  const userInput = document.getElementById('mail-user');
  const hostInput = document.getElementById('mail-host');
  userInput.value = account?.user || '';
  userInput.readOnly = Boolean(account);
  document.getElementById('mail-password').value = '';
  mailaiBindUI(document.getElementById('mail-password'), "placeholder", () => (mailaiText('请输入密码或客户端授权码')));
  hostInput.value = account?.host || '';
  hostInput.readOnly = Boolean(account);
  document.getElementById('mail-port').value = account?.port || 993;
  document.getElementById('mail-smtp-host').value = account?.smtp_host || '';
  document.getElementById('mail-smtp-port').value = account?.smtp_port || 465;
  document.getElementById('mail-ssl').checked = account?.ssl !== false;
  document.getElementById('mail-smtp-ssl').checked = account?.smtp_ssl !== false;
  document.getElementById('mail-smtp-starttls').checked = account?.smtp_starttls === true;
  document.getElementById('mail-verify-ssl').checked = account?.verify_ssl !== false;
  mailaiBindUI(document.getElementById('mail-provider-hint'), "textContent", () => (account
    ? mailaiText('邮箱账号和收件服务器保持不变，可更新授权码及发件设置')
    : mailaiText('输入邮箱地址后自动识别收发服务器')));
}

function openMailAddPanel(account = null, direct = false) {
  if (!direct && window.mailaiMailLogin) return window.mailaiMailLogin.open({account});
  resetMailAddForm(account);
  document.getElementById('mail-add-panel').dataset.accountId = account?.id || '';
  mailaiBindUI(document.getElementById('mail-add-title'), "textContent", () => (account ? (mailaiT('acct.updateBtn') || '更新登录信息') : (mailaiT('acct.addTitle') || '新增邮箱')));
  mailaiBindUI(document.getElementById('btn-connect-mail').querySelector('span'), "textContent", () => (account ? mailaiText('验证并保存') : mailaiText('新增邮箱')));
  document.getElementById('mail-add-panel').classList.remove('hidden');
  document.getElementById('btn-add-mail').classList.add('hidden');
  document.getElementById('account-selection-actions').classList.add('hidden');
  document.getElementById('account-empty-state').classList.add('hidden');
  document.getElementById('mail-config-form').classList.add('editor-open');
  document.getElementById('mail-user').focus();
  if (account?.user && !account.smtp_host) discoverMailProvider(account.user, 'mail');
}

function closeMailAddPanel() {
  document.getElementById('mail-add-panel').classList.add('hidden');
  document.getElementById('btn-add-mail').classList.remove('hidden');
  document.getElementById('mail-config-form').classList.remove('editor-open');
  resetMailAddForm();
  document.getElementById('mail-add-panel').dataset.accountId = '';
  renderAccountSelection();
}

function showSystemView(tab = 'preferences') {
  closeAssistant();
  hideDashboard();
  hideRulesView(false);
  document.querySelector('.layout').classList.add('hidden');
  document.getElementById('system-view').classList.remove('hidden');
  selectSystemTab(tab);
  if (typeof loadWorkspacePreferences === 'function') loadWorkspacePreferences();
  loadSystemConfig().catch(e => toast(mailaiText('加载系统配置失败：') + mailaiSystemMessage(e.message), 'error'));
  if (tab === 'maintenance') loadBackups();
}

function hideSystemView(force = false) {
  if (!force && _systemConfig && !_systemConfig.mail?.logged_in) {
    selectSystemTab('account');
    toast(mailaiText('请先登录邮箱账号'), 'error');
    return;
  }
  document.getElementById('system-view').classList.add('hidden');
  if (document.getElementById('dashboard-view').classList.contains('hidden') &&
      document.getElementById('rules-view').classList.contains('hidden')) {
    document.querySelector('.layout').classList.remove('hidden');
  }
}

function renderMessageRecipients(e) {
  const to = recipientEmails(e.to_addr);
  const cc = recipientEmails(e.cc_addr);
  const row = (label, addresses) => `<div class="meta-recipient-row"><span class="meta-label">${label}</span><span class="recipient-full-line">${renderRecipients(addresses.join(', '), e.recipient_names, true)}<span class="recipient-count">${(mailaiT('read.peopleCount') || '共 {n} 人').replace('{n}', addresses.length)}</span></span></div>`;
  const preview = to.map(address => esc(e.recipient_names?.[address.toLowerCase()] || address)).join('、');
  return `<div class="message-recipients"><details><summary><span class="recipient-collapsed-copy"><span class="meta-label" data-i18n="read.to">${mailaiT('read.to') || '收件人：'}</span>${preview || '—'}</span><span class="recipient-expand-label" data-i18n="common.expand">${mailaiT('common.expand') || '展开'}</span><span class="recipient-collapse-label" data-i18n="common.collapse">${mailaiT('common.collapse') || '收起'}</span></summary><div class="recipient-details">${row(mailaiT('read.to') || '收件人：', to)}${cc.length ? row(mailaiT('read.cc') || '抄送：', cc) : ''}</div></details></div>`;
}

function renderRecipients(raw, names = {}, full = false) {
  const recipients = recipientEmails(raw);
  if (!recipients.length) return '<span class="recipient-empty">-</span>';
  const button = address => {
    const name = names?.[address.toLowerCase()] || '';
    const label = name ? `${name}，${address}` : address;
    return `<button type="button" class="recipient-chip ${name ? 'has-name' : ''}" data-compose-recipient="${esc(address)}" title="给 ${esc(label)} 写邮件" aria-label="给 ${esc(label)} 写邮件" data-i18n-title="ui.79e46af7e779" data-i18n-aria="ui.4bf3d5bf7b65"><span>${esc(name || address)}</span>${name ? `<small>${esc(address)}</small>` : ''}</button>`;
  };
  if (full || recipients.length <= 3) return `<span class="recipient-simple recipient-compact-list">${recipients.map(button).join('')}</span>`;

  return `
    <span class="recipient-field">
      <span class="recipient-inline-list">${recipients.map(button).join('')}</span>
      <span class="recipient-controls"><span class="recipient-count"><span data-i18n="ui.7c8b00745ab0">共 ${recipients.length} 人</span></span>
      <button type="button" class="recipient-toggle" aria-expanded="false" onclick="toggleRecipients(this)"><span data-i18n="ui.00bd3960fea8">展开</span></button></span>
    </span>
  `;
}

function renderSenderContact(name, address) {
  const senderAddress = String(address || '').trim();
  const senderName = String(name || '').trim();
  if (!senderAddress) return `<span>${esc(senderName || '-')}</span>`;
  const hasUsefulName = senderName && senderName.toLowerCase() !== senderAddress.toLowerCase();
  const label = hasUsefulName ? `${senderName}，${senderAddress}` : senderAddress;
  return `<button type="button" class="sender-contact-link ${hasUsefulName ? 'has-name' : ''}" data-compose-recipient="${esc(senderAddress)}" title="给 ${esc(label)} 写邮件" aria-label="给 ${esc(label)} 写邮件" data-i18n-title="ui.79e46af7e779" data-i18n-aria="ui.4bf3d5bf7b65"><span>${esc(hasUsefulName ? senderName : senderAddress)}</span>${hasUsefulName ? `<small>${esc(senderAddress)}</small>` : ''}</button>`;
}

document.addEventListener('click', event => {
  const recipient = event.target.closest?.('[data-compose-recipient]');
  if (!recipient) return;
  event.preventDefault();
  event.stopPropagation();
  openCompose({to_addr:recipient.dataset.composeRecipient});
}, true);

function toggleRecipients(button) {
  const field = button.closest('.recipient-field');
  const expanded = button.getAttribute('aria-expanded') === 'true';
  button.setAttribute('aria-expanded', String(!expanded));
  mailaiBindUI(button, "textContent", () => (expanded ? (mailaiT('common.expand') || '展开') : (mailaiT('common.collapse') || '收起')));
  field.classList.toggle('expanded', !expanded);
}

function externalLinkUrl(value, base = location.href) {
  try {
    const url = new URL(String(value || '').trim(), base);
    if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) return '';
    if (['http:', 'https:'].includes(url.protocol) && url.origin === location.origin) return '';
    return url.href;
  } catch (_) { return ''; }
}

function protectRichEmailLinks(html) {
  // Keep real hrefs so WKWebView's native policy can route links if the frame
  // callback is unavailable. Its mailto fallback returns to MailAI's composer;
  // only http(s) destinations are allowed to leave the application.
  let content = String(html || '').replace(/<!doctype[^>]*>/ig, '');
  content = content.replace(/<base\b[^>]*>/ig, '');
  content = content.replace(/<meta\b[^>]*http-equiv\s*=\s*(?:["']?refresh["']?)[^>]*>/ig, '');
  return content.replace(/<(a|area)\b[^>]*>/ig, tag => {
    const match = tag.match(/\shref\s*=\s*(?:(["'])(.*?)\1|([^\s>]+))/i);
    if (!match) return tag;
    const quote = match[1] || '"';
    const raw = (match[2] ?? match[3] ?? '').slice(0, 4096);
    const safeRaw = quote === '"' ? raw.replace(/"/g, '&quot;') : raw.replace(/'/g, '&#39;');
    const inert = tag.replace(match[0], '')
      .replace(/\s(?:target|ping|onclick)\s*=\s*(?:(["']).*?\1|[^\s>]+)/ig, '');
    return inert.replace(/^<(a|area)\b/i, `<$1 data-mailai-href=${quote}${safeRaw}${quote} href=${quote}${safeRaw}${quote}`);
  });
}

function mailtoComposeSeed(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (url.protocol !== 'mailto:') return null;
    let path = url.pathname || '';
    try { path = decodeURIComponent(path); } catch (_) {}
    const cleanRecipients = input => normalizeRecipientText(String(input || '').replace(/[\r\n]/g, '').slice(0, 4000));
    const params = url.searchParams;
    const to = [path, ...params.getAll('to')].filter(Boolean).join(', ');
    const body = (params.get('body') || '').replace(/\r\n?/g, '\n').slice(0, 20000);
    return {
      mode: 'compose',
      to_addr: cleanRecipients(to),
      cc_addr: cleanRecipients(params.getAll('cc').join(', ')),
      bcc_addr: cleanRecipients(params.getAll('bcc').join(', ')),
      subject: (params.get('subject') || '').replace(/[\r\n]/g, ' ').trim().slice(0, 998),
      message_html: esc(body).replace(/\n/g, '<br>'),
    };
  } catch (_) { return null; }
}

function openMailtoCompose(value) {
  const seed = mailtoComposeSeed(value);
  if (!seed || !seed.to_addr) {
    toast(mailaiText('邮箱地址无效，无法打开写邮件'), 'warn');
    return false;
  }
  openCompose(seed);
  return true;
}
window.mailaiOpenMailto = openMailtoCompose;

function openSafeMailLink(url) {
  if (String(url || '').toLowerCase().startsWith('mailto:')) {
    openMailtoCompose(url);
    return Promise.resolve();
  }
  return openExternalLink(url);
}

async function openExternalLink(url) {
  if (window.pywebview?.api?.open_external_url) {
    const result = await window.pywebview.api.open_external_url(url);
    if (!result?.ok) throw new Error(mailaiText('系统浏览器未能打开链接'));
    return;
  }
  // noopener deliberately returns null even when the browser opens the tab.
  window.open(url, '_blank', 'noopener,noreferrer');
}

function handleExternalLinkClick(event) {
  const anchor = event.target.closest?.('a[href]');
  if (!anchor || anchor.hasAttribute('download')) return;
  const url = externalLinkUrl(anchor.getAttribute('href'));
  if (!url) return;
  event.preventDefault();
  event.stopPropagation();
  openSafeMailLink(url).catch(error => toast(mailaiText('链接打开失败：') + (mailaiSystemMessage(error?.message) || error), 'error'));
}

document.addEventListener('click', handleExternalLinkClick, true);

function richEmailDocument(html, allowRemote = true, composePreview = false) {
  const content = protectRichEmailLinks(html).replace(/\/api\/emails\/\d+\/inline\/\d+(?:\?mailai_account=[a-zA-Z0-9_-]+)?/g, path => path.includes('?') ? path : mailboxResourceUrl(path));
  const theme = !composePreview && document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  return `<!doctype html><html data-mailai-theme="${theme}"><head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data:${allowRemote ? ' http: https:' : ''}; style-src 'unsafe-inline'; font-src data:;">
    <style>
      :root{color-scheme:light;--mailai-paper:#ffffff;--mailai-soft:#f5f7f9;--mailai-ink:#252d29;--mailai-muted:#606d67;--mailai-accent:#28705a;--mailai-line:#dfe5e8}*{box-sizing:border-box}html,body{margin:0;padding:0;overflow:hidden;color:var(--mailai-ink)}
      body{padding:6px 4px 18px;font:15px/1.8 -apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;overflow-wrap:anywhere}
      img{max-width:100%;height:auto}table{max-width:100%;border-collapse:collapse}a{color:var(--mailai-accent);text-decoration:none}
      ${window.MAILAI_READER_HISTORY_CSS || ''}
      pre{white-space:pre-wrap}
      html[data-mailai-original-paper]{background-color:white}
      html[data-mailai-theme="dark"]{color-scheme:dark;--mailai-paper:#1c2227;--mailai-soft:#232a30;--mailai-ink:#edf1f5;--mailai-muted:#9fb0a8;--mailai-accent:#8ddfb2;--mailai-line:#333e47;background:var(--mailai-paper)}
      html[data-mailai-theme="dark"] body{color:var(--mailai-ink);background:var(--mailai-paper)!important}
      html[data-mailai-theme="dark"] body a{color:var(--mailai-accent)}
      html[data-mailai-theme="dark"] body blockquote{color:var(--mailai-muted)}
      html[data-mailai-theme="dark"] body blockquote blockquote{background:transparent!important;border:0!important}
      ${composePreview ? 'html,body{min-height:100%;overflow:auto;background:#fff!important}body{max-width:760px;margin:0 auto;padding:30px 34px 48px;color:#26352d;font:15px/1.8 Arial,"PingFang SC","Microsoft YaHei",sans-serif}blockquote{margin:16px 0 0!important;padding:12px 0 0!important;border:0!important;border-top:1px solid #e5eae7!important;border-radius:0!important;background:transparent!important;opacity:1!important;color:#64766b}' : ''}
    </style></head><body>${content}</body></html>`;
}

const richEmailFrames = new Set();
function richEmailColor(value) {
  const parts = String(value || '').match(/[\d.]+/g)?.map(Number) || [];
  if (parts.length < 3) return null;
  return {rgb:parts.slice(0, 3), alpha:parts.length > 3 ? parts[3] : 1};
}

function richEmailLuminance(rgb) {
  const channels = rgb.map(value => {
    const channel = Math.max(0, Math.min(255, value)) / 255;
    return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
  });
  return .2126 * channels[0] + .7152 * channels[1] + .0722 * channels[2];
}

function richEmailBasePalette(theme) {
  const root = globalThis.document?.documentElement;
  const style = root?.dataset?.theme === theme ? globalThis.getComputedStyle?.(root) : null;
  const token = (name, fallback) => {
    const value = style?.getPropertyValue(name).trim();
    return /^#[\da-f]{6}$/i.test(value || '') ? value : fallback;
  };
  const dark = theme === 'dark';
  return {
    paper:token('--desk-surface', dark ? '#1c2227' : '#ffffff'),
    soft:token('--desk-muted-surface', dark ? '#232a30' : '#f5f7f9'),
    ink:token('--desk-ink', dark ? '#edf1f5' : '#20272e'),
    muted:token('--desk-muted', dark ? '#b4bfc9' : '#52606c'),
    link:token('--desk-accent', dark ? '#8ac5a5' : '#2e7357'),
    line:token('--desk-line', dark ? '#333e47' : '#d9dfe5'),
  };
}

function restoreRichEmailThemeOverrides(frame) {
  for (const item of frame._mailThemeOverrides || []) {
    if (!item.node?.isConnected) continue;
    if (item.value) item.node.style.setProperty(item.property, item.value, item.priority);
    else item.node.style.removeProperty(item.property);
  }
  frame._mailThemeOverrides = [];
}

// Only treat artwork behind a substantial part of the letter as stationery.
function richEmailStationery(frame, doc) {
  if (frame._stationeryDocument === doc) return frame._stationerySurfaces;
  const surfaces = [];
  if (doc.body.querySelector) {
    // Inspect sender styles before the dark reader covers a body background.
    doc.documentElement.setAttribute('data-mailai-theme', 'light');
    const wrappers = 'div,table,td,section,article,main,blockquote';
    const selector = doc.body.querySelector('style') ? wrappers : '[background],[style*="background" i]';
    let minimumText;
    for (const node of [doc.body, ...doc.body.querySelectorAll(selector)]) {
      if (node !== doc.body && !node.matches(wrappers)) continue;
      const image = doc.defaultView.getComputedStyle(node).backgroundImage;
      if (!image || image === 'none') continue;
      minimumText ??= Math.max(1, doc.body.textContent.trim().length / 2);
      if (node.textContent.trim().length >= minimumText) surfaces.push(node);
    }
  }
  frame._stationeryDocument = doc;
  frame._stationerySurfaces = surfaces;
  return surfaces;
}

function updateStationeryControl(frame, visible) {
  if (!visible && !frame._stationeryButton) return;
  let button = frame._stationeryButton;
  if (!button) {
    const host = frame.parentElement;
    const title = host?.previousElementSibling;
    if (!host) return;
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'stationery-mode';
    if (title?.matches('.section-title')) title.append(button);
    else host.prepend(button);
    button.addEventListener('click', () => {
      frame._darkStationery = !frame._darkStationery;
      applyRichEmailFrameTheme(frame);
    });
    frame._stationeryButton = button;
  }
  button.hidden = !visible;
  mailaiBindUI(button, 'textContent', () => frame._darkStationery
    ? (mailaiT('read.originalPaper') || '查看原始信纸')
    : (mailaiT('read.darkPaper') || '深色阅读'));
}

function applyRichEmailFrameTheme(frame, theme = document.documentElement.dataset.theme) {
  const doc = frame.contentDocument;
  if (!doc?.body) return;
  restoreRichEmailThemeOverrides(frame);
  const stationery = richEmailStationery(frame, doc);
  updateStationeryControl(frame, theme === 'dark' && stationery.length > 0);
  if (stationery.length && (theme !== 'dark' || !frame._darkStationery)) {
    doc.documentElement.setAttribute('data-mailai-theme', 'light');
    doc.documentElement.setAttribute('data-mailai-original-paper', '');
    doc.getElementById('mailai-reader-theme')?.remove();
    doc.getElementById('mailai-reward-theme')?.remove();
    return;
  }
  doc.documentElement.removeAttribute?.('data-mailai-original-paper');
  doc.documentElement.setAttribute('data-mailai-theme', theme === 'dark' ? 'dark' : 'light');
  const basePalette = richEmailBasePalette(theme);
  // The frame shares the workspace paper, including when switched while mounted.
  // Light-mode sender backgrounds, inline colors and images remain original.
  if (doc.createElement && doc.head) {
    let sheet = doc.getElementById('mailai-reader-theme');
    if (!sheet) { sheet=doc.createElement('style');sheet.id='mailai-reader-theme';doc.head.append(sheet); }
    sheet.textContent=`html[data-mailai-theme]{--mailai-paper:${basePalette.paper};--mailai-soft:${basePalette.soft};--mailai-ink:${basePalette.ink};--mailai-muted:${basePalette.muted};--mailai-accent:${basePalette.link};--mailai-line:${basePalette.line};background:${basePalette.paper}}html[data-mailai-theme] body{color:${basePalette.ink}}html[data-mailai-theme="dark"] body{background:${basePalette.paper}!important}html[data-mailai-theme] body a{color:${basePalette.link}}html[data-mailai-theme] body blockquote{color:${basePalette.muted};border-color:${basePalette.line}}`;
  }
  const rewardRoot=globalThis.document?.documentElement;
  const rewardStyle=rewardRoot?.dataset?.rewardTheme && globalThis.getComputedStyle?.(rewardRoot);
  const rewardColor=name=>{
    const value=rewardStyle?.getPropertyValue(`--reward-${name}`).trim();
    return /^#[\da-f]{6}$/i.test(value || '') ? value : null;
  };
  const quietReward=['theme_monochrome','theme_baowu'].includes(rewardRoot?.dataset?.rewardTheme);
  const paper=rewardColor(quietReward?'surface':'soft'),soft=rewardColor('soft'),ink=rewardColor('ink'),muted=rewardColor('muted'),link=rewardColor('accent'),line=rewardColor('line');
  let rewardSheet=doc.getElementById?.('mailai-reward-theme');
  if (paper && ink && link) {
    if (!rewardSheet) { rewardSheet=doc.createElement('style');rewardSheet.id='mailai-reward-theme';doc.head.append(rewardSheet); }
    const linkDecoration=quietReward?';text-decoration:underline;text-underline-offset:2px':'';
    const quoteSoft=(soft && soft !== paper) ? soft : `color-mix(in srgb,${ink} 4%,${paper})`;
    const quoteMuted=muted || basePalette.muted;
    const quoteLine=line || basePalette.line;
    rewardSheet.textContent=`html[data-mailai-theme]{--mailai-paper:${paper};--mailai-soft:${quoteSoft};--mailai-ink:${ink};--mailai-muted:${quoteMuted};--mailai-accent:${link};--mailai-line:${quoteLine}}html[data-mailai-theme],html[data-mailai-theme] body{background:${paper}!important;color:${ink}}html[data-mailai-theme] body a{color:${link}${linkDecoration}}html[data-mailai-theme] body blockquote{color:${quoteMuted};border-color:${quoteLine}}`;
  } else rewardSheet?.remove();
  if (theme !== 'dark') {
    const lightPaper = paper || basePalette.paper;
    if (rewardSheet && lightPaper && !/^#fff(?:fff)?$/i.test(lightPaper) && typeof window !== 'undefined' && window.mailaiMeltLightEmailPatches) {
      const overrides = frame._mailThemeOverrides = [];
      const override = (node, property, value) => {
        overrides.push({node, property, value:node.style.getPropertyValue(property), priority:node.style.getPropertyPriority(property)});
        node.style.setProperty(property, value, 'important');
      };
      window.mailaiMeltLightEmailPatches(doc, richEmailColor, override);
    }
    return;
  }
  const darkPaper=paper || basePalette.paper,darkInk=ink || basePalette.ink,darkLink=link || basePalette.link;
  const darkPaperRgb=[1,3,5].map(index=>parseInt(darkPaper.slice(index,index+2),16));
  const overrides = frame._mailThemeOverrides = [];
  const override = (node, property, value) => {
    overrides.push({node, property, value:node.style.getPropertyValue(property), priority:node.style.getPropertyPriority(property)});
    node.style.setProperty(property, value, 'important');
  };
  for (const surface of stationery) override(surface, 'background-image', 'none');
  const nodes = [doc.body, ...doc.body.querySelectorAll('*')].slice(0, 3000);
  // Convert light message surfaces together with their text. Inline important
  // backgrounds need inline overrides too; stylesheet rules alone lose to them.
  for (const node of nodes) {
    if (node.matches?.('img,svg,path,video,canvas,picture,source')) continue;
    const background = richEmailColor(doc.defaultView.getComputedStyle(node).backgroundColor);
    if (background?.alpha > .55 && richEmailLuminance(background.rgb) > .5) override(node, 'background-color', darkPaper);
  }
  const backgroundCache = new WeakMap();
  const effectiveBackground = node => {
    if (!node) return {rgb:darkPaperRgb, alpha:1};
    if (backgroundCache.has(node)) return backgroundCache.get(node);
    const own = richEmailColor(doc.defaultView.getComputedStyle(node).backgroundColor);
    const result = own?.alpha > .55 ? own : effectiveBackground(node.parentElement);
    backgroundCache.set(node, result);
    return result;
  };
  for (const node of nodes) {
    if (node.matches?.('img,svg,path,video,canvas,picture,source')) continue;
    const style = doc.defaultView.getComputedStyle(node);
    const foreground = richEmailColor(style.color);
    if (!foreground || foreground.alpha < .15) continue;
    const background = effectiveBackground(node);
    const foregroundLum = richEmailLuminance(foreground.rgb);
    const backgroundLum = richEmailLuminance(background.rgb);
    const contrast = (Math.max(foregroundLum, backgroundLum) + .05) / (Math.min(foregroundLum, backgroundLum) + .05);
    if (contrast < 4.5) override(node, 'color', backgroundLum > .5 ? '#29372f' : node.matches?.('a') ? darkLink : darkInk);
  }
}

function syncRichEmailFrameTheme(theme = document.documentElement.dataset.theme) {
  for (const frame of richEmailFrames) {
    try { applyRichEmailFrameTheme(frame, theme); } catch (_) {}
  }
}
document.addEventListener('mailai:themechange', event => syncRichEmailFrameTheme(event.detail?.theme));
document.addEventListener('mailai:reward-themechange', () => syncRichEmailFrameTheme());
// The frame stays script-disabled; only the parent-installed click listener can
// route web links externally or mail links into MailAI's composer.
async function copyRenderedMailImage(image) {
  const source = image.currentSrc || image.src;
  if (!source || !image.complete || !image.naturalWidth) throw new Error(mailaiText('图片尚未加载完成'));
  const url = new URL(source, location.href);
  const response = await fetch(source, {mode:'cors', credentials:url.origin === location.origin ? 'same-origin' : 'omit'});
  if (!response.ok) throw new Error(mailaiText('图片无法读取'));
  const original = await response.blob();
  if (!/^image\/(png|jpeg|gif|webp)$/i.test(original.type) || original.size > 20 * 1024 * 1024) throw new Error(mailaiText('图片格式或大小不支持复制'));
  let png = original;
  if (original.type !== 'image/png') {
    const bitmap = await createImageBitmap(original);
    try {
      if (bitmap.width * bitmap.height > 24_000_000) throw new Error(mailaiText('图片分辨率过大'));
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      png = await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(mailaiText('图片转换失败'))), 'image/png'));
    } finally { bitmap.close(); }
  }
  if (navigator.clipboard?.write && window.ClipboardItem) {
    try {
      await navigator.clipboard.write([new ClipboardItem({'image/png':png})]);
      return;
    } catch (error) {
      if (!window.pywebview?.api?.copy_image_png) throw error;
    }
  }
  if (!window.pywebview?.api?.copy_image_png) throw new Error(mailaiText('当前环境不支持图片剪贴板'));
  await window.pywebview.api.copy_image_png(await assistantImageDataUrl(png));
}

function installRichEmailImageCopy(doc, listeners) {
  const button = doc.createElement('button');
  button.type = 'button';
  button.setAttribute('data-mailai-copy-image', '');
  const style = doc.createElement('style');
  style.textContent = '[data-mailai-copy-image][aria-busy=true]::before{content:"";display:inline-block;width:10px;height:10px;margin-right:5px;border:1.5px solid currentColor;border-right-color:transparent;border-radius:50%;vertical-align:-1px;animation:mailaiCopyWorking .85s linear infinite}@keyframes mailaiCopyWorking{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){[data-mailai-copy-image]::before{animation:none!important}}';
  doc.head.append(style);
  mailaiBindUI(button, "textContent", () => (mailaiT('read.copyImage') || '复制图片'));
  mailaiBindUI(button, "@aria-label", () => (mailaiT('read.copyImage') || '复制这张邮件图片'));
  button.style.cssText = 'position:fixed;z-index:2147483647;display:none;padding:5px 9px;border:1px solid #cfe1d6;border-radius:8px;background:#f8fffa;color:#286b50;box-shadow:0 3px 12px #183e2b33;font:12px Arial,sans-serif;cursor:pointer';
  doc.body.append(button);
  let activeImage = null;
  const show = event => {
    if (button.disabled) return;
    const image = event.target?.closest?.('img');
    if (!image) { if (event.target !== button) button.style.display = 'none'; return; }
    activeImage = image;
    const rect = image.getBoundingClientRect();
    button.style.left = `${Math.max(6, Math.min(rect.right - 76, doc.documentElement.clientWidth - 82))}px`;
    button.style.top = `${Math.max(6, rect.top + 6)}px`;
    button.style.display = 'block';
  };
  const copy = async event => {
    event.preventDefault();
    if (!activeImage || button.disabled) return;
    const label = button.textContent;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    mailaiBindUI(button, "textContent", () => (currentI18nLanguage() === 'en' ? 'Copying…' : mailaiText('复制中…')));
    try { await copyRenderedMailImage(activeImage); toast(mailaiT('read.imageCopied') || '图片已复制，可粘贴到签名或其他位置', 'success'); }
    catch (error) { toast(mailaiText('复制图片失败：') + mailaiSystemMessage(error.message) + mailaiText('。外链图片可尝试右键复制。'), 'warn'); }
    finally { button.disabled = false; button.removeAttribute('aria-busy'); button.textContent = label; }
  };
  doc.addEventListener('pointerover', show);
  button.addEventListener('click', copy);
  listeners.push([doc, 'pointerover', show], [button, 'click', copy]);
}

let richEmailCleanupObserver;
function autoSizeRichEmailFrame(frame) {
  // One owner for detached frames: observers and image callbacks must not keep
  // whole email documents alive after the user selects another message.
  if (!richEmailCleanupObserver) {
    richEmailCleanupObserver = new MutationObserver(() => {
      for (const item of richEmailFrames) if (!item.isConnected) item._disposeRichEmail?.();
    });
    richEmailCleanupObserver.observe(document.body, {childList:true, subtree:true});
  }
  // Do not expose sender-white surfaces while remote images delay iframe.load.
  // The parent prepares the script-disabled document as soon as parsing ends.
  frame.style.visibility = 'hidden';
  let preparation = 0, queued = 0, disposed = false, preparedDocument = null, measured = '';
  const listeners = [];
  richEmailFrames.add(frame);
  frame._disposeRichEmail = () => {
    disposed = true;
    cancelAnimationFrame(preparation);
    cancelAnimationFrame(queued);
    frame._contentResizeObserver?.disconnect();
    listeners.forEach(([node, event, callback, capture]) => node.removeEventListener(event, callback, capture));
    frame._stationeryButton?.remove();
    frame._stationeryButton = null;
    richEmailFrames.delete(frame);
    frame._disposeRichEmail = null;
  };
  const prepare = () => {
    const doc = frame.contentDocument;
    if (disposed || !frame.isConnected || !doc?.body || doc.readyState === 'loading'
        || !doc.documentElement.hasAttribute('data-mailai-theme')) return false;
    if (preparedDocument === doc) return true;
    try {
      window.mailaiPrepareReadingMarkup?.(doc); frame.dispatchEvent(new Event('mailai-body-ready'));
      applyRichEmailFrameTheme(frame);
      const sizeKey = () => `${frame.clientWidth}:${doc.body.getBoundingClientRect().height}:${doc.body.scrollHeight}`;
      const resize = () => {
        if (queued || disposed) return;
        queued = requestAnimationFrame(() => {
          queued = 0;
          if (!frame.isConnected) { frame._disposeRichEmail?.(); return; }
          const host = frame.parentElement;
          const pane = frame.closest('.reading-pane');
          const prevScroll = pane ? pane.scrollTop : 0;
          const prevHeight = frame.offsetHeight;
          if (host && prevHeight > 280) host.style.minHeight = `${prevHeight}px`;
          // Measure from a fixed viewport, not from the height we just assigned.
          // Otherwise 100%/vh email layouts + padding can grow on every callback.
          frame.style.height = '280px';
          const natural = Math.max(doc.body.scrollHeight, doc.documentElement.scrollHeight, 280);
          const height = Math.min(natural, 30000);
          frame.style.height = `${height}px`;
          if (host) host.style.minHeight = '';
          if (pane && prevScroll > 0 && Math.abs(pane.scrollTop - prevScroll) > 1) pane.scrollTop = prevScroll;
          // Viewport-relative templates can expand again at the final height.
          // Keep their remainder reachable without entering another sizing loop.
          doc.body.style.setProperty('overflow-y', 'visible', 'important');
          const overflow = Math.max(doc.body.scrollHeight, doc.documentElement.scrollHeight) > height;
          frame.setAttribute('scrolling', overflow ? 'auto' : 'no');
          doc.documentElement.style.setProperty('overflow-y', overflow ? 'auto' : 'hidden', 'important');
          measured = sizeKey();
        });
      };
      const forwardShortcut = event => window.mailaiForwardMailShortcut?.(doc, event);
      doc.addEventListener('keydown', forwardShortcut);
      listeners.push([doc, 'keydown', forwardShortcut]);
      const openMailLink = event => {
        const anchor = event.target.closest?.('a[data-mailai-href],area[data-mailai-href]');
        if (!anchor) return;
        event.preventDefault();
        event.stopPropagation();
        const url = externalLinkUrl(anchor.getAttribute('data-mailai-href'));
        if (!url) {
          toast(mailaiText('出于安全考虑，仅支持打开 http、https 或 mailto 链接'), 'warn');
          return;
        }
        openSafeMailLink(url).catch(error => toast(mailaiText('链接打开失败：') + (mailaiSystemMessage(error?.message) || error), 'error'));
      };
      doc.addEventListener('click', openMailLink, true);
      listeners.push([doc, 'click', openMailLink, true]);
      const blockMailForm = event => { event.preventDefault(); toast(mailaiText('请使用邮件中的网页链接，表单不能在邮件正文内提交'), 'warn'); };
      doc.addEventListener('submit', blockMailForm, true);
      listeners.push([doc, 'submit', blockMailForm, true]);
      doc.addEventListener('toggle', resize, true);
      listeners.push([doc, 'toggle', resize, true]);
      doc.addEventListener('mailai-history-toggle', resize);
      listeners.push([doc, 'mailai-history-toggle', resize]);
      installRichEmailImageCopy(doc, listeners);
      resize();
      doc.querySelectorAll('img').forEach(image => {
        if (!image.complete) for (const event of ['load', 'error']) {
          image.addEventListener(event, resize, {once:true});
          listeners.push([image, event, resize]);
        }
      });
      if ('ResizeObserver' in window) {
        frame._contentResizeObserver = new ResizeObserver(() => {
          if (sizeKey() !== measured) resize();
        });
        frame._contentResizeObserver.observe(doc.body);
        frame._contentResizeObserver.observe(frame);
      }
      preparedDocument = doc;
    } catch (_) {
      // Preserve the readable document if optional sizing/copy setup fails.
      preparedDocument = doc;
    }
    frame.style.visibility = 'visible';
    return true;
  };
  const prepareWhenParsed = () => {
    if (disposed) return;
    if (!frame.isConnected) { frame._disposeRichEmail?.(); return; }
    if (!prepare()) preparation = requestAnimationFrame(prepareWhenParsed);
  };
  const onLoad = () => { if (prepare()) cancelAnimationFrame(preparation); };
  frame.addEventListener('load', onLoad);
  listeners.push([frame, 'load', onLoad]);
  preparation = requestAnimationFrame(prepareWhenParsed);
}

function mountRichEmailBody(e, allowRemote = true) {
  const host = document.getElementById('rich-email-body');
  if (!host || !e.body_html) return;
  const frame = document.createElement('iframe');
  frame.className = 'rich-email-frame';
  frame.setAttribute('sandbox', 'allow-same-origin allow-top-navigation-to-custom-protocols');
  mailaiBindUI(frame, "@title", () => (mailaiText('邮件原始 HTML 正文')));
  frame.setAttribute('scrolling', 'no');
  autoSizeRichEmailFrame(frame);
  frame.srcdoc = richEmailDocument(e.body_html, allowRemote);
  host.replaceChildren(frame);
  const remoteButton = document.getElementById('btn-load-remote-images');
  if (remoteButton) {
    mailaiBindUI(remoteButton, "textContent", () => (allowRemote ? mailaiText('外部图片已显示') : mailaiText('显示外部图片')));
    remoteButton.disabled = allowRemote;
  }
}

function renderFindings(items) {
  if (!Array.isArray(items) || !items.length) return "<li class=\"finding-empty\"><span data-i18n=\"ui.84d2c1ba68fb\">未发现需要特别留意的安全信号</span></li>";
  return items.map(f => {
    const title = f.title || f.name || mailaiText('需要留意的安全信号');
    const explanation = f.explanation || f.detail || mailaiText('请结合邮件内容确认是否符合预期。');
    const code = f.technical_code || f.code || '';
    const technicalDetail = f.technical_detail || f.detail || '';
    return `<li class="finding-item">
      <span class="finding-copy">
        <strong>${esc(mailaiSystemMessage(title))}</strong>
        <span class="finding-detail">${esc(mailaiSystemMessage(explanation))}</span>
        ${code ? `<span class="finding-tech" title="${esc(mailaiSystemMessage(technicalDetail))}"><span data-i18n="ui.212f4d277b9d">技术标识 ${esc(code)}</span></span>` : ''}
      </span>
      <span class="finding-weight" title="该信号计入规则分" data-i18n-title="ui.39d7df1b3067">+${Number(f.weight || 0)}</span>
    </li>`;
  }).join('');
}

function readingActionText(key) { return mailaiT(key) || MAILAI_UI_COPY[key][0]; }
const mailAnalysisBusy = new Set();
const mailAnalysisStates = new Map();
const mailAnalysisResuming = new Set();
function mailAnalysisKey(id, accountId) { return `${accountId}:${id}`; }
function isSelectedAnalysisMail(id, accountId) {
  return selectedEmailDetail?.id === id &&
    (selectedEmailAccountId || activeMailAccount()?.id || '') === accountId;
}

function mailAnalysisStatusText(task) {
  if (task.refreshFailed) return readingActionText('read.analysisRefreshFailed');
  if (task.state === 'failed') {
    return readingActionText('read.analysisFailed').replace('{error}', mailaiSystemMessage(task.error));
  }
  if (task.state === 'complete' && task.email) {
    const risk = getRiskLabel(task.email.score, task.email.verdict, task.email);
    return readingActionText('read.analysisResult').replace('{result}', risk.text).replace('{score}', Number(task.email.score || 0)) +
      (task.work_analysis ? '' : ' · ' + readingActionText('read.analysisNoSummary'));
  }
  if (task.state === 'complete') return readingActionText('read.analysisSyncing');
  const key = {queued:'read.analysisRunning', rules:'read.analysisStageRules',
    attachments:'read.analysisStageAttachments', model:'read.analysisStageModel', saving:'read.analysisStageSaving'}[task.stage];
  return readingActionText(key || 'read.analysisRunning');
}

function updateMailAnalysisUI(id, accountId) {
  if (!isSelectedAnalysisMail(id, accountId)) return;
  const key = mailAnalysisKey(id, accountId), task = mailAnalysisStates.get(key);
  const busy = mailAnalysisBusy.has(key);
  const busyText = task?.state === 'complete' ? 'read.analysisSyncing' : 'read.analysisRunning';
  document.querySelectorAll('[data-mail-analyze]').forEach(control => {
    control.disabled = busy;
    if (control.classList.contains('security-result-trigger')) return;
    mailaiBindUI(control, 'textContent', () => readingActionText(busy ? busyText :
      task?.state === 'failed' ? 'read.analysisRetry' : 'read.analyze'));
  });
  const result = document.querySelector('.security-result-trigger');
  if (result) {
    result.classList.toggle('is-analyzing', busy);
    const email = selectedEmailDetail;
    const riskLabel = () => getRiskLabel(email.score, email.verdict, email);
    mailaiBindUI(result.querySelector('b'), 'textContent', () => busy ? readingActionText(busyText) : riskLabel().text);
    const icon = result.querySelector('[data-mail-security-icon]');
    if (icon) {
      const severity = riskLabel().class;
      icon.textContent = busy ? '' : severity === 'muted' ? '…' : ['danger','warn'].includes(severity) ? '!' : '✓';
    }
    const action = result.querySelector('[data-mail-analysis-action]');
    if (action) {
      action.hidden = busy;
      mailaiBindUI(action, 'textContent', () => readingActionText(task?.state === 'failed' ? 'read.analysisRetry' : 'read.analyze'));
    }
  }
  const status = document.querySelector('[data-mail-analysis-status]');
  if (!status) return;
  status.hidden = !task;
  if (task) {
    status.dataset.state = task.state;
    mailaiBindUI(status.querySelector('[data-mail-analysis-message]'), 'textContent', () => mailAnalysisStatusText(task));
    status.querySelector('[data-mail-analysis-refresh]').hidden = !task.refreshFailed;
  }
}

function setMailAnalysisState(id, accountId, task) {
  mailAnalysisStates.set(mailAnalysisKey(id, accountId), task);
  updateMailAnalysisUI(id, accountId);
}

async function refreshMailAnalysisResult(id, accountId, task) {
  window.mailaiMailboxStore?.invalidate(accountId);
  window.mailaiDetailCache?.invalidate(accountId, id);
  const updated = await api(`/api/emails/${id}`, {accountId});
  const {score, verdict, feedback, reviewed} = updated;
  const completed = {...task, email:{score, verdict, feedback, reviewed}, refreshFailed:false};
  setMailAnalysisState(id, accountId, completed);
  if (isSelectedAnalysisMail(id, accountId)) {
    const detailsOpen = document.body.classList.contains('security-flyout-open');
    selectedEmailDetail = updated;
    renderReadingPane(updated);
    if (detailsOpen) toggleSecurityAnalysis(true);
  }
  if (activeMailAccount()?.id !== accountId && !unifiedMailbox) return;
  // Refresh the current query and server facets together. Mutating allEmails
  // alone leaves cached pages, badges and risk filters on the old result.
  if (searchResults) {
    for (const row of searchResults) {
      if (row.id === id && (row._account_id || activeMailAccount()?.id) === accountId) Object.assign(row, updated);
    }
  }
  try {
    const refreshed = await loadData({includeAncillary:false, silent:true, requireFresh:true});
    if (refreshed === false) throw new Error(readingActionText('read.analysisRefreshFailed'));
  } catch (_) {
    setMailAnalysisState(id, accountId, {...completed, refreshFailed:true});
  }
}

async function watchMailAnalysis(id, accountId, task) {
  const key = mailAnalysisKey(id, accountId);
  try {
    while (task.state === 'running') {
      setMailAnalysisState(id, accountId, task);
      await new Promise(resolve => setTimeout(resolve, 1000));
      task = await api(`/api/emails/${id}/analysis`, {accountId});
    }
    if (task.state !== 'complete') throw new Error(task.error || readingActionText('read.analysisInterrupted'));
    try {
      await refreshMailAnalysisResult(id, accountId, task);
    } catch (_) {
      setMailAnalysisState(id, accountId, {...task, refreshFailed:true});
    }
    if (activeMailAccount()?.id === accountId || unifiedMailbox) {
      const result = mailAnalysisStates.get(key);
      toast(mailAnalysisStatusText(result), result.refreshFailed ? 'warn' : 'success');
    }
  } catch (error) {
    setMailAnalysisState(id, accountId, {state:'failed', error:error.message});
  } finally {
    mailAnalysisBusy.delete(key);
    updateMailAnalysisUI(id, accountId);
  }
}

async function analyzeSelectedMail() {
  const email = selectedEmailDetail;
  if (!email?.id || email.verdict !== 'unreviewed') return;
  const accountId = selectedEmailAccountId || activeMailAccount()?.id || '';
  const key = mailAnalysisKey(email.id, accountId);
  if (mailAnalysisBusy.has(key)) return;
  mailAnalysisBusy.add(key);
  setMailAnalysisState(email.id, accountId, {state:'running', stage:'queued'});
  try {
    const task = await api(`/api/emails/${email.id}/analysis`, {accountId, method:'POST'});
    await watchMailAnalysis(email.id, accountId, task);
  } catch (error) {
    mailAnalysisBusy.delete(key);
    setMailAnalysisState(email.id, accountId, {state:'failed', error:error.message});
  }
}

async function resumeMailAnalysis(id, accountId) {
  const key = mailAnalysisKey(id, accountId);
  updateMailAnalysisUI(id, accountId);
  if (mailAnalysisStates.has(key) || mailAnalysisBusy.has(key) || mailAnalysisResuming.has(key)) return;
  mailAnalysisResuming.add(key);
  try {
    const task = await api(`/api/emails/${id}/analysis`, {accountId});
    if (mailAnalysisBusy.has(key) || !isSelectedAnalysisMail(id, accountId)) return;
    if (task.state === 'running') {
      mailAnalysisBusy.add(key);
      void watchMailAnalysis(id, accountId, task);
    } else if (task.state === 'complete') {
      mailAnalysisBusy.add(key);
      setMailAnalysisState(id, accountId, task);
      try { await refreshMailAnalysisResult(id, accountId, task); }
      catch (_) { setMailAnalysisState(id, accountId, {...task, refreshFailed:true}); }
      finally { mailAnalysisBusy.delete(key); updateMailAnalysisUI(id, accountId); }
    } else if (task.state === 'failed') setMailAnalysisState(id, accountId, task);
  } catch (_) {
    // An optional status check must not block opening a message.
  } finally { mailAnalysisResuming.delete(key); }
}

document.addEventListener('click', async event => {
  if (event.target.closest('[data-mail-analyze]')) return analyzeSelectedMail();
  const refresh = event.target.closest('[data-mail-analysis-refresh]');
  if (!refresh || !selectedEmailDetail) return;
  const id = selectedEmailDetail.id, accountId = selectedEmailAccountId || activeMailAccount()?.id || '';
  refresh.disabled = true;
  try {
    await refreshMailAnalysisResult(id, accountId, mailAnalysisStates.get(mailAnalysisKey(id, accountId)));
  } catch (_) {
    toast(readingActionText('read.analysisRefreshFailed'), 'warn');
  } finally { if (refresh.isConnected) refresh.disabled = false; }
});

function renderSecurityAnalysis(e) {
  const risk = getRiskLabel(e.score, e.verdict, e);
  const riskScore = Number(e.score || 0);
  const gauge = risk.class === 'muted' ? '' : buildRiskGauge(riskScore, risk);
  const busy = mailAnalysisBusy.has(mailAnalysisKey(e.id, selectedEmailAccountId || activeMailAccount()?.id || ''));
  const riskSummary = risk.class === 'danger'
    ? mailaiText('检测到高风险信号，请勿直接点击链接或打开可疑附件。')
    : risk.class === 'warn'
      ? mailaiText('发现需要核实的信号，建议确认发件人和邮件意图。')
      : risk.class === 'muted'
        ? mailaiText('这封邮件尚未完成智能安全分析。')
        : risk.reviewed
          ? mailaiText('已结合人工反馈确认，可继续阅读邮件内容。')
          : mailaiText('暂未发现明显安全风险，可正常阅读并保持必要警惕。');
  const findings = risk.class === 'muted' ? `<li>${esc(riskSummary)}</li>` : renderFindings(e.findings);

  const llmReasons = (e.llm_reasons || []).length ? `
    <div class="reading-section">
      <div class="section-title"><span data-i18n="ui.b3c57bedca07">🤖 LLM 复核理由</span></div>
      <ul class="findings">${e.llm_reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>
    </div>
  ` : '';

  const evidenceSummary = e.evidence_summary || {};
  const evidenceDimensions = (evidenceSummary.dimensions || []).length ? `
    <div class="reading-section insight-section evidence-fusion">
      <div class="section-title"><span><span data-i18n="ui.f8104b5fb981">风险线索概览</span></span><small><span data-i18n="ui.b4deab873f4f">${evidenceSummary.dimension_count} 类线索 · ${evidenceSummary.signal_count} 项发现</span></small></div>
      <div class="evidence-dimensions">
        ${evidenceSummary.dimensions.map(d => `
          <div class="evidence-dimension" title="${esc((d.evidence || []).map(mailaiSystemMessage).join(currentI18nLanguage() === 'en' ? '; ' : '；'))}">
            <span>${esc(ruleCategoryLabel(mailaiSystemMessage(d.name)))}</span><b>+${d.weight}</b><small><span data-i18n="ui.339e6aa5b9f1">${d.count} 项</span></small>
          </div>`).join('')}
      </div>
    </div>` : '';

  return `
      <div class="security-flyout-head">
        <div><span class="eyebrow">${mailaiT('read.verdictEyebrow') || '智能研判'}</span><h3>${mailaiT('read.verdictTitle') || '安全结果与证据'}</h3></div>
        <button type="button" aria-label="关闭智能研判明细" onclick="toggleSecurityAnalysis(false)" data-i18n-aria="ui.b98557168a2a" data-dialog-close><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9"/></svg></button>
      </div>
      <div class="security-flyout-result security-${risk.class}">
        ${gauge}
        <div><span>${mailaiT('read.verdictCurrent') || '当前结论'}</span><h4>${esc(risk.text)}</h4><p>${esc(riskSummary)}</p></div>
      </div>
      ${e.verdict === 'unreviewed' ? `<div class="reading-section"><button type="button" class="btn-primary" data-mail-analyze ${busy ? 'disabled' : ''}>${esc(readingActionText(busy ? 'read.analysisRunning' : 'read.analyze'))}</button><p>${esc(readingActionText('read.analysisScope'))}</p></div>` : ''}
      <div class="security-analysis-grid">
        ${evidenceDimensions}
        <div class="reading-section insight-section">
          <div class="section-title"><span>${mailaiT('read.findings') || '具体发现'}</span>${risk.class === 'muted' ? '' : `<small>${(mailaiT('read.findingsScore') || '累计风险分 {n}').replace('{n}', riskScore)}</small>`}</div>
          <ul class="findings">${findings}</ul>
        </div>
        ${llmReasons}
        ${renderSenderProfile(e.sender_profile)}
        ${renderCampaignInsight(e.campaign)}
        ${renderThreadContext(e.thread_context)}
        ${renderUrlChains(e.url_chain)}
        ${renderAttachmentAnalysis(e.attachment_analysis)}
      </div>
  `;
}

function renderReadingPane(e) {
  removeSecurityFlyout();
  // 防御性处理：后端 JSON 字段在某些旧数据/异常场景下可能是字符串
  const parseArr = (v) => {
    if (Array.isArray(v)) return v;
    if (typeof v === 'string') { try { return JSON.parse(v); } catch { return []; } }
    return [];
  };
  e.findings = parseArr(e.findings);
  e.llm_reasons = parseArr(e.llm_reasons);
  e.attachments = parseArr(e.attachments);
  e.url_chain = parseArr(e.url_chain);
  e.attachment_analysis = parseArr(e.attachment_analysis);

  const risk = getRiskLabel(e.score, e.verdict, e);
  const riskScore = Number(e.score || 0);
  const riskNeedsAttention = needsRiskAttention(e);
  const attachments = (e.attachments || []).length ? `
    <div class="reading-section reading-attachments">
      <div class="section-title"><span><span data-i18n="ui.c7225dbf105e">附件</span><span class="reading-attachment-count">${e.attachments.length}</span></span></div>
      <div class="attachments">${e.attachments.map((a, i) => `
        <div class="attachment-row"><a class="attachment" href="${mailboxResourceUrl(`/api/emails/${e.id}/attachments/${i}`)}" download="${esc(a.name)}" title="${esc(mailaiText('用默认应用打开'))}">
          ${attachmentFileIcon(a)}
          <span class="att-copy"><span class="att-name">${esc(a.name)}</span><span class="att-size">${fmtSize(a.size)}</span></span>
        </a>${attachmentPreviewAction(mailboxResourceUrl(`/api/emails/${e.id}/attachments/${i}`), a.name)}${attachmentDownloadAction(mailboxResourceUrl(`/api/emails/${e.id}/attachments/${i}`), a.name)}</div>
      `).join('')}</div>
    </div>
  ` : '';

  // 操作按钮
  const replyActions = `<div class="reading-reply-group" role="toolbar" aria-label="邮件回复操作" data-i18n-aria="ui.28acc057be3f">
    <button type="button" class="btn-ghost reading-icon-action reading-primary-action reading-reply-left" aria-label="回复" data-tooltip="回复" data-mail-action="reply" onclick="composeFromEmail('reply')" data-i18n-aria="ui.cf945e21ddef" data-i18n-tooltip="ui.cf945e21ddef"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 6-6 6 6 6M4 12h9c4 0 6.5 2 7 6"/></svg><span class="reading-action-label"><span data-i18n="ui.cf945e21ddef">回复</span></span></button>
    <button type="button" class="btn-ghost reading-icon-action reading-reply-left" aria-label="回复全部" data-tooltip="回复全部" onclick="composeFromEmail('reply_all')" data-i18n-aria="ui.6053deabe328" data-i18n-tooltip="ui.6053deabe328"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 6-6 6 6 6m5-12-6 6 6 6M9 12h5c3.5 0 6 2 6.5 6"/></svg><span class="reading-action-label"><span data-i18n="ui.6053deabe328">回复全部</span></span></button>
    <button type="button" class="btn-ghost reading-icon-action reading-forward" aria-label="转发" data-tooltip="转发" onclick="composeFromEmail('forward')" data-i18n-aria="ui.02107ba378e2" data-i18n-tooltip="ui.02107ba378e2"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6 6 6-6 6m6-6h-9c-4 0-6.5 2-7 6"/></svg><span class="reading-action-label"><span data-i18n="ui.02107ba378e2">转发</span></span></button>
    <span class="reading-reply-divider" aria-hidden="true"></span>
    <button type="button" class="btn-ghost reading-icon-action btn-correspondence" aria-label="查看往来邮件" data-tooltip="查看往来邮件" onclick="openCorrespondence()" data-i18n-aria="ui.5417c13433ae" data-i18n-tooltip="ui.5417c13433ae"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h15m-4-4 4 4-4 4M20 17H5m4-4-4 4 4 4"/></svg><span class="reading-action-label"><span data-i18n="ui.d11fbf68d8e2">往来</span></span></button>
  </div>`;
  const actionIcon = path => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
  const restoreIcon = actionIcon('M4 11a8 8 0 1 1 2 7M4 5v6h6');
  const checkIcon = actionIcon('M4 12l5 5L20 6');
  const shieldIcon = actionIcon('M12 2 4 5v6c0 5 3.5 8.5 8 11 4.5-2.5 8-6 8-11V5zM9 12l2 2 4-4');
  const flagIcon = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4"/><path class="hover-icon-part" d="M5 5c3-2 5 2 8 0s5-1 6 0v10c-3-1-4-2-7 0s-5-2-7 0"/></svg>`;
  let decisionActions = '';
  if (e.status === 'quarantine' || e.status === 'spam') {
    decisionActions += `<button class="btn-success" onclick="restoreEmail(${e.id}, this)">${restoreIcon}<span><span data-i18n="ui.8541ab93c902">恢复回收件箱</span></span></button>`;
    if (!e.reviewed) decisionActions += `<button class="btn-danger" onclick="confirmEmail(${e.id}, '保留隔离', this)">${shieldIcon}<span><span data-i18n="ui.6a0de9be2fa2">保留隔离</span></span></button>`;
    decisionActions += `<button class="btn-ghost" onclick="feedbackEmail(${e.id}, 'fp')">${checkIcon}<span><span data-i18n="ui.751b0c47d545">标记为正常</span></span></button>`;
  } else if (needsRiskAttention(e) && (e.recommended_status === 'quarantine' || e.recommended_status === 'spam')) {
    if (e.recommended_status === 'quarantine') decisionActions += `<button class="btn-danger" onclick="confirmEmail(${e.id}, '隔离', this)">${shieldIcon}<span><span data-i18n="ui.85dc8fed4dde">隔离邮件</span></span></button>`;
    decisionActions += `<button class="btn-ghost" onclick="feedbackEmail(${e.id}, 'fp')">${checkIcon}<span><span data-i18n="ui.751b0c47d545">标记为正常</span></span></button>`;
  } else if (e.verdict === 'phishing' || e.verdict === 'suspicious') {
    decisionActions += `<button class="btn-ghost" onclick="feedbackEmail(${e.id}, 'fp')">${checkIcon}<span><span data-i18n="ui.751b0c47d545">标记为正常</span></span></button>`;
  } else {
    if (!e.reviewed) decisionActions += `<button class="btn-success" onclick="confirmEmail(${e.id}, '无风险', this)">${shieldIcon}<span><span data-i18n="ui.e37d141c9b73">确认无风险</span></span></button>`;
    decisionActions += `<button class="btn-ghost" onclick="feedbackEmail(${e.id}, 'fn')">${flagIcon}<span><span data-i18n="ui.d2f8b0796b60">报告风险</span></span></button>`;
  }

  const decisionGroup = e.is_local_archive ? '' : `<section class="reading-action-group reading-risk-group" aria-label="风险封控" data-i18n-aria="ui.76a567fd9449"><span class="reading-action-group-title">${mailaiT('read.groupRisk') || '风险封控'}</span><div class="reading-decision-actions">${decisionActions}</div></section>`;

  document.getElementById('reading-content').innerHTML = `
    <div class="reading-header">
      <div class="reading-header-inner">
        ${risk.class === 'danger' && riskNeedsAttention ? `
          <button type="button" class="phishing-alert-banner" aria-live="assertive" onclick="toggleSecurityAnalysis(true)">
            <span class="phishing-alert-icon" aria-hidden="true">!</span>
            <span class="phishing-alert-copy"><b>${mailaiT('read.alertTitle') || '高风险邮件，请先核实再操作'}</b><small>${mailaiT('read.alertHint') || '不要直接点击链接、回复敏感信息或打开可疑附件'}</small></span>
            <em>${mailaiT('read.alertAction') || '查看安全依据'} <span aria-hidden="true">→</span></em>
          </button>` : ''}
        <div class="reading-header-summary">
          <div class="reading-heading-row">
            <h2 class="reading-subject">${esc(String(e.subject ?? '').trim() || mailaiText('（无主题）'))}</h2>
            <button type="button" class="security-result-trigger letterhead-score security-${risk.class} ${riskNeedsAttention ? 'needs-attention' : ''} ${risk.class === 'danger' && riskNeedsAttention ? 'risk-attention-intro' : ''}" title="${esc(e.verdict === 'unreviewed' ? readingActionText('read.analyze') : mailaiText('打开智能研判明细'))}" ${e.verdict === 'unreviewed' ? 'data-mail-analyze' : 'aria-expanded="false" onclick="toggleSecurityAnalysis()"'}>
              <i class="letterhead-art" aria-hidden="true"></i>
              <span aria-hidden="true" data-mail-security-icon>${risk.class === 'danger' || risk.class === 'warn' ? '!' : risk.class === 'muted' ? '…' : '✓'}</span>
              <small class="security-caption" data-i18n="read.securityResult">${mailaiT('read.securityResult') || '安全结果'}</small>
              ${risk.class === 'muted' ? '' : `<small class="score-caption" data-i18n="rules.riskScore">${mailaiT('rules.riskScore') || '风险分'}</small>`}
              <b>${esc(risk.text)}</b>${e.verdict === 'unreviewed' ? `<i class="security-analysis-action" data-mail-analysis-action>${esc(readingActionText('read.analyze'))}</i>` : risk.class === 'muted' ? '' : `<em>${riskScore}</em>`}
            </button>
          </div>
          <div class="reading-analysis-status" data-mail-analysis-status role="status" aria-live="polite" hidden><span data-mail-analysis-message></span><button type="button" class="btn-ghost" data-mail-analysis-refresh hidden>${esc(readingActionText('read.analysisRefresh'))}</button></div>
          <div class="reading-meta">
            <div class="meta-avatar" data-avatar-tone="${mailAvatarTone(e.from_name, e.from_addr)}">${esc((e.from_name || e.from_addr || '?').charAt(0).toUpperCase())}</div>
            <div class="meta-fields">
              <div class="meta-sender-row"><span class="meta-label" data-i18n="read.from">${mailaiT('read.from') || '发件人：'}</span>${renderSenderContact(e.from_name, e.from_addr)}</div>
              ${renderMessageRecipients(e)}
            </div>
            <div class="meta-badges">
              <time class="reading-message-time" title="${esc(e.date || '')}"><span class="meta-label" data-i18n="read.time">${mailaiT('read.time') || '时间：'}</span><span class="reading-date-text">${fmtDate(e.date)}</span></time>
              ${e.body_encoding_warning ? `<span class="tag" role="status">${esc(mailaiText('原始正文含无法还原的字符，请核对原件或联系发件人重新发送。'))}</span>` : ''}
              ${e.is_local_archive ? `<span class="tag" title="此邮件仅保存在本机" data-i18n-title="ui.7bfc5091b329"><span>${e.status === 'inbox' ? mailaiText('仅本机 · 收件箱') : mailaiText('本地归档')}${e.folder?.startsWith('LOCAL_IMPORT/') ? ' · ' + esc(e.folder.slice('LOCAL_IMPORT/'.length)) : ''}</span></span>` : ''}
              ${e.category ? `<span class="tag mail-category">${esc(mailCategoryLabel(e.category))}</span>` : ''}
              ${e.priority ? `<span class="tag mail-priority tag-priority-${e.priority}">${esc(mailPriorityLabel(e.priority))}</span>` : ''}
              <span data-reading-mail-tags>${window.mailaiMailTagChips?.(e, 2) || ''}</span>
            </div>
          </div>
        </div>
        <div class="reading-actions">
          <section class="reading-action-group reading-mail-group" aria-label="邮件操作" data-i18n-aria="ui.15ecc4e1adf5"><span class="reading-action-group-title">${mailaiT('read.groupMail') || '邮件操作'}</span><div class="reading-mail-controls"><div class="reading-reply-actions">${replyActions}</div></div></section>
          <section class="reading-action-group reading-ai-group" aria-label="AI 助手" data-i18n-aria="ui.1b0049fcfd41"><span class="reading-action-group-title">${mailaiT('read.groupAi') || 'AI 助手'}</span></section>
          ${mailSummaryToolbarButton(e)}
          ${renderReadingMoreActions(decisionGroup)}
        </div>
      </div>
    </div>

    <button type="button" class="security-flyout-backdrop hidden" inert aria-label="关闭智能研判明细" onclick="toggleSecurityAnalysis(false)" data-i18n-aria="ui.b98557168a2a"></button>
    <aside id="security-analysis-panel" class="security-flyout hidden" inert aria-label="智能研判明细" tabindex="-1" data-i18n-aria="ui.221a2189fbae">
      ${renderSecurityAnalysis(e)}
    </aside>

    <div class="reading-workspace">
      <main class="reading-main">
        ${renderConversationProgress(e)}
        ${mailSummaryDisclosure(e)}
        ${attachments}

        <div class="reading-section body-section">
          <div class="section-title"><span data-i18n="read.body">${mailaiT('read.body') || '邮件正文'}</span></div>
          ${e.has_rich_body ? `<div id="rich-email-body" class="email-body rich-email-body"><div class="reading-loading">${mailaiT('read.restoring') || '正在还原邮件排版…'}</div></div>` : `<div class="markdown-body email-body plain-email-body">${window.mailaiReadingText?.(e) || mdToHtml(e.body_text || '')}</div>`}
        </div>

      </main>
    </div>
  `;
  const readingContent = document.getElementById('reading-content');
  for (const [selector, reader] of [
    ['.security-result-trigger>b', () => getRiskLabel(e.score, e.verdict, e).text],
    ['.reading-header .mail-category', () => mailCategoryLabel(e.category)],
    ['.reading-header .mail-priority', () => mailPriorityLabel(e.priority)],
    ['.reading-date-text', () => fmtDate(e.date)],
  ]) {
    const node = readingContent.querySelector(selector);
    if (node) mailaiBindUI(node, 'textContent', reader);
  }
  readingContent.querySelectorAll('.message-recipients .meta-recipient-row').forEach((row, index) => {
    const label = row.querySelector('.meta-label'), count = row.querySelector('.recipient-count');
    const total = recipientEmails(index ? e.cc_addr : e.to_addr).length;
    if (label) mailaiBindUI(label, 'textContent', () => mailaiT(index ? 'read.cc' : 'read.to') || (index ? '抄送：' : '收件人：'));
    if (count) mailaiBindUI(count, 'textContent', () => (mailaiT('read.peopleCount') || '共 {n} 人').replace('{n}', total));
  });
  const securityBackdrop = readingContent.querySelector('.security-flyout-backdrop');
  const securityFlyout = readingContent.querySelector('.security-flyout');
  if (securityBackdrop && securityFlyout) {
    securityAnalysisEmail = e;
    document.body.append(securityBackdrop, securityFlyout);
    applyI18n(securityFlyout);
  }
  mountRichEmailBody(e);
  globalThis.mailaiReview?.entry(readingContent,e);
  loadConversationProgress();
  void resumeMailAnalysis(e.id, selectedEmailAccountId || activeMailAccount()?.id || '');
}

function renderSenderProfile(prof) {
  if (!prof || !prof.sender_key) return '';
  const parseArr = (v) => Array.isArray(v) ? v : (typeof v === 'string' ? JSON.parse(v) : []);
  const commonHours = parseArr(prof.common_hours);
  const categories = parseArr(prof.typical_categories);
  const attTypes = parseArr(prof.attachment_types);
  return `
    <div class="reading-section">
      <div class="section-title"><span data-i18n="ui.47f4a23e66dc">👤 发件人画像（风险分 ${prof.risk_score || 0}）</span></div>
      <div class="info-grid">
        <div><span class="info-label"><span data-i18n="ui.73075237fd0f">邮箱</span></span>${esc(prof.sender_key)}</div>
        <div><span class="info-label"><span data-i18n="ui.f28362666fee">首次出现</span></span>${fmtDate(prof.first_seen)}</div>
        <div><span class="info-label"><span data-i18n="ui.16b33414b941">历史邮件</span></span><span data-i18n="ui.0f9682f4fe65">${prof.message_count || 0} 封</span></div>
        <div><span class="info-label"><span data-i18n="ui.00ac6ab3be8f">常见时段</span></span>${commonHours.join(', ') || '-'}</div>
        <div><span class="info-label"><span data-i18n="ui.feb5472bc2bd">常见分类</span></span>${esc(categories.map(mailCategoryLabel).join(', ') || '-')}</div>
        <div><span class="info-label"><span data-i18n="ui.dfe5931e2554">附件类型</span></span>${esc(attTypes.join(', ') || '-')}</div>
      </div>
    </div>
  `;
}

function renderCampaignInsight(campaign) {
  if (!campaign || !campaign.size) return '';
  const samples = Array.isArray(campaign.samples) ? campaign.samples : [];
  return `<div class="reading-section campaign-insight">
    <div class="section-title"><span class="campaign-title-icon"><svg viewBox="0 0 20 20"><circle cx="5" cy="6" r="2"/><circle cx="15" cy="5" r="2"/><circle cx="10" cy="15" r="2"/><path d="M6.8 6.8l6.1-1M6.2 7.7l2.8 5.5M13.9 6.8l-3 6.4"/></svg></span><span><span data-i18n="ui.95b10bec2fca">同源攻击关联</span></span><small><span data-i18n="ui.19d9b520734c">${campaign.size} 封邮件</span></small></div>
    <p class="campaign-explain"><span data-i18n="ui.b6d35d7675bf">系统发现这些邮件共享</span>${esc((campaign.signals || []).join('、') || mailaiText('相似内容特征'))}<span data-i18n="ui.ff252c76ec59">，可能属于同一批攻击。建议联动核查，而不是只处理当前一封。</span></p>
    <div class="campaign-impact"><span><b>${campaign.phishing_count || 0}</b><small><span data-i18n="ui.b86adb183237">封高风险</span></small></span><span><b>${campaign.pending_count || 0}</b><small><span data-i18n="ui.bb677efb6f68">封待确认</span></small></span><span><b>${campaign.max_score || 0}</b><small><span data-i18n="ui.ac1996e787b9">最高风险分</span></small></span></div>
    <div class="campaign-samples">${samples.slice(0, 4).map(item => `<button type="button" onclick="openCampaignEmail(${Number(item.id)})"><span>${esc(item.subject || mailaiText('（无主题）'))}</span><small>${esc(item.from_addr || '')} · ${esc(fmtDate(item.date))}</small></button>`).join('')}</div>
  </div>`;
}

let correspondenceRevision = 0;
let correspondenceData = null;
let correspondenceCurrentId = null;
let correspondenceAccountId = '';
let correspondenceSource = null;
let correspondenceSelectedIds = new Set();
let correspondenceBusy = false;
let correspondenceOperationCount = 0;
let correspondenceProcessedCount = 0;

function closeCorrespondence() {
  if (correspondenceBusy) {
    toast(mailaiText('邮件正在移入垃圾箱，请等待当前操作完成'), 'warn');
    return;
  }
  correspondenceRevision += 1;
  correspondenceData = null;
  correspondenceCurrentId = null;
  correspondenceAccountId = '';
  correspondenceSource = null;
  correspondenceSelectedIds.clear();
  const drawer = document.getElementById('correspondence-drawer');
  if (!drawer) return;
  drawer.classList.add('hidden');
  drawer.setAttribute('aria-hidden', 'true');
  if (!document.querySelector('.drawer:not(.hidden), .modal:not(.hidden)')) document.body.style.overflow = '';
}

function correspondenceRisk(item) {
  const risk = getRiskLabel(item.score, item.verdict, item);
  return `<span class="correspondence-risk security-${risk.class}${risk.class === 'success' && !risk.reviewed ? ' correspondence-risk-normal' : ''}">${esc(risk.text)}</span>`;
}

function correspondenceSelectableItems() {
  return (correspondenceData?.emails || []).filter(item => item.status !== 'trash');
}

function syncCorrespondenceSelection() {
  const available = new Set(correspondenceSelectableItems().map(item => Number(item.id)));
  correspondenceSelectedIds.forEach(id => { if (!available.has(Number(id))) correspondenceSelectedIds.delete(id); });
  document.querySelectorAll('[data-correspondence-select]').forEach(control => {
    const id = Number(control.dataset.correspondenceSelect);
    control.checked = correspondenceSelectedIds.has(id);
    control.closest('.correspondence-item')?.classList.toggle('selected', control.checked);
    control.disabled = correspondenceBusy || !available.has(id);
  });
  const count = correspondenceSelectedIds.size;
  const total = available.size;
  const countNode = document.getElementById('correspondence-selected-count');
  if (countNode) mailaiBindUI(countNode, "textContent", () => (count ? mailaiTemplate`已选 ${count} / ${total} 封` : mailaiText('点击查看邮件，勾选后可批量操作')));
  const allButton = document.querySelector('[data-correspondence-select-all]');
  if (allButton) {
    allButton.disabled = correspondenceBusy || !total;
    mailaiBindUI(allButton, "textContent", () => (count === total && total ? mailaiText('取消全选') : mailaiTemplate`全选${total ? `（${total}）` : ''}`));
    allButton.setAttribute('aria-pressed', count === total && total ? 'true' : 'false');
  }
  const deleteButton = document.querySelector('[data-correspondence-delete]');
  if (deleteButton) {
    deleteButton.disabled = correspondenceBusy || !count;
    deleteButton.classList.toggle('loading', correspondenceBusy);
    mailaiBindUI(deleteButton.querySelector('span'), "textContent", () => (correspondenceBusy ? mailaiTemplate`正在处理 ${count} 封…` : mailaiText('移入垃圾箱')));
  }
  const drawer = document.getElementById('correspondence-drawer');
  const processing = document.getElementById('correspondence-processing');
  drawer?.setAttribute('aria-busy', correspondenceBusy ? 'true' : 'false');
  processing?.classList.toggle('hidden', !correspondenceBusy);
  const processingDetail = document.getElementById('correspondence-processing-detail');
  if (processingDetail && correspondenceBusy) mailaiBindUI(processingDetail, "textContent", () => (mailaiTemplate`正在移入垃圾箱：已处理 ${correspondenceProcessedCount}/${correspondenceOperationCount || count} 封。正在等待邮件服务器确认，请勿重复操作。`));
}

function renderCorrespondence(data, currentId) {
  const allItems = Array.isArray(data?.emails) ? data.emails : [];
  const items = allItems.filter(item => item.status !== 'trash');
  const notice = data?.operationNotice ? `<p class="correspondence-result" role="status">${esc(data.operationNotice)}</p>` : '';
  if (!items.length) return `<div class="correspondence-empty">
    <span aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 7h16v11H4zM5 8l7 6 7-6"/></svg></span>
    <h4>${allItems.length ? mailaiText('往来邮件已清空') : mailaiText('还没有往来邮件')}</h4>
    <p>${allItems.length ? mailaiText('已移入垃圾箱的邮件不再显示，可前往垃圾箱查看或恢复。') : mailaiText('当前邮箱已同步的记录中没有找到该联系人的邮件。')}</p>${notice}
  </div>`;
  const selectable = items.filter(item => item.status !== 'trash').length;
  return `${notice}<div class="correspondence-toolbar" role="toolbar" aria-label="选择并删除往来邮件" data-i18n-aria="ui.1b527f97a562">
    <button type="button" data-correspondence-select-all aria-pressed="false" ${selectable ? '' : 'disabled'}><span data-i18n="ui.2f5b7e856684">全选${selectable ? `（${selectable}）` : ''}</span></button>
    <span id="correspondence-selected-count" role="status" aria-live="polite"><span data-i18n="ui.59b59ca68c87">点击查看邮件，勾选后可批量操作</span></span>
    <button type="button" class="correspondence-delete" data-correspondence-delete disabled><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 6h12M7 6V4h6v2M6 8l.7 8h6.6l.7-8M8.5 9.5v4M11.5 9.5v4"/></svg><span><span data-i18n="ui.efab544030fc">移入垃圾箱</span></span></button>
  </div><div class="correspondence-list" role="list" aria-label="往来邮件查找结果" data-i18n-aria="ui.c70d0e2a21b1">
    ${items.map(item => {
      const isCurrent = Number(item.id) === Number(currentId);
      const inTrash = item.status === 'trash';
      const direction = item.direction === 'sent' ? mailaiText('发出') : mailaiText('收到');
      const sender = item.from_name || item.from_addr || mailaiText('未知联系人');
      const checked = correspondenceSelectedIds.has(Number(item.id));
      return `<div class="correspondence-item${isCurrent ? ' current' : ''}${checked ? ' selected' : ''}${inTrash ? ' in-trash' : ''}" role="listitem">
        <label class="correspondence-check" title="${inTrash ? mailaiText('该邮件已在垃圾箱') : mailaiText('选择这封邮件')}"><input type="checkbox" data-correspondence-select="${Number(item.id)}" ${checked ? 'checked' : ''} ${inTrash || correspondenceBusy ? 'disabled' : ''} aria-label="选择邮件：${esc(item.subject || mailaiText('无主题'))}" data-i18n-aria="ui.d94d700f68e7"><span aria-hidden="true"></span></label>
        <button type="button" class="correspondence-open" data-correspondence-email="${Number(item.id)}" ${isCurrent ? 'disabled aria-current="true"' : ''}>
          <span class="correspondence-copy"><span class="correspondence-item-head"><strong title="${esc(item.subject || mailaiText('（无主题）'))}">${esc(item.subject || mailaiText('（无主题）'))}</strong></span><span class="correspondence-meta"><span class="correspondence-direction ${item.direction === 'sent' ? 'sent' : 'received'}">${direction}</span><small title="${esc(item.from_addr || sender)}">${esc(sender)}</small><time>${esc(fmtDate(item.date))}</time></span><p>${esc(item.snippet || mailaiText('暂无内容预览'))}</p></span>
          <span class="correspondence-side">${inTrash ? "<em><span data-i18n=\"ui.82d7aeef8087\">已在垃圾箱</span></em>" : isCurrent ? "<em><span data-i18n=\"ui.a209eb061752\">当前邮件</span></em>" : correspondenceRisk(item)}${isCurrent ? '' : '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m8 5 5 5-5 5"/></svg>'}</span>
        </button>
      </div>`;
    }).join('')}
  </div>${data.has_more ? `<button type="button" class="btn-ghost" data-correspondence-more>${esc(readingActionText('read.moreCorrespondence'))}</button>` : ''}`;
}

async function loadCorrespondence(source, append = false) {
  if (!source) return;
  correspondenceSource = source;
  const currentId = source.kind === 'email' ? Number(source.id) : null;
  const revision = ++correspondenceRevision;
  const previous = append ? correspondenceData : null;
  const offset = previous?.emails?.length || 0;
  correspondenceData = previous;
  correspondenceCurrentId = currentId;
  correspondenceAccountId = source.accountId || activeMailAccount()?.id || '';
  if (!append) correspondenceSelectedIds.clear();
  const drawer = document.getElementById('correspondence-drawer');
  const body = document.getElementById('correspondence-body');
  const subtitle = document.getElementById('correspondence-subtitle');
  drawer.classList.remove('hidden');
  drawer.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  if (!append) mailaiBindUI(subtitle, "textContent", () => (source.kind === 'contact' ? mailaiTemplate`正在查找与 ${source.email} 的历史邮件…` : mailaiText('正在识别联系人并查找历史邮件…')));
  if (!append) body.innerHTML = "<div class=\"correspondence-loading\"><span></span><b><span data-i18n=\"ui.122436799568\">正在查找往来邮件</span></b><small><span data-i18n=\"ui.6550934c2f95\">范围为当前邮箱已同步的邮件</span></small></div>";
  const more = body.querySelector('[data-correspondence-more]');
  if (append && more) more.disabled = true;
  try {
    const path = source.kind === 'contact'
      ? `/api/mail/contacts/correspondence?email=${encodeURIComponent(source.email)}&limit=50&offset=${offset}`
      : `/api/emails/${source.id}/correspondence?limit=50&offset=${offset}`;
    const data = await api(path, {accountId:correspondenceAccountId});
    if (revision !== correspondenceRevision) return;
    if (previous) data.emails = [...new Map([...previous.emails, ...data.emails].map(item => [item.id, item])).values()];
    const visibleCount = (data.emails || []).filter(item => item.status !== 'trash').length;
    const counterpart = source.name && source.name !== data.counterpart ? `${source.name} · ${data.counterpart}` : data.counterpart;
    mailaiBindUI(subtitle, "textContent", () => (counterpart ? readingActionText('read.correspondenceLoaded').replace('{counterpart}', counterpart).replace('{loaded}', visibleCount).replace('{total}', data.total ?? visibleCount) : mailaiText('未识别到对方联系人')));
    correspondenceData = data;
    body.innerHTML = renderCorrespondence(data, currentId);
    syncCorrespondenceSelection();
  } catch (err) {
    if (revision !== correspondenceRevision) return;
    if (previous) {
      correspondenceData = previous;
      body.innerHTML = renderCorrespondence(previous, currentId);
      syncCorrespondenceSelection();
      toast(mailaiSystemMessage(err.message), 'error');
      return;
    }
    mailaiBindUI(subtitle, "textContent", () => (mailaiText('历史邮件暂时无法加载')));
    body.innerHTML = `<div class="correspondence-empty error"><h4><span data-i18n="ui.d1d044826a45">加载失败</span></h4><p>${esc(mailaiSystemMessage(err.message))}</p><button type="button" data-retry-correspondence><span data-i18n="ui.7bdd5ce1e298">重新加载</span></button></div>`;
  }
}

async function openCorrespondence() {
  const email = selectedEmailDetail;
  if (!email?.id) return toast(mailaiText('请先选择一封邮件'), 'warn');
  return loadCorrespondence({kind:'email', id:Number(email.id), accountId:selectedEmailAccountId || activeMailAccount()?.id || ''});
}

async function openContactCorrespondence(contact, accountId) {
  const email = String(contact?.email || '').trim();
  if (!email) return toast(mailaiText('联系人邮箱无效'), 'warn');
  closeContactCenter();
  return loadCorrespondence({kind:'contact', email, name:String(contact?.name || '').trim(), accountId:accountId || activeMailAccount()?.id || ''});
}

function reloadCorrespondence() {
  return correspondenceSource ? loadCorrespondence({...correspondenceSource}) : openCorrespondence();
}

async function deleteSelectedCorrespondence() {
  if (correspondenceBusy || !correspondenceSelectedIds.size) return;
  const accountId = correspondenceAccountId || selectedEmailAccountId || activeMailAccount()?.id || '';
  const ids = [...correspondenceSelectedIds];
  const counterpart = correspondenceData?.counterpart || mailaiText('该联系人');
  if (!window.confirm(mailaiTemplate`确认将选中的 ${ids.length} 封与 ${counterpart} 的往来邮件移入垃圾箱？\n\n移入后可在垃圾箱中恢复。`)) return;
  const viewRevision = correspondenceRevision;
  correspondenceBusy = true;
  correspondenceOperationCount = ids.length;
  correspondenceProcessedCount = 0;
  syncCorrespondenceSelection();
  const completedIds = new Set();
  const failed = [];
  try {
    for (let start = 0; start < ids.length; start += 5) {
      const batch = ids.slice(start, start + 5);
      try {
        const result = await api('/api/emails/bulk', {accountId, method:'POST', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({ids:batch, action:'trash'})});
        const failedIds = new Set((result.failed || []).map(item => Number(item.id)));
        batch.forEach(id => { if (!failedIds.has(Number(id))) completedIds.add(Number(id)); });
        failed.push(...(result.failed || []));
      } catch (error) {
        failed.push(...batch.map(id => ({id, error:error.message})));
      }
      correspondenceProcessedCount += batch.length;
      if (correspondenceData && viewRevision === correspondenceRevision) {
        correspondenceData.emails = correspondenceData.emails.map(item => completedIds.has(Number(item.id)) ? {...item, status:'trash'} : item);
        const subtitle = document.getElementById('correspondence-subtitle');
        if (subtitle) mailaiBindUI(subtitle, "textContent", () => (mailaiTemplate`${counterpart} · 当前显示 ${correspondenceSelectableItems().length} 封往来邮件`));
        document.getElementById('correspondence-body').innerHTML = renderCorrespondence(correspondenceData, correspondenceCurrentId);
      }
      syncCorrespondenceSelection();
    }
    if (correspondenceData && viewRevision === correspondenceRevision) {
      correspondenceData.emails = correspondenceData.emails.map(item => completedIds.has(Number(item.id)) ? {...item, status:'trash'} : item);
      correspondenceSelectedIds = new Set(failed.map(item => Number(item.id)));
      correspondenceData.operationNotice = mailaiTemplate`已将 ${completedIds.size} 封邮件移入垃圾箱${failed.length ? mailaiTemplate`；${failed.length} 封未完成，已保留选中，可再次点击移入垃圾箱重试。原因：${failed[0].error || mailaiText('服务器未确认')}` : mailaiText('，可前往垃圾箱恢复。')}`;
      document.getElementById('correspondence-body').innerHTML = renderCorrespondence(correspondenceData, correspondenceCurrentId);
    }
    toast(mailaiTemplate`已将 ${completedIds.size} 封邮件移入垃圾箱${failed.length ? mailaiTemplate`，失败 ${failed.length} 封` : ''}`, failed.length ? 'warn' : 'success');
    if (failed.length && typeof showOperationFailures === 'function') showOperationFailures(failed, deleteSelectedCorrespondence);
  } finally {
    correspondenceBusy = false;
    syncCorrespondenceSelection();
    correspondenceOperationCount = 0;
  }
  // The remote mutation is complete at this point. Do not keep the deletion
  // overlay up while the much larger mailbox view refreshes in the background.
  if (accountId === (activeMailAccount()?.id || '')) {
    loadData().catch(error => toast(mailaiTemplate`邮件列表后台刷新失败：${mailaiSystemMessage(error.message)}`, 'warn'));
  }
}

async function openCorrespondenceEmail(emailId) {
  closeCorrespondence();
  await revealEmailFromSource(Number(emailId));
}

function renderThreadContext(ctx) {
  if (!ctx || !ctx.thread_id) return '';
  const parseArr = (v) => {
    if (Array.isArray(v)) return v;
    if (typeof v === 'string') { try { return JSON.parse(v); } catch (_) { return []; } }
    return [];
  };
  const history = parseArr(ctx.history);
  if (!history.length) return '';
  const summary = String(ctx.summary || '').trim();
  const summaryLooksRaw = /(^|\n)\s*(?:-\s*\[|发件人\s*:|主题\s*:|时间\s*:|正文摘要\s*:)/m.test(summary);
  return `
    <div class="reading-section thread-context-section">
      <div class="section-title thread-context-title"><span class="thread-context-icon"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 4.5h12v8H9l-3.5 3v-3H4z"/></svg></span><span><span data-i18n="ui.0eccd0db7b81">历史会话</span></span><small><span data-i18n="ui.abbd466c4660">${history.length} 封往来邮件</span></small></div>
      ${summary && !summaryLooksRaw ? `<div class="thread-summary"><span><span data-i18n="ui.79bce2c31c5b">会话概览</span></span><p>${esc(summary)}</p></div>` : ''}
      <div class="thread-timeline">
        ${history.map(h => {
          const sender = h.from_name || h.from_addr || mailaiText('未知发件人');
          const initial = String(sender).trim().charAt(0).toUpperCase() || '?';
          return `<article class="thread-item">
            <span class="thread-avatar" aria-hidden="true">${esc(initial)}</span>
            <div class="thread-content">
              <div class="thread-item-head"><strong>${esc(h.subject || mailaiText('（无主题）'))}</strong><time datetime="${esc(h.date || '')}">${esc(fmtDate(h.date))}</time></div>
              <div class="thread-sender"><span>${esc(sender)}</span>${h.from_name && h.from_addr ? `<small>&lt;${esc(h.from_addr)}&gt;</small>` : ''}</div>
              ${h.snippet ? `<p class="thread-snippet">${esc(h.snippet)}</p>` : ''}
            </div>
          </article>`;
        }).join('')}
      </div>
    </div>
  `;
}

function renderUrlChains(chains) {
  // 防御性处理：后端可能返回 null / 字符串 / 对象
  if (typeof chains === 'string') {
    try { chains = JSON.parse(chains); } catch { chains = null; }
  }
  if (!Array.isArray(chains) || !chains.length) return '';

  // 节点流程图：短链 → 中间跳 → 最终落地。只有连接失败/阻断才标红；
  // 过去只要存在最终域名就标红，会把正常解析出的 IP 错画成风险 IP。
  const host = u => { try { return new URL(u).hostname; } catch { return u || '-'; } };
  return `
    <div class="reading-section">
      <div class="section-title"><span data-i18n="ui.7d453d7d12c3">🔗 链接链路信息</span></div>
      ${chains.map(c => {
        const steps = (c.chain || []);
        const trusted = c.trusted_final === true;
        const failed = c.status === 'error' || c.status === 'timeout' || steps.some(step => step.status === 0 || step.status >= 400);
        const nodes = steps.map((s, i) => {
          const isLast = i === steps.length - 1;
          const bad = s.status >= 400 || s.status === 0;
          const cls = bad ? 'danger' : (isLast && trusted ? 'trusted' : (i === 0 ? 'start' : 'mid'));
          return `
            <div class="chain-node ${cls}">
              <div class="chain-node-dot"></div>
              <div class="chain-node-info">
                <div class="chain-node-host">${esc(host(s.url))}</div>
                <div class="chain-node-url" title="${esc(s.url)}">${esc(s.url)}</div>
                <div class="chain-node-status ${s.status >= 400 || s.status === 0 ? 'bad' : ''}">${s.status || mailaiText('连接失败')}</div>
              </div>
            </div>
            ${!isLast ? '<div class="chain-link"></div>' : ''}
          `;
        }).join('');
        return `
        <div class="chain-box">
          <div class="chain-final ${trusted ? 'trusted' : (failed ? 'danger' : '')}">
            ${trusted ? mailaiText('✓ 可信域名') : (failed ? mailaiText('⚠ 链路异常') : mailaiText('→ 最终落地'))}：${esc(c.final_domain || '-')}${c.final_ip ? mailaiTemplate`（解析 IP: ${esc(c.final_ip)}）` : ''}
            ${steps.length > 1 ? `<span class="chain-hops"><span data-i18n="ui.a9754731401a">共 ${steps.length} 次跳转</span></span>` : ''}
          </div>
          <div class="chain-flow">${nodes}</div>
        </div>`;
      }).join('')}
    </div>
  `;
}

function renderAttachmentAnalysis(list) {
  // 防御性处理：后端可能返回 null / 字符串 / 对象
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch { list = null; }
  }
  if (!Array.isArray(list) || !list.length) return '';
  return `
    <div class="reading-section">
      <div class="section-title"><span data-i18n="ui.14f07d84356a">🔍 附件深度分析</span></div>
      ${list.map(a => `
        <div class="att-analysis">
          <div class="att-analysis-name">${esc(a.name)}</div>
          <div class="info-grid">
            <div><span class="info-label">SHA256</span><code>${esc(a.sha256)}</code></div>
            <div><span class="info-label"><span data-i18n="ui.8ea6f22a9201">真实类型</span></span>${esc(a.real_type)}</div>
            <div><span class="info-label"><span data-i18n="ui.1e51bdf9e8ac">含宏</span></span>${a.has_macro ? mailaiText('⚠️ 是') : mailaiText('否')}</div>
            ${a.archive_contents && a.archive_contents.length ? `<div><span class="info-label"><span data-i18n="ui.fa5398fd7e94">压缩包内容</span></span>${esc(a.archive_contents.join(', '))}</div>` : ''}
          </div>
          ${a.findings && a.findings.length ? `<ul class="findings">${renderFindings(a.findings)}</ul>` : ''}
        </div>
      `).join('')}
    </div>
  `;
}

function fmtSize(n) {
  if (!n) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

// ===== 操作 =====
async function restoreEmail(id, button = null) {
  if (button?.disabled) return;
  const accountId = activeMailAccount()?.id, revision = readingLoadRevision;
  if (button) setLoading(button, true, mailaiText('正在恢复…'));
  try {
    await api('/api/emails/' + id + '/restore', {accountId, method: 'POST'});
    toast(mailaiText('已恢复回收件箱'), 'success');
    if (accountId !== activeMailAccount()?.id) return;
    if (revision === readingLoadRevision) resetReadingPane();
    await loadData({silent:true});
  } catch (error) {
    toast(mailaiText('恢复未完成，请重试：') + mailaiSystemMessage(error.message), 'error');
  } finally {
    if (button?.isConnected) setLoading(button, false);
  }
}

async function confirmEmail(id, label = mailaiText('结果'), button = null) {
  if (button?.disabled) return;
  if (button) setLoading(button, true, mailaiText('正在处置…'));
  try {
    const result = await api('/api/emails/' + id + '/confirm', { method: 'POST' });
    const target = result.folder ? `「${result.folder}」` : '';
    if (result.recovered === 'already_moved') {
      toast(mailaiTemplate`服务器中已完成${label}，本地状态已同步`, 'success');
    } else if (result.moved && result.status === 'spam') {
      toast(mailaiTemplate`已移入服务器垃圾邮件文件夹${target}`, 'success');
    } else if (result.moved && result.status === 'quarantine') {
      toast(mailaiTemplate`已移入隔离区${target}`, 'success');
    } else {
      toast(mailaiTemplate`已确认${label}`, 'success');
    }
    resetReadingPane();
    await Promise.all([loadData(), loadMailboxFolders()]);
  } catch (e) {
    const missing = e.message.includes('服务器中已找不到这封邮件');
    toast(missing ? mailaiSystemMessage(e.message) : mailaiText('确认处置失败：') + mailaiSystemMessage(e.message.replace(/^确认处置失败[：:]\s*/, '')), missing ? 'warn' : 'error');
    if (missing) { resetReadingPane(); await Promise.all([loadData(), loadMailboxFolders()]); }
  } finally {
    if (button?.isConnected) setLoading(button, false);
  }
}

const feedbackReasonOptions = {
  fp: ['发件人可信', '业务内容正常', '链接或附件已核实', '内部系统通知', '规则判断不准确', '其他'],
  fn: ['发件人身份可疑', '包含可疑链接', '附件存在风险', '索要敏感信息', '内容明显异常', '其他'],
};
let feedbackDraft = {id: null, kind: 'fp', reasons: new Set(), storedAway: false};

function renderFeedbackImpact() {
  const {kind, reasons, storedAway} = feedbackDraft;
  const trustedSender = kind === 'fp' && reasons.has('发件人可信');
  document.getElementById('feedback-impact').innerHTML = kind === 'fp'
    ? (trustedSender
      ? `<b><span data-i18n="ui.2f99d10454a9">处理当前邮件并信任发件人</span></b><span><span data-i18n="ui.a1009b8cca90">${storedAway ? mailaiText('邮件将恢复到收件箱') : mailaiText('邮件将保留在当前文件夹')}；该邮箱地址会加入本机白名单，今后不再触发常规误报，但高危证据仍会报警。</span></span>`
      : `<b><span data-i18n="ui.405fe4b4779e">只处理当前邮件</span></b><span>${storedAway ? mailaiText('邮件将标记为正常，并恢复到收件箱。') : mailaiText('邮件将标记为正常，并保留在当前文件夹。')}</span>`)
    : "<b><span data-i18n=\"ui.405fe4b4779e\">只处理当前邮件</span></b><span><span data-i18n=\"ui.0b04d97298d6\">邮件将标记为风险邮件，并移入隔离区。</span></span>";
  mailaiBindUI(document.getElementById('feedback-privacy'), "textContent", () => (trustedSender
    ? mailaiText('该发件邮箱将加入本机白名单并写入审计记录，不会回复发件人；可在设置中随时停用或删除。')
    : mailaiText('反馈仅用于本机规则校准和审计记录，不会回复发件人。')));
}

function feedbackEmail(id, kind) {
  const isFalsePositive = kind === 'fp';
  const email = selectedEmailDetail?.id === id ? selectedEmailDetail : allEmails.find(item => item.id === id);
  const isStoredAway = email && (email.status === 'quarantine' || email.status === 'spam');
  feedbackDraft = {id, kind, reasons: new Set(), storedAway: Boolean(isStoredAway)};
  const modal = document.getElementById('feedback-modal');
  modal.classList.toggle('feedback-fp', isFalsePositive);
  modal.classList.toggle('feedback-fn', !isFalsePositive);
  modal.setAttribute('aria-hidden', 'false');
  mailaiBindUI(document.getElementById('feedback-title'), "textContent", () => (isFalsePositive ? mailaiText('这是一封正常邮件') : mailaiText('这是一封风险邮件')));
  mailaiBindUI(document.getElementById('feedback-subtitle'), "textContent", () => (isFalsePositive ? mailaiText('告诉我们本次判断为什么不准确') : mailaiText('告诉我们遗漏了哪些风险信号')));
  renderFeedbackImpact();
  document.getElementById('feedback-reasons').innerHTML = feedbackReasonOptions[kind].map(reason => `<button type="button" data-feedback-reason="${esc(reason)}"><span>✓</span>${mailaiLabelHTML(reason)}</button>`).join('');
  const note = document.getElementById('feedback-note');
  note.value = '';
  mailaiBindUI(note, "placeholder", () => (isFalsePositive ? mailaiText('例如：该发件人为长期合作方，邮件内容与当前项目一致') : mailaiText('例如：链接域名与官方域名不一致，并要求立即登录验证')));
  document.getElementById('feedback-note-count').textContent = '0';
  mailaiBindUI(document.getElementById('btn-submit-feedback'), "textContent", () => (isFalsePositive ? mailaiText('确认标记为正常') : mailaiText('确认标记为风险')));
  modal.classList.remove('hidden');
  document.body.classList.add('modal-open', 'feedback-open');
  modal.querySelector('[data-feedback-reason]').focus();
}

function closeFeedbackDialog() {
  const modal = document.getElementById('feedback-modal');
  modal.classList.add('hidden');
  modal.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('modal-open', 'feedback-open');
  feedbackDraft = {id: null, kind: 'fp', reasons: new Set(), storedAway: false};
}

document.getElementById('feedback-reasons').addEventListener('click', event => {
  const button = event.target.closest('[data-feedback-reason]');
  if (!button) return;
  const reason = button.dataset.feedbackReason;
  if (feedbackDraft.reasons.has(reason)) feedbackDraft.reasons.delete(reason);
  else feedbackDraft.reasons.add(reason);
  button.classList.toggle('selected', feedbackDraft.reasons.has(reason));
  button.setAttribute('aria-pressed', String(feedbackDraft.reasons.has(reason)));
  renderFeedbackImpact();
  if (reason === '其他' && feedbackDraft.reasons.has(reason)) document.getElementById('feedback-note').focus();
});
document.getElementById('feedback-note').addEventListener('input', event => {
  document.getElementById('feedback-note-count').textContent = String(event.target.value.length);
});
document.getElementById('btn-close-feedback').addEventListener('click', closeFeedbackDialog);
document.getElementById('btn-cancel-feedback').addEventListener('click', closeFeedbackDialog);
document.querySelector('#feedback-modal [data-close-feedback]').addEventListener('click', closeFeedbackDialog);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !document.getElementById('feedback-modal').classList.contains('hidden')) closeFeedbackDialog();
});
document.getElementById('btn-submit-feedback').addEventListener('click', async () => {
  const {id, kind, reasons} = feedbackDraft;
  if (!id) return;
  const detail = document.getElementById('feedback-note').value.trim();
  const parts = [];
  if (reasons.size) parts.push(`原因：${[...reasons].join('、')}`);
  if (detail) parts.push(`说明：${detail}`);
  const note = parts.join('；');
  const trustedSender = kind === 'fp' && reasons.has('发件人可信');
  const button = document.getElementById('btn-submit-feedback');
  setLoading(button, true, mailaiText('正在提交…'));
  try {
    const result = await api('/api/emails/' + id + '/feedback?feedback=' + kind + '&trusted_sender=' + trustedSender + '&note=' + encodeURIComponent(note), { method: 'POST' });
    closeFeedbackDialog();
    toast(result.trusted_sender
      ? mailaiTemplate`已标记为正常，并将 ${result.trusted_sender} 加入发件人白名单`
      : (kind === 'fp' ? mailaiText('已将当前邮件标记为正常') : mailaiText('已将当前邮件标记为风险')), 'success');
    resetReadingPane();
    await Promise.all([loadData(), loadMailboxFolders()]);
  } catch (e) {
    toast(mailaiText('反馈失败：') + mailaiSystemMessage(e.message), 'error');
  } finally {
    setLoading(button, false);
  }
});

async function toggleTodo(id, status) {
  const item = allTodos.find(row => row.id === Number(id)), prev = item?.status;
  if (item) { item.status = status === 'done' ? 'open' : 'done'; updateSidebar(); }
  try {
    await api('/api/todos/' + id + '/' + (status === 'done' ? 'reopen' : 'done'), { method: 'POST' });
    toast(mailaiText('待办状态已更新'), 'success'); window.mailaiTasksChanged?.();
  } catch (e) {
    if (item) { item.status = prev; updateSidebar(); }
    throw e;
  }
}

let _digestHistory = [];

// "今日日报" 标题与 "YYYY-MM-DD 日报" 的本地化封装
function digestTodayLabel() { return mailaiT('digest.title') || '今日日报'; }
function digestDateLabel(date) { return (mailaiT('digest.dateTitle') || '{d} 日报').replace('{d}', date); }
let _digestAccountId = '';
let digestViewRevision = 0;
let digestHistoryRevision = 0;
let digestReadController = null;
const digestGenerationJobs = new Map();

function nextDigestView() {
  digestReadController?.abort(); digestReadController = null;
  return ++digestViewRevision;
}
function digestViewCurrent(revision, accountId) {
  return revision === digestViewRevision && accountId === _digestAccountId && !document.getElementById('digest-modal').classList.contains('hidden');
}
function closeDigestModal() {
  nextDigestView(); ++digestHistoryRevision;
  document.getElementById('digest-modal').classList.add('hidden');
}

function digestAccountLabel(account = activeMailAccount()) {
  if (!account) return mailaiText('未选择邮箱');
  const alias = localStorage.getItem('alias:' + account.id) || '';
  return alias && alias !== account.user ? `${alias} · ${account.user}` : account.user;
}

function resetDigestAccountView() {
  nextDigestView(); ++digestHistoryRevision;
  _digestHistory = [];
  _digestAccountId = '';
  const modal = document.getElementById('digest-modal');
  if (!modal.classList.contains('hidden')) openDigestModal();
}

async function openDigestModal() {
  const revision = nextDigestView();
  closeAssistant();
  const account = activeMailAccount();
  const accountId = account?.id || '';
  _digestAccountId = accountId;
  document.getElementById('digest-account-label').textContent = digestAccountLabel(account);
  document.getElementById('digest-modal').classList.remove('hidden');
  document.getElementById('digest-body').innerHTML = "<p><span data-i18n=\"ui.8652d88c6b1a\">正在加载日报…</span></p>";
  const loaded = await loadDigestHistory(accountId);
  if (!digestViewCurrent(revision, accountId)) return;
  if (!loaded) { mailaiBindUI(document.getElementById('digest-body'), "textContent", () => (mailaiText('日报历史加载失败，请关闭后重试；已保存的日报不会被删除。'))); return; }
  if (digestGenerationJobs.has(accountId)) { await generateDigest(); return; }
  // 默认显示今天的日报：优先从历史记录里取，没有才提示生成
  const today = localDateKey();
  const todayDigest = _digestHistory.find(d => d.digest_date === today);
  if (todayDigest) {
    document.getElementById('digest-history-select').value = todayDigest.id;
    await loadDigestById(todayDigest.id, accountId);
  } else {
    document.getElementById('digest-history-select').value = '';
    showDigestGeneratePrompt();
  }
}

function showDigestGeneratePrompt() {
  nextDigestView();
  setDigestTitle(digestTodayLabel());
  document.getElementById('digest-body').innerHTML = `
    <div class="digest-empty">
      <p>${mailaiT('digest.notGenerated') || '今日日报尚未生成。'}</p>
      <button id="btn-generate-today" class="action-btn action-primary"><svg viewBox="0 0 20 20"><path d="M15.5 6V3.5M15.5 3.5H13M15.2 6A6.5 6.5 0 1 0 16 12"/></svg>${mailaiT('digest.generateToday') || '生成今日日报'}</button>
    </div>
  `;
  document.getElementById('btn-generate-today').addEventListener('click', generateDigest);
}

// 日报流式生成：NDJSON 逐段渲染，服务端在完整生成后才落库
function streamDigestGeneration(accountId, onDelta) {
  return (async () => {
    const controller = new AbortController();
    const finishCompanionWork = globalThis.mailaiCompanionWork?.begin(controller.signal);
    let reader, paintTimer = null, text = '', digest = '', completed = false, timedOut = false, timeoutId;
    const timeoutError = () => new Error(mailaiT('digest.waitTimeout') || '日报生成等待超时，请点击刷新重试；已保存的日报仍在。');
    const deadline = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        timedOut = true;
        reject(timeoutError());
        controller.abort();
      }, 90000);
    });
    const bounded = action => Promise.race([action, deadline]);
    const paint = () => { if (text && onDelta) onDelta(text); };
    const eventLine = line => {
      if (!line.trim()) return;
      const event = JSON.parse(line);
      if (event.type === 'delta') {
        if (typeof event.content !== 'string') throw new Error((mailaiT('digest.streamInterrupted') || '日报连接提前中断，请点击刷新重试；未完成内容不会覆盖已保存的日报。'));
        const firstDelta = !text.trim();
        text += event.content;
        if (text.length > 200000) throw new Error(mailaiT('digest.tooLong') || '日报内容异常，请重试');
        if (firstDelta) paint();
        else if (!paintTimer) paintTimer = setTimeout(() => { paintTimer = null; paint(); }, text.length < 4000 ? 48 : 96);
      } else if (event.type === 'done') {
        digest = typeof event.digest === 'string' ? event.digest : text;
        completed = true;
      } else if (event.type === 'error') throw new Error(event.message || (mailaiT('digest.streamInterrupted') || '日报连接提前中断，请点击刷新重试；未完成内容不会覆盖已保存的日报。'));
    };
    try {
      const response = await bounded(fetch('/api/digest/stream', {signal:controller.signal,headers: {'X-MailAI-Account': accountId || ''}}));
      if (!response.ok || !response.body) {
        const detail = await bounded(response.json().catch(() => ({})));
        throw new Error(typeof detail.detail === 'string' ? detail.detail : mailaiTemplate`请求未完成（${response.status}），请稍后重试`);
      }
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      while (!completed) {
        const {value, done} = await bounded(reader.read());
        pending += decoder.decode(value || new Uint8Array(), {stream: !done});
        const lines = pending.split('\n'); pending = lines.pop() || '';
        if (pending.length > 250000) throw new Error(mailaiT('digest.tooLong') || '日报内容异常，请重试');
        for (const line of lines) { eventLine(line); if (completed) break; }
        if (done) { if (!completed && pending.trim()) eventLine(pending); break; }
      }
      if (!completed || !digest.trim()) throw new Error((mailaiT('digest.streamInterrupted') || '日报连接提前中断，请点击刷新重试；未完成内容不会覆盖已保存的日报。'));
      paint();
      return {digest};
    } catch (error) {
      if (timedOut) error = timeoutError();
      error.partial = text;
      throw error;
    } finally {
      clearTimeout(paintTimer); clearTimeout(timeoutId);
      reader?.cancel?.().catch(() => {});
      controller.abort();
      finishCompanionWork?.();
    }
  })();
}
async function generateDigest() {
  const revision = nextDigestView();
  const accountId = _digestAccountId || activeMailAccount()?.id || '';
  const btn = document.getElementById('btn-digest');
  setLoading(btn, true, mailaiT('digest.generating') || '生成中…');
  document.getElementById('digest-body').innerHTML = `<p>${mailaiT('digest.generatingBody') || '正在生成日报…'}</p>`;
  setDigestTitle(digestTodayLabel());
  document.getElementById('digest-history-select').value = '';
  try {
    let job = digestGenerationJobs.get(accountId);
    if (!job) {
      job = {text:'',onDelta:null,promise:null};
      job.promise = streamDigestGeneration(accountId, text => {
        job.text = text; job.onDelta?.(text);
      });
      digestGenerationJobs.set(accountId, job);
      job.promise.finally(() => {
        if (digestGenerationJobs.get(accountId) === job) digestGenerationJobs.delete(accountId);
        if (!digestGenerationJobs.size) setLoading(btn, false);
      }).catch(() => {});
    }
    // Refresh/reopen attaches to the latest view, keeping the current text and
    // sharing one server request instead of binding deltas to a stale revision.
    job.onDelta = text => {
      if (digestViewCurrent(revision, accountId)) document.getElementById('digest-body').innerHTML = renderDigest(text);
    };
    if (job.text) job.onDelta(job.text);
    const data = await job.promise;
    if (!digestViewCurrent(revision, accountId)) return;
    document.getElementById('digest-body').innerHTML = renderDigest(data.digest);
    toast(mailaiT('digest.done') || '日报生成完毕', 'success');
    await loadDigestHistory(accountId);
    if (!digestViewCurrent(revision, accountId)) return;
    // 生成后把下拉框切到今天
    const today = localDateKey();
    const todayDigest = _digestHistory.find(d => d.digest_date === today);
    if (todayDigest) {
      document.getElementById('digest-history-select').value = todayDigest.id;
      setDigestTitle(digestDateLabel(today));
    }
  } catch (e) {
    if (!digestViewCurrent(revision, accountId)) return;
    let msg = e.message;
    try {
      const parsed = JSON.parse(msg);
      if (parsed.detail) msg = parsed.detail;
    } catch {}
    msg = mailaiSystemMessage(msg);
    // 流式生成中途失败时保留已生成的内容，只在下方提示中断原因
    if (e.partial) {
      document.getElementById('digest-body').innerHTML = renderDigest(e.partial) + `<p class="operation-note">${esc(msg)}</p>`;
    } else {
      document.getElementById('digest-body').innerHTML = `<p class="reading-error">${mailaiT('digest.failed') || '生成失败：'}${esc(msg)}</p>`;
    }
    toast((mailaiT('digest.failedToast') || '日报生成失败：') + msg, 'error');
  } finally {
    if (!digestGenerationJobs.size) setLoading(btn, false);
  }
}

async function loadDigestHistory(accountId = _digestAccountId || activeMailAccount()?.id || '') {
  const revision = ++digestHistoryRevision;
  try {
    const digests = await api('/api/digests', {accountId});
    if (accountId !== _digestAccountId || revision !== digestHistoryRevision) return false;
    _digestHistory = digests;
    const select = document.getElementById('digest-history-select');
    const current = select.value;
    select.innerHTML = `<option value="">${digestTodayLabel()}</option>`;
    digests.forEach(d => {
      const opt = document.createElement('option');
      opt.value = d.id;
      opt.textContent = d.digest_date;
      select.appendChild(opt);
    });
    // 如果当前值仍有效则保留
    if (current && digests.some(d => String(d.id) === current)) {
      select.value = current;
    }
    return true;
  } catch (e) {
    console.error(mailaiText('加载日报历史失败'), e);
    return false;
  }
}

async function loadDigestById(id, accountId = _digestAccountId || activeMailAccount()?.id || '') {
  const revision = nextDigestView();
  const controller = new AbortController(); digestReadController = controller;
  document.getElementById('digest-body').innerHTML = "<p><span data-i18n=\"ui.4d5d77f4444b\">正在加载历史日报…</span></p>";
  try {
    const data = await api('/api/digests/' + id, {accountId, signal:controller.signal});
    if (!digestViewCurrent(revision, accountId)) return;
    document.getElementById('digest-body').innerHTML = renderDigest(data.content);
    setDigestTitle(digestDateLabel(data.digest_date));
  } catch (e) {
    if (!digestViewCurrent(revision, accountId) || controller.signal.aborted) return;
    document.getElementById('digest-body').innerHTML = `<p class="reading-error"><span data-i18n="ui.e86014babc04">加载失败：${esc(mailaiSystemMessage(e.message))}</span></p>`;
  }
}

// ===== 事件绑定 =====
function closeTopMenus(except = null) {
  document.querySelectorAll('.top-menu').forEach(menu => {
    if (menu === except) return;
    menu.querySelector('.top-menu-popover')?.classList.add('hidden');
    menu.querySelector('.nav-menu-trigger')?.setAttribute('aria-expanded', 'false');
  });
}

document.querySelectorAll('.nav-menu-trigger').forEach(trigger => {
  trigger.addEventListener('click', event => {
    event.stopPropagation();
    const menu = trigger.closest('.top-menu');
    const popover = menu.querySelector('.top-menu-popover');
    const willOpen = popover.classList.contains('hidden');
    closeTopMenus(menu);
    popover.classList.toggle('hidden', !willOpen);
    trigger.setAttribute('aria-expanded', String(willOpen));
  });
});
document.querySelectorAll('.top-menu-popover button').forEach(button => {
  button.addEventListener('click', () => closeTopMenus());
});
document.addEventListener('click', event => {
  if (!event.target.closest('.top-menu')) closeTopMenus();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeTopMenus();
});

// 顶栏工作区高亮：观察各中心/视图的显隐，点亮对应的导航按钮
function syncTopbarActive() {
  const open = id => { const el = document.getElementById(id); return !!el && !el.classList.contains('hidden'); };
  const states = {
    'btn-contacts': open('contact-center'),
    'btn-attachments': open('attachment-center'),
    'btn-todos': open('todo-center'),
    'btn-digest': open('digest-modal'),
    'btn-security-menu': open('dashboard-view') || open('rules-view'),
    'btn-preferences': open('system-view'),
  };
  Object.entries(states).forEach(([id, on]) => document.getElementById(id)?.classList.toggle('active', on));
}
if (typeof MutationObserver !== 'undefined') {
  const topbarObserver = new MutationObserver(syncTopbarActive);
  ['contact-center', 'attachment-center', 'todo-center', 'digest-modal', 'dashboard-view', 'rules-view', 'system-view']
    .forEach(id => { const el = document.getElementById(id); if (el) topbarObserver.observe(el, {attributes: true, attributeFilter: ['class']}); });
  syncTopbarActive();
}

document.getElementById('auto-sync-paused').addEventListener('change', async event => {
  const accountId = activeMailAccount()?.id;
  const paused = event.target.checked;
  if (!accountId) { event.target.checked = false; return toast(mailaiText('请先连接邮箱'), 'warn'); }
  event.target.disabled = true;
  try {
    await api(`/api/mail/auto-sync?paused=${paused}`, {method:'POST', accountId});
    const account = (_systemConfig?.accounts || []).find(item => item.id === accountId);
    if (account) account.auto_sync_paused = paused;
    renderSidebarAccounts();
    toast(paused ? mailaiText('已暂停当前邮箱自动收信，仍可手动同步') : mailaiText('已恢复当前邮箱自动收信'), 'success');
  } catch (error) {
    event.target.checked = !paused;
    toast(mailaiText('设置自动收信失败：') + mailaiSystemMessage(error.message), 'error');
  } finally { event.target.disabled = false; }
});

document.getElementById('btn-digest').addEventListener('click', openDigestModal);

document.getElementById('btn-dashboard').addEventListener('click', () => {
  const dashboard = document.getElementById('dashboard-view');
  if (dashboard.classList.contains('hidden')) {
    showDashboard();
  } else {
    hideDashboard();
  }
});

document.getElementById('bulk-toolbar').addEventListener('click', event => {
  const action = event.target.closest('[data-bulk-action]')?.dataset.bulkAction;
  if (action) runBulkAction(action);
});
document.getElementById('btn-empty-trash').addEventListener('click', () => purgeTrash(true));
document.getElementById('bulk-folder').addEventListener('change', event => {
  if (event.target.value) runBulkAction('move', event.target.value);
  event.target.value = '';
});
document.getElementById('bulk-cancel').addEventListener('click', () => {
  clearMailSelection();
});
document.addEventListener('click', event => {
  if (!event.target.closest('#mail-context-menu')) hideMailContextMenu();
});
document.getElementById('email-list').addEventListener('scroll', event=>{
  const menu=document.getElementById('mail-context-menu'),list=event.currentTarget;
  // WebKit may deliver an earlier layout scroll after the menu has opened.
  if(menu&&(Math.abs(list.scrollTop-menu._listScrollTop)>.5||Math.abs(list.scrollLeft-menu._listScrollLeft)>.5))hideMailContextMenu();
}, {passive:true});
document.addEventListener('keydown', event => {
  const target = event.target;
  const editing = target instanceof HTMLElement && (
    target.matches('input, textarea, select, [contenteditable="true"]') ||
    !!target.closest('[contenteditable="true"]')
  );
  const overlayOpen = !!document.querySelector('.compose-modal:not(.hidden), .modal:not(.hidden)');
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a' && !editing && !overlayOpen && (!specialMailbox || specialMailbox === 'sent')) {
    event.preventDefault();
    selectAllVisibleMail();
    return;
  }
  if (event.key === 'Escape') {
    hideMailContextMenu();
    if ((selectedMailIds.size || mailSelectionExplicit) && !editing && !overlayOpen) clearMailSelection();
  }
});

async function loadMailboxFolders({quiet = false, force = false} = {}) {
  const accountId = activeMailAccount()?.id || '';
  if (mailboxFoldersAccountId !== accountId) {
    mailboxFolders = [];
    mailboxFoldersAccountId = accountId;
    document.getElementById('server-folder-nav').innerHTML = '<small data-i18n="side.loading">正在读取…</small>';
  }
  try {
    const cache = loadMailboxFolders.cache ||= new Map();
    let entry = cache.get(accountId);
    if (!entry || force || Date.now() - entry.at > 60000) {
      if (!entry?.pending) {
        entry = {at:0, pending:api('/api/mail/folders', {accountId})};
        cache.set(accountId, entry);
        entry.pending.then(rows => { entry.rows=rows; entry.at=Date.now(); }, () => cache.delete(accountId)).finally(() => { entry.pending=null; });
      }
    }
    const folders = entry.pending ? await entry.pending : entry.rows;
    if (cache.size>12) cache.delete(cache.keys().next().value);
    if (accountId !== activeMailAccount()?.id) return false;
    mailboxFolders = folders;
    mailboxFoldersAccountId = accountId;
    renderMailMoveFolders();
    const protectedNames = new Set([mailboxFolders.find(folder => (folder.flags || []).some(flag => /inbox/i.test(flag)))?.name || 'INBOX']);
    const host = document.getElementById('server-folder-nav');
    host.innerHTML = mailboxFolders.filter(folder => folder.selectable !== false && !protectedNames.has(folder.name)).map(folder => `<button type="button" class="nav-item" data-server-folder="${esc(folder.name)}" title="共 ${Number(folder.messages || 0)} 封，未读 ${Number(folder.unseen || 0)} 封；点击同步" data-i18n-title="ui.42df419f8be1">
      <span class="icon"><svg viewBox="0 0 20 20"><path d="M3.5 5.5h5l1.5 2h6.5v8h-13z"/></svg></span><span class="server-folder-name">${esc(folder.name)}</span><span class="count">${Number(folder.messages || 0)}</span></button>`).join('') || "<small><span data-i18n=\"ui.1e493603d28e\">没有其他文件夹</span></small>";
    updateSidebar();
    return true;
  } catch (error) {
    if (accountId === activeMailAccount()?.id) {
      // Retain this account's last successful folder snapshot during outages.
      if (!mailboxFolders.length) {
        renderMailMoveFolders();
        document.getElementById('server-folder-nav').innerHTML = "<small><span data-i18n=\"ui.f4b33cf3512c\">文件夹暂时无法读取</span></small>";
      }
      if (!quiet) toast(mailaiText('服务器文件夹读取失败，将显示本地邮件记录：') + mailaiSystemMessage(error.message), 'warn');
    }
    return false;
  }
}

async function loadServerFolder(folder, {transitionRevision = 0} = {}) {
  if (unifiedMailbox) {
    if (transitionRevision) finishMailboxTransition(transitionRevision);
    return toast(mailaiText('请先选择邮箱账号。'), 'warn');
  }
  if (!transitionRevision) {
    transitionRevision = ++mailboxNavigationRevision;
    beginMailboxTransition(transitionRevision, folder);
  }
  resetReadingPane();
  const revision = ++mailLoadRevision;
  const isCurrent = () => revision === mailLoadRevision && transitionRevision === mailboxNavigationRevision && currentServerFolder === folder;
  currentServerFolder = folder; specialMailbox = ''; unifiedMailbox = false;
  selectedMailboxAccountId = activeMailAccount()?.id || '';
  currentFilter.status = ''; currentFilter.verdict = ''; currentFilter.category = ''; currentFilter.mailTags = []; currentFilter.search = '';
  currentFilter.priority = ''; currentFilter.domain = ''; currentFilter.attachments = false;
  searchResults = null; advanceMailSearchRevision(); clearTimeout(globalSearchTimer);
  selectedMailIds.clear(); mailSelectionExplicit = false; updateBulkToolbar();
  setSegmentedFilter('filter-priority', '');
  document.getElementById('filter-domain').value = '';
  document.getElementById('filter-attachments').checked = false;
  currentFilter.unread = false; document.getElementById('filter-unread').checked = false;
  document.getElementById('global-search').value = '';
  updateActiveNav(); renderSidebarAccounts();
  document.querySelectorAll('[data-server-folder]').forEach(button => button.classList.toggle('active', button.dataset.serverFolder === folder));
  mailaiBindUI(document.getElementById('list-title'), "textContent", () => (serverFolderForRole('spam')?.name === folder
    ? (mailaiT('side.spam') || '垃圾邮件') : serverFolderForRole('quarantine')?.name === folder ? (mailaiT('side.quarantine') || '隔离区') : folder));
  document.getElementById('email-list').innerHTML = `<div class="email-empty"><div class="empty-text">${mailaiT('list.loadingFolder') || '正在同步服务端文件夹…'}</div></div>`;
  try {
    if (window.mailaiMailboxStore?.supports()) {
      const loaded = await loadData({includeAncillary:false});
      if (loaded === false && isCurrent()) showMailboxLoadFailure();
      if (isCurrent()) void window.mailaiMailboxStore.syncFolder(folder);
    } else {
      const rows = await loadMailPages(`/api/emails?days=9999&folder=${encodeURIComponent(folder)}`, isCurrent);
      if (!isCurrent() || !rows) return;
      allEmails = rows; applyFilters();
    }
  } catch (err) { if (isCurrent()) toast(mailaiText('文件夹同步失败：') + mailaiSystemMessage(err.message), 'error'); }
  finally { finishMailboxTransition(transitionRevision); }
}
document.getElementById('server-folder-nav').addEventListener('click', event => {
  const button = event.target.closest('[data-server-folder]'); if (button) loadServerFolder(button.dataset.serverFolder);
});
document.getElementById('btn-create-folder').addEventListener('click', async () => {
  if (unifiedMailbox) return toast(mailaiText('请先选择邮箱账号。'), 'warn');
  const accountId = activeMailAccount()?.id;
  const name = (await mailaiAsk({get title() { return mailaiText('新建邮箱文件夹'); }, get label() { return mailaiText('文件夹名称'); }, get message() { return mailaiText('将在当前邮箱服务器创建，可在其他邮件客户端同步看到。'); }, value:'', get confirmText() { return mailaiText('创建文件夹'); }}))?.trim(); if (!name) return;
  try { await api('/api/mail/folders', {accountId,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name})}); toast(mailaiText('文件夹已创建'), 'success'); await loadMailboxFolders({force:true}); }
  catch (err) { toast(mailaiText('创建失败：') + mailaiSystemMessage(err.message), 'error'); }
});

function attachmentTypeLabel(contentType = '', name = '') {
  const ext = (name.split('.').pop() || '').slice(0, 5).toUpperCase();
  if (ext && ext !== name.toUpperCase()) return ext;
  if (contentType.includes('image')) return mailaiT('att.typeImage') || '图片';
  if (contentType.includes('pdf')) return 'PDF';
  return mailaiT('att.typeFile') || '文件';
}

function attachmentType(item = {}) {
  const contentType = String(item.content_type || '').toLowerCase();
  const ext = String(item.name || '').split('.').pop().toLowerCase();
  if (contentType.includes('pdf') || ext === 'pdf') return 'pdf';
  if (contentType.includes('spreadsheet') || ['xls', 'xlsx', 'csv', 'ods'].includes(ext)) return 'sheet';
  if (contentType.includes('word') || ['doc', 'docx', 'odt', 'rtf', 'txt'].includes(ext)) return 'document';
  if (contentType.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)) return 'image';
  if (contentType.includes('zip') || ['zip', 'rar', '7z', 'gz', 'tar'].includes(ext)) return 'archive';
  return 'other';
}

function attachmentTypeName(type) {
  const key = ({pdf:'att.typePdf', sheet:'att.typeSheet', document:'att.typeDoc', image:'att.typeImage', archive:'att.typeArchive', other:'att.typeOther'})[type];
  return (key && mailaiT(key)) || ({pdf:'PDF', sheet:'表格', document:'文档', image:'图片', archive:'压缩包', other:'其他'})[type] || (mailaiT('att.typeFile') || '文件');
}

// Visual kinds are independent of the server's attachment filter categories.
function attachmentIconKind(item = {}) {
  const name = String(item.name || item.filename || '').trim();
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  const mime = String(item.content_type || '').toLowerCase();
  if (['ppt', 'pptx', 'odp', 'key'].includes(ext) || /presentation|powerpoint/.test(mime)) return 'slides';
  if (['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'].includes(ext) || mime.startsWith('audio/')) return 'audio';
  if (['mp4', 'mov', 'avi', 'mkv', 'webm'].includes(ext) || mime.startsWith('video/')) return 'video';
  if (['json', 'xml', 'html', 'css', 'js', 'ts', 'py', 'java', 'sh', 'yaml', 'yml'].includes(ext)) return 'code';
  if (['txt', 'md', 'log'].includes(ext) || mime === 'text/plain') return 'text';
  if (['bmp', 'tif', 'tiff', 'heic', 'avif', 'ico'].includes(ext)) return 'image';
  if (mime === 'application/vnd.ms-excel') return 'sheet';
  if (['bz2', 'xz', 'tgz'].includes(ext) || /compressed|archive|gzip/.test(mime)) return 'archive';
  return attachmentType({name, content_type:mime});
}

function attachmentFileIcon(item = {}) {
  const type = attachmentIconKind(item);
  const marks = {
    pdf:'<path d="M15 27c5-7 6-13 4-13-3 0 0 12 8 11 4-1-11-6-14 0-2 4 5 1 9-2"/>',
    sheet:'<rect x="12" y="16" width="16" height="12" rx="1.5"/><path d="M12 20h16m-16 4h16m-10-8v12"/>',
    document:'<path d="m12 17 3 11 5-8 5 8 3-11"/>',
    slides:'<rect x="11" y="15" width="18" height="12" rx="1.5"/><path d="M20 27v3m-4 0h8m-4-12v6l5-3Z"/>',
    image:'<rect x="11" y="15" width="18" height="14" rx="2"/><circle cx="16" cy="19" r="1.5"/><path d="m12 27 6-6 4 4 3-3 4 5"/>',
    archive:'<path d="M18 14h4m-4 4h4m-4 4h4"/><rect x="17" y="26" width="6" height="4" rx="1"/>',
    audio:'<path d="M18 27V17l9-2v10M18 21l9-2"/><ellipse cx="15" cy="27" rx="3" ry="2"/><ellipse cx="24" cy="25" rx="3" ry="2"/>',
    video:'<rect x="11" y="15" width="18" height="14" rx="2"/><path d="m18 19 6 3-6 3Z"/>',
    code:'<path d="m15 17-5 5 5 5m10-10 5 5-5 5m-3-12-4 14"/>',
    text:'<path d="M13 17h14m-14 5h14m-14 5h9"/>',
    other:'<path d="M15 17h10v11H15zM18 21h4m-4 3h4"/>',
  };
  const labels = {pdf:'PDF',sheet:'XLS',document:'DOC',slides:'PPT',image:'IMG',archive:'ZIP',audio:'AUD',video:'VID',code:'CODE',text:'TXT',other:'FILE'};
  const extension = String(item.name || item.filename || '').trim().match(/\.([a-z0-9]{1,4})$/i)?.[1];
  const label = extension ? extension.toUpperCase() : labels[type];
  return `<span class="attachment-file-icon attachment-type-icon" data-file-kind="${type}" aria-hidden="true"><svg viewBox="0 0 40 48"><path class="file-sheet" d="M10 2h14l10 10v30a4 4 0 0 1-4 4H10a4 4 0 0 1-4-4V6a4 4 0 0 1 4-4Z"/><path class="file-fold" d="M24 2v7a3 3 0 0 0 3 3h7"/><g class="file-mark">${marks[type]}</g></svg><strong>${label}</strong></span>`;
}

function updateAttachmentTypeFilters() {
  const hide = Boolean(document.getElementById('attachment-hide-inactive')?.checked), base = hide ? attachmentItems.filter(item => !['spam','trash','quarantine'].includes(item.status)) : attachmentItems;
  const counts = {all:base.length, pdf:0, sheet:0, document:0, image:0, archive:0, other:0};
  base.forEach(item => counts[attachmentType(item)]++);
  document.querySelectorAll('[data-attachment-type]').forEach(button => {
    const type = button.dataset.attachmentType, label = type === 'all' ? (mailaiT('att.typeAll') || '全部') : attachmentTypeName(type);
    button.innerHTML = type === attachmentTypeFilter ? `${label}<span>${counts[type] || 0}${attachmentCenterHasMore ? '+' : ''}</span>` : label;
    button.classList.toggle('active', type === attachmentTypeFilter); button.setAttribute('aria-pressed', String(type === attachmentTypeFilter));
  });
}

let attachmentCenterAccountId = '';
let attachmentCenterRevision = 0;
let attachmentCenterState = 'idle';
let attachmentCenterError = '';
let attachmentCenterHasMore = false;
let attachmentSearchTimer = 0;
function renderAttachmentCenter() {
  if (attachmentCenterState === 'loading' || attachmentCenterState === 'error') {
    updateAttachmentTypeFilters();
    const failed = attachmentCenterState === 'error';
    mailaiBindUI(document.getElementById('attachment-count'), "textContent", () => (failed ? mailaiText('附件暂时无法读取') : mailaiText('正在读取…')));
    document.getElementById('attachment-grid').innerHTML = failed
      ? `<div class="attachment-empty" role="status"><span data-i18n="ui.e86014babc04">加载失败：${esc(attachmentCenterError)}</span><button type="button" class="attachment-retry" data-attachment-retry><span data-i18n="ui.7bdd5ce1e298">重新加载</span></button></div>`
      : "<div class=\"attachment-empty\" role=\"status\"><span data-i18n=\"ui.834bf5164792\">正在整理附件…</span></div>";
    return;
  }
  const query = document.getElementById('attachment-search').value.trim().toLowerCase(), hide = Boolean(document.getElementById('attachment-hide-inactive')?.checked);
  const rows = attachmentItems.filter(item => (!hide || !['spam','trash','quarantine'].includes(item.status)) && (attachmentTypeFilter === 'all' || attachmentType(item) === attachmentTypeFilter) && (!query || [item.name, item.subject, item.from_addr].some(value => String(value || '').toLowerCase().includes(query))));
  const sourceCount = new Set(rows.map(item => item.email_id)).size;
  const countKey = attachmentCenterHasMore ? 'att.countShown' : 'att.countLine';
  mailaiBindUI(document.getElementById('attachment-count'), "textContent", () => ((mailaiT(countKey) || (attachmentCenterHasMore ? '已显示 {n} 个附件 · 来自 {m} 封邮件' : '{n} 个附件 · 来自 {m} 封邮件')).replace('{n}', rows.length).replace('{m}', sourceCount)));
  updateAttachmentTypeFilters();
  document.getElementById('attachment-grid').innerHTML = rows.length ? rows.map(item => `
    <article class="attachment-card type-${attachmentType(item)}">
    <a class="attachment-open" href="${mailboxResourceUrl(`/api/emails/${item.email_id}/attachments/${item.index}`, attachmentCenterAccountId)}" download="${esc(item.name)}" title="${esc(mailaiText('用默认应用打开'))}">
      ${attachmentFileIcon(item)}
      <span class="attachment-card-main">
        <b title="${esc(item.name)}">${esc(item.name)}</b>
        <span class="attachment-facts"><small>${formatFileSize(item.size || 0)}</small><small>${fmtDate(item.date)}</small>${item.status === 'spam' ? `<small class="attachment-status-pill is-spam">${esc(mailaiT('compare.statusSpam') || '垃圾邮件')}</small>` : item.status === 'trash' ? `<small class="attachment-status-pill is-trash">${esc(mailaiT('compare.statusTrash') || '垃圾箱')}</small>` : item.status === 'quarantine' ? `<small class="attachment-status-pill is-quarantine">${esc(mailaiT('compare.statusQuarantine') || '隔离区')}</small>` : ''}</span>
        <small class="attachment-source"><i>${mailaiT('att.source') || '来源'}</i><span>${esc(item.subject || (mailaiT('att.noSubject') || '（无主题）'))}</span></small>
        <small class="attachment-sender">${esc(item.from_addr || (mailaiT('att.unknownSender') || '未知发件人'))}</small>
      </span>
    </a>
      <span class="attachment-card-side"><button type="button" class="attachment-compare-action" data-assistant-file data-email-id="${item.email_id}" data-attachment-index="${item.index}" aria-label="${esc(mailaiText('分析邮件附件'))}" title="${esc(mailaiText('分析邮件附件'))}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m10 2 2.2 5.8L18 10l-5.8 2.2L10 18l-2.2-5.8L2 10l5.8-2.2Z"/></svg></button><button type="button" class="attachment-compare-action" data-attachment-tools data-email-id="${item.email_id}" data-attachment-index="${item.index}" aria-label="附件操作：${esc(item.name)}" title="附件操作" aria-haspopup="dialog" data-i18n-title="ui.24c0c6687fe1" data-i18n-aria="ui.debe2b33cb8d"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="4" cy="10" r="1"/><circle cx="10" cy="10" r="1"/><circle cx="16" cy="10" r="1"/></svg></button>
        ${['danger', 'warn'].includes(getRiskLabel(item.score, item.verdict, item).class) ? `<em class="attachment-risk">${getRiskLabel(item.score, item.verdict, item).text}</em>` : ''}
        ${attachmentPreviewAction(mailboxResourceUrl(`/api/emails/${item.email_id}/attachments/${item.index}`, attachmentCenterAccountId), item.name)}
        <a class="attachment-download-action" href="${mailboxResourceUrl(`/api/emails/${item.email_id}/attachments/${item.index}`, attachmentCenterAccountId)}" download="${esc(item.name)}" data-preview-download aria-label="${esc((mailaiT('att.downloadFile') || '下载 {name}').replace('{name}',item.name))}" title="${esc((mailaiT('att.downloadFile') || '下载 {name}').replace('{name}',item.name))}"><svg class="attachment-download" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3v9m-3-3 3 3 3-3M4 15h12"/></svg></a>
      </span>
    </article>`).join('') + (attachmentCenterHasMore ? "<button type=\"button\" class=\"attachment-retry\" data-attachment-more><span data-i18n=\"ui.92bf391321e2\">加载更多附件</span></button>" : '') : `<div class="attachment-empty">${mailaiT('att.noMatch') || '没有找到匹配的附件'}</div>`;
}

async function openAttachmentCenter() {
  closeAssistant();
  attachmentCenterAccountId = activeMailAccount()?.id;
  document.getElementById('attachment-account-label').textContent = activeMailAccount()?.user || '';
  const modal = document.getElementById('attachment-center');
  modal.classList.remove('hidden');
  document.body.classList.add('modal-open');
  attachmentItems = []; attachmentTypeFilter = 'all';
  attachmentCenterHasMore = false;
  document.getElementById('attachment-search').value = ''; const hideToggle = document.getElementById('attachment-hide-inactive'); if (hideToggle) hideToggle.checked = false;
  await loadAttachmentCenter();
}

async function loadAttachmentCenter(more = false) {
  const accountId = attachmentCenterAccountId, revision = ++attachmentCenterRevision;
  if (!more) { attachmentCenterState = 'loading'; attachmentCenterError = ''; renderAttachmentCenter(); }
  try {
    const query = document.getElementById('attachment-search').value.trim();
    const rows = await api(`/api/attachments?limit=300&offset=${more ? attachmentItems.length : 0}&q=${encodeURIComponent(query)}&kind=${attachmentTypeFilter}`, {accountId});
    if (revision !== attachmentCenterRevision) return;
    attachmentItems = more ? attachmentItems.concat(rows) : rows;
    attachmentCenterHasMore = rows.length === 300;
    attachmentCenterState = 'ready'; renderAttachmentCenter();
  } catch (error) {
    if (revision !== attachmentCenterRevision) return;
    attachmentCenterState = 'error'; attachmentCenterError = error.message; renderAttachmentCenter();
  }
}

function closeAttachmentCenter() {
  ++attachmentCenterRevision;
  document.getElementById('attachment-center').classList.add('hidden');
  if (!document.querySelector?.('.modal:not(.hidden), .attachment-center:not(.hidden)')) document.body.classList.remove('modal-open');
}

function mailboxResourceUrl(path, accountId = activeMailAccount()?.id || '') {
  const url = new URL(path, location.origin);
  if (accountId) url.searchParams.set('mailai_account', accountId);
  return url.pathname + url.search;
}

function attachmentEyeIcon() {
  return '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 10s3-5.5 8-5.5 8 5.5 8 5.5-3 5.5-8 5.5S2 10 2 10Z"/><circle cx="10" cy="10" r="2.3"/></svg>';
}

function attachmentPreviewAction(url, name) {
  return `<a class="attachment-preview-action" href="${esc(url)}" download="${esc(name)}" data-preview-attachment title="${esc(mailaiText('预览附件'))}" aria-label="${esc(mailaiText('预览附件') + '：' + name)}">${attachmentEyeIcon()}</a>`;
}

function attachmentDownloadAction(url, name) {
  return `<a class="attachment-save-action" href="${esc(url)}" download="${esc(name)}" data-preview-download title="${esc(mailaiText('下载原文件'))}" aria-label="${esc(mailaiText('下载原文件') + '：' + name)}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3v9m-3-3 3 3 3-3M4 15h12"/></svg></a>`;
}

function attachmentReference(link) {
  const url = new URL(link.href, location.origin);
  if (url.origin !== location.origin) return null;
  const match = url.pathname.match(/^\/api\/(emails|mail\/sent|drafts)\/(\d+)\/attachments\/(\d+)$/);
  if (!match) return null;
  return {id: Number(match[2]), index: Number(match[3]), source: match[1] === 'emails' ? 'email' : match[1] === 'drafts' ? 'draft' : 'sent',
    accountId: url.searchParams.get('mailai_account') || activeMailAccount()?.id || ''};
}

const attachmentOpenRequests = new WeakSet();
async function openAttachmentWithApplication(link) {
  const ref = attachmentReference(link);
  if (!ref || attachmentOpenRequests.has(link)) return;
  if (!window.pywebview?.api?.open_attachment) {
    const save = link.cloneNode(true);
    save.setAttribute('data-preview-download', ''); save.removeAttribute('data-preview-attachment');
    save.hidden = true; document.body.append(save); save.click(); save.remove();
    toast(mailaiText('浏览器版将下载附件，请在下载后用本地应用打开'), 'info');
    return;
  }
  attachmentOpenRequests.add(link);
  link.setAttribute('aria-busy', 'true');
  try {
    const result = await window.pywebview.api.open_attachment(ref.id, ref.index, ref.accountId, ref.source);
    if (!result?.ok) throw new Error(result?.message || mailaiText('无法打开附件，请检查是否安装了支持此格式的应用，或下载原文件'));
  } catch (error) {
    toast(mailaiText('附件打开失败：') + mailaiSystemMessage(error.message), 'error');
  } finally {
    attachmentOpenRequests.delete(link); link.removeAttribute('aria-busy');
  }
}

async function downloadAttachmentInDesktop(event) {
  const link = event.target.closest('a[href*="/api/emails/"][href*="/attachments/"], a[href*="/api/mail/sent/"][href*="/attachments/"], a[href*="/api/drafts/"][href*="/attachments/"]');
  if (!link) return;
  const reference = attachmentReference(link);
  if (!reference) return;
  const accountId = reference.accountId;
  link.href = mailboxResourceUrl(link.getAttribute('href'), accountId);
  if (link.hasAttribute('data-preview-attachment') && window.openAttachmentPreview) {
    event.preventDefault();
    event.stopImmediatePropagation();
    window.openAttachmentPreview(link);
    return;
  }
  if (!link.hasAttribute('data-preview-download')) {
    event.preventDefault(); event.stopImmediatePropagation();
    await openAttachmentWithApplication(link);
    return;
  }
  if (!window.pywebview?.api?.download_attachment) return;
  event.preventDefault();
  event.stopPropagation();
  const filename = link.getAttribute('download') || link.querySelector('b')?.textContent || link.textContent.trim() || mailaiText('附件');
  try {
    const result = await window.pywebview.api.download_attachment(reference.id, reference.index, filename, accountId, reference.source);
    if (result?.ok) toast(mailaiTemplate`附件已保存：${result.filename || filename}`, 'success');
    else if (!result?.canceled) throw new Error(result?.message || mailaiText('附件下载失败'));
  } catch (err) {
    toast(mailaiText('附件下载失败：') + (mailaiSystemMessage(err?.message) || err), 'error');
  }
}

document.addEventListener('click', downloadAttachmentInDesktop, true);

let todoRenderLimit = 160;
let todoCenterRows = [];
let todoFollowupRows = [];
window.mailaiFollowupRows = todoFollowupRows;
let todoFollowupShowAll = false;
let todoFollowupTone = 'polite';
let todoCenterAccountId = '';
let todoCenterRevision = 0;
let todoCenterLoading = false;
let todoBatchBusy = false;
let todoReturnFocus;
let todoSourceReturn = null;

window.mailaiRevealSentMessage = async (sentId, targetAccountId = activeMailAccount()?.id) => {
  const id = targetAccountId || activeMailAccount()?.id;
  if (!id) return;
  const item = await api(`/api/mail/sent/${Number(sentId)}`, {accountId: id});
  await openAccountMailbox(id, 'sent');
  return selectSpecialMessage(Number(sentId), item);
};

function followupLocalDatetime(daysOffset = 1, hour = 9) {
  const date = new Date();
  date.setDate(date.getDate() + daysOffset);
  date.setHours(hour, 0, 0, 0);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

function renderTodoFollowups(host) {
  const rows = Array.isArray(window.mailaiFollowupRows) ? window.mailaiFollowupRows : [];
  const openRows = rows.filter(r => r.state === 'scheduled');
  const dueCount = openRows.filter(r => r.due).length;
  const rank = r => r.state === 'scheduled' ? (r.due ? 0 : 1) : r.state === 'replied' ? 2 : 3;
  const visible = rows
    .filter(r => todoFollowupShowAll || r.state === 'scheduled')
    .slice()
    .sort((a, b) => rank(a) - rank(b) || String(a.at || '').localeCompare(String(b.at || '')));
  const barSummary = dueCount
    ? mailaiTemplate`共 ${openRows.length} 封等待回复 · ${dueCount} 封已到期`
    : mailaiTemplate`共 ${openRows.length} 封等待回复`;
  const toolbar = `<div class="todo-followup-toolbar">
    <span class="todo-followup-summary">${esc(barSummary)}</span>
    <div class="todo-followup-controls">
      <label class="todo-followup-tone"><span>${esc(mailaiText('催办语气'))}</span><select data-followup-tone aria-label="催办语气" data-i18n-aria="followup.toneLabel">
        <option value="polite" ${todoFollowupTone === 'polite' ? 'selected' : ''}>${esc(mailaiText('温和礼貌'))}</option>
        <option value="direct" ${todoFollowupTone === 'direct' ? 'selected' : ''}>${esc(mailaiText('简短直接'))}</option>
        <option value="formal" ${todoFollowupTone === 'formal' ? 'selected' : ''}>${esc(mailaiText('正式商务'))}</option>
      </select></label>
      <button type="button" class="todo-followup-filter" data-followup-filter aria-pressed="${todoFollowupShowAll}">${esc(todoFollowupShowAll ? mailaiText('仅看等待中') : mailaiText('显示已结束记录'))}</button>
    </div>
  </div>`;
  const cards = visible.length
    ? visible.map(row => {
      const scheduled = row.state === 'scheduled';
      const statusLabel = scheduled
        ? (row.due ? mailaiText('跟进到期') : mailaiText('等待中'))
        : row.state === 'replied' ? mailaiText('已回信') : mailaiText('已关闭');
      const statusClass = scheduled ? (row.due ? 'is-due' : 'is-waiting') : (row.state === 'replied' ? 'is-replied' : 'is-canceled');
      const ageLabel = Number(row.waiting_days || 0) === 0 ? mailaiText('今天发送') : mailaiTemplate`${Number(row.waiting_days || 0)} 天前发送`;
      const formattedAt = fmtDate(row.at);
      const timeLabel = row.due ? mailaiTemplate`跟进到期 · ${formattedAt}` : mailaiTemplate`计划跟进 · ${formattedAt}`;
      return `<article class="todo-followup-item ${statusClass}" data-followup-sent-id="${row.sent_id}">
        <span class="todo-symbol">${todoIcon(scheduled ? 'sent' : row.state === 'replied' ? 'reply' : 'check')}</span>
        <div class="todo-followup-main">
          <div class="todo-followup-heading"><button type="button" class="todo-followup-subject" data-followup-open="${row.sent_id}" data-user-content>${esc(row.subject || mailaiText('无主题'))}</button><span class="todo-followup-badge ${statusClass}">${esc(statusLabel)}</span></div>
          <div class="todo-time-meta">
            <span class="todo-time-chip">${esc(ageLabel)}</span>
            ${scheduled ? `<span class="todo-time-chip ${row.due ? 'overdue' : ''}">${esc(timeLabel)}</span>` : ''}
            ${row.to_addr ? `<span class="todo-followup-recipient" title="${esc(row.to_addr)}">${esc(mailaiText('发给 ') + row.to_addr)}</span>` : ''}
          </div>
          ${row.snippet ? `<p class="todo-followup-snippet" data-user-content>${esc(row.snippet)}</p>` : ''}
        </div>
        <div class="todo-followup-actions">
          ${scheduled ? `<button type="button" class="todo-followup-ai-btn" data-followup-ai-draft="${row.sent_id}">${todoIcon('draft')}${esc(mailaiText('AI 催办'))}</button>
          <details class="todo-followup-reschedule"><summary>${todoIcon('calendar')}${esc(mailaiText('改期'))}</summary><div>
            <button type="button" data-followup-preset="1d" data-sent-id="${row.sent_id}">${esc(mailaiText('明天 9 点'))}</button>
            <button type="button" data-followup-preset="3d" data-sent-id="${row.sent_id}">${esc(mailaiText('3 天后'))}</button>
            <div class="todo-followup-custom-time"><input type="datetime-local" value="${esc(String(row.at || '').slice(0, 16))}" aria-label="新的跟进时间" data-i18n-aria="ui.6da097eb22f3"><button type="button" data-followup-save-time="${row.sent_id}">${esc(mailaiText('保存'))}</button></div>
          </div></details>
          <button type="button" class="todo-followup-ghost-btn" data-followup-cancel="${row.sent_id}">${esc(mailaiText('不再跟进'))}</button>`
          : row.state === 'replied'
          ? `${row.reply_id ? `<button type="button" class="todo-followup-ai-btn" data-followup-reply="${row.reply_id}">${esc(mailaiText('查看对方回复'))}</button>` : ''}<button type="button" class="todo-followup-ghost-btn" data-followup-open="${row.sent_id}">${esc(mailaiText('查看原信'))}</button>`
          : `<button type="button" class="todo-followup-ai-btn" data-followup-reopen="${row.sent_id}">${esc(mailaiText('重新跟进'))}</button><button type="button" class="todo-followup-ghost-btn" data-followup-open="${row.sent_id}">${esc(mailaiText('查看原信'))}</button>`}
        </div>
      </article>`;
    }).join('')
    : (window.mailaiTodoEmpty?.() || '');
  host.innerHTML = toolbar + cards;
  animateCountText(document.getElementById('todo-count'), openRows.length, n => (mailaiT('todo.openCount') || '{n} 项未完成').replace('{n}', n));
  document.getElementById('todo-group-overview')?.setAttribute('hidden', '');
}
const todoEdits = new Map();
function todoEditKey(id, accountId = todoCenterAccountId) { return accountId + ':' + id; }
function paintTodoSave(article, edit) {
  let state = article.querySelector('.todo-save-state');
  if (!state) { state = document.createElement('div'); state.className = 'todo-save-state'; state.setAttribute('role','status'); article.querySelector('.todo-main').append(state); }
  state.dataset.state = edit.state;
  state.replaceChildren(document.createTextNode(({get dirty() { return mailaiText('未保存'); },get saving() { return mailaiText('保存中…'); },get saved() { return mailaiText('已保存'); },error:mailaiText('未保存：') + (edit.error || mailaiText('请重试'))})[edit.state]));
  if (edit.state === 'error') { const retry = document.createElement('button'); retry.type = 'button'; retry.dataset.todoSaveRetry = ''; mailaiBindUI(retry, "textContent", () => (mailaiText('重试保存'))); state.append(retry); }
}
function captureTodoEdit(article) {
  const key = todoEditKey(article.dataset.todoId);
  const edit = todoEdits.get(key) || {version:0};
  edit.title = article.querySelector('.todo-title-input').value;
  edit.deadline = article.querySelector('input[type="date"]').value;
  edit.version++; edit.state = edit.pending ? 'saving' : 'dirty';
  todoEdits.set(key,edit); paintTodoSave(article,edit); return edit;
}

function renderTodoCenter() {
  if (todoCenterLoading) return;
  const host = document.getElementById('todo-list');
  const activeView = window.mailaiTodoCurrentView?.() || 'all';
  if (activeView === 'reminders') {
    document.getElementById('todo-center-summary').textContent = document.querySelector('#task-notices header small').textContent;
    return;
  }
  const showDone = document.getElementById('todo-show-done').checked;
  const now = localDateKey();
  const allOpen = todoCenterRows.filter(item => item.status !== 'done');
  const overdueCount = allOpen.filter(item => String(item.deadline || '').slice(0,10) && String(item.deadline).slice(0,10) < now).length;
  const todayCount = allOpen.filter(item=>String(item.deadline || '').slice(0,10) === now).length;
  const activeFollowups = (window.mailaiFollowupRows || []).filter(r => r.state === 'scheduled');
  const dueFollowups = activeFollowups.filter(r => r.due).length;
  const baseSummary = overdueCount
    ? mailaiTemplate`${allOpen.length} 项待办 · ${overdueCount} 项已逾期`
    : todayCount ? mailaiTemplate`${allOpen.length} 项待办 · ${todayCount} 项今天截止`
    : allOpen.length ? mailaiTemplate`${allOpen.length} 项待办` : mailaiText('待办已处理完，新的安排从邮件开始。');
  if (!activeFollowups.length) {
    document.getElementById('todo-center-summary').textContent = baseSummary;
  } else if (!allOpen.length) {
    document.getElementById('todo-center-summary').textContent = dueFollowups
      ? mailaiTemplate`${dueFollowups} 封发信待催办`
      : mailaiTemplate`${activeFollowups.length} 封发信等待回复`;
  } else {
    const fSuffix = dueFollowups
      ? mailaiTemplate`${dueFollowups} 封待催办`
      : mailaiTemplate`${activeFollowups.length} 封跟进中`;
    document.getElementById('todo-center-summary').textContent = mailaiTemplate`${baseSummary} · ${fSuffix}`;
  }
  if (activeView === 'insights' || activeView === 'followups') {
    if (activeView === 'insights') globalThis.todoInsights?.render(host);
    else renderTodoFollowups(host);
    updateTodoBatchToolbar([]);
    window.mailaiTodoCounts?.();
    return;
  }
  const rows = todoCenterRows.filter(item => (showDone || item.status !== 'done') && (!window.mailaiTodoMatches || window.mailaiTodoMatches(item)));
  const visibleIds = new Set(rows.map(item => item.id));
  selectedTodoIds = new Set([...selectedTodoIds].filter(id => visibleIds.has(id)));
  const openCount = rows.filter(item => item.status !== 'done').length;
  animateCountText(document.getElementById('todo-count'), openCount, n => (mailaiT('todo.openCount') || '{n} 项未完成').replace('{n}', n));
  const groups = window.mailaiTodoGroups ? window.mailaiTodoGroups(rows) : rows.map(item=>({key:String(item.id),rows:[item]}));
  const visibleRows = rows.slice(0, todoRenderLimit);
  const renderedIds = new Set(visibleRows.map(item=>item.id));
  const visibleGroups = groups.filter(group=>group.rows.some(item=>renderedIds.has(item.id)))
    .map(group=>({...group,visibleRows:group.rows.filter(item=>renderedIds.has(item.id))}));
  const renderRow = (item, context = {}) => {
    const date = String(item.deadline || '').slice(0, 10);
    const sourceDate = item.email_date || item.email_indexed_at || item.created_at || '';
    const overdue = item.status !== 'done' && date && date < now;
    const dateLabel = date === now ? mailaiText('今天') : date.startsWith(now.slice(0,4)) ? mailaiTemplate`${Number(date.slice(5,7))}月${Number(date.slice(8,10))}日` : date;
    const reminder = (!context.sharedReminder || item.remind_at !== context.sharedReminder) && item.remind_at && item.status !== 'done' ? (new Date(item.remind_at).getTime() <= Date.now() ? mailaiText('提醒已到期') : mailaiText('提醒 ') + fmtDate(item.remind_at)) : '';
    const recurrenceLabel = item.recurrence === 'weekly' ? mailaiText('每周重复') : item.recurrence === 'monthly' ? mailaiText('每月重复') : '';
    const recurrenceChip = recurrenceLabel ? `<button type="button" class="todo-recurrence-chip" data-todo-plan="${item.id}" title="${esc(mailaiText('点击修改重复周期'))}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10a6 6 0 0 1 10.3-4.2L16 7.5M16 4v3.5h-3.5M16 10a6 6 0 0 1-10.3 4.2L4 12.5M4 16v-3.5h3.5"/></svg>${esc(recurrenceLabel)}</button>` : '';
    const sourceHTML = item.email_id
      ? `<div class="todo-source-meta"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="4" width="14" height="12" rx="2"/><path d="m3 5 7 6 7-6"/></svg><button type="button" class="todo-source" data-todo-email="${item.email_id}" title="${esc(item.email_subject || '')}">${esc(context.grouped ? (item.email_id === context.latestEmailId ? mailaiText('最新邮件') : mailaiText('较早邮件')) : item.email_subject || mailaiText('查看来源邮件'))}</button>${context.grouped ? '' : `<time datetime="${esc(sourceDate)}">${esc(fmtDate(sourceDate))}</time>`}</div>`
      : `<div class="todo-source-meta"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 5.5h12M4 10h12M4 14.5h7"/></svg><span class="todo-source todo-source-manual">${esc(mailaiText('手动创建'))}</span><time datetime="${esc(sourceDate)}">${esc(fmtDate(sourceDate))}</time></div>`;
    const snoozeHTML = item.status === 'done' ? '' : `<details class="todo-snooze-menu" data-todo-snooze-menu="${item.id}"><summary title="${esc(mailaiText('快速推迟截止时间与提醒'))}"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M10 6.5v3.8l2.6 1.5"/></svg><span>${esc(mailaiText('推迟'))}</span></summary><div class="todo-snooze-popover" role="menu"><button type="button" data-todo-snooze="${item.id}" data-snooze-preset="tomorrow">${esc(mailaiText('明天'))}</button><button type="button" data-todo-snooze="${item.id}" data-snooze-preset="next_monday">${esc(mailaiText('下周一'))}</button><button type="button" data-todo-snooze="${item.id}" data-snooze-preset="plus_3d">${esc(mailaiText('+3 天'))}</button></div></details>`;
    return `<article class="todo-center-item ${item.status === 'done' ? 'done' : ''} ${overdue ? 'overdue' : ''}" data-todo-id="${item.id}">
      <label class="todo-select" title="选择此待办" data-i18n-title="ui.3e92834e2cf6"><input type="checkbox" aria-label="选择待办：${esc(item.title)}" data-todo-select="${item.id}" ${selectedTodoIds.has(item.id) ? 'checked' : ''} ${item.status === 'done' ? 'disabled' : ''} data-i18n-aria="ui.76e5f02ab646"><span></span></label>
      <button type="button" class="todo-status-action todo-complete-action" data-todo-toggle="${item.id}" title="${esc(item.status === 'done' ? mailaiText('恢复待办') : mailaiText('完成待办'))}" aria-label="${esc(item.status === 'done' ? mailaiText('恢复待办') : mailaiText('完成待办'))} · ${esc(item.title)}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 10 3.5 3.5L15 7"/></svg><span class="todo-action-label">${item.status === 'done' ? mailaiText('恢复待办') : mailaiText('完成')}</span></button>
      <div class="todo-main"><textarea rows="1" class="todo-title-input" aria-label="待办标题" title="点击修改任务标题" data-i18n-title="ui.4a3dd238b908" data-i18n-aria="ui.d1f7f1e2d4a6">${esc(item.title)}</textarea><input type="date" hidden value="${esc(date)}" aria-label="截止日期" data-i18n-aria="ui.31802424217f">
        <div class="todo-time-meta">${context.grouped ? '' : `<button type="button" data-todo-plan="${item.id}" title="${date ? mailaiText('调整截止时间：') + esc(date) : mailaiText('设置截止时间与提醒')}" class="todo-time-chip ${overdue ? 'overdue' : ''}">${date ? (overdue ? mailaiText('逾期 · ') : item.stage === 'waiting' ? mailaiText('跟进 · ') : mailaiText('截止 · ')) + esc(dateLabel) : mailaiText('设置截止时间')}</button>`}${reminder ? `<button type="button" class="todo-reminder-chip" data-todo-plan="${item.id}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 8a5 5 0 0 1 10 0v4l2 2H3l2-2ZM8 17h4"/></svg>${esc(reminder)}</button>` : ''}${recurrenceChip}${item.status === 'done' ? "<span class=\"todo-done-label\"><span data-i18n=\"ui.f28461bb49c8\">已完成</span></span>" : ''}</div>
        ${sourceHTML}
      </div>
      <div class="todo-plan-actions">${snoozeHTML}<button type="button" class="todo-status-action todo-arrange-action" data-todo-plan="${item.id}" title="${esc(mailaiText('设置截止时间与提醒'))}"><span data-i18n="ui.49a49a3748ec">安排提醒</span><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="5" width="14" height="12" rx="2"/><path d="M6 3v4m8-4v4M3 9h14m-9 3h.01M12 12h.01"/></svg></button></div>
    </article>`;
  };
  const html = rows.length ? (window.mailaiTodoGroupHTML ? window.mailaiTodoGroupHTML(visibleGroups,renderRow) : visibleRows.map(renderRow).join('')) + (rows.length > visibleRows.length ? `
    <button type="button" class="todo-render-more" data-todo-render-more data-patch-action="todo-more">
      ${mailaiT('todo.showMore') || '显示更多待办'} <small>${(mailaiT('todo.showMoreCount') || '还有 {n} 项').replace('{n}', rows.length - visibleRows.length)}</small>
    </button>` : '') : (window.mailaiTodoEmpty?.() || `<div class="attachment-empty">${mailaiT('todo.empty') || '暂无待办事项'}</div>`);
  mailaiPatchRows(host, html, window.mailaiTodoGroupHTML ? 'data-todo-group-key' : 'data-todo-id', group => {
    const articles = group.matches('[data-todo-id]') ? [group] : [...group.querySelectorAll('[data-todo-id]')];
    return articles.some(article => { const edit = todoEdits.get(todoEditKey(article.dataset.todoId)); return edit && edit.state !== 'saved'; });
  });
  host.querySelectorAll('[data-todo-id]').forEach(article => {
    const edit = todoEdits.get(todoEditKey(article.dataset.todoId));
    if (edit) {
      if (edit.state !== 'saved') {
        article.querySelector('.todo-title-input').value = edit.title;
        article.querySelector('input[type="date"]').value = edit.deadline;
      }
      paintTodoSave(article,edit);
    }
  });
  updateTodoBatchToolbar(rows);
  window.mailaiTodoCounts?.();
  window.mailaiTodoGroupOverview?.(groups,rows);
  window.mailaiSizeTodoTitles?.();
}

let selectedTodoIds = new Set();

function updateTodoBatchToolbar(rows = todoCenterRows.filter(item => (document.getElementById('todo-show-done').checked || item.status !== 'done') && (!window.mailaiTodoMatches || window.mailaiTodoMatches(item)))) {
  const selectable = rows.filter(item => item.status !== 'done');
  const selectedOpen = selectable.filter(item => selectedTodoIds.has(item.id));
  const selectAll = document.getElementById('todo-select-all');
  selectAll.checked = selectable.length > 0 && selectedOpen.length === selectable.length;
  selectAll.indeterminate = selectedOpen.length > 0 && selectedOpen.length < selectable.length;
  selectAll.disabled = todoCenterLoading || todoBatchBusy || selectable.length === 0;
  const selectedButton = document.getElementById('todo-complete-selected');
  selectedButton.disabled = todoCenterLoading || todoBatchBusy || selectedOpen.length === 0;
  mailaiBindUI(selectedButton, "textContent", () => (selectedOpen.length ? (mailaiT('todo.completeSelectedN') || '完成所选 {n}').replace('{n}', selectedOpen.length) : (mailaiT('todo.completeSelected') || '完成所选')));
  document.getElementById('todo-complete-all').disabled = todoCenterLoading || todoBatchBusy || selectable.length === 0;
}

async function setTodoBatchStatus(ids, status = 'done') {
  if (!ids.length || todoCenterLoading || todoBatchBusy) return;
  const accountId = todoCenterAccountId;
  if (!(await flushTodoEdits(ids)) || accountId !== todoCenterAccountId || todoBatchBusy) return;
  todoBatchBusy = true; updateTodoBatchToolbar();
  const revision = todoCenterRevision;
  const rows = todoCenterRows;
  let updated = 0;
  const changed = new Set();
  try {
    for (let start = 0; start < ids.length; start += 200) {
      const batch = ids.slice(start, start + 200);
      const result = await api('/api/todos/bulk/status', {
        accountId, method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({ids:batch, status}),
      });
      updated += Number(result.updated || 0);
      batch.forEach(id => changed.add(Number(id)));
      rows.forEach(item => { if (changed.has(Number(item.id))) item.status = status; });
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  } finally {
    todoBatchBusy = false; updateTodoBatchToolbar();
    if (changed.size) window.mailaiTasksChanged?.(accountId);
    if (revision === todoCenterRevision) { changed.forEach(id => selectedTodoIds.delete(id)); renderTodoCenter(); }
    updateSidebar();
  }
  toast(mailaiTemplate`已更新 ${updated} 项待办`, 'success');
}

async function openTodoCenter(options = {}) {
  const opts = options && typeof options === 'object' && !(options instanceof Event) ? options : {};
  const resume = opts.resume && todoSourceReturn?.accountId === activeMailAccount()?.id ? todoSourceReturn : null;
  todoSourceReturn = null;
  document.getElementById('todo-source-return').classList.add('hidden');
  todoReturnFocus = resume ? document.getElementById('btn-todos') : document.activeElement;
  window.mailaiTodoTab?.(resume?.view || (typeof opts.view === 'string' ? opts.view : '') || 'all');
  closeAssistant();
  document.getElementById('todo-center').classList.remove('hidden');
  document.body.classList.add('modal-open');
  todoCenterAccountId = activeMailAccount()?.id;
  globalThis.MailAIState?.set('todos', {open:true, accountId:todoCenterAccountId || '', loading:false});
  document.getElementById('todo-account-label').textContent = activeMailAccount()?.user || '';
  todoCenterLoading = false;
  selectedTodoIds.clear(); todoRenderLimit = resume?.limit || 160; todoCenterRows = []; todoFollowupRows = []; window.mailaiFollowupRows = todoFollowupRows; renderTodoCenter();
  await loadTodoCenter();
  if(resume && todoCenterAccountId === resume.accountId && !document.getElementById('todo-center').classList.contains('hidden')) {
    const list=document.getElementById('todo-list');list.scrollTop=resume.scroll;
    const row=[...list.querySelectorAll('[data-todo-id]')].find(node=>Number(node.dataset.todoId)===resume.taskId);
    const group=[...list.querySelectorAll('[data-todo-group-key]')].find(node=>node.dataset.todoGroupKey===resume.groupKey);
    (row?.querySelector('[data-todo-email]') || group?.querySelector('.todo-group-details>summary') || document.querySelector('#todo-center [data-todo-view][aria-pressed=true]'))?.focus({preventScroll:true});
  }
}
async function loadTodoCenter() {
  const accountId = todoCenterAccountId, revision = ++todoCenterRevision;
  todoCenterLoading = true; updateTodoBatchToolbar([]);
  if (!todoCenterRows.length && !document.querySelector('#todo-list [data-todo-id], #todo-list [data-followup-sent-id]')) document.getElementById('todo-list').innerHTML = "<div class=\"attachment-empty\"><span data-i18n=\"ui.04b1aaa8c80d\">正在读取待办…</span></div>";
  try {
    const [rows, followups] = await Promise.all([
      api('/api/todos?include_done=true', {accountId}),
      api('/api/productivity/followups/list', {accountId}).catch(() => []),
    ]);
    if (revision !== todoCenterRevision) return;
    todoCenterLoading = false;
    todoCenterRows = rows;
    globalThis.todoInsights?.load(accountId);
    todoFollowupRows = Array.isArray(followups) ? followups : [];
    window.mailaiFollowupRows = todoFollowupRows;
    globalThis.MailAIState?.set('todos', {count:rows.length, loading:false, accountId:accountId || ''});
    renderTodoCenter();
  } catch (error) { if (revision === todoCenterRevision) { todoCenterLoading = false; updateTodoBatchToolbar(); const host = document.getElementById('todo-list'); host.querySelector('.todo-refresh-error')?.remove(); if (!todoCenterRows.length) host.replaceChildren(); host.insertAdjacentHTML('afterbegin', `<div class="todo-refresh-error" role="status"><span data-i18n="ui.c89e2064daba">暂时无法更新，已保留当前内容。${esc(mailaiSystemMessage(error.message))}</span> <button data-todo-retry><span data-i18n="ui.b8784c8dd563">重试</span></button></div>`); } }
}
function closeTodoCenter() {
  document.getElementById('task-notices')?.close();++todoCenterRevision;todoCenterLoading=false;
  globalThis.MailAIState?.set('todos', {open:false, loading:false});
  document.getElementById('todo-center').classList.add('hidden');document.body.classList.remove('modal-open');
  const target=todoReturnFocus?.isConnected&&todoReturnFocus!==document.body&&todoReturnFocus.getClientRects().length ? todoReturnFocus : document.getElementById('btn-todos');
  target?.focus({preventScroll:true});
}
async function flushTodoEdits(ids) {
  const accountId = todoCenterAccountId;
  for (const id of ids) {
    const edit = todoEdits.get(todoEditKey(id,accountId));
    if (!edit || edit.state === 'saved') continue;
    const article = [...document.querySelectorAll('#todo-list [data-todo-id]')].find(n => Number(n.dataset.todoId) === Number(id));
    if (!article) return false;
    await saveTodoItem(article);
    if (edit.state !== 'saved' || accountId !== todoCenterAccountId) { article.querySelector('.todo-title-input')?.focus(); return false; }
  }
  return true;
}
async function saveTodoItem(article) {
  const accountId = todoCenterAccountId, id = Number(article.dataset.todoId);
  const key = todoEditKey(id,accountId), edit = todoEdits.get(key) || captureTodoEdit(article);
  if (edit.pending) return edit.pending;
  edit.pending = (async () => {
    // Serialize changes per task: a slow older response must not overwrite a newer edit.
    while (true) {
      const version = edit.version, title = edit.title.trim(), deadline = edit.deadline;
      edit.state = 'saving'; paintTodoSave(article,edit);
      try {
        if (!title) throw new Error(mailaiText('请填写待办标题'));
        await api(`/api/todos/${id}`, {accountId,method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({title,deadline})});
        if (version !== edit.version) continue;
        edit.state = 'saved'; edit.error = '';
        if (accountId === todoCenterAccountId) {
          const row = todoCenterRows.find(r => r.id === id); if (row) Object.assign(row,{title,deadline});
        }
        paintTodoSave(article,edit); window.mailaiTasksChanged?.(accountId); break;
      } catch (err) {
        edit.state = 'error'; edit.error = err.message; paintTodoSave(article,edit); break;
      }
    }
  })();
  try { await edit.pending; } finally { edit.pending = null; }
}
window.addEventListener('beforeunload', event => {
  if ([...todoEdits.values()].some(e => e.state !== 'saved')) { event.preventDefault(); event.returnValue = ''; }
});
document.getElementById('todo-list').addEventListener('input', event => {
  if (event.target.matches('.todo-title-input, input[type="date"]')) captureTodoEdit(event.target.closest('[data-todo-id]'));
});

document.getElementById('btn-attachments').addEventListener('click', openAttachmentCenter);
document.getElementById('btn-close-attachments').addEventListener('click', closeAttachmentCenter);
document.querySelector('#attachment-center .attachment-center-backdrop').addEventListener('click', closeAttachmentCenter);
document.getElementById('attachment-search').addEventListener('input', () => {
  clearTimeout(attachmentSearchTimer);
  attachmentSearchTimer = setTimeout(() => loadAttachmentCenter(), 250);
});
document.getElementById('attachment-grid').addEventListener('click', event => {
  if (event.target.closest('[data-attachment-more]')) loadAttachmentCenter(true);
});
document.getElementById('attachment-grid').addEventListener('click', event => {
  if (event.target.closest('[data-attachment-retry]') && attachmentCenterState === 'error') loadAttachmentCenter();
});
document.getElementById('attachment-type-filters').addEventListener('click', event => {
  const button = event.target.closest('[data-attachment-type]');
  if (!button) return;
  attachmentTypeFilter = button.dataset.attachmentType;
  updateAttachmentTypeFilters();
  loadAttachmentCenter();
});
document.getElementById('btn-todos').addEventListener('click', () => openTodoCenter());
document.getElementById('btn-contacts').addEventListener('click', () => openContactCenter());
document.getElementById('btn-close-contacts').addEventListener('click', closeContactCenter);
document.querySelector('#contact-center > .attachment-center-backdrop').addEventListener('click', closeContactCenter);
document.getElementById('btn-new-contact').addEventListener('click', () => openContactEditor());
document.querySelectorAll('[data-close-contact-editor]').forEach(button => button.addEventListener('click', closeContactEditor));
let contactSearchTimer = null;
document.getElementById('contact-center-search').addEventListener('input', () => {
  clearTimeout(contactSearchTimer); contactSearchTimer = setTimeout(loadContactCenter, 150);
});
document.getElementById('contact-center-filters').addEventListener('click', event => {
  const button = event.target.closest('[data-contact-filter]');
  selectContactCenterFilter(button);
});
document.getElementById('contact-center-filters').addEventListener('keydown', event => {
  const buttons = [...event.currentTarget.querySelectorAll('[data-contact-filter]')];
  const index = buttons.indexOf(event.target.closest('[data-contact-filter]'));
  if (index < 0 || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
  event.preventDefault();
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
  buttons[next].focus({preventScroll:true});
  selectContactCenterFilter(buttons[next]);
});
document.getElementById('contact-center-list').addEventListener('click', async event => {
  const session = contactCenterSession;
  if (!session) return;
  const accountId = session.accountId;
  const pick = event.target.closest('[data-contact-pick]');
  if (pick) {
    const email = pick.dataset.contactPick;
    if (selectedContactEmails.has(email)) selectedContactEmails.delete(email); else selectedContactEmails.add(email);
    renderContactCenter(); return;
  }
  const favorite = event.target.closest('[data-contact-favorite]');
  if (favorite) {
    try {
      await api('/api/mail/contacts/favorite', {accountId, method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({email:favorite.dataset.contactFavorite, favorite:favorite.dataset.favorite !== '1'})});
      if (session === contactCenterSession) await loadContactCenter();
    } catch (error) { toast(mailaiText('更新常用联系人失败：') + mailaiSystemMessage(error.message), 'error'); }
    return;
  }
  const correspondence = event.target.closest('[data-contact-correspondence]');
  if (correspondence) {
    const email = correspondence.dataset.contactCorrespondence;
    const contact = contactCenterItems.find(item => item.email === email) || contactPickerContacts.get(email);
    await openContactCorrespondence(contact || {email}, accountId);
    return;
  }
  const compose = event.target.closest('[data-contact-compose]');
  if (compose) { const email = compose.dataset.contactCompose; const contact = contactPickerContacts.get(email); closeContactCenter(); openCompose({account_id:accountId, to_addr:contactRecipientValue(contact || email)}); return; }
  const edit = event.target.closest('[data-contact-edit]');
  if (edit) { openContactEditor(contactCenterItems.find(item => item.email === edit.dataset.contactEdit)); return; }
  const remove = event.target.closest('[data-contact-delete]');
  if (remove && (await mailaiAsk({get title() { return mailaiText('移除联系人'); }, message:remove.dataset.contactDelete + mailaiText('\n邮件往来记录会保留。'), get confirmText() { return mailaiText('移除联系人'); }, danger:true}))) {
    try { await api(`/api/mail/contacts?email=${encodeURIComponent(remove.dataset.contactDelete)}`, {accountId, method:'DELETE'}); if (session !== contactCenterSession) return; await loadContactCenter(); await loadData({silent:true}); toast(mailaiText('已从通讯录移除'), 'success'); }
    catch (error) { toast(mailaiText('移除失败：') + mailaiSystemMessage(error.message), 'error'); }
  }
});
document.getElementById('contact-form').addEventListener('submit', async event => {
  event.preventDefault();
  const session = contactEditorSession;
  if (!session || session !== contactCenterSession) return;
  const accountId = session.accountId;
  const button = event.currentTarget.querySelector('[type="submit"]');
  setLoading(button, true, mailaiText('保存中…'));
  try {
    await api('/api/mail/contacts', {accountId, method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({
      email:document.getElementById('contact-email').value.trim(), name:document.getElementById('contact-name').value.trim(),
      company:document.getElementById('contact-company').value.trim(), note:document.getElementById('contact-note').value.trim(),
      group_name:document.getElementById('contact-group-name')?.value || '',
      favorite:document.getElementById('contact-favorite').checked,
      ...(window.mailaiDirectoryFields ? {profile:window.mailaiDirectoryFields(),directory_revision:window.mailaiDirectoryEditRevision?.()} : {}),
      ...(window.mailaiContactPersonaFields ? {comm_profile:window.mailaiContactPersonaFields()} : {}),
    })});
    if (session !== contactCenterSession) return;
    closeContactEditor(); await loadContactCenter(); await loadData({silent:true}); toast(mailaiText('联系人已保存，邮件列表姓名已更新'), 'success');
  } catch (error) { toast(mailaiText('保存失败：') + mailaiSystemMessage(error.message), 'error'); }
  finally { setLoading(button, false); }
});
document.getElementById('btn-cancel-contact-picker').addEventListener('click', closeContactCenter);
document.getElementById('btn-apply-contacts').addEventListener('click', () => {
  const target = document.getElementById(contactPickerTarget);
  if (!target) return;
  if (contactCenterSession?.draft !== draftSession || contactAccountId() !== composeAccountId || !document.body.classList.contains('compose-open')) {
    closeContactCenter(); return toast(mailaiText('写信窗口或发件账号已变化，请重新选择收件人'), 'warn');
  }
  applyContactSelection(target, selectedContactEmails, contactPickerContacts);
  const count = selectedContactEmails.size;
  closeContactCenter(); target.focus(); contactInput = null; hideContactSuggestions(); window.mailaiScheduleComposePersona?.(40); toast(mailaiTemplate`收件人已更新，已选择 ${count} 位`, 'success');
});
document.getElementById('btn-close-todos').addEventListener('click', closeTodoCenter);
document.querySelector('#todo-center .attachment-center-backdrop').addEventListener('click', closeTodoCenter);
document.getElementById('todo-show-done').addEventListener('change', () => {
  todoRenderLimit = 160;
  renderTodoCenter();
});
document.getElementById('todo-select-all').addEventListener('change', event => {
  const selectable = todoCenterRows.filter(item => item.status !== 'done' && (!window.mailaiTodoMatches || window.mailaiTodoMatches(item)));
  if (event.target.checked) selectable.forEach(item => selectedTodoIds.add(item.id));
  else selectable.forEach(item => selectedTodoIds.delete(item.id));
  document.querySelectorAll('#todo-list [data-todo-select]').forEach(input => {
    input.checked = !input.disabled && event.target.checked;
  });
  updateTodoBatchToolbar();
});
document.getElementById('todo-complete-selected').addEventListener('click', async () => {
  const ids = todoCenterRows.filter(item => item.status !== 'done' && selectedTodoIds.has(item.id)).map(item => item.id);
  try { await setTodoBatchStatus(ids); }
  catch (err) { toast(mailaiText('批量完成失败：') + mailaiSystemMessage(err.message), 'error'); }
});
document.getElementById('todo-complete-all').addEventListener('click', async () => {
  const accountId = todoCenterAccountId;
  const ids = todoCenterRows.filter(item => item.status !== 'done' && (!window.mailaiTodoMatches || window.mailaiTodoMatches(item))).map(item => item.id);
  if (!ids.length || !(await mailaiAsk({get title() { return mailaiText('完成当前视图的待办'); }, message:mailaiTemplate`将当前视图的 ${ids.length} 项未完成待办标记为完成，并取消它们的提醒。`, get confirmText() { return mailaiText('全部完成'); }}))) return;
  if (accountId !== todoCenterAccountId) return;
  try { await setTodoBatchStatus(ids); }
  catch (err) { toast(mailaiText('全部完成失败：') + mailaiSystemMessage(err.message), 'error'); }
});
document.getElementById('todo-list').addEventListener('change', event => {
  const toneSelect = event.target.closest('[data-followup-tone]');
  if (toneSelect) {
    todoFollowupTone = toneSelect.value || 'polite';
    return;
  }
  const selector = event.target.closest('[data-todo-select]');
  if (selector) {
    const id = Number(selector.dataset.todoSelect);
    if (selector.checked) selectedTodoIds.add(id); else selectedTodoIds.delete(id);
    updateTodoBatchToolbar();
    return;
  }
  const article = event.target.closest('[data-todo-id]'); if (article) { captureTodoEdit(article); saveTodoItem(article); }
});
document.getElementById('todo-list').addEventListener('click', async event => {
  if (event.target.closest('[data-todo-retry]')) return loadTodoCenter();
  if (event.target.closest('[data-todo-save-retry]')) return saveTodoItem(event.target.closest('[data-todo-id]'));
  const accountId = todoCenterAccountId, revision = todoCenterRevision;
  if (event.target.closest('[data-followup-filter]')) {
    todoFollowupShowAll = !todoFollowupShowAll;
    renderTodoCenter();
    return;
  }
  const aiFollowup = event.target.closest('[data-followup-ai-draft]');
  if (aiFollowup) {
    if (aiFollowup.disabled) return;
    aiFollowup.disabled = true;
    const prev = aiFollowup.textContent;
    aiFollowup.textContent = mailaiText('生成中…');
    try {
      await window.mailaiDraftFollowup?.(Number(aiFollowup.dataset.followupAiDraft), accountId, {tone: todoFollowupTone});
    } catch (err) {
      toast(mailaiSystemMessage(err.message), 'error');
    } finally {
      aiFollowup.disabled = false;
      aiFollowup.textContent = prev;
    }
    return;
  }
  const presetBtn = event.target.closest('[data-followup-preset]');
  if (presetBtn) {
    if (presetBtn.disabled) return;
    presetBtn.disabled = true;
    const sentId = Number(presetBtn.dataset.sentId);
    const when = followupLocalDatetime(presetBtn.dataset.followupPreset === '3d' ? 3 : 1, 9);
    try {
      await api(`/api/productivity/followups/${sentId}`, {accountId, method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({at:when, cancel:false})});
      toast(mailaiText('已调整跟进时间'), 'success');
      if (revision === todoCenterRevision) await loadTodoCenter();
    } catch (err) { toast(mailaiSystemMessage(err.message), 'error'); }
    finally { presetBtn.disabled = false; }
    return;
  }
  const saveTimeBtn = event.target.closest('[data-followup-save-time]');
  if (saveTimeBtn) {
    if (saveTimeBtn.disabled) return;
    const sentId = Number(saveTimeBtn.dataset.followupSaveTime);
    const input = saveTimeBtn.closest('.todo-followup-reschedule')?.querySelector('input[type="datetime-local"]');
    const at = input?.value || '';
    if (!at) { toast(mailaiText('暂未选择具体时间'), 'warn'); return; }
    saveTimeBtn.disabled = true;
    try {
      await api(`/api/productivity/followups/${sentId}`, {accountId, method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({at, cancel:false})});
      toast(mailaiText('已调整跟进时间'), 'success');
      if (revision === todoCenterRevision) await loadTodoCenter();
    } catch (err) { toast(mailaiSystemMessage(err.message), 'error'); }
    finally { saveTimeBtn.disabled = false; }
    return;
  }
  const cancelFollowup = event.target.closest('[data-followup-cancel]');
  if (cancelFollowup) {
    if (cancelFollowup.disabled) return;
    cancelFollowup.disabled = true;
    try {
      await api(`/api/productivity/followups/${Number(cancelFollowup.dataset.followupCancel)}`, {accountId, method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({at:'', cancel:true})});
      toast(mailaiText('已关闭该跟进提醒'), 'success');
      if (revision === todoCenterRevision) await loadTodoCenter();
    } catch (err) { toast(mailaiSystemMessage(err.message), 'error'); }
    finally { cancelFollowup.disabled = false; }
    return;
  }
  const reopenFollowup = event.target.closest('[data-followup-reopen]');
  if (reopenFollowup) {
    if (reopenFollowup.disabled) return;
    reopenFollowup.disabled = true;
    try {
      await api(`/api/productivity/followups/${Number(reopenFollowup.dataset.followupReopen)}`, {accountId, method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({days:1})});
      toast(mailaiText('已重新安排明天跟进'), 'success');
      if (revision === todoCenterRevision) await loadTodoCenter();
    } catch (err) { toast(mailaiSystemMessage(err.message), 'error'); }
    finally { reopenFollowup.disabled = false; }
    return;
  }
  const openSent = event.target.closest('[data-followup-open]');
  if (openSent) {
    const sentId = Number(openSent.dataset.followupOpen);
    closeTodoCenter();
    try { await window.mailaiRevealSentMessage?.(sentId, accountId); }
    catch (err) { toast(mailaiSystemMessage(err.message), 'error'); }
    return;
  }
  const openReply = event.target.closest('[data-followup-reply]');
  if (openReply) {
    const emailId = Number(openReply.dataset.followupReply);
    closeTodoCenter();
    if (accountId !== activeMailAccount()?.id) await openAccountMailbox(accountId, 'inbox');
    await revealEmailFromSource(emailId);
    return;
  }
  const plan = event.target.closest('[data-todo-plan]');
  if (plan) { if (!(await flushTodoEdits([Number(plan.dataset.todoPlan)]))) return; await window.openTaskPlanner({todoId:Number(plan.dataset.todoPlan),accountId}); return; }
  const toggle = event.target.closest('[data-todo-toggle]');
  if (toggle) {
    const item = todoCenterRows.find(row => row.id === Number(toggle.dataset.todoToggle));
    if (item && !toggle.disabled) {
      if (!(await flushTodoEdits([item.id]))) return;
      toggle.disabled = true; toggle.setAttribute('aria-busy','true');
      const actions = [...document.querySelectorAll('#todo-list .todo-complete-action')].filter(node => node.getClientRects().length);
      const actionIndex = actions.indexOf(toggle), wasDone = item.status === 'done', rowNode = toggle.closest('[data-todo-id]');
      const shouldLeave = !wasDone && !document.getElementById('todo-show-done').checked && revision === todoCenterRevision;
      rowNode?.classList.toggle('done', !wasDone); toggle.setAttribute('aria-pressed', String(!wasDone));
      try {
        const [res] = await Promise.all([
          api(`/api/todos/${item.id}/${wasDone ? 'reopen' : 'done'}`, {accountId,method:'POST'}),
          !wasDone
            ? (window.mailaiMotion?.completeTodo ? window.mailaiMotion.completeTodo(rowNode, shouldLeave) : (shouldLeave ? window.mailaiMotion?.leave(rowNode) : Promise.resolve()))
            : Promise.resolve(),
        ]);
        item.status = wasDone ? 'open' : 'done';
        if (Array.isArray(res?.spawned) && res.spawned.length) {
          for (const nextTask of res.spawned) { if (!todoCenterRows.some(row => row.id === nextTask.id)) todoCenterRows.unshift(nextTask); }
          const nextDate = String(res.spawned[0].deadline || '').slice(0, 10);
          toast(nextDate ? mailaiTemplate`已完成，已生成下期待办（${nextDate}）` : mailaiText('已完成，已生成下一周期的新待办'), 'success');
        }
        if (revision === todoCenterRevision) {
          renderTodoCenter();
          const remaining = [...document.querySelectorAll('#todo-list .todo-complete-action')].filter(node => node.getClientRects().length);
          (remaining.find(node => Number(node.dataset.todoToggle) === item.id) || remaining[Math.min(Math.max(0,actionIndex),remaining.length-1)] || document.querySelector('#todo-center [data-todo-view][aria-pressed=true]'))?.focus({preventScroll:true});
        }
        window.mailaiTasksChanged?.(accountId);
      } catch (error) {
        rowNode?.classList.toggle('done', wasDone); toggle.setAttribute('aria-pressed', String(wasDone));
        if (revision === todoCenterRevision && shouldLeave) renderTodoCenter();
        toast(mailaiText('更新失败：') + mailaiSystemMessage(error.message), 'error');
      } finally { toggle.disabled = false; toggle.removeAttribute('aria-busy'); }
    }
    return;
  }
  if (event.target.closest('[data-todo-render-more]')) {
    todoRenderLimit += 160;
    // Finish pointer activation before replacing a large group and restoring
    // its scroll position. Linux WebKit can otherwise stall dispatching click.
    setTimeout(renderTodoCenter, 0);
    return;
  }
  const source = event.target.closest('[data-todo-email]');
  if (source) {
    const list=document.getElementById('todo-list');
    if(!(await flushTodoEdits([...list.querySelectorAll('[data-todo-id]')].map(node=>Number(node.dataset.todoId)))) || accountId !== todoCenterAccountId)return;
    const context={accountId,emailId:Number(source.dataset.todoEmail),view:document.getElementById('todo-center').dataset.todoView || 'all',scroll:list.scrollTop,limit:todoRenderLimit,taskId:Number(source.closest('[data-todo-id]')?.dataset.todoId),groupKey:source.closest('[data-todo-group-key]')?.dataset.todoGroupKey};
    closeTodoCenter();
    if (accountId !== activeMailAccount()?.id) await openAccountMailbox(accountId, 'inbox');
    await revealEmailFromSource(context.emailId);
    if (accountId === activeMailAccount()?.id && selectedEmailId === context.emailId) {
      todoSourceReturn = context;
      document.getElementById('todo-source-return').classList.remove('hidden');
      document.getElementById('todo-source-back').focus({preventScroll:true});
    }
  }
});
document.getElementById('todo-source-back').addEventListener('click',()=>{
  if(todoSourceReturn?.accountId!==activeMailAccount()?.id)return;
  openTodoCenter({resume:true});
});
new MutationObserver(()=>{
  const valid=todoSourceReturn && todoSourceReturn.accountId===activeMailAccount()?.id && todoSourceReturn.emailId===selectedEmailId;
  document.getElementById('todo-source-return').classList.toggle('hidden',!valid);
  if(!valid)todoSourceReturn=null;
}).observe(document.getElementById('reading-content'),{childList:true});
document.getElementById('btn-preferences').addEventListener('click', () => showSystemView('preferences'));
document.getElementById('btn-close-system').addEventListener('click', () => hideSystemView());
document.getElementById('system-tabs').addEventListener('click', e => {
  const button = e.target.closest('[data-system-tab]');
  if (button) { selectSystemTab(button.dataset.systemTab); if (button.dataset.systemTab === 'maintenance') loadBackups(); }
});
// Arrow navigation works for both the sidebar and the narrow horizontal strip.
document.getElementById('system-tabs').addEventListener('keydown', event => {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const current = event.target.closest('[data-system-tab]');
  if (!current) return;
  const buttons = [...document.querySelectorAll('#system-tabs [data-system-tab]')];
  const index = buttons.indexOf(current);
  let next;
  if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = buttons.length - 1;
  else if (['ArrowRight', 'ArrowDown'].includes(event.key)) next = (index + 1) % buttons.length;
  else if (['ArrowLeft', 'ArrowUp'].includes(event.key)) next = (index - 1 + buttons.length) % buttons.length;
  else return;
  event.preventDefault();
  buttons[next].click();
  buttons[next].focus({preventScroll:true});
});
document.querySelectorAll('[data-about-target]').forEach(button => {
  button.addEventListener('click', () => {
    const target = button.dataset.aboutTarget;
    selectSystemTab(target);
    if (target === 'maintenance') loadBackups();
    document.querySelector(`[data-system-tab="${target}"]`)?.focus();
  });
});
document.getElementById('btn-check-update')?.addEventListener('click', () => checkForAppUpdate(true));
document.getElementById('btn-continue-update')?.addEventListener('click', () => { if (availableAppUpdate) showAppUpdate(availableAppUpdate); });
document.getElementById('companion-update')?.addEventListener('click', () => { if (availableAppUpdate) showAppUpdate(availableAppUpdate); });
// Native close events are queued. Persist the user's intent during cancel or
// form submission, before a simultaneous automatic check can reopen the dialog.
document.getElementById('update-dialog')?.addEventListener('cancel', deferAppUpdate);
document.querySelector('#update-dialog form')?.addEventListener('submit', event => {
  if (event.submitter?.value === 'cancel') deferAppUpdate();
});
document.getElementById('update-dialog')?.addEventListener('close', deferAppUpdate);
document.getElementById('btn-share-app')?.addEventListener('click', openAppShare);
document.getElementById('btn-copy-share-app')?.addEventListener('click', copyAppShareUrl);
document.getElementById('btn-native-share-app')?.addEventListener('click', shareAppWithSystem);
document.getElementById('btn-install-update')?.addEventListener('click', installAppUpdate);
document.getElementById('show-server-folders').addEventListener('change', async event => {
  const visible = event.target.checked;
  try { localStorage.setItem(SERVER_FOLDER_VISIBILITY_KEY, String(visible)); }
  catch (_) {}
  applyServerFolderVisibility();
  if (!visible && currentServerFolder) {
    document.querySelector('#folder-nav [data-filter="status"][data-value=""]')?.click();
  } else if (visible && !mailboxFolders.length) {
    await loadMailboxFolders();
  }
  toast(visible ? mailaiText('已在左侧显示服务端文件夹') : mailaiText('已隐藏左侧服务端文件夹'), 'success');
});
const CLOUD_MODEL_PROVIDERS = new Set(['deepseek', 'kimi', 'kimi_code', 'other']);

function isLocalModelUrl(value) {
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '0.0.0.0' || hostname === '[::1]';
  } catch (_) { return false; }
}

function modelDataNotice(provider, baseUrl) {
  if (CLOUD_MODEL_PROVIDERS.has(provider)) return {
    kind: 'cloud',
    title: mailaiT('model.cloudNoticeTitle') || '云端 API · 注意邮件隐私',
    copy: mailaiT('model.cloudNoticeCopy') || '使用 AI 时，完成任务所需的邮件正文、上下文及相关附件会发送给所选服务商。请确认其数据政策，敏感邮件建议改用本地模型。',
  };
  if (provider === 'ollama' || isLocalModelUrl(baseUrl)) return {
    kind: 'local',
    title: mailaiT('model.localNoticeTitle') || '本机模型 · 数据留在本机',
    copy: mailaiT('model.localNoticeCopy') || '当前地址指向本机，AI 请求在本机处理，不会发送给云端模型服务商。仍请妥善保护本地服务访问权限与运行日志。',
  };
  return {
    kind: 'self-hosted',
    title: mailaiT('model.selfHostedNoticeTitle') || '自部署模型 · 自有环境更可信',
    copy: mailaiT('model.selfHostedNoticeCopy') || '邮件数据仅发送到你配置的模型地址。请确认该地址由你或组织管理，并妥善控制服务日志与访问权限。',
  };
}

function renderModelDataNotice(provider, baseUrl) {
  const notice = document.getElementById('model-data-notice');
  if (!notice) return;
  const content = modelDataNotice(provider, baseUrl);
  notice.className = `model-data-notice ${content.kind}`;
  document.getElementById('model-data-notice-title').textContent = content.title;
  document.getElementById('model-data-notice-copy').textContent = content.copy;
  notice.querySelector('.model-data-notice-icon').textContent = content.kind === 'cloud' ? '!' : '✓';
}

document.getElementById('model-provider').addEventListener('change', async e => {
  const provider = e.target.value;
  const selectedProfile = _systemConfig?.model?.profiles?.[provider];
  renderModelDataNotice(provider, selectedProfile?.base_url || document.getElementById('model-base-url').value);
  if ((_systemConfig?.model?.saved_providers || []).includes(provider)) {
    const saved = _systemConfig?.model?.profiles?.[provider] || {};
    document.getElementById('model-base-url').value = saved.base_url || '';
    document.getElementById('model-name').value = saved.model || '';
    document.getElementById('multimodal-model').value = saved.multimodal_model || '';
    document.getElementById('model-multimodal-enabled').checked = saved.multimodal_enabled !== false;
    document.getElementById('model-document-input').value = saved.document_input_mode || 'auto';
    document.getElementById('model-extra-params').value = JSON.stringify(saved.extra_params || {}, null, 2);
    document.getElementById('model-api-key').value = '';
    mailaiBindUI(document.getElementById('model-api-key'), "placeholder", () => (mailaiText('已安全保存此服务商的 API Key')));
    document.getElementById('model-verify-ssl').checked = saved.verify_ssl !== false;
    mailaiBindUI(document.getElementById('model-status'), "textContent", () => (mailaiText('待验证')));
    renderModelDataNotice(provider, saved.base_url || '');
    return;
  }
  const preset = (_systemConfig?.model?.presets || []).find(p => p.id === e.target.value);
  if (!preset) return;
  if (preset.base_url || preset.id === 'other') {
    document.getElementById('model-base-url').value = preset.base_url;
    document.getElementById('model-name').value = preset.model;
  }
  document.getElementById('multimodal-model').value = '';
  document.getElementById('model-multimodal-enabled').checked = !!preset.multimodal_enabled;
  document.getElementById('model-document-input').value = 'auto';
  document.getElementById('model-extra-params').value = '{}';
  document.getElementById('model-api-key').value = '';
  mailaiBindUI(document.getElementById('model-api-key'), "placeholder", () => (mailaiText('请填写此服务对应的 API Key')));
  document.getElementById('model-verify-ssl').checked = true;
  mailaiBindUI(document.getElementById('model-status'), "textContent", () => (mailaiText('待测试 / 未保存')));
  document.getElementById('model-status').className = 'connection-status';
  renderModelDataNotice(provider, document.getElementById('model-base-url').value);
});
document.getElementById('model-base-url').addEventListener('input', event => {
  renderModelDataNotice(document.getElementById('model-provider').value, event.target.value.trim());
});
document.addEventListener('mailai:language-changed', () => {
  renderModelDataNotice(document.getElementById('model-provider').value, document.getElementById('model-base-url').value);
});
function modelFormPayload() {
  let extra;
  try { extra = JSON.parse(document.getElementById('model-extra-params').value.trim() || '{}'); }
  catch (_) { throw new Error(mailaiText('扩展参数必须是有效 JSON 对象')); }
  if (!extra || Array.isArray(extra) || typeof extra !== 'object') throw new Error(mailaiText('扩展参数必须是 JSON 对象'));
  return {
    provider: document.getElementById('model-provider').value,
    extra_params: extra,
    multimodal_enabled: document.getElementById('model-multimodal-enabled').checked,
    document_input_mode: document.getElementById('model-document-input').value,
    base_url: document.getElementById('model-base-url').value.trim(),
    model: document.getElementById('model-name').value.trim(),
    multimodal_model: document.getElementById('multimodal-model').value.trim(),
    api_key: document.getElementById('model-api-key').value,
    verify_ssl: document.getElementById('model-verify-ssl').checked,
  };
}
function diagnosticAdvice(item) {
  // 诊断条目名称随界面语言变化，匹配必须走后端下发的稳定 id
  const id = item.id || '';
  const mail = ['imap', 'smtp', 'vault'].includes(id) || (!id && (item.name === '邮箱收信' || item.name === 'SMTP 发信' || item.name === '系统凭据库'));
  if (mail) {
    const smtp = id === 'smtp' || (!id && item.name === 'SMTP 发信');
    const advice = {
      authentication: mailaiT('diag.a.authentication') || '请重新填写该邮箱的客户端授权码，并确认邮箱服务已允许客户端登录。',
      credential_missing: mailaiT('diag.a.credentialMissing') || '本机没有可用授权码，请重新填写客户端授权码。',
      credential_session: mailaiT('diag.a.credentialSession') || '授权码只在本次运行有效；退出后需重新登录，可检查系统凭据库权限。',
      certificate: mailaiT('diag.a.certificate') || '请核对服务器地址和证书。仅在可信内网使用自签名证书时考虑关闭证书校验。',
      timeout: mailaiT('diag.a.timeout') || '请先检查网络或 VPN，再核对服务器地址与端口。',
      dns: mailaiT('diag.a.dns') || '请检查网络或 VPN 及服务器地址；若服务商更换了地址，请重新添加账号并暂时保留旧数据。',
      refused: mailaiT('diag.a.refused') || '服务器已找到但拒绝该端口，请核对端口及 SSL/STARTTLS 设置。',
      configuration: mailaiT('diag.a.configuration') || '请补全服务器地址、端口和授权码。',
      connection: mailaiT('diag.a.connection') || '请核对服务器地址、端口和加密方式，并检查网络或 VPN。',
    }[item.issue] || (mailaiT('diag.a.fallback') || '请在邮箱账号中检查连接设置。');
    return {advice, action:mailaiT('diag.openAccount') || '打开邮箱设置', target:'account', field:
      ['authentication','credential_missing','credential_session'].includes(item.issue) ? 'mail-password' :
      smtp ? 'mail-smtp-host' : 'mail-port'};
  }
  if (id === 'model' || (!id && item.name === 'AI 模型')) return {advice:item.issue === 'authentication' ? (mailaiT('diag.a.modelAuth') || '请检查模型 API Key 是否有效。') :
    (mailaiT('diag.a.modelGeneral') || '请检查模型地址、API Key 和网络连接。'), action:mailaiT('diag.openModel') || '打开模型设置', target:'ai', field:'model-base-url'};
  return null;
}

document.getElementById('diagnostic-results').addEventListener('click', event => {
  const action = event.target.closest('[data-diagnostic-target]');
  if (!action) return;
  document.getElementById('diagnostics-drawer')?.close();
  selectSystemTab(action.dataset.diagnosticTarget);
  if (action.dataset.diagnosticTarget === 'account') {
    const current = (_systemConfig?.accounts || []).find(account => account.active);
    if (current) { selectedManagedAccountId = current.id; renderAccountSelection(); openMailAddPanel(current); }
    else openMailAddPanel();
  }
  const field = document.getElementById(action.dataset.diagnosticField);
  if (field && !field.readOnly) field.focus({preventScroll:true});
  (field || document.querySelector(`[data-system-panel="${action.dataset.diagnosticTarget}"]`))?.scrollIntoView({block:'center', behavior:'smooth'});
});

document.getElementById('btn-run-diagnostics').addEventListener('click', () => window.mailaiRunDiagnostics?.());
document.getElementById('btn-enable-notifications').addEventListener('click', async () => {
  if (window.pywebview?.api?.enable_notifications) {
    try {
      const result = await window.pywebview.api.enable_notifications();
      toast(mailaiSystemMessage(result?.message) || mailaiText('已发送测试通知'), result?.ok === false ? 'warn' : 'success');
    } catch (err) {
      toast(mailaiText('开启系统通知失败：') + mailaiSystemMessage(err.message), 'error');
    }
    return;
  }
  if (!('Notification' in window)) { toast(mailaiText('当前运行环境不支持系统通知'), 'warn'); return; }
  const permission = await Notification.requestPermission();
  toast(permission === 'granted' ? mailaiText('系统通知已开启') : mailaiText('未获得通知权限'), permission === 'granted' ? 'success' : 'warn');
});
// 备份、迁移包与账号删除确认逻辑已模块化拆分至 backup-migration.js
document.addEventListener('mailai:language-changed', () => {
  try { renderComposeAccountPicker(document.getElementById('compose-from').value); renderSignatureSelect(); } catch (_) {}
  try { applyFilters(); updateFacetScopeLabels(); } catch (_) {}
  try { renderSidebarAccounts(); } catch (_) {}
  try { refreshSecurityAnalysisLanguage(); } catch (_) {}
  try { if (_dashboardData) renderDashboard(_dashboardData); } catch (_) {}
  try { refreshRulesLanguage(); } catch (_) {}
  try { loadSemanticStatus(); } catch (_) {}
});
document.getElementById('mail-config-form').addEventListener('submit', async e => {
  e.preventDefault();
  const button = document.getElementById('btn-connect-mail');
  if (button.disabled) return;
  button.disabled = true;
  const previousLabel = button.querySelector('span').textContent;
  mailaiBindUI(button.querySelector('span'), "textContent", () => (document.documentElement.lang === 'en' ? 'Verifying mailbox…' : mailaiText('正在验证邮箱…')));
  window.mailaiMailLogin?.connectionState('mail');
  window.mailaiMailLogin?.connectionPending('mail', true);
  const payload = {
    host: document.getElementById('mail-host').value.trim(),
    port: Number(document.getElementById('mail-port').value),
    user: document.getElementById('mail-user').value.trim(),
    password: document.getElementById('mail-password').value,
    ssl: document.getElementById('mail-ssl').checked,
    verify_ssl: document.getElementById('mail-verify-ssl').checked,
    smtp_host: document.getElementById('mail-smtp-host').value.trim(),
    smtp_port: Number(document.getElementById('mail-smtp-port').value),
    smtp_ssl: document.getElementById('mail-smtp-ssl').checked,
    smtp_starttls: document.getElementById('mail-smtp-starttls').checked,
    smtp_verify_ssl: document.getElementById('mail-verify-ssl').checked,
  };
  const status = document.getElementById('mail-status');
  const managedAccountId = document.getElementById('mail-add-panel').dataset.accountId || '';
  mailaiBindUI(status, "textContent", () => (mailaiText('连接中…')));
  try {
    let connectionResult;
    if (managedAccountId) {
      connectionResult = await api('/api/system/mail/account/update', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({...payload, account_id:managedAccountId})});
    } else {
      connectionResult = await api('/api/system/mail/login', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)});
    }
    selectedManagedAccountId = '';
    await loadSystemConfig();
    closeMailAddPanel();
    toast(managedAccountId ? mailaiTemplate`已更新 ${payload.user} 的登录信息` : mailaiTemplate`已登录 ${payload.user}，正在后台初始化邮箱`, 'success');
    if (connectionResult?.credential_warning) toast(connectionResult.credential_warning, 'warn');
    if (connectionResult?.smtp_warning) toast(connectionResult.smtp_warning, 'warn');
    if (!managedAccountId) { monitorMailboxLogin(connectionResult); window.mailOnboarding?.connected(true); }
  } catch (err) { mailaiBindUI(status, "textContent", () => (mailaiText('登录失败'))); status.className = 'connection-status failed'; window.mailaiMailLogin?.connectionState('mail', err.message); toast(mailaiSystemMessage(err.message), 'error'); }
  finally { window.mailaiMailLogin?.connectionPending('mail', false); button.disabled = false; button.querySelector('span').textContent = previousLabel; }
});
document.getElementById('saved-accounts').addEventListener('click', async event => {
  const button = event.target.closest('[data-account-id]');
  if (!button) return;
  if (!document.getElementById('mail-add-panel').classList.contains('hidden')) closeMailAddPanel();
  selectedManagedAccountId = button.dataset.accountId;
  renderAccountSelection();
});
document.getElementById('btn-add-mail').addEventListener('click', () => openMailAddPanel());
document.getElementById('btn-cancel-add-mail').addEventListener('click', closeMailAddPanel);
document.getElementById('btn-manage-mail').addEventListener('click', async () => {
  const account = selectedManagedAccount();
  if (account?.credential_authorization_required) {
    const button = document.getElementById('btn-manage-mail');
    button.disabled = true;
    try { await activateMailAccount(account.id, {keepMailbox:true}); await loadSystemConfig(); }
    catch (error) { await loadSystemConfig().catch(() => {}); toast(mailaiSystemMessage(error.message), 'warn'); }
    finally { button.disabled = false; }
    return;
  }
  if (account) openMailAddPanel(account);
});
document.getElementById('btn-rules').addEventListener('click', () => {
  const view = document.getElementById('rules-view');
  if (view.classList.contains('hidden')) showRulesView();
  else hideRulesView();
});
document.getElementById('btn-close-rules').addEventListener('click', () => hideRulesView());
document.getElementById('rule-search').addEventListener('input', renderRules);
document.getElementById('rule-category-tabs').addEventListener('click', e => {
  const tab = e.target.closest('.rule-tab');
  if (!tab) return;
  _ruleCategory = tab.dataset.category;
  renderRuleTabs();
  renderRules();
});
document.getElementById('rules-grid').addEventListener('click', async e => {
  const button = e.target.closest('.btn-save-rule');
  if (!button) return;
  try { await saveRuleCard(button.closest('.rule-card')); }
  catch (err) { toast(mailaiText('保存规则失败：') + mailaiSystemMessage(err.message), 'error'); }
});
document.getElementById('rules-grid').addEventListener('change', async e => {
  if (!e.target.classList.contains('rule-enabled')) return;
  try { await saveRuleCard(e.target.closest('.rule-card')); }
  catch (err) { toast(mailaiText('保存规则失败：') + mailaiSystemMessage(err.message), 'error'); loadRules(); }
});
document.getElementById('allowlist-form').addEventListener('submit', async event => {
  event.preventDefault();
  const domainInput = document.getElementById('allowlist-domain');
  const noteInput = document.getElementById('allowlist-note');
  const kind = document.getElementById('allowlist-kind').value;
  const button = event.currentTarget.querySelector('button[type="submit"]');
  setLoading(button, true, mailaiText('正在添加…'));
  try {
    const entry = await saveAllowlistEntry(domainInput.value, true, noteInput.value, kind);
    domainInput.value = '';
    noteInput.value = '';
    toast(mailaiTemplate`${entry.value} 已加入可信${kind === 'address' ? mailaiText('邮箱') : mailaiText('域名')}`, 'success');
  } catch (err) { toast(mailaiText('添加白名单失败：') + mailaiSystemMessage(err.message), 'error'); }
  finally { setLoading(button, false); }
});
document.getElementById('allowlist-kind').addEventListener('change', event => {
  const address = event.target.value === 'address';
  mailaiBindUI(document.getElementById('allowlist-value-label'), "textContent", () => (address ? mailaiText('邮箱地址') : mailaiText('域名')));
  const input = document.getElementById('allowlist-domain');
  mailaiBindUI(input, "placeholder", () => (address ? mailaiText('例如 name@partner.example.com') : mailaiText('例如 partner.example.com')));
  input.inputMode = address ? 'email' : 'url';
});
document.getElementById('allowlist-list').addEventListener('change', async event => {
  if (!event.target.classList.contains('allowlist-enabled')) return;
  const item = event.target.closest('.allowlist-item');
  const entry = _allowlistData.find(row => row.id === Number(item.dataset.id) && row.kind === item.dataset.kind);
  if (!entry) return;
  try {
    await saveAllowlistEntry(entry.value, event.target.checked, entry.note || '', entry.kind);
    toast(mailaiTemplate`${entry.value} 已${event.target.checked ? mailaiText('启用') : mailaiText('停用')}`, 'success');
  } catch (err) { event.target.checked = !event.target.checked; toast(mailaiText('更新白名单失败：') + mailaiSystemMessage(err.message), 'error'); }
});
document.getElementById('allowlist-list').addEventListener('click', async event => {
  const button = event.target.closest('.allowlist-delete');
  if (!button) return;
  const item = button.closest('.allowlist-item');
  const entry = _allowlistData.find(row => row.id === Number(item.dataset.id) && row.kind === item.dataset.kind);
  if (!entry || !window.confirm(mailaiTemplate`确定从白名单中删除 ${entry.value}？`)) return;
  try {
    await api(`/api/rules/allowlist/${entry.kind}/${entry.id}`, {method:'DELETE'});
    _allowlistData = _allowlistData.filter(row => !(row.id === entry.id && row.kind === entry.kind));
    renderAllowlist();
    toast(mailaiTemplate`${entry.value} 已从白名单删除`, 'success');
  } catch (err) { toast(mailaiText('删除白名单失败：') + mailaiSystemMessage(err.message), 'error'); }
});
document.getElementById('rule-scenario-grid').addEventListener('change', async event => {
  if (!event.target.matches('.scenario-enabled,.scenario-sensitivity')) return;
  const card = event.target.closest('.rule-scenario-card');
  card.classList.add('saving');
  try { await saveRuleScenario(card); }
  catch (err) { toast(mailaiText('保存常用规则失败：') + mailaiSystemMessage(err.message), 'error'); await loadRules(); }
  finally { card.classList.remove('saving'); }
});
document.getElementById('btn-toggle-advanced-rules').addEventListener('click', event => {
  const content = document.getElementById('advanced-rules-content');
  const opening = content.classList.contains('hidden');
  content.classList.toggle('hidden', !opening);
  event.currentTarget.setAttribute('aria-expanded', String(opening));
  mailaiBindUI(event.currentTarget.querySelector('i'), "textContent", () => (opening ? (mailaiT('rules.collapse') || '收起') : (mailaiT('rules.expand') || '展开')));
});
document.getElementById('btn-save-thresholds').addEventListener('click', async () => {
  const review = Number(document.getElementById('threshold-review').value);
  const quarantine = Number(document.getElementById('threshold-quarantine').value);
  const spam = Number(document.getElementById('threshold-spam').value);
  try {
    await api(`/api/rules/thresholds/update?review_score=${review}&quarantine_score=${quarantine}&spam_score=${spam}`, {method: 'POST'});
    toast(mailaiText('判定阈值已保存'), 'success');
  } catch (e) { toast(mailaiText('保存阈值失败：') + mailaiSystemMessage(e.message), 'error'); }
});
document.getElementById('btn-reset-rules').addEventListener('click', async () => {
  if (!window.confirm(mailaiText('确定恢复全部规则权重、启停状态和判定阈值的默认值吗？'))) return;
  try {
    await api('/api/rules/actions/reset', {method: 'POST'});
    await loadRules();
    toast(mailaiText('已恢复默认规则配置'), 'success');
  } catch (e) { toast(mailaiText('恢复默认失败：') + mailaiSystemMessage(e.message), 'error'); }
});
document.getElementById('btn-close-dashboard').addEventListener('click', hideDashboard);
document.getElementById('dashboard-days').addEventListener('change', (e) => {
  loadDashboard(parseInt(e.target.value));
});
document.getElementById('btn-refresh-dashboard').addEventListener('click', async event => {
  setLoading(event.currentTarget, true, mailaiText('刷新中…'));
  try { await loadDashboard(_dashboardDays); }
  finally { setLoading(event.currentTarget, false); }
});
document.getElementById('btn-dashboard-review').addEventListener('click', async () => {
  const first = _dashboardAttention[0];
  if (!first) return;
  hideDashboard();
  await revealEmailFromSource(first.id);
});
document.getElementById('dashboard-view').addEventListener('click', async event => {
  const target = event.target.closest('[data-dashboard-email]');
  const emailId = Number(target?.dataset.dashboardEmail);
  if (!emailId) return;
  hideDashboard();
  await revealEmailFromSource(emailId);
});

document.getElementById('btn-fetch-more').addEventListener('click', async () => {
  const btn = document.getElementById('btn-fetch-more');
  setLoading(btn, true, mailaiText('加载中…'));
  try {
    await api('/api/fetch_more', { method: 'POST' });
    startFetchMonitor();
  } catch (e) {
    toast(mailaiText('加载失败：') + mailaiSystemMessage(e.message), 'error');
    setLoading(btn, false);
  }
});

const fetchAllButton = document.getElementById('btn-fetch-all');
const fetchAllConfirm = document.getElementById('fetch-all-confirm');
const closeFetchAllConfirm = (restoreFocus = false) => {
  fetchAllConfirm.classList.add('hidden');
  fetchAllButton.setAttribute('aria-expanded', 'false');
  if (restoreFocus) fetchAllButton.focus();
};
fetchAllButton.addEventListener('click', event => {
  event.stopPropagation();
  const opening = fetchAllConfirm.classList.contains('hidden');
  if (!opening) return closeFetchAllConfirm(true);
  fetchAllConfirm.classList.remove('hidden');
  fetchAllButton.setAttribute('aria-expanded', 'true');
  document.getElementById('btn-confirm-fetch-all').focus();
});
fetchAllConfirm.addEventListener('click', event => event.stopPropagation());
fetchAllConfirm.querySelectorAll('[data-close-history-sync]').forEach(button => button.addEventListener('click', () => closeFetchAllConfirm(true)));
document.addEventListener('click', () => closeFetchAllConfirm(false));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !fetchAllConfirm.classList.contains('hidden')) closeFetchAllConfirm(true);
});

document.getElementById('btn-confirm-fetch-all').addEventListener('click', async () => {
  const btn = document.getElementById('btn-fetch-all');
  closeFetchAllConfirm(false);
  setLoading(btn, true, mailaiText('同步中…'));
  try {
    await api('/api/fetch_all', { method: 'POST' });
    startFetchMonitor();
  } catch (e) {
    toast(mailaiText('拉取失败：') + mailaiSystemMessage(e.message), 'error');
    setLoading(btn, false);
  }
});

document.querySelector('.modal-close').addEventListener('click', () => {
  closeDigestModal();
});
document.querySelector('.modal-backdrop').addEventListener('click', () => {
  closeDigestModal();
});

// 日报历史切换
document.getElementById('digest-history-select').addEventListener('change', (e) => {
  const id = e.target.value;
  if (id) {
    loadDigestById(id);
  } else {
    const today = localDateKey();
    const todayDigest = _digestHistory.find(d => d.digest_date === today);
    if (todayDigest) {
      loadDigestById(todayDigest.id);
    } else {
      showDigestGeneratePrompt();
    }
  }
});
document.getElementById('btn-regenerate-digest').addEventListener('click', generateDigest);

// 日报里的来源邮件链接 → 抽屉预览
document.getElementById('digest-body').addEventListener('click', (e) => {
  const toggle = e.target.closest('.digest-source-toggle');
  if (toggle) { window.mailaiDigestSources?.toggle(toggle, _digestAccountId); return; }
  const link = e.target.closest('.digest-email-link');
  if (!link) return;
  e.preventDefault();
  const id = parseInt(link.dataset.emailId);
  if (id) openDigestEmailDrawer(id);
});

// 来源邮件抽屉
document.querySelector('#digest-email-drawer .drawer-close').addEventListener('click', closeDigestEmailDrawer);
document.querySelector('#digest-email-drawer .drawer-backdrop').addEventListener('click', closeDigestEmailDrawer);
document.getElementById('btn-go-to-email').addEventListener('click', () => {
  if (!_digestSelectedEmailId) return;
  closeDigestEmailDrawer();
  closeDigestModal();
  revealEmailFromSource(_digestSelectedEmailId);
});

// 往来邮件抽屉
document.getElementById('btn-close-correspondence').addEventListener('click', closeCorrespondence);
document.querySelector('#correspondence-drawer .drawer-backdrop').addEventListener('click', closeCorrespondence);
document.getElementById('correspondence-body').addEventListener('click', event => {
  const retry = event.target.closest('[data-retry-correspondence]');
  if (retry) return reloadCorrespondence();
  if (event.target.closest('[data-correspondence-more]')) return loadCorrespondence(correspondenceSource, true);
  const selectAll = event.target.closest('[data-correspondence-select-all]');
  if (selectAll) {
    const available = correspondenceSelectableItems().map(item => Number(item.id));
    correspondenceSelectedIds = correspondenceSelectedIds.size === available.length ? new Set() : new Set(available);
    syncCorrespondenceSelection();
    return;
  }
  if (event.target.closest('[data-correspondence-delete]')) return deleteSelectedCorrespondence();
  const item = event.target.closest('[data-correspondence-email]');
  if (item && !item.disabled) openCorrespondenceEmail(Number(item.dataset.correspondenceEmail));
});
document.getElementById('correspondence-body').addEventListener('change', event => {
  const checkbox = event.target.closest('[data-correspondence-select]');
  if (!checkbox || correspondenceBusy) return;
  const id = Number(checkbox.dataset.correspondenceSelect);
  if (checkbox.checked) correspondenceSelectedIds.add(id); else correspondenceSelectedIds.delete(id);
  syncCorrespondenceSelection();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !document.getElementById('correspondence-drawer').classList.contains('hidden')) closeCorrespondence();
});

function advanceMailSearchRevision(delivery) {
  globalThis.mailaiMailboxStore?.cancelAssistantQuery?.();
  globalThis.mailaiAssistantSearch?.clearFilterFeedback(delivery);
  mailSearchController?.abort(); mailSearchController = null; clearTimeout(globalSearchTimer);
  document.getElementById('email-list')?.classList?.remove('is-list-pending');
  return ++searchRevision;
}

window.mailaiGetSearchInterpretation = () => mailSearchState.revision === searchRevision && currentFilter.search ? mailSearchState.parsed : null;

function runGlobalSearch(options = {}) {
  const query = document.getElementById('global-search').value.trim();
  const previous = mailSearchState.projection;
  const projection = options.projection || (!options.type && previous?.query === query &&
    previous.account === activeMailAccount()?.id && mailSearchState.revision === searchRevision ? previous : null);
  const revision = advanceMailSearchRevision(options.delivery);
  // Search keeps the selected folder, including local drafts and sent mail.
  currentFilter.search = query;
  resetReadingPane();
  document.getElementById('search-error').classList.add('hidden');
  mailSearchState = {revision, phase:query ? 'loading' : 'done', projection, parsed:options.delivery ? mailSearchState.parsed : null};
  renderMailSearchStatus();
  const listEl = document.getElementById('email-list');
  if (!query) {
    searchResults = null; listEl?.classList?.remove('is-list-pending');
    applyFilters(); window.updateFilterChips?.(); return;
  }
  const hasVisibleRows = Boolean(listEl?.querySelector?.('.email-item'));
  if (hasVisibleRows && !projection) listEl?.classList?.add('is-list-pending');
  else { searchResults = []; applyFilters(); }
  window.updateFilterChips?.();
  clearTimeout(globalSearchTimer);
  globalSearchTimer = setTimeout(async () => {
    try {
      const controller = new AbortController(); mailSearchController = controller;
      const interpretKey = projection?.canonical || query;
      let parsed = projection?.ids ? {structured:false} : window.mailaiSearchInterpretCache?.get(interpretKey);
      if (!parsed) {
        parsed = await api(`/api/productivity/search/interpret?q=${encodeURIComponent(interpretKey)}`, {signal:controller.signal});
        if (!projection?.ids) window.mailaiSearchInterpretCache?.set(interpretKey, parsed);
      }
      if (revision !== searchRevision) return;
      const priorChips=options.delivery?.captureChips();
      mailSearchState.parsed = parsed; window.updateFilterChips?.();
      if(priorChips)options.delivery.chipsChanged(priorChips);
      if (projection && !projection.ids && window.mailaiMailboxStore?.supports()) {
        listEl?.classList?.remove('is-list-pending');
        const ok = await window.mailaiMailboxStore.load({fromStart:true});
        if (ok && revision === searchRevision) options.delivery?.applied();
        if (ok === false && revision === searchRevision) throw new Error(mailaiText('搜索未完成'));
        return;
      }
      if (specialMailbox && !parsed.structured) {
        listEl?.classList?.remove('is-list-pending'); searchResults = null; mailSearchState.phase = 'done'; applyFilters(); return;
      }
      let results;
      if (projection?.ids) {
        const params = new URLSearchParams();
        for (const id of projection.ids) params.append('ids', id);
        results = projection.ids.length ? await api('/api/mailbox/references?' + params, {accountId:projection.account,signal:controller.signal}) : [];
      } else if (specialMailbox) {
        const scope = specialMailbox;
        if (parsed.criteria.mailbox && !['all',scope].includes(parsed.criteria.mailbox)) throw new Error(mailaiText('搜索范围与当前文件夹冲突，请切换文件夹或调整条件'));
        const criteria = {...parsed.criteria, query:parsed.tokens.find(token=>token.field==='text')?.canonical || '', mailbox:scope};
        results = [];
        for (let offset=0; revision === searchRevision; offset+=200) {
          const page = await api('/api/productivity/search', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({criteria,offset,limit:200,mailbox_rows:true}), signal:controller.signal});
          results.push(...page.items);
          if (!page.has_more) break;
        }
      } else {
        const path = unifiedMailbox ? '/api/system/mail/unified-inbox?days=9999' : '/api/emails/search?days=9999';
        const searchQuery = parsed.structured ? parsed.canonical : query;
        results = await loadMailPages(`${path}&q=${encodeURIComponent(searchQuery)}&limit=1000${currentServerFolder ? '&folder=' + encodeURIComponent(currentServerFolder) : ''}${!unifiedMailbox && currentFilter.status ? '&status=' + encodeURIComponent(currentFilter.status) : ''}`, () => revision === searchRevision, Number.POSITIVE_INFINITY, controller.signal);
      }
      if (revision !== searchRevision) return;
      listEl?.classList?.remove('is-list-pending');
      searchResults = projection?.excluded?.length ? results.filter(row=>!projection.excluded.includes(row.id)) : results;
      mailSearchState.phase = 'done';
      selectedMailIds.clear(); mailSelectionExplicit = false; updateBulkToolbar(); applyFilters();
      options.delivery?.applied();
    } catch (err) {
      if (revision !== searchRevision) return;
      listEl?.classList?.remove('is-list-pending'); searchResults = [];
      options.delivery?.failed?.(); mailSearchState.phase = 'error'; renderMailSearchStatus();
      const error = document.getElementById('search-error');
      mailaiBindUI(error.querySelector('span'), "textContent", () => (mailaiTemplate`搜索未完成：${mailaiSystemMessage(err.message)}`));
      error.classList.remove('hidden'); applyFilters();
    } finally { options.delivery?.finish(); }
  }, (projection || options.immediate) ? 0 : 260);
}
document.getElementById('global-search').addEventListener('input', event => { if (!event?.isComposing) runGlobalSearch(); });

async function applySidebarFilter(reload = false) {
  resetReadingPane();
  if (reload) await loadData(); else applyFilters();
}

document.getElementById('filter-days').addEventListener('click', event => {
  const button = event.target.closest('[data-value]'); if (!button) return;
  currentFilter.days = Number(button.dataset.value);
  setSegmentedFilter('filter-days', button.dataset.value);
  applySidebarFilter(true);
});

document.getElementById('filter-priority').addEventListener('click', event => {
  const button = event.target.closest('[data-value]'); if (!button) return;
  currentFilter.priority = button.dataset.value;
  setSegmentedFilter('filter-priority', button.dataset.value);
  applySidebarFilter();
});

document.getElementById('filter-domain').addEventListener('change', event => {
  currentFilter.domain = event.target.value;
  applySidebarFilter();
});

document.getElementById('list-sort').addEventListener('change', event => {
  currentFilter.sort = event.target.value; applyFilters();
});

document.getElementById('filter-unread').addEventListener('change', e => {
  currentFilter.unread = e.target.checked;
  if (!e.target.checked && window.mailaiGetSearchInterpretation()?.criteria?.unread) return window.mailaiRemoveSearchToken('unread');
  applySidebarFilter();
});

document.getElementById('filter-attachments').addEventListener('change', (e) => {
  currentFilter.attachments = e.target.checked;
  if (!e.target.checked && window.mailaiGetSearchInterpretation()?.criteria?.has_attachment) return window.mailaiRemoveSearchToken('has_attachment');
  applySidebarFilter();
});

document.getElementById('btn-reset-filter').addEventListener('click', async () => {
  resetReadingPane();
  advanceMailSearchRevision(); clearTimeout(globalSearchTimer); searchResults = null;
  specialMailbox = ''; currentServerFolder = '';
  currentFilter = { status: '', verdict: '', category: '', mailTags: [], mailTagMode: 'any', days: 9999, priority: '', domain: '', search: '', attachments: false, sort: 'date-desc' };
  document.getElementById('global-search').value = '';
  setSegmentedFilter('filter-days', '9999');
  setSegmentedFilter('filter-priority', '');
  document.getElementById('filter-domain').value = '';
  document.getElementById('filter-attachments').checked = false;
  currentFilter.unread = false; document.getElementById('filter-unread').checked = false;
  document.getElementById('list-sort').value = 'date-desc';
  updateActiveNav();
  await loadData();
  toast(mailaiText('筛选已清除，正在显示全部邮件'), 'success');
});

// ===== 初始化 =====
bindNavItems();
document.getElementById('assistant-orb').addEventListener('click', openAssistant);
document.getElementById('assistant-close').addEventListener('click', async () => {
  if (!(await closeAssistant()) || document.body.classList.contains('assistant-visible')) return;
  if (document.activeElement !== document.body && !document.getElementById('assistant-panel').contains(document.activeElement)) return;
  const target = assistantOpener?.isConnected && assistantOpener.getClientRects().length ? assistantOpener : document.getElementById('assistant-orb');
  target?.focus({preventScroll:true});
});
document.getElementById('assistant-history').addEventListener('click', showAssistantHistory);
document.getElementById('assistant-new').addEventListener('click', ()=>window.mailaiRuns.fresh());
document.getElementById('assistant-history-back').addEventListener('click', () => document.getElementById('assistant-history-panel').classList.add('hidden'));
document.getElementById('assistant-history-list').addEventListener('click', event => { const item = event.target.closest('[data-conversation-id]'); if (item) loadAssistantConversation(Number(item.dataset.conversationId)); });
const assistantInput = document.getElementById('assistant-input');
function resizeAssistantInput() {
  const minimum = 36, maximum = Math.min(128, Math.max(88, Math.round(window.innerHeight * .18)));
  assistantInput.toggleAttribute('data-has-question', Boolean(assistantInput.value.trim()));
  assistantInput.style.height = 'auto';
  const height = Math.max(minimum, Math.min(assistantInput.scrollHeight, maximum));
  assistantInput.style.height = `${height}px`;
  assistantInput.style.overflowY = assistantInput.scrollHeight > maximum ? 'auto' : 'hidden';
  document.getElementById('assistant-form').classList.toggle('assistant-form-expanded', height > 48);
}
window.resizeAssistantInput = resizeAssistantInput;
assistantInput.addEventListener('input', resizeAssistantInput);
window.addEventListener('resize', resizeAssistantInput);
resizeAssistantInput();
document.getElementById('assistant-form').addEventListener('submit', event => { event.preventDefault(); if(window.mailaiRuns.enqueue(assistantInput.value)||assistantController)return; if(window.assistantImages?.busy())return toast(mailaiText('图片正在读取，请稍候'),'warn'); const input = assistantInput; const value = input.value; const images=window.assistantImages?.snapshot()||[]; const attachments=window.assistantAttachments?.snapshot()||[];
  const skill=window.mailaiSkillPicker?.selection();
  if(skill===false)return;
  askAssistant(value,null,images,attachments,false,{skill});
  if(assistantController){window.mailaiSkillPicker?.reset();input.value='';resizeAssistantInput();} });
assistantInput.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); document.getElementById('assistant-form').requestSubmit(); } });
renderAssistantWelcome();
document.getElementById('assistant-messages').addEventListener('click', event => {
  const button = event.target.closest('[data-assistant-question]');
  if (button) askAssistant(button.dataset.assistantQuestion);
});
document.getElementById('assistant-alert-strip').addEventListener('click', event => {
  if (event.target.closest('[data-analyze-alert]')) analyzeNewAssistantAlerts();
  if (event.target.closest('[data-dismiss-alert]')) markAssistantAlertsSeen().then(loadAssistantAlerts);
});
document.getElementById('assistant-messages').addEventListener('click', event => { const link = event.target.closest('[data-email-id]'); if (link) goToAssistantEmail(Number(link.dataset.emailId),{trigger:link,index:link.hasAttribute("data-attachment-index")?Number(link.dataset.attachmentIndex):undefined}); });
document.getElementById('btn-compose').addEventListener('click', () => openCompose());
document.getElementById('account-mailbox-nav').addEventListener('click', event => {
  const button = event.target.closest('[data-account-action]');
  if (!button) return;
  const action = button.dataset.accountAction;
  if (action === 'unified') openUnifiedInbox({unread:false}).catch(err => toast(mailaiText('加载所有收件箱失败：') + mailaiSystemMessage(err.message), 'error'));
  else openAccountMailbox(button.dataset.accountId, action, {fromStart:action === 'inbox', unread:false}).catch(err => toast(mailaiText('打开邮箱失败：') + mailaiSystemMessage(err.message), 'error'));
});
document.getElementById('compose-from').addEventListener('change', async event => {
  const accountId = event.target.value;
  const session = draftSession;
  if (session.busy || session.closing || session.switching || session.canceled) { event.target.value = composeAccountId; return; }
  hideContactSuggestions();
  if (draftSession.attachmentReads) { event.target.value = composeAccountId; return toast(mailaiText('附件正在读取，请稍候再切换发件账号'), 'warn'); }
  if (draftSession.sharedFiles?.some(item => item.state !== 'done')) { event.target.value = composeAccountId; toast(mailaiText('请先完成或移除大附件任务，再切换发件账号'), 'warn'); return; }
  const previous = composeAccountId || activeMailAccount()?.id || '';
  if (accountId === previous) return;
  const previousSignature = {state:signatureState, id:currentSignatureId, html:document.getElementById('compose-signature-content').innerHTML};
  const previousContext = {...composeContext};
  const previousCapability = sendCapability;
  const card = document.querySelector('#compose-modal .compose-card');
  session.switching = true;
  card.inert = true;
  ++composeAiRevision;
  event.target.disabled = true;
  try {
    await saveCurrentDraft();
    const [capability, signatures] = await Promise.all([
      api('/api/mail/send-capability', {accountId}), api('/api/mail/signatures', {accountId})
    ]);
    if (session !== draftSession || session.canceled) return;
    composeContext.source_draft_email_id = null;
    composeAccountId = accountId;
    composeContext.reply_to_email_id = null;
    sendCapability = capability;
    signatureState = signatures;
    renderComposeSignature(signatureState.default_id || '');
    currentDraftId = null;
    draftSession = {id:null, accountId, pending:Promise.resolve(), canceled:false, busy:false, switching:true,
      initialEdit:session.id ? null : session.initialEdit};
    await saveCurrentDraft();
    if (session.id) {
      try { await api('/api/drafts/' + session.id, {accountId:previous, method:'DELETE'}); }
      catch (_) { toast(mailaiText('新账号草稿已保存；旧账号副本未能移除，可稍后在草稿箱清理'), 'warn'); }
    }
    session.canceled = true;
    renderComposeAccountPicker(accountId);
    const send = document.getElementById('btn-send-mail');
    send.disabled = !sendCapability.configured;
    mailaiBindUI(send, "textContent", () => (sendCapability.configured ? mailaiText('发送') : mailaiText('发送（当前邮箱未配置）')));
    mailaiBindUI(send, "title", () => (sendCapability.reason || mailaiText('发送邮件')));
    clearComposePreflight();
    resetComposeAiPanel();
    renderSharedFileCards();
    refreshDraftList(previous).catch(() => {});
  } catch (err) {
    draftSession = session; currentDraftId = session.id;
    composeContext = previousContext;
    sendCapability = previousCapability;
    signatureState = previousSignature.state;
    renderComposeSignature(previousSignature.id, previousSignature.html);
    composeAccountId = previous; renderComposeAccountPicker(previous);
    setDraftStatus(session, draftNeedsSave(session) ? 'error' : session.id ? 'saved' : 'idle');
    toast(mailaiText('选择发件账号失败：') + mailaiSystemMessage(err.message), 'error');
  } finally { session.switching = false; draftSession.switching = false; card.inert = false; event.target.disabled = false; }
});
document.getElementById('btn-mobile-nav').addEventListener('click', () => {
  const open = document.body.classList.toggle('mobile-nav-open');
  document.getElementById('btn-mobile-nav').setAttribute('aria-expanded', String(open));
});
document.getElementById('sidebar-backdrop').addEventListener('click', () => {
  document.body.classList.remove('mobile-nav-open');
  document.getElementById('btn-mobile-nav').setAttribute('aria-expanded', 'false');
});
document.querySelector('.sidebar').addEventListener('click', event => {
  const action = event.target.closest('[data-mobile-action]')?.dataset.mobileAction;
  if (action === 'system') showSystemView();
  if (action === 'rules') showRulesView();
  if (action === 'dashboard') showDashboard();
  if (action === 'contacts') openContactCenter();
  if (action === 'attachments') openAttachmentCenter();
  if (action === 'todos') openTodoCenter();
  if (window.innerWidth <= 1024 && event.target.closest('.nav-item')) {
    document.body.classList.remove('mobile-nav-open');
    document.getElementById('btn-mobile-nav').setAttribute('aria-expanded', 'false');
  }
});
document.getElementById('btn-close-compose').addEventListener('click', closeCompose);
document.querySelector('#compose-modal .compose-backdrop').addEventListener('click', closeCompose);
['compose-to','compose-cc','compose-bcc','compose-subject','compose-message'].forEach(id => document.getElementById(id).addEventListener('input', () => { clearComposePreflight(); queueDraftSave(); (id === 'compose-message' || id === 'compose-subject') && window.mailaiScheduleComposeAiContext ? window.mailaiScheduleComposeAiContext() : refreshComposeAiContext(); }));
document.addEventListener('selectionchange', rememberComposeSelection);
document.getElementById('compose-quote-toggle').addEventListener('click', event => {
  const quote = document.getElementById('compose-quote');
  const collapsed = quote.classList.toggle('collapsed');
  event.currentTarget.setAttribute('aria-expanded', String(!collapsed));
});
document.querySelectorAll('.contact-input').forEach(input => {
  input.addEventListener('focus', () => loadContactSuggestions(input));
  input.addEventListener('input', () => { clearTimeout(contactTimer); contactTimer = setTimeout(() => loadContactSuggestions(input), 140); });
  input.addEventListener('keydown', event => {
    if (document.getElementById('contact-suggestions').classList.contains('hidden')) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); highlightContact(contactIndex + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); highlightContact(contactIndex - 1); }
    else if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); chooseContact(contactIndex); }
    else if (event.key === 'Escape') hideContactSuggestions();
  });
  input.addEventListener('blur', () => {
    input.value = normalizeRecipientText(input.value);
    queueDraftSave(); refreshComposeAiContext();
  });
});
document.querySelectorAll('.recipient-book-button').forEach(button => button.addEventListener('click', () => openContactCenter(button.dataset.contactTarget)));
document.getElementById('contact-suggestions').addEventListener('mousedown', event => {
  const option = event.target.closest('.contact-option');
  if (option) { event.preventDefault(); chooseContact(Number(option.dataset.index)); }
});
document.addEventListener('mousedown', event => {
  if (!event.target.closest('.contact-input') && !event.target.closest('#contact-suggestions')) hideContactSuggestions();
});
document.getElementById('btn-save-draft').addEventListener('click', closeCompose);
document.getElementById('draft-state').addEventListener('click', () => saveCurrentDraft().catch(() => {}));
document.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && document.body.classList.contains('compose-open')) {
    event.preventDefault();
    if (!draftSession.switching) saveCurrentDraft({force:true}).catch(() => {});
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && document.body.classList.contains('compose-open') && !draftSession.switching) saveCurrentDraft().catch(() => {});
});
window.addEventListener('beforeunload', event => {
  if (document.body.classList.contains('compose-open') && !draftSession.canceled &&
      (draftNeedsSave() || draftSession.queued || draftSession.attachmentReads || draftSession.switching)) {
    event.preventDefault(); event.returnValue = '';
  }
});
window.mailaiPrepareExit = async () => {
  if (!document.body.classList.contains('compose-open')) return true;
  if (draftSession.busy || draftSession.switching || draftSession.attachmentReads) {
    toast(mailaiText('邮件或附件正在处理，请稍候再退出'), 'warn'); return false;
  }
  return closeCompose();
};
document.getElementById('btn-add-attachment').addEventListener('click', () => document.getElementById('compose-attachments-input').click());
document.getElementById('btn-insert-compose-image').addEventListener('click', () => { rememberComposeSelection(); document.getElementById('compose-image-input').click(); });
document.getElementById('compose-image-input').addEventListener('change', event => {
  insertComposeImage(event.target.files[0]).catch(err => toast(mailaiText('插入图片失败：') + mailaiSystemMessage(err.message), 'error'));
  event.target.value = '';
});
async function pasteDesktopAttachments(showEmpty = true) {
  const session = draftSession, accountId = composeAccountId;
  try {
    if (!window.pywebview?.api?.clipboard_attachments) {
      if (showEmpty) toast(mailaiText('请在写信窗口按 Ctrl+V / ⌘V 粘贴文件，或直接拖入'), 'info');
      return;
    }
    const items = await window.pywebview.api.clipboard_attachments();
    if (session !== draftSession || session.canceled || accountId !== composeAccountId) return;
    if (!items.length) { if (showEmpty) toast(mailaiText('请先在文件管理器中复制文件，再粘贴附件'), 'info'); return; }
    const files = items.map(item => new File([Uint8Array.from(atob(item.data_base64), c => c.charCodeAt(0))], item.filename, {type:item.content_type}));
    await addComposeAttachments(files);
  } catch (error) { toast(mailaiText('粘贴附件失败：') + mailaiSystemMessage(error.message), 'error'); }
}
const composeDropHost = document.querySelector('#compose-modal .compose-card');
composeDropHost.addEventListener('dragover', event => {
  if (![...(event.dataTransfer?.types || [])].includes('Files')) return;
  event.preventDefault();
  if (draftSession.followupController) { event.dataTransfer.dropEffect = 'none'; return; }
  event.dataTransfer.dropEffect = 'copy';
  composeDropHost.classList.add('attachment-drag-over');
});
composeDropHost.addEventListener('dragleave', event => {
  if (!composeDropHost.contains(event.relatedTarget)) composeDropHost.classList.remove('attachment-drag-over');
});
composeDropHost.addEventListener('drop', event => {
  composeDropHost.classList.remove('attachment-drag-over');
  if (!event.dataTransfer?.files?.length) return;
  event.preventDefault(); event.stopPropagation();
  if (draftSession.followupController) return;
  if ([...(event.dataTransfer.items || [])].some(item => item.webkitGetAsEntry?.()?.isDirectory)) return toast(mailaiText('请先将文件夹压缩后再添加'), 'warn');
  addComposeAttachments(event.dataTransfer.files).catch(error => toast(mailaiSystemMessage(error.message), 'error'));
});
composeDropHost.addEventListener('paste', event => {
  if (draftSession.followupController) return;
  const files = [...(event.clipboardData?.files || [])];
  if (!files.length) {
    if (!event.clipboardData?.getData('text/plain') && !event.clipboardData?.getData('text/html')) pasteDesktopAttachments(false);
    return;
  }
  event.preventDefault(); event.stopImmediatePropagation();
  addComposeAttachments(files).catch(error => toast(mailaiSystemMessage(error.message), 'error'));
}, true);
document.getElementById('btn-compose-preview').addEventListener('click', openComposePreview);
document.querySelectorAll('[data-close-compose-preview]').forEach(button => button.addEventListener('click', closeComposePreview));
document.getElementById('compose-signature-select').addEventListener('change', event => { renderComposeSignature(event.target.value); queueDraftSave(); });
document.getElementById('compose-attachments-input').addEventListener('change', event => {
  addComposeAttachments(event.target.files).catch(e => toast(mailaiText('读取附件失败：') + mailaiSystemMessage(e.message), 'error'));
  event.target.value = '';
});
document.getElementById('compose-attachments').addEventListener('click', async event => {
  const action = event.target.closest('[data-preview-compose-attachment], [data-open-compose-attachment]');
  if (action) {
    const session = draftSession, accountId = composeAccountId;
    const preview = action.hasAttribute('data-preview-compose-attachment');
    const index = Number(action.dataset.previewComposeAttachment ?? action.dataset.openComposeAttachment), item = composeAttachments[index];
    if (!item || action.disabled) return;
    if (session.busy || session.attachmentReads) return toast(mailaiText('请等待附件读取完成'), 'warn');
    try {
      action.disabled = true;
      await saveCurrentDraft({force:true});
      if (session !== draftSession || session.canceled || composeAttachments[index] !== item) return;
      const link = document.createElement('a');
      link.href = mailboxResourceUrl(`/api/drafts/${session.id}/attachments/${index}`, accountId);
      link.download = item.filename || mailaiText('附件');
      if (preview) window.openAttachmentPreview(link);
      else await openAttachmentWithApplication(link);
    } catch (error) { toast((preview ? mailaiText('预览失败：') : mailaiText('附件打开失败：')) + mailaiSystemMessage(error.message), 'error'); }
    finally { action.disabled = false; }
    return;
  }
  const button = event.target.closest('[data-remove-attachment]');
  if (!button) return;
  composeAttachments.splice(Number(button.dataset.removeAttachment), 1);
  renderComposeAttachments(); queueDraftSave();
});
document.getElementById('btn-discard-draft').addEventListener('click', async () => {
  const session = draftSession;
  if (session.busy || session.closing || session.switching || session.canceled) return;
  if ((session.id || draftHasContent(draftPayload())) && !(await mailaiAsk({get title() { return mailaiText('舍弃这封邮件？'); }, get message() { return mailaiText('已保存的本地草稿也会删除，无法撤销。'); }, get confirmText() { return mailaiText('舍弃草稿'); }, danger:true}))) return;
  if (session !== draftSession || session.busy || session.closing || session.switching || session.canceled) return;
  const accountId = session.accountId || composeAccountId;
  session.canceled = true;
  clearDraftSaveTimers();
  ++draftListRevision;
  try {
    await session.pending.catch(() => {});
    if (session.id) await api('/api/drafts/' + session.id, {accountId, method:'DELETE'});
    ++draftListRevision;
    if (activeMailAccount()?.id === accountId) savedDrafts = savedDrafts.filter(row => row.id !== session.id);
    if (session === draftSession) { currentDraftId = null; hideCompose(); }
    await refreshDraftList(accountId);
  } catch (e) { session.canceled = false; toast(mailaiText('舍弃草稿失败：') + mailaiSystemMessage(e.message), 'error'); }
});
async function submitComposeMail(payload, preflightConfirmed = false) {
  if (draftSession.sharedFiles?.some(item => item.state === 'failed')) { toast(mailaiText('有大附件上传失败，请先重试或移除后再发送'), 'warn'); return false; }
  if (draftSession.attachmentReads) { toast(mailaiText('附件正在读取，请稍候再发送'), 'warn'); return false; }
  if (draftSession.busy || draftSession.closing || draftSession.switching || draftSession.canceled) return false;
  let sent = false;
  payload.preflight_confirmed = preflightConfirmed;
  const btn = document.getElementById('btn-send-mail');
  const session = draftSession;
  const accountId = session.accountId || composeAccountId;
  const fingerprint = composePreflightFingerprint(payload);
  const saved = saveCurrentDraft({force:true});
  session.busy = true;
  clearDraftSaveTimers();
  setLoading(btn, true);
  try {
    await saved;
    await session.pending;
    if (session !== draftSession || session.canceled || composePreflightFingerprint() !== fingerprint) {
      throw new Error(mailaiText('保存期间邮件内容发生了变化，请重新检查后发送'));
    }
    payload.id = session.id;
    session.sendToken ||= crypto.randomUUID();
    payload.expected_revision = session.revision || null;
    const {writing_sample: _writingSample, ...envelope} = payload;
    const result = await api('/api/mail/outbox', {accountId, method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({...envelope, request_token:session.sendToken})});
    session.canceled = true;
    if (session === draftSession) { currentDraftId = null; clearComposePreflight(); hideCompose(); }
    const [sentList, draftList] = await Promise.all([api('/api/mail/sent', {accountId}), api('/api/drafts', {accountId})]);
    if (accountId === activeMailAccount()?.id) {
      sentMessages = sentList;
      globalThis.mailaiCases?.updateBadge(accountId);
      savedDrafts = draftList;
      updateSidebar();
      if (specialMailbox === 'sent' || specialMailbox === 'drafts') {
        if (window.mailaiMailboxStore?.supports()) await loadData({silent:true, requireFresh:true});
        else renderSpecialMailbox({silent:true});
      }
    }
    if (typeof showQueuedMail === 'function') showQueuedMail(result, accountId);
    sent = true;
  } catch (e) { toast(mailaiSystemMessage(e.message), 'error'); }
  finally { session.busy = false; setLoading(btn, false); }
  return sent;
}

document.getElementById('btn-send-mail').addEventListener('click', async () => {
  if (draftSession.followupController) return;
  if (draftSession.sharedFiles?.some(item => item.state === 'failed')) return toast(mailaiText('有大附件上传失败，请先重试或移除后再发送'), 'warn');
  if (draftSession.attachmentReads) return toast(mailaiText('附件正在读取，请稍候再发送'), 'warn');
  if (draftSession.busy || draftSession.closing || draftSession.switching || draftSession.canceled) return;
  const payload = draftPayload();
  if (!payload.to_addr && !payload.cc_addr && !payload.bcc_addr) return toast(mailaiText('请填写收件人'), 'warn');
  if (!composeMessageText()) return toast(composeContext.mode === 'forward' ? mailaiText('请填写转发说明') : (['reply','reply_all'].includes(composeContext.mode) ? mailaiText('请填写回复内容') : mailaiText('请填写邮件正文')), 'warn');
  const btn = document.getElementById('btn-send-mail');
  setLoading(btn, true, mailaiText('安全检查中…'));
  const preflight = await runMailPreflight(payload).catch(err => { toast(mailaiText('发送前检查失败：') + mailaiSystemMessage(err.message), 'error'); return null; });
  setLoading(btn, false);
  if (!preflight) return;
  if (composePreflightFingerprint() !== composePreflightFingerprint(payload)) {
    clearComposePreflight();
    toast(mailaiText('检查期间邮件内容发生了变化，请再次点击发送'), 'warn');
    return;
  }
  if (preflight.blockingIssues.length) {
    const riskPanel = document.getElementById('compose-preflight');
    riskPanel.setAttribute('tabindex', '-1');
    riskPanel.focus({preventScroll:true});
    toast(mailaiTemplate`请核对 ${preflight.blockingIssues.length} 项发送提醒`, 'warn');
    return;
  }
  await submitComposeMail(payload, false);
});

document.getElementById('compose-preflight').addEventListener('click', async event => {
  if (event.target.closest('[data-preflight-edit]')) {
    clearComposePreflight(true);
    composeMessageElement().focus();
    return;
  }
  const confirm = event.target.closest('[data-preflight-send]');
  if (!confirm || confirm.disabled || !composePreflightPending) return;
  if (composePreflightFingerprint() !== composePreflightPending.fingerprint) {
    clearComposePreflight();
    toast(mailaiText('邮件内容已有变化，请重新执行发送检查'), 'warn');
    return;
  }
  const payload = {...composePreflightPending.payload};
  confirm.disabled = true;
  mailaiBindUI(confirm, "textContent", () => (mailaiText('正在发送…')));
  const sent = await submitComposeMail(payload, true);
  if (!sent && document.body.classList.contains('compose-open')) {
    confirm.disabled = false;
    mailaiBindUI(confirm, "textContent", () => (mailaiText('仍要发送')));
  }
});
document.getElementById('btn-compose-ai').addEventListener('click', () => toggleComposeAiPanel());
document.getElementById('btn-close-compose-ai').addEventListener('click', () => toggleComposeAiPanel(false));
document.getElementById('compose-ai-instruction').addEventListener('input', refreshComposeAiContext);
document.getElementById('compose-ai-length').addEventListener('change', () => { draftSession.writingLengthTouched = true; });
document.addEventListener('mailai:language-changed', refreshComposeAiContext);
document.querySelector('.compose-ai-context-options').addEventListener('change', refreshComposeAiContext);
document.querySelector('.compose-ai-quick-actions').addEventListener('click', event => {
  const button = event.target.closest('[data-ai-compose]');
  if (button) aiCompose(button.dataset.aiCompose, button);
});
document.getElementById('btn-ai-generate').addEventListener('click', event => {
  const operation = ['reply','reply_all'].includes(composeContext.mode) ? 'reply' : (composeContext.mode === 'forward' ? 'forward' : 'draft');
  aiCompose(operation, event.currentTarget);
});
document.getElementById('btn-ai-regenerate').addEventListener('click', event => {
  const operation = ['reply','reply_all'].includes(composeContext.mode) ? 'reply' : (composeContext.mode === 'forward' ? 'forward' : 'draft');
  aiCompose(operation, event.currentTarget);
});
document.getElementById('btn-ai-adjust').addEventListener('click', () => {
  document.getElementById('compose-ai-instruction').focus({preventScroll:true});
  document.querySelector('#compose-ai-panel .compose-ai-scroll').scrollTo({top:0, behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
});
document.getElementById('btn-ai-append').addEventListener('click', () => applyComposeAiSuggestion('append'));
document.getElementById('btn-ai-replace').addEventListener('click', () => applyComposeAiSuggestion('replace'));
document.getElementById('btn-ai-replace-subject').addEventListener('click', () => applyComposeAiSuggestion('subject'));
document.querySelectorAll('.compose-toolbar [data-command]').forEach(btn => {
  btn.addEventListener('mousedown', event => { event.preventDefault(); rememberComposeSelection(); });
  btn.addEventListener('click', () => runComposeCommand(btn.dataset.command));
});
document.querySelectorAll('.compose-toolbar [data-format-command]').forEach(select => select.addEventListener('change', () => runComposeCommand(select.dataset.formatCommand, select.value)));
document.getElementById('compose-text-color').addEventListener('input', event => runComposeCommand('foreColor', event.target.value));
document.getElementById('compose-highlight-color').addEventListener('input', event => runComposeCommand('hiliteColor', event.target.value));
async function loadActionPolicy() {
  try {
    const policy = await api('/api/action_policy');
    document.getElementById('action-mode').value = policy.mode;
    document.querySelector('.policy-control')?.setAttribute('data-mode', policy.mode);
  } catch (e) {
    toast(mailaiText('加载处置策略失败：') + mailaiSystemMessage(e.message), 'error');
  }
}

document.getElementById('action-mode').addEventListener('change', async (e) => {
  const mode = e.target.value;
  document.querySelector('.policy-control')?.setAttribute('data-mode', mode);
  try {
    await api('/api/action_policy?mode=' + encodeURIComponent(mode), { method: 'POST' });
    const labels = { get observe() { return mailaiText('仅观察'); }, get review() { return mailaiText('人工确认'); }, get auto() { return mailaiText('自动处置'); } };
    toast(mailaiText('处置模式已切换为：') + labels[mode], 'success');
  } catch (err) {
    toast(mailaiText('切换失败：') + mailaiSystemMessage(err.message), 'error');
    loadActionPolicy();
  }
});

document.getElementById('btn-rollback-auto').addEventListener('click', async () => {
  if (!window.confirm(mailaiText('将恢复最近 10 封仍在隔离区或垃圾箱中的自动处置邮件，是否继续？'))) return;
  try {
    const result = await api('/api/actions/rollback-recent?limit=10', { method: 'POST' });
    toast(mailaiTemplate`已回滚 ${result.restored} 封${result.failed ? mailaiTemplate`，失败 ${result.failed} 封` : ''}`);
    await Promise.all([loadData(), loadDashboard(_dashboardDays)]);
  } catch (e) {
    toast(mailaiText('回滚失败：') + mailaiSystemMessage(e.message), 'error');
  }
});

let assistantAlertTimer = null;
function setAppPreloaderCopy(key, fallback, hintKey, hintFallback) {
  const preloader = document.getElementById('app-preloader');
  if (!preloader || preloader.dataset.handoff === 'running') return;
  const title = preloader.querySelector('.preloader-status span');
  const hint = preloader.querySelector('.preloader-status small');
  if (title) { title.dataset.i18n = key; mailaiBindUI(title, "textContent", () => (mailaiT(key) || fallback)); }
  if (hint) { hint.dataset.i18n = hintKey; mailaiBindUI(hint, "textContent", () => (mailaiT(hintKey) || hintFallback)); }
}
const initialLoad = loadSystemConfig().then(async cfg => {
  if (!cfg.mail?.logged_in) {
    setAppPreloaderCopy('app.preloaderConnect', mailaiText('正在准备邮箱连接'),
      'app.preloaderConnectHint', mailaiText('连接邮箱后，小邮会开始接收邮件'));
    const overlay = document.getElementById('onboarding-overlay');
    document.getElementById('onboarding-host').value = cfg.mail?.host || '';
    document.getElementById('onboarding-port').value = cfg.mail?.port || 993;
    document.getElementById('onboarding-smtp-host').value = cfg.smtp?.host || '';
    document.getElementById('onboarding-smtp-port').value = cfg.smtp?.port || 465;
    const manageAccounts = document.getElementById('onboarding-manage-accounts');
    const savedCount = (cfg.accounts || []).length;
    manageAccounts.classList.toggle('hidden', savedCount === 0);
    mailaiBindUI(manageAccounts, "textContent", () => (savedCount ? mailaiTemplate`管理已保存账号（${savedCount}）` : mailaiText('管理已保存账号')));
    overlay.classList.remove('hidden');
    window.mailOnboarding?.disconnected(cfg);
    return;
  }
  setAppPreloaderCopy('app.preloaderLoading', mailaiText('正在载入邮箱数据'),
    'app.preloaderLoadingHint', mailaiText('小邮正在完成邮件初始化'));
  void Promise.allSettled([loadMailboxFolders(), loadActionPolicy(), loadAssistantAlerts(), loadSignatures()]);
  await loadData();
  startMailboxAutoRefresh();
  window.mailOnboarding?.connected(false);
  api('/api/mail/send-capability').then(cap => { sendCapability = cap; }).catch(() => {});
  if (!assistantPollTimer) assistantPollTimer = setInterval(loadAssistantAlerts, 60000);
}).catch(() => {});

document.getElementById('onboarding-manage-accounts')?.addEventListener('click', () => {
  document.getElementById('onboarding-overlay').classList.add('hidden');
  showSystemView('account');
});

document.getElementById('onboarding-form').addEventListener('submit', async e => {
  e.preventDefault();
  const button = document.getElementById('onboarding-submit');
  if (button.disabled) return;
  const error = document.getElementById('onboarding-error');
  error.classList.add('hidden');
  button.disabled = true;
  mailaiBindUI(button.querySelector('span'), "textContent", () => (mailaiText('正在验证邮箱…')));
  window.mailaiMailLogin?.connectionPending('onboarding', true);
  const payload = {
    host: document.getElementById('onboarding-host').value.trim(),
    port: Number(document.getElementById('onboarding-port').value),
    user: document.getElementById('onboarding-user').value.trim(),
    password: document.getElementById('onboarding-password').value,
    ssl: true,
    verify_ssl: document.getElementById('onboarding-verify-ssl').checked,
    smtp_host: document.getElementById('onboarding-smtp-host').value.trim(),
    smtp_port: Number(document.getElementById('onboarding-smtp-port').value),
    smtp_ssl: document.getElementById('onboarding-smtp-ssl').checked,
    smtp_starttls: document.getElementById('onboarding-smtp-starttls').checked,
    smtp_verify_ssl: document.getElementById('onboarding-verify-ssl').checked,
  };
  try {
    const connectionResult = await api('/api/system/mail/login', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)});
    if (connectionResult.credential_warning) toast(connectionResult.credential_warning, 'warn');
    if (connectionResult.smtp_warning) toast(connectionResult.smtp_warning, 'warn');
    document.getElementById('onboarding-overlay').classList.add('hidden');
    await loadSystemConfig();
    void Promise.allSettled([loadMailboxFolders(), loadActionPolicy(), loadAssistantAlerts()]);
    await loadData();
    startMailboxAutoRefresh();
    if (!assistantPollTimer) assistantPollTimer = setInterval(loadAssistantAlerts, 60000);
    monitorMailboxLogin(connectionResult);
    document.getElementById('onboarding-password').value = '';
    window.mailOnboarding?.connected(true);
  } catch (err) {
    mailaiBindUI(error, "textContent", () => (mailaiSystemMessage(err.message) || mailaiText('连接失败，请检查账号、授权码和服务器设置')));
    error.classList.remove('hidden');
  } finally {
    window.mailaiMailLogin?.connectionPending('onboarding', false);
    button.disabled = false;
    mailaiBindUI(button.querySelector('span'), "textContent", () => (mailaiText('连接邮箱')));
  }
});

let providerLookupTimer;
async function discoverMailProvider(email, prefix) {
  if (!email.includes('@')) return;
  if (window.mailaiMailLogin?.manualServers(prefix)) return;
  const input = document.getElementById(`${prefix}-user`);
  const selection = window.mailaiMailLogin?.selection(prefix) || '';
  try {
    const profile = window.mailaiMailLogin?.profile(prefix) || await api(`/api/system/mail/discover?email=${encodeURIComponent(email)}`);
    if (input.value.trim() !== email || (window.mailaiMailLogin?.selection(prefix) || '') !== selection || window.mailaiMailLogin?.manualServers(prefix)) return;
    document.getElementById(`${prefix}-host`).value = profile.imap_host;
    document.getElementById(`${prefix}-port`).value = profile.imap_port;
    document.getElementById(`${prefix}-smtp-host`).value = profile.smtp_host;
    document.getElementById(`${prefix}-smtp-port`).value = profile.smtp_port;
    const smtpSsl = document.getElementById(`${prefix}-smtp-ssl`);
    const smtpStarttls = document.getElementById(`${prefix}-smtp-starttls`);
    if (smtpSsl) smtpSsl.checked = profile.smtp_ssl;
    if (smtpStarttls) smtpStarttls.checked = profile.smtp_starttls;
    const hint = document.getElementById(`${prefix}-provider-hint`);
    mailaiBindUI(hint, "textContent", () => (profile.detected
      ? mailaiTemplate`已识别为 ${profile.provider} · 将同时验证收件与发件服务`
      : mailaiText('未收录该服务商，已按域名推测服务器；连接失败时可展开高级设置修改')));
    hint.classList.toggle('manual', !profile.detected);
  } catch (_) {}
}

['onboarding', 'mail'].forEach(prefix => {
  document.getElementById(`${prefix}-user`).addEventListener('input', event => {
    clearTimeout(providerLookupTimer);
    providerLookupTimer = setTimeout(() => discoverMailProvider(event.target.value.trim(), prefix), 260);
  });
});

// macOS 可强制常驻原生滚动槽；三栏改用不受系统设置影响的悬浮圆角指示器。
const MAIN_SCROLL_SELECTOR = '.sidebar, .email-list, .reading-pane';
const scrollIndicators = new WeakMap();
const scrollTimers = new WeakMap();

function ensureScrollIndicator(target) {
  let indicator = scrollIndicators.get(target);
  if (indicator) return indicator;
  indicator = document.createElement('span');
  indicator.className = 'mailai-scroll-indicator';
  indicator.setAttribute('aria-hidden', 'true');
  indicator.innerHTML = '<i></i>';
  document.body.appendChild(indicator);
  scrollIndicators.set(target, indicator);
  return indicator;
}

function syncScrollIndicator(target) {
  const indicator = ensureScrollIndicator(target);
  const rect = target.getBoundingClientRect();
  const overflow = target.scrollHeight - target.clientHeight;
  const inset = window.innerWidth <= 760 ? 9 : 13;
  const trackHeight = Math.max(0, rect.height - inset * 2);
  if (overflow <= 1 || trackHeight < 34 || rect.width <= 0 || rect.height <= 0) {
    indicator.hidden = true;
    indicator.classList.remove('is-visible');
    return;
  }
  indicator.hidden = false;
  // Fixed elements inherit body zoom in newer engines, while older native
  // WebKit reports them in unscaled coordinates. Measure the overlay itself
  // so positions, width and thumb travel use the same coordinate space.
  const cssWidth = Number.parseFloat(getComputedStyle(indicator).width);
  const zoom = indicator.getBoundingClientRect().width / cssWidth || 1;
  indicator.style.width = `${(window.innerWidth <= 760 ? 4 : 5) / zoom}px`;
  indicator.style.left = `${(rect.right - (window.innerWidth <= 760 ? 7 : 9)) / zoom}px`;
  indicator.style.top = `${(rect.top + inset) / zoom}px`;
  indicator.style.height = `${trackHeight / zoom}px`;
  const thumb = indicator.firstElementChild;
  const thumbHeight = Math.min(trackHeight, Math.max(34, trackHeight * target.clientHeight / target.scrollHeight));
  const travel = trackHeight - thumbHeight;
  const offset = travel * Math.min(1, Math.max(0, target.scrollTop / overflow));
  thumb.style.height = `${thumbHeight / zoom}px`;
  thumb.style.transform = `translateY(${offset / zoom}px)`;
}

function showScrollIndicator(target) {
  syncScrollIndicator(target);
  const indicator = scrollIndicators.get(target);
  if (!indicator || indicator.hidden) return;
  indicator.classList.add('is-visible');
  clearTimeout(scrollTimers.get(target));
  scrollTimers.set(target, setTimeout(() => {
    indicator.classList.remove('is-visible');
    scrollTimers.delete(target);
  }, 520));
}

function initMainScrollIndicators() {
  const targets = [...document.querySelectorAll(MAIN_SCROLL_SELECTOR)];
  targets.forEach(target => {
    syncScrollIndicator(target);
    target.addEventListener('scroll', () => showScrollIndicator(target), {passive:true});
  });
  const syncAll = () => targets.forEach(syncScrollIndicator);
  let scrollIndicatorFrame = 0;
  const scheduleScrollIndicators = () => {
    if (scrollIndicatorFrame) return;
    // Defer floating indicator geometry outside ResizeObserver delivery to avoid WebKit layout loops.
    scrollIndicatorFrame = requestAnimationFrame(() => {
      scrollIndicatorFrame = 0;
      syncAll();
    });
  };
  window.addEventListener('resize', syncAll, {passive:true});
  if ('ResizeObserver' in window) {
    const observer = new ResizeObserver(scheduleScrollIndicators);
    targets.forEach(target => observer.observe(target));
  }
}

initMainScrollIndicators();

function hideAppPreloader() {
  const preloader = document.getElementById('app-preloader');
  if (!preloader || preloader.dataset.handoff === 'running' || preloader.classList.contains('leaving')) return;
  const source = preloader.querySelector('.preloader-companion');
  const target = document.querySelector('#assistant-orb .companion-art');
  const sourceBrand = preloader.querySelector('.preloader-brand');
  const targetBrand = document.querySelector('.topbar .brand');
  const onboarding = document.getElementById('onboarding-overlay');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const reducedMotion = reduce.matches || document.hidden || document.body.matches('.companion-still,.companion-paused');
  const introRemaining = Number(preloader.dataset.introUntil || 0) - performance.now();
  if (!reducedMotion && introRemaining > 0) {
    if (!preloader._introTimer) {
      preloader._introTimer = setTimeout(() => {
        preloader._introTimer = null;
        hideAppPreloader();
      }, introRemaining + 16);
    }
    return;
  }
  clearTimeout(preloader._introTimer);
  const animations = [];
  let routeFrame = 0;
  const duration = reducedMotion ? 180 : 2220;
  preloader.style.setProperty('--handoff-duration', duration + 'ms');
  preloader.dataset.handoff = 'running';
  // Confirm that the workspace is ready, not that remote mail sync succeeded.
  preloader.classList.add('completion-confirmed');
  // The completed folded mark docks into the live header using measured
  // geometry, including native insets, font zoom and resizable mail panes.
  const entrance = preloader.querySelector('.brand-entrance');
  const logo = targetBrand?.querySelector('[data-brand-mark]');
  if (!reducedMotion && entrance && logo && onboarding?.classList.contains('hidden')) {
    const from = entrance.getBoundingClientRect(), to = logo.getBoundingClientRect();
    if (from.width && to.width) {
      preloader.classList.add('brand-docking');
      const zoom = Number(getComputedStyle(document.body).zoom) || 1;
      const dx = (to.left + to.width/2 - from.left - from.width/2)/zoom;
      const dy = (to.top + to.height/2 - from.top - from.height/2)/zoom;
      animations.push(entrance.animate([
        {transform:'translateX(-50%) translate3d(0,0,0) scale(1)',opacity:1,filter:'none'},
        {transform:`translateX(-50%) translate3d(${dx}px,${dy}px,0) scale(${to.width/from.width})`,opacity:1,filter:'none',offset:.8},
        {transform:`translateX(-50%) translate3d(${dx}px,${dy}px,0) scale(${to.width/from.width})`,opacity:0,filter:'none'},
      ], {duration:1100,easing:'cubic-bezier(.42,0,.22,1)',fill:'both'}));
    }
  }
  const readyLabel = preloader.querySelector('.preloader-status span');
  const readyHint = preloader.querySelector('.preloader-status small');
  if (readyLabel) {
    readyLabel.removeAttribute('data-i18n');
    mailaiBindUI(readyLabel, "textContent", () => (document.documentElement.lang.startsWith('en') ? 'Workspace ready' : mailaiText('工作台已就绪')));
  }
  if (readyHint) {
    readyHint.removeAttribute('data-i18n');
    mailaiBindUI(readyHint, "textContent", () => (document.documentElement.lang.startsWith('en') ? 'Welcome to MailAI' : mailaiText('欢迎使用 MailAI')));
  }
  // One continuous contour becomes the reading pane's lower edge. Interpolate
  // SVG coordinates directly: CSS path interpolation is not uniform in WebKit.
  // Keep the ground under both feet until push-off.
  const lift = .16;
  const route = preloader.querySelector('.preloader-route');
  const routeSvg = route?.querySelector('svg');
  const routePath = route?.querySelector('path');
  const readingPane = document.querySelector('.layout > .reading-pane');
  if (!reducedMotion && routePath && routeSvg && readingPane && onboarding?.classList.contains('hidden')) {
    const lane = routeSvg.getBoundingClientRect();
    const pane = readingPane.getBoundingClientRect();
    if (lane.width > 0 && pane.width > 0 && pane.height > 0) {
      const zoom = Number(getComputedStyle(document.body).zoom) || 1;
      const x = value => (value - lane.left) / lane.width * 1000;
      const left = x(pane.left + 1), right = x(pane.right - 1);
      const radius = Math.min((parseFloat(getComputedStyle(readingPane).borderBottomLeftRadius) || 0) * zoom, pane.width / 4);
      const r = radius / lane.width * 1000;
      const targetD = `M${left} 38H${left}C${left} 52 ${left+r*.42} 62 ${left+r} 62H${right-r}C${right-r*.42} 62 ${right} 52 ${right} 38H${right}`;
      const sourceD = routePath.getAttribute('d');
      const numbers = /-?\d*\.?\d+/g;
      const from = sourceD.match(numbers).map(Number);
      const to = targetD.match(numbers).map(Number);
      if (from.length === to.length) {
        const delay = duration*lift;
        const started = performance.now() + delay;
        const draw = now => {
          if (now < started) { routeFrame = requestAnimationFrame(draw); return; }
          const t = Math.min(1, (now-started)/(1100-delay));
          const eased = t*t*(3-2*t);
          let index = 0;
          routePath.setAttribute('d', sourceD.replace(numbers, () => {
            const i = index++;
            return (from[i] + (to[i]-from[i])*eased).toFixed(3);
          }));
          if (t < 1 && preloader.isConnected) routeFrame = requestAnimationFrame(draw);
        };
        routeFrame = requestAnimationFrame(draw);
        const dy = (pane.bottom - 1 - (lane.top + lane.height * 62/80)) / zoom;
        animations.push(route.animate([
          {transform:'translate3d(0,0,0)'},
          {transform:`translate3d(0,${dy}px,0)`},
        ], {delay,duration:1100-delay,easing:'cubic-bezier(.42,0,.22,1)',fill:'both'}));
        animations.push(route.animate([
          {opacity:1},{opacity:.72,offset:.5},{opacity:.36,offset:.8},{opacity:0},
        ], {duration:1550,easing:'linear',fill:'both'}));
      }
    }
  }
  if (!reducedMotion && source && target && onboarding?.classList.contains('hidden')) {
    preloader.tossCompanion?.(source,target,duration,animations,lift);
  }
  if (!reducedMotion && sourceBrand && targetBrand && onboarding?.classList.contains('hidden')) {
    const zoom = Number(getComputedStyle(document.body).zoom) || 1;
    // Match each element instead of scaling the whole lockup: the workspace
    // has its own icon size, text baseline and responsive subtitle visibility.
    for (const selector of ['[data-brand-mark]','strong','small']) {
      const start = sourceBrand.querySelector(selector);
      const end = targetBrand.querySelector(selector);
      if (!start || !end) continue;
      const from = start.getBoundingClientRect();
      const to = end.getBoundingClientRect();
      if (!from.width || !to.width) continue;
      start.style.transformOrigin = '0 0';
      animations.push(start.animate([
        {transform:'translate3d(0,0,0) scale(1,1)'},
        {transform:`translate3d(${(to.left-from.left)/zoom}px,${(to.top-from.top)/zoom}px,0) scale(${to.width/from.width},${to.height/from.height})`},
      ], {duration:1100,easing:'cubic-bezier(.42,0,.22,1)',fill:'both'}));
    }
    animations.push(sourceBrand.animate([
      {opacity:1},{opacity:1,offset:1100/duration},{opacity:0,offset:1300/duration},{opacity:0},
    ], {duration,fill:'both'}));
    animations.push(targetBrand.animate([
      {opacity:0}, {opacity:0,offset:1100/duration}, {opacity:1,offset:1300/duration}, {opacity:1},
    ], {duration,easing:'linear',fill:'both'}));
  }
  const leaveFrame = requestAnimationFrame(() => preloader.classList.add('leaving'));
  const finish = () => {
    clearTimeout(timer);
    cancelAnimationFrame(leaveFrame);
    cancelAnimationFrame(routeFrame);
    state.disconnect();
    reduce.removeEventListener('change',finish);
    window.removeEventListener('resize',finish);
    document.removeEventListener('visibilitychange',finish);
    preloader.remove();
    animations.forEach(animation => animation.cancel());
  };
  // A saved destination becomes stale on resize or drag. Yield immediately to
  // the real button, also when the window is hidden or motion is turned off.
  const state = new MutationObserver(() => {
    if (document.body.matches('.companion-still,.companion-paused,.companion-dragging,.assistant-visible')) finish();
  });
  const timer = setTimeout(finish,duration + 40);
  if (!reducedMotion) {
    state.observe(document.body,{attributes:true,attributeFilter:['class']});
    reduce.addEventListener('change',finish);
    window.addEventListener('resize',finish);
    document.addEventListener('visibilitychange',finish);
  }
}

// ===== 三栏宽度拖拽与本地记忆 =====
// 三栏宽度拖拽与本地记忆已模块化拆分至 pane-resizers.js

Promise.all([
  initialLoad,
  new Promise(resolve => setTimeout(resolve, 950)),
]).then(hideAppPreloader);
// 网络异常时也必须允许用户进入界面查看错误提示。
setTimeout(hideAppPreloader, 6000);
setTimeout(() => {
  // Check on every application start so Settings can show the installed
  // version's release notes immediately after an upgrade.
  checkForAppUpdate(false);
}, 1800);
setTimeout(showInterruptedAppUpdateOutcome, 1200);
// Users who keep the app running for weeks would otherwise never hear about
// new releases: re-check once a day. The backend's 30-minute cache keeps
// this from ever hitting GitHub more than once per check, and a silent
// (non-manual) check only surfaces a dialog when an update is available.
setInterval(() => checkForAppUpdate(false), 24 * 60 * 60 * 1000);
(async () => {
  try {
    const st = await api('/api/fetch_status');
    if (st.running) startFetchMonitor();
  } catch (e) {
    // ignore
  }
})();

// Recovery actions stay in the view that owns the operation.
document.getElementById('compose-ai-undo').addEventListener('click', () => window.undoComposeAiEdit?.());
document.getElementById('compose-ai-retry').addEventListener('click', () => draftSession.aiRetry?.());
document.getElementById('search-retry').addEventListener('click', () => runGlobalSearch());
document.getElementById('email-list').addEventListener('click', async event => {
  if (event.target.closest('[data-mailbox-retry]')) {
    const revision = ++mailboxNavigationRevision;
    beginMailboxTransition(revision, document.getElementById('list-title').textContent || mailaiText('邮件列表'));
    let loaded = await loadData();
    if (loaded === null && revision === mailboxNavigationRevision) loaded = await loadData();
    if (loaded !== true && revision === mailboxNavigationRevision) showMailboxLoadFailure();
    finishMailboxTransition(revision);
    return;
  }
  const action = event.target.closest('[data-search-recover]')?.dataset.searchRecover;
  if (!action) return;
  if (action === 'assistant') { startSearchInAssistant(); return; }
  if (action === 'edit') { const input=document.getElementById('global-search');input.focus();input.select();return; }
  if (action === 'retry') { runGlobalSearch(); return; }
  const query = currentFilter.search;
  currentFilter = {...currentFilter, verdict:'', category:'', days:9999, priority:'', domain:'', attachments:false, unread:false};
  setSegmentedFilter('filter-days', '9999'); setSegmentedFilter('filter-priority', '');
  document.getElementById('filter-domain').value = '';
  document.getElementById('filter-attachments').checked = false;
  document.getElementById('filter-unread').checked = false;
  if (action === 'broaden') { specialMailbox = ''; currentServerFolder = ''; currentFilter.status = ''; updateActiveNav(); }
  document.getElementById('global-search').value = action === 'broaden' ? query : '';
  currentFilter.search = document.getElementById('global-search').value;
  const revision = advanceMailSearchRevision(); clearTimeout(globalSearchTimer); searchResults = null;
  try { await loadData(); if (revision === searchRevision) runGlobalSearch(); } catch (error) { if (revision === searchRevision) toast(mailaiTemplate`加载邮件失败：${mailaiSystemMessage(error.message)}`, 'error'); }
});

// A single Escape closes only the innermost writing layer, never the draft.
document.addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key !== 'Escape' || !document.body.classList.contains('compose-open') || document.querySelector('dialog[open]')) return;
  const visible = id => { const node = document.getElementById(id); return node && !node.classList.contains('hidden'); };
  let close = null;
  let focus = null;
  if (visible('contact-suggestions')) { close = hideContactSuggestions; focus = contactInput; }
  else if (visible('compose-preflight')) { close = () => clearComposePreflight(true); focus = composeMessageElement(); }
  else if (visible('compose-preview-modal')) { close = closeComposePreview; focus = document.getElementById('btn-compose-preview'); }
  else if (visible('share-link-dialog')) { close = closeShareLinkDialog; focus = document.getElementById('btn-share-link'); }
  else if (visible('signature-manager')) { close = closeSignatureManager; focus = document.getElementById('btn-manage-signatures'); }
  else if (visible('compose-ai-panel')) { close = () => toggleComposeAiPanel(false); }
  else if (!document.getElementById('compose-format-tools').hidden) {
    focus = document.getElementById('btn-compose-format');
    close = () => focus.click();
  }
  if (!close) return;
  event.preventDefault(); event.stopImmediatePropagation();
  close();
  if (focus?.getClientRects().length) focus.focus({preventScroll:true});
  else if (!document.getElementById('compose-modal').contains(document.activeElement) || !document.activeElement.getClientRects().length) composeMessageElement().focus({preventScroll:true});
}, true);
