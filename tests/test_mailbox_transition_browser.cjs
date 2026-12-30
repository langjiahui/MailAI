// Run only against tests/workspace_preview.py; fixture accounts use example.test.
const assert = require('node:assert/strict');
const {chromium,webkit} = require('playwright');

async function checkUnifiedReader(page, accounts) {
  const [a,b]=accounts.map(account=>account.id);
  await page.locator('[data-account-action="unified"]').click();
  await page.waitForFunction(()=>unifiedMailbox && allEmails[0]?._account_id && !document.querySelector('.list-pane[aria-busy=true]'));
  const row=owner=>page.locator('#email-list .email-item[data-id="3"][data-account-id="'+owner+'"]');
  const aligned=async owner=>{
    await page.waitForFunction(owner=>!pendingUnifiedRead && selectedEmailDetail?.id===3 &&
      selectedEmailDetail._account_id===owner && activeMailAccount().id===owner,owner);
    assert.equal(await row(owner).getAttribute('aria-current'),'true');
    assert.equal(await page.locator('#email-list .email-item.selected').count(),1);
    assert.equal(await page.evaluate(()=>selectedEmailDetail.to_addr),accounts.find(item=>item.id===owner).user);
  };
  await row(a).click();await aligned(a);
  for (const endpoint of ['**/api/system/mail/preferred','**/api/mail/send-capability']) {
    await page.route(endpoint,r=>r.fulfill({status:503,json:{detail:'Fixture offline'}}));
    await row(b).click();
    const retry=page.locator('#workspace-notice:not(.hidden):not(.is-fading) button').first();
    await retry.waitFor();
    assert.match(await retry.innerText(),/重试/);
    await aligned(a);
    await page.unroute(endpoint);
    await retry.click();await aligned(b);
    await page.evaluate(()=>composeFromEmail('reply'));
    assert.equal(await page.locator('#compose-from').inputValue(),b);
    await page.evaluate(()=>closeCompose());
    await row(a).click(); await aligned(a);
  }
  let resume;
  const gate=new Promise(resolve=>{resume=resolve});
  await page.route('**/api/mail/send-capability',async route=>{await gate;await route.continue()});
  try {
    const requested=page.waitForRequest('**/api/mail/send-capability');
    await row(b).click();await requested;
    await row(a).click();
  } finally {resume()}
  await aligned(a);
  await page.unroute('**/api/mail/send-capability');
  console.log('PASS unified same-ID mail, failed switches, retry, late response, reply sender');
}

