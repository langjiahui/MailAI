// Run against tests/workspace_preview.py; all auth/login writes are mocked.
const {chromium,webkit} = require('playwright');
const assert = require('node:assert/strict');
(async () => {
  const engine = process.env.MAILAI_BROWSER === 'webkit' ? webkit : chromium;
  const browser = await engine.launch({headless:true, ...(engine === chromium && process.platform === 'darwin' ? {channel:'chrome'} : {})});
  try {
    const page = await browser.newPage({viewport:{width:1280,height:900}}), errors = [], calls = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/ui-preferences.js', route => route.fulfill({contentType:'text/javascript',body:'/* isolated test preferences */'}));
    await page.addInitScript(() => localStorage.setItem('mailai.onboarding.v2', JSON.stringify({deferred:true,mailboxDone:true,aiDone:true})));
    await page.route('**/api/system/update', route => route.fulfill({json:{available:false}}));
    await page.route('**/api/system/update/install/status', route => route.fulfill({json:{status:'idle', running:false}}));
    const lookups = [];
    let oauthCase = '', releaseComplete, checkCommitted = false;
    let clients = {}, delayStart = false, releaseStart, holdDiscovery = false, releaseDiscovery, releaseUpdate;
    await page.route('**/api/oauth/**', async route => {
      const path = new URL(route.request().url()).pathname;
      const data = route.request().method() === 'POST' ? route.request().postDataJSON() : null;
      calls.push({path,data});
      if (path === '/api/oauth/clients') {
        if (data) clients[data.provider] = {client_id:data.client_id};
        return route.fulfill({json:data ? {ok:true} : clients});
      }
      if (path === '/api/oauth/start') {
        if (delayStart) await new Promise(resolve => releaseStart = resolve);
        return route.fulfill({json:{state:'fixture-' + data.provider, url:'https://accounts.google.com/fixture-only',expires_in:oauthCase === 'expired' ? 0.2 : 600}});
      }
      if (path === '/api/oauth/status') return route.fulfill({json:{status:checkCommitted ? 'complete' : 'ready'}});
      if (path === '/api/oauth/cancel') return route.fulfill({json:{ok:true, status:'canceled'}});
      if (path === '/api/oauth/complete') {
        if (oauthCase === 'delayed') await new Promise(resolve => releaseComplete = resolve);
        if (oauthCase === 'lost') {
          checkCommitted = true;
          return route.fulfill({status:503,json:{detail:'fixture: response unavailable'}});
        }
        return route.fulfill({json:{ok:true,smtp_warning:'fixture: receiving works; sending requires repair'}});
      }
      return route.fulfill({json:{ok:true}});
    });
    await page.route('**/api/system/mail/account/update', async route => {
      calls.push({path:'/api/system/mail/account/update',data:route.request().postDataJSON()});
      await new Promise(resolve => releaseUpdate = resolve);
      await route.fulfill({status:400,json:{detail:'fixture: keep editor open'}});
    });
    await page.route('**/api/system/mail/login', async route => {
      calls.push({path:'/api/system/mail/login',data:route.request().postDataJSON()});
      if (route.request().postDataJSON().user === 'reject@qq.com') return route.fulfill({
        status:400,headers:{'X-MailAI-Credential-Rejected':'1'},json:{detail:'fixture: rejected credentials'}});
      await route.fulfill({status:400,json:{detail:'fixture: app password connection checked'}});
    });
    await page.route('**/api/system/mail/discover?**', async route => {
      const lookup = new URL(route.request().url()).searchParams.get('email');
      lookups.push(lookup);
      if (lookup?.endsWith('@163.com')) {
        return route.fulfill({status:503,json:{detail:'fixture: no server profile'}});
      }
      if (holdDiscovery) {
        await new Promise(resolve => releaseDiscovery = resolve);
        return route.fulfill({json:{imap_host:'imap.stale.test',imap_port:993,smtp_host:'smtp.stale.test',smtp_port:465,smtp_ssl:true,smtp_starttls:false,detected:false}});
      }
      return route.continue();
    });
    await page.goto(process.env.MAILAI_PREVIEW_URL || 'http://127.0.0.1:18795');
    await page.waitForFunction(() => !!window.mailaiMailLogin && !!_systemConfig);
    await page.locator('#app-preloader').waitFor({state:'hidden'});
    await page.evaluate(() => {
      window.pywebview = {api:{open_external_url:async () => ({ok:true})}};
      mailOnboarding.connected = () => {};
      showSystemView('account');
    });
    await page.locator('#btn-add-mail').click();
    const dialog = page.locator('#mail-login-dialog');
    assert.equal(await dialog.locator('[data-login-provider]').count(), 6);
    await dialog.locator('[data-login-provider="google"] small').filter({hasText:'应用专用密码'}).waitFor();
    await dialog.locator('[data-login-provider="microsoft"] small').filter({hasText:'待管理员配置'}).waitFor();
    assert.equal(await page.getByText('使用 Google / Microsoft 官方登录',{exact:true}).count(),0);
    for (const theme of ['light','dark']) {
      await page.evaluate(theme => applyTheme(theme), theme);
      await page.waitForTimeout(300);
      await page.screenshot({path:`/tmp/mailai-login-picker-${theme}.png`});
    }
    await page.locator('#mail-login-address').press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.loginProvider),'qq');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id),'mail-login-address');
    await page.locator('#mail-login-address').fill('fixture@qq.com');
    assert.equal(await dialog.locator('[data-login-provider="qq"]').getAttribute('data-recommended'),'true');
    await dialog.locator('[data-login-provider="qq"]').focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.loginProvider),'google');
    await page.locator('#mail-login-address').press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.id),'mail-password','recognized email should lead directly to the password field');
    assert.equal(await dialog.isVisible(), false);
    assert.equal(await page.locator('#mail-host').inputValue(), 'imap.qq.com');
    for (const [width,height,zoom] of [[900,640,1.25],[1280,900,1]]) {
      await page.setViewportSize({width,height});
      await page.evaluate(zoom=>{
        document.body.style.zoom=zoom;
        document.documentElement.style.setProperty('--fz',zoom);
        return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      },zoom);
      for (const selector of ['#mail-user','#mail-password','#btn-connect-mail']) {
        assert(await page.locator(selector).evaluate(el=>{
          const r=el.getBoundingClientRect();
          return r.top>=0 && r.bottom<=innerHeight &&
            el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        }), JSON.stringify({width,height,zoom,selector}));
      }
      assert.equal(await page.locator('#mail-user').inputValue(),'fixture@qq.com');
    }
    await page.locator('#mail-user').fill('wrong@gmail.com');
    assert.equal(await page.locator('#mail-user').evaluate(node => node.checkValidity()), false);
    assert.equal(await page.locator('#mail-login-address-error').isVisible(),true);
    assert.equal(await page.locator('#mail-user').getAttribute('aria-invalid'),'true');
    await page.locator('#mail-user').fill('fixture@qq.com');
    assert.equal(await page.locator('.mail-login-guide-actions>a').isVisible(),true,'code acquisition must be visible without expanding help');
    await page.locator('#mail-password').fill('fixture-only-code');
    await page.locator('.mail-login-password-toggle').click();
    assert.equal(await page.locator('#mail-password').getAttribute('type'),'text');
    assert.equal(await page.locator('.mail-login-password-toggle').getAttribute('aria-pressed'),'true');
    await page.locator('.mail-login-password-toggle').click();
    assert.equal(await page.locator('#mail-password').getAttribute('type'),'password');
    await page.locator('.mail-login-credential-guide summary').click();
    assert.match(await page.locator('.mail-login-credential-guide').textContent(), /扫码仅用于登录网页/);
    await page.screenshot({path:'/tmp/mailai-login-qq-dark.png'});
    await page.locator('.mail-advanced summary').click();
    await page.locator('#mail-verify-ssl').uncheck();
    await page.locator('#mail-session').check();
    assert.equal(await page.locator('#btn-connect-mail').isDisabled(),true,'certificate changes need confirmation');
    await page.locator('#mail-password').fill('fixture-only-code');
    await page.locator('.mail-login-password-toggle').click();
    await page.locator('.mail-login-credential-heading button').click();
    await dialog.locator('[data-login-provider="other"]').click();
    assert.equal(await page.locator('#mail-user').inputValue(),'fixture@qq.com','changing provider keeps the typed email address');
    assert.equal(await page.locator('#mail-password').inputValue(),'','credentials must not follow a provider switch');
    assert.equal(await page.locator('#mail-password').getAttribute('type'),'password');
    assert.equal(await page.locator('#mail-verify-ssl').isChecked(),true);
    assert.equal(await page.locator('#mail-session').isChecked(),false);
    assert.equal(await page.locator('#mail-user').evaluate(node => node.validity.customError), false);
    holdDiscovery = true;
    await page.locator('#mail-user').fill('person@unlisted.test');
    await page.waitForFunction(() => document.getElementById('mail-user').value === 'person@unlisted.test');
    assert.equal(await page.locator('#mail-host').inputValue(),'');
    assert.equal(await page.locator('#mail-smtp-host').inputValue(),'');
    assert.equal(await page.locator('#btn-connect-mail').isDisabled(),true);
    // Wait for the debounced request to enter the route before changing providers.
    for (let i=0; i<30 && !releaseDiscovery; i++) await new Promise(resolve => setTimeout(resolve,20));
    assert.ok(releaseDiscovery);
    await page.locator('.mail-login-credential-heading button').click();
    await dialog.locator('[data-login-provider="exmail"]').click();
    releaseDiscovery(); holdDiscovery = false;
    await page.locator('#mail-user').fill('person@company.test');
    await page.waitForTimeout(350);
    assert.equal(await page.locator('#mail-host').inputValue(), 'imap.exmail.qq.com');
    assert.equal(await page.locator('#mail-smtp-host').inputValue(), 'smtp.exmail.qq.com');
    // A delayed discovery response must preserve manually entered server details.
    await page.locator('.mail-login-credential-heading button').click();
    await dialog.locator('[data-login-provider="other"]').click();
    holdDiscovery = true; releaseDiscovery = undefined;
    await page.locator('#mail-user').fill('manual@custom.test');
    for (let i=0; i<30 && !releaseDiscovery; i++) await new Promise(resolve => setTimeout(resolve,20));
    assert.ok(releaseDiscovery);
    await page.locator('.mail-advanced summary').click();
    await page.locator('#mail-host').fill('imap.chosen.test');
    await page.locator('#mail-smtp-host').fill('smtp.chosen.test');
    releaseDiscovery(); holdDiscovery = false;
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#mail-host').inputValue(),'imap.chosen.test');
    assert.equal(await page.locator('#mail-smtp-host').inputValue(),'smtp.chosen.test');
    assert.equal(await page.locator('#mail-confirm-server').isVisible(),true);
    assert.equal(await page.locator('#btn-connect-mail').isDisabled(),true);
    await page.locator('#mail-confirm-server').check();
    assert.equal(await page.locator('#btn-connect-mail').isEnabled(),true);
    await page.locator('#mail-smtp-security').selectOption('plain');
    assert.equal(await page.locator('#mail-confirm-server').isChecked(),false,'manual approvals bind to exact settings');
    assert.match(await page.locator('.mail-login-confirm.unsafe').textContent(),/可能泄露/);
    assert.equal(await page.locator('#btn-connect-mail').isDisabled(),true);
    await page.locator('#mail-port').fill('65536');
    assert.equal(await page.locator('#mail-port').evaluate(node=>node.validity.rangeOverflow),true);
    // A saved provider keeps its account-specific SMTP port, encryption and certificate choices.
    await page.evaluate(() => openMailAddPanel({id:'custom-qq',user:'saved@qq.com',host:'imap.qq.com',port:10993,
      smtp_host:'smtp.qq.com',smtp_port:587,smtp_ssl:false,smtp_starttls:true,smtp_verify_ssl:false,verify_ssl:true}));
    assert.equal(await page.locator('#mail-port').inputValue(),'10993');
    assert.equal(await page.locator('#mail-smtp-port').inputValue(),'587');
    assert.equal(await page.locator('#mail-smtp-security').inputValue(),'starttls');
    assert.equal(await page.locator('#mail-verify-ssl').isChecked(),true);
    assert.equal(await page.locator('#mail-smtp-verify-ssl').isChecked(),false);
    // Updating a saved account must keep the original account ID and receiving host.
    await page.evaluate(() => openMailAddPanel({id:'existing-exmail',user:'person@company.test',host:'imap.exmail.qq.com'}));
    assert.equal(await page.locator('#mail-user').getAttribute('readonly'), '');
    await page.locator('#mail-password').fill('fixture-code');
    await page.evaluate(() => { document.getElementById('mail-smtp-host').value = ''; });
    await page.locator('#btn-connect-mail').click();
    assert.equal(await page.locator('.mail-advanced').getAttribute('open'),'','invalid hidden server fields must reveal advanced settings');
    assert.equal(calls.some(call => call.path === '/api/system/mail/account/update'),false);
    await page.locator('#mail-smtp-host').fill('smtp.exmail.qq.com');
    await page.locator('#btn-connect-mail').click();
    for (let i=0; i<30 && !releaseUpdate; i++) await new Promise(resolve => setTimeout(resolve,20));
    assert.ok(releaseUpdate);
    assert.equal(await page.locator('#mail-password').isDisabled(),true);
    assert.equal(await page.locator('#btn-cancel-add-mail').isDisabled(),true);
    assert.equal(await page.locator('.account-directory .saved-account').first().isDisabled(),true);
    releaseUpdate();
    await page.locator('.mail-login-credential-error').getByText('fixture: keep editor open',{exact:true}).waitFor();
    assert.equal(await page.locator('#mail-password').isEnabled(),true,'failed connection restores the form');
    assert.equal(await page.locator('#mail-password').inputValue(),'fixture-code','failure preserves entered credentials for retry');
    const update = calls.find(call => call.path === '/api/system/mail/account/update');
    assert.equal(update.data.account_id,'existing-exmail'); assert.equal(update.data.host,'imap.exmail.qq.com');
    assert.equal(update.data.smtp_host,'smtp.exmail.qq.com');
    await page.locator('#btn-cancel-add-mail').click();
    await page.locator('#btn-add-mail').click();
    await dialog.locator('[data-login-provider="google"]').click();
    await page.locator('#mail-login-capability').getByText('尚未配置官方登录，暂时无法跳转授权页面。',{exact:true}).waitFor();
    assert.equal(await page.locator('#mail-login-authorize').isDisabled(),true);
    assert.equal(await page.locator('#mail-login-authorize').isVisible(),false);
    assert.equal(await page.locator('#mail-login-client').isVisible(),false);
    assert.equal(calls.some(call => call.path === '/api/oauth/start'),false);
    await page.locator('#mail-login-email').fill('typed@gmail.com');
    await page.screenshot({path:'/tmp/mailai-login-google-unconfigured.png'});
    await page.locator('#mail-login-gmail-password').click();
    assert.equal(await dialog.isVisible(),false);
    assert.equal(await page.locator('#mail-user').inputValue(),'typed@gmail.com');
    assert.equal(await page.locator('#mail-host').inputValue(),'imap.gmail.com');
    assert.equal(await page.locator('#mail-smtp-host').inputValue(),'smtp.gmail.com');
    assert.equal(await page.locator('#mail-smtp-port').inputValue(),'465');
    assert.equal(await page.locator('.mail-login-credential-guide details').getAttribute('open'),'');
    assert.equal(await page.getByRole('link',{name:'生成应用专用密码 ↗'}).getAttribute('href'),'https://myaccount.google.com/apppasswords');
    assert.equal(await page.getByRole('link',{name:'开启两步验证 ↗'}).isVisible(),true);
    await page.locator('#mail-password').fill('abcd efgh ijkl mnop');
    assert.equal(await page.locator('#mail-password').inputValue(),'abcdefghijklmnop');
    await page.screenshot({path:'/tmp/mailai-login-gmail-app-password.png'});
    await page.locator('#btn-connect-mail').click();
    await page.locator('.mail-login-credential-error').getByText('fixture: app password connection checked',{exact:true}).waitFor();
    const gmailConnection = calls.find(call => call.path === '/api/system/mail/login');
    assert.equal(gmailConnection.data.user,'typed@gmail.com');
    assert.equal(gmailConnection.data.password,'abcdefghijklmnop');
    assert.equal(gmailConnection.data.host,'imap.gmail.com');
    assert.equal(gmailConnection.data.smtp_host,'smtp.gmail.com');
    assert.equal(await page.locator('#mail-password').isEnabled(),true);
    await page.locator('.mail-login-credential-heading button').click();
    await page.locator('#mail-login-address').press('Enter');
    await page.locator('#mail-login-email').fill('typed@gmail.com');
    await dialog.locator('[data-login-back]').click();
    assert.equal(await page.locator('#mail-login-address').inputValue(),'typed@gmail.com');
    await page.locator('#mail-login-address').press('Enter');
    assert.equal(await page.locator('#mail-login-email').inputValue(),'typed@gmail.com');
    await page.locator('#mail-login-configure').click();
    assert.equal(await page.evaluate(() => document.activeElement.id),'mail-login-client');
    await page.locator('#mail-login-client').fill('fixture-google-client');
    await page.locator('#mail-login-secret').fill('fixture-secret');
    await page.locator('#mail-login-admin-form button').click();
    await page.getByText('接入配置已保存，可以开始官方授权。',{exact:true}).waitFor();
    assert.equal(await page.locator('#mail-login-secret').inputValue(),'');
    await dialog.locator('.mail-login-admin summary').click();
    await page.locator('#mail-login-email').fill('fixture@gmail.com');
    await page.locator('#mail-login-email').press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id),'mail-login-authorize');
    await page.screenshot({path:'/tmp/mailai-login-google-dark.png'});
    await page.locator('#mail-login-authorize').click();
    assert.equal(await page.locator('#mail-login-email').getAttribute('readonly'),'');
    await dialog.waitFor({state:'hidden'});
    assert.equal(calls.filter(call => call.path === '/api/oauth/complete').length,1);
    assert.equal(calls.filter(call => call.path === '/api/oauth/clients' && call.data).length,1,'ordinary authorization must not rewrite client settings');
    assert.ok(!calls.some(call => call.path === '/api/oauth/cancel' && call.data.state === 'fixture-google'),'completed authorization must not be canceled');
    await page.getByText('fixture: receiving works; sending requires repair',{exact:true}).waitFor();
    // Cancel without closing while the start request is pending; its late response must be discarded.
    delayStart = true; releaseStart = undefined;
    await page.evaluate(() => mailaiMailLogin.open());
    await dialog.locator('[data-login-provider="google"]').click();
    await page.locator('#mail-login-email').fill('cancel@gmail.com');
    await page.locator('#mail-login-authorize').click();
    for (let i=0; i<30 && !releaseStart; i++) await new Promise(resolve => setTimeout(resolve,20));
    assert.ok(releaseStart);
    await page.locator('#mail-login-cancel-auth').click();
    assert.equal(await page.locator('#mail-login-authorize').isEnabled(),true);
    assert.equal(await page.locator('#mail-login-email').inputValue(),'cancel@gmail.com');
    releaseStart(); delayStart = false; releaseStart = undefined;
    await page.waitForTimeout(150);
    assert.equal(calls.filter(call => call.path === '/api/oauth/complete').length,1);
    assert.equal(await page.locator('#mail-login-browser-link').isVisible(),false);
    await dialog.locator('.mail-login-close').click();
    // Cancel a pending start and reopen another provider before its response arrives.
    clients.microsoft = {client_id:'fixture-microsoft-client'}; delayStart = true;
    await page.evaluate(() => mailaiMailLogin.open());
    await dialog.locator('[data-login-provider="google"]').click();
    await page.locator('#mail-login-email').fill('fixture@gmail.com');
    await page.locator('#mail-login-authorize').click();
    for (let i=0; i<30 && !releaseStart; i++) await new Promise(resolve => setTimeout(resolve,20));
    assert.ok(releaseStart);
    await dialog.locator('.mail-login-close').click();
    await page.evaluate(() => mailaiMailLogin.open());
    await dialog.locator('[data-login-provider="microsoft"]').click();
    releaseStart(); delayStart = false;
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#mail-login-title').textContent(),'Microsoft / Outlook');
    assert.ok(calls.some(call => call.path === '/api/oauth/cancel' && call.data.state === 'fixture-google'));
    assert.equal(await page.locator('#mail-login-browser-link').isVisible(),false);
    // Reauthorization uses the official flow and freezes the saved email address.
    await dialog.locator('.mail-login-close').click();
    await page.evaluate(() => openMailAddPanel({id:'oauth-saved',user:'saved@company.test',host:'outlook.office365.com',auth_type:'oauth2'}));
    assert.equal(await page.locator('#mail-login-email').inputValue(),'saved@company.test');
    assert.equal(await page.locator('#mail-login-email').getAttribute('readonly'),'');
    await dialog.locator('.mail-login-close').click();
    // The provider deadline ends polling. Leaving during verification also cancels
    // the flow and its late success cannot submit a second sign-in.
    const openGoogle = async () => {
      await page.evaluate(() => mailaiMailLogin.open({user:'retry@gmail.com'}));
      await page.locator('#mail-login-address').press('Enter');
      await page.locator('#mail-login-authorize').click();
    };
    oauthCase = 'expired';
    await openGoogle();
    await page.locator('#mail-login-status').filter({hasText:'已过期'}).waitFor();
    assert.equal(await page.locator('#mail-login-authorize').isEnabled(),true);
    assert.equal(calls.filter(c=>c.path==='/api/oauth/complete').length,1);
    await dialog.locator('.mail-login-close').click();
    oauthCase = 'delayed';
    await openGoogle();
    await page.locator('#mail-login-status').filter({hasText:'正在验证收件'}).waitFor();
    assert.equal(await page.locator('#mail-login-cancel-auth').isVisible(),true);
    assert.equal(await dialog.locator('.mail-login-close').isEnabled(),true);
    const cancels = calls.filter(c=>c.path==='/api/oauth/cancel').length;
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    for (let i=0; i<40 && (!releaseComplete || calls.filter(c=>c.path==='/api/oauth/cancel').length===cancels); i++) await new Promise(resolve=>setTimeout(resolve,25));
    assert.ok(releaseComplete);
    assert.equal(calls.filter(c=>c.path==='/api/oauth/cancel').length,cancels+1);
    releaseComplete();
    await page.waitForTimeout(150);
    // A lost response is reconciled by status. Do not replay the POST.
    oauthCase = 'lost';
    await openGoogle();
    await dialog.waitFor({state:'hidden'});
    assert.equal(checkCommitted,true);
    assert.equal(calls.filter(c=>c.path==='/api/oauth/complete').length,3);
    assert.equal(calls.filter(c=>c.path==='/api/oauth/cancel').length,cancels+1);
    checkCommitted=false; oauthCase='';
    await page.evaluate(() => mailaiMailLogin.open({user:'review@unlisted.test'}));
    assert.equal(await dialog.locator('.mail-login-address-row button').isEnabled(),true);
    await page.locator('#mail-login-address').press('Enter');
    await page.locator('#mail-confirm-server').waitFor();
    assert.equal(await page.locator('#mail-host').inputValue(),'imap.unlisted.test');
    assert.equal(await page.locator('#btn-connect-mail').isDisabled(),true);
    await page.locator('#btn-cancel-add-mail').click();
    // First use shares the provider chooser while keeping Skip and saved accounts usable.
    await page.evaluate(() => document.getElementById('onboarding-overlay').classList.remove('hidden'));
    assert.equal(await page.locator('#onboarding-user').isVisible(),false);
    await page.locator('#mail-login-onboarding').click();
    await page.locator('#mail-login-address').fill('first@126.com');
    await dialog.locator('[data-login-provider="netease"]').click();
    assert.equal(await page.locator('#onboarding-user').isVisible(),true);
    assert.equal(await page.locator('#onboarding-user').inputValue(),'first@126.com');
    await page.locator('#onboarding-user').fill('fixture@126.com');
    await page.waitForFunction(() => document.getElementById('onboarding-host').value === 'imap.126.com');
    await page.locator('#onboarding-password').fill('fixture-replaced');
    await page.locator('#onboarding-form .mail-login-password-toggle').click();
    await page.locator('#onboarding-user').fill('changed@163.com');
    assert.equal(await page.locator('#onboarding-password').inputValue(),'');
    assert.equal(await page.locator('#onboarding-password').getAttribute('type'),'password');
    assert.equal(await page.locator('#onboarding-submit').isDisabled(),true);
    await page.locator('#onboarding-confirm-server').waitFor();
    assert.equal(await page.locator('#onboarding-host').inputValue(),'');
    assert.equal(await page.locator('#onboarding-smtp-host').inputValue(),'');
    assert.equal(await page.locator('#onboarding-submit').isDisabled(),true);
    assert.equal(calls.some(c=>c.data?.user==='changed@163.com'),false);
    await page.evaluate(() => mailaiMailLogin.start('reject@qq.com'));
    await page.locator('#onboarding-password').fill('fixture-rejected');
    await page.locator('#onboarding-form .mail-login-password-toggle').click();
    await page.locator('#onboarding-submit').click();
    await page.locator('#onboarding-error').filter({hasText:'fixture: rejected credentials'}).waitFor();
    assert.equal(await page.locator('#onboarding-password').inputValue(),'');
    assert.equal(await page.locator('#onboarding-password').getAttribute('type'),'password');
    clients = {};
    await page.evaluate(() => mailaiMailLogin.open({source:'onboarding',user:'first@gmail.com'}));
    await page.locator('#mail-login-address').press('Enter');
    await page.locator('#mail-login-gmail-password').click();
    assert.equal(await page.locator('#onboarding-user').inputValue(),'first@gmail.com');
    assert.equal(await page.locator('#onboarding-host').inputValue(),'imap.gmail.com');
    assert.equal(await page.locator('#onboarding-smtp-host').inputValue(),'smtp.gmail.com');
    assert.equal(await page.locator('#onboarding-password').isVisible(),true);
    await page.evaluate(() => mailaiMailLogin.open());
    await page.setViewportSize({width:390,height:760});
    assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth),true);
    assert.equal(await dialog.locator('.mail-login-foot').evaluate(node => node.getBoundingClientRect().bottom <= innerHeight),true,'footer stays visible while provider choices scroll');
    await page.waitForTimeout(300);
    await page.screenshot({path:'/tmp/mailai-login-picker-mobile.png'});
    await dialog.locator('[data-login-provider="google"]').click();
    await page.locator('#mail-login-gmail-password').waitFor();
    assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth),true);
    await page.screenshot({path:'/tmp/mailai-login-google-unconfigured-mobile.png'});
    assert.ok(lookups.includes('lookup@126.com'));
    assert.ok(lookups.every(email => /^lookup@/.test(email)), 'discovery GET requests must omit the mailbox name');
    assert.deepEqual(errors,[]);
    console.log('PASS provider routing, Gmail app password submission and first use, explicit enterprise profile, stale discovery, account update identity, configured OAuth, automatic completion, cancellation isolation, reauthorization and responsive layout');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
