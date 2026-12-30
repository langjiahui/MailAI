// Isolated workspace_preview.py; synthetic mailboxes only, no outgoing actions.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('playwright');
async function run(engine){
 const browser=await engine.launch();
 try{
  const p=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'}),errors=[];
  await p.addInitScript(()=>localStorage.setItem('mailai.onboarding.v2',JSON.stringify({deferred:true,mailboxDone:true,aiDone:true})));
  p.on('pageerror',error=>errors.push(error.message));
  // networkidle may have fired earlier on this document. A language change
  // can still start a mailbox refresh and a follow-up label request.
  const pending=new Set();
  let requests=0;
  p.on('request',r=>{pending.add(r);requests++;});
  p.on('requestfinished',r=>pending.delete(r));
  p.on('requestfailed',r=>pending.delete(r));
  const key='mailai.assistant.dockWidth.v1';
  const handle=p.locator('#assistant-dock-divider'),panel=p.locator('#assistant-panel');
  const value=()=>handle.getAttribute('aria-valuenow').then(Number);
  async function settle(){await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));}
  async function navigate(action){
   // Finish the delayed startup workflow read on every document, then drain
   // periodic reads before teardown so WebKit cannot report an aborted fetch.
   if(p.url()!=='about:blank'){
    await p.evaluate(()=>mailaiEnergy.pause());
    await p.waitForLoadState('networkidle');
    const deadline=Date.now()+10000;
    for(;;){
     const before=requests;
     await settle();
     if(!pending.size&&before===requests)break;
     assert(Date.now()<deadline,'Mailbox requests did not settle before reload');
    }
   }
   const workflow=p.waitForResponse(response=>new URL(response.url()).pathname==='/api/productivity/workflow');
   await action();await workflow;
  }
  async function reading(){
   await p.locator('#app-preloader').waitFor({state:'hidden'});
   await p.locator('#email-list .email-item').first().waitFor();
   assert(await p.evaluate(()=>_systemConfig.accounts.every(a=>a.user.endsWith('@example.test'))));

   await p.locator('#email-list .email-item').first().click();await p.waitForFunction(()=>!!selectedEmailDetail);
   await p.evaluate(()=>openAssistant());await handle.waitFor();await settle();
  }
  async function geometry(){
   const result=await p.evaluate(()=>{
    const rect=n=>{const r=n.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width,top:r.top,bottom:r.bottom}};
    const h=document.getElementById('assistant-dock-divider');
    return {panel:rect(document.getElementById('assistant-panel')),reading:rect(document.querySelector('.reading-pane')),divider:rect(h),zoom:parseFloat(getComputedStyle(document.body).zoom)||1,viewport:innerWidth,overflow:document.documentElement.scrollWidth>innerWidth+1,value:Number(h.getAttribute('aria-valuenow'))};
   });
   assert(!result.overflow,JSON.stringify(result));
   assert(Math.abs(result.panel.right-result.viewport)<1.5,'Docked assistant must reach the window edge: '+JSON.stringify(result));
   assert(result.reading.width/result.zoom>=439,JSON.stringify(result));
   assert(Math.abs(result.reading.right-result.panel.left)<2,JSON.stringify(result));
   assert(Math.abs(result.panel.width/result.zoom-result.value)<2,JSON.stringify(result));
   assert(Math.abs((result.divider.left+result.divider.right)/2-result.panel.left)<2,JSON.stringify(result));
   const clearance=await panel.evaluate(n=>{
    const edge=n.getBoundingClientRect().left;
    return [...n.querySelectorAll('.assistant-head,.companion-hub-launch,.assistant-composer,.assistant-bubble')].every(child=>child.getBoundingClientRect().left>=edge-1);
   });
   assert(clearance,'Divider stays outside the assistant content');
   return result;
  }
  await navigate(()=>p.goto((process.env.MAILAI_FIXTURE_URL||'http://127.0.0.1:18795')+'/?shell=macos'));
  await p.locator('#app-preloader').waitFor({state:'hidden'});await p.locator('#email-list .email-item').first().waitFor();
  assert(await p.evaluate(()=>_systemConfig.accounts.every(a=>a.user.endsWith('@example.test'))));
  // Normal motion must keep the seam at the column boundary throughout opening,
  // not cache a transformed intermediate rectangle inside the conversation.
  await p.emulateMedia({reducedMotion:'no-preference'});
  await p.locator('#email-list .email-item').first().click();await p.waitForFunction(()=>!!selectedEmailDetail);
  for(const [width,zoom] of [[1440,1],[1600,1.25],[2048,1.3],[2048,1.25]]){
   await p.setViewportSize({width,height:1000});
   await p.evaluate(z=>{document.body.style.zoom=z;document.documentElement.style.setProperty('--fz',z);closeAssistant();},zoom);
   await panel.waitFor({state:'hidden'});
   const first=await p.evaluate(async()=>{
    openAssistant();
    await new Promise(requestAnimationFrame);
    return {
     launcher:getComputedStyle(document.getElementById('assistant-orb')).visibility,
     reading:document.querySelector('.reading-pane').getBoundingClientRect().width,
     dividerInert:document.getElementById('assistant-dock-divider').inert,
    };
   });
   assert.equal(first.launcher,'hidden','The launcher disappears on the first frame of opening');
   assert(!first.dividerInert && first.reading/zoom>=439,'The first frame already fits the reader and divider');
   await handle.waitFor();
   for(let frame=0;frame<24;frame++){await settle();await geometry();}
   assert.equal(await panel.evaluate(n=>getComputedStyle(n).transform),'none');
   const exit=await panel.evaluate(async node=>{
    const shape=()=>{
      const {left,top,width,height}=node.getBoundingClientRect();
      return {left,top,width,height,radius:getComputedStyle(node).borderRadius};
    };
    const before=shape();
    const result=closeAssistant();
    await Promise.resolve();
    const state={before,closing:node.classList.contains('closing'),during:shape(),inert:node.inert,
      dividerInert:document.getElementById('assistant-dock-divider').inert,
      launcher:getComputedStyle(document.getElementById('assistant-orb')).visibility};
    await result;
    const layout=document.querySelector('.layout');
    state.restored=layout.getBoundingClientRect().width;
    state.transitions=[...layout.getAnimations(),...layout.querySelector('.list-pane').getAnimations()]
      .map(a=>a.transitionProperty).filter(name=>['margin-right','width','flex-basis'].includes(name));
    return state;
   });
   assert(exit.closing&&exit.inert,'The outgoing pane becomes noninteractive');
   assert(exit.dividerInert && exit.launcher==='hidden','The divider and launcher stay inactive during dismissal');
   assert.deepEqual(exit.during,exit.before,'The outgoing pane keeps its docked geometry during the fade');
   assert.deepEqual(exit.transitions,[],'Closing must not start a second layout animation');
   assert(Math.abs(exit.restored-width)<2,'Mail gets its full width back as soon as dismissal finishes');
   await panel.waitFor({state:'hidden'});
   await p.waitForFunction(()=>!document.body.matches('.assistant-split,.assistant-docked'));
  }
  await p.emulateMedia({reducedMotion:'reduce'});
  await p.evaluate(()=>{closeAssistant();selectedEmailId=null;selectedEmailDetail=null;});await panel.waitFor({state:'hidden'});
  // Native font restoration can leave --fz and the effective body zoom out of
  // step for a frame (or on an older webview). Welcome controls must still fit.
  await p.evaluate(()=>{openAssistant();renderAssistantWelcome();});
  for(const [width,height,zoom,font] of [[2048,1188,1,.85],[1440,900,.85,1],[1440,640,1.25,1.25],[1280,720,.95,.95],[1920,1080,1.1,1.1]]){
    await p.setViewportSize({width,height});
    await p.evaluate(({zoom,font})=>{document.body.style.zoom=zoom;document.documentElement.style.setProperty('--fz',font);updateAssistantPlacement();},{zoom,font});
    await settle();
    const bounds=await p.evaluate(()=>{
      const rect=node=>{const r=node.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};};
      return {panel:rect(document.getElementById('assistant-panel')),pane:rect(document.querySelector('.reading-pane')),close:rect(document.getElementById('assistant-close')),input:rect(document.getElementById('assistant-input')),home:document.body.classList.contains('assistant-home')};
    });
    for(const name of ['panel','close','input']){
      const r=bounds[name];assert(r.left>=-1&&r.right<=width+1&&r.top>=-1&&r.bottom<=height+1,JSON.stringify({engine:engine.name(),width,height,zoom,font,name,bounds}));
    }
    if(bounds.home){assert(Math.abs(bounds.panel.left-bounds.pane.left)<2);assert(Math.abs(bounds.panel.right-bounds.pane.right)<2);}
    await p.locator('#assistant-input').fill('Synthetic draft survives resize');
  }
  assert.equal(await p.locator('#assistant-input').inputValue(),'Synthetic draft survives resize');
  await p.locator('#assistant-input').fill('');
  // Measure the usable content box, since several views keep the scrollbar at the pane edge.
  await p.setViewportSize({width:1920,height:1080});
  await p.evaluate(()=>{
   document.body.style.zoom='1';
   document.documentElement.style.setProperty('--fz','1');
   document.getElementById('reading-content').classList.add('hidden');
   updateAssistantPlacement();
  });
  await settle();
  assert(await p.locator('body.assistant-home').count());
  const toggle=async id=>{
    const direct=p.locator('#assistant-'+id);
    if(await direct.isVisible())await direct.click();
    else{
      await p.locator('#assistant-overflow').click();
      await p.locator('#assistant-overflow-list button').filter({hasText:await direct.getAttribute('title')}).click();
    }
    await settle();
  };
  const picker=p.locator('#assistant-layout-menu');
  const choose=async mode=>{
    await toggle('layout');
    assert.equal(await picker.locator('.layout-thumb').count(),3);
    assert.equal(await picker.locator('[aria-checked=true]').count(),1);
    const bounds=await picker.boundingBox();
    assert(bounds.x>=0 && bounds.x+bounds.width<=p.viewportSize().width+1,JSON.stringify(bounds));
    await picker.locator('[data-layout='+mode+']').click();await settle();
    assert(await picker.isHidden());
  };
  // Skill reports still use the temporary wide reader, independently of the layout picker.
  const toggleReportWidth=async()=>{await p.evaluate(()=>mailaiAssistantDivider.toggleExpanded());await settle();};
  const composerWidth=async()=> (await panel.locator('.assistant-composer').boundingBox()).width;
  const normal=await composerWidth();
  // Tasks and skills replace their loading placeholders with a new body.
  // Wait for the actual controls before measuring the usable content width.
  for(const [view,selector] of [
   ['briefing','#secretary-content'],
   ['tasks','.task-lib-body:has(> .task-lib-head)'],
   ['skills','.skill-body:has(.skill-tools)'],
   ['library','#assistant-library-results'],
   ['chat','.assistant-welcome'],
  ]){
   const tab=p.locator(view==='library'?'[data-library-open="library"]':'[data-secretary-view="'+view+'"]');
   await p.locator('#assistant-overflow').click();await tab.focus();await tab.click();
   const content=panel.locator(selector);
   await content.waitFor();await settle();
   // An async refresh can replace the child between locating it and evaluating
   // its bounds. Read both rectangles from the live panel in the same task.
   const box=await panel.evaluate((root,selector)=>{
    const elements=root.querySelectorAll(selector);
    if(elements.length!==1)throw new Error('Expected a single live view for '+selector);
    const el=elements[0];
    const outer=root.getBoundingClientRect(),r=el.getBoundingClientRect(),s=getComputedStyle(el);
    const left=r.left-outer.left+parseFloat(s.paddingLeft),right=outer.right-r.right+parseFloat(s.paddingRight);
    return {left,right,width:outer.width-left-right,panel:outer.width,overflow:el.scrollWidth-el.clientWidth};
   },selector);
   const message=JSON.stringify({view,box,normal});
   assert(box.width>box.panel*.85&&Math.abs(box.width-normal)<20,message);
   assert(Math.min(box.left,box.right)>=30&&Math.abs(box.left-box.right)<20&&box.overflow<=1,message);
   if(view==='library')await p.locator('#assistant-history-back').click();
  }
  await toggleReportWidth();assert(await composerWidth()>normal+20);
  await toggleReportWidth();assert.equal(await composerWidth(),normal);
  await toggle('float');
  const floating=await panel.boundingBox();
  await toggleReportWidth();assert((await panel.boundingBox()).width>900);
  await toggle('float');await toggleReportWidth();await toggle('float');
  assert.deepEqual(await panel.boundingBox(),floating,'Leaving wide mode restores the saved floating layout');
  await toggle('float');
  await p.evaluate(()=>{document.body.style.zoom='1';document.documentElement.style.setProperty('--fz','1');closeAssistant();});
  await p.setViewportSize({width:1512,height:1000});await settle();

  await p.evaluate(k=>{localStorage.removeItem(k);setI18nLanguage(I18N_DEFAULT_LANG);},key);await navigate(()=>p.reload());await reading();
  assert.equal(await value(),420);await geometry();
  assert.equal((await p.locator('#mailbox-rail').boundingBox()).width,56);
  assert(await p.locator('#email-list .email-item.selected').isVisible());
  assert.notEqual(await p.evaluate(()=>localStorage.getItem(SIDEBAR_COMPACT_KEY)),'1');
  // A quiet seam keeps the workspace boundary visible; intent reveals the grip.
  const paints=()=>handle.evaluate(n=>['::before','::after'].map(pseudo=>getComputedStyle(n,pseudo).backgroundColor));
  await p.mouse.move(10,10);
  const restingPaint=await paints();
  assert.notEqual(restingPaint[0],'rgba(0, 0, 0, 0)','Assistant boundary stays visible at rest');
  assert.equal(restingPaint[1],'rgba(0, 0, 0, 0)','Resize grip stays quiet at rest');
  assert.equal(await handle.evaluate(n=>getComputedStyle(n,'::before').width),'1px');
  assert.equal(await panel.evaluate(n=>getComputedStyle(n,'::before').content),'none');
  await panel.evaluate(n=>{
    const root=document.documentElement,original=root.getAttribute('data-reward-theme');
    try{
      for(const theme of ['', 'theme_monochrome', 'theme_baowu']){
        if(theme)root.dataset.rewardTheme=theme;else root.removeAttribute('data-reward-theme');
        if(getComputedStyle(n).boxShadow!=='none')throw Error('Docked assistant must not cast a permanent divider shadow: '+theme);
      }
    }finally{if(original===null)root.removeAttribute('data-reward-theme');else root.setAttribute('data-reward-theme',original);}
  });
  await handle.hover();
  await p.waitForFunction(()=>getComputedStyle(document.getElementById('assistant-dock-divider'),'::after').backgroundColor!=='rgba(0, 0, 0, 0)');
  assert.notEqual((await paints())[0],restingPaint[0],'Hover strengthens the boundary');
  await p.evaluate(()=>{
   const r=document.querySelector('.reading-pane');document.getElementById('reading-content').insertAdjacentHTML('beforeend','<div style="height:4000px">Fixture reading continuation</div>');r.scrollTop=250;
   const m=document.getElementById('assistant-messages');
   m.classList.remove('is-welcome');
   m.innerHTML='<div class="assistant-message bot"><div class="assistant-bubble">Fixture conversation continuation</div></div>'.repeat(90);
   mailaiAssistantScroll.restore(200);
  });await settle();
  const tops=()=>p.evaluate(()=>[document.querySelector('.reading-pane').scrollTop,document.getElementById('assistant-messages').scrollTop]);
  const draft='Keep my draft';
  await p.locator('#assistant-input').fill(draft);
  const initialTops=await tops(),initialMail=await p.evaluate(()=>selectedEmailId);
  const list=p.locator('.list-pane'),reader=p.locator('.reading-pane');
  const listWidth=(await list.boundingBox()).width;
  await toggle('layout');
  assert(await picker.locator('[data-layout=parallel]').evaluate(n=>document.activeElement===n));
  await p.keyboard.press('ArrowRight');await p.keyboard.press('Enter');await settle();
  assert(await picker.isHidden() && await reader.isHidden() && await handle.isHidden());
  assert.equal((await list.boundingBox()).width,listWidth);
  const mailWidth=(await panel.boundingBox()).width;
  assert(mailWidth>900);
  await choose('focus');
  assert(await list.isHidden() && await reader.isHidden() && await p.locator('#mailbox-rail').isVisible());
  assert((await panel.boundingBox()).width>mailWidth+listWidth-2);
  await toggle('layout');await p.keyboard.press('Escape');await settle();
  assert(await picker.isHidden() && await panel.isVisible());
  await choose('parallel');await geometry();
  assert.equal(await value(),420);
  assert.deepEqual(await tops(),initialTops);
  assert.equal(await p.evaluate(()=>selectedEmailId),initialMail);
  assert.equal(await p.inputValue('#assistant-input'),draft);
  await p.locator('#assistant-input').fill('');
  // The lightweight summary leaves the chat usable. Full evidence shares its
  // dock without unmounting the transcript or changing the divider.
  await p.emulateMedia({reducedMotion:'no-preference'});
  const score=p.locator('.security-result-trigger'),sheet=p.locator('#security-analysis-panel');
  const dockBefore=await geometry(),chatBefore=await tops();
  const transcript=p.locator('#assistant-messages');
  const chatHeight=await transcript.evaluate(node=>node.clientHeight);
  assert(chatBefore[1]>0,'The test is holding an earlier position in a long conversation');
  await score.evaluate(button=>button.click());
  await sheet.waitFor({state:'visible'});
  assert.equal(await sheet.getAttribute('data-view'),'summary');
  assert(await panel.evaluate(node=>!node.closest('#mail-assistant').inert));
  assert.deepEqual(await geometry(),dockBefore);
  await sheet.locator('.security-details-link').click();
  assert.equal(await sheet.getAttribute('data-placement'),'shared');

  await sheet.evaluate(node=>Promise.allSettled(node.getAnimations().map(animation=>animation.finished)));
  assert.deepEqual(await geometry(),dockBefore,'Opening evidence leaves the chat and divider anchored');
  assert.deepEqual(await tops(),chatBefore);
  assert.equal(await transcript.evaluate(node=>node.clientHeight),chatHeight);
  assert(await panel.evaluate(node=>{
   const root=node.closest('#mail-assistant'),bounds=node.getBoundingClientRect();
   const point=document.elementFromPoint(bounds.left+8,bounds.bottom-28);
   return root.inert && point && !root.contains(point);
  }),'Evidence blocks interaction with the dock without hiding it');
  await p.keyboard.press('Escape');
  await sheet.waitFor({state:'hidden'});
  assert.deepEqual(await geometry(),dockBefore,'Closing evidence restores the same column boundary');
  assert.deepEqual(await tops(),chatBefore,'Closing evidence preserves both scroll positions');
  assert(await score.evaluate(button=>button===document.activeElement));
  assert(await panel.evaluate(node=>!node.closest('#mail-assistant').inert));
  await p.emulateMedia({reducedMotion:'reduce'});
  const before=await tops(),box=await handle.boundingBox();
  await p.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await p.mouse.down();
  await p.mouse.move(box.x+box.width/2-96,box.y+box.height/2,{steps:6});
  await p.waitForFunction(()=>document.getElementById('assistant-dock-divider').getAttribute('aria-valuenow')==='516');
  await geometry();
  assert.equal(await p.evaluate(()=>document.body.style.getPropertyValue('--assistant-dock-width')),'','Dock resizing leaves body styles alone');
  assert.equal(await p.evaluate(k=>localStorage.getItem(k),key),null,'Preview width must stay out of disk preferences');
  await p.mouse.up();
  await p.waitForFunction(key=>localStorage.getItem(key)==='516',key);
  assert.equal(await value(),516);
  const after=await tops();assert(after.every((v,i)=>Math.abs(v-before[i])<2),JSON.stringify({before,after}));await geometry();
  // A canceled drag restores the preference and always releases selection/cursor capture.
  const cancelBox=await handle.boundingBox();await p.mouse.move(cancelBox.x+6,cancelBox.y+90);await p.mouse.down();await p.mouse.move(cancelBox.x-60,cancelBox.y+90);await p.keyboard.press('Escape');await p.mouse.up();
  assert.equal(await value(),516);assert.equal(await p.evaluate(()=>document.body.classList.contains('assistant-width-adjusting')),false);
  await handle.focus();await p.keyboard.press('ArrowRight');assert.equal(await value(),500);
  assert(await handle.evaluate(n=>n.matches(':focus-visible')),'Keyboard resizing retains a visible focus indicator');
  await p.keyboard.press('Shift+ArrowLeft');assert.equal(await value(),548);
  await p.keyboard.press('Home');assert.equal(await value(),320);
  await p.keyboard.press('End');assert.equal(await value(),Number(await handle.getAttribute('aria-valuemax')));
  await p.keyboard.press('Enter');assert.equal(await value(),420);assert.equal(await p.evaluate(k=>localStorage.getItem(k),key),null);
  await p.keyboard.press('ArrowLeft');assert.equal(await value(),436);
  await navigate(()=>p.reload());await reading();assert.equal(await value(),436,'Width survives a reload');
  const resetBox=await handle.boundingBox();await p.mouse.dblclick(resetBox.x+6,resetBox.y+120);await settle();assert.equal(await value(),420);
  // Clamp to the available space without replacing the wider saved preference.
  await handle.focus();await p.keyboard.press('End');const preferred=await p.evaluate(k=>localStorage.getItem(k),key);
  for(const [viewport,zoom] of [[1280,1],[1600,1],[2048,1],[1440,1.25],[1100,1],[2560,1]]){
   await p.setViewportSize({width:viewport,height:900});await p.evaluate(z=>{document.body.style.zoom=z;document.documentElement.style.setProperty('--fz',z);updateAssistantPlacement();},zoom);await settle();await geometry();
   if(viewport===1280)await handle.click();
   if(viewport===1100||zoom>1){
     await choose('mail');
     assert(await reader.isHidden() && await list.isVisible());
     assert(Math.abs((await panel.boundingBox()).x+(await panel.boundingBox()).width-viewport)<2);
     await choose('focus');assert(await list.isHidden());
     await choose('parallel');await geometry();
   }
   assert.equal(await p.evaluate(k=>localStorage.getItem(k),key),preferred);
  }
  assert.equal(await value(),Number(preferred));
  await toggleReportWidth();await geometry();
  const expanded=await value();
  assert(expanded>920,'Wide docks use the available space on large screens');
  await handle.focus();await p.keyboard.press('ArrowRight');await settle();
  assert.equal(await value(),expanded-16);
  await toggleReportWidth();await geometry();
  assert.equal(await value(),Number(preferred));
  assert.equal(await p.evaluate(k=>localStorage.getItem(k),key),preferred);
  await p.evaluate(()=>setI18nLanguage('en'));assert.match(await handle.getAttribute('aria-label'),/Resize/);assert.match(await handle.getAttribute('aria-valuetext'),/pixels/);
  await p.setViewportSize({width:390,height:800});await settle();assert.equal(await handle.isVisible(),false);
  await p.setViewportSize({width:1440,height:1000});await settle();await handle.waitFor();
  await toggle('float');await settle();assert.equal(await handle.isVisible(),false);
  await toggle('float');await handle.waitFor();await geometry();
  await p.evaluate(()=>{setI18nLanguage(I18N_DEFAULT_LANG);applyTheme('dark');});
  await choose('focus');
  await toggle('float');assert(await reader.isVisible() && await list.isVisible());
  await toggle('float');assert(await reader.isHidden() && await list.isHidden());
  await toggle('layout');
  await p.screenshot({path:`build/assistant-layout-${engine.name()}.png`});
  await p.keyboard.press('Escape');
  await choose('parallel');await geometry();
  await p.screenshot({path:`build/assistant-divider-${engine.name()}.png`});
  await choose('focus');
  await p.locator('#global-search').focus();await settle();
  assert(await list.isVisible() && await reader.isHidden());
  await p.locator('#email-list .email-item').first().click();
  await handle.waitFor();await settle();await geometry();
  await choose('focus');
  await p.evaluate(()=>closeAssistant());await settle();assert.equal(await handle.isVisible(),false);
  assert(await p.locator('#mailbox-sidebar').isVisible());
  assert(await p.locator('.list-pane').isVisible());
  assert.deepEqual(errors,[]);console.log(`PASS ${engine.name()}: dock drag/keyboard/reset, reload, canceled capture, reading/chat positions, width clamps, split/docked/floating/mobile modes and zoom`);
 }finally{await browser.close();}
}
(async()=>{for(const engine of [chromium,webkit].filter(e=>!process.env.MAILAI_BROWSER||e.name()===process.env.MAILAI_BROWSER))await run(engine);})().catch(error=>{console.error(error);process.exitCode=1;});