async function checkUnreadBadges(page, accounts) {
  const [a,b] = accounts.map(account=>account.id);
  const headers = {'X-MailAI-Account':b};
  const endpoint = path=>new URL(path,page.url()).href;
  // Write through the isolated service as another client. The active page
  // must discover the change without help from its own mutation handlers.
  async function markRead(ids,value=true) {
    const response = await page.request.post(endpoint('/api/emails/bulk'), {headers,data:{ids,action:'read',value}});
    assert.equal((await response.json()).completed,ids.length);
  }
  await markRead([1,2,3,4,5,6,7,8,9]);
  await markRead([10,11,12],false);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.reload();
  await page.locator('#app-preloader').waitFor({state:'detached'});
  await page.waitForFunction(()=>!mailboxRefreshInFlight);
  const openUnread = id=>page.evaluate(id=>openAccountMailbox(id,'inbox',{unread:true,fromStart:true}),id);
  const badge = id=>page.locator(`.sidebar-account-folders [data-account-id="${id}"][data-account-action="inbox"] em`);
  const rows = page.locator('#email-list .email-item');
  await openUnread(b);
  assert.equal(await rows.count(),3);
  assert.equal(await badge(b).textContent(),'3');
  await openUnread(a);
  const otherUnread = await badge(a).textContent();
  await markRead([10]);
  await openUnread(b);
  await page.waitForFunction(()=>allEmails.length===2);
  assert.equal(await badge(b).textContent(),'2','Opening a cached inbox must reconcile its unread badge');
  await markRead([11]);
  await page.evaluate(()=>openUnifiedInbox({unread:true}));
  await page.waitForFunction(id=>allEmails.filter(row=>row._account_id===id).length===1,b);
  assert.equal(await badge(b).textContent(),'1','Unified refresh must update each account separately');
  assert.equal(await badge(a).textContent(),otherUnread);
  await openUnread(b);
  await page.locator('#filter-attachments').evaluate(input=>input.click());
  await rows.first().waitFor({state:'detached'});
  assert.equal(await badge(b).textContent(),'1','Empty filtered results do not mean the inbox is read');
  await page.locator('#filter-attachments').evaluate(input=>input.click());
  await rows.first().waitFor();
  assert.equal(await rows.count(),1);

  // Delete the last unread row directly, without opening the reader. The
  // list should reconcile its own badge even if the settings refresh fails.
  await page.route('**/api/system/config',route=>route.fulfill({status:503,json:{detail:'Fixture offline'}}));
  let undo;
  try {
    await rows.click({button:'right'});
    const pending = page.waitForResponse('**/api/emails/bulk');
    await page.locator('#mail-context-menu [data-context-action="trash"]').click();
    const result = await (await pending).json();
    undo = result.undo_token;
    assert.equal(result.completed,1);
    await page.waitForFunction(()=>!bulkOperationActive && !allEmails.length);
    assert.equal(await page.evaluate(()=>selectedEmailDetail),null);
    assert.equal(await rows.count(),0);
    assert.equal(await badge(b).count(),0,'Deleting the last unopened message must clear its badge with the list');
    assert.equal(await badge(a).textContent(),otherUnread);
  } finally {
    await page.unroute('**/api/system/config');
    if(undo) await page.request.post(endpoint('/api/mail/undo/'+undo),{headers});
  }
}

