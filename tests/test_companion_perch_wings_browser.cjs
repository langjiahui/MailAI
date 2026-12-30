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
    const hop=page.locator('#compose-modal > .compose-pet-hop');
    const avatar=page.locator('.compose-ai-avatar .mail-companion');
    const perched=trigger.locator('.compose-perch-art');
    await hop.waitFor({state:'detached'});
    assert(await avatar.isVisible() && !await perched.isVisible(),'Only one pet in the open editor');
    const writer=await avatar.boundingBox();
    const header=await page.locator('#compose-ai-panel .compose-ai-panel-head').boundingBox();
    const title=await page.locator('#compose-ai-scene-title').boundingBox();
    const paper=await avatar.locator('.companion-desk').boundingBox();
    assert(writer.width>=90 && writer.y>=0 && writer.y<header.y-30,'XiaoYou peeks over the top of the writing panel');
    assert(paper.x+paper.width<title.x && paper.y+paper.height<header.y+header.height,'The sheet clears the title and input');
    // Stroke across the stationary hit area, including the part above the panel.
    // The pencil stays put while the closed eyes and torso follow the hand.
    for(const side of [-1,0,1]) {
      const x=writer.x+writer.width*(.5+side*.23),y=writer.y+writer.height*(side ? .48 : .26);
      await page.mouse.move(x,y);
      await page.waitForFunction(side=>{
        const svg=document.querySelector('.compose-ai-avatar .mail-companion');
        const css=part=>getComputedStyle(svg.querySelector('.companion-'+part));
        const hand=document.querySelector('.xiaoyou-pat-hand[data-petting]:popover-open');
        if(!hand)return false;
        const turn=parseFloat(getComputedStyle(hand.firstElementChild).rotate);
        const aimed=side ? turn*side>35 && parseFloat(css('torso').rotate)*side>1 : Math.abs(turn)<17;
        const zone=side===0?'top':side<0?'left':'right';
        const stroke=side===0?'pat-wrist':'pat-cheek';
        return aimed && hand.dataset.side===zone && svg.dataset.patSide===zone &&
          hand.getAnimations({subtree:true}).some(a=>a.animationName===stroke) &&
          svg.dataset.motionClip==='nuzzle' && parseFloat(css('torso').translate.split(' ')[1])*(side?1:-1)>0 &&
          Number(css('eyes').opacity)<.1 && Number(css('happy-eyes').opacity)>.9;
      },side,{timeout:3000});
      assert(await page.locator('.xiaoyou-pat-hand').evaluate((hand,{x,y})=>{
        const r=hand.getBoundingClientRect(),hit=document.elementFromPoint(x,y);
        const fingers=hand.getAnimations({subtree:true}).filter(a=>a.animationName==='pat-fingers');
        return Math.abs(r.left-x)<2 && Math.abs(r.top-y)<2 && fingers.length===5 &&
          new Set(fingers.map(a=>a.effect.getTiming().delay)).size>1 &&
          hit.closest('.compose-ai-avatar') && getComputedStyle(hit).cursor==='none';
      },{x,y}),'One articulated hand follows the pointer and leaves the portrait interactive');
      if(side===0) {
        // Hold the mouse still through a complete stroke. The palm must
        // travel on its own and the eyelids must not reset between cycles.
        await page.waitForFunction(()=>{
          const hand=document.querySelector('.xiaoyou-pat-hand[data-petting]');
          const stroke=hand?.getAnimations({subtree:true}).find(a=>a.animationName==='pat-wrist');
          return stroke?.effect.getComputedTiming().currentIteration>=1;
        },null,{timeout:4000});
        assert(await page.locator('.xiaoyou-pat-hand').evaluate(hand=>{
          const motion=hand.getAnimations({subtree:true}).find(a=>a.animationName==='pat-wrist');
          const palm=motion.effect.target;
          const sample=t=>{
            motion.currentTime=t*motion.effect.getTiming().duration;
            return new DOMMatrixReadOnly(getComputedStyle(palm).transform).e;
          };
          const start=motion.currentTime;
          const travel=sample(.57)-sample(.27);
          motion.currentTime=start;
          return travel>palm.offsetWidth*.4 && getComputedStyle(document.querySelector('.compose-ai-avatar .companion-eyes')).opacity==='0';
        }),'Holding still keeps a visible brush stroke and a contented expression');
      }
    }
    // Under the beak the wrist faces up, three fingers scratch and the
    // bird raises its chin. Turning around the face reuses the same hand.
    await page.mouse.move(writer.x+writer.width*.5,writer.y+writer.height*.62);
    await page.waitForFunction(()=>{
      const hand=document.querySelector('.xiaoyou-pat-hand[data-petting][data-side="bottom"]');
      const svg=document.querySelector('.compose-ai-avatar .mail-companion[data-pat-side="bottom"]');
      if(!hand || !svg)return false;
      const angle=parseFloat(getComputedStyle(hand.firstElementChild).rotate)*Math.PI/180;
      const motions=hand.getAnimations({subtree:true});
      const hearts=motions.filter(a=>a.animationName==='pat-heart-rise');
      return Math.cos(angle)<-.85 && motions.some(a=>a.animationName==='pat-chin') &&
        motions.filter(a=>a.animationName==='pat-scratch').length===3 &&
        parseFloat(getComputedStyle(svg.querySelector('.companion-torso')).translate.split(' ')[1])<0 &&
        getComputedStyle(svg.querySelector('.companion-grin')).display!=='none' &&
        hearts.length===3 && new Set(hearts.map(a=>a.effect.getTiming().delay)).size===3 &&
        hearts.some(a=>Number(getComputedStyle(a.effect.target).opacity)>.5);
    },null,{timeout:3000});
    assert.equal(await page.locator('.xiaoyou-pat-hand').count(),1);
    const chin=await page.waitForFunction(()=>document.querySelector('.xiaoyou-pat-hand')
      .getAnimations({subtree:true}).find(a=>a.animationName==='pat-chin'));
    await page.mouse.down();
    await page.mouse.up();
    assert(await chin.evaluate(a=>a.playState==='running' &&
      a.effect.target.closest('.xiaoyou-pat-hand').matches(':popover-open[data-petting][data-side="bottom"]')),
      'Clicking the writing portrait keeps the same chin stroke after release');
    await page.mouse.move(1,1);
    assert.equal(await page.locator('.xiaoyou-pat-hand').count(),0);
    await page.waitForFunction(()=>{
      const svg=document.querySelector('.compose-ai-avatar .mail-companion');
      return svg.dataset.motionActive==='false' && !svg.dataset.patSide &&
        !svg.querySelector('.companion-torso').style.getPropertyValue('--pat-lean') &&
        getComputedStyle(svg.querySelector('.companion-eyes')).opacity==='1' &&
        getComputedStyle(svg.querySelector('.companion-happy-eyes')).display==='none';
    },null,{timeout:3000});
    await page.keyboard.press('Escape');
    await hop.waitFor({state:'detached'});
    assert(await perched.isVisible() && !await avatar.isVisible() && await onLedge(),'Escape returns the pet to the edge');
    assert(await trigger.evaluate(n=>n===document.activeElement));

    // Sample the real keyframes in one task. Wall-clock waits can miss the
    // kick entirely on a busy runner. Interrupt in midair and check continuity.
    const jump=await page.evaluate(async()=>{
      const current=()=>document.querySelector('#compose-modal > .compose-pet-hop');
      const box=n=>n.getBoundingClientRect();
      const source=box(document.querySelector('.compose-perch-art'));
      const panel=document.querySelector('#compose-ai-panel');
      const editor=document.querySelector('#compose-modal > .compose-card');
      const original=box(editor);
      toggleComposeAiPanel(true);
      await Promise.resolve();
      const node=current();
      if(!node)return {static:mailaiMotion.reduce()};
      const animations=[...node.getAnimations({subtree:true}),...panel.getAnimations(),...editor.getAnimations()];
      const sample=ms=>{
        for(const a of animations){a.pause();a.currentTime=ms;}
        return box(node);
      };
      const initial=sample(0),standing=sample(270);
      const held=Math.abs(box(editor).right-original.right)<1 && getComputedStyle(panel).opacity==='0';
      sample(640);
      const revealed=Number(getComputedStyle(panel).opacity)>0;
      const airborne=sample(460);
      const follows=held && getComputedStyle(panel).opacity==='0' && revealed;
      const interrupted=box(editor);
      const legs=['left','right'].map(side=>getComputedStyle(node.querySelector('.companion-foot-'+side)).transform);
      const single=['.compose-perch-art','.compose-ai-avatar'].every(s=>getComputedStyle(document.querySelector(s)).visibility==='hidden');
      toggleComposeAiPanel(false);
      await Promise.resolve();
      const back=box(current());
      return {
        single,follows,origin:Math.abs(initial.left+initial.width/2-source.left-source.width/2)<1,
        standing:standing.top<initial.top-10, flying:airborne.top<standing.top-35,
        kicking:legs[0]!==legs[1], continuous:Math.hypot(back.left-airborne.left,back.top-airborne.top)<1 &&
          Math.abs(box(editor).right-interrupted.right)<1,
      };
    });
    if(!jump.static)assert.deepEqual(jump,{single:true,follows:true,origin:true,standing:true,flying:true,kicking:true,continuous:true});
    await hop.waitFor({state:'detached'});
    assert(await onLedge() && await perched.isVisible());
    await page.evaluate(()=>{mailaiPetDetail.set('economy',false);toggleComposeAiPanel(true);});
    assert.equal(await hop.count(),0);
    assert(await avatar.isVisible() && !await perched.isVisible(),'Economy mode switches without duplicating the bird');
    await page.evaluate(()=>toggleComposeAiPanel(false));
    assert.equal(await hop.count(),0);
    await page.evaluate(()=>mailaiPetDetail.set('full',false));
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
    // Dismiss Bcc suggestions before collapsing the address fields.
    await page.locator('#compose-title').click();
    await page.evaluate(()=>setI18nLanguage('zh-CN'));
    await page.evaluate(()=>{
      document.querySelector('.compose-extra-recipients').open=false;
      document.body.style.zoom='';document.documentElement.style.removeProperty('--fz');
    });
    await page.setViewportSize({width:1440,height:1000});
    for(const [style,item,part,bag] of [['nature','wings','.growth-wings','canvas_bag'],['ranger','mech_wings','.growth-mech-wings','field_case']]) {
      await mutate('purchase',{item:bag,token:crypto.randomUUID()});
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
      await trigger.click();
      await hop.waitFor({state:'detached'});
      const fitted=await avatar.evaluate((svg,{part,bag})=>{
        const box=selector=>svg.querySelector(selector).getBoundingClientRect();
        const title=svg.closest('#compose-ai-panel').querySelector('#compose-ai-scene-title').getBoundingClientRect();
        const pouch=box(`[data-outfit-piece="${bag}"] > path`);
        const rest=box(part);
        const body=box('.growth-body');
        const sheet=box('.companion-desk');
        mailaiCompanionMotion.react('peek',svg);
        const spread=svg.querySelector(part).getAnimations({subtree:true});
        const clear=[0,.18,.34,.48,.84].every(phase=>{
          for(const a of spread){a.pause();a.currentTime=a.effect.getTiming().duration*phase;}
          return box(part).right<title.left;
        });
        return {bag:pouch.width>0 && pouch.left<sheet.left,visible:rest.left<body.left && rest.right>body.right,
          clear:spread.length>0 && clear};
      },{part,bag});
      assert.deepEqual(fitted,{bag:true,visible:true,clear:true},`${style}: desk keeps the bag beside the paper and wing tips clear of the title`);
      await page.keyboard.press('Escape');
      await hop.waitFor({state:'detached'});
      assert(await perched.isVisible() && await onLedge());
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
    console.log('Perch wings and patting passed for directional strokes, held contact, feather/mechanical wing phases, light/dark, independent body clipping, complete wing space and compact zoom');
  } finally {
    if(browser)await browser.close();
    const stopped=once(fixture,'exit');fixture.kill('SIGTERM');if(fixture.exitCode===null)await stopped;
  }
})().catch(e=>{console.error(e);process.exitCode=1});
