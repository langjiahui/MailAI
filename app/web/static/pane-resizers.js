/* Workspace resizers and the manually collapsed mailbox rail. */
const PANE_SIZE_KEY = 'mailai.workspace.paneSizes.v1';
const PANE_DEFAULTS = {sidebar: 226, list: 405};
const SIDEBAR_COMPACT_KEY = 'mailai.workspace.sidebarCompact.v1';
const SIDEBAR_RAIL_WIDTH = 56;
const SIDEBAR_MIN_WIDTH = 180;
const SIDEBAR_SNAP_WIDTH = 126;
const pendingPanePreferences = new Map();
let paneSaveFrame = 0;

function savePanePreferences(leaving = false) {
  cancelAnimationFrame(paneSaveFrame);
  paneSaveFrame = 0;
  const entries = [...pendingPanePreferences].filter(([key, value]) => localStorage.getItem(key) !== value);
  if (entries.length) {
    if (window.mailaiSaveUIPreferences) window.mailaiSaveUIPreferences(Object.fromEntries(entries), leaving);
    else for (const [key, value] of entries) {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }
  }
  pendingPanePreferences.clear();
}

function schedulePanePreferenceSave() {
  if (paneSaveFrame || !pendingPanePreferences.size) return;
  // Let the committed layout paint before making a synchronous disk-backed save.
  paneSaveFrame = requestAnimationFrame(() => {
    paneSaveFrame = requestAnimationFrame(() => {
      paneSaveFrame = 0;
      if (!document.querySelector('.layout.pane-resize-preview')) savePanePreferences();
    });
  });
}

function endPaneResizePreview(layout) {
  layout.classList.remove('pane-resize-preview');
  schedulePanePreferenceSave();
  window.dispatchEvent(new Event('mailai:pane-resize-end'));
}

function paneSizePreferenceKey() {
  return document.body.dataset.mailListView === 'table' ? 'mailai.workspace.tablePaneSizes.v1' : PANE_SIZE_KEY;
}

function currentPaneDefaults() {
  return {...PANE_DEFAULTS, list:document.body.dataset.mailListView === 'table' ? 720 : PANE_DEFAULTS.list};
}

function readPaneSizes() {
  try { return {...currentPaneDefaults(), ...JSON.parse(localStorage.getItem(paneSizePreferenceKey()) || '{}')}; }
  catch (_) { return currentPaneDefaults(); }
}

let assistantRailViewport = 0;
function constrainPaneSizes(input, totalWidth, sidebarMode) {
  const layout = document.querySelector('.layout');
  const total = totalWidth || layout?.clientWidth || window.innerWidth;
  const readingMin = Math.min(440, Math.max(360, total * .32));
  const compact = layout?.classList.contains('sidebar-compact') && innerWidth > 1024;
  const mode = sidebarMode || (compact ? 'compact' : 'expanded');
  const sidebarMin = mode === 'expanded' ? SIDEBAR_MIN_WIDTH : SIDEBAR_RAIL_WIDTH;
  const sidebarWidth = Number(input.sidebar) || (mode === 'preview' ? sidebarMin : PANE_DEFAULTS.sidebar);
  let sidebar = mode === 'compact' ? SIDEBAR_RAIL_WIDTH : Math.max(sidebarMin, Math.min(380, sidebarWidth));
  let list = Math.max(300, Math.min(720, Number(input.list) || PANE_DEFAULTS.list));
  // Size from the viewport while docking. The layout may still have the previous dock margin.
  const available = assistantRailViewport && mode === 'compact'
    ? assistantRailViewport - 24 - 440 - 240 // handles, reading pane and minimum assistant width
    : Math.max((mode === 'preview' ? SIDEBAR_MIN_WIDTH : sidebarMin) + 300, total - 24 - readingMin);
  if (sidebar + list > available) list = Math.max(300, available - sidebar);
  if (sidebar + list > available) sidebar = Math.max(sidebarMin, available - list);
  return {sidebar:Math.round(sidebar), list:Math.round(list)};
}

function applyPaneSizes(sizes, totalWidth, sidebarMode) {
  const layout = document.querySelector('.layout');
  if (!layout) return;
  const value = constrainPaneSizes(sizes, totalWidth, sidebarMode);
  // Scope widths to their own columns. Collapsing the sidebar should not
  // invalidate the style of every message in the list and reader.
  document.getElementById('mailbox-sidebar').style.setProperty('--sidebar-width', value.sidebar + 'px');
  document.getElementById('mailbox-rail').style.setProperty('--sidebar-width', value.sidebar + 'px');
  layout.querySelector(':scope > .list-pane').style.setProperty('--list-width', value.list + 'px');
  if (sidebarMode === 'preview') {
    const opacity = Math.max(0, Math.min(1, (SIDEBAR_MIN_WIDTH - value.sidebar) / (SIDEBAR_MIN_WIDTH - 90)));
    layout.style.setProperty('--sidebar-rail-opacity', opacity);
  }
  document.querySelector('[data-resizer="sidebar"]')?.setAttribute('aria-valuenow', value.sidebar);
  document.querySelector('[data-resizer="list"]')?.setAttribute('aria-valuenow', value.list);
  return value;
}

