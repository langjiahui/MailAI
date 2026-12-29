// Synthetic workspace only: exercise empty-state actions without contacting AI.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('playwright');
(async()=>{
 for(const engine of [chromium,webkit]){
  const browser=await engine.launch();try{
   const p=await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'}),errors=[];
   p.on('pageerror',e=>errors.push(e.message));
   await p.addInitScript(()=>localStorage.setItem('mailai.onboarding.v2',JSON.stringify({mailboxDone:true,aiDone:true,deferred:true})));
   await p.goto(process.env.MAILAI_TEST_URL||'http://127.0.0.1:18797/');await p.locator('#app-preloader').waitFor({state:'detached'});
   await p.locator('#email-list .email-item').first().waitFor();
   assert(await p.evaluate(()=>_systemConfig.accounts.every(a=>a.user.endsWith('@example.test'))));
   const snapshot=await p.evaluate(()=>api('/api/companion/growth'));
   snapshot.items=snapshot.items.map(i=>({...i,owned:i.slot==='theme'||i.id==='stamp_edge'||i.owned}));let reward='',frame='';
   await p.route('**/api/companion/{growth,heartbeat}',r=>r.fulfill({contentType:'application/json',body:JSON.stringify({...snapshot,equipped:{...snapshot.equipped,theme:reward,frame}})}));
   // Exercise the cross-window invalidation path and verify both the theme
   // and the frame before inspecting the illustration in each layout.
   async function syncDecor(){
    await p.evaluate(()=>window.dispatchEvent(new StorageEvent('storage',{key:'mailai-workspace-decor-changed'})));
    await p.waitForFunction(({frame,reward})=>{
     const applied=document.documentElement.dataset;
     return !!document.body.dataset.petStage&&(applied.frame||'')===frame&&(applied.rewardTheme||'')===reward;
    },{frame,reward});
   }
   await syncDecor();
   const empty=p.locator('#reading-empty'),first=p.locator('#reading-start-first');
   assert(await empty.isVisible());assert(await first.isEnabled());
   const landscape=empty.locator('.reading-start-illustration .letterhead-art');
   assert.equal(await landscape.isVisible(),false);
   for(frame of ['', 'stamp_edge'])for(reward of ['', 'theme_monochrome','theme_baowu']){
    await syncDecor();
    for(const mode of ['light','dark'])for(const language of ['zh-CN','en']){
     await p.evaluate(({mode,language})=>{applyTheme(mode);setI18nLanguage(language);},{mode,language});
     for(const width of [1440,900,390]){
      await p.setViewportSize({width,height:800});
      if(width<=1024){
       assert.equal(await empty.isVisible(),false);
       const widths=await p.locator('.list-pane').evaluate(n=>[n.getBoundingClientRect().width,n.parentElement.getBoundingClientRect().width]);
       assert(Math.abs(widths[0]-widths[1])<=16,`List fills the compact workspace at ${width}: ${widths}`);
       continue;
      }
      await empty.waitFor({state:'visible'});
      assert.equal(await landscape.isVisible(),Boolean(frame),JSON.stringify({reward,frame,mode,language,width}));
      assert.equal(await empty.locator('.reading-art-stamp-letter').isVisible(),!frame);
      assert.equal(await empty.locator('.reading-art-stamp-print').isVisible(),Boolean(frame));
      if(!frame){
       const centered=await empty.locator('.reading-start-art').evaluate(art=>{
        const picture=art.getBoundingClientRect(),scene=art.parentElement.getBoundingClientRect();
        return Math.abs((picture.left+picture.right)-(scene.left+scene.right))<2;
       });
       assert(centered,'Standalone letter is centered without a landscape gutter');
      }
      if(frame){
       const composition=await landscape.evaluate(n=>{
        const scene=n.parentElement, hills=n.getBoundingClientRect(), letter=scene.querySelector('svg').getBoundingClientRect();
        const title=document.querySelector('.reading-start-copy h2');
        return {layered:hills.left<letter.left && hills.right>letter.left && hills.bottom>letter.top,
         clear:scene.getBoundingClientRect().bottom<=title.getBoundingClientRect().top,
         mask:getComputedStyle(n,'::after').maskImage.includes('letterhead-score-hills.svg'),
         titleRule:getComputedStyle(title,'::after').content};
       });
       assert.deepEqual(composition,{layered:true,clear:true,mask:true,titleRule:'none'});
      }
      const result=await empty.evaluate(n=>{
       const pane=n.closest('.reading-pane'),r=pane.getBoundingClientRect(),art=n.querySelector('svg').getBoundingClientRect(),buttons=[...n.querySelectorAll('button')];
       const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
       const lum=color=>{ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0)};
       const ratios=buttons.map(b=>{const s=getComputedStyle(b),a=lum(s.color),z=lum(s.backgroundColor);return (Math.max(a,z)+.05)/(Math.min(a,z)+.05)});
       return {fits:art.left>=r.left&&art.right<=r.right&&buttons.every(b=>{const q=b.getBoundingClientRect();return q.left>=r.left&&q.right<=r.right&&q.bottom<=r.bottom}),overflow:pane.scrollWidth>pane.clientWidth+1,ratios};
      });
      assert(result.fits&&!result.overflow&&result.ratios.every(v=>v>=4.5),JSON.stringify({reward,mode,language,width,result}));
     }
    }
   }
   await p.setViewportSize({width:1440,height:960});await p.evaluate(()=>{applyTheme('light');setI18nLanguage('en');});
   // The first read still has the old frame. A concurrent caller must wait
   // for a fresh profile instead of resolving against the previous one.
   await p.route('**/api/companion/growth',r=>r.fulfill({json:{...snapshot,
    equipped:{...snapshot.equipped,theme:reward,frame:'stamp_edge'}}}),{times:1});
   frame='';
   const applied=await p.evaluate(async()=>{
    const previous=mailaiPet.refresh();
    await mailaiPet.refresh();
    const frame=document.documentElement.dataset.frame||'';
    await previous;
    return frame;
   });
   assert.equal(applied,'','Refresh resolves after applying the new frame');
   assert.equal(await landscape.isVisible(),false,'Unequipping restores the standalone letter illustration');
   assert.equal(await first.innerText(),'Read first message');
   const row=await p.locator('#email-list .email-item').first().evaluate(n=>({id:Number(n.dataset.id),account:n.dataset.accountId||''}));
   await first.focus();await p.keyboard.press('Enter');
   await p.waitForFunction(id=>selectedEmailDetail?.id===id,row.id);
   if(row.account)assert.equal(await p.evaluate(()=>selectedEmailAccountId),row.account);
   await empty.waitFor({state:'hidden'});
   await p.evaluate(()=>resetReadingPane());await empty.waitFor({state:'visible'});
   await p.locator('#reading-start-assistant').click();await p.locator('#assistant-panel').waitFor({state:'visible'});
   assert(await p.locator('#assistant-input').evaluate(n=>n===document.activeElement));
   await p.evaluate(()=>{closeAssistant();document.getElementById('email-list').replaceChildren()});await p.waitForFunction(()=>document.getElementById('reading-start-first').disabled);
   await p.evaluate(()=>renderEmailList(allEmails));await p.waitForFunction(()=>!document.getElementById('reading-start-first').disabled);
   for(const width of [900,390]){
    await p.setViewportSize({width,height:540});
    const list=p.locator('#email-list'), message=list.locator('.email-item').nth(8);
    await message.scrollIntoViewIfNeeded();
    const position=await list.evaluate(n=>n.scrollTop);
    assert(position>0);
    await message.focus();
    await p.keyboard.press('Enter');
    const back=p.locator('#reading-back');
    await back.waitFor({state:'visible'});
    assert(await back.evaluate(n=>document.activeElement===n));
    assert.equal(await list.isVisible(),false);
    await p.waitForFunction(()=>!!selectedEmailDetail);
    await p.keyboard.press('Enter');
    await list.waitFor({state:'visible'});
    assert.equal(await list.evaluate(n=>n.scrollTop),position);
    assert(await message.evaluate(n=>document.activeElement===n && n.getAttribute('aria-current')==='true'));
    await p.keyboard.press('ArrowDown');
    assert(await list.locator('.email-item').nth(9).evaluate(n=>document.activeElement===n));
   }
   await p.setViewportSize({width:900,height:720});
   const withAttachment=p.locator('#email-list .email-item[data-id="1"]').first();
   await withAttachment.click();
   await p.locator('.attachments .attachment-row').first().hover();
   await p.locator('.attachments .attachment-preview-action').first().click();
   await p.locator('.file-preview pre').waitFor();
   await p.keyboard.press('Escape');
   await p.locator('.file-preview').waitFor({state:'hidden'});
   await p.locator('[data-mail-action="reply"]').click();
   await p.locator('#compose-message').fill('Synthetic draft for the compact reader');
   await p.locator('#btn-save-draft').click();
   await p.locator('#compose-modal').waitFor({state:'hidden'});
   await p.locator('#reading-back').click();
   assert(await withAttachment.evaluate(n=>n===document.activeElement));
   await p.setViewportSize({width:1024,height:720});
   await withAttachment.click();
   await p.locator('.reading-header').waitFor();
   await p.evaluate(()=>openAssistant());
   await p.waitForFunction(()=>document.body.classList.contains('assistant-split'));
   await p.locator('#reading-back').click();
   await p.locator('#assistant-panel').waitFor({state:'hidden'});
   assert(await withAttachment.evaluate(n=>n===document.activeElement));

   // Sample the painted tile, including gradients and inset shadows. A transparent
   // computed backgroundColor alone missed the white tile in the dark archive.
   await p.setViewportSize({width:1512,height:800});
   await p.evaluate(()=>openAccountMailbox(activeMailAccount().id,'local_archive'));
   const icon=p.locator('#email-list .empty-mail-icon');
   await icon.waitFor({state:'visible'});
   for(reward of ['', 'theme_monochrome','theme_baowu']){
    await syncDecor();
    for(const mode of ['light','dark']){
     await p.evaluate(mode=>applyTheme(mode),mode);
     const png=await icon.screenshot({animations:'disabled',scale:'css'});
     const result=await icon.evaluate(async(n,src)=>{
      const img=new Image();img.src='data:image/png;base64,'+src;await img.decode();
      const ctx=document.createElement('canvas').getContext('2d');
      ctx.drawImage(img,0,0);
      const lum=(x,y)=>[...ctx.getImageData(x,y,1,1).data].slice(0,3)
       .map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4})
       .reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
      const tile=lum(img.width/2,img.height/6);
      ctx.fillStyle=getComputedStyle(n.querySelector('svg')).stroke;ctx.fillRect(0,0,1,1);
      const stroke=lum(0,0);
      return {tile,contrast:(Math.max(tile,stroke)+.05)/(Math.min(tile,stroke)+.05)};
     },png.toString('base64'));
     assert((mode==='dark'?result.tile<.2:result.tile>.6)&&result.contrast>=3,
      JSON.stringify({mode,reward,result}));
    }
   }
   assert.deepEqual(errors,[]);
   console.log(`PASS ${engine.name()}: reading start, archive icon contrast across six palettes, compact list, keyboard, attachment preview and draft round trip`);
  }finally{await browser.close()}
 }
})().catch(e=>{console.error(e);process.exitCode=1});
