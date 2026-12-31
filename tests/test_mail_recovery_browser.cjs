// Synthetic routes only. No real IMAP mailbox or large attachment is accessed.
const assert=require('node:assert/strict');
const browserType=require('playwright')[process.env.MAILAI_BROWSER || 'chromium'];
(async()=>{
 const browser=await browserType.launch({headless:true});
 try {
  const page=await browser.newPage({viewport:{width:1440,height:980},reducedMotion:'reduce'});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  const dnsError = '[Errno 8] nodename nor servname provided, or not known';
  let sync={running:false,error:dnsError,issue_kind:'dns'};
  // Startup also refreshes account summaries. Give every response the same
  // synthetic failure as the recovery endpoint until the sync succeeds.
  await page.route('**/api/system/config',async route=>{
   const response=await route.fetch();
   if(!response.ok() || !sync.error) return route.fulfill({response});
   const data=await response.json();
   Object.assign(data.accounts.find(row=>!row.active),{
    sync_error:sync.error,sync_status:'failed',sync_issue_kind:sync.issue_kind || 'unknown',
   });
   await route.fulfill({response,json:data});
  });
  await page.goto(process.env.MAILAI_FIXTURE_URL || 'http://127.0.0.1:18795/');
  await page.locator('#app-preloader').waitFor({state:'detached'});
  await page.waitForFunction(()=>Boolean(window.mailaiMailRecovery && _systemConfig?.accounts?.length));
  await page.evaluate(()=>setI18nLanguage('zh-CN'));
  const accounts=await page.evaluate(()=>_systemConfig.accounts.map(row=>({id:row.id,user:row.user})));
  const active=await page.evaluate(()=>activeMailAccount().id),target=accounts.find(row=>row.id!==active);
  let items=[{folder:'INBOX',uid:80,size:53*1024**2,error:'邮件 80 超过 50 MB，已暂停自动下载'}];
  let task={};
  const calls=[];
  await page.route('**/api/mail/sync-issues**',async route=>{
   const request=route.request(),pathname=new URL(request.url()).pathname;
   calls.push({pathname,account:request.headers()['x-mailai-account'],method:request.method(),body:request.postDataJSON()});
   let response={items,total:items.length,task,sync,retry_at:items.length ? Date.now()/1000-5 : null};
   if(pathname.endsWith('/inspect'))response={...items[0],subject:'<img src=x onerror=alert(1)> 合成大邮件',sender:'Sender <sender@example.test>',date:'Thu, 22 Oct 2026'};
   if(pathname.endsWith('/retry')){task={running:true,received:1024**2,size:53*1024**2,uid:80,folder:'INBOX'};response={ok:true,running:true};}
   await route.fulfill({contentType:'application/json',body:JSON.stringify(response)});
  });
  await page.route('**/api/poll',async route=>{calls.push({pathname:'/api/poll',account:route.request().headers()['x-mailai-account']});await route.fulfill({contentType:'application/json',body:'{"ok":true}'});});
  const toolbarSync=page.locator('#btn-poll');
  assert.equal(await toolbarSync.getAttribute('aria-label'),'查看同步问题');
  await toolbarSync.click();
  const dialog=page.locator('#mail-recovery-dialog');await dialog.waitFor({state:'visible'});
  assert.equal(await dialog.locator('[data-recovery-account]').inputValue(),target.id);
  assert.match(await dialog.locator('[data-recovery-sync]').textContent(),/无法解析邮箱服务器域名.*再重试同步/);
  assert(!calls.some(row=>row.pathname==='/api/poll'),'Toolbar warning opens details before retrying');
  await dialog.locator('[data-recovery-close]').last().click();
  sync = {running:false,error:'邮箱连接中断，请稍后重试同步'};
  await page.evaluate(()=>refreshMailboxAccountSummaries());
  await page.locator(`.account-sync-state[data-account-recovery="${target.id}"]`).click();
  await dialog.waitFor({state:'visible'});
  assert.equal(await dialog.locator('[data-recovery-account]').inputValue(),target.id);
  assert.match(await dialog.locator('[data-recovery-sync]').textContent(),/同步失败/);
  // Temporary disconnections recover automatically; expired credentials get an
  // explicit account repair action instead of the same generic failure label.
  for (const [kind,label] of [['connection','自动重连中'],['credentials','需要重新登录']]) {
   sync.issue_kind=kind;
   await page.evaluate(()=>refreshMailboxAccountSummaries());
   assert.equal(await page.locator(`.account-sync-state[data-account-recovery="${target.id}"]`).textContent(),label);
   await dialog.locator('[data-recovery-refresh]').click();
   await page.waitForFunction(kind=>kind==='credentials' ? document.querySelector('[data-recovery-manage]').textContent==='重新连接邮箱' : document.querySelector('[data-recovery-sync]').textContent.includes('正在重新连接'),kind);
  }
  sync.issue_kind='unknown';
  await dialog.locator('[data-recovery-refresh]').click();
  await dialog.locator('[data-recovery-inspect="0"]').click();
  await page.waitForFunction(()=>document.querySelector('.mail-recovery-item h3')?.textContent.includes('合成大邮件'));
  assert.equal(await dialog.locator('.mail-recovery-item img').count(),0,'Untrusted message titles must remain text');
  await page.waitForFunction(()=>!document.querySelector('[data-recovery-retry="0"]')?.disabled);
  await dialog.locator('[data-recovery-retry="0"]').evaluate(node=>{node.click();node.click();});
  await dialog.locator('[data-recovery-task] progress').waitFor({state:'visible'});
  assert.equal(calls.filter(row=>row.pathname.endsWith('/retry')).length,1,'Double clicks cannot start a second task');
  assert.equal(await dialog.locator('[data-recovery-retry="0"]').isDisabled(),true);
  assert(calls.every(row=>row.account===target.id),'Every recovery request pins the selected account');
  assert.deepEqual(calls.find(row=>row.pathname.endsWith('/retry')).body,{folder:'INBOX',uid:80});
  await dialog.locator('[data-recovery-close]').last().click();
  await dialog.waitFor({state:'hidden'});
  const count=calls.length;await page.waitForTimeout(2800);assert.equal(calls.length,count,'Closed recovery dialogs must stop polling');
  task={running:false,email_id:1};items=[];sync={running:false,error:''};
  await page.unroute('**/api/system/config');
  await page.evaluate(id=>window.mailaiMailRecovery.open(id),target.id);
  await dialog.locator('[data-recovery-open]').waitFor({state:'visible'});
  assert.match(await dialog.locator('[data-recovery-task]').textContent(),/问题记录已移除/);
  assert(!/同步失败|正在重新连接/.test(await dialog.locator('[data-recovery-sync]').textContent()),'A successful sync must clear the cached error');
  task={running:false,error:'补下载未完成，请检查邮箱连接后重试；问题记录已保留'};
  items=[{folder:'INBOX',uid:81,size:257*1024**2,error:'超过自动下载限制'}];
  await dialog.locator('[data-recovery-refresh]').click();
  await page.waitForFunction(()=>document.querySelector('[data-recovery-task]')?.textContent.includes('问题记录已保留'));
  assert.equal(await dialog.locator('[data-recovery-retry="0"]').isDisabled(),true);
  assert.match(await dialog.locator('.mail-recovery-item').textContent(),/超过 256 MB.*较小副本/);
  for(const language of ['zh-CN','en'])for(const width of [390,1440])for(const theme of ['light','dark']){
   await page.setViewportSize({width,height:780});
   await page.evaluate(({language,theme})=>{setI18nLanguage(language);applyTheme(theme);},{language,theme});
   const fit=await dialog.evaluate(node=>({scroll:node.scrollWidth,client:node.clientWidth,bottom:node.querySelector('footer').getBoundingClientRect().bottom}));
   assert(fit.scroll<=fit.client+1 && fit.bottom<=781,JSON.stringify({language,width,theme,fit}));
   if(language==='en')assert.equal(await dialog.locator('h2').textContent(),'Sync and problem mail');
  }
  await page.evaluate(()=>setI18nLanguage('zh-CN'));
  await dialog.locator('[data-recovery-poll]').click();
  await page.waitForFunction(()=>!document.querySelector('[data-recovery-poll]').disabled);
  assert.equal(calls.find(row=>row.pathname==='/api/poll').account,target.id);
  await dialog.screenshot({path:'build/mail-recovery-mobile.png'});
  await dialog.locator('[data-recovery-manage]').click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>selectedManagedAccountId),target.id);
  await page.evaluate(()=>showSystemView('maintenance'));
  await page.locator('[data-system-panel=maintenance] [data-account-recovery]').click();
  await dialog.waitFor({state:'visible'});
  assert.equal(await dialog.locator('[data-recovery-account]').inputValue(),active);
  await dialog.locator('[data-recovery-close]').last().click();
  await page.evaluate(async()=>{hideSystemView(true);await loadSystemConfig();});
  assert.equal(await toolbarSync.getAttribute('aria-haspopup'),null);
  await page.route('**/api/fetch_status',route=>route.fulfill({json:{
    operation:'poll',running:false,error:dnsError,issue_kind:'dns',
  }}));
  await toolbarSync.click();
  await page.waitForFunction(()=>document.querySelector('#toast[role="alert"]')?.textContent.includes('无法解析邮箱服务器域名'));
  assert.equal(await toolbarSync.getAttribute('aria-label'),'查看同步问题');
  assert.equal(calls.filter(row=>row.pathname==='/api/poll').at(-1).account,active);
  // Leave the dialog open while the backend reports a queued retry, starts
  // syncing and clears the issue. Each transition must arrive without a click.
  task = {};
  items = [{folder:'INBOX',uid:82,size:0,error:'正文下载暂未完成'}];
  sync = {running:false,error:'1 封邮件暂未完成，已安排单独重试；其他邮件继续同步'};
  await page.evaluate(id=>window.mailaiMailRecovery.open(id),target.id);
  assert.match(await dialog.locator('[data-recovery-queue-state]').textContent(),/后台同步时重试/);
  const automatic = calls.length;
  sync = {running:true,error:''};
  await dialog.getByText('正在同步，请稍候…').waitFor();
  assert.equal(await dialog.locator('.mail-recovery-queue').getAttribute('data-retrying'),'');
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.mail-recovery-queue'),'::before').animationName==='mailRecoveryRetry');
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.mail-recovery-queue'),'::before').animationName==='none');
  items = [];
  sync = {running:false,error:''};
  await dialog.getByText('问题邮件队列已清空。').waitFor();
  assert(calls.slice(automatic).every(row=>row.method==='GET'),'Status refresh must never create an extra retry');
  // Resume this account's interrupted history even while a different mailbox
  // is visible. An ordinary poll would only check for new mail.
  sync = {operation:'sync_folders',running:false,canceled:true,resumable:true,phase:'paused'};
  await page.route('**/api/fetch_all**',async route=>{
   const request=route.request(),url=new URL(request.url());
   calls.push({pathname:url.pathname+url.search,method:request.method(),account:request.headers()['x-mailai-account']});
   sync={operation:'sync_folders',running:true};
   await route.fulfill({json:{ok:true,operation:'sync_folders'}});
  });
  await dialog.locator('[data-recovery-refresh]').click();
  await dialog.getByRole('button',{name:'继续同步',exact:true}).evaluate(button=>{button.click();button.click();});
  await dialog.getByText('正在同步，请稍候…').waitFor();
  assert.deepEqual(calls.slice(automatic).filter(row=>row.method!=='GET'),
   [{pathname:'/api/fetch_all?resume=true',method:'POST',account:target.id}]);
  assert.equal(await page.evaluate(()=>activeMailAccount().id),active);
  assert.deepEqual(errors,[]);
  console.log('Sync recovery UI: clickable warnings, account pinning, safe metadata, retry locking, persistent task entry, no hidden polling, oversized guidance, English/dark/mobile and management closure passed');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exit(1);});
