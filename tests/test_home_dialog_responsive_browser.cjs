// Use MAILAI_REWARD_MOTION_FIXTURE=1 tests/workspace_preview.py. All accounts are temporary.
const assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium,webkit}=require('playwright');
const {partition}=require('./helpers/ci-shard.cjs');
const cases=partition(require('./helpers/home-dialog-cases.cjs'));
// Check actual scroll ranges. A dialog can be inside the window while its
// submit button or a group of settings is still below the fold.
const desktopBodies = {
 'contact-editor': '.contact-editor-fields',
 search: '.productivity-body',
 templates: '.productivity-body',
 planner: '#task-planner',
 login: '.mail-login-body',
 import: '#mail-import-dialog .mail-import-body',
 feedback: '.feedback-modal-body',
 cleanup: '#server-cleanup-dialog',
 companion: '.pet-tab-content',
};
async function verifyDesktopFit(page, selector, sizes) {
 const area = page.locator(selector);
 await area.waitFor({state:'visible'});
 for (const [width,height,scale] of sizes) {
  await page.setViewportSize({width,height});
  await page.evaluate(scale=>{
   document.body.style.zoom=scale;
   document.documentElement.style.setProperty('--fz',scale);
   return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  },scale);
  const metrics=await area.evaluate(el=>({
   x:el.scrollWidth-el.clientWidth, y:el.scrollHeight-el.clientHeight,
   width:el.clientWidth, height:el.clientHeight,
  }));
  assert(metrics.width>0 && metrics.height>0 && metrics.x<=2 && metrics.y<=2,
   JSON.stringify({selector,width,height,scale,metrics}));
 }
}

