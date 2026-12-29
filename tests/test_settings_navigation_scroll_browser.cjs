// Isolated workspace_preview.py with MAILAI_REWARD_MOTION_FIXTURE=1 only.
const assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium,webkit}=require('playwright');
const {reducedMotion}=require('./helpers/media.cjs');

async function checkSettingsDrawer(page) {
 const trigger=page.locator('#btn-preferences');
 const done=()=>page.waitForFunction(()=>!document.getElementById('app').hasAttribute('data-settings-motion'));
 // Motion reduction must switch views synchronously.
 await page.keyboard.press('Escape');
 assert.equal(await trigger.getAttribute('aria-expanded'),'false');
 assert.equal(await page.locator('#app[data-settings-motion]').count(),0);
 await reducedMotion(page,'no-preference');
 await page.bringToFront();
 await page.waitForFunction(()=>!document.documentElement.hasAttribute('data-ui-motion-paused'));
 for(const [width,height,zoom] of [[1512,875,1],[900,640,1.25],[2560,1080,.92]]) {
  await page.setViewportSize({width,height});
  const start=await page.evaluate(zoom=>{
   document.body.style.zoom=zoom;
   document.documentElement.style.setProperty('--fz',zoom);
   const list=document.getElementById('email-list');
   list.scrollTop=90;
   return {scroll:list.scrollTop,top:document.querySelector('.layout').getBoundingClientRect().top};
  },zoom);
  for (const opening of [true,false]) {
   // Sample the actual compositor animation without relying on frame timing.
   const frame=await page.evaluate(opening=>{
    const view=document.getElementById('system-view'),mail=document.querySelector('.layout');
    document.getElementById(opening?'btn-preferences':'btn-close-system').click();
    const animation=view.getAnimations().find(a=>a.id==='mailai-settings-drawer');
    if(!animation) return {missing:true};
    animation.pause();
    const rect=node=>node.getBoundingClientRect();
    const sample=fraction=>{
     animation.currentTime=animation.effect.getTiming().duration*fraction;
     return [view,view.querySelector('.system-header'),view.querySelector('.system-tabs'),view.querySelector('.system-panel:not(.hidden) .settings-page-intro')].map(node=>rect(node).top);
    };
    const first=sample(.15),last=sample(.8);
    const frame={first,last,header:rect(document.querySelector('.topbar')).bottom,mail:rect(mail).top,
     height:rect(view).height,hidden:view.inert,blocked:mail.inert,viewport:innerHeight};
    animation.play();
    return frame;
   },opening);
   const message=JSON.stringify({width,height,zoom,opening,frame});
   assert(!frame.missing && frame.hidden===!opening && frame.blocked===opening,message);
   assert(Math.abs(frame.header-start.top)<2 && Math.abs(frame.mail-start.top)<2,message);
   assert(Math.abs(frame.height+frame.header-frame.viewport)<2,message);
   const distance=frame.last[0]-frame.first[0];
   assert((opening?-distance:distance)>frame.height*.3,message);
   assert(frame.last.every((y,i)=>Math.abs(y-frame.first[i]-distance)<2),message);
   await done();
   assert.equal(await trigger.getAttribute('aria-expanded'),String(opening));
   if(opening) {
    await page.locator('[data-system-tab="ai"]').click();
    assert.equal(await page.locator('#app[data-settings-motion]').count(),0,'Tabs must not replay the drawer');
   }
  }
  assert.equal(await page.locator('#email-list').evaluate(el=>el.scrollTop),start.scroll,'Preserve the mail list position');
 }
 // A rapid second press reverses in place. Forced navigation and pausing
 // motion must not leave an inert mailbox or an invisible click target.
 const reversal=await page.evaluate(()=>{
  const button=document.getElementById('btn-preferences'),view=document.getElementById('system-view');
  button.click();
  const slide=view.getAnimations().find(a=>a.id==='mailai-settings-drawer');
  slide.pause();slide.currentTime=90;
  const top=view.getBoundingClientRect().top;
  button.click();
  return {same:view.getAnimations().includes(slide),jump:Math.abs(top-view.getBoundingClientRect().top)};
 });
 assert(reversal.same && reversal.jump<=1,JSON.stringify(reversal));
 await done();
 await trigger.press('Enter');
 await page.evaluate(()=>document.documentElement.setAttribute('data-ui-motion-paused',''));
 await done();
 assert.equal(await page.evaluate(()=>document.activeElement.dataset.systemTab),'preferences');
 await page.keyboard.press('Escape');
 assert.equal(await page.evaluate(()=>document.activeElement.id),'btn-preferences');
 assert.equal(await page.locator('#app[data-settings-motion]').count(),0);
 await page.evaluate(()=>{document.documentElement.removeAttribute('data-ui-motion-paused');showSystemView('guide');hideSystemView(true);});
 assert.equal(await page.locator('#app[data-settings-motion],.layout[inert],#system-view[inert],#system-view:visible').count(),0);
}
async function checkSecurityTransition(page) {
 const done=()=>page.waitForFunction(()=>!document.querySelector('#app[data-security-motion],#app[data-settings-motion]'));
 const stationary=async()=>{
  await done();
  assert.equal(await page.locator('#app>[inert],#app>[data-workspace-layer]').count(),0);
 };
 await page.bringToFront();
 await page.waitForFunction(()=>!document.documentElement.hasAttribute('data-ui-motion-paused'));
 for(const [width,height,scale] of [[1512,875,1],[900,640,1.25],[2560,1080,.92],[740,740,1]]) {
  await page.setViewportSize({width,height});
  const mail=await page.evaluate(scale=>{
   document.body.style.zoom=scale;
   document.documentElement.style.setProperty('--fz',scale);
   const list=document.getElementById('email-list');
   list.scrollTop=93;
   return list.scrollTop;
  },scale);
  for(const name of ['dashboard','rules']) {
   if (width<=760) await page.locator('#btn-mobile-more').click();
   await page.locator('#btn-security-menu').click();
   const frame=await page.evaluate(name=>{
    const rect=node=>node.getBoundingClientRect();
    const menu=document.getElementById('btn-'+name);
    const source=rect(menu),bar=rect(document.querySelector('.topbar'));
    menu.click();
    const view=document.getElementById(name+'-view');
    const animation=view.getAnimations().find(a=>a.id==='mailai-security-expand');
    if(!animation)return {missing:true};
    animation.pause();
    const sample=fraction=>{
     animation.currentTime=animation.effect.getTiming().duration*fraction;
     const {x,y,width,height}=rect(view);
     return {x,y,width,height};
    };
    const first=sample(0),middle=sample(.23),last=sample(1);
    const back=document.querySelector('[data-workspace-layer="back"]');
    const data={first,middle,last,top:bar.bottom,
     dx:first.x+first.width/2-source.x-source.width/2,
     dy:first.y+first.height/2-source.y-source.height/2,
     trigger:source.width,back:back.id,locked:back.inert,
     fixed:rect(back).top-bar.bottom,toolbar:rect(document.querySelector('.topbar')).bottom-bar.bottom,
     keyboard:document.activeElement===view.querySelector('h2')};
    animation.finish();
    return data;
   },name);
   const message=JSON.stringify({width,height,scale,name,frame});
   assert(!frame.missing&&frame.locked&&frame.keyboard,message);
   assert.equal(frame.back,name==='dashboard'?'':'dashboard-view',message);
   assert(Math.abs(frame.dx)<2&&Math.abs(frame.dy)<2,message);
   assert(Math.abs(frame.fixed)<2&&Math.abs(frame.toolbar)<2,message);
   const {first,middle,last}=frame;
   assert(first.width>=frame.trigger-2&&first.width<middle.width&&middle.width<last.width,message);
   assert(Math.abs(middle.width/middle.height-last.width/last.height)<.02,'Undistorted page '+message);
   assert(Math.abs(last.y-frame.top)<2&&Math.abs(last.width-width)<2,message);
   await stationary();
  }
  await page.keyboard.press('Escape');
  await stationary();
  assert.equal(await page.evaluate(()=>document.activeElement.id),width<=760?'btn-mobile-more':'btn-security-menu');
  assert.equal(await page.locator('#email-list').evaluate(el=>el.scrollTop),mail);
 }
 await page.setViewportSize({width:1512,height:875});
 const reversal=await page.evaluate(()=>{
  const view=document.getElementById('dashboard-view');
  showDashboard();
  const animation=view.getAnimations().find(a=>a.id==='mailai-security-expand');
  animation.pause();animation.currentTime=125;
  const before=view.getBoundingClientRect().width;
  hideDashboard();
  return view.getAnimations().includes(animation)&&Math.abs(view.getBoundingClientRect().width-before)<1;
 });
 assert(reversal,'Immediate return should reverse the same motion');
 await stationary();
 await page.evaluate(()=>{showRulesView();showSystemView();showDashboard();document.documentElement.setAttribute('data-ui-motion-paused','')});
 await stationary();
 assert(await page.locator('#dashboard-view').isVisible());
 await page.evaluate(()=>{hideDashboard();document.documentElement.removeAttribute('data-ui-motion-paused')});
 await reducedMotion(page,'reduce');
 await page.evaluate(()=>{showRulesView();showDashboard();hideDashboard()});
 assert.equal(await page.locator('#app[data-security-motion],#app>[data-workspace-layer],#app>[inert]').count(),0);
}

