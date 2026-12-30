/* One editor, one draft. Extension fields stay inside the contact form at every width. */
(() => {
  const form = document.getElementById('contact-form');
  const fields = form.querySelector('.contact-editor-fields');
  const list = document.querySelector('.contact-center-card');
  const center = document.getElementById('contact-center');
  const contacts = document.getElementById('contact-center-list');
  const body = document.createElement('div');
  body.className = 'contact-edit-body';
  fields.before(body);
  body.append(fields);
  const panel = document.createElement('aside');
  panel.id = 'contact-extension';
  panel.setAttribute('aria-labelledby', 'contact-extension-title');
  panel.hidden = true;
  panel.innerHTML = `<header><h4 id="contact-extension-title"></h4>
    <button type="button" data-panel-done><span data-i18n="contactEditor.back">返回编辑</span></button></header>
    <div class="contact-extension-fields"></div>`;
  body.append(panel);
  const content = panel.lastElementChild;
  const done = panel.querySelector('[data-panel-done]');
  const tagRow = document.createElement('div');
  tagRow.className = 'contact-editor-tags';
  tagRow.innerHTML = `<div><span data-i18n="ui.1d0fd5f9336d">标签</span><div class="contact-editor-tag-values"></div></div>
    <button type="button" data-i18n="ui.b819b0dd5668">设置标签</button>`;
  fields.querySelector('.persona-editor-details').before(tagRow);

  const tags = document.createElement('div');
  tags.className = 'contact-tag-draft';
  tags.innerHTML = `<p data-i18n="contactEditor.changes">标签随联系人一起保存。</p>
    <input type="search" data-find-tag placeholder="查找标签" aria-label="查找标签" data-i18n-placeholder="ui.6158fd863c28" data-i18n-aria="ui.6158fd863c28">
    <div class="contact-tag-choices"></div>
    <div class="contact-tag-name">
      <label for="contact-tag-name"></label>
      <input id="contact-tag-name" maxlength="80" autocomplete="off">
      <button type="button" data-apply-name></button>
      <button type="button" data-cancel-name data-i18n="ui.e3d4c9787ab0">取消重命名</button>
    </div>
    <p role="status"></p>
    <p data-rename-note data-i18n="contactEditor.rename">保存后，此邮箱中所有使用该标签的联系人都会显示新名称。</p>
    <div data-imported-tags></div>`;
  const search = tags.querySelector('[data-find-tag]');
  const choices = tags.querySelector('.contact-tag-choices');
  const name = tags.querySelector('#contact-tag-name');
  const apply = tags.querySelector('[data-apply-name]');
  const cancel = tags.querySelector('[data-cancel-name]');
  const message = tags.querySelector('[role=status]');
  let rows = [], renames = [], imported = [], editing = null, active = null;

  function collapse(restore = true) {
    if (!active) return false;
    const {trigger, details, node} = active;
    active = null;
    if (details) {
      details.open = false;
      details.append(node);
    } else node.remove();
    trigger.setAttribute('aria-expanded', 'false');
    panel.hidden = true;
    form.removeAttribute('data-extension');
    if (restore) trigger.focus({preventScroll:true});
    return true;
  }
  done.onclick = () => collapse();
  // Narrowing the window while typing on the left must not move the caret to
  // the side panel. Collapsing keeps its edits in the existing contact draft.
  new ResizeObserver(() => {
    if (active && fields.contains(document.activeElement) &&
        getComputedStyle(form).getPropertyValue('--contact-stacked').trim() === '1') {
      collapse(false);
    }
  }).observe(document.getElementById('contact-editor'));
  // A required field can be behind the current panel in a narrow window.
  fields.addEventListener('invalid', () => collapse(false), true);
  function register(key, trigger, node, title, details) {
    trigger.setAttribute('aria-controls', panel.id);
    trigger.setAttribute('aria-expanded', 'false');
    trigger.onclick = event => {
      event.preventDefault();
      if (active?.trigger === trigger) return collapse();
      collapse(false);
      active = {trigger, details, node, title};
      if (details) details.open = true;
      trigger.setAttribute('aria-expanded', 'true');
      form.dataset.extension = key;
      panel.querySelector('h4').textContent = title();
      content.append(node);
      panel.hidden = false;
      content.scrollTop = 0;
      if (node === tags) renderChoices();
      const entry = node === tags ? (rows.length ? search : name) : done;
      entry.focus({preventScroll:true});
    };
  }
  register('tags', tagRow.querySelector('button'), tags, () => mailaiText('设置标签'));
  for (const [key, selector] of [['persona', '.persona-editor-details'], ['directory', '.directory-editor-details']]) {
    const details = fields.querySelector(selector);
    const trigger = details.querySelector('summary');
    register(key, trigger, details.lastElementChild, () => trigger.querySelector('span').textContent, details);
  }

  // Swap only the edited row. Neither account data nor picker recipients
  // should see a draft, and cancelling must restore the original focus target.
  let draft = null;
  function pauseList() {
    for (const node of [...list.children, ...contacts.children]) {
      if (node === contacts || node.inert) continue;
      node.inert = true;
      node.dataset.contactPaused = '';
    }
  }
  function resumeList() {
    list.querySelectorAll('[data-contact-paused]').forEach(node => {
      node.inert = false;
      delete node.dataset.contactPaused;
    });
  }

  // Directory import and role presets can also be launched outside the
  // address book. Only dock a tool when the standalone book owns the action.
  function showTool(dialog, opener) {
    if (!center.matches('.attachment-center:not(.hidden)')) {
      dialog.showModal();
      return;
    }
    const previous = opener || document.activeElement;
    center.dataset.contactTool = dialog.id;
    pauseList();
    center.append(dialog);
    // Native close events are queued until a later frame. Restore the
    // directory and its focus as soon as the dialog loses its open attribute.
    const watch = new MutationObserver(() => {
      if (dialog.open) return;
      watch.disconnect();
      document.body.append(dialog);
      if (center.dataset.contactTool !== dialog.id) return;
      delete center.dataset.contactTool;
      resumeList();
      if (previous?.isConnected && previous.getClientRects().length) previous.focus({preventScroll:true});
    });
    dialog.show();
    watch.observe(dialog, {attributes:true, attributeFilter:['open']});
  }

  function dismissTool() {
    const dialog = center.querySelector(':scope > dialog[open]');
    if (!dialog) return false;
    if (dialog.dispatchEvent(new Event('cancel', {cancelable:true}))) dialog.close();
    return true;
  }
  center.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented && dismissTool()) {
      event.preventDefault();
      event.stopPropagation();
    }
  });
  function updatePreview() {
    if (!draft) return;
    const {row, item} = draft;
    const value = id => document.getElementById(id).value.trim();
    const role = value('contact-persona-role');
    const favorite = document.getElementById('contact-favorite').checked;
    const contact = {
      name:value('contact-name'), email:value('contact-email'), company:value('contact-company'),
      profile:{department:value('directory-department')},
      tags:[...rows.filter(tag => tag.checked), ...imported],
      persona:role ? {role_key:role, role_source:'explicit'} :
        (item?.persona?.role_source === 'inferred' ? item.persona : null)
    };
    if (!contact.name && !contact.email) contact.name = mailaiText('新建联系人');
    row.innerHTML = contactSummaryHTML(contact) +
      `<div class="contact-frequency"><b>${item?.correspondence_count ?? item?.count ?? 0}</b><small>${mailaiT('contact.exchanges') || '往来次数'}</small></div>
       <span class="contact-star${favorite ? ' active' : ''}">${desktopIcon('star')}</span>`;
    const label = document.createElement('span');
    label.className = 'contact-draft-label';
    label.textContent = mailaiText('未保存');
    row.querySelector('.contact-center-main').append(label);
  }
  function mountDraft() {
    if (!draft) return;
    const {item, row} = draft;
    const original = item ? [...contacts.children].find(node => node.dataset.contactEmail === item.email)
      : contacts.querySelector('.contact-empty');
    draft.original = original;
    if (original) original.replaceWith(row);
    else contacts.prepend(row);
    pauseList();
    updatePreview();
    row.scrollIntoView({block:'nearest', inline:'nearest'});
  }
  form.addEventListener('input', event => {
    if (['contact-name','contact-email','contact-company','contact-favorite',
         'contact-persona-role','directory-department'].includes(event.target.id)) updatePreview();
  });

  function syncTags() {
    updatePreview();
    const selected = rows.filter(row => row.checked);
    const chips = [...selected, ...imported].map(tag =>
      `<em title="${esc(tag.source === 'directory' ? mailaiText('导入标签') : mailaiText('个人标签'))}">${esc(tag.name)}</em>`);
    tagRow.querySelector('.contact-editor-tag-values').innerHTML = chips.join('') || `<small>${esc(mailaiText('尚未设置标签'))}</small>`;
  }
  function renderChoices() {
    search.hidden = !rows.length;
    const q = search.value.trim().toLowerCase();
    choices.innerHTML = rows.map((row, i) => !row.name.toLowerCase().includes(q) ? '' :
      `<div><label><input type="checkbox" data-tag-choice="${i}" ${row.checked ? 'checked' : ''}><span>${esc(row.name)}</span></label>
       <button type="button" data-edit-name="${i}">${esc(mailaiText('重命名'))}</button></div>`).join('')
      || `<p>${esc(q ? mailaiText('没有匹配的标签') : mailaiText('暂无标签，可先创建个人标签'))}</p>`;
    tags.querySelector('[data-imported-tags]').textContent = imported.length ?
      mailaiText('导入标签') + ' · ' + imported.map(tag => tag.name).join('、') : '';
  }
  function editName(row) {
    editing = row;
    name.value = row?.name || '';
    refreshNameLabel();
    cancel.hidden = !row;
    tags.querySelector('[data-rename-note]').hidden = !renames.length && !row?.saved;
    message.textContent = '';
  }
  function refreshNameLabel() {
    tags.querySelector('label[for]').textContent = editing ? mailaiText('重命名标签') : mailaiText('新建个人标签');
    apply.textContent = editing ? mailaiText('应用名称') : mailaiText('创建');
  }
  document.addEventListener('mailai:language-changed', () => {
    if (form.closest('.hidden')) return;
    syncTags();
    refreshNameLabel();
    if (active) panel.querySelector('h4').textContent = active.title();
    if (active?.node === tags) renderChoices();
  });
  search.oninput = renderChoices;
  choices.onchange = event => {
    rows[event.target.dataset.tagChoice].checked = event.target.checked;
    syncTags();
  };
  choices.onclick = event => {
    const button = event.target.closest('[data-edit-name]');
    if (!button) return;
    editName(rows[button.dataset.editName]);
    name.focus();
    name.select();
  };
  cancel.onclick = () => { editName(null); name.focus(); };
  apply.onclick = () => {
    const value = name.value.trim();
    if (!value || rows.some(row => row !== editing && row.name.toLowerCase() === value.toLowerCase())) {
      message.textContent = value ? mailaiText('标签名称已存在') : mailaiText('标签名称不能为空，且不能超过 80 字');
      name.focus();
      return;
    }
    if (editing) {
      if (editing.saved && value !== editing.name) renames.push([editing.name, value]);
      editing.name = value;
    } else {
      rows.unshift({name:value, checked:true, saved:false, initial:false});
    }
    editName(null);
    search.value = '';
    renderChoices();
    syncTags();
    name.focus();
  };
  tags.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing || !event.target.matches('input')) return;
    event.preventDefault();
    if (event.target === name) apply.click();
  });

  window.mailaiContactEditor = {
    collapse,
    showTool, dismissTool,
    listRendered() {
      if (center.hasAttribute('data-contact-tool')) pauseList();
      else mountDraft();
    },
    reset() {
      collapse(false);
      if (draft) {
        const {original, row, top} = draft;
        draft = null;
        if (original) row.replaceWith(original);
        else row.remove();
        resumeList();
        contacts.scrollTop = top;
      }
      list.inert = false;
      rows = []; renames = []; imported = [];
      editing = null;
    },
    begin(item) {
      list.inert = center.classList.contains('compose-contacts');
      fields.scrollTop = 0;
      fields.querySelector('.persona-editor-details').open = false;
      const original = item?.tags || [];
      imported = original.filter(tag => tag.source === 'directory');
      const checked = new Set(original.filter(tag => tag.source === 'personal').map(tag => tag.name));
      const names = new Set([...checked, ...window.mailaiContactTagOptions().map(tag => tag.name)]);
      rows = [...names].map(name => ({name, saved:true, initial:checked.has(name), checked:checked.has(name)}));
      search.value = '';
      editName(null);
      syncTags();
      if (!list.inert) {
        const row = document.createElement('article');
        row.className = 'contact-center-item';
        row.dataset.contactDraft = '';
        draft = {item, row, top:contacts.scrollTop};
        mountDraft();
      }
    },
    changes() {
      const changes = {rename:renames, create:[], add:[], remove:[]};
      for (const row of rows) {
        if (!row.saved && row.checked) changes.create.push(row.name);
        if (row.checked !== row.initial) changes[row.checked ? 'add' : 'remove'].push(row.name);
      }
      return changes;
    },
  };
})();
