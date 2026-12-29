// A presentation preference only: filtering, selection and reading share the existing list.
// Keep one snapshot of the open row while the unread query stops returning it.
let unreadReadingRow = null;

function mailListItem(id, accountId = '') {
  const owner = accountId ? `[data-account-id="${CSS.escape(accountId)}"]` : '';
  return document.querySelector(`#email-list .email-item[data-id="${CSS.escape(String(id))}"]${owner}`);
}

function paintEmailReadState(listItem, isRead, interactive = false) {
  if (!listItem || listItem.dataset.readState === 'not-applicable') return;
  const state = isRead ? 'read' : 'unread';
  if (listItem.dataset.readState === state) return;
  listItem.dataset.readState = state;
  listItem.classList.toggle('unread', !isRead);
  const marker = listItem.querySelector('.unread-marker');
  if (isRead) marker?.remove();
  else if (!marker) {
    listItem.querySelector('.email-sender')?.insertAdjacentHTML(
      'afterbegin', "<span class=\"unread-marker\" title=\"未读邮件\" aria-label=\"未读\" data-i18n-title=\"ui.ef3356ba548c\" data-i18n-aria=\"ui.4d0680f9efae\"></span>"
    );
  }
  if (interactive && !window.mailaiMotion?.reduce()) {
    const sender = listItem.querySelector('.sender-name');
    window.mailaiMotion?.play(sender, 'read', [
      {translate:(isRead ? 10 : -10)+'px 0', opacity:.74}, {translate:'0 0', opacity:1}
    ]);
    if (!isRead) window.mailaiMotion?.check(listItem.querySelector('.unread-marker'));
  }
}

function syncRenderedReadStates(container, emails) {
  const states = new Map();
  for (const row of emails) {
    if (!row._kind && row.direction !== 'outgoing') states.set(`${row._account_id || ''}:${row.id}`, Boolean(row.is_read));
  }
  for (const item of container.querySelectorAll('.email-item')) {
    const state = states.get(`${item.dataset.accountId || ''}:${item.dataset.id}`);
    if (state !== undefined) paintEmailReadState(item, state);
  }
}

function unreadReadingScope() {
  const {sort, ...filters} = currentFilter;
  return JSON.stringify([mailboxNavigationRevision, unifiedMailbox, currentServerFolder,
    unifiedMailbox ? '' : activeMailAccount()?.id, filters, window.mailaiProductivityQuery?.()]);
}

function retainedUnreadReading() {
  return currentFilter.unread && unreadReadingRow?.row.id === selectedEmailId &&
    unreadReadingRow.scope === unreadReadingScope() ? unreadReadingRow : null;
}

function updateUnreadReadingSelection(row, accountId, selectionChanged) {
  if (currentFilter.unread && row && !row.is_read && !row._kind && row.direction !== 'outgoing') {
    unreadReadingRow = {row:{...row}, accountId, scope:unreadReadingScope()};
  } else if (selectionChanged) {
    unreadReadingRow = null;
  }
}

function updateUnreadReadingState(id, accountId, isRead) {
  if (unreadReadingRow?.accountId === accountId && Number(unreadReadingRow.row.id) === Number(id)) {
    unreadReadingRow.row.is_read = isRead ? 1 : 0;
  }
}

function resolveUnreadReadingRow(list) {
  const reading = retainedUnreadReading();
  if (!reading) return null;
  const currentRow = list.find(row => Number(row.id) === Number(reading.row.id) &&
    (!unifiedMailbox || row._account_id === reading.accountId));
  if (currentRow) return currentRow;
  // A failed Seen update can restore the unread state after a refresh dropped the row.
  if (!reading.row.is_read) list.push(reading.row);
  return reading.row;
}

// Plain searches finish with the full result set. Paged assistant projections
// stay in server order because their remaining rows may never be fetched.
let mailboxSortBeforeSearch='date-desc';
function syncSubjectSort() {
  const select=document.getElementById('list-sort');
  const supported=currentFilter.search && !specialMailbox && !mailSearchState.projection;
  const option=select.querySelector('[value="subject-first"]');
  if(supported && currentFilter.sort!=='subject-first')mailboxSortBeforeSearch=currentFilter.sort;
  if(supported && !option){
    const item=document.createElement('option');
    item.value='subject-first';
    mailaiBindUI(item,'textContent',()=>mailaiText('主题匹配优先'));
    select.append(item);
  }else if(!supported){
    if(currentFilter.sort==='subject-first')currentFilter.sort=mailboxSortBeforeSearch;
    if(option){option.remove();select.value=currentFilter.sort;}
  }
}

function subjectMatch(row) {
  return row.search_match?.field==='subject' ||
    (row.subject||'').toLowerCase().includes(currentFilter.search.trim().toLowerCase());
}

function groupMailListRows(emails, retainedRead) {
  const grouped = window.mailaiProductivityList?.(emails) || emails;
  if (retainedRead && !grouped.some(row => row.id === retainedRead.id && row._account_id === retainedRead._account_id)) {
    grouped.splice(emails.indexOf(retainedRead), 0, retainedRead);
  }
  return window.mailaiInbox?.group(grouped, retainedRead) || grouped;
}

// Share DOM nodes only within the same mailbox, presentation and date.
const mailRowPaint = new WeakMap();
let renderedMailContext = '';

// Sender information, snippets and labels can all change the natural height.
// Read the content box once, without forcing layout in the paging handler.
let mailRowMeasurement = 0;
const mailRowSizes = typeof ResizeObserver === 'function' &&
  globalThis.CSS?.supports?.('contain-intrinsic-block-size', 'auto 1px')
  ? new ResizeObserver(entries => {
    const revision = mailRowMeasurement;
    for (const {target} of entries) mailRowSizes.unobserve(target);
    // Applying containment during ResizeObserver delivery can invalidate
    // ancestor measurements in the same layout pass.
    requestAnimationFrame(() => {
      if (revision !== mailRowMeasurement) return;
      for (const {target, contentRect} of entries) {
        if (!target.isConnected || !contentRect.height) continue;
        target.style.containIntrinsicBlockSize = `auto ${contentRect.height}px`;
        target.classList.add('measured-mail-row');
      }
    });
  }) : null;

function measureMailRows(container, reset = false) {
  if (!mailRowSizes) return;
  mailRowMeasurement++;
  mailRowSizes.disconnect();
  if (!container.classList.contains('large-mail-list')) return;
  for (const row of container.querySelectorAll(reset ? '.email-item' : '.email-item:not(.measured-mail-row)')) {
    if (reset) row.classList.remove('measured-mail-row');
    mailRowSizes.observe(row);
  }
}

