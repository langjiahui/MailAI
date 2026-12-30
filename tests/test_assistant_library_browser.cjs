// Run only against a disposable MAILAI_LIBRARY_FIXTURE=1 workspace preview.
const assert = require('node:assert/strict');
const {chromium,webkit} = require('playwright');

async function run(engine) {
  const browser = await engine.launch();
  const page = await browser.newPage({viewport:{width:1320,height:840},reducedMotion:'reduce'});
  const errors = [];
  const root = process.env.MAILAI_FIXTURE_URL || 'http://127.0.0.1:27951';
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(root));
  const get = sel=>page.locator(sel);
  const click = sel=>get(sel).first().click();
  const tools = '#assistant-library-tools';
  const input = get('#assistant-history-search');
  page.setDefaultTimeout(7000);
  page.on('pageerror',e=>errors.push(e.message));
  try{
    await page.addInitScript(()=>localStorage.setItem('mailai.onboarding.v2',JSON.stringify({deferred:true,mailboxDone:true,aiDone:true})));
    await page.goto(root);
    await get('#app-preloader').waitFor({state:'hidden'});
    await get('#email-list .email-item').first().waitFor();
    assert(await page.evaluate(()=>_systemConfig.accounts.every(a=>a.user.endsWith('@example.test'))));
    await page.evaluate(async()=>{
      const a=_systemConfig.accounts.find(a=>a.user==='work@example.test');
      await openAccountMailbox(a.id,'inbox');
      openAssistant();
    });
    await page.waitForFunction(()=>assistantHistoryLoaded);
    assert.equal(await get('#assistant-outcomes').count(),0);
    await click('#assistant-global-search');
    await input.fill('预算差异');
    await click('.xy-open[data-mid="2"]');
    await get('.xy-located mark.xy-current').first().waitFor();
    assert.deepEqual(await get('.xy-current').allTextContents(),['预算','差异']);
    await click('#assistant-match-nav button');
    assert.equal(await input.inputValue(),'预算差异');
    await input.fill('预算');
    await get('.xy-open[data-mid="2"] mark').filter({hasText:/^预算$/}).first().waitFor();
    await click('.xy-open[data-mid="2"]');
    await get('#assistant-match-nav small').filter({hasText:'1 / 2'}).waitFor();
    await click('#assistant-match-nav button[title="下一条匹配"]');
    assert.equal(await get('#assistant-match-nav small').innerText(),'2 / 2');
    assert(await get('mark.xy-current').evaluate(m=>{
      const r=m.getBoundingClientRect(),p=m.closest('#assistant-messages').getBoundingClientRect();
      return r.top>=p.top && r.bottom<=p.bottom;
    }));
    await click('#assistant-match-nav button');
    await input.fill('查看其他邮件');
    await get('.xy-more').waitFor();
    await click('.xy-more');
    await page.waitForFunction(()=>document.querySelectorAll('.xy-open').length>=55);
    await input.fill('交付文档.txt');
    const fromSearch=page.waitForEvent('download');
    await get('.xy-result').filter({has:get('.xy-open[data-mid="3"]')}).locator('.xy-download').click();
    assert.equal((await fromSearch).suggestedFilename(),'交付文档.txt');
    await click('.xy-open[data-mid="3"]');
    await get('.xy-file-entry .xy-current').waitFor();
    const sourceCard=get('.xy-file-entry').first();
    await sourceCard.locator('.skill-file-btn').click();
    await sourceCard.locator('.xy-preview pre').filter({hasText:'交付清单'}).waitFor();
    const download=page.waitForEvent('download');
    await sourceCard.locator('.xy-download').click();
    assert.equal((await download).suggestedFilename(),'交付文档.txt');
    await sourceCard.locator('[title="更多文件操作"]').click();
    const star = get('.xy-file-entry [data-keep=favorite]').first();
    await star.click();
    await get('.xy-file-entry .is-done').first().waitFor();
    await click('#assistant-overflow');
    await click('[data-library-open=favorite]');
    const fromFavorite=page.waitForEvent('download');
    await click('.xy-result .xy-download');
    assert.equal((await fromFavorite).suggestedFilename(),'交付文档.txt');
    await click('.xy-open');
    await get('.xy-text').filter({hasText:'交付清单'}).waitFor();
    await click('.xy-reader button[title="取消收藏"]');
    await click('.xy-reader button[title="确认移除副本"]');
    await get('.xy-empty').waitFor();
    await click(tools+' [data-scope=library]');
    const name = engine.name()+'交付记录';
    const project = engine.name()+'测试项目';
    for(const [i,v] of ['周四','周五'].entries()){
      const filename=name+i+'.txt';
      await get(tools+' input').setInputFiles({name:filename,mimeType:'text/plain',buffer:Buffer.from('交付日期\n'+v)});
      await get('.xy-open').filter({hasText:filename}).first().click();
      await click('.xy-reader [title="设置项目名称"]');
      await get('.xy-reader input').fill(project);
      await click('.xy-reader [title="保存"]');
      // The project selector is already mounted while the refreshed list loads.
      // Wait for the saved item to reappear in its project before counting rows.
      await get(tools+' select').waitFor();
      await get('.xy-open').filter({hasText:filename}).first().waitFor();
      assert.equal(await get(tools+' select').inputValue(),project);
    }
    assert.equal(await get('.xy-open').count(),2);
    await click('.xy-open');
    await click('.xy-reader [title="选择对比"]');
    await get('.xy-open').nth(1).click();
    await click('.xy-reader [title="与上一份对比"]');
    await get('.xy-diff').waitFor();
    assert.match(await get('.xy-diff').innerText(),/\+1\s+−1/);
    await click('.xy-diff button');
    await click(tools+' button[title^="引用本项目资料"]');
    assert.equal(await get('.xy-references button').count(),2);
    await page.evaluate(()=>Object.assign(_systemConfig.model,{available:true,verified:true}));
    await get('#assistant-input').fill('请整理成一份文档，生成 Word');
    const request = page.waitForRequest(r=>r.url().endsWith('/ask-stream'));
    await get('#assistant-input').press('Enter');
    const payload = (await request).postDataJSON();
    assert.equal(payload.library_refs.length,2);
    assert(!payload.question.includes('周四'));
    await get('.assistant-message.bot:last-of-type[data-message-id] .skill-file-btn').filter({hasText:'测试文件.docx'}).waitFor();
    await get('.xy-references').waitFor({state:'hidden'});
    const output=get('.xy-file-entry').filter({hasText:'测试文件.docx'}).last();
    await output.locator('.skill-file-btn').click();
    await output.locator('.xy-preview article').filter({hasText:'待核对'}).waitFor();
    await output.locator('.xy-preview button[title="收起预览"]').click();
    await click('#assistant-global-search');
    for(const width of [1440,950,390]){
      await page.setViewportSize({width,height:610});
      await page.evaluate(()=>{
        applyTheme('dark');document.documentElement.dataset.rewardTheme='theme_monochrome';
        const z=document.getElementById('font-size');z.value='1.25';z.onchange();updateAssistantPlacement();
      });
      await get('.xy-open').first().waitFor();
      assert(await get('#assistant-history-panel').evaluate(el=>[el,...el.querySelectorAll('#assistant-library-tools,#assistant-library-results')].every(x=>x.scrollWidth<=x.clientWidth+2)));
    }
    await page.keyboard.press('Escape');
    await get('#assistant-history-panel').waitFor({state:'hidden'});
    await page.evaluate(async()=>openAccountMailbox(_systemConfig.accounts.find(a=>a.user==='personal@example.test').id,'inbox'));
    assert.equal((await page.evaluate(()=>api('/api/assistant/library/search?scope=library'))).items.length,0);
    assert.deepEqual(errors,[]);
    console.log('PASS',engine.name(),'search, exact jumps, copies, projects, compare, document and mailbox isolation');
  }catch(e){
    console.error(await get('#assistant-panel').innerText().then(t=>t.slice(-400)).catch(()=>''));
    console.error(errors);throw e;
  }finally{await browser.close();}
}
(async()=>{for(const engine of [chromium,webkit])await run(engine);})().catch(e=>{console.error(e);process.exitCode=1;});
