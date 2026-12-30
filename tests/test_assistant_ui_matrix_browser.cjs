// Release audit: synthetic content only; themes are rendered locally, no mail/model actions.
const assert=require('node:assert/strict'),{chromium,webkit}=require('playwright');
async function run(engine){
 const browser=await engine.launch();let checked=0;
 try{
  const p=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'}),errors=[];
  p.on('pageerror',error=>errors.push(error.message));
  await p.addInitScript(()=>localStorage.setItem('mailai.onboarding.v2',JSON.stringify({deferred:true,mailboxDone:true,aiDone:true})));
  await p.goto(process.env.MAILAI_FIXTURE_URL||'http://127.0.0.1:18795');await p.locator('#app-preloader').waitFor({state:'hidden'});await p.locator('.email-item').first().waitFor();
  assert(await p.evaluate(()=>_systemConfig.accounts.every(a=>a.user.endsWith('@example.test'))));
  await p.locator('.email-item').first().click();await p.waitForFunction(()=>!!selectedEmailDetail);
  await p.evaluate(()=>{
   openAssistant();
   resetAssistantConversation();
   const sources=[...document.querySelectorAll('.email-item[data-id]')].slice(0,2).map((row,i)=>({id:Number(row.dataset.id),subject:'合同',from_name:'项目联系人'.repeat(8)+i,from_addr:'team'+i+'@example.test'}));
   appendAssistantMessage('assistant','合成摘要 [email_id:'+sources[0].id+']',sources);
   const draft='### 周五前确认两件事\n\n1. 下周二上午 10 点是拟定时间，需要核对现场排班。\n2. 确认当天由谁负责验收。\n\n### 建议回复\n\n同事，你好！\n\n我会核对下周二上午的现场排班，并在周五前回复交付时间和验收人。如需改期，我会附上可选时段。';
   appendAssistantMessage('user','核对项目交付安排并给出建议回复');
   const reply=appendAssistantMessage('assistant',draft,[{id:selectedEmailDetail.id,subject:selectedEmailDetail.subject}]);
   decorateAssistantBotTurn(reply,draft); // Restoring history re-runs the turn decoration.
   const node=document.createElement('div');node.className='assistant-message bot';node.innerHTML='<div class="assistant-bubble"></div>';document.getElementById('assistant-messages').append(node);
   mailaiAssistantSearch.restore(node,{id:'ui-release-audit',conversation_id:assistantConversationId,status:'complete',account_user:'audit@example.test',conditions:[{field:'sender',value:'合成同事'}],keywords:['合同'],actions:[]},[{id:9001,subject:'合成采购合同及交付安排 / Synthetic contract and delivery schedule '.repeat(4),from_name:'合成同事',from_addr:'client@example.test',date:'2026-10-17T12:30:00',preview:'合成邮件片段：请核对采购合同和项目交付日期。'.repeat(5)}]);
  });
  async function frame(language,theme,mode,width,height,zoom){
   await p.setViewportSize({width,height});
   await p.evaluate(({language,theme,mode,zoom})=>{setI18nLanguage(language);applyTheme(mode);if(theme)document.documentElement.dataset.rewardTheme=theme;else delete document.documentElement.dataset.rewardTheme;document.body.style.zoom=zoom;document.documentElement.style.setProperty('--fz',zoom);updateAssistantPlacement();},{language,theme,mode,zoom});
   await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  }
  async function contrast(root,selector,context){
   const failures=await root.evaluate((root,selector)=>{
    const ctx=document.createElement('canvas').getContext('2d');
    const paint=color=>{ctx.fillStyle=color;ctx.fillRect(0,0,1,1);};
    const luminance=rgb=>rgb.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
    return [...root.querySelectorAll(selector)].filter(n=>n.getClientRects().length&&n.textContent.trim()).map(n=>{
     const ancestors=[];for(let a=n;a;a=a.parentElement)ancestors.unshift(a);
     ctx.clearRect(0,0,1,1);paint('#fff');ancestors.forEach(a=>paint(getComputedStyle(a).backgroundColor));const bg=luminance([...ctx.getImageData(0,0,1,1).data]);
     ctx.clearRect(0,0,1,1);paint(getComputedStyle(n).color);const fg=luminance([...ctx.getImageData(0,0,1,1).data]);
     return {text:n.textContent.trim().slice(0,35),ratio:(Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05)};
    }).filter(n=>n.ratio<4.5);
   },selector);
   assert.deepEqual(failures,[],JSON.stringify({context,failures}));
  }
  const card=p.locator('[data-search-run-id=ui-release-audit] .assistant-search-candidate');
  const reply=p.locator('.assistant-message.bot:has(.assistant-reply-sheet)');
  for(const language of ['zh-CN','en'])for(const theme of ['','theme_monochrome','theme_baowu'])for(const mode of ['light','dark'])for(const [width,height,zoom]of [[1440,1000,1],[900,640,1.25],[390,800,1.2]]){
   const context={surface:'candidate',language,theme,mode,width,height,zoom};await frame(language,theme,mode,width,height,zoom);
   const link=p.locator('.turn-sources');
   const sourceSummary=p.locator('details.assistant-sources:has(.turn-sources) > summary');
   assert.equal(await sourceSummary.innerText(),language==='en'?'Sources':'来源');
   assert.equal(await sourceSummary.getAttribute('aria-label'),language==='en'?'View sources · 2 emails':'查看依据 · 2 封邮件');
   assert(await p.locator('.assistant-source-link').evaluate(b=>{
    return getComputedStyle(b,'::before').content.includes('项目联系人') &&
      b.clientWidth>0 && b.scrollWidth<=b.clientWidth+1 && b.parentElement.scrollWidth<=b.parentElement.clientWidth+1;
   }),JSON.stringify(context));
   if(!await link.isVisible())await sourceSummary.click();
   assert.match(await link.innerText(),language==='en'?/View source mail in list.*2/:/在列表中查看来源邮件.*2/);
   assert(await link.evaluate(n=>n.clientWidth>0 && n.scrollWidth<=n.clientWidth+1),JSON.stringify(context));
   assert.match(await p.locator('#assistant-panel').evaluate(n=>getComputedStyle(n).backgroundImage),
    /radial-gradient\(/,JSON.stringify({...context,surface:'chat with sources open'}));
   assert(await link.evaluate(n=>{
    const senders=n.closest('details[open]').querySelectorAll('.source-copy small');
    return senders.length===2 && [...senders].every((s,i)=>s.innerText.includes('项目联系人') &&
      s.innerText.includes('team'+i+'@example.test') && s.clientWidth>0 && s.clientHeight>0 &&
      s.scrollWidth<=s.clientWidth+1 && s.scrollHeight<=s.clientHeight+1);
   }),JSON.stringify({...context,surface:'expanded source senders'}));
   await contrast(p.locator('#assistant-messages'),'.turn-sources,.assistant-sources[open] .source-copy small',context);
   const evidence=reply.locator('.assistant-sources summary');
   assert.equal(await evidence.innerText(),language==='en'?'Source':'来源');
   assert.equal(await evidence.getAttribute('aria-label'),language==='en'?'View source · 1 email':'查看依据 · 1 封邮件');
   assert.equal(await reply.locator('[data-draft-open-compose]').innerText(),language==='en'?'Use in reply draft':'填入回复草稿');
   const actions=reply.locator('.assistant-turn-footer button:visible');
   assert.deepEqual(await actions.evaluateAll(buttons=>buttons.map(b=>b.getAttribute('aria-label'))),
    language==='en'?['Copy full reply','Save as report','Regenerate','More']:['复制全文','保存为报告','重新生成','更多']);
   assert(await actions.evaluateAll(buttons=>buttons.every(b=>{
    const icon=b.querySelector('svg')?.getBoundingClientRect();
    return b.title===b.getAttribute('aria-label') && icon?.width>=16 && icon.height>=16 &&
      b.offsetWidth>=32 && b.offsetHeight>=32 && getComputedStyle(b).opacity==='1';
   })),JSON.stringify({...context,surface:'answer actions'}));
   assert(await reply.evaluate(n=>{
    const sheet=n.querySelector('.assistant-reply-sheet');
    return sheet.previousElementSibling.matches('details.assistant-sources')&&getComputedStyle(sheet).boxShadow==='none'
     &&[n,...n.querySelectorAll('section,summary,header,footer,.assistant-turn-footer,button')].every(el=>el.scrollWidth<=el.clientWidth+1);
   }),JSON.stringify({...context,surface:'reply'}));
   await contrast(reply,'li,summary,.assistant-reply-sheet-meta,.assistant-reply-sheet-actions button,.assistant-turn-btn',context);
   const toggle=card.locator('[data-search-source-details]');if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
   assert(await card.evaluate(n=>[n,...n.querySelectorAll('button,dl,dd,p')].every(x=>x.scrollWidth<=x.clientWidth+1)),JSON.stringify(context));
   await contrast(card,'b,small,dt,dd,p strong,.assistant-search-open-mail',context);
   const open=card.locator('[data-search-loop-source]');await open.scrollIntoViewIfNeeded();
   assert(await open.evaluate(n=>{const r=n.getBoundingClientRect();return n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}),JSON.stringify(context));
   assert(await p.locator('#assistant-jump-latest').evaluate(n=>{if(n.hidden)return true;const r=n.getBoundingClientRect(),a=n.parentElement.getBoundingClientRect();return r.top>=a.top-1&&r.bottom<=a.bottom+1;}),'Jump control fits its own space: '+JSON.stringify(context));
   checked++;
  }
  await frame('zh-CN','','light',1440,1000,1);
  const summary=reply.locator('.assistant-sources summary');
  await summary.press('Enter');await reply.locator('.assistant-source-list [data-email-id]').waitFor();
  await summary.press('Space');assert.equal(await reply.locator('.assistant-sources[open]').count(),0);
  assert(await reply.evaluate(async n=>{
   const original=selectedEmailDetail,compose=openCompose;
   const clipboard=Object.getOwnPropertyDescriptor(navigator,'clipboard');
   let seed,copied;
   try{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{copied=text;}}});
    n.querySelector('[data-draft-copy]').click();
    if(!copied.startsWith('同事，你好！')||copied.includes('查看依据'))return false;
    n.querySelector('[data-turn-copy]').click();
    if(copied!==n.dataset.rawAnswer)return false;
    selectedEmailDetail={id:99999,from_addr:'other@example.test'};
    openCompose=data=>{seed=data;};
    n.querySelector('[data-draft-open-compose]').click();
    return seed.mode==='reply'&&seed.assistant_review&&seed.reply_to_email_id===original.id
     &&seed.to_addr===(original.reply_to||original.from_addr)&&seed.message_html.startsWith('同事，你好！');
   }finally{
    selectedEmailDetail=original;openCompose=compose;
    if(clipboard)Object.defineProperty(navigator,'clipboard',clipboard);else delete navigator.clipboard;
   }
  }),'Copying and inserting must keep draft, whole answer, and original recipient distinct');
  await p.evaluate(()=>closeAssistant());await p.locator('#assistant-panel').waitFor({state:'hidden'});
  for(const language of ['zh-CN','en']){
   await frame(language,'','light',1440,1000,1);await p.evaluate(()=>mailaiProductivity.palette());const palette=p.locator('#productivity-dialog');await palette.waitFor();
   const input=p.locator('#productivity-command-query');await input.fill(language==='en'?'SEARCH':'搜索');
   for(const theme of ['','theme_monochrome','theme_baowu'])for(const mode of ['light','dark'])for(const [width,height,zoom]of [[1440,1000,1],[900,640,1.25],[390,800,1.2]]){
    const context={surface:'commands',language,theme,mode,width,height,zoom};await frame(language,theme,mode,width,height,zoom);
    assert(await palette.evaluate(n=>{const r=n.getBoundingClientRect();return n.scrollWidth<=n.clientWidth+1&&r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1;}),JSON.stringify(context));
    assert(await input.evaluate(n=>n===document.activeElement));await contrast(palette,'[data-account-label],.command-group,.command-copy strong,.command-copy small,mark,.command-hints',context);checked++;
   }
   await p.keyboard.press('Escape');await palette.waitFor({state:'hidden'});
  }
  // A text search from the palette remains usable when the toolbar is compact.
  await p.evaluate(()=>mailaiProductivity.palette());await p.locator('#productivity-command-query').fill('合成检索测试');await p.locator('#productivity-command-query').press('Enter');
  await p.waitForFunction(()=>document.getElementById('global-search').value==='合成检索测试'&&mailSearchState.phase==='done');
  assert(await p.locator('#global-search').evaluate(n=>n===document.activeElement&&n.getClientRects().length>0),'Compact search must retain a visible editing field');
  // Check actual hit targets. scrollWidth alone missed the title/toolbar collision.
  await p.evaluate(()=>openAssistant());
  await p.locator('#assistant-overflow').click();await p.locator('#assistant-tasks').click();await p.locator('[data-task-reports]').click();
  for(const language of ['zh-CN','en'])for(const [width,height] of [[1440,960],[900,640],[390,800]]){
   await p.setViewportSize({width,height});
   await p.evaluate(language=>setI18nLanguage(language),language);
   for(const zoom of [.92,1,1.12,1.25]){
    await p.evaluate(z=>{
     const select=document.getElementById('font-size');
     select.value=String(z);select.onchange();updateAssistantPlacement();
    },zoom);
    await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r)))));
    await p.locator('#assistant-overflow').click();
    const issues=await p.evaluate(()=>{
     const root=document.documentElement,issues=[];
     const menu=document.getElementById('assistant-overflow-list');
     const bounds=menu.getBoundingClientRect();
     if(menu.hidden||bounds.left<0||bounds.top<0||bounds.right>innerWidth+1||bounds.bottom>innerHeight+1)issues.push(['menu bounds',bounds]);
     for(const mode of ['light','dark'])for(const theme of ['','theme_monochrome','theme_baowu']){
      root.dataset.theme=mode;
      if(theme)root.dataset.rewardTheme=theme;else delete root.dataset.rewardTheme;
      const head=document.querySelector('#assistant-panel .assistant-head');
      const actions=head.querySelector('.assistant-head-actions').getBoundingClientRect();
      const visible=[...head.querySelectorAll('.assistant-title h2,.assistant-space-entry')].filter(n=>n.offsetWidth);
      if(!visible.length||visible.some(n=>n.getBoundingClientRect().right>actions.left+1||n.scrollWidth>n.clientWidth+1))issues.push([theme,mode,'overlap']);
      for(const b of head.querySelectorAll('.assistant-head-actions button,.assistant-space-entry')){
       if(!b.offsetWidth)continue;
       const r=b.getBoundingClientRect();
       if(!b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)))issues.push([theme,mode,b.id]);
      }
      for(const tab of menu.querySelectorAll('button')){
       if(tab.scrollWidth>tab.clientWidth+2)issues.push([theme,mode,tab.textContent]);
      }
     }
     return issues;
    });
    await p.keyboard.press('Escape');
    assert.deepEqual(issues,[],JSON.stringify({language,width,zoom,issues}));
   }
  }
  await p.locator('#assistant-overflow').click();
  assert.equal(await p.locator('#assistant-overflow-list [data-command]').count(),4);
  assert.deepEqual(await p.locator('#assistant-overflow-list [data-secretary-view]').evaluateAll(rows=>rows.map(b=>b.dataset.secretaryView)),['chat','briefing','tasks','skills']);
  assert.deepEqual(await p.locator('#assistant-overflow-list [data-library-open]').evaluateAll(rows=>rows.map(b=>b.dataset.libraryOpen)),['favorite','library']);
  assert(await p.locator('#assistant-global-search').isVisible());
  assert(await p.locator('#assistant-recovery').isVisible());
  await p.keyboard.press('End');
  assert.equal(await p.evaluate(()=>document.activeElement.dataset.command),'assistant-float');
  await p.keyboard.press('Home');
  assert.equal(await p.evaluate(()=>document.activeElement.dataset.secretaryView),'chat');
  await p.keyboard.press('Escape');
  assert(await p.locator('#assistant-overflow-list').isHidden());
  assert(await p.locator('#assistant-overflow').evaluate(el=>el===document.activeElement));
  await p.evaluate(()=>{const f=document.getElementById('font-size');f.value='1';f.onchange();setI18nLanguage('zh-CN');applyTheme('light');delete document.documentElement.dataset.rewardTheme;});
  await p.setViewportSize({width:1440,height:900});
  const more=p.locator('#assistant-overflow'),menu=p.locator('#assistant-overflow-list');
  await more.click();
  assert(await more.evaluate(n=>n.offsetWidth>=32&&n.offsetHeight>=32&&n.querySelector('svg').getBoundingClientRect().width<=20));
  assert(await menu.evaluate(n=>n.offsetHeight<=340&&n.scrollHeight<=n.clientHeight+1&&!n.getAnimations().length),'Compact desktop menu with reduced motion');
  await p.keyboard.press('Escape');
  assert(await menu.evaluate(n=>n.hidden&&!n.inert));
  await p.mouse.move(1,1);
  await p.emulateMedia({reducedMotion:'no-preference'});
  await more.hover();
  assert(await more.evaluate(n=>{
   const dots=[...n.querySelectorAll('circle')].map(dot=>getComputedStyle(dot));
   return dots.length===3&&dots.every(dot=>dot.animationName!=='none')&&new Set(dots.map(dot=>dot.animationDelay)).size===3;
  }),'Each dot should move once in sequence');
  await more.click();
  await menu.evaluate(n=>Promise.allSettled(n.getAnimations().map(a=>a.finished)));
  assert(await more.evaluate(n=>{
   n.click();
   const box=document.getElementById(n.getAttribute('aria-controls'));
   const fading=box.inert&&box.getAnimations().some(a=>a.transitionProperty==='opacity');
   n.click();
   return fading&&!box.inert&&n.getAttribute('aria-expanded')==='true';
  }),'Reopening during a fade should cancel dismissal');
  await menu.evaluate(n=>Promise.allSettled(n.getAnimations().map(a=>a.finished)));
  assert(await menu.isVisible());
  await p.keyboard.press('Escape');await menu.waitFor({state:'hidden'});
  assert(await more.evaluate(n=>n===document.activeElement&&n.getAttribute('aria-expanded')==='false'));
  assert.deepEqual(errors,[]);console.log(`PASS ${engine.name()}: ${checked} candidate/command layouts, 6 palettes, 2 languages, compact/zoom, 4.5:1 text contrast, action reachability and compact search`);
 }finally{await browser.close();}
}
(async()=>{for(const engine of [chromium,webkit].filter(e=>!process.env.MAILAI_BROWSER||e.name()===process.env.MAILAI_BROWSER))await run(engine);})().catch(error=>{console.error(error);process.exitCode=1;});
