// Isolated fixture: query intent, explicit account choice and cross-account search.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('playwright');

async function checkListHandoff(page) {
 const input=page.locator('#global-search'), trigger=page.locator('.search-filter-button');
 const dialog=page.locator('#productivity-dialog'), all=page.locator('#productivity-all-accounts');
 const field=name=>dialog.locator(`[data-criterion="${name}"]`);
 const results=dialog.locator('.productivity-result');
 const close=async()=>{
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
 };
 const search=async query=>{
  await input.fill(query);
  await page.waitForFunction(query=>mailSearchState.phase==='done' && currentFilter.search===query,query);
 };
 const requests=[];
 page.on('request',request=>{
  if(new URL(request.url()).pathname==='/api/productivity/search' && request.method()==='POST')
   requests.push(request.postDataJSON());
 });
 const account=await page.evaluate(()=>activeMailAccount().id);
 await search('合同');
 const list=page.locator('#email-list');
 const scroll=await list.evaluate(n=>{n.scrollTop=170;return n.scrollTop;});
 await trigger.click();await results.first().waitFor();
 assert.equal(await field('query').inputValue(),'合同');
 assert.equal(await field('mailbox').inputValue(),'inbox');
 assert(await all.isChecked());
 assert.equal(requests.at(-1).criteria.mailbox,'inbox');
 assert.equal(requests.at(-1).all_accounts,true);
 assert.match(await dialog.locator('[data-account-label]').innerText(),/所有可见账号.*收件箱/);
 await close();
 await page.waitForFunction(()=>document.activeElement.matches('.search-filter-button'));
 assert.equal(await input.inputValue(),'合同');
 assert.equal(await list.evaluate(n=>n.scrollTop),scroll);

 await search('from:项目同事 subject:采购合同');
 await trigger.click();await results.first().waitFor();
 assert.equal(await field('sender').inputValue(),'项目同事');
 assert.equal(await field('subject').inputValue(),'采购合同');
 assert.equal(await field('query').inputValue(),'');
 assert(await all.isChecked());
 const chosen=results.last(), label=await chosen.innerText();
 await chosen.scrollIntoViewIfNeeded();
 const before=await page.locator('#productivity-search-results').evaluate(n=>n.scrollTop);
 await chosen.click();
 const back=page.locator('.advanced-search-return');
 await back.waitFor({state:'visible'});
 assert.equal(await page.evaluate(()=>unifiedMailbox),true);
 assert.equal(await input.inputValue(),'from:项目同事 subject:采购合同');
 await back.click();
 await page.waitForFunction(()=>document.activeElement.matches('.productivity-result'));
 assert.equal(await page.evaluate(()=>document.activeElement.innerText),label);
 assert.equal(await page.locator('#productivity-search-results').evaluate(n=>n.scrollTop),before);
 await close();

 await page.evaluate(()=>{
  currentFilter.attachments=true;currentFilter.unread=true;currentFilter.category='项目工作';
  window.mailaiSetWorkflowFilter('reply');applyFilters();
 });
 await search('没有这份合同999');
 await trigger.click();await dialog.locator('.advanced-search-empty').waitFor();
 assert(await field('has_attachment').isChecked());assert(await field('unread').isChecked());
 assert.equal(await field('category').inputValue(),'项目工作');assert.equal(await field('state').inputValue(),'reply');
 await dialog.locator('[data-search-clear-filters]').click();
 await page.waitForFunction(()=>document.querySelector('#productivity-search-results').getAttribute('aria-busy')==='false');
 assert.equal(await field('query').inputValue(),'没有这份合同999');
 assert.equal(await field('mailbox').inputValue(),'inbox');assert(await all.isChecked());
 assert(!await field('unread').isChecked());assert(!await field('has_attachment').isChecked());
 assert.equal(await field('category').inputValue(),'');assert.equal(await field('state').inputValue(),'');
 await dialog.locator('[data-search-widen]').click();
 assert.equal(await field('mailbox').inputValue(),'all');assert(await all.isChecked());
 await close();
 await page.locator('[data-search-recover=filters]').click();
 await page.waitForFunction(()=>mailSearchState.phase==='done'&&!currentFilter.attachments);
 assert.equal(await input.inputValue(),'没有这份合同999');
 assert.equal(await page.evaluate(()=>unifiedMailbox),true);
 await page.locator('[data-search-recover=broaden]').click();await dialog.locator('.advanced-search-empty').waitFor();
 assert.equal(await field('mailbox').inputValue(),'all');assert(await all.isChecked());
 await close();
 await page.evaluate(()=>{currentFilter.priority='高';currentFilter.domain='example.test';applyFilters();});
 const previous=requests.length;
 await trigger.click();
 assert.match(await dialog.locator('.advanced-search-unmapped').innerText(),/高.*优先级[\s\S]*example\.test/);
 assert.equal(requests.length,previous,'No automatic broader search when a filter cannot transfer');
 await close();
 await page.evaluate(()=>{currentFilter.priority='';currentFilter.domain='';applyFilters();});
 for(const folder of ['sent','drafts','inbox']){
  await page.evaluate(({account,folder})=>openAccountMailbox(account,folder),{account,folder});
  await search('交付');
  await trigger.click();
  assert.equal(await field('mailbox').inputValue(),folder);
  assert(!await all.isChecked());
  await close();
 }
 await page.evaluate(()=>openUnifiedInbox());
 for(const [language,theme,mode,width] of [['zh-CN','theme_baowu','dark',320],['en','theme_monochrome','light',390]]){
  await page.setViewportSize({width,height:844});
  await page.evaluate(({language,theme,mode})=>{
   setI18nLanguage(language);applyTheme(mode);document.documentElement.dataset.rewardTheme=theme;
   document.body.style.zoom='1.3';document.documentElement.style.setProperty('--fz','1.3');
  },{language,theme,mode});
  await search('missing-'+language);
  assert(await page.locator('#search-scope').isVisible());
  assert(await input.evaluate(n=>n.getBoundingClientRect().width>48));
  assert(await list.evaluate(n=>n.scrollWidth<=n.clientWidth+1));
  assert(await list.evaluate(n=>n.querySelector('.empty-text').getBoundingClientRect().top>=n.getBoundingClientRect().top-1),'The empty state must not start above the scrolling area');
  await trigger.click();await dialog.locator('.advanced-search-empty').waitFor();
  await dialog.locator('[data-search-jump]').click();
  assert(await dialog.locator('[data-search-count]').evaluate(n=>document.activeElement===n));
  assert(await dialog.evaluate(n=>[n,n.querySelector('.productivity-body')].every(el=>el.scrollWidth<=el.clientWidth+1)));
  if(language==='en')assert.doesNotMatch(await dialog.locator('.advanced-search-empty').innerText(),/[\u4e00-\u9fff]/);
  await close();
 }
 await page.setViewportSize({width:1440,height:960});
 await page.evaluate(()=>{
  setI18nLanguage('zh-CN');applyTheme('light');delete document.documentElement.dataset.rewardTheme;
  document.body.style.zoom='';document.documentElement.style.removeProperty('--fz');
 });
}

