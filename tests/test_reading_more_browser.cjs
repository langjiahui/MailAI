// Isolated workspace: menu geometry, inherited toolbar styles and keyboard use.
const assert = require('node:assert/strict');
const {chromium, webkit} = require('playwright');
async function checkReadingFiles(page) {
  await page.setViewportSize({width:1440,height:900});
  await page.evaluate(async () => { setI18nLanguage('en'); await selectEmail(1,{forceFresh:true}); });
  const control=page.locator('.reading-attachment-toggle');
  const rows=page.locator('#reading-files .attachment-row');
  const first=rows.first().locator('a.attachment');
  await first.waitFor();
  assert.equal(await rows.count(),3);
  assert.equal(await control.isVisible(),false,'A single row keeps all three files directly actionable');
  assert.equal(await rows.evaluateAll(items=>new Set(items.map(row=>row.offsetTop)).size),1);
  const original=await first.elementHandle();
  await page.setViewportSize({width:1366,height:768});
  await page.evaluate(()=>{setI18nLanguage('zh-CN');openAssistant();});
  await page.locator('.reading-more-panel [data-summary-toggle]').waitFor({state:'attached'});
  await control.waitFor();
  assert.equal(await control.getAttribute('aria-expanded'),'false');
  assert.equal(await first.isVisible(),false);
  assert.match(await control.innerText(),/3 个附件/);
  assert(await page.locator('.reading-more-panel [data-edit-mail-tags]').count());
  await control.focus();
  await page.keyboard.press('Enter');
  // macOS WebKit uses Option+Tab for keyboard traversal of links.
  await page.keyboard.press(process.env.MAILAI_BROWSER==='webkit' && process.platform==='darwin' ? 'Alt+Tab' : 'Tab');
  assert(await first.evaluate((a,original)=>a===original && a===document.activeElement,original));
  await page.keyboard.press('Escape');
  assert(await control.evaluate(n=>n===document.activeElement && n.getAttribute('aria-expanded')==='false'));
  await page.evaluate(()=>{applyTheme('dark');setI18nLanguage('en');});
  assert.match(await control.innerText(),/3 attachments/);
  assert.match(await control.innerText(),/Show all/);
  await page.evaluate(()=>mailaiSourceVisit.open(1,{index:0}));
  await rows.last().waitFor();
  assert.equal(await control.getAttribute('aria-expanded'),'true','An assistant citation reveals the target file');
  await page.locator('.file-preview pre').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.file-preview').waitFor({state:'hidden'});
  await page.evaluate(()=>{mailaiSourceVisit.finish();closeAssistant();setI18nLanguage('zh-CN');applyTheme('light');});
}
(async () => {
  const browser = await (process.env.MAILAI_BROWSER === 'webkit' ? webkit : chromium).launch();
  try {
    const page = await browser.newPage({viewport:{width:1920,height:900},reducedMotion:'reduce'}), errors=[];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem('mailai.onboarding.v2',JSON.stringify({mailboxDone:true,aiDone:true,deferred:true})));
    await page.goto(process.env.MAILAI_TEST_URL || 'http://127.0.0.1:18795/?shell=macos');
    await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.evaluate(async () => { await initialLoad; setI18nLanguage('zh-CN'); });
    await page.locator('.email-item[data-id="3"]').first().click();
    const trigger = page.locator('.reading-more-actions>summary'), panel = page.locator('.reading-more-panel');
    await trigger.waitFor();
    await page.setViewportSize({width:390,height:700});
    const summary = panel.locator('[data-summary-toggle]');
    await summary.waitFor({state:'attached'});
    const compact = await page.locator('.reading-header').evaluate(node => {
      const controls = node.querySelectorAll('[data-mail-action="reply"],[data-reading-action="ask"],.reading-more-actions>summary');
      const center = [...controls].map(control => {
        const rect = control.getBoundingClientRect();
        return rect.top + rect.height / 2;
      });
      return {center, bodyTop:document.querySelector('.email-body').getBoundingClientRect().top};
    });
    assert(Math.max(...compact.center) - Math.min(...compact.center) < 5, JSON.stringify(compact));
    assert(compact.bodyTop < 490, 'Ordinary mail shows several lines of body text in a 390 × 700 window');
    await trigger.click();
    await summary.click();
    assert.equal(await summary.getAttribute('aria-expanded'),'true');
    assert(await trigger.evaluate(n=>document.activeElement===n));
    await trigger.click();
    await summary.click();
    for (const language of ['zh-CN','en']) {
      await page.evaluate(language => setI18nLanguage(language), language);
      for (const mode of ['light','dark']) for (const theme of ['', 'theme_monochrome','theme_baowu']) for (const width of [390,900,1920]) {
        await page.setViewportSize({width,height:width===1920?900:600});
        await page.evaluate(({mode,theme}) => { document.documentElement.dataset.theme=mode; if(theme)document.documentElement.dataset.rewardTheme=theme;else delete document.documentElement.dataset.rewardTheme; }, {mode,theme});
        await trigger.focus(); await page.keyboard.press('ArrowDown');
        await panel.waitFor({state:'visible'});
        const result = await panel.evaluate(n => {
          const rect=n.getBoundingClientRect(), buttons=[...n.querySelectorAll('button')];
          const sections=[...n.children].filter(section=>section.getClientRects().length);
          return {left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom,width:innerWidth,height:innerHeight,
            rowHeight:matchMedia('(max-width:760px), (pointer:coarse)').matches ? 44 : 32,
            rows:buttons.map(b=>({text:b.textContent.trim(),width:b.offsetWidth,height:b.offsetHeight,minHeight:getComputedStyle(b).minHeight,border:getComputedStyle(b).borderWidth})),
            lines:sections.map(section=>{
              const divider=getComputedStyle(section,'::before');
              return {content:divider.content,height:divider.height,fill:divider.backgroundImage};
            }),
            focus:document.activeElement===buttons[0]};
        });
        const context=JSON.stringify({language,mode,theme,width,result});
        assert(result.left>=11&&result.right<=result.width-11&&result.top>=11&&result.bottom<=result.height-11,context);
        assert(result.focus,context);
        assert(result.rows.every(r=>r.height>=result.rowHeight&&r.minHeight===`${result.rowHeight}px`&&r.width===result.rows[0].width&&r.border==='0px'),context);
        assert.equal(result.lines[0].content,'none',context);
        assert(result.lines.slice(1).every(line=>line.height==='1px'&&line.fill.startsWith('linear-gradient(')),context);
        await page.keyboard.press('End');
        assert(await page.locator('[data-reading-action="delete-current"]').evaluate(n=>document.activeElement===n),'End reaches the scrollable last row');
        assert(await page.locator('[data-reading-action="delete-current"]').evaluate(n=>{const r=n.getBoundingClientRect();return n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}),'Last row can be reached and clicked');
        await page.keyboard.press('Home'); await page.keyboard.press('ArrowUp');
        assert(await page.locator('[data-reading-action="delete-current"]').evaluate(n=>document.activeElement===n),'Arrow keys wrap without escaping the disclosure');
        await page.keyboard.press('Escape'); assert(!(await panel.isVisible())); assert(await trigger.evaluate(n=>document.activeElement===n));
      }
    }
    await page.setViewportSize({width:1440,height:876});
    await page.evaluate(() => {
      setI18nLanguage('zh-CN');
      document.documentElement.dataset.theme='light';
      delete document.documentElement.dataset.rewardTheme;
    });
    await trigger.focus(); await page.keyboard.press('ArrowDown');
    const desktopActions=(await panel.locator('button').allTextContents()).map(label=>label.trim());
    assert.deepEqual(desktopActions,[
      '收藏','加入待办','稍后提醒','往来','总结邮件','识别邮件图片','打印邮件','分享邮件','确认无风险','报告风险','删除邮件',
    ]);
    assert(await panel.evaluate(n=>n.scrollHeight<=n.clientHeight && n.offsetHeight<=400),'All actions including toolbar overflow fit the desktop disclosure');
    await page.keyboard.press('Escape');
    // A new dock width and its overflow set must appear in the same frame.
    for(const open of [true,false]){
      const frames=await page.evaluate(async open=>{
        const ask=document.querySelector('.reading-actions [data-reading-action="ask"]');
        if(open)openAssistantForEmail(selectedEmailDetail);else await closeAssistant();
        const xs=[];
        for(let i=0;i<4;i++){
          await new Promise(requestAnimationFrame);
          xs.push(Math.round(ask.getBoundingClientRect().x));
        }
        return xs;
      },open);
      assert.equal(new Set(frames).size,1,'Toolbar moved after dock layout '+JSON.stringify({open,frames}));
    }
    // Keep an open disclosure usable as overflow actions move during resize/zoom.
    await page.setViewportSize({width:1920,height:900}); await trigger.click();
    await page.setViewportSize({width:390,height:600});
    await page.evaluate(()=>{document.body.style.zoom='1.3';positionReadingMorePanel(document.querySelector('.reading-more-actions'));});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    // A trigger that moved outside the viewport closes its disclosure. Scroll
    // it into view and reopen, as a user would after resizing a short window.
    await trigger.scrollIntoViewIfNeeded();
    if (!(await panel.isVisible())) { await trigger.focus(); await page.keyboard.press('ArrowDown'); }
    await page.waitForFunction(()=>{const r=document.querySelector('.reading-more-panel').getBoundingClientRect();return r.left>=11&&r.right<=innerWidth-11&&r.top>=11&&r.bottom<=innerHeight-11;});
    const rect=await panel.boundingBox();assert(rect.x>=11&&rect.x+rect.width<=379&&rect.y>=11&&rect.y+rect.height<=589,JSON.stringify(rect));
    await page.keyboard.press('Escape');
    await page.evaluate(()=>{document.body.style.zoom='';setI18nLanguage('zh-CN');document.documentElement.dataset.theme='light';delete document.documentElement.dataset.rewardTheme;});
    await page.setViewportSize({width:1920,height:900});await trigger.click();
    await page.locator('#global-search').focus();assert(!(await panel.isVisible()),'Tab/focus leaving the disclosure dismisses it');
    await trigger.click();await page.locator('.reading-subject').click();assert(!(await panel.isVisible()),'Outside click dismisses it');
    await trigger.click();await panel.locator('[data-reading-action="remind"]').click();assert(!(await panel.isVisible()));
    await page.locator('#task-planner').waitFor({state:'visible'});
    await page.locator('#task-planner [data-plan-close]').first().click();
    await trigger.click();
    await page.locator('.email-item').nth(1).click();
    assert(!(await panel.isVisible()),'Switching messages discards the old disclosure');
    await trigger.click();
    const first=panel.locator('button').first();
    assert(await first.evaluate(n=>{const p=n.closest('.reading-more-panel');return n.getBoundingClientRect().top-p.getBoundingClientRect().top<10;}),'No phantom group spacing precedes the first item');
    await first.evaluate(n=>n.disabled=true);await trigger.focus();await page.keyboard.press('Home');
    assert(!(await first.evaluate(n=>document.activeElement===n)),'Keyboard navigation skips disabled actions');
    await first.evaluate(n=>n.disabled=false);
    await page.keyboard.press('Escape');
    await checkReadingFiles(page);
    await page.setViewportSize({width:390,height:700});
    await page.route(/\/api\/emails\/3$/, async route => {
      const received = await route.fetch();
      await route.fulfill({json:{...await received.json(), verdict:'phishing',score:91,processing_complete:1,reviewed:false,feedback:'',
        attachments:[{name:'project.xlsx',size:10}],attachment_analysis:[{name:'project.xlsx',real_type:'ZIP'}]}});
    });
    await page.evaluate(()=>selectEmail(3,{forceFresh:true}));
    const warning = page.locator('.phishing-alert-banner');
    await warning.waitFor({state:'visible'});
    assert(await warning.locator('.phishing-alert-copy small').isVisible(),'Narrow reading retains the high-risk warning and guidance');
    await warning.click();
    await page.locator('#security-analysis-panel').waitFor({state:'visible'});
    const security=page.locator('#security-analysis-panel');
    assert.equal(await security.getAttribute('data-view'),'detail');
    assert.match(await security.innerText(),/暂无检测结果/,'An absent macro result is not an all-clear');
    await page.keyboard.press('Escape');
    await security.waitFor({state:'hidden'});
    await page.evaluate(()=>{
      window.testOpens=[];
      window.pywebview={api:{
        open_attachment:async()=>{testOpens.push('file');return {ok:true}},
        download_attachment:async()=>{testOpens.push('save');return {ok:false,canceled:true}},
        open_external_url:async url=>{testOpens.push(new URL(url).host);return {ok:true}},
      }};
      const link=document.createElement('a');
      link.href='https://example.test/example';link.textContent='example.test';link.id='test-risk-link';
      document.querySelector('.body-section').append(link);
    });
    const dialog=page.locator('dialog.mail-security-confirm[open]');
    const opens=()=>page.evaluate(()=>window.testOpens);
    for(const [selector,expected] of [['#test-risk-link','example.test'],['#reading-files .attachment','file'],['#reading-files [data-preview-download]','save']]){
      const action=page.locator(selector);
      const before=await opens();
      await action.click();
      await dialog.waitFor();
      assert(await dialog.locator('[data-cancel]').evaluate(button=>document.activeElement===button));
      assert(await dialog.evaluate(node=>{
        const r=node.getBoundingClientRect(),style=getComputedStyle(node,'::backdrop');
        return r.left>=-1 && r.right<=innerWidth+1 && !String(style.backdropFilter).includes('blur');
      }));
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
      assert.deepEqual(await opens(),before);
      await action.evaluate(a=>{a.click();a.click()});
      assert.equal(await dialog.count(),1);
      await dialog.locator('[data-confirm]').click();
      await dialog.waitFor({state:'hidden'});
      await page.waitForFunction(n=>testOpens.length>n,before.length);
      assert.deepEqual(await opens(),[...before,expected]);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS reading More: 36 theme/language/width combinations, compact rows and faded dividers, desktop fit, zoom/resize, keyboard navigation and dismissal');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
