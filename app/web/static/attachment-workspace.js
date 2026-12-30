/* One non-modal tool slot inside the attachment center. Keep the existing
   readers and search session alive when previewing a hit, including its scroll. */
(() => {
  const center = document.getElementById('attachment-center');
  const workspace = center.querySelector('.attachment-workspace');
  const library = center.querySelector('.attachment-center-card');
  const panel = document.getElementById('attachment-panel');
  const grid = document.getElementById('attachment-grid');
  const hits = new WeakMap();
  let tool, preview, selected, opener, previewOrigin, listTop, toolTop;
  const reference = file => `${Number(file.email_id)}:${Number(file.index ?? file.attachment_index)}`;
  const active = () => preview || tool;
  const split = () => getComputedStyle(library).visibility === 'visible';

  function syncSelection() {
    grid.querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
    grid.querySelector('[data-attachment-extra]')?.remove();
    if (!selected || attachmentCenterState !== 'ready') return;
    let row = grid.querySelector(`[data-attachment-ref="${reference(selected)}"]`);
    // Content search spans all pages. Show a separate match without changing
    // the library's filter, total, or pagination offset.
    if (!row && selected.name && tool?.dataset.panel === 'attachments') {
      const extra = document.createElement('div');
      extra.dataset.attachmentExtra = '';
      extra.innerHTML = '<small data-i18n="att.outsideList">' + esc(mailaiT('att.outsideList')) + '</small>' +
        attachmentCardMarkup(selected);
      grid.prepend(extra);
      row = extra.querySelector('article');
    }
    row?.setAttribute('aria-current', 'true');
    return row;
  }
  function select(file) {
    const same = selected && file && reference(selected) === reference(file);
    selected = file;
    const row = same ? grid.querySelector('[aria-current="true"]') : syncSelection();
    if (row && split()) row.scrollIntoView({block:'nearest', inline:'nearest'});
  }

  function bindHit(card, file) {
    const title = card.querySelector('.attachment-hit-title strong');
    const locate = document.createElement('button');
    locate.type = 'button';
    locate.dataset.fileLocate = '';
    mailaiBindUI(locate, 'title', () => mailaiT('att.locate'));
    title.replaceWith(locate);
    locate.append(title);
    const link = card.querySelector('[data-preview-attachment]');
    hits.set(card, file);
    card.addEventListener('click', event => {
      if (event.target.closest('a,details,[data-file-source-email]') || getSelection()?.isCollapsed === false) return;
      if (!split() && locate.contains(event.target)) {
        window.openAttachmentPreview(link, {source:locate});
        return;
      }
      select(file);
      markHit(locate);
    });
  }
  function markHit(locate) {
    panel.querySelector('[data-file-locate][aria-current]')?.removeAttribute('aria-current');
    locate?.setAttribute('aria-current', 'true');
  }

  function layout(mode) {
    const left = library.getBoundingClientRect().left;
    if (mode) workspace.dataset.tool = mode;
    else delete workspace.dataset.tool;
    const offset = left - library.getBoundingClientRect().left;
    if (offset && split() && !document.documentElement.hasAttribute('data-ui-motion-paused') &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const zoom = parseFloat(getComputedStyle(document.body).zoom) || 1;
      library.animate([{translate:`${offset / zoom}px 0`},{translate:'0px 0'}],
        {duration:210,easing:'cubic-bezier(.22,.75,.3,1)'});
    }
  }
  function mount(dialog) {
    const close = dialog.querySelector('[data-dialog-close]');
    if (!close.querySelector('.attachment-back')) close.insertAdjacentHTML('beforeend',
      `<span class="attachment-back">${desktopIcon('previous')}<span data-i18n="selection.back">${esc(mailaiT('selection.back'))}</span></span>`);
    if (!dialog.open) {
      dialog.setAttribute('data-edit-panel', '');
      // Confirmation prompts attach to the first open editor. Keep the
      // active preview ahead of any suspended search in document order.
      panel.prepend(dialog);
      dialog.show();
    }
    dialog.scrollTop = 0;
    dialog.querySelector('.productivity-body,main').scrollTop = 0;
  }
  function unmount(dialog) {
    mailaiKeepDialogOpen(dialog);
    if (dialog.open) dialog.close();
    dialog.inert = false;
    dialog.removeAttribute('data-edit-panel');
    dialog.querySelector('.attachment-back')?.remove();
    document.body.append(dialog);
  }
  function finishPreview(restore = true) {
    if (!preview) return;
    unmount(preview);
    preview = null;
    if (tool) tool.inert = false;
    if (restore) {
      layout(tool?.dataset.panel);
      if (!tool) {
        select(null);
        grid.scrollTop = listTop;
      } else {
        tool.querySelector('.productivity-body').scrollTop = toolTop;
      }
      const origin = previewOrigin?.isConnected && (split() || panel.contains(previewOrigin))
        ? previewOrigin : tool?.querySelector('[data-close-productivity]');
      (origin || document.getElementById('attachment-search')).focus({preventScroll:true});
    }
    previewOrigin = null;
  }
  function reset(restore = false) {
    if (!active()) return;
    finishPreview(false);
    if (tool) unmount(tool);
    tool = null;
    opener?.setAttribute('aria-expanded', 'false');
    select(null);
    layout();
    if (restore) {
      grid.scrollTop = listTop;
      (opener?.isConnected ? opener : document.getElementById('attachment-search')).focus({preventScroll:true});
    }
    opener = null;
  }
  // Native close events are queued. Restore the correct screen before a fast
  // second click can reuse either dialog elsewhere.
  new MutationObserver(() => {
    if (preview && !preview.open) finishPreview();
    if (tool && !tool.open) reset(true);
  }).observe(panel,{subtree:true,attributes:true,attributeFilter:['open']});

  function showTool(dialog, trigger, file) {
    if (trigger || !active()) listTop = grid.scrollTop;
    finishPreview(false);
    if (trigger) {
      opener?.setAttribute('aria-expanded','false');
      opener = trigger;
      opener.setAttribute('aria-expanded','true');
    }
    tool = dialog;
    layout(dialog.dataset.panel);
    mount(dialog);
    select(file);
  }
  function showPreview(dialog, source, ref) {
    if (!preview) {
      if (tool && grid.contains(source) && tool.dataset.panel !== 'attachments') {
        unmount(tool);
        opener?.setAttribute('aria-expanded', 'false');
        opener = tool = null;
      }
      if (!tool) listTop = grid.scrollTop;
      previewOrigin = source;
      preview = dialog;
      if (tool) {
        toolTop = tool.querySelector('.productivity-body').scrollTop;
        tool.inert = true;
      }
      layout('preview');
      mount(dialog);
      dialog.querySelector('[data-preview-close]').focus({preventScroll:true});
    }
    const hit = source.closest('.attachment-content-hit');
    if (tool) markHit(hit?.querySelector('[data-file-locate]'));
    const file = hits.get(hit) ||
      attachmentItems.find(item => item.email_id === ref.id && item.index === ref.index);
    select(file || {email_id:ref.id,index:ref.index});
  }
  function dismiss() {
    if (!active()) return false;
    mailaiDismissDialog(active());
    return true;
  }

  // Disabling a busy action or hiding the library on resize can leave focus
  // on the document body, particularly after renewing a share in Chromium.
  document.addEventListener('keydown', event => {
    if (!active() || event.isComposing || event.defaultPrevented) return;
    if (event.target !== document.body && !center.contains(event.target)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    } else if (event.key === 'Tab') {
      // Both columns are usable. Only the visible column participates when
      // the available width is too small to keep the directory alongside.
      const targets = [...(split() ? workspace : panel).querySelectorAll(
        'button,a[href],input,select,textarea,summary,[tabindex="0"]'
      )].filter(n => !n.disabled && n.tabIndex >= 0 && !n.closest('[inert]') && n.getClientRects().length);
      const first = targets[0], last = targets.at(-1);
      if (event.target === document.body || document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }
  });
  center.addEventListener('click', event => {
    const trigger = event.target.closest('.productivity-panel-entry,[data-attachment-tools]');
    if (trigger && opener === trigger && !preview) {
      event.stopPropagation();
      dismiss();
    }
  }, true);

  function refreshList() {
    syncSelection();
    if (preview && !tool) preview.dispatchEvent(new Event('mailai:attachment-list'));
  }
  window.mailaiAttachmentWorkspace = {showTool, showPreview, reset, dismiss, bindHit, refreshList,
    selectedFile: () => selected};
})();
