// Real account IDs overlap on purpose; native clicks must retain their mailbox.
const assert = require('node:assert/strict');
const {chromium, webkit} = require('playwright');
(async () => {
  const browser = await (process.env.MAILAI_BROWSER === 'webkit' ? webkit : chromium).launch({headless:true});
  let page;
  try {
    page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(process.env.MAILAI_BASE_URL || 'http://127.0.0.1:18795');
    await page.waitForFunction(() => typeof window.mailaiOpenMailNotification === 'function' &&
      document.querySelectorAll('#account-mailbox-nav [data-account-action="inbox"]').length >= 2);
    const accounts = await page.evaluate(() => _systemConfig.accounts.map(account => account.id));
    // A notification arriving while Settings is open must return to the mail.
    await page.evaluate(() => showSystemView('about'));
    const opened = await page.evaluate(async accounts => {
      const results = await Promise.all([
        window.mailaiOpenMailNotification({accountId:accounts[1], emailId:2}),
        window.mailaiOpenMailNotification({accountId:accounts[0], emailId:1}),
      ]);
      return {results, owner:activeMailAccount()?.id, id:selectedEmailId,
              recipient:selectedEmailDetail?.to_addr,
              settingsHidden:document.getElementById('system-view').classList.contains('hidden')};
    }, accounts);
    assert.deepEqual(opened.results, [true, true]);
    assert.equal(opened.owner, accounts[0]);
    assert.equal(opened.id, 1);
    assert(opened.settingsHidden);
    const owner = await page.evaluate(() => activeMailAccount().user);
    assert.equal(opened.recipient, owner);
    // Deleted accounts and malformed/summary targets cannot select another mail.
    assert.equal(await page.evaluate(() => window.mailaiOpenMailNotification({accountId:'removed', emailId:1})), false);
    assert.equal(await page.evaluate(() => window.mailaiOpenMailNotification({emailId:1})), false);
    assert.equal(await page.evaluate(() => selectedEmailId), 1);
    const targetAccount = accounts[1];
    const emailId = 12;
    await page.waitForFunction(() => readSyncJobs.size === 0);
    await page.evaluate(async ({targetAccount, emailId}) => {
      await api(`/api/emails/${emailId}/read?value=false`, {method:'POST', accountId:targetAccount});
      await loadSystemConfig();
    }, {targetAccount, emailId});
    const inboxBadge = accountId => page.locator(`[data-account-action="inbox"][data-account-id="${accountId}"] em`);
    const badgeCount = async accountId => Number((await inboxBadge(accountId).allTextContents())[0] || 0);
    const before = await badgeCount(targetAccount);
    const otherBefore = await badgeCount(accounts[0]);
    assert(before > 0);

    // A direct detail lookup can open a message outside the current list window.
    await page.route('**/api/mailbox/list?**', async route => {
      if (route.request().headers()['x-mailai-account'] !== targetAccount) return route.continue();
      const url = new URL(route.request().url());
      url.searchParams.delete('bases');
      const response = await route.fetch({url:url.href});
      const json = await response.json();
      json.items = json.items.filter(row => row.id !== emailId);
      delete json.snapshots;
      await route.fulfill({response, json});
    });
    await page.evaluate(accountId => window.mailaiMailboxStore.invalidate(accountId), targetAccount);

    // Hold a config snapshot created while the target was still unread.
    let releaseConfig, configCaptured;
    const staleConfigReady = new Promise(resolve => { configCaptured = resolve; });
    const staleConfigHold = new Promise(resolve => { releaseConfig = resolve; });
    await page.route('**/api/system/config', async route => {
      const response = await route.fetch();
      configCaptured();
      await staleConfigHold;
      await route.fulfill({response});
    }, {times:1});
    const staleConfig = page.evaluate(() => loadSystemConfig());
    await staleConfigReady;

    const readResponse = page.waitForResponse(response => response.request().method() === 'POST' &&
      response.url().endsWith(`/api/emails/${emailId}/read?value=true`));
    try {
      assert.equal(await page.evaluate(({targetAccount, emailId}) =>
        window.mailaiOpenMailNotification({accountId:targetAccount, emailId}), {targetAccount, emailId}), true);
      assert.equal(await page.evaluate(() => activeMailAccount().id), targetAccount);
      // A workflow result can repaint the current list at any point. An
      // explicitly opened notification may have no row in that list.
      await page.evaluate(() => window.mailaiMailboxStore.rendered());
      assert.equal(await page.evaluate(() => selectedEmailDetail?.id), emailId);
      assert.equal(await page.evaluate(() => selectedEmailDetail.is_read), 1);
      assert.equal(await page.locator(`#email-list .email-item[data-id="${emailId}"]`).count(), 0);
      assert.equal(await badgeCount(targetAccount), before - 1, 'Direct lookup updates the inbox badge');
      assert((await readResponse).ok(), 'Read state persisted locally');
    } finally {
      releaseConfig();
      await staleConfig;
    }
    assert.equal(await badgeCount(targetAccount), before - 1, 'A stale config response cannot restore the old count');
    assert.equal(await badgeCount(accounts[0]), otherBefore, 'The other account keeps its unread count');
    assert.equal(await page.evaluate(({targetAccount, emailId}) =>
      window.mailaiOpenMailNotification({accountId:targetAccount, emailId}), {targetAccount, emailId}), true);
    assert.equal(await page.evaluate(() => selectedEmailId), emailId);
    assert.equal(await badgeCount(targetAccount), before - 1, 'Reopening a read mail does not decrement the badge again');
    assert.deepEqual(errors, []);
    console.log('PASS native notification clicks: queued accounts, overlapping IDs, settings, missing account, direct mail lookup and unread badges');
  } finally {
    try { await page?.unrouteAll({behavior:'wait'}); }
    finally { await browser.close(); }
  }
})().catch(error => {console.error(error); process.exitCode = 1;});
