// End-to-end UI & layout verification for inline compose pre-send highlights + hover tooltips.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { chromium, webkit } = require('playwright');

const port = Number(process.env.MAILAI_GUARD_FIXTURE_PORT || 18862);
const base = `http://127.0.0.1:${port}`;
const pythonBin = process.env.MAILAI_FIXTURE_PYTHON || 'venv-mac/bin/python';
const shotDir = process.env.MAILAI_GUARD_SHOT_DIR || '';

const fixture = spawn(pythonBin, ['tests/workspace_preview.py'], {
  env: { ...process.env, MAILAI_FIXTURE_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
fixture.stdout.on('data', chunk => { log += chunk; });
fixture.stderr.on('data', chunk => { log += chunk; });

// Let the user open the real preview before Reply-To or the first attachment
// arrives. A close/reopen would mask stale metadata.
async function exerciseLivePreview(page) {
  const preview = page.locator('#compose-preview-modal');
  const status = page.locator('#compose-preview-status');
  const check = page.locator('#compose-reply-check');
  const send = page.locator('#btn-send-mail');
  const schedule = page.locator('#productivity-schedule-button');
  const recipient = page.locator('#compose-preview-to');
  const files = page.locator('#compose-preview-files span');
  const replyUrl = '**/api/emails/1/reply-recipients?reply_all=false';
  const resolved = {json:{to_addr:'coordinator@example.test', cc_addr:''}};
  const originalFiles = await page.evaluate(async () => {
    await selectEmail(1, {forceFresh:true});
    return selectedEmailDetail.attachments.map(file => file.name);
  });
  assert.equal(originalFiles.length, 3);
  for (const scenario of ['reply', 'manual', 'retry', 'forward']) {
    const forward = scenario === 'forward';
    const manualTo = scenario === 'manual' || forward;
    const url = forward ? '**/api/emails/1/attachments/0**' : replyUrl;
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route(url, async route => {
      await held;
      if (forward) return route.continue();
      return route.fulfill(scenario === 'retry' ? {status:409, json:{detail:'原始邮件暂不可用'}} : resolved);
    }, {times:1});
    const requested = page.waitForRequest(url);
    const opening = page.evaluate(mode => composeFromEmail(mode), forward ? 'forward' : 'reply');
    await requested;
    if (!forward) {
      await page.waitForFunction(() => draftSession.sendConfigured);
      assert.equal(await check.getAttribute('data-state'), 'checking');
      assert(await send.isDisabled() && await schedule.isDisabled());
    }
    if (manualTo) await page.fill('#compose-to', 'manual@example.test');
    await page.locator('#compose-subject').click();
    await page.locator('.compose-extra-recipients summary').click();
    if (scenario === 'retry') await page.fill('#compose-cc', 'manual-copy@example.test');
    await page.fill('#compose-bcc', 'private@example.test');
    await page.locator('#compose-subject').click();
    await page.click('#btn-compose-preview');
    await preview.waitFor();
    await status.waitFor();
    const pending = await status.innerText();
    assert(pending.trim());
    assert.equal(await files.count(), 0);
    if (forward) {
      await page.evaluate(() => setI18nLanguage('en'));
      assert.notEqual(await status.innerText(), pending);
    }
    await page.locator('#compose-preview-private summary').click();
    await page.locator('#compose-preview-bcc').waitFor();
    release();
    await opening;
    if (scenario === 'retry') {
      await page.locator('#compose-reply-check[data-state="failed"]').waitFor({state:'attached'});
      assert(await status.isVisible());
      assert.notEqual(await status.innerText(), pending);
      assert(await send.isDisabled() && await schedule.isDisabled());
      await preview.locator('footer>button').click();
      await page.route(replyUrl, route => route.fulfill(resolved), {times:1});
      await check.locator('[data-reply-check="retry"]').click();
      await check.waitFor({state:'hidden'});
      await page.click('#btn-compose-preview');
      await preview.waitFor();
      assert.equal(await page.inputValue('#compose-cc'), 'manual-copy@example.test');
      assert.equal(await page.locator('#compose-preview-cc').innerText(), 'manual-copy@example.test');
      assert(await page.locator('#compose-preview-bcc').isHidden(), 'Reopening the preview resets Bcc disclosure');
    } else {
      await status.waitFor({state:'hidden'});
      assert(await page.locator('#compose-preview-bcc').isVisible(), 'An update keeps the sender’s Bcc check open');
    }
    const expected = manualTo ? 'manual@example.test' : 'coordinator@example.test';
    assert(await preview.isVisible());
    assert(await status.isHidden());
    if (!forward) assert(await send.isEnabled() && await schedule.isEnabled());
    assert.equal(await page.inputValue('#compose-to'), expected);
    assert.equal(await recipient.innerText(), expected, scenario + ': preview must follow the draft');
    assert.doesNotMatch(await preview.locator('.compose-preview-meta').innerText(), /private@example\.test/);
    assert.doesNotMatch(await page.locator('#compose-preview-frame').getAttribute('srcdoc'), /private@example\.test/);
    if (forward) {
      assert.deepEqual(await page.evaluate(() => composeAttachments.map(file => file.filename)), originalFiles);
      assert.deepEqual(await files.allTextContents(), originalFiles);
      assert.equal(await page.locator('#compose-preview-file-count').innerText(), 'Files (3)');
      await page.evaluate(() => setI18nLanguage('zh-CN'));
      assert.equal(await page.locator('#compose-preview-file-count').innerText(), '附件 3');
    }
    await preview.locator('footer>button').click();
    assert(await page.evaluate(() => closeCompose()));
  }
}

async function exerciseReplyAll(page) {
  const check = page.locator('#compose-reply-check');
  const send = page.locator('#btn-send-mail');
  const schedule = page.locator('#productivity-schedule-button');
  const review = check.locator('[data-reply-check=review]');
  const confirm = check.locator('[data-reply-check=confirm]');
  const retry = check.locator('[data-reply-check=retry]');
  const to = page.locator('#compose-to'), cc = page.locator('#compose-cc');
  const closed = () => page.locator('#compose-modal').waitFor({state:'hidden'});
  const state = value => page.locator(`#compose-reply-check[data-state="${value}"]`).waitFor();
  const reply = () => page.evaluate(() => composeFromEmail('reply_all'));
  const resolve = route => route.fulfill({json:{to_addr:'team@example.test', cc_addr:'copy@example.test'}});
  const fail = route => route.fulfill({status:409, json:{detail:'原始邮件暂不可用'}});
  const posts = [];
  page.on('request', req => {
    if (req.method() === 'POST' && /\/api\/mail\/(preflight|outbox)$/.test(req.url())) posts.push(req);
  });
  async function pending(action) {
    let receive;
    const lookup = new Promise(resolve => { receive = resolve; });
    await page.route(/\/api\/emails\/\d+\/reply-recipients\?reply_all=true$/, route => receive(route), {times:1});
    await action();
    await state('checking');
    const route = await lookup;
    assert.equal(route.request().headers()['x-mailai-account'], await page.evaluate(() => composeAccountId));
    return route;
  }
  async function locked() {
    assert(await send.isDisabled());
    assert(await schedule.isDisabled());
    await page.keyboard.press('Control+Enter');
    await page.keyboard.press('Meta+Enter');
    await send.dispatchEvent('click');
    assert.equal(await page.evaluate(() => submitComposeMail({...draftPayload(),send_at:'2099-06-01T12:00'}, true)), false);
    assert.equal(posts.length, 0);
  }

  await closed();
  await page.locator('.email-item').first().click();
  await page.waitForFunction(() => selectedEmailDetail?.id);
  const initial = await pending(reply);
  await page.waitForFunction(() => draftSession.sendConfigured);
  await page.fill('#compose-message', '核对期间可写正文');
  await locked();
  assert.equal(await page.evaluate(() => composeMessageText()), '核对期间可写正文');
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => currentDraftId && document.getElementById('draft-state').dataset.state === 'saved');
  await fail(initial);
  await state('failed');
  assert.match(await check.innerText(), /收件人未核全/);
  await locked();

  // Keep recovery usable in the narrowest, magnified English UI.
  await page.setViewportSize({width:320,height:720});
  await page.evaluate(() => {
    applyTheme('dark'); setI18nLanguage('en');
    document.body.style.zoom = '1.25';
    document.documentElement.style.setProperty('--fz', '1.25');
    document.querySelector('.compose-extra-recipients').open = true;
    taskNotice(mailaiText('邮件已加入发件箱，发送前可撤销'), mailaiText('撤销发送'), () => {});
  });
  const notice = page.locator('#workspace-notice');
  const noticeText = await notice.locator('span').boundingBox();
  const noticeAction = await notice.locator('button').first().boundingBox();
  assert(noticeText.width > 140 && noticeText.y + noticeText.height <= noticeAction.y, JSON.stringify(noticeText));
  assert(noticeAction.height >= 44 && noticeAction.x + noticeAction.width <= 320);
  assert.match(await check.innerText(), /Recipient list incomplete/);
  for (const button of [retry, review]) {
    assert(await button.evaluate(node => {
      const r = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), 'Reply recovery controls must stay visible even when the Cc/Bcc fields overflow');
    const box = await button.boundingBox();
    assert(box.width >= 44 && box.height >= 44 && box.x >= 0 && box.x + box.width <= 321, JSON.stringify(box));
  }
  if (shotDir) await page.screenshot({path:`${shotDir}/reply-all-failed.png`});
  await notice.locator('button').last().click();
  const next = await pending(() => retry.click());
  await locked();
  await page.setViewportSize({width:1440,height:960});
  await page.evaluate(() => {
    applyTheme('light'); setI18nLanguage('zh-CN');
    document.body.style.zoom = '1';
    document.documentElement.style.setProperty('--fz', '1');
    openComposePreview();
  });
  await resolve(next);
  await check.waitFor({state:'hidden'});
  assert.equal(await page.locator('#compose-preview-to').innerText(), 'team@example.test');
  assert.equal(await page.locator('#compose-preview-cc').innerText(), 'copy@example.test');
  await page.keyboard.press('Escape');
  await page.locator('#compose-preview-modal').waitFor({state:'hidden'});
  assert(await send.isEnabled() && await schedule.isEnabled());
  assert.equal(posts.length, 0, 'Resolving a check must never replay a send attempt');
  await page.click('#btn-save-draft');
  await closed();
  const saved = await page.evaluate(() => api('/api/drafts/' + currentDraftId, {accountId:composeAccountId}));
  assert.equal(saved.cc_addr, 'copy@example.test');
  assert(saved.body_html.includes('核对期间可写正文'));

  const delayed = await pending(reply);
  await to.fill('manual@example.test');
  await page.locator('#compose-message').focus();
  await resolve(delayed);
  await state('different');
  assert.equal(await to.inputValue(), 'manual@example.test');
  await check.locator('summary').click();
  assert.match(await check.innerText(), /team@example\.test/);
  await locked();
  await page.click('#btn-save-draft');
  await closed();
  const restored = await pending(() => page.evaluate(async () => {
    const saved = await api('/api/drafts/' + currentDraftId, {accountId:composeAccountId});
    return openCompose({...saved, account_id:composeAccountId});
  }));
  await resolve(restored);
  await state('different');
  assert.equal(await to.inputValue(), 'manual@example.test');
  await locked();
  await page.click('#btn-close-compose');
  await closed();

  // A late response from the old editor cannot populate a different draft.
  const old = await pending(reply);
  await page.evaluate(() => openCompose({to_addr:'other@example.test'}));
  await resolve(old);
  await page.waitForFunction(() => draftSession.sendConfigured);
  assert.equal(await to.inputValue(), 'other@example.test');
  assert.equal(await cc.inputValue(), '');
  assert(await check.isHidden() && await send.isEnabled());

  // Switching senders clears the old account's message ID. Never look up the
  // same numeric ID under the new account or apply the original late result.
  const previous = await pending(reply);
  const other = await page.evaluate(() => _systemConfig.accounts.find(a => a.id !== composeAccountId).id);
  await page.selectOption('#compose-from', other);
  await page.waitForFunction(other => composeAccountId === other && !draftSession.switching, other);
  await resolve(previous);
  await state('failed');
  assert(await retry.isHidden());
  assert.notEqual(await to.inputValue(), 'team@example.test');
  await locked();
  await page.click('#btn-close-compose');
  await closed();

  // Successful address verification alone never enables an unconfigured SMTP account.
  await page.route('**/api/mail/send-capability', route => route.fulfill({json:{configured:false}}), {times:1});
  const unavailable = await pending(reply);
  await page.waitForFunction(() => draftSession.sendConfigured === false);
  await resolve(unavailable);
  await check.waitFor({state:'hidden'});
  assert(await send.isDisabled());
  await page.click('#btn-close-compose');
  await closed();

  const failed = await pending(reply);
  await fail(failed);
  await state('failed');
  await page.fill('#compose-message', '手动核对后仍需明确点击发送');
  await page.setViewportSize({width:320,height:720});
  await page.evaluate(() => {
    document.body.style.zoom = '1.25';
    document.documentElement.style.setProperty('--fz', '1.25');
  });
  await review.click();
  await state('manual');
  assert(await cc.isVisible());
  await locked();
  await cc.fill('verified@example.test');
  await confirm.click();
  await check.waitFor({state:'hidden'});
  assert.equal(posts.length, 0);
  assert.equal(await cc.inputValue(), 'verified@example.test');
  await page.setViewportSize({width:1440,height:960});
  await page.evaluate(() => {
    document.body.style.zoom = '1';
    document.documentElement.style.setProperty('--fz', '1');
  });
  await page.route('**/api/mail/preflight', route => route.fulfill({json:{issues:[]}}), {times:1});
  await page.evaluate(() => { document.getElementById('compose-send-at').value = '2099-06-01T12:00'; });
  await send.click();
  await closed();
  assert.equal(posts.length, 2, 'Only explicit send starts preflight and submits to the mock outbox');
  assert.equal(posts[1].postDataJSON().send_at, '2099-06-01T12:00');
  assert.equal(posts[1].postDataJSON().cc_addr, 'verified@example.test');
}

(async () => {
  let ready = false;
  for (let n = 0; n < 150; n++) {
    if (fixture.exitCode !== null) throw new Error(log);
    try { ready = (await fetch(base + '/api/health')).ok; } catch (_) {}
    if (ready) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(ready, log);

  const engine = process.env.MAILAI_BROWSER === 'webkit' ? webkit : chromium;
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    await page.goto(base);
    await page.locator('#app-preloader').waitFor({ state: 'detached' });
    await page.emulateMedia({ reducedMotion: 'reduce' });

    // 1. Open compose dialog and check self-audit button visibility (no banner box in DOM)
    await page.click('#btn-compose');
    await page.waitForSelector('#compose-modal:not(.hidden)');
    await page.waitForSelector('#btn-compose-guard');
    assert.equal(await page.locator('#compose-guard-banner').count(), 0);

    // 2. Run self-audit with bad weekday, unfilled placeholder, and synthetic token
    const secretToken = 'sk-' + 'proj-' + ['Sample', 'Token', '99887766'].join('');
    await page.fill('#compose-subject', '【待补充】会议安排');
    await page.fill('#compose-message', `定于2026年11月14日（周三）核对，测试令牌 ${secretToken}`);
    await page.click('#btn-compose-guard');

    // Overlay marks rendered in #compose-guard-layer without mutating #compose-message HTML
    await page.waitForFunction(() => document.querySelectorAll('#compose-guard-layer .compose-guard-mark').length >= 2);
    const bodyHtml = await page.locator('#compose-message').innerHTML();
    assert(!bodyHtml.includes('compose-guard-mark'), 'Highlights must not pollute editable message HTML');
    const subjectHighlighted = await page.locator('#compose-subject.compose-guard-field-high').count();
    assert.equal(subjectHighlighted, 1);

    // Badge on guard button shows issue count
    const badgeCount = await page.locator('#btn-compose-guard .compose-guard-count').textContent();
    assert(Number(badgeCount) >= 3, `Expected >= 3 highlighted issues, got ${badgeCount}`);

    // Hover over first inline body mark -> mark pulses (.is-active), sibling dims (.has-active), tooltip opens without exposing raw token
    const markBox = await page.locator('#compose-guard-layer .compose-guard-mark').first().boundingBox();
    assert(markBox, 'Expected bounding box on inline mark');
    await page.mouse.move(markBox.x + markBox.width / 2, markBox.y + markBox.height / 2);
    await page.waitForSelector('#compose-guard-tooltip:not(.hidden)');
    await page.waitForSelector('#compose-guard-layer.has-active .compose-guard-mark.is-active');
    const tipText = await page.locator('#compose-guard-tooltip').innerText();
    assert(tipText.length > 5 && !tipText.includes(secretToken), tipText);

    if (shotDir) {
      await page.screenshot({ path: `${shotDir}/compose-guard-inline.png` });
    }

    // Hover over guard button -> interactive summary menu lets hovering each row spotlight ONLY its corresponding spot
    const guardBtnBox = await page.locator('#btn-compose-guard').boundingBox();
    await page.mouse.move(guardBtnBox.x + guardBtnBox.width / 2, guardBtnBox.y + guardBtnBox.height / 2);
    await page.waitForSelector('#compose-guard-tooltip.is-interactive:not(.hidden)');
    const subjRow = page.locator('#compose-guard-tooltip .compose-guard-tip-row', { hasText: '占位符' }).first();
    const subjRowBox = await subjRow.boundingBox();
    assert(subjRowBox, 'Expected placeholder row inside guard button tooltip');
    await page.mouse.move(subjRowBox.x + subjRowBox.width / 2, subjRowBox.y + subjRowBox.height / 2);
    await page.waitForSelector('#compose-subject.compose-guard-field-active');

    // Hover over highlighted subject directly shows tooltip + pulses subject field
    const subjBox = await page.locator('#compose-subject').boundingBox();
    await page.mouse.move(subjBox.x + 20, subjBox.y + subjBox.height / 2);
    await page.waitForSelector('#compose-guard-tooltip:not(.hidden)');
    const subjTip = await page.locator('#compose-guard-tooltip').innerText();
    assert(subjTip.includes('占位符'), subjTip);

    // 3. Editing subject automatically clears inline marks & tooltip
    await page.fill('#compose-subject', '项目周度排期确认');
    await page.waitForFunction(() => document.querySelectorAll('#compose-guard-layer .compose-guard-mark').length === 0);
    await page.waitForSelector('#compose-guard-tooltip', { state: 'hidden' });

    // 4. Non-blocking behavior: date/placeholder checks NEVER block send when clicked
    await page.fill('#compose-to', 'colleague@example.test');
    await page.fill('#compose-message', '您好，2026年11月14日（周三）核对，请查收 {{姓名}}。');
    let outboxRequested = false;
    await page.route('**/api/mail/outbox', async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      outboxRequested = true;
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ id: 99, status: 'queued' }) });
    });
    // The toolbar also reads the outbox in the background.
    const outboxResp = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/mail/outbox' && response.request().method() === 'POST');
    await page.click('#btn-send-mail');
    await outboxResp;
    assert.equal(outboxRequested, true);
    assert.equal(await page.locator('#compose-preflight.hidden').count(), 1, 'Self-audit checks must not block send');

    await exerciseReplyAll(page);
    await exerciseLivePreview(page);
    assert.deepEqual(errors, []);
    console.log(`PASS test_compose_guard_browser (${process.env.MAILAI_BROWSER || 'chromium'})`);
  } finally {
    await browser.close();
  }
})().then(
  () => { fixture.kill(); process.exit(0); },
  err => { console.error(err); fixture.kill(); process.exit(1); }
);
