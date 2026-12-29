// Isolated fixture only; exercise the actual CSS cascade in both browser engines.
const assert = require('node:assert/strict');
const {chromium, webkit} = require('playwright');

async function verifyIconFeedback(page) {
  const away = () => page.mouse.move(20, 900);
  const pose = icon => icon.evaluate(node => getComputedStyle(node).transform);
  const settle = icon => page.waitForFunction(node => {
    getComputedStyle(node).transform;
    return !node.getAnimations().length;
  }, icon);
  // Check the gesture itself. One identical nudge for every path would also
  // pass a simple "transform !== none" assertion.
  async function gesture(selector, part) {
    const button = page.locator(selector).first();
    const glyph = button.locator(part);
    await button.scrollIntoViewIfNeeded();
    // The attachment dialog and settings drawer can still be entering when
    // the link becomes visible. Measure hover against the settled surface.
    await page.waitForFunction(node => {
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (parent.getAnimations().some(a => a.playState === 'running' && a.effect.getTiming().iterations !== Infinity)) return false;
      }
      return true;
    }, await button.elementHandle());
    const bounds = await button.boundingBox();
    await button.hover();
    await settle(await glyph.first().elementHandle());
    assert.deepEqual(await button.boundingBox(), bounds, selector + ' shifted during hover');
    return glyph.evaluateAll(nodes => nodes.map(node => {
      const style = getComputedStyle(node);
      const {a, b, e, f} = new DOMMatrix(style.transform === 'none' ? undefined : style.transform);
      return {scaleX:a, rotation:b, x:e, y:f, box:style.transformBox};
    }));
  }
  const settings = page.locator('#btn-preferences');
  const gear = await settings.locator('svg').elementHandle();
  await settings.hover();
  assert.equal(await pose(gear), 'none', 'Reduced motion leaves the glyph at rest');
  await away();
  await page.emulateMedia({reducedMotion:'no-preference'});
  const sliders = await gesture('.search-filter-button', 'svg > g');
  assert.equal(sliders.length, 3);
  assert(sliders[0].x * sliders[1].x < 0 && sliders[1].x * sliders[2].x < 0,
    'Middle search slider should travel against its neighbours');
  const filter = page.locator('.search-filter-button');
  assert(await filter.evaluate(button => {
    const {x,y,width,height} = button.getBoundingClientRect();
    return document.elementFromPoint(x + width/2, y + height/2) === button;
  }), 'Moving slider paths must not intercept the pointer');
  await page.mouse.down();
  const track = await filter.locator('g').first().elementHandle();
  await settle(track);
  assert(await filter.evaluate(button => button.matches(':active')), 'Hold the press until release');
  await away();
  await page.mouse.up();
  await settle(track);
  assert.equal(await pose(track), 'none', 'Dragging off the filter should clear its hover');
  assert((await gesture('.reading-summary-control', 'svg > path'))[0].y > 0,
    'The summary chevron should hint at the direction of expansion');
  assert((await gesture('.reading-reply-left', 'svg'))[0].x < 0);
  assert((await gesture('.reading-forward', 'svg'))[0].x > 0);
  await page.locator('.reading-more-actions > summary').first().click();
  // This menu keeps its finished entrance animation (fill-mode: both).
  await page.locator('.reading-more-panel:visible').first().evaluate(async panel => {
    await Promise.all(panel.getAnimations().map(animation => animation.finished));
  });
  const [hand] = await gesture('.reading-more-panel [data-reading-action="remind"]', '.hover-icon-part');
  assert(hand.rotation > 0 && hand.box === 'view-box', 'Reminder hands turn around the clock centre');
  assert((await gesture('.reading-more-panel [data-mail-output="print"]', '.hover-icon-part'))[0].y > 0,
    'The sheet moves out of the printer');
  await page.keyboard.press('Escape');
  for (const [selector,part] of [['#btn-compose','.nav-pencil'], ['#btn-preferences','svg'], ['.reading-reply-left','svg']]) {
    const control = page.locator(selector).first();
    const icon = await control.locator(part).first().elementHandle();
    const bounds = await control.boundingBox();
    await control.hover();
    await settle(icon);
    const hover = await pose(icon);
    assert.notEqual(hover, 'none', selector);
    assert.deepEqual(await control.boundingBox(), bounds, selector + ' hover moved the hit area');
    await page.mouse.down();
    await settle(icon);
    const pressed = await pose(icon);
    assert.notEqual(pressed, hover, selector + ' needs distinct press feedback');
    assert.deepEqual(await control.boundingBox(), bounds, selector + ' press moved the hit area');
    // Release off the target so this test never invokes the command.
    await away();
    await page.mouse.up();
    await control.hover();
    await away();
    await settle(icon);
    assert.equal(await pose(icon), 'none', selector + ' retained a pose on rapid exit');
  }
  await settings.hover();
  await settle(gear);
  const hovered = await pose(gear);
  await settings.evaluate(node => node.setAttribute('aria-busy','true'));
  await settle(gear);
  assert.equal(await pose(gear), 'none', 'Busy controls do not respond to hover');
  await away();
  await settings.evaluate(node => node.removeAttribute('aria-busy'));
  await page.keyboard.press('Tab');
  await settings.focus();
  await settle(gear);
  assert.equal(await pose(gear), hovered, 'Keyboard focus uses the same hint');
  await settings.evaluate(node => node.blur());
  assert((await gesture('#btn-command-palette', 'svg'))[0].scaleX > 1);
  await page.evaluate(() => openCompose());
  await page.locator('#btn-compose-format').click();
  for (const [left,right] of [['undo','redo'],['justifyLeft','justifyRight'],['outdent','indent']]) {
    assert((await gesture(`#compose-format-tools [data-command="${left}"]`, 'svg'))[0].x < 0, left);
    assert((await gesture(`#compose-format-tools [data-command="${right}"]`, 'svg'))[0].x > 0, right);
  }
  assert((await gesture('#compose-format-tools [data-command="bold"]', 'b'))[0].scaleX > 1);
  await page.locator('#btn-close-compose').click();
  await page.locator('#compose-modal').waitFor({state:'hidden'});
  await page.evaluate(() => openAttachmentCenter());
  assert((await gesture('.attachment-open', '.attachment-file-icon'))[0].y < 0);
  assert(await page.locator('.attachment-open').first().evaluate(link => {
    const rect = link.querySelector('svg').getBoundingClientRect();
    return document.elementFromPoint(rect.x + rect.width/2, rect.y + rect.height/2) === link;
  }), 'The file thumbnail must not take the click from the attachment link');
  await page.locator('#btn-close-attachments').click();
  await page.locator('#attachment-center').waitFor({state:'hidden'});
  await page.evaluate(() => showSystemView('about'));
  const [external] = await gesture('#app-release-link', 'svg');
  assert(external.x > 0 && external.y < 0, 'External links point out of the page');
  await page.evaluate(() => showSystemView('maintenance'));
  await page.locator('#system-view .datetime-trigger:visible').first().click();
  for (const [direction,sign] of [['previous',-1],['next',1]]) {
    const [step] = await gesture(`.datetime-panel:visible [data-direction="${direction}"]`, 'svg');
    assert(step.x * sign > 0, direction + ' month');
  }
  await page.keyboard.press('Escape');
  await page.evaluate(() => hideSystemView());
  await away();
  await page.emulateMedia({reducedMotion:'reduce'});
}

