// Run only against the isolated example.test workspace preview.
const assert=require('node:assert/strict');
const browserType=require('playwright')[process.env.MAILAI_BROWSER||'chromium'];
const preview=process.env.MAILAI_PREVIEW_URL||'http://127.0.0.1:18795';
(async()=>{
  const browser=await browserType.launch({headless:true});
  let page;
  try {
    page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/api/mail/contacts/directory/summary',async route=>{
      const response=await route.fetch();const body=await response.json();
      await route.fulfill({response,json:{...body,pending:1}});
    });
    await page.goto(preview);await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.evaluate(async()=>{
      const accountId=activeMailAccount().id;
      const post=body=>({accountId,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      for(const name of ['项目A','客户','交付项目'])await api('/api/mail/contact-tags?name='+encodeURIComponent(name),{accountId,method:'DELETE'});
      for(const [email,name,company,department,labels] of [
        ['filter-a@example.test','陈晓','示例科技','研发部','项目组'],
        ['filter-b@example.test','李明','示例科技','产品部','项目组、负责人'],
        ['filter-c@example.test','王静','示例服务','运营部','负责人']]) {
        await api('/api/mail/contacts',post({email,name,company,favorite:email==='filter-a@example.test',group_name:email==='filter-b@example.test'?'原分组':'',profile:{department,directory_tags:labels}}));
      }
      await api('/api/mail/contact-tags',post({name:'项目A'}));
      await api('/api/mail/contact-tags',post({name:'客户'}));
      await api('/api/mail/contact-tags/members',post({name:'项目A',emails:['filter-a@example.test','filter-b@example.test']}));
      await api('/api/mail/contact-tags/members',post({name:'客户',emails:['filter-a@example.test']}));
      document.documentElement.dataset.theme='dark';await openContactCenter();
    });
    assert.equal(await page.locator('.contact-group-toolbar').isVisible(),false);
    assert.equal(await page.locator('.directory-toolbar').isVisible(),false);
    assert.equal(await page.locator('.contact-import-menu').count(),0,'import remains a single button without a split arrow');
    assert.equal(await page.locator('#contact-center .productivity-panel-entry').getAttribute('data-pending-count'),'1');
    async function assertDocked(selector) {
      assert(await page.locator(selector).evaluate(dialog => {
        const left = document.querySelector('.contact-center-card').getBoundingClientRect();
        const right = dialog.getBoundingClientRect();
        return left.left>=0 && left.right<=right.left && right.right<=innerWidth+1 &&
          Math.abs(left.top-right.top)<1 && Math.abs(left.bottom-right.bottom)<1;
      }), selector + ' should be aligned with the address book');
    }
    await page.locator('#btn-role-presets').click();
    await page.locator('#role-presets-dialog [data-role-card="leader"]').waitFor();
    await assertDocked('#role-presets-dialog');
    await page.keyboard.press('Escape');
    await page.locator('#btn-role-presets').waitFor();
    await page.locator('.contact-import-entry').click();
    await page.locator('[data-import-pending]').waitFor();
    await assertDocked('#contact-directory-dialog');
    assert.match(await page.locator('[data-import-pending]').textContent(),/1/);
    await page.locator('[data-directory-close]').click();
    const rows=page.locator('#contact-center-list .contact-center-item');
    const initialCount=await rows.count();
    assert.equal(await rows.first().locator('.contact-row-actions button').count(),3,'rows keep only compose/edit/remove');
    await page.evaluate(()=>document.fonts.ready);
    const dialog=page.locator('.contact-center-card');
    const filters=page.locator('#contact-center-filters');
    const assertFavoriteCentered=async()=>{
      const centered=await filters.locator('[data-contact-filter="favorite"]').evaluate(button=>{
        const box=button.getBoundingClientRect();
        const star=button.querySelector('svg[data-icon="star"]').getBoundingClientRect();
        // Measure the text itself, since a stretched span can hide an offset label.
        const range=document.createRange();
        range.selectNodeContents(button.querySelector('span'));
        const text=range.getBoundingClientRect();
        return star.width>0 && text.width>0 && star.right<=text.left &&
          Math.abs((star.left+text.right-box.left-box.right)/2)<=1.5 &&
          Math.abs((star.top+star.bottom-text.top-text.bottom)/2)<=2;
      });
      assert(centered,'The star and favorite label must be centered as one group');
    };
    await assertFavoriteCentered();
    const initialBounds=await dialog.boundingBox();
    const initialFilterBounds=await filters.boundingBox();
    const assertStableDialog=async()=>{
      assert.deepEqual(await dialog.boundingBox(),initialBounds,'Filtering keeps the contact dialog in place');
      const bounds=await filters.boundingBox();
      for(const key of ['x','y','width','height']) {
        assert(Math.abs(bounds[key]-initialFilterBounds[key])<1,'Filtering keeps the tabs under the pointer');
      }
    };
    await filters.locator('[data-contact-filter="favorite"]').click();
    await page.waitForFunction(()=>document.querySelectorAll('#contact-center-list .contact-center-item').length===2);
    assert.equal(await rows.locator('[data-favorite="1"]').count(),2);
    await assertFavoriteCentered();
    await assertStableDialog();
    await filters.locator('[data-contact-filter="all"]').click();
    await page.waitForFunction(count=>document.querySelectorAll('#contact-center-list .contact-center-item').length===count,initialCount);
    await assertStableDialog();
    const tagMenu=page.locator('[data-tag-menu]');
    await tagMenu.locator('summary').click();
    await tagMenu.locator('input[value="personal:项目A"]').check();
    await page.waitForFunction(()=>document.querySelectorAll('#contact-center-list .contact-center-item').length===2);
    await tagMenu.locator('input[value="personal:客户"]').check();
    await page.locator('[data-tag-mode]').selectOption('all');
    await page.waitForFunction(()=>document.querySelectorAll('#contact-center-list .contact-center-item').length===1);
    assert.equal(await rows.first().getAttribute('data-contact-email'),'filter-a@example.test');
    assert.match(await page.locator('[data-contact-results]').textContent(),/1 位/);
    await tagMenu.locator('summary').focus();await page.keyboard.press('Escape');
    assert.equal(await tagMenu.getAttribute('open'),null);
    await page.locator('[data-more-menu]>summary').click();
    await page.locator('#directory-department-filter').selectOption('产品部');
    await page.getByText('没有符合筛选条件的联系人',{exact:true}).waitFor();
    await assertStableDialog();
    await page.locator('[data-more-menu] [data-filter-done]').click();
    await page.locator('[data-clear-kind="department"]').click();
    await page.waitForFunction(()=>document.querySelectorAll('#contact-center-list .contact-center-item').length===1);
    await page.locator('[data-clear-all]').click();
    await page.waitForFunction(count=>document.querySelectorAll('#contact-center-list .contact-center-item').length===count,initialCount);
    // Bulk assignment adds labels without replacing existing imported/personal labels.
    await tagMenu.locator('summary').click();
    await page.locator('[data-bulk-toggle]').click();
    await page.locator('[data-tag-contact="filter-c@example.test"]').check();
    await page.locator('[data-bulk-apply]').click();
    await page.locator('[data-member-tag]').selectOption('项目A');
    await page.locator('[data-member-add]').click();
    await page.locator('#contact-tags-dialog').waitFor({state:'hidden'});
    assert.match(await page.locator('[data-contact-email="filter-c@example.test"] .contact-labels').textContent(),/项目A/);
    assert.match(await page.locator('[data-contact-email="filter-c@example.test"] .contact-labels').textContent(),/负责人/);
    await page.locator('[data-bulk-exit]').click();
    // Rename keeps a currently active tag filter usable.
    await tagMenu.locator('summary').click();
    await tagMenu.locator('input[value="personal:项目A"]').check();
    await page.waitForFunction(()=>document.querySelectorAll('#contact-center-list .contact-center-item').length===3);
    await page.locator('[data-tag-manage]').click();
    await page.locator('[data-tag-delete="项目A"]').click();
    await page.locator('#contact-tags-dialog > .mailai-question[data-edit-panel]').waitFor();
    assert.equal(await page.locator('dialog:modal').count(),1);
    await page.keyboard.press('Escape');
    await page.locator('.mailai-question').waitFor({state:'detached'});
    assert(await page.locator('#contact-tags-dialog').isVisible());
    await page.locator('[data-tag-rename="项目A"]').click();
    await page.locator('[data-new-tag]').fill('交付项目');
    await page.locator('#contact-tags-dialog [type=submit]').click();
    await page.locator('#contact-tags-dialog').waitFor({state:'hidden'});
    assert.match(await page.locator('.contact-filter-chips').textContent(),/交付项目/);
    assert.equal(await rows.count(),3);
    // Imported labels participate in filtering but aren't editable personal tags.
    await tagMenu.locator('summary').click();
    await tagMenu.locator('input[value="directory:负责人"]').check();
    await page.locator('[data-tag-mode]').selectOption('all');
    await page.waitForFunction(()=>document.querySelectorAll('#contact-center-list .contact-center-item').length===2);
    await tagMenu.locator('[data-filter-done]').click();
    await page.screenshot({path:'/tmp/mailai-contact-filters-dark.png'});
    await page.evaluate(()=>document.documentElement.dataset.theme='light');
    await page.screenshot({path:'/tmp/mailai-contact-filters-light.png'});
    await page.setViewportSize({width:390,height:844});
    await page.locator('[data-more-menu]>summary').click();
    assert(await page.locator('[data-more-menu] .contact-filter-popover').evaluate(n=>{const r=n.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth;}),'more filters fit a narrow viewport');
    await page.locator('[data-more-menu] [data-filter-done]').click();
    await page.screenshot({path:'/tmp/mailai-contact-filters-narrow.png'});
    // Reopening clears temporary filtering, including department and tag mode.
    await page.evaluate(async()=>{closeContactCenter();await openContactCenter();});
    assert.equal(await page.locator('.contact-filter-chips').isVisible(),false);
    assert.equal(await page.locator('#directory-department-filter').inputValue(),'');
    assert.equal(await rows.count(),initialCount);
    // Individual label editing belongs in the editor and preserves unsaved fields.
    await page.setViewportSize({width:1440,height:1000});
    const contact = () => page.evaluate(async () => (await api('/api/mail/contacts?q=filter-b@example.test',{accountId:contactAccountId()}))[0]);
    const tags = page.locator('.contact-editor-tags button');
    const panel = page.locator('#contact-extension');
    const choice = name => panel.getByRole('checkbox',{name,exact:true});
    const form = page.locator('#contact-form');
    const draft = page.locator('#contact-center-list .contact-center-item[data-contact-draft]');
    const assertPreview = async (...values) => {
      await draft.waitFor({state:'visible'});
      assert(await page.locator('#btn-close-contacts').isHidden(), 'Only the editor close control is available during a draft');
      const text = await draft.locator('.contact-center-main').innerText();
      for (const value of values) assert(text.includes(value), 'Missing from live preview: '+value);
      assert(await draft.evaluate(row=>{
        const card=row.closest('.contact-center-card').getBoundingClientRect();
        const editor=document.getElementById('contact-form').getBoundingClientRect();
        const list=row.closest('#contact-center-list').getBoundingClientRect();
        const preview=row.getBoundingClientRect();
        return card.left>=-1 && card.right<=editor.left+1 && editor.right<=innerWidth+1 &&
          preview.top>=list.top-1 && preview.bottom<=list.bottom+1;
      }), 'The draft stays visible in the address book beside the editor');
    };
    // Creating a contact previews a new row. Edits survive narrowing the same form.
    const address = 'unsaved-preview@example.test';
    await page.locator('#btn-new-contact').click();
    await page.locator('#contact-email').fill(address);
    await page.locator('#contact-name').fill('新建预览');
    await page.locator('#contact-company').fill('测试公司');
    await assertPreview('新建预览',address,'测试公司');
    assert.equal(await rows.count(),initialCount+1);
    await page.locator('#contact-favorite').check();
    assert(await draft.locator('.contact-star.active').isVisible());
    await tags.click();
    await choice('客户').check();
    await panel.locator('[data-panel-done]').click();
    await page.locator('.directory-editor-details summary').click();
    await panel.locator('#directory-department').fill('采购部');
    await assertPreview('采购部','客户');
    await panel.locator('[data-panel-done]').click();
    const originalForm = await form.elementHandle();
    await page.setViewportSize({width:720,height:640});
    await dialog.waitFor({state:'hidden'});
    assert(await form.evaluate((node,original)=>node===original,originalForm));
    assert.equal(await page.locator('#contact-email').inputValue(),address);
    await page.locator('#contact-name').fill('窄屏修改');
    await page.setViewportSize({width:1440,height:1000});
    await assertPreview('窄屏修改',address,'测试公司','采购部','客户');
    assert(await draft.locator('.contact-star.active').isVisible());
    await form.locator('footer [data-close-contact-editor]').click();
    assert.equal(await draft.count(),0);
    assert.equal(await rows.count(),initialCount);
    assert.equal(await page.evaluate(async email=>(await api('/api/mail/contacts?q='+encodeURIComponent(email),
      {accountId:contactAccountId()})).some(row=>row.email===email),address),false);

    // Editing replaces only the corresponding row until cancellation.
    const editedRow = page.locator('[data-contact-email="filter-b@example.test"] .contact-center-main');
    const originalSummary = await editedRow.innerText();
    await page.locator('[data-contact-edit="filter-b@example.test"]').click();
    await page.locator('#contact-name').fill('编辑预览');
    await page.locator('#contact-company').fill('临时公司');
    await page.locator('#contact-favorite').check();
    await assertPreview('编辑预览','filter-b@example.test','临时公司','产品部');
    assert(await draft.locator('.contact-star.active').isVisible());
    assert.equal(await rows.count(),initialCount);
    assert.equal(await editedRow.count(),0);
    await tags.click();
    assert.equal(await page.locator('dialog:modal').count(),0);
    await choice('客户').check();
    await panel.locator('#contact-tag-name').fill('取消的标签');
    await panel.locator('[data-apply-name]').click();
    await panel.locator('.contact-tag-choices>div').filter({hasText:'客户'}).locator('button').click();
    await panel.locator('#contact-tag-name').fill('取消的改名');
    await panel.locator('#contact-tag-name').press('Enter');
    await page.keyboard.press('Escape');
    assert(await tags.evaluate(el => el === document.activeElement));
    assert(await page.locator('#contact-form').isVisible());
    await page.keyboard.press('Escape');
    assert(await page.locator('#contact-editor').isHidden());
    assert(await page.locator('[data-contact-edit="filter-b@example.test"]').evaluate(el => document.activeElement === el));
    assert.equal(await draft.count(),0);
    assert.equal(await editedRow.innerText(),originalSummary);
    const cancelled = await contact();
    assert.deepEqual([cancelled.name,cancelled.company,Boolean(cancelled.favorite)],['李明','示例科技',false]);
    assert(!(await contact()).tags.some(t=>t.name==='客户'));
    const catalogue = await page.evaluate(()=>api('/api/mail/contact-tags',{accountId:contactAccountId()}));
    assert(!catalogue.tags.some(t=>t.name.startsWith('取消的')));
    await page.locator('[data-contact-edit="filter-b@example.test"]').click();
    await page.locator('#contact-name').fill('尚未保存的姓名');
    await tags.click();
    await choice('客户').check();
    await panel.locator('[data-panel-done]').click();
    await page.locator('#contact-tags-dialog').waitFor({state:'hidden'});
    assert.equal(await page.locator('#contact-name').inputValue(),'尚未保存的姓名');
    assert.match(await page.locator('.contact-editor-tag-values').textContent(),/客户/);
    await tags.click();
    await choice('原分组').uncheck();
    await panel.locator('#contact-tag-name').fill('临时项目');
    await panel.locator('[data-apply-name]').click();
    await page.locator('.directory-editor-details summary').click();
    await panel.locator('#directory-title').fill('工程师');
    await page.locator('.persona-editor-details summary').click();
    await panel.locator('#contact-persona-salutation').fill('李工您好');
    await tags.click();
    for (const [width,height,zoom,split] of [
      [1920,900,1,true],[1536,864,1.25,true],[1280,720,1,true],[1280,720,1.25,true],
      [1024,768,1.25,true],[1200,900,1.5,true],[900,640,1.25,false],[540,740,1,false],[390,565,1.25,false]
    ]) {
      await page.setViewportSize({width,height});
      const ok = await panel.evaluate(async (panel,{zoom,split})=>{
        document.body.style.zoom=zoom;
        document.documentElement.style.setProperty('--fz',zoom);
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const form=panel.closest('form'), fields=form.querySelector('.contact-editor-fields');
        const box=panel.getBoundingClientRect(), main=fields.getBoundingClientRect();
        const save=form.querySelector('[type=submit]').getBoundingClientRect();
        const close=form.querySelector('header [data-close-contact-editor]').getBoundingClientRect();
        const hidden=getComputedStyle(fields).visibility==='hidden';
        return (split ? !hidden && main.width>0 && main.right<=box.left+1 :
          hidden && Math.abs(main.left-box.left)<=1 && Math.abs(main.width-box.width)<=1) &&
          box.width>0 && box.left>=0 && box.right<=innerWidth+1 && close.top>=0 &&
          close.right<=innerWidth+1 && save.right<=innerWidth+1 && save.bottom<=innerHeight+1 &&
          save.top>=box.bottom-1 && [form,panel,panel.lastElementChild,form.querySelector('#contact-note')]
            .every(n=>n.scrollWidth<=n.clientWidth+1);
      },{zoom,split});
      assert(ok, 'Contact panel at '+[width,height,zoom]);
      assert(await choice('客户').isChecked());
    }
    await panel.locator('[data-panel-done]').click();
    assert.equal(await page.locator('#contact-name').inputValue(),'尚未保存的姓名');
    assert.equal((await contact()).group_name,'原分组');
    await page.evaluate(()=>{document.body.style.zoom='1';document.documentElement.style.setProperty('--fz','1');});
    await page.setViewportSize({width:1440,height:1000});
    await page.emulateMedia({reducedMotion:'no-preference'});
    const widths=await page.locator('#contact-form').evaluate(async form=>{
      const main=form.querySelector('.contact-editor-fields');
      const sample=()=>main.getBoundingClientRect().width;
      const values=[sample()];
      for (const selector of ['.contact-editor-tags button','[data-panel-done]']) {
        form.querySelector(selector).click();
        const start=performance.now();
        do {
          await new Promise(requestAnimationFrame);
          values.push(sample());
        } while (performance.now()-start<280);
      }
      return values;
    });
    assert(widths.every(w=>Math.abs(w-widths[0])<2),'Opening and closing must keep the main fields stable');
    // Switch from a wide workspace to a split window with the caret in the
    // main form. The tag edits must survive, and typing must keep working.
    await tags.click();
    const notes=page.locator('#contact-note');
    await notes.fill('AC');
    await notes.evaluate(n=>n.setSelectionRange(1,1));
    const changeScale=value=>page.locator('#font-size').evaluate((select,value)=>{
      select.value=value;
      select.dispatchEvent(new Event('change',{bubbles:true}));
    },value);
    await page.setViewportSize({width:960,height:720});
    await changeScale('1.25');
    await panel.waitFor({state:'hidden'});
    assert(await notes.evaluate(n=>n===document.activeElement));
    await page.keyboard.type('B');
    assert.equal(await notes.inputValue(),'ABC');
    await tags.click();
    assert(await choice('客户').isChecked());
    const findTag=panel.locator('[data-find-tag]');
    assert(await findTag.evaluate(n=>n===document.activeElement));
    await page.setViewportSize({width:1440,height:1000});
    await changeScale('1');
    assert(await findTag.evaluate(n=>n===document.activeElement));
    await page.keyboard.press('Escape');
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.locator('.directory-editor-details summary').click();
    await page.locator('#contact-tags-dialog').waitFor({state:'hidden'});
    await page.locator('#contact-form [type=submit]').click();
    await page.locator('#contact-editor').waitFor({state:'hidden'});
    const saved=await page.evaluate(()=>api('/api/mail/contacts?q=filter-b@example.test',{accountId:contactAccountId()}));
    assert.equal(saved[0].name,'尚未保存的姓名');assert.equal(saved[0].group_name,'');
    assert.equal(saved[0].profile.title,'工程师');
    assert.equal(saved[0].comm_profile.salutation,'李工您好');
    for (const name of ['客户','临时项目','负责人']) assert(saved[0].tags.some(t=>t.name===name));
    assert(!saved[0].tags.some(t=>t.name==='原分组'),'saving the editor must not restore a removed legacy tag');
    assert.deepEqual(errors,[]);
    console.log('PASS contact filters: compact layout, imported and personal tags, any/all matching, department chips, empty recovery, bulk add, active rename, pending badge, light/dark and narrow layouts');
  } finally {
    // A successful save can still be refreshing the directory badge.
    try {await page?.unrouteAll({behavior:'wait'});}
    finally {await browser.close();}
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
