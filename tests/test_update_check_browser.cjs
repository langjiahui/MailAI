// Isolated mailbox fixture, mocked update service; never downloads or installs.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('playwright');
(async()=>{
 const browser=await(process.env.MAILAI_BROWSER==='webkit'?webkit:chromium).launch();
 try{
  const page=await browser.newPage({viewport:{width:1360,height:950},reducedMotion:'reduce'});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  let failed=false,available=false,hold=null,installable=false,macApp=false,device='macos-arm64',aborted=0;
  let task={status:'idle',phase:'idle',running:false},downloads=0,installs=0,statusCalls=0;
  const ready=()=>({status:'completed',phase:'ready',running:false,action:'download',version:'2.8.19',total:100,downloaded:100,percent:100,release:{current_version:'2.8.18',latest_version:'2.8.19',device:'macos-arm64',supported:true,available:true,installable:true,notes:'Isolated update fixture. No actual installation.\n'.repeat(35),unsigned_warning:macApp?'':'当前版本未配置代码签名，安装时系统可能显示安全警告。',...(macApp?{install_method:'mac-app'}:{})}});
  await page.route('**/api/system/update/install/status',route=>{statusCalls++;return route.fulfill({json:task});});
  await page.route('**/api/system/update/download',route=>{
   downloads++;task={...ready(),status:'running',phase:'downloading',running:true,downloaded:23,percent:23};
   return route.fulfill({json:task});
  });
  await page.route(/\/api\/system\/update\/install\/ready(?:\?.*)?$/,route=>{
   installs++;assert.equal(new URL(route.request().url()).searchParams.get('version'),'2.8.19');
   task={...ready(),action:'install',phase:macApp?'restarting':'installer_opened',message:macApp?'正在重启 MailAI…':'安装器已打开'};
   return route.fulfill({json:task});
  });
  await page.route(/\/api\/system\/update(?:\?.*)?$/,async route=>{
   if(hold){const wait=hold;hold=null;await wait;return route.fulfill({status:502,json:{detail:'stale check failed'}});}
   if(failed==='network'){aborted++;return route.abort('failed');}
   if(failed)return route.fulfill({status:502,json:{detail:failed==='sources'?'检查更新失败：无法连接更新服务。国内源：安全证书验证失败，请检查系统日期及公司受信任证书；GitHub：HTTP 403':'连接更新服务中断，请重试或点击“查看发布页”手动下载'}});
   return route.fulfill({json:{current_version:'2.8.18',latest_version:available?'2.8.19':'2.8.18',
    device,supported:true,available,installable,notes:'Isolated update fixture. No actual installation.\n'.repeat(35),unsigned_warning:'当前版本未配置代码签名，安装时系统可能显示安全警告。',
    release_url:'https://github.com/langjiahui/MailAI/releases/tag/v2.8.19',...(macApp?{install_method:'mac-app',unsigned_warning:''}:{})}});
  });
  await page.route('**/api/ui-preferences.js',route=>route.fulfill({contentType:'text/javascript',body:''}));
  await page.route('**/api/ui-preferences',route=>route.fulfill({json:{ok:true}}));
  await page.goto(process.env.MAILAI_FIXTURE_URL||'http://127.0.0.1:18795');
  await page.locator('#app-preloader').waitFor({state:'detached'});await page.evaluate(()=>initialLoad);
  await page.evaluate(()=>showSystemView('about'));
  const status=page.locator('#app-update-status'),button=page.locator('#btn-check-update');
  await page.waitForFunction(()=>document.getElementById('app-update-status').dataset.updateState==='latest');
  await page.evaluate(()=>setI18nLanguage('zh-CN'));
  // Automatic discovery must leave the user's search alone, including on a transport failure.
  await page.locator('#btn-close-system').click();
  await page.locator('#global-search').focus();
  const quietCheck=()=>page.evaluate(async()=>{
   const notice=window.toast,recovery=window.mailaiConnectionFailed,events=[];
   window.toast=(...args)=>{events.push('toast');return notice(...args);};
   window.mailaiConnectionFailed=(...args)=>{events.push('recovery');return recovery(...args);};
   try{
    const result=await checkForAppUpdate(false);
    return [result?.available??null,document.activeElement.id,document.getElementById('update-dialog').open,events];
   }finally{window.toast=notice;window.mailaiConnectionFailed=recovery;}
  });
  failed='network';
  assert.deepEqual(await quietCheck(),[null,'global-search',false,[]]);
  assert.equal(aborted,1);
  failed=false;available=true;installable=true;device='windows-x64';
  assert.deepEqual(await quietCheck(),[true,'global-search',false,[]]);
  assert.equal(downloads,0);assert.equal(installs,0);
  assert(await page.locator('#btn-preferences .app-update-indicator').isVisible());
  available=false;installable=false;
  assert.deepEqual(await quietCheck(),[false,'global-search',false,[]]);
  assert.equal(await page.locator('.app-update-indicator:not(.hidden)').count(),0);
  device='macos-arm64';await page.evaluate(()=>showSystemView('about'));
  failed=true;await button.click();
  await page.waitForFunction(()=>document.getElementById('app-update-status').dataset.updateState==='error');
  assert.match(await status.innerText(),/检查未完成/);assert(!await button.isDisabled());
  assert(!/最新/.test(await status.innerText()),'Failure must clear a stale latest-version claim');
  assert.equal(await page.locator('#app-release-link').getAttribute('href'),'https://github.com/langjiahui/MailAI/releases/tag/v2.8.19');
  await page.evaluate(()=>setI18nLanguage('en'));assert.match(await status.innerText(),/Check incomplete/);
  failed='sources';await button.click();
  await page.waitForFunction(()=>document.querySelector('#toast .toast-message')?.textContent.includes('China mirror'));
  const diagnostic=await page.locator('#toast').innerText();assert.match(diagnostic,/Certificate verification failed/);assert.match(diagnostic,/HTTP 403/);assert(!/[\u3400-\u9fff]/.test(diagnostic),diagnostic);
  failed=false;await button.click();await page.waitForFunction(()=>document.getElementById('app-update-status').dataset.updateState==='latest');
  assert.match(await status.innerText(),/latest/);
  // A delayed older failure cannot replace a successful newer check.
  let release;hold=new Promise(resolve=>release=resolve);
  const oldRequest=page.waitForRequest(r=>r.url().includes('/api/system/update'));
  await page.evaluate(()=>{window.oldUpdateCheck=checkForAppUpdate(false)});
  await oldRequest;
  await page.evaluate(()=>checkForAppUpdate(true));release();await page.evaluate(()=>window.oldUpdateCheck);
  assert.equal(await status.getAttribute('data-update-state'),'latest');
  available=true;await button.click();await page.locator('#update-dialog').waitFor({state:'visible'});
  assert.match(await page.locator('#update-dialog-title').innerText(),/2.8.18.*2.8.19/);
  assert.equal(await status.getAttribute('data-update-state'),'available');
  // Simulate a delayed close notification: cancel must persist intent synchronously.
  await page.evaluate(()=>document.getElementById('update-dialog').addEventListener('close', event=>event.stopImmediatePropagation(),{capture:true,once:true}));
  await page.keyboard.press('Escape');assert(!await button.isDisabled());
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('mailai-update-deferred')).version),'2.8.19');
  // Defer before download: a quiet interval suppresses automatic prompts, not the manual entry.
  await page.evaluate(()=>checkForAppUpdate(false));
  assert(!await page.locator('#update-dialog').isVisible());
  assert.equal(await page.locator('.app-update-indicator:not(.hidden)').count(),0);
  assert.equal(await page.locator('#btn-continue-update').innerText(),'Continue update');
  installable=true;await button.click();
  const install=page.locator('#btn-install-update'),later=page.locator('#btn-defer-update'),chip=page.locator('#companion-update');
  assert.equal(await install.innerText(),'Download update');
  assert.match(await page.locator('#update-dialog-warning').innerText(),/not code-signed/);
  await page.evaluate(()=>setI18nLanguage('zh-CN'));
  await install.click();
  await page.waitForFunction(()=>document.getElementById('btn-install-update').textContent==='下载中 23%');
  assert(await install.isDisabled());assert.equal(await later.innerText(),'后台下载');
  await later.click();await page.locator('#update-dialog').waitFor({state:'hidden'});
  await chip.waitFor({state:'visible'});assert.match(await chip.innerText(),/23%/);
  assert.equal(downloads,1);assert.equal(installs,0);
  // Regular mail navigation continues, and the independent badge reopens the exact progress.
  await page.locator('#btn-close-system').click();
  await page.locator('.email-item').first().click();
  await page.locator('#reading-content').waitFor({state:'visible'});
  await chip.click();await page.locator('#update-dialog').waitFor({state:'visible'});
  assert.equal(await install.innerText(),'下载中 23%');assert.equal(downloads,1);
  assert.match(await page.locator('#update-progress-detail').innerText(),/23 B \/ 100 B/);
  await page.keyboard.press('Escape');task=ready();
  await page.waitForFunction(()=>document.getElementById('companion-update-copy').textContent.includes('更新已就绪'));
  assert.equal(installs,0,'A background completion must never open Installer');
  assert.equal(await chip.locator('.companion-update-arrow').evaluate(n=>getComputedStyle(n).animationName),'none');
  // Prepared updates remain discoverable after reload even if release discovery is offline.
  failed=true;await page.reload();await page.locator('#app-preloader').waitFor({state:'detached'});await page.evaluate(()=>initialLoad);
  await chip.waitFor({state:'visible'});assert.match(await chip.innerText(),/更新已就绪/);
  assert(!await page.locator('#update-dialog').isVisible());assert.equal(downloads,1);assert.equal(installs,0);
  failed=false;
  // The badge adapts to edge placement and large text on narrow light/dark screens.
  for(const width of [390,1360]) {
   await page.setViewportSize({width,height:950});
   for(const theme of ['light','dark']) for(const palette of ['', 'theme_monochrome','theme_baowu']) {
    await page.evaluate(({theme,palette})=>{document.documentElement.dataset.theme=theme;document.documentElement.dataset.rewardTheme=palette;document.body.style.zoom='1.2';document.documentElement.style.setProperty('--fz','1.2');},{theme,palette});
    for(const edge of ['top','left','right','bottom']) {
     await page.evaluate(edge=>{const pet=document.getElementById('mail-assistant');pet.dataset.petEdgeX=edge==='left'?'left':'right';pet.dataset.petEdgeY=edge==='top'?'top':'bottom';Object.assign(pet.style,{left:edge==='left'?'0':'auto',right:edge==='left'?'auto':'0',top:edge==='top'?'0':'auto',bottom:edge==='top'?'auto':'12px'});},edge);
     await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
     const box=await chip.boundingBox();assert(box && box.x>=-1 && box.x+box.width<=width+1 && box.y>=-1 && box.y+box.height<=951,JSON.stringify({width,theme,edge,box}));
    }
   }
  }
  await page.evaluate(()=>{document.body.style.zoom='';document.documentElement.style.setProperty('--fz','1');delete document.documentElement.dataset.rewardTheme;const pet=document.getElementById('mail-assistant');pet.removeAttribute('style');pet.dataset.petEdgeX='right';pet.dataset.petEdgeY='bottom';});
  await page.setViewportSize({width:1360,height:950});
  // Disabling pet motion preserves the usable, static update action.
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(()=>{document.body.classList.add('companion-still');applyAppUpdateTask({status:'running',running:true,phase:'downloading',action:'download',percent:23,total:100,downloaded:23});});
  assert.equal(await chip.locator('.companion-update-arrow').evaluate(n=>getComputedStyle(n).animationName),'none');
  await page.evaluate(async()=>{document.body.classList.remove('companion-still');await refreshAppUpdateTask();});
  await page.waitForFunction(()=>document.getElementById('companion-update').dataset.phase==='ready');
  await chip.click();await page.locator('#update-dialog').waitFor({state:'visible'});
  assert.equal(await install.innerText(),'立即安装');assert.equal(await later.innerText(),'稍后安装');
  await page.evaluate(()=>setI18nLanguage('en'));
  assert.equal(await install.innerText(),'Install now');assert.equal(await later.innerText(),'Install later');
  await page.setViewportSize({width:390,height:720});
  await page.evaluate(()=>{document.body.style.zoom='1.2';document.documentElement.style.setProperty('--fz','1.2');});
  // Long notes must not push the defer/install controls below the visible window.
  for(const phase of ['downloading','ready','failed']) {
   task={...ready(),phase,status:phase==='failed'?'failed':phase==='ready'?'completed':'running',running:phase==='downloading',error:phase==='failed'?'安装包下载多次中断，请重试或从发布页手动下载':''};
   await page.evaluate(state=>applyAppUpdateTask(state),task);
   const before=await install.boundingBox();assert(before.y>=0 && before.y+before.height<=721,JSON.stringify({phase,before}));
  }
  task=ready();await page.evaluate(()=>refreshAppUpdateTask());
  await page.locator('#update-dialog-notes').focus();await page.keyboard.press('End');
  await page.waitForFunction(()=>document.getElementById('update-dialog-notes').scrollTop>0,null,{timeout:3000});
  await install.scrollIntoViewIfNeeded();
  const dialogBox=await page.locator('#update-dialog').boundingBox(),installBox=await install.boundingBox();
  assert(dialogBox.x>=0 && dialogBox.x+dialogBox.width<=391);assert(installBox.x>=0 && installBox.x+installBox.width<=391 && installBox.y+installBox.height<=721);
  await install.click();await page.waitForFunction(()=>document.getElementById('btn-install-update').textContent==='Reopen Installer');
  assert.equal(installs,1);assert.equal(downloads,1);assert(await page.locator('#update-dialog').isVisible());
  await install.click();await page.waitForFunction(()=>document.getElementById('btn-install-update').textContent==='Reopen Installer');
  assert.equal(installs,2,'A canceled system installer can be reopened without downloading again');
  await page.keyboard.press('Escape');
  await page.locator('#update-dialog').waitFor({state:'hidden',timeout:1500});
  macApp=true;task={status:'idle',phase:'idle',running:false};
  await page.evaluate(()=>localStorage.removeItem('mailai-update-deferred'));
  await page.evaluate(()=>checkForAppUpdate(false));
  await page.waitForFunction(()=>document.getElementById('companion-update').dataset.phase==='downloading');
  assert(!await page.locator('#update-dialog').isVisible());
  assert.equal(downloads,2);assert.equal(installs,2);
  task=ready();
  await page.waitForFunction(()=>document.getElementById('companion-update').dataset.phase==='ready');
  assert.equal(installs,2,'Downloading the app must wait for restart confirmation');
  await chip.click();
  await page.locator('#update-dialog').waitFor({state:'visible'});
  assert.equal(await install.innerText(),'Restart and update');
  assert.equal(await page.locator('#update-dialog-warning').innerText(),'');
  await page.evaluate(()=>setI18nLanguage('zh-CN'));
  assert.equal(await install.innerText(),'重启并更新');
  await install.click();
  await page.waitForFunction(()=>document.getElementById('btn-install-update').textContent==='正在重启 MailAI…');
  assert(await install.isDisabled());assert.equal(installs,3);
  await page.evaluate(()=>installAppUpdate({preventDefault(){}}));
  assert.equal(installs,3,'Restart handoff must block duplicate installation');
  // Multi-version jump renders spanned changelog items cleanly across themes and languages.
  await page.evaluate(()=>{
    showAppUpdate({
      current_version:'4.9.0',latest_version:'4.9.4',device:'macos-arm64',
      supported:true,available:true,installable:false,
      notes:'Fallback summary',
      releases_url:'https://github.com/langjiahui/MailAI/releases',
      history:[
        {version:'4.9.4',notes:'Sent toolbar adapts to wide and narrow panes'},
        {version:'4.9.3',notes:'Added hover icon motion to sent actions'},
        {version:'4.9.2',notes:'Grouped secondary sent actions'},
      ],
      history_truncated:true,
    });
    setI18nLanguage('zh-CN');
  });
  await page.waitForFunction(()=>document.querySelectorAll('#update-dialog .update-history-item').length===3);
  assert.match(await page.locator('#update-dialog-notes-title').innerText(),/3 个版本/);
  assert.equal(await page.locator('#update-dialog-history-link').getAttribute('href'),'https://github.com/langjiahui/MailAI/releases');
  assert.equal(await page.locator('#update-dialog .update-history-badge').innerText(),'最新');
  assert(await page.locator('#update-dialog .update-history-more-link').isVisible());
  await page.evaluate(()=>setI18nLanguage('en'));
  assert.match(await page.locator('#update-dialog-notes-title').innerText(),/3 versions/);
  assert.equal(await page.locator('#update-dialog .update-history-badge').innerText(),'Latest');
  for(const theme of ['light','dark']) for(const palette of ['', 'theme_monochrome', 'theme_baowu']) {
    await page.evaluate(({theme,palette})=>{
      document.documentElement.dataset.theme=theme;
      if(palette)document.documentElement.dataset.rewardTheme=palette;
      else delete document.documentElement.dataset.rewardTheme;
    },{theme,palette});
    assert(await page.locator('#update-dialog').evaluate(n=>n.scrollWidth<=n.clientWidth+1),`${theme}/${palette} update dialog overflowed`);
  }
  await page.keyboard.press('Escape');
  // Single-version structured highlights render typed badges, and post-update What's New shows cleanly.
  await page.evaluate(()=>{
    setI18nLanguage('zh-CN');
    showAppUpdate({
      current_version:'2026.12.12',latest_version:'2026.12.13',device:'macos-arm64',
      supported:true,available:true,installable:false,
      notes:'新增自然语言邮件统计，修复弹窗布局。',
      highlights:[
        {kind:'feature',title:'自然语言邮件统计',detail:'支持按发件人、日期和分类统计。'},
        {kind:'fix',title:'模型配置弹窗布局',detail:'报错提示完整可见。'},
      ],
    });
  });
  assert.equal(await page.locator('#update-dialog .update-highlight-item').count(),2);
  assert.equal(await page.locator('#update-dialog .update-kind-badge[data-kind="feature"]').innerText(),'新功能');
  assert.equal(await page.locator('#update-dialog .update-kind-badge[data-kind="fix"]').innerText(),'修复');
  await page.keyboard.press('Escape');
  await page.evaluate(()=>showPostUpdateWhatsNew({
    version:'2026.12.13',
    highlights:[{kind:'feature',title:'自然语言邮件统计',detail:'支持按发件人、日期和分类统计。'}],
  }));
  await page.locator('#update-whats-new').waitFor({state:'visible'});
  assert.match(await page.locator('#update-whats-new').innerText(),/2026\.12\.13/);
  await page.locator('#update-whats-new .update-whats-new-dismiss').click();
  assert.equal(await page.locator('#update-whats-new').count(),0);
  assert(statusCalls>0);assert.deepEqual(errors,[]);
  console.log('PASS quiet automatic discovery, network failure and focus protection, bilingual checks, defer/continue via pet, uninterrupted mail, preserved progress, explicit install, canceled Installer retry, spanned multi-version changelog and responsive static/motion states');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