async function verifySecurityPages(page) {
 await page.evaluate(()=>{setI18nLanguage('zh-CN');showRulesView()});
 await page.locator('.rule-scenario-card').first().waitFor();
 await verifyDesktopFit(page,'#rules-view',[[1440,900,1],[1280,720,1]]);
 await page.locator('#btn-toggle-advanced-rules').click();
 await page.locator('#advanced-rules-content').waitFor();
 await page.locator('#btn-toggle-advanced-rules').click();
 await page.evaluate(()=>{hideRulesView();showDashboard()});
 await page.locator('#dashboard-outcome .dashboard-outcome-row').first().waitFor();
 await verifyDesktopFit(page,'#dashboard-view',[[1280,720,1],[1440,900,1.25],[1920,1050,1]]);
 await page.evaluate(()=>hideDashboard());
 await page.setViewportSize({width:1512,height:1000});
}
// The mobile menu gets a larger default hit box on coarse pointers.
async function verifyNarrowReadHeader(browser, url) {
 const page = await browser.newPage({viewport:{width:524,height:844},hasTouch:true,reducedMotion:'reduce'});
 try {
  await page.route('**/api/ui-preferences.js',route=>route.fulfill({contentType:'text/javascript',body:'/* isolated UI state */'}));
  await page.addInitScript(()=>localStorage.setItem('mailai.onboarding.v2',JSON.stringify({deferred:true,mailboxDone:true,aiDone:true})));
  await page.goto(url);
  await page.locator('#app-preloader').waitFor({state:'detached'});
  await page.locator('.email-item').first().click();
  const sender = page.locator('#reading-content .meta-sender-row');
  await sender.waitFor();
  for (const width of [320,390,524,760]) for (const language of ['zh-CN','en']) {
   for (const theme of ['', 'theme_monochrome','theme_baowu']) for (const tone of ['light','dark']) {
    const scale = width === 320 || width === 390 ? 1.25 : 1;
    await page.setViewportSize({width,height:844});
    await page.evaluate(({scale,language,theme,tone})=>{
     document.body.style.zoom=scale;
     document.documentElement.style.setProperty('--fz',scale);
     if(theme)document.documentElement.dataset.rewardTheme=theme;
     else delete document.documentElement.dataset.rewardTheme;
     setI18nLanguage(language);
     applyTheme(tone);
    },{scale,language,theme,tone});
    const result = await sender.evaluate(async row=>{
     await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
     const buttonRects=[...document.querySelectorAll('#btn-mobile-nav,#btn-mobile-more,.topbar .global-actions .nav-action')]
      .filter(node=>node.getClientRects().length).map(node=>({node,box:node.getBoundingClientRect()}))
      .sort((a,b)=>a.box.left-b.box.left);
     const first=buttonRects[0].box;
     const displaced=buttonRects.filter(({node,box},index)=>{
      const prev=buttonRects[index-1]?.box;
      return Math.abs(box.top-first.top)>1 || Math.abs(box.width-first.width)>1 ||
       Math.abs(box.height-first.height)>1 || box.right>innerWidth+1 || box.width<43.9 || box.height<43.9 ||
       (prev&&prev.right>=box.left) ||
       !node.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2));
     }).map(({node})=>node.id);
     const label=row.querySelector('.meta-label');
     const name=row.querySelector('.sender-contact-link>span');
     const address=row.querySelector('.sender-contact-link>small');
     const [labelBox,nameBox,addressBox]=[label,name,address].map(node=>node.getBoundingClientRect());
     const sameLine=Math.abs(addressBox.top-nameBox.top)<=1;
     const senderAligned=Math.abs(labelBox.top-nameBox.top)<=1 && labelBox.right<nameBox.left &&
      (sameLine ? nameBox.right<addressBox.left : nameBox.bottom<=addressBox.top && Math.abs(addressBox.left-nameBox.left)<=1) &&
      addressBox.right<=row.getBoundingClientRect().right+1 &&
      new Set([label,name,address].map(node=>getComputedStyle(node).fontSize)).size===1;
     const more=document.getElementById('btn-mobile-more');
     more.click();
     const secondary=[...document.querySelectorAll('#mobile-more-panel .nav-action')];
     for(const button of secondary) {
       const b=button.getBoundingClientRect();
       if(b.width<43.9 || b.height<43.9 || b.right>innerWidth+1 || !button.innerText.trim() ||
          !button.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2))) displaced.push(button.id);
     }
     more.click();
     return {primary:buttonRects.length,commands:[...buttonRects.map(r=>r.node),...secondary].map(n=>n.id).sort(),displaced,senderAligned};
    });
    assert.deepEqual(result.commands,['btn-compose','btn-contacts','btn-attachments','btn-todos','btn-security-menu','btn-task-center','btn-poll','btn-digest','btn-preferences','btn-mobile-nav','btn-mobile-more'].sort());
    assert([5,6].includes(result.primary) && !result.displaced.length && result.senderAligned, JSON.stringify({width,scale,language,theme,tone,result}));
   }
  }
  await page.setViewportSize({width:320,height:844});
  await page.evaluate(()=>{document.body.style.zoom=1.25;document.documentElement.style.setProperty('--fz',1.25);});
  const more=page.locator('#btn-mobile-more');
  await more.press('Enter');
  await page.keyboard.press('End');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'btn-preferences');
  await page.keyboard.press('Escape');
  assert(await more.evaluate(n=>n===document.activeElement));
  await page.locator('#btn-mobile-nav').tap();
  await page.locator('body.mobile-nav-open').waitFor();
  await page.locator('#sidebar-backdrop').tap({position:{x:310,y:190}});
  for(const [entry,target,exit] of [
    ['btn-compose','compose-modal','#btn-close-compose'],
    ['btn-todos','todo-center','#btn-close-todos'],
    ['btn-contacts','contact-center','#btn-close-contacts'],
    ['btn-attachments','attachment-center','#btn-close-attachments'],
    ['btn-task-center','task-center','#close-task-center'],
    ['btn-digest','digest-modal','#digest-modal .modal-close'],
  ]) {
   const button=page.locator('#'+entry);
   if(!await button.isVisible())await more.tap();
   await button.tap();
   await page.locator('#'+target).waitFor();
   await page.locator(exit).tap();
   await page.locator('#'+target).waitFor({state:'hidden'});
  }
  await more.tap();
  await page.locator('#btn-security-menu').tap();
  await page.locator('#security-menu-popover').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'btn-security-menu');
  await page.keyboard.press('Escape');
  assert(await more.evaluate(n=>n===document.activeElement));
  await page.evaluate(()=>mailaiTaskActivity.update(activeMailAccount().id,{attention:1}));
  assert(await page.locator('.nav-system-cluster #btn-task-center').isVisible());
  assert(await more.evaluate(n=>{const b=n.getBoundingClientRect();return b.right<=innerWidth && b.width>=43.9 && n.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))}));
  await page.route('**/api/poll',route=>route.fulfill({json:{ok:true}}));
  const polled=page.waitForRequest('**/api/poll');
  await page.locator('#btn-poll').tap();await polled;
  await more.tap();
  await page.locator('#btn-preferences').tap();
  await page.locator('#system-view').waitFor();
 } finally { await page.close(); }
 console.log('PASS narrow touch toolbar and sender alignment: 48 language/background/width combinations');
}

