/* One sustained mouse gesture earns growth, independent of motion and other daily activity. */
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const {chromium,webkit}=require('playwright');
const {selectTab}=require('./helpers/companion-ui.cjs');
const {reducedMotion}=require('./helpers/media.cjs');
const engine=process.env.MAILAI_BROWSER==='webkit'?webkit:chromium;
const port=process.env.MAILAI_PAT_FIXTURE_PORT||(engine===webkit?'18849':'18848');
const base='http://127.0.0.1:'+port;

(async()=>{
  const fixture=spawn(process.env.MAILAI_FIXTURE_PYTHON||'python3',['tests/workspace_preview.py'],{
    env:{...process.env,MAILAI_PREVIEW_HOME:'',MAILAI_FIXTURE_PORT:port,MAILAI_GROWTH_FIXTURE:'1'},
    stdio:['ignore','pipe','pipe'],
  });
  let browser,logs='';
  fixture.stdout.on('data',data=>logs+=data);
  fixture.stderr.on('data',data=>logs+=data);
  try {
    for(let i=0;;i++){
      if(i>=150||fixture.exitCode!==null)throw Error('Pat fixture failed to start: '+logs);
      if(logs.includes('ISOLATED_FIXTURE '+base)){
        try {if((await fetch(base+'/api/health')).ok)break;}catch{}
      }
      await delay(100);
    }
    browser=await engine.launch();
    const page=await browser.newPage({viewport:{width:1280,height:900}});
    page.setDefaultTimeout(7000);
    const errors=[],requests=[];
    const isPat=r=>new URL(r.url()).pathname==='/api/companion/pat';
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',r=>{if(isPat(r))requests.push(r);});
    await page.goto(base);
    await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.waitForFunction(()=>document.body.dataset.petStage==='3');
    await page.evaluate(()=>mailaiPetDetail.set('full',false));
    const orb=page.locator('#assistant-orb'),pet=orb.locator('.mail-companion');
    const hand=page.locator('.xiaoyou-pat-hand[data-petting]');
    const leave=()=>page.mouse.move(400,240);
    const touch=async(x=56,y=30,portrait=pet)=>{
      const point=await portrait.evaluate((svg,[x,y])=>{
        const p=new DOMPoint(x,y).matrixTransform(svg.getScreenCTM());
        return [p.x,p.y];
      },[x,y]);
      await page.mouse.move(...point);
      return point;
    };
    const growth=()=>page.evaluate(()=>api('/api/companion/growth'));
    const assertUnchanged=async(count,message)=>{
      // Stay past the full dwell window to catch a pending or rearmed timer.
      await page.waitForTimeout(1300);
      assert.equal(requests.length,count,message);
      assert.equal((await growth()).today.counts.pat??0,count,message);
    };
    const earn=async count=>{
      const [response]=await Promise.all([page.waitForResponse(isPat,{timeout:5000}),touch()]);
      assert.equal(response.status(),200);
      assert.equal(response.request().method(),'POST');
      assert.deepEqual(Object.keys(response.request().postDataJSON()),['token']);
      const snapshot=await response.json();
      assert.equal(snapshot.today.counts.pat,count);
      assert.equal(snapshot.pat_xp,2);
      assert.equal(requests.length,count);
    };
    const dialog=page.locator('#companion-growth-dialog');
    async function journal(count,enabled){
      await page.evaluate(()=>mailaiPet.open());
      await selectTab(dialog,'today');
      const details=dialog.locator('.pet-activity-details');
      if(!await details.evaluate(node=>node.open))await details.locator('summary').click();
      const article=dialog.locator('.pet-activities article[data-pet-activity="pat"]');
      const progress=article.locator('progress');
      await progress.waitFor({state:'visible'});
      assert.deepEqual(await progress.evaluate(p=>[p.value,p.max]),[count,5]);
      assert.equal((await article.locator('strong').innerText()).replace(/\s/g,''),count+'/5');
      const rule=await article.locator('small').innerText();
      assert.match(rule,count===5?/10.*(?:明天|tomorrow)/:/\+2.*\+10/);
      if(enabled!==undefined){
        await dialog.locator('[data-pet-enabled]').click();
        await dialog.locator(`[data-pet-enabled][aria-checked="${enabled}"]:enabled`).waitFor();
      }
      await dialog.locator('[data-pet-close]').click();
      await dialog.waitFor({state:'hidden'});
    }

    await touch();await leave();
    const [cx,cy]=await touch(29,52);
    const stroke=await page.waitForFunction(()=>{
      const hand=document.querySelector('.xiaoyou-pat-hand[data-petting][data-side="left"]');
      return hand && hand.getAnimations({subtree:true}).find(a=>a.animationName==='pat-cheek');
    });
    await page.mouse.down();
    await page.mouse.move(cx+1,cy+1);
    await assertUnchanged(0,'Holding a click must cancel the pending growth award');
    assert(await stroke.evaluate(animation=>{
      const hand=animation.effect.target.closest('.xiaoyou-pat-hand');
      return animation.playState==='running' && animation.currentTime>1000 &&
        hand.matches(':popover-open[data-petting][data-side="left"]') &&
        parseFloat(getComputedStyle(hand.firstElementChild).rotate)<-35 &&
        getComputedStyle(document.querySelector('#assistant-orb')).cursor==='none';
    }),'Pressing and moving slightly must keep the same stroke and wrist angle');
    assert.equal(await pet.getAttribute('data-motion-clip'),'nuzzle');
    await page.mouse.up();
    await page.locator('body.assistant-visible').waitFor();
    await page.locator('.xiaoyou-pat-hand').waitFor({state:'detached'});
    await assertUnchanged(0,'Passing over or opening the assistant must not earn growth');
    await leave();
    await page.evaluate(()=>closeAssistant());
    await page.locator('body.assistant-visible').waitFor({state:'detached'});
    const [x,y]=await touch();
    await page.mouse.down();
    await page.mouse.move(x-140,y-90,{steps:4});
    await page.locator('body.companion-dragging').waitFor();
    assert.equal(await page.locator('.xiaoyou-pat-hand').count(),0);
    await assertUnchanged(0,'Dragging is not petting');
    await page.mouse.up();await leave();

    await touch();
    await page.locator('.xiaoyou-pat-hand:popover-open').waitFor();
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    await assertUnchanged(0,'Losing focus cancels the pending gesture');
    await leave();
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));

    await earn(1);
    assert.match(await hand.locator('.pat-credit').innerText(),/\+2/);
    await touch(29,52);
    await hand.and(page.locator('[data-side="left"]')).waitFor();
    await touch(84,52);
    await hand.and(page.locator('[data-side="right"]')).waitFor();
    await assertUnchanged(1,'Changing direction without leaving is one continuous pat');
    await leave();
    await journal(1,false);
    await touch();
    await assertUnchanged(1,'Paused growth does not submit a pat');
    await leave();
    await journal(1,true);

    await reducedMotion(page,'reduce');
    await earn(2);
    assert.equal(await hand.count(),0);
    assert.notEqual(await pet.getAttribute('data-motion-clip'),'nuzzle');
    await leave();
    await reducedMotion(page,'no-preference');
    for(let count=3;count<=5;count++){await earn(count);await leave();}
    assert.equal(new Set(requests.map(r=>r.postDataJSON().token)).size,5);
    await touch();
    await hand.waitFor();
    assert.equal(await pet.getAttribute('data-motion-clip'),'nuzzle');
    await assertUnchanged(5,'The daily cap stops submissions but preserves the reaction');
    assert.equal(await hand.locator('.pat-credit').count(),0);
    await leave();
    await journal(5);

    // These portraits also have their own click reactions. A pre-existing
    // stroke must survive the click, including the deferred home greeting.
    await page.evaluate(()=>mailaiPet.open());
    for(const [tab,selector] of [['home','.pet-hero-portrait'],['wardrobe','[data-wardrobe-stage]'],['shop','.pet-set-portrait']]){
      await selectTab(dialog,tab);
      const portrait=dialog.locator(selector+' .mail-companion[data-reward-visible="true"]').first();
      await portrait.waitFor();
      await touch(84,52,portrait);
      await hand.and(page.locator('[data-side="right"]')).waitFor();
      await page.mouse.down();
      await page.mouse.up();
      // Simulate a progress refresh from another window while the hand is
      // still over the portrait. The real fixture's awards are unchanged.
      await page.route('**/api/companion/growth*',async route=>{
        const response=await route.fetch(),profile=await response.json();
        await route.fulfill({response,json:{...profile,xp:profile.xp+1}});
      },{times:1});
      await page.evaluate(()=>mailaiPet.refresh());
      await assertUnchanged(5,tab+' clicks do not award extra growth');
      assert.equal(await portrait.getAttribute('data-motion-clip'),'nuzzle',tab);
      assert.equal(await hand.getAttribute('data-side'),'right',tab);
      await leave();
    }
    await dialog.locator('[data-pet-close]').click();
    assert.deepEqual(errors,[]);
    console.log('PASS XiaoYou stroke continuity on press, click and sync, growth, cancellation, reduced motion and daily cap');
  } finally {
    await browser?.close();
    if(fixture.exitCode===null){
      const stopped=once(fixture,'exit');
      fixture.kill('SIGTERM');
      await stopped;
    }
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
