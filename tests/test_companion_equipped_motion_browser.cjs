/* Real purchases and saved outfits, using a separate disposable client profile. */
const assert = require('node:assert/strict');
const {revealItem,selectTab}=require('./helpers/companion-ui.cjs');
const {selectItem,redeemItem,removeItem,settled}=require('./helpers/companion-backpack.cjs');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {chromium,webkit} = require('playwright');
const port=Number(process.env.MAILAI_EQUIPPED_FIXTURE_PORT || 18796);
const base=`http://127.0.0.1:${port}`;
const rewards=[
  ['accessory','scarf','.pet-scarf-tail'],['accessory','cap','.pet-cap-shine'],
  ['accessory','star_crest','.growth-star-crest .pet-cap-shine'],
  ['accessory','satchel','.pet-satchel-glint'],['accessory','visor','.pet-visor-scan'],
  ['accessory','jacket','.pet-jacket-trace'],['accessory','armor','.pet-armor-core'],
  ['accessory','wings','.pet-wing-left'],['accessory','mech_wings','.pet-mech-left'],
  ['effect','sparkles','.pet-star'],['effect','orbit','.pet-orbit-stream'],
  ['effect','aurora','.pet-aurora-ripple'],['effect','lightning','.pet-bolt'],
  ['palette','sky','.pet-palette-shine'],['palette','peach','.pet-palette-shine'],
  ['palette','midnight','.pet-palette-shine'],
];
async function checkMotion(page, hosts, part, context) {
  await page.evaluate(()=>mailaiCompanionMotion.wake());
  const selectors=hosts.map(host=>`${host} .mail-companion ${part}`);
  try { await page.waitForFunction(selectors=>{
    mailaiCompanionMotion.wake();
    return selectors.every(selector=>{
    const node=document.querySelector(selector);
    const svg=node?.closest('.mail-companion');
    return svg?.dataset.rewardVisible==='true' && svg.dataset.motionActive==='true' && getComputedStyle(node).visibility==='visible';
  });},selectors); } catch(error) {
    const state=await page.evaluate(selectors=>({body:document.body.className,dialogs:[...document.querySelectorAll("dialog[open]")].map(n=>n.id),nodes:selectors.map(selector=>{const n=document.querySelector(selector),svg=n?.closest(".mail-companion");return {selector,svg:svg?.dataset,box:svg?.getBoundingClientRect().toJSON(),visibility:n&&getComputedStyle(n).visibility};})}),selectors);
    throw new Error(`${context}: ${JSON.stringify(state)}`,{cause:error});
  }
  const sample=()=>page.evaluate(selectors=>{
    // Start a fresh finite reaction and sample in the same browser task. A wake
    // preserves an active clip, which may already be on its final frame.
    for (const selector of selectors) {
      const svg=document.querySelector(selector).closest(".mail-companion");
      if (!mailaiCompanionMotion.react("peek",svg)) throw new Error(`Cannot react: ${selector}`);
    }
    return selectors.map(selector=>{
    const node=document.querySelector(selector), css=getComputedStyle(node);
    const animation=node.getAnimations().find(a=>a.animationName===css.animationName);
    let visible=!!node.getClientRects().length, hidden=[];
    for(let ancestor=node;ancestor instanceof Element;ancestor=ancestor.parentElement) {
      const style=getComputedStyle(ancestor);
      if(style.display==='none'||style.visibility==='hidden'){visible=false;hidden.push(`${ancestor.tagName}.${ancestor.getAttribute('class')}: ${style.display}/${style.visibility}`);}
    }
    return {name:css.animationName,play:css.animationPlayState,time:animation?.currentTime,visible,hidden};
  });},selectors);
  const first=await sample();
  for(let i=0;i<selectors.length;i++) {
    const label=`${context}: ${selectors[i]}`;
    assert(first[i].visible,`${label} must be visible: ${JSON.stringify(first[i])}`);
    assert.notEqual(first[i].name,'none',`${label} must have an animation`);
    assert.equal(first[i].play,'running',`${label} must run while visible`);
  }
  // A panel can become visible before its first animation frame is committed.
  // Wait for actual progress instead of assuming a fixed CI rendering speed.
  try {
    await page.waitForFunction(({selectors,first})=>selectors.every((selector,index)=>{
      const node=document.querySelector(selector), css=getComputedStyle(node);
      const animation=node.getAnimations().find(a=>a.animationName===css.animationName);
      return css.animationPlayState==='running' && animation?.currentTime>first[index].time+40;
    }),{selectors,first},{timeout:5000});
  } catch(error) {
    throw new Error(`${context} must actually advance: before=${JSON.stringify(first)}, after=${JSON.stringify(await sample())}`,{cause:error});
  }
}
async function checkRestEffect(page, host, part, context) {
  // An owned item must remain visible after the finite interaction ends.
  // Blur releases the rig immediately, without waiting through ambient timers.
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
  const sample=()=>page.locator(`${host} .mail-companion`).evaluate((svg,part)=>{
    const node=svg.querySelector(part);
    let opacity=1,visible=true;
    for(let parent=node;parent instanceof Element;parent=parent.parentElement){
      const css=getComputedStyle(parent);opacity*=Number(css.opacity);
      if(css.display==='none'||css.visibility==='hidden')visible=false;
    }
    return {visible,opacity,name:getComputedStyle(node).animationName,
      ribbonOpacity:Number(getComputedStyle(svg.querySelector('.pet-aurora-ribbon')).opacity)};
  },part);
  const still=await sample();
  assert(still.visible&&still.opacity>.1,`${context}: equipped effect must remain visible at rest: ${JSON.stringify(still)}`);
  assert.equal(still.name,'none',`${context}: static appearance must not require animation`);
  if(part==='.pet-aurora-ripple')assert(still.ribbonOpacity>still.opacity,'The aurora ribbon edge stays distinct from its soft veil');
  await page.emulateMedia({reducedMotion:'reduce'});
  const reduced=await sample();
  assert(reduced.visible&&reduced.opacity>.1,`${context}: reduced motion keeps the equipped appearance`);
  assert.equal(reduced.name,'none');
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.waitForFunction(()=>!matchMedia('(prefers-reduced-motion: reduce)').matches);
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
}
(async()=>{
  const fixture=spawn(process.env.MAILAI_FIXTURE_PYTHON||'python3',['tests/workspace_preview.py'],{
    env:{...process.env,MAILAI_REWARD_MOTION_FIXTURE:'1',MAILAI_FIXTURE_PORT:String(port)},stdio:['ignore','pipe','pipe'],
  });
  let logs='';fixture.stdout.on('data',data=>logs+=data);fixture.stderr.on('data',data=>logs+=data);
  let browser;
  try {
    let ready=false;
    for(let i=0;i<100;i++) {
      if(fixture.exitCode!==null)throw new Error(logs);
      try { const response=await fetch(`${base}/api/health`);if(response.ok){ready=true;break;} } catch(_){}
      await new Promise(resolve=>setTimeout(resolve,200));
    }
    assert(ready,`Disposable fixture did not start: ${logs}`);
    browser=await (process.env.MAILAI_BROWSER==='webkit'?webkit:chromium).launch({headless:true});
    const page=await browser.newPage({viewport:{width:1440,height:1000}});
    const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error('Page error:',e.stack)});
    await page.goto(base);
    await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.waitForFunction(()=>document.body.dataset.petStage==='6');
    assert(await page.locator('#assistant-orb .growth-wings').evaluate(n=>!!n.closest('.companion-torso')),'Shoulders follow the actual torso pose');
    assert(await page.locator('#assistant-orb .growth-visor').evaluate(n=>!!n.closest('.companion-head')),'Visor follows head turns');
    await page.evaluate(()=>mailaiPet.open());
    await selectTab(page.locator('#companion-growth-dialog'),'wardrobe');
    const before=await page.evaluate(()=>api('/api/companion/growth'));
    assert.equal(before.stamps,10000);assert.equal(before.enabled,false);

    const firstDialog=page.locator('#companion-growth-dialog');
    let prematurePurchases=0;const trackPurchase=r=>{if(r.url().endsWith('/api/companion/purchase')&&r.method()==='POST')prematurePurchases++;};
    page.on('request',trackPurchase);
    await selectItem(firstDialog,'scarf');
    assert.equal(await page.evaluate(()=>document.body.dataset.petNeck),'none');
    assert.equal(await firstDialog.locator('.pet-live-art .growth-scarf').evaluate(n=>getComputedStyle(n).display),'block','An unowned item is only tried on');
    await firstDialog.locator('[data-pet-purchase-open="scarf"]').click();
    for(const width of [390,1440]) {
      await page.setViewportSize({width,height:1000});
      for(const language of ['zh-CN','en'])for(const theme of ['','theme_monochrome','theme_baowu'])for(const mode of ['light','dark'])for(const scale of [1,1.35,2]) {
        await page.evaluate(({language,theme,mode,scale})=>{setI18nLanguage(language);applyTheme(mode);document.documentElement.dataset.rewardTheme=theme;document.documentElement.style.setProperty('--fz',scale);document.body.style.zoom=String(scale);},{language,theme,mode,scale});
        // Zoom can repaginate the shelf and replace the confirmation. Read the
        // price and bounds from the same live panel after its resize frame.
        const result=await firstDialog.evaluate(async (dialog,language)=>{
          await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
          const n=dialog.querySelector('.pet-backpack-confirm');
          if(!dialog.open||!n?.getClientRects().length)throw new Error('Missing purchase confirmation after zoom');
          return {text:n.textContent,clipped:n.scrollWidth>n.clientWidth+1||[...n.querySelectorAll('button')].some(b=>b.scrollWidth>b.clientWidth+1),
            hasZh:language==='en'&&/[\u3400-\u9fff]/.test(dialog.textContent)};
        },language);
        assert.match(result.text,/80/);
        assert.match(result.text,/9,920|9920/);
        assert.equal(result.clipped,false,JSON.stringify({language,theme,mode,width,scale}));
        assert.equal(result.hasZh,false,JSON.stringify({language,theme,mode,width,scale}));
      }
    }
    assert.equal(prematurePurchases,0,'Trying and inspecting the confirmation never spends stamps');
    assert.deepEqual(await page.evaluate(()=>api('/api/companion/growth')),before);
    await page.setViewportSize({width:1440,height:1000});await page.evaluate(()=>{setI18nLanguage('zh-CN');applyTheme('light');document.documentElement.dataset.rewardTheme='';document.documentElement.style.setProperty('--fz','1');document.body.style.zoom='1';});
    await firstDialog.locator('[data-pet-purchase-cancel]').click();
    assert.equal(await page.evaluate(()=>document.activeElement?.dataset.petPurchaseOpen),'scarf','Cancel returns keyboard focus to the price action');
    await firstDialog.locator('[data-pet-trial-end]').click();
    assert.equal(await firstDialog.locator('.pet-live-art .growth-scarf').evaluate(n=>getComputedStyle(n).display),'none');
    assert.equal(await page.evaluate(()=>document.activeElement?.dataset.petPreview),'scarf','Ending a trial returns focus to its tile');
    page.off('request',trackPurchase);
    console.log('PASS 72 unowned trial / confirmation layouts, exact quote, cancellation focus and zero premature spend');
    let cost=0;
    for(const [slot,item] of rewards) {
      cost+=before.items.find(reward=>reward.id===item).cost;
      await revealItem(page.locator('#companion-growth-dialog'),item);
      await redeemItem(page.locator('#companion-growth-dialog'),item);
      const saved=await page.evaluate(()=>api('/api/companion/growth'));
      assert.equal(saved.equipped[slot],item);
      assert(saved.items.find(reward=>reward.id===item).owned);
      assert.equal(saved.stamps,before.stamps-cost,'Purchase deducts the displayed cost once');
    }
    // The old purchases now assemble real complete sets without a second cost.
    const dialog=page.locator('#companion-growth-dialog');
    await selectTab(dialog,'shop');
    await dialog.locator('[data-pet-series="star"]').click();
    assert.match(await dialog.locator('.pet-series-completion').textContent(),/已集齐/);
    assert(await dialog.locator('.pet-set-wear-note').isVisible(),'Set replacement is explained before the user applies it');
    assert.match(await dialog.locator('.pet-set-wear-note').textContent(),/配色和光效/);
    await dialog.locator('[data-pet-wear-collection="star"]').click();
    await settled(dialog);
    await page.waitForFunction(()=>document.body.dataset.petCollection==='star');
    assert.equal(await page.evaluate(()=>document.activeElement?.dataset.petWearCollection),'star','Set wear keeps keyboard focus on its action');
    const complete=await page.evaluate(()=>api('/api/companion/growth'));
    assert.equal(complete.stamps,before.stamps-cost);
    assert.deepEqual(['head','body','back','palette'].map(slot=>complete.equipped[slot]),['star_crest','armor','mech_wings','midnight']);
    for(const mode of ['light','dark'])for(const reward of ['','theme_monochrome','theme_baowu']) {
      await page.evaluate(({mode,reward})=>{applyTheme(mode);document.documentElement.dataset.rewardTheme=reward;},{mode,reward});
      const colors=await page.locator('.pet-hero .mail-companion').evaluate(svg=>({body:getComputedStyle(svg).getPropertyValue('--pet-body').trim(),palette:getComputedStyle(svg).getPropertyValue('--pet-night').trim()}));
      assert.equal(colors.body,colors.palette,'Full-set garments preserve the selected body palette');
    }
    await page.evaluate(()=>{applyTheme('light');document.documentElement.dataset.rewardTheme='';});

    assert.equal(await page.locator('.pet-hero .growth-collection-seal').evaluate(n=>getComputedStyle(n).display),'block');
    await dialog.locator('[data-pet-set-action="star"]').click();
    assert.equal(await dialog.locator('.pet-set-portrait svg').getAttribute('data-motion-clip'),'starPostLeft');
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.waitForFunction(()=>!document.querySelector('.pet-set-portrait svg').dataset.motionClip);
    assert.equal(await dialog.locator('.pet-set-portrait svg').getAttribute('data-motion-clip'),null);
    assert(await dialog.locator('[data-pet-set-action="star"]').isDisabled());
    await page.emulateMedia({reducedMotion:'no-preference'});
    await selectTab(dialog,'home');
    assert.match(await dialog.locator('.pet-home-collection b').textContent(),/星海巡邮.*4 \/ 4/,'The home shows the actually equipped, completed collection');
    assert.equal(await dialog.locator('.pet-home-hero .growth-mech-wings').evaluate(n=>getComputedStyle(n).display),'block','The new cape is worn on the real companion');
    await dialog.locator('[data-pet-section="dress"]').click();
    assert.equal(await dialog.getAttribute('data-pet-view'),'shop');
    assert.equal(await dialog.locator('.pet-hero>.pet-set-portrait').count(),1,'Returning through the dress section preserves the current-look action host');
    await page.waitForFunction(()=>document.querySelector('.pet-set-portrait svg')?.dataset.rewardVisible==='true');
    await dialog.locator('[data-pet-set-action="star"]').click();
    assert.equal(await dialog.locator('.pet-set-portrait svg').getAttribute('data-motion-clip'),'starPostLeft','The saved set action still works after returning from home');
    await selectTab(dialog,'home');
    await dialog.locator('[data-pet-home-collection="star"]').click();
    assert.equal(await dialog.getAttribute('data-pet-view'),'shop');
    assert.equal(await dialog.locator('[data-pet-series="star"]').getAttribute('aria-pressed'),'true','The home returns to its specific collection');
    assert.equal((await page.evaluate(()=>api('/api/companion/growth'))).stamps,complete.stamps,'Returning to a collection never spends stamps');
    await selectTab(dialog,'wardrobe');
    // Use the same equipped-set action as a user. The corner owns both the
    // articulated pose and the single letter, independently of the journal.
    for (const style of ['ranger','nature']) {
      await selectTab(dialog,'wardrobe');
      await dialog.locator(`[data-pet-style="${style}"]`).click();
      for (const set of ['post','cloud','star']) {
        await selectTab(dialog,'shop');
        await dialog.locator(`[data-pet-series="${set}"]`).click();
        await dialog.locator(`[data-pet-wear-collection="${set}"]`).click();
        await settled(dialog);
        await page.waitForFunction(clip=>document.querySelector('.pet-showcase .mail-companion')?.dataset.motionClip===clip,
          ({post:'fitCap',cloud:'foldWings',star:'openMantle'})[set]);
        const actor=page.locator('#assistant-orb .mail-companion');
        const held=actor.locator('.companion-post-letter');
        // Read the clip at the actual release. A later trip through the
        // automation process can already see the landing pose on a busy host.
        await actor.evaluate(svg=>{
          const observer=new MutationObserver(records=>{
            for(const record of records)for(const node of record.removedNodes){
              if(!node.querySelector?.('.companion-post-letter')&&!node.matches?.('.companion-post-letter'))continue;
              observer.disconnect();
              svg.clipAtRelease=svg.getAttribute('data-motion-clip');
            }
          });
          delete svg.clipAtRelease;
          observer.observe(svg,{childList:true,subtree:true});
        });
        await dialog.locator('[data-pet-corner-post]').click();
        await held.waitFor({state:'attached'});
        const expected=(set==='post'?'courier':set)+(style==='ranger'?'Fish':'')+'PostLeft';
        assert.equal(await actor.getAttribute('data-motion-clip'),expected);
        if(set==='cloud') {
          const movingWings=await actor.locator('.pet-wing-left,.pet-wing-right').evaluateAll(wings=>wings.filter(wing=>
            wing.getClientRects().length && wing.getAnimations().some(anim=>anim.effect.getKeyframes().length>20)
          ).length);
          assert.equal(movingWings,2,'The cloud choreography drives both visible costume wings');
        }
        await held.waitFor({state:'detached'});
        assert.equal(await actor.evaluate(svg=>svg.clipAtRelease),expected,'The wing releases the letter before the character lands');
        await page.evaluate(()=>mailaiPet.open());
      }
    }
    await selectTab(dialog,'wardrobe');
    // Whole-set wear cleared the ambient effect, so restore it for the
    // existing keyboard and failure-recovery exercise below.
    await revealItem(dialog,'lightning');
    await page.locator('.pet-shop [data-pet-item-action="lightning"]').click();
    await page.waitForFunction(()=>document.body.dataset.petEffect==='lightning');

    // Owned tiles equip immediately. Selecting the already worn item is a no-op;
    // removal lives in the selected item detail instead of toggling the tile.
    const outfitAction=id=>page.locator(`.pet-shop [data-pet-item-action="${id}"]`);
    const removeAction=id=>dialog.locator(`.pet-backpack-detail [data-pet-item-action="${id}"]`);
    for(const id of ['mech_wings','lightning','midnight']) {
      await revealItem(dialog,id);
      assert.equal(await outfitAction(id).getAttribute('aria-pressed'),'true');
      assert(await outfitAction(id).isEnabled());
      assert.match(await outfitAction(id).textContent(),/穿戴中/);
    }
    let releaseEquip,equipCalls=0;const heldEquip=new Promise(resolve=>{releaseEquip=resolve;});
    await selectItem(dialog,'lightning');
    await page.route('**/api/companion/equip',async route=>{equipCalls++;await heldEquip;await route.continue();});
    await removeAction('lightning').click();
    await page.waitForFunction(()=>document.querySelector('#companion-growth-dialog')?.getAttribute('aria-busy')==='true');
    assert(await outfitAction('mech_wings').isDisabled(),'Other mutations pause while a request is pending');
    await page.evaluate(()=>document.querySelector('.pet-backpack-detail [data-pet-item-action="lightning"]').dispatchEvent(new MouseEvent('click',{bubbles:true})));
    await page.evaluate(()=>setI18nLanguage('en'));assert.match(await removeAction('lightning').textContent(),/Remove/);
    releaseEquip();await settled(dialog);
    assert.equal(equipCalls,1,'Repeated activation cannot submit twice');
    await page.unroute('**/api/companion/equip');
    assert.equal(await outfitAction('lightning').getAttribute('aria-pressed'),'false');
    assert.equal(await page.evaluate(()=>document.body.dataset.petAccessory),'mech_wings','Removing effects preserves accessories');
    await page.route('**/api/companion/equip',r=>r.fulfill({status:500,json:{detail:'Fixture equip failure'}}));
    await outfitAction('lightning').click();await settled(dialog);
    assert(await dialog.locator('[data-pet-message]').evaluate(n=>n.classList.contains('is-error')));
    assert.equal(await page.evaluate(()=>document.body.dataset.petEffect),'none');
    await page.unroute('**/api/companion/equip');
    await outfitAction('lightning').click();await settled(dialog);
    assert.equal(await outfitAction('lightning').getAttribute('aria-pressed'),'true');
    for(const [slot,id,fallback] of [['back','mech_wings','none'],['effect','lightning','none'],['palette','midnight','mint']]) {
      await selectItem(dialog,id);await removeAction(id).focus();await page.keyboard.press('Enter');await settled(dialog);
      assert.equal(await page.evaluate(slot=>document.body.dataset['pet'+slot[0].toUpperCase()+slot.slice(1)],slot),fallback);
      assert.equal(await outfitAction(id).getAttribute('aria-pressed'),'false');
      await outfitAction(id).focus();await page.keyboard.press('Enter');await settled(dialog);
      assert.equal(await page.evaluate(slot=>document.body.dataset['pet'+slot[0].toUpperCase()+slot.slice(1)],slot),id);
    }
    for(const language of ['zh-CN','en']) for(const theme of ['', 'theme_monochrome','theme_baowu']) for(const mode of ['light','dark']) for(const width of [390,1440]) {
      await page.setViewportSize({width,height:1000});
      await page.evaluate(({language,theme,mode})=>{setI18nLanguage(language);applyTheme(mode);if(theme)document.documentElement.dataset.rewardTheme=theme;else delete document.documentElement.dataset.rewardTheme;},{language,theme,mode});
      // The shelf mounts controls on the current page only. Its page size
      // changes on resize, so navigate to the worn item before reading it.
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
      await revealItem(dialog,'lightning');
      assert.match(await outfitAction('lightning').textContent(),language==='en'?/Equipped/:/穿戴中/);
      assert.equal(await outfitAction('lightning').getAttribute('aria-pressed'),'true');
      const clipped=await page.locator('.pet-shop [data-pet-item-action]').evaluateAll(nodes=>nodes.filter(n=>n.getClientRects().length&&!n.closest('[hidden]')&&(n.scrollWidth>n.clientWidth+1||n.getBoundingClientRect().right>innerWidth+1)).map(n=>n.dataset.petItemAction));
      assert.deepEqual(clipped,[],JSON.stringify({language,theme,mode,width,clipped}));
    }
    const fitting=dialog.locator('.pet-live-art');
    const appearance=host=>host.locator('.mail-companion').evaluate(svg=>{
      const parts=['.growth-scarf','.growth-cap','.growth-wings','.growth-jacket','.growth-armor','.growth-visor','.growth-mech-wings','.growth-postbag','.growth-star-crest','.growth-stars','.growth-orbit','.growth-aura','.growth-lightning','.growth-star-tail','.growth-collection-seal'];
      return {parts:parts.map(selector=>getComputedStyle(svg.querySelector(selector)).display),body:getComputedStyle(svg).getPropertyValue('--pet-body').trim(),leaves:getComputedStyle(svg.querySelector('.companion-leaves')).visibility,wings:getComputedStyle(svg.querySelector('.evolution-peng-wing')).visibility};
    });
    await page.setViewportSize({width:1440,height:1000});
    for(const style of ['nature','ranger']) {
      await page.evaluate(async style=>{await api('/api/companion/style',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({style})});await mailaiPet.refresh();setI18nLanguage('zh-CN');},style);
      for(const [,id] of rewards) {
        await selectItem(dialog,id);
        assert.deepEqual(await appearance(fitting),await appearance(page.locator('#assistant-orb')),`${id}: direct equip matches the actual companion`);
        const worn=await page.evaluate(()=>api('/api/companion/growth')),wornAppearance=await appearance(fitting);
        let repeated=0;await page.route('**/api/companion/equip',async r=>{repeated++;await r.continue();});
        await outfitAction(id).click();assert.equal(repeated,0,'Selecting an equipped tile cannot remove it or repeat the save');
        await page.unroute('**/api/companion/equip');
        await removeAction(id).click();await settled(dialog);
        const removed=await appearance(fitting);
        assert.notDeepEqual(removed,wornAppearance,`${id}: removing a worn item changes its appearance`);
        assert.deepEqual(removed,await appearance(page.locator('#assistant-orb')),`${id}: removal stays visible in the portrait`);
        if(style==='nature'&&id==='jacket')await dialog.screenshot({path:'/tmp/mailai-backpack-removed.png'});
        await dialog.locator('[data-pet-undo-outfit]').click();await settled(dialog);
        const restored=await page.evaluate(()=>api('/api/companion/growth'));
        const outfitSlots=['head','face','neck','body','bag','back'];
        const slots=[...outfitSlots,'palette','effect','theme'];
        assert.deepEqual(slots.map(k=>restored.equipped[k]||''),slots.map(k=>worn.equipped[k]||''),'Undo restores all slots and preserves the workspace theme');
        assert(!restored.equipped.accessory||outfitSlots.some(slot=>restored.equipped[slot]===restored.equipped.accessory));
        assert.equal(restored.stamps,worn.stamps);assert.deepEqual(restored.items,worn.items);
        assert.deepEqual(await appearance(fitting),await appearance(page.locator('#assistant-orb')));
        if(style==='nature'&&id==='jacket')await dialog.screenshot({path:'/tmp/mailai-backpack-equipped.png'});
      }
      console.log(`PASS ${style}: 16 direct equipment changes, explicit removals, atomic undos and matching portraits`);
    }
    for(const width of [390,1440]) {
      await page.setViewportSize({width,height:1000});
      for(const language of ['zh-CN','en'])for(const theme of ['','theme_monochrome','theme_baowu'])for(const mode of ['light','dark'])for(const scale of [1,1.35,2]) {
        await page.evaluate(({language,theme,mode,scale})=>{setI18nLanguage(language);applyTheme(mode);document.documentElement.dataset.rewardTheme=theme;document.documentElement.style.setProperty('--fz',scale);document.body.style.zoom=String(scale);},{language,theme,mode,scale});
        assert.equal(await dialog.locator('[data-pet-preview-mode]').count(),0,'Backpack never asks for a preview mode');
        const bounds=await dialog.evaluate((n,{language})=>({client:n.clientWidth,scroll:n.scrollWidth,slots:[...n.querySelectorAll('.pet-backpack-slots button')].filter(b=>b.scrollWidth>b.clientWidth+1).map(b=>b.textContent),hasZh:language==='en'&&/[\u3400-\u9fff]/.test(n.textContent)}),{language});
        assert(bounds.scroll<=bounds.client+1,JSON.stringify({language,theme,mode,width,scale,bounds}));assert.deepEqual(bounds.slots,[]);
        assert.equal(bounds.hasZh,false,JSON.stringify({language,theme,mode,width,scale}));
      }
    }
    await page.setViewportSize({width:1440,height:1000});await page.evaluate(()=>{setI18nLanguage('zh-CN');document.documentElement.style.setProperty('--fz','1');document.body.style.zoom='1';});
    await selectItem(dialog,'jacket');
    const failedLook=await appearance(fitting),failedState=await page.evaluate(()=>api('/api/companion/growth'));
    await page.route('**/api/companion/equip',r=>r.fulfill({status:500,json:{detail:'Fixture fitting failure'}}));
    await removeAction('jacket').click();await settled(dialog);
    assert.deepEqual(await appearance(fitting),failedLook);assert.deepEqual(await page.evaluate(()=>api('/api/companion/growth')),failedState);
    await page.unroute('**/api/companion/equip');await removeAction('jacket').click();await settled(dialog);
    await outfitAction('jacket').click();await settled(dialog);
    console.log('PASS saved wardrobe, 24 localized card layouts, 72 scaled backpack layouts, duplicate guard, failed save retry and keyboard removal');
    await page.evaluate(()=>{setI18nLanguage('zh-CN');applyTheme('dark');});
    await revealItem(page.locator('#companion-growth-dialog'),'lightning');
    await page.locator('[data-pet-item="lightning"]').screenshot({path:`/tmp/mailai-outfit-state-${process.env.MAILAI_BROWSER||'chromium'}.png`});
    assert.equal((await page.evaluate(()=>api('/api/companion/growth'))).stamps,before.stamps-cost,'Wearing and removing never spend stamps');
    await page.keyboard.press('Escape');
    await page.reload();
    await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.waitForFunction(()=>document.body.dataset.petPalette==='midnight');
    assert.equal((await page.evaluate(()=>api('/api/companion/growth'))).stamps,before.stamps-cost);
    const mutate=async(path,body)=>page.evaluate(async({path,body})=>{
      await api(`/api/companion/${path}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      await mailaiPet.refresh();
    },{path,body});
    for(const style of ['nature','ranger']) {
      await mutate('style',{style});
      for(const [slot,item,part] of rewards) {
        await mutate('equip',{slot,item});
        await checkMotion(page,['#assistant-orb'],part,`floating ${style}/${item}`);
        if(slot==='effect')await checkRestEffect(page,'#assistant-orb',part,`floating ${style}/${item}`);
      }
      await page.locator('#assistant-orb').click();
      await page.locator('#assistant-panel').waitFor({state:'visible'});
      await page.evaluate(()=>appendAssistantMessage('user','合成装扮测试'));
      for(const [slot,item,part] of rewards) {
        await mutate('equip',{slot,item});
        await checkMotion(page,['#assistant-panel .assistant-mini'],part,`chat ${style}/${item}`);
        if(slot==='effect')await checkRestEffect(page,'#assistant-panel .assistant-mini',part,`chat ${style}/${item}`);
        const handoff=await page.evaluate(async selector=>{
          const host=document.querySelector('#assistant-panel .assistant-mini');
          const rig=host.querySelector('svg'), equipped=rig.querySelector(selector);
          const gesture=mailaiCompanionMotion.post(host,{x:0});
          const letter=await gesture?.released;
          const visible=equipped.getClientRects().length && getComputedStyle(equipped).visibility==='visible';
          const result={width:letter?.width,visible:!!visible,held:!!rig.querySelector('.companion-post-letter')};
          gesture?.cancel();
          return result;
        },part);
        assert(handoff.width>0 && handoff.visible && !handoff.held,`Mail handoff with ${style}/${item}`);

      }
      assert.equal(await page.locator('#assistant-orb .pet-palette-shine').evaluate(n=>getComputedStyle(n).animationPlayState),'paused','Collapsed orb must pause while the chat is shown');
      await page.locator('#assistant-close').click();
    }
    // Opening the real writing assistant exposes its full avatar, with the same saved outfit.
    await page.locator('#btn-compose').click();
    await page.locator('#btn-compose-ai').click();
    await page.locator('#compose-ai-panel').waitFor({state:'visible'});
    // Small CI machines can automatically choose economy. Verify that a
    // wake leaves the writing portrait still there, then exercise every
    // equipped animation with detail enabled, on both fast and slow hosts.
    const writingAvatar=page.locator('#compose-ai-panel .assistant-mini .mail-companion');
    await writingAvatar.waitFor({state:'visible'});
    await page.evaluate(()=>{mailaiPetDetail.set('economy',false);mailaiCompanionMotion.wake();});
    assert.equal(await writingAvatar.getAttribute('data-motion-active'),'false','Economy keeps the writing avatar still');
    await page.evaluate(()=>mailaiPetDetail.set('full',false));
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.petRender),'full');
    for(const style of ['nature','ranger']) {
      await mutate('style',{style});
      for(const [slot,item,part] of rewards) {
        await mutate('equip',{slot,item});
        await checkMotion(page,['#compose-ai-panel .assistant-mini'],part,`writing ${style}/${item}`);
        if(slot==='effect')await checkRestEffect(page,'#compose-ai-panel .assistant-mini',part,`writing ${style}/${item}`);
      }
    }
    await mutate('equip',{slot:'accessory',item:'armor'});
    await page.locator('#compose-ai-panel .assistant-mini').screenshot({path:'/tmp/mailai-equipped-armor.png'});
    await mutate('equip',{slot:'accessory',item:'scarf'});
    await page.locator('#compose-ai-panel .assistant-mini').screenshot({path:'/tmp/mailai-equipped-scarf.png'});
    // Unwearing stops reward-specific motion. Hidden panels also stop consuming animation work.
    await mutate('equip',{slot:'accessory',item:''});
    assert.equal(await page.locator('#compose-ai-panel .pet-scarf-tail').evaluate(n=>getComputedStyle(n).animationName),'none');
    await mutate('equip',{slot:'effect',item:'orbit'});
    await page.locator('#btn-close-compose-ai').click();
    await page.waitForFunction(()=>document.querySelector('#compose-ai-panel .mail-companion').dataset.rewardVisible==='false');
    assert.equal(await page.locator('#compose-ai-panel .pet-orbit-stream').first().evaluate(n=>getComputedStyle(n).animationPlayState),'paused');
    assert.deepEqual(errors,[]);
    console.log('Equipped rewards: 16 real purchases, correct costs, reload persistence, both routes, 96 running animations across floating/chat/writing avatars, equipped labels, card removal, pending states, duplicate protection, failure retry, keyboard, 24 localized layouts, saved fitting results for 16 items on both routes, actual portraits, 72 scaled backpack layouts, failure retry, unwear and hidden pause passed');
  } finally {
    if(browser)await browser.close();
    const stopped=once(fixture,'exit');fixture.kill('SIGTERM');
    if(fixture.exitCode===null)await stopped;
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
