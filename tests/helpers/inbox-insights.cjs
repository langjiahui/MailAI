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

// Exercise the same rendered iframe and the real toolbar as an opened MIME mail.
module.exports.checkHtml = async function checkHtml(page) {
  const saved=await page.evaluateHandle(()=>selectedEmailDetail);
  const open=async html=>{
    await page.evaluate(html=>{
      selectedEmailDetail={...selectedEmailDetail,has_rich_body:true,body_text:'备选正文',body_html:html};
      renderReadingPane(selectedEmailDetail);
    },html);
    await page.locator('#reading-content [data-reading-action=ask]').click();
    await page.locator('.inbox-answer').waitFor();
  };
  const control=key=>page.locator('.inbox-answer [data-inline="'+key+'"]');
  const endpoint='**/api/mail/compose/assist',requests=[];
  const handler=route=>{
    requests.push(route.request().postDataJSON());
    return route.fulfill({json:{content:'已收到排期。',checks:[]}});
  };
  await page.route(endpoint,handler);
  await open('<p style="display:none">隐藏内容</p><p>请在<strong>周五前</strong><a href="https://example.test/">反馈项目排期</a>。</p><table><tr><td>验收清单</td></tr></table>');
  assert.equal(await page.locator('.inbox-answer .companion-art').count(),0,'Never clone the pet');
  assert.equal(await page.locator('[data-inline-visit]').count(),0,'Reduced motion keeps the pet at home');
  const closeBox=await control('close').boundingBox(),lastAction=await control('more').boundingBox();
  const gap=closeBox.x-lastAction.x-lastAction.width;
  assert.ok(gap>=0 && gap<=24,'Keep the close button alongside a short answer on wide screens');
  await control('source').click();
  assert.equal(await control('source').getAttribute('aria-pressed'),'true');
  assert.equal(await page.evaluate(()=>{
    const doc=document.querySelector('#rich-email-body iframe').contentDocument;
    return doc.defaultView.CSS.highlights?.get('mailai-inline')?.values().next().value?.toString()||doc.getSelection().toString();
  }),'请在周五前反馈项目排期');
  await page.keyboard.press('Escape');
  assert.equal(await control('source').getAttribute('aria-pressed'),'false');
  assert.equal(requests.length,0);
  await control('draft').click();
  await control('apply').waitFor();
  assert.equal(requests.length,1);
  assert.match(requests[0].original_text,/请在周五前反馈项目排期。\s*验收清单/);
  assert.doesNotMatch(requests[0].original_text,/隐藏内容|备选正文|example\.test|<[^>]+>/);
  await control('close').click();
  await open('<p>第一阶段已经完成。测试环境部署完成。</p>');
  await control('points').click();
  assert.deepEqual(await page.locator('.inbox-points li').allTextContents(),['第一阶段已经完成。','测试环境部署完成。']);
  assert.equal(requests.length,1,'Local excerpts do not call the model');
  await control('close').click();
  await open('<p><img alt="海报"></p>');
  assert.equal(await control('draft').count(),0,'Image-only HTML never uses the alternative part');
  await control('close').click();
  await page.unroute(endpoint,handler);

  // Inspect the actual flight in the click task, independent of frame rate.
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.waitForFunction(()=>!mailaiMotion.reduce());
  const home=await page.locator('#assistant-orb').boundingBox();
  assert.ok(await page.evaluate(()=>{
    document.querySelector('#reading-content [data-reading-action=ask]').click();
    const orb=document.getElementById('assistant-orb');
    return orb.getAnimations().some(a=>a.id==='mailai-answer-hop');
  }));
  await page.waitForFunction(()=>{
    const orb=document.getElementById('assistant-orb').getBoundingClientRect();
    const seat=document.querySelector('.inbox-answer-icon[data-occupied]')?.getBoundingClientRect();
    return seat && Math.abs(orb.x-seat.x)<2 && Math.abs(orb.y+orb.height/2-seat.y-seat.height/2)<2;
  });
  assert.equal(await page.locator('.inbox-answer .companion-art').count(),0);
  await page.evaluate(row=>{selectedEmailDetail=row;renderReadingPane(row);},saved);
  await page.waitForFunction(home=>{
    const orb=document.getElementById('assistant-orb').getBoundingClientRect();
    return !document.querySelector('[data-inline-visit]') && Math.abs(orb.x-home.x)<2 && Math.abs(orb.y-home.y)<2;
  },home);
  await page.emulateMedia({reducedMotion:'reduce'});
  await saved.dispose();
};

