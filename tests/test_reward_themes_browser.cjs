/* Fresh isolated growth fixture; no real mailbox/model/network services. */
const assert = require('node:assert/strict');
const {revealItem,selectTab}=require('./helpers/companion-ui.cjs');
const {redeemItem}=require('./helpers/companion-backpack.cjs');
const {chromium,webkit} = require('playwright');
(async()=>{
  const browser = await (process.env.MAILAI_BROWSER==='webkit'?webkit:chromium).launch({headless:true});
  try {
    const context = await browser.newContext({viewport:{width:1440,height:960},timezoneId:'Asia/Shanghai'});
    const page = await context.newPage(), errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(process.env.MAILAI_TEST_URL || 'http://127.0.0.1:18795/');
    await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.waitForFunction(()=>!!document.body.dataset.petStage);
    await page.emulateMedia({reducedMotion:'reduce'});
    const snapshot=()=>page.evaluate(()=>['body','.topbar','.sidebar','.list-pane','.reading-pane','.global-search'].map(selector=>{
      const css=getComputedStyle(document.querySelector(selector));
      return {selector,background:css.backgroundColor,color:css.color,shadow:css.boxShadow,blur:css.backdropFilter || css.webkitBackdropFilter};
    }));
    // The default reading paper differs from the empty workspace. Capture
    // both states so a trip through the theme picker must restore each one.
    const defaults={}, readingDefaults={};
    await page.evaluate(() => initialLoad);
    await page.locator('#reading-empty').waitFor();
    for(const mode of ['light','dark']) {
      await page.evaluate(mode=>applyTheme(mode),mode);
      defaults[mode]=await snapshot();
    }
    await page.evaluate(()=>selectEmail(1,{forceFresh:true}));
    await page.locator('#reading-content .reading-header').waitFor();
    for(const mode of ['light','dark']) {
      await page.evaluate(mode=>applyTheme(mode),mode);
      readingDefaults[mode]=await snapshot();
    }
    await page.evaluate(()=>resetReadingPane());
    await page.evaluate(async()=>{
      setI18nLanguage('zh-CN');applyTheme('light');
      await api('/api/companion/preferences',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:false})});
      await window.mailaiPet.refresh();showSystemView('preferences');
    });
    await page.locator('.device-preferences #companion-theme-settings').click();
    const dialog=page.locator('#companion-growth-dialog');
    assert.equal(await dialog.locator('#pet-journal-title').innerText(),'主题与外观');
    assert.equal(await dialog.locator('.pet-tabs').isVisible(),false);
    const buyMono=dialog.locator('[data-pet-buy="theme_monochrome"]');
    await buyMono.waitFor({state:'visible'});
    assert.match(await buyMono.textContent(),/300/);
    assert.match(await dialog.locator('[data-pet-buy="theme_baowu"]').textContent(),/480/);
    const before=await page.evaluate(()=>api('/api/companion/growth'));
    await buyMono.press('Enter');
    const sheet=dialog.locator('.pet-sheet');
    await sheet.locator('[data-pet-submit="theme_monochrome"]').waitFor();
    assert(await sheet.locator('[data-theme-preview="theme_monochrome"]').isVisible());
    assert.deepEqual(await sheet.locator('dd').allTextContents(),['300 邮票',await page.evaluate(n=>n.toLocaleString(),before.stamps-300)+' 邮票']);
    assert.equal(await page.locator('dialog:modal,[aria-modal="true"]:visible').count(),1,'Redemption stays in the theme window');
    const placement=await sheet.evaluate(node=>{
      const outer=node.closest('#companion-growth-dialog').getBoundingClientRect();
      const box=node.getBoundingClientRect();
      return {outer:outer.toJSON(),box:box.toJSON(),controls:['[data-pet-sheet-close]','[data-pet-submit]'].every(selector=>{
        const button=node.querySelector(selector),r=button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
      })};
    });
    const {outer,box}=placement;
    assert(placement.controls && box.left>=outer.left-1 && box.right<=outer.right+1 &&
      box.top>=outer.top+outer.height/2 && box.bottom<=outer.bottom+1 && box.height>0,JSON.stringify(placement));
    const focused=selector=>sheet.locator(selector).evaluate(node=>node===document.activeElement);
    assert(await focused('[data-pet-sheet-close]'),'Opening a confirmation must not default to spending stamps');
    await page.keyboard.press('Tab');
    assert(await focused('[data-pet-submit]'));
    await page.keyboard.press('Shift+Tab');
    assert(await focused('[data-pet-sheet-close]'));
    await page.keyboard.press('Escape');
    await sheet.waitFor({state:'hidden'});
    assert(await dialog.isVisible() && await buyMono.evaluate(b=>document.activeElement===b),'Escape returns to the original purchase button');
    await buyMono.click();
    await dialog.locator('[data-pet-sheet-close]').click();
    assert.deepEqual(await page.evaluate(()=>api('/api/companion/growth')),before);
    await buyMono.click();
    await dialog.locator('[data-pet-submit="theme_monochrome"]').click();
    await page.waitForFunction(()=>document.documentElement.dataset.rewardTheme === 'theme_monochrome');
    const mono=await page.evaluate(()=>api('/api/companion/growth'));
    assert.equal(mono.stamps,before.stamps-300);assert.equal(mono.xp,before.xp);
    assert.match(await page.locator('#companion-theme-summary').textContent(),/黑白简约/);
    await page.keyboard.press('Escape');await page.evaluate(()=>hideSystemView(true));
    await page.screenshot({path:'/tmp/mailai-theme-monochrome-light.png'});
    await page.evaluate(()=>window.mailaiPet.openThemes());
    // Lost response after a real theme purchase; reload/retry charges only once.
    let token;
    await page.route('**/api/companion/purchase',async route=>{
      token=route.request().postDataJSON().token;
      const response=await route.fetch();assert.equal(response.status(),200);
      await route.fulfill({status:503,contentType:'application/json',body:'{"detail":"fixture theme response lost"}'});
    });
    await dialog.locator('[data-pet-buy="theme_baowu"]').click();
    assert(await sheet.locator('[data-theme-preview="theme_baowu"]').isVisible());
    assert.match(await sheet.innerText(),/替换「黑白简约」/);
    await dialog.locator('[data-pet-submit="theme_baowu"]').click();
    await dialog.locator('[data-pet-reconcile]').waitFor({state:'visible'});
    const committed=await page.evaluate(()=>api('/api/companion/growth'));
    assert.equal(committed.stamps,mono.stamps-480);
    await page.unroute('**/api/companion/purchase');
    await page.reload();await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.waitForFunction(()=>document.documentElement.dataset.rewardTheme === 'theme_baowu');
    await page.evaluate(()=>window.mailaiPet.openThemes());
    const retries=[],submissions=[];page.on('request',request=>{
      if(request.url().endsWith('/api/companion/purchase/status'))retries.push(request.postDataJSON().token);
      if(request.url().endsWith('/api/companion/purchase'))submissions.push(request.postDataJSON().token);
    });
    await dialog.locator('[data-pet-reconcile]').click();
    await page.waitForFunction(()=>!document.querySelector('[data-pet-reconcile]'));
    assert.equal(retries[0],token);
    assert.deepEqual(submissions,[]);
    assert.equal((await page.evaluate(()=>api('/api/companion/growth'))).stamps,committed.stamps);
    // Both styles and both brightness modes share the redeemed workspace skin.
    await page.emulateMedia({reducedMotion:'reduce'});
    const contrast=await page.evaluate(()=>{
      window.rewardThemeContrast=(foreground,background)=>{
        const lum=color=>{
          // Computed color-mix values may use color(srgb ...), not rgb bytes.
          const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
          const context=canvas.getContext('2d');context.fillStyle=color;context.fillRect(0,0,1,1);
          const rgb=[...context.getImageData(0,0,1,1).data].slice(0,3).map(value=>{value/=255;return value<=.04045?value/12.92:((value+.055)/1.055)**2.4;});
          return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;
        };
        const a=lum(foreground),b=lum(background);return(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
      };return true;
    });assert(contrast);
    for(const theme of ['theme_monochrome','theme_baowu']) {
      if(await dialog.locator(`[data-pet-equip="${theme}"]`).isEnabled())await dialog.locator(`[data-pet-equip="${theme}"]`).click();
      await page.waitForFunction(expected=>document.documentElement.dataset.rewardTheme===expected,theme);
      for(const style of ['nature','ranger']) {
        await selectTab(dialog,'wardrobe');
        if(await dialog.locator(`[data-pet-style="${style}"]`).isEnabled())await dialog.locator(`[data-pet-style="${style}"]`).click();
        await page.waitForFunction(expected=>document.body.dataset.petStyle===expected,style);
        for(const mode of ['light','dark']) {
          await selectTab(dialog,'home');
          await page.evaluate(mode=>applyTheme(mode),mode);
          const colors=await page.evaluate(()=>{
            const body=getComputedStyle(document.body),button=getComputedStyle(document.querySelector('#btn-compose'));
            const sample=document.createElement('span');sample.style.color='var(--reward-canvas)';document.body.append(sample);const expectedCanvas=getComputedStyle(sample).color;sample.remove();
            return {bg:body.backgroundColor,expectedCanvas,button:rewardThemeContrast(button.color,button.backgroundColor),text:rewardThemeContrast(body.color,body.backgroundColor),pet:getComputedStyle(document.querySelector('.pet-hero .growth-body')).fill};
          });
          assert.equal(colors.bg,colors.expectedCanvas,'Workspace uses the equipped theme canvas');
          assert(colors.button>=4.5 && colors.text>=4.5,JSON.stringify({theme,style,mode,colors}));
          const petColors={theme_monochrome:{light:['rgb(190, 201, 206)','rgb(176, 193, 206)'],dark:['rgb(173, 188, 195)','rgb(162, 181, 197)']},theme_baowu:{light:['rgb(158, 201, 231)','rgb(148, 191, 227)'],dark:['rgb(145, 184, 215)','rgb(136, 176, 211)']}};
          assert.equal(colors.pet,petColors[theme][mode][style==='ranger'?1:0]);
          await page.keyboard.press('Escape');
          await page.evaluate(()=>hideSystemView(true));
          const owner=await page.evaluate(()=>activeMailAccount().id);
          await page.locator(`.email-item[data-account-id="${owner}"]`).first().click();
          await page.waitForFunction(expected=>document.documentElement.dataset.rewardTheme===expected,theme);
          const panels=await page.evaluate(()=>{
            const root=getComputedStyle(document.documentElement);
            const color=value=>{const n=document.createElement('span');n.style.color=value;document.body.append(n);const c=getComputedStyle(n).color;n.remove();return c;};
            const expected={surface:color(root.getPropertyValue('--reward-surface')),soft:color(root.getPropertyValue('--reward-soft')),selected:color(root.getPropertyValue('--reward-selected'))};
            return {expected,rows:['.sidebar','.list-pane','.reading-pane','.topbar','.global-search'].map(selector=>{
              const c=getComputedStyle(document.querySelector(selector));return {selector,bg:c.backgroundColor,contrast:rewardThemeContrast(c.color,c.backgroundColor)};
            }),selected:rewardThemeContrast(getComputedStyle(document.querySelector('.email-item.selected .email-subject')).color,expected.selected)};
          });
          for(const panel of panels.rows) {
            assert.equal(panel.bg,panels.expected[['.sidebar','.list-pane','.topbar','.global-search'].includes(panel.selector)?'soft':'surface'],JSON.stringify({theme,mode,panel}));
            assert(panel.contrast>=4.5,JSON.stringify({theme,mode,panel}));
          }
          assert(panels.selected>=4.5,`${theme}/${mode} selected row contrast`);
          await page.waitForFunction(()=>document.querySelector('#email-list .selection-glass-plate:not([hidden])'));
          const material=await page.evaluate(()=>['.topbar','#email-list .selection-glass-plate','#assistant-panel'].map(selector=>{
            const css=getComputedStyle(document.querySelector(selector));
            return {selector,blur:css.backdropFilter || css.webkitBackdropFilter,background:css.backgroundColor,shadow:css.boxShadow};
          }));
          assert(material.every(item=>!item.blur || item.blur==='none'),JSON.stringify({theme,mode,material}));
          assert.equal(material[1].background,panels.expected.selected,'Selected fill must be opaque');
          assert.equal(material[1].shadow,'none','Selection must remain flat and quiet');
          await page.emulateMedia({contrast:'more'});
          await page.waitForFunction(()=>{const plate=document.querySelector('#email-list .selection-glass-plate');return plate&&getComputedStyle(plate).outlineStyle==='solid'&&parseFloat(getComputedStyle(plate).outlineWidth)>=1;});
          const edgeContrast=await page.evaluate(()=>{
            const css=getComputedStyle(document.querySelector('#email-list .selection-glass-plate'));
            return rewardThemeContrast(css.outlineColor,css.backgroundColor);
          });
          assert(edgeContrast>=3,'Increased contrast must restore a clear selection boundary');
          await page.emulateMedia({contrast:'no-preference'});
          await page.waitForFunction(()=>{const plate=document.querySelector('#email-list .selection-glass-plate');return plate&&getComputedStyle(plate).boxShadow==='none';});
          const hover=page.locator('.email-item:not(.selected)').first();await hover.hover();
          const hovered=await hover.evaluate(n=>getComputedStyle(n).backgroundColor);
          assert.notEqual(hovered,panels.expected.surface,'Hover must remain visible on the pure canvas');
          assert.notEqual(hovered,panels.expected.selected,'Hover must differ from selection');
          await page.keyboard.press('Tab');await page.locator('#btn-compose').focus();
          assert.equal(await page.locator('#btn-compose').evaluate(n=>getComputedStyle(n).outlineStyle),'solid');
          for(const selector of ['#btn-compose','.reading-actions button.reading-primary-action']) {
            const button=page.locator(selector).first();await button.hover();
            assert(await button.evaluate(node=>{const css=getComputedStyle(node),label=node.querySelector('.reading-action-label,span[data-i18n]');return rewardThemeContrast(getComputedStyle(label || node).color,css.backgroundColor)>=4.5}),`${theme}/${mode}/${selector}: hover contrast`);
          }
          await page.mouse.move(1400,50);
          await page.locator('#global-search').focus();
          const focusedSearch=await page.locator('.global-search').evaluate(node=>{const css=getComputedStyle(node);return {background:css.backgroundColor,shadow:css.boxShadow};});
          assert.equal(focusedSearch.background,panels.expected.surface,'Focused search must rise above the quiet field');
          assert.notEqual(focusedSearch.shadow,'none','Search focus must remain visible');
          await page.locator('#global-search').evaluate(node=>node.blur());
          if(style==='ranger')await page.screenshot({path:`/tmp/mailai-${theme}-${mode}-reading.png`});
          await page.evaluate(()=>showSystemView('preferences'));
          const settings=await page.locator('.preference-card').first().evaluate(n=>{const c=getComputedStyle(n);return {bg:c.backgroundColor,contrast:rewardThemeContrast(c.color,c.backgroundColor)};});
          assert.equal(settings.bg,panels.expected.surface);assert(settings.contrast>=4.5);
          if(style==='ranger')await page.screenshot({path:`/tmp/mailai-${theme}-${mode}-settings.png`});
          await page.evaluate(()=>window.mailaiPet.openThemes());
        }
      }
    }
    await page.emulateMedia({reducedMotion:'no-preference'});
    const switchingContrast = await page.evaluate(async () => {
      const compose = document.getElementById('btn-compose');
      const results = [];
      for (const mode of ['dark','light']) {
        applyTheme(mode);
        for (let frame = 0; frame < 10; frame++) {
          const style = getComputedStyle(compose);
          results.push(rewardThemeContrast(style.color,style.backgroundColor));
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
      }
      return Math.min(...results);
    });
    assert(switchingContrast >= 4.5, `Compose remains readable while changing brightness (${switchingContrast})`);
    await page.emulateMedia({reducedMotion:'reduce'});
    await dialog.locator('.pet-journal-body').evaluate(node=>node.scrollTop=0);
    await page.screenshot({path:'/tmp/mailai-theme-baowu-shop.png'});
    await page.keyboard.press('Escape');
    await page.screenshot({path:'/tmp/mailai-theme-baowu-light.png'});
    await page.evaluate(()=>applyTheme('dark'));
    await page.screenshot({path:'/tmp/mailai-theme-baowu-dark.png'});
    await page.evaluate(()=>window.mailaiPet.openThemes());
    // Individual pet palettes take priority; skin does not replace gear or XP.
    await revealItem(dialog,'sky');
    await redeemItem(dialog,'sky');
    await page.waitForFunction(()=>document.body.dataset.petPalette === 'sky');
    await selectTab(dialog,'home');
    assert.equal(await dialog.locator('.pet-hero .growth-body').evaluate(node=>getComputedStyle(node).fill),'rgb(131, 181, 212)');
    const balance=(await page.evaluate(()=>api('/api/companion/growth'))).stamps;
    await selectTab(dialog,'themes');
    await dialog.locator('.pet-themes-title [data-pet-slot="theme"]').click();
    await page.waitForFunction(()=>!document.documentElement.dataset.rewardTheme);
    await dialog.locator('[data-pet-equip="theme_baowu"]').click();
    await page.waitForFunction(()=>document.documentElement.dataset.rewardTheme === 'theme_baowu');
    assert.equal((await page.evaluate(()=>api('/api/companion/growth'))).stamps,balance);
    await page.evaluate(()=>setI18nLanguage('en'));
    assert(!/[\u3400-\u9fff]/.test(await dialog.textContent()));
    await page.setViewportSize({width:390,height:844});
    assert(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
    assert(await dialog.locator('.pet-journal-body').evaluate(node=>node.scrollWidth<=node.clientWidth+1));
    await page.screenshot({path:'/tmp/mailai-theme-baowu-mobile.png'});
    await page.keyboard.press('Escape');
    await page.evaluate(async()=>{
      const config=await api('/api/system/config'),other=config.accounts.find(account=>!account.active);
      await activateMailAccount(other.id,{quiet:true});
    });
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.rewardTheme),'theme_baowu');
    await page.evaluate(()=>window.mailaiPet.openThemes());
    assert(await dialog.locator('[data-pet-slot="theme"][data-pet-equip="theme_monochrome"]').isEnabled());
    await page.evaluate(async()=>{
      const config=await api('/api/system/config'),work=config.accounts.find(account=>account.user==='work@example.test');
      await activateMailAccount(work.id,{quiet:true});
    });
    await page.waitForFunction(()=>document.documentElement.dataset.rewardTheme === 'theme_baowu');
    await page.evaluate(async()=>{
      await api('/api/companion/equip',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slot:'theme',item:''})});
      await mailaiPet.refresh();hideSystemView(true);
    });
    await page.keyboard.press('Escape');await page.setViewportSize({width:1440,height:960});await page.mouse.move(1400,50);
    await page.locator('#reading-content .reading-header').waitFor();
    for(const mode of ['light','dark']) {
      await page.evaluate(mode=>applyTheme(mode),mode);
      assert.deepEqual(await snapshot(),readingDefaults[mode],`Default ${mode} theme must restore the open message`);
    }
    await page.evaluate(()=>resetReadingPane());
    await page.locator('#reading-empty').waitFor();
    for(const mode of ['light','dark']) {
      await page.evaluate(mode=>applyTheme(mode),mode);
      assert.deepEqual(await snapshot(),defaults[mode],`Default ${mode} theme must fully restore its materials`);
    }
    await page.evaluate(() => mailaiPet.openThemes());
    const look = [['frame','stamp_edge',80],['typeface','letterpress',120],['pointer','ink_ripple',100]];
    const wallet = async () => (await page.evaluate(() => api('/api/companion/growth'))).stamps;
    const initialStamps = await wallet();
    let spent = 0;
    for (const [slot,id,price] of look) {
      await dialog.locator(`[data-pet-decor="${id}"]`).click();
      if (slot !== 'pointer') assert.equal(await dialog.locator('.pet-decor-letter').getAttribute('data-'+slot), id);
      assert.equal(await page.locator('html').getAttribute('data-'+slot), null, 'Preview is local to the sample');
      if (slot === 'pointer') {
        const pressSample = dialog.locator('[data-pet-press-sample]');
        await pressSample.focus();
        await page.keyboard.press('Enter');
        await dialog.locator('[data-paper-press="shade"]').waitFor();
        assert.equal(await pressSample.evaluate(node => node.getAnimations().length), 0);
        await page.locator('dialog .workspace-paper-shade').waitFor({state:'detached'});
        await page.emulateMedia({reducedMotion:'no-preference'});
        await page.waitForFunction(() => !matchMedia('(prefers-reduced-motion: reduce)').matches);
        await pressSample.focus();
        await page.keyboard.press('Enter');
        await dialog.locator('[data-paper-press="button"]').waitFor();
        await dialog.locator('[data-paper-press]').waitFor({state:'detached'});
      }
      assert.equal(await wallet(), initialStamps-spent);
      await dialog.locator(`[data-pet-buy="${id}"]`).click();
      assert.equal(await wallet(),initialStamps-spent);
      await dialog.locator(`[data-pet-submit="${id}"]`).click();
      await page.waitForFunction(([slot,id]) => document.documentElement.dataset[slot] === id, [slot,id]);
      spent += price;
      assert.equal(await wallet(), initialStamps-spent);
    }
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.pointer === 'ink_ripple');
    assert.match(await page.locator('#list-title').evaluate(n => getComputedStyle(n).fontFamily), /Songti/);
    async function checkPress(control, mode) {
      await control.hover();
      await page.mouse.down();
      try {
        assert.equal(await control.getAttribute('data-paper-press'), mode);
        const reified = await control.evaluate((node, mode) => {
          const target = mode === 'icon' ? node.querySelector('svg') : node;
          const animations = target.getAnimations().filter(animation =>
            animation.effect.getTiming().duration === 60 &&
            animation.effect.getKeyframes().some(keyframe => keyframe.translate)
          );
          return {motion:animations.length, buttonTranslate:getComputedStyle(node).translate};
        }, mode);
        assert.equal(reified.motion, mode === 'shade' ? 0 : 1);
        if (mode !== 'button') assert.equal(reified.buttonTranslate, 'none');
        if (mode === 'shade') assert.equal(await page.locator('.workspace-paper-shade').count(), 1);
      } finally { await page.mouse.up(); }
      await page.locator('[data-paper-press]').waitFor({state:'detached'});
    }
    await checkPress(page.locator('#btn-poll'), 'icon');
    const mail = page.locator('.email-item').first();
    await checkPress(mail, 'shade');
    const subject = page.locator('#reading-content .reading-subject');
    await subject.waitFor();
    assert.match(await subject.evaluate(n => getComputedStyle(n).fontFamily), /Songti/);
    await checkPress(page.locator('#btn-compose'), 'button');
    await page.locator('#compose-subject').waitFor();
    assert.match(await page.locator('#compose-subject').evaluate(n => getComputedStyle(n).fontFamily), /Songti/);
    await page.locator('#compose-subject').click();
    assert.equal(await page.locator('[data-paper-press]').count(), 0, 'Typing fields stay quiet');
    await page.locator('#btn-close-compose').click();
    await page.locator('#compose-modal').waitFor({state:'hidden'});
    assert.equal(await page.locator('#reading-pane').evaluate(n => getComputedStyle(n).borderImageSource), 'none');
    const score = page.locator('#reading-content .security-result-trigger');
    const art = score.locator('.letterhead-art');
    const hasLetterhead = () => art.evaluate(n => n.getBoundingClientRect().width > 0 && getComputedStyle(n,'::after').maskImage.includes('letterhead-score-hills.svg'));
    assert.equal(await subject.evaluate(n => getComputedStyle(n,'::after').content), 'none', 'The subject no longer reserves a decoration row');
    const savedTheme = await page.evaluate(() => ({theme:document.documentElement.dataset.rewardTheme, mode:document.documentElement.dataset.theme}));
    for (const theme of ['', 'theme_monochrome', 'theme_baowu']) {
      for (const mode of ['light', 'dark']) {
        await page.evaluate(({theme, mode}) => {
          if (theme) document.documentElement.dataset.rewardTheme = theme;
          else delete document.documentElement.dataset.rewardTheme;
          applyTheme(mode);
        }, {theme, mode});
        for (const width of [1920,1440,390,320]) {
          await page.setViewportSize({width,height:960});
          const result = await score.evaluate(async button => {
            // A 320 -> 1920 resize animates the mail columns and label size.
            // Measure the final layout, keeping normal motion and every width.
            await new Promise(resolve => requestAnimationFrame(resolve));
            const resizing = document.getAnimations().filter(a =>
              a instanceof CSSTransition && ['width','flex-basis','font-size','letter-spacing'].includes(a.transitionProperty));
            await Promise.allSettled(resizing.map(a => a.finished));
            const style = getComputedStyle(button), landscape = button.querySelector('.letterhead-art');
            const hills = landscape.getBoundingClientRect(), art = getComputedStyle(landscape, '::after');
            const verdict = button.querySelector('b').getBoundingClientRect(), bounds = button.getBoundingClientRect();
            const title = document.querySelector('#reading-content .reading-subject').getBoundingClientRect();
            return {clear:hills.width > 15 && hills.right <= verdict.left + 1 &&
              (title.right <= bounds.left + 1 || title.bottom <= bounds.top + 1),
              fits:button.scrollWidth <= button.clientWidth + 1 && bounds.right <= innerWidth + 1,
              compact:bounds.width <= 277 && hills.height <= 49,
              waterUnderHills:art.maskImage.includes('letterhead-score-water.svg') && getComputedStyle(button,'::after').content === 'none',
              fill:style.backgroundColor, edge:style.borderLeftWidth, shadow:style.boxShadow};
          });
          assert.deepEqual(result,{clear:true,fits:true,compact:true,waterUnderHills:true,fill:'rgba(0, 0, 0, 0)',edge:'0px',shadow:'none'},JSON.stringify({theme,mode,width,result}));
        }
      }
    }
    await page.setViewportSize({width:1440,height:960});
    await page.evaluate(({theme,mode}) => {
      if (theme) document.documentElement.dataset.rewardTheme = theme;
      else delete document.documentElement.dataset.rewardTheme;
      applyTheme(mode);
    },savedTheme);
    await score.click();
    await page.locator('#security-analysis-panel').waitFor({state:'visible'});
    await page.keyboard.press('Escape');
    assert(await hasLetterhead());
    const readSun = locator => locator.evaluate(node => {
      const style = getComputedStyle(node,'::after');
      return ['x','y','opacity'].map(part => parseFloat(style.getPropertyValue('--letterhead-sun-'+part)));
    });
    const showSunAt = async hour => {
      await page.clock.setFixedTime(new Date(Date.UTC(2026,5,15,hour - 8)));
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      return readSun(art);
    };
    const actualTime = new Date();
    const morningSun = await showSunAt(7);
    const noonSun = await showSunAt(12);
    const eveningSun = await showSunAt(17);
    const nightSun = await showSunAt(21);
    assert(await page.evaluate(() => {
      const sky = node => getComputedStyle(node).getPropertyValue('--letterhead-sun-x');
      const reader = sky(document.getElementById('reading-pane'));
      const preview = document.getElementById('companion-growth-dialog');
      return reader && !sky(document.getElementById('email-list')) &&
        (!preview || sky(preview) === reader);
    }), 'Moving the sun must not invalidate inherited styles across the mail list');
    assert(morningSun[0] < noonSun[0] && noonSun[0] < eveningSun[0], 'The sun travels east to west');
    assert(noonSun[1] < morningSun[1] && noonSun[1] < eveningSun[1], 'It is highest at noon');
    assert(morningSun[2] > 0 && noonSun[2] > 0 && eveningSun[2] > 0);
    assert.equal(nightSun[2], 0);
    // HKO December 2026 almanac, sampled at 21:00 Beijing time on each date.
    // Read the rendered SVG, including which side of the disk is illuminated.
    async function moonAt(day) {
      await page.clock.setFixedTime(new Date(Date.UTC(2026,11,day,13)));
      return art.evaluate(async node => {
        window.dispatchEvent(new Event('focus'));
        const sky = getComputedStyle(node,'::before');
        const image = new Image();
        image.src = sky.maskImage.match(/^url\(["']?(.*?)["']?\)$/)[1];
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 64;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image,0,0,64,64);
        const pixels = ctx.getImageData(0,0,64,64).data;
        let left = 0, right = 0;
        for (let i=0; i<64*64; i++) {
          if (i%64 < 32) left += pixels[i*4+3];
          else right += pixels[i*4+3];
        }
        return {fraction:(left+right)/(255*Math.PI*32*32), left, right, opacity:sky.opacity};
      });
    }
    const newMoon = await moonAt(9), firstQuarter = await moonAt(17);
    const fullMoon = await moonAt(24), lastQuarter = await moonAt(31);
    assert.equal(fullMoon.opacity,'1');
    assert(newMoon.fraction < .03 && fullMoon.fraction > .98);
    assert(firstQuarter.fraction > .43 && firstQuarter.fraction < .60 && firstQuarter.right > firstQuarter.left);
    assert(lastQuarter.fraction > .36 && lastQuarter.fraction < .53 && lastQuarter.left > lastQuarter.right);
    assert(await hasLetterhead(), 'The mountain and water remain visible at night');
    assert.equal(await subject.evaluate(n => getComputedStyle(n).fontWeight), '500');
    await page.setViewportSize({width:390,height:844});
    assert(await hasLetterhead(), 'The compact reader uses the same letterhead');
    if (browser.browserType().name() === 'chromium') {
      for (const colorScheme of ['light','dark']) {
        await page.emulateMedia({forcedColors:'active',colorScheme});
        assert(await hasLetterhead());
        assert(await art.evaluate(node => {
          const canvas = document.createElement('span');
          canvas.style.backgroundColor = 'Canvas';
          document.body.append(canvas);
          const distinct = getComputedStyle(node,'::after').backgroundColor !== getComputedStyle(canvas).backgroundColor;
          canvas.remove();
          return distinct;
        }), `The letterhead stays visible in forced colors (${colorScheme})`);
      }
      await page.emulateMedia({forcedColors:'none',colorScheme:null});
    }
    await page.evaluate(() => mailaiPet.openThemes());
    await dialog.locator('[data-pet-decor="stamp_edge"]').click();
    const mountainSample = dialog.locator('.pet-decor-letter .letterhead-art');
    assert.deepEqual(await readSun(mountainSample), nightSun, 'The sample shares the reader clock');
    const updatedSun = await showSunAt(12);
    assert.deepEqual(await readSun(mountainSample), updatedSun);
    await page.clock.setFixedTime(actualTime);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const other = await context.newPage();
    await other.goto(page.url());
    await other.waitForFunction(() => document.documentElement.dataset.pointer === 'ink_ripple');
    await other.evaluate(() => mailaiPet.openThemes());
    for (const [slot,id] of look) {
      await dialog.locator(`[data-pet-decor="${id}"]`).click();
      const sample = dialog.locator('.pet-decor-letter');
      assert.equal(await sample.getAttribute('data-frame'), slot === 'frame' ? id : '');
      assert.equal(await sample.getAttribute('data-typeface'), slot === 'typeface' ? id : '');
      assert.equal(await sample.locator('[data-pet-press-sample]').count(), slot === 'pointer' ? 1 : 0);
      await other.locator(`[data-pet-decor="${id}"]`).click();
      let finishSave;
      const saveGate = new Promise(resolve => { finishSave = resolve; });
      await page.route('**/api/companion/equip', async route => { await saveGate; await route.continue(); }, {times:1});
      await dialog.locator(`[data-pet-slot="${slot}"][data-pet-equip=""]`).click();
      try {
        assert.equal(await page.locator('html').getAttribute('data-'+slot), null, 'Remove before the save response');
        assert.equal(await sample.getAttribute('data-frame'), '');
        assert.equal(await sample.getAttribute('data-typeface'), '');
        assert.equal(await sample.locator('[data-pet-press-sample]').count(), 0);
      } finally { finishSave(); }
      await other.waitForFunction(slot => !document.documentElement.dataset[slot], slot, {timeout:5000});
      await dialog.locator(`[data-pet-equip="${id}"]:enabled`).waitFor();
      await dialog.locator(`[data-pet-decor="${id}"]`).click();
      assert.equal(await sample.getAttribute('data-frame'), '');
      assert.equal(await sample.getAttribute('data-typeface'), '');
      assert.equal(await sample.locator('[data-pet-press-sample]').count(), 0);
      assert.equal(await wallet(), initialStamps-spent);
      await dialog.locator(`[data-pet-equip="${id}"]`).click();
      await page.waitForFunction(([slot,id]) => document.documentElement.dataset[slot] === id, [slot,id]);
      await other.waitForFunction(([slot,id]) => document.documentElement.dataset[slot] === id, [slot,id], {timeout:5000});
      assert.equal(await wallet(), initialStamps-spent);
    }
    await page.route('**/api/companion/equip', route => route.fulfill({status:400,json:{detail:'test save failed'}}), {times:1});
    await dialog.locator('[data-pet-slot="pointer"][data-pet-equip=""]').click();
    await dialog.locator('[data-pet-slot="pointer"][data-pet-equip=""]:enabled').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-pointer'), 'ink_ripple');
    assert.equal(await dialog.locator('[data-pet-press-sample]').count(), 1);
    for (const slot of ['frame', 'typeface', 'pointer']) {
      await page.evaluate(async slot => {
        await api('/api/companion/equip', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slot,item:''})});
      }, slot);
    }
    await page.evaluate(() => mailaiPet.refresh());
    await other.close();
    assert.deepEqual(errors,[]);
    console.log('Reward themes: purchases/retry, persistence, light/dark, both pet routes, palette priority, contrast, reset, mobile, i18n and client-wide sharing passed');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
