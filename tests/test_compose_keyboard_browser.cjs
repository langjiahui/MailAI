// Isolated preview fixture only.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({headless:true,channel:'chrome'});
 try {
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  await page.goto('http://127.0.0.1:18795');await page.locator('.email-item').first().waitFor();
  assert(await page.evaluate(()=>_systemConfig.accounts.every(a=>a.user.endsWith('@example.test'))));
  await page.locator('#btn-compose').click();
  await page.evaluate(()=>toggleComposeAiPanel(true));
  await page.evaluate(()=>{
    document.getElementById('compose-cc').value='copy@example.test';
    document.getElementById('compose-bcc').value='"Lee, Kim" <private@example.test>；other@example.test';
    composeAttachments=[{filename:'采购 <清单>.pdf'},{filename:'<img src=x>.csv'}];
  });
  await page.evaluate(()=>openComposePreview());
  assert.equal(await page.evaluate(()=>document.activeElement.matches('#compose-preview-modal [data-close-compose-preview]')),true);
  const privateCheck=page.locator('#compose-preview-private');
  assert.equal(await page.locator('#compose-preview-cc').innerText(),'copy@example.test');
  assert.deepEqual(await page.locator('#compose-preview-files span').allTextContents(),['采购 <清单>.pdf','<img src=x>.csv']);
  assert.equal(await page.locator('#compose-preview-files img').count(),0);
  assert.equal(await page.locator('#compose-preview-bcc-count').innerText(),'密送 2 人');
  assert.equal(await page.locator('#compose-preview-bcc').isVisible(),false);
  await privateCheck.locator('summary').focus();
  await page.keyboard.press('Enter');
  assert.match(await page.locator('#compose-preview-bcc').innerText(),/private@example.test/);
  assert.doesNotMatch(await page.locator('#compose-preview-frame').getAttribute('srcdoc'),/private@example.test/);
  assert.doesNotMatch(await page.locator('.compose-preview-meta').innerText(),/private@example.test/);
  await page.evaluate(()=>setI18nLanguage('en'));
  assert.equal(await page.locator('#compose-preview-bcc-count').innerText(),'Bcc (2)');
  assert.equal(await page.locator('#compose-preview-file-count').innerText(),'Files (2)');
  await page.evaluate(()=>setI18nLanguage('zh-CN'));
  await page.keyboard.press('Escape');
  await page.locator('#compose-preview-modal').waitFor({state:'hidden'});
  assert.equal(await page.locator('#compose-preview-bcc').textContent(),'');
  await page.evaluate(()=>{
    document.getElementById('compose-cc').value='';
    document.getElementById('compose-bcc').value='';
    composeAttachments=[];
    openComposePreview();
  });
  assert.equal(await privateCheck.isVisible(),false);
  assert.equal(await page.locator('#compose-preview-files').isVisible(),false);
  assert.equal(await page.locator('#compose-preview-cc').isVisible(),false);
  await page.keyboard.press('Escape');
  assert(await page.locator('#compose-preview-modal').evaluate(async el=>{
    await new Promise(requestAnimationFrame);
    return !el.getClientRects().length;
  }),'A closing preview must not reappear over the restored draft');
  await page.locator('#compose-preview-modal').waitFor({state:'hidden'});
  assert.equal(await page.locator('#compose-ai-panel').isVisible(),true);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'btn-compose-preview');
  await page.keyboard.press('Escape');
  await page.locator('#compose-ai-panel').waitFor({state:'hidden'});
  assert.equal(await page.locator('#compose-modal').isVisible(),true);
  await page.route('**/api/mail/preflight', route => route.fulfill({json:{issues:
    Array.from({length:12}, () => ({level:'danger',message:'测试提醒',reason:'仅验证布局和取消'}))}}), {times:1});
  await page.evaluate(()=>runMailPreflight(draftPayload()));
  for (const [width,height,zoom,split] of [[1920,900,1,true],[1366,768,1,true],[1024,640,1.25,false],[600,720,1.25,false]]) {
    await page.setViewportSize({width,height});
    const fit=await page.evaluate(async ({zoom,split})=>{
      document.body.style.zoom=zoom;
      document.documentElement.style.setProperty('--fz',zoom);
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const card=document.querySelector('#compose-modal .compose-card');
      const dialog=document.querySelector('#compose-preflight .preflight-dialog');
      const box=dialog.getBoundingClientRect();
      const list=dialog.querySelector('.preflight-list');
      const actions=dialog.querySelector('.preflight-decision').getBoundingClientRect();
      return card.inert && (split ? card.getBoundingClientRect().right<=box.left+1 : getComputedStyle(card).visibility==='hidden')
        && box.left>=0 && box.right<=innerWidth+1 && actions.bottom<=innerHeight+1 && actions.top>=box.top
        && list.clientHeight>50 && list.scrollHeight>list.clientHeight && list.scrollWidth<=list.clientWidth+1;
    },{zoom,split});
    assert(fit,'Preflight at '+[width,height,zoom]);
  }
  await page.keyboard.press('Escape');
  await page.locator('#compose-preflight').waitFor({state:'hidden'});
  assert(await page.locator('.compose-card').evaluate(card=>!card.inert));
  await page.evaluate(()=>{document.body.style.zoom='1';document.documentElement.style.setProperty('--fz','1');});
  await page.setViewportSize({width:1366,height:768});
  await page.evaluate(()=>{
    document.body.style.zoom='1.25';
    document.documentElement.style.setProperty('--fz','1.25');
    document.querySelector('.compose-extra-recipients').open=true;
    document.getElementById('compose-bcc').value='private@example.test';
    const body=composeMessageElement();
    body.textContent='请核对交期。';
    body.focus();
    getSelection().collapse(body.firstChild,2);
    rememberComposeSelection();
  });
  await page.locator('#btn-compose-preview').click();
  await page.locator('#compose-preview-modal footer>button').click();
  assert.deepEqual(await page.evaluate(()=>[document.activeElement.id,getSelection().anchorOffset,composeMessageText()]),
    ['compose-message',2,'请核对交期。']);
  await page.evaluate(()=>{
    document.body.style.zoom='1';
    document.documentElement.style.setProperty('--fz','1');
    document.getElementById('compose-bcc').value='';
    document.querySelector('.compose-extra-recipients').open=false;
    composeMessageElement().replaceChildren();
  });
  await page.setViewportSize({width:1440,height:1000});
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#compose-modal').isVisible(),true);
  await page.locator('#compose-subject').fill('键盘验证草稿');
  await page.evaluate(()=>queueDraftSave());
  assert.match(await page.locator('#draft-state').innerText(),/等待保存/);
  await page.evaluate(()=>setI18nLanguage('en'));
  assert.match(await page.locator('#draft-state').innerText(),/Waiting to save/);
  await page.evaluate(()=>setI18nLanguage('zh-CN'));
  await page.evaluate(()=>saveCurrentDraft({force:true}));
  assert.match(await page.locator('#draft-state').innerText(),/已存/);
  await page.locator('#btn-save-draft').click();
  await page.waitForFunction(()=>!document.body.classList.contains('compose-open'));
  assert.equal(await page.evaluate(()=>document.activeElement.id),'btn-compose');
  console.log('Compose Escape layering, preview focus, saved status and return focus passed');
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
