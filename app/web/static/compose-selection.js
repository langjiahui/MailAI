/* Review a text selection without putting controls or a preview into the draft. */
(() => {
  const body = document.getElementById('compose-message');
  const card = body.closest('.compose-card');
  const editor = body.parentElement;
  const panel = document.getElementById('compose-ai-panel');
  const view = document.createElement('section');
  view.id = 'compose-selection';
  view.hidden = true;
  view.setAttribute('aria-label', mailaiText('润色选中文字'));
  view.innerHTML = `
    <div class="selection-review">
      <div class="selection-original" hidden>
        <b>${mailaiText('选中的原文')}</b>
        <div class="selection-source"></div>
        <b>${mailaiText('改写建议')}</b>
      </div>
      <div class="selection-result" aria-live="polite"></div>
      <div class="selection-status" role="status"></div>
      <label class="selection-refine" hidden>
        <span>${mailaiText('想怎么调整这段文字？')}</span>
        <textarea class="selection-instruction" rows="3" maxlength="900"></textarea>
        <small>${mailaiText('只发送当前建议和本次调整要求。')}</small>
      </label>
      <div class="selection-actions selection-submit" hidden></div>
    </div>
    <div class="selection-actions"></div>`;
  card.append(view);
  const review = view.querySelector('.selection-review');
  const source = view.querySelector('.selection-source');
  const result = view.querySelector('.selection-result');
  const status = view.querySelector('.selection-status');
  const refine = view.querySelector('.selection-refine');
  const instruction = view.querySelector('textarea');
  const submit = view.querySelector('.selection-submit');
  const actions = view.lastElementChild;
  const react = state => window.mailaiCompanionMotion?.composeSelection?.(state);
  let current, timer, frame, restored, dragging = false;
  const sameRange = (a, b) => b && a.startContainer === b.startContainer && a.startOffset === b.startOffset &&
    a.endContainer === b.endContainer && a.endOffset === b.endOffset;
  const available = () => document.body.matches('.compose-open:not(.productivity-compose-minimized)') &&
    !card.inert && !body.matches('[contenteditable="false"]');
  const valid = s => s === current && available() && !s.session.canceled &&
    s.session === draftSession && s.account === composeAccountId && body.contains(s.range.commonAncestorContainer) &&
    s.range.toString() === s.raw && (s.html === undefined || s.html === body.innerHTML);

  // Keep the anchor in the card's coordinates, including zoom and nested scroll.
  function place() {
    frame = 0;
    if (!current || current.docked || view.hidden) return;
    const bounds = card.getBoundingClientRect(), viewport = editor.getBoundingClientRect();
    const zoom = bounds.width / card.offsetWidth;
    if (!zoom || !viewport.height) return;
    const rect = current.range.getBoundingClientRect();
    const low = Math.max(bounds.top, 0), high = Math.min(bounds.bottom, innerHeight);
    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    view.style.visibility = rect.bottom < Math.max(viewport.top, low) || rect.top > Math.min(viewport.bottom, high) ? 'hidden' : '';
    const topSpace = (rect.top - Math.max(low, viewport.top)) / zoom - 16;
    const bottomSpace = (Math.min(high, viewport.bottom) - rect.bottom) / zoom - 16;
    const aboveCard = (rect.top - low) / zoom - 16, belowCard = (high - rect.bottom) / zoom - 16;
    const above = current.phase === 'tools' || current.phase === 'language';
    const height = Math.min(320, Math.max(152, topSpace, bottomSpace), (high - low) / zoom - 16);
    view.style.maxHeight = height + 'px';
    const h = view.offsetHeight, w = view.offsetWidth;
    // At large font sizes only one line may fit in the editor. Use the space
    // above the format bar before letting a suggestion obscure that line.
    const useTop = (above && topSpace >= h) ||
      (bottomSpace < h && (topSpace >= h || aboveCard > belowCard));
    const x = (rect.left - bounds.left) / zoom;
    const y = ((useTop ? rect.top : rect.bottom) - bounds.top) / zoom + (useTop ? -8 - h : 8);
    view.style.left = clamp(x, 8, card.clientWidth - w - 8) + 'px';
    view.style.top = card.scrollTop + clamp(y, (low - bounds.top) / zoom + 8, (high - bounds.top) / zoom - h - 8) + 'px';
  }
  function schedulePlace() {
    if (current && !current.docked && !frame) frame = requestAnimationFrame(place);
  }
  const resize = new ResizeObserver(schedulePlace);
  function restore(range) {
    // Moving focus back from the sidecar can fire a second selectionchange.
    restored = range.cloneRange();
    body.focus({preventScroll:true});
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    rememberComposeSelection();
  }
  function dismiss(focus = false, closePanel = true) {
    clearTimeout(timer);
    const s = current;
    if (!s) return;
    current = null;
    clearTimeout(s.expiry);
    resize.disconnect();
    s.request?.abort();
    CSS.highlights?.delete('compose-selection');
    view.hidden = true;
    if (s.docked) {
      panel.classList.remove('selection-editing');
      card.append(view);
      if (closePanel && !s.wasOpen) toggleComposeAiPanel(false);
    }
    source.textContent = result.textContent = instruction.value = status.textContent = '';
    actions.replaceChildren();
    submit.replaceChildren();
    react('idle');
    if (focus && s.session === draftSession && body.contains(s.range.commonAncestorContainer)) restore(s.range);
  }
  window.mailaiDismissComposeSelection = (closePanel = true) => dismiss(false, closePanel);

  // Bound the diff for long selections. Untrusted output is always inserted as text.
  function showChanges(original, suggestion) {
    const a = Array.from(original), b = Array.from(suggestion);
    let left = 0, end = a.length, tail = b.length;
    while (left < end && a[left] === b[left]) left++;
    while (end > left && tail > left && a[end - 1] === b[tail - 1]) { end--; tail--; }
    const matched = new Set();
    if ((end - left) * (tail - left) <= 100000 && end > left && tail > left) {
      const rows = Array.from({length:end - left + 1}, () => new Uint16Array(tail - left + 1));
      for (let i = end - left - 1; i >= 0; i--) {
        for (let j = tail - left - 1; j >= 0; j--) {
          rows[i][j] = a[i + left] === b[j + left] ? 1 + rows[i + 1][j + 1] : Math.max(rows[i + 1][j], rows[i][j + 1]);
        }
      }
      for (let i = 0, j = 0; i + left < end && j + left < tail;) {
        if (a[i + left] === b[j + left]) { matched.add(j + left); i++; j++; }
        else if (rows[i + 1][j] >= rows[i][j + 1]) i++;
        else j++;
      }
    }
    const changed = i => i >= left && i < tail && !matched.has(i);
    result.replaceChildren();
    for (let i = 0, j; i < b.length; i = j) {
      for (j = i + 1; j < b.length && changed(j) === changed(i); j++);
      const text = b.slice(i, j).join('');
      if (changed(i)) {
        const mark = document.createElement('mark');
        mark.textContent = text;
        result.append(mark);
      } else result.append(text);
    }
  }
  function button(action, label, icon, primary = false) {
    const node = document.createElement('button');
    node.type = 'button';
    node.dataset.rewrite = action;
    if (primary) node.className = 'selection-primary';
    if (icon) node.innerHTML = desktopIcon(icon);
    node.append(label);
    actions.append(node);
    return node;
  }
  function render(phase, message = '') {
    const s = current;
    const focused = actions.contains(document.activeElement) || submit.contains(document.activeElement);
    s.phase = view.dataset.phase = phase;
    const tools = phase === 'tools' || phase === 'language';
    view.hidden = false;
    review.hidden = tools || phase === 'applied';
    source.parentElement.hidden = refine.hidden = !s.docked;
    instruction.disabled = phase === 'pending';
    status.textContent = message;
    result.hidden = !s.suggestion;
    actions.replaceChildren();
    submit.replaceChildren();
    submit.hidden = !s.docked || phase === 'pending' || phase === 'stale';
    if (phase === 'tools') {
      button('polish', mailaiText('润色'), 'spark');
      button('shorten', mailaiText('精简'));
      button('formal', mailaiText('更正式'));
      button('language', mailaiText('翻译')).insertAdjacentHTML('beforeend', desktopIcon('down'));
    } else if (phase === 'language') {
      button('tools', mailaiText('返回'), 'back');
      button('translate_zh', mailaiText('译为中文'));
      button('translate_en', mailaiText('译为英文'));
    } else if (phase === 'applied') {
      button('undo', mailaiText('撤销润色'), 'undo');
    } else {
      if (phase === 'error') {
        button('retry', mailaiText('重试'), 'refresh', true);
        button('settings', mailaiText('模型设置'), 'settings');
      } else if (phase === 'ready') {
        if (s.suggestion !== s.text) button('apply', mailaiText('替换选区'), 'check', true);
        button('another', mailaiText('换一种'), 'refresh');
        if (!s.docked) button('adjust', mailaiText('继续调整'), 'sliders');
      }
      if (!submit.hidden) {
        const adjust = button('refine', mailaiText('按要求调整'), 'spark', true);
        adjust.disabled = !instruction.value.trim();
        submit.append(adjust);
      }
      button('cancel', mailaiText('取消'));
    }
    if (!s.docked) place();
    if (focused) actions.querySelector('button:enabled')?.focus({preventScroll:true});
  }
  function stale() {
    react('idle');
    render('stale', mailaiText('正文或发件账号已变化，请重新选择后润色'));
  }
  async function generate(action) {
    const s = current;
    if (!valid(s)) return stale();
    if (Array.from(body.querySelectorAll('img,td,th,[contenteditable=false]')).some(node =>
      s.range.intersectsNode(node) && !node.contains(s.range.commonAncestorContainer))) {
      render('stale', mailaiText('选段包含图片或表格，请单独选择文字。'));
      return;
    }
    if (action !== 'retry') {
      // Refinements operate on the visible wording (including a translation).
      // Keep the source range and the request for an exact retry independent.
      s.input = s.suggestion || s.text;
      s.operation = ['formal','refine','another'].includes(action) ? 'polish' : action;
      s.direction = action === 'formal' ? mailaiText('使用更正式的商务措辞，保留原意。') :
        action === 'another' ? mailaiText('换一种自然的措辞表达相同的意思。') :
        action === 'refine' ? instruction.value.trim() : '';
    }
    if (Array.from(s.input).length > 5000) {
      render('stale', mailaiText('请每次选择不超过 5000 字。'));
      return;
    }
    s.html = body.innerHTML;
    const request = s.request = new AbortController();
    render('pending', mailaiText('小邮正在改写选段…'));
    react('working');
    try {
      const data = await api('/api/mail/compose/assist', {
        method:'POST', headers:{'Content-Type':'application/json'}, accountId:s.account,
        signal:request.signal, quietConnection:true,
        body:JSON.stringify({
          operation:s.operation, body_text:s.input, has_signature:true,
          user_instruction:[mailaiText('只修改选中的片段，保留原意和段落结构，不补写整封邮件。'),
            s.operation.startsWith('translate_') ? '' : mailaiText('沿用选段的语言。'), s.direction].filter(Boolean).join(' '),
        }),
      });
      if (current !== s || request.signal.aborted) return;
      if (!valid(s)) return stale();
      if (typeof data.content !== 'string' || !data.content.trim()) throw new Error();
      s.suggestion = s.text.match(/^\s*/)[0] + data.content.trim() + s.text.match(/\s*$/)[0];
      showChanges(s.text, s.suggestion);
      render('ready', s.suggestion === s.text ? mailaiText('这段文字无需修改。') : '');
      review.scrollTop = 0;
      react('ready');
    } catch {
      if (current !== s || request.signal.aborted) return;
      react('idle');
      render('error', mailaiText('改写未完成，原文已保留。'));
    }
  }
  function adjust() {
    const s = current;
    if (!valid(s)) return stale();
    s.docked = true;
    s.wasOpen = !panel.classList.contains('hidden');
    source.textContent = s.text;
    panel.classList.add('selection-editing');
    panel.append(view);
    render('ready');
    if (!s.wasOpen) toggleComposeAiPanel(true);
    instruction.focus({preventScroll:true});
  }
  function apply() {
    const s = current;
    if (!valid(s) || s.session.busy) return stale();
    const before = composeAiEditSnapshot();
    dismiss(true);
    if (!document.execCommand('insertText', false, s.suggestion)) {
      s.range.deleteContents();
      const text = document.createTextNode(s.suggestion);
      s.range.insertNode(text);
      s.range.setStartAfter(text);
      s.range.collapse(true);
      restore(s.range);
      body.dispatchEvent(new Event('input', {bubbles:true}));
    }
    rememberComposeSelection();
    clearComposePreflight();
    rememberComposeAiEdit(before, ['body'], mailaiText('局部润色'));
    queueDraftSave();
    refreshComposeAiContext();
    react('accepted');
    if (s.session.aiUndo && savedComposeRange) {
      current = {session:s.session, range:savedComposeRange.cloneRange(), undo:s.session.aiUndo};
      render('applied');
      current.expiry = setTimeout(dismiss, 5000);
    }
  }
  instruction.addEventListener('input', () => {
    if (submit.firstElementChild) submit.firstElementChild.disabled = !instruction.value.trim();
  });
  view.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
  view.addEventListener('click', async e => {
    const action = e.target.closest('button')?.dataset.rewrite;
    if (!action || !current) return;
    if (action === 'tools' || action === 'language') render(action);
    else if (action === 'cancel') dismiss(true);
    else if (action === 'adjust') adjust();
    else if (action === 'apply') apply();
    else if (action === 'undo') {
      const undo = current.undo;
      dismiss();
      if (draftSession.aiUndo === undo && undo.after.body === body.innerHTML) undoComposeAiEdit({silent:true});
      body.focus({preventScroll:true});
    } else if (action === 'settings') {
      if (await closeCompose()) showSystemView('ai');
    } else generate(action);
  });

  function selectionChanged() {
    clearTimeout(timer);
    if (dragging || !available() || view.contains(document.activeElement)) return;
    const selection = getSelection();
    const range = selection.rangeCount && selection.getRangeAt(0);
    if (range && sameRange(range, restored)) return;
    restored = null;
    if (!range || range.collapsed || !body.contains(range.commonAncestorContainer)) {
      if (current && !current.docked && current.phase !== 'applied') dismiss();
      return;
    }
    if (sameRange(range, current?.range)) return;
    dismiss();
    timer = setTimeout(() => {
      if (!available() || !selection.rangeCount || !sameRange(selection.getRangeAt(0), range) || range.collapsed ||
          !body.contains(range.commonAncestorContainer) || !selection.toString().trim()) return;
      // Selection includes paragraph breaks, while Range is used to guard the DOM boundaries.
      current = {range:range.cloneRange(), raw:range.toString(), text:selection.toString(),
        account:composeAccountId, session:draftSession};
      if (CSS.highlights && window.Highlight) CSS.highlights.set('compose-selection', new Highlight(current.range));
      resize.observe(card);
      resize.observe(editor);
      render('tools');
      react('look');
    }, 150);
  }
  document.addEventListener('selectionchange', selectionChanged);
  document.addEventListener('focusin', e => {
    if (!body.contains(e.target)) restored = null;
  });
  document.addEventListener('pointerdown', e => {
    if (view.contains(e.target)) return;
    restored = null;
    dragging = body.contains(e.target);
    if (current?.docked && panel.contains(e.target)) return;
    dismiss();
  }, true);
  function finishDrag() {
    if (!dragging) return;
    dragging = false;
    selectionChanged();
  }
  document.addEventListener('pointerup', finishDrag);
  document.addEventListener('pointercancel', finishDrag);
  body.addEventListener('input', () => dismiss());
  card.addEventListener('scroll', schedulePlace, true);
  window.addEventListener('resize', schedulePlace);
  window.addEventListener('keydown', e => {
    if (!current || e.isComposing || !available() || document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape' && current.phase !== 'applied') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (current.phase === 'language') render('tools');
      else dismiss(true);
    } else if (e.key === 'Tab' && e.target === body && !e.shiftKey && !current.docked) {
      e.preventDefault();
      actions.querySelector('button:enabled')?.focus({preventScroll:true});
    }
  }, true);
})();
