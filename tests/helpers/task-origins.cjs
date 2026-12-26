/* From a persisted answer and its source, reach the same current account-local task. */
const assert = require('node:assert/strict');
module.exports=async(page,{account,conversation,mid})=>{
  assert(mid>0 && conversation>0);
  await page.reload();
  await page.locator('#app-preloader').waitFor({state:'hidden'});
  await page.locator('#email-list .email-item').first().waitFor();
  await page.evaluate(id=>openAccountMailbox(id,'inbox'),account);
  const row=page.locator('#email-list .email-item').first();
  const mail=Number(await row.getAttribute('data-id'));
  const task=await page.evaluate(async({mid,mail})=>{
    const spec={skill:'collection',start:'2020-01-01',keyword:'项目周报',roster:'missing@example.test',
      origin_mid:mid,origin_mail_id:mail};
    return api('/api/assistant/tasks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(spec)});
  },{mid,mail});
  const summary=await page.evaluate(async id=>(await api('/api/assistant/tasks/links')).find(r=>r.id===id),task.id);
  assert.equal(summary.answer,mid);
  assert.equal(summary.mail_id,mail);
  assert(!JSON.stringify(summary).includes('@example.test'));
  await row.click();
  const selector='.watch-links [data-task-id="'+task.id+'"]';
  const link=page.locator('#reading-content '+selector);
  await link.click();
  await page.locator('#agent-tasks [data-watch=pause]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#agent-tasks').waitFor({state:'hidden'});
  await page.evaluate(async id=>{
    openAssistant();
    await loadAssistantConversation(id);
  },conversation);
  const original=page.locator('#assistant-messages [data-message-id="'+mid+'"] '+selector);
  await original.waitFor();
  assert.equal(await original.innerText(),await link.innerText());
  assert.equal(await page.locator('#assistant-messages '+selector).count(),1);
};
