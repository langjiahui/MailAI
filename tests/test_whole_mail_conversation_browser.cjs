// Isolated fixture only; model responses are stubbed and no real file is sent.
const assert=require('node:assert/strict'),fs=require('node:fs');const {chromium,webkit}=require('playwright');
const checkComposer=require('./helpers/assistant-composer.cjs');
(async()=>{for(const engine of [chromium,webkit]){const browser=await engine.launch();try{const p=await browser.newPage({viewport:{width:1512,height:1000},reducedMotion:'reduce'}),errors=[],sent=[];p.on('pageerror',e=>errors.push(e.message));await p.goto(process.env.MAILAI_TEST_URL||'http://127.0.0.1:18795');await p.locator('#app-preloader').waitFor({state:'hidden'});await p.evaluate(()=>{setI18nLanguage('zh-CN');return selectEmail(1)});await p.waitForFunction(()=>selectedEmailDetail?.id===1);await p.route('**/api/assistant/ask-stream',r=>{const request=r.request().postDataJSON();sent.push(request);return r.fulfill({contentType:'application/x-ndjson',body:[{type:'meta',conversation_id:901},{type:'sources',sources:[{id:1,subject:'采购合同交期确认'}]},{type:'materials',items:[{index:0,name:'项目说明.txt',status:'read',detail:'已提供全部可解码文字。'}]},{type:'delta',content:'请核对交付安排【附件1】。'},{type:'done'}].map(e=>JSON.stringify(e)+'\n').join('')});});
await require('./helpers/inbox-insights.cjs').checkHtml(p);
assert.equal(await p.locator('[data-assistant-attachments],[data-file-analyze]').count(),0);
assert.equal(await p.locator('.reading-actions [data-reading-action=summary]').count(),1,'Preserve the existing summarize action');
assert.equal(await p.locator('.reading-actions [data-summary-toggle]').count(),1,'Preserve the existing AI summary disclosure in the toolbar');
await p.locator('[data-reading-action=ask]').click();
await p.locator('.inbox-answer [data-inline=more]').waitFor();
assert.equal(await p.locator('#assistant-panel').isVisible(),false);
assert.equal(sent.length,0,'Opening inline help does not call the model');
await p.locator('.inbox-answer [data-inline=more]').click();
await p.locator('#assistant-mail-context').waitFor({state:'visible'});assert.equal(sent.length,0,'Opening a mail chat does not call the model');assert.equal(await p.locator('#assistant-attachment-picker').isVisible(),false);
const tools=p.locator('#assistant-form .run-context');
assert.equal(await tools.innerText(),'工具');
await tools.click();
await p.locator('.run-sheet [data-run=skills]').click();
await p.locator('#skill-options.composer-surface').waitFor();
await p.keyboard.press('Escape');
await p.locator('#skill-options').waitFor({state:'hidden'});
assert.equal(sent.length,0,'Choosing tools must not submit a question');
const longQuestion='请核对交付时间和项目安排。\nPlease review all delivery dates.\n'.repeat(16).trim();
const input=p.locator('#assistant-input');
for(const [width,height,scale,lang] of [[320,568,1.25,'en'],[390,844,1.12,'zh-CN'],[1366,768,.92,'en'],[1512,1000,1,'zh-CN']]){
  await p.setViewportSize({width,height});
  await p.evaluate(({scale,lang})=>{
    document.body.style.zoom=String(scale);
    document.documentElement.style.setProperty('--fz',String(scale));
    setI18nLanguage(lang);
    updateAssistantPlacement();
  },{scale,lang});
  const clipped=await p.locator('.has-mail-context').evaluate(async composer=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const bounds=composer.getBoundingClientRect();
    return [...composer.querySelectorAll('#assistant-input,.run-context,#assistant-send,[data-mail-materials],#assistant-scope-label')].filter(n=>{
      const r=n.getBoundingClientRect();
      return r.width<20||r.left<bounds.left-1||r.right>bounds.right+1||
        (n.id!=='assistant-scope-label'&&n.scrollWidth>n.clientWidth+2);
    }).map(n=>n.id||n.className||n.tagName);
  });
  assert.deepEqual(clipped,[],JSON.stringify({width,height,scale,lang,clipped}));
  await checkComposer(p);
  const original=await input.inputValue();
  await input.fill(longQuestion);
  await checkComposer(p,{long:true});
  assert.equal(await input.inputValue(),longQuestion);
  await input.fill(original);
}
await p.locator('[data-mail-materials]').click();await p.locator('[data-mail-include]').first().waitFor();const initial=await p.evaluate(()=>assistantMail.snapshot());assert.equal(initial.email_id,1);assert.deepEqual(initial.excluded,[]);assert.equal(initial.pinned,true);
const checkbox=p.locator('[data-mail-include]').first();
const choice=p.locator('[data-mail-choice]').first();
await checkbox.focus();
await p.keyboard.press('Space');
assert.equal(await choice.innerText(),'下次不包含');
assert(await checkbox.evaluate(n=>n===document.activeElement));
await p.keyboard.press('Space');
assert.equal(await choice.innerText(),'下次包含');
assert.deepEqual(await p.evaluate(()=>assistantMail.snapshot().excluded),[]);
await p.keyboard.press('Escape');await p.locator('#assistant-input').fill('这封邮件要我做什么？');await p.locator('#assistant-send').click();await p.waitForFunction(()=>!assistantController);
assert.equal(sent.length,1);assert.equal(sent[0].mail_context.email_id,1);assert.equal(sent[0].include_mail_attachments,true);assert.deepEqual(sent[0].attachments,[],'A mail conversation needs no explicit file preparation');
await p.locator('[data-mail-materials]').click();assert(await p.locator('[data-mail-status=read]').count()>0,await p.locator('#assistant-mail-context').innerText());await p.keyboard.press('Escape');
await p.evaluate(()=>{assistantMail.coverage([{index:0,status:'partial',reason:'PDF 图文分析未完整返回。',detail:'图文读取 1 页；另有 1 页仅提供本地文字，0 页未读取。仅文字部分不含页面图像、表格排版或图表。'}]);setI18nLanguage('en');});
await p.locator('[data-mail-materials]').click();
const partialCoverage=await p.locator('[data-mail-status="partial"]').first().locator('..').innerText();
assert.equal(await tools.innerText(),'Tools');
assert.equal(await choice.innerText(),'Include next time');
assert.match(partialCoverage,/did not return a complete visual reading/);
assert.match(partialCoverage,/1 more supplied as local text only; 0 unread/);
await p.keyboard.press('Escape');await p.evaluate(()=>setI18nLanguage('zh-CN'));
const messageCount=await p.locator('#assistant-messages>.assistant-message').count();await p.evaluate(()=>openAssistantForEmail(selectedEmailDetail));assert.equal(await p.evaluate(()=>assistantConversationId),901,'Reopening the same mail keeps its conversation');assert.equal(await p.locator('#assistant-messages>.assistant-message').count(),messageCount);
await p.locator('[data-mail-pin]').click();
await p.evaluate(()=>selectEmail(2));await p.waitForFunction(()=>selectedEmailDetail?.id===2);await p.locator('#assistant-input').fill('那交付时间呢？');await p.locator('#assistant-send').click();await p.waitForFunction(()=>!assistantController);assert.equal(sent[1].mail_context.email_id,1);assert.equal(sent[1].open_email_id,1,'Browsing another mail must not silently replace the discussion context');assert.equal(sent[1].conversation_id,901);
let persisted=false;await p.route('**/api/assistant/conversations/901/mail-context',r=>{persisted=r.request().postDataJSON().excluded.includes(0);return r.fulfill({json:{ok:true}})});await p.locator('[data-mail-materials]').click();await p.locator('[data-mail-include]').first().uncheck();await p.waitForFunction(()=>assistantMail.snapshot().excluded.includes(0));await p.waitForTimeout(50);assert(persisted);await p.keyboard.press('Escape');
await p.locator('#assistant-input').fill('只核对正文');await p.locator('#assistant-send').click();await p.waitForFunction(()=>!assistantController);assert(sent[2].mail_context.excluded.includes(0));
const saved=await p.evaluate(()=>({email_id:1,subject:'采购合同交期确认',pinned:true,excluded:[0],items:[{index:0,name:'项目说明.txt',supported:true,status:'pending'}]}));await p.route('**/api/assistant/conversations/901',r=>r.fulfill({json:{messages:[{role:'user',content:'核对交付安排'},{role:'assistant',content:'请核对交付安排。',sources:[{id:1}]}],mail_context:saved,attachments:[]}}));await p.evaluate(()=>loadAssistantConversation(901));await p.locator('[data-mail-pin]').click();assert.deepEqual(await p.evaluate(()=>assistantMail.snapshot().excluded),[0]);
await p.evaluate(async()=>{const assertFixture=_systemConfig.accounts.every(a=>a.user.endsWith('@example.test'));if(!assertFixture)throw Error('not fixture');const growth=await api('/api/companion/growth');for(const item of ['theme_monochrome','theme_baowu'])if(!growth.items.find(i=>i.id===item)?.owned)await api('/api/companion/purchase',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({item,token:crypto.randomUUID()})});await mailaiPet.refresh();});
let layouts=0;for(const theme of ['','theme_monochrome','theme_baowu'])for(const mode of ['light','dark'])for(const language of ['zh-CN','en'])for(const width of [390,1512]){await p.setViewportSize({width,height:1000});await p.evaluate(async({theme,mode,language})=>{await api('/api/companion/equip',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slot:'theme',item:theme})});await mailaiPet.refresh();applyTheme(mode);setI18nLanguage(language);},{theme,mode,language});await p.locator('[data-mail-materials]').click();const geometry=await p.locator('.assistant-mail-materials').evaluate(n=>{const rect=n.getBoundingClientRect(),panel=document.getElementById('assistant-panel').getBoundingClientRect();return{overflow:n.scrollWidth>n.clientWidth+1,inside:rect.left>=panel.left&&rect.right<=panel.right&&rect.top>=panel.top,composer:document.querySelector('.assistant-composer').getBoundingClientRect().height};});assert(!geometry.overflow&&geometry.inside,JSON.stringify({theme,mode,language,width,geometry}));if(width===1512)assert(geometry.composer<=120,JSON.stringify(geometry));await p.keyboard.press('Escape');
  await checkComposer(p);
  layouts++;if(engine===chromium&&width===1512&&language==='zh-CN'){fs.mkdirSync('build/whole-mail-preview',{recursive:true});await p.locator('#assistant-panel').screenshot({path:`build/whole-mail-preview/conversation-${theme||'default'}-${mode}.png`});}}
await p.setViewportSize({width:1512,height:1000});await p.locator('[data-mail-switch]').first().click();assert.equal(await p.evaluate(()=>assistantMail.id()),2);assert.equal(await p.evaluate(()=>assistantConversationId),null);
await p.locator('#assistant-new').click();assert.equal(await p.evaluate(()=>assistantMail.snapshot()),null);await p.evaluate(async()=>{await api('/api/companion/equip',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slot:'theme',item:''})});await mailaiPet.refresh();applyTheme('light');setI18nLanguage('zh-CN');});
await require('./helpers/assistant-unsent.cjs')(p,sent);
await require("./helpers/inbox-insights.cjs").checkQuote(p,sent);
assert.deepEqual(errors,[]);console.log(`PASS ${engine.name()}: whole-mail entry, no file staging, follow-up, scope pinning, reopen, exclude/restore, explicit switch and ${layouts} theme layouts`);
}finally{await browser.close();}}})().catch(e=>{console.error(e);process.exitCode=1});
