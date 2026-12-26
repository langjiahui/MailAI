/* Preserve the ledge portrait while equipped wings extend outside its viewport. */
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {chromium,webkit} = require('playwright');
const port = Number(process.env.MAILAI_PERCH_FIXTURE_PORT || 18813);
(async()=>{
  const fixture=spawn(process.env.MAILAI_FIXTURE_PYTHON||'python3',['tests/workspace_preview.py'],{
    env:{...process.env,MAILAI_REWARD_MOTION_FIXTURE:'1',MAILAI_FIXTURE_PORT:String(port)},stdio:['ignore','pipe','pipe'],
  });
  let logs='',browser;fixture.stdout.on('data',d=>logs+=d);fixture.stderr.on('data',d=>logs+=d);
  try {
    let ready=false;
    for(let i=0;i<100;i++) {
      if(fixture.exitCode!==null)throw Error(logs);
      try {if((await fetch(`http://127.0.0.1:${port}/api/health`)).ok){ready=true;break;}}catch(_){}
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert(ready,logs);
    browser=await(process.env.MAILAI_BROWSER==='webkit'?webkit:chromium).launch();
    const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}`);
    await page.locator('#app-preloader').waitFor({state:'detached'});
    const mutate=async(path,body)=>page.evaluate(async({path,body})=>{
      await api('/api/companion/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      await mailaiPet.refresh();
    },{path,body});
    for(const item of ['wings','mech_wings','orbit','theme_baowu'])await mutate('purchase',{item,token:crypto.randomUUID()});
    await mutate('equip',{slot:'theme',item:'theme_baowu'});
    await mutate('equip',{slot:'effect',item:'orbit'});
    // Capture the one-shot entrance in the same task as opening. Waiting for a
    // particular animation frame makes the assertion depend on runner speed.
    const trigger=page.locator('#btn-compose-ai');
    // Auto detail can select economy on a small runner. Verify the actual
    // automatic choice as well as the two explicit motion policies.
    const openPortrait=detail=>page.evaluate(async detail=>{
      mailaiPetDetail.set(detail,false);
      await openCompose();
      const portrait=document.querySelector('#btn-compose-ai .mail-companion');
      const lifts=portrait.getAnimations().filter(a=>a.effect.getKeyframes().some(frame=>frame.translate));
      return {mode:document.documentElement.dataset.petRender,lifts:lifts.length};
    },detail);
    const automatic=await openPortrait('auto');
    assert.equal(automatic.lifts,automatic.mode==='economy'?0:1,'Automatic detail respects the selected power policy');
    assert(await page.evaluate(()=>closeCompose()));
    assert.deepEqual(await openPortrait('economy'),{mode:'economy',lifts:0},'Economy keeps the portrait still');
    assert(await page.evaluate(()=>closeCompose()));
    assert.deepEqual(await openPortrait('full'),{mode:'full',lifts:1},'The portrait rises once when the compose card opens');
    await page.waitForFunction(()=>!document.querySelector('#btn-compose-ai .mail-companion').getAnimations().length);
    const onLedge=()=>trigger.evaluate(button=>{
      const paw=button.querySelector('.perch-paw').getBoundingClientRect();
      const art=button.querySelector('.compose-perch-art').getBoundingClientRect();
      const edge=document.querySelector('.compose-toolbar').getBoundingClientRect().top;
      const field=document.querySelector('#compose-subject').getBoundingClientRect();
      return Math.abs(art.bottom-edge)<1 && paw.top<edge && paw.bottom>=edge-1 && field.right<=button.getBoundingClientRect().left;
    });
    assert(await onLedge(),'Paws meet the actual toolbar without covering the subject');
    await page.mouse.move(1,1);
    const opacity=expected=>page.waitForFunction(expected=>getComputedStyle(document.querySelector('#btn-compose-ai .compose-ai-label')).opacity===expected,expected);
    await opacity('0');
    const art=await trigger.locator('.compose-perch-art').boundingBox();
    await page.mouse.move(art.x+art.width/2,art.y+art.height/2);
    await opacity('1');
    assert(await onLedge(),'Hover does not lift the paws off the ledge');
    await page.mouse.move(1,1);await opacity('0');
    await page.locator('#compose-subject').focus();
    // macOS WebKit traverses buttons with Option-Tab by default.
    const allControls=process.platform==='darwin' && browser.browserType()===webkit;
    await page.keyboard.press(allControls?'Alt+Tab':'Tab');
    assert(await trigger.evaluate(n=>n===document.activeElement));
    await opacity('1');
    await page.keyboard.press('Enter');
    await page.locator('#compose-ai-panel').waitFor({state:'visible'});
    assert.equal(await trigger.getAttribute('aria-expanded'),'true');
    await page.evaluate(()=>toggleComposeAiPanel(false));
    // The long English hint used to reserve a column beside every address.
    await page.setViewportSize({width:1512,height:788});
    await page.evaluate(()=>{
      setI18nLanguage('en');
      document.querySelector('.compose-extra-recipients').open=true;
    });
    const fullAddressRows=()=>page.evaluate(()=>{
      const fields=document.querySelector('.compose-fields');
      const end=fields.getBoundingClientRect().right;
      const books=[...fields.querySelectorAll('.recipient-book-button')];
      return books.length===3 && books.every(book=>{
        const rect=book.getBoundingClientRect();
        return rect.width>0 && end-rect.right>=0 && end-rect.right<50;
      });
    });
    assert(await fullAddressRows(),'To, Cc and Bcc reach the right edge when expanded');
    assert(await onLedge(),'Expanding addresses leaves the perch with the subject');
    await page.locator('#compose-subject').focus();await opacity('0');
    const subjectEnd=await page.locator('#compose-subject').evaluate(n=>n.getBoundingClientRect().right);
    assert((await trigger.locator('.compose-perch-art').boundingBox()).x-subjectEnd<12,'No hidden label reserves space beside the subject');
    await trigger.hover();await opacity('1');
    assert(await fullAddressRows(),'Showing the hint leaves all contact buttons aligned');
    await page.mouse.move(1,1);await opacity('0');
    await page.setViewportSize({width:1280,height:540});
    await page.evaluate(()=>{
      document.body.style.zoom='1.25';document.documentElement.style.setProperty('--fz','1.25');
      document.querySelector('.compose-extra-recipients').open=true;
      document.querySelector('.compose-addresses').scrollTop=0;
    });
    assert(await onLedge(),'Short compose windows keep the perch above the toolbar');
    assert(await fullAddressRows(),'Large fonts leave the address controls at the end of each row');
    await page.locator('#compose-bcc').focus();
    await page.locator('[data-contact-target="compose-bcc"]').click({trial:true});
    assert(await onLedge(),'Scrolling to Bcc keeps the perch with the subject');
    await page.evaluate(()=>setI18nLanguage('zh-CN'));
    await page.evaluate(()=>{
      document.querySelector('.compose-extra-recipients').open=false;
      document.body.style.zoom='';document.documentElement.style.removeProperty('--fz');
    });
    await page.setViewportSize({width:1440,height:1000});
    for(const [style,item,part] of [['nature','wings','.growth-wings'],['ranger','mech_wings','.growth-mech-wings']]) {
      await mutate('style',{style});await mutate('equip',{slot:'accessory',item});
      // Live wings release their CSS loops at rest; inspect a real interaction.
      await page.evaluate(()=>mailaiCompanionMotion.react('greet',document.getElementById('btn-compose-ai')));
      await page.waitForFunction(part=>document.querySelector('#btn-compose-ai '+part+' .pet-reward-motion').getAnimations().length>0,part);
      for(const mode of ['light','dark']) {
        await page.evaluate(mode=>applyTheme(mode),mode);
        for(const phase of [0,.18,.34,.58,.84]) {
          const check=await page.locator('#btn-compose-ai .mail-companion').evaluate((svg,{part,phase})=>{
            for(const animation of svg.getAnimations({subtree:true})) {
              animation.pause();animation.currentTime=Number(animation.effect.getTiming().duration)*phase;
            }
            const wing=svg.querySelector(part), clipped=[];
            for(let n=wing;n&&n!==svg.parentElement;n=n.parentElement) {
              const s=getComputedStyle(n);
              if(s.clipPath!=='none'||n.hasAttribute('clip-path')||(n===svg&&s.overflow!=='visible'))clipped.push(n.getAttribute('class'));
            }
            const wingBox=wing.getBoundingClientRect(),card=svg.closest('.compose-card').getBoundingClientRect();
            const clip=svg.querySelector('#mailai-perch-body-clip rect');
            return {clipped,cutoff:Number(clip.getAttribute('y'))+Number(clip.getAttribute('height')),
              bodyClipped:svg.querySelector('.growth-body').closest('.companion-perch-body')?.hasAttribute('clip-path'),
              lowerBodyHidden:['.companion-foot-left','.companion-foot-right','.companion-tail'].every(selector=>getComputedStyle(svg.querySelector(selector)).display==='none'),
              inside:wingBox.left>=card.left&&wingBox.right<=card.right&&wingBox.top>=card.top&&wingBox.bottom<=card.bottom};
          },{part,phase});
          assert.deepEqual(check.clipped,[],`${style}/${mode}/${phase}: wings must not inherit portrait clipping`);
          assert.equal(check.cutoff,76);assert(check.bodyClipped&&check.lowerBodyHidden,'Body remains behind the ledge');
          assert(check.inside,`${style}/${mode}/${phase}: complete wings fit inside the writing window`);
        }
        await page.screenshot({path:`/tmp/mailai-perch-${item}-${mode}.png`});
      }
    }
    await page.setViewportSize({width:390,height:844});
    await page.evaluate(()=>{document.body.style.zoom='1.25';document.documentElement.style.setProperty('--fz','1.25');});
    assert.equal(await page.locator('#btn-compose-ai .mail-companion').evaluate(n=>getComputedStyle(n).overflow),'visible');
    await page.screenshot({path:'/tmp/mailai-perch-compact.png'});
    await page.setViewportSize({width:320,height:630});
    await page.evaluate(()=>setI18nLanguage('en'));
    for(const zoom of [.92,1,1.12,1.25]) {
      const layout=await trigger.evaluate((button,zoom)=>{
        document.body.style.zoom=zoom;
        document.documentElement.style.setProperty('--fz',zoom);
        const box=selector=>document.querySelector(selector).getBoundingClientRect();
        const target=button.getBoundingClientRect();
        return {
          cc:box('.compose-extra-recipients>summary').right<=target.left,
          book:box('.compose-recipient-field .recipient-book-button').bottom<=target.top+1,
          label:getComputedStyle(button.querySelector('.compose-ai-label')).opacity,
          usable:target.height>=43.9 && target.bottom<=box('#compose-subject').top+1,
        };
      },zoom);
      assert.deepEqual(layout,{cc:true,book:true,label:'1',usable:true},'Compact English action at scale '+zoom);
    }
    // Returning to the breakpoint with a vertical scrollbar used to put
    // WebKit in a different layout from the same width without one.
    await page.evaluate(()=>{
      document.body.style.zoom='1.12';document.documentElement.style.setProperty('--fz','1.12');
    });
    for(const width of [540,600,540]) {
      await page.setViewportSize({width,height:620});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const compact=await trigger.evaluate(button=>{
        const rect=button.getBoundingClientRect();
        return rect.bottom<=document.querySelector('#compose-subject').getBoundingClientRect().top+1;
      });
      assert.equal(compact,width===540,'Consistent layout after resizing to '+width);
    }
    assert.deepEqual(errors,[]);
    console.log('Perch wings: feather/mechanical wing phases, light/dark, independent body clipping, complete wing space and compact zoom passed');
  } finally {
    if(browser)await browser.close();
    const stopped=once(fixture,'exit');fixture.kill('SIGTERM');if(fixture.exitCode===null)await stopped;
  }
})().catch(e=>{console.error(e);process.exitCode=1});
