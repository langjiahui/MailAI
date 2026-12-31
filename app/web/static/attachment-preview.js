(() => {
  const dialog = document.createElement('dialog');
  dialog.className = 'file-preview';
  dialog.setAttribute('aria-labelledby', 'file-preview-title');
  dialog.innerHTML = `<header><div><small><span data-i18n="ui.018f5d61f823">附件预览</span></small><h2 id="file-preview-title"></h2></div><nav class="file-preview-nav" hidden><button type="button" data-preview-prev aria-label="上一个附件" data-i18n-aria="preview.prevAttachment">${desktopIcon('previous')}</button><span data-preview-counter aria-live="polite"></span><button type="button" data-preview-next aria-label="下一个附件" data-i18n-aria="preview.nextAttachment">${desktopIcon('next')}</button></nav><a class="btn-ghost" data-preview-open download>${desktopIcon('external')}<span data-i18n="attachment.openDefault">用默认应用打开</span></a><a class="btn-ghost" data-preview-download download>${desktopIcon('download')}<span><span data-i18n="ui.aa1d4263667a">下载原文件</span></span></a><button type="button" data-preview-close aria-label="关闭预览" data-i18n-aria="ui.1eb05d311508" data-dialog-close>${desktopIcon('close')}</button></header><p class="file-preview-note" role="status"></p><main aria-busy="false"></main>`;
  document.body.append(dialog);
  const content = dialog.querySelector('main');
  const note = dialog.querySelector('.file-preview-note');
  const download = dialog.querySelector('[data-preview-download]');
  const open = dialog.querySelector('[data-preview-open]');
  const navBar = dialog.querySelector('.file-preview-nav');
  const prevAttBtn = dialog.querySelector('[data-preview-prev]');
  const nextAttBtn = dialog.querySelector('[data-preview-next]');
  const navCounter = dialog.querySelector('[data-preview-counter]');
  let controller, objectUrl, generation = 0, previousFocus;
  let galleryLinks = [], galleryIndex = -1, pdfPager = null;
  function cleanup() {
    generation++;
    controller?.abort();
    pdfPager = null;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
    content.replaceChildren();
  }
  function close() {
    if (typeof mailaiDismissDialog === 'function') mailaiDismissDialog(dialog);
    else dialog.close();
  }
  function collectGallery(link) {
    const scope = link.closest?.('.reading-attachments, .special-mail-attachments, #attachment-grid, #compose-attachments');
    if (!scope) return [];
    const selector = scope.matches('#attachment-grid')
      ? 'a[data-preview-attachment], button[data-preview-attachment], a.attachment-card'
      : scope.matches('#compose-attachments')
        ? 'button[data-preview-compose-attachment]'
        : '.attachment-row > [data-preview-attachment]';
    return [...scope.querySelectorAll(selector)].filter(el => el.isConnected && el.getClientRects().length);
  }
  function updateGalleryNav() {
    const multi = galleryLinks.length > 1 && galleryIndex >= 0;
    navBar.hidden = !multi;
    if (!multi) return;
    navCounter.textContent = `${galleryIndex + 1} / ${galleryLinks.length}`;
    prevAttBtn.disabled = galleryIndex <= 0;
    nextAttBtn.disabled = galleryIndex >= galleryLinks.length - 1;
  }
  function stepGallery(delta) {
    const next = galleryIndex + delta;
    if (next < 0 || next >= galleryLinks.length) return;
    const target = galleryLinks[next];
    if (!target?.isConnected) return;
    if (target.matches('button[data-preview-compose-attachment]')) {
      target.click();
    } else {
      void window.openAttachmentPreview(target, {gallery: galleryLinks, index: next});
    }
  }
  dialog.addEventListener('mailai:attachment-list', () => {
    // Filters and pagination can replace the links while a preview is open.
    galleryLinks = collectGallery(document.getElementById('attachment-grid'));
    galleryIndex = galleryLinks.findIndex(link => link.href === download.href);
    updateGalleryNav();
  });
  prevAttBtn.addEventListener('click', () => stepGallery(-1));
  nextAttBtn.addEventListener('click', () => stepGallery(1));
  dialog.querySelector('[data-preview-close]').addEventListener('click', close);
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return; // close events are queued, a newer preview may already own the dialog
    cleanup(); galleryLinks = []; galleryIndex = -1; navBar.hidden = true;
    previousFocus?.focus?.({preventScroll:true});
    previousFocus = null;
  });
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  document.addEventListener('keydown', event => {
    if (!dialog.open || event.isComposing || dialog.hasAttribute('data-edit-step')) return;
    if (event.key === 'Escape' && (dialog.contains(event.target) || dialog.hasAttribute('data-edit-panel'))) {
      event.preventDefault(); event.stopImmediatePropagation(); close();
      return;
    }
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.metaKey && !event.ctrlKey) {
      if (event.target?.matches?.('input,textarea,select')) return;
      const delta = event.key === 'ArrowRight' ? 1 : -1;
      if (pdfPager && !event.altKey) {
        event.preventDefault();
        pdfPager(delta);
      } else if (galleryIndex >= 0 && galleryLinks.length > 1) {
        event.preventDefault();
        stepGallery(delta);
      }
    }
  }, true);
  function showText(text) {
    const pre = document.createElement('pre');
    mailaiBindUI(pre, "textContent", () => (text || mailaiText('没有可提取的文字，此文件可能为扫描件。请查看原版 PDF 或下载原文件。')));
    content.replaceChildren(pre);
  }
  function showDocument(data, sourceUrl, current) {
    const tools = document.createElement('div'); tools.className = 'file-reader-tools';
    const viewport = document.createElement('div'); viewport.className = 'file-reader-viewport';
    const paper = document.createElement(data.kind === 'pdf' ? 'img' : 'article');
    paper.className = 'file-reader-paper';
    const zoom = document.createElement('select'); mailaiBindUI(zoom, "@aria-label", () => (mailaiText('预览缩放')));
    for (const [value, label] of [['fit',mailaiText('适合宽度')],['75','75%'],['100','100%'],['125','125%'],['150','150%']]) {
      const option = document.createElement('option'); option.value = value; option.textContent = label; zoom.append(option);
    }
    zoom.addEventListener('change', () => {
      paper.style.width = zoom.value === 'fit' ? '' : (794 * Number(zoom.value) / 100) + 'px';
      paper.style.maxWidth = zoom.value === 'fit' ? '' : 'none';
    });
    tools.append(zoom); viewport.append(paper); content.replaceChildren(tools, viewport);
    if (data.kind !== 'pdf') {
      // Server emits a strict tag/attribute allowlist, with local raster images only.
      paper.innerHTML = data.html || "<p><span data-i18n=\"ui.af3eeae4c687\">文档没有可显示的正文</span></p>";
      return;
    }
    const previous = document.createElement('button'), next = document.createElement('button');
    previous.type = next.type = 'button'; mailaiBindUI(previous, "textContent", () => (mailaiText('上一页'))); mailaiBindUI(next, "textContent", () => (mailaiText('下一页')));
    const label = document.createElement('span'); label.setAttribute('aria-live', 'polite');
    tools.prepend(previous, label, next);
    let page = data.page, count = data.page_count;
    const pageCache = new Map([[page, data]]);
    function prefetchPage(target) {
      if (target < 0 || target >= count || pageCache.has(target)) return;
      const url = new URL(sourceUrl); url.searchParams.set('page', target);
      fetch(url).then(r => r.ok ? r.json() : null).then(val => {
        if (current === generation && dialog.open && val?.kind === 'pdf') pageCache.set(target, val);
      }).catch(() => {});
    }
    function display(value) {
      paper.src = 'data:image/png;base64,' + value.data; mailaiBindUI(paper, "alt", () => (mailaiText('PDF 第 ') + (value.page + 1) + mailaiText(' 页')));
      page = value.page; label.textContent = (page + 1) + ' / ' + count;
      previous.disabled = page <= 0; next.disabled = page >= count - 1;
      viewport.scrollTop = 0;
      prefetchPage(page + 1);
    }
    async function navigate(target) {
      if (target < 0 || target >= count) return;
      const cached = pageCache.get(target);
      if (cached) {
        display(cached);
        note.textContent = mailaiSystemMessage(cached.message);
        return;
      }
      previous.disabled = next.disabled = true;
      const request = new AbortController(); controller = request;
      const timer = setTimeout(() => request.abort(), 25000);
      try {
        const url = new URL(sourceUrl); url.searchParams.set('page', target);
        const response = await fetch(url, {signal:request.signal});
        if (!response.ok) throw new Error(mailaiText('页面加载失败'));
        const value = await response.json();
        if (current !== generation || !dialog.open) return;
        if (value.kind !== 'pdf') throw new Error(value.message || mailaiText('页面加载失败'));
        pageCache.set(target, value);
        display(value); note.textContent = mailaiSystemMessage(value.message);
      } catch (error) {
        if (current === generation && dialog.open) mailaiBindUI(note, "textContent", () => (mailaiText('页面加载失败，请重试或下载原文件')));
      } finally {
        clearTimeout(timer);
        if (current === generation) { previous.disabled = page <= 0; next.disabled = page >= count - 1; }
      }
    }
    pdfPager = delta => navigate(page + delta);
    previous.addEventListener('click', () => navigate(page - 1));
    next.addEventListener('click', () => navigate(page + 1));
    display(data);
  }
  function showWorkbook(sheets, focus = {}) {
    const picker = document.createElement('select');
    mailaiBindUI(picker, "@aria-label", () => (mailaiText('切换工作表')));
    picker.className = 'file-sheet-picker';
    const viewport = document.createElement('div');
    viewport.className = 'file-sheet-scroll';
    const targetSheet = String(focus.targetSheet || '').trim().toLowerCase();
    const targetRow = Number(focus.targetRow || 0);
    let initialIndex = 0;
    sheets.forEach((sheet, index) => {
      const option = document.createElement('option');
      option.value = index; option.textContent = sheet.name; picker.append(option);
      if (targetSheet && String(sheet.name || '').toLowerCase() === targetSheet) initialIndex = index;
    });
    picker.value = String(initialIndex);
    function render() {
      const sheet = sheets[Number(picker.value)];
      viewport.replaceChildren();
      if (!sheet?.rows?.length) { mailaiBindUI(viewport, "textContent", () => (mailaiText('此工作表为空'))); return; }
      const table = document.createElement('table');
      table.setAttribute('aria-label', sheet.name);
      const head = table.createTHead().insertRow();
      const count = Math.max(...sheet.rows.map(row => row.length));
      for (let c = 0; c <= count; c++) {
        const th = document.createElement('th');
        let label = '', n = c;
        while (n) { n--; label = String.fromCharCode(65 + n % 26) + label; n = Math.floor(n / 26); }
        th.textContent = label; head.append(th);
      }
      const body = table.createTBody();
      let highlightEl = null;
      sheet.rows.forEach((values, index) => {
        const row = body.insertRow();
        const actualRow = Array.isArray(sheet.row_numbers) && Number.isInteger(sheet.row_numbers[index])
          ? sheet.row_numbers[index] : (index + 1);
        const number = document.createElement('th'); number.scope = 'row';
        number.textContent = actualRow; row.append(number);
        for (let c = 0; c < count; c++) row.insertCell().textContent = values[c] ?? '';
        if (targetRow > 0 && actualRow === targetRow && (!targetSheet || String(sheet.name || '').toLowerCase() === targetSheet)) {
          row.classList.add('preview-row-highlight');
          row.setAttribute('aria-current', 'true');
          highlightEl = row;
        }
      });
      viewport.append(table);
      if (highlightEl) {
        const reduced = document.body.classList.contains('companion-still') || matchMedia('(prefers-reduced-motion: reduce)').matches;
        requestAnimationFrame(() => highlightEl.scrollIntoView({block: 'center', behavior: reduced ? 'instant' : 'smooth'}));
      }
    }
    picker.addEventListener('change', render);
    content.replaceChildren(picker, viewport); render();
  }
  window.openAttachmentPreview = async (link, opts = {}) => {
    cleanup();
    const current = generation;
    const opening = !dialog.open;
    const previousIndex = galleryIndex;
    const source = opts.source || link;
    if (opening) {
      // WebKit does not always focus a link on a pointer click.
      previousFocus = source.isConnected ? source : document.activeElement;
      window.mailaiMotion?.origin(dialog, source.closest?.('.attachment-row,.attachment-card,.compose-attachment-chip') || source);
    } else if (dialog.hasAttribute('data-dialog-exit') && typeof mailaiKeepDialogOpen === 'function') mailaiKeepDialogOpen(dialog);
    if (Array.isArray(opts.gallery)) {
      galleryLinks = opts.gallery;
      galleryIndex = opts.index ?? opts.gallery.indexOf(link);
    } else {
      galleryLinks = collectGallery(source);
      // The eye button and the filename are different links to the same file.
      const row = source.closest?.('.attachment-row');
      galleryIndex = galleryLinks.indexOf(row?.querySelector('[data-preview-attachment]') || source);
    }
    updateGalleryNav();
    const url = new URL(link.href, location.origin);
    const name = link.getAttribute('download') || link.querySelector('b, .att-name')?.textContent || mailaiText('附件');
    dialog.querySelector('h2').textContent = name;
    download.href = url.href;
    download.download = name;
    open.href = url.href; open.download = name;
    mailaiBindUI(note, "textContent", () => (mailaiText('正在加载预览…')));
    content.setAttribute('aria-busy', 'true');
    if (source.closest?.('#attachment-center') && window.mailaiAttachmentWorkspace) {
      previousFocus = null;
      window.mailaiAttachmentWorkspace.showPreview(dialog, source, attachmentReference(link));
    } else if (!dialog.open) {
      const host = source.closest?.('dialog:modal, .compose-card, .attachment-center-card');
      if (host) mailaiShowEditorPanel(dialog, host);
      else dialog.showModal();
    }
    controller = new AbortController();
    const requestController = controller;
    const timer = setTimeout(() => requestController.abort(), 25000);
    try {
      url.pathname += '/preview';
      if (opts.member) url.searchParams.set('member', String(opts.member));
      if (opts.sheet) url.searchParams.set('sheet', String(opts.sheet));
      if (Number(opts.row) > 0) url.searchParams.set('row', String(Number(opts.row)));
      const response = await fetch(url, {signal: controller.signal});
      if (!response.ok) throw new Error(mailaiText('预览加载失败，请重试或下载原文件'));
      const data = await response.json();
      if (current !== generation || !dialog.open) return;
      note.textContent = mailaiSystemMessage(data.message) || '';
      const direction = !opening && previousIndex >= 0 && galleryIndex >= 0 ? galleryIndex - previousIndex : 0;
      if (data.kind === 'spreadsheet') {
        if (opts.member && data.name) dialog.querySelector('h2').textContent = data.name;
        showWorkbook(data.sheets || [], {
          targetSheet: opts.sheet || data.target_sheet || '',
          targetRow: Number(opts.row || data.highlight_row || 0),
        });
      } else if (data.kind === 'image') {
        const img = document.createElement('img');
        img.alt = data.name; img.src = 'data:image/png;base64,' + data.data;
        content.append(img);
      } else if (data.kind === 'pdf' || data.kind === 'document') {
        showDocument(data, url.href, current);
      } else if (data.kind === 'text') {
        showText(data.text);
      } else {
        if (dialog.closest('#attachment-panel')) note.textContent = '';
        showText(mailaiSystemMessage(data.message) || mailaiText('暂不支持此格式，请下载原文件查看。'));
      }
      // Keep the scrollport and the page/zoom controls fixed even mid-swipe.
      window.mailaiMotion?.change(content.lastElementChild, 'preview', direction);
    } catch (error) {
      if (current !== generation || !dialog.open) return;
      mailaiBindUI(note, "textContent", () => (error.name === 'AbortError' ? mailaiText('预览加载超时，请重试或下载原文件') : mailaiSystemMessage(error.message)));
    } finally {
      clearTimeout(timer);
      if (current === generation) content.setAttribute('aria-busy', 'false');
    }
  };
})();