(async () => {
  const engine=process.env.MAILAI_BROWSER==='webkit'?webkit:chromium;
  const browser = await engine.launch({...(!process.env.CI && engine===chromium ? {channel:'chrome'} : {})});
  try {
    const page = await browser.newPage();
    await page.goto(new URL('/?shell=macos',process.env.MAILAI_TEST_URL || 'http://127.0.0.1:18795/').href);
    await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.evaluate(()=>setI18nLanguage('zh-CN'));
    const accounts = await page.evaluate(() => _systemConfig.accounts.map(({id,user}) => ({id,user})));
    assert.equal(accounts.length, 2);
    assert(accounts.every(account => account.user.endsWith('@example.test')));
    await checkUnifiedReader(page, accounts);
    await page.route(/\/api\/mailbox\/list\?/, async route => {
      await new Promise(resolve => setTimeout(resolve, 350));
      await route.continue();
    });
    const inbox = id => page.locator(`.sidebar-account-folders [data-account-action="inbox"][data-account-id="${id}"]`);
    await inbox(accounts[1].id).click();
    const overlay = page.locator('#mailbox-transition');
    await overlay.waitFor({state:'visible'});
    assert.match(await overlay.textContent(), /personal@example\.test/);
    assert.equal(await page.locator('.list-pane').getAttribute('aria-busy'), 'true');
    await inbox(accounts[0].id).click();
    assert.match(await overlay.textContent(), /work@example\.test/);
    await overlay.waitFor({state:'hidden',timeout:15000});
    assert.equal(await page.locator('.list-pane').getAttribute('aria-busy'), null);
    assert.equal(await page.evaluate(() => activeMailAccount()?.id), accounts[0].id);
    assert.equal(await page.evaluate(() => selectedMailboxAccountId), accounts[0].id);
    assert(await page.locator('#email-list .email-item').count() > 0);
    const sent = page.locator(`.sidebar-account-folders [data-account-action="sent"][data-account-id="${accounts[0].id}"]`);
    await sent.click();
    await overlay.waitFor({state:'visible'});
    assert.match(await overlay.textContent(), /已发送/);
    const receivedFiltersHidden=()=>page.evaluate(()=>['filter-priority','filter-domain','filter-unread'].map(id=>
      document.getElementById(id).closest('label, fieldset').classList.contains('hidden')));
    assert.deepEqual(await receivedFiltersHidden(),[true,true,true],'The filter drawer must follow the selected folder before its first response');
    const bounds = await page.evaluate(() => {
      const list = document.getElementById('email-list').getBoundingClientRect();
      const cover = document.getElementById('mailbox-transition').getBoundingClientRect();
      return {listTop:list.top, coverTop:cover.top};
    });
    assert(Math.abs(bounds.listTop - bounds.coverTop) < 2, 'only the list should transition');
    await overlay.waitFor({state:'hidden',timeout:15000});
    await inbox(accounts[0].id).click();
    await overlay.waitFor({state:'hidden',timeout:15000});
    const trash = page.locator(`.sidebar-account-folders [data-account-action="trash"][data-account-id="${accounts[0].id}"]`);
    assert.deepEqual(await receivedFiltersHidden(),[false,false,false],'The inbox must restore its filters');
    const deleted=await page.evaluate(()=>allEmails.slice(0,3).map(row=>({...row,status:'trash'})));
    const trashPage=url=>url.pathname==='/api/mailbox/list' && JSON.parse(url.searchParams.get('filters'))?.status==='trash';
    await page.route(trashPage,async route=>{
      const response=await route.fetch();
      const data=await response.json();
      await route.fulfill({response,json:{...data,items:deleted,total:deleted.length}});
    });
    for(let visit=0;visit<2;visit++){
      await trash.click();
      await overlay.waitFor({state:'hidden',timeout:15000});
      assert.equal(await page.locator('#email-list .email-item').count(),3,'Reopening Trash must not strand the loading placeholder');
    }
    await page.unroute(trashPage);
    await inbox(accounts[0].id).click();
    await overlay.waitFor({state:'hidden',timeout:15000});
    assert.equal(await page.locator('#email-list .email-item').count(), 12, 'Inbox rows must return after Trash');
    for (const theme of ['light','dark']) {
      await page.evaluate(theme => applyTheme(theme),theme);
      await page.evaluate(()=>mailaiMailboxStore.invalidate());
      await inbox(accounts[1].id).click();
      await overlay.waitFor({state:'visible'});
      assert.equal(await overlay.evaluate(node => getComputedStyle(node).position), 'absolute');
      await overlay.waitFor({state:'hidden',timeout:15000});
      assert.equal(await page.evaluate(() => activeMailAccount()?.id), accounts[1].id);
      await inbox(accounts[0].id).click();
      await overlay.waitFor({state:'hidden',timeout:15000});
    }
    // The compact, single-account sidebar uses onNavClick instead of the
    // per-account navigation above; it must also restore Inbox after Trash.
    await page.evaluate(() => { _systemConfig.accounts = _systemConfig.accounts.filter(account => account.id === activeMailAccount()?.id); renderSidebarAccounts(); });
    await page.locator('#folder-nav .nav-item[data-filter="status"][data-value="trash"]').click();
    await overlay.waitFor({state:'hidden',timeout:15000});
    await page.evaluate(()=>mailaiMailboxStore.invalidate());
    await page.locator('#folder-nav .nav-item[data-filter="status"][data-value="inbox"]').click();
    assert.equal(await page.locator('#folder-nav .nav-item[data-filter="status"][data-value="inbox"]').evaluate(node => node.classList.contains('active')), true,
      'folder selection should change on click while the mailbox request is pending');
    await page.waitForFunction(() => document.querySelector('.sidebar .selection-glass-plate')?.getAnimations().length > 0,
      null, {timeout:1000});
    assert.equal(await page.locator('.list-pane').getAttribute('aria-busy'), 'true');
    await overlay.waitFor({state:'hidden',timeout:15000});
    assert.equal(await page.locator('#email-list .email-item').count(), 12, 'single-account Inbox must reload after Trash');
    await page.unroute(/\/api\/mailbox\/list\?/);
    await checkUnreadBadges(page,accounts);
    console.log('PASS mailbox transition, rapid account switching, light/dark themes');
  } finally { await browser.close(); }
})().catch(error => {console.error(error);process.exit(1);});
