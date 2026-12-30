/* Welcome/header ownership, dynamic rig cleanup and isolation from desktop docking. */
const assert=require('node:assert/strict');
const {partition}=require('./helpers/ci-shard.cjs');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {chromium,webkit}=require('playwright');
const port=18865;
async function verifyReminder(page) {
 const endpoint='**/api/assistant/desk';
 const reply={id:1,subject:'转发：工作餐预订通知',quote:'Best regards!-------------- 部门 -----原始邮件----- 发件人: demo@example.test'};
 await page.route(endpoint,route=>route.fulfill({json:{
  tasks:[],items:[],meetings:[],follows:[],replies:[reply,{...reply,id:2}]
 }}));
 try{
  await page.setViewportSize({width:1920,height:1050});
  await page.evaluate(()=>renderAssistantWelcome());
  const card=page.locator('.desk-hint');
  await card.locator('[data-desk=openReply]').waitFor();
  assert.equal(await card.locator('.desk-counts').textContent(),'2 封邮件可能需要回复');
  assert.equal(await card.locator('strong').textContent(),reply.subject);
  assert.doesNotMatch(await card.textContent(),/regards|原始邮件|example\.test/i);
  assert(await card.evaluate(node=>{
   const bird=document.querySelector('.assistant-welcome-portrait').getBoundingClientRect();
   const pane=document.querySelector('#assistant-messages').getBoundingClientRect();
   const bubble=node.getBoundingClientRect();
   return bird.right<=bubble.left && Math.abs((bird.left+bubble.right-pane.left-pane.right)/2)<3;
  }),'The portrait and speech bubble form a centred pair in a wide panel');
  reply.quote='请于周五前确认名单。\nBest regards,\n演示签名';
  await page.evaluate(()=>renderAssistantWelcome());
  await card.locator('[data-desk=openReply]').waitFor();
  assert.match(await card.textContent(),/请于周五前确认名单/);
  assert.doesNotMatch(await card.textContent(),/regards|演示签名/i);
 }finally{await page.unroute(endpoint);}
}
async function verifyWelcomeInteraction(page) {
 const portrait=page.locator('.assistant-welcome-portrait'),reminder=page.locator('.desk-hint');
 const speech=page.locator('.assistant-welcome-greeting [role="status"]');
 const actions=reminder.locator('.desk-extra > summary');
 const requests=[];
 const onRequest=req=>{if(req.url().includes('/api/assistant/ask'))requests.push(req.url());};
 page.on('request',onRequest);
 await reminder.locator('strong').waitFor();
 assert(await reminder.locator('[data-desk="todo"]').isVisible(),'The reminder has a direct action');
 await actions.press('Enter');
 assert(await reminder.locator('[data-desk="later"]').isVisible());
 await actions.press('Space');
 assert(!await reminder.locator('[data-desk="later"]').isVisible());
 const original=await portrait.boundingBox();
 const greet=await speech.textContent();
 await portrait.press('Enter');
 assert(await speech.isVisible() && !await reminder.isVisible());
 assert.notEqual(await speech.textContent(),greet);
 const first=await speech.textContent();
 await portrait.press('Space');
 assert.notEqual(await speech.textContent(),first);
 assert.deepEqual(await portrait.boundingBox(),original,'The companion stays in place while responding');
 await page.locator('[data-welcome-return]').click();
 assert(await reminder.isVisible() && await portrait.evaluate(n=>n===document.activeElement));
 await page.emulateMedia({reducedMotion:'no-preference'});
 await portrait.click();
 assert(await speech.isVisible());
 await page.locator('[data-welcome-return]').press('Enter');
 await page.emulateMedia({reducedMotion:'reduce'});
 assert(await reminder.isVisible());
 assert.deepEqual(requests,[],'Companion greetings stay local');
 page.off('request',onRequest);
 await page.mouse.move(0,0);
}
(async()=>{
 const fixture=spawn(process.env.MAILAI_FIXTURE_PYTHON||'python3',['tests/workspace_preview.py'],{env:{...process.env,MAILAI_FIXTURE_PORT:String(port)},stdio:['ignore','pipe','pipe']});
 let logs='',browser;fixture.stdout.on('data',d=>logs+=d);fixture.stderr.on('data',d=>logs+=d);
 try{
  let ready=false;for(let i=0;i<150;i++){try{if((await fetch(`http://127.0.0.1:${port}/api/health`)).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}assert(ready,logs);
  for(const engine of partition([chromium,webkit])){
   browser=await engine.launch();const p=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'}),errors=[];p.on('pageerror',e=>errors.push(e.message));
   // Exercise real profile changes independently of the test machine's power source.
   await p.addInitScript(()=>{
    const battery=Object.assign(new EventTarget(),{charging:true,level:.8});
    Object.defineProperty(navigator,'getBattery',{value:async()=>battery});
   });
   await p.goto(`http://127.0.0.1:${port}`);await p.locator('#app-preloader').waitFor({state:'hidden'});
   await p.evaluate(()=>{openAssistant();renderAssistantWelcome();});
   const hero=p.locator('.assistant-welcome-portrait'),head=p.locator('#assistant-panel .assistant-head .assistant-mini');
   await hero.locator('svg').waitFor();assert(!await head.isVisible());
   assert.equal(await hero.locator('svg > .portrait-landing').count(),1);
   assert.equal(await p.locator('.assistant-mini .portrait-landing,#assistant-orb .portrait-landing').count(),0);
   const depth=()=>hero.evaluate(n=>['.companion-look','.companion-dock-carry','.companion-dock-tail']
    .map(selector=>parseFloat(getComputedStyle(n.querySelector(selector)).translate)||0));
   await hero.hover({position:{x:20,y:48}});
   assert.deepEqual(await depth(),[0,0,0],'Reduced motion keeps every layer still');
   await p.mouse.move(0,0);
   await verifyWelcomeInteraction(p);
   await verifyReminder(p);
   await p.setViewportSize({width:1440,height:1000});await p.evaluate(()=>renderAssistantWelcome());
   for(const dock of ['left','right','top','bottom']){
    await p.evaluate(d=>document.getElementById('mail-assistant').dataset.petDock=d,dock);
    assert.equal(await hero.locator('.companion-facing').evaluate(n=>getComputedStyle(n).transform),'none');
    assert.equal(await hero.locator('.companion-edge-grip').evaluate(n=>getComputedStyle(n).opacity),'0');
   }
   await p.locator('#assistant-overflow').click();await p.locator('[data-secretary-view="briefing"]').click();assert(await head.isVisible());assert(!await hero.isVisible());
   await p.locator('#assistant-overflow').click();await p.locator('[data-secretary-view="chat"]').click();assert(!await head.isVisible());assert(await hero.isVisible());
   for(const [width,height]of [[1440,1000],[900,640],[390,800]])for(const theme of ['light','dark']){
    await p.setViewportSize({width,height});await p.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    assert(await p.locator('#assistant-panel').evaluate(n=>n.scrollWidth<=n.clientWidth+1));
    await p.evaluate(()=>renderAssistantWelcome());await hero.locator('svg').waitFor();
    assert.equal(await p.locator('#assistant-messages').evaluate(n=>n.scrollTop),0,'A new greeting starts at the portrait at every window size');
    await hero.scrollIntoViewIfNeeded();
    assert(await hero.evaluate(n=>{const r=n.getBoundingClientRect(),p=n.closest('#assistant-panel').getBoundingClientRect();return r.left>=p.left&&r.right<=p.right;}));
   }
   await p.setViewportSize({width:1440,height:1000});await p.evaluate(()=>{document.documentElement.dataset.theme='light';renderAssistantWelcome();});
   const host=await p.evaluate(()=>{
    const root=document.documentElement;
    const initial={tier:root.dataset.perfTier,windows:root.classList.contains('windows-performance')};
    root.dataset.perfTier='low';return initial;
   });
   await p.emulateMedia({reducedMotion:'no-preference'});await hero.hover({position:{x:20,y:48}});
   await p.waitForFunction(()=>document.querySelector('.assistant-welcome-portrait svg').dataset.motionActive==='true');
   assert.equal(await p.evaluate(()=>document.documentElement.dataset.petRender),'economy');
   assert.deepEqual(await depth(),[0,0,0],'Economy mode keeps gestures available without pointer parallax');
   await p.evaluate(()=>{
    document.documentElement.classList.add('windows-performance');
    document.documentElement.dataset.perfTier='high';
   });
   await hero.hover({position:{x:22,y:50}});
   assert.equal(await p.evaluate(()=>document.documentElement.dataset.petRender),'balanced');
   assert.deepEqual(await depth(),[0,0,0],'Windows compatibility profile avoids layer movement');
   await p.evaluate(()=>{
    const root=document.documentElement;
    root.classList.remove('windows-performance');
    root.dataset.perfTier='medium';
   });
   assert.equal(await p.evaluate(()=>document.documentElement.dataset.petRender),'balanced');
   await p.evaluate(()=>document.documentElement.dataset.perfTier='high');
   await hero.hover({position:{x:20,y:48}});
   assert.equal(await p.evaluate(()=>document.documentElement.dataset.petRender),'full');
   if(await p.evaluate(()=>matchMedia('(hover:hover)').matches)){
    await p.waitForFunction(()=>parseFloat(getComputedStyle(document.querySelector('.assistant-welcome-portrait .companion-look')).translate)<0);
    const [face,letter,tail]=await depth();
    assert(letter<face&&face<0&&tail>0,'The letter travels further than the face and the tail goes the other way');
   }
   for(const [property,value,expected] of [['charging',false,'balanced'],['level',.2,'economy'],['charging',true,'full']]){
    const profile=await p.evaluate(async({property,value})=>{
     const battery=await navigator.getBattery();
     battery[property]=value;
     battery.dispatchEvent(new Event(property+'change'));
     return document.documentElement.dataset.petRender;
    },{property,value});
    assert.equal(profile,expected,`Auto profile after battery ${property}=${value}`);
   }
   await p.evaluate(({tier,windows})=>{
    const root=document.documentElement;
    root.classList.toggle('windows-performance',windows);
    if(tier===undefined)delete root.dataset.perfTier;else root.dataset.perfTier=tier;
   },host);
   await p.evaluate(()=>{window.removedWelcomeSvg=document.querySelector('.assistant-welcome-portrait svg');appendAssistantMessage('user','Synthetic portrait test');});
   assert(!await hero.count());assert(await head.isVisible());
   await p.waitForFunction(()=>removedWelcomeSvg.dataset.motionActive==='false');
   for(let i=0;i<3;i++){await p.evaluate(()=>renderAssistantWelcome());await hero.locator('svg').waitFor();assert.equal(await hero.locator('svg').count(),1);}
   assert.equal(await p.locator('#portrait-iris').count(),1,'Rerendering keeps one set of portrait gradients');
   await p.emulateMedia({reducedMotion:'reduce'});await p.waitForFunction(()=>document.querySelector('.assistant-welcome-portrait svg').dataset.motionActive==='false');
   await p.evaluate(()=>closeAssistant());await p.locator('#assistant-panel').waitFor({state:'hidden'});assert(!await hero.isVisible());
   await p.emulateMedia({reducedMotion:'no-preference'});
   // A second close shares the outcome. Reopening supersedes both waiters and
   // leaves the current conversation and its keyboard controls available.
   await p.locator('#assistant-orb').focus();
   await p.locator('#assistant-orb').press('Enter');
   assert.equal(await p.locator('#assistant-orb').getAttribute('aria-expanded'),'true');
   const interrupted=await p.evaluate(async()=>{
    const first=closeAssistant(),second=closeAssistant();
    openAssistant();return Promise.all([first,second]);
   });
   assert.deepEqual(interrupted,[false,false]);
   await p.locator('#assistant-close').press('Enter');
   await p.waitForFunction(()=>document.activeElement.id==='assistant-orb' && document.getElementById('assistant-panel').classList.contains('hidden'));
   // Only explicit opening/entry events animate this portrait. Shared wake,
   // lingering hover, rapid re-entry and foreground resume must not loop it.
   await p.evaluate(()=>{
    const animate=Element.prototype.animate;window.welcomeAnimationCalls=0;
    Element.prototype.animate=function(...args){if(this.closest('.assistant-welcome-portrait'))window.welcomeAnimationCalls++;return animate.apply(this,args);};
   });
   const active=()=>p.waitForFunction(()=>document.querySelector('.assistant-welcome-portrait svg').dataset.motionActive==='true');
   const idle=()=>p.waitForFunction(()=>document.querySelector('.assistant-welcome-portrait svg').dataset.motionActive==='false');
   const cleared=async()=>{
    await idle();
    assert.equal(await hero.locator('.welcome-flap,.welcome-reply,[data-welcome-pending]').count(),0);
    assert.equal(await hero.evaluate(el=>el.getAnimations({subtree:true}).filter(a=>a.playState==='running').length),0);
   };
   for(const route of ['nature','ranger']){
    await p.mouse.move(0,0);
    await p.evaluate(async route=>{await api('/api/companion/style',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({style:route})});await mailaiPet.refresh();openAssistant();},route);
    await active();assert.equal(await hero.locator('svg').getAttribute('data-motion-clip'),route==='nature'?'greet':'finWave');
    // Sample the browser timeline directly. Restore it before testing natural completion.
    const shots=await hero.locator('svg').evaluate(svg=>{
     const motions=svg.getAnimations({subtree:true}).filter(a=>!a.animationName && !a.transitionProperty);
     const times=motions.map(a=>a.currentTime);
     const css=selector=>getComputedStyle(svg.querySelector(selector));
     const matrix=selector=>new DOMMatrixReadOnly(css(selector).transform);
     const sample=t=>{
      motions.forEach(a=>{a.currentTime=a.effect.getTiming().duration*t;});
      return {flap:matrix('.welcome-flap').d,body:+css('.companion-figure').opacity,
       height:matrix('.companion-figure').f,wing:matrix('.companion-arm-left').b,
       smile:+css('.companion-happy-eyes').opacity,reply:+css('.welcome-reply').opacity};
     };
     const values=[.04,.21,.345,.54,.605,.67,.84].map(sample);
     motions.forEach((a,i)=>{a.currentTime=times[i];});
     return values;
    });
    const [sealed,peek,jump,wave,lower,again,listen]=shots;
    assert(sealed.flap>0 && sealed.body===0 && peek.flap<0 && peek.body===1,'Letter opens before the portrait appears');
    assert(jump.height<peek.height && jump.height<wave.height,'The character clears the paper before landing');
    assert(wave.smile===1 && wave.wing>lower.wing && again.wing>lower.wing,'Two distinct waves with smiling eyes');
    assert(wave.reply===0 && listen.reply===1 && listen.smile===0,'Open eyes and a chat bubble invite a reply');
    await cleared();await p.waitForTimeout(1450);await hero.hover();await active();
    assert.equal(await hero.locator('svg').getAttribute('data-motion-clip'),route==='nature'?'tilt':'nod');
    const calls=await p.evaluate(()=>welcomeAnimationCalls);
    await p.mouse.move(0,0);await hero.hover();assert.equal(await p.evaluate(()=>welcomeAnimationCalls),calls,'Rapid hover does not restart the response');
    await idle();assert.equal(await hero.locator('svg').evaluate(n=>n.getAnimations({subtree:true}).filter(a=>a.playState==='running').length),0);
    await p.evaluate(()=>closeAssistant());await p.locator('#assistant-panel').waitFor({state:'hidden'});
   }
   await p.mouse.move(0,0);await p.evaluate(()=>openAssistant());await active();
   await p.locator('#assistant-overflow').click();await p.locator('[data-secretary-view="briefing"]').click();await cleared();
   await p.locator('#assistant-overflow').click();await p.locator('[data-secretary-view="chat"]').click();await hero.waitFor();await cleared();
   await p.evaluate(()=>renderAssistantWelcome());await active();
   await p.evaluate(()=>document.body.classList.add('companion-paused'));await cleared();
   await p.evaluate(()=>document.body.classList.remove('companion-paused'));
   const settledCalls=await p.evaluate(()=>welcomeAnimationCalls);
   await p.evaluate(()=>mailaiCompanionMotion.wake());await p.waitForTimeout(16000);
   assert.equal(await p.evaluate(()=>welcomeAnimationCalls),settledCalls,'No ambient/wake/resume animation after settling');
   await hero.hover();await active();await p.evaluate(()=>closeAssistant());await p.locator('#assistant-panel').waitFor({state:'hidden'});await idle();
   await p.emulateMedia({reducedMotion:'reduce'});await p.evaluate(()=>openAssistant());await hero.waitFor();await idle();
   assert.equal(await hero.locator('svg').evaluate(n=>n.getAnimations({subtree:true}).filter(a=>a.playState==='running').length),0);
   assert.deepEqual(errors,[]);
   console.log(`PASS ${engine.name()}: one visible portrait, four dock modes isolated, responsive/themes, welcome recreation, one-shot greetings, hover cooldown, no idle loops and motion cleanup`);
   await browser.close();browser=null;
  }
 }finally{if(browser)await browser.close();const done=once(fixture,'exit');fixture.kill('SIGTERM');await done;}
})().catch(e=>{console.error(e);process.exitCode=1;});
