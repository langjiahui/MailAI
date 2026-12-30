// Runs inside the isolated compose fixture. No model or delivery service is used.
const assert = require('node:assert/strict');

module.exports = async function checkComposeSelection(page) {
  await page.setViewportSize({width:1512,height:875});
  const message = page.locator('#compose-message');
  const panel = page.locator('#compose-ai-panel');
  const view = page.locator('#compose-selection');
  const action = name => view.locator('[data-rewrite="'+name+'"]');
  const calls = [];
  let fail = true, release;
  const pending = new Promise(resolve => {release = resolve;});
  await page.route('**/api/mail/compose/assist', async route => {
    const data = route.request().postDataJSON();
    calls.push(data);
    if (fail) return route.fulfill({status:503,json:{detail:'测试连接中断'}});
    if (data.operation === 'shorten') await pending;
    await route.fulfill({json:{content:data.operation === 'translate_en' ? 'Hello' : '您好'}});
  });
  const select = async () => {
    await message.evaluate(el => {
      const text = el.querySelector('b').firstChild;
      el.focus();
      getSelection().setBaseAndExtent(text,0,text,2);
    });
    await action('polish').waitFor();
  };
  await page.evaluate(() => toggleComposeAiPanel(false));
  await message.evaluate(el => {
    el.innerHTML = '<b>你好</b>，请核对报价。';
    el.dispatchEvent(new Event('input',{bubbles:true}));
  });
  const before = await message.innerHTML();
  await select();
  assert.equal(calls.length,0);
  await action('polish').click();
  await action('retry').waitFor();
  assert.equal(await page.locator('dialog[open],#connection-recovery:visible').count(),0);
  assert.equal(await panel.isVisible(),false);
  assert.equal(calls[0].body_text,'你好');
  assert.equal(calls[0].recipients,undefined);
  assert.equal(await message.innerHTML(),before);
  fail = false;
  await action('retry').click();
  await action('apply').waitFor();
  assert.deepEqual(calls[0],calls[1]);
  assert.equal(await view.locator('mark').textContent(),'您');
  assert.equal(await message.innerHTML(),before);
  await action('apply').click();
  assert.equal(await message.innerText(),'您好，请核对报价。');
  await action('undo').click();
  assert.equal(await message.innerHTML(),before);

  await select();
  await action('language').click();
  await action('translate_en').click();
  await action('apply').waitFor();
  assert.equal(calls.at(-1).operation,'translate_en');
  await action('adjust').click();
  await view.locator('textarea').fill('请更简练');
  await action('refine').click();
  await action('apply').waitFor();
  assert.equal(calls.at(-1).body_text,'Hello');
  assert.match(calls.at(-1).user_instruction,/请更简练/);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(240);
  assert.equal(await view.isVisible(),false);
  assert.equal(await panel.isVisible(),false);
  assert.equal(await page.evaluate(()=>getSelection().toString()),'你好');
  assert.equal(await message.innerHTML(),before);

  await page.evaluate(() => {getSelection().removeAllRanges(); toggleComposeAiPanel(true);});
  await page.locator('#compose-ai-instruction').fill('保留原本的写作要求');
  await select();
  await action('formal').click();
  await action('adjust').click();
  assert.equal(await page.locator('#btn-ai-generate').isVisible(),false);
  await action('cancel').click();
  assert.equal(await panel.isVisible(),true);
  assert.equal(await page.locator('#compose-ai-instruction').inputValue(),'保留原本的写作要求');
  assert.equal(await page.locator('dialog[open]').count(),0);

  await page.evaluate(() => {getSelection().removeAllRanges(); toggleComposeAiPanel(false);});
  await page.setViewportSize({width:1024,height:568});
  await page.evaluate(() => {
    document.body.style.zoom = '1.25';
    document.documentElement.style.setProperty('--fz','1.25');
  });
  await select();
  await action('shorten').click();
  await action('cancel').waitFor();
  await page.waitForFunction(() => document.querySelector('#compose-selection').dataset.phase === 'pending');
  assert.equal(await view.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight;
  }),true);
  await page.keyboard.press('Escape');
  release();
  await page.waitForTimeout(250);
  assert.equal(await message.innerHTML(),before);
  assert.equal(await view.isVisible(),false);
};
