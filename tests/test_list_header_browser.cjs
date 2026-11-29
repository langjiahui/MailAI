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
 const sort = page.getByRole('combobox',{name:'Sort messages'});
 await sort.selectOption('date-asc');
 assert.equal(await page.evaluate(() => currentFilter.sort),'date-asc');
 await sort.selectOption('date-desc');
 await page.locator('[data-remove-filter="unread"]').click();
 await page.waitForFunction(() => unifiedMailbox && !currentFilter.unread);
 await page.locator('#mailbox-transition').waitFor({state:'hidden'});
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
