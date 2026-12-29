// Run against tests/workspace_preview.py; native calls are recorded, never launched.
const {chromium, webkit} = require('playwright');
const assert = require('node:assert/strict');
(async () => {
  const browser = await (process.env.MAILAI_BROWSER === 'webkit' ? webkit : chromium).launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:1000}});
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window.nativeOpens = []; window.nativeDownloads = [];
      window.pywebview = {api:{
        open_attachment: async (...args) => {
          window.nativeOpens.push(args);
          if (window.failNativeOpen) return {ok:false,message:'未安装关联应用'};
          if (window.holdNativeOpen) await new Promise(resolve => window.releaseNativeOpen = resolve);
          return {ok:true};
        },
        download_attachment: async (...args) => {window.nativeDownloads.push(args); return {ok:false,canceled:true};},
      }};
    });
    await page.goto(process.env.MAILAI_TEST_URL || 'http://127.0.0.1:18795');
    await page.locator('.email-item').first().waitFor();
    await page.locator('#app-preloader').waitFor({state:'hidden'});
    await page.evaluate(async () => {await selectEmail(1);});
    const originalAccount = await page.evaluate(() => activeMailAccount().id);
    const row = page.locator('.attachments .attachment-row').first();
    const actions = row.locator('.attachment-preview-action,.attachment-save-action');
    async function expectActions(visible) {
      await page.waitForFunction(({row, visible}) => {
        const links = row.querySelectorAll('.attachment-preview-action,.attachment-save-action');
        return links.length===2 && [...links].every(link => {
          const style = getComputedStyle(link);
          return Number(style.opacity)===Number(visible) && (style.pointerEvents!=='none')===visible;
        });
      }, {row:await row.elementHandle(), visible});
    }
    await page.mouse.move(1,1);
    await row.waitFor();
    await expectActions(false);
    const filename = row.locator('.att-name');
    const originalName = await filename.textContent();
    await filename.evaluate(n => { n.textContent = '采购合同交付时间及项目排期确认表（第二次修订）.csv'; });
    assert.equal(await row.evaluate(card => getComputedStyle(card,'::after').content),'none');
    const downloadBox = await actions.last().boundingBox();
    const textBox = await filename.boundingBox();
    assert(textBox.x+textBox.width > downloadBox.x+downloadBox.width/2,
      'The filename should use the space occupied by the hidden controls');
    // The reader can still be sliding into place. Compare layout inside the card.
    const nameLayout = () => row.evaluate(card => {
      const box = card.getBoundingClientRect();
      const name = card.querySelector('.att-name').getBoundingClientRect();
      return [name.x-box.x,name.y-box.y,name.width,name.height].map(Math.round);
    });
    const resting = await nameLayout();
    await row.hover();
    await expectActions(true);
    assert.deepEqual(await nameLayout(),resting);
    await page.mouse.move(1,1);
    await expectActions(false);
    assert.deepEqual(await nameLayout(),resting);
    await filename.evaluate((n,name) => { n.textContent = name; },originalName);
    await row.locator('.attachment').focus();
    await expectActions(true);
    await actions.first().focus();
    await expectActions(true);
    await actions.last().focus();
    await expectActions(true);
    await page.locator('.attachment').first().click();
    await page.waitForFunction(() => nativeOpens.length === 1);
    assert.deepEqual(await page.evaluate(() => nativeOpens[0]), [1,0,originalAccount,'email']);
    assert.equal(await page.locator('.file-preview').isVisible(), false);
    await page.locator('.attachments .attachment-preview-action').first().click();
    await page.locator('.file-preview pre').waitFor();
    assert.equal(await page.evaluate(() => nativeOpens.length), 1);
    const gallery = page.locator('.file-preview');
    assert.equal(await gallery.locator('[data-preview-counter]').textContent(), '1 / 3');
    assert(await gallery.evaluate(el => el.style.getPropertyValue('--motion-origin').endsWith('%')));
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('[data-preview-counter]').textContent === '2 / 3');
    await page.keyboard.press('ArrowLeft');
    await gallery.locator('pre').waitFor();
    assert.equal(await gallery.locator('h2').textContent(), '交付安排.csv');
    assert.equal(await gallery.locator('pre').count(), 1, 'Rapid gallery navigation keeps only the last preview');
    await page.locator('[data-preview-open]').click();
    await page.waitForFunction(() => nativeOpens.length === 2);
    assert.equal(await page.locator('.file-preview').isVisible(), true);
    await page.evaluate(() => window.failNativeOpen = true);
    await page.locator('[data-preview-open]').click();
    await page.getByText('附件打开失败：未安装关联应用', {exact:true}).waitFor();
    assert.equal(await page.locator('.file-preview').isVisible(), true);
    await page.evaluate(() => window.failNativeOpen = false);
    await page.locator('.file-preview [data-preview-download]').click();
    assert.equal(await page.evaluate(() => nativeDownloads.length), 1);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.matches('#reading-content [data-preview-attachment]'));
    await row.hover();
    await page.locator('.attachments .attachment-save-action').first().click();
    await page.waitForFunction(() => nativeDownloads.length === 2);
    assert.equal(await row.locator('.file-saved').count(), 0, 'Canceled saves have no success mark');
    assert.deepEqual(await row.locator('.attachment-save-action').evaluate(el => {
      const width = el.offsetWidth;
      mailaiMotion.savedFile(el);
      const mark = el.querySelector('path.file-saved');
      return [!!mark, getComputedStyle(mark.nextElementSibling).opacity, el.offsetWidth === width];
    }), [true, '0', true]);
    await page.waitForFunction(() => !document.querySelector('.file-saved'));
    await page.evaluate(() => window.holdNativeOpen = true);
    await page.locator('.attachment').first().click();
    await page.waitForFunction(() => !!window.releaseNativeOpen);
    await page.locator('.attachment').first().click();
    assert.equal(await page.evaluate(() => nativeOpens.length), 4, 'Repeated clicks must not launch duplicate applications');
    await page.evaluate(() => {window.holdNativeOpen = false; window.releaseNativeOpen();});
    await page.locator('#btn-attachments').click();
    await page.locator('.attachment-open').first().waitFor();
    await page.locator('.attachment-open').first().click();
    await page.waitForFunction(() => nativeOpens.length === 5);
    await page.locator('#attachment-grid .attachment-preview-action').first().click();
    await page.locator('.file-preview pre').waitFor();
    assert.equal(await page.locator('#attachment-center .file-preview[data-edit-panel]').count(), 1);
    assert.equal(await page.locator('dialog:modal').count(), 0);
    await page.keyboard.press('Escape');
    await gallery.waitFor({state:'hidden'});
    await page.evaluate(() => {closeAttachmentCenter(); return openCompose({to_addr:'test@example.test',subject:'附件打开测试'});});
    await page.locator('#compose-to').fill('first@example.test, second@example.test');
    await page.locator('#compose-subject').focus();
    const firstChip = page.locator('.productivity-recipient-list [data-recipient-index="0"]').first();
    await firstChip.focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#compose-to').inputValue(), 'second@example.test');
    assert(await firstChip.evaluate(el => el === document.activeElement));
    await page.locator('#compose-attachments-input').setInputFiles([
      {name:'本地附件.txt',mimeType:'text/plain',buffer:Buffer.from('原始附件内容')},
      {name:'下一份.txt',mimeType:'text/plain',buffer:Buffer.from('第二份附件内容')},
    ]);
    await page.locator('[data-open-compose-attachment="0"]').click();
    await page.waitForFunction(() => nativeOpens.length === 6);
    const draftRef = await page.evaluate(() => nativeOpens.at(-1));
    assert.equal(draftRef[2], originalAccount); assert.equal(draftRef[3], 'draft');
    await page.locator('[data-preview-compose-attachment="0"]').click();
    await page.locator('.file-preview pre').waitFor();
    assert.equal(await page.locator('#compose-modal .file-preview[data-edit-panel]').count(), 1);
    assert.equal(await page.locator('dialog:modal').count(), 0);
    assert.equal(await page.locator('.file-preview pre').textContent(), '原始附件内容');
    await gallery.locator('[data-preview-next]').click();
    await gallery.getByText('第二份附件内容', {exact:true}).waitFor();
    assert.equal(await gallery.locator('[data-preview-counter]').textContent(), '2 / 2');
    assert.equal(await page.evaluate(() => nativeOpens.length), 6, 'Stepping through draft previews must not launch native applications');
    await page.setViewportSize({width:390,height:844});
    assert(await page.locator('.file-preview').evaluate(n => n.scrollWidth <= n.clientWidth + 1));
    await page.screenshot({path:'build/attachment-open-preview-mobile.png'});
    await page.keyboard.press('Escape');
    await page.evaluate(() => {clearTimeout(draftSaveTimer); draftSession.canceled = true; closeCompose();});
    await page.setViewportSize({width:1440,height:1000});
    await page.route('**/api/mail/sent/901*', route => route.fulfill({json:{id:901,status:'sent',subject:'已发送附件',to_addr:'test@example.test',attachments:[{filename:'发送.txt',size:3}]}}));
    await page.evaluate(() => {
      specialMailbox = 'sent';
      sentMessages = [{id:901,status:'sent',subject:'已发送附件',to_addr:'test@example.test',attachments:[{filename:'发送.txt',size:3}]}];
      selectSpecialMessage(901);
    });
    await page.locator('.special-mail-attachment-item').click();
    await page.waitForFunction(() => nativeOpens.length === 7);
    assert.deepEqual(await page.evaluate(() => nativeOpens.at(-1)), [901,0,originalAccount,'sent']);
    // An explicit account on an attachment always wins over the current mailbox.
    await page.evaluate(() => {
      const link = document.createElement('a'); link.href = '/api/drafts/11/attachments/2?mailai_account=original-mailbox';
      link.download = 'account.txt'; document.body.append(link); link.click(); link.remove();
    });
    await page.waitForFunction(() => nativeOpens.length === 8);
    assert.deepEqual(await page.evaluate(() => nativeOpens.at(-1)), [11,2,'original-mailbox','draft']);
    await page.evaluate(async () => {delete window.pywebview; await selectEmail(1);});
    const [download] = await Promise.all([page.waitForEvent('download'),page.locator('.attachment').first().click()]);
    assert.equal(download.suggestedFilename(), '交付安排.csv');
    assert.equal(await page.locator('.file-preview').isVisible(), false);
    await row.hover();
    await page.locator('.attachments .attachment-preview-action').first().click();
    await page.locator('.file-preview pre').waitFor();
    assert.deepEqual(errors, []);
    console.log('PASS open/eye/download separation, native errors, duplicate click protection, compose/sent sources, account retention, mobile dialog and browser download fallback');
  } finally {await browser.close();}
})().catch(error => {console.error(error);process.exitCode = 1;});
