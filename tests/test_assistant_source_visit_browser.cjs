// Run only against tests/workspace_preview.py.
const assert=require('node:assert/strict');
(async()=>{
 const engine=process.env.MAILAI_BROWSER||'chromium';
 const browser=await require('playwright')[engine].launch();
 try{
  const p=await browser.newPage({viewport:{width:1440,height:990},reducedMotion:engine==='webkit'?'reduce':'no-preference'});
  const errors=[],writes=[];
  p.setDefaultTimeout(7000);
  p.on('pageerror',e=>errors.push(e.message));
  p.on('request',r=>{if(/actions\/(execute|confirm)$|mail-plans\/[^/]+$/.test(r.url())&&r.method()==='POST')writes.push(r.url());});
  await p.addInitScript(()=>localStorage.setItem('mailai.onboarding.v2',JSON.stringify({deferred:true,mailboxDone:true,aiDone:true})));
  await p.route('**/api/assistant/runs',route=>route.fulfill({json:[]}));
  await p.goto(process.env.MAILAI_FIXTURE_URL||'http://127.0.0.1:19943');
  await p.locator('#app-preloader').waitFor({state:'detached'});
  assert(await p.evaluate(()=>_systemConfig.accounts.every(a=>a.user.endsWith('@example.test'))));
  await p.evaluate(async user=>{
    await openAccountMailbox(_systemConfig.accounts.find(a=>a.user===user).id,'inbox');
    Object.assign(_systemConfig.model,{available:true,verified:true});openAssistant();
  },engine==='webkit'?'personal@example.test':'work@example.test');
  await p.waitForFunction(()=>assistantHistoryLoaded);
  await p.evaluate(()=>{
    resetAssistantConversation();
    assistantPinnedScope=[2];
    appendAssistantMessage('assistant','请协助确认本次采购合同的交付时间 [email_id:1]',[{id:1,subject:'采购合同'}]);
    document.querySelector('#assistant-input').value='保留草稿';
  });
  for(const width of [1920,1440,1100,390]){
    await p.setViewportSize({width,height:850});
    await p.waitForTimeout(350);
    await p.locator('.assistant-source-link').first().click();
    await p.waitForFunction(()=>selectedEmailDetail?.id===1&&CSS.highlights.has('mailai-evidence'));
    await p.waitForTimeout(300);
    assert(await p.evaluate(w=>{
      const panel=document.querySelector('#assistant-panel').getBoundingClientRect();
      const pane=document.querySelector('.reading-pane').getBoundingClientRect();
      return (w<1024?panel.width===0:panel.width>=300&&panel.left>=pane.right-1)&&
        (w!==1440||document.querySelector('#mailbox-rail').offsetWidth<80)&&assistantPinnedScope[0]===2;
    },width));
    await p.locator('.source-return button').click();
    await p.waitForFunction(()=>!document.body.matches('.source-reading')&&!selectedEmailDetail);
    assert.equal(await p.inputValue('#assistant-input'),'保留草稿');
  }
  await p.setViewportSize({width:1440,height:920});
  await p.evaluate(()=>{
    resetAssistantConversation();
    const rows=Array.from({length:12},(_,i)=>({id:i+1,subject:'项目邮件 '+(i+1),
      from_name:'项目同事',from_addr:'colleague@example.test',date:'2026-12-29'}));
    appendAssistantMessage('assistant','请核对项目安排。\n\n'.repeat(12)+'交付安排 [email_id:1]',rows);
  });
  const fold=p.locator('details.assistant-sources');
  await fold.locator('summary').click();
  await fold.locator('.assistant-source-list').waitFor();
  await p.waitForFunction(()=>{
    const viewport=document.getElementById('assistant-messages').getBoundingClientRect();
    const fold=document.querySelector('details.assistant-sources');
    return fold.querySelector('summary').getBoundingClientRect().top>=viewport.top &&
      fold.querySelector('.assistant-source-list > :nth-child(3)').getBoundingClientRect().bottom<=viewport.bottom;
  });
  assert(await fold.evaluate(n=>{
    const list=n.querySelector('.assistant-source-list');
    const label=getComputedStyle(n.querySelector('summary [data-i18n]'));
    return list.childElementCount===12 && list.scrollHeight<=list.clientHeight+1 &&
      getComputedStyle(list).overflowY==='visible' && label.userSelect==='none' &&
      (!CSS.supports('-webkit-user-select:none') || label.webkitUserSelect==='none');
  }),'Sources share the conversation scroll and a drag on their control cannot select the gap');
  assert(await p.locator('.assistant-answer p').first().evaluate(n=>{
    const range=document.createRange();range.selectNodeContents(n);
    const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
    const text=selection.toString();selection.removeAllRanges();return text.includes('请核对项目安排');
  }),'Answer text remains selectable');
  await fold.locator('.assistant-source-list button').last().scrollIntoViewIfNeeded();
  await fold.locator('summary').click();
  await p.waitForFunction(()=>!document.querySelector('details.assistant-sources').open);
  await p.evaluate(()=>{
    resetAssistantConversation();
    appendAssistantMessage('assistant','核对项目。\n\n'.repeat(45)+'交付安排 [email_id:1]\n\n'+'后续。\n\n'.repeat(45),[{id:1,subject:'合同'}]);
  });
  await p.waitForTimeout(400);
  await p.locator('.assistant-source-link').first().evaluate(el=>el.scrollIntoView({block:'center'}));
  const top=await p.locator('#assistant-messages').evaluate(n=>n.scrollTop);
  assert(top>0);
  await p.locator('.assistant-source-link').first().click();
  await p.locator('.source-return button').click();
  await p.waitForTimeout(500);
  assert(Math.abs(await p.locator('#assistant-messages').evaluate(n=>n.scrollTop)-top)<3);
  await p.evaluate(()=>goToAssistantEmail(1,{index:0}));
  await p.locator('dialog.file-preview[open]').waitFor();
  await p.keyboard.press('Escape');
  await p.locator('.source-return button').click();
  await p.locator('#assistant-overflow').click();
  await p.locator('[data-command="assistant-layout"]').click();
  await p.locator('#assistant-layout-menu [data-layout=focus]').click();
  assert(await p.locator('.list-pane').isHidden());
  await p.locator('.assistant-source-link').first().click();
  await p.locator('.source-return button').waitFor();
  assert(await p.locator('.reading-pane').isVisible());
  await p.locator('.source-return button').click();
  await p.locator('body.assistant-focus').waitFor();
  assert(await p.locator('.reading-pane').isHidden() && await p.locator('.list-pane').isHidden());
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
  console.log('PASS',engine,'source layout, highlight, context, return, attachment preview');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