async function verifyDismissal(page) {
 await page.emulateMedia({reducedMotion:'no-preference'});
 try {
  const contacts = page.locator('#contact-center');
  const share = page.locator('#share-app-dialog');
  for (const [panel, open, dismiss, animation] of [
   [contacts, () => openContactCenter(), () => contacts.locator('#btn-close-contacts').click(), 'opacity'],
   [share, () => openAppShare(), () => share.locator('[data-dialog-close]').click(), 'mailaiDialogExit'],
   [share, () => openAppShare(), () => page.keyboard.press('Escape'), 'mailaiDialogExit'],
  ]) {
   await page.evaluate(open);
   const close = panel.locator('[data-dialog-close]:visible').first();
   await close.hover();
   await page.waitForFunction(button => getComputedStyle(button.querySelector('svg')).transform !== 'none', await close.elementHandle());
   await panel.evaluate((node, animation) => {
    node.dataset.exitObserved = '';
    const observe = event => {
     const phase = event.type === 'transitionrun' ? event.propertyName : event.animationName;
     if (event.target === node && phase === animation && !event.pseudoElement) {
      if (node.localName === 'dialog' ? node.open : node.classList.contains('hidden')) {
       node.removeEventListener(event.type, observe);
       node.dataset.exitObserved = String(node.getClientRects().length > 0);
      }
     }
    };
    node.addEventListener(animation === 'opacity' ? 'transitionrun' : 'animationstart', observe);
   }, animation);
   await dismiss();
   await panel.waitFor({state:'hidden'});
   assert.equal(await panel.getAttribute('data-exit-observed'), 'true',
     (await panel.getAttribute('id')) + ': The surface remains visible on the first frame of dismissal');
  }
  assert.equal(await share.evaluate(dialog => dialog.returnValue), 'cancel', 'The native cancel result is retained');
  await page.evaluate(() => openContactCenter());
  await contacts.locator('#btn-close-contacts').hover();
  await page.evaluate(async () => {
    closeContactCenter();
    await openContactCenter();
  });
  await contacts.evaluate(node => Promise.all(node.getAnimations().map(a => a.finished.catch(()=>{}))));
  assert(await contacts.evaluate(node => !node.inert && !node.hasAttribute('data-contact-exit') &&
    !node.classList.contains('hidden') && node.getClientRects().length > 0), 'Reopening cancels the previous exit');
  await page.evaluate(() => closeContactCenter());
  await contacts.waitFor({state:'hidden'});
 } finally { await page.emulateMedia({reducedMotion:'reduce'}); }
}

