// Isolated workspace_preview.py only; model output is a locally controlled stream.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('playwright');
(async()=>{
 const browser=await(process.env.MAILAI_BROWSER==='webkit'?webkit:chromium).launch();
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'}),errors=[];
  await page.addInitScript(()=>localStorage.setItem('mailai.onboarding.v2',JSON.stringify({deferred:true,mailboxDone:true,aiDone:true})));
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(process.env.MAILAI_FIXTURE_URL||'http://127.0.0.1:18795');
  await page.locator('#app-preloader').waitFor({state:'hidden'});
  await page.locator('#email-list .email-item').first().waitFor();
  await page.evaluate(()=>setI18nLanguage(I18N_DEFAULT_LANG));
  assert((await page.evaluate(()=>api('/api/system/config'))).accounts.every(a=>a.user.endsWith('@example.test')));
  await page.locator('#email-list .email-item').first().click();
  await page.locator('#assistant-orb').click();
  await page.evaluate(()=>{
   resetAssistantConversation();_systemConfig.model={..._systemConfig.model,available:true,verified:true};
   const fetchOriginal=window.fetch;
   window.fetch=(url,options)=>{
    if(!String(url).endsWith('/api/assistant/ask-stream'))return fetchOriginal(url,options);
    return Promise.resolve(new Response(new ReadableStream({start(controller){
     const emit=event=>controller.enqueue(new TextEncoder().encode(JSON.stringify(event)+'\n'));
     window.fixtureAssistantStream={emit,finish(){emit({type:'done'});controller.close();}};
     options.signal.addEventListener('abort',()=>{try{controller.error(new DOMException('Stopped','AbortError'));}catch{}},{once:true});
     emit({type:'meta',conversation_id:90001});emit({type:'sources',sources:[]});
     emit({type:'status',state:'searching',message:'正在检索邮件…',message_en:'Searching mail…'});
    }}),{headers:{'Content-Type':'application/x-ndjson'}}));
   };
   // The workspace now follows the open mail. Exercise mailbox search explicitly.
   askAssistant('请汇总项目安排',null,[],[],false,{searchMode:true});
  });
  await page.locator('.assistant-progress-copy b').filter({hasText:'正在检索邮件'}).waitFor();
  const root=page.locator('#mail-assistant');
  const state=()=>root.getAttribute('data-work-state');
  const panel=page.locator('#assistant-panel');
  const photo=async name=>panel.screenshot({path:'build/lifecycle-'+name+'-'+(process.env.MAILAI_BROWSER||'chromium')+'.png',animations:'disabled'});
  const pushStatus=async n=>page.evaluate(n=>fixtureAssistantStream.emit({
    type:'status',state:'analyzing',message:'正在汇总邮件（'+n+'/36）',
    summary_progress:true,progress:{completed:n,total:36}
  }),n);
  await pushStatus(6);
  const meter=page.locator('progress.turn-meter[value="6"]');
  await meter.waitFor();
  assert(await meter.evaluate(n=>{
    const bar=n.getBoundingClientRect(), row=n.closest('summary'), label=row.querySelector('b').getBoundingClientRect();
    return bar.width>0 && bar.width<=120 && bar.left>=label.right-1 &&
      bar.top>=label.top && bar.bottom<=label.bottom && row.scrollWidth<=row.clientWidth+1;
  }),'Progress stays beside the expandable phase label');
  await page.locator('.turn-flow > summary').click();
  await pushStatus(12);
  await page.locator('progress.turn-meter[value="12"]').waitFor();
  assert.equal(await page.locator('.turn-stage[data-phase=analyzing]').count(),1);
  assert.equal(await state(),'analyzing');
  await page.evaluate(()=>{
   window.savedAlertState=assistantAlerts;
   assistantAlerts={new_risk_count:1,alert_level:'danger'};
   mailaiLifecycle.sync();
  });
  assert.equal(await root.getAttribute('data-mail-risk'),'danger');
  assert.equal(await state(),'analyzing');
  await page.evaluate(()=>{assistantAlerts=savedAlertState;mailaiLifecycle.sync();});
  assert.equal(await page.evaluate(()=>{
   const probe=document.createElement('li');probe.className='assistant-plan-item';probe.dataset.status='running';
   probe.innerHTML='<i class="assistant-plan-check"></i>';
   document.querySelector('#assistant-panel').append(probe);
   document.body.classList.add('companion-still');
   const animation=getComputedStyle(probe.firstChild).animationName;
   probe.remove();document.body.classList.remove('companion-still');return animation;
  }),'none');
  await page.evaluate(()=>{const now=Date.now;window.restoreClock=()=>{Date.now=now;};Date.now=()=>now()+20000;});
  await page.locator('.turn-wait').waitFor({timeout:3500});
  assert.equal(await page.locator('.assistant-head .assistant-mini').getAttribute('data-follow-mood'),'linking');
  await photo('progress');
  await page.evaluate(()=>restoreClock());
  await page.evaluate(()=>fixtureAssistantStream.emit({type:'delta',content:'正在核对。'}));
  await page.locator('.turn-flow[data-state=writing]').waitFor();
  await pushStatus(24);
  await page.locator('progress.turn-meter[value="24"]').waitFor();
  await page.locator('.turn-wait').waitFor({state:'detached'});
  await page.locator('.turn-flow > summary').click();
  await page.evaluate(()=>fixtureAssistantStream.emit({type:'delta',content:Array.from({length:45},(_,i)=>`第 ${i+1} 项：确认项目交付安排，并保留采购评审记录。`).join('\n\n')}));
  await page.waitForFunction(()=>{const h=document.getElementById('assistant-messages');return h.scrollHeight>h.clientHeight*2;});
  assert.equal(await state(),'writing');
  assert.equal(await page.locator('.turn-meter').count(),0);
  const distance=()=>page.locator('#assistant-messages').evaluate(h=>h.scrollHeight-h.clientHeight-h.scrollTop);
  await page.waitForFunction(()=>mailaiAssistantScroll.isFollowing());
  assert(await distance()<25,'Live output follows to the end');
  await page.locator('#assistant-messages').evaluate(h=>{h.scrollTop=h.scrollHeight*.25;});
  await page.waitForFunction(()=>!mailaiAssistantScroll.isFollowing());
  const held=await page.locator('#assistant-messages').evaluate(h=>h.scrollTop);
  await page.evaluate(()=>fixtureAssistantStream.emit({type:'delta',content:'\n\n后续内容。'.repeat(50)}));
  await page.waitForFunction(()=>document.querySelector('.assistant-answer').textContent.includes('后续内容'));
  assert(Math.abs(await page.locator('#assistant-messages').evaluate(h=>h.scrollTop)-held)<2,'Streaming preserves the reading position');
  await page.locator('#assistant-jump-latest').waitFor();
  await page.evaluate(()=>fixtureAssistantStream.finish());
  await page.waitForFunction(()=>!assistantController);
  assert(Math.abs(await page.locator('#assistant-messages').evaluate(h=>h.scrollTop)-held)<2,'Completion does not pull the reader away');
  await page.locator('#assistant-jump-latest').click();
  assert(await distance()<25);assert.equal(await page.locator('#assistant-jump-latest').isVisible(),false);
  assert.equal(await page.locator('#assistant-messages').evaluate(h=>h===document.activeElement),true);
  // Keyboard scrolling releases live following; the same control works at zoom.
  await page.locator('#assistant-messages').press('Home');
  await page.locator('#assistant-jump-latest').waitFor();
  await page.evaluate(()=>setI18nLanguage('en'));
  assert.match(await page.locator('#assistant-jump-latest').innerText(),/Jump to latest/);
  await page.evaluate(()=>setI18nLanguage(I18N_DEFAULT_LANG));
  for(const [width,theme,scale]of [[1440,'light',1],[390,'dark',1.2]]){
   await page.setViewportSize({width,height:1000});
   await page.evaluate(({theme,scale})=>{applyTheme(theme);document.body.style.zoom=scale;document.documentElement.style.setProperty('--fz',String(scale));},{theme,scale});
   assert(await page.locator('#assistant-jump-latest').evaluate(button=>{const b=button.getBoundingClientRect(),p=document.getElementById('assistant-panel').getBoundingClientRect();return b.left>=p.left&&b.right<=p.right&&b.bottom<=p.bottom;}));
   await page.screenshot({path:`build/assistant-feedback-${process.env.MAILAI_BROWSER||'chromium'}-${width}.png`});
  }
  await page.locator('#assistant-overflow').click();await page.locator('[data-secretary-view=briefing]').click();
  assert.equal(await page.locator('#assistant-jump-latest').isVisible(),false);
  await page.locator('#assistant-overflow').click();await page.locator('[data-secretary-view=chat]').click();
  await page.evaluate(()=>{resetAssistantConversation();askAssistant('继续核对');});
  await page.locator('#assistant-stop').waitFor();
  await page.evaluate(()=>fixtureAssistantStream.emit({type:'delta',content:'这部分已完成核对。'}));
  await page.locator('.assistant-answer').filter({hasText:'这部分已完成核对'}).waitFor();
  await page.locator('#assistant-stop').click();
  await page.waitForFunction(()=>!assistantController);
  assert.match(await page.locator('.assistant-bubble').last().innerText(),/这部分已完成核对[\s\S]*已停止/);
  assert.equal(await state(),'stopped');
  assert.equal(await root.getAttribute('data-work-count'),'0');
  await page.locator('.turn-retry').click();
  await page.waitForFunction(()=>!!assistantController);
  await page.evaluate(()=>{
    fixtureAssistantStream.emit({type:'delta',content:'重新核对完成。'});
    fixtureAssistantStream.finish();
  });
  await page.waitForFunction(()=>!assistantController);
  assert.equal(await page.locator('.assistant-message.user').count(),1);
  assert.match(await page.locator('.turn-previous').textContent(),/这部分已完成核对/);
  assert.equal(await page.locator('.assistant-bubble > .assistant-answer').innerText(),'重新核对完成。');
  await page.locator('#assistant-new').click();
  assert.equal(await page.locator('#assistant-jump-latest').isVisible(),false);
  await page.setViewportSize({width:1440,height:1000});
  await page.evaluate(()=>{document.body.style.zoom=1;document.documentElement.style.setProperty('--fz','1');applyTheme('light');});
  // Non-reduced-motion streaming must stay pinned without jump-button layout thrash or list replacement.
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(()=>{
   document.body.classList.remove('companion-still');
   delete document.documentElement.dataset.perfTier;
   document.documentElement.classList.remove('windows-performance');
   window.fixtureAssistantStream=null;
   askAssistant('流式稳定验证');
  });
  await page.waitForFunction(()=>Boolean(window.fixtureAssistantStream));
  await page.evaluate(()=>{
   const host=document.getElementById('assistant-messages');
   const jump=document.getElementById('assistant-jump-latest');
   window._streamProbe={
    heights:[host.clientHeight],
    jumpShown:false,
    scrollBottomShown:false,
    ulRef:null,
    ulReplaced:false,
    firstLiRef:null,
    firstLiReplaced:false,
    stop:false,
   };
   const tick=()=>{
    if(window._streamProbe.stop)return;
    if(window._streamProbe.heights.at(-1)!==host.clientHeight)window._streamProbe.heights.push(host.clientHeight);
    if(!jump.hidden)window._streamProbe.jumpShown=true;
    if(host.dataset.scrollBottom==='1')window._streamProbe.scrollBottomShown=true;
    const ul=host.querySelector('.assistant-answer ul');
    if(ul){
     if(!window._streamProbe.ulRef)window._streamProbe.ulRef=ul;
     else if(window._streamProbe.ulRef!==ul)window._streamProbe.ulReplaced=true;
     const li=ul.querySelector('li');
     if(li){
      if(!window._streamProbe.firstLiRef)window._streamProbe.firstLiRef=li;
      else if(window._streamProbe.firstLiRef!==li)window._streamProbe.firstLiReplaced=true;
     }
    }
    requestAnimationFrame(tick);
   };
   requestAnimationFrame(tick);
  });
  const streamChunks=[
   '### 一、表格与进度\n\n| 项目 | 进展 | 状态 |\n| --- | --- | --- |\n| 示例项目甲 | 调研阶段已结束，已发出方案与评审材料 | 进行中 |\n',
   '| 年度材料归档 | 年度材料年底截止，请确认是否已交 | 待确认 |\n| 常规办公流程 | 需提前一日提交申请 | 正常 |\n\n### 二、项目进展类\n\n',
   '- **自动化场景试运行**：文档审查、周报整理、辅助生成三项工具均已上架试运行',
   '；需要反复核对数据与验证逻辑。\n- **模板编制节奏**：11/30 发方案模板',
   ' -> 12/8 发评审演示模板 -> 12/23 正式版材料下发，流程已闭环。\n\n### 三、通知与订阅\n\n',
   ...Array.from({length:12},(_,i)=>`- **第 ${i+1} 条更新**：系统自动推送的日常简报与项目同步记录，请按需查阅。\n`),
   '\n### 四、一个待确认项\n\n发件跟进显示：你的回复当前状态为已取消，已等待 12 天，请确认是否继续。',
  ];
  for(const chunk of streamChunks){
   await page.evaluate(text=>fixtureAssistantStream.emit({type:'delta',content:text}),chunk);
   await page.waitForTimeout(75);
  }
  await page.waitForFunction(()=>document.querySelector('.assistant-answer')?.textContent.includes('已等待 12 天'));
  await page.waitForTimeout(120);
  const probe=await page.evaluate(()=>{
   window._streamProbe.stop=true;
   const host=document.getElementById('assistant-messages');
   return {
    heightCount:window._streamProbe.heights.length,
    heights:window._streamProbe.heights,
    jumpShown:window._streamProbe.jumpShown,
    scrollBottomShown:window._streamProbe.scrollBottomShown,
    ulReplaced:window._streamProbe.ulReplaced,
    firstLiReplaced:window._streamProbe.firstLiReplaced,
    following:mailaiAssistantScroll.isFollowing(),
    distance:host.scrollHeight-host.clientHeight-host.scrollTop,
   };
  });
  assert.equal(probe.jumpShown,false,'Jump button must not flash during live streaming follow');
  assert.equal(probe.heightCount,1,'Message viewport height must not oscillate during streaming: '+JSON.stringify(probe.heights));
  assert.equal(probe.scrollBottomShown,false,'Bottom scroll mask must not flicker while following live stream');
  assert.equal(probe.ulReplaced,false,'Streaming list container should patch incrementally without full replacement');
  assert.equal(probe.firstLiReplaced,false,'Finished list items should stay intact while later items stream');
  assert.equal(probe.following,true,'Live follow remains active throughout streaming');
  assert(probe.distance<=2,'Live follow stays pinned to the bottom: '+probe.distance);
  // Scrolling up during active non-reduced-motion streaming still pauses follow and reveals jump button.
  await page.locator('#assistant-messages').evaluate(h=>{h.scrollTop=Math.max(0,h.scrollTop-220);});
  await page.waitForFunction(()=>!mailaiAssistantScroll.isFollowing());
  await page.locator('#assistant-jump-latest').waitFor();
  await page.evaluate(()=>fixtureAssistantStream.finish());
  await page.waitForFunction(()=>!assistantController);
  // A retry has no new user bubble, but still starts a fresh live follow.
  const atLatest=()=>page.waitForFunction(()=>{
   const h=document.getElementById('assistant-messages');
   return mailaiAssistantScroll.isFollowing() && document.getElementById('assistant-jump-latest').hidden &&
    Math.abs(h.scrollHeight-h.clientHeight-h.scrollTop)<=2;
  },null,{timeout:4000});
  await page.evaluate(()=>{window.fixtureAssistantStream=null;document.getElementById('assistant-retry').click();});
  await page.waitForFunction(()=>Boolean(window.fixtureAssistantStream));
  await atLatest();
  await page.evaluate(()=>fixtureAssistantStream.emit({type:'delta',content:'重新生成后的内容。\n\n'.repeat(46)}));
  await page.waitForFunction(()=>document.querySelector('#assistant-messages .bot:last-child').textContent.includes('重新生成后的内容'));
  await atLatest();
  const chat=page.locator('#assistant-messages');
  await chat.hover();
  await page.mouse.wheel(0,-240);
  await page.waitForFunction(()=>!mailaiAssistantScroll.isFollowing());
  await page.locator('#assistant-jump-latest').waitFor();
  await page.evaluate(()=>fixtureAssistantStream.emit({type:'delta',content:'上翻后追加。\n\n'.repeat(18)}));
  await page.waitForFunction(()=>document.querySelector('#assistant-messages .bot:last-child').textContent.includes('上翻后追加'));
  assert((await distance())>200);
  await chat.evaluate(h=>{h.scrollTop=h.scrollHeight;});
  await atLatest();
  await page.evaluate(()=>fixtureAssistantStream.finish());
  await page.waitForFunction(()=>!assistantController);
  await atLatest();
  await chat.evaluate(h=>{h.scrollTop-=320;});
  await page.waitForFunction(()=>!mailaiAssistantScroll.isFollowing());
  await page.evaluate(()=>{window.fixtureAssistantStream=null;askAssistant('上翻后继续提问');});
  await page.waitForFunction(()=>Boolean(window.fixtureAssistantStream));
  await atLatest();
  await page.evaluate(()=>{fixtureAssistantStream.emit({type:'delta',content:'继续回答。'});fixtureAssistantStream.finish();});
  await page.waitForFunction(()=>!assistantController);
  await atLatest();
  // The visible regenerate action sends a new turn. Exercise its real click path
  // and the transition from a tall progress pane to the downloadable file.
  await page.evaluate(()=>{window.fixtureAssistantStream=null;});
  await chat.locator('[data-turn-retry]').last().click();
  await page.waitForFunction(()=>Boolean(window.fixtureAssistantStream));
  await atLatest();
  await page.evaluate(()=>{
   const flow=document.querySelector('#assistant-messages .bot:last-child .turn-flow');
   flow.open=true;
   for(let i=0;i<18;i++)fixtureAssistantStream.emit({type:'status',state:'analyzing',message:'正在排版第 '+i+' 页'});
  });
  await page.waitForFunction(()=>document.querySelector('#assistant-messages .bot:last-child .turn-flow').textContent.includes('17 页'));
  await atLatest();
  await page.evaluate(()=>{
   const {emit,finish}=fixtureAssistantStream;
   emit({type:'artifact',artifact:{kind:'skill_files',native_document:true,skill:'小邮文档',
    details:'第 2 页 <项目进展>\n已保留原件',files:[{id:'fixture-only',filename:'项目进度.pptx',size:8192}]}});
   emit({type:'delta',content:'已生成文件。'});finish();
  });
  await page.waitForFunction(()=>!assistantController);
  await chat.locator('.xy-file-entry').last().waitFor({timeout:4000});
  await atLatest();
  const changeDetails=chat.locator('.xy-file-details').last();
  assert.equal(await changeDetails.locator('div').isVisible(),false);
  await changeDetails.locator('summary').press('Enter');
  assert(await changeDetails.locator('div').isVisible());
  assert((await changeDetails.innerText()).includes('<项目进展>'));
  await changeDetails.locator('summary').press('Enter');
  await chat.evaluate(h=>{h.querySelector('.xy-file-entry').style.minHeight='330px';});
  await atLatest();
  assert(await chat.evaluate(h=>h.querySelector('.xy-file-entry').getBoundingClientRect().bottom<=h.getBoundingClientRect().bottom+1));
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.locator('#assistant-new').click();
  // Action notices keep their controls available while focused or hovered.
  const turns=page.locator('#assistant-messages .turn-flow');
  await page.evaluate(()=>{resetAssistantConversation();askAssistant('核对附件内容');});
  await page.waitForFunction(()=>document.querySelector('.turn-flow[data-state=searching]'));
  await page.evaluate(()=>{
   const {emit}=fixtureAssistantStream;
   for (const id of ['first','second']) {
    const step={id,tool:'read_attachment',title:'读取附件内容',email_id:1};
    emit({type:'tool_step',step:{...step,status:'running'}});
    emit({type:'tool_step',step:{...step,status:'error',filename:'纪要<测试>.doc',detail:'不支持旧版格式。请另存为 DOCX 后上传。'}});
   }
   emit({type:'tool_step',step:{id:'third',tool:'read_local',title:'核对发件',status:'error',detail:'Unavailable'}});
   emit({type:'delta',content:'仅依据正文。'});
   fixtureAssistantStream.finish();
  });
  await page.waitForFunction(()=>!assistantController);
  assert.match(await turns.locator('.assistant-harness-summary').innerText(),/查看处理过程 · 3 次未完成/);
  await turns.locator('summary').first().click();
  const group=turns.locator('.turn-tool-group');
  assert.equal(await group.count(),1);
  assert.match(await group.locator('summary').innerText(),/2 次未完成/);
  assert(!/Unavailable/.test(await turns.innerText()));
  await group.locator('summary').press('Enter');
  assert.equal(await group.locator('.turn-filename:visible').count(),2);
  assert.equal(await group.locator('.turn-filename').first().textContent(),'纪要<测试>.doc');
  assert.match(await group.innerText(),/DOCX/);
  assert.equal(await group.locator('[data-email-id="1"]').count(),2);
  await photo('grouped');
  await page.locator('#assistant-new').click();
  let writes=0;
  await page.route('**/api/assistant/actions/execute', async route=>{
   writes++;
   assert.equal(route.request().postDataJSON().params.trust_sender,false);
   await route.fulfill(writes===1?{status:409,json:{detail:'未执行'}}:{json:{ok:true}});
  });
  for(const outcome of ['cancelled','failed','applied']){
   const before=writes,confirm=outcome!=='cancelled';
   await page.evaluate(()=>{resetAssistantConversation();askAssistant('这是正常订阅，请帮我核对。');});
   await turns.locator('summary').first().click();
   await page.evaluate(()=>{
    const {emit}=fixtureAssistantStream;
    const plan=[{title:'核对邮件来源',status:'running'},{title:'检查链接',status:'pending'}];
    emit({type:'plan',plan});
    emit({type:'tool_step',step:{id:'a',title:plan[0].title,status:'running'}});
    emit({type:'status',state:'checking',message:'正在核对订阅信息…'});
    emit({type:'tool_step',step:{id:'a',title:plan[0].title,status:'done',detail:'发件地址与订阅记录一致'}});
    emit({type:'tool_step',step:{id:'b',title:plan[1].title,status:'done',detail:'链接包含 @，建议通过官网查询'}});
    emit({type:'plan',plan:plan.map(item=>({...item,status:'done'}))});
    emit({type:'delta',content:'你确认了订阅来源。可以将本封邮件标记为正常，仍建议从官网查看报价。'});
    emit({type:'action',action:{type:'mail_feedback',summary:'仅将这封邮件标记为正常',params:{email_id:1,feedback:'fp',sender:'news@example.test'}}});
    fixtureAssistantStream.finish();
   });
   await page.waitForFunction(()=>!assistantController);
   assert.equal(await turns.count(),1);
   assert.equal(await turns.evaluate(el=>el.open),true);
   assert.equal(await turns.getAttribute('data-state'),'review');
   assert.notEqual(await page.locator('#mail-assistant').getAttribute('data-work-state'),'review');
   assert.equal(await page.locator('.assistant-mini .run-badge:visible,.run-strip:visible').count(),0);
   assert.equal(await page.locator('#assistant-input').evaluate(n=>n.placeholder===n.dataset.originalHint),true);
   assert.equal(await turns.locator('[data-step-id]').count(),2);
   assert.equal(await page.locator('[data-trust-sender]').isChecked(),false);
   const shot=async name=>page.locator('#assistant-panel').screenshot({path:'build/turn-'+name+'-'+(process.env.MAILAI_BROWSER||'chromium')+'.png',animations:'disabled'});
   if(confirm)await shot('expanded');
   await turns.locator('summary').first().click();
   assert.equal(writes,before);
   await page.locator(confirm?'[data-action-confirm]':'[data-action-dismiss]').click();
   await page.locator('.assistant-action-result').waitFor();
   assert.equal(await turns.getAttribute('data-state'),outcome);
   assert.equal(await root.getAttribute('data-work-count'),'0');
   assert.equal(writes,before+Number(confirm));
   if(confirm)await shot('receipt');
  }
  await page.unroute('**/api/assistant/actions/execute');
  await page.evaluate(()=>{resetAssistantConversation();localStorage.setItem('mailai-theme','light');askAssistant('切换成深色模式');});
  await turns.waitFor();
  await page.evaluate(()=>{
    fixtureAssistantStream.emit({type:'artifact',artifact:{kind:'ui_preference',setting:'theme_mode',value:'dark',label:'深色模式',auto_apply:true}});
    fixtureAssistantStream.emit({type:'delta',content:'确认后生效。'});
    fixtureAssistantStream.finish();
  });
  await page.waitForFunction(()=>!assistantController);
  const theme=()=>page.evaluate(()=>localStorage.getItem('mailai-theme'));
  assert.equal(await theme(),'light');
  await page.locator('[data-action-confirm]').click();
  assert.equal(await theme(),'dark');
  await page.locator('[data-harness-undo-pref]').click();
  assert.equal(await theme(),'light');
  await page.evaluate(()=>{
    resetAssistantConversation();
    askAssistant('请标记为正常并移至资料。');
  });
  await turns.waitFor();
  const proposal=await page.evaluate(()=>{
    const plan={state:'pending',token:'fixture-status',subject:'合同报价',created:Date.now()/1000,
      email_id:1,snapshot:{folder:'INBOX'},steps:[{op:'fp',label:'标记为正常',state:'pending',checked:true},{op:'move',label:'移至资料',state:'pending',checked:true}]};
    fixtureAssistantStream.emit({type:'delta',content:'请核对本次操作。'});
    fixtureAssistantStream.emit({type:'action',action:{type:'mail_feedback',plan}});
    fixtureAssistantStream.finish();
    return plan;
  });
  let sent=0,checks=0;
  const path='**/api/assistant/mail-plans/fixture-status';
  const result={...proposal,state:'failed',steps:proposal.steps.map((s,i)=>({...s,state:i?'failed':'done'}))};
  await page.route(path+'/check',route=>route.fulfill({json:{stale:false,changed:[]}}));
  await page.route(path,async route=>{
    sent++;
    if(sent===1)return route.fulfill({status:503,json:{detail:'offline'}});
    await route.fulfill({json:{...result,state:'done',steps:result.steps.map(s=>({...s,state:'done'}))}});
  });
  await page.route(path+'/status',async route=>{
    assert.equal(route.request().method(),'GET');
    checks++;
    await route.fulfill({json:{state:'failed',completed:1,total:2,failed:1,plan:result}});
  });
  await page.locator('.tool-launch').click();
  await page.locator('[data-plan=confirm]').click();
  await page.locator('[data-plan=retry]').waitFor();
  assert.equal(await turns.getAttribute('data-state'),'partial');
  assert.equal(await state(),'partial');
  assert.equal(await page.locator('.tool-launch').textContent(),'查看未完成项');
  await page.locator('dialog.tool-sheet[open]').screenshot({path:'build/lifecycle-recovered-'+(process.env.MAILAI_BROWSER||'chromium')+'.png',animations:'disabled'});
  assert.equal(sent,1);
  assert.equal(checks,1);
  await page.evaluate(()=>{
    const original=loadMailboxFolders;
    window.failedRefreshCount=0;
    loadMailboxFolders=async options=>{
      if(options?.force){failedRefreshCount++;loadMailboxFolders=original;throw Error('fixture refresh failed');}
      return original(options);
    };
  });
  await page.locator('[data-plan=retry]').click();
  await page.locator('.mail-plan[data-state=done]').waitFor();
  await page.waitForFunction(()=>failedRefreshCount===1);
  assert.equal(sent,2);
  await page.keyboard.press('Escape');
  await page.locator('.tool-sheet').waitFor({state:'hidden'});
  assert.equal(await turns.getAttribute('data-state'),'applied');
  assert.equal(await page.locator('.tool-launch').textContent(),'查看操作记录');
  await photo('completed');
  await page.unroute(path);await page.unroute(path+'/status');
  await page.evaluate(()=>resetAssistantConversation());
  await page.evaluate(()=>{document.body.style.zoom=1;document.documentElement.style.setProperty('--fz','1');closeAssistant();
   window.fixtureActionCalls=0;
   taskNotice('Fixture action','Run',()=>{fixtureActionCalls++;return new Promise(resolve=>{window.fixtureActionFinish=()=>{taskNotice('Fixture completed','',null,1500);resolve();};});},250);
   // Establish focus before the deliberately short lifetime can elapse between
   // browser RPCs on a busy runner. The following wait still exceeds that lifetime.
   document.querySelector('#workspace-notice button').focus();
  });
  const notice=page.locator('#workspace-notice');
  assert(await notice.locator('button').first().evaluate(button=>button===document.activeElement));
  await page.waitForTimeout(450);
  assert(await notice.isVisible(),'A focused action must not time out');
  await notice.locator('button').first().press('Enter');
  assert.equal(await notice.locator('[aria-busy=true]').count(),1);
  assert(await notice.locator('[aria-busy=true]').evaluate(button=>button===document.activeElement),'The pending action retains keyboard focus');
  assert.match(await notice.innerText(),/正在处理/);
  await page.evaluate(()=>document.querySelector('#workspace-notice button').click());
  assert.equal(await page.evaluate(()=>fixtureActionCalls),1,'Pending actions cannot be submitted twice');
  await page.evaluate(()=>fixtureActionFinish());
  assert.match(await notice.innerText(),/Fixture completed/);
  assert.equal(await notice.locator('[aria-busy=true]').count(),0);
  await page.evaluate(()=>{fixtureActionCalls=0;taskNotice('Fixture failure','Retry',async()=>{if(++fixtureActionCalls===1)throw new Error('fixture unavailable');taskNotice('Fixture recovered');});});
  await notice.locator('button').first().focus();await notice.locator('button').first().press('Enter');
  await page.waitForFunction(()=>document.getElementById('workspace-notice').dataset.state==='error');
  assert.match(await notice.innerText(),/fixture unavailable/);
  assert.equal(await notice.locator('button').first().isEnabled(),true);
  assert(await notice.locator('button').first().evaluate(button=>button===document.activeElement),'Failed actions keep focus for retry');
  await notice.locator('button').first().click();
  assert.match(await notice.innerText(),/Fixture recovered/);
  // A late action result cannot overwrite a newer notification.
  await page.evaluate(()=>taskNotice('Old action','Run',()=>new Promise((_,reject)=>window.fixtureRejectOld=reject)));
  await notice.locator('button').first().click();
  await page.evaluate(()=>{taskNotice('New operation');fixtureRejectOld(new Error('old failure'));});
  assert.match(await notice.innerText(),/New operation/);
  await page.locator('#global-search').focus();
  await page.evaluate(()=>taskNotice('Hover keeps this visible','',null,0));
  await notice.hover();await page.waitForTimeout(450);
  await page.evaluate(()=>{const host=document.getElementById('workspace-notice');host._remaining=250;scheduleTaskNotice(host);});
  await page.waitForTimeout(450);
  assert(await notice.isVisible(),'Hover pauses the dismissal timer');
  await page.mouse.move(5,5);await notice.waitFor({state:'hidden'});
  // Save a real synthetic task: pending/failure preserve the form; success
  // offers a direct route to the saved task without a second create request.
  await page.evaluate(async()=>{
   const tasks=await api('/api/todos?include_done=true');
   const rows=await api('/api/emails?limit=20');
   const email=rows.find(row=>!tasks.some(task=>task.email_id===row.id));
   await openTaskPlanner({emailId:email.id,title:'交互验证任务'});
  });
  await page.locator('#task-planner').waitFor();
  await page.locator('#plan-title').fill('交互验证任务');
  let releaseSave,signalSave;
  const saving=new Promise(resolve=>signalSave=resolve);
  await page.route('**/api/emails/*/todo',async route=>{
   const pending=new Promise(resolve=>releaseSave=resolve);signalSave();await pending;
   await route.fulfill({status:503,json:{detail:'fixture task unavailable'}});
  });
  await page.locator('#plan-save').click();await saving;
  assert.equal(await page.locator('#plan-save').getAttribute('aria-busy'),'true');
  assert.equal(await page.locator('#plan-save').isDisabled(),true);
  releaseSave();await page.locator('#plan-error').filter({hasText:'fixture task unavailable'}).waitFor();
  assert.equal(await page.locator('#plan-title').inputValue(),'交互验证任务');
  await page.unroute('**/api/emails/*/todo');
  await page.locator('#plan-save').click();await page.locator('#task-planner').waitFor({state:'hidden'});
  assert.match(await notice.innerText(),/任务已保存/);
  await notice.getByRole('button',{name:'查看待办',exact:true}).click();
  await page.locator('#todo-center').waitFor();
  await page.waitForFunction(()=>[...document.querySelectorAll('#todo-list .todo-title-input')].some(input=>input.value==='交互验证任务'));
  assert.deepEqual(errors,[]);
  console.log('PASS live follow, reader pause, keyboard/jump, stop/reset, narrow/zoom, localized controls, action feedback/retry and stale completion isolation');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
