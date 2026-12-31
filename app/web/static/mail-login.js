/* One mailbox entry; provider-specific credentials stay in existing account forms. */
(() => {
  const el = id => document.getElementById(id);
  const t = (zh, en) => document.documentElement.lang === 'en' ? en : zh;
  const providers = {
    qq: {name:'QQ / Foxmail', mark:'Q', note:()=>t('客户端授权码连接', 'Client authorization code'), url:'https://mail.qq.com/', domains:['qq.com','foxmail.com'], host:'imap.qq.com', smtp:'smtp.qq.com', guide:()=>t('打开 QQ 邮箱网页版，在设置中找到 POP3 / IMAP / SMTP 服务，开启 IMAP / SMTP 并生成授权码，再回到这里填写。网页版支持的扫码仅用于登录网页。', 'Open QQ Mail settings, enable IMAP / SMTP and generate a client authorization code. Return here to enter it. Website QR login signs you into the website only.')},
    exmail: {name:()=>t('腾讯企业邮箱', 'Tencent Enterprise Mail'), get mark() { return mailaiText('企'); }, note:()=>t('企业邮箱 · 客户端专用密码', 'Enterprise client password'), url:'https://exmail.qq.com/', host:'imap.exmail.qq.com', smtp:'smtp.exmail.qq.com', guide:()=>t('在企业邮箱网页版开启 IMAP / SMTP 服务；开启安全登录的邮箱，请获取客户端专用密码。没有相关设置时，请联系企业管理员。', 'Enable IMAP / SMTP in your enterprise mailbox. If secure sign-in is enabled, get a client-specific password. Contact your administrator if these settings are unavailable.')},
    google: {name:'Google / Gmail', mark:'G', note:()=>t('在 Google 官方页面授权', 'Authorize with Google'), oauth:true},
    gmailPassword: {name:'Gmail', hidden:true, host:'imap.gmail.com', smtp:'smtp.gmail.com', url:'https://myaccount.google.com/apppasswords', guide:()=>t('1. 在 Google 账号中开启两步验证。\n2. 打开应用专用密码页面，将应用名称填写为 MailAI，生成 16 位专用密码。\n3. 回到这里粘贴专用密码，点击“验证并连接”。请使用与上方相同的 Google 账号，不要填写 Google 登录密码。\n如果没有应用专用密码选项，工作或学校账号、仅使用安全密钥的账号及高级保护账号可能不支持，请使用官方授权或联系管理员。', '1. Enable 2-Step Verification in your Google Account.\n2. Open App passwords, name the app MailAI, and generate a 16-character password.\n3. Paste it here and click Verify and connect. Use the same Google Account as above, not your Google sign-in password.\nWork or school accounts, security-key-only accounts, and Advanced Protection may not support app passwords. Use official authorization or contact your administrator.')},
    microsoft: {name:'Microsoft / Outlook', mark:'M', note:()=>t('Outlook · Microsoft 365 国际版', 'Outlook · Microsoft 365 global'), oauth:true},
    netease: {name:()=>t('网易邮箱', 'NetEase Mail'), get mark() { return mailaiText('易'); }, note:()=>t('163 · 126 · Yeah 授权码', '163 · 126 · Yeah authorization code'), url:'https://mail.163.com/', domains:['163.com','126.com','yeah.net'], guide:()=>t('打开对应的网易邮箱网页版，在设置中开启 IMAP / SMTP 服务，按页面提示生成客户端授权密码。', 'Open your NetEase mailbox settings, enable IMAP / SMTP and generate a client authorization password.')},
    other: {name:()=>t('其他邮箱', 'Other mailbox'), note:()=>t('iCloud · 企业邮箱 · 自定义 IMAP', 'iCloud · Enterprise · Custom IMAP'), guide:()=>t('使用邮箱服务商提供的客户端授权码或应用专用密码。企业邮箱可向管理员获取 IMAP / SMTP 服务器信息，在高级设置中填写。', 'Use the client code or app password provided by your mail service. Ask your administrator for IMAP / SMTP settings if needed.')},
  };
  const text = value => typeof value === 'function' ? value() : value;
  const selection = {mail:'', onboarding:''};
  const drafts = new Map();
  const formFor = prefix => el(prefix === 'mail' ? 'mail-add-panel' : 'onboarding-form');
  const submitFor = prefix => el(prefix === 'mail' ? 'btn-connect-mail' : 'onboarding-submit');
  let session, context, returnFocus;
  const dialog = document.createElement('dialog');
  dialog.id = 'mail-login-dialog'; dialog.className = 'mail-login-dialog';
  dialog.setAttribute('aria-labelledby', 'mail-login-title');
  document.body.append(dialog);
  // With system keyboard access off, WebKit skips links and buttons. Keep
  // both the provider dialog and the first-run page keyboard navigable.
  function cycleTab(event, root = event.currentTarget) {
    if (event.key !== 'Tab' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const nodes = [...root.querySelectorAll('button,input,select,textarea,a[href],summary')]
      .filter(node => !node.disabled && node.tabIndex >= 0 && node.getClientRects().length &&
        (!node.closest('details:not([open])') || node.matches('summary')));
    if (!nodes.length) return;
    event.preventDefault();
    const index = nodes.indexOf(document.activeElement);
    const next = event.shiftKey ? (index <= 0 ? nodes.length - 1 : index - 1) : (index + 1) % nodes.length;
    nodes[next].focus();
  }
  dialog.addEventListener('keydown', cycleTab);
  async function request(path, data, timeout = 20000) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeout);
    try {
      return await api('/api/oauth/' + path, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data), signal:controller.signal});
    } catch (error) {
      if (controller.signal.aborted) throw new Error(t('等待授权服务超时，请检查连接。', 'Authorization timed out. Check the connection.'));
      throw error;
    } finally { clearTimeout(timer); }
  }
  const readStatus = flow => api('/api/oauth/status?state=' + encodeURIComponent(flow), {timeoutMs:6000});
  const cancelFlow = flow => request('cancel', {state:flow}, 6000);
  function externalLabel(link, label) {
    link.setAttribute('aria-label', label);
    link.textContent = label.replace(/ ↗$/, '');
    link.insertAdjacentHTML('beforeend', desktopIcon('external'));
  }
  function externalLink(link, label) {
    externalLabel(link, label);
    link.target = '_blank'; link.rel = 'noopener noreferrer';
    link.onclick = async event => {
      if (!window.pywebview?.api?.open_external_url) return;
      event.preventDefault();
      try {
        const result = await window.pywebview.api.open_external_url(link.href);
        if (result?.ok === false) throw new Error(t('未能打开浏览器，请重试。', 'Could not open the browser. Please retry.'));
      } catch (error) { toast(mailaiSystemMessage(error.message), 'error'); }
    };
  }
  const passwordLabel = key => key === 'gmailPassword' ? t('Google 应用专用密码', 'Google app password') : ['qq','netease'].includes(key) ? t('客户端授权码', 'Client authorization code') : t('客户端密码或授权码', 'Client password or authorization code');
  const passwordPlaceholder = key => key === 'gmailPassword' ? t('粘贴 Google 生成的 16 位应用专用密码', 'Paste the 16-character Google app password') : t('请输入邮箱提供的客户端密码或授权码', 'Enter the client password or authorization code');
  const credentialGuideTitle = key => key === 'gmailPassword' ? t('如何获取 Google 应用专用密码？', 'How do I get a Google app password?') : t('如何获取授权码或客户端密码？', 'How do I get a client code or password?');
  const credentialLinkText = key => key === 'gmailPassword' ? t('生成应用专用密码 ↗', 'Generate app password ↗') : key === 'exmail' ? t('获取客户端密码 ↗', 'Get client password ↗') : t('获取授权码 ↗', 'Get authorization code ↗');
  const current = run => session === run && dialog.open && !dialog.hasAttribute('data-dialog-exit');
  function dispose() {
    const previous = session; session = null;
    if (!previous) return;
    clearTimeout(previous.timer); clearTimeout(previous.expiry);
    if (previous.flow && !previous.finished && !previous.checking) previous.stop();
    if (el('mail-login-secret')) el('mail-login-secret').value = '';
  }
  function header(title, subtitle, back = false) {
    dialog.dataset.step = back ? 'connect' : 'provider';
    dialog.dataset.busy = 'false';
    dialog.innerHTML = `<header class="mail-login-head"><div><small>MailAI · ${back ? t('连接邮箱', 'Connect mailbox') : t('选择邮箱', 'Choose mailbox')}</small><h2 id="mail-login-title">${title}</h2><p>${subtitle}</p></div><button type="button" class="mail-login-close" aria-label="${t('关闭', 'Close')}" data-dialog-close>${desktopIcon('close')}</button></header><div class="mail-login-body"></div><footer class="mail-login-foot"><span>${t('邮箱数据保存在本机，账号之间独立存储。', 'Mailbox data is stored locally, separately for each account.')}</span>${back && !context.account ? `<button type="button" data-login-back>${t('更换服务商', 'Change provider')}</button>` : ''}</footer>`;
    dialog.querySelector('.mail-login-close').onclick = () => mailaiDismissDialog(dialog);
    dialog.querySelector('[data-login-back]')?.addEventListener('click', () => { context.user = el('mail-login-email')?.value.trim() || context.user; picker(); });
  }
  function providerForEmail(address) {
    if (!address.includes('@')) return '';
    const domain = address.toLowerCase().split('@').pop();
    if (['gmail.com','googlemail.com'].includes(domain)) return 'google';
    if (['outlook.com','hotmail.com','live.com','office365.com'].includes(domain)) return 'microsoft';
    if (['icloud.com','me.com','mac.com','yahoo.com','aliyun.com','sina.com','sohu.com','139.com'].includes(domain)) return 'other';
    return Object.keys(providers).find(key => providers[key].domains?.includes(domain)) || '';
  }
  function picker() {
    dispose();
    header(t('添加邮箱', 'Add mailbox'), t('选择邮箱服务商，使用对应的方式连接。', 'Choose your provider to connect your mailbox.'));
    const body = dialog.querySelector('.mail-login-body');
    const addressForm = document.createElement('form'); addressForm.className = 'mail-login-address-form';
    addressForm.innerHTML = `<label for="mail-login-address">${t('输入邮箱快速识别', 'Find your provider by email')}<span>${t('也可以直接选择下方服务商', 'Or choose a provider below')}</span></label><div class="mail-login-address-row"><input id="mail-login-address" type="email" autocomplete="email" placeholder="name@example.com" required><button type="submit" disabled>${t('继续', 'Continue')}${desktopIcon('forward')}</button></div><p id="mail-login-address-hint" aria-live="polite"></p>`;
    const address = addressForm.querySelector('input'), next = addressForm.querySelector('button'), addressHint = addressForm.querySelector('p');
    address.value = context.user;
    address.oninput = () => {
      context.user = address.value.trim();
      const key = address.validity.valid ? providerForEmail(context.user) : '';
      next.disabled = !address.validity.valid;
      grid.querySelectorAll('button').forEach(button => {
        const match = button.dataset.loginProvider === key;
        button.dataset.recommended = String(match);
        button.querySelector('.mail-login-provider-badge')?.remove();
        if (match) {
          const badge = document.createElement('span'); badge.className = 'mail-login-provider-badge'; badge.textContent = t('已识别', 'Matched'); button.append(badge);
        }
      });
      addressHint.textContent = key ? t('已识别邮箱服务商，可按回车继续。', 'Provider found. Press Enter to continue.') : context.user && address.validity.valid ? t('按回车核对企业服务器，或在下方选择服务商。', 'Press Enter to review server settings or choose a provider below.') : '';
    };
    addressForm.onsubmit = event => {
      event.preventDefault();
      if (!addressForm.reportValidity()) return;
      context.user = address.value.trim();
      routeAddress();
    };
    body.append(addressForm);
    const grid = document.createElement('div'); grid.className = 'mail-login-providers';
    for (const [key, provider] of Object.entries(providers)) {
      if (provider.hidden) continue;
      const button = document.createElement('button'); button.type = 'button'; button.dataset.loginProvider = key;
      const mark = document.createElement('span'); mark.className = 'mail-login-mark'; mark.setAttribute('aria-hidden','true');
      if (key === 'other') mark.innerHTML = desktopIcon('mail');
      else mark.textContent = provider.mark;
      const copy = document.createElement('span'), name = document.createElement('b'), note = document.createElement('small');
      name.textContent = text(provider.name); note.textContent = provider.note(); copy.append(name, note);
      button.append(mark, copy); button.onclick = () => { context.user = address.value.trim(); provider.oauth ? oauth(key) : credentials(key); };
      grid.append(button);
    }
    body.append(grid);
    // Capability is local to this installation. A known domain alone does not
    // mean that a registered desktop client is available.
    for (const note of grid.querySelectorAll('[data-login-provider="google"] small,[data-login-provider="microsoft"] small')) {
      note.textContent = t('正在检查登录方式…', 'Checking sign-in options…');
    }
    context.clients = api('/api/oauth/clients', {timeoutMs:6000});
    context.clients.then(clients => {
      if (!grid.isConnected) return;
      for (const key of ['google','microsoft']) {
        grid.querySelector(`[data-login-provider="${key}"] small`).textContent = clients[key]?.client_id
          ? t('可在官方页面授权', 'Official sign-in available')
          : key === 'google' ? t('未配置授权，可试应用专用密码', 'Sign-in not set up · App password if supported')
            : t('官方登录待管理员配置', 'Admin setup required');
      }
    }).catch(() => {
      for (const note of grid.querySelectorAll('[data-login-provider="google"] small,[data-login-provider="microsoft"] small')) {
        note.textContent = t('点击重新检查登录方式', 'Select to check again');
      }
      if (grid.isConnected) context.clients = null;
    });
    grid.onkeydown = event => {
      const buttons = [...grid.querySelectorAll('button')], index = buttons.indexOf(document.activeElement);
      const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
      const offset = {ArrowRight:1, ArrowLeft:-1, ArrowDown:columns, ArrowUp:-columns}[event.key];
      if (index >= 0 && offset !== undefined) { event.preventDefault(); buttons[(index + offset + buttons.length) % buttons.length].focus(); }
    };
    address.oninput();
    const hint = document.createElement('p'); hint.className = 'mail-login-caption';
    hint.textContent = t('企业自建 Exchange 或 Microsoft 365 国内版，请选择其他邮箱并使用管理员提供的 IMAP 设置。', 'For self-hosted Exchange or Microsoft 365 China, choose Other mailbox if your administrator supports IMAP.');
    body.append(hint);
    if (dialog.open) address.focus();
  }
  function infer(account) {
    const host = (account?.host || '').toLowerCase(), domain = (account?.user || '').split('@').pop().toLowerCase();
    if (host === providers.exmail.host) return 'exmail';
    if (host === providers.gmailPassword.host) return account.auth_type === 'oauth2' ? 'google' : 'gmailPassword';
    if (account?.auth_type === 'oauth2' && host === 'outlook.office365.com') return 'microsoft';
    return Object.keys(providers).find(key => providers[key].domains?.includes(domain)) || 'other';
  }
  function routeAddress() {
    const matching = (_systemConfig?.accounts || []).filter(account => account.user.toLowerCase() === context.user.toLowerCase());
    if (!context.account && matching.length === 1) context.account = matching[0];
    const key = context.account ? infer(context.account) : providerForEmail(context.user) || 'other';
    if (context.account?.auth_type === 'oauth2' && !providers[key].oauth) {
      toast(t('无法识别该邮箱的官方授权服务，请检查账号配置。', 'Cannot identify the OAuth provider for this account.'), 'error');
      return false;
    }
    if (providers[key].oauth) { oauth(key); return true; }
    credentials(key); return false;
  }
  function start(address) {
    return open({source:'onboarding', user:address.trim(), direct:true});
  }
  async function open(options = {}) {
    if (dialog.hasAttribute('data-dialog-exit')) await mailaiWaitForDialogClose(dialog);
    const source = options.source || 'mail';
    if (session?.busy || formFor(source).dataset.loginBusy === 'true') return;
    dispose();
    clearSecret(source);
    context = {source, account:options.account || null, user:options.account?.user || options.user || ''};
    returnFocus = document.activeElement;
    if (context.account || options.direct) {
      if (!routeAddress()) return;
    } else picker();
    if (!dialog.open) dialog.showModal();
    (el('mail-login-address') || el('mail-login-email'))?.focus();
  }
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    dispose();
    if (returnFocus?.isConnected) returnFocus.focus();
  });
  function profile(prefix) {
    const provider = providers[selection[prefix]];
    return provider?.host ? {provider:text(provider.name), detected:true, imap_host:provider.host, imap_port:993, smtp_host:provider.smtp, smtp_port:465, smtp_ssl:true, smtp_starttls:false} : null;
  }
  function clearSecret(prefix, clear = true) {
    const input = el(`${prefix}-password`);
    if (clear) input.value = '';
    input.type = 'password';
    updatePasswordToggle(prefix);
  }
  function connectionState(prefix, message = '', rejected = false) {
    if (message) clearSecret(prefix, rejected);
    if (prefix === 'onboarding') {
      if (!message) el('onboarding-error').classList.add('hidden');
    } else {
      const error = formFor(prefix).querySelector('.mail-login-credential-error');
      if (error) { error.hidden = !message; error.textContent = message; }
    }
  }
  function cancelLookup(draft) {
    if (!draft) return;
    clearTimeout(draft.timer);
    draft.lookup?.abort();
  }
  function reset(prefix) {
    cancelLookup(drafts.get(prefix));
    drafts.delete(prefix);
    selection[prefix] = '';
    clearSecret(prefix); connectionState(prefix);
    const form = formFor(prefix);
    delete form.dataset.loginProvider;
    form.querySelector('.mail-login-credential-guide')?.remove();
    form.querySelector('.mail-login-credential-error')?.remove();
    const user = el(`${prefix}-user`);
    user.value = ''; user.readOnly = false;
    user.setCustomValidity(''); user.removeAttribute('aria-invalid');
    el(`${prefix}-host`).readOnly = false;
    if (el(`${prefix}-login-address-error`)) el(`${prefix}-login-address-error`).hidden = true;
    setServers(prefix, {});
    el(`${prefix}-session`).checked = false;
    const confirm = el(`${prefix}-confirm-server`);
    confirm.checked = confirm.required = false;
    confirm.parentElement.hidden = true;
    if (prefix === 'onboarding') {
      form.classList.add('mail-login-await-provider');
      welcomeButton.hidden = false;
    }
    if (form.dataset.loginBusy !== 'true') submitFor(prefix).disabled = false;
  }
  function setServers(prefix, settings) {
    const field = name => el(`${prefix}-${name}`);
    field('host').value = settings.imap_host || settings.host || '';
    field('port').value = settings.imap_port ?? settings.port ?? 993;
    field('smtp-host').value = settings.smtp_host || '';
    field('smtp-port').value = settings.smtp_port ?? 465;
    field('imap-security').value = (settings.imap_ssl ?? settings.ssl) === false ? 'plain' : 'tls';
    field('smtp-security').value = settings.smtp_starttls ? 'starttls' : settings.smtp_ssl === false ? 'plain' : 'tls';
    field('verify-ssl').checked = settings.verify_ssl !== false;
    field('smtp-verify-ssl').checked = settings.smtp_verify_ssl !== false;
  }
  const serverFields = ['host','port','smtp-host','smtp-port','imap-security','smtp-security','verify-ssl','smtp-verify-ssl'];
  function serverKey(prefix) {
    return JSON.stringify(serverFields.map(name => {
      const input = el(`${prefix}-${name}`);
      return input.type === 'checkbox' ? input.checked : input.value.trim();
    }));
  }
  function updateAccess(prefix) {
    const draft = drafts.get(prefix);
    if (!draft || formFor(prefix).dataset.loginBusy === 'true') return;
    const input = el(`${prefix}-confirm-server`);
    submitFor(prefix).disabled = ['pending','empty'].includes(draft.mode) || (input.required && !input.checked);
  }
  function serverHint(prefix) {
    const draft = drafts.get(prefix);
    if (!draft) return '';
    if (draft.mode === 'empty') return t('请输入完整邮箱地址。', 'Enter your full email address.');
    if (draft.mode === 'pending') return t('正在识别收发服务器…', 'Looking up mail servers…');
    if (draft.mode === 'failed') return t('无法识别服务器，请按服务商提供的信息手动填写。', 'Lookup failed. Enter the server settings provided by your mail service.');
    if (draft.mode === 'inferred') return t('服务器由域名推测，请先与管理员核对。', 'These servers are suggestions. Check them with your administrator.');
    if (draft.mode === 'manual') return t('请核对手动填写的服务器和加密方式。', 'Check your server addresses and connection security.');
    if (draft.mode === 'saved') return t('沿用此账号保存的服务器设置。', 'Using the settings saved for this mailbox.');
    return t('已识别服务器，将同时验证收件和发件。', 'Servers found. Both receiving and sending will be checked.');
  }
  function renderServers(prefix, mode) {
    const draft = drafts.get(prefix);
    const field = name => el(`${prefix}-${name}`);
    const details = field('host').closest('details');
    draft.mode = mode;
    draft.servers = serverKey(prefix);
    const plain = ['imap-security', 'smtp-security'].some(name => field(name).value === 'plain');
    const unsafe = plain || !field('verify-ssl').checked || !field('smtp-verify-ssl').checked;
    const manual = ['manual','inferred','failed'].includes(mode);
    const confirm = field('confirm-server');
    confirm.required = unsafe || manual;
    confirm.checked = false;
    confirm.parentElement.hidden = !confirm.required;
    confirm.parentElement.classList.toggle('unsafe', unsafe);
    if (confirm.required) {
      details.open = true;
      mailaiBindUI(confirm.nextElementSibling, 'textContent', () => unsafe
        ? t('连接未加密或未校验证书，账号和邮件可能泄露。我了解风险并确认这些设置。', 'Encryption or certificate checks are off. I understand the risk of exposing credentials and mail, and confirm these settings.')
        : t('已核对收发服务器和加密方式。', 'I have checked both servers and connection security.'));
    }
    const hint = field('provider-hint');
    hint.classList.toggle('manual', manual);
    hint.setAttribute('role','status');
    mailaiBindUI(hint, 'textContent', () => serverHint(prefix));
    updateAccess(prefix);
  }
  // Each form owns a single address/provider draft. Replace the draft before
  // scheduling discovery, so even an A → B → A switch rejects the first A.
  function bindAddress(prefix, account = null, delay = 0) {
    cancelLookup(drafts.get(prefix));
    clearSecret(prefix); connectionState(prefix);
    const user = el(`${prefix}-user`);
    el(`${prefix}-session`).checked = false;
    el(`${prefix}-host`).closest('details').open = false;
    const draft = {address:user.value.trim(), key:selection[prefix], account};
    drafts.set(prefix, draft);
    const preset = profile(prefix);
    validateAddress(prefix);
    setServers(prefix, {});
    if (!draft.address || !user.validity.valid) return renderServers(prefix, 'empty');
    if (account) {
      // Older records can lack SMTP settings. Only supply a fixed provider
      // fallback for the exact saved IMAP host, never overwrite saved values.
      const defaults = preset?.imap_host === account.host ? {smtp_host:preset.smtp_host} : {};
      setServers(prefix, {...defaults, ...account});
      return renderServers(prefix, el(`${prefix}-smtp-host`).value ? 'saved' : 'manual');
    }
    if (preset) {
      setServers(prefix, preset);
      return renderServers(prefix, 'preset');
    }
    renderServers(prefix, 'pending');
    if (delay) draft.timer = setTimeout(() => discover(draft.address, prefix), delay);
    else void discover(draft.address, prefix);
  }
  async function discover(email, prefix) {
    const draft = drafts.get(prefix);
    if (!draft || draft.address !== email || draft.mode !== 'pending' || draft.lookup) return;
    draft.lookup = new AbortController();
    const currentLookup = () => drafts.get(prefix) === draft && !draft.lookup.signal.aborted &&
      el(`${prefix}-user`).value.trim() === email && draft.servers === serverKey(prefix);
    try {
      // Discovery only needs the domain. Keep real addresses out of GET logs.
      const domain = email.split('@').pop().toLowerCase();
      const value = await api('/api/system/mail/discover?email=' + encodeURIComponent('lookup@' + domain),
        {signal:draft.lookup.signal, timeoutMs:8000});
      if (!currentLookup()) return;
      if (!value?.imap_host || !value.smtp_host || (value.domain && value.domain !== domain)) {
        return renderServers(prefix, 'failed');
      }
      setServers(prefix, value);
      renderServers(prefix, value.detected ? 'preset' : 'inferred');
    } catch (_) {
      if (currentLookup()) renderServers(prefix, 'failed');
    }
  }
  function editServer(prefix) {
    const draft = drafts.get(prefix);
    if (!draft || draft.servers === serverKey(prefix)) return;
    cancelLookup(draft);
    clearSecret(prefix); connectionState(prefix);
    renderServers(prefix, 'manual');
  }
  function beforeSubmit(prefix) {
    const draft = drafts.get(prefix), form = formFor(prefix);
    if (!draft || draft.key !== selection[prefix] || form.dataset.loginBusy === 'true') return false;
    const user = el(`${prefix}-user`);
    if (draft.address !== user.value.trim() || (draft.account && draft.address !== draft.account.user) ||
        (prefix === 'mail' && (form.dataset.accountId || '') !== (draft.account?.id || ''))) {
      if (draft.account) user.value = draft.account.user;
      bindAddress(prefix, draft.account);
      return false;
    }
    if (draft.servers !== serverKey(prefix)) { editServer(prefix); return false; }
    validateAddress(prefix);
    updateAccess(prefix);
    return !submitFor(prefix).disabled && user.form.reportValidity();
  }
  function decorate(prefix, key, account) {
    clearSecret(prefix);
    selection[prefix] = key;
    el(`${prefix}-user`).setCustomValidity('');
    const provider = providers[key], form = el(prefix === 'mail' ? 'mail-add-panel' : 'onboarding-form');
    form.dataset.loginProvider = key;
    form.querySelector('.mail-login-credential-guide')?.remove();
    const guide = document.createElement('div'); guide.className = 'mail-login-credential-guide';
    const row = document.createElement('div'); row.className = 'mail-login-credential-heading';
    if (prefix === 'mail') row.innerHTML = desktopIcon('mail');
    const name = document.createElement('b'); name.textContent = text(provider.name); row.append(name);
    if (!account) {
      const change = document.createElement('button'); change.type = 'button'; change.textContent = t('更换', 'Change');
      change.onclick = () => open({source:prefix, user:el(`${prefix}-user`).value.trim()}); row.append(change);
    }
    const details = document.createElement('details'), summary = document.createElement('summary'), copy = document.createElement('p');
    summary.textContent = credentialGuideTitle(key); copy.textContent = provider.guide(); details.append(summary, copy);
    if (key === 'gmailPassword') {
      details.open = prefix === 'mail';
      const verification = document.createElement('a'); verification.href = 'https://myaccount.google.com/signinoptions/two-step-verification';
      externalLink(verification, t('开启两步验证 ↗', 'Enable 2-Step Verification ↗')); details.append(verification);
    }
    if (provider.url) {
      const link = document.createElement('a'); link.href = provider.url;
      externalLink(link, credentialLinkText(key));
      const links = document.createElement('div'); links.className = 'mail-login-guide-actions'; links.append(details, link);
      guide.append(row, links);
    }
    if (!provider.url) guide.append(row, details);
    el(`${prefix}-user`).closest('label').before(guide);
    form.querySelector('.mail-login-credential-error')?.remove();
    if (prefix === 'mail') {
      const error = document.createElement('p'); error.className = 'mail-login-credential-error'; error.hidden = true;
      error.setAttribute('role','alert');
      form.querySelector('.connection-actions').before(error);
    }
    const label = el(`${prefix}-password`).closest('label').querySelector('span');
    label.removeAttribute('data-i18n'); label.textContent = passwordLabel(key);
    const input = el(`${prefix}-password`); input.removeAttribute('data-i18n-placeholder');
    input.placeholder = passwordPlaceholder(key);
    input.oninput = () => { if (selection[prefix] === 'gmailPassword') input.value = input.value.replace(/\s/g, ''); };
    if (!input.parentElement.classList.contains('mail-login-password-wrap')) {
      const wrap = document.createElement('div'); wrap.className = 'mail-login-password-wrap'; input.before(wrap); wrap.append(input);
      const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'mail-login-password-toggle';
      toggle.setAttribute('aria-controls', input.id);
      wrap.append(toggle); toggle.onclick = () => { input.type = input.type === 'password' ? 'text' : 'password'; updatePasswordToggle(prefix); };
    }
    updatePasswordToggle(prefix);
    const errorId = `${prefix}-login-address-error`;
    if (!el(errorId)) {
      const mismatch = document.createElement('small'); mismatch.id = errorId; mismatch.className = 'mail-login-address-error'; mismatch.hidden = true;
      el(`${prefix}-user`).after(mismatch); el(`${prefix}-user`).setAttribute('aria-describedby', errorId);
    }
    bindAddress(prefix, account);
  }
  function updatePasswordToggle(prefix) {
    const input = el(`${prefix}-password`), toggle = input.parentElement.querySelector('.mail-login-password-toggle');
    if (!toggle) return;
    const shown = input.type === 'text'; toggle.setAttribute('aria-pressed', String(shown));
    toggle.setAttribute('aria-label', shown ? t('隐藏客户端密码', 'Hide client password') : t('显示客户端密码', 'Show client password'));
    toggle.title = toggle.getAttribute('aria-label');
    toggle.innerHTML = desktopIcon(shown ? 'eyeOff' : 'eye');
  }
  function validateAddress(prefix) {
    const input = el(`${prefix}-user`), domains = providers[selection[prefix]]?.domains;
    const domain = input.value.trim().toLowerCase().split('@').pop();
    const message = domains && input.value.includes('@') && !domains.includes(domain) ? t('邮箱地址与所选服务商不符，请更换服务商。', 'This address does not match the provider. Please change provider.') : '';
    input.setCustomValidity(message); input.setAttribute('aria-invalid', String(!!message || input.validity.typeMismatch));
    const hint = el(`${prefix}-login-address-error`); if (hint) { hint.textContent = message; hint.hidden = !message; }
  }
  function credentials(key) {
    const {source, account} = context;
    returnFocus = null;
    if (dialog.open) dialog.close();
    if (source === 'onboarding') {
      el('onboarding-form').classList.remove('mail-login-await-provider');
      el('mail-login-onboarding').hidden = true;
      el('onboarding-user').value = account?.user || context.user;
      el('onboarding-user').readOnly = !!account;
      el('onboarding-host').readOnly = !!account;
    } else {
      openMailAddPanel(account, true);
      if (!account) {
        el('mail-user').value = context.user;
        el('mail-add-title').textContent = t('连接邮箱', 'Connect mailbox');
        el('btn-connect-mail').querySelector('span').textContent = t('验证并连接', 'Verify and connect');
      }
    }
    el(`${source}-password`).type = 'password';
    const advanced = formFor(source).querySelector('.mail-advanced,.onboarding-advanced');
    if (advanced) advanced.open = false;
    decorate(source, key, account);
    const user = el(`${source}-user`);
    (user.value && user.validity.valid ? el(`${source}-password`) : user).focus();
  }
  async function oauth(key) {
    dispose();
    const owner = context, provider = providers[key], run = {key, flow:'', busy:false, clients:null, finished:false, attempt:0}; session = run;
    header(text(provider.name), t('在系统浏览器中授权，返回后自动验证并连接邮箱。', 'Authorize in your browser; MailAI then verifies and connects the mailbox.'), true);
    dialog.querySelector('.mail-login-body').innerHTML = `<form id="mail-login-oauth-form"><label>${t('要连接的邮箱', 'Mailbox to connect')}<input id="mail-login-email" type="email" required autocomplete="email" placeholder="name@example.com"></label><p class="mail-login-caption">${t('请在官方页面选择同一个邮箱。MailAI 不收集你的登录密码。', 'Choose the same mailbox on the official page. MailAI does not collect your sign-in password.')}</p><div id="mail-login-capability" class="mail-login-capability" role="status"></div><button type="submit" id="mail-login-authorize" class="mail-login-primary" disabled>${t('前往官方授权', 'Authorize with provider')}</button><a id="mail-login-browser-link" target="_blank" rel="noopener noreferrer" hidden>${t('重新打开官方授权页面 ↗', 'Reopen official authorization ↗')}</a><p id="mail-login-status" role="status" aria-live="polite"></p></form><details class="mail-login-admin"><summary>${t('管理员接入设置', 'Administrator setup')}</summary><p>${t('由应用维护者或企业管理员配置已注册的桌面应用。普通用户无需填写客户端信息。', 'An app maintainer or administrator configures the registered desktop application. Mailbox users do not need to enter client details.')}</p><form id="mail-login-admin-form"><label>Client ID<input id="mail-login-client" required maxlength="300" autocomplete="off"></label>${key === 'google' ? `<label>${t('桌面应用客户端密钥（如需）', 'Desktop client secret (if required)')}<input id="mail-login-secret" type="password" autocomplete="new-password" placeholder="${t('已有密钥可留空', 'Leave blank to keep the saved secret')}"></label>` : ''}<p>${key === 'google' ? t('使用 Google 桌面应用客户端，启用邮箱访问权限，并完成适用的应用验证。回调使用 127.0.0.1 随机端口。', 'Use a Google desktop client with mail access and the applicable app verification. Callback uses 127.0.0.1 on a random port.') : t('使用 Microsoft 桌面公共客户端，启用 IMAP / SMTP 委派权限及离线访问；企业可能要求管理员许可。回调使用 localhost 随机端口。', 'Use a Microsoft desktop public client with delegated IMAP / SMTP and offline access. Enterprise policy may require admin consent. Callback uses localhost on a random port.')}</p><button type="submit">${t('保存接入配置', 'Save configuration')}</button><p id="mail-login-admin-status" role="status" aria-live="polite"></p></form></details>`;
    const email = el('mail-login-email'), action = el('mail-login-authorize'), status = el('mail-login-status'), capability = el('mail-login-capability');
    const setup = document.createElement('section'); setup.className = 'mail-login-setup'; setup.hidden = true;
    const explanation = document.createElement('p');
    explanation.textContent = key === 'google' ? t('如果你的 Google 账号支持应用专用密码，可用它连接。工作或学校账号请先向管理员确认。', 'If your Google Account supports app passwords, use one below. Check with your administrator for a work or school account.') : t('请联系管理员开通 Microsoft 官方登录。若组织提供独立的 IMAP 和 SMTP 设置，可更换服务商，选择“其他邮箱”。', 'Ask your administrator to enable Microsoft sign-in. If your organization provides separate IMAP and SMTP settings, choose Other mailbox instead.');
    setup.append(explanation);
    if (key === 'google' && !context.account) {
      const alternative = document.createElement('button'); alternative.id = 'mail-login-gmail-password'; alternative.type = 'button'; alternative.className = 'mail-login-primary';
      alternative.textContent = t('使用 Gmail 应用专用密码连接', 'Connect with a Gmail app password');
      alternative.onclick = () => { if (run.busy || !oauthForm.reportValidity()) return; context.user = email.value.trim(); credentials('gmailPassword'); };
      setup.append(alternative);
    }
    const configure = document.createElement('button'); configure.id = 'mail-login-configure'; configure.type = 'button';
    configure.textContent = t('配置官方登录（应用维护者）', 'Set up official sign-in (app maintainer)');
    configure.onclick = () => { dialog.querySelector('.mail-login-admin').open = true; el('mail-login-client').focus(); };
    setup.append(configure); el('mail-login-oauth-form').after(setup);
    if (key === 'google') {
      const help = document.createElement('p');
      help.textContent = t('在 Google Cloud 创建项目，设置 Google Auth Platform 的品牌信息、受众和邮箱访问权限（https://mail.google.com/），然后创建“桌面应用”类型的 OAuth 客户端。测试模式需添加要连接的邮箱为测试用户。将 Client ID 和客户端密钥填入下方，保存后再点击“前往官方授权”。', 'Create a Google Cloud project, configure branding, audience and mail access (https://mail.google.com/) in Google Auth Platform, then create a Desktop app OAuth client. In testing mode, add the mailbox as a test user. Enter its Client ID and secret below, save, then authorize.');
      const consoleLink = document.createElement('a'); consoleLink.href = 'https://console.cloud.google.com/auth/clients';
      externalLink(consoleLink, t('打开 Google Cloud 配置 ↗', 'Open Google Cloud setup ↗'));
      el('mail-login-admin-form').before(help, consoleLink);
    }
    const cancel = document.createElement('button'); cancel.id = 'mail-login-cancel-auth'; cancel.type = 'button'; cancel.hidden = true;
    cancel.textContent = t('取消授权', 'Cancel authorization'); action.after(cancel);
    const isAttempt = attempt => current(run) && run.attempt === attempt;
    const client = el('mail-login-client'), adminForm = el('mail-login-admin-form'), oauthForm = el('mail-login-oauth-form'), link = el('mail-login-browser-link');
    link.onclick = event => {
      if (!window.pywebview?.api?.open_external_url) return;
      event.preventDefault();
      window.pywebview.api.open_external_url(link.href).catch(() => { if (current(run)) status.textContent = t('未能打开浏览器，请稍后重试此链接。', 'Could not open the browser. Try this link again.'); });
    };
    adminForm.querySelectorAll('input,button').forEach(node => node.disabled = true);
    email.value = context.account?.user || context.user || (context.source === 'onboarding' ? el('onboarding-user').value : '');
    email.readOnly = !!context.account;
    if (dialog.open) email.focus();
    function available() {
      const ready = !!run.clients?.[key]?.client_id;
      capability.textContent = ready ? t('官方授权已配置', 'Official authorization configured') : t('尚未配置官方登录，暂时无法跳转授权页面。', 'Official sign-in is not configured; the authorization page is unavailable.');
      if (ready) capability.insertAdjacentHTML('afterbegin', desktopIcon('check'));
      capability.dataset.ready = String(ready); action.disabled = !ready || run.busy;
      action.hidden = !ready; setup.hidden = ready;
      oauthForm.querySelector('.mail-login-caption').hidden = !ready;
      dialog.querySelector('.mail-login-head p').textContent = ready ? t('在系统浏览器中授权，返回后自动验证并连接邮箱。', 'Authorize in your browser; MailAI then verifies and connects the mailbox.') : t('选择下方连接方式，或由应用维护者配置官方登录。', 'Choose a connection method below, or ask the app maintainer to set up official sign-in.');
    }
    function lock(value) {
      run.busy = value;
      email.readOnly = value || !!context.account;
      adminForm.querySelectorAll('input,button').forEach(node => node.disabled = value);
      dialog.querySelector('[data-login-back]')?.toggleAttribute('disabled', value);
      action.disabled = value || !run.clients?.[key]?.client_id;
      action.textContent = value ? t('等待官方授权…', 'Waiting for authorization…') : t('前往官方授权', 'Authorize with provider');
      status.setAttribute('aria-busy', String(value));
      dialog.dataset.busy = String(value);
    }
    function stopPolling() {
      clearTimeout(run.timer); clearTimeout(run.expiry);
      cancel.hidden = true; link.hidden = true; link.removeAttribute('href');
    }
    function failure(message) {
      if (!current(run)) return;
      stopPolling(); run.flow = '';
      status.textContent = mailaiSystemMessage(message); status.dataset.error = 'true'; lock(false);
      action.textContent = t('重新授权', 'Try authorization again');
    }
    async function connected(result) {
      if (run.finished) return;
      run.finished = true; stopPolling(); run.flow = '';
      if (context !== owner) {
        toast(t('上一笔授权已完成，请刷新查看账号。', 'The previous sign-in completed. Refresh to see the account.'), 'warn');
        return;
      }
      if (dialog.open) { returnFocus = null; dialog.close(); }
      const managedAccountId = owner.source === 'mail' ? owner.account?.id : undefined;
      try {
        await window.mailaiStart.connected({...result, managedAccountId}, 'oauth');
      } catch (_) {
        toast(t('邮箱已连接，请重新载入工作台。', 'Mailbox connected. Reload the workspace.'), 'warn');
      }
    }
    // A dropped HTTP response is not proof that the account did not commit.
    // Only read the same flow until it is settled. Never replay "complete".
    async function reconcile(cancelFirst, note = '') {
      if (run.checking || run.finished) return;
      const flow = run.flow;
      ++run.attempt; stopPolling(); run.checking = true; run.uncertain = false;
      if (current(run)) {
        lock(true);
        status.textContent = t('正在核实本次授权结果…', 'Checking the result of this sign-in…');
      }
      let result = flow ? null : {status:'canceled'};
      if (flow && cancelFirst) {
        try { result = await cancelFlow(flow); } catch (_) {}
      }
      for (let retry = 0; flow && retry < 3; retry++) {
        if (['canceled','expired','failed','complete'].includes(result?.status)) break;
        if (retry) await new Promise(resolve => setTimeout(resolve, 1100));
        try {
          result = await readStatus(flow);
          if (['waiting','ready','exchanging'].includes(result.status)) result = await cancelFlow(flow);
        } catch (_) {}
      }
      run.checking = false;
      if (result?.status === 'complete') return connected(result);
      const settled = ['canceled','failed','expired'].includes(result?.status);
      const unknown = t('登录结果暂时无法确认，请核实后再继续。', 'Sign-in status is not available. Check the result before continuing.');
      if (settled) run.flow = '';
      if (!current(run)) {
        if (!settled) toast(unknown, 'warn');
        return;
      }
      if (!settled) {
        run.uncertain = true;
        lock(false); email.readOnly = true;
        adminForm.querySelectorAll('input,button').forEach(node => node.disabled = true);
        dialog.querySelector('[data-login-back]')?.setAttribute('disabled','');
        action.textContent = t('核实登录结果', 'Check sign-in result');
        status.dataset.error = 'true'; status.textContent = unknown;
        return;
      }
      if (result.status === 'canceled' && !note) {
        delete status.dataset.error; lock(false);
        status.textContent = t('已取消本次授权，邮箱地址仍保留。', 'Authorization canceled. Your email address is kept.');
      } else failure(result.message || note || t('授权未完成或已过期，请重试。', 'Authorization failed or expired. Please try again.'));
    }
    run.stop = () => reconcile(true);
    cancel.onclick = run.stop;
    async function finish(attempt) {
      if (!isAttempt(attempt)) return;
      link.hidden = true;
      cancel.textContent = t('停止等待', 'Stop waiting');
      action.textContent = t('正在验证邮箱…', 'Verifying mailbox…');
      status.textContent = t('授权成功，正在验证收件和发件服务…', 'Authorized. Verifying receiving and sending…');
      try {
        const payload = {state:run.flow};
        if (window.mailaiStart?.restoring) payload.defer_initialization = true;
        const result = await request('complete', payload, 70000);
        if (isAttempt(attempt)) await connected(result);
      } catch (error) {
        if (isAttempt(attempt)) await reconcile(false, error.message);
      }
    }
    async function poll(attempt) {
      if (!isAttempt(attempt)) return;
      try {
        const result = await readStatus(run.flow);
        if (!isAttempt(attempt)) return;
        run.errors = 0;
        if (result.status === 'ready') return finish(attempt);
        if (result.status === 'complete') return connected(result);
        if (['waiting','exchanging','connecting','committing'].includes(result.status)) {
          status.textContent = result.status === 'waiting' ? t('请在官方页面完成授权，完成后会自动连接。', 'Complete authorization on the official page to connect automatically.') : t('正在核对官方授权…', 'Checking authorization…');
          run.timer = setTimeout(() => poll(attempt), 1800);
        } else failure(result.message || t('授权未完成或已过期，请重试。', 'Authorization failed or expired. Please try again.'));
      } catch (_) {
        if (!isAttempt(attempt)) return;
        if (++run.errors >= 3) return reconcile(true, t('无法读取授权状态，本次登录已停止。请检查连接后重试。', 'Sign-in stopped after repeated status errors. Check your connection and retry.'));
        status.textContent = t('暂时无法读取授权状态，正在重试…', 'Cannot read authorization status; retrying…');
        run.timer = setTimeout(() => poll(attempt), 3000);
      }
    }
    oauthForm.onsubmit = async event => {
      event.preventDefault(); if (run.busy || !run.clients?.[key]?.client_id || !oauthForm.reportValidity()) return;
      if (run.uncertain) return reconcile(false);
      const attempt = ++run.attempt;
      lock(true); delete status.dataset.error; link.hidden = true;
      cancel.hidden = false; cancel.textContent = t('取消授权', 'Cancel authorization');
      run.errors = 0;
      status.textContent = t('正在打开官方授权页面…', 'Opening official authorization…');
      try {
        const result = await request('start', {provider:key, user:email.value.trim()});
        if (!isAttempt(attempt)) { await cancelFlow(result.state); return; }
        run.flow = result.state;
        link.href = result.url; link.hidden = false;
        status.textContent = t('请在浏览器中完成授权，MailAI 会自动连接邮箱。', 'Finish authorization in your browser. MailAI will connect automatically.');
        const lifetime = Math.max(0, Math.min(600, Number(result.expires_in ?? 600))) * 1000;
        run.expiry = setTimeout(() => {
          if (isAttempt(attempt)) void reconcile(true, t('官方登录已过期，请重新授权。', 'Sign-in expired. Please authorize again.'));
        }, lifetime);
        run.timer = setTimeout(() => poll(attempt), 1000);
        if (window.pywebview?.api?.open_external_url) {
          const opened = await window.pywebview.api.open_external_url(result.url);
          if (opened?.ok === false && isAttempt(attempt)) status.textContent = t('请点击上方链接打开官方授权页面。', 'Use the link above to open the authorization page.');
        } else link.click();
      } catch (error) { if (!isAttempt(attempt)) return; if (run.flow) status.textContent = t('请点击上方链接完成授权。', 'Use the link above to finish authorization.'); else failure(error.message); }
    };
    adminForm.onsubmit = async event => {
      event.preventDefault(); if (run.busy || run.uncertain || !adminForm.reportValidity()) return;
      lock(true); const adminStatus = el('mail-login-admin-status');
      adminStatus.textContent = t('正在保存…', 'Saving…');
      try {
        await request('clients', {provider:key, client_id:client.value.trim(), client_secret:el('mail-login-secret')?.value || ''});
        if (!current(run)) return;
        if (el('mail-login-secret')) el('mail-login-secret').value = '';
        run.clients = await (owner.clients = api('/api/oauth/clients', {timeoutMs:6000}));
        if (current(run)) { available(); adminStatus.textContent = t('接入配置已保存，可以开始官方授权。', 'Configuration saved. Official authorization is ready.'); }
      } catch (error) { if (current(run)) adminStatus.textContent = mailaiSystemMessage(error.message); }
      finally { if (current(run)) lock(false); }
    };
    capability.textContent = t('正在检查官方授权配置…', 'Checking authorization configuration…');
    try {
      run.clients = await (owner.clients || api('/api/oauth/clients', {timeoutMs:6000}));
      if (!current(run)) return;
      client.value = run.clients[key]?.client_id || ''; available();
      adminForm.querySelectorAll('input,button').forEach(node => node.disabled = false);
    } catch (error) { if (current(run)) { capability.textContent = t('读取授权配置失败，请关闭后重试。', 'Could not load authorization settings. Close and try again.'); failure(error.message); } }
  }
  const welcomeButton = document.createElement('button');
  welcomeButton.id = 'mail-login-onboarding'; welcomeButton.type = 'button'; welcomeButton.className = 'first-link';
  welcomeButton.onclick = () => open({source:'onboarding', user:el('first-address')?.value.trim()});
  el('onboarding-form').before(welcomeButton); el('onboarding-form').classList.add('mail-login-await-provider');
  ['mail','onboarding'].forEach(prefix => {
    const form = formFor(prefix);
    const user = el(`${prefix}-user`);
    const userChanged = () => {
      const draft = drafts.get(prefix);
      if (draft?.account) { user.value = draft.account.user; return; }
      if (draft && draft.address !== user.value.trim()) bindAddress(prefix, null, 220);
    };
    user.addEventListener('input', userChanged);
    user.addEventListener('change', userChanged);
    form.addEventListener('invalid', event => { const details = event.target.closest('details'); if (details) details.open = true; }, true);
    const label = document.createElement('label');
    label.className = 'check-row mail-login-confirm'; label.hidden = true;
    label.innerHTML = `<input type="checkbox" id="${prefix}-confirm-server"><span></span>`;
    el(`${prefix}-host`).closest('details').after(label);
    label.firstElementChild.addEventListener('change', () => updateAccess(prefix));
    for (const field of serverFields) el(`${prefix}-${field}`).addEventListener('input', () => editServer(prefix));
  });
  // Keep credentials and submit together after a resize. Expanded server
  // settings scroll like the other fields.
  const accountPanel = el('mail-add-panel')?.closest('.system-panel');
  if (accountPanel) new ResizeObserver(() => {
    if (!accountPanel.clientHeight || !document.activeElement.matches('#mail-user,#mail-password')) return;
    if (accountPanel.querySelector('.mail-advanced[open]')) return;
    const submit = el('btn-connect-mail');
    const top = el('mail-user').closest('label').getBoundingClientRect().top;
    const bounds = accountPanel.getBoundingClientRect();
    const bottom = submit.getBoundingClientRect().bottom;
    const scale = bounds.height / accountPanel.offsetHeight;
    if (bottom > bounds.bottom && bottom - top + 32 * scale <= bounds.height) {
      accountPanel.scrollTop += (bottom - bounds.bottom) / scale + 16;
    }
  }).observe(accountPanel);
  const addHint = el('btn-add-mail').querySelector('small'); addHint.removeAttribute('data-i18n');
  function refreshCopy() {
    welcomeButton.textContent = t('选择服务商', 'Choose a provider');
    addHint.textContent = t('选择服务商，连接你的邮箱', 'Choose your provider and connect');
    for (const prefix of ['mail','onboarding']) {
      const form = el(prefix === 'mail' ? 'mail-add-panel' : 'onboarding-form'), guide = form.querySelector('.mail-login-credential-guide');
      const provider = providers[selection[prefix]];
      if (!guide || !provider) continue;
      guide.querySelector('b').textContent = text(provider.name);
      const change = guide.querySelector('button'); if (change) change.textContent = t('更换', 'Change');
      guide.querySelector('summary').textContent = credentialGuideTitle(selection[prefix]);
      guide.querySelector('p').textContent = provider.guide();
      const link = guide.querySelector('.mail-login-guide-actions>a'); if (link) externalLabel(link, credentialLinkText(selection[prefix]));
      const verification = guide.querySelector('details a'); if (verification) externalLabel(verification, t('开启两步验证 ↗', 'Enable 2-Step Verification ↗'));
      el(`${prefix}-password`).closest('label').querySelector('span').textContent = passwordLabel(selection[prefix]);
      el(`${prefix}-password`).placeholder = passwordPlaceholder(selection[prefix]);
      updatePasswordToggle(prefix); validateAddress(prefix);
    }
  }
  document.addEventListener('mailai:language-changed', refreshCopy); refreshCopy();
  const credentialLocks = new Map();
  function connectionPending(prefix, pending) {
    const form = formFor(prefix);
    form.dataset.loginBusy = String(pending);
    if (pending) {
      clearSecret(prefix, false);
      const controls = [...form.querySelectorAll('input,select,button'), ...document.querySelectorAll(prefix === 'mail' ? '.account-directory button' : '#onboarding-back')].filter(node => node.id !== 'btn-connect-mail' && node.id !== 'onboarding-submit');
      credentialLocks.set(prefix, controls.map(node => [node,node.disabled]));
      controls.forEach(node => node.disabled = true);
    } else {
      for (const [node,disabled] of credentialLocks.get(prefix) || []) if (node.isConnected) node.disabled = disabled;
      credentialLocks.delete(prefix);
    }
  }
  window.mailaiMailLogin = {open, start, reset, clearSecret, beforeSubmit, discover, profile, cycleTab,
    selection:prefix=>selection[prefix], manualServers:prefix=>drafts.get(prefix)?.mode === 'manual', connectionState,
    connectionPending,
  };
})();
