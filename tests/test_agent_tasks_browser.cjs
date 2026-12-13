/* Real routes + local synthetic provider. Never invoke SMTP or a remote model. */
const assert = require('node:assert/strict');
const {chromium, webkit} = require('playwright');
(async () => {
  const engine = process.env.MAILAI_BROWSER === 'webkit' ? webkit : chromium;
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({viewport:{width:1350,height:960},reducedMotion:'reduce'});
    const errors = [], requests = [];
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', req => {
      if (req.url().endsWith('/actions/confirm')) requests.push(req.postDataJSON());
      if (req.url().endsWith('/api/mail/send')) errors.push('unexpected send');
    });
    await page.addInitScript(()=>localStorage.setItem('mailai.onboarding.v2',JSON.stringify({deferred:true,mailboxDone:true,aiDone:true})));
    const user=engine===webkit?'personal@example.test':'work@example.test';
    await page.goto(process.env.MAILAI_FIXTURE_URL || 'http://127.0.0.1:19742');
    await page.locator('#app-preloader').waitFor({state:'hidden'});
    await page.locator('#email-list .email-item').first().waitFor();
    await page.evaluate(user=>openAccountMailbox(_systemConfig.accounts.find(a=>a.user===user).id,'inbox'),user);
    await page.evaluate(()=>{_systemConfig.model={..._systemConfig.model,available:true,verified:true}; openAssistant();});
    await page.waitForFunction(()=>assistantHistoryLoaded);
    await page.evaluate(async()=>{resetAssistantConversation();await askAssistant('帮我起草催交邮件并整理这两封周报');});
    assert.equal(await page.locator('.assistant-harness-step').count(),2);
    assert.equal(await page.locator('.assistant-harness-card').count(),2);
    assert.equal(await page.locator('.assistant-batch-list input:checked').count(),2);
    const confirm=page.locator('[data-harness-confirm-batch]');
    await confirm.click();
    await page.locator('.assistant-harness-card.is-done').waitFor();
    assert.deepEqual(requests[0].email_ids,[1,2]);
    await page.evaluate(()=>loadAssistantConversation(assistantConversationId));
    assert.equal(await page.locator('.assistant-harness-card').count(),2);
    assert(await confirm.isDisabled());
    await page.locator('[data-harness-open-draft]').click();
    assert.equal(await page.locator('#compose-message').innerText(),'请于周五前提交周报。');
    await page.reload();
    await page.locator('#app-preloader').waitFor({state:'hidden'});
    await page.locator('#email-list .email-item').first().waitFor();
    await page.evaluate(user=>openAccountMailbox(_systemConfig.accounts.find(a=>a.user===user).id,'inbox'),user);
    await page.evaluate(()=>openAssistant());
    await page.locator('[data-secretary-view=briefing]').click();
    await page.locator('[data-watch-open=new]').click();
    const dialog=page.locator('#agent-tasks');
    await dialog.locator('input[name=keyword]').fill('项目周报');
    await dialog.locator('textarea').fill('colleague@example.test,missing@example.test');
    await dialog.locator('button[type=submit]').click();
    await dialog.locator('[data-watch=draft]').waitFor();
    assert.equal(await dialog.locator('tbody tr').count(),2);
    await dialog.locator('[data-watch=pause]').click();
    await dialog.locator('[data-watch=resume]').click();
    await dialog.locator('[data-watch=draft]').waitFor();
    await page.setViewportSize({width:390,height:830});
    assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
    await dialog.locator('[data-watch=draft]').click();
    await page.waitForFunction(()=>document.getElementById('compose-to').value==='missing@example.test');
    assert.match(await page.locator('#compose-message').innerText(),/项目周报/);
    await page.reload();
    await page.locator('#app-preloader').waitFor({state:'hidden'});
    await page.locator('#email-list .email-item').first().waitFor();
    await page.evaluate(user=>openAccountMailbox(_systemConfig.accounts.find(a=>a.user===user).id,'inbox'),user);
    await page.evaluate(()=>mailaiWatches.open('new',{skill:'project',keyword:'项目周报',start:'2020-01-01'}));
    await dialog.locator('button[type=submit]').click();
    await dialog.locator('[data-watch=report]').click();
    await dialog.locator('.watch-report [data-watch=source]').waitFor();
    assert.match(await dialog.locator('.watch-report').innerText(),/交付进展/);
    assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
    const download=page.waitForEvent('download');
    await dialog.locator('[data-watch=export]').click();
    assert.match((await download).suggestedFilename(),/项目周报.*\.xlsx$/);
    const account=await page.evaluate(()=>{
      window.nativeExports=[];
      window.pywebview={api:{save_assistant_table:async(owner,payload)=>{
        nativeExports.push([owner,payload]);
        return {ok:true};
      },save_contacts:async(owner,kind)=>{
        nativeExports.push([owner,kind]);
        return {canceled:true};
      }}};
      _systemConfig.model={..._systemConfig.model,available:true,verified:true};
      return activeMailAccount().id;
    });
    await dialog.locator('[data-watch=export]').click();
    await dialog.locator('.watch-save').filter({hasText:'文件已保存。'}).waitFor();
    const question=page.waitForRequest(r=>r.url().endsWith('/api/assistant/ask-stream'));
    await dialog.locator('[data-watch=analyze]').click();
    const asked=(await question).postDataJSON();
    await page.waitForFunction(()=>!assistantController&&document.querySelector('#assistant-messages').textContent.includes('交付进展'));
    assert.equal(await page.evaluate(()=>assistantPinnedScope.length),asked.email_ids.length);
    const saved=await page.evaluate(async account=>{
      const card=appendAssistantMessage('assistant','| 项目 | 进度 |\n| --- | --- |\n| 审核 | 完成 |');
      card.querySelector('[data-table-export]').click();
      await saveContactExport(account,'full',()=>true,()=>{});
      delete window.pywebview;
      return nativeExports;
    },account);
    assert.equal(saved[0][0],account);
    assert.equal(saved[0][1].task_id,asked.task_ref.id);
    assert.equal(saved[0][1].revision,asked.task_ref.revision);
    assert.deepEqual(saved[1][1].rows,[['审核','完成']]);
    assert.deepEqual(saved[2],[account,'full']);
    await page.evaluate(()=>mailaiWatches.open('new'));
    await dialog.locator('select[name=skill]').selectOption('cleanup');
    await dialog.locator('input[name=start]').fill('2020-01-01');
    await dialog.locator('button[type=submit]').click();
    await dialog.locator('[data-watch=analyze]').click();
    await page.locator('[data-harness-confirm-batch]').waitFor();
    const boxes=page.locator('.assistant-batch-list input');
    assert(await boxes.count()>=2);
    await boxes.first().uncheck();
    const chosen=await boxes.evaluateAll(nodes=>nodes.filter(n=>n.checked).map(n=>Number(n.value)));
    await page.locator('[data-harness-confirm-batch]').click();
    await page.locator('.assistant-harness-card.is-done').waitFor();
    assert.deepEqual(requests.at(-1).email_ids,chosen);
    assert.equal(await page.evaluate(()=>mailaiWatches.command('每周五帮我发送周报')),false);
    await page.evaluate(()=>askAssistant('每周五下午五点半帮我汇总营销周报'));
    assert.equal(await dialog.locator('[name=frequency]').inputValue(),'4');
    assert.equal(await dialog.locator('[name=at]').inputValue(),'17:30');
    await dialog.locator('[name=mode]').selectOption('local');
    await dialog.locator('[name=start]').fill('2035-01-01');
    await dialog.locator('button[type=submit]').click();
    assert.equal(await dialog.locator('[name=confirmed]').isChecked(),false);
    await dialog.locator('[name=confirmed]').check();
    await dialog.locator('button[type=submit]').click();
    await dialog.locator('[data-watch=pause]').waitFor();
    assert.match(await dialog.locator('.watch-plan').innerText(),/每周五 17:30/);
    await dialog.locator('[data-watch=pause]').click();
    await dialog.locator('[data-watch=resume]').waitFor();
    await dialog.locator('[data-watch=outcomes]').click();
    await dialog.locator('.watch-find input').fill('项目周报');
    await dialog.locator('.watch-find button').click();
    await dialog.locator('[data-pick]').nth(0).check();
    assert(await dialog.locator('[data-compare]').isDisabled());
    await dialog.locator('[data-pick]').nth(1).check();
    await dialog.locator('[data-compare]').click();
    await dialog.locator('.watch-comparison').waitFor();
    assert.equal(await dialog.locator('.watch-comparison section').count(),2);
    assert.match(await dialog.locator('.watch-comparison').innerText(),/交付进展/);
    await dialog.locator('[data-watch=outcomes]').click();
    await dialog.locator('[data-result]').first().click();
    await page.locator('#assistant-messages .skill-report').first().waitFor();
    const restored=await page.evaluate(()=>assistantPinnedScope);
    assert.deepEqual(restored,asked.email_ids);
    await page.evaluate(()=>{resetAssistantConversation();mailaiWatches.command('继续上次的「项目周报」');});
    await page.locator('#assistant-messages .skill-report').first().waitFor();
    assert.deepEqual(await page.evaluate(()=>assistantPinnedScope),restored);
    await page.locator('#assistant-new').click();
    assert.equal(await page.evaluate(()=>assistantPinnedScope),null);
    await page.route('**/api/assistant/conversations/7979',route=>route.fulfill({json:{messages:[1,2].map(i=>({
      id:i,role:'assistant',content:'报告'+i,sources:[],artifacts:[{kind:'skill_report',title:'报告'+i,
      headers:['结论','原信 ID'],rows:[['结论',String(i)]],ids:[i],scope:[i],message_id:i}]}))}}));
    // History must open the original report even after another report was added.
    await page.route('**/api/assistant/tasks/past',route=>route.fulfill({json:{
      id:'past',revision:1,state:'paused',spec:{skill:'weekly'},result:{},history:[],
      runs:[{state:'ready',slot:'2026-12-11T17:00:00',finished:'2026-12-11T17:00:10',seconds:10,scanned:1,
        conversation_id:7979,mid:1},{state:'retry',reason:'changed',slot:'2026-12-11T17:00:00',
        finished:'2026-12-11T17:00:02',seconds:2}]}}));
    await page.evaluate(()=>mailaiWatches.open('past'));
    await dialog.locator('.watch-runs summary').click();
    assert.match(await dialog.locator('.watch-runs').innerText(),/相关邮件有变化/);
    await dialog.locator('[data-watch=run-result]').click();
    await page.waitForFunction(()=>assistantReportId===1);
    assert.deepEqual(await page.evaluate(()=>assistantPinnedScope),[1]);
    await page.locator('#assistant-new').click();
    for(const [phrase,keyword,skill] of [['每周五帮我汇总一下营销周报','营销周报','weekly'],['每天早上九点半统计未读邮件','','unread']]){
      await page.evaluate(q=>askAssistant(q),phrase);
      assert.equal(await dialog.locator('[name=keyword]').inputValue(),keyword);
      assert.equal(await dialog.locator('[name=skill]').inputValue(),skill);
      await dialog.locator('[data-watch=close]').click();
    }
    await page.evaluate(()=>mailaiWatches.command('每个工作日上午九点帮我自动梳理采购合同'));
    assert.equal(await dialog.locator('[name=frequency]').inputValue(),'7');
    assert.equal(await dialog.locator('[name=at]').inputValue(),'09:00');
    await dialog.locator('[data-watch=close]').click();
    await page.evaluate(()=>mailaiWatches.command('对比最近两份「项目周报」'));
    await dialog.locator('.watch-comparison').waitFor();
    await dialog.locator('[data-watch=close]').click();
    await page.evaluate(async()=>{resetAssistantConversation();await askAssistant('记住，以后项目周报先列风险和负责人');});
    await page.evaluate(()=>mailaiWatches.command('每周五汇总项目周报'));
    const memory=dialog.locator('select[name=preference]');
    assert.equal(await memory.inputValue(),'');
    await memory.selectOption({label:'以后项目周报先列风险和负责人'});
    await dialog.locator('[name=mode]').selectOption('ai');
    assert.equal(await dialog.locator('[name=confirmed]').isChecked(),false);
    await dialog.locator('[data-watch=close]').click();
    assert.deepEqual(errors,[]);
    console.log('PASS',engine.name(),'live cards, receipt, selected mail, composer, local tasks, mobile layout');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