function railShowsAllInboxes(accounts) {
  return unifiedMailbox && accounts.length > 1;
}

function mailboxRailText(key) {
  return mailaiT(key) || MAILAI_UI_COPY[key]?.[0] || MAILAI_I18N_CHINESE[key];
}

function setMailboxRailLabel(element, label) {
  element.removeAttribute('data-i18n-aria');
  element.removeAttribute('data-i18n-tooltip');
  if (element.dataset.tooltip === label) return;
  element.dataset.tooltip = label;
  element.setAttribute('aria-label', label);
}

function chooseRailMailboxLabel() {
  return mailboxRailText('searchLoop.scopePlaceholder');
}

function railFolderLabel(folder) {
  if (folder === 'server') return mailboxRailText('side.serverFolders');
  if (folder === 'unread') return mailaiText('未读邮件');
  return mailboxRailText(folder === 'local_archive' ? 'list.localArchive' : `side.${folder}`);
}

let syncOpenRailAccounts = null;
const railUnreadCount = account => Math.max(0, Number(account?.unread) || 0);
const formatRailUnread = count => count > 99 ? '99+' : String(count);

function syncMailboxRail() {
  const rail = document.getElementById('mailbox-rail');
  const accounts = _systemConfig?.accounts || [];
  const showAllInboxes = railShowsAllInboxes(accounts);
  const account = (selectedMailboxAccountId && accounts.find(item => item.id === selectedMailboxAccountId)) || activeMailAccount();
  const accountId = account?.id;
  const avatar = document.getElementById('mailbox-rail-account');
  avatar.hidden = !account;
  if (account) {
    const image = avatar.querySelector('[data-rail-account-mark]');
    const identity = image.parentElement;
    identity.classList.toggle('sidebar-account-avatar', !showAllInboxes);
    if (showAllInboxes) identity.removeAttribute('data-avatar-tone');
    else identity.dataset.avatarTone = mailAvatarTone('', account.user);
    image.hidden = showAllInboxes;
    avatar.querySelector('[data-rail-all-mark]').toggleAttribute('hidden', !showAllInboxes);
    const mark = accountMark(account);
    if (image.textContent !== mark) image.textContent = mark;
    const otherUnread = accounts.length > 1 && !showAllInboxes
      ? accounts.reduce((sum, item) => sum + (item.id === accountId ? 0 : railUnreadCount(item)), 0)
      : 0;
    const unreadBadge = avatar.querySelector('[data-rail-account-unread]');
    if (unreadBadge) {
      unreadBadge.hidden = otherUnread <= 0;
      const badgeText = otherUnread > 0 ? formatRailUnread(otherUnread) : '';
      if (unreadBadge.textContent !== badgeText) unreadBadge.textContent = badgeText;
    }
    const label = showAllInboxes ? mailboxRailText('list.allInboxes') : `${mailaiText('当前邮箱')} · ${account.user}`;
    const switchLabel = mailaiT('command.switchAccount') || '切换邮箱';
    const otherUnreadLabel = otherUnread > 0
      ? (mailaiT('rail.otherUnread') || '其他邮箱 {n} 封未读').replace('{n}', otherUnread)
      : '';
    const parts = [label];
    if (otherUnreadLabel) parts.push(otherUnreadLabel);
    if (accounts.length > 1) parts.push(switchLabel);
    setMailboxRailLabel(avatar, parts.join(' · '));
  }
  const activeFolder = currentServerFolder ? '' : showAllInboxes ? 'inbox' : specialMailbox || currentFilter.status;
  const activeShortcut = activeFolder === 'inbox' && currentFilter.unread ? 'unread' : activeFolder;
  for (const button of rail.querySelectorAll('[data-rail-folder]')) {
    const folder = button.dataset.railFolder;
    const allInboxes = folder === 'inbox' && showAllInboxes;
    if (folder === 'inbox') button.toggleAttribute('data-inbox-unified', allInboxes);
    const label = allInboxes ? mailboxRailText('list.allInboxes') : railFolderLabel(folder);
    const suffix = allInboxes ? '' : showAllInboxes ? (folder === 'unread' ? mailboxRailText('list.allInboxes') : chooseRailMailboxLabel()) : account?.user;
    setMailboxRailLabel(button, suffix ? `${label} · ${suffix}` : label);
    if (folder === activeShortcut) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  rail.querySelector('[data-rail-folder="unread"] i').hidden = !accounts.some(account =>
    (showAllInboxes || account.id === accountId) && railUnreadCount(account) > 0);
  const serverFolders = rail.querySelector('[data-rail-facet="server-folder-group"]');
  const serverLabel = mailboxRailText('side.serverFolders');
  if (showAllInboxes) setMailboxRailLabel(serverFolders, `${serverLabel} · ${chooseRailMailboxLabel()}`);
  else {
    serverFolders.removeAttribute('data-tooltip');
    if (serverFolders.getAttribute('aria-label') !== serverLabel) serverFolders.setAttribute('aria-label', serverLabel);
  }
  serverFolders.classList.toggle('active', Boolean(currentServerFolder));
  rail.querySelector('[data-rail-facet="ai-category-group"]').classList.toggle('active', Boolean(currentFilter.category));
  rail.querySelector('[data-rail-facet="mail-tag-group"]').classList.toggle('active', Boolean(currentFilter.mailTags?.length));
  syncOpenRailAccounts?.();
}

function initPaneResizers() {
  const layout = document.querySelector('.layout');
  const sidebar = document.getElementById('mailbox-sidebar');
  const rail = document.getElementById('mailbox-rail');
  const facetPanel = document.getElementById('mailbox-rail-facet');
  const facetUnavailable = document.getElementById('mailbox-rail-facet-unavailable');
  const accountToggle = document.getElementById('mailbox-rail-account');
  const accountPicker = document.getElementById('mailbox-rail-accounts');
  const accountTitle = document.getElementById('mailbox-rail-accounts-title');
  const accountList = document.getElementById('mailbox-rail-account-list');
  let preferredCompact = localStorage.getItem(SIDEBAR_COMPACT_KEY) === '1';
  let compact = preferredCompact, assistantCompact = false, chatRail = false;
  let cancelDrag;
  let sidebarSnap;
  let facet, facetOpenTimer, facetCloseTimer;
  let accountAction = null;
  const header = document.querySelector('.topbar');
  const temporaryRail = () => compact && !preferredCompact;
  const renderCompact = value => {
    layout.classList.toggle('sidebar-compact', value);
    // A temporary dock changes only the header alignment. Keep the user's
    // measured sidebar width on the root for when the reader expands again.
    if (temporaryRail()) header?.style.setProperty('--mac-sidebar-width', SIDEBAR_RAIL_WIDTH + 'px');
    else header?.style.removeProperty('--mac-sidebar-width');
  };
  const positionRailPopup = (panel, trigger) => {
    const railBounds = rail.getBoundingClientRect();
    const scale = railBounds.height / rail.offsetHeight || 1;
    const top = (trigger.getBoundingClientRect().top - railBounds.top) / scale;
    panel.style.top = `${Math.max(8, Math.min(top, rail.clientHeight - panel.offsetHeight - 8))}px`;
  };
  // Paint the label beside the rail, outside both the shortcut scroller and its stacking context.
  const tooltip = document.getElementById('mailbox-rail-tooltip');
  const shortcuts = rail.querySelector('.rail-shortcuts');
  const updateRailTooltip = () => {
    const hovered = matchMedia('(hover:hover)').matches && rail.querySelector('button[data-tooltip]:hover');
    const trigger = hovered || rail.querySelector('button[data-tooltip]:focus-visible:not([data-pointer-focus])');
    if (!trigger || rail.inert || !accountPicker.hidden || !facetPanel.hidden || !rail.offsetHeight) {
      tooltip.textContent = '';
      return;
    }
    const bounds = trigger.getBoundingClientRect();
    const center = (bounds.top + bounds.bottom) / 2;
    const viewport = trigger.parentElement.getBoundingClientRect();
    if (center < viewport.top || center > viewport.bottom) {
      tooltip.textContent = '';
      return;
    }
    const origin = layout.getBoundingClientRect();
    const scale = origin.height / layout.offsetHeight;
    tooltip.style.left = `${(bounds.right - origin.left) / scale + 8}px`;
    tooltip.style.top = `${(center - origin.top) / scale}px`;
    tooltip.textContent = trigger.dataset.tooltip;
  };
  let tooltipFrame;
  const scheduleRailTooltip = () => {
    cancelAnimationFrame(tooltipFrame);
    tooltipFrame = requestAnimationFrame(updateRailTooltip);
  };
  for (const event of ['pointerover', 'pointerout', 'focusin', 'focusout'])
    rail.addEventListener(event, scheduleRailTooltip);
  new MutationObserver(scheduleRailTooltip).observe(rail, {
    subtree:true, attributes:true, attributeFilter:['data-tooltip', 'data-pointer-focus', 'inert', 'hidden'],
  });
  const positionOpenRailPopup = () => {
    if (facet) positionRailPopup(facetPanel, facet.trigger);
    else if (accountAction) positionRailPopup(accountPicker, accountAction.trigger);
  };
  const closeFacet = (restoreFocus = false) => {
    clearTimeout(facetOpenTimer);
    clearTimeout(facetCloseTimer);
    if (!facet) return;
    const {trigger, section, parent, nextSibling} = facet;
    facet = null;
    facetPanel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    parent.insertBefore(section, nextSibling);
    if (restoreFocus) trigger.focus({preventScroll:true});
  };
  const openFacet = (trigger, pinned = false) => {
    closeFacet();
    setAccountsOpen(false);
    const section = document.getElementById(trigger.dataset.railFacet);
    facet = {trigger, section, parent:section.parentNode, nextSibling:section.nextSibling, pinned};
    facetPanel.append(section);
    facetPanel.setAttribute('aria-label', trigger.getAttribute('aria-label'));
    facetUnavailable.hidden = section.id !== 'mail-tag-group' || !specialMailbox;
    facetPanel.hidden = false;
    facetPanel.scrollTop = 0;
    trigger.setAttribute('aria-expanded', 'true');
    positionRailPopup(facetPanel, trigger);
    if (pinned) {
      const first = [...section.querySelectorAll('button, input')].find(node => node.getClientRects().length);
      first?.focus({preventScroll:true});
    }
  };
  const renderRailAccounts = ({focusSelected = false} = {}) => {
    if (accountPicker.hidden) return;
    const focused = document.activeElement?.closest?.('#mailbox-rail-account-list > button');
    const focusedId = focused?.dataset.railAccountId || '';
    const focusedAll = Boolean(focused?.hasAttribute('data-rail-all-inboxes'));
    const accounts = orderedSidebarAccounts(_systemConfig?.accounts || []);
    const showAllInboxes = railShowsAllInboxes(accounts);
    const currentAccount = (selectedMailboxAccountId && accounts.find(item => item.id === selectedMailboxAccountId)) || activeMailAccount();
    const showCounts = !accountAction || accountAction.folder === 'inbox' || accountAction.folder === 'unread';
    const unreadPill = count => {
      if (!showCounts || count <= 0) return '';
      const label = (mailaiT('rail.unreadCount') || '{n} 封未读').replace('{n}', count);
      return `<span class="rail-account-count" title="${esc(label)}" aria-label="${esc(label)}">${formatRailUnread(count)}</span>`;
    };
    const totalUnread = accounts.reduce((sum, item) => sum + railUnreadCount(item), 0);
    const currentMark = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4 10-9"/></svg>';
    const allInboxes = accounts.length > 1 && !accountAction ? `<button type="button" data-rail-all-inboxes${showAllInboxes ? ' aria-current="true"' : ''}>
      <span class="rail-account-avatar" aria-hidden="true"><svg viewBox="0 0 24 24"><use href="#mailbox-icon-all-inboxes"/></svg></span>
      <span class="rail-account-identity" data-i18n="list.allInboxes">${mailboxRailText('list.allInboxes')}</span>
      ${unreadPill(totalUnread)}
      ${showAllInboxes ? currentMark : ''}
    </button>` : '';
    accountList.innerHTML = allInboxes + accounts.map(account => {
      const alias = localStorage.getItem('alias:' + account.id);
      const isCurrent = account.id === currentAccount?.id && !showAllInboxes;
      return `<button type="button" data-rail-account-id="${esc(account.id)}"${isCurrent ? ' aria-current="true"' : ''}>
        <span class="rail-account-avatar sidebar-account-avatar" data-avatar-tone="${mailAvatarTone('', account.user)}" aria-hidden="true">${esc(accountMark(account))}</span>
        <span class="rail-account-identity">${alias ? `<strong>${esc(alias)}</strong>` : ''}<span>${esc(account.user)}</span></span>
        ${unreadPill(railUnreadCount(account))}
        ${isCurrent ? currentMark : ''}
      </button>`;
    }).join('');
    if (focusSelected) {
      (accountList.querySelector('[aria-current="true"]') || accountList.firstElementChild)?.focus({preventScroll:true});
    } else if (focusedAll) {
      accountList.querySelector('[data-rail-all-inboxes]')?.focus({preventScroll:true});
    } else if (focusedId) {
      [...accountList.querySelectorAll('[data-rail-account-id]')].find(btn => btn.dataset.railAccountId === focusedId)?.focus({preventScroll:true});
    }
  };
  syncOpenRailAccounts = () => renderRailAccounts();
  const setAccountsOpen = (open, restoreFocus = false, action = null) => {
    const focusTarget = accountAction?.trigger || accountToggle;
    if (accountAction) {
      if (focusTarget.dataset.railFacet) {
        focusTarget.setAttribute('aria-expanded', 'false');
        focusTarget.setAttribute('aria-controls', 'mailbox-rail-facet');
      } else {
        focusTarget.removeAttribute('aria-expanded');
        focusTarget.removeAttribute('aria-controls');
      }
    }
    accountAction = open ? action : null;
    accountPicker.classList.toggle('folder-account-picker', Boolean(accountAction));
    if (!accountAction) accountPicker.style.removeProperty('top');
    accountPicker.hidden = !open;
    accountToggle.setAttribute('aria-expanded', String(open && !action));
    if (open) {
      if (action) {
        action.trigger.setAttribute('aria-expanded', 'true');
        action.trigger.setAttribute('aria-controls', 'mailbox-rail-accounts');
      }
      mailaiBindUI(accountTitle, 'textContent', () => action
        ? `${railFolderLabel(action.folder)} · ${chooseRailMailboxLabel()}`
        : mailboxRailText('tabs.account'));
      renderRailAccounts({focusSelected:true});
      if (action) positionRailPopup(accountPicker, action.trigger);
      accountPicker.scrollTop = 0;
      if (!action && (_systemConfig?.accounts?.length || 0) > 1 && typeof refreshMailboxAccountSummaries === 'function') {
        const now = Date.now();
        if (typeof mailboxConfigCheckedAt !== 'number' || now - mailboxConfigCheckedAt >= 15000) {
          if (typeof mailboxConfigCheckedAt === 'number') mailboxConfigCheckedAt = now;
          void refreshMailboxAccountSummaries().catch(() => {});
        }
      }
    } else if (restoreFocus) focusTarget.focus({preventScroll:true});
  };
  const openMailbox = action => action?.catch(error => toast(mailaiText('打开邮箱失败：') + mailaiSystemMessage(error.message), 'error'));
  renderCompact(compact);
  let preferredSizes = readPaneSizes();
  let sizes = applyPaneSizes(preferredSizes);
  window.addEventListener('pagehide', () => {
    sidebarSnap?.finish();
    savePanePreferences(true);
  });
  const commit = (preferred, collapsed, preferenceKey = paneSizePreferenceKey()) => {
    // List resizing must never persist a temporary assistant rail.
    if (collapsed !== undefined) {
      if (preferredCompact !== collapsed) pendingPanePreferences.set(SIDEBAR_COMPACT_KEY, collapsed ? '1' : '0');
      preferredCompact = compact = collapsed;
    }
    if (preferred.sidebar !== preferredSizes.sidebar || preferred.list !== preferredSizes.list)
      pendingPanePreferences.set(preferenceKey, JSON.stringify(preferred));
    const changed = layout.classList.contains('sidebar-compact') !== compact;
    renderCompact(compact);
    if (changed) window.mailaiMotion?.change(compact ? rail : sidebar, 'sidebar');
    preferredSizes = preferred;
    sizes = applyPaneSizes(preferredSizes);
    schedulePanePreferenceSave();
    if (!compact) {
      closeFacet();
      setAccountsOpen(false);
    }
    window.mailaiAssistantDivider?.update();
  };
  const setSidebarPreview = active => {
    if (active) {
      closeFacet();
      setAccountsOpen(false);
    }
    layout.classList.toggle('sidebar-resize-preview', active);
    rail.inert = sidebar.inert = active;
    if (!active) layout.style.removeProperty('--sidebar-rail-opacity');
  };
  const settleSidebar = (preferred, collapsed, totalWidth, preferenceKey = paneSizePreferenceKey()) => {
    const start = sizes.sidebar;
    const target = constrainPaneSizes(preferred, totalWidth, collapsed ? 'compact' : 'expanded').sidebar;
    const distance = Math.abs(target - start);
    let frame;
    const pause = () => {
      cancelAnimationFrame(frame);
      sidebarSnap = null;
    };
    const finish = () => {
      pause();
      setSidebarPreview(false);
      commit(preferred, collapsed, preferenceKey);
      endPaneResizePreview(layout);
    };
    if (distance <= 4 || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finish();
      return;
    }
    const duration = Math.min(140, 60 + distance);
    const startTime = performance.now();
    const animate = now => {
      const progress = Math.max(0, Math.min(1, (now - startTime) / duration));
      if (progress === 1) { finish(); return; }
      const width = target + (start - target) * (1 - progress) ** 3;
      sizes = applyPaneSizes({...preferredSizes, sidebar:width}, totalWidth, 'preview');
      frame = requestAnimationFrame(animate);
    };
    sidebarSnap = {finish, pause, preferred, collapsed, preferenceKey};
    frame = requestAnimationFrame(animate);
  };
  accountToggle.onclick = () => {
    closeFacet();
    setAccountsOpen(accountPicker.hidden || Boolean(accountAction), true);
  };
  accountList.onclick = event => {
    const choice = event.target.closest('[data-rail-account-id], [data-rail-all-inboxes]');
    if (!choice) return;
    const action = accountAction;
    const accountId = choice.dataset.railAccountId;
    setAccountsOpen(false, true);
    if (choice.hasAttribute('data-rail-all-inboxes')) return void openMailbox(openUnifiedInbox({unread:false}));
    const load = openAccountMailbox(accountId, action?.folder === 'server' ? 'inbox' : action?.folder || 'inbox', {fromStart:true, unread:false});
    const navigation = mailboxNavigationRevision;
    openMailbox(action?.folder !== 'server' ? load : load.then(() => {
      if (compact && innerWidth > 1024 && !unifiedMailbox && activeMailAccount()?.id === accountId &&
          navigation === mailboxNavigationRevision && accountPicker.hidden && !facet) openFacet(action.trigger, true);
    }));
  };
  const chooseAccountFor = (trigger, folder) => {
    if (bulkOperationActive) return toast(mailaiText('批量操作正在执行，请稍候'), 'warn');
    closeFacet();
    if (accountAction?.trigger === trigger) setAccountsOpen(false, true);
    else setAccountsOpen(true, false, {trigger, folder});
  };
  rail.addEventListener('click', event => {
    const shortcut = event.target.closest('[data-rail-folder]');
    const folder = shortcut?.dataset.railFolder;
    if (!folder) return;
    const accounts = _systemConfig?.accounts || [];
    const account = activeMailAccount();
    const unread = folder === 'unread';
    const showAllInboxes = railShowsAllInboxes(accounts);
    if (showAllInboxes && folder !== 'inbox' && !unread) return chooseAccountFor(shortcut, folder);
    closeFacet();
    setAccountsOpen(false);
    if (showAllInboxes) {
      openMailbox(openUnifiedInbox({unread}));
    } else if (account) {
      openMailbox(openAccountMailbox(account.id, unread ? 'inbox' : folder, {fromStart:true, unread}));
    }
  });
  const scheduleFacetClose = () => {
    clearTimeout(facetCloseTimer);
    if (facet && !facet.pinned) facetCloseTimer = setTimeout(closeFacet, 240);
  };
  for (const trigger of rail.querySelectorAll('[data-rail-facet]')) {
    const needsAccount = () => trigger.dataset.railFacet === 'server-folder-group' && railShowsAllInboxes(_systemConfig?.accounts || []);
    trigger.onclick = () => {
      if (needsAccount()) return chooseAccountFor(trigger, 'server');
      if (facet?.trigger === trigger && facet.pinned) closeFacet(true);
      else openFacet(trigger, true);
    };
    trigger.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'mouse' || !accountPicker.hidden || facet?.pinned || needsAccount()) return;
      clearTimeout(facetCloseTimer);
      if (facet?.trigger !== trigger) facetOpenTimer = setTimeout(() => openFacet(trigger), 130);
    });
    trigger.addEventListener('pointerleave', () => {
      clearTimeout(facetOpenTimer);
      scheduleFacetClose();
    });
  }
  facetPanel.addEventListener('pointerenter', () => clearTimeout(facetCloseTimer));
  facetPanel.addEventListener('pointerleave', scheduleFacetClose);
  facetPanel.addEventListener('click', event => {
    if (event.target.closest('[data-server-folder], [data-filter="category"]')) queueMicrotask(() => closeFacet(true));
  }, true);
  const updateRailOverlays = () => {
    positionOpenRailPopup();
    updateRailTooltip();
  };
  let railResizeFrame = 0;
  const scheduleRailOverlays = () => {
    if (railResizeFrame) return;
    railResizeFrame = requestAnimationFrame(() => {
      railResizeFrame = 0;
      updateRailOverlays();
    });
  };
  shortcuts.addEventListener('scroll', updateRailOverlays);
  const popupResize = new ResizeObserver(scheduleRailOverlays);
  for (const element of [rail, facetPanel, accountPicker]) popupResize.observe(element);
  const closeOutside = event => {
    if (!accountPicker.hidden && !accountPicker.contains(event.target) && !accountToggle.contains(event.target) && !accountAction?.trigger.contains(event.target))
      setAccountsOpen(false);
    if (facet && !facetPanel.contains(event.target) && !facet.trigger.contains(event.target)) closeFacet();
  };
  document.addEventListener('pointerdown', closeOutside);
  document.addEventListener('focusin', closeOutside);
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (!cancelDrag && !facet && accountPicker.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    if (cancelDrag) cancelDrag();
    else if (!accountPicker.hidden) setAccountsOpen(false, true);
    else closeFacet(true);
  }, true);
  document.querySelectorAll('.pane-resizer').forEach(handle => {
    const kind = handle.dataset.resizer;
    const isSidebar = kind === 'sidebar';
    handle.setAttribute('aria-valuemin', isSidebar ? String(SIDEBAR_RAIL_WIDTH) : '300');
    handle.setAttribute('aria-valuemax', kind === 'sidebar' ? '380' : '720');
    handle.addEventListener('pointerdown', event => {
      if (window.innerWidth <= 1024 || event.button !== 0 || !event.isPrimary || cancelDrag ||
          document.body.classList.contains('assistant-width-adjusting')) return;
      event.preventDefault();
      const interruptedSnap = isSidebar ? sidebarSnap : null;
      if (interruptedSnap) interruptedSnap.pause();
      else sidebarSnap?.finish();
      handle.focus({preventScroll:true});
      const startX = event.clientX;
      const startWidth = sizes[kind];
      // Cache geometry before writes and coalesce pointer bursts per frame.
      const totalWidth = layout.clientWidth;
      const scale = layout.getBoundingClientRect().width / totalWidth || 1;
      const pointerId = event.pointerId;
      const defaultTarget = currentPaneDefaults()[kind];
      let latestX = startX, frame = 0;
      const flush = () => {
        frame = 0;
        let width = startWidth + (latestX - startX) / scale;
        // Subtle magnetic detent within ±7px of the default column width.
        let detent = false;
        if (!isSidebar || width >= SIDEBAR_MIN_WIDTH) {
          if (Math.abs(width - defaultTarget) <= 7) {
            width = defaultTarget;
            detent = true;
          }
        }
        sizes = applyPaneSizes({...preferredSizes, [kind]:width}, totalWidth, isSidebar ? 'preview' : undefined);
        handle.classList.toggle('is-detent-active', detent);
        if (isSidebar) handle.classList.toggle('snap-ready', (sizes.sidebar < SIDEBAR_SNAP_WIDTH) !== compact);
      };
      handle.setPointerCapture(event.pointerId);
      handle.classList.add('dragging'); document.body.classList.add('pane-resizing');
      layout.classList.add('pane-resize-preview');
      if (isSidebar) {
        if (!interruptedSnap) setSidebarPreview(true);
        flush();
      }
      const move = moveEvent => {
        if (moveEvent.pointerId !== pointerId) return;
        latestX = moveEvent.clientX;
        if (!frame) frame = requestAnimationFrame(flush);
      };
      const finish = save => {
        cancelAnimationFrame(frame);
        cancelDrag = null;
        handle.removeEventListener('pointerup', end);
        handle.removeEventListener('pointercancel', end);
        handle.removeEventListener('lostpointercapture', end);
        if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
        handle.removeEventListener('pointermove', move);
        handle.classList.remove('dragging'); document.body.classList.remove('pane-resizing');
        if (save && Math.abs(latestX - startX) > 2) {
          flush();
          if (isSidebar) {
            const collapsed = sizes.sidebar < SIDEBAR_SNAP_WIDTH;
            const keepWidth = collapsed || (compact && sizes.sidebar < SIDEBAR_MIN_WIDTH);
            const preferred = keepWidth ? preferredSizes : {...preferredSizes, sidebar:Math.max(SIDEBAR_MIN_WIDTH, sizes.sidebar)};
            settleSidebar(preferred, collapsed, totalWidth);
          } else {
            commit({...preferredSizes, list:sizes.list});
            endPaneResizePreview(layout);
          }
        } else if (save && interruptedSnap) {
          settleSidebar(interruptedSnap.preferred, interruptedSnap.collapsed, totalWidth, interruptedSnap.preferenceKey);
        } else {
          if (isSidebar) setSidebarPreview(false);
          sizes = applyPaneSizes(preferredSizes);
          endPaneResizePreview(layout);
        }
        handle.classList.remove('snap-ready', 'is-detent-active');
      };
      const end = endEvent => {
        if (endEvent.pointerId !== pointerId) return;
        const released = endEvent.type === 'pointerup';
        if (released) latestX = endEvent.clientX;
        finish(released);
      };
      cancelDrag = () => finish(false);
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', end);
      handle.addEventListener('pointercancel', end);
      handle.addEventListener('lostpointercapture', end);
    });
    handle.addEventListener('dblclick', () => {
      sidebarSnap?.finish();
      const targetWidth = currentPaneDefaults()[kind];
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches ||
        document.documentElement.dataset.perfTier === 'low' ||
        document.documentElement.classList.contains('windows-performance');
      const startWidth = sizes[kind];
      if (reduced || (isSidebar && compact) || Math.abs(targetWidth - startWidth) <= 4) {
        commit({...preferredSizes, [kind]:targetWidth}, isSidebar ? false : undefined);
        toast(mailaiText('已恢复默认栏宽'), 'success');
        return;
      }
      const totalWidth = layout.clientWidth;
      const duration = 180;
      const t0 = performance.now();
      layout.classList.add('pane-resize-preview');
      const step = now => {
        const p = Math.max(0, Math.min(1, (now - t0) / duration));
        const eased = 1 - (1 - p) ** 3;
        const nextWidth = startWidth + (targetWidth - startWidth) * eased;
        sizes = applyPaneSizes({...preferredSizes, [kind]:nextWidth}, totalWidth);
        if (p < 1) {
          requestAnimationFrame(step);
        } else {
          commit({...preferredSizes, [kind]:targetWidth}, isSidebar ? false : undefined);
          endPaneResizePreview(layout);
          toast(mailaiText('已恢复默认栏宽'), 'success');
        }
      };
      requestAnimationFrame(step);
    });
    handle.addEventListener('keydown', event => {
      if (cancelDrag || (!['ArrowLeft','ArrowRight'].includes(event.key) &&
          !(isSidebar && ['Home','End','Enter'].includes(event.key)))) return;
      event.preventDefault();
      sidebarSnap?.finish();
      const width = sizes[kind] + (event.key === 'ArrowRight' ? 16 : -16);
      if (!isSidebar) commit({...preferredSizes, list:Math.max(300, Math.min(720,width))});
      else if (event.key === 'Home' || event.key === 'Enter' && !compact || event.key === 'ArrowLeft' && width < SIDEBAR_MIN_WIDTH)
        commit(preferredSizes, true);
      else if (compact) commit(preferredSizes, false);
      else commit({...preferredSizes, sidebar:event.key === 'End' ? 380 : Math.min(380,width)}, false);
    });
  });
  window.addEventListener('mailai:list-view-changed', () => {
    cancelDrag?.();
    sidebarSnap?.finish();
    const pending = pendingPanePreferences.get(paneSizePreferenceKey());
    preferredSizes = pending ? JSON.parse(pending) : readPaneSizes();
    sizes = applyPaneSizes(preferredSizes);
  });
  window.addEventListener('blur', () => cancelDrag?.());
  // Changing the interface scale or returning from settings can resize the
  // workspace without a window resize. Only refit the displayed widths.
  let fittedWidth = layout.clientWidth;
  const refitWorkspace = () => {
    const width = layout.clientWidth;
    if (!width || width === fittedWidth || layout.classList.contains('pane-resize-preview')) return;
    fittedWidth = width;
    sizes = applyPaneSizes(preferredSizes, width);
  };
  let refitFrame = 0;
  const scheduleRefitWorkspace = () => {
    if (refitFrame) return;
    refitFrame = requestAnimationFrame(() => {
      refitFrame = 0;
      refitWorkspace();
    });
  };
  new ResizeObserver(scheduleRefitWorkspace).observe(layout);
  window.addEventListener('resize', () => {
    cancelDrag?.();
    sidebarSnap?.finish();
    if (innerWidth <= 1024) {
      closeFacet();
      setAccountsOpen(false);
    } else positionOpenRailPopup();
    refitWorkspace();
  });
  function setAssistantCompact(active, viewport, restoreWidth, chat) {
    // Respect a manual expansion until the next automatic layout transition.
    const resized = assistantRailViewport !== viewport;
    assistantRailViewport = viewport;
    if (active === assistantCompact && chatRail === chat) {
      if (resized) sizes = applyPaneSizes(preferredSizes);
      return;
    }
    assistantCompact = active;
    chatRail = chat;
    compact = active || preferredCompact;
    renderCompact(compact);
    sizes = applyPaneSizes(preferredSizes, restoreWidth || viewport);
    if (!compact) {
      closeFacet();
      setAccountsOpen(false);
    }
    syncMailboxRail();
  }
  window.mailaiMailboxRail = {sync:syncMailboxRail, setAssistantCompact, temporaryRail};
  document.addEventListener('mailai:language-changed', () => {
    if (facet) facetPanel.setAttribute('aria-label', facet.trigger.getAttribute('aria-label'));
    syncMailboxRail();
  });
  syncMailboxRail();
}

