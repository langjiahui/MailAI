// MAILAI_SEARCH_FIXTURE=1 tests/workspace_preview.py: real routes, synthetic model/mail.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('playwright');
(async()=>{
 const browser=await(process.env.MAILAI_BROWSER==='webkit'?webkit:chromium).launch();
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'}),errors=[],requests=[];
  await page.addInitScript(()=>localStorage.setItem('mailai.onboarding.v2',JSON.stringify({deferred:true,mailboxDone:true,aiDone:true})));
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.url().endsWith('/api/assistant/ask-stream'))requests.push(r.postDataJSON());});
  await page.goto(process.env.MAILAI_FIXTURE_URL || 'http://127.0.0.1:18795');await page.locator('#app-preloader').waitFor({state:'hidden'});
  await page.locator('#email-list .email-item').first().waitFor();
  await page.evaluate(()=>setI18nLanguage(I18N_DEFAULT_LANG));
  const account=await page.evaluate(()=>_systemConfig.accounts[0].id);
  await page.evaluate(id=>openAccountMailbox(id,'inbox'),account);
  await page.evaluate(()=>{_systemConfig.model={..._systemConfig.model,available:true,verified:true};});
  const input=page.locator('#global-search');
  await input.fill('闭环合同');await page.waitForFunction(()=>mailSearchState.phase==='done');
  assert(await page.locator('#search-ai-assist').isVisible(),'AI discovery also works when literal results are not useful');
  await input.fill('找检索同事最近一周的闭环合同');await page.waitForFunction(()=>mailSearchState.phase==='done');
  assert.equal(requests.length,0);assert(await page.locator('.search-empty-ai>b').isVisible());
  await page.screenshot({path:`build/search-loop-entry-${process.env.MAILAI_BROWSER||'chromium'}.png`});
  await page.setViewportSize({width:390,height:1000});
  assert(await page.locator('.search-empty-ai').evaluate(n=>n.scrollWidth<=n.clientWidth+1));
  await page.screenshot({path:`build/search-loop-entry-${process.env.MAILAI_BROWSER||'chromium'}-390.png`});
  await page.setViewportSize({width:1440,height:1000});
  // The background workflow can finish between pressing and releasing the button.
  await page.locator('[data-search-recover=assistant]').evaluate(button=>
    button.addEventListener('pointerdown',()=>applyFilters({silent:true}),{once:true}));
  await page.locator('[data-search-recover=assistant]').click();
  const last=()=>page.locator('.assistant-search-result').last();
  async function ready(){await page.waitForFunction(()=>!assistantController&&document.getElementById('mail-assistant').dataset.answerComplete==='true'&&!document.querySelector('.assistant-search-result.is-delivering'));}
  await ready();
  assert.equal(await last().locator('[data-search-loop-source]').count(),20);
  await page.waitForFunction(()=>mailSearchState.phase==='done'&&searchResults?.length===20);
  assert.deepEqual(await page.locator('#email-list .email-item').evaluateAll(rows=>rows.map(row=>Number(row.dataset.id)).sort((a,b)=>a-b)),
    await last().locator('[data-search-source-details]').evaluateAll(rows=>rows.map(row=>Number(row.dataset.searchSourceDetails)).sort((a,b)=>a-b)));
  const delivery=page.locator('.assistant-filter-delivery');
  assert.equal(await delivery.count(),0,'Reduced motion skips the flight');
  await page.locator('#assistant-restore-mail-list').click();
  await page.waitForFunction(()=>mailSearchState.phase==='done');
  const previousQuery=await input.inputValue(), previousRevision=await page.evaluate(()=>searchRevision);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await last().locator('[data-search-list]').click();
  const portrait=page.locator('#assistant-panel .assistant-mini');
  await portrait.locator('.companion-arm-left .companion-post-letter').waitFor({state:'attached'});
  assert(await portrait.locator('.companion-arm-left').evaluate(wing=>wing.getAnimations().length>0),'The wing reaches for the letter');
  assert(await last().locator('header').isVisible(),'The result is readable before Xiaoyou moves');
  assert.equal(await delivery.count(),0,'The envelope waits for the portrait gesture');
  assert.equal(await input.inputValue(),previousQuery);
  await delivery.locator('.delivery-envelope').waitFor({state:'attached'});
  assert.equal(await portrait.locator('.companion-post-letter').count(),0,'The wing releases its copy');
  assert.equal(await delivery.locator('.delivery-envelope.from-wing svg').count(),1,'The same artwork flies from the wing');
  assert.equal(await delivery.evaluate(node=>getComputedStyle(node).pointerEvents),'none');
  assert.equal(await input.inputValue(),previousQuery,'Mailbox filters change only after landing');
  assert.equal(await page.evaluate(()=>searchRevision),previousRevision);
  assert(await last().locator('header').isVisible(),'The result remains visible in flight');
  assert(await last().evaluate(card=>{
    const sender=card.querySelector('[data-search-edit=set_sender]');
    const status=card.querySelector('.assistant-delivery-status[role=status]');
    if(!sender||!status)return false;
    const top=sender.getBoundingClientRect().top;
    status.style.display='none';
    const delta=sender.getBoundingClientRect().top-top;
    status.style.removeProperty('display');
    return Math.abs(delta)<1;
  }),'Completing delivery must not move the sender editor under the pointer');
  await page.waitForFunction(()=>document.querySelector('#email-list').getAnimations().some(a=>a.id==='assistant-list-leave'));
  assert.equal(await input.inputValue(),previousQuery,'Old rows fade before the query changes');
  await page.waitForFunction(()=>document.querySelector('#email-list').getAnimations().some(a=>a.id==='assistant-list-arrive'));
  assert.equal(await page.locator('#email-list .email-item').count(),20,'The incoming layer contains the matched rows');
  await delivery.waitFor({state:'detached'});
  await ready();
  assert(await page.evaluate(rev=>searchRevision>rev,previousRevision));
  assert(await page.locator('.assistant-filter-feedback').isVisible(),'The filter receipt remains after landing');
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.locator('#assistant-restore-mail-list').click();
  assert.equal(await page.locator('.assistant-filter-feedback').count(),0);
  await page.waitForFunction(()=>mailSearchState.phase==='done');
  assert.equal(await input.inputValue(),'找检索同事最近一周的闭环合同');
  assert.equal(await last().locator('[data-search-source-details]:visible').count(),3);
  await last().locator('[data-search-loop-more]').click();assert.equal(await last().locator('[data-search-source-details]:visible').count(),20);
  await last().locator('[data-search-loop-more]').click();assert.equal(await last().locator('[data-search-source-details]:visible').count(),3);
  async function action(name){await last().locator(`[data-search-loop-action=${name}]`).click();await ready();}
  await action('exclude_results');assert.equal(await last().locator('[data-search-loop-source]').count(),5);
  assert.match(await last().locator('.assistant-search-skipped').innerText(),/20/);
  assert.equal(requests.at(-1).search_action,'exclude_results');assert(requests.at(-1).search_run_id);
  await action('relax_dates');assert.equal(await last().locator('[data-search-loop-source]').count(),20);
  assert.equal(await last().locator('[data-search-loop-action=relax_dates]').count(),0,'No date action after removing dates');
  await action('undo');assert.equal(await last().locator('[data-search-loop-source]').count(),5);
  assert(await last().locator('[data-search-loop-action=relax_dates]').isVisible());
  await last().locator('[data-search-loop-clue]').click();
  await last().locator('.assistant-search-clue select').selectOption('set_keywords');
  await last().locator('.assistant-search-clue input').fill('完全不存在的词xyz');
  await last().locator('.assistant-search-clue [type=submit]').click();await ready();
  assert.equal(await last().locator('[data-search-loop-source]').count(),0);
  await action('undo');assert.equal(await last().locator('[data-search-loop-source]').count(),5);
  // Failure keeps the exact refinement and offers an adjacent retry.
  await page.route('**/api/assistant/ask-stream',route=>route.fulfill({status:503,json:{detail:'fixture temporary failure'}}));
  await last().locator('[data-search-loop-action=relax_dates]').click();
  await page.locator('[data-search-loop-retry]').waitFor();
  const failedRequest=requests.at(-1);await page.unroute('**/api/assistant/ask-stream');
  await page.locator('[data-search-loop-retry]').click();await ready();
  assert.equal(requests.at(-1).search_run_id,failedRequest.search_run_id);
  assert.equal(requests.at(-1).search_action,'relax_dates');
  const run=await last().evaluate(n=>n.closest('[data-search-run-id]').dataset.searchRunId);
  const sourceId=Number(await last().locator('[data-search-loop-source]').first().getAttribute('data-search-loop-source'));
  let releaseOpen,signalOpen;
  const openStarted=new Promise(resolve=>signalOpen=resolve);
  await page.route('**/api/emails/'+sourceId,async route=>{
   const pending=new Promise(resolve=>releaseOpen=resolve);signalOpen();await pending;
   await route.fulfill({status:503,json:{detail:'fixture detail unavailable'}});
  });
  await last().locator('[data-search-source-details]').first().click();
  await last().locator('[data-search-loop-source]').first().click();
  await openStarted;
  assert.equal(await last().locator('[data-search-loop-source]').first().getAttribute('aria-busy'),'true');
  assert.equal(await last().locator('[data-search-loop-source]:enabled').count(),0,'Opening a source prevents repeated requests');
  releaseOpen();
  await page.locator('.assistant-search-open-error').waitFor();
  await page.waitForFunction(()=>!document.querySelector('.assistant-search-open-mail[aria-busy=true]'));
  assert.equal(await last().locator('[data-search-loop-source]').first().isEnabled(),true,'Failed source opening remains retryable');
  assert.equal(await last().locator('[data-search-loop-source]').count(),20,'A failed source load preserves candidates');
  await page.unroute('**/api/emails/'+sourceId);
  // Returning from a deep, expanded candidate preserves the exact card,
  // keyboard focus, expanded state and transcript position.
  await last().locator('[data-search-loop-more]').click();
  const reviewed=last().locator('[data-search-loop-source]').nth(11);
  const reviewedId=await reviewed.getAttribute('data-search-loop-source');
  assert.match(await reviewed.getAttribute('title'),/搜索闭环合同/,'Full subject is available when truncated');
  await last().locator('[data-search-source-details]').nth(11).click();
  await reviewed.scrollIntoViewIfNeeded();await reviewed.focus();
  const position=await page.locator('#assistant-messages').evaluate(host=>host.scrollTop);
  await reviewed.click();
  await page.locator('.assistant-search-return').waitFor();
  await page.locator('[data-search-return]').click();await last().waitFor();
  await page.waitForFunction(id=>document.activeElement?.dataset.searchSourceDetails===id,reviewedId);
  assert.equal(await last().evaluate(n=>n.closest('[data-search-run-id]').dataset.searchRunId),run);
  assert.equal(await last().locator('[data-search-source-details]:visible').count(),20);
  assert.equal(await last().locator('[data-search-loop-more]').getAttribute('aria-expanded'),'true');
  assert.equal(await reviewed.getAttribute('aria-current'),'true');
  assert(Math.abs(await page.locator('#assistant-messages').evaluate(host=>host.scrollTop)-position)<2,'Return to the original scroll position');
  await page.locator('#assistant-close').click();await page.locator('#assistant-panel').waitFor({state:'hidden'});
  await page.locator('[data-search-found]').click();await page.locator('.assistant-search-result.is-found').waitFor();
  assert.equal(await page.locator('.assistant-search-return').count(),0);
  const conv=await page.evaluate(()=>assistantConversationId);
  await page.evaluate(id=>loadAssistantConversation(id),conv);
  assert(await last().evaluate(n=>n.classList.contains('is-found')),'Completion survives reopening history');
  await last().locator('[data-search-loop-action=resume]').click();
  await page.waitForFunction(()=>document.querySelector('.assistant-search-result:not(.is-found) [data-search-loop-action=exclude_results]')&&!document.querySelector('.assistant-search-result.is-found'));
  assert.equal(await last().locator('[data-search-loop-source]').count(),20);
  await page.evaluate(()=>setI18nLanguage('en'));
  assert.match(await last().locator('[data-search-loop-action=exclude_results]').innerText(),/Skip these/);
  await page.evaluate(()=>setI18nLanguage(I18N_DEFAULT_LANG));
  assert.match(await last().locator('[data-search-loop-action=exclude_results]').innerText(),/排除这批/);
  // Real search markup with long subjects/addresses/match reasons must shrink inside the
  // conversation, not just keep the outer result section at the right width.
  await page.evaluate(()=>{
   const cards=[...document.querySelectorAll('.assistant-search-result')];
   const activeCard=cards.at(-1);
   const firstRow=activeCard?.querySelector('.assistant-search-candidate');
   if(firstRow){
    const btn=firstRow.querySelector('.assistant-search-source>span:nth-child(2)');
    if(btn && !btn.querySelector('.assistant-search-match-tag')){
     btn.insertAdjacentHTML('beforeend','<em class="assistant-search-match-tag">命中附件 · 设备采购与维保补充报价单_2026_终稿_v3.pdf</em>');
    }
    const detail=firstRow.querySelector('.assistant-search-detail');
    if(detail && !detail.querySelector('.assistant-search-match-reason')){
     detail.insertAdjacentHTML('afterbegin','<p class="assistant-search-match-reason"><span>命中附件 · 设备采购与维保补充报价单_2026_终稿_v3.pdf</span></p>');
    }
   }
   document.querySelectorAll('.assistant-search-source').forEach(row=>{
    row.querySelector('b').textContent='回复: Re: 关于员工出差机票预订及报销流程规范与补充说明'.repeat(4);
    row.querySelector('small').textContent='long-sender-address-without-spaces'.repeat(6)+'@example.test · 2026-10-17';
   });
  });
  for(const [width,theme,scale]of [[1440,'light',1],[1024,'dark',1.2],[760,'light',1],[390,'dark',1.2]]){
   await page.setViewportSize({width,height:1000});await page.evaluate(({theme,scale})=>{applyTheme(theme);document.body.style.zoom=scale;document.documentElement.style.setProperty('--fz',String(scale));},{theme,scale});
   await page.evaluate(()=>window.mailaiAssistantSearch.focusLatest());
   const overflow=await page.locator('#assistant-messages').evaluate(host=>{
    const selectors=['#assistant-messages','.assistant-message','.assistant-bubble','.assistant-search-result','.assistant-search-source-list','.assistant-search-source'];
    return selectors.flatMap(selector=>[...(selector==='#assistant-messages'?[host]:host.querySelectorAll(selector))]
     .filter(node=>node.getClientRects().length&&node.scrollWidth>node.clientWidth+1)
     .map(node=>({selector,width:node.clientWidth,content:node.scrollWidth})));
   });
   assert.deepEqual(overflow,[],'Search cards and every conversation container must fit without horizontal scrolling');
   assert(await last().locator('.assistant-search-source:visible').evaluateAll(rows=>rows.every(row=>{
    const bounds=row.getBoundingClientRect(),list=row.parentElement.getBoundingClientRect();
    const arrow=row.lastElementChild.getBoundingClientRect();
    return bounds.left>=list.left-1&&bounds.right<=list.right+1&&arrow.right<=bounds.right+1;
   })),'Cards and open arrows stay inside the source list');
   await page.screenshot({path:`build/search-loop-results-${process.env.MAILAI_BROWSER||'chromium'}-${width}.png`});
  }
  assert(requests.every(r=>r.search_mode&&r.email_ids===null),'Refinements never pin the empty list or trigger mail actions');
  await page.setViewportSize({width:1440,height:1000});
  await page.evaluate(()=>{document.body.style.zoom='1';document.documentElement.style.setProperty('--fz','1');resetAssistantConversation();});
  await page.locator('#assistant-input').fill('帮我查找下检索同事发的所有邮件');
  await page.locator('#assistant-send').click();
  await ready();
  await last().getByText('共 40 封匹配邮件').waitFor();
  await page.waitForFunction(()=>mailSearchState.phase==='done'&&searchResults?.length===40);
  assert.match(await page.locator('#filter-chips [data-remove-search-token=sender]').innerText(),/检索同事/);
  assert.equal(await page.locator('#email-list .email-item').count(),40);
  assert.match(await last().locator('[data-search-edit="set_sender"]').innerText(), /发件人: 检索同事/);
  assert.equal(await last().locator('[data-search-source-details]:visible').count(),3);
  assert.equal(await last().locator('[data-search-loop-action="exclude_results"]').count(),0);
  assert.equal(await last().locator('[data-search-loop-more]').innerText(),'展开已加载的 17 封');
  assert.equal(await last().locator('..').locator('.assistant-answer').count(),0,'The result card displays the count once');
  const conversation=await page.evaluate(()=>assistantConversationId);
  await page.locator('#email-list .email-item').first().click();
  await page.waitForFunction(()=>document.body.classList.contains('assistant-docked') && selectedEmailDetail);
  assert(await page.locator('#mailbox-rail').isVisible() && await page.locator('.list-pane').isVisible());
  await page.setViewportSize({width:1024,height:1000});
  await page.waitForFunction(()=>document.body.classList.contains('assistant-split') && selectedEmailDetail);
  await page.locator('#reading-back').click();
  await page.setViewportSize({width:1440,height:1000});
  await page.locator('#email-list .email-item').first().waitFor({state:'visible'});
  assert(await page.locator('#assistant-panel').isVisible());
  assert.equal(await page.evaluate(()=>assistantConversationId),conversation);
  assert.equal(await page.evaluate(()=>mailSearchState.matchCount),40);
  const pageRequest=page.waitForResponse(response=>response.url().includes('/results?cursor_date='));
  await last().getByRole('button',{name:'加载更多匹配邮件'}).click();
  assert((await pageRequest).ok());
  await page.waitForFunction(()=>document.querySelectorAll('.assistant-search-result [data-search-source-details]:not([hidden])').length===40);
  const ids=await last().locator('[data-search-source-details]').evaluateAll(rows=>rows.map(node=>node.dataset.searchSourceDetails));
  assert.equal(new Set(ids).size,40);
  assert.equal(await last().locator('[data-search-next-page]').count(),0);
  await last().locator('[data-search-source-details]').last().click();
  await last().locator('[data-search-loop-source]').last().click();
  // Type in the same turn as returning, before the two-frame scroll restoration.
  await page.locator('[data-search-return]').evaluate(button=>button.addEventListener('click',()=>{
    const input=document.getElementById('assistant-input');
    input.value='只看有附件的呢？';
    input.dispatchEvent(new Event('input',{bubbles:true}));
  },{once:true}));
  await page.locator('[data-search-return]').click();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(()=>document.activeElement.id),'assistant-input','Returning must not steal focus from a new question');
  assert.equal(await last().locator('[data-search-source-details]:visible').count(),40);
  async function askInPanel(question){
    await page.locator('#assistant-input').fill(question);
    const response=page.waitForResponse(r=>r.url().endsWith('/api/assistant/ask-stream'));
    await page.locator('#assistant-send').click();
    assert((await response).ok());await ready();
  }
  await askInPanel('只看有附件的呢？');
  await last().getByText('共 0 封匹配邮件').waitFor();
  await page.waitForFunction(()=>mailSearchState.phase==='done'&&searchResults?.length===0);
  assert.equal(await page.locator('#filter-chips [data-remove-search-token=has_attachment]').count(),1);
  const feedback=page.locator('#search-progress .assistant-filter-feedback');
  await feedback.getByText('小邮已应用「有附件」',{exact:true}).waitFor();
  assert.equal(await feedback.evaluate(node=>getComputedStyle(node).animationName),'none','Reduced motion keeps textual feedback');
  assert(await page.locator('#filter-attachments').isChecked());
  await page.locator('#btn-filter-panel').click();
  await page.locator('#filter-chips [data-remove-search-token=has_attachment]').click();
  await page.locator('#btn-collapse-filters').click();
  await page.waitForFunction(()=>mailSearchState.phase==='done'&&searchResults?.length===40);
  assert(await page.locator('#assistant-restore-mail-list').isVisible());
  // A late answer must leave a newer manual mailbox search on screen.
  let deliver, received;
  const held = new Promise(resolve=>received=resolve);
  await page.route('**/api/assistant/ask-stream',async route=>{
    const response=await route.fetch();
    await new Promise(resolve=>{deliver=resolve;received();});
    await route.fulfill({response});
  },{times:1});
  await page.locator('#assistant-input').fill('列出检索同事发来的邮件');
  await page.locator('#assistant-send').click();await held;
  await input.fill('手动切换查询');deliver();await ready();
  assert.equal(await input.inputValue(),'手动切换查询');
  assert.equal(await feedback.count(),0,'A late answer must not claim to have changed the list');
  await askInPanel('把刚才找到的邮件列出来');
  await page.waitForFunction(()=>mailSearchState.phase==='done'&&searchResults?.length===40);
  const beforeSummary=await page.evaluate(()=>searchRevision);
  await askInPanel('总结第二封');
  assert.equal(await page.evaluate(()=>searchRevision),beforeSummary,'A summary with references does not change mailbox filters');
  const refs=page.locator('.assistant-message').last().locator('details.assistant-sources');
  await refs.locator('summary').click();
  const referenceId=await refs.locator('[data-email-id]').first().getAttribute('data-email-id');
  await refs.getByRole('button',{name:'在列表中查看这些邮件'}).click();
  await page.waitForFunction(id=>mailSearchState.phase==='done'&&searchResults?.length===1&&String(searchResults[0].id)===id,referenceId);
  const manual=await input.inputValue();
  await page.evaluate(()=>loadAssistantConversation(assistantConversationId));
  assert.equal(await input.inputValue(),manual,'Opening history does not change mailbox filters');
  assert.match(await last().locator('.assistant-search-conditions').innerText(),/检索同事/);
  // Count and list requests deliver filters to the mail list; aggregate summaries keep the scope.
  await askInPanel('检索同事一共发了多少封邮件');
  assert.match(await last().innerText(),/发了 40 封/);
  assert.equal(await last().locator('[data-search-source-details]').count(),0);
  await page.waitForFunction(()=>mailSearchState.phase==='done' && searchResults?.length===40);
  assert.match(await input.inputValue(),/检索同事/);
  const summaryQuery=await input.inputValue();
  await askInPanel('这些邮件主要讲什么');
  assert.match(await page.locator('.assistant-message.bot').last().innerText(),/共 40 封，已读取 40 封/);
  assert.equal(await input.inputValue(),summaryQuery);
  assert.equal(await page.locator('#email-list .email-item').count(),40);
  await askInPanel('本周收到几封邮件');
  assert.match(await last().innerText(),/收件箱共收到 \d+ 封已同步邮件/);
  assert.match(await input.inputValue(),/邮件范围是收件箱/);
  assert.match(await input.inputValue(),/开始日期是/);
  assert.equal(await last().locator('[data-search-edit="set_keywords"]').count(),0);
  // Removable condition chip removes a single filter in one click.
  await last().locator('[data-search-remove="after"]').click();await ready();
  assert.equal(await last().locator('[data-search-remove="after"]').count(),0);
  // Top-sender ranking card lets the user click any sender to filter the mail list.
  await askInPanel('谁给我发邮件最多');
  await last().locator('.assistant-search-ranking [data-search-pick-sender]').first().waitFor();
  await last().locator('.assistant-search-ranking [data-search-pick-sender]').first().click();await ready();
  assert.match(await last().locator('[data-search-edit="set_sender"]').innerText(),/发件人:/);
  // Quick follow-up chips appear on active exact results and compact restore bar sits inline.
  assert(await last().locator('[data-search-followup="summarize"]').isVisible());
  assert(await page.locator('#assistant-filter-bar #assistant-restore-mail-list').isVisible());

  // Supersede a handoff after the bird releases the letter.
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.locator('#assistant-input').fill('查找项目同事发的邮件');
  await page.locator('#assistant-send').click();await page.locator('.delivery-envelope').waitFor();
  await input.fill('手动选择');await ready();
  assert.equal(await input.inputValue(),'手动选择');
  await page.locator('#assistant-input').fill('查找项目同事发的邮件');
  await page.locator('#assistant-send').click();await page.locator('.delivery-envelope').waitFor();
  await askInPanel('换成检索同事发的');
  assert.match(await input.inputValue(),/检索同事/);
  assert.equal(await page.locator('#email-list .email-item').count(),40);
  await page.emulateMedia({reducedMotion:'reduce'});
  await askInPanel('帮我在所有邮箱里找检索同事发来的邮件');
  const advanced=page.waitForResponse(r=>r.url().endsWith('/api/productivity/search') && r.request().method()==='POST');
  await last().getByRole('button',{name:'打开高级搜索并查看结果'}).click();
  const result=await (await advanced).json();
  assert.equal(result.items.length,50);
  assert(result.has_more);
  assert.equal(new Set(result.items.map(row=>row.account_id)).size,2);
  await page.locator('[data-more-search]').click();
  await page.waitForFunction(()=>document.querySelectorAll('#productivity-search-results .productivity-result').length===80);
  assert(await page.locator('#productivity-all-accounts').isChecked());
  assert.equal(await page.locator('[data-criterion=sender]').inputValue(),'检索同事');
  assert.deepEqual(errors,[]);
  console.log('PASS AI entry/discovery, live query snapshots, wrong results, date relaxation, undo, clue form, exact retry, source return, found confirmation/history and narrow/zoom layout');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