(async()=>{
 const engine=process.env.MAILAI_BROWSER==='webkit'?webkit:chromium;
 const browser=await engine.launch({headless:true});const errors=[];let checked=0;
 const out='build/home-dialog-preview';fs.mkdirSync(out,{recursive:true});
 try {
 const p=await browser.newPage({viewport:{width:1512,height:1000},reducedMotion:'reduce'});
 p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/api/ui-preferences.js',r=>r.fulfill({contentType:'text/javascript',body:'/* isolated UI state */'}));
 await p.addInitScript(()=>localStorage.setItem('mailai.onboarding.v2',JSON.stringify({deferred:true,mailboxDone:true,aiDone:true})));
 await p.goto((process.env.MAILAI_TEST_URL || 'http://127.0.0.1:18795/')+'?shell=macos');await p.locator('#app-preloader').waitFor({state:'detached'});await p.evaluate(()=>initialLoad);
 assert(await p.evaluate(()=>_systemConfig.accounts.every(a=>a.user.endsWith('@example.test'))));
 if (cases.some(([name]) => name === 'contacts')) {
  await verifySecurityPages(p);
  await verifyDismissal(p);
 }
 await p.evaluate(async()=>{for(const item of ['theme_monochrome','theme_baowu'])await api('/api/companion/purchase',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({item,token:crypto.randomUUID()})});await mailaiPet.refresh()});
 const widths=[[390,844,1],[720,844,1.25],[900,640,1.25],[1512,1000,1],[2560,1080,1]];
 for(const[name,selector,open,close]of cases) for(const language of ['zh-CN','en']) {
  await p.setViewportSize({width:1512,height:1000});
  await p.evaluate(language=>{document.body.style.zoom='1';document.documentElement.style.setProperty('--fz','1');setI18nLanguage(language)},language);
  await p.evaluate('('+open.toString()+')()');await p.locator(selector).waitFor({state:'visible'});
  const closeButton = p.locator(selector).locator('[data-dialog-close]:visible').first();
  const closeState = await closeButton.evaluate(button => [
   button.offsetWidth, button.offsetHeight, Boolean(button.querySelector('svg[aria-hidden="true"]')),
   Boolean(button.getAttribute('aria-label')),
  ]);
  const closeSize = selector === '#assistant-panel' ? 32 : 40;
  assert.deepEqual(closeState,[closeSize,closeSize,true,true],name+' uses the shared, labelled close button');
  if (language==='zh-CN' && desktopBodies[name]) {
   const checks=[[1280,720,1],[1440,900,1.25],[900,640,1.25]];
   if(name==='companion') checks.push([900,640,1]);
   if(name==='search'||name==='contact-editor') checks.push([1280,720,1.25]);
   await verifyDesktopFit(p,desktopBodies[name],checks);
  }
  if(language==='zh-CN' && name==='compose') {
   for(const part of ['.compose-card','.compose-card .compose-fields']) {
    await verifyDesktopFit(p,part,[[1200,900,1.5]]);
   }
  }
  if(language==='zh-CN' && name==='signature') {
   await verifyDesktopFit(p,'#signature-manager .signature-list',[[740,820,1]]);
  }
  const sizes=name==='compose-preview' ? [...widths,[740,360,1],[640,320,1.25]] : widths;
  for(const[width,height,scale]of sizes) {
   if(name==='compose-preview' && width===740) await p.evaluate(()=>{
    document.getElementById('compose-cc').value='copy@example.test';
    document.getElementById('compose-message').replaceChildren();
    openComposePreview();
   });
   await p.setViewportSize({width,height});await p.evaluate(scale=>{document.body.style.zoom=scale;document.documentElement.style.setProperty('--fz',scale)},scale);
   // WebKit delivers resize events on the next frame; measure the settled layout.
   await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   for(const theme of ['', 'theme_monochrome','theme_baowu']) {
    if(name==='companion') await p.evaluate(async theme=>{await api('/api/companion/equip',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slot:'theme',item:theme})});await mailaiPet.refresh()},theme);
    else await p.evaluate(theme=>{if(theme)document.documentElement.dataset.rewardTheme=theme;else document.documentElement.removeAttribute('data-reward-theme');},theme);
    for(const mode of ['light','dark']) {
     await p.evaluate(mode=>applyTheme(mode),mode);
     const context={theme,mode,language,name,width,height,scale};
     const metrics=await p.locator(selector).evaluate(n=>{
      const r=n.getBoundingClientRect();
      const scrollRail=b=>{for(let a=b.parentElement;a&&a!==n;a=a.parentElement)if(['auto','scroll'].includes(getComputedStyle(a).overflowX)&&a.scrollWidth>a.clientWidth)return true;return false};
      const clipped=[...n.querySelectorAll('button')].filter(b=>b.getClientRects().length&&!scrollRail(b)).filter(b=>{const q=b.getBoundingClientRect();return q.left< -1||q.right>innerWidth+1}).map(b=>b.id||b.textContent.trim().slice(0,40));
      const overflow=[n,...n.querySelectorAll('.compose-preview-meta')].some(box=>box.scrollWidth>box.clientWidth+2);
      return{x:r.x,y:r.y,right:r.right,bottom:r.bottom,overflow,clipped};
     });
     assert(metrics.x>=-1&&metrics.y>=-1&&metrics.right<=width+1&&metrics.bottom<=height+1&&!metrics.overflow&&!metrics.clipped.length,JSON.stringify({context,metrics}));
     if(name==='compose'&&width===390)assert((await p.locator('.compose-editor').boundingBox()).height>=120,'Narrow composer needs usable writing space');
     if(theme==='theme_baowu'&&mode==='dark'&&language==='en'&&((width===390&&['compose','search','login','todos'].includes(name))||(width===2560&&['compose','contacts','attachments'].includes(name)))) await p.screenshot({path:`${out}/${name}-blue-dark-en-${width}-${process.env.MAILAI_BROWSER||'chromium'}.png`});
     checked++;
    }
   }
  }
  await p.evaluate('('+close.toString()+')()');
  console.log('PASS layout: '+name+' / '+language);
 }
 const shard=process.env.MAILAI_CI_SHARD||'';
 const [shardIndex,shardCount]=shard.split('/');
 if(!shard||shardIndex===shardCount) {
 // All original toolbar commands remain physically reachable on the homepage.
 await p.setViewportSize({width:1512,height:1000});await p.evaluate(()=>{document.body.style.zoom='1';document.documentElement.style.setProperty('--fz','1')});
 await p.locator('.email-item').first().click();await p.waitForFunction(()=>!!selectedEmailDetail);
 for(const language of ['zh-CN','en']) {
  await p.evaluate(language=>setI18nLanguage(language),language);
  for(const[width,height,scale]of widths) {
   await p.setViewportSize({width,height});await p.evaluate(scale=>{document.body.style.zoom=scale;document.documentElement.style.setProperty('--fz',scale)},scale);
   // A viewport change can precede WebKit's MediaQueryList change event.
   // Measure after the real toolbar has moved its controls across the breakpoint.
   await p.waitForFunction(() => document.getElementById('mobile-more-panel')
     .contains(document.getElementById('btn-preferences')) === matchMedia('(max-width:760px)').matches);
   const geometry=await p.evaluate(()=>{
    const header=document.querySelector('.topbar').getBoundingClientRect();
    const commands=['btn-compose','btn-contacts','btn-attachments','btn-todos','btn-security-menu','btn-task-center','btn-poll','btn-digest','btn-preferences','btn-mobile-nav'];
    return{overflow:document.documentElement.scrollWidth>innerWidth+1,bad:commands.map(id=>document.getElementById(id)).filter(n=>n&&n.getClientRects().length).filter(n=>{const r=n.getBoundingClientRect();return r.left< -1||r.right>innerWidth+1||r.bottom>header.bottom+1||!n.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))}).map(n=>n.id)};
   });
   assert(!geometry.overflow&&!geometry.bad.length,JSON.stringify({language,width,scale,geometry}));checked++;
  }
 }
 await verifyNarrowReadHeader(browser,process.env.MAILAI_TEST_URL||'http://127.0.0.1:18795/');
 // Nested Escape closes the confirmation, preserving the attachment preview.
 await p.setViewportSize({width:900,height:640});await p.evaluate(()=>{document.body.style.zoom='1.25';document.documentElement.style.setProperty('--fz','1.25');setI18nLanguage('en');});
 await p.evaluate(()=>document.querySelector('.file-preview').showModal());
 await p.locator('.file-preview').evaluate(dialog=>{
  const b=dialog.getBoundingClientRect();dialog.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:b.left+2,clientY:b.top+2}));
 });
 assert(await p.locator('.file-preview').evaluate(n=>n.open),'Inside border click must retain the preview');
 await p.evaluate(()=>{void mailaiAsk({title:'Keep the preview',confirmText:'Continue'});});
 await p.keyboard.press('Escape');await p.locator('.mailai-question').waitFor({state:'detached'});
 assert(await p.locator('.file-preview').evaluate(n=>n.open),'Escape must leave the underlying preview open');
 await p.keyboard.press('Escape');assert(!await p.locator('.file-preview').evaluate(n=>n.open));
 await p.evaluate(()=>document.getElementById('assistant-document-reply').showModal());
 await p.locator('#assistant-document-reply').evaluate(dialog=>{const b=dialog.getBoundingClientRect();dialog.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:b.left+2,clientY:b.top+2}));});
 assert(await p.locator('#assistant-document-reply').evaluate(n=>n.open));await p.keyboard.press('Escape');
 // Changing languages updates generated choices without altering compose contents or sender.
 await p.evaluate(async()=>{await openCompose();document.getElementById('compose-subject').value='Keep this subject';window.composeAuditSender=document.getElementById('compose-from').value;setI18nLanguage('zh-CN');setI18nLanguage('en');});
 assert.equal(await p.locator('#compose-subject').inputValue(),'Keep this subject');assert.equal(await p.locator('#compose-from').inputValue(),await p.evaluate(()=>composeAuditSender));
 assert(!(await p.locator('#compose-from option:checked').textContent()).includes('当前'));
 assert.equal(await p.locator('#compose-signature-select option').first().textContent(),'No signature');
 await p.setViewportSize({width:390,height:844});await p.evaluate(()=>{document.body.style.zoom='1';document.documentElement.style.setProperty('--fz','1')});
 const format=p.locator('#btn-compose-format'),formatTools=p.locator('#compose-format-tools'),attachmentHint=p.locator('.compose-attachment-hint');
 const editor=p.locator('#compose-message');
 assert.equal(await format.innerText(),'Format');
 assert(await format.locator('span').isVisible());
 assert(await p.locator('#btn-add-attachment span').isVisible());
 assert.equal(await formatTools.isVisible(),false);
 assert.equal(await attachmentHint.isVisible(),false);
 const editorTop=await editor.evaluate(n=>n.getBoundingClientRect().top);
 await editor.fill('Keep this selection');
 await editor.press('ControlOrMeta+a');
 await format.click();
 assert.equal(await format.getAttribute('aria-expanded'),'true');
 assert(await editor.evaluate((n,top)=>n.getBoundingClientRect().top>top,editorTop));
 await formatTools.locator('[data-command="bold"]').click();
 assert.match(await editor.innerHTML(),/font-weight:\s*(?:bold|700)|<b>|<strong>/i);
 await p.locator('.compose-format-tools button').last().focus();assert(await p.locator('.compose-format-tools button').last().evaluate(n=>{const r=n.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth}),'Keyboard can reach the end of the format rail');
 await p.keyboard.press('Escape');
 assert.equal(await formatTools.isVisible(),false);
 assert(await format.evaluate(n=>document.activeElement===n));
 await p.keyboard.press('Enter');
 assert.equal(await p.evaluate(()=>document.activeElement.id),'compose-block-format');
 await p.keyboard.press('Escape');
 await p.locator('.compose-card').dispatchEvent('dragover',{dataTransfer:await p.evaluateHandle(()=>{const data=new DataTransfer();data.items.add(new File(['fixture'],'fixture.txt'));return data;})});
 assert(await attachmentHint.isVisible());
 assert(await attachmentHint.getByText('Drop to attach files').isVisible());
 await p.locator('.compose-card').dispatchEvent('dragleave');
 assert.equal(await attachmentHint.isVisible(),false);
 await p.locator('#compose-attachments-input').setInputFiles({name:'fixture.txt',mimeType:'text/plain',buffer:Buffer.from('fixture only')});
 await attachmentHint.waitFor({state:'visible'});
 assert(await attachmentHint.getByText('Direct attachments · 20 MB per file / 25 MB total').isVisible());
 await p.locator('[data-remove-attachment]').click();
 assert.equal(await attachmentHint.isVisible(),false);
 await p.evaluate(()=>closeCompose());
 }
 await p.evaluate(async()=>{setI18nLanguage('zh-CN');applyTheme('light');await api('/api/companion/equip',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slot:'theme',item:''})});});
 assert.deepEqual(errors,[]);console.log(`PASS ${checked} homepage/dialog layouts: ${cases.length} dialog surfaces, six palettes, two languages, 390–2560px, 125% scaling; nested Escape, inside clicks, language retention and format rail (${process.env.MAILAI_BROWSER||'chromium'}).`);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
