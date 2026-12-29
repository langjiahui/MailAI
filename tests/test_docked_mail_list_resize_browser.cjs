// Isolated workspace_preview.py fixture; never point this test at a real mailbox.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('playwright');
(async()=>{
  for(const engine of [chromium,webkit]){
    const browser=await engine.launch();
    try{
      const page=await browser.newPage({viewport:{width:2048,height:1000},reducedMotion:'reduce'});
      await page.addInitScript(()=>localStorage.setItem('mailai.onboarding.v2',JSON.stringify({deferred:true,mailboxDone:true,aiDone:true})));
      await page.route('**/api/mail/folders',route=>route.fulfill({json:[{name:'INBOX',flags:['\\Inbox']},{name:'Projects',flags:[]}]}));
      await page.goto(process.env.MAILAI_FIXTURE_URL||'http://127.0.0.1:18799/');
      await page.locator('#app-preloader').waitFor({state:'hidden'});
      assert(await page.evaluate(()=>_systemConfig.accounts.every(a=>a.user.endsWith('@example.test'))));
      const handle=page.locator('[data-resizer="list"]');
      const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const sidebar=page.locator('#mailbox-sidebar');
      // Zooming changes the width available to the three panes even when the
      // native window stays put. Restoring 100% must restore preferred sizes.
      const paneWidths=()=>page.locator('.layout').evaluate(layout=>({
        columns:[...layout.querySelectorAll(':scope > .sidebar, :scope > .list-pane')].map(n=>n.clientWidth),
        overflow:layout.scrollWidth-layout.clientWidth,
        right:layout.querySelector('.reading-pane').getBoundingClientRect().right
      }));
      await page.setViewportSize({width:1025,height:660});
      await settle();
      const initialPaneWidths=(await paneWidths()).columns;
      for(const scale of [1.12,1.25,1]){
        await page.locator('#font-size').evaluate((n,z)=>{
          n.value=String(z);
          n.dispatchEvent(new Event('change',{bubbles:true}));
        },scale);
        await settle();
        const panes=await paneWidths();
        assert(panes.overflow<=1 && Math.abs(panes.right-1025)<=1,JSON.stringify({scale,panes}));
        if(scale===1)assert.deepEqual(panes.columns,initialPaneWidths);
      }
      await page.setViewportSize({width:900,height:875});
      await page.locator('#btn-mobile-nav').click();
      await page.waitForFunction(()=>document.getElementById('mailbox-sidebar').classList.contains('glass-selection-ready'));
      const drawerFrame=()=>sidebar.evaluate(node=>{
        const {x,y,width,height}=node.getBoundingClientRect();
        return {position:getComputedStyle(node).position,x,y,width,height};
      });
      const drawer=await drawerFrame();
      assert.equal(drawer.position,'fixed');
      await sidebar.evaluate(node=>{
        const filler=document.createElement('div');
        filler.id='drawer-scroll-fixture';
        filler.style.height='1800px';
        node.append(filler);
        node.scrollTop=node.scrollHeight;
      });
      await page.waitForFunction(()=>!document.getElementById('mailbox-sidebar').classList.contains('glass-selection-ready'));
      assert.deepEqual(await drawerFrame(),drawer,'Scrolling the selection out of view must not resize the drawer');
      await sidebar.evaluate(node=>{node.querySelector('#drawer-scroll-fixture').remove();node.scrollTop=0;});
      await page.waitForFunction(()=>document.getElementById('mailbox-sidebar').classList.contains('glass-selection-ready'));
      assert.deepEqual(await drawerFrame(),drawer,'Scrolling back to the selected folder preserves the drawer geometry');
      await page.locator('#sidebar-backdrop').click({position:{x:800,y:120}});
      await page.setViewportSize({width:2048,height:1000});
      await settle();
      const width=()=>page.locator('.list-pane').evaluate(n=>n.getBoundingClientRect().width/(parseFloat(getComputedStyle(document.body).zoom)||1));
      async function open(){
        await page.locator('#email-list .email-item').first().click();
        await page.waitForFunction(()=>!!selectedEmailDetail);
        await page.evaluate(()=>openAssistant());
        await page.waitForFunction(()=>document.body.classList.contains('assistant-docked'));
        await settle();
      }
      async function drag(delta){
        const box=await handle.boundingBox();
        await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
        await page.mouse.down();
        await page.mouse.move(box.x+box.width/2+delta,box.y+box.height/2,{steps:6});
        await page.mouse.up();await settle();
      }
      const savedSidebarMode=()=>page.evaluate(()=>localStorage.getItem(SIDEBAR_COMPACT_KEY));
      const initialSidebarMode=await savedSidebarMode();
      await open();const before=await width();
      await page.emulateMedia({reducedMotion:'no-preference'});
      const listHeaderWidth=()=>page.locator('.topbar').evaluate(node=>getComputedStyle(node).getPropertyValue('--workspace-list-width'));
      const toolbarWidth=await listHeaderWidth();
      const start=await handle.boundingBox();
      await page.mouse.move(start.x+start.width/2,start.y+start.height/2);
      await page.mouse.down();
      await page.mouse.move(start.x+start.width/2+80,start.y+start.height/2);
      await page.waitForFunction(before=>Math.abs(document.querySelector('.list-pane').getBoundingClientRect().width-before-80)<2,before);
      assert.equal(await listHeaderWidth(),toolbarWidth,'Search width stays fixed while the list separator is held');
      assert.equal(await page.locator('.list-pane').evaluate(node=>getComputedStyle(node).transitionProperty),'none');
      await page.mouse.up();
      await page.waitForFunction(before=>Math.abs(parseFloat(getComputedStyle(document.querySelector('.topbar')).getPropertyValue('--workspace-list-width'))-before-80)<2,before);
      await page.emulateMedia({reducedMotion:'reduce'});
      assert(Math.abs(await width()-before-80)<2,'Opening the assistant must not lock the mail list width');
      await drag(-48);assert(Math.abs(await width()-before-32)<2,'List can also shrink while docked');
      await handle.focus();await page.keyboard.press('ArrowRight');await settle();
      const saved=await width();assert(Math.abs(saved-before-48)<2,'Keyboard resizing still changes the rendered width');
      await page.evaluate(()=>closeAssistant());await settle();assert(Math.abs(await width()-saved)<2);
      await page.reload();await page.locator('#app-preloader').waitFor({state:'hidden'});await open();
      assert(Math.abs(await width()-saved)<2,'Saved list width survives reopening and reload');
      for(const [viewport,zoom] of [[1600,1],[2048,1.25],[1280,1],[2048,1]]){
        await page.setViewportSize({width:viewport,height:1000});
        await page.evaluate(zoom=>{document.body.style.zoom=zoom;document.documentElement.style.setProperty('--fz',zoom);updateAssistantPlacement();},zoom);await settle();
        if(await handle.isVisible()) {
          const beforeZoomDrag=await width();
          await drag(-36);
          if(viewport===2048)assert(Math.abs(await width()-Math.max(300,beforeZoomDrag-36/zoom))<2,`Drag follows physical pointer distance at UI zoom: ${zoom}, before ${beforeZoomDrag}, after ${await width()}`);
        }
        const geometry=await page.evaluate(()=>{
          const zoom=parseFloat(getComputedStyle(document.body).zoom)||1;
          return {overflow:document.documentElement.scrollWidth>innerWidth+1,reading:document.querySelector('.reading-pane').getBoundingClientRect().width/zoom};
        });
        assert(!geometry.overflow&&geometry.reading>=439,JSON.stringify({viewport,zoom,geometry}));
      }
      const sidebarHandle=page.locator('[data-resizer="sidebar"]');
      const rail=page.locator('#mailbox-rail');
      const panel=rail.locator('#mailbox-rail-facet');
      const folders=rail.locator('[data-rail-facet="server-folder-group"]');
      const categories=rail.locator('[data-rail-facet="ai-category-group"]');
      const labels=rail.locator('[data-rail-facet="mail-tag-group"]');
      const avatar=rail.locator('#mailbox-rail-account');
      const accountPicker=rail.locator('#mailbox-rail-accounts');
      const accountChoices=accountPicker.locator('[data-rail-account-id]');
      const allInboxes=accountPicker.locator('[data-rail-all-inboxes]');
      const inbox=rail.locator('[data-rail-folder="inbox"]');
      const sent=rail.locator('[data-rail-folder="sent"]');
      const favorites=rail.locator('[data-rail-folder="favorites"]');
      const unread=rail.locator('[data-rail-folder="unread"]');
      const drafts=rail.locator('[data-rail-folder="drafts"]');
      const assertPickerByShortcut=async shortcut=>{
        const origin=await shortcut.boundingBox();
        const menu=await accountPicker.boundingBox();
        const sidebar=await rail.boundingBox();
        assert(menu && origin && sidebar, 'The shortcut and its account picker should be visible');
        const bottom=sidebar.y+sidebar.height;
        const top=Math.max(sidebar.y+8,Math.min(origin.y,bottom-menu.height-8));
        assert(Math.abs(menu.y-top)<2 && Math.abs(menu.x-sidebar.x-sidebar.width-6)<2,
          'The account picker should sit beside its shortcut and fit in the sidebar');
      };
      const tooltip=locator=>locator.evaluate(node=>getComputedStyle(node,'::after').visibility);
      const hoverTooltip=async locator=>{
        await locator.hover();
        await page.waitForFunction(node=>getComputedStyle(node,'::after').visibility==='visible',await locator.elementHandle(),{timeout:3000});
      };
      await page.setViewportSize({width:1280,height:900});
      await settle();
      await page.evaluate(()=>setI18nLanguage('zh-CN'));
      const startStretch=async()=>{
        const box=await sidebarHandle.boundingBox();
        const x=box.x+box.width/2, y=box.y+box.height/2;
        await page.mouse.move(x,y);
        await page.mouse.down();
        return async delta=>{await page.mouse.move(x+delta,y,{steps:6});await settle();};
      };
      const stretch=async delta=>{
        const move=await startStretch();await move(delta);
        await page.mouse.up();
        await settle();
      };
      assert(await rail.isVisible() && await handle.isVisible(),'Narrow reading keeps the list beside the automatic rail');
      assert.equal(await savedSidebarMode(),initialSidebarMode,'Resizing the list keeps the sidebar preference');
      await sidebarHandle.press('Enter');
      await settle();
      assert(!await rail.isVisible(),'Manual expansion overrides the automatic rail');
      const startingWidth=Number(await sidebarHandle.getAttribute('aria-valuenow'));
      const preferredWidth=await page.evaluate(()=>readPaneSizes().sidebar);
      const startingLeft=(await sidebarHandle.boundingBox()).x;
      const layout=page.locator('.layout');
      const assistantMode=()=>page.evaluate(()=>document.body.classList.contains('assistant-split'));
      const wasSplit=await assistantMode();
      const chromeSidebarWidth=()=>page.evaluate(()=>document.documentElement.style.getPropertyValue('--mac-sidebar-width'));
      const initialChromeWidth=await chromeSidebarWidth();
      await hoverTooltip(sidebarHandle);
      assert.equal(await sidebarHandle.getAttribute('data-tooltip'),'向左拖动收起，向右拖动展开');
      const move=await startStretch();
      assert.equal(await tooltip(sidebarHandle),'hidden','The hint clears while dragging');
      for(const target of [175,145,110,0,135,100]) {
        await move(target-startingWidth);
        const expectedWidth=Math.max(56,target);
        const actualLeft=(await sidebarHandle.boundingBox()).x;
        assert(Math.abs(actualLeft-startingLeft+startingWidth-expectedWidth)<=1,'The separator tracks the pointer through intermediate widths');
        assert(!await layout.evaluate(node=>node.classList.contains('sidebar-compact')),'The sidebar mode stays put until release');
        assert.equal(await assistantMode(),wasSplit,'The assistant keeps its layout while the sidebar is being dragged');
        assert.equal(await chromeSidebarWidth(),initialChromeWidth,'Titlebar geometry stays fixed while dragging');
        assert.equal(await sidebarHandle.evaluate(node=>node.classList.contains('snap-ready')),target<126);
      }
      await page.keyboard.press('Escape');
      await page.mouse.up();
      assert(!await rail.isVisible(),'Canceled drag leaves the expanded sidebar in place');
      assert.equal(Number(await sidebarHandle.getAttribute('aria-valuenow')),startingWidth);
      await page.emulateMedia({reducedMotion:'no-preference'});
      const dragToSnap=await startStretch();
      await dragToSnap(105-startingWidth);
      await page.evaluate(()=>document.addEventListener('pointerup',()=>{
        window.sidebarStillSettling=document.querySelector('.layout').classList.contains('sidebar-resize-preview');
      },{once:true}));
      // Hold the first snap at its starting position while Playwright re-grabs the handle.
      await page.evaluate(()=>document.addEventListener('pointerup',()=>{
        const now=performance.now.bind(performance);
        performance.now=()=>now()+10000;
      },{capture:true,once:true}));
      await page.mouse.up();
      assert(await page.evaluate(()=>window.sidebarStillSettling),'Release starts a brief settle animation');
      const interruptedHandle=await sidebarHandle.boundingBox();
      await page.mouse.move(interruptedHandle.x+interruptedHandle.width/2,interruptedHandle.y+interruptedHandle.height/2);
      await page.mouse.down();
      const caughtHandle=await sidebarHandle.boundingBox();
      assert(Math.abs(caughtHandle.x-interruptedHandle.x)<1,'Re-grabbing a snap starts at the current handle position');
      await page.evaluate(()=>{delete performance.now;});
      const collapsedPreference=page.waitForRequest(request=>request.url().endsWith('/api/ui-preferences') &&
        request.method()==='POST' && request.postDataJSON()?.preferences?.['mailai.workspace.sidebarCompact.v1']==='1');
      await page.mouse.up();
      await page.waitForFunction(()=>document.querySelector('.layout').classList.contains('sidebar-compact'));
      const write=await collapsedPreference;
      assert.deepEqual(write.postDataJSON().preferences,{'mailai.workspace.sidebarCompact.v1':'1'},'Snap saves only the changed preference');
      assert((await write.response())?.ok(),'The server acknowledged the collapsed sidebar preference');
      await page.waitForFunction(()=>document.documentElement.style.getPropertyValue('--mac-sidebar-width')==='56px');
      await page.emulateMedia({reducedMotion:'reduce'});
      await settle();
      assert(await rail.isVisible(),'Dragging left reveals the icon rail');
      const originalAccount=await page.evaluate(()=>activeMailAccount());
      assert.equal(await avatar.getAttribute('aria-label'),'所有收件箱 · 切换邮箱');
      assert(await avatar.locator('[data-rail-all-mark]').isVisible());
      assert(!await avatar.locator('[data-rail-account-mark]').isVisible());
      const avatarBox=await avatar.boundingBox();
      const railBox=await rail.boundingBox();
      assert(railBox.y+railBox.height-avatarBox.y-avatarBox.height<=20,'The avatar is anchored to the bottom of the rail');
      const assertRailTooltip = async button => {
        const tip = page.locator('#mailbox-rail-tooltip');
        await page.waitForFunction(node => {
          const tip = document.getElementById('mailbox-rail-tooltip');
          return tip.textContent === node.dataset.tooltip && getComputedStyle(tip).visibility === 'visible';
        }, await button.elementHandle());
        const box = await button.boundingBox();
        const label = await tip.boundingBox();
        assert(label.x >= box.x + box.width && Math.abs(label.y + label.height/2 - box.y - box.height/2) < 2,
          'The full label stays beside its shortcut');
        assert(await tip.evaluate(node => {
          const rect = node.getBoundingClientRect();
          const y = rect.top + rect.height/2;
          node.style.pointerEvents = 'auto';
          try {
            return [rect.left + 3, rect.right - 3].every(x => document.elementFromPoint(x,y) === node);
          } finally { node.style.removeProperty('pointer-events'); }
        }), 'Both ends of the tooltip are above the mail list and outside the scroll clip');
      };
      await avatar.hover();
      await assertRailTooltip(avatar);
      await favorites.hover();
      await assertRailTooltip(favorites);
      await page.setViewportSize({width:1280,height:450});
      const scrolled = await rail.locator('.rail-shortcuts').evaluate(node => {
        node.scrollTop = 80;
        return node.scrollTop;
      });
      assert(scrolled > 0);
      await favorites.hover();
      await assertRailTooltip(favorites);
      await page.mouse.move(600,200);
      // macOS WebKit uses Option-Tab to include buttons in keyboard navigation.
      await drafts.press(engine === webkit && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
      assert(await favorites.evaluate(node => node.matches(':focus-visible')));
      await assertRailTooltip(favorites);
      await page.setViewportSize({width:1280,height:900});
      await settle();
      assert.equal(await inbox.getAttribute('data-tooltip'),'所有收件箱');
      assert.equal(await sent.getAttribute('data-tooltip'),'已发送 · 请选择邮箱');
      assert.equal(await favorites.getAttribute('aria-label'),'我的收藏 · 请选择邮箱');
      assert(await handle.isVisible(),'The collapsed sidebar allows the list to stay visible beside the assistant');
      assert.equal(await sidebarHandle.getAttribute('aria-valuenow'),'56');
      const bounds=await page.evaluate(()=>{
        const nodes=['#mailbox-rail','.list-pane','.reading-pane','#assistant-panel'];
        return nodes.map(selector=>{
          const rect=document.querySelector(selector).getBoundingClientRect();
          return {left:rect.left,right:rect.right,width:rect.width};
        });
      });
      assert(bounds.every((rect,i)=>rect.width>0 && (i===0 || rect.left>=bounds[i-1].right-1)),JSON.stringify(bounds));
      assert(Math.abs(bounds[2].right-bounds[3].left)<2 && bounds[2].width>=439,JSON.stringify(bounds));
      await folders.click();
      assert.equal(await folders.getAttribute('aria-expanded'),'true');
      assert(await accountPicker.isVisible());
      await assertPickerByShortcut(folders);
      assert(!await panel.isVisible());
      await page.evaluate(()=>setI18nLanguage('en'));
      await settle();
      assert.equal(await folders.getAttribute('aria-label'),'Server Folders · Choose an account');
      assert.equal(await labels.getAttribute('aria-label'),'Custom categories');
      assert.equal(await avatar.getAttribute('aria-label'),'All inboxes · Switch mailbox');
      assert.equal(await inbox.getAttribute('aria-label'),'All inboxes');
      assert.equal(await sent.getAttribute('data-tooltip'),'Sent · Choose an account');
      assert.equal(await sidebarHandle.getAttribute('data-tooltip'),'Drag left to collapse or right to expand');
      assert(Math.abs((await page.locator('#assistant-panel').boundingBox()).width-bounds[3].width)<2,
        'The folder flyout does not reserve space in the docked layout');
      await page.evaluate(()=>setI18nLanguage('zh-CN'));
      assert.equal(await folders.getAttribute('aria-label'),'服务端文件夹 · 请选择邮箱');
      await page.keyboard.press('Escape');
      assert.equal(await folders.getAttribute('aria-expanded'),'false');
      assert(await folders.evaluate(button=>button===document.activeElement));
      await inbox.click();
      await page.waitForFunction(()=>unifiedMailbox);
      assert.equal(await folders.getAttribute('aria-expanded'),'false');
      await unread.click();
      await page.waitForFunction(()=>unifiedMailbox && currentFilter.unread);
      await page.locator('#mailbox-transition').waitFor({state:'hidden'});
      assert.equal(await unread.getAttribute('aria-current'),'page');
      assert.equal(await unread.getAttribute('data-tooltip'),'未读邮件 · 所有收件箱');
      assert(await page.evaluate(()=>allEmails.length>0 && allEmails.every(mail=>!mail.is_read)));
      await inbox.click();
      await page.waitForFunction(()=>unifiedMailbox && !currentFilter.unread);
      const other=await page.evaluate(()=>_systemConfig.accounts.find(account=>!account.active));
      const foreignMail=page.locator(`.email-item[data-account-id="${other.id}"]`).first();
      const foreignId=Number(await foreignMail.getAttribute('data-id'));
      await foreignMail.click();
      await page.waitForFunction(({id,account})=>selectedEmailDetail?.id===id && selectedEmailAccountId===account && unifiedMailbox,{id:foreignId,account:other.id});
      assert.equal(await page.locator('#list-title').textContent(),'所有收件箱');
      await drafts.click();
      assert(await accountPicker.isVisible());
      await assertPickerByShortcut(drafts);
      assert.match(await accountPicker.locator('p').textContent(),/草稿箱.*请选择邮箱/);
      assert.equal(await allInboxes.count(),0,'A mailbox-specific chooser only offers individual accounts');
      assert(await page.evaluate(()=>unifiedMailbox&&!specialMailbox));
      await page.keyboard.press('Escape');
      assert(await drafts.evaluate(node=>node===document.activeElement));
      await avatar.press('Enter');
      assert.equal(await avatar.getAttribute('aria-expanded'),'true');
      assert.equal(await accountChoices.count(),2);
      const currentChoice=accountPicker.locator('[aria-current="true"]');
      assert.equal(await currentChoice.getAttribute('data-rail-all-inboxes'),'');
      assert.match(await currentChoice.textContent(),/所有收件箱/);
      assert(await currentChoice.evaluate(node=>node===document.activeElement));
      const pickerBox=await accountPicker.boundingBox();
      assert(pickerBox.x>=railBox.x+railBox.width && pickerBox.y>=railBox.y &&
        Math.abs(railBox.y+railBox.height-pickerBox.y-pickerBox.height-10)<2,
        'The avatar picker should remain at the bottom');
      await page.keyboard.press('Escape');
      assert(!await accountPicker.isVisible());
      assert(await avatar.evaluate(node=>node===document.activeElement));
      await avatar.click();
      await accountPicker.locator(`[data-rail-account-id="${other.id}"]`).click();
      await page.waitForFunction(id=>activeMailAccount()?.id===id,other.id);
      await page.locator('#mailbox-transition').waitFor({state:'hidden'});
      await page.waitForFunction(user=>document.querySelector('#mailbox-rail-account').dataset.tooltip.startsWith(`当前邮箱 · ${user} · `) && document.querySelector('#mailbox-rail-account').dataset.tooltip.endsWith('切换邮箱'),other.user);
      const otherUnread=await page.evaluate(id=>_systemConfig.accounts.reduce((s,a)=>s+(a.id===id?0:Math.max(0,Number(a.unread)||0)),0),other.id);
      if(otherUnread>0){
        assert.equal(await avatar.locator('[data-rail-account-unread]').isVisible(),true);
        assert.equal(await avatar.locator('[data-rail-account-unread]').textContent(),otherUnread>99?'99+':String(otherUnread));
        assert.equal(await avatar.getAttribute('data-tooltip'),`当前邮箱 · ${other.user} · 其他邮箱 ${otherUnread} 封未读 · 切换邮箱`);
      }else{
        assert.equal(await avatar.locator('[data-rail-account-unread]').isHidden(),true);
        assert.equal(await avatar.getAttribute('data-tooltip'),`当前邮箱 · ${other.user} · 切换邮箱`);
      }
      assert(!await accountPicker.isVisible());
      assert(await avatar.locator('[data-rail-account-mark]').isVisible());
      await avatar.click();
      const totalUnread=await page.evaluate(()=>_systemConfig.accounts.reduce((s,a)=>s+Math.max(0,Number(a.unread)||0),0));
      if(totalUnread>0)assert.equal(await allInboxes.locator('.rail-account-count').textContent(),totalUnread>99?'99+':String(totalUnread));
      // A background summary refresh can land between Playwright calls. Observe
      // the synthetic count in the same turn and never restore stale snapshots.
      const badges=await page.evaluate(id=>{
        const target=_systemConfig.accounts.find(a=>a.id!==id);
        const before=target.unread;
        try {
          target.unread=105;
          renderSidebarAccounts();
          return [
            !!document.getElementById('mailbox-rail-accounts').getClientRects().length,
            document.querySelector('#mailbox-rail-account [data-rail-account-unread]').textContent,
            document.querySelector(`#mailbox-rail-accounts [data-rail-account-id="${CSS.escape(target.id)}"] .rail-account-count`).textContent,
          ];
        } finally {
          target.unread=before;
          renderSidebarAccounts();
        }
      },other.id);
      assert(await accountPicker.isVisible(),'Updating unread counts must not close the open account picker');
      assert.deepEqual(badges,[true,'99+','99+'],'The picker stays open and both unread counts are capped');
      await page.keyboard.press('Escape');
      assert(!await accountPicker.isVisible());
      assert.equal(await inbox.getAttribute('data-tooltip'),`收件箱 · ${other.user}`);
      assert.equal(await sent.getAttribute('data-tooltip'),`已发送 · ${other.user}`);
      assert.equal(await favorites.getAttribute('data-tooltip'),`我的收藏 · ${other.user}`);
      await unread.click();
      await page.waitForFunction(()=>!unifiedMailbox && currentFilter.status==='inbox' && currentFilter.unread);
      assert.equal(await unread.getAttribute('data-tooltip'),`未读邮件 · ${other.user}`);
      await drafts.click();
      await page.waitForFunction(()=>specialMailbox==='drafts' && !currentFilter.unread);
      assert(await rail.locator('[data-rail-folder="trash"]').isVisible());
      assert(await rail.locator('[data-rail-folder="local_archive"]').isVisible());
      await inbox.click();
      await page.waitForFunction(id=>!unifiedMailbox && selectedMailboxAccountId===id && currentFilter.status==='inbox' && !specialMailbox,other.id);
      await page.locator('#mailbox-transition').waitFor({state:'hidden'});
      assert.equal(await page.locator('#list-title').textContent(),'收件箱');
      assert(await page.evaluate(()=>allEmails.length>0 && allEmails.every(mail=>!mail._account_id || mail._account_id===activeMailAccount().id)));
      await avatar.click();
      assert.equal(await currentChoice.getAttribute('data-rail-account-id'),other.id);
      await allInboxes.click();
      await page.waitForFunction(()=>unifiedMailbox);
      assert.equal(await inbox.getAttribute('data-tooltip'),'所有收件箱');
      await sent.click();
      await assertPickerByShortcut(sent);
      assert.equal(await sent.getAttribute('aria-expanded'),'true');
      assert.match(await accountPicker.locator('p').textContent(),/已发送.*请选择邮箱/);
      await page.evaluate(()=>setI18nLanguage('en'));
      assert.equal(await accountPicker.locator('p').textContent(),'Sent · Choose an account');
      await page.evaluate(()=>setI18nLanguage('zh-CN'));
      const openPickerViewport=page.viewportSize();
      await page.setViewportSize({...openPickerViewport,height:450});
      await settle();
      await assertPickerByShortcut(sent);
      await page.setViewportSize(openPickerViewport);
      await settle();
      await assertPickerByShortcut(sent);
      assert(await page.evaluate(()=>unifiedMailbox&&!specialMailbox));
      await accountPicker.locator(`[data-rail-account-id="${other.id}"]`).click();
      await page.waitForFunction(id=>!unifiedMailbox&&specialMailbox==='sent'&&activeMailAccount()?.id===id,other.id);
      await avatar.click();
      await allInboxes.click();
      await page.waitForFunction(()=>unifiedMailbox);
      await folders.click();
      assert(await page.evaluate(()=>unifiedMailbox&&!currentServerFolder));
      await accountPicker.locator(`[data-rail-account-id="${other.id}"]`).click();
      await panel.waitFor();
      await panel.locator('[data-server-folder="Projects"]').click();
      await page.waitForFunction(()=>!unifiedMailbox && currentServerFolder==='Projects');
      assert(!await panel.isVisible());
      await avatar.click();
      await accountPicker.locator(`[data-rail-account-id="${originalAccount.id}"]`).click();
      await page.waitForFunction(id=>activeMailAccount().id===id&&!unifiedMailbox&&!currentServerFolder,originalAccount.id);
      await page.locator('#mailbox-transition').waitFor({state:'hidden'});
      await categories.hover();
      const category=panel.locator('[data-filter="category"]').first();
      await category.waitFor();
      const categoryName=await category.getAttribute('data-value');
      await category.hover();
      await page.waitForTimeout(280);
      await category.click();
      await page.waitForFunction(value=>currentFilter.category===value,categoryName);
      assert(!await panel.isVisible());
      assert(await categories.evaluate(node=>node.classList.contains('active')));
      const tagName=`Rail label ${engine.name()}`;
      await page.evaluate(async name=>{
        await api('/api/mail/tags',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name})});
        await window.mailaiRefreshTags(activeMailAccount().id);
        await loadData({requireFresh:true});
      },tagName);
      await labels.press('Enter');
      const tag=panel.locator(`[data-mail-tag="${tagName}"]`);
      await tag.click();
      await page.waitForFunction(name=>currentFilter.mailTags.includes(name),tagName);
      assert(await panel.isVisible());
      await page.keyboard.press('Escape');
      assert(await labels.evaluate(node=>node===document.activeElement));
      assert(await page.locator('#mailbox-sidebar #mail-tag-group').count());
      await sent.click();
      await page.waitForFunction(()=>specialMailbox==='sent');
      assert.equal(await sent.getAttribute('aria-current'),'page');
      await page.setViewportSize({width:1100,height:520});
      await page.waitForFunction(()=>document.body.classList.contains('assistant-rail-overlay'));
      assert(await rail.isVisible());
      assert(await page.locator('.list-pane').isVisible());
      assert(!await page.locator('#assistant-dock-divider').isVisible());
      await labels.hover();
      await panel.waitFor();
      const shortPanel=await panel.boundingBox();
      assert(shortPanel.y>=0&&shortPanel.y+shortPanel.height<=520);
      await page.setViewportSize({width:900,height:900});
      assert(!await rail.isVisible());
      await page.setViewportSize({width:1280,height:900});
      assert(await rail.isVisible());
      assert.equal(await savedSidebarMode(),'1');
      await page.reload();
      await page.locator('#app-preloader').waitFor({state:'hidden'});
      await page.waitForFunction(()=>window.mailaiMailboxRail && innerWidth===1280);
      assert.equal(await page.evaluate(()=>window.mailaiPreferenceSeed[SIDEBAR_COMPACT_KEY]),'1');
      assert.equal(await savedSidebarMode(),'1');
      assert(await rail.isVisible(),'The manually collapsed state survives reload');
      await page.waitForFunction(id=>!unifiedMailbox&&selectedMailboxAccountId===id&&currentFilter.status==='inbox',originalAccount.id);
      assert.equal(await inbox.getAttribute('data-tooltip'),`收件箱 · ${originalAccount.user}`);
      await stretch(90);
      assert(!await rail.isVisible(),'Dragging right expands the normal sidebar');
      assert.equal(Number(await sidebarHandle.getAttribute('aria-valuenow')),preferredWidth,'Expanding past the snap point restores the preferred width');
      await page.evaluate(()=>{localStorage.setItem(SERVER_FOLDER_VISIBILITY_KEY,'true');applyServerFolderVisibility();});
      await page.locator('#account-mailbox-nav [data-account-action="unified"]').click();
      await page.waitForFunction(()=>unifiedMailbox);
      await page.locator('#mailbox-transition').waitFor({state:'hidden'});
      assert(await page.locator('.server-folder-scope-hint').isVisible());
      assert(!await page.locator('#server-folder-nav').isVisible());
      const expandedCategory=page.locator('#mailbox-sidebar #category-nav [data-filter="category"]').first();
      const expandedCategoryName=await expandedCategory.getAttribute('data-value');
      await expandedCategory.click();
      await page.waitForFunction(value=>unifiedMailbox&&currentFilter.category===value,expandedCategoryName);
      await page.evaluate(()=>refreshMailboxIfChanged(true));
      assert(await page.evaluate(()=>unifiedMailbox));
      assert.match(await page.locator('#list-title').textContent(),/^所有收件箱/);
      await page.locator(`.sidebar-account-head[data-account-id="${other.id}"]`).click();
      // The sidebar highlights the selection before account activation finishes.
      // Finish that navigation before replacing the config with a single account.
      await page.waitForFunction(id=>!unifiedMailbox&&selectedMailboxAccountId===id&&activeMailAccount()?.id===id&&currentFilter.status==='inbox',other.id);
      await page.locator('#mailbox-transition').waitFor({state:'hidden'});
      assert(await page.locator('#server-folder-nav').isVisible());
      assert(!await page.locator('.server-folder-scope-hint').isVisible());
      await sidebarHandle.focus();
      await page.keyboard.press('Home');
      assert(await rail.isVisible(),'The separator can collapse with the keyboard');
      assert.equal(await inbox.getAttribute('aria-current'),'page');
      assert.equal(await inbox.getAttribute('data-tooltip'),`收件箱 · ${other.user}`);
      const singleUser=await page.evaluate(async()=>{
        const account=activeMailAccount();
        await loadSystemConfig({..._systemConfig,accounts:[account]});
        return account.user;
      });
      assert.equal(singleUser,other.user);
      assert(await avatar.isVisible());
      assert.equal(await avatar.getAttribute('aria-label'),`当前邮箱 · ${singleUser}`);
      assert.equal(await inbox.getAttribute('data-tooltip'),`收件箱 · ${singleUser}`);
      await avatar.click();
      assert.equal(await accountChoices.count(),1);
      assert.match(await accountPicker.locator('[aria-current="true"]').textContent(),new RegExp(singleUser));
      assert.equal(await accountPicker.locator('button').count(),1,'The avatar menu only lists accounts');
      assert.equal(await allInboxes.count(),0);
      await inbox.click();
      assert(!await accountPicker.isVisible());
      await page.waitForFunction(()=>!unifiedMailbox && !specialMailbox && currentFilter.status==='inbox');
      await sent.click();
      await page.waitForFunction(()=>specialMailbox==='sent');
      assert(!await accountPicker.isVisible(),'A single account can open Sent directly');
      await sidebarHandle.focus();
      await page.keyboard.press('ArrowRight');
      assert(!await rail.isVisible(),'The separator can expand with the keyboard');
      await page.waitForFunction(()=>localStorage.getItem(SIDEBAR_COMPACT_KEY)==='0');
      console.log(`PASS ${engine.name()}: docked list drag, keyboard, reopen/reload, narrow layouts and zoom`);
    }finally{await browser.close();}
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
