// End-to-end UI & layout test for standalone todo quick-add, Cmd+K entry, snooze popover, and recurring completion.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { chromium, webkit } = require('playwright');

const port = Number(process.env.MAILAI_TODO_INTERACTION_PORT || 18865);
const base = `http://127.0.0.1:${port}`;
const pythonBin = process.env.MAILAI_FIXTURE_PYTHON || 'venv-mac/bin/python';
const shotDir = process.env.MAILAI_TODO_SHOT_DIR || '';

const fixture = spawn(pythonBin, ['tests/workspace_preview.py'], {
  env: { ...process.env, MAILAI_FIXTURE_PORT: String(port), MAILAI_INSIGHTS_FIXTURE: '1' },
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

    await page.addInitScript(()=>{
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.lastCopy=value;}}});
    });
    await page.goto(base);
    await page.locator('#app-preloader').waitFor({ state: 'detached' });
    await page.emulateMedia({ reducedMotion: 'reduce' });

    const bubble = page.locator('#mail-action-bubble');
    await bubble.locator('[data-insight=show]').waitFor({timeout:7000});
    assert(!(await bubble.innerText()).includes('867219'));
    if(shotDir) await page.screenshot({path:shotDir+'/otp.png'});
    await bubble.locator('[data-insight=show]').click();
    assert((await bubble.innerText()).includes('867219'));
    await bubble.locator('[data-insight=copy]').click();
    assert.equal(await page.evaluate(()=>window.lastCopy),'867219');
    assert(!(await page.evaluate(()=>JSON.stringify(localStorage))).includes('867219'));

    // A second, isolated profile exercises the keyboard path without consuming the first profile's receipts.
    const narrow = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await narrow.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.lastCopy = value; } } });
    });
    await narrow.goto(base + '/?shell=macos');
    const notice = narrow.locator('#mail-action-bubble');
    const show = notice.locator('[data-insight=show]');
    await show.waitFor({ timeout: 7000 });
    await narrow.locator('#global-search').focus();
    await show.press('Enter');
    assert.equal(await narrow.evaluate(() => document.activeElement.dataset.insight), 'copy');
    await narrow.keyboard.press('Enter');
    await notice.waitFor({ state: 'hidden' });
    assert.equal(await narrow.evaluate(() => window.lastCopy), '867219');
    assert.equal(await narrow.evaluate(() => document.activeElement.id), 'global-search');
    await narrow.close();

    // 1. Cmd+K entry opens Todo Center and focuses #todo-quick-title
    await page.click('#btn-command-palette');
    await page.waitForSelector('#productivity-command-query');
    await page.fill('#productivity-command-query', '快速新建待办');
    await page.click('[data-command-id="todo-quick-add"]');
    await page.waitForSelector('#todo-center:not(.hidden)');
    await page.waitForFunction(() => document.activeElement?.id === 'todo-quick-title');

    // 2. Quick-create a weekly standalone todo with deadline
    const today = await page.evaluate(() => localDateKey());
    await page.fill('#todo-quick-title', '提交每周项目进度周报');
    await page.fill('#todo-quick-deadline', today);
    await page.selectOption('#todo-quick-recurrence', 'weekly');
    await page.click('#todo-quick-submit');

    // Newly created task appears with recurrence chip and manual source label (not a broken mail button)
    await page.waitForFunction(() => [...document.querySelectorAll('#todo-list .todo-title-input')].some(el => el.value === '提交每周项目进度周报'));
    const createdCard = page.locator('#todo-list .todo-center-item', { has: page.locator('.todo-recurrence-chip') }).first();
    assert.match(await createdCard.locator('.todo-recurrence-chip').textContent(), /每周重复/);
    assert.equal(await createdCard.locator('.todo-source-manual').count(), 1);
    assert.equal(await createdCard.locator('[data-todo-email]').count(), 0);

    // 3. Quick snooze (+3 天) shifts deadline without horizontal overflow
    await createdCard.locator('.todo-snooze-menu > summary').click();
    assert(await createdCard.locator('.todo-snooze-menu').evaluate(async menu => {
      await loadTodoCenter();
      return menu.isConnected && menu.open;
    }), 'Refreshing unchanged tasks must keep the open snooze menu attached');
    await createdCard.locator('[data-snooze-preset="plus_3d"]').click();
    const expectedPlus3 = await page.evaluate(() => {
      const d = new Date(); d.setDate(d.getDate() + 3);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    });
    await page.waitForFunction((expected) => {
      return [...document.querySelectorAll('#todo-list .todo-center-item')].some(card =>
        card.querySelector('.todo-title-input')?.value === '提交每周项目进度周报'
        && card.querySelector('input[type="date"]')?.value === expected
      );
    }, expectedPlus3);

    // 4. Completing the weekly recurring todo archives done row and spawns next-week open row
    await createdCard.locator('.todo-complete-action').click();
    const expectedNextWeek = await page.evaluate((baseIso) => {
      const d = new Date(baseIso + 'T00:00:00'); d.setDate(d.getDate() + 7);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }, expectedPlus3);
    await page.waitForFunction((expected) => {
      return [...document.querySelectorAll('#todo-list .todo-center-item')].some(card =>
        !card.classList.contains('done')
        && card.querySelector('.todo-title-input')?.value === '提交每周项目进度周报'
        && card.querySelector('input[type="date"]')?.value === expected
      );
    }, expectedNextWeek);

    // Verify zero horizontal overflow in both desktop and narrow 390px viewports
    const desktopOverflow = await page.evaluate(() => {
      const card = document.querySelector('#todo-center .todo-center-card');
      const list = document.getElementById('todo-list');
      return Math.max(card.scrollWidth - card.clientWidth, list.scrollWidth - list.clientWidth);
    });
    assert(desktopOverflow <= 1, `Unexpected horizontal overflow on desktop: ${desktopOverflow}`);

    // At the smallest main window and largest UI scale, keep all views and the reminder state in sight.
    await page.setViewportSize({ width: 900, height: 640 });
    const scaleUI = scale => page.evaluate(value => {
      document.body.style.zoom = value;
      document.documentElement.style.setProperty('--fz', value);
    }, scale);
    await scaleUI(1.25);
    assert(await page.locator('#todo-center .todo-view-tabs').evaluate(tabs => tabs.scrollWidth <= tabs.clientWidth + 1));
    await page.click('#btn-task-notices');
    await page.locator('#notice-records .notice-empty').waitFor();
    assert(await page.locator('#notice-records').evaluate(records => records.scrollHeight <= records.clientHeight + 1));
    await page.click('#task-notices [data-notice-close]');
    await page.locator('#todo-list').waitFor();
    await scaleUI(1);
    await page.setViewportSize({ width: 1440, height: 960 });

    if (shotDir) {
      await page.screenshot({ path: `${shotDir}/todo-interactions-light.png` });
      await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
      await page.screenshot({ path: `${shotDir}/todo-interactions-dark.png` });
    }

    await page.setViewportSize({ width: 390, height: 844 });
    const mobileOverflow = await page.evaluate(() => {
      const card = document.querySelector('#todo-center .todo-center-card');
      return card.scrollWidth - card.clientWidth;
    });
    assert(mobileOverflow <= 2, `Unexpected horizontal overflow at 390px: ${mobileOverflow}`);

    if (shotDir) {
      await page.screenshot({ path: `${shotDir}/todo-interactions-mobile.png` });
    }

    // Same data source as the companion. Decisions must not change existing tasks.
    await page.click('[data-todo-view="insights"]');
    const first = page.locator('.ia-card:has([data-insight=contract])').first();
    await first.waitFor({timeout:6000});
    const suggestions = page.locator('.ia-cards .ia-card');
    assert.equal(await suggestions.count(), await suggestions.locator('.ia-icon svg').count());
    assert.equal(await first.evaluate(el => getComputedStyle(el).borderTopWidth), '0px');
    assert.match(await suggestions.nth(1).evaluate(el => getComputedStyle(el, '::before').backgroundImage), /linear-gradient/);
    assert.equal(await page.locator('.ia-card[data-kind=parcel] [data-todo-email]').isVisible(), true);
    assert.equal(await page.locator('.ia-tracking [data-insight=copy]').getAttribute('aria-label'), '复制单号');
    assert(await page.locator('.ia-plan button[data-insight^="task:"]').isVisible());
    if (shotDir) await page.screenshot({path:shotDir+'/insights-mobile-list.png'});
    const key = await first.getAttribute('data-ia-key');
    const current = page.locator('[data-ia-key="' + key + '"]');
    await current.locator('[data-insight=contract]').click();
    await current.locator('[data-insight=compare]').click();
    await current.locator('.ia-result b').waitFor({timeout:6000});
    assert.match(await current.locator('.ia-result').innerText(), /交付时间/);
    if (shotDir) await page.screenshot({path:shotDir+'/insights-mobile.png'});
    assert(await page.locator('#todo-list').evaluate(el=>el.scrollWidth <= el.clientWidth+2));
    await page.setViewportSize({width:1280,height:880});
    await page.evaluate(()=>{document.documentElement.dataset.theme='light';});
    if (shotDir) await page.screenshot({path:shotDir+'/insights-desktop.png'});
    await current.locator('.ia-extra summary').click();
    await current.locator('[data-insight=later]').click();
    await current.waitFor({state:'detached',timeout:6000});
    await page.click('[data-insight=history]');
    await current.locator('[data-insight=restore]').click();
    await current.waitFor({state:'detached',timeout:6000});
    await page.click('[data-insight=history]');
    await current.waitFor();
    await page.click('[data-insight=settings]');
    const settings = page.locator('.ia-settings');
    const setting = key => settings.locator('input[name="' + key + '"]');
    const picker = key => settings.locator('.datetime-control:has(input[name="' + key + '"])');
    assert.equal(await settings.locator('input[type=checkbox]').count(),13);
    assert(!await picker('start').isVisible() && !await picker('end').isVisible());
    await setting('quiet').check();
    const start = await picker('start').boundingBox(), end = await picker('end').boundingBox();
    assert(start && end && start.y === end.y && start.x + start.width < end.x, 'Quiet hours fit on one line');
    await picker('start').locator('.datetime-trigger').click();
    await picker('start').locator('.datetime-hour').fill('21');
    await picker('start').locator('.datetime-apply').click();
    await setting('quiet').uncheck();
    assert(!await picker('start').isVisible());
    await setting('daily').uncheck();
    assert(!await picker('time').isVisible());
    await setting('daily').check();
    await setting('code').uncheck();
    assert(!await setting('privacy').isVisible());
    await setting('code').check();
    assert(await setting('privacy').isChecked());
    if (shotDir) await settings.screenshot({path:shotDir+'/bubble-settings.png'});
    await settings.locator('[data-insight=collapse-settings]').click();
    assert(!await settings.isVisible());
    await page.click('[data-insight=settings]');
    await setting('quiet').check();
    assert.equal(await setting('start').inputValue(),'21:00');
    await setting('quiet').uncheck();
    await page.click('[data-insight=settings]');
    await page.click('.ia-card [data-insight=copy]');
    assert.equal(await page.evaluate(()=>window.lastCopy),'SF123456789123');
    await page.click('[data-todo-view=all]');
    assert(await page.locator('#todo-list .todo-center-item').count()>0);
    const settingsButton = page.locator('.todo-head-actions [data-insight=settings]');
    await settingsButton.click();
    assert.equal(await settingsButton.getAttribute('aria-expanded'), 'true');
    assert(await page.locator('.ia-settings').isVisible());
    await page.click('[data-todo-view=today]');
    assert.equal(await settingsButton.getAttribute('aria-expanded'), 'false');
    await page.click('[data-todo-view=insights]');
    assert.equal(await page.locator('.ia-settings').count(), 0);
    if(shotDir) {
      await page.screenshot({path:shotDir+'/insights-view.png'});
      await page.evaluate(()=>{document.documentElement.dataset.theme='dark';});
      await page.screenshot({path:shotDir+'/insights-dark.png'});
      await page.evaluate(()=>{document.documentElement.dataset.theme='light';});
    }
    await page.locator('[data-insight="rsvp:tentative"]').click();
    await page.waitForFunction(()=>document.body.classList.contains('compose-open'),null,{timeout:6000});
    assert(await page.evaluate(()=>composeAttachments.some(a=>a.filename==='meeting-response.ics')));
    const outgoing=page.waitForResponse(r=>r.url().endsWith('/api/mail/outbox')&&r.request().method()==='POST',{timeout:10000});
    await page.click('#btn-send-mail');
    const accepted=await outgoing;
    assert.equal(accepted.status(),200);
    assert(accepted.request().postDataJSON().reply_to_email_id);
    // Fresh page, same account receipts. No second OTP, daily plan available once.
    await page.evaluate(()=>{
      const k='mailai.action-notices.v1.'+activeMailAccount().id;
      const prior=JSON.parse(localStorage.getItem(k+'.delivered')||'{}');
      for(const id of Object.keys(prior)) if(id.startsWith('daily:'))delete prior[id];
      localStorage.setItem(k+'.delivered',JSON.stringify(prior));
      localStorage.setItem(k,JSON.stringify({time:'00:00',deadline:false,soon:false}));
    });
    await page.reload();
    await page.locator('#app-preloader').waitFor({state:'detached'});
    await bubble.locator('[data-insight=open]').waitFor({timeout:7000});
    assert.match(await bubble.innerText(),/今日安排/);
    if(shotDir) await page.screenshot({path:shotDir+'/plan.png'});
    const originalSize = page.viewportSize();
    await page.setViewportSize({ width: 320, height: 730 });
    await page.locator('#global-search').focus();
    assert(await bubble.isHidden());
    const todos = page.locator('#btn-todos[data-reminder]');
    assert(await todos.isVisible());
    assert.equal(await todos.getAttribute('aria-description'), '今日安排');
    assert(await todos.evaluate(button => {
      const marker = getComputedStyle(button, '::before');
      return marker.content.includes('!') && marker.display !== 'none' && marker.visibility === 'visible';
    }));
    // Leaving the input during a press must not move a reminder over the click.
    const field=await page.locator('#global-search').boundingBox();
    await page.mouse.move(field.x+5,field.y+field.height/2);
    await page.mouse.down();
    await todos.focus();
    assert(await bubble.isHidden(),'No new hit target between press and release');
    await page.mouse.move(1,1);
    await page.mouse.up();
    await todos.focus();
    await bubble.waitFor();
    assert.equal(await todos.count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-todos');
    await page.setViewportSize(originalSize);
    await bubble.locator('[data-insight=open]').click();
    await page.locator('#todo-center[data-todo-view=insights] .ia-plan').waitFor();
    await page.click('#btn-close-todos');
    await page.reload();
    await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.evaluate(()=>todoInsights.load());
    assert(!(await bubble.isVisible()));
    await page.route('**/api/productivity/followups/list',route=>route.fulfill({json:[
      {sent_id:101, state:'scheduled', subject:'Delivery date', at:'2026-12-18T09:00:00', to_addr:'test@example.test'},
    ]}));
    // The theme bridge must not replace the soft action fill with a transparent reset.
    await page.evaluate(()=>openTodoCenter({view:'insights'}));
    await page.locator('.ia-tracking').first().waitFor();
    const palettes = await page.evaluate(()=>{
      const root=document.documentElement, failures=[];
      for (const palette of ['', 'theme_monochrome', 'theme_baowu']) {
        if (palette) root.dataset.rewardTheme=palette;
        else delete root.dataset.rewardTheme;
        for (const mode of ['light','dark']) {
          root.dataset.theme=mode;
          const icon=getComputedStyle(document.querySelector('.ia-card[data-kind=parcel] .ia-icon'));
          const primary=getComputedStyle(document.querySelector('.ia-card[data-kind=parcel] .ia-primary'));
          const label=palette+'/'+mode;
          if (primary.backgroundColor==='rgba(0, 0, 0, 0)' || primary.backgroundColor===primary.color) failures.push(label+' action');
          if (palette && icon.color!==primary.color) failures.push(label+' icon');
          if (document.querySelector('#todo-list').scrollWidth>document.querySelector('#todo-list').clientWidth+2) failures.push(label+' width');
        }
      }
      return failures;
    });
    assert.deepEqual(palettes, []);
    // A translated action can be wide enough to push its popover out of a narrow list.
    await page.setViewportSize({width:320,height:805});
    await page.evaluate(()=>setI18nLanguage('en'));
    await page.click('button[data-todo-view=followups]');
    await page.locator('.todo-followup-reschedule summary').first().click();
    const menu = await page.locator('.todo-followup-reschedule[open]>div').boundingBox();
    const list = await page.locator('#todo-list').boundingBox();
    assert(menu.x>=list.x-1 && menu.x+menu.width<=list.x+list.width+1, 'Follow-up reschedule menu stays inside list');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.todo-followup-reschedule[open]').count(),0);
    assert.deepEqual(errors, []);
    console.log(`PASS (${process.env.MAILAI_BROWSER || 'chromium'}): Cmd+K manual todo creation, weekly recurrence badge & next-cycle spawn, +3d snooze, desktop/mobile layout, masked OTP, contract terms, defer/restore, parcel, meeting outbox, daily plan`);
  } finally {
    await browser.close();
    fixture.kill('SIGTERM');
  }
})();
