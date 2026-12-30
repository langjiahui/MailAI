// Isolated workspace fixture only; all chat platform requests are mocked.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
(async()=>{
 const browser=await chromium.launch();
 try {
  for(const shell of ['macos','windows']) for(const theme of ['light','dark']) {
   const page=await browser.newPage({viewport:{width:1280,height:900}});
   const errors=[]; page.on('pageerror',e=>errors.push(e.message));
   let bound=false, enabled=false, aiEnabled=false, selected=[], saveFail=false, polls=0, readFail=true, reads=0;
   const accounts=[{id:'fixture-a',user:'a@example.test'},{id:'fixture-b',user:'b@example.test'}];
   await page.route('**/api/system/remote-control**',async route=>{
    const path=new URL(route.request().url()).pathname;
    const isWX=path.includes('/weixin');
    if(path.endsWith('/weixin') && route.request().method()==='GET') reads++;
    if(isWX && route.request().method()==='GET' && readFail) {readFail=false;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({detail:'offline'})});return;}
    if(route.request().method()==='POST') assert.match(route.request().headers()['content-type'],/application\/json/);
    let data;
    if(path.endsWith('/login')) data={login_id:'fixtureQR',image:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',message:'请用微信扫一扫'};
    else if(path.endsWith('/poll')) {
     polls++;bound=true;data={status:'confirmed',message:'本人已绑定，请选择邮箱并启用',config:{enabled:false,bot_id:'bot-fixture',secret_saved:true,keychain_available:true,account_ids:[],accounts}};
    } else if(path.endsWith('/cancel')) data={ok:true};
    else {
     if(route.request().method()==='POST' && !path.endsWith('/reconnect')) {
      if(saveFail) {saveFail=false;await route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({detail:'模拟保存失败，请重试'})});return;}
      const payload=route.request().postDataJSON();enabled=payload.enabled;selected=payload.account_ids;aiEnabled=!!payload.ai_enabled;
     }
     data={ai_enabled:isWX?aiEnabled:false,ai_available:true,enabled:isWX?enabled:false,account_ids:isWX?selected:[],accounts,keychain_available:true,
      secret_saved:isWX?bound:false,bot_id:isWX&&bound?'bot-fixture':'',connection:{phase:enabled?'connected':'disabled',message:enabled?'已连接 · 仅接受本人指令':'未启用'}};
    }
    await route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
   });
   await page.goto((process.env.MAILAI_FIXTURE_URL||'http://127.0.0.1:18795')+'/?shell='+shell);
   await page.locator('#app-preloader').waitFor({state:'hidden'});
   await page.evaluate(theme=>{applyTheme(theme);showSystemView('remote');},theme);
   await page.locator('#weixin-retry').waitFor({state:'visible'});
   await page.locator('[data-system-panel="remote"]').evaluate(async panel=>{
    panel.scrollTop=panel.scrollHeight;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    panel.scrollTop=0;
   });
   await page.waitForFunction(()=>!document.querySelector('#app[data-settings-motion], [data-system-panel="remote"].scrollbar-visible'));
   assert.equal(reads,1,'Showing and hiding the scrollbar must not reload the connection or replace Retry');
   await page.locator('#weixin-retry').click();
   await page.locator('#weixin-login:not([disabled])').waitFor();
   assert.equal(await page.locator('#weixin-enabled').isDisabled(),true);
   assert.equal(await page.locator('.remote-dingtalk-details').getAttribute('open'),null);
   await page.locator('#weixin-account-options input').first().check();
   await page.locator('#weixin-ai-enabled').check();
   await page.locator('#weixin-login').click();
   await page.locator('#weixin-qr-panel').waitFor({state:'visible'});
   // Hiding the desktop shell may leave document.hidden false. Defer the
   // status heartbeat but keep an already-requested QR exchange alive.
   const beforeHide=reads;
   await page.evaluate(()=>{
    mailaiEnergy.nativeVisibility(1,false);
    mailaiEnergy.reschedule('remote-control',100);
   });
   await page.locator('#weixin-qr-panel').waitFor({state:'hidden'});
   assert.equal(polls,1);
   assert.equal(reads,beforeHide,'Connection status waits for the foreground');
   await Promise.all([
    page.waitForResponse(r=>r.url().endsWith('/api/system/remote-control/weixin') && r.request().method()==='GET'),
    page.evaluate(()=>{mailaiEnergy.nativeVisibility(2,true);mailaiEnergy.resume();}),
   ]);
   assert.equal(reads,beforeHide+1,'Restoring the window catches up exactly once');
   assert.equal(await page.locator('#weixin-ai-enabled').isChecked(),true,'QR must retain AI choice');
   assert.equal(await page.locator('#weixin-account-options input').first().isChecked(),true,'QR confirmation must preserve chosen accounts');
   const privacy=page.locator('.remote-wechat-note');
   assert.equal(await privacy.getAttribute('open'),null);
   await privacy.locator('summary').press('Enter');
   assert.equal(await privacy.locator('p').count(),3);
   for (const paragraph of await privacy.locator('p').all()) assert(await paragraph.isVisible());
   await privacy.locator('summary').press('Space');
   assert(await privacy.locator('p').first().isHidden());
   await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>window.fixtureCopied=text}}));
   await page.locator('[data-remote-copy="最新邮件"]').click();
   assert.equal(await page.evaluate(()=>window.fixtureCopied),'最新邮件');
   for(const command of ['有什么新邮件？','今天有什么重要的？','今天下午两点之后的邮件','更多新邮件','梳理重要邮件','看看今天待办','查看第一项待办','查看原邮件','返回待办','查看第一封的附件','把第二个附件发给我','预览第一个附件']) {
    if(await page.locator('[data-remote-copy="'+command+'"]').count()) {
     const button=page.locator('[data-remote-copy="'+command+'"]').first();
     const group=button.locator('xpath=ancestor::details[1]');
     if(await group.count() && await group.getAttribute('open')===null) await group.locator('summary').click();
     assert(await button.isVisible(),'command should be visible after opening its group: '+command);
     await button.click();
     assert.equal(await page.evaluate(()=>window.fixtureCopied),command);
    } else assert.fail('Missing discoverable phone command: '+command);
   }
   assert.match(await page.locator('#weixin-identity').textContent(),/已绑定/);
   await page.locator('#weixin-account-options input').first().check();
   await page.locator('#weixin-enabled').check();
   saveFail=true;
   await page.locator('#weixin-save').click();
   await page.getByText('模拟保存失败，请重试',{exact:true}).waitFor();
   assert.equal(await page.locator('#weixin-enabled').isChecked(),true,'retain unsaved state on failure');
   await page.locator('#weixin-save').click();
   const login=page.locator('#weixin-login'), reconnect=page.locator('#weixin-reconnect');
   await page.locator('#weixin-connection-state[data-phase="connected"]').waitFor();
   assert(await login.isDisabled(),'a connected account must not allow another login');
   assert(await login.isHidden(),'QR login should disappear after connection');
   assert(await reconnect.isVisible() && await reconnect.isEnabled());
   const [response]=await Promise.all([
    page.waitForResponse(r=>r.url().endsWith('/api/system/remote-control/weixin/reconnect') && r.request().method()==='POST'),
    reconnect.click()
   ]);
   assert(response.ok());
   await page.locator('#weixin-config-feedback').filter({hasText:/正在重新连接/}).waitFor();
   assert(await login.isHidden() && await login.isDisabled());
   assert(await reconnect.isVisible() && await reconnect.isEnabled());
   assert.deepEqual(selected,['fixture-a']);assert(enabled);
   await page.locator('#weixin-account-options input').nth(1).check();
   await page.locator('#weixin-disable').click();
   await page.locator('#weixin-login:not([disabled])').waitFor();assert(!enabled);
   assert(await reconnect.isHidden() && await reconnect.isDisabled());
   assert.deepEqual(selected,['fixture-a'],'closing connection must retain saved permissions, not apply unsaved edits');
   await page.locator('.remote-dingtalk-details summary').click();
   await page.locator('#remote-client-id').fill('my-app');
   await page.locator('#remote-client-secret').fill('fixture-secret');
   await page.locator('#remote-show-secret').click();
   assert.equal(await page.locator('#remote-client-secret').getAttribute('type'),'text');
   await page.locator('#remote-show-secret').click();
   assert.equal(await page.locator('#remote-client-secret').getAttribute('type'),'password');
   await page.waitForTimeout(5200);
   assert.equal(await page.locator('#remote-client-secret').inputValue(),'fixture-secret','polling must preserve unsaved credentials');
   for(const width of [900,1280,1512,2048]) {
    await page.setViewportSize({width,height:900});
    const overflow=await page.locator('[data-system-panel="remote"]').evaluate(el=>el.scrollWidth>el.clientWidth+2);
    assert(!overflow,shell+' '+theme+' '+width+' overflow');
    const layout=await page.evaluate(()=>{
     const box=selector=>document.querySelector(selector).getBoundingClientRect();
     // The scrollport extends through the outer margin. The heading spans the usable content width.
     const panel=box('[data-system-panel="remote"] .settings-page-intro'),grid=box('.remote-settings-grid'),left=box('.remote-channel-stack'),right=box('.remote-setup-guide');
     return {panel:panel.width,grid:grid.width,left:left.width,right:right.width,leftY:left.y,rightY:right.y,
      commandColumns:getComputedStyle(document.querySelector('.remote-command-examples')).gridTemplateColumns.split(' ').length};
    });
    assert(layout.grid>layout.panel*.9,shell+' '+theme+' '+width+' should use panel width');
    const sideBySide=Math.abs(layout.leftY-layout.rightY)<3;
    if(width>=1512) assert(sideBySide,shell+' '+theme+' '+width+' two-column alignment');
    if(width<=900) assert(!sideBySide && layout.rightY>layout.leftY,shell+' '+theme+' '+width+' stacked columns');
    // The settings sidebar and font scale determine the available form width.
    // Intermediate windows may use either layout, provided both columns fit.
    if(sideBySide) assert(layout.left>=360 && layout.right>=360,shell+' '+theme+' '+width+' readable columns');
    else assert(layout.rightY>layout.leftY,shell+' '+theme+' '+width+' stacked columns');
    if(width===2048) assert.equal(layout.commandColumns,2,shell+' '+theme+' wide commands');
   }
   assert.deepEqual(errors,[]);
   await page.locator('[data-system-panel="remote"]').evaluate(el=>el.scrollTop=0);
   await page.screenshot({path:'/tmp/mailai-remote-'+shell+'-'+theme+'.png',fullPage:true});
   await page.close();
  }
  console.log('PASS Mac/Windows light/dark settings, QR pairing, error recovery, scope saving and unsaved-field preservation');
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