function mailListSnapshot(emails, visible) {
  const context = JSON.stringify([
    currentI18nLanguage(), document.body.dataset.mailListView, currentFilter.sort,
    currentFilter.status, currentServerFolder, specialMailbox, currentFilter.search,
    unifiedMailbox, unifiedMailbox ? _systemConfig?.accounts?.map(account => account.user) : activeMailAccount()?.id,
    new Date().toDateString(),
  ]);
  const rows = new Map();
  for (const e of visible) {
    rows.set(e, JSON.stringify([
      e.id, e._account_id, e._account_user, e._kind, e.status, e.direction,
      e.is_favorite, e.is_starred, e.score, e.verdict, e.feedback, e.reviewed,
      e.pending_action, e.pending_error, e.recommended_status, e.counterpart_name,
      e.counterpart_addr, e.counterpart_count, e.from_name, e.from_addr, e.to_addr, e.cc_addr, e.bcc_addr, e.date,
      e.subject, e.summary, e.snippet, e.category, e.priority, e.tags || [],
      e.handle_state, e.snoozed_until, e.followup_at, e.focus_override, e._conversationCount,
      e.outbox_token, e.due_at, e.scheduled, e._linked?.key, e._linked?.expanded, e._linked?.anchorDate, globalThis.mailaiInbox?.superseded(e), e.is_local_archive, e.arrival_kind,
      (e.attachments || []).length,
      e.created_at, e.search_match, e.recipient_names,
    ]));
  }
  const signature = JSON.stringify([context, mailRenderLimit, emails.length, [...selectedMailIds].sort((a,b)=>a-b)]) +
    [...rows.values()].join('');
  return {context, rows, signature};
}

// Compare a bounded set of identities only on a real repaint. Keep scrolling,
// infinite paging, background refresh and bulk operations free of per-row effects.
let lastMailView;
function paintMailChange(container, snapshot) {
  const view = JSON.stringify([snapshot.context, currentFilter, window.mailaiProductivityQuery?.()?.workflow]);
  const previous = lastMailView;
  const keys = [];
  for (const item of snapshot.rows.keys()) {
    if (keys.length === 240) break;
    keys.push([item._account_id || '', String(item.id)]);
  }
  lastMailView = {view, keys};
  const motion = window.mailaiMotion;
  if (!previous || !motion || motion.reduce()) return;
  if (view !== previous.view) {
    motion.change(container, 'mailbox');
    return;
  }
  if (Math.abs(keys.length - previous.keys.length) > 1 || !keys.length || !previous.keys.length) return;
  const same = (a,b) => a && b && a[0] === b[0] && a[1] === b[1];
  const i = keys.findIndex((key,index) => !same(key, previous.keys[index]));
  if (i < 0) return;
  const inserted = same(keys[i+1], previous.keys[i]) || !previous.keys[i];
  if (!inserted && !same(keys[i], previous.keys[i+1])) return;
  if (container.scrollTop > 0 && i === 0) return;
  const [account,id] = keys[i];
  const row = mailListItem(id, account);
  if (!row) return;
  if (inserted) motion.play(row, 'insert', [{opacity:.35}, {opacity:1}], 190);
  // Limit movement to nearby rows. Leave the selected glass plate in place.
  let next = inserted ? row.nextElementSibling : row;
  for (let n = 0; n < 8 && next?.matches('.email-item'); n++, next = next.nextElementSibling) {
    if (!next.matches('.selected,.bulk-selected') && !next.contains(document.activeElement)) {
      motion.play(next, 'settle', [{translate:'0 '+(inserted ? -8 : 8)+'px', opacity:.8}, {translate:'0 0', opacity:1}], 160);
    }
  }
}

// Keep unchanged rows attached. Insert each contiguous run of new rows in
// one operation so that advancing the five-page window only paints one page.
function updateMailGroup(group, items, rows) {
  const old = new Map();
  const wanted = new Set(items.map(item => rows.get(item)));
  for (const node of group.querySelectorAll('.email-item')) {
    const key = mailRowPaint.get(node);
    if (wanted.has(key)) old.set(key, node);
    else node.remove();
  }
  let cursor = group.querySelector('.email-item');
  for (let i = 0; i < items.length;) {
    const node = old.get(rows.get(items[i]));
    if (node) {
      if (node === cursor) cursor = cursor.nextElementSibling;
      else group.insertBefore(node, cursor);
      i++;
      continue;
    }
    let html = '';
    const first = i;
    do {
      html += renderEmailItem(items[i], i);
      i++;
    } while (i < items.length && !old.has(rows.get(items[i])));
    if (cursor) cursor.insertAdjacentHTML('beforebegin', html);
    else group.insertAdjacentHTML('beforeend', html);
    let added = cursor ? cursor.previousElementSibling : group.lastElementChild;
    for (let k = i - 1; k >= first; k--, added = added.previousElementSibling) {
      mailRowPaint.set(added, rows.get(items[k]));
      added.addEventListener('click', onMailRowClick);
      added.addEventListener('contextmenu', onMailRowContextMenu);
    }
  }
}

function renderMailGroups(container, groups, snapshot, silent) {
  const reuse = silent && renderedMailContext === snapshot.context && container.querySelector('.email-group');
  renderedMailContext = snapshot.context;
  if (!reuse) {
    const plate = silent && container.querySelector('.selection-glass-plate');
    container.innerHTML = mailTableHeader();
    if (plate) container.appendChild(plate);
  }
  container.querySelector('[data-render-more-mail]')?.remove();
  const existing = new Map();
  for (const node of container.querySelectorAll('.email-group')) {
    if (groups.has(node.dataset.group)) existing.set(node.dataset.group, node);
    else node.remove();
  }
  // When all date groups change, keep the existing paging button last.
  let cursor = container.querySelector('.email-group') || container.querySelector('[data-mail-page="next"]');
  for (const [key, {label,items}] of groups) {
    let group = existing.get(key);
    if (!group) {
      group = document.createElement('div');
      group.className = 'email-group';
      group.dataset.group = key;
      group.innerHTML = '<div class="group-header"><span class="group-title"></span><span class="group-count"></span></div>';
    }
    const title = group.querySelector('.group-title');
    const count = group.querySelector('.group-count');
    const text = items.length + (items.some(item => item._conversationCount) ? mailaiText(' 组') : mailaiT('list.countMail') || ' 封');
    if (title.textContent !== label) title.textContent = label;
    if (count.textContent !== text) count.textContent = text;
    updateMailGroup(group, items, snapshot.rows);
    if (cursor === group) cursor = cursor.nextElementSibling;
    else container.insertBefore(group, cursor);
  }
  if (reuse) syncRenderedReadStates(container, [...snapshot.rows.keys()]);
  measureMailRows(container);
}

function showReadingPane(pane) {
  window.mailaiLayoutPicker?.revealReader();
  const listHadFocus = document.activeElement?.closest('#email-list');
  pane.classList.add('show');
  const back = document.getElementById('reading-back');
  if (listHadFocus && back.getClientRects().length) back.focus({preventScroll:true});
}

async function closeReadingPane() {
  const split = document.body.classList.contains('assistant-split');
  const returnToResults = split &&
    Boolean(currentFilter.search && mailSearchState.projection && mailSearchState.revision === searchRevision);
  if (split && !returnToResults) {
    const revision = readingLoadRevision;
    if (!await closeAssistant() || revision !== readingLoadRevision) return;
  }
  const list = document.getElementById('email-list');
  const rows = [...list.querySelectorAll('.email-item')];
  const index = rows.findIndex(row => row.classList.contains('selected'));
  const anchors = [rows[index], rows[index + 1], rows[index - 1]].filter(Boolean);
  if (unreadReadingRow || returnToResults) {
    resetReadingPane();
    applyFilters({silent:true});
    if (returnToResults) updateAssistantPlacement();
  } else {
    removeSecurityFlyout();
    document.getElementById('reading-pane').classList.remove('show');
  }
  const visibleRows = [...list.querySelectorAll('.email-item')];
  const target = anchors.map(anchor => visibleRows.find(row => row.dataset.id === anchor.dataset.id &&
    row.dataset.accountId === anchor.dataset.accountId)).find(Boolean);
  (target || list).focus({preventScroll:true});
}

