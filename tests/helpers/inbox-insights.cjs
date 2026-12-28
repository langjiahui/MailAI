// Use a real reader/composer, with synthetic message text and a controlled model.
const assert = require('node:assert/strict');
module.exports=async function checkInlineReply(page) {
  const endpoint='**/api/mail/compose/assist';
  const seen=[];
  let sent=0;
  const draft='收到，我会核对 2027年1月4日 的安排和 600元 的费用。';
  await page.route('**/api/mail/send',route=>{sent++;return route.abort()});
  await page.route(endpoint,route=>{
    seen.push(route.request().postDataJSON());
    return route.fulfill({json:{content:draft,checks:[
      {text:'2027年1月4日',found_in_reference:true},{text:'600元',found_in_reference:false}
    ]}});
  });
  const control=key=>page.locator('[data-inline="'+key+'"]');
  const open=async size=>{
    await page.evaluate(size=>{
      const owner=activeMailAccount().id;
      _systemConfig.model={..._systemConfig.model,available:true,verified:true};
      const row={...selectedEmailDetail,status:'inbox',direction:'incoming',pending_action:null,
        verdict:'clean',score:0,has_rich_body:false,_account_id:owner,is_local_archive:false,
        recommended_status:'inbox',body_text:'请周五前确认。\n'+'参考内容。\n'.repeat(size)+'截止日期 2027年1月4日'};
      const trigger=document.querySelector('[data-reading-action="ask"]');
      if (!mailaiInbox.inline(row,owner,trigger)) throw Error('Expected an inline answer');
    },size);
  };
  await open(6300);
  await control('draft').click();
  const editor=page.locator('.inbox-reference');
  assert.ok((await editor.inputValue()).endsWith('2027年1月4日'));
  assert.equal(seen.length,0,'Never auto-submit a shortened reference');
  await editor.fill('请只核对 2027年1月4日');
  await control('draft').click();
  await control('apply').waitFor();
  assert.equal(seen[0].original_text,'请只核对 2027年1月4日');
  assert.equal(seen[0].inline_reply,true);
  await page.evaluate(()=>setI18nLanguage('en'));
  assert.match(await page.locator('.inbox-checks summary').innerText(),/Not in the reference.*600元/);
  await control('more').click();
  assert.ok((await page.locator('#assistant-input').inputValue()).includes(draft));
  assert.equal(await page.locator('#assistant-scope').inputValue(),'selected');
  await page.evaluate(()=>{closeAssistant();setI18nLanguage('zh-CN')});
  await open(2800);
  await control('draft').click();
  await control('apply').waitFor();
  assert.ok(seen[1].original_text.length>12000 && seen[1].original_text.endsWith('2027年1月4日'));
  await control('apply').click();
  await page.locator('#inline-compose-checks summary').waitFor();
  assert.match(await page.locator('#inline-compose-checks summary').innerText(),/600元/);
  assert.equal(await page.evaluate(()=>composeMessageElement().textContent),draft);
  assert.equal(seen.length,2);
  assert.equal(sent,0);
};
