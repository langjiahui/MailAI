/* Exercise the visible actions. Only chat generation is synthetic. The task
 * preview, outcome versions, save receipt and compose editor use real routes. */
const assert=require('node:assert/strict');

module.exports=async function agentHandoff(page){
  const l=selector=>page.locator(selector);
  const dialog=l('#agent-tasks'),messages=l('#assistant-messages'),reader=l('#outcome-library .result-reader');
  const today=await page.evaluate(()=>{
    const d=new Date();
    return new Date(d-d.getTimezoneOffset()*60000).toISOString().slice(0,10);
  });
  const question='帮我汇总今天项目同事发来的周报，列出需要跟进的项目进展';
  const answer=['本周进展与下周安排','任务 A <img src=x onerror="window.unsafeHandoff=1"> & B',
    '项目同事已经发来周报，请在周五前核对交付日期。'.repeat(5)+' [email_id:2]'].join('\n');
  const source={id:2,subject:'项目周报与下周安排',from_name:'项目同事',date:today};
  const scenario=async route=>{
    const q=route.request().postDataJSON().question;
    const events=q===question?[{type:'sources',sources:[source]},{type:'delta',content:answer}]:[
      {type:'search',search:{id:'handoff-filters',question:q,source_ids:[1],status:'complete',presentation:'summary',
        conditions:[{field:'subject',value:'采购合同'},{field:'after',value:'2020-01-01'},
          {field:'before',value:today},{field:'sender',value:'colleague@example.test'}]}},
      {type:'sources',sources:[{id:1,subject:'采购合同交期确认',date:today}]},
      {type:'delta',content:'采购合同交期尚未确认。 [email_id:1]'}];
    await route.fulfill({contentType:'application/x-ndjson',
      body:[...events,{type:'done'}].map(e=>JSON.stringify(e)+'\n').join('')});
  };
  await page.route('**/api/assistant/ask-stream',scenario);
  const ask=async q=>{
    const before=await messages.locator('.assistant-message.bot').count();
    await l('#assistant-input').fill(q);
    await l('#assistant-send').click();
    const bot=messages.locator('.assistant-message.bot').nth(before);
    await bot.locator('.turn-options').waitFor();
    await page.waitForFunction(()=>!assistantController);
    return bot;
  };
  const open=async bot=>{
    await bot.locator('.turn-options').click();
    await l('dialog.turn-options-menu[open]').getByText('设为持续任务',{exact:true}).click();
    await dialog.locator('.watch-handoff[data-state=ready]').waitFor();
  };
  const writes=[];
  const observe=request=>{
    if(request.method()==='POST' && /\/api\/(?:assistant\/tasks|mail\/send)$/.test(request.url()))writes.push(request.url());
  };
  page.on('request',observe);
  await page.evaluate(()=>openAssistantForEmail({id:1,subject:'采购合同交期确认'}));
  const request='下周五前收齐三家供应商的交付安排和验收清单。缺什么就拟一封催交稿，不要发送。';
  await l('#assistant-input').fill(request);
  await l('#assistant-input').press('Enter');
  await dialog.locator('.watch-handoff[data-state=ready]').waitFor();
  assert.equal(await dialog.locator('[name=notice_id]').inputValue(),'1');
  assert.equal(await dialog.locator('[name=keyword]').inputValue(),'采购合同交期确认');
  assert.equal(await dialog.locator('[name=materials]').inputValue(),'交付安排, 验收清单');
  assert.equal(await dialog.locator('[name=roster]').inputValue(),'');
  assert.match(await dialog.locator('[name=due]').inputValue(),/T17:00$/);
  assert.equal(await dialog.locator('[name=deadline]').inputValue(),await dialog.locator('[name=due]').inputValue());
  assert.equal(await dialog.locator('[name=end]').inputValue(),'','A deadline must not prevent a late reply from being checked');
  const countOnly=dialog.locator('.watch-count-only input');
  assert(await countOnly.evaluate(n=>n.required&&!n.validity.valid));
  await dialog.locator('button[type=submit]').click();
  assert(await dialog.isVisible());
  assert.deepEqual(writes,[]);
  await countOnly.check();
  assert(await dialog.locator('form').evaluate(n=>n.checkValidity()));
  await dialog.locator('[name=roster]').fill('sender@example.test');
  assert(await countOnly.isHidden());
  await dialog.locator('[name=roster]').fill('');
  assert(await countOnly.evaluate(n=>!n.checked&&n.required));
  assert(await dialog.locator('[name=frequency]').isHidden());
  await dialog.locator('.watch-extra summary').click();
  assert(await dialog.locator('[name=frequency]').isVisible());
  await dialog.locator('[data-watch=close]').click();
  assert.equal(await l('#assistant-input').inputValue(),request);
  assert.deepEqual(await page.evaluate(()=>['看看哪些合同已经收齐了','总结这封催收邮件','不需要催收','跟进收集材料怎么做？']
    .map(q=>mailaiWatches.command(q))),[false,false,false,false]);
  let recipients=['sail@example.test'];
  const incoming=async route=>{
    const original=await route.fetch();
    await route.fulfill({json:{...await original.json(),recipients,copies:['finance@example.test']}});
  };
  await page.route('**/api/assistant/tasks/notice/1',incoming);
  const review=async q=>{
    await l('#assistant-input').fill(q);
    await l('#assistant-input').press('Enter');
    await dialog.locator('.watch-handoff[data-state=ready]').waitFor();
    await dialog.locator('.watch-overview').waitFor();
    assert(await dialog.locator('[name=keyword]').isHidden());
    assert.equal(await dialog.locator('[name=roster]').inputValue(),'sail@example.test');
    assert.match(await dialog.locator('.watch-overview').innerText(),/finance@example\.test/);
    await dialog.locator('.watch-edit').click();
    assert(await dialog.locator('[name=keyword]').isVisible());
  };
  await review('下周五前收齐合同，验收表，发票，抄送 finance@example.test');
  assert.equal(await dialog.locator('[name=materials]').inputValue(),'合同, 验收表, 发票');
  await dialog.locator('[data-watch=close]').click();
  await review('Collect contracts and receipts by tomorrow 3:30 PM');
  assert.match(await dialog.locator('[name=due]').inputValue(),/T15:30$/);
  assert.equal(await dialog.locator('[name=materials]').inputValue(),'contracts, receipts');
  await dialog.locator('[data-watch=close]').click();
  for(const q of [
    '帮我收齐交付安排和验收清单，下周五前给我。',
    '下周五前收齐交付安排和验收清单，没齐的帮我拟个催交稿。',
    '帮我盯一下这三家供应商，下周五前收齐交付安排和验收清单。',
    '能帮我下周五前收齐交付安排和验收清单吗？',
    '下周五前收齐交付安排和验收清单，下周四下午三点提醒我。'
  ]){
    await review(q);
    assert.equal(await dialog.locator('[name=materials]').inputValue(),'交付安排, 验收清单',q);
    const deadline=await dialog.locator('[name=deadline]').inputValue(),due=await dialog.locator('[name=due]').inputValue();
    assert.match(deadline,/T17:00$/);
    if(q.includes('下周四')){
      assert.match(due,/T15:00$/);assert(due<deadline);
    }else assert.equal(due,deadline);
    await dialog.locator('[data-watch=close]').click();
  }
  await require('./collection-timing.cjs')(page);
  recipients=['sail@example.test','b@example.test'];
  const collect=async(q,addresses)=>{
    await l('#assistant-input').fill(q);
    await l('#assistant-input').press('Enter');
    await dialog.locator('.watch-handoff[data-state=ready]').waitFor();
    assert.equal(await dialog.locator('[name=roster]').inputValue(),addresses.join('\n'),q);
  };
  const closeReview=()=>dialog.locator('[data-watch=close]').click();
  const consent=dialog.locator('.watch-roster-check input'),start=dialog.locator('[type=submit]');
  await collect('下周五前收齐交付安排和验收清单，排除 B@example.test',['sail@example.test']);
  assert.doesNotMatch(await dialog.locator('.watch-overview').innerText(),/b@example\.test/i);
  assert(await start.isEnabled());
  assert(await consent.isHidden());
  await closeReview();
  await collect('Collect contracts from sail@example.test and b@example.test by tomorrow, excluding b@example.test, cc finance@example.test',['sail@example.test']);
  assert(await start.isEnabled());
  await closeReview();
  await collect('下周五前收齐合同，排除 sail@example.test、b@example.test',[]);
  assert(await countOnly.evaluate(n=>n.required&&!n.checked));
  assert.equal(await dialog.locator('.watch-overview').count(),0);
  await closeReview();
  await collect('下周五前收齐三家供应商的交付安排和验收清单',recipients);
  assert.match(await dialog.locator('.watch-roster-check').innerText(),/3.*2/);
  assert(await start.isDisabled());
  assert(await consent.evaluate(n=>n.required&&!n.checked));
  await consent.check();
  assert(await start.isEnabled());
  await dialog.locator('.watch-edit').click();
  const roster=dialog.locator('[name=roster]');
  await roster.fill('sail@example.test,b@example.test,B@example.test');
  assert(await start.isDisabled(),'A duplicate address cannot complete the roster or retain approval');
  await roster.fill('sail@example.test,b@example.test,c@example.test');
  assert(await consent.isHidden());
  assert(await start.isEnabled());
  await closeReview();
  await collect('Collect contracts from 3 suppliers by tomorrow',recipients);
  assert(await start.isDisabled());
  await closeReview();
  await collect('下周五前收齐合同，排除李明',recipients);
  assert(await start.isDisabled());
  assert.match(await dialog.locator('.watch-roster-check').innerText(),/无法确定|address to exclude is unclear/i);
  await closeReview();
  await page.unroute('**/api/assistant/tasks/notice/1',incoming);
  assert.deepEqual(writes,[]);
  await l('#assistant-new').click();
  assert.equal(await page.evaluate(()=>assistantPinnedScope),null);
  const first=await ask(question);
  const second=await ask('查找采购合同，跟进项目进展');
  await page.unroute('**/api/assistant/ask-stream',scenario);

  await open(second);
  const value=name=>dialog.locator('[name="'+name+'"]').inputValue();
  assert.equal(await value('keyword'),'采购合同');
  assert.equal(await value('skill'),'project');
  assert.equal(await value('start'),'2020-01-01');
  assert.equal(await value('end'),today);
  assert.match(await dialog.locator('.watch-handoff').innerText(),/未沿用.*发件人/);
  const recheck=dialog.locator('.watch-handoff .watch-consent input');
  assert(await recheck.evaluate(n=>n.required&&!n.checked));
  await dialog.locator('button[type=submit]').click();
  assert(await dialog.isVisible());
  assert.deepEqual(writes,[]);
  await recheck.check();
  assert(await dialog.locator('form').evaluate(n=>n.checkValidity()));
  await dialog.locator('[name=keyword]').fill('项目');
  await dialog.locator('.watch-handoff[data-state=ready]').waitFor();
  assert(await recheck.evaluate(n=>n.required&&!n.checked),'Scope changes require a fresh confirmation');
  await dialog.locator('[data-watch=close]').click();

  // A previous turn must not pick up the most recent search.
  await open(first);
  assert.equal(await value('keyword'),'周报');
  assert.equal(await value('skill'),'weekly');
  assert.equal(await value('start'),today);
  assert.equal(await value('end'),'');
  assert.equal(await value('roster'),'');
  assert.equal(await value('frequency'),'');
  const summary=dialog.locator('.watch-handoff [role=status]');
  assert.match(await summary.innerText(),/收件箱匹配 1 封.*本轮邮件匹配 1\/1 封/);
  await dialog.locator('.watch-handoff summary').click();
  assert.match(await dialog.locator('.watch-handoff details').innerText(),/项目周报与下周安排/);
  assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
  await dialog.locator('[name=keyword]').fill('没有这样的周报');
  await summary.filter({hasText:'本轮邮件匹配 0/1 封'}).waitFor();
  assert.match(await summary.innerText(),/收件箱匹配 0 封/);
  await dialog.locator('[data-watch=close]').click();
  assert.deepEqual(writes,[]);

  const save=first.locator('[data-turn-save]');
  const response=page.waitForResponse(r=>r.url().endsWith('/outcomes/save-table'));
  await save.click();
  const saved=await (await response).json();
  assert(saved.mid);
  await first.locator('[data-turn-save].is-done').waitFor();
  // Add a newer version so blindly opening the head of the family cannot pass.
  await page.evaluate(mid=>api('/api/assistant/tasks/outcomes/save-table',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'后续版本',markdown:'不同版本的内容',parent_mid:mid})}),saved.mid);
  await save.click();
  await reader.waitFor();
  assert.equal(await reader.locator('[data-version]').inputValue(),'1');
  assert.match(await reader.locator('h3').first().innerText(),/本周进展与下周安排/);
  const compose=async()=>{
    await reader.locator('.result-more summary').click();
    await reader.locator('[data-outcome=compose]').click();
  };
  const excerpt=route=>route.fulfill({json:{excerpt:true,text:'仅为节选'}});
  await page.route('**/api/assistant/tasks/outcomes/preview?*',excerpt);
  await compose();
  const warning=l('.mailai-question[open]');
  await warning.waitFor();
  assert.match(await warning.innerText(),/节选/);
  await warning.locator('[data-cancel]').click();
  await warning.waitFor({state:'detached'});
  assert(!await page.evaluate(()=>document.body.classList.contains('compose-open')));
  await page.unroute('**/api/assistant/tasks/outcomes/preview?*',excerpt);
  await compose();
  await l('#compose-message').waitFor();
  assert.equal(await l('#compose-subject').inputValue(),saved.title);
  assert.equal(await l('#compose-message').innerText(),answer.replace(' [email_id:2]',''));
  assert.equal(await l('#compose-message img').count(),0);
  assert.equal(await page.evaluate(()=>window.unsafeHandoff),undefined);
  assert.equal(await l('#compose-to').inputValue(),'');
  assert.equal(await l('#compose-bcc').inputValue(),'');
  assert(await l('#assistant-prepared-note').isVisible());
  assert(await page.evaluate(()=>draftSession.accountId===activeMailAccount().id));
  assert.deepEqual(writes,[]);
  page.off('request',observe);
};