function removeMailSearchToken(field) {
  const parsed = window.mailaiGetSearchInterpretation();
  if (!parsed) return;
  const tokens = parsed.tokens.filter(token => token.field !== field);
  const query = tokens.map(token => token.display).join(' ');
  const applied = mailSearchState.projection;
  if (applied && field === 'mailbox' && !unifiedMailbox) {
    currentFilter.status = '';specialMailbox = '';updateActiveNav();renderSidebarAccounts();
  }
  document.getElementById('global-search').value = query;
  runGlobalSearch({projection:query && applied ? {...applied,query,canonical:tokens.map(token=>token.canonical).join(' ')} : null});
}

function renderMailSearchStatus(count) {
  const current = mailSearchState.revision === searchRevision && Boolean(currentFilter.search);
  if (current && mailSearchState.phase === 'done' && Number.isInteger(count)) mailSearchState.matchCount = count;
  const host = document.getElementById('search-progress');
  host.classList.toggle('hidden', !current);
  const references=current && !!mailSearchState.projection?.ids?.length;
  host.classList.toggle('is-source-list',references);
  const busy = current && mailSearchState.phase === 'loading';
  document.getElementById('global-search').setAttribute('aria-busy', String(busy));
  document.getElementById('email-list').setAttribute('aria-busy', String(busy));
  if (current) {
    const {phase, matchCount, partial} = mailSearchState;
    const projection = mailSearchState.projection;
    mailaiBindUI(document.getElementById('search-result-heading'), 'textContent', () =>
      phase === 'error' ? mailaiText('搜索未完成') : phase === 'done' && Number.isInteger(matchCount)
        ? references ? mailaiText(MAILAI_UI_COPY['searchLoop.sourcesHeading'][0]).replace('{0}',matchCount) : mailaiTemplate`${matchCount} 封匹配`
        : partial ? mailaiText('正在加载更多邮件…') : mailaiText('正在搜索…'));
    mailaiBindUI(document.getElementById('search-result-scope'), 'textContent', () =>
      [projection && mailaiText(MAILAI_UI_COPY['searchLoop.filteredByAssistant'][0]), !unifiedMailbox && activeMailAccount()?.user, currentMailboxScopeLabel(), mailaiText('仅已同步邮件'),
       projection?.excluded?.length ? mailaiText(MAILAI_UI_COPY['searchLoop.skipped'][0]).replace('{0}',projection.excluded.length) : '']
        .filter(Boolean).join(' · '));
  }
  let restore = document.getElementById('assistant-restore-mail-list');
  if (!restore && current && mailSearchState.projection) {
    let bar = document.getElementById('assistant-filter-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'assistant-filter-bar';
      bar.className = 'assistant-filter-bar';
      document.getElementById('search-progress')?.append(bar);
    }
    restore = document.createElement('button');
    restore.type='button';restore.id='assistant-restore-mail-list';restore.className='search-ai-assist assistant-restore-inline';
    restore.onclick=()=>window.mailaiAssistantSearch?.restoreList();
    bar.append(restore);
    mailaiBindUI(restore,'textContent',()=>mailaiText(MAILAI_UI_COPY['searchLoop.restoreList'][0]));
  }
  if (restore) {
    restore.hidden=!(current && mailSearchState.projection);
    const bar = document.getElementById('assistant-filter-bar');
    if (bar) bar.hidden = restore.hidden && !bar.querySelector('.assistant-filter-feedback');
  }
  let helper=document.getElementById('search-ai-assist');
  if (!helper) {
    helper = document.createElement('button');
    helper.type = 'button';
    helper.id = 'search-ai-assist';
    helper.className = 'search-ai-assist';
    helper.onclick = startSearchInAssistant;
    document.getElementById('search-error').before(helper);
    mailaiBindUI(helper, 'textContent', () => mailaiText(MAILAI_UI_COPY['searchLoop.entryResults'][0]));
  }
  helper.hidden = !(current && !mailSearchState.projection && mailSearchState.phase === 'done' && mailSearchState.matchCount > 0);
}

function syncBulkSelectionVisuals() {
  if (selectedMailIds.size) mailSelectionExplicit = true;
  const revision = ++bulkVisualRevision;
  const items = [...document.querySelectorAll('.email-item')];
  let cursor = 0;
  const paint = () => {
    if (revision !== bulkVisualRevision) return;
    const end = Math.min(cursor + 80, items.length);
    for (; cursor < end; cursor += 1) {
      const item = items[cursor];
      const chosen = selectedMailIds.has(Number(item.dataset.id));
      item.classList.toggle('bulk-selected', chosen);
      const value = chosen ? 'true' : 'false';
      if (item.getAttribute('aria-selected') !== value) item.setAttribute('aria-selected', value);
    }
    if (cursor < items.length) {
      (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : setTimeout)(paint);
    }
  };
  paint();
  updateBulkToolbar();
}

function syncReadingSelectionStack() {
  const pane = document.getElementById('reading-pane');
  if (!pane) return;
  let stack = pane.querySelector('.reading-selection-stack');
  const ids = canSelectMailboxMail() ? [...selectedMailIds] : [];
  if (ids.length < 2) {
    bulkStackPreviewController?.abort();
    bulkStackPreviewController = null;
    stack?.remove();
    pane.classList.remove('bulk-stack-active');
    return;
  }
  const sent = specialMailbox === 'sent';
  const accountId = activeMailAccount()?.id || '';
  const scope = `${accountId}|${specialMailbox}`;
  const focus = ids.includes(bulkStackFocusId) ? bulkStackFocusId : ids.at(-1);
  const signature = `${ids.join(',')}|${focus}|${scope}|${currentI18nLanguage()}`;
  if (stack?.dataset.selection === signature) return;
  const previous = stack?.dataset.scope === scope ? stack.dataset.selection.split('|')[0].split(',') : [];
  const newest = String(focus);
  const arriving = !previous.includes(newest);
  const rows = sent ? (currentFilter.search && searchResults !== null ? searchResults : sentMessages) : allEmails;
  const cards = [...ids.filter(id => id !== focus).slice(-3), focus].map((id, index, visible) => {
    const row = rows.find(email => Number(email.id) === id) || {};
    const address = sent ? row.counterpart_addr || row.to_addr || row.cc_addr || row.bcc_addr || '' : row.from_addr || '';
    const name = sent ? row.counterpart_name || address || mailaiText('尚未填写收件人') : row.from_name || address || row.sender || mailaiText('发件人');
    const label = sent ? `${mailaiText('发给')} ${name}` : name;
    const subject = row.subject || mailaiText('无主题');
    const offset = visible.length - index - 1;
    return `<div class="reading-selection-sheet${offset === 0 && arriving ? ' arriving' : ''}" data-depth="${offset}" aria-hidden="${offset ? 'true' : 'false'}">
      ${offset === 0 ? `<div class="reading-selection-sheet-head"><span>${esc(String(name).charAt(0))}</span><div><b>${esc(label)}</b>${!sent || address && name !== address ? `<small>${esc(address)}</small>` : ''}</div><time>${esc(fmtDate(row.sent_at || row.date || row.created_at || ''))}</time></div>
      <div class="reading-selection-sheet-content"><h3>${esc(subject)}</h3><div class="reading-selection-sheet-preview" data-stack-body>${esc(row.body_text || row.summary || row.snippet || mailaiText('正在读取邮件预览…'))}</div></div>` : `<div class="reading-selection-sheet-edge"><b>${esc(label)}</b><small>${esc(subject)}</small></div>`}
    </div>`;
  }).join('');
  if (!stack) {
    stack = document.createElement('div');
    stack.className = 'reading-selection-stack';
    stack.setAttribute('role', 'status');
    pane.appendChild(stack);
  }
  stack.dataset.selection = signature;
  stack.dataset.scope = scope;
  stack.innerHTML = `<div class="reading-selection-stack-inner"><div class="reading-selection-stack-heading"><strong><span data-i18n="ui.a31bd6586493">已选择 ${ids.length} 封邮件</span></strong><span><span data-i18n="ui.1109410d479a">预览最后选入的邮件</span></span></div><div class="reading-selection-deck">${cards}</div><p><span data-i18n="ui.60a9d58fd2d9">可在左侧继续选择，或使用批量操作</span></p></div>`;
  pane.classList.add('bulk-stack-active');
  pane.scrollTop = 0;
  loadReadingSelectionPreview(focus, stack, {sent, accountId, scope});
}

