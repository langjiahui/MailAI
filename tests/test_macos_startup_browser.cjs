// Isolated startup contract: loading and loaded panes share one native canvas.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {chromium, webkit} = require('playwright');
(async () => {
  const shell = process.env.MAILAI_DESKTOP_SHELL || 'macos';
  const root = path.resolve(__dirname, '../app/web/static');
  const html = fs.readFileSync(path.join(root,'index.html'),'utf8').replace(/<script\b[^>]*src=[^>]*>[\s\S]*?<\/script>/g,'');
  const app = fs.readFileSync(path.join(root,'app.js'),'utf8');
  const handoff = app.slice(app.indexOf('function hideAppPreloader('),app.indexOf('// ===== 三栏宽度拖拽与本地记忆 ====='));
  const useWebKit = process.env.MAILAI_PRELOADER_WEBKIT === '1';
  const browser = await (useWebKit ? webkit : chromium).launch({...(!useWebKit && !process.env.CI ? {channel:'chrome'} : {}),headless:true});
  try {
    for (const theme of ['light','dark']) {
      const page = await browser.newPage({viewport:{width:1440,height:900}});
      await page.addInitScript(theme => localStorage.setItem('mailai.preferences.theme.v1',theme),theme);
      await page.route('http://mailai.test/**', route => {
        const url = new URL(route.request().url());
        if (url.pathname === '/') return route.fulfill({contentType:'text/html',body:html});
        const file = path.join(root,url.pathname.replace('/static/',''));
        return fs.existsSync(file) ? route.fulfill({path:file}) : route.abort();
      });
      await page.goto(`http://mailai.test/?shell=${shell}`);
      assert(await page.locator('html').evaluate((el,shell)=>shell === 'browser' ? !el.classList.contains('desktop-native-window') : el.classList.contains(shell+'-native-window'),shell), 'native layout must precede bridge readiness');
      assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
      for (const file of ['i18n.js','i18n-catalog.js','i18n-runtime.js']) await page.addScriptTag({path:path.join(root,file)});
      await page.addScriptTag({path:path.join(root,'macos-window.js')});
      await page.addScriptTag({path:path.join(root,'windows-window.js')});
      await page.addScriptTag({path:path.join(root,'companion.js')});
      await page.addScriptTag({path:path.join(root,'brand.js')});
      await page.addScriptTag({content:handoff});
      assert.equal(await page.locator('.preloader-companion').evaluate(el=>getComputedStyle(el).filter),'none','Startup filter must not clip wings outside the SVG viewport');
      await page.waitForTimeout(600);
      const geometry = await page.evaluate(() => {
        const root = document.documentElement;
        const start = document.querySelector('.preloader-brand strong').getBoundingClientRect();
        const end = document.querySelector('.topbar .brand strong').getBoundingClientRect();
        const panes = [...document.querySelectorAll('[data-startup-pane]')].map(el=>({
          loading:getComputedStyle(el).backgroundColor,
          loaded:getComputedStyle(document.querySelector('.layout>.'+el.dataset.startupPane)).backgroundColor,
        }));
        return {brand:[start.x-end.x,start.y-end.y,start.width-end.width,start.height-end.height],panes,
          backdrop:getComputedStyle(document.querySelector('.app-preloader'),'::before').backgroundImage,
          rail:getComputedStyle(root).getPropertyValue('--mac-rail').trim(),
          line:getComputedStyle(document.querySelector('.pane-resizer'),'::before').backgroundColor,
          headerLine:getComputedStyle(document.querySelector('.topbar'),'::after').display};
      });
      assert(geometry.brand.every(delta=>Math.abs(delta)<1),JSON.stringify(geometry.brand));
      for (const pane of geometry.panes) assert.equal(pane.loading,pane.loaded,'pane must retain its surface during reveal');
      assert(!geometry.backdrop.includes('radial-gradient'),'native startup must not return to ambient gradient wallpaper');
      assert.equal(geometry.line,'rgba(0, 0, 0, 0)');
      assert.equal(geometry.headerLine,'none');
      assert.equal(await page.locator('.preloader-brand [data-brand-mark]').isVisible(),true);
      // Saved sidebar widths and font zoom must align the header, backdrop and skeleton.
      for (const width of [188,226,280]) {
        for (const zoom of [0.9,1,1.3]) {
          await page.evaluate(({width,zoom}) => {
            document.body.style.zoom = zoom;
            document.documentElement.style.setProperty('--fz', zoom);
            document.querySelector('.layout>.sidebar').style.setProperty('width',width+'px','important');
          },{width,zoom});
          await page.waitForFunction(() => {
            const sidebar = document.querySelector('.layout>.sidebar').getBoundingClientRect();
            const root = getComputedStyle(document.documentElement);
            const start = document.querySelector('#app-preloader');
            const startStyle = getComputedStyle(start);
            const zoom = Number(getComputedStyle(document.body).zoom) || 1;
            const rail = parseFloat(root.getPropertyValue('--mac-rail-width'))*zoom;
            const loadingRail = parseFloat(startStyle.getPropertyValue('--startup-rail-right'))*zoom;
            const frame = document.querySelector('[data-startup-pane="sidebar"]').getBoundingClientRect();
            return Math.abs(rail-sidebar.right)<1 && Math.abs(loadingRail-sidebar.right)<1 && Math.abs(frame.right-sidebar.right)<1;
          });
        }
      }
      await page.evaluate(() => {
        document.body.style.zoom = '';
        document.documentElement.style.removeProperty('--fz');
        document.querySelector('.layout>.sidebar').style.removeProperty('width');
        const layout = document.querySelector('.layout');
        layout.style.setProperty('--sidebar-width', '56px');
        layout.classList.add('sidebar-compact');
      });
      for (const [height, zoom] of [[900, 1], [470, 1.3]]) {
        await page.setViewportSize({width:1440, height});
        await page.evaluate(zoom => { document.body.style.zoom = zoom; }, zoom);
        await page.waitForFunction(() => {
          const frame = document.querySelector('[data-startup-pane="sidebar"]');
          const rail = document.getElementById('mailbox-rail').getBoundingClientRect();
          const loading = frame.getBoundingClientRect();
          const edge = parseFloat(document.getElementById('app-preloader').style.getPropertyValue('--startup-rail-right'));
          const zoom = Number(getComputedStyle(document.body).zoom) || 1;
          return !frame.hidden && frame.hasAttribute('data-startup-compact') &&
            ['x','y','width','height'].every(key => Math.abs(loading[key]-rail[key]) < 1) &&
            Math.abs(edge*zoom-rail.right) < 1;
        });
        const counts = await page.evaluate(() => {
          const matches = document.querySelectorAll('#mailbox-rail .rail-shortcuts > button');
          const marks = [...document.querySelectorAll('.preloader-rail-mark')];
          const clip = document.querySelector('#mailbox-rail .rail-shortcuts').getBoundingClientRect();
          let visible = 0;
          for (const [index, button] of [...matches].entries()) {
            const box = button.getBoundingClientRect();
            const center = box.y + box.height/2;
            if (center < clip.top || center >= clip.bottom) continue;
            const mark = marks[index]?.getBoundingClientRect();
            if (mark?.height && Math.abs(mark.y+mark.height/2-center) < 1) visible++;
          }
          return {visible, total:matches.length, rendered:marks.filter(mark=>mark.getBoundingClientRect().height).length};
        });
        assert(counts.visible > 0 && counts.visible === counts.rendered);
        if (height === 900) assert.equal(counts.visible,counts.total);
        else assert(counts.visible < counts.total,'The short rail does not draw marks outside its scroller');
        assert.equal(await page.locator('[data-startup-pane="sidebar"] .preloader-skeleton-row:visible').count(),0);
      }
      await page.setViewportSize({width:900,height:900});
      await page.waitForFunction(() => !document.querySelector('[data-startup-pane="sidebar"]').hasAttribute('data-startup-compact'));
      assert.equal(await page.locator('.preloader-rail-mark:visible').count(),0);
      await page.setViewportSize({width:1440,height:900});
      await page.evaluate(() => {
        document.body.style.zoom = '';
        const layout = document.querySelector('.layout');
        layout.style.removeProperty('--sidebar-width');
        layout.classList.remove('sidebar-compact');
      });
      assert.equal(await page.locator('.preloader-companion').evaluate(el=>getComputedStyle(el).filter),'none','Startup filter must not clip wings outside the SVG viewport');
      await page.waitForTimeout(600);
      await page.screenshot({path:path.resolve(__dirname,`../build/${shell}-startup-${theme}.png`)});
      await page.evaluate(()=>hideAppPreloader());
      await page.waitForFunction(()=>document.getElementById('app-preloader').dataset.handoff==='running');
      await page.waitForTimeout(650);
      await page.screenshot({path:path.resolve(__dirname,`../build/${shell}-handoff-${theme}.png`)});
      await page.locator('.preloader-companion').evaluate(el=>el.getAnimations().forEach(a=>a.finish()));
      const from = await page.locator('.preloader-companion').boundingBox();
      const to = await page.locator('#assistant-orb .companion-art').boundingBox();
      for (const key of ['x','y','width','height']) assert(Math.abs(from[key]-to[key])<2,`mascot ${key} should land without a jump`);
      await page.locator('#app-preloader').waitFor({state:'detached'});
      await page.locator('.pane-resizer').first().hover();
      await page.waitForTimeout(250);
      assert.equal(await page.locator('.pane-resizer i').first().evaluate(el=>getComputedStyle(el).opacity),'1','resize must remain discoverable');

      await page.emulateMedia({reducedMotion:'reduce'});
      await page.reload();
      for (const file of ['i18n.js','i18n-catalog.js','i18n-runtime.js']) await page.addScriptTag({path:path.join(root,file)});
      await page.addScriptTag({path:path.join(root,'macos-window.js')});
      await page.addScriptTag({path:path.join(root,'windows-window.js')});
      await page.addScriptTag({path:path.join(root,'companion.js')});
      await page.addScriptTag({path:path.join(root,'brand.js')});
      await page.addScriptTag({content:handoff});
      await page.evaluate(()=>hideAppPreloader());
      await page.locator('#app-preloader').waitFor({state:'detached',timeout:1000});
      // An ordinary macOS browser does not opt into native chrome.
      await page.goto('http://mailai.test/');
      assert(!await page.locator('html').evaluate((el,shell)=>el.classList.contains(shell+'-native-window'),shell));
      await page.close();
    }
    console.log('native startup: first-paint theme/layout, surface continuity, brand alignment, handoff, resizing and reduced motion passed');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exit(1)});
