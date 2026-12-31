const {chromium,webkit}=require('playwright');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await (process.env.MAILAI_BROWSER==='webkit'?webkit:chromium).launch({headless:true});
 let page;
 try {
 page=await browser.newPage({viewport:{width:1440,height:1000}}); const errors=[];
 page.on('pageerror',e=>{
   // WebKit can emit a browser-level observer notification during dense CI resizes.
   if(process.env.MAILAI_BROWSER==='webkit'&&e.message==='ResizeObserver loop completed with undelivered notifications.')return;
   errors.push(e.message);
 });
 // Update behavior has a dedicated end-to-end suite. Isolate onboarding from
 // its delayed startup requests so WebKit cannot race fixture navigation/teardown.
 let updateChecks=0;
 await page.route('**/api/system/update',route=>{updateChecks++;return route.fulfill({json:{current_version:'2026.12.16',latest_version:'2026.12.16',device:'onboarding-test',supported:true,available:false}});});
 await page.route('**/api/system/update/install/status',route=>route.fulfill({json:{status:'idle',phase:'idle',running:false}}));
 const preferences={};
 await page.route('**/api/ui-preferences.js',route=>route.fulfill({contentType:'application/javascript',body:'window.mailaiPreferenceSeed='+JSON.stringify(preferences)+';'}));
 await page.route('**/api/ui-preferences',route=>{
   const {key,value}=route.request().postDataJSON();preferences[key]=value;
   return route.fulfill({json:{ok:true}});
 });
 let logged=false, available=false, verified=false, valid=false, saved=0, emptyMail=true;
 // This scenario teaches the empty-mailbox path. Do not depend on a list
 // accidentally remaining unloaded after the synthetic account connects.
 await page.route('**/api/mailbox/list?*',async route=>{
   const response=await route.fetch(),data=await response.json();
   if (!emptyMail) return route.fulfill({json:data});
   await route.fulfill({json:{...data,items:[],total:0,next:'',facets:{risk:{},categories:{},tags:{}},counts:{totals:{},local:{},all:0},domains:[]}});
 });
 await page.route('**/api/system/config',async route=>{
   const response=await route.fetch(); const cfg=await response.json();
   assert.ok(cfg.accounts.every(a=>a.user.endsWith('@example.test')));
   cfg.mail.logged_in=logged; cfg.model.available=available; cfg.model.verified=verified; cfg.model.api_key_masked='';
   if(!logged)cfg.accounts=[];
   await route.fulfill({json:cfg});
 });
 await page.route('**/api/system/model/test',route=>route.fulfill({json:{ok:valid,message:valid?'OK':'API Key 无效（HTTP 401）'}}));
 await page.route('**/api/system/model',route=>{saved++;available=true;verified=true;return route.fulfill({json:{ok:true}})});
 await page.goto(process.env.MAILAI_PREVIEW_URL || 'http://127.0.0.1:18795');
 await page.locator('#onboarding-title').waitFor({state:'visible'});
 await page.locator('#app-preloader').waitFor({state:'hidden'});
 assert.equal(await page.locator('#onboarding-title').textContent(),'欢迎使用 MailAI');
 for(const theme of ['light','dark']) {
   await page.evaluate(t=>applyTheme(t),theme);
   await page.screenshot({path:`/tmp/mailai-onboarding-${theme}.png`});
 }
 await require('./helpers/sample-inbox.cjs')(page);
 assert.ok(await page.locator('#onboarding-restore').isVisible(),'Backup restore is available before a provider is chosen');
 await page.locator('#onboarding-later').click();
 assert.equal(await page.locator('.start-card h3').textContent(),'尚未连接邮箱');
 logged=true;
 await page.evaluate(async()=>{await loadSystemConfig();mailOnboarding.connected(true)});
 await page.locator('.start-card').waitFor({state:'visible'});
 assert.equal(await page.locator('#start-model').isVisible(),false,'connecting mail must not force model setup before reading');
 // Vary the visual input state without changing this scenario's empty-mailbox filters.
 // Actual typing and search recovery are exercised by test_search_handoff_browser.cjs.
 await page.locator('#global-search').evaluate(n=>{n.value='引导不能遮挡搜索结果';});
 assert.equal(await page.locator('.start-card').isVisible(),false,'Search controls and recovery stay unobstructed');
 await page.locator('#global-search').evaluate(n=>{n.value='';});
 assert.equal(await page.locator('.start-card').isVisible(),true,'Guidance remains available after leaving the search');
 await page.locator('.start-guide-link').click();
 await page.locator('[data-learn-step="mail"][data-complete="true"]').waitFor();
 assert.equal(await page.locator('#guide-progress').innerText(),'已完成 1 / 3 项');
 assert.equal(await page.locator('[data-learn-step="read"]').getAttribute('data-complete'),'false');
 assert.equal(await page.locator('#guide-try-ai').getAttribute('data-help-action'),'model');
 await page.locator('#guide-try-ai').click();
 await page.locator('#start-model-title').waitFor({state:'visible'});
 await page.evaluate(()=>{_systemConfig.model.saved_providers=['deepseek'];_systemConfig.model.profiles={deepseek:{base_url:'https://saved.test/v1',model:'saved-model',extra_params:{},verify_ssl:true}}});
 await page.locator('#model-provider').selectOption('deepseek');
 assert.equal(saved,0,'selecting a saved provider in onboarding must not activate it before verification');
 assert.equal(await page.locator('#model-name').inputValue(),'saved-model');
 await page.locator('#model-provider').selectOption('custom');
 await page.locator('#model-base-url').fill('https://model.example.test/v1');
 await page.locator('#model-name').fill('fixture'); await page.locator('#model-api-key').fill('fixture-only');
 await page.locator('#start-enable').click();
 await page.locator('#start-model-result[data-state="error"]').waitFor(); assert.equal(saved,0);
 assert.equal(await page.locator('#start-model-result').getAttribute('role'),'alert');
 assert.equal(await page.locator('#start-model-result-title').innerText(),'连接验证失败');
 assert.match(await page.locator('#start-model-result-detail').innerText(),/401/);
 assert.match(await page.locator('#start-model-result-help').innerText(),/API Key/);
 assert.equal(await page.evaluate(()=>document.activeElement.id),'start-model-result');
 const layout=await page.evaluate(()=>{
   const panel=document.querySelector('.start-model-panel').getBoundingClientRect();
   const result=document.getElementById('start-model-result').getBoundingClientRect();
   const actions=document.querySelector('.start-model-footer .start-actions').getBoundingClientRect();
   return {panel,result,actions};
 });
 assert(layout.result.top>=layout.panel.top && layout.result.bottom<=layout.actions.top+1 && layout.result.bottom<=layout.panel.bottom,
   `Error banner must stay fully visible above action buttons: ${JSON.stringify(layout)}`);
 assert.equal(await page.locator('#model-api-key').inputValue(),'fixture-only');
 assert(await page.locator('#start-enable').isEnabled());
 const lum=rgb=>rgb.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((v,c,i)=>v+c*[.2126,.7152,.0722][i],0);
 for(const reward of ['', 'theme_monochrome','theme_baowu'])for(const mode of ['light','dark']) {
   await page.evaluate(({reward,mode})=>{if(reward)document.documentElement.dataset.rewardTheme=reward;else delete document.documentElement.dataset.rewardTheme;applyTheme(mode);},{reward,mode});
   const styles=await page.locator('#start-model-result').evaluate(n=>{
     const s=getComputedStyle(n),context=document.createElement('canvas').getContext('2d');
     const rgb=value=>{context.fillStyle=value;context.fillRect(0,0,1,1);return [...context.getImageData(0,0,1,1).data];};
     return {color:rgb(s.color),bg:rgb(s.backgroundColor),heading:rgb(getComputedStyle(n.querySelector('strong')).color),border:s.borderInlineStartWidth};
   });
   const a=lum(styles.color),b=lum(styles.bg),h=lum(styles.heading);
   assert((Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5,`${reward}/${mode} error text contrast: ${JSON.stringify(styles)}`);
   assert((Math.max(h,b)+.05)/(Math.min(h,b)+.05)>=4.5,`${reward}/${mode} error heading contrast`);
   assert.equal(styles.border,'1px','Error border follows the existing fine card outlines');
   await page.locator('#start-model-result').screenshot({path:`build/model-validation-${process.env.MAILAI_BROWSER||'chromium'}-${reward||'green'}-${mode}.png`});
 }
 await page.evaluate(()=>setI18nLanguage('en'));
 assert.equal(await page.locator('#start-model-result-title').innerText(),'Connection verification failed');
 assert.match(await page.locator('#start-model-result-detail').innerText(),/401/);
 await page.evaluate(()=>{setI18nLanguage('zh-CN');delete document.documentElement.dataset.rewardTheme;});
 valid=true;
 await page.locator('#start-enable').click();
 await page.locator('.start-model').waitFor({state:'hidden'});assert.equal(saved,1);
 assert.equal(await page.locator('[data-system-panel="ai"] #model-config-form').count(),1);
 await page.evaluate(()=>hideSystemView());
 await page.locator('.start-card .action-primary').click();
 await page.locator('.start-card .action-primary').click();
 assert.match(await page.locator('.start-card h3').textContent(),/2 \/ 3/);
 // An unfinished tour stays resumable after reopening the connected account.
 await page.reload();
 await page.locator('.start-card .action-primary').filter({hasText:'继续引导'}).waitFor();
 await page.locator('.start-card .action-primary').click();
 assert.match(await page.locator('.start-card h3').textContent(),/2 \/ 3/);
 await page.evaluate(()=>mergeAccountSyncState(activeMailAccount().id,{running:true}));
 assert.match(await page.locator('.start-card p').textContent(),/后台同步/);
 await page.evaluate(()=>mergeAccountSyncState(activeMailAccount().id,{running:false,error:'fixture'}));
 assert.match(await page.locator('.start-card p').textContent(),/同步尚未完成/);
 await page.evaluate(()=>{
   const item=document.createElement('div'); item.className='email-item'; item.id='guide-fixture-item';
   document.getElementById('email-list').append(item);
 });
 assert.match(await page.locator('.start-card p').textContent(),/点击列表/);
 await page.evaluate(()=>document.getElementById('guide-fixture-item').remove());
 await page.locator('.start-card .action-primary').click();
 assert.equal(await page.locator('.start-card').isVisible(),false);
 const readingTip=page.locator('#reading-assistant-tip');
 assert.equal(await readingTip.isVisible(),false,'An empty mailbox does not display an assistant invitation');
 emptyMail=false;
 await page.evaluate(()=>window.mailaiMailboxStore.load({force:true}));
 await page.locator('#email-list .email-item').first().click();
 const summary=page.locator('.reading-actions [data-summary-toggle]');
 await summary.waitFor();
 assert(await page.evaluate(()=>!!selectedEmailDetail.summary));
 assert(!await readingTip.isVisible(),'An existing summary must not compete with a second invitation to summarize');
 await summary.click();
 await page.locator('.primary-summary.is-expanded').waitFor({state:'visible'});
 assert(!await readingTip.isVisible());
 await summary.click();
 // A new user can still try a first summary if only a body preview exists.
 await page.route(/\/api\/emails\/\d+$/,async route=>{
   const response=await route.fetch();
   await route.fulfill({json:{...await response.json(),summary:''}});
 });
 await page.evaluate(()=>selectEmail(selectedEmailId,{forceFresh:true}));
 await readingTip.waitFor({state:'visible'});
 await summary.click();await readingTip.waitFor({state:'hidden'});
 await summary.click();await readingTip.waitFor({state:'visible'});
 assert.equal(await page.locator('#reading-assistant-try').textContent(),'让小邮总结这封信');
 assert.equal(await page.locator('.start-card').isVisible(),false,'The contextual assistant tip does not restore the floating onboarding card');
 await page.evaluate(()=>resetReadingPane());
 await readingTip.waitFor({state:'hidden'});
 await page.locator('#email-list .email-item').first().click();
 await readingTip.waitFor({state:'visible'});
 const message=await page.evaluate(()=>({id:selectedEmailId,account:activeMailAccount().id}));
 await page.route('**/api/assistant/ask-stream',route=>route.fulfill({
   contentType:'application/x-ndjson',body:JSON.stringify({type:'error',message:'Synthetic assistant failure'})+'\n',
 }));
 const ask=page.waitForRequest(request=>request.url().endsWith('/api/assistant/ask-stream'));
 await page.locator('#reading-assistant-try').click();
 const request=await ask;
 assert.deepEqual(request.postDataJSON().email_ids,[message.id]);
 assert.equal(request.headers()['x-mailai-account'],message.account);
 await page.locator('.turn-retry').waitFor({state:'visible'});
 await readingTip.waitFor({state:'hidden'});
 await page.evaluate(()=>closeAssistant());
 await readingTip.waitFor({state:'visible'});
 await page.locator('#reading-assistant-dismiss').click();
 assert(await page.locator('#assistant-orb').evaluate(n=>document.activeElement===n));
 await readingTip.waitFor({state:'hidden'});
 await page.reload(); await page.waitForFunction(()=>!!window.mailOnboarding && !!_systemConfig);
 assert.equal(await page.locator('.start-card').isVisible(),false);
 await page.evaluate(async()=>{await window.mailaiMailboxStore.load({force:true});showSystemView('guide');});
 await page.locator('[data-help-action="read"]').click();
 await page.waitForFunction(()=>!!selectedEmailDetail);
 assert.equal(await readingTip.isVisible(),false,'Skipping the invitation persists after reopening a message');
 await page.evaluate(()=>showSystemView('guide'));
 assert.equal(await page.locator('#guide-progress').innerText(),'已完成 2 / 3 项');
 assert.equal(await page.locator('#guide-try-ai').getAttribute('data-help-action'),'assistant');
 await page.locator('.help-discover>summary').click();
 await page.locator('[data-help-topic="files"]').click();
 assert(await page.locator('[data-guide-topic="files"] details').getAttribute('open')!==null);
 assert.match(await page.locator('[data-guide-topic="files"] ol').innerText(),/100 页/);
 await page.locator('#guide-search').fill('扫描');
 assert(await page.locator('.help-faq:not([hidden])').count()>0);
 await page.locator('#guide-clear').click();
 await page.evaluate(()=>mailOnboarding.answered());
 assert.equal(await page.locator('#guide-progress').innerText(),'已完成 3 / 3 项');
 await page.locator('.guide-replay-action').click();
 await page.evaluate(()=>showSystemView('guide'));
 // Replay may repeat the assistant experience, but must retain actual reading progress.
 assert.equal(await page.locator('[data-learn-step="read"]').getAttribute('data-complete'),'true');
 assert.equal(await page.locator('#guide-progress').innerText(),'已完成 3 / 3 项','replaying a tour must retain real usage progress');
 await page.evaluate(()=>hideSystemView());
 available=true;verified=false;await page.evaluate(async()=>{await loadSystemConfig();openAssistant()});
 await page.locator('#start-assistant').waitFor({state:'visible'});
 assert.ok(await page.locator('#start-assistant input[type=search]').isEditable(),'Local search remains available without a verified model');
 assert.ok(await page.locator('#assistant-messages').isVisible());
 assert.equal(await page.locator('#assistant-form').isVisible(),false);
 // Upgrade keeps the old skip/completion flags; replay did not erase real use.
 available=true;verified=true;
 await page.evaluate(()=>localStorage.setItem('mailai.onboarding.v2',JSON.stringify({deferred:true,mailboxDone:true,aiDone:true,readDone:true})));
 await page.reload(); await page.waitForFunction(()=>!!window.mailOnboarding && !!_systemConfig);
 assert.equal(await page.locator('.start-card').isVisible(),false);
 assert.equal(await page.locator('#start-model').isVisible(),false);
 await page.evaluate(()=>showSystemView('guide'));
 assert.equal(await page.locator('#guide-progress').innerText(),'已完成 3 / 3 项');
 // A malformed preference must not prevent startup; retained history identifies return users.
 await page.route(/\/api\/assistant\/conversations\?limit=10$/,r=>r.fulfill({json:[{id:1,message_count:2}]}));
 await page.evaluate(()=>localStorage.setItem('mailai.onboarding.v2','7'));
 await page.reload(); await page.waitForFunction(()=>window.mailOnboarding?.progress().ai);
 assert.equal(await page.locator('#start-model').isVisible(),false);
 assert.equal(await page.locator('.start-card').isVisible(),false);
 assert(updateChecks>0,'Startup update discovery remains connected');
 assert.deepEqual(errors,[]);
 await require('./helpers/first-connection.cjs')(browser,process.env.MAILAI_PREVIEW_URL || 'http://127.0.0.1:18795');
 console.log('PASS interactive welcome, isolated sample mailbox, startup retry, confirmed sign-in recovery, sync controls, restore and first connection in settings');
 console.log('PASS welcome, light/dark, skip, model failure without save, verified enable, form restoration, tutorial persistence, actual learning progress, discovery, upgrade and malformed-state recovery, assistant gating');
 } finally {
   try {await page?.unrouteAll({behavior:'wait'});}
   finally {await browser.close();}
 }
})().catch(e=>{console.error(e);process.exit(1)});