function initAssistantLayout() {
  const panel = document.getElementById('assistant-panel');
  const header = panel.querySelector('.assistant-head');
  const resizeHandle = document.getElementById('assistant-resize-handle');
  let layout = readAssistantLayout();
  applyAssistantLayout(layout);

  const startInteraction = (event, mode) => {
    if (!assistantDesktopLayout() || !document.body.classList.contains('assistant-floating') || event.button !== 0 ||
        !event.isPrimary || document.body.classList.contains('assistant-adjusting')) return;
    if (mode === 'move' && event.target.closest('button, details')) return;
    event.preventDefault();
    const divider = window.mailaiAssistantDivider;
    const wide = divider?.isExpanded();
    layout = wide ? divider.floatingLayout() : readAssistantLayout();
    const start = {...layout, pointerX: event.clientX, pointerY: event.clientY};
    const target = mode === 'move' ? header : resizeHandle;
    target.setPointerCapture(event.pointerId);
    panel.classList.add('layout-stable', mode === 'move' ? 'is-moving' : 'is-resizing');
    document.body.classList.add('assistant-adjusting');
    let latestX = start.pointerX, latestY = start.pointerY, dragFrame = 0;
    const computeLayout = () => {
      const scale = assistantLayoutViewport().scale;
      const dx = (latestX - start.pointerX) / scale, dy = (latestY - start.pointerY) / scale;
      return mode === 'move'
        ? clampAssistantLayout({...start, x: start.x + dx, y: start.y + dy})
        : clampAssistantLayout({...start, width: start.width + dx, height: start.height + dy});
    };
    const flushDrag = () => {
      dragFrame = 0;
      layout = computeLayout();
      if (mode === 'move') {
        panel.style.transform = `translate3d(${layout.x - start.x}px, ${layout.y - start.y}px, 0)`;
      } else {
        layout = applyAssistantLayout(layout);
      }
    };
    const move = moveEvent => {
      if (moveEvent.pointerId !== event.pointerId) return;
      latestX = moveEvent.clientX;
      latestY = moveEvent.clientY;
      if (!dragFrame) dragFrame = requestAnimationFrame(flushDrag);
    };
    const finish = endEvent => {
      if (endEvent.pointerId != null && endEvent.pointerId !== event.pointerId) return;
      cancelAnimationFrame(dragFrame);
      dragFrame = 0;
      window.removeEventListener('pointermove', move);
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) window.removeEventListener(type, finish);
      window.removeEventListener('blur', finish);
      if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
      panel.style.transform = '';
      panel.classList.remove('is-moving', 'is-resizing');
      document.body.classList.remove('assistant-adjusting');
      const commit = endEvent.type === 'pointerup';
      if (commit) {
        if (endEvent.clientX != null) { latestX = endEvent.clientX; latestY = endEvent.clientY; }
        layout = computeLayout();
      }
      layout = applyAssistantLayout(commit ? layout : start, commit && !wide);
      if (wide && commit) divider.rememberWideFloat(layout);
    };
    window.addEventListener('pointermove', move);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) window.addEventListener(type, finish);
    window.addEventListener('blur', finish);
  };
  header.addEventListener('pointerdown', event => startInteraction(event, 'move'));
  resizeHandle.addEventListener('pointerdown', event => startInteraction(event, 'resize'));
  header.addEventListener('dblclick', event => {
    if (event.target.closest('button') || !assistantDesktopLayout()) return;
    window.mailaiAssistantDivider?.setExpanded(false);
    localStorage.removeItem(ASSISTANT_LAYOUT_KEY); layout = applyAssistantLayout(defaultAssistantLayout());
  });
  window.addEventListener('resize', () => { layout = applyAssistantLayout(readAssistantLayout()); });
}

initAssistantLayout();
initPaneResizers();

globalThis.MailAIModules?.register('paneResizers', {
  readPaneSizes,
  constrainPaneSizes,
  applyPaneSizes,
  initPaneResizers,
});
