// End-to-end UI + layout verification for contact persona & role presets (Chromium & WebKit).
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { chromium, webkit } = require('playwright');

const port = Number(process.env.MAILAI_PERSONA_FIXTURE_PORT || 18855);
const base = `http://127.0.0.1:${port}`;
const pythonBin = process.env.MAILAI_FIXTURE_PYTHON || 'venv-mac/bin/python';
const shotDir = process.env.MAILAI_PERSONA_SHOT_DIR || '';

const fixture = spawn(pythonBin, ['tests/workspace_preview.py'], {
  env: { ...process.env, MAILAI_FIXTURE_PORT: String(port), MAILAI_PROGRESS_FIXTURE: '1', MAILAI_MEMORY_FIXTURE: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
fixture.stdout.on('data', chunk => { log += chunk; });
fixture.stderr.on('data', chunk => { log += chunk; });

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

    const accountId = await page.evaluate(() => activeMailAccount()?.id || '');
    assert(accountId, 'Active mailbox account required');

    // Seed two distinct signatures on this mailbox
    const s1 = await page.evaluate(async acc => {
      return api('/api/mail/signatures', {
        accountId: acc,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '管理汇报签名', html: '<div><strong>张敏</strong> · 研发汇报</div>', make_default: true }),
      });
    }, accountId);
    const leaderSigId = s1.items.find(i => i.name === '管理汇报签名')?.id;
    assert(leaderSigId, 'Expected leader signature ID');

    const signatures = await page.evaluate(async acc => {
      return api('/api/mail/signatures', {
        accountId: acc,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '日常协作签名', html: '<div>张敏</div>' }),
      });
    }, accountId);

    // 1. Open Contact Center -> configure Role Presets -> create a leader contact
    await page.locator('#btn-contacts').click();
    await page.locator('#contact-center').waitFor({ state: 'visible' });
    await page.locator('#btn-role-presets').click();
    const roleDialog = page.locator('#role-presets-dialog');
    await roleDialog.waitFor({ state: 'visible' });
    await roleDialog.locator('[data-role-card="leader"] [data-preset-field="tone"]').waitFor({ state: 'visible' });
    assert.equal(await roleDialog.locator('header button').getAttribute('aria-label'), '关闭');
    await page.keyboard.press('Escape');
    await roleDialog.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-role-presets');
    await page.keyboard.press('Enter');
    await roleDialog.locator('[data-role-card="leader"]').waitFor({ state: 'visible' });

    // Cover the desktop and standalone composer down to their minimum window sizes.
    for (const [width, height, columns, scale = 1] of [
      [1920, 1050, 2], [1920, 720, 4], [1366, 768, 2], [1280, 720, 2],
      [1280, 720, 2, 1.25], [900, 640, 2], [900, 640, 1, 1.25], [600, 500, 1],
    ]) {
      await page.setViewportSize({ width, height });
      const layout = await roleDialog.evaluate(async (dialog, zoom) => {
        document.body.style.zoom = zoom;
        document.documentElement.style.setProperty('--fz', zoom);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const body = dialog.querySelector('.persona-dialog-body');
        const frame = dialog.getBoundingClientRect();
        const bounds = body.getBoundingClientRect();
        const footer = dialog.querySelector('footer').getBoundingClientRect();
        const cards = [...dialog.querySelectorAll('[data-role-card]')]
          .filter(card => getComputedStyle(card).visibility === 'visible')
          .map(card => card.getBoundingClientRect()).filter(r => r.width && r.height);
        return {
          count: cards.length,
          columns: new Set(cards.map(r => Math.round(r.left))).size,
          icons: [...dialog.querySelectorAll('.role-preset-icon[aria-hidden="true"]')]
            .filter(icon => icon.getBoundingClientRect().width > 0).length,
          onScreen: frame.left >= -1 && frame.top >= -1 && frame.right <= innerWidth + 1 &&
            frame.bottom <= innerHeight + 1 && cards.every(r => r.left >= bounds.left - 1 &&
              r.right <= bounds.right + 1 && r.top >= bounds.top - 1 && r.bottom <= bounds.bottom + 1),
          footerVisible: footer.height > 0 && footer.top >= bounds.bottom - 1 && footer.bottom <= innerHeight + 1,
          fits: [dialog, body].every(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1),
        };
      }, scale);
      assert.deepEqual(layout, {
        count: columns === 1 ? 1 : 4, columns, icons: 4, onScreen: true, footerVisible: true, fits: true,
      }, `Role presets at ${width}×${height}, zoom ${scale}: ${JSON.stringify(layout)}`);
      if (shotDir && (width === 1366 || width === 600)) {
        await page.screenshot({ path: path.join(shotDir, `persona-presets-${width}.png`) });
      }
    }

    const signatureOverflow = await roleDialog.evaluate(dialog => {
      const body = dialog.querySelector('.persona-dialog-body');
      const option = new Option('项目签名'.repeat(20), 'long', false, true);
      dialog.querySelector('[data-preset-field="signature_id"]').append(option);
      const overflow = body.scrollWidth - body.clientWidth;
      option.remove();
      return overflow;
    });
    assert(signatureOverflow <= 1, 'A long signature must not widen the form');

    const roleButton = key => roleDialog.locator(`button[data-preset-role="${key}"]`);
    const partnerHint = roleDialog.locator('[data-role-card="partner"] [data-preset-field="style_hint"]');
    await roleButton('partner').click();
    await partnerHint.fill('请注明交付日期。');
    await roleButton('leader').click();
    assert.equal(await roleButton('leader').getAttribute('aria-pressed'), 'true');
    assert.equal(await partnerHint.isVisible(), false);
    await roleButton('partner').press('Enter');
    assert.equal(await roleButton('partner').getAttribute('aria-pressed'), 'true');
    assert.equal(await partnerHint.inputValue(), '请注明交付日期。');

    // A manually expanded writing field can still scroll without losing Save.
    await partnerHint.evaluate(field => { field.style.height = '320px'; });
    await partnerHint.click();
    assert(await roleDialog.locator('.persona-dialog-body').evaluate(el => el.scrollTop > 0 && el.scrollWidth <= el.clientWidth + 1));
    assert(await roleDialog.locator('button[type="submit"]').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight + 1));
    await partnerHint.evaluate(field => { field.style.removeProperty('height'); });
    await page.setViewportSize({ width: 1440, height: 960 });
    assert.equal(await partnerHint.inputValue(), '请注明交付日期。');

    await roleDialog.locator('[data-role-card="leader"] [data-preset-field="signature_id"]').selectOption(leaderSigId);
    await roleDialog.locator('[data-role-card="leader"] [data-preset-field="tone"]').selectOption('正式');
    await roleDialog.locator('[data-role-card="leader"] [data-preset-field="style_hint"]').fill('汇报结论先行，风险点单独分段。');
    await roleDialog.locator('button[type="submit"]').click();
    await roleDialog.waitFor({ state: 'hidden' });

    await page.locator('#btn-new-contact').click();
    await page.locator('#contact-editor').waitFor({ state: 'visible' });
    await page.locator('#contact-email').fill('chenzong@corp.example');
    await page.locator('#contact-name').fill('陈总');
    await page.locator('#contact-company').fill('集团办公室');
    await page.locator('.persona-editor-details > summary').click();
    await page.locator('#contact-persona-role').selectOption('leader');
    await page.locator('#contact-persona-salutation').fill('陈总您好：');
    await page.locator('#contact-persona-hint').fill('数字附同比说明');
    if (shotDir) {
      await page.screenshot({ path: path.join(shotDir, 'persona-contact-editor-light.png') });
    }
    await page.locator('#contact-form button[type="submit"]').click();
    await page.locator('#contact-editor').waitFor({ state: 'hidden' });

    // Badge renders in Contact Center list
    const contactRow = page.locator('.contact-center-item[data-contact-email="chenzong@corp.example"]');
    await contactRow.waitFor({ state: 'visible' });
    assert.equal(await contactRow.locator('.contact-role-pill').textContent(), '领导');

    await page.locator('#btn-close-contacts').click();
    await page.locator('#contact-center').waitFor({ state: 'hidden' });

    // A reply can resolve the persona before signatures arrive. Deliberately
    // use a different default so a missing match cannot pass by coincidence.
    const alternateId = signatures.items.find(i => i.name === '日常协作签名').id;
    const resolves = [], drafts = [];
    const trackReply = request => {
      if (request.url().endsWith('/api/mail/contacts/resolve-persona')) resolves.push(request.postDataJSON());
      if (request.method() === 'POST' && request.url().endsWith('/api/drafts')) drafts.push(request.postDataJSON());
    };
    page.on('request', trackReply);
    let releaseSignatures;
    const gate = new Promise(resolve => { releaseSignatures = resolve; });
    await page.route('**/api/mail/signatures', async route => {
      await gate;
      await route.fulfill({json:{...signatures, default_id:alternateId}});
    });
    try {
      const emptyReads = await page.evaluate(async () => {
        const sections = [composeMessageElement(), document.getElementById('compose-signature-content')];
        const text = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'innerText');
        const reads = [];
        for (const section of sections) Object.defineProperty(section, 'innerText', {
          ...text, get() { if (!this.firstChild) reads.push(this.id); return text.get.call(this); },
        });
        try {
          await openCompose({mode:'reply', to_addr:'陈总 <chenzong@corp.example>', subject:'Re: 进度',
            message_html:'', quote_html:'<p>引用正文</p>'.repeat(1000)});
        } finally {
          for (const section of sections) delete section.innerText;
        }
        await mailaiSyncComposePersona(); // Same recipient, first request still pending.
        return reads;
      });
      assert.deepEqual(emptyReads, [], 'Opening a reply must not request layout for empty sections');
      await page.locator('#compose-persona-strip').waitFor({state:'visible'});
    } finally {
      releaseSignatures();
    }
    await page.waitForFunction(id => document.getElementById('compose-signature-select').value === id, leaderSigId);
    await page.unroute('**/api/mail/signatures');
    await page.locator('#compose-signature-select').selectOption(alternateId);
    await page.evaluate(() => mailaiSyncComposePersona({signaturesReady:true}));
    assert.equal(await page.locator('#compose-signature-select').inputValue(), alternateId, 'Keep the manual signature');
    assert.equal(resolves.length, 1, 'Resolve each recipient once even when signatures arrive late');

    const typing = await page.evaluate(() => {
      const quote = document.getElementById('compose-quote-content');
      const html = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
      let reads = 0;
      Object.defineProperty(quote, 'innerHTML', {configurable:true, get() { ++reads; return html.get.call(this); }});
      try {
        const editor = composeMessageElement();
        for (let i = 0; i < 20; i++) {
          editor.textContent = '进度 ' + i;
          editor.dispatchEvent(new InputEvent('input', {bubbles:true, inputType:'insertText'}));
        }
        const typingReads = reads;
        editor.replaceChildren();
        editor.dispatchEvent(new InputEvent('input', {bubbles:true, inputType:'historyUndo'}));
        return {typingReads, state:document.getElementById('draft-state').dataset.state};
      } finally { delete quote.innerHTML; }
    });
    assert.deepEqual(typing, {typingReads:0, state:'idle'}, 'Undo should restore the initial reply without an autosave');
    await page.locator('#compose-message').fill('已确认交期');
    assert.equal(await page.evaluate(() => closeCompose()), true);
    page.off('request', trackReply);
    assert.equal(drafts.length, 1);
    assert(drafts[0].body_html.includes('已确认交期') && drafts[0].body_html.includes(alternateId));
    assert.equal(drafts[0].body_html.match(/引用正文/g)?.length, 1000, 'Save the entire quote on exit');

    // 2. Open Compose -> type recipient -> auto-matches role, tone, signature, strip & AI note
    await page.locator('#btn-compose').click();
    await page.locator('#compose-modal').waitFor({ state: 'visible' });
    await page.locator('#compose-to').fill('陈总 <chenzong@corp.example>');
    await page.locator('#compose-to').dispatchEvent('blur');

    const strip = page.locator('#compose-persona-strip');
    await strip.waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.getElementById('compose-signature-select')?.value !== '');
    assert.equal(await page.locator('#compose-signature-select').inputValue(), leaderSigId);
    assert.equal(await page.locator('#compose-ai-tone').inputValue(), '正式');
    const stripText = await strip.textContent();
    assert(stripText.includes('角色：领导') && stripText.includes('管理汇报签名') && stripText.includes('陈总您好：'), stripText);

    assert.equal(await strip.evaluate(n=>n.open),false);
    const previewTop = () => page.locator('#btn-compose-preview').evaluate(button => button.getBoundingClientRect().top);
    const collapsedTop = await previewTop();
    await strip.locator('summary').press('Enter');
    assert.equal(await strip.evaluate(n=>n.open),true);
    assert(Math.abs(await previewTop() - collapsedTop) < 1, 'Persona height changes must not move the preview action');
    // Click insert-salutation
    await strip.locator('[data-persona-action="insert-salutation"]').click();
    const editorText = await page.locator('#compose-body').innerText();
    assert(editorText.includes('陈总您好：'), editorText);

    // Open Compose AI sidebar & check privacy toggle
    await page.locator('#btn-compose-ai').click();
    const aiNote = page.locator('#compose-ai-persona-note');
    await aiNote.waitFor({ state: 'visible' });
    assert((await aiNote.textContent()).includes('已匹配收件人画像'));

    if (shotDir) {
      await page.screenshot({ path: path.join(shotDir, 'persona-compose-light.png') });
      await page.evaluate(() => applyTheme('dark'));
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      await page.screenshot({ path: path.join(shotDir, 'persona-compose-dark.png') });
      await page.evaluate(() => applyTheme('light'));
    }

    const rcptLabel = page.locator('.compose-ai-context-options label:has(input[value="recipients"])');
    await rcptLabel.click();
    assert((await aiNote.textContent()).includes('未勾选「收件人」参考项'));
    await rcptLabel.click();

    // Quick edit persona inside Compose & verify Escape only closes dialog, not Compose
    await strip.locator('[data-persona-action="edit"]').click();
    const quickDlg = page.locator('#compose-persona-dialog');
    await quickDlg.waitFor({ state: 'visible' });
    await quickDlg.locator('#quick-persona-tone').selectOption('简洁');
    await quickDlg.locator('button[type="submit"]').click();
    await quickDlg.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.getElementById('compose-ai-tone')?.value === '简洁');
    assert((await strip.textContent()).includes('语气：简洁'));

    // Mobile narrow viewport geometry check (no horizontal overflow)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const mobileBox = await strip.evaluate(el => ({
      overflow: el.scrollWidth - el.clientWidth,
      rectOverflow: el.getBoundingClientRect().right > window.innerWidth + 2,
    }));
    assert(!mobileBox.rectOverflow && mobileBox.overflow <= 4, JSON.stringify(mobileBox));
    if (shotDir) {
      await page.locator('#btn-close-compose-ai').click();
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      await page.screenshot({ path: path.join(shotDir, 'persona-compose-mobile.png') });
    }

    assert.deepEqual(errors, [], `Unexpected pageerrors: ${errors.join('; ')}`);
    console.log(`PASS recipient persona browser flow (${process.env.MAILAI_BROWSER || 'chromium'})`);
  } finally {
    await browser.close();
  }
})().finally(() => {
  fixture.kill('SIGTERM');
});
