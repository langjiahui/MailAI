// Isolated fixture only: never use a real mailbox or model.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const checkComposer=require('./helpers/assistant-composer.cjs');
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto('http://127.0.0.1:18795/');
    await page.waitForSelector('#email-list .email-item');
    assert.ok((await page.evaluate(()=>api('/api/system/config'))).accounts.every(a=>a.user.endsWith('@example.test')));
    assert.equal(await page.evaluate(()=>document.documentElement.classList.contains('desktop-native-window')),false,'Browser layout must not pretend to be a native window');
    assert.equal(await page.locator('.topbar').evaluate(n=>getComputedStyle(n).borderWidth),'0px','Browser uses the same integrated header');
    assert.ok(await page.locator('.topbar .logo').isVisible(),'Browser header shows the brand mark without native traffic lights');
    await page.locator('#email-list .email-item').first().click();
    await page.locator('#assistant-orb').click();
    await page.locator('.assistant-welcome').waitFor();
    assert.equal(await page.locator('#assistant-quick button').count(),4);
    assert(await page.locator('#assistant-quick').isHidden());
    await page.locator('.assistant-examples summary').click();
    assert(await page.locator('#assistant-quick').isVisible());
    assert(await page.locator('#assistant-quick button').evaluateAll(nodes=>nodes.every(n=>{
      const css=getComputedStyle(n);
      return parseFloat(css.borderTopWidth)>0 && css.borderTopColor!=='transparent' && css.borderTopColor!==css.backgroundColor;
    })), 'Each shortcut has a visible resting boundary');
    await page.screenshot({path:path.join(__dirname,'../build/composer-welcome.png')});
    let sentQuestion;
    await page.route('**/api/assistant/ask-stream',async route=>{
      sentQuestion=route.request().postDataJSON().question;
      await route.fulfill({contentType:'application/x-ndjson',body:[
        {type:'meta',conversation_id:17},{type:'sources',sources:[]},
        {type:'delta',content:'这周有两项需要关注：\n\n1. 确认采购合同的交付日期。\n2. 周五前反馈项目排期。\n\n可以先确认交期，再安排项目评审。'},
        {type:'done'}].map(e=>JSON.stringify(e)).join('\n')+'\n'});
    });
    await page.locator('[data-assistant-question="总结最近的重要邮件"]').click();
    await page.waitForFunction(()=>!document.getElementById('assistant-send').disabled);
    assert.equal(sentQuestion,'总结最近的重要邮件','Send the question, not the icon/card description');
    assert.equal(await page.locator('#assistant-quick').count(),0);
    assert.equal(await page.locator('.assistant-welcome').count(),0);
    await page.locator('#assistant-close').click();await page.locator('#assistant-orb').click();
    await page.waitForFunction(()=>document.getElementById('assistant-panel').classList.contains('layout-stable'));
    assert.equal(await page.locator('#assistant-panel').evaluate(n=>getComputedStyle(n,'::before').content),'none');
    const seam=await page.locator('#assistant-dock-divider').evaluate(n=>{
      const s=getComputedStyle(n,'::before'); return {background:s.maskImage,pointerEvents:s.pointerEvents};
    });
    assert.match(seam.background,/linear-gradient/,'Docked assistant has one fading workspace separator');
    assert.equal(seam.pointerEvents,'none','The separator must never intercept interactions');
    assert.equal(await page.locator('#assistant-quick').count(),0,'Reopening an existing chat must not restore examples');
    await page.evaluate(()=>{document.getElementById('assistant-scope').value='selected';updateAssistantScopeControl();});
    const card=page.locator('.assistant-composer');
    assert.equal(await card.locator('#assistant-scope-picker').count(),1);
    assert.equal(await card.locator('#assistant-add-image').count(),1);
    await page.screenshot({path:path.join(__dirname,'../build/composer-conversation.png')});
    await page.locator('#assistant-scope-picker summary').click();
    await page.locator('[data-assistant-scope="account"]').click();
    assert.equal(await page.locator('#assistant-scope-clear').isVisible(),false);
    await checkComposer(page);
    const question='请继续帮我核对项目安排。'.repeat(150);
    await page.locator('#assistant-input').fill(question);
    for(const width of [1440,1024,760,390]){
      await page.setViewportSize({width,height:1000});
      await page.waitForTimeout(250);
      const metrics=await page.locator('#assistant-send').boundingBox();
      assert.ok(Math.abs(metrics.width-metrics.height)<1);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      assert.ok(await page.locator('#assistant-input').evaluate(n=>n.scrollHeight>n.clientHeight));
      await checkComposer(page,{long:true});
      assert.equal(await page.locator('#assistant-input').inputValue(),question);
    }
    await page.setViewportSize({width:1440,height:1000});
    await page.locator('#assistant-input').fill('');
    await page.locator('#assistant-new').click();
    assert.equal(await page.locator('#assistant-quick button').count(),4);
    await page.route('**/api/assistant/conversations/17',route=>route.fulfill({json:{messages:[{role:'user',content:'之前的问题'},{role:'assistant',content:'之前的回复'}]}}));
    await page.evaluate(()=>loadAssistantConversation(17));
    assert.equal(await page.locator('#assistant-quick').count(),0,'History replaces the welcome');
    await page.locator('#assistant-overflow').click();await page.locator('[data-secretary-view="briefing"]').click();
    assert.equal(await card.isVisible(),false);
    await page.locator('#assistant-overflow').click();await page.locator('[data-secretary-view="chat"]').click();
    assert.ok(await card.isVisible());
    await page.evaluate(()=>appendAssistantMessage('assistant','这封邮件需要核对交期。',[{id:1,subject:'项目安排',from_addr:'colleague@example.test'}]));
    for(const theme of ['light','dark']) {
      const surfaces=await page.evaluate(theme=>{
        document.documentElement.dataset.theme=theme;
        const panel=document.getElementById('assistant-panel');
        const answer=panel.querySelector('.assistant-message.bot:last-child .assistant-bubble');
        const sources=answer.querySelector('.assistant-sources');
        const tabs=panel.querySelector('.secretary-tabs');
        return {answerBorder:getComputedStyle(answer).borderWidth,answerBackground:getComputedStyle(answer).backgroundColor,
          sourceBorders:getComputedStyle(sources).borderWidth,sourceBackground:getComputedStyle(sources).backgroundColor,
          sourceShadow:getComputedStyle(sources).boxShadow,sourceOpen:sources.open,
          tabMarker:getComputedStyle(tabs,'::before').content,overflow:panel.scrollWidth>panel.clientWidth};
      },theme);
      assert.equal(surfaces.answerBorder,'0px',`${theme}: answer reads as content, not a card`);
      assert.equal(surfaces.answerBackground,'rgba(0, 0, 0, 0)');
      assert.equal(surfaces.sourceBorders,'0px',`${theme}: references have no nested frame or separator`);
      assert.equal(surfaces.sourceBackground,'rgba(0, 0, 0, 0)');
      assert.equal(surfaces.sourceShadow,'none');
      assert.equal(surfaces.sourceOpen,false,'References start collapsed and leave room for the answer');
      assert.equal(surfaces.tabMarker,'none',`${theme}: no sliding pill behind the tabs`);
      assert.equal(surfaces.overflow,false);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS: welcome-only prompts, exact quick question, reopen/history/new chat, integrated scope, long input, four widths, briefing isolation, no JS errors');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
