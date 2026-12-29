// Uses synthetic fixture data only. Both engines run through the same flows.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {chromium, webkit} = require('playwright');
const fs = require('node:fs');
const port = Number(process.env.MAILAI_WORK_FIXTURE_PORT || 18833), base = `http://127.0.0.1:${port}`;
const fixture = spawn(process.env.MAILAI_FIXTURE_PYTHON || '.venv-build/bin/python', ['tests/workspace_preview.py'], {
  env:{...process.env, MAILAI_FIXTURE_PORT:String(port), MAILAI_PROGRESS_FIXTURE:'1', MAILAI_MEMORY_FIXTURE:'1'}, stdio:['ignore','pipe','pipe']
});
let log=''; fixture.stdout.on('data',chunk=>log+=chunk); fixture.stderr.on('data',chunk=>log+=chunk);
(async () => {
  let ready=false;
  for(let n=0;n<150;n++) {
    if(fixture.exitCode!==null) throw new Error(log);
    try { ready=(await fetch(base+'/api/health')).ok; } catch (_) {}
    if(ready) break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert(ready,log);
  const engine=process.env.MAILAI_BROWSER==='webkit'?webkit:chromium;
  const browser=await engine.launch();
  try {
    const page=await browser.newPage({viewport:{width:1440,height:1000}}), errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const requests=[],writes=[];page.on('request',request=>{requests.push(request.url());if(request.method()==='POST')writes.push(request.url());});
    await page.goto(base);await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.locator('.email-item').first().click();
    await page.waitForFunction(()=>selectedEmailDetail?.id && document.querySelector('.reading-header'));
    assert.equal(await page.locator('#reading-content .work-card,[data-work-toggle],[data-reading-action="work"]').count(),0,'Reading has no duplicated work surface');
    assert(!requests.some(url=>url.includes('/api/work/')||url.includes('/api/assistant/ask')),'Reading does not load memory or call AI');
    const firstId=await page.evaluate(()=>Number(selectedEmailDetail.id));
    await page.locator('[data-reading-action="ask"]').click();
    const inline=page.locator('#reading-content .inbox-answer');
    await inline.waitFor({state:'visible'});
    assert.equal(await page.locator('#assistant-panel').isVisible(),false);
    assert(!requests.some(url=>url.includes('/api/work/')||url.includes('/api/assistant/ask')||url.includes('/api/mail/compose/assist')));
    await inline.locator('[data-inline="more"]').click();
    const panel=page.locator('#assistant-panel');await panel.waitFor({state:'visible'});
    const guide=panel.locator('.assistant-welcome .assistant-quick');
    assert.equal(await guide.locator('[data-assistant-question]').count(),2,'Offer conversational starters, not a tool dashboard');
    assert.equal(await guide.locator('[data-work-action]').count(),0);
    assert.equal(await page.locator('#assistant-scope-label').textContent(),await page.evaluate(()=>selectedEmailDetail.subject));
    assert(!requests.some(url=>url.includes('/api/work/')||url.includes('/api/assistant/ask')),'Opening XiaoYou is lazy');
    // Scope/language changes update hints without replacing the user's draft.
    await page.locator('#assistant-input').fill('尚未发送的想法');
    for(const language of ['zh-CN','en','zh-CN'])for(const scope of ['account','filtered','selected']){
      await page.evaluate(({language,scope})=>{setI18nLanguage(language);const input=document.getElementById('assistant-scope');input.value=scope;input.onchange();},{language,scope});
      const placeholder=await page.locator('#assistant-input').getAttribute('placeholder');
      assert(placeholder&&placeholder!=='null'&&placeholder!=='undefined',JSON.stringify({language,scope,placeholder}));
      assert.equal(placeholder,await page.evaluate(scope=>scope==='selected'?(mailaiT('work.talkPlaceholder')||MAILAI_UI_COPY['work.talkPlaceholder'][0]):mailaiText('问问你的邮箱…'),scope));
      assert.equal(await page.locator('#assistant-input').inputValue(),'尚未发送的想法');
    }
    await page.locator('#assistant-input').fill('');
    // A scoped conversation stays compact and inside the dock at large text sizes.
    for(const theme of ['', 'theme_monochrome','theme_baowu'])for(const mode of ['light','dark'])for(const language of ['zh-CN','en'])for(const scale of [1,2]){
      await page.setViewportSize({width:780,height:900});
      await page.evaluate(({theme,mode,language,scale})=>{document.documentElement.dataset.rewardTheme=theme;applyTheme(mode);setI18nLanguage(language);document.body.style.zoom=String(scale);document.documentElement.style.setProperty('--fz',String(scale));},{theme,mode,language,scale});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const geometry=await panel.locator('.assistant-conversation-guide').evaluate(welcome=>{
        const box=welcome.getBoundingClientRect(),portrait=welcome.querySelector('.assistant-welcome-portrait').getBoundingClientRect(),title=welcome.querySelector('h3').getBoundingClientRect();
        const choices=[...welcome.querySelectorAll('.assistant-quick button')];
        const readable=choices.length===2&&choices.every(n=>n.getBoundingClientRect().width>=box.width*.65);
        return {readable,width:box.width,portrait:portrait.width,titleLeft:title.left,portraitRight:portrait.right,overflow:welcome.scrollWidth-welcome.clientWidth,escaped:[...welcome.querySelectorAll('h3,p,button')].some(n=>{const r=n.getBoundingClientRect();return r.left<box.left-2||r.right>box.right+2;})};
      });
      assert(geometry.readable&&geometry.portrait<=geometry.width*.35&&!geometry.escaped&&geometry.overflow<=2&&geometry.titleLeft>=geometry.portraitRight,JSON.stringify({theme,mode,language,scale,geometry}));
    }
    await page.setViewportSize({width:1440,height:1000});
    await page.evaluate(()=>{document.body.style.zoom='1';document.documentElement.style.setProperty('--fz','1');document.documentElement.removeAttribute('data-reward-theme');applyTheme('light');setI18nLanguage('zh-CN');});
    await page.evaluate(()=>{_systemConfig.model.available=true;_systemConfig.model.verified=true;});
    let guidedRequest;
    await page.route('**/api/assistant/ask-stream',route=>{
      guidedRequest=route.request().postDataJSON();
      return route.fulfill({contentType:'application/x-ndjson',body:[
        {type:'sources',sources:[{id:firstId,subject:'原邮件',from_addr:'colleague@example.test'}]},
        {type:'delta',content:'我们先核对需要确认的排期。你现在倾向于怎样回应？'},
        {type:'done'}].map(event=>JSON.stringify(event)+'\n').join('')});
    });
    await guide.locator('[data-assistant-question]').last().click();
    await page.waitForFunction(()=>document.querySelectorAll('.assistant-message.user').length===1&&!assistantController);
    assert.deepEqual(guidedRequest.email_ids,[firstId]);assert.match(guidedRequest.question,/先聊聊/);
    assert.match(await panel.locator('.assistant-message.bot').last().textContent(),/怎样回应/);
    assert.equal(await page.locator('.assistant-action-card').count(),0,'Discussion does not prematurely propose execution');
    await page.unroute('**/api/assistant/ask-stream');
    const chat=async text=>{
      const count=await panel.locator('.assistant-message.user').count();
      await page.locator('#assistant-input').fill(text);await page.locator('#assistant-send').click();
      await page.waitForFunction(n=>document.querySelectorAll('.assistant-message.user').length>n&&!assistantController,count);
    };
    const prefs=()=>page.evaluate(()=>api('/api/work/preferences',{accountId:activeMailAccount()?.id}));
    const memories=()=>page.evaluate(()=>api('/api/work/memory',{accountId:activeMailAccount()?.id}));
    const context=()=>page.evaluate(id=>api(`/api/work/emails/${id}`,{accountId:activeMailAccount()?.id}),firstId);
    await chat('我负责排期协调，帮我记住');
    assert.equal(await panel.locator('.work-memory-confirm').count(),0,'An explicit memory request needs no second approval');
    assert((await context()).context.some(row=>row.note.includes('我负责排期协调')));
    assert.equal((await prefs()).style,'','Matter facts are not personal writing requirements');
    await chat('以后回信简短一点');
    assert((await memories()).items.some(row=>row.kind==='writing'&&row.preference.includes('简短')));
    assert.equal((await prefs()).style,'','Automatic writing memory remains separate from fixed requirements');
    await chat('记住我长期负责采购协调，不负责审批');
    assert((await memories()).items.some(row=>row.kind==='role'));
    await chat('我平时希望小邮沟通时一次只问一个问题');
    assert(!(await memories()).items.some(row=>row.kind==='communication'),'Ordinary conversation is learned separately from answering');
    // Exercise the real idle timer, actual analysis route and automatic application.
    await page.request.post(base+'/fixture/memory-idle');
    await page.clock.install();
    await page.evaluate(()=>document.dispatchEvent(new CustomEvent('mailai:assistant-finished',{detail:{account:activeMailAccount()?.id}})));
    const learned=page.waitForResponse(response=>response.url().includes('/api/work/memory/analyze?idle=true')&&response.request().method()==='POST');
    await page.clock.fastForward(96000);assert((await learned).ok());await page.clock.resume();
    assert((await memories()).items.some(row=>row.kind==='communication'&&row.preference.includes('一次只问一个问题')),'Idle analysis activates stable memory without a confirmation');
    assert.equal(await panel.locator('.work-memory-confirm').count(),0);
    await page.locator('#assistant-close').click();
    const openSettings=async()=>{
      if(!await page.locator('#system-view').isVisible())await page.locator('#btn-preferences').click();
      if(!await page.locator('#work-style-settings').isVisible())await page.locator('[data-system-tab="xiaoyou"]').click();
      await page.locator('#work-style-settings').evaluate(node=>node.scrollIntoView({block:'center'}));
      await page.locator('#work-style-settings').click();await page.locator('#work-preferences-dialog').waitFor();
      await page.waitForFunction(()=>!document.querySelector('#work-preferences-dialog [name="style"]').disabled);
    };
    await openSettings();
    const dialog=page.locator('#work-preferences-dialog'),style=dialog.locator('[name="style"]');
    assert.equal(await dialog.locator('[name="project"],[name="role"],[name="note"],[data-memory-status],[data-memory-action="adopt"]').count(),0,'Management has edits and deletion, without an approval queue');
    assert.equal(await style.inputValue(),'');
    await style.fill('结论在前，简洁自然 <b>原文</b>');
    await page.route('**/api/work/preferences',route=>route.request().method()==='PUT'?route.fulfill({status:503,json:{detail:'模拟偏好保存失败'}}):route.continue(),{times:1});
    await dialog.locator('[type="submit"]').click();await dialog.locator('[data-status]').filter({hasText:'模拟偏好保存失败'}).waitFor();
    assert.equal(await style.inputValue(),'结论在前，简洁自然 <b>原文</b>');
    await dialog.locator('[type="submit"]').click();await dialog.locator('[data-status]').filter({hasText:'已保存'}).waitFor();
    assert.equal((await prefs()).style,'结论在前，简洁自然 <b>原文</b>');assert.equal(await dialog.locator('textarea b').count(),0);
    const communication=dialog.locator('.work-memory-item').filter({hasText:'沟通时一次只问一个问题'});
    await communication.locator('summary').click();assert.match(await communication.locator('blockquote').textContent(),/我平时希望小邮/);
    await communication.locator('[data-memory-action="edit"]').click();
    assert(await style.isDisabled());assert(await dialog.locator('[data-analyze]').isDisabled(),'Management cannot discard an in-progress edit');
    await communication.locator('[data-memory-editor] textarea').fill('沟通时先说结论，每次最多追问一点');
    await page.route('**/api/work/memory/*',route=>route.request().method()==='PUT'?route.fulfill({status:503,json:{detail:'模拟记忆修改失败'}}):route.continue(),{times:1});
    await communication.locator('[data-memory-action="save"]').click();await dialog.locator('[data-status]').filter({hasText:'模拟记忆修改失败'}).waitFor();
    assert.equal(await communication.locator('[data-memory-editor] textarea').inputValue(),'沟通时先说结论，每次最多追问一点');
    await communication.locator('[data-memory-action="save"]').click();
    const changed=dialog.locator('.work-memory-item').filter({hasText:'沟通时先说结论，每次最多追问一点'});await changed.waitFor();
    assert.equal((await prefs()).style,'结论在前，简洁自然 <b>原文</b>');
    await changed.locator('[data-memory-action="delete"]').click();await changed.waitFor({state:'detached'});
    assert(!(await memories()).items.some(row=>row.kind==='communication'));
    await dialog.locator('[data-close]').click();
    const useMemory=page.locator('[data-memory-enabled]'),autoMemory=page.locator('[data-memory-auto]');
    await page.waitForFunction(()=>!document.querySelector('[data-memory-enabled]').disabled);
    assert(await useMemory.isChecked());assert(await autoMemory.isChecked(),'Automatic learning is enabled for new profiles');
    await page.locator('[data-memory-summary]').filter({hasText:'长期负责采购协调'}).waitFor();
    await useMemory.uncheck();await page.waitForFunction(()=>!document.querySelector('[data-memory-enabled]').disabled&&document.querySelector('[data-memory-auto]').disabled);
    assert.equal((await page.evaluate(()=>api('/api/work/memory/analyze',{accountId:activeMailAccount()?.id,method:'POST'}))).analyzed,0);
    await useMemory.check();await page.waitForFunction(()=>!document.querySelector('[data-memory-auto]').disabled);
    await autoMemory.uncheck();await page.waitForFunction(()=>!document.querySelector('[data-memory-enabled]').disabled);
    await autoMemory.check();await page.waitForFunction(()=>!document.querySelector('[data-memory-enabled]').disabled);
    await page.locator('[data-memory-clear]').click();await page.locator('[data-memory-clear-no]').click();
    assert.match(await page.locator('[data-memory-summary]').textContent(),/采购协调/);
    await page.locator('[data-memory-clear]').click();await page.locator('[data-memory-clear-yes]').click();
    await page.locator('[data-memory-control-status]').filter({hasText:'已清除'}).waitFor();
    assert(!(await page.locator('[data-memory-summary]').textContent()).includes('采购协调'));
    assert.equal((await prefs()).style,'结论在前，简洁自然 <b>原文</b>','Bulk forgetting preserves fixed requirements');
    assert((await context()).context.some(row=>row.note.includes('我负责排期协调')));
    await openSettings();await dialog.locator('[data-work="clear"]').click();await dialog.locator('[type="submit"]').click();
    await dialog.locator('[data-status]').filter({hasText:'已保存'}).waitFor();assert.equal((await prefs()).style,'');
    await dialog.locator('[data-close]').click();
    if(await page.locator('#system-view').isVisible())await page.locator('#btn-close-system').click();
    await page.evaluate(async()=>{await composeFromEmail('reply');toggleComposeAiPanel(true);});
    await page.locator('#compose-ai-panel').waitFor({state:'visible'});
    assert.equal(await page.locator('#btn-compose-ai .compose-ai-label').innerText(),'帮我拟回复');
    assert(await page.locator('#work-use-preferences').isChecked());
    // The added writing checks share the panel's painted surface and readable ink.
    for(const theme of ['', 'theme_monochrome','theme_baowu'])for(const mode of ['light','dark'])for(const language of ['zh-CN','en']){
      await page.evaluate(({theme,mode,language})=>{document.documentElement.dataset.rewardTheme=theme;applyTheme(mode);setI18nLanguage(language);},{theme,mode,language});
      assert.equal(await page.locator('#btn-compose-ai .compose-ai-label').innerText(),language==='en'?'Draft a reply':'帮我拟回复');
      const palette=await page.locator('.work-compose').evaluate(root=>{
        const ctx=document.createElement('canvas').getContext('2d');
        const paint=color=>{ctx.fillStyle=color;ctx.fillRect(0,0,1,1);};
        const background=node=>{const chain=[];for(let n=node;n;n=n.parentElement)chain.unshift(n);ctx.clearRect(0,0,1,1);paint('#fff');chain.forEach(n=>paint(getComputedStyle(n).backgroundColor));return [...ctx.getImageData(0,0,1,1).data];};
        const luminance=rgb=>rgb.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
        return {surface:background(root),panel:background(root.parentElement),contrast:[...root.querySelectorAll('label,p,button')].map(node=>{const bg=luminance(background(node));ctx.clearRect(0,0,1,1);paint(getComputedStyle(node).color);const fg=luminance([...ctx.getImageData(0,0,1,1).data]);return(Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05);})};
      });
      assert.deepEqual(palette.surface,palette.panel,JSON.stringify({theme,mode,language,palette}));
      assert(palette.contrast.every(value=>value>=4.5),JSON.stringify({theme,mode,language,palette}));
    }
    await page.evaluate(()=>{document.documentElement.removeAttribute('data-reward-theme');applyTheme('light');setI18nLanguage('zh-CN');});
    const editor=page.locator('#compose-message');
    await page.evaluate(()=>{composeMessageElement().innerText='收到，详见附件。';composeAttachments=[];});
    await page.route('**/api/work/review',async route=>{
      const payload=route.request().postDataJSON();assert(payload.body.includes('详见附件'));
      await route.fulfill({json:{items:[{kind:'attachment',question:'',note:'正文提及附件，目前没有添加附件。'}],model_used:true,limited:true}});
    });
    await page.locator('[data-work="review"]').click();
    await page.waitForFunction(()=>document.querySelector('[data-work-review]').textContent.includes('没有添加附件'));
    assert.match(await page.locator('[data-work-review]').textContent(),/只核对了部分内容/);
    assert.equal(await page.evaluate(()=>composeMessageElement().innerText),'收到，详见附件。','Review must not change the draft');
    await page.evaluate(()=>{composeAttachments=[{filename:'排期.xlsx',size:10}];renderComposeAttachments();});
    await page.waitForFunction(()=>document.querySelector('[data-work-review]').textContent.includes('已修改'));
    // A late model response cannot be applied to an edited draft.
    await page.unroute('**/api/work/review');
    let respond, intercepted;
    const readyReview = new Promise(resolve=>{intercepted=resolve;});
    await page.route('**/api/work/review',route=>new Promise(resolve=>{assert.deepEqual(route.request().postDataJSON().attachment_names,['排期.xlsx']);respond=async()=>{await route.fulfill({json:{items:[],model_used:true}});resolve();};intercepted();}));
    await page.locator('[data-work="review"]').click();
    await readyReview;
    await page.evaluate(()=>composeMessageElement().innerText='新正文');
    await respond();
    await page.waitForFunction(()=>document.querySelector('[data-work-review]').textContent.includes('已修改'));
    await page.evaluate(()=>hideCompose());
    await page.evaluate(()=>window.mailaiPrepareFollowup(1,activeMailAccount()?.id));
    await page.locator('#compose-ai-panel').waitFor({state:'visible'});
    assert.match(await page.locator('#compose-ai-instruction').inputValue(),/跟进/);
    const expectedMessage = await page.evaluate(async()=> (await api('/api/mail/sent/1',{accountId:activeMailAccount()?.id})).message_id);
    assert.equal(await page.evaluate(()=>composeContext.in_reply_to),expectedMessage);
    assert(!writes.some(url=>url.endsWith('/api/mail/send')||url.endsWith('/api/mail/outbox')),'Assistance must not submit a send');
    await page.evaluate(()=>hideCompose());

    await page.evaluate(async()=>{
      document.documentElement.dataset.frame='stamp_edge';
      await openAccountMailbox(activeMailAccount()?.id,'sent');
    });
    await page.locator('#email-list .email-item[data-id="1"]').click();
    const nudge=page.locator('#btn-sent-ai-followup');
    await nudge.waitFor();
    const sentReader=page.locator('.special-mail-detail[data-mailbox="sent"]');
    const readLetterhead = async reader => {
      const layouts = [];
      const art = reader.locator('.letterhead-art');
      assert.equal(await art.count(),1,'The reading header has one mountain ornament');
      for (const mode of ['light','dark']) {
        await page.evaluate(mode=>applyTheme(mode),mode);
        for (const width of [1440,720,390]) {
          await page.setViewportSize({width,height:1000});
          const layout = await art.evaluate(async art=>{
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            // The appearance refresh can restore the fixture's unequipped state.
            document.documentElement.dataset.frame = 'stamp_edge';
            const header = art.closest('.special-mail-header');
            const bounds = art.getBoundingClientRect(), heading = header.querySelector('h1');
            const title = heading.getBoundingClientRect(), right = header.getBoundingClientRect().right;
            const landscape = getComputedStyle(art,'::after'), sky = getComputedStyle(art,'::before');
            return {rightAligned:bounds.width>0 && Math.abs(bounds.right-right)<=4 && bounds.right<=innerWidth+1,
              clearsTitle:bounds.left>=title.right-1 || bounds.top>=title.bottom-1,
              titleDecoration:getComputedStyle(heading,'::after').content,
              mask:landscape.maskImage,ink:landscape.backgroundColor,
              skySize:sky.maskSize};
          });
          assert(layout.rightAligned && layout.clearsTitle,`Landscape sits on the right at ${width}px in ${mode} mode: ${JSON.stringify(layout)}`);
          assert.equal(layout.titleDecoration,'none');
          assert.match(layout.mask,/letterhead-score-hills\.svg/);
          assert.match(layout.mask,/letterhead-score-water\.svg/);
          layouts.push(layout);
        }
      }
      return layouts;
    };
    const sentLetterhead = await readLetterhead(sentReader);
    assert.equal(await sentReader.locator('.letterhead-score,.security-result-trigger').count(),0);
    const draftsReader = page.locator('.special-mail-detail[data-mailbox="drafts"]');
    await page.setViewportSize({width:1440,height:1000});
    const draft = await page.evaluate(async()=>{
      const accountId = activeMailAccount().id;
      const {id} = await api('/api/drafts',{method:'POST',accountId,headers:{'Content-Type':'application/json'},
        body:JSON.stringify({subject:'草稿远山信笺测试',to_addr:'recipient@example.test',body_html:'<p>Synthetic draft</p>'})});
      await openAccountMailbox(accountId,'drafts');
      return api(`/api/drafts/${id}`,{accountId});
    });
    await page.locator(`#email-list .email-item[data-id="${draft.id}"]`).click();
    await draftsReader.waitFor();
    for (const remote of [false,true]) {
      if (remote) await page.evaluate(draft=>selectSpecialMessage(draft.id,{...draft,_remote:true,remote_email_id:1}),draft);
      assert.deepEqual(await readLetterhead(draftsReader),sentLetterhead,`Drafts use the sent letterhead (remote=${remote})`);
      assert.equal(await draftsReader.locator('.letterhead-score,.security-result-trigger').count(),0);
      assert(await draftsReader.locator('#btn-edit-special').isVisible());
    }
    assert(await draftsReader.locator('.letterhead-art').evaluate(art=>{
      delete document.documentElement.dataset.frame;
      return art.getBoundingClientRect().width === 0;
    }));
    await page.setViewportSize({width:1440,height:1000});
    await page.evaluate(async()=>{
      applyTheme('light');
      document.documentElement.dataset.frame = 'stamp_edge';
      await openAccountMailbox(activeMailAccount().id,'sent');
    });
    await page.locator('#email-list .email-item[data-id="1"]').click();
    await page.emulateMedia({reducedMotion:'no-preference'});
    let releasePrepare, releaseDraft;
    const prepareGate=new Promise(resolve=>{releasePrepare=resolve;}), draftGate=new Promise(resolve=>{releaseDraft=resolve;});
    const prepareRoute='**/api/work/followups/1/prepare', draftRoute='**/api/work/followups/1/draft';
    await page.route(prepareRoute,async route=>{await prepareGate; await route.continue();});
    await page.route(draftRoute,async route=>{await draftGate; await route.continue();});
    const progress=page.locator('#compose-followup-progress');
    await nudge.click();
    await page.locator('#compose-modal').waitFor({state:'visible'});
    assert.match(await progress.innerText(),/正在读取原邮件/);
    releasePrepare();
    await page.locator('#compose-followup-progress[data-stage="writing"]').waitFor();
    assert(await page.locator('#compose-to').inputValue());
    assert.match(await page.locator('#compose-subject').inputValue(),/^Re:/i);
    assert.equal(await page.locator('#btn-send-mail').evaluate(button=>button.inert),true);
    releaseDraft();
    await page.locator('#compose-message[aria-busy="true"]').waitFor();
    await page.locator('#compose-followup-progress:is([data-stage="fallback"],[data-stage="ready"])').waitFor();
    assert((await page.locator('#compose-message p').count())>1,'Animated fill preserves the draft paragraphs');
    assert.equal(await page.evaluate(()=>composeContext.in_reply_to),expectedMessage);
    assert.equal(await page.locator('#btn-send-mail').evaluate(button=>button.inert),false);
    await page.unroute(prepareRoute);
    await page.unroute(draftRoute);
    await page.evaluate(()=>hideCompose());
    await page.emulateMedia({reducedMotion:'reduce'});

    await page.route(draftRoute,route=>route.fulfill({status:500,json:{detail:'Fixture error'}}),{times:1});
    await nudge.click();
    await page.locator('#compose-followup-progress[data-stage="failed"]').waitFor();
    assert.match(await page.locator('#compose-subject').inputValue(),/^Re:/i);
    await page.locator('#compose-message').fill('手动跟进');
    await page.evaluate(()=>hideCompose());

    let releaseCanceledDraft;
    const cancelGate=new Promise(resolve=>{releaseCanceledDraft=resolve;});
    await page.route(draftRoute,async route=>{await cancelGate; await route.continue();},{times:1});
    await Promise.all([page.waitForRequest(draftRoute),nudge.click()]);
    const canceled=page.waitForEvent('requestfailed',request=>request.url().endsWith('/followups/1/draft'));
    await page.locator('#btn-close-compose').click();
    await page.locator('#compose-modal').waitFor({state:'hidden'});
    releaseCanceledDraft();
    await canceled;

    const schedule=page.locator('#btn-sent-schedule-followup');
    const receipt=page.locator('.sent-followup-receipt');
    const delivery=page.locator('.assistant-task-delivery');
    const scheduleRoute='**/api/productivity/followups/1';
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.route(scheduleRoute,route=>route.fulfill({status:500,json:{detail:'Fixture schedule error'}}),{times:1});
    await schedule.click();
    await page.getByRole('alert').filter({hasText:'Fixture schedule error'}).waitFor();
    assert.equal(await receipt.isVisible(),false);
    assert.equal(await delivery.count(),0);
    let releaseSchedule;
    const scheduleGate=new Promise(resolve=>{releaseSchedule=resolve;});
    await page.route(scheduleRoute,async route=>{await scheduleGate; await route.continue();},{times:1});
    await schedule.click();
    assert.equal(await schedule.getAttribute('aria-busy'),'true');
    assert.equal(await receipt.isVisible(),false);
    assert.equal(await delivery.count(),0);
    const savedFollowup=page.waitForResponse(scheduleRoute);
    releaseSchedule();
    const {at}=await (await savedFollowup).json();
    await receipt.waitFor({state:'visible'});
    assert((await receipt.innerText()).includes(await page.evaluate(at=>fmtDate(at),at)));
    const paper=page.locator('#assistant-orb .companion-post-letter');
    await paper.waitFor({state:'attached'});
    assert.match(await paper.locator('path').getAttribute('d'),/m6 8 2 2 4-4/,'XiaoYou holds a checklist');
    await delivery.locator('.delivery-envelope svg').waitFor({state:'attached'});
    assert(await delivery.evaluate(node=>{
      const bounds=document.querySelector('#btn-todos .nav-icon').getBoundingClientRect();
      return parseFloat(node.style.getPropertyValue('--landing-x'))===bounds.left+bounds.width/2 &&
        parseFloat(node.style.getPropertyValue('--landing-y'))===bounds.top+bounds.height/2;
    }),'The checklist lands on the To-do icon');
    await delivery.waitFor({state:'detached'});
    assert.equal(await page.locator('#todo-center').isVisible(),false,'Scheduling keeps the sent message open');
    await page.setViewportSize({width:390,height:900});
    const todoButton=page.locator('#btn-todos');
    await todoButton.evaluate(node=>node.style.setProperty('display','none','important'));
    await schedule.click();
    await delivery.waitFor({state:'attached'});
    const shortcut=receipt.getByRole('button');
    const mobileLanding=await shortcut.boundingBox();
    assert.equal(await delivery.evaluate(node=>parseFloat(node.style.getPropertyValue('--landing-x'))),mobileLanding.x+mobileLanding.width/2);
    await delivery.waitFor({state:'detached'});
    await page.emulateMedia({reducedMotion:'reduce'});
    await Promise.all([page.waitForResponse(scheduleRoute),schedule.click()]);
    await page.waitForFunction(()=>!document.querySelector('#btn-sent-schedule-followup').disabled);
    assert.equal(await delivery.count(),0,'Reduced motion keeps the receipt without a flight');
    // The receipt remains a direct link to sent follow-ups, including at narrow widths.
    await shortcut.click();
    const followupCard=page.locator('#todo-list [data-followup-sent-id="1"]');
    await followupCard.waitFor({state:'visible'});
    assert.equal(await page.locator('#todo-center button[data-todo-view="followups"] small').innerText(),'1');
    assert.equal(await page.locator('#todo-center').getAttribute('data-todo-view'),'followups');
    await todoButton.evaluate(node=>node.style.removeProperty('display'));
    for(const mode of ['light','dark']){
      await page.evaluate(mode=>applyTheme(mode),mode);
      for(const width of [1440,390]){
        await page.setViewportSize({width,height:900});
        assert(await followupCard.evaluate(n=>n.scrollWidth<=n.clientWidth+1),`followup card containment ${mode}/${width}`);
      }
    }
    await page.setViewportSize({width:1440,height:1000});
    await page.evaluate(()=>applyTheme('light'));
    await page.locator('[data-followup-tone]').selectOption('direct');
    await followupCard.locator('[data-followup-ai-draft]').click();
    await page.locator('#compose-modal').waitFor({state:'visible'});
    await page.locator('#compose-followup-progress:is([data-stage="fallback"],[data-stage="ready"])').waitFor();
    await page.waitForFunction(()=>document.getElementById('todo-center').classList.contains('hidden'));
    assert.equal(await page.evaluate(()=>composeContext.in_reply_to),expectedMessage);
    assert((await page.evaluate(()=>composeMessageElement().innerText.trim())).length>10,'One-click AI nudge populates reviewable draft body');
    assert(!writes.some(url=>url.endsWith('/api/mail/send')||url.endsWith('/api/mail/outbox')),'One-click AI nudge must never auto-send');
    await page.evaluate(()=>hideCompose());
    await page.evaluate(()=>openTodoCenter());
    const followupsTab=page.locator('#todo-center button[data-todo-view="followups"]');
    // A late insights response refreshes counts between pointerdown and click.
    await followupsTab.evaluate(tab=>tab.addEventListener('pointerdown',()=>window.mailaiTodoCounts(),{once:true}));
    await followupsTab.locator('span').click();
    assert.equal(await followupsTab.getAttribute('aria-pressed'),'true');
    await followupCard.locator('[data-followup-cancel]').click();
    await page.locator('#todo-list .todo-empty-state').waitFor({state:'visible'});
    assert.equal(await page.locator('#todo-center button[data-todo-view="followups"] small').innerText(),'0');
    await page.locator('[data-followup-filter]').click();
    await followupCard.locator('[data-followup-reopen]').click();
    await page.waitForFunction(()=>document.querySelector('#todo-center button[data-todo-view="followups"] small')?.innerText==='1');
    await page.evaluate(()=>closeTodoCenter());
    assert(!writes.some(url=>url.endsWith('/api/mail/send')||url.endsWith('/api/mail/outbox')),'Conversation and memory never send mail');
    // With an AI model configured, sent-mail learning is already active automatically.
    await openSettings();
    const writing=dialog.locator('.writing-memory-panel');
    await writing.locator(':scope > summary').click();
    const collection=writing.locator('[data-writing-action="collect"]');
    await writing.getByRole('button',{name:'暂停学习'}).waitFor();
    assert.equal(await writing.locator('[data-writing-days]').inputValue(),'90');
    await collection.click();
    await writing.getByRole('button',{name:'继续学习'}).waitFor();
    await collection.click();
    await writing.getByRole('button',{name:'暂停学习'}).waitFor();
    const writingAccount=await page.evaluate(()=>activeMailAccount()?.id);
    assert((await page.request.post(`${base}/fixture/writing-sent/${writingAccount}`)).ok());
    assert.equal(await page.evaluate(async accountId=>{
      const sent=await api('/api/mail/sent',{accountId});
      return sent.filter(row=>row.subject.startsWith('写作习惯样本')).length;
    },writingAccount),2);
    const writingMemory=()=>page.evaluate(()=>api('/api/work/writing-memory?limit=30',{accountId:activeMailAccount()?.id}));
    const isWritingHabit=row=>row.field==='opening'&&row.target==='writing-target@example.test';
    assert(!(await writingMemory()).items.some(isWritingHabit));
    await dialog.locator('[data-close]').click();
    if(await page.locator('#system-view').isVisible())await page.locator('#btn-close-system').click();
    await page.evaluate(async()=>{await openCompose();toggleComposeAiPanel(true);});
    const to=page.locator('#compose-to');
    await page.waitForFunction(()=>document.activeElement?.id==='compose-ai-instruction');
    await to.fill('writing-target@example.test');await to.blur();
    assert.equal(await to.inputValue(),'writing-target@example.test');
    await page.locator('#compose-ai-instruction').fill('准备学习验证草稿');
    const generation=page.waitForRequest(request=>request.url().endsWith('/api/mail/compose/assist-stream'));
    await page.locator('#btn-ai-generate').click();
    assert.equal((await generation).postDataJSON().recipient_fields.to_addr,'writing-target@example.test');
    await page.locator('#compose-ai-preview').getByText('方案已确认',{exact:false}).waitFor();
    await page.waitForFunction(()=>!document.querySelector('#btn-ai-replace').disabled);
    await to.fill('changed@example.test');
    assert.match(await page.locator('#compose-ai-writing-memory').textContent(),/收件人已变化/);
    await to.fill('writing-target@example.test');await to.blur();
    await page.locator('#compose-ai-preview [data-ai-fill="subject"]').click();
    await page.locator('#btn-ai-replace').click();
    const draftId=await page.evaluate(async()=>{await saveCurrentDraft({force:true});return draftSession.id;});
    const stored=await page.evaluate(id=>api(`/api/drafts/${id}`,{accountId:activeMailAccount()?.id}),draftId);
    assert.match(JSON.parse(stored.writing_sample).body.value,/先前已经多轮讨论/);
    await page.evaluate(async draft=>{hideCompose();await openCompose(draft);},stored);
    await page.evaluate(()=>{
      const body=composeMessageElement();body.innerHTML='<p>陈工，<br>方案已确认，请于周三前反馈意见。</p>';
      body.dispatchEvent(new InputEvent('input',{bubbles:true}));
    });
    await page.waitForFunction(()=>!draftSession.attachmentReads&&!document.getElementById('btn-send-mail').disabled);
    const sendResult=await page.evaluate(async()=>{
      const ok=await submitComposeMail(draftPayload(),true);
      return {ok,message:document.querySelector('#toast .toast-message')?.textContent};
    });
    assert(sendResult.ok,`The normal outbox accepts the edited draft (${sendResult.message})`);
    assert(!(await writingMemory()).items.some(isWritingHabit),'A queued send has no learning evidence');
    let writingHabit;
    for(const deadline=Date.now()+25000;!writingHabit&&Date.now()<deadline;){
      const {items}=await writingMemory();
      writingHabit=items.find(row=>isWritingHabit(row)&&row.count===3);
      if(!writingHabit)await new Promise(resolve=>setTimeout(resolve,300));
    }
    if(!writingHabit){
      const diagnostics=await page.evaluate(async()=>{
        const accountId=activeMailAccount()?.id;
        const outbox=await api('/api/mail/outbox',{accountId});
        const sent=await api('/api/mail/sent',{accountId});
        return {outbox,sent:sent.map(({subject,status})=>({subject,status}))};
      });
      assert.fail(`A confirmed third thread should produce a habit\n${JSON.stringify(await writingMemory())}\n${JSON.stringify(diagnostics)}\n${log.slice(-2500)}`);
    }
    assert.equal(writingHabit.status,'adopted','Stable habits become active without an approval call');
    await openSettings();await writing.locator(':scope > summary').click();
    const habit=writing.locator(`[data-writing-rule="${writingHabit.id}"]`);
    await habit.waitFor({timeout:5000}).catch(async error=>{throw new Error(`${error.message}\nMemory panel: ${await writing.innerText()}`);});
    assert.equal(await writing.locator('[data-writing-action="approve"]').count(),0);
    assert(!(await habit.locator('[data-writing-action="pause"]').isVisible()));
    await habit.locator(':scope > summary').click();
    await habit.locator('.writing-memory-comparison > summary').first().click();
    assert.match(await habit.locator('del').first().textContent(),/多轮讨论/);
    assert.equal(await habit.getByText('测试写作习惯',{exact:true}).count(),1);
    await habit.locator('[data-writing-action="pause"]').waitFor();
    await dialog.locator('[data-close]').click();
    if(await page.locator('#system-view').isVisible())await page.locator('#btn-close-system').click();
    await page.evaluate(async()=>{await openCompose();toggleComposeAiPanel(true);});
    await page.waitForFunction(()=>document.activeElement?.id==='compose-ai-instruction');
    await to.fill('writing-target@example.test');await to.blur();
    assert.equal(await to.inputValue(),'writing-target@example.test');
    await page.locator('#compose-ai-instruction').fill('准备学习验证草稿');
    await page.locator('#btn-ai-generate').evaluate(node=>node.scrollIntoView({block:'nearest'}));
    await page.locator('#btn-ai-generate').click();
    await page.locator('#compose-ai-writing-memory').getByText('先给结论',{exact:false}).waitFor();
    await page.evaluate(()=>hideCompose());
    // Settings memory stays readable across themes, languages, windows and 200% text.
    fs.mkdirSync('output/work-assistant',{recursive:true});
    let layouts=0;
    const surfaces=new Map();
    for(const theme of ['','theme_monochrome','theme_baowu'])for(const mode of ['light','dark'])for(const language of ['zh-CN','en']){
      await page.setViewportSize({width:1440,height:1000});
      await page.evaluate(({theme,mode,language})=>{document.body.style.zoom='1';document.documentElement.style.setProperty('--fz','1');document.documentElement.dataset.rewardTheme=theme;applyTheme(mode);setI18nLanguage(language);},{theme,mode,language});
      await openSettings();
      if(language==='en')assert.equal(await dialog.locator('h2').textContent(),'XiaoYou memory');
      await writing.locator(':scope > summary').click();
      await writing.getByRole('button',{name:language==='en'?'Pause learning':'暂停学习'}).waitFor();
      for(const [width,height,scale]of[[390,844,1],[390,844,2],[780,844,1.3],[780,844,2],[1440,1000,1],[1440,1000,1.3],[1440,1000,2]]){
        await page.setViewportSize({width,height});
        const bounds=await dialog.evaluate((n,{theme,mode,scale})=>{
          document.body.style.zoom=String(scale);document.documentElement.style.setProperty('--fz',String(scale));
          if(theme)document.documentElement.dataset.rewardTheme=theme;
          else document.documentElement.removeAttribute('data-reward-theme');
          applyTheme(mode);
          const rect=n.getBoundingClientRect();
          return {top:rect.top,bottom:rect.bottom,width:rect.width,vw:innerWidth,vh:innerHeight,overflow:n.scrollWidth-n.clientWidth,
            surface:getComputedStyle(n).backgroundColor};
        },{theme,mode,scale});
        surfaces.set(`${theme}/${mode}`,bounds.surface);
        assert(bounds.top>=-1&&bounds.bottom<=bounds.vh+1&&bounds.width<=bounds.vw&&bounds.overflow<=2,JSON.stringify({theme,mode,language,width,scale,bounds}));layouts++;
      }
      await page.evaluate(()=>{document.body.style.zoom='1';document.documentElement.style.setProperty('--fz','1');document.querySelectorAll('#system-view, #system-view *').forEach(n=>{if(n.scrollTop)n.scrollTop=0;});});
      if(mode==='light')await page.screenshot({path:`output/work-assistant/memory-${process.env.MAILAI_BROWSER||'chromium'}-${theme}-${language}.png`});
      await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
    }
    assert.equal(layouts,84);
    assert.equal(new Set(surfaces.values()).size,6,JSON.stringify([...surfaces]));
    assert.equal(writes.filter(url=>url.endsWith('/api/mail/send')||url.endsWith('/api/mail/outbox')).length,1,'Only the explicit send queued mail');
    assert.deepEqual(errors,[]);
    console.log('PASS XiaoYou conversation and sent-mail learning: background adoption, actual queued send, draft attribution, evidence and 84 layouts');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>fixture.kill('SIGTERM'));