async function loadReadingSelectionPreview(id, stack, {sent, accountId, scope}) {
  bulkStackPreviewController?.abort();
  const key = `${scope}:${id}`;
  const body = stack.querySelector('[data-stack-body]');
  if (!body) return;
  const cached = bulkStackPreviewCache.get(key);
  if (cached) { body.textContent = cached; return; }
  const controller = new AbortController();
  bulkStackPreviewController = controller;
  try {
    const path = sent ? `/api/mail/sent/${id}/preview` : `/api/emails/${id}`;
    const mail = await api(path, {accountId, signal:controller.signal});
    if (controller.signal.aborted || !stack.isConnected || !selectedMailIds.has(id) || stack.querySelector('[data-stack-body]') !== body ||
        (activeMailAccount()?.id || '') !== accountId) return;
    const preview = String(mail.body_text || mail.summary || mail.snippet || '').trim().slice(0, 4000);
    if (preview) {
      body.textContent = preview;
      bulkStackPreviewCache.set(key, preview);
      if (bulkStackPreviewCache.size > 24) bulkStackPreviewCache.delete(bulkStackPreviewCache.keys().next().value);
    } else if (sent && body.textContent === mailaiText('正在读取邮件预览…')) {
      mailaiBindUI(body, 'textContent', () => mailaiText('暂无正文'));
    }
  } catch (_) { /* The list summary remains visible when detail is unavailable. */ }
  finally { if (bulkStackPreviewController === controller) bulkStackPreviewController = null; }
}

function mailTableHeader() {
  if (document.body.dataset.mailListView !== 'table') return '';
  const ascending = currentFilter.sort === 'date-asc';
  const keys = ['sender','recipient','subject','date'];
  const labels = {sender:mailaiText('发件人'),recipient:mailaiText('收件人'),subject:mailaiText('主题'),date:mailaiText('日期')};
  return `<div class="mail-table-header">${keys.map((key,index) => `<div class="mail-table-heading">
    ${key === 'date' ? `<button type="button" data-table-date-sort title="${esc(mailaiText('切换日期排序'))}" aria-label="${esc(mailaiText('切换日期排序'))}"><span data-i18n="mailView.date">${esc(mailaiText('日期'))}</span><span aria-hidden="true">${['score-desc','subject-first'].includes(currentFilter.sort) ? '↕' : ascending ? '↑' : '↓'}</span></button>` : `<span data-i18n="mailView.${key}" title="${esc(labels[key])}">${esc(labels[key])}</span>`}
    ${index < 3 ? `<i class="mail-table-column-resizer" data-mail-column="${index}" tabindex="0" role="separator" aria-orientation="vertical" aria-label="${esc(mailaiText('调整列宽') + ' · ' + labels[key])}" title="${esc(mailaiText('拖动调整列宽，双击恢复默认；也可使用左右方向键'))}"></i>` : ''}
  </div>`).join('')}</div>`;
}

