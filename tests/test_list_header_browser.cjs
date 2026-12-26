// Synthetic fixture only: exercise narrow panes with active filters and task status.
const {chromium,webkit}=require('playwright');const assert=require('node:assert/strict');
(async()=>{const browser=await (process.env.MAILAI_BROWSER === 'webkit' ? webkit : chromium).launch();try{
 const page=await browser.newPage({viewport:{width:1512,height:900}});
 await page.goto('http://127.0.0.1:18795/?shell=macos');
 await page.locator('#app-preloader').waitFor({state:'hidden'});
 await page.locator('[data-resizer="sidebar"]').press('Home');
 await page.locator('[data-rail-folder="unread"]').click();
 await page.waitForFunction(() => unifiedMailbox && currentFilter.unread);
 await page.locator('#mailbox-transition').waitFor({state:'hidden'});
 for (const [language, title] of [['zh-CN','所有收件箱'],['en','All inboxes']]) {
  await page.evaluate(language => {
   setI18nLanguage(language);
   const pane = document.querySelector('.list-pane');
   pane.style.flex = '0 0 280px';
   pane.style.minWidth = '0';
  }, language);
  await page.waitForFunction(title => document.getElementById('list-title').textContent === title, title);
  const layout = await page.locator('.list-header').evaluate(header => {
   const title = header.querySelector('#list-title');
   const count = header.querySelector('#list-count').getBoundingClientRect();
   const actions = header.querySelector('.list-sort').getBoundingClientRect();
   const chip = document.querySelector('[data-remove-filter="unread"]').getBoundingClientRect();
   return {
    titleFits:title.scrollWidth <= title.clientWidth + 1,
    countFits:count.right <= actions.left && count.height > 0,
    chipAligned:Math.abs(chip.left - title.getBoundingClientRect().left) <= 1,
   };
  });
  assert.deepEqual(layout,{titleFits:true,countFits:true,chipAligned:true},language);
  assert.equal(await page.locator('#filter-chips-clear').isVisible(),false);
  assert.equal(await page.locator('.list-workspace-tools [role="status"]').count(),0);
 }
 // An optimistic Seen update may repaint the unread query before the body arrives.
 const messages = page.locator('#email-list .email-item.unread');
 const first = await messages.first().evaluate(row => ({id:row.dataset.id,account:row.dataset.accountId}));
 const inbox = await page.locator(`.sidebar-account-folders [data-account-action="inbox"][data-account-id="${first.account}"]`).elementHandle();
 const unread = () => inbox.evaluate(button => Number(button.querySelector('em')?.textContent || 0));
 const beforeRead = await unread();
 const firstRow = page.locator(`#email-list .email-item[data-id="${first.id}"][data-account-id="${first.account}"]`);
 const seen = page.waitForResponse(response => response.request().method() === 'POST' &&
   new URL(response.url()).pathname === `/api/emails/${first.id}/read` && response.ok());
 await firstRow.click();
 await page.waitForFunction(({id,account}) => String(selectedEmailDetail?.id) === id &&
   selectedEmailAccountId === account && !document.getElementById('reading-content').classList.contains('hidden'),first,{timeout:5000});
 assert.equal(await firstRow.getAttribute('data-read-state'),'read');
 assert(await inbox.evaluate(button => button.isConnected), 'An optimistic read must retain the sidebar controls');
 assert.equal(await unread(), Math.max(0, beforeRead - 1), 'Only the owning account loses one unread mail');
 assert.equal(await page.locator('#account-mailbox-nav').getAttribute('data-active-account'), first.account);
 await seen;
 await page.evaluate(() => window.mailaiMailboxStore.heartbeat(true));
 assert.equal(await page.evaluate(({id,account}) => allEmails.some(row =>
   String(row.id) === id && row._account_id === account),first),false,'Server refresh must exclude the read mail');
 assert.equal(await firstRow.getAttribute('aria-current'),'true','The reader and its selection survive a refresh');
 assert.equal(await page.evaluate(() => String(selectedEmailDetail?.id)),first.id);
 const second = await messages.first().evaluate(row => ({id:row.dataset.id,account:row.dataset.accountId}));
 await page.locator(`#email-list .email-item[data-id="${second.id}"][data-account-id="${second.account}"]`).click();
 await page.waitForFunction(({id,account}) => String(selectedEmailDetail?.id) === id && selectedEmailAccountId === account,second);
 assert.equal(await firstRow.count(),0,'The previous read mail must leave the unread results');
 const sort = page.getByRole('combobox',{name:'Sort messages'});
 await sort.selectOption('date-asc');
 assert.equal(await page.evaluate(() => currentFilter.sort),'date-asc');
 await sort.selectOption('date-desc');
 await page.locator('#mailbox-transition').waitFor({state:'hidden'});
 await page.locator('[data-remove-filter="unread"]').click();
 await page.waitForFunction(() => unifiedMailbox && !currentFilter.unread);
 await page.locator('#mailbox-transition').waitFor({state:'hidden'});
 // The account inbox must release the retained row when the reader closes.
 await page.evaluate(account => openAccountMailbox(account,'inbox',{unread:true}),first.account);
 await page.locator('#mailbox-transition').waitFor({state:'hidden'});
 assert(await inbox.evaluate(button => button.isConnected && button.classList.contains('active')),
   'Activating an account updates the original folder button in place');
 assert.equal(await page.locator('[data-account-action="unified"]').getAttribute('aria-current'),null);
 const accountRow = page.locator('#email-list .email-item.unread').first();
 const accountMailId = await accountRow.getAttribute('data-id');
 await accountRow.click();
 await page.waitForFunction(id => !unifiedMailbox && currentFilter.unread &&
   String(selectedEmailDetail?.id) === id,accountMailId);
 const accountReadRow = page.locator(`#email-list .email-item[data-id="${accountMailId}"]`);
 assert.equal(await accountReadRow.getAttribute('aria-current'),'true');
 await page.evaluate(() => closeReadingPane());
 await accountReadRow.waitFor({state:'detached',timeout:5000});
 assert.equal(await page.evaluate(() => selectedEmailId),null);
 await page.locator('[data-remove-filter="unread"]').click();
 await page.locator('#mailbox-transition').waitFor({state:'hidden'});
 // Both fixture accounts have overlapping numeric IDs. Neither bulk selection
 // nor a prior single-click Shift anchor may follow the account switch.
 const selected = await page.evaluate(() => {
  selectAllVisibleMail();
  return [...selectedMailIds];
 });
 assert(selected.length > 1);
 await page.evaluate(() => openAccountMailbox(_systemConfig.accounts.find(a=>!a.active).id,'inbox'));
 assert(await page.evaluate(ids => allEmails.some(row=>ids.includes(row.id)),selected));
 assert.deepEqual(await page.evaluate(()=>[selectedMailIds.size,selectionAnchorId,bulkStackFocusId]),[0,null,null]);
 assert.equal(await page.locator('#email-list .email-item.bulk-selected').count(),0);
 assert(await page.locator('#bulk-toolbar').isHidden());
 await page.locator('#email-list .email-item').first().click();
 await page.evaluate(id=>openAccountMailbox(id,'inbox'),first.account);
 assert.equal(await page.evaluate(()=>selectionAnchorId),null);
 // The shared browser fixture persists sidebar preferences across tests.
 await page.locator('[data-resizer="sidebar"]').press('End');
 assert(await page.locator('#mailbox-sidebar').isVisible());
 await page.evaluate(() => setI18nLanguage('zh-CN'));
 await page.evaluate(()=>{currentFilter.status='inbox';currentFilter.verdict='clean';unifiedMailbox=false;updateListTitle(200);updateFilterChips();document.getElementById('btn-task-center').textContent='任务与发件箱 · 1 项进行中';});
 for(const theme of ['light','dark'])for(const width of [280,310,380,480]){
  await page.evaluate(({theme,width})=>{applyTheme(theme);const pane=document.querySelector('.list-pane');pane.style.width=width+'px';pane.style.flex='0 0 '+width+'px';pane.style.minWidth='0';},{theme,width});
  const metrics=await page.locator('.list-pane').evaluate(pane=>{const title=pane.querySelector('#list-title'),count=pane.querySelector('#list-count'),label=pane.querySelector('.filter-chip-label');return {overflow:pane.scrollWidth>pane.clientWidth+1,title:title.scrollWidth<=title.clientWidth+1,count:count.scrollWidth<=count.clientWidth+1,label:label.getBoundingClientRect().width};});
  assert(!metrics.overflow&&metrics.title&&metrics.count&&Math.round(metrics.label)>=22,JSON.stringify({width,theme,metrics}));
 }
 await page.locator('[data-remove-filter=verdict]').click();
 assert.equal(await page.locator('[data-remove-filter=verdict]').count(),0);
 assert.equal(await page.locator('#btn-sidebar-add-account').count(),0);
 await page.evaluate(()=>showSystemView('account'));
 assert(await page.locator('#system-view').isVisible());
 console.log('PASS narrow list labels, filter removal and account settings');
}finally{await browser.close();}})().catch(error=>{console.error(error);process.exitCode=1;});
