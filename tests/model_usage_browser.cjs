const assert = require('node:assert/strict');
const {chromium} = require('playwright');
(async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1280,height:900}});
    const errors=[]; page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/api/system/model-usage*',r=>r.fulfill({json:{total:128600,input:100000,output:28600,calls:52,unreported:2,accounts:['work@example.test'],started_at:Date.now()/1000,rows:[{provider:'custom',endpoint:'https://example.test/v1/chat/completions',model:'mail-model',total:128600,input:100000,output:28600,calls:52,unreported:2}]}}));
    let reads=0;
    page.on('request',request=>{if(new URL(request.url()).pathname==='/api/system/model-usage') reads++;});
    await page.goto(process.env.MAILAI_FIXTURE_URL||'http://127.0.0.1:18795/');
    await page.locator('#app-preloader').waitFor({state:'detached',timeout:15000});
    await page.evaluate(()=>showSystemView('ai'));
    await page.waitForFunction(()=>document.querySelector('#model-usage-total').textContent.includes('K'));
    await page.locator('#model-usage-open').scrollIntoViewIfNeeded();
    await page.locator('#model-usage-open').click();
    await page.waitForFunction(()=>document.querySelector('#usage-body').textContent.includes('128,600'));
    assert.match(await page.locator('#usage-body').textContent(), /2 次未报告/);
    const beforeHide=reads;
    await page.evaluate(()=>mailaiEnergy.nativeVisibility(1,false));
    await page.waitForTimeout(3200);
    assert.equal(reads,beforeHide,'Native window hiding pauses usage polling while the dialog stays open');
    await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/api/system/model-usage')),
      page.evaluate(()=>{mailaiEnergy.nativeVisibility(2,true);mailaiEnergy.resume();}),
    ]);
    assert.equal(reads,beforeHide+1,'Resume catches up once');
    for (const theme of ['light','dark']) {
      await page.evaluate(t=>document.documentElement.dataset.theme=t,theme);
      await page.screenshot({path:`build/model-usage-${theme}.png`});
    }
    await page.setViewportSize({width:600,height:800});
    assert(await page.locator('#model-usage-dialog').evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
    await page.keyboard.press('Escape');
    await page.locator('#model-usage-dialog').waitFor({state:'hidden',timeout:1200});
    assert(!await page.locator('#model-usage-dialog').isVisible());
    assert.deepEqual(errors,[]);
    console.log('PASS usage dialog, totals, themes, narrow layout and keyboard dismissal');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