(async () => {
  const browser = await (process.env.MAILAI_BROWSER === 'webkit' ? webkit : chromium).launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1600,height:1000},reducedMotion:'reduce'});
    await page.addInitScript(() => localStorage.setItem('mailai.onboarding.v2',JSON.stringify({mailboxDone:true,aiDone:true,deferred:true})));
    await page.goto('http://127.0.0.1:18795/');
    await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.locator('.email-item').first().click();
    await page.locator('.reading-subject').waitFor({state:'visible'});
    await page.evaluate(() => setI18nLanguage('zh-CN'));
    await verifyIconFeedback(page);
    await page.evaluate(async () => {
      for(const item of ['theme_monochrome','theme_baowu'])await api('/api/companion/purchase',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({item,token:crypto.randomUUID()})});
      await mailaiPet.refresh();
    });
    let expectedTheme='',expectedMode='light';
    async function inspect(button, label) {
      const value = await button.evaluate(node => {
        const ctx = document.createElement('canvas').getContext('2d');
        const rgba = color => {ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data];};
        const blend = (fg,bg) => fg.slice(0,3).map((v,i) => v*fg[3]/255+bg[i]*(1-fg[3]/255)).concat(255);
        const lum = rgb => rgb.slice(0,3).map(v => {v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((a,v,i) => a+v*[.2126,.7152,.0722][i],0);
        let bg = [255,255,255,255];
        const ancestors=[];for(let n=node;n;n=n.parentElement)ancestors.unshift(n);
        for(const n of ancestors)bg=blend(rgba(getComputedStyle(n).backgroundColor),bg);
        const css=getComputedStyle(node), b=lum(bg);
        const children=[...node.querySelectorAll('span,svg')].filter(n => getComputedStyle(n).display!=='none');
        return {theme:document.documentElement.dataset.rewardTheme||'',mode:document.documentElement.dataset.theme,background:css.backgroundColor,transform:css.transform,outline:css.outlineStyle,
          ratios:[node,...children].map(n => {const a=lum(blend(rgba(getComputedStyle(n).color),bg));return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);}),
          icon:getComputedStyle(node.querySelector('svg')).stroke,color:css.color};
      });
      assert.equal(value.theme,expectedTheme,`${label}: theme must remain equipped`);
      assert.equal(value.mode,expectedMode);
      assert(value.ratios.every(r => r>=4.5),`${label}: ${JSON.stringify(value)}`);
      assert.equal(value.icon,value.color,`${label}: icon must follow the readable foreground`);
      return value;
    }
    for(const shell of ['browser','macos','windows'])for(const theme of ['', 'theme_monochrome','theme_baowu'])for(const mode of ['light','dark']) {
      expectedTheme=theme;expectedMode=mode;
      await page.evaluate(async ({shell,theme,mode}) => {
        const root=document.documentElement;
        root.classList.remove('desktop-native-window','macos-native-window','windows-native-window');
        if(shell!=='browser')root.classList.add('desktop-native-window',shell+'-native-window');
        await api('/api/companion/equip',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slot:'theme',item:theme})});
        await mailaiPet.refresh();
        applyTheme(mode);
      },{shell,theme,mode});
      const buttons=page.locator('.topbar .nav-action');
      for(let i=0;i<await buttons.count();i++) {
        const button=buttons.nth(i);if(!await button.isVisible() || !await button.isEnabled())continue;
        const id=await button.getAttribute('id'),label=`${shell}/${theme||'default'}/${mode}/${id}`;
        await page.mouse.move(20,900);await inspect(button,label+'/rest');
        const box=await button.boundingBox();
        await button.hover();const hover=await inspect(button,label+'/hover');
        assert.deepEqual(await button.boundingBox(),box,`${label}: hover must not move the button`);
        if(id==='btn-contacts' && shell==='macos' && theme==='theme_monochrome' && mode==='dark')
          await page.screenshot({path:'build/toolbar-hover-monochrome-dark.png'});
        if(id==='btn-compose')continue;
        await page.mouse.down();const pressed=await inspect(button,label+'/pressed');
        assert.notEqual(hover.background,pressed.background,`${label}: press feedback`);
        await page.mouse.move(20,900);await page.mouse.up();
        const original=await button.getAttribute('aria-expanded');
        await button.evaluate(n => n.setAttribute('aria-expanded','true'));await inspect(button,label+'/expanded');
        await button.evaluate((n,original) => original===null?n.removeAttribute('aria-expanded'):n.setAttribute('aria-expanded',original),original);
      }
      const contacts=page.locator('#btn-contacts');
      await page.keyboard.press('Tab');await contacts.focus();
      const focus=await inspect(contacts,`${shell}/${theme}/${mode}/focus`);
      assert.equal(focus.outline,'solid',`${shell}/${theme}/${mode}: keyboard focus`);
      await contacts.evaluate(n => n.blur());
    }
    await page.evaluate(async()=>{await api('/api/companion/equip',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slot:'theme',item:''})});await mailaiPet.refresh();});
    console.log('Toolbar rest, hover, pressed, expanded, focus and icon contrast passed: 3 shells × 6 palettes');
  } finally {await browser.close();}
})().catch(error => {console.error(error);process.exitCode=1;});
