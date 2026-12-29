// Start workspace_preview.py with MAILAI_REWARD_MOTION_FIXTURE=1 for temporary theme credits.
// Isolated fixture only; never opens a real mailbox or changes credentials.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {chromium, webkit} = require('playwright');
(async () => {
  const engine = process.env.MAILAI_BROWSER === 'webkit' ? webkit : chromium;
  const browser = await engine.launch({headless:true});
  const errors = [];
  const tabs = ['preferences','account','ai','xiaoyou','remote','maintenance','guide','about'];
  try {
    const page = await browser.newPage({viewport:{width:1512,height:1000},reducedMotion:'reduce'});
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(process.env.MAILAI_TEST_URL || 'http://127.0.0.1:18795/?shell=macos');
    await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.waitForFunction(()=>document.body.dataset.petStage);
    await page.evaluate(async()=>{
      for (const item of ['theme_monochrome','theme_baowu']) await api('/api/companion/purchase',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({item,token:crypto.randomUUID()})});
      await mailaiPet.refresh();
    });
    for(const tab of tabs) await page.evaluate(tab=>showSystemView(tab),tab);
    // Check content bounds, independently of the idle scrollbar's visibility.
    await page.evaluate(()=>setI18nLanguage('zh-CN'));
    // Each category owns its scrolling. Verify actual hit targets at all
    // supported zoom levels, including split, low and ultrawide windows.
    for (const [width,height,scale] of [
      [900,640,1], [900,640,1.25], [1280,720,1.25], [1280,720,1],
      [1366,768,1], [1440,900,1.25], [1920,1050,1], [1152,540,1.12],
      [720,900,1.25], [1024,768,1.12], [2560,1080,.92], [3440,1440,1.25], [1512,875,1],
    ]) {
      await page.setViewportSize({width,height});
      await page.evaluate(scale=>{document.body.style.zoom=scale;document.documentElement.style.setProperty('--fz',scale);},scale);
      for (const tab of tabs) {
        const issues = await page.evaluate(tab=>{
          selectSystemTab(tab);
          const panel=document.querySelector(`[data-system-panel="${tab}"]`);
          panel.scrollTop=0;
          const bounds=panel.getBoundingClientRect(), header=document.querySelector('.system-header');
          const top=header.getBoundingClientRect().top, issues=[];
          const content=panel.querySelector('.settings-page-intro').getBoundingClientRect();
          const orb=document.querySelector('#assistant-orb').getBoundingClientRect();
          const edge=innerWidth-bounds.right, gap=bounds.right-content.right;
          if (edge<0 || edge>8 || gap<40 || content.right>header.getBoundingClientRect().right+1)
            issues.push({message:'Scrollbar must be outside the cards at the window edge',edge,gap});
          if (orb.width && (orb.left<content.right || orb.right>bounds.right-10))
            issues.push({message:'Launcher must fit between the cards and scrollbar',left:orb.left,right:orb.right});
          const controls=[...panel.querySelectorAll('input,select,textarea,button,summary,a[href]')].filter(el=>
            el.getClientRects().length && !el.closest('details:not([open]) > :not(summary)'));
          if (!controls.length || bounds.bottom>innerHeight+2 || bounds.top<header.getBoundingClientRect().bottom-2
              || panel.scrollWidth>panel.clientWidth+2) issues.push('panel bounds');
          for (const el of controls) {
            el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
            const r=el.getBoundingClientRect(), target=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
            if (r.left<bounds.left-2 || r.right>content.right+2 || r.top<bounds.top-2 || r.bottom>bounds.bottom+2
                || (!el.matches(':disabled') && !el.contains(target) && !el.closest('label')?.contains(target))) {
              issues.push({id:el.id||el.className||el.name,hit:target?.id||target?.className,top:r.top,bottom:r.bottom});
            }
          }
          panel.scrollTop=panel.scrollHeight;
          const end=panel.lastElementChild.getBoundingClientRect().bottom;
          if (end>bounds.bottom+2 || top!==header.getBoundingClientRect().top || document.scrollingElement.scrollTop) issues.push('panel end or header');
          panel.scrollTop=0;
          return issues;
        },tab);
        assert.deepEqual(issues,[],JSON.stringify({width,height,scale,tab,issues}));
      }
    }
    await page.setViewportSize({width:1280,height:720});
    await page.evaluate(()=>{
      document.body.style.zoom=1;document.documentElement.style.setProperty('--fz',1);selectSystemTab('preferences');
    });
    const help=page.locator('.preferences-help input');
    const example=page.locator('[data-i18n="semantic.cardDesc"]');
    assert(await help.isChecked() && await example.isVisible(),'Descriptions are shown by default');
    await help.press('Space');
    assert(await example.isHidden());
    assert(await page.locator('[data-i18n="semantic.enableHint"]').isVisible(),'Download size and scope remain visible');
    await help.press('Space');
    assert(await example.isVisible());
    assert(await page.locator('[data-i18n="semantic.note"]').isVisible());
    assert(await page.locator('.preference-help-text').evaluateAll(nodes=>nodes.every(n=>n.getClientRects().length)));
    // Use the real radio buttons as well as the layout matrix. Changing
    // the zoom must not leave the newly selected control behind the header.
    await page.setViewportSize({width:900,height:640});
    for (const value of ['1.12','1.25','0.92','1']) {
      const choice=page.locator(`[name="font-size-choice"][value="${value}"]`);
      await choice.check();
      await page.waitForFunction(value=>Number(getComputedStyle(document.documentElement).getPropertyValue('--fz'))===Number(value),value);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert(await choice.evaluate(n=>{
        const r=n.getBoundingClientRect(),bounds=n.closest('.system-panel').getBoundingClientRect();
        return n.checked && r.top>=bounds.top-1 && r.bottom<=bounds.bottom+1 && n===document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      }),`Selected font size ${value} stays visible after reflow`);
    }
    const out = 'build/settings-preview'; fs.mkdirSync(out,{recursive:true});
    let cases = 0;
    for(const theme of ['', 'theme_monochrome', 'theme_baowu']) {
      await page.evaluate(async theme=>{
        await api('/api/companion/equip',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slot:'theme',item:theme})});await mailaiPet.refresh();
      },theme);
      for(const mode of ['light','dark']) for(const language of ['zh-CN','en']) {
        await page.evaluate(({mode,language})=>{applyTheme(mode);setI18nLanguage(language);document.getElementById("interface-language").value=language;syncPreferenceChoices();},{mode,language});
        for(const [width,scale] of [[390,1],[720,1.25],[900,1],[1200,1.25],[1512,1],[1920,1.25],[2560,1],[3440,1]]) {
          await page.setViewportSize({width,height:1000});
          await page.evaluate(scale=>{document.body.style.zoom=scale;document.documentElement.style.setProperty('--fz',scale);},scale);
          for(const tab of tabs) {
            await page.evaluate(tab=>{selectSystemTab(tab);document.querySelector(`[data-system-panel="${tab}"]`).scrollTop=0;},tab);
            const context = {theme,mode,language,width,scale,tab};
            const geometry = await page.locator(`[data-system-panel="${tab}"]`).evaluate(panel=>{
              const bounds = panel.getBoundingClientRect();
              const selectors = '.preference-card,.account-directory,.account-detail,.connection-card,.diagnostic-card,.remote-setup-guide,.help-topic,.help-toolbar,.author-trust-card,.app-update-card';
              const cards = [...panel.querySelectorAll(selectors)].filter(n=>n.getClientRects().length);
              const escaped = cards.filter(n=>{const r=n.getBoundingClientRect();return r.left<bounds.left-2 || r.right>bounds.right+2 || n.scrollWidth>n.clientWidth+2;}).map(n=>({class:n.className,scroll:n.scrollWidth,client:n.clientWidth,left:n.getBoundingClientRect().left,right:n.getBoundingClientRect().right}));
              const close=document.querySelector('#btn-close-system').getBoundingClientRect();
              return {overflow:panel.scrollWidth>panel.clientWidth+2,escaped,bounds:{left:bounds.left,right:bounds.right},close:{top:close.top,bottom:close.bottom,right:close.right},pageOverflow:document.documentElement.scrollWidth>innerWidth+1,overflowing:[...document.body.querySelectorAll("*")].filter(n=>n.getClientRects().length && n.getBoundingClientRect().right>innerWidth+1).slice(0,12).map(n=>({tag:n.tagName,id:n.id,cls:n.className,right:n.getBoundingClientRect().right}))};
            });
            assert(!geometry.overflow && !geometry.pageOverflow && !geometry.escaped.length,JSON.stringify({context,geometry}));
            if(tab==='preferences'){
              const layout=await page.locator('.preference-grid').evaluate(grid=>{
                const rect=selector=>{const r=grid.querySelector(selector).getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width};};
                const previews=[...grid.querySelectorAll('.theme-preview,.mail-view-preview,.density-preview,.font-size-preview')];
                return {
                  previewCount:previews.filter(n=>n.getBoundingClientRect().width>0 && n.getBoundingClientRect().height>0).length,
                  display:rect('.device-preferences'),sync:rect('.sync-preferences'),semantic:rect('.semantic-preferences'),notifications:rect('.notification-preferences'),
                  theme:rect('.theme-settings'),font:rect('.font-size-settings'),language:rect('.language-settings'),
                  view:rect('.mail-list-view-settings'),density:rect('.density-settings:not(.mail-list-view-settings)'),
                  avatars:rect('label[for="show-mail-list-avatars"]'),
                  cards:rect('.mail-list-view-settings label:first-child'),table:rect('.mail-list-view-settings label:last-child'),
                };
              });
              assert.equal(layout.previewCount,3+2+2+4,JSON.stringify({context,message:'All appearance, mail, density and font previews stay visible'}));
              assert(Math.abs(layout.semantic.left-layout.sync.left)<2&&layout.semantic.top>=layout.sync.bottom-2,'Search follows sync without leaving an empty left column');
              assert(layout.display.width>=layout.notifications.width-2,'Display settings retain the main content width');
              const groups = [[layout.theme,layout.font,layout.language],[layout.view,layout.density,layout.avatars]];
              for (const group of groups) {
                assert(group.every((item,i)=>i===0 || Math.abs(item.left-group[0].left)<2 && item.top>=group[i-1].bottom-2),
                  JSON.stringify({context,message:'Related preferences share a column in reading order',group}));
              }
              assert(layout.view.top>=layout.language.bottom && Math.abs(layout.theme.left-layout.view.left)<2,'Mail layout follows the full display section');
              if (width===390) assert(layout.table.top>=layout.cards.bottom-2,'Narrow panels stack complete mail previews');
              if (width>=1512) assert(layout.table.left>=layout.cards.right && Math.abs(layout.cards.top-layout.table.top)<2,'Wide panels compare both mail previews side by side');
            }
            assert(geometry.close.top>=0 && geometry.close.bottom<=1000 && geometry.close.right<=width+1,JSON.stringify({context,geometry}));
            assert.equal(await page.locator('#system-tabs [aria-current="page"]').getAttribute('data-system-tab'),tab);
            const navVisible=await page.locator('#system-tabs [aria-current="page"]').evaluate(button=>{
              const nav=button.parentElement.getBoundingClientRect(),r=button.getBoundingClientRect();
              return r.left>=nav.left-2 && r.right<=nav.right+2 && r.top>=nav.top-2 && r.bottom<=nav.bottom+2;
            });
            assert(navVisible,JSON.stringify({context,message:'Selected category must remain visible in both navigation layouts'}));
            if((width===1512 && mode==='light' && language==='zh-CN' && theme==='') || (width===2560 && mode==='dark' && language==='en' && theme==='theme_baowu') || (width===390 && mode==='dark' && language==='en' && theme==='theme_monochrome')) {
              await page.screenshot({path:`${out}/${tab}-${theme||'default'}-${mode}-${language}-${width}-${process.env.MAILAI_BROWSER||'chromium'}.png`});
            }
            if(width===1512) {
              const failures=await page.locator(`[data-system-panel="${tab}"]`).evaluate(root=>{
                const ctx=document.createElement('canvas').getContext('2d');
                const paint=color=>{ctx.fillStyle=color;ctx.fillRect(0,0,1,1);};
                const luminance=rgb=>rgb.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
                return [...root.querySelectorAll('h3,h4,legend,small,.form-hint,.preference-note,.settings-page-intro p,.author-trust-card p,.author-boundary p,button:not(:disabled)')]
                  .filter(n=>n.getClientRects().length && n.textContent.trim() && !n.closest('fieldset:disabled'))
                  .map(n=>{
                    const chain=[];for(let parent=n;parent;parent=parent.parentElement)chain.unshift(parent);
                    ctx.clearRect(0,0,1,1);paint('#fff');chain.forEach(parent=>paint(getComputedStyle(parent).backgroundColor));
                    const bg=luminance([...ctx.getImageData(0,0,1,1).data]);
                    ctx.clearRect(0,0,1,1);paint(getComputedStyle(n).color);const fg=luminance([...ctx.getImageData(0,0,1,1).data]);
                    return {text:n.textContent.trim().slice(0,60),ratio:(Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05)};
                  }).filter(n=>n.ratio<4.5);
              });
              assert.deepEqual(failures,[],JSON.stringify({context,failures}));
            }
            cases++;
          }
        }
      }
    }
    // Wider platform fonts and enlarged English text must not push the cleanup
    // action group past the narrow maintenance card.
    await page.setViewportSize({width:390,height:1000});
    await page.evaluate(()=>{
      document.body.style.zoom='1';document.documentElement.style.setProperty('--fz','1');
      setI18nLanguage('en');showSystemView('maintenance');
      document.querySelectorAll('.maintenance-cleanup-footer :is(span,button)').forEach(n=>n.style.fontSize='16px');
    });
    const cleanupOverflow=await page.locator('.server-cleanup-card').evaluate(card=>card.scrollWidth>card.clientWidth+2);
    assert(!cleanupOverflow,'Enlarged English cleanup actions must wrap inside the card');
    await page.evaluate(()=>document.querySelectorAll('.maintenance-cleanup-footer :is(span,button)').forEach(n=>n.style.removeProperty('font-size')));
    // Real preference interactions still work after the controls are regrouped.
    await page.setViewportSize({width:1512,height:1000});
    await page.evaluate(()=>{document.body.style.zoom='1';document.documentElement.style.setProperty('--fz','1');setI18nLanguage('en');showSystemView('preferences');});
    await page.locator('input[name="mail-list-view-choice"][value="table"]').check();
    assert.equal(await page.locator('#mail-list-view').inputValue(),'table');
    await page.locator('input[name="mail-list-view-choice"][value="cards"]').check();
    const avatars=page.locator('#show-mail-list-avatars');const originalAvatars=await avatars.isChecked();
    // A failed local write restores the control. Retry must use the user's
    // requested value and only acknowledge it after the real store accepts it.
    await page.evaluate(()=>{
      const set=Storage.prototype.setItem;
      Storage.prototype.setItem=function(key,value) {
        if(key==='mailai-mail-list-avatars') {
          Storage.prototype.setItem=set;
          throw new Error('fixture write failure');
        }
        return set.call(this,key,value);
      };
    });
    await page.locator('label[for="show-mail-list-avatars"]').click();
    const feedback=page.locator('label[for="show-mail-list-avatars"] + .device-save-feedback');
    await feedback.getByRole('button',{name:'Retry'}).waitFor();
    assert.equal(await avatars.isChecked(),originalAvatars);
    await feedback.getByRole('button',{name:'Retry'}).click();
    await feedback.getByRole('status').filter({hasText:/Saved/i}).waitFor();
    assert.equal(await avatars.isChecked(),!originalAvatars);
    assert.equal(await page.locator('.sample-avatar').first().isVisible(),!originalAvatars,'Summary preview reflects the saved avatar setting');
    assert.equal(await page.evaluate(()=>localStorage.getItem('mailai-mail-list-avatars')),String(!originalAvatars));
    await page.locator('label[for="show-mail-list-avatars"]').click();
    assert.equal(await avatars.isChecked(),originalAvatars);
    assert.equal(await page.locator('.sample-avatar').first().isVisible(),originalAvatars);
    await page.locator('label[for="show-mail-list-avatars"]').click();
    assert.equal(await avatars.isChecked(),!originalAvatars);
    await page.locator('label[for="show-mail-list-avatars"]').click();
    await page.locator('input[name="workspace-density-choice"][value="compact"]').check();
    assert.equal(await page.locator('#workspace-density').inputValue(),'compact');
    assert(await page.locator('.sample-body').first().isHidden(),'Compact preview removes only the sample body');
    assert.equal(await page.locator('.mail-view-preview.table .sample-message:visible').count(),3);
    await page.locator('input[name="interface-language-choice"][value="zh-CN"]').check();
    await page.locator('input[name="interface-language-choice"][value="en"]').check();
    assert.equal(await page.locator('[data-i18n="settings.syncTitle"]').textContent(),'Sync and folders');
    await page.locator('[data-system-tab="xiaoyou"]').click();
    assert.equal(await page.locator('[data-i18n="work.appearanceTitle"]').textContent(),'Companionship and appearance');
    assert.equal(await page.locator('[data-system-panel="preferences"] #companion-growth-settings').count(),0);
    assert.equal(await page.locator('[data-system-panel="xiaoyou"] #companion-growth-settings').count(),1);
    await page.locator('[data-system-tab="preferences"]').click();
    const folders=page.locator('#show-server-folders');const original=await folders.isChecked();
    await folders.setChecked(!original);await folders.setChecked(original);
    // Off/on switches must retain distinct, contrasting tracks and thumbs.
    const paint = await folders.evaluate(input=>{
      const track=input.nextElementSibling,thumb=getComputedStyle(track,'::after');
      return {track:getComputedStyle(track).backgroundColor,thumb:thumb.backgroundColor};
    });
    assert.notEqual(paint.track,paint.thumb);
    await page.reload();await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.evaluate(()=>showSystemView('preferences'));
    assert.equal(await page.locator('#workspace-density').inputValue(),'compact');
    assert.equal(await page.locator('#show-server-folders').isChecked(),original);
    await page.locator('input[name="workspace-density-choice"][value="comfortable"]').check();
    assert(await page.locator('.sample-body').first().isVisible(),'Comfortable preview restores the sample body');
    // Keyboard navigation keeps the selected category reachable and marked.
    await page.locator('[data-system-tab="preferences"]').focus();await page.keyboard.press('End');
    assert.equal(await page.locator('#system-tabs [aria-current="page"]').getAttribute('data-system-tab'),'about');
    await page.keyboard.press('Home');
    assert.equal(await page.locator('#system-tabs [aria-current="page"]').getAttribute('data-system-tab'),'preferences');
    await page.evaluate(async()=>{setI18nLanguage('zh-CN');applyTheme('light');await api('/api/companion/equip',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slot:'theme',item:''})});});
    assert.deepEqual(errors,[]);
    console.log(`Settings: ${cases} layouts across 8 tabs, 6 palettes, 2 languages and 390–3440px; saved preferences and keyboard navigation passed (${process.env.MAILAI_BROWSER||'chromium'}).`);
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