// A quote follows its own draft and a deliberate retry, never a later turn.
module.exports.checkQuote=async function checkQuote(page,sent){
  const before=sent.length,raw='采购合同交期尚未确认，请在周五前反馈项目排期';
  const field=page.locator('#assistant-input'),quote=page.locator('#assistant-quote');
  const toggle=quote.locator('[data-quote-toggle]');
  const open=async()=>{
    await page.evaluate(()=>closeAssistant());
    await page.locator('#assistant-panel').waitFor({state:'hidden'});
    await page.locator('#reading-content [data-reading-action=ask]').click();
    await page.locator('.inbox-answer [data-inline=more]').click();
    await quote.waitFor();
  };
  await page.evaluate(async()=>{
    await selectEmail(1);
    selectedEmailDetail={...selectedEmailDetail,has_rich_body:true,body_text:'另一份纯文本',
      body_html:'<p hidden>预览文字</p><p>采购合同交期尚未确认，请在<strong>周五前</strong>反馈项目排期。</p>'};
    renderReadingPane(selectedEmailDetail);
  });
  await open();
  assert.ok((await field.inputValue()).length && !(await field.inputValue()).includes('周五'));
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  await toggle.press('Enter');
  assert.equal(await toggle.innerText(),raw);
  await toggle.press('Escape');
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  const question='请帮我整理交付安排。';
  await field.fill(question);
  await quote.locator('[data-quote-remove]').click();
  assert(await quote.isHidden());
  assert(await field.evaluate(n=>n===document.activeElement));
  assert.equal(await field.inputValue(),question);
  await open();
  assert.equal(await field.inputValue(),question);
  await page.waitForFunction(()=>assistantMail.items().length>0);
  await page.locator('[data-mail-pin]').click();
  await page.evaluate(()=>{assistantMail.select(0,false);return selectEmail(2)});
  await page.locator('#assistant-mail-context > [data-mail-switch]').click();
  assert(await quote.isHidden());
  await page.locator('.assistant-draft-notice button').click();
  await quote.waitFor();
  assert.equal(await field.inputValue(),question);
  assert.equal(sent.length,before);
  await page.route('**/api/assistant/ask-stream',route=>route.fulfill({
    status:409,headers:{'X-MailAI-Error':'quote-scope'},json:{detail:'Quote scope'}
  }),{times:1});
  await field.press('Enter');
  await page.waitForFunction(()=>!assistantController);
  assert(await quote.isVisible());
  assert.equal(await field.inputValue(),question,'A scope conflict must leave the question editable');
  assert.equal(sent.length,before);
  let failed;
  await page.route('**/api/assistant/ask-stream',route=>{
    failed=route.request().postDataJSON();
    return route.fulfill({status:503,json:{detail:'Retry fixture'}});
  },{times:1});
  await field.press('Enter');
  await page.waitForFunction(()=>!assistantController && !document.getElementById('assistant-retry').classList.contains('hidden'));
  assert(await quote.isHidden());
  assert.equal(failed.question,question);
  assert.deepEqual(failed.mail_quote,{email_id:1,text:raw});
  assert.deepEqual(failed.mail_context.excluded,[0]);
  await page.evaluate(()=>document.getElementById('assistant-retry').click());
  await page.waitForFunction(()=>!assistantController);
  assert.equal(sent.length,before+1);
  assert.deepEqual(sent.at(-1).mail_quote,failed.mail_quote);
  await page.locator('#assistant-messages [data-turn-retry]').last().click();
  await page.waitForFunction(()=>!assistantController);
  assert.equal(sent.length,before+2);
  assert.deepEqual(sent.at(-1).mail_quote,failed.mail_quote,'Regenerate uses the source of that answer');
  await field.fill('按时间排序。');
  await field.press('Enter');
  await page.waitForFunction(()=>!assistantController);
  assert.equal(sent.length,before+3);
  assert.equal(sent.at(-1).mail_quote,undefined);
  assert(!JSON.stringify(sent.at(-1).history).includes(raw));
};