(async()=>{
 const browser=await(process.env.MAILAI_BROWSER==='webkit'?webkit:chromium).launch({headless:true});
 try{
 const page=await browser.newPage({viewport:{width:1512,height:1000},reducedMotion:'reduce'}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto(process.env.MAILAI_TEST_URL || 'http://127.0.0.1:18795/?shell=macos');await page.locator('#app-preloader').waitFor({state:'detached'});
 await page.evaluate(()=>initialLoad);
 assert(await page.evaluate(()=>_systemConfig.accounts.every(a=>a.user.endsWith('@example.test'))));
 await page.evaluate(async()=>{for(const item of ['theme_monochrome','theme_baowu'])await api('/api/companion/purchase',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({item,token:crypto.randomUUID()})});await mailaiPet.refresh();showSystemView('maintenance');});
 const out='build/settings-navigation-preview';fs.mkdirSync(out,{recursive:true});let checked=0;
 for(const theme of ['', 'theme_monochrome','theme_baowu']) for(const mode of ['light','dark']) for(const language of ['zh-CN','en']) for(const width of [390,1512,2560]){
  await page.setViewportSize({width,height:1000});
  await page.evaluate(async({theme,mode,language})=>{await api('/api/companion/equip',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slot:'theme',item:theme})});await mailaiPet.refresh();applyTheme(mode);setI18nLanguage(language);selectSystemTab('maintenance');window.dispatchEvent(new Event('blur'));},{theme,mode,language});
  const state=await page.evaluate(()=>{
   const panel=document.querySelector('[data-system-panel="maintenance"]'),nav=document.getElementById('system-tabs');
   const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d');
   const paint=color=>{ctx.fillStyle=color;ctx.fillRect(0,0,1,1);};
   const luminance=()=>{const c=[...ctx.getImageData(0,0,1,1).data].slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});return c[0]*.2126+c[1]*.7152+c[2]*.0722;};
   const contrast=[...nav.querySelectorAll('button')].map(button=>{
    ctx.clearRect(0,0,1,1);paint('#fff');const ancestors=[];for(let n=button;n;n=n.parentElement)ancestors.unshift(n);
    ancestors.forEach(n=>paint(getComputedStyle(n).backgroundColor));const bg=luminance();
    paint(getComputedStyle(button).color);const fg=luminance();
    return{tab:button.dataset.systemTab,ratio:(Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05)};
   });
   return{contrast,bad:[...nav.querySelectorAll('button')].filter(n=>getComputedStyle(n).borderTopWidth!=='0px'||getComputedStyle(n).boxShadow!=='none').map(n=>n.dataset.systemTab),active:nav.querySelector('[aria-current="page"]').dataset.systemTab,indicator:getComputedStyle(nav.querySelector('.active'),'::after').content,background:getComputedStyle(nav).backgroundColor,overflow:document.documentElement.scrollWidth>innerWidth+1,nativeWidth:getComputedStyle(panel).scrollbarWidth,gutter:panel.offsetWidth-panel.clientWidth,color:getComputedStyle(panel).scrollbarColor,thumb:getComputedStyle(panel,'::-webkit-scrollbar-thumb').backgroundColor};
  });
  assert.deepEqual(state.bad,[],JSON.stringify({theme,mode,language,width,state}));assert.equal(state.active,'maintenance');assert.equal(state.indicator,'none');assert(!state.overflow);
  assert.deepEqual(state.contrast.filter(n=>n.ratio<4.5),[],JSON.stringify({theme,mode,language,width,state}));
  assert.equal(state.background,'rgba(0, 0, 0, 0)','Navigation remains open to the theme canvas');
  // A transparent computed color can still paint a gray native WKWebView thumb.
  assert.equal(state.nativeWidth,'none',JSON.stringify({theme,mode,language,width,state}));
  assert.equal(state.gutter,0,'Idle removes the native scrollbar itself');
  // Keep theme colors transparent as well for older engines.
  if(state.color)assert.equal(state.color,'rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)');
  if(state.thumb)assert.equal(state.thumb,'rgba(0, 0, 0, 0)');
  if((theme==='theme_monochrome'&&mode==='light'&&language==='zh-CN'&&width===1512)||(theme==='theme_baowu'&&mode==='dark'&&language==='en'&&[390,2560].includes(width)))await page.screenshot({path:`${out}/${theme}-${mode}-${language}-${width}-${process.env.MAILAI_BROWSER||'chromium'}.png`});checked++;
  if(language==='zh-CN'&&width===1512){
   for(const tab of ['preferences','account','ai','xiaoyou','remote','maintenance','guide','about']){
    await page.evaluate(tab=>selectSystemTab(tab),tab);
    assert.equal(await page.locator('#system-tabs').evaluate(n=>getComputedStyle(n).backgroundColor),'rgba(0, 0, 0, 0)',`${theme} ${mode} ${tab}: no enclosing navigation surface`);
   }
   await page.evaluate(()=>selectSystemTab('preferences'));
   await page.screenshot({path:`${out}/navigation-${theme||'default'}-${mode}-${process.env.MAILAI_BROWSER||'chromium'}.png`});
  }
 }
 await page.setViewportSize({width:1512,height:760});await page.evaluate(()=>{selectSystemTab('maintenance');setI18nLanguage('zh-CN');window.dispatchEvent(new Event('blur'));});
 const panel=page.locator('[data-system-panel="maintenance"]');
 const header=page.locator('.system-header'),headerTop=(await header.boundingBox()).y;
 for(const id of ['btn-import-client-mail','btn-run-diagnostics','btn-create-backup','btn-export-portable','btn-server-cleanup']) {
  assert(await panel.locator('#'+id).evaluate(el=>{
   el.scrollIntoView({block:'center',behavior:'instant'});
   const r=el.getBoundingClientRect(),bounds=el.closest('.system-panel').getBoundingClientRect();
   return r.top>=bounds.top && r.bottom<=bounds.bottom && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  }),id+' must be fully reachable within the maintenance panel');
 }
 assert.equal((await header.boundingBox()).y,headerTop,'Moving between maintenance actions keeps the header fixed');
 assert.equal(await page.evaluate(()=>document.scrollingElement.scrollTop),0);
 // Exercise native scrolling with the full cleanup instructions in a small desktop window.
 await page.setViewportSize({width:900,height:640});
 const steps=panel.locator('.maintenance-cleanup-info summary');
 assert(await panel.locator('.maintenance-cleanup-note').isVisible());
 await steps.press('Enter');
 assert.equal(await panel.locator('.maintenance-cleanup-steps li:visible').count(),3);
 assert(await panel.evaluate(n=>n.scrollHeight>n.clientHeight+2),'Expanded instructions need accessible overflow');
 await panel.evaluate(n=>{n.scrollTop=0});await page.waitForFunction(()=>!document.querySelector('[data-system-panel="maintenance"]').classList.contains('scrollbar-visible'));
 const contentGeometry=()=>panel.evaluate(n=>{const r=n.firstElementChild.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width,gutter:n.offsetWidth-n.clientWidth,padding:getComputedStyle(n).paddingRight,reserved:n.style.getPropertyValue('--settings-scrollbar-size'),probe:(()=>{const p=document.querySelector('.settings-scrollbar-probe');return {gutter:p.offsetWidth-p.clientWidth,width:getComputedStyle(p).scrollbarWidth,color:getComputedStyle(p).scrollbarColor}})()}});
 const geometryBefore=await contentGeometry(),bounds=await panel.boundingBox();
 await page.mouse.move(bounds.x+100,bounds.y+100);await page.mouse.wheel(0,420);
 await page.waitForFunction(()=>{const n=document.querySelector('[data-system-panel="maintenance"]');return n.scrollTop>0&&n.classList.contains('scrollbar-visible')});
 assert.equal(await panel.evaluate(n=>getComputedStyle(n).scrollbarWidth),'thin');
 const geometryActive=await contentGeometry();
 assert(Math.abs(geometryActive.width-geometryBefore.width)<=1,JSON.stringify({message:'Revealing the native scrollbar must preserve content width',geometryBefore,geometryActive}));
 await page.waitForFunction(()=>!document.querySelector('[data-system-panel="maintenance"]').classList.contains('scrollbar-visible'));
 assert.equal(await panel.evaluate(n=>getComputedStyle(n).scrollbarWidth),'none');
 assert.equal(await panel.evaluate(n=>n.offsetWidth-n.clientWidth),0);
 assert(Math.abs((await contentGeometry()).width-geometryBefore.width)<=1,'Hiding the native scrollbar must preserve content width');
 // A stationary pointer at the right edge must not hold the thumb open forever.
 await page.mouse.move(bounds.x+bounds.width-3,bounds.y+120);
 await page.waitForFunction(()=>document.querySelector('[data-system-panel="maintenance"]').classList.contains('scrollbar-visible'));
 await page.waitForFunction(()=>!document.querySelector('[data-system-panel="maintenance"]').classList.contains('scrollbar-visible'));
 // Preserve the thumb while dragging; cancellation and blur always release it.
 await panel.evaluate(n=>{const r=n.getBoundingClientRect();n.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,clientX:r.right-3,clientY:r.top+100}));});
 // Wait past the idle deadline to verify a held thumb remains available.
 await page.waitForTimeout(1100);
 assert(await panel.evaluate(n=>n.classList.contains('scrollbar-visible')));
 await page.evaluate(()=>window.dispatchEvent(new PointerEvent('pointercancel')));
 await page.waitForFunction(()=>!document.querySelector('[data-system-panel="maintenance"]').classList.contains('scrollbar-visible'));
 // Recover even when native scrollbar chrome consumes pointerup.
 await panel.evaluate(n=>{const r=n.getBoundingClientRect();n.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,buttons:1,clientX:r.right-3,clientY:r.top+100}));n.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,buttons:0,clientX:r.left+80,clientY:r.top+100}));});
 await page.waitForFunction(()=>!document.querySelector('[data-system-panel="maintenance"]').classList.contains('scrollbar-visible'));
 await panel.evaluate(n=>n.dispatchEvent(new Event('scroll')));assert(await panel.evaluate(n=>n.classList.contains('scrollbar-visible')));
 await page.locator('[data-system-tab="preferences"]').click();assert(!await panel.evaluate(n=>n.classList.contains('scrollbar-visible')));
 await page.locator('[data-system-tab="preferences"]').focus();await page.keyboard.press('End');
 assert.equal(await page.locator('#system-tabs [aria-current="page"]').getAttribute('data-system-tab'),'about');
 assert.equal(await page.locator('#system-tabs .active').evaluate(n=>getComputedStyle(n).outlineStyle),'solid','Keyboard focus remains visible');
 await checkSettingsDrawer(page);
 await checkSecurityTransition(page);
 assert.deepEqual(errors,[]);console.log(`PASS ${checked} navigation/scroll palettes and bilingual widths; real wheel, stable gutter, drag cancellation, keyboard focus and reversible settings and security transitions (${process.env.MAILAI_BROWSER||'chromium'}).`);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
