const assert=require('node:assert/strict');
(async()=>{
 const browser=await require('playwright')[process.env.MAILAI_BROWSER||'chromium'].launch();
 try{
 const p=await browser.newPage();
 p.setDefaultTimeout(3500);
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.addInitScript(()=>localStorage.setItem('mailai.onboarding.v2',JSON.stringify({deferred:true,mailboxDone:true,aiDone:true})));
 await p.route('**/api/assistant/skills',r=>r.fulfill({json:Array.from({length:9},(_,i)=>({name:'long-skill-'+i,title:'测试技能'+i,enabled:true}))}));
 await p.goto(process.env.MAILAI_FIXTURE_URL||'http://127.0.0.1:28794');
 await p.waitForSelector('.email-item');
 assert(await p.evaluate(()=>_systemConfig.accounts.every(a=>a.user.endsWith('@example.test'))));
 await p.evaluate(()=>openAssistant());
 for(const [width,height,zoom,mode,theme] of [[1600,950,1,'light',''],[900,640,1.25,'dark','theme_monochrome'],[390,800,1.12,'light','theme_baowu']]){
  await p.setViewportSize({width,height});
  await p.emulateMedia({reducedMotion:width===900?'reduce':'no-preference'});
  await p.evaluate(({zoom,mode,theme})=>{applyTheme(mode);document.documentElement.dataset.rewardTheme=theme;document.body.style.zoom=zoom;document.documentElement.style.setProperty('--fz',zoom);updateAssistantPlacement()}, {zoom,mode,theme});
  for(const [trigger,menu,edge] of [['#assistant-scope-picker summary','.assistant-scope-options','left'],['.run-context','#skill-options','right'],['.run-context','.run-sheet','right']]){
   await p.locator(trigger).click();
   if(menu==='#skill-options')await p.locator('.run-sheet [data-run=skills]').click();
   await p.locator(menu+'.composer-surface').waitFor();
   await p.waitForTimeout(320);
   const v=await p.evaluate(([trigger,menu,edge])=>{
    const a=document.querySelector(trigger).getBoundingClientRect(),el=document.querySelector(menu),b=el.getBoundingClientRect();
    return [b.left,b.top,b.right,b.bottom,Math.min(Math.abs(a.top-b.bottom-8),Math.abs(b.top-a.bottom-8)),Math.abs(a[edge]-b[edge]),el.scrollWidth-el.clientWidth];
   },[trigger,menu,edge]);
   console.log(width,menu,v.map(Math.round));
   assert(v[0]>=0&&v[1]>=0&&v[2]<=width+1&&v[3]<=height+1&&v[4]<3&&(v[5]<3||width===390)&&v[6]<=1);
   await p.keyboard.press('Escape');await p.locator(menu).waitFor({state:'hidden'});
  }
 }
 assert.deepEqual(errors,[]);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
