/* Keep the search filters reachable when tabs need to scroll. Navigating
   with arrow keys moves focus only, Enter or Space applies the choice. */
(() => {
  const filters = document.getElementById('attachment-type-filters');
  const hideInactive = filters.querySelector('.attachment-hide-inactive');
  filters.after(hideInactive);
  filters.setAttribute('role', 'group');
  mailaiBindUI(document.getElementById('attachment-search'), '@aria-label', () => mailaiT('att.searchPh') || '搜索文件名、邮件主题或发件人');
  document.getElementById('attachment-count').setAttribute('role', 'status');

  for (const group of document.querySelectorAll('#attachment-type-filters,.attachment-view-switch,.todo-view-tabs,.todo-view-switch')) {
    group.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      const buttons = [...group.querySelectorAll('button:enabled')];
      const index = buttons.indexOf(event.target);
      if (index < 0) return;
      const next = {Home:0, End:buttons.length - 1, ArrowLeft:index - 1, ArrowRight:index + 1}[event.key];
      if (next === undefined) return;
      event.preventDefault();
      const target = buttons[(next + buttons.length) % buttons.length];
      target.focus({preventScroll:true});
      target.scrollIntoView({inline:'nearest', block:'nearest'});
    });
  }
  const revealFilter = () => {
    if (filters.scrollWidth > filters.clientWidth) {
      const target = filters.contains(document.activeElement) ? document.activeElement : filters.querySelector('.active');
      target?.scrollIntoView({inline:'nearest', block:'nearest'});
    }
  };
  new ResizeObserver(revealFilter).observe(filters);

  // Local display settings save synchronously. Verify the stored value after
  // the existing handler, including controls restored on failed writes.
  const fields = new Map([
    ['theme-mode-choice', THEME_MODE_KEY], ['font-size-choice', 'mailai-font-scale'],
    ['interface-language-choice', I18N_STORAGE_KEY], ['workspace-density-choice', 'mailai-density'],
    ['mail-list-view-choice', 'mailai-mail-list-view'], ['show-mail-list-avatars', 'mailai-mail-list-avatars'],
    ['inbox-link-threads', 'mailai-link-threads'],
    ['show-server-folders', SERVER_FOLDER_VISIBILITY_KEY],
  ]);
  const panel = document.querySelector('[data-system-panel="preferences"]');
  const notices = new Map();
  panel.addEventListener('change', event => {
    const input = event.target;
    const key = fields.get(input.name || input.id);
    if (!key) return;
    const expected = input.type === 'checkbox' ? String(input.checked) : input.value;
    const slot = input.closest('fieldset,.preference-row');
    let status = notices.get(key);
    if (!status) {
      const row = document.createElement('span'), text = document.createElement('span');
      const retry = document.createElement('button');
      row.className = 'device-save-feedback';
      text.setAttribute('role','status');
      retry.type = 'button';
      mailaiBindUI(retry, 'textContent', () => mailaiT('notify.retry') || '重试');
      row.append(text, retry);
      if (slot.tagName === 'LABEL') slot.after(row);
      else slot.append(row);
      status = {row,text,retry};
      notices.set(key, status);
    }
    const {row,text,retry} = status;
    clearTimeout(status.timer);
    row.hidden = false;
    retry.hidden = true;
    text.textContent = mailaiText('保存中…');
    // The bubbling handler may have reset the checkbox by the end of change.
    status.timer = setTimeout(() => {
      let saved = false;
      try { saved = localStorage.getItem(key) === expected; } catch (_) {}
      mailaiBindUI(text, 'textContent', () => saved ? mailaiText('已保存') : mailaiT('semantic.saveFailed') || '保存失败，请重试');
      retry.hidden = saved;
      if (saved) {
        status.timer = setTimeout(() => { row.hidden = true; }, 2400);
      } else {
        retry.onclick = () => {
          input.checked = input.type === 'checkbox' ? expected === 'true' : true;
          input.focus({preventScroll:true});
          input.dispatchEvent(new Event('change',{bubbles:true}));
        };
      }
    });
  }, true);
})();