function renderSearchPreview(email) {
  const match = currentFilter.search && email.search_match;
  if (!match && !currentFilter.search && typeof window !== 'undefined') {
    const insight = window.mailaiInbox?.preview(email);
    if (insight) return insight;
  }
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

function mailCardAccount(user) {
  if (!unifiedMailbox || !user) return '';
  const address = String(user).trim();
  const name = address.split('@')[0];
  const ambiguous = (_systemConfig?.accounts || []).some(({user: other}) =>
    other && other.toLowerCase() !== address.toLowerCase() && other.split('@')[0].toLowerCase() === name.toLowerCase());
  const label = esc(mailaiTemplate`所属邮箱 ${address}`);
  return `<span class="mail-account-tag${ambiguous ? ' show-domain' : ''}" title="${label}" aria-label="${label}">${esc(ambiguous ? address : name || address)}</span>`;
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
  const category = e.category ? mailCategoryLabel(e.category) : '';
  const priority = e.priority ? mailPriorityLabel(e.priority) : '';
  const important = mailPriorityKeys[e.priority] === 'prio.high';
  const subjectHint = [subject, [category, priority].filter(Boolean).join(' · ')].filter(Boolean).join('\n');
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
          ${mailCardAccount(e._account_user)}
        </div>
        <div class="email-meta">
          ${important ? `<span class="mail-priority tag-priority-高">${esc(priority)}</span>` : ''}
          <span class="mail-state-icons">${e.is_favorite ? `<span class="mail-state-bookmark" role="img" title="${esc(mailaiText('已收藏'))}" aria-label="${esc(mailaiText('已收藏'))}"><svg viewBox="0 0 16 18" aria-hidden="true"><path fill="currentColor" d="M3 1h10a1 1 0 0 1 1 1v15l-6-4-6 4V2a1 1 0 0 1 1-1Z"/></svg></span>` : ''}${e.is_starred ? `<span class="mail-state-star" role="img" title="${esc(mailaiText('已加星标'))}" aria-label="${esc(mailaiText('已加星标'))}">★</span>` : ''}</span>
          ${e._kind === 'draft' ? "<span class=\"risk-badge normal\"><span data-i18n=\"ui.2a2fd29bd27a\">草稿</span></span>" : e._kind === 'sent' ? `<span class="risk-badge ${sentBadgeClass}">${sentBadgeLabel}</span>` : `<span class="risk-badge ${risk.class}">${risk.class === 'danger' ? '<i class="risk-alert-dot" aria-hidden="true">!</i>' : ''}${risk.text}${risk.class === 'muted' ? '' : ` ${e.score}`}</span>`}${e.pending_action ? `<span class="tag">${e.pending_action === 'trash_local' ? mailaiText('已在本地删除') : e.pending_error ? mailaiText('后台重试中') : e.pending_action === 'trash' ? mailaiText('待同步删除 · 可取消') : mailaiText('正在同步删除')}</span>` : ''}
          ${hasAtt ? `<span class="mail-list-attachment tag-attachment" title="${esc(mailaiT('list.tagAttachment') || '附件')}" aria-label="${esc(mailaiT('list.tagAttachment') || '附件')}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m7 10 5-5a3 3 0 0 1 4 4l-7 7a4.5 4.5 0 0 1-6-6l7-7m-5 9 7-7"/></svg></span>` : ''}
          <time class="email-date" ${date.iso?`datetime="${date.iso}"`:''} title="${esc(date.title)}">${esc(date.text)}</time>
        </div>
      </div>
      <div class="email-subject" title="${esc(subjectHint)}">${esc(subject)}</div>
      <div class="email-preview ${currentFilter.search && e.search_match ? 'search-match-preview' : ''}">${renderSearchPreview(e)}</div>
      ${category || (priority && !important) ? `<div class="mail-card-classification">
        ${category ? `<span class="mail-category">${esc(category)}</span>` : ''}
        ${priority && !important ? `<span class="mail-priority">${esc(priority)}</span>` : ''}
      </div>` : ''}
      <div class="email-tags">
        ${e._kind === 'sent' && e._outbox && e.status === 'queued' && e.outbox_token ? `<button type="button" class="tag sent-inline-undo" data-cancel-outbox="${esc(e.outbox_token)}"><span data-i18n="ui.dd8e7a3dcc88">${esc(mailaiText('撤销发送'))}</span></button>` : ''}
        ${e._kind === 'sent' && e._outbox && e.status === 'queued' && e.scheduled && e.due_at ? `<span class="tag">${esc(fmtDate(e.due_at))}</span>` : ''}
        ${e.is_local_archive && e.folder?.startsWith('LOCAL_IMPORT/') ? `<span class="tag mail-import-origin" title="本地归档 / ${esc(e.folder.slice('LOCAL_IMPORT/'.length))}" data-i18n-title="ui.5b919f20e24b"><span data-i18n="ui.d8b9213d566b">归档 / ${esc(e.folder.slice('LOCAL_IMPORT/'.length))}</span></span>` : ''}
        ${e._linked ? window.mailaiInbox.disclosure(e) : ''}
        ${typeof window !== 'undefined' ? window.mailaiProductivityTags?.(e) || '' : ''}
        ${typeof window !== 'undefined' ? window.mailaiMailTagChips?.(e, 3) || '' : ''}
        ${e.status === 'quarantine' ? "<span class=\"tag tag-danger\"><span data-i18n=\"ui.0603e9908fa2\">已隔离</span></span>" : ''}
        ${e.status === 'spam' ? "<span class=\"tag tag-warn\"><span data-i18n=\"ui.73c996531fe0\">垃圾邮件</span></span>" : ''}
        ${e.status === 'inbox' && needsRiskAttention(e) && e.recommended_status === 'quarantine' ? "<span class=\"tag tag-danger\"><span data-i18n=\"ui.87c999a1a97b\">待确认隔离</span></span>" : ''}
        ${e.status === 'inbox' && needsRiskAttention(e) && e.recommended_status === 'spam' ? "<span class=\"tag tag-warn\"><span data-i18n=\"ui.720aa801f6a9\">待确认垃圾</span></span>" : ''}
      </div>
      ${e._linked?.expanded ? window.mailaiInbox.senders(e._linked) : ''}
    </div>
  `;
}

function renderMailTableItem(e, {selected, bulkSelected, risk, unread, hasAtt, outgoing}) {
  const subject = String(e.subject ?? '').trim() || mailaiText('无主题');
  // Local draft/sent adapters use from_addr for the counterpart, not the real sender.
  const senderAddress = e._kind ? (e._account_user || activeMailAccount()?.user || '') : e.from_addr || '';
  const sender = e._kind ? senderAddress : e.from_name || senderAddress || mailaiText('未知联系人');
  const recipients = e.to_addr || e.cc_addr || e.bcc_addr || '';
  const addresses = recipientEmails(recipients);
  const recipientShort = addresses.length
    ? addresses[0].split('@')[0] + (addresses.length > 1 ? ` +${addresses.length - 1}` : '')
    : recipients || '—';
  const date = new Date(e.date || e.created_at || '');
  const dateText = Number.isFinite(date.getTime())
    ? `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')} ${String(date.getHours()).padStart(2,'0')}:${String(date.getMinutes()).padStart(2,'0')}` : '—';
  let dateShort = dateText;
  if (dateText !== '—') {
    const today = new Date();
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    if (date.toDateString() === today.toDateString()) dateShort = dateText.slice(-5);
    else if (date.toDateString() === yesterday.toDateString()) dateShort = mailaiT('list.dateYesterday') || '昨天';
    else if (date.getFullYear() === today.getFullYear()) dateShort = dateText.slice(5, 10);
    else dateShort = dateText.slice(0, 10);
  }
  const pending = e.pending_action ? (e.pending_error ? mailaiText('后台重试中') : mailaiText('正在同步删除'))
    : e._kind === 'sent' && e.status === 'queued' ? (e.scheduled ? mailaiText('定时发送') : mailaiText('等待发送'))
    : e._kind === 'sent' && e.status === 'sending' ? mailaiText('发送中')
    : '';
  const chips = [e._account_user, ...(e.tags || []).map(tag => tag.name), e.category ? mailCategoryLabel(e.category) : '', e.priority ? mailPriorityLabel(e.priority) : '', pending].filter(Boolean).join(' · ');
  const inlineUndo = e._kind === 'sent' && e._outbox && e.status === 'queued' && e.outbox_token
    ? ` <button type="button" class="tag sent-inline-undo" data-cancel-outbox="${esc(e.outbox_token)}"><span data-i18n="ui.dd8e7a3dcc88">${esc(mailaiText('撤销发送'))}</span></button>` : '';
  return `<div class="email-item mail-table-item ${selected} ${bulkSelected} ${unread ? 'unread' : ''} ${outgoing ? 'outgoing-mail' : ''} risk-${risk.class}"
    data-id="${esc(String(e.id))}" data-account-id="${esc(e._account_id || '')}" data-read-state="${outgoing ? 'not-applicable' : unread ? 'unread' : 'read'}" tabindex="0" aria-selected="${bulkSelected ? 'true' : 'false'}"${selected ? ' aria-current="true"' : ''}>
    <span class="mail-table-sender" title="${esc(senderAddress && sender !== senderAddress ? `${sender} <${senderAddress}>` : sender)}">${esc(sender)}</span>
    <span class="mail-table-recipient" title="${esc(recipients)}"><span class="mail-table-recipient-full">${esc(recipients || '—')}</span><span class="mail-table-recipient-short" aria-hidden="true">${esc(recipientShort)}</span></span>
    <span class="mail-table-subject" title="${esc([subject, chips, e.summary || e.snippet].filter(Boolean).join('\n'))}"><span>${esc(subject)}</span>${e._conversationCount > 1 ? `<small> ${Number(e._conversationCount)}</small>` : ''}</span>
    <time class="mail-table-date" title="${esc(dateText)}"><span class="mail-table-date-full">${dateText}</span><span class="mail-table-date-short" aria-hidden="true">${esc(dateShort)}</span></time>
    ${inlineUndo}
    ${currentFilter.search && e.search_match ? `<div class="mail-table-match">${renderSearchPreview(e)}</div>` : ''}
  </div>`;
}

// Prefer the address so a display-name change keeps the same tone.
function mailAvatarTone(name, address) {
  const identity = (String(address || '').trim() || String(name || '').trim()).toLowerCase();
  let hash = 0;
  for (const char of identity) hash = (Math.imul(hash, 31) + char.codePointAt(0)) | 0;
  return (hash >>> 0) % 6;
}

function mailSenderAvatar(name, address) {
  const initial=String(name || address || '').match(/[\p{L}\p{N}]/u)?.[0]?.toLocaleUpperCase() || '·';
  return `<span class="mail-sender-avatar" data-avatar-tone="${mailAvatarTone(name, address)}" aria-hidden="true">${esc(initial)}</span>`;
}

const _mailCardDateFmtCache = new Map();
function _mailCardDateFmt(language, kind) {
  const key = `${language}|${kind}`;
  let fmt = _mailCardDateFmtCache.get(key);
  if (!fmt) {
    const opts = kind === 'recent' ? {hour:'2-digit',minute:'2-digit',hourCycle:'h23'}
      : kind === 'thisYear' ? {month:'short',day:'numeric'}
      : kind === 'otherYear' ? {month:'short',day:'numeric',year:'numeric'}
      : {dateStyle:'full',timeStyle:'short'};
    fmt = new Intl.DateTimeFormat(language, opts);
    if (_mailCardDateFmtCache.size > 32) _mailCardDateFmtCache.clear();
    _mailCardDateFmtCache.set(key, fmt);
  }
  return fmt;
}

const _mailTimestampCache = new Map();
function mailaiMailTimestamp(item) {
  const raw = item?.date || item?.created_at || '';
  if (!raw) return 0;
  let ts = _mailTimestampCache.get(raw);
  if (ts === undefined) {
    ts = Date.parse(raw);
    if (!Number.isFinite(ts)) ts = 0;
    if (_mailTimestampCache.size > 4000) _mailTimestampCache.clear();
    _mailTimestampCache.set(raw, ts);
  }
  return ts;
}
if (typeof window !== 'undefined') window.mailaiMailTimestamp = mailaiMailTimestamp;

function mailCardDate(value, now = new Date()) {
  const date=new Date(value || '');
  if (!Number.isFinite(date.getTime())) return {text:'—',title:String(value || ''),iso:''};
  const yesterday=new Date(now.getFullYear(),now.getMonth(),now.getDate()-1);
  const recent=date.toDateString()===now.toDateString() || date.toDateString()===yesterday.toDateString();
  const kind=recent ? 'recent' : (date.getFullYear()!==now.getFullYear() ? 'otherYear' : 'thisYear');
  const language=currentI18nLanguage();
  return {text:_mailCardDateFmt(language, kind).format(date),title:_mailCardDateFmt(language, 'full').format(date),iso:date.toISOString()};
}

(() => {
  window.mailaiRemoveSearchToken = removeMailSearchToken;
  document.body.dataset.mailListView = localStorage.getItem('mailai-mail-list-view') === 'table' ? 'table' : 'cards';
  window.dispatchEvent(new Event('mailai:list-view-changed'));
  document.getElementById('reading-back').addEventListener('click', closeReadingPane);
  const list = document.getElementById('email-list');
  const columnKey = 'mailai-mail-table-columns';
  let savedColumns = null, columnFrame;
  const applyColumns = widths => {
    list.style.setProperty('--mail-table-custom-columns', widths.map(width => `minmax(0,${width}fr)`).join(' '));
  };
  try {
    const saved = JSON.parse(localStorage.getItem(columnKey));
    if (Array.isArray(saved) && [4,6].includes(saved.length) && saved.every(n => typeof n === 'number' && Number.isFinite(n) && n > 0 && n < 10000)) savedColumns = saved.length === 6 ? saved.slice(2) : saved;
  } catch (_) {}
  const columnWidths = () => {
    const zoom = parseFloat(getComputedStyle(document.body).zoom) || 1;
    return [...list.querySelectorAll('.mail-table-heading')].map(node => node.getBoundingClientRect().width / zoom);
  };
  const measure = document.createElement('canvas').getContext('2d');
  const minimumWidths = () => [...list.querySelectorAll('.mail-table-heading')].map((node,index) => {
    const label=node.querySelector('span'), style=getComputedStyle(label);
    measure.font=style.font || `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return Math.ceil(measure.measureText(label.textContent).width)+16+(index===3?20:0);
  });
  const fitColumns = () => {
    const header=list.querySelector('.mail-table-header');
    if (!header || !header.getClientRects().length) return;
    const style=getComputedStyle(header), available=header.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
    const minimum=minimumWidths(), totalMin=minimum.reduce((a,b)=>a+b,0);
    if (available <= totalMin) {applyColumns(minimum); return;}
    let desired;
    if (savedColumns) {
      const total=savedColumns.reduce((a,b)=>a+b,0);
      desired=savedColumns.map((width,index)=>Math.max(0,width/total*available-minimum[index]));
    } else {
      // Reserve a readable date and give the subject most of the remaining room.
      const compact = list.closest('.list-pane').clientWidth <= 560;
      desired=compact ? [.22,.13,.65,0] : [.2,.2,.6,0];
      const dateExtra=Math.min(available*.19,compact ? 77 : 132)-minimum[3];
      minimum[3]+=Math.max(0,Math.min(dateExtra,available-totalMin));
    }
    const free=available-minimum.reduce((a,b)=>a+b,0), total=desired.reduce((a,b)=>a+b,0);
    applyColumns(minimum.map((width,index)=>width+free*(total?desired[index]/total:index===2?1:0)));
  };
  const scheduleColumns = () => {cancelAnimationFrame(columnFrame); columnFrame=requestAnimationFrame(fitColumns);};
  let measuredWidth, measurementFrame;
  const resetMailRows = () => {
    if (!list.classList.contains('large-mail-list')) return;
    cancelAnimationFrame(measurementFrame);
    measurementFrame = requestAnimationFrame(() => measureMailRows(list, true));
  };
  new ResizeObserver(([entry]) => {
    const width = entry.contentRect.width;
    if (width && measuredWidth && width !== measuredWidth) resetMailRows();
    if (width) measuredWidth = width;
    scheduleColumns();
  }).observe(list);
  new MutationObserver(resetMailRows).observe(document.body, {attributes:true, attributeFilter:['data-density']});
  new MutationObserver(scheduleColumns).observe(list,{childList:true});
  document.addEventListener('mailai:language-changed',scheduleColumns);
  scheduleColumns();
  const resizedColumns = (start,index,delta) => {
    const widths = [...start], pair = widths[index] + widths[index+1], minimum=minimumWidths();
    const leftMin=Math.min(minimum[index],pair/2), rightMin=Math.min(minimum[index+1],pair/2);
    widths[index] = Math.max(leftMin, Math.min(pair-rightMin, start[index]+delta));
    widths[index+1] = pair-widths[index];
    return widths;
  };
  list.addEventListener('pointerdown', event => {
    const handle = event.target.closest('[data-mail-column]');
    if (!handle || event.button !== 0) return;
    event.preventDefault();
    handle.focus({preventScroll:true});
    const index = Number(handle.dataset.mailColumn), start = columnWidths(), startX = event.clientX;
    let widths = start;
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add('mail-column-resizing');
    const zoom = parseFloat(getComputedStyle(document.body).zoom) || 1;
    const move = event => {
      latestX = event.clientX;
      if (!dragFrame) dragFrame = requestAnimationFrame(flushMove);
    };
    let latestX = startX, dragFrame = 0;
    const flushMove = () => {
      dragFrame = 0;
      widths = resizedColumns(start, index, (latestX - startX) / zoom);
      applyColumns(widths);
    };
    const end = event => {
      cancelAnimationFrame(dragFrame);
      dragFrame = 0;
      handle.removeEventListener('pointermove',move);
      handle.removeEventListener('pointerup',end);
      handle.removeEventListener('pointercancel',end);
      handle.removeEventListener('lostpointercapture',end);
      document.body.classList.remove('mail-column-resizing');
      if (event.type === 'pointercancel') {applyColumns(start); return;}
      latestX = event.clientX ?? latestX;
      flushMove();
      savedColumns=widths; localStorage.setItem(columnKey,JSON.stringify(widths));
    };
    handle.addEventListener('pointermove',move);
    handle.addEventListener('pointerup',end);
    handle.addEventListener('pointercancel',end);
    handle.addEventListener('lostpointercapture',end);
  });
  list.addEventListener('keydown', event => {
    const handle=event.target.closest('[data-mail-column]');
    if (!handle || !['ArrowLeft','ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const widths=resizedColumns(columnWidths(),Number(handle.dataset.mailColumn),event.key==='ArrowRight'?12:-12);
    savedColumns=widths; localStorage.setItem(columnKey,JSON.stringify(widths)); applyColumns(widths);
  });
  list.addEventListener('dblclick',event => {
    if (!event.target.closest('[data-mail-column]')) return;
    localStorage.removeItem(columnKey); savedColumns=null; fitColumns();
  });
  list.addEventListener('click', event => {
    if (!event.target.closest('[data-table-date-sort]')) return;
    const sort = document.getElementById('list-sort');
    sort.value = currentFilter.sort === 'date-desc' ? 'date-asc' : 'date-desc';
    sort.dispatchEvent(new Event('change'));
    document.querySelector('[data-table-date-sort]')?.focus({preventScroll:true});
  });

  list.addEventListener('keydown', event => {
    const item = event.target?.closest?.('.email-item');
    if (!item || event.target !== item || event.isComposing || event.keyCode === 229) return;
    const raw = item.dataset.id, n = Number(raw);
    const id = specialMailbox ? (raw !== '' && !Number.isNaN(n) ? n : String(raw)) : n;
    if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && ['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
      const rows = [...list.querySelectorAll('.email-item')].filter(r => r.getClientRects().length);
      const i = rows.indexOf(item), next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, i + (event.key === 'ArrowDown' ? 1 : -1)));
      event.preventDefault(); rows[next]?.focus({preventScroll:true}); rows[next]?.scrollIntoView({block:'nearest',inline:'nearest'}); return;
    }
    const selectable = renderedEmailIds.includes(Number(id));
    if (event.key === 'Enter') {
      event.preventDefault(); if (specialMailbox === 'sent' && bulkOperationActive) return;
      if (canSelectMailboxMail()) selectionAnchorId = selectable ? Number(id) : null;
      specialMailbox ? selectSpecialMessage(id) : unifiedMailbox ? selectUnifiedEmail(id, item.dataset.accountId) : selectEmail(id);
    } else if (event.key === ' ' && canSelectMailboxMail() && selectable) {
      event.preventDefault(); event.shiftKey ? selectMailRange(Number(id), event.metaKey || event.ctrlKey) : toggleMailSelection(Number(id));
    } else if (event.key === 'F10' && event.shiftKey && canSelectMailboxMail() && selectable && !bulkOperationActive) {
      event.preventDefault(); const rect = item.getBoundingClientRect();
      if (!selectedMailIds.has(Number(id))) { selectedMailIds.clear(); selectedMailIds.add(Number(id)); selectionAnchorId = Number(id); bulkStackFocusId = Number(id); syncBulkSelectionVisuals(); }
      showMailContextMenu(rect.left + 24, rect.top + 24, Number(id));
    }
  });

  // Bounded detail LRU cache + hover/focus/adjacent prefetch for instant mail switching.
  const detailLru = new Map(), detailInflight = new Map(), MAX_DETAIL_CACHE = 20, MAX_DETAIL_BYTES = 500000;
  let prefetchTimer = 0, prefetchKey = '';
  const detailKey = (id, accountId = '') => `${accountId || activeMailAccount()?.id || ''}:${Number(id)}`;
  function getDetail(id, accountId = '') {
    const key = detailKey(id, accountId);
    const entry = detailLru.get(key);
    if (!entry) return null;
    if (Date.now() - entry.at > 180000) { detailLru.delete(key); return null; }
    detailLru.delete(key); detailLru.set(key, entry);
    return entry.data;
  }
  function setDetail(id, accountId, data) {
    if (!data || !Number.isSafeInteger(Number(id))) return;
    const size = String(data.body_html || '').length + String(data.body_text || '').length;
    if (size >= MAX_DETAIL_BYTES) return;
    const key = detailKey(id, accountId);
    detailLru.delete(key);
    detailLru.set(key, {data, at:Date.now()});
    while (detailLru.size > MAX_DETAIL_CACHE) detailLru.delete(detailLru.keys().next().value);
  }
  function invalidateDetail(accountId = '', id = null) {
    if (id != null) {
      const key = detailKey(id, accountId);
      detailLru.delete(key);
      return;
    }
    if (!accountId) { detailLru.clear(); return; }
    const prefix = `${accountId}:`;
    for (const key of [...detailLru.keys()]) if (key.startsWith(prefix)) detailLru.delete(key);
  }
  function prefetchBusy() {
    if (document.hidden || specialMailbox || bulkOperationActive) return true;
    if (list.classList.contains('is-list-pending')) return true;
    const transition = document.getElementById('mailbox-transition');
    if (transition && !transition.hidden) return true;
    const fetchPanel = document.getElementById('fetch-progress-panel');
    if (fetchPanel && !fetchPanel.classList.contains('hidden')) return true;
    return false;
  }
  function cancelPrefetch(keepId = null, keepAccountId = '') {
    clearTimeout(prefetchTimer); prefetchTimer = 0;
    const keepKey = keepId != null ? detailKey(keepId, keepAccountId) : '';
    if (!keepKey) prefetchKey = '';
    for (const [key, item] of [...detailInflight.entries()]) {
      if (keepKey && key === keepKey) continue;
      detailInflight.delete(key);
      try { item.controller?.abort(); } catch (_) {}
    }
  }
  function prefetchDetail(id, accountId = '') {
    if (prefetchBusy() || !Number.isSafeInteger(Number(id)) || Number(id) <= 0) return null;
    const ownerId = accountId || activeMailAccount()?.id || '';
    if (!ownerId) return null;
    const key = detailKey(id, ownerId);
    if (getDetail(id, ownerId)) return Promise.resolve(getDetail(id, ownerId));
    if (detailInflight.has(key)) return detailInflight.get(key).promise;
    cancelPrefetch(id, ownerId);
    const controller = new AbortController();
    const entry = {controller, promise:null};
    const request = api('/api/emails/' + Number(id), {accountId:ownerId, signal:controller.signal})
      .then(data => { setDetail(id, ownerId, data); return data; })
      .catch(() => null)
      .finally(() => { if (detailInflight.get(key) === entry) detailInflight.delete(key); });
    entry.promise = request;
    detailInflight.set(key, entry);
    return request;
  }
  function schedulePrefetch(row) {
    clearTimeout(prefetchTimer); prefetchTimer = 0;
    if (!row || prefetchBusy()) return;
    const id = Number(row.dataset.id);
    const accountId = row.dataset.accountId || activeMailAccount()?.id || '';
    if (!Number.isSafeInteger(id) || id <= 0) return;
    if (Number(selectedEmailId) === id && (!selectedEmailAccountId || selectedEmailAccountId === accountId)) return;
    const key = detailKey(id, accountId);
    if (getDetail(id, accountId) || detailInflight.has(key)) return;
    prefetchKey = key;
    prefetchTimer = setTimeout(() => {
      prefetchTimer = 0;
      if (prefetchKey === key && row.isConnected && !prefetchBusy()) void prefetchDetail(id, accountId);
    }, 220);
  }
  function prefetchAdjacent(id, accountId = '') {
    if (prefetchBusy()) return;
    const run = () => {
      if (prefetchBusy()) return;
      const rows = [...list.querySelectorAll('.email-item')];
      const idx = rows.findIndex(r => Number(r.dataset.id) === Number(id) && (!accountId || !r.dataset.accountId || r.dataset.accountId === accountId));
      if (idx < 0) return;
      const next = rows[idx + 1] || rows[idx - 1];
      if (next) void prefetchDetail(Number(next.dataset.id), next.dataset.accountId || accountId);
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, {timeout:400});
    else setTimeout(run, 180);
  }
  list.addEventListener('pointerover', event => {
    if (event.pointerType !== 'mouse') return;
    const row = event.target.closest?.('.email-item');
    if (row && list.contains(row)) schedulePrefetch(row);
  });
  list.addEventListener('pointerout', event => {
    if (!event.relatedTarget || !list.contains(event.relatedTarget)) cancelPrefetch();
  });
  function patchDetail(id, accountId, fields) {
    const entry = detailLru.get(detailKey(id, accountId));
    if (entry && fields) Object.assign(entry.data, fields);
  }
  window.mailaiDetailCache = {
    get: getDetail,
    set: setDetail,
    patch: patchDetail,
    invalidate: invalidateDetail,
    prefetch: prefetchDetail,
    cancelPrefetch,
    inflight: (id, accountId = '') => detailInflight.get(detailKey(id, accountId))?.promise || null,
    prefetchAdjacent,
  };

  window.mailaiForwardMailShortcut = (doc, event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const mod = event.metaKey || event.ctrlKey, key = event.key;
    const isPalette = mod && !event.altKey && !event.shiftKey && key.toLowerCase() === 'k';
    const isEsc = key === 'Escape' && !mod && !event.altKey;
    const isSingleNav = !mod && !event.altKey && (
      ['j','k','r','a','f','e','w','t','u','s','i','c','/','?'].includes(key) || (key === 'E' && event.shiftKey)
    );
    if (!isPalette && !isEsc && !isSingleNav) return;
    if (isSingleNav && doc.getSelection?.()?.toString()?.trim()) return;
    event.preventDefault();
    document.dispatchEvent(new KeyboardEvent('keydown', {
      key:event.key, code:event.code, ctrlKey:event.ctrlKey, metaKey:event.metaKey, shiftKey:event.shiftKey, altKey:event.altKey, bubbles:true, cancelable:true,
    }));
  };

  window.mailaiFindAdjacentEmail = (id, accountId = '') => {
    const rows = [...list.querySelectorAll('.email-item')].filter(row => row.getClientRects().length);
    const idx = rows.findIndex(r => String(r.dataset.id) === String(id) && (!accountId || !r.dataset.accountId || r.dataset.accountId === accountId));
    if (idx < 0) return null;
    const next = rows[idx + 1] || rows[idx - 1];
    if (!next) return null;
    return {id:Number(next.dataset.id), accountId:next.dataset.accountId || accountId || activeMailAccount()?.id || '', row:next};
  };

  // Seamless scroll-bottom auto-loading (only after explicit user scroll so initial window stays exact).
  let userScrolledList = false;
  let autoPageObserver = null;
  list.addEventListener('wheel', () => { userScrolledList = true; }, {passive:true});
  list.addEventListener('touchmove', () => { userScrolledList = true; }, {passive:true});
  list.addEventListener('scroll', () => {
    if (list.scrollTop <= 4) userScrolledList = false;
  }, {passive:true});
  if (typeof IntersectionObserver === 'function') {
    autoPageObserver = new IntersectionObserver(entries => {
      if (!userScrolledList || list.scrollTop <= 20 || bulkOperationActive) return;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const btn = entry.target;
        if (!btn.isConnected || btn.disabled || btn.hasAttribute('data-mail-retry')) continue;
        if (btn.matches('[data-render-more-mail], [data-mail-page="next"]')) {
          // Successful pages reuse this button. Its next entry into the
          // viewport triggers the following page, even within one date group.
          btn.click();
          break;
        }
      }
    }, {root:list, rootMargin:'320px 0px'});
    const observeMore = () => {
      autoPageObserver.disconnect();
      const target = list.querySelector('[data-render-more-mail], [data-mail-page="next"]');
      if (target && !target.disabled && !target.hasAttribute('data-mail-retry')) autoPageObserver.observe(target);
    };
    new MutationObserver(observeMore).observe(list, {childList:true});
    observeMore();
  }

  // Short-lived LRU cache for search query interpretation (avoids repeated /interpret roundtrips on backspace/retry).
  const interpretCache = new Map();
  const INTERPRET_TTL_MS = 120000;
  window.mailaiSearchInterpretCache = {
    get(q) {
      const hit = interpretCache.get(q);
      if (!hit) return null;
      if (Date.now() - hit.at > INTERPRET_TTL_MS) { interpretCache.delete(q); return null; }
      interpretCache.delete(q); interpretCache.set(q, hit);
      return hit.value;
    },
    set(q, value) {
      if (!q || !value) return;
      interpretCache.delete(q);
      interpretCache.set(q, {value, at:Date.now()});
      while (interpretCache.size > 40) interpretCache.delete(interpretCache.keys().next().value);
    },
    clear() { interpretCache.clear(); },
  };
  document.addEventListener('mailai:language-changed', () => interpretCache.clear());
})();
