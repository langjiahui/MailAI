/* Run MAILAI_GROWTH_FIXTURE=1 python tests/workspace_preview.py first. */
const assert = require('node:assert/strict');
const {revealItem,selectTab}=require('./helpers/companion-ui.cjs');
const {selectItem,redeemItem,removeItem}=require('./helpers/companion-backpack.cjs');
const {chromium} = require('playwright');
(async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1280,height:900}});
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(process.env.MAILAI_TEST_BASE_URL || 'http://127.0.0.1:18795/');
    await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.waitForFunction(()=>document.body.dataset.petStage === '3');
    await page.locator('#assistant-orb').click();
    await page.locator('#assistant-overflow').click();
    await page.locator('[data-command="companion-growth-launch"]').click();
    const dialog = page.locator('#companion-growth-dialog');
    await dialog.waitFor({state:'visible'});
    assert.match(await dialog.textContent(),/青羽信使/);
    // Reopen in the same task, before WebKit dispatches the old close event.
    await dialog.evaluate(node=>{node.close();document.querySelector('#companion-gift-settings').click();});
    await dialog.locator('.pet-gift-panel').waitFor();
    await dialog.evaluate(node=>{node.close();return mailaiPet.open();});
    assert.equal(await dialog.getAttribute('data-pet-view'),'home');
    const focusMode=dialog.locator('[data-pet-life-action=focus]');
    await focusMode.click();
    assert(await page.evaluate(()=>document.body.classList.contains('companion-quiet')));
    const remaining=await page.evaluate(()=>Number(localStorage.getItem('mailai.pet.focusUntil'))-Date.now());
    assert(remaining>29*60000 && remaining<=30*60000);
    await focusMode.click();
    assert(!await page.evaluate(()=>document.body.classList.contains('companion-quiet')));
    const duration=dialog.locator('[data-pet-habit=duration]');
    await duration.selectOption('15');
    await focusMode.click();
    assert(await duration.isHidden(),'Active focus should not display a conflicting preset');
    assert.match(await dialog.locator('[data-pet-focus-info]').innerText(),/手动专注/);
    const shortFocus=await page.evaluate(()=>Number(localStorage.getItem('mailai.pet.focusUntil'))-Date.now());
    assert(shortFocus>14*60000 && shortFocus<=15*60000);
    await focusMode.click();
    await duration.selectOption('30');
    const detail=dialog.locator('[data-pet-detail]');
    for(const quality of ['economy','balanced','full','auto']) {
      await detail.selectOption(quality);
      if(quality!=='auto')assert.equal(await page.evaluate(()=>document.documentElement.dataset.petRender),quality);
    }
    await selectTab(dialog,'journey');
    assert.equal(await dialog.locator('.pet-trail-art').count(),7);
    assert.equal(await dialog.locator('.pet-trail [aria-current=step]').getAttribute('data-pet-journey-stage'),'3');
    await selectTab(dialog,'shop');
    await dialog.locator('[data-pet-preview-style=ranger]').click();
    await dialog.locator('[data-pet-series=star]').click();
    assert.match(await dialog.locator('.pet-series-detail .pet-section-title small').textContent(),/1,?520.*余额足够.*5 级/);
    const compare=dialog.locator('[data-pet-set-compare]');
    await compare.click();
    assert.equal(await dialog.locator('.pet-showcase').getAttribute('data-habitat'),'bank');
    await compare.click();
    assert.equal(await dialog.locator('.pet-showcase').getAttribute('data-habitat'),'pool','Returning from comparison preserves the preview species');
    assert.equal(await page.evaluate(()=>document.body.dataset.petStyle),'nature');
    await selectTab(dialog,'wardrobe');
    assert.equal(await dialog.locator('.pet-shop-item[hidden] svg').count(),0,'Inactive pages never instantiate artwork');
    const filter=name=>dialog.locator(`[data-pet-shop-filter="${name}"]`).click();
    const heart=dialog.locator('[data-pet-save=scarf]');
    await heart.click();
    await filter('wishes');
    assert.equal(await heart.getAttribute('aria-pressed'),'true');
    assert.equal(await dialog.locator('[data-pet-trial-end]').count(),0,'Saving never tries or wears a piece');
    await dialog.locator('[data-pet-find]').fill('scarf');
    assert.equal(await dialog.locator('.pet-shop-item').count(),1,'English name matches the Chinese wardrobe');
    await dialog.locator('[data-pet-find]').fill('');
    await selectItem(dialog,'scarf');
    await dialog.locator('[data-pet-compare-look]').click();
    assert.equal(await dialog.locator('[data-wardrobe-stage]').getAttribute('data-item-preview'),'');
    await dialog.locator('[data-pet-purchase-open=scarf]').click();
    assert.equal(await dialog.locator('[data-wardrobe-stage]').getAttribute('data-item-preview'),'scarf');
    await filter('owned');
    assert.equal(await dialog.locator('[data-pet-buy=scarf]').count(),0,'Filtering dismisses an unsubmitted confirmation');
    await filter('all');
    await dialog.locator('[data-pet-purchase-open=scarf]').click();
    await selectTab(dialog,'shop');
    await selectTab(dialog,'wardrobe');
    assert.equal(await dialog.locator('[data-pet-buy=scarf]').count(),0,'Unsubmitted confirmations never resurface after navigation');
    await dialog.locator('[data-pet-trial-end]').click();
    assert.match(await dialog.locator('.pet-settings-note').textContent(),/所有邮箱共用同一个小邮/);
    await selectTab(dialog,'home');
    assert.equal(await dialog.locator('.pet-hero .evolution-crest-one').evaluate(n=>getComputedStyle(n).display),'block');
    await selectTab(dialog,'wardrobe');
    await selectItem(dialog,'wings');assert.equal(await dialog.locator('[data-pet-purchase-open="wings"]').isEnabled(),false);
    await dialog.locator('[data-pet-goal=wings]').click();
    await selectTab(dialog,'history');
    assert.equal(await dialog.locator('[data-pet-memory]').count(),3);
    assert.match(await dialog.locator('.pet-goal').textContent(),/5级|5 级/);
    await dialog.locator('[data-pet-goal-visit]').click();
    const sample=dialog.locator('[data-pet-size]');
    for(const field of [sample,dialog.locator('[data-pet-quick]')]){
      const clearance=await field.evaluate(n=>{
        const css=getComputedStyle(n);
        return parseFloat(css.paddingInlineEnd)-parseFloat(css.backgroundSize);
      });
      assert(clearance>=18,'Leave space for the menu arrow, its inset and a gap after the text');
    }
    for(const [scene,w,h] of [['chat',44,44],['corner',80,80],['compose',76,58]]) {
      await sample.selectOption(scene);
      const size=await dialog.locator('.pet-hero .mail-companion').evaluate(n=>[n.clientWidth,n.clientHeight]);
      assert.deepEqual(size,[w,h]);
    }
    assert.equal(await dialog.locator('.pet-hero .perch-paw').count(),2);
    await sample.selectOption('large');
    assert.equal(await dialog.locator('.pet-hero .companion-perch-body').count(),0);
    await dialog.locator('[data-pet-goal=wings]').click();
    await dialog.locator('[data-pet-save=wings]').click();
    const before = await page.evaluate(()=>api('/api/companion/growth'));
    // Passive activity may earn stamps during a slower CI render. Compare net
    // spend, not the wallet alone, so an exact debit is still required.
    const spent=profile=>profile.earned-profile.stamps;
    await selectItem(dialog,'scarf');
    await page.setViewportSize({width:390,height:844});
    // Resize and a heartbeat can replace the shelf on adjacent frames.
    await page.waitForFunction(()=>{
      const scarf=document.querySelector('[data-pet-pocket] .growth-scarf');
      return scarf && getComputedStyle(scarf).display==='block' && scarf.getClientRects().length>0;
    });
    await dialog.locator('[data-pet-pocket]').click();
    assert(await page.evaluate(()=>document.activeElement.matches('.pet-backpack-detail')));
    await page.setViewportSize({width:1280,height:900});
    await dialog.locator('[data-pet-pocket]').waitFor({state:'detached'});
    assert.match(await dialog.locator('[data-pet-purchase-open="scarf"]').textContent(),/80.*兑换并穿戴/,'Cost and immediate equipping are explained before confirmation');
    const purchase=await redeemItem(dialog,'scarf');
    await page.waitForFunction(()=>document.body.dataset.petAccessory === 'scarf');
    const bought = await page.evaluate(()=>api('/api/companion/growth'));
    assert.equal(spent(bought)-spent(before),80);
    assert.equal(bought.xp-before.xp,bought.today.xp-before.today.xp,'Purchasing adds no XP beyond recorded activity awards');
    assert.equal(await page.evaluate(()=>document.activeElement?.dataset.petItemAction),'scarf','Card redemption keeps keyboard focus on the newly owned outfit');
    assert.match(await dialog.locator('[data-pet-message]').textContent(),new RegExp(`80.*${purchase.stamps}`),'Receipt shows the actual purchase cost and remaining balance');
    // The actual portrait, free removal and direct re-equipping share one page.
    assert.equal(await dialog.locator('.pet-hero .growth-scarf').evaluate(n=>getComputedStyle(n).display),'block');
    assert.equal(await dialog.locator('[data-wardrobe-stage]').getAttribute('data-item-preview'),'wings','Buying a scarf retains the trial wings');
    await dialog.locator('[data-pet-looks]').click();
    await dialog.locator('[data-pet-new-look]').click();
    await dialog.locator('[data-pet-look-name]').fill('Work <b>');
    await selectTab(dialog,'history');
    await selectTab(dialog,'wardrobe');
    assert.equal(await dialog.locator('[data-pet-look-name]').inputValue(),'Work <b>');
    await dialog.locator('[data-pet-look-name]').press('Enter');
    assert.equal(await dialog.locator('.pet-looks li b').first().textContent(),'Work <b>');
    await dialog.locator('[data-pet-rename]').click();
    await dialog.locator('[data-pet-look-name]').fill('Day');
    await dialog.locator('[data-pet-look-confirm]').click();
    assert.equal(await dialog.locator('.pet-looks li b').first().textContent(),'Day');
    await dialog.locator('[data-pet-outfit=default]').click();
    await page.waitForFunction(()=>document.body.dataset.petAccessory==='none');
    const apply=dialog.locator('.pet-looks li [data-pet-outfit]');
    await apply.click();
    await page.waitForFunction(()=>document.body.dataset.petAccessory==='scarf');
    await dialog.locator('[data-pet-undo-outfit]').click();
    await page.waitForFunction(()=>document.body.dataset.petAccessory==='none');
    await apply.click();
    await page.waitForFunction(()=>document.body.dataset.petAccessory==='scarf');
    assert.equal(await page.evaluate(()=>document.body.dataset.petBack),'none','Saved looks never include a trial');
    await dialog.locator('[data-pet-forget]').click();
    await dialog.locator('[data-pet-look-cancel]').click();
    await dialog.locator('[data-pet-forget]').click();
    await dialog.locator('[data-pet-look-confirm]').click();
    assert.equal(await apply.count(),0);
    await filter('wishes');assert.equal(await heart.count(),0);
    await filter('favorites');assert.equal(await heart.getAttribute('aria-pressed'),'true');
    await heart.click();assert.equal(await heart.count(),0);
    await filter('all');
    await removeItem(dialog,'scarf');
    await page.waitForFunction(()=>document.body.dataset.petAccessory==='none');
    assert.equal(spent(await page.evaluate(()=>api('/api/companion/growth'))),spent(bought),'Removing an owned outfit is free');
    assert.match(await dialog.locator('[data-pet-message]').textContent(),/已取下.*不花费/);
    await selectItem(dialog,'scarf');
    await page.waitForFunction(()=>document.body.dataset.petAccessory==='scarf');
    assert.equal(spent(await page.evaluate(()=>api('/api/companion/growth'))),spent(bought),'Direct re-equipping is free');
    const skyPurchase=await redeemItem(dialog,'sky');
    await page.waitForFunction(()=>document.body.dataset.petPalette === 'sky');
    const skyBought=await page.evaluate(()=>api('/api/companion/growth'));
    assert.equal(spent(skyBought)-spent(bought),120);
    assert.match(await dialog.locator('[data-pet-message]').textContent(),new RegExp(`120.*${skyPurchase.stamps}`));
    // An asynchronous reward must update the wallet without erasing a paid-action receipt.
    const reward={...skyBought,xp:skyBought.xp+10,earned:skyBought.earned+5,stamps:skyBought.stamps+5};
    await page.route('**/api/companion/growth',route=>route.fulfill({json:reward}));
    await page.evaluate(()=>mailaiPet.refresh());
    assert.match((await dialog.locator('.pet-header-wallet').textContent()).replace(/[,\s]/g,''),new RegExp(String(reward.stamps)));
    assert.match(await dialog.locator('[data-pet-message]').textContent(),new RegExp(`120.*${skyPurchase.stamps}`),'Passive rewards keep the exact purchase receipt visible');
    await page.unroute('**/api/companion/growth');
    await page.evaluate(()=>mailaiPet.refresh());
    await page.evaluate(()=>setI18nLanguage('en'));
    assert.match(await dialog.locator('[data-pet-message]').textContent(),/Redemption confirmed:/);
    assert(!/[\u3400-\u9fff]/.test(await dialog.textContent()));
    await page.evaluate(()=>setI18nLanguage('zh-CN'));
    await selectItem(dialog,'scarf');assert.equal(await dialog.locator('[data-pet-message]').count(),1);
    await selectItem(dialog,'sky');assert.equal(await dialog.locator('[data-pet-message]').count(),1,'Selecting the receipt item never duplicates feedback');
    await selectItem(dialog,'peach');await dialog.locator('[data-pet-trial-end]').click();
    assert.equal(await dialog.locator('[data-pet-message]').count(),1,'Ending a trial keeps a single purchase result');
    const beforeMix=await page.evaluate(async()=>(await api('/api/companion/growth')).equipped);
    await dialog.locator('[data-pet-mix]').click();
    await selectItem(dialog,'sky');
    await selectItem(dialog,'peach');
    assert.equal(await dialog.locator('[data-wardrobe-stage]').getAttribute('data-fitting-palette'),'peach');
    await dialog.locator('[data-pet-trial-end]').click();
    assert.equal(await dialog.locator('[data-wardrobe-stage]').getAttribute('data-fitting-palette'),'','Ending an unowned trial restores the draft, including an empty slot');
    await dialog.locator('[data-pet-draft=undo]').click();
    assert.equal(await dialog.locator('[data-wardrobe-stage]').getAttribute('data-fitting-palette'),'sky');
    await selectItem(dialog,'scarf');
    await selectItem(dialog,'sky');
    assert.equal(await dialog.locator('[data-wardrobe-stage]').getAttribute('data-fitting-outfits'),'');
    assert.match(await dialog.locator('[data-pet-item=scarf] small').textContent(),/已取下/);
    assert.deepEqual(await page.evaluate(async()=>(await api('/api/companion/growth')).equipped),beforeMix);
    await dialog.locator('[data-pet-compare-look]').click();
    assert(await dialog.locator('[data-pet-outfit=mix]').isDisabled());
    await dialog.locator('[data-pet-compare-look]').click();
    await dialog.locator('[data-pet-outfit=mix]').click();
    await page.waitForFunction(()=>document.body.dataset.petAccessory==='none'&&document.body.dataset.petPalette==='mint');
    await dialog.locator('[data-pet-undo-outfit]').click();
    await page.waitForFunction(()=>document.body.dataset.petAccessory==='scarf'&&document.body.dataset.petPalette==='sky');
    assert.deepEqual(await page.evaluate(async()=>(await api('/api/companion/growth')).equipped),beforeMix);
    await redeemItem(dialog,'berry');
    await page.waitForFunction(()=>document.body.dataset.petStage === '4');
    assert.match(await dialog.textContent(),/灵羽伙伴/);
    assert.match(await dialog.locator('.pet-milestone').textContent(),/新解锁/);
    await selectTab(dialog,'history');
    await dialog.locator('[data-pet-memory="4"]').click();
    assert.equal(await dialog.locator('.pet-then [data-fitting-palette]').getAttribute('data-fitting-palette'),'sky');
    assert.match(await dialog.locator('.pet-then').textContent(),/暖橙围巾/);
    await dialog.locator('[data-pet-sheet-close]').click();
    assert(await dialog.isVisible());
    await selectTab(dialog,'wardrobe');
    await dialog.locator('[data-pet-shop-filter="available"]').click();
    await redeemItem(dialog,'sparkles');
    await page.waitForFunction(()=>document.body.dataset.petEffect === 'sparkles');
    assert.equal(await dialog.locator('[data-pet-item="sparkles"]').count(),0,'Redeemed items leave the ready-to-redeem shelf');
    assert.equal(await page.evaluate(()=>document.activeElement?.dataset.petShopFilter),'available','When the purchased card disappears, focus returns to its filter');
    await dialog.locator('[data-pet-shop-filter="all"]').click();
    await selectTab(dialog,'shop');
    await dialog.locator('[data-pet-series=post]').click();
    const preserve=dialog.locator('[data-pet-keep-others]');
    const equippedBefore=await page.evaluate(()=>api('/api/companion/growth'));
    assert.match(await dialog.locator('#pet-keep-impact').textContent(),/晴空蓝.*不扣邮票/);
    const actionGap=await dialog.locator('.pet-preserve').evaluate(n=>
      n.nextElementSibling.querySelector('button').getBoundingClientRect().top-n.getBoundingClientRect().bottom);
    assert(actionGap>=12,'Keep the wear action clear of the setting and its explanation');
    await preserve.focus();
    for(const checked of [true,false]){
      await page.keyboard.press('Space');
      assert.equal(await preserve.isChecked(),checked);
      assert(await preserve.evaluate(n=>n===document.activeElement),'Switch keeps keyboard focus after updating the preview');
    }
    const equippedAfter=await page.evaluate(()=>api('/api/companion/growth'));
    assert.deepEqual(equippedAfter.equipped,equippedBefore.equipped);
    assert.equal(spent(equippedAfter),spent(equippedBefore),'Toggling the preview never spends stamps');
    // Equipped effects rest between finite interactions; only a visible reaction
    // should start their clocks. Background launchers stay quiet behind a dialog.
    // The actual equipped companion lives on the home page; browsing now
    // leaves the width to the shelf. All effect assertions still use the live rig.
    await selectTab(dialog,'home');
    await page.waitForFunction(()=>document.querySelector('.pet-hero .mail-companion').dataset.rewardVisible==='true');
    await page.waitForFunction(()=>document.querySelector('.pet-hero .mail-companion').dataset.motionActive==='false',null,{timeout:4000});
    assert.equal(await dialog.locator('.pet-hero .pet-star').first().evaluate(n=>getComputedStyle(n).animationName),'none');
    assert(await page.evaluate(()=>mailaiCompanionMotion.react('star',document.querySelector('.pet-hero-portrait'))));
    assert.equal(await dialog.locator('.pet-hero .pet-star').first().evaluate(n=>getComputedStyle(n).animationName),'pet-starlight');
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.waitForFunction(()=>{const star=document.querySelector('.pet-hero .pet-star');return star && getComputedStyle(star).animationName==='none';});
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.evaluate(()=>document.body.classList.add('companion-still'));
    await page.waitForFunction(()=>{const star=document.querySelector('.pet-hero .pet-star');return star && getComputedStyle(star).animationName==='none';});
    await page.evaluate(()=>document.body.classList.remove('companion-still'));
    await dialog.locator('.pet-journal-body').evaluate(n=>n.scrollTop=0);
    await page.waitForTimeout(350);
    await page.screenshot({path:'/tmp/mailai-pet-shop.png'});
    // Failed mutations keep the balance/outfit and surface the error.
    await revealItem(dialog,'peach');
    await page.route('**/api/companion/purchase',route=>route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({detail:'模拟兑换失败'})}));
    await redeemItem(dialog,'peach');
    await page.waitForFunction(()=>document.querySelector('[data-pet-message]')?.classList.contains('is-error'));
    assert.equal(await page.evaluate(()=>document.body.dataset.petPalette),'sky');
    assert(!/已兑换|Redemption confirmed/.test(await dialog.locator('[data-pet-message]').textContent()),'Failed purchase never leaves a success receipt');
    await page.unroute('**/api/companion/purchase');
    // Pause survives reload and suppresses counters.
    await selectTab(dialog,'today');
    await dialog.locator('[data-pet-enabled]').click();
    await page.waitForFunction(()=>document.querySelector('.pet-paused'));
    const paused = await page.evaluate(()=>api('/api/companion/growth'));
    const pauseTick = await page.evaluate(()=>api('/api/companion/heartbeat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:crypto.randomUUID(),active:10,clicks:10})}));
    assert.deepEqual(pauseTick.today,paused.today);
    await page.reload();
    await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.waitForFunction(()=>document.body.dataset.petPalette === 'sky');
    await page.evaluate(()=>window.mailaiPet.open());
    assert.match(await dialog.textContent(),/养成已暂停/);
    await selectTab(dialog,'today');
    await dialog.locator('[data-pet-enabled]').click();
    await page.waitForFunction(()=>!document.querySelector('.pet-paused'));
    // Keyboard close, foreground reading and server-validated heartbeat.
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden',timeout:1500});
    const readingOwner = await page.evaluate(()=>activeMailAccount().id);
    await page.locator(`.email-item[data-account-id="${readingOwner}"]`).first().click();
    await page.waitForFunction(()=>!!selectedEmailDetail);
    const beforeRead = await page.evaluate(()=>api('/api/companion/growth'));
    let afterRead;
    for (let attempt=0;attempt<25;attempt++) {
      await page.waitForTimeout(1000);
      afterRead = await page.evaluate(()=>api('/api/companion/growth'));
      if ((afterRead.today.counts.read || 0) > (beforeRead.today.counts.read || 0)) break;
    }
    assert((afterRead.today.counts.read || 0) > (beforeRead.today.counts.read || 0));
    assert(afterRead.today.counts.reading >= 8);
    // Learn an actual help topic while it remains expanded in the foreground.
    await page.evaluate(()=>showSystemView('guide'));
    const help = page.locator('.help-topic details').first();
    await help.locator('summary').click();
    let learned;
    for (let attempt=0;attempt<25;attempt++) {
      await page.waitForTimeout(1000);
      learned = await page.evaluate(()=>api('/api/companion/growth'));
      if (learned.today.counts.learn) break;
    }
    assert.equal(learned.today.counts.learn,1);
    assert(learned.quests.find(q=>q.id === 'student').complete);
    await page.evaluate(()=>hideSystemView(true));
    const beforeHidden = await page.evaluate(()=>api('/api/companion/growth'));
    // Native visibility is respected by the shared foreground scheduler.
    await page.evaluate(()=>window.mailaiEnergy.nativeVisibility(900,false));
    await page.waitForTimeout(11000);
    const hidden = await page.evaluate(()=>api('/api/companion/growth'));
    assert.equal(hidden.today.counts.active,beforeHidden.today.counts.active);
    await page.evaluate(()=>window.mailaiEnergy.nativeVisibility(901,true));
    const resumed = await page.evaluate(()=>api('/api/companion/growth'));
    assert.equal(resumed.today.counts.active,hidden.today.counts.active);
    await page.evaluate(()=>window.mailaiPet.open());
    await selectTab(dialog,'journey');
    await page.screenshot({path:'/tmp/mailai-pet-journey.png'});
    const beforeStyle = await page.evaluate(()=>api('/api/companion/growth'));
    await selectTab(dialog,'wardrobe');
    await dialog.locator('[data-pet-style="ranger"]').click();
    await page.waitForFunction(()=>document.body.dataset.petStyle === 'ranger');
    await selectTab(dialog,'home');
    assert.match(await dialog.textContent(),/星翼伙伴/);
    assert.equal(await dialog.locator('.pet-hero .evolution-crest-one').evaluate(n=>n.getBoundingClientRect().width>0),false);
    assert.equal(await dialog.locator('.pet-hero .evolution-fish-fin').evaluate(n=>getComputedStyle(n).display),'block');
    const afterStyle = await page.evaluate(()=>api('/api/companion/growth'));
    assert.equal(spent(afterStyle),spent(beforeStyle));
    assert.equal(afterStyle.xp-beforeStyle.xp,afterStyle.today.xp-beforeStyle.today.xp);
    // Switching back restores cute details and keeps all earned/owned progress.
    await selectTab(dialog,'wardrobe');
    await dialog.locator('[data-pet-style="nature"]').click();
    await page.waitForFunction(()=>document.body.dataset.petStyle === 'nature');
    await selectTab(dialog,'home');
    assert.equal(await dialog.locator('.pet-hero .evolution-crest-one').evaluate(n=>n.getBoundingClientRect().width>0),true);
    assert.equal(await dialog.locator('.pet-hero .evolution-star-mark').evaluate(n=>getComputedStyle(n).display),'none');
    const cute = await page.evaluate(()=>api('/api/companion/growth'));
    assert.equal(spent(cute),spent(afterStyle));
    assert.equal(cute.xp-afterStyle.xp,cute.today.xp-afterStyle.today.xp);
    assert.deepEqual(cute.equipped,afterStyle.equipped);
    await selectTab(dialog,'wardrobe');
    await dialog.locator('[data-pet-style="ranger"]').click();
    await page.waitForFunction(()=>document.body.dataset.petStyle === 'ranger');
    await selectTab(dialog,'home');
    // CSS must respect redeemed palettes at EVERY stage, on BOTH routes.
    await page.emulateMedia({reducedMotion:'reduce'});
    const paletteMatrix = await page.evaluate(()=>{
      const body = document.body.dataset, saved = {...body}, results = [];
      try {
        for (const style of ['nature','ranger']) for (let stage=1;stage<=7;stage++) for (const palette of ['sky','peach','midnight']) {
          body.petStyle=style;body.petStage=String(stage);body.petPalette=palette;
          results.push({style,stage,palette,fill:getComputedStyle(document.querySelector('.pet-hero .growth-body')).fill});
        }
      } finally { Object.assign(body,saved); }
      return results;
    });
    for (const row of paletteMatrix) assert.equal(row.fill,{sky:'rgb(141, 196, 229)',peach:'rgb(229, 177, 187)',midnight:'rgb(167, 177, 212)'}[row.palette],JSON.stringify(row));
    await selectTab(dialog,'wardrobe');
    await selectItem(dialog,'cap');
    const capPreview=await dialog.locator('.pet-live-art .companion-leaves').first().evaluate(n=>getComputedStyle(n).visibility);
    assert.equal(capPreview,'hidden','Headwear trial hides the base leaf');
    await dialog.locator('[data-pet-trial-end]').click();
    assert.equal(await dialog.locator('.pet-live-art .companion-bag rect').first().evaluate(n=>getComputedStyle(n).fill.replace(/url\(.*#([^\"')]+)[\"']?\)/,'$1')),'pet-letter','Trial does not inherit the other item bag material');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await revealItem(dialog,'armor');
    await redeemItem(dialog,'armor');
    await page.waitForFunction(()=>document.body.dataset.petAccessory === 'armor');
    await revealItem(dialog,'midnight');
    await redeemItem(dialog,'midnight');
    await page.waitForFunction(()=>document.body.dataset.petPalette === 'midnight');
    await dialog.locator('.pet-journal-body').evaluate(n=>n.scrollTop=0);
    await page.waitForTimeout(250);
    await page.screenshot({path:'/tmp/mailai-pet-ranger.png'});
    // Live language changes render the entire journal, including dynamic goods.
    await page.evaluate(()=>setI18nLanguage('en'));
    await page.waitForFunction(()=>document.querySelector('#pet-journal-title')?.textContent === 'XiaoYou');
    await selectTab(dialog,'wardrobe');
    assert.match(await dialog.textContent(),/Sunlit messenger wings/);
    assert(!/[\u3400-\u9fff]/.test(await dialog.textContent()));
    await page.screenshot({path:'/tmp/mailai-pet-english.png'});
    await page.setViewportSize({width:390,height:844});
    await page.evaluate(()=>document.documentElement.dataset.theme='dark');
    await page.screenshot({path:'/tmp/mailai-pet-dark-mobile.png'});
    assert(await dialog.evaluate(n=>n.scrollWidth <= n.clientWidth+1));
    assert(await dialog.locator('.pet-journal-body').evaluate(n=>n.scrollWidth <= n.clientWidth+1));
    await page.keyboard.press('Escape');
    await page.setViewportSize({width:1280,height:900});
    // Freeze legitimate heartbeat changes while checking exact client-wide
    // state equality; live heartbeat accumulation is exercised above.
    await page.evaluate(async()=>{
      await api('/api/companion/preferences',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:false})});
      await mailaiPet.refresh();
    });
    // Switching mailboxes retains the client companion and its outfit.
    const shared = await page.evaluate(()=>api('/api/companion/growth'));
    const switched = await page.evaluate(async()=>{
      const config = await api('/api/system/config');
      const other = config.accounts.find(a=>!a.active);
      // Polling can hold the account guard even with pet heartbeats disabled.
      // Only a pre-handler guard rejection is safe to repeat.
      const result = await postWithAccountGuardRetry('/api/system/mail/switch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({account_id:other.id})});
      await loadSystemConfig();
      return {target:other.id,account:result.account_id,active:result.config.accounts.find(a=>a.active)?.id};
    });
    assert.equal(switched.account,switched.target);
    assert.equal(switched.active,switched.target);
    await page.waitForFunction(stage=>document.body.dataset.petStage === String(stage),shared.stage);
    assert.equal(await page.evaluate(()=>document.body.dataset.petPalette),shared.equipped.palette || 'mint');
    await page.evaluate(()=>window.mailaiPet.open());
    const fresh = await page.evaluate(()=>api('/api/companion/growth'));
    await selectTab(dialog,'wardrobe');
    assert.match(await dialog.locator('.pet-settings-note').textContent(),/All mailboxes share the same companion/);
    assert.deepEqual(fresh,shared);
    await page.evaluate(async()=>{
      await api('/api/companion/preferences',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:true})});
      await mailaiPet.refresh();
    });
    assert.deepEqual(errors,[]);
    console.log('Pet journal: purchases, evolution, failure recovery, persistence, timers, motion, i18n, mobile and client-wide sharing passed');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1});
