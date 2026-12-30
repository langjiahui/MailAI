/* Shared interaction primitives. Loaded before app.js so modal keys are contained. */
// WebKit can mark both a dialog's initial button and its restored opener
// :focus-visible after a pointer click. Keep native focus and the tab order.
(() => {
  const forcedColors = matchMedia('(forced-colors: active)');
  const marker = 'data-pointer-focus';
  const actionInputs = new Set(['button','reset','submit','image','checkbox','radio','range','color','file']);
  let pointer = false;

  function update(target) {
    if (!(target instanceof Element) || target === document.body || target === document.documentElement) return;
    // Text editing always needs a visible insertion target, including after a click.
    const editing = target.isContentEditable || target.matches('textarea,[role=textbox],[role=searchbox]') ||
      (target.localName === 'input' && !actionInputs.has(target.type));
    target.toggleAttribute(marker, pointer && !editing && !forcedColors.matches);
  }

  function setPointer(value) {
    if (value === pointer) return;
    pointer = value;
    update(document.activeElement);
  }
  // Capture before menus intercept keys. A mouse moving past a keyboard user
  // must never take away their indicator.
  window.addEventListener('pointerdown', () => setPointer(true), true);
  window.addEventListener('keydown', event => {
    if (!['Shift','Alt','Meta','Control'].includes(event.key)) setPointer(false);
  }, true);
  document.addEventListener('focusin', event => update(event.target), true);
  document.addEventListener('focusout', event => event.target.removeAttribute?.(marker), true);
  forcedColors.addEventListener('change', () => update(document.activeElement));
})();

const pendingDialogDismissals = new WeakMap();
function mailaiKeepDialogOpen(dialog) {
  pendingDialogDismissals.get(dialog)?.();
}

// Keep native dialogs in the top layer while they fade, including on WebKit.
function mailaiDismissDialog(dialog, ...result) {
  if (!dialog?.open || dialog.hasAttribute('data-dialog-exit')) return Promise.resolve(false);
  const finish = () => { dialog.close(...result); return true; };
  if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.hasAttribute('data-ui-motion-paused')) return Promise.resolve(finish());

  dialog.setAttribute('data-dialog-exit', '');
  const animation = dialog.getAnimations().find(item => item.animationName === 'mailaiDialogExit');
  if (!animation) {
    dialog.removeAttribute('data-dialog-exit');
    return Promise.resolve(finish());
  }
  const wasInert = dialog.inert;
  dialog.inert = true;
  const reset = () => {
    dialog.removeAttribute('data-dialog-exit');
    dialog.inert = wasInert;
  };
  return new Promise(resolve => {
    // A hidden or suspended WebView can freeze an animation's timeline.
    const timeout = setTimeout(complete, animation.effect.getComputedTiming().endTime + 100);
    function cleanup() {
      clearTimeout(timeout);
      pendingDialogDismissals.delete(dialog);
      dialog.removeEventListener('close', closed);
      reset();
    }
    function complete() {
      if (pendingDialogDismissals.get(dialog) !== closed) return;
      cleanup();
      resolve(dialog.open && finish());
    }
    function closed() {
      cleanup();
      resolve(false);
    }
    pendingDialogDismissals.set(dialog, closed);
    dialog.addEventListener('close', closed, {once:true});
    animation.finished.then(complete, complete);
  });
}

function mailaiWaitForDialogClose(dialog) {
  return new Promise(resolve => dialog.addEventListener('close', resolve, {once:true}));
}