(async()=>{
 const engine=process.env.MAILAI_BROWSER==='webkit'?webkit:chromium;
 const browser=await engine.launch();
 try{
  const page=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'});
  const errors=[],sent=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/assistant/ask-stream',async route=>{
   sent.push({body:route.request().postDataJSON(),account:route.request().headers()['x-mailai-account']});
   return route.fulfill({contentType:'application/x-ndjson',body:[{type:'meta',conversation_id:42},{type:'sources',sources:[]},{type:'delta',content:'fixture'},{type:'done'}].map(row=>JSON.stringify(row)).join('\n')+'\n'});
  });
  await page.goto(process.env.MAILAI_FIXTURE_URL||'http://127.0.0.1:18795');
  await page.locator('#app-preloader').waitFor({state:'hidden'});await page.evaluate(()=>initialLoad);await page.evaluate(()=>openUnifiedInbox());
  const accounts=await page.evaluate(()=>_systemConfig.accounts.map(a=>({id:a.id,user:a.user})));
  assert(accounts.length>=2);
  await checkListHandoff(page);
  // The exact command from the report must become one sender condition.
  const query='找到发件人是项目同事的邮件';
  await page.locator('#global-search').fill(query);await page.waitForFunction(()=>mailSearchState.phase==='done');
  assert.equal(await page.evaluate(()=>mailSearchState.parsed.criteria.sender),'项目同事');
  assert.equal(await page.locator('#email-list .email-item').count(),24,'Unified search must include both accounts');
  assert.equal(sent.length,0,'Fast field search must not call a model');
  await page.evaluate(()=>{_systemConfig.model={..._systemConfig.model,available:true,verified:true};});
  const helper=page.locator('#search-ai-assist');await helper.click();
  const dialog=page.locator('.assistant-search-scope');await dialog.waitFor({state:'visible'});
  assert.equal(sent.length,0,'Unified search must not silently fall back to the active account');
  assert.equal(await dialog.locator('select').inputValue(),'','No account is selected by default');
  await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});assert.equal(sent.length,0);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'search-ai-assist');
  // All-account continuation retains the exact query and submits the real search.
  await helper.click();await dialog.locator('[data-search-scope-all]').click();
  await page.locator('.productivity-result').first().waitFor();
  assert(await page.locator('#productivity-all-accounts').isChecked());
  assert.equal(await page.locator('[data-criterion=mailbox]').inputValue(),'inbox','All-inbox continuation preserves the original folder scope');
  assert.equal(await page.locator('[data-criterion=query]').inputValue(),query);
  assert.equal(await page.locator('.productivity-result').count(),24);
  await page.locator('[data-close-productivity]').click();
  // Narrow, enlarged and bilingual scope controls fit without hiding the choice.
  for(const language of ['zh-CN','en']){
   await page.evaluate(language=>setI18nLanguage(language),language);
   await helper.click();await page.setViewportSize({width:390,height:844});
   await page.evaluate(()=>{document.body.style.zoom=1.3;document.documentElement.style.setProperty('--fz','1.3');applyTheme('dark');});
   assert(await dialog.evaluate(n=>{const r=n.getBoundingClientRect();return r.left>=-1&&r.right<=innerWidth+1&&n.scrollWidth<=n.clientWidth+1;}));
   await dialog.locator('header [data-dialog-close]').click();
   await page.setViewportSize({width:1440,height:960});await page.evaluate(()=>{document.body.style.zoom=1;document.documentElement.style.setProperty('--fz','1');});
  }
  await page.evaluate(()=>setI18nLanguage('zh-CN'));
  // A removed account and a failed activation preserve the scope choice and
  // never issue an AI request against whichever account happens to be active.
  await helper.click();await dialog.locator('select').selectOption(accounts[1].id);
  await page.evaluate(id=>{window.scopeOriginalAccounts=_systemConfig.accounts;_systemConfig.accounts=_systemConfig.accounts.filter(a=>a.id!==id);},accounts[1].id);
  await dialog.locator('[data-search-scope-submit]').click();await dialog.locator('[role=alert]').waitFor({state:'visible'});
  assert.equal(sent.length,0);await page.evaluate(()=>{_systemConfig.accounts=scopeOriginalAccounts;delete window.scopeOriginalAccounts;});
  await dialog.locator('footer [data-search-scope-cancel]').click();
  const other=await page.evaluate(()=>_systemConfig.accounts.find(a=>a.id!==activeMailAccount().id).id);
  await helper.click();await dialog.locator('select').selectOption(other);
  await page.route('**/api/system/mail/preferred',route=>route.fulfill({status:503,json:{detail:'fixture account temporarily unavailable'}}));
  await dialog.locator('[data-search-scope-submit]').click();await dialog.locator('[role=alert]').waitFor({state:'visible'});
  assert.equal(sent.length,0);assert.equal(await page.evaluate(()=>unifiedMailbox),true);
  assert(await dialog.locator('[data-search-scope-submit]').isEnabled());
  await page.unroute('**/api/system/mail/preferred');await dialog.locator('footer [data-search-scope-cancel]').click();
  // Choosing another account visibly changes folder before sending the AI request.
  await helper.click();await dialog.locator('select').selectOption(accounts[0].id);
  await dialog.locator('[data-search-scope-submit]').click();
  await page.waitForFunction(()=>!assistantController&&document.getElementById('mail-assistant').dataset.answerComplete==='true');
  assert.equal(sent.length,1);assert.equal(sent[0].account,accounts[0].id);
  assert.equal(sent[0].body.question,query);assert.equal(sent[0].body.search_mode,true);
  assert.equal(await page.evaluate(()=>unifiedMailbox),false);
  assert.equal(await page.evaluate(()=>activeMailAccount().id),accounts[0].id);
  assert.deepEqual(errors,[]);
  console.log('PASS plain and structured scope transfer, unmapped filters, empty recovery, reader return, exact sender command, unified matches, explicit AI account handoff and bilingual narrow/130% layout');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
