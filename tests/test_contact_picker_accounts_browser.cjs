// Only tests/workspace_preview.py: temporary accounts, no real mail sent.
const browserType=require('playwright')[process.env.MAILAI_BROWSER||'chromium'],assert=require('node:assert/strict');
(async()=>{
  const browser=await browserType.launch({headless:true}),page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
  const waitContacts=()=>page.waitForFunction(()=>document.querySelectorAll('.contact-center-item').length>0);
  const book=field=>page.locator(`[data-contact-target="compose-${field}"]`);
  const picker=page.locator('#compose-modal > #contact-center .contact-center-card');
  const to=page.locator('#compose-to'),search=page.locator('#contact-center-search');
  const colleague=page.locator('[data-contact-pick="colleague@example.test"]');
  try{
    await page.goto(process.env.MAILAI_PREVIEW_URL||'http://127.0.0.1:18795/');await page.locator('#app-preloader').waitFor({state:'detached'});await page.waitForFunction(()=>_systemConfig?.accounts?.length===2);
    const accounts=await page.evaluate(()=>_systemConfig.accounts);assert.ok(accounts.every(a=>a.user.endsWith('@example.test')));
    const a=await page.evaluate(()=>activeMailAccount().id),b=accounts.find(x=>x.id!==a).id;
    await page.evaluate(async({a,b})=>{
      for(const [accountId,name] of [[a,'甲方联系人'],[b,'乙方联系人']]) await api('/api/mail/contacts',{accountId,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'colleague@example.test',name})});
      await api('/api/mail/contacts',{accountId:b,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'second@example.test',name:'第二位'})});
      await openCompose({account_id:b,to_addr:'colleague@example.test, 未完成输入'});
      await openContactCenter('compose-to');
    },{a,b});await waitContacts();
    assert.ok((await page.locator('#contact-center-description').innerText()).includes(accounts.find(x=>x.id===b).user));
    assert.ok((await page.locator('#contact-center-list').innerText()).includes('乙方联系人'));
    assert.ok(!(await page.locator('#contact-center-list').innerText()).includes('甲方联系人'));
    assert.equal(await colleague.getAttribute('aria-pressed'),'true');
    await colleague.click();
    assert.equal(await to.inputValue(),'未完成输入');
    await page.locator('[data-contact-pick="second@example.test"]').click();
    assert.match(await to.inputValue(),/第二位 <second@example\.test>/);
    // During the debounce the previous list must not accept a quick arrow/Enter
    // or a select-all intended for the new search.
    assert(await search.evaluate(input=>{
      input.focus();input.value='colleague';
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
      return input===document.activeElement && document.getElementById('contact-center-list').inert &&
        document.getElementById('group-select-all').disabled;
    }));
    await page.waitForFunction(()=>contactCenterItems.length===1 && contactCenterItems[0].email==='colleague@example.test' && !document.querySelector('[data-contact-pick="second@example.test"]'));
    await page.locator('#btn-apply-contacts').click();
    const recipients=await to.inputValue();
    assert.ok(!recipients.includes('colleague@example.test'));
    assert.ok(recipients.includes('第二位 <second@example.test>') && recipients.includes('未完成输入'));
    console.log('PASS 发件账号通讯录一致、跨搜索保留姓名、取消勾选移除、未完成手输保留');
    await book('to').click();await waitContacts();
    await page.locator('[data-contact-pick="second@example.test"]').click();
    assert.equal(await to.inputValue(),'未完成输入');
    assert.ok(await page.locator('#btn-apply-contacts').isEnabled());
    await page.locator('#btn-apply-contacts').click();
    assert.equal(await to.inputValue(),'未完成输入');
    console.log('PASS 全部取消立即同步，返回后不残留实际收件人');

    await book('to').click();await waitContacts();
    await to.fill('手输 <COLLEAGUE@example.test>, 未完成输入');
    assert.equal(await colleague.getAttribute('aria-pressed'),'true');
    await page.locator('#compose-subject').focus();
    await page.locator('.productivity-recipient-list [data-recipient-index]').filter({hasText:'colleague@example.test'}).click();
    assert.equal(await colleague.getAttribute('aria-pressed'),'false');
    assert.equal(await to.inputValue(),'未完成输入');
    await search.fill('colleague');
    await page.locator('[data-contact-pick="second@example.test"]').waitFor({state:'detached'});
    await search.press('ArrowDown');
    assert(await colleague.evaluate(el=>el===document.activeElement));
    await page.keyboard.press('Space');
    assert.match(await to.inputValue(),/乙方联系人 <colleague@example\.test>/);
    await page.keyboard.press('Enter');
    assert.equal(await to.inputValue(),'未完成输入');
    assert(await colleague.evaluate(el=>el===document.activeElement));
    await page.locator('[data-picker-target="compose-cc"]').click();
    assert.equal(await search.inputValue(),'colleague');
    assert.equal(await book('cc').getAttribute('aria-expanded'),'true');
    await page.locator('[data-contact-email="colleague@example.test"] .contact-center-main').click();
    assert.match(await page.locator('#compose-cc').inputValue(),/乙方联系人 <colleague@example\.test>/);
    await book('bcc').click();
    assert.equal(await search.inputValue(),'colleague');
    assert.equal(await colleague.getAttribute('aria-pressed'),'false');
    await page.locator('#group-select-all').click();
    await page.locator('#group-select-all').click();
    assert.equal(await page.locator('#compose-bcc').inputValue(),'乙方联系人 <colleague@example.test>');
    assert.equal(await to.inputValue(),'未完成输入');
    console.log('PASS 手输与删除地址标签同步，切换抄送和密送保留搜索且分别写入');

    for(const [width,height,zoom,split] of [[1366,700,1,true],[1000,560,1,true],[840,620,1,false],[1120,720,1.25,false],[1366,768,1.25,true],[1440,900,1,true]]) {
      await page.setViewportSize({width,height});
      await page.evaluate(z=>{document.body.style.zoom=z;document.documentElement.style.setProperty('--fz',z);},zoom);
      const card=page.locator('#compose-modal > .compose-card');
      await card.waitFor({state:split?'visible':'hidden'});
      const bounds=await picker.boundingBox();
      assert(bounds && bounds.x>=-1 && bounds.x+bounds.width<=width+1 && bounds.y+bounds.height<=height+1);
      if(split) {
        const draft=await card.boundingBox();
        assert(draft.x>=-1 && draft.y>=-1 && draft.y+draft.height<=height+1,'放大字号后写信区仍在窗口内');
        assert(draft.x+draft.width<=bounds.x+1,'通讯录应在写信区右侧');
        await page.waitForFunction(()=>{
          const block=document.querySelector('.compose-addresses').getBoundingClientRect();
          const target=document.querySelector('#compose-bcc').getBoundingClientRect();
          return target.top>=block.top-1 && target.bottom<=block.bottom+1;
        });
      }
      assert.equal(await search.inputValue(),'colleague');
      assert.equal(await colleague.getAttribute('aria-pressed'),'true');
      await page.locator('#btn-apply-contacts').click({trial:true});
    }
    await search.focus();await page.keyboard.press('Escape');
    await picker.waitFor({state:'hidden'});
    assert(await book('bcc').evaluate(el=>el===document.activeElement));
    assert.equal(await page.locator('#compose-bcc').inputValue(),'乙方联系人 <colleague@example.test>');
    console.log('PASS 窄屏与字号切换保留状态，Esc 仅收起侧栏并归焦');

    // A's address book remains A's even when a B compose window is open.
    await page.evaluate(()=>openContactCenter());await waitContacts();
    assert.ok((await page.locator('#contact-center-list').innerText()).includes('甲方联系人'));
    await page.locator('[data-contact-edit="colleague@example.test"]').click();
    // An editor must not be clipped by the compact contact list underneath it.
    for (const width of [1440,390]) {
      await page.setViewportSize({width,height:900});
      for (const selector of ['#contact-editor-title','#contact-form button[type="submit"]']) {
        assert.ok(await page.locator(selector).evaluate(el=>{
          const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
          return r.top>=0 && r.bottom<=innerHeight && (hit===el || el.contains(hit));
        }),`${selector} must be visible and reachable at ${width}px`);
      }
    }
    await page.setViewportSize({width:1440,height:900});
    await page.locator('#contact-name').fill('甲方更新');
    await page.locator('#contact-form [type="submit"]').click();
    await page.waitForFunction(()=>document.getElementById('contact-editor').classList.contains('hidden'));
    const names=await page.evaluate(async({a,b})=>Promise.all([a,b].map(accountId=>api('/api/mail/contacts?q=colleague',{accountId}))),{a,b});
    assert.equal(names[0][0].name,'甲方更新');assert.equal(names[1][0].name,'乙方联系人');
    console.log('PASS 浏览账号与发件账号不同时，编辑联系人仍写入其所属账号');
    await page.locator('#btn-close-contacts').click();
    await page.evaluate(()=>openContactCenter('compose-cc'));await waitContacts();
    await page.locator('[data-tag-menu]>summary').click();await page.locator('[data-tag-manage]').click();
    assert(await picker.locator('#contact-tags-dialog[open]:not(:modal)').isVisible());
    await page.locator('[data-new-tag]').fill('乙方标签');
    await page.locator('#contact-tags-dialog [type="submit"]').click();
    await page.locator('#contact-tags-dialog').waitFor({state:'hidden'});
    const tags=await page.evaluate(async({a,b})=>Promise.all([a,b].map(accountId=>api('/api/mail/contact-tags',{accountId}))),{a,b});
    assert.ok(!tags[0].tags.some(t=>t.name==='乙方标签'));assert.ok(tags[1].tags.some(t=>t.name==='乙方标签'));
    await page.locator('#compose-from').selectOption(a);
    await page.waitForFunction(id=>composeAccountId===id && !draftSession.switching,a);
    assert(await picker.isHidden());
    await book('to').click();await waitContacts();
    assert.match(await picker.innerText(),/甲方更新/);
    assert.doesNotMatch(await picker.innerText(),/乙方联系人/);
    await page.locator('#btn-close-contacts').click();
    assert(await book('to').evaluate(el=>el===document.activeElement));
    console.log('PASS 切换发件账号收起旧通讯录，重新打开显示新账号联系人');
    await page.evaluate(async b=>{closeContactCenter();await openAccountMailbox(b,'inbox');await openContactCenter();},b);
    await page.locator('[data-tag-menu]>summary').click();
    await page.locator('[data-bulk-toggle]').click();
    await page.locator('[data-tag-contact="colleague@example.test"]').check();
    await page.locator('[data-bulk-apply]').click();
    await page.locator('[data-member-tag]').selectOption('乙方标签');
    await page.locator('[data-member-add]').click();
    await page.locator('#contact-tags-dialog').waitFor({state:'hidden'});
    const member=await page.evaluate(b=>api('/api/mail/contacts?q=colleague',{accountId:b}),b);
    assert.ok(member[0].tags.some(t=>t.id==='personal:乙方标签'));
    console.log('PASS 标签创建绑定发件账号、批量标记绑定当前通讯录账号');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