// A secondary step belongs to the existing editor. show() retains native
// close events without adding a second modal, backdrop or top-layer focus trap.
function mailaiShowEditorPanel(panel, host) {
  if (!host) {
    panel.showModal();
    return;
  }
  const previous = document.activeElement;
  const original = panel.parentElement;
  const owner = host.closest('.compose-subdialog, .compose-modal, .attachment-center');
  const paused = [...host.children].filter(node => node !== panel && !node.inert);
  const top = host.scrollTop;
  const events = new AbortController();
  const {signal} = events;
  const cleanup = () => {
    if (signal.aborted || panel.open) return;
    events.abort();
    watch.disconnect();
    paused.forEach(node => node.inert = false);
    host.removeAttribute('data-edit-step');
    panel.removeAttribute('data-edit-panel');
    if (original && original !== host) original.append(panel);
    host.scrollTop = top;
    if (previous?.isConnected) previous.focus({preventScroll:true});
  };
  const dismiss = () => {
    if (panel.open) panel.close();
    cleanup();
  };
  const watch = new MutationObserver(() => {
    if (!host.contains(panel) || host.classList.contains('hidden') || owner?.classList.contains('hidden')) dismiss();
  });
  host.scrollTop = 0;
  host.setAttribute('data-edit-step', '');
  paused.forEach(node => node.inert = true);
  panel.setAttribute('data-edit-panel', '');
  host.append(panel);
  panel.addEventListener('close', cleanup, {capture:true, signal});
  host.addEventListener('close', dismiss, {signal});
  host.addEventListener('cancel', event => {
    if (event.target !== host) return;
    event.preventDefault();
    if (panel.dispatchEvent(new Event('cancel', {cancelable:true}))) dismiss();
  }, {signal});
  watch.observe(host, {childList:true, attributes:true, attributeFilter:['class']});
  if (owner) {
    watch.observe(owner, {attributes:true, attributeFilter:['class']});
    // A click on the outer backdrop may cancel this step only.
    owner.addEventListener('click', event => {
      if (host.contains(event.target) || panel.hasAttribute('data-edit-step')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (panel.dispatchEvent(new Event('cancel', {cancelable:true}))) dismiss();
    }, {capture:true, signal});
  }
  panel.show();
  return dismiss;
}

document.addEventListener('cancel', event => {
  const dialog = event.target;
  if (dialog.localName !== 'dialog' || !dialog.open) return;
  // Let each dialog's own cancel handler run first, including busy and dirty guards.
  dialog.addEventListener('cancel', cancel => {
    if (cancel.defaultPrevented) return;
    cancel.preventDefault();
    mailaiDismissDialog(dialog);
  }, {once:true});
}, true);

document.addEventListener('submit', event => {
  if (event.defaultPrevented) return;
  const form = event.target;
  const dialog = form.closest('dialog[open]');
  const method = event.submitter?.getAttribute('formmethod') ?? form.method;
  if (!dialog || method?.toLowerCase() !== 'dialog') return;
  event.preventDefault();
  mailaiDismissDialog(dialog, event.submitter?.value ?? '');
});

(() => {
  let activeDialog = null;
  window.mailaiAsk = ({title, message = '', confirmText = mailaiText('确认'), danger = false, securityTarget, value, label = title, maxLength = 200, host}) => {
    // A repeated click must not open another confirmation for the same action.
    if (activeDialog?.open) return Promise.resolve(value === undefined ? false : null);
    const previous = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.className = 'mailai-question';
    dialog.setAttribute('aria-labelledby', 'mailai-question-title');
    dialog.innerHTML = "<form><header class=\"dialog-dismiss-heading\"><h2 id=\"mailai-question-title\"></h2><button type=\"button\" data-question-close aria-label=\"关闭\" data-i18n-aria=\"dlg.close\" data-dialog-close><svg viewBox=\"0 0 20 20\" aria-hidden=\"true\"><path d=\"m5.5 5.5 9 9m0-9-9 9\"/></svg></button></header><p class=\"question-message\" id=\"mailai-question-message\"></p><label class=\"question-field\"><span></span><input autocomplete=\"off\"></label><footer><button type=\"button\" data-cancel><span data-i18n=\"ui.2cd0f3be8738\">取消</span></button><button type=\"submit\" data-confirm></button></footer></form>";
    dialog.querySelector('h2').textContent = title;
    const messageNode = dialog.querySelector('.question-message');
    messageNode.textContent = message; messageNode.hidden = !message;
    if (securityTarget) {
      dialog.classList.add('mail-security-confirm');
      const target = document.createElement('bdi');
      target.className = 'security-target';
      target.textContent = securityTarget;
      messageNode.append(target);
    }
    if (message) dialog.setAttribute('aria-describedby', 'mailai-question-message');
    const field = dialog.querySelector('.question-field'), input = field.querySelector('input');
    field.hidden = value === undefined;
    field.querySelector('span').textContent = label;
    input.value = value ?? ''; input.maxLength = maxLength;
    const confirm = dialog.querySelector('[data-confirm]');
    confirm.textContent = confirmText; confirm.classList.toggle('danger', danger);
    activeDialog = dialog;
    const editor = host || document.querySelector('dialog[data-edit-panel][open]') || document.querySelector('dialog:modal') ||
      previous?.closest('.contact-center-card, .todo-center-card, .compose-card');
    if (!editor) document.body.append(dialog);
    mailaiShowEditorPanel(dialog, editor);
    (value === undefined ? dialog.querySelector('[data-cancel]') : input).focus();
    if (value !== undefined) input.select();
    return new Promise(resolve => {
      let result = value === undefined ? false : null;
      dialog.querySelector('form').onsubmit = e => { e.preventDefault(); result = value === undefined ? true : input.value; mailaiDismissDialog(dialog); };
      dialog.querySelector('[data-cancel]').onclick = dialog.querySelector('[data-question-close]').onclick = () => mailaiDismissDialog(dialog);
      dialog.addEventListener('close', () => {
        if (activeDialog === dialog) activeDialog = null;
        dialog.remove();
        if (!activeDialog && previous?.isConnected && previous.getClientRects().length) previous.focus({preventScroll:true});
        resolve(result);
      }, {once:true});
    });
  };
  document.addEventListener('keydown', e => {
    if (!activeDialog || e.isComposing || e.keyCode === 229) return;
    // Keep editor/global shortcuts from acting behind a confirmation.
    if (e.key === 'Escape') { e.preventDefault(); mailaiDismissDialog(activeDialog); }
    if (e.key === 'Tab' && activeDialog.hasAttribute('data-edit-panel')) {
      const fields = [...activeDialog.querySelectorAll('button, input')].filter(el => el.getClientRects().length);
      const edge = e.shiftKey ? fields[0] : fields.at(-1);
      if (edge && edge === document.activeElement) {
        e.preventDefault();
        (e.shiftKey ? fields.at(-1) : fields[0]).focus();
      }
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') e.preventDefault();
    e.stopImmediatePropagation();
  }, true);

  // Keep unchanged nodes, input focus and scroll when background data refreshes.
  window.mailaiPatchRows = (host, html, keyAttribute, preserve = () => false) => {
    const template = document.createElement('template'); template.innerHTML = html;
    const existing = new Map([...host.children].filter(n => n.hasAttribute(keyAttribute)).map(n => [n.getAttribute(keyAttribute), n]));
    const actions = new Map([...host.children].filter(n => n.hasAttribute('data-patch-action')).map(n => [n.dataset.patchAction, n]));
    const focused = document.activeElement;
    const focusRow = focused?.closest('[' + keyAttribute + ']');
    const controls = 'button,input,select,textarea,a[href]';
    const focusKey = focusRow?.getAttribute(keyAttribute);
    const focusIndex = focusRow ? [...focusRow.querySelectorAll(controls)].indexOf(focused) : -1;
    const selection = (focused?.tagName === 'TEXTAREA' || (focused?.tagName === 'INPUT' && focused.type === 'text')) ? [focused.selectionStart,focused.selectionEnd] : null;
    const scroll = []; for (let n = host; n; n = n.parentElement) if (n.scrollHeight > n.clientHeight) scroll.push([n,n.scrollTop]);
    const desired = [...template.content.children].map(next => {
      // Keep an activating paging button attached while replacing surrounding
      // rows. WebKit can otherwise leave pointer activation unfinished after
      // the click handler removes its own target from the document.
      const action = actions.get(next.dataset.patchAction);
      if (action && action.tagName === next.tagName) {
        for (const attr of [...action.attributes]) {
          if (attr.name !== 'data-pointer-focus' && !next.hasAttribute(attr.name)) action.removeAttribute(attr.name);
        }
        for (const attr of next.attributes) action.setAttribute(attr.name, attr.value);
        action.replaceChildren(...next.childNodes);
        return action;
      }
      const old = existing.get(next.getAttribute(keyAttribute));
      if (!old) return next;
      // A temporary focus marker must not cause a background refresh to
      // replace an otherwise unchanged row in the middle of a click.
      const markup = old === focusRow ? old.outerHTML.replace(' data-pointer-focus=""', '') : old.outerHTML;
      if (markup === next.outerHTML || preserve(old)) return old;
      return next;
    });
    const keep = new Set(desired);
    for (const child of [...host.childNodes]) if (!keep.has(child)) child.remove();
    desired.forEach((node,i) => { if (host.children[i] !== node) host.insertBefore(node,host.children[i] || null); });
    if (focusIndex >= 0 && !focused.isConnected) {
      const row = [...host.children].find(n => n.getAttribute(keyAttribute) === focusKey);
      const control = row?.querySelectorAll(controls)[focusIndex];
      control?.focus({preventScroll:true});
      if (selection && (control?.tagName === 'TEXTAREA' || control?.type === 'text')) control.setSelectionRange(...selection);
    }
    scroll.forEach(([node,top]) => { node.scrollTop = top; });
  };

  let banner, checking = false, dismissedIssue = '', currentIssue = '', targetAccount = '';
  let pageHidden = false, unloadEvent = null;
  // Draft and todo protection run later in the same event dispatch. Check the
  // final cancellation state when a read is requested, including after a dialog.
  const leavingPage = () => pageHidden || Boolean(unloadEvent && !unloadEvent.defaultPrevented &&
    !(typeof unloadEvent.returnValue === 'string' && unloadEvent.returnValue));
  const activeGetControllers = new Set();
  window.mailaiTrackGetRequest = (controller, active) => {
    if (active && leavingPage()) return false;
    if (active) activeGetControllers.add(controller);
    else activeGetControllers.delete(controller);
    return true;
  };
  window.addEventListener('beforeunload', event => { unloadEvent = event; });
  // A fetch canceled by navigation can reject after pagehide. Do not start a
  // new recovery request in a document which is already being discarded.
  window.addEventListener('pagehide', () => {
    pageHidden = true;
    unloadEvent = null;
    for (const c of activeGetControllers) c.abort();
    activeGetControllers.clear();
  });
  window.addEventListener('pageshow', () => { pageHidden = false; unloadEvent = null; });
  let recoveryAction = null;
  function getBanner() {
    if (banner) return banner;
    banner = document.createElement('aside'); banner.id = 'connection-recovery'; banner.hidden = true;
    banner.innerHTML = "<span role=\"status\"></span><button type=\"button\"><span data-i18n=\"ui.9fada042cf88\">检查连接</span></button><button type=\"button\" aria-label=\"关闭连接提示\" data-i18n-aria=\"ui.7b4c6f739fc7\">" + desktopIcon('close') + "</button>";
    banner.querySelector('button').onclick = () => recoveryAction ? recoveryAction() : check();
    banner.lastElementChild.onclick = () => { dismissedIssue = currentIssue; banner.hidden = true; };
    document.body.append(banner); return banner;
  }
  async function check() {
    if (leavingPage() || checking) return; checking = true;
    const bar = getBanner(), button = bar.querySelector('button'); recoveryAction = null; currentIssue = 'local'; mailaiBindUI(button, "textContent", () => (mailaiText('检查连接'))); button.disabled = true;
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(),5000);
    try {
      const result = await fetch('/api/health',{signal:controller.signal,cache:'no-store'});
      if (!result.ok) throw new Error('health');
      const data = await result.json();
      if (!('imap_configured' in data)) throw new Error('health');
      mailaiBindUI(bar.querySelector('span'), "textContent", () => (mailaiText('本地服务已连接。请重试未完成的操作；发送状态不明时，先到任务与发件箱核对。')));
      bar.hidden = false;
    } catch (_) {
      if (leavingPage()) return;
      mailaiBindUI(bar.querySelector('span'), "textContent", () => (mailaiText('暂时连接不到本地服务。请确认 MailAI 正在运行，并使用启动时显示的地址。当前页面内容已保留。')));
      bar.hidden = false;
    } finally { clearTimeout(timeout); checking = false; button.disabled = false; }
  }
  window.mailaiConnectionFailed = () => { if (!checking && currentIssue !== 'local' && dismissedIssue !== 'local') check(); };
  window.mailaiServiceFailed = (kind, accountId = '') => {
    if (checking || currentIssue === 'local') return;
    const issue = kind + ':' + accountId;
    if (dismissedIssue === issue) return;
    const bar = getBanner(); currentIssue = issue; targetAccount = accountId;
    const account = (typeof _systemConfig !== 'undefined' ? _systemConfig?.accounts : [])?.find(a => a.id === accountId);
    mailaiBindUI(bar.querySelector('span'), "textContent", () => (kind === 'model'
      ? mailaiText('AI 服务暂时未能完成请求。邮件内容已保留，可重试或检查模型连接。')
      : mailaiTemplate`邮箱操作未完成${account?.user ? '（' + account.user + '）' : ''}。请检查邮箱连接；发送或移动结果不明时，先核对状态再重试。`));
    mailaiBindUI(bar.querySelector('button'), "textContent", () => (kind === 'model' ? mailaiText('模型设置') : mailaiText('邮箱设置')));
    recoveryAction = async () => {
      const selected = targetAccount;
      if (document.body.classList.contains('compose-open') && !(await closeCompose())) return;
      bar.hidden = true; dismissedIssue = currentIssue;
      showSystemView(kind === 'model' ? 'ai' : 'account');
      if (kind !== 'model' && selected) { selectedManagedAccountId = selected; renderAccountSelection(); }
      if (kind === 'model') document.getElementById('model-base-url')?.scrollIntoView({block:'center'});
    };
    bar.hidden = false;
  };
  window.mailaiConnectionRestored = () => {
    if (currentIssue !== 'local' || checking) return;
    currentIssue = ''; dismissedIssue = ''; if (banner) banner.hidden = true;
  };
})();
