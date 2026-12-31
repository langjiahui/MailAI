// Only read the local preview's synthetic mailbox. Credential, sync, restore and
// preference writes never reach a mailbox or the preview server.
const assert = require('node:assert/strict');

module.exports = async function firstConnection(browser, base) {
  for (const scenario of ['startup', 'reload', 'restore', 'settings']) {
    const page = await browser.newPage({viewport:{width:1280,height:820}});
    const errors = [], logins = [], mutations = [];
    const locate = selector => page.locator(selector);
    const shown = (selector, hasText) => locate(selector).filter({hasText}).waitFor();
    const focused = id => page.waitForFunction(id => document.activeElement?.id === id, id);
    const startup = scenario === 'startup', restore = scenario === 'restore', settings = scenario === 'settings';
    let configMode = startup ? 'error' : 'guest', releaseSlow, releaseList, holdList = false;
    const listGate = new Promise(resolve => releaseList = resolve);
    let sync = {operation:'fetch_all', running:true, phase:'preparing'};
    let lists = 0, ready = !startup, checks = 0;
    page.on('pageerror', error => errors.push(error.message));
    try {
      const fixture = await (await page.request.get(new URL('/api/system/config', base).href)).json();
      assert.ok(fixture.accounts.length && fixture.accounts.every(a => a.user.endsWith('@example.test')));
      const account = fixture.accounts.find(a => a.active);
      const config = {...fixture, accounts:[account], mail:{...fixture.mail, logged_in:true}};
      config.model = {...config.model, available:false, verified:false};
      const guest = {...config, mail:{logged_in:false}, accounts:[]};
      if (startup) Object.assign(account, {smtp_verified:false, credential_storage:'session'});
      if (restore) account.sync_phase = 'deferred';
      await page.route('**/api/ui-preferences.js', route => route.fulfill({contentType:'application/javascript',body:'window.mailaiPreferenceSeed={};'}));
      await page.route('**/api/ui-preferences', route => route.fulfill({json:{ok:true}}));
      await page.route('**/api/system/update**', route => route.fulfill({json:{status:'idle',available:false}}));
      await page.route('**/api/system/config', async route => {
        if (configMode === 'error') return route.fulfill({status:503,json:{detail:'private-diagnostic-marker'}});
        if (configMode === 'slow') {
          await new Promise(resolve => releaseSlow = resolve);
          return route.fulfill({json:config});
        }
        return route.fulfill({json:configMode === 'guest' ? guest : config});
      });
      await page.route('**/api/system/mail/login', route => {
        const payload = route.request().postDataJSON();
        logins.push(payload);
        // Block any further config reads initially. A response containing
        // config must still reach the workspace, a response without it must
        // offer a read-only retry without asking for the credential again.
        configMode = startup || scenario === 'reload' ? 'error' : 'connected';
        return route.fulfill({json:{ok:true, account_id:account.id, initialization_needed:!restore,
          initialization_deferred:restore, ...(scenario === 'reload' ? {} : {config})}});
      });
      await page.route('**/api/mailbox/list?*', async route => {
        lists++;
        if (holdList) await listGate;
        // Our initial empty page deliberately differs from the fixture.
        // Request whole rows instead of references into that hidden snapshot.
        const url = new URL(route.request().url());
        url.searchParams.delete('bases');
        const data = await (await route.fetch({url:url.href})).json();
        return route.fulfill({json:ready ? data : {...data,items:[],total:0,next:'',facets:{risk:{},categories:{},tags:{}},counts:{totals:{},local:{},all:0},domains:[]}});
      });
      await page.route('**/api/fetch_status**', route => {
        if (new URL(route.request().url()).searchParams.get('check_inbox') === 'true') checks++;
        return route.fulfill({json:sync});
      });
      await page.route(/\/api\/(poll|fetch_all|cancel_fetch|system\/portable-backups\/restore)(?:\?|$)/, route => {
        const request = route.request(), url = new URL(request.url());
        mutations.push([request.method(),url.pathname + url.search,request.headers()['x-mailai-account']]);
        if (url.pathname === '/api/cancel_fetch') sync = {operation:'fetch_all', running:true, canceled:true};
        else {
          ready = !startup || mutations.length > 1;
          sync = {operation:'fetch_all', running:true, inbox_ready:ready, current_folder:'INBOX', processed:2, total:7};
        }
        return route.fulfill({json:{ok:true,operation:'fetch_all'}});
      });
      await page.goto(base);
      await locate('#app-preloader').waitFor({state:'hidden'});
      if (startup) {
        await shown('#first-title', /无法读取/);
        assert.match(await locate('#first-progress').textContent(),/HTTP 503/);
        assert.doesNotMatch(await locate('#first-stage').textContent(),/private-diagnostic-marker/);
        assert.equal(await locate('#first-address').isVisible(),false);
        configMode = 'slow';
        await locate('#first-retry').click();
        await shown('#first-title', /仍在读取/);
        configMode = 'guest';
        await locate('#first-retry').click();
        await focused('first-address');
        const late = page.waitForResponse(response => response.url().endsWith('/api/system/config') && response.ok());
        releaseSlow();
        await (await late).finished();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await page.evaluate(() => _systemConfig.mail.logged_in),false,'a stale success must not bypass the new welcome screen');
      }
      await focused('first-address');
      assert.ok(await locate('#global-search').evaluate(node => !!node.closest('[inert]')));
      await page.keyboard.press('Tab');
      await focused('first-next');
      await page.keyboard.press('Shift+Tab');
      await focused('first-address');
      await page.evaluate(() => {
        window.firstRegistrations = [];
        const register = mailaiEnergy.register.bind(mailaiEnergy);
        mailaiEnergy.register = (...args) => {
          if (args[0] === 'mailbox') window.firstRegistrations.push(args[2]);
          return register(...args);
        };
      });
      if (settings) {
        await locate('#onboarding-later').click();
        await locate('#btn-preferences').click();
        await locate('[data-system-tab="account"]').click();
        await locate('#btn-add-mail').click();
        await locate('#mail-login-address').fill(account.user);
        await locate('#mail-login-address').press('Enter');
      } else {
        if (restore) {
          await locate('#onboarding-restore').click();
          await locate('#first-restore').waitFor();
          assert.equal(await locate('#system-view').isVisible(),false);
          assert.equal(mutations.length,0);
        }
        await locate('#first-address').fill(account.user);
        await locate('#first-next').click();
      }
      const prefix = settings ? 'mail' : 'onboarding';
      await locate('#' + prefix + '-confirm-server').check();
      if (startup) await locate('#onboarding-session').check();
      const secret = locate('#' + prefix + '-password');
      await secret.fill('fixture-only-code');
      await locate('#' + prefix + '-password + .mail-login-password-toggle').click();
      await locate(settings ? '#btn-connect-mail' : '#onboarding-submit').click();
      if (scenario === 'reload') {
        await shown('#first-detail', /无需再次授权/);
        assert.equal(await secret.inputValue(),'');
        assert.equal(await secret.getAttribute('type'),'password');
        assert.equal(logins.length,1);
        configMode = 'connected';
        await locate('#first-retry').click();
      }
      if (restore) {
        await locate('[data-system-panel="maintenance"]').waitFor();
        await focused('btn-import-portable');
        assert.ok(logins[0].defer_initialization);
        await locate('#btn-close-system').click();
        await locate('#first-resume').waitFor();
        await locate('#first-to-restore').click();
        await focused('btn-import-portable');
        await locate('#btn-close-system').click();
        assert.deepEqual(mutations,[],'opening and leaving maintenance must not import or start a scan');
        await locate('#first-resume').click();
      }
      await locate('#first-enter').waitFor();
      configMode = 'connected';
      assert.equal(await secret.inputValue(),'');
      assert.equal(await secret.getAttribute('type'),'password');
      await locate('#system-view').waitFor({state:'hidden'});
      assert.equal(await page.evaluate(() => activeMailAccount()?.id),account.id);
      assert.ok(lists > 0,'first login must load the mailbox list');
      assert.equal(await page.evaluate(() => firstRegistrations.length),1,'first login must register one persistent refresh');
      if (startup) {
        await shown('#first-storage', /仅本次运行/);
        await shown('#first-send', /发件验证未通过/);
        assert.ok(await locate('#first-repair').isVisible());
        await shown('#first-progress', /正在准备/);
        assert.match(await locate('.start-card p').textContent(), /后台同步/);
        assert.doesNotMatch(await locate('.start-card p').textContent(), /分析结果/);
        sync = {operation:'fetch_all',running:false,error:'fixture-sync-error',resumable:true};
        await shown('#first-progress', /同步未完成/);
        await shown('#first-sync-toggle', /重试同步/);
        await locate('#first-sync-toggle').click();
        await shown('#first-progress', /INBOX.*2 \/ 7/);
        await shown('#first-sync-toggle', /暂停同步/);
        await locate('#first-sync-toggle').evaluate(button => {button.click();button.click();});
        await shown('#first-progress', /正在暂停/);
        await shown('#first-sync-toggle', /正在暂停/);
        assert.ok(await locate('#first-sync-toggle').isDisabled());
        sync = {operation:'fetch_all', running:false, canceled:true, resumable:true, phase:'paused'};
        await shown('#first-progress', /同步已暂停/);
        await shown('#first-sync-toggle', /继续同步/);
        assert.match(await locate('.start-card p').textContent(), /继续同步/);
        holdList = true;
        const refresh = page.waitForRequest(request => new URL(request.url()).pathname === '/api/mailbox/list');
        await locate('#first-sync-toggle').click();
        await refresh;
        assert.ok(await locate('#first-sync-toggle').isDisabled(), 'a slow resume must not permit a duplicate request');
        await locate('#first-sync-toggle').evaluate(button => button.click());
        assert.doesNotMatch(await locate('#first-progress').textContent(), /首批邮件可读/);
        assert.doesNotMatch(await locate('#first-enter').textContent(), /阅读邮件/);
        holdList = false;
        releaseList();
        await shown('#first-progress', /首批邮件可读/);
        await shown('#first-enter', /阅读邮件/);
        assert.ok(await locate('#email-list .email-item').count());
        const beforeFinished = lists;
        sync = {operation:'sync_folders',running:false,phase:'completed',processed:7,total:7};
        await shown('#first-progress', /同步已完成/);
        assert.ok(lists > beforeFinished, 'completion refreshes the cached list immediately');
        assert.match(await locate('.start-card p').textContent(), /同步已完成/);
        assert.doesNotMatch(await locate('.start-card p').textContent(), /分析结果|后台同步/);
        assert.ok(checks > 0);
        assert.deepEqual(mutations,[
          ['POST','/api/fetch_all?resume=true',account.id],
          ['POST','/api/cancel_fetch?operation=fetch_all',account.id],
          ['POST','/api/fetch_all?resume=true',account.id],
        ]);
      } else if (restore) assert.deepEqual(mutations,[['POST','/api/fetch_all?resume=true',account.id]]);
      else if (settings) {
        sync = {operation:'sync_folders',running:false,canceled:true,resumable:true,phase:'paused'};
        await shown('#first-progress', /同步已暂停/);
      }
      await locate('#first-enter').click();
      await locate('#email-list .email-item').first().waitFor();
      if (settings) {
        assert.equal(await locate('#btn-poll').getAttribute('aria-label'), '继续同步');
        await locate('#btn-poll').evaluate(button => {button.click();button.click();});
        await page.waitForFunction(() => document.getElementById('btn-poll').getAttribute('aria-label') === '同步邮件');
        assert.deepEqual(mutations,[['POST','/api/fetch_all?resume=true',account.id]], 'resume history once instead of polling new mail');
      }
      assert.equal(await locate('#global-search').evaluate(node => !!node.closest('[inert]')),false);
      assert.equal(logins.length,1,'workspace recovery must never replay sign-in');
      assert.equal(logins[0].user,account.user);
      assert.equal(logins[0].allow_session_fallback,startup);
      assert.equal(!!logins[0].defer_initialization,restore);
      assert.deepEqual(errors,[]);
    } catch (error) {
      error.message = 'first connection (' + scenario + '): ' + error.message;
      throw error;
    } finally {
      releaseSlow?.();
      releaseList();
      await page.unrouteAll({behavior:'wait'});
      await page.close();
    }
  }
  console.log('PASS startup retry, late config isolation, credential disposal, workspace retry, sync recovery, deferred restore and first login from settings');
};
