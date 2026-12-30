// Run in the existing synthetic whole-mail fixture with the model request intercepted.
const assert=require('node:assert/strict');
module.exports=async function checkUnsentQuestions(p,sent){
  const input=p.locator('#assistant-input'),notice=p.locator('.assistant-draft-notice');
  const account=()=>p.evaluate(()=>activeMailAccount().id);
  const toggle=()=>p.evaluate(()=>activateMailAccount(_systemConfig.accounts.find(a=>!a.active).id,{quiet:true}));
  const ready=()=>p.waitForFunction(()=>document.querySelector('.assistant-draft-notice').hidden);
  const askMail=async id=>{
    await p.evaluate(async id=>{await selectEmail(id);openAssistantForEmail(selectedEmailDetail);},id);
    await p.waitForFunction(id=>assistantMail.id()===id&&assistantMail.items().length===selectedEmailDetail.attachments.length,id);
  };
  const initial=await account();
  await askMail(1);
  const original=await p.evaluate(async()=>{
    const mail=await api('/api/emails/1/assistant-context');
    assistantMail.select(0,false);
    return {...mail,pinned:true,excluded:[0]};
  });
  await input.fill('帮我回复交期');
  await p.locator('[data-mail-pin]').click();
  await p.evaluate(()=>selectEmail(2));
  const change=p.locator('#assistant-mail-context > [data-mail-switch]');
  await change.waitFor();
  assert.match(await change.innerText(),/改问这封/);
  const beforeFill=sent.length;
  await p.evaluate(()=>askAssistant('填写附件回复邮件'));
  assert.equal(sent.length,beforeFill,'A pinned attachment request cannot move to a different message without confirmation');
  assert.equal(await input.inputValue(),'帮我回复交期');
  await change.click();
  assert.equal(await input.inputValue(),'','A new mail must not inherit the other question');
  assert.equal(await p.evaluate(()=>assistantMail.id()),2);
  await notice.locator('button').click();
  await ready();
  assert.equal(await input.inputValue(),'帮我回复交期');
  await toggle();
  assert.notEqual(await account(),initial);
  assert.equal(await input.inputValue(),'');
  assert(await notice.isHidden());
  await toggle();await ready();
  assert.equal(await account(),initial);
  assert.equal(await input.inputValue(),'帮我回复交期');
  assert.deepEqual(await p.evaluate(()=>assistantMail.snapshot()),{email_id:1,pinned:true,excluded:[0]});
  assert(await input.evaluate(i=>i.clientHeight+1>=i.scrollHeight||getComputedStyle(i).overflowY==='auto'));
  await input.press('Enter');await p.waitForFunction(()=>!assistantController);
  assert.deepEqual(sent.at(-1).email_ids,[1]);
  assert.deepEqual(sent.at(-1).mail_context.excluded,[0]);
  const priorSent=sent.length;
  await p.route('**/api/assistant/conversations/901',r=>r.fulfill({json:{
    messages:[{role:'user',content:'核对日期'},{role:'assistant',content:'请核对安排'}],
    mail_context:original,attachments:[]
  }}));
  await p.evaluate(()=>loadAssistantConversation(901));
  await input.fill('继续讨论');
  await p.locator('#assistant-new').click();
  assert.equal(await input.inputValue(),'');
  await p.evaluate(()=>loadAssistantConversation(901));
  await ready();
  assert.equal(await input.inputValue(),'继续讨论');
  await toggle();await toggle();await ready();
  assert.deepEqual(await p.evaluate(()=>[assistantConversationId,assistantHistory.length,assistantPinnedScope]),[901,2,[1]]);
  assert.deepEqual(await p.evaluate(()=>assistantMail.snapshot().excluded),[0]);
  await toggle();
  await p.route('**/api/emails/1/assistant-context',r=>r.fulfill({status:404,json:{detail:'unavailable'}}),{times:1});
  await toggle();
  await notice.locator('button').waitFor();
  assert.equal(await input.inputValue(),'继续讨论');
  await input.press('Enter');
  assert.equal(sent.length,priorSent,'Unavailable sources must not widen the question');
  await notice.locator('button').click();
  await p.locator('[data-assistant-scope=filtered]').click();
  await ready();
  assert.equal(await input.inputValue(),'继续讨论');
  await toggle();await toggle();await ready();
  assert.equal(await p.locator('#assistant-scope').inputValue(),'filtered');
  await p.evaluate(()=>{
    const first=[...document.querySelectorAll('#email-list .email-item')]
      .find(row=>!row.dataset.accountId||row.dataset.accountId===activeMailAccount().id);
    const old=first.dataset.id;
    first.dataset.id='999999';
    document.getElementById('assistant-form').requestSubmit();
    first.dataset.id=old;
  });
  await notice.locator('button').waitFor();
  assert.equal(sent.length,priorSent,'Changing the list must not silently change the filtered draft');
  await notice.locator('button').click();
  await p.locator('[data-assistant-scope=account]').click();
  await ready();
  await toggle();await toggle();await ready();
  assert.equal(await p.locator('#assistant-scope').inputValue(),'account');
  assert.equal(await input.inputValue(),'继续讨论');
  await input.fill('');
};
