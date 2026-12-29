// Isolated visual + navigation check; no real mailbox/model requests.
const {chromium} = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {reducedMotion}=require('./helpers/media.cjs');
const root = path.resolve(__dirname, '../app/web/static');
// Seek the real worker via its resume path. A full mark fading in behind
// the mail would fill the outer uprights as soon as the centre appears.
async function checkAssembly(page) {
  const samples = await page.evaluate(async () => {
    const read = async (offset,level) => {
      const worker = new Worker(window.logoSrc,{type:'module'});
      try {
        const {bmp,forming}=await new Promise((resolve,reject)=>{
          worker.onmessage=({data})=>resolve(data);
          worker.onerror=reject;
          worker.postMessage({paint:window.logoPaint,offset,level,width:560});
        });
        const canvas=new OffscreenCanvas(bmp.width,bmp.height);
        const ctx=canvas.getContext('2d');
        ctx.drawImage(bmp,0,0);
        bmp.close();
        const {width,height}=canvas, pixels=ctx.getImageData(0,0,width,height).data;
        let outside=0,centre=0,tips=0,solid=0;
        for(let i=0;i<width*height;i++) {
          if(pixels[4*i+3]<180)continue;
          const x=Math.abs(i%width-width/2), y=Math.floor(i/width)-height/2;
          solid++;
          if(x>width*.25) outside++;
          if(x<12&&y>=-42&&y<=17) centre++;
          if(x>=78&&x<=99&&y>=-42&&y<=-10) tips++;
        }
        return {offset,forming,outside,centre,tips,solid};
      } finally { worker.terminate(); }
    };
    const snapshots=[];
    for(const offset of [.23,1.43,2.33]) snapshots.push(await read(offset,2));
    snapshots.push(await read(2.33,0));
    return {snapshots,paint:window.logoPaint};
  });
  const [envelopes,joining,filled,low]=samples.snapshots;
  const evidence=JSON.stringify(samples);
  assert.notDeepEqual(samples.paint.ink,samples.paint.background,'Folds need the real surface colour');
  assert(envelopes.forming && envelopes.outside>envelopes.solid*.3 && envelopes.centre<10,evidence);
  assert(joining.forming && joining.centre>filled.centre*.7 && joining.tips<filled.tips*.55,evidence);
  assert(!filled.forming && filled.outside===0 && filled.tips>800 && filled.centre>1000,evidence);
  assert.equal(low.solid,filled.solid,'Lower detail must still assemble every piece');
}

(async () => {
  const browser = await chromium.launch({headless:true, ...(process.env.MAILAI_TEST_BROWSER_CHANNEL ? {channel:process.env.MAILAI_TEST_BROWSER_CHANNEL} : {})});
  try {
    const page = await browser.newPage({viewport:{width:1280,height:1000}});
    const requests = [], errors = [];
    page.on('request', request => requests.push(request.url()));
    page.on('pageerror', error => errors.push(String(error)));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.addInitScript(() => {
      window.authorDraws = 0;
      window.activeLogoWorkers = 0;
      window.logoLevels = [];
      // Expose the logo's own media query without changing the browser's
      // notification order or the independent query in reducedMotion().
      const media = window.matchMedia.bind(window);
      window.matchMedia = query => {
        const result = media(query);
        if (query === '(prefers-reduced-motion: reduce)') window.logoMotion ??= result;
        return result;
      };
      const draw = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function(...args) {
        if (this.canvas.closest('[data-author-logo]')) window.authorDraws++;
        return draw.apply(this,args);
      };
      window.Worker = class extends Worker {
        constructor(...args) {
          super(...args);
          window.logoSrc=String(args[0]);
          window.activeLogoWorkers++;
          this.addEventListener('message', ({data})=>{
            if (data.bmp && window.logoLevels.at(-1)!==data.level) window.logoLevels.push(data.level);
          });
        }
        postMessage(data, ...args) {
          if (data?.paint) window.logoPaint=data.paint;
          if (window.slowLogo && data === 'ok') {
            setTimeout(()=>super.postMessage(data, ...args),95);
          } else {
            super.postMessage(data, ...args);
          }
        }
        terminate() {
          window.activeLogoWorkers--;
          super.terminate();
        }
      };
    });
    await page.route('http://mailai.test/**', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/') return route.fulfill({contentType:'text/html',body:fs.readFileSync(path.join(root,'index.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, tag => /\/static\/(author-logo|settings-scroll)\.js\?/.test(tag) ? tag : '')});
      const file = path.join(root,url.pathname.replace('/static/',''));
      return fs.existsSync(file) ? route.fulfill({path:file}) : route.abort();
    });
    await page.goto('http://mailai.test/');
    await page.addScriptTag({url:'http://mailai.test/static/i18n.js'});
    assert(!requests.some(url=>url.includes('/vendor/three/')),'hidden author panel must not load the 3D runtime');
    assert(!requests.some(url=>/author-logo-(scene|mark)|author-ljh/.test(url)),'defer all logo assets until the panel is opened');
    const js = fs.readFileSync(path.join(root,'app.js'),'utf8');
    const select = js.slice(js.indexOf('function selectSystemTab('),js.indexOf('async function loadSystemConfig('));
    const handlers = js.slice(js.indexOf("document.getElementById('system-tabs').addEventListener"),js.indexOf("document.getElementById('show-server-folders').addEventListener"));
    await page.evaluate('(() => {\n' + select + '\nlet _systemTab; function loadBackups() { window.backupLoads = (window.backupLoads || 0) + 1; }\n' + handlers + '\n})()');
    await page.evaluate(() => {
      document.getElementById('app-preloader').remove();
      document.querySelector('.layout').classList.add('hidden');
      document.getElementById('system-view').classList.remove('hidden');
    });
    let showMark;
    const firstLoad=new Promise(resolve=>{showMark=resolve;});
    await page.route('**/author-logo-mark.js*',async route=>{
      await firstLoad;
      await route.fallback();
    },{times:1});
    await page.locator('[data-system-tab="about"]').click();
    assert(await page.locator('.author-page').isVisible());
    assert(!await page.locator('.author-avatar').isVisible(),'The completed fallback must not flash before assembly');
    showMark();
    const logo = page.locator('[data-author-logo]');
    await page.waitForFunction(()=>document.querySelector('[data-author-logo]').dataset.logoState==='ready');
    await page.waitForFunction(()=>window.authorDraws>0);
    assert(await page.locator('.author-avatar').evaluate(el => el.complete && el.naturalWidth > 0));
    assert.equal(await logo.getAttribute('aria-pressed'),'true');
    const frameA = await logo.screenshot();
    await page.waitForTimeout(800);
    const frameB = await logo.screenshot();
    assert(!frameA.equals(frameB),'flowing highlights must visibly move at profile size');
    await logo.click();
    await page.mouse.move(0,0);
    await page.waitForTimeout(900);
    assert.equal(await logo.getAttribute('aria-pressed'),'false');
    assert.equal(await page.evaluate(()=>window.activeLogoWorkers),0,'paused animation releases the worker');
    const pausedA = await logo.screenshot();
    await page.waitForTimeout(150);
    assert(pausedA.equals(await logo.screenshot()),'pause must freeze the logo');
    const logoBounds = await logo.boundingBox();
    await page.mouse.move(logoBounds.x+logoBounds.width*.75,logoBounds.y+logoBounds.height*.3);
    await page.waitForTimeout(650);
    assert(!pausedA.equals(await logo.screenshot()),'pointer rotation must remain available with highlights paused');
    await page.mouse.down();
    await page.mouse.move(logoBounds.x+logoBounds.width*.94,logoBounds.y+logoBounds.height*.55,{steps:5});
    await page.mouse.up();
    assert.equal(await logo.getAttribute('aria-pressed'),'false','dragging must not toggle highlight playback');
    await page.mouse.move(0,0);
    await page.waitForTimeout(1000);
    assert(pausedA.equals(await logo.screenshot()),'leaving the logo must restore its exact front view');
    await logo.press('Enter');
    await page.waitForFunction(()=>document.querySelector('[data-author-logo]').getAttribute('aria-pressed')==='true');
    await page.waitForFunction(()=>window.activeLogoWorkers===0);
    assert(await logo.locator('.ljh-sheet').isVisible(),'finishing leaves the vector mark');
    assert.equal(await logo.locator('canvas').evaluate(c=>c.width),1,'release the drawing buffer');
    await checkAssembly(page);
    const edge=logo.locator('.ljh-sides polygon').first();
    const front=await edge.getAttribute('points');
    const bevel=logo.locator('.ljh-sheet > g > polygon').last();
    const silhouette=await bevel.getAttribute('points');
    const cast=logo.locator('.ljh-shadow');
    const shadowAtRest=await cast.evaluate(el=>getComputedStyle(el).transform);
    await logo.hover({position:{x:logoBounds.width*.8,y:logoBounds.height*.35}});
    await page.waitForFunction(original=>document.querySelector('.ljh-sides polygon').getAttribute('points')!==original,front);
    assert.notEqual(await edge.getAttribute('points'),front,'the back edge follows the viewing angle');
    assert.notEqual(await bevel.getAttribute('points'),silhouette,'the face itself is perspective projected');
    if(await cast.isVisible()){
      await page.waitForFunction(original=>getComputedStyle(document.querySelector('.ljh-shadow')).transform!==original,shadowAtRest);
    }
    await page.mouse.move(0,0);
    await page.waitForFunction(original=>document.querySelector('.ljh-sides polygon').getAttribute('points')===original,front);
    assert.equal(await edge.getAttribute('points'),front,'the extruded sides settle back into alignment');
    assert.equal(await bevel.getAttribute('points'),silhouette,'no accumulated projection drift');
    assert.equal(await page.evaluate(()=>window.activeLogoWorkers),0,'parallax does not restart playback');
    await page.evaluate(()=>{
      window.slowLogo = true;
      window.logoLevels = [];
    });
    await logo.press('Enter');
    await page.waitForFunction(()=>window.logoLevels.length>0 && window.activeLogoWorkers===0,null,{timeout:3000});
    const levels = await page.evaluate(()=>{ window.slowLogo=false; return window.logoLevels; });
    assert.equal(levels.at(-1),0,'under sustained backpressure the worker must reach the lightest tier and stop early');
    assert(await logo.locator('.ljh-sheet').isVisible());
    await page.evaluate(()=>setI18nLanguage('en'));
    assert.match(await logo.getAttribute('aria-label'),/play animation/);
    await page.evaluate(()=>setI18nLanguage('zh-CN'));
    assert.equal(await page.locator('.author-signature').count(),0,'author identity should appear only once');
    assert.equal(await page.locator('.author-boundary').evaluate(el => getComputedStyle(el).borderLeftWidth),'0px');
    for (const theme of ['light','dark']) {
      await page.evaluate(t => document.documentElement.dataset.theme=t,theme);
      await page.waitForTimeout(250);
      await page.screenshot({path:path.resolve(__dirname,`../build/author-${theme}.png`),fullPage:true});
      const contrast = await page.locator('.author-page').evaluate(root => {
        const ctx=document.createElement('canvas').getContext('2d');
        const paint=color=>{ctx.fillStyle=color;ctx.fillRect(0,0,1,1)};
        const luminance=rgb=>rgb.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
        return [...root.querySelectorAll('.author-copy h3,.author-copy p,.author-motto,.author-trust-card p,.author-boundary p')].map(n=>{
          const chain=[];for(let parent=n;parent;parent=parent.parentElement)chain.unshift(parent);
          ctx.clearRect(0,0,1,1);paint('#fff');chain.forEach(parent=>paint(getComputedStyle(parent).backgroundColor));
          const bg=luminance([...ctx.getImageData(0,0,1,1).data]);ctx.clearRect(0,0,1,1);paint(getComputedStyle(n).color);
          const fg=luminance([...ctx.getImageData(0,0,1,1).data]);return {text:n.textContent.slice(0,40),ratio:(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)};
        }).filter(row=>row.ratio<4.5);
      });
      assert.deepEqual(contrast,[],`${theme} rendered text contrast`);
    }
    await page.evaluate(()=>document.documentElement.dataset.theme='light');
    for (const width of [1920,2560,3440]) {
      await page.setViewportSize({width,height:1080});
      await page.waitForTimeout(200);
      const layout = await page.evaluate(()=>{
        const view=document.getElementById('system-view'),panel=document.querySelector('.author-page');
        const bounds=view.getBoundingClientRect(),content=panel.querySelector('.about-overview').getBoundingClientRect();
        const tabs=view.querySelector('.system-tabs').getBoundingClientRect();
        return {edgeGap:bounds.right-content.right,railGap:bounds.right-panel.getBoundingClientRect().right,contentWidth:content.width,navGap:content.left-tabs.right,overflow:panel.scrollWidth-panel.clientWidth};
      });
      assert(layout.railGap>=0 && layout.railGap<=8,`${width}px: scrollbar stays at the workspace edge`);
      assert(layout.edgeGap>=0 && layout.contentWidth>=800 && layout.contentWidth<=1808,`${width}px: content stays inside the workspace at a bounded reading width`);
      assert(layout.navGap<=32,`${width}px: content must use available width`);
      assert(layout.overflow<=1,`${width}px: no horizontal overflow`);
      const overlaps=await logo.evaluate(el=>{
        const panel=el.closest('.author-page').getBoundingClientRect();
        const card=el.closest('.about-overview').getBoundingClientRect();
        const mark=el.querySelector('.ljh-sheet > g').getBoundingClientRect();
        const name=el.parentElement.querySelector('.author-copy').getBoundingClientRect();
        return mark.top>=panel.top && mark.top<card.top && mark.bottom>card.top &&
          mark.left>card.left+card.width/2 && mark.bottom<name.top;
      });
      assert(overlaps,`${width}px: the relief crosses the top right edge, clear of the title and author name`);
      if (width===1920) await page.screenshot({path:path.resolve(__dirname,'../build/author-wide.png'),fullPage:true});
    }
    const panel=page.locator('.author-page');
    for (const [width,height,zoom] of [[1440,900,1.25],[1366,768,1],[1280,720,1],[1920,700,1]]) {
      await page.setViewportSize({width,height});
      await page.evaluate(scale=>{
        document.body.style.zoom=scale;
        document.documentElement.style.setProperty('--fz',scale);
      },zoom);
      const reachable=await panel.evaluate(el=>{
        const bounds=el.getBoundingClientRect();
        el.scrollTop=0;
        const check=el.querySelector('#btn-check-update').getBoundingClientRect();
        el.scrollTop=el.scrollHeight;
        const end=el.querySelector('.author-boundary').getBoundingClientRect();
        el.scrollTop=0;
        return el.scrollWidth<=el.clientWidth+1 && check.top>=bounds.top && check.bottom<=bounds.bottom
          && end.top>=bounds.top && end.bottom<=bounds.bottom+1 && !document.scrollingElement.scrollTop;
      });
      assert(reachable,`About keeps update controls visible and the full privacy text reachable at ${width}×${height} with ${zoom*100}% UI scale`);
    }
    // Long release notes should still scroll inside the panel, leaving the header fixed.
    await page.locator('#app-release-summary').evaluate(details=>{
      details.classList.remove('hidden');
      details.querySelector('#app-release-summary-notes').textContent='本次更新说明。\n'.repeat(32);
      details.open=true;
    });
    await page.waitForTimeout(200);
    const headerTop=await page.locator('.system-header').evaluate(el=>el.getBoundingClientRect().top);
    await panel.evaluate(el=>{el.scrollTop=el.scrollHeight;});
    await page.waitForTimeout(100);
    assert(await panel.evaluate(el=>el.scrollTop>0),'short wide windows must still scroll for long release notes');
    assert.equal(await page.locator('.system-header').evaluate(el=>el.getBoundingClientRect().top),headerTop,'settings header must remain fixed');
    assert.equal(await page.evaluate(()=>document.scrollingElement.scrollTop),0,'the panel must own scrolling');
    assert(await panel.evaluate(el=>el.classList.contains('scrollbar-visible')),'scrolling must reveal the native thumb');
    await panel.evaluate(el=>{el.scrollTop=0;});
    await page.locator('#app-release-summary').evaluate(details=>{
      details.open=false;
      details.classList.add('hidden');
    });
    await page.setViewportSize({width:1280,height:1000});
    await page.locator('[data-system-tab="maintenance"]').click();
    assert(await page.locator('[data-system-panel="maintenance"]').isVisible());
    assert.equal(await page.evaluate(()=>window.backupLoads),1);
    await page.locator('[data-system-tab="about"]').click();
    const waitForPlayback = () => page.waitForFunction(() =>
      window.activeLogoWorkers === 1 && document.querySelector('[data-author-logo].ljh-live[aria-pressed="true"]'));
    await waitForPlayback();
    await page.evaluate(()=>document.documentElement.setAttribute('data-ui-motion-paused',''));
    await page.waitForFunction(()=>window.activeLogoWorkers===0);
    assert(await logo.isDisabled());
    assert(await logo.locator('.ljh-sheet').isVisible(),'Paused client shows the complete vector mark');
    await page.evaluate(()=>document.documentElement.removeAttribute('data-ui-motion-paused'));
    await logo.press('Enter');
    await waitForPlayback();
    await page.locator('[data-about-target="guide"]').click();
    assert(await page.locator('[data-system-panel="guide"]').isVisible());
    await page.waitForTimeout(200);
    const hiddenDraws = await page.evaluate(()=>window.authorDraws);
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(()=>window.authorDraws),hiddenDraws,'hidden panels must stop GPU rendering');
    assert.equal(await page.evaluate(()=>window.activeLogoWorkers),0,'hidden panels must not keep workers');
    // Simulate a media query changing at the queued frame, before its change event.
    await logo.evaluate(button => {
      const raf = window.requestAnimationFrame;
      const proto = MediaQueryList.prototype;
      const matches = Object.getOwnPropertyDescriptor(proto,'matches');
      window.requestAnimationFrame = callback => raf.call(window, time => {
        if (!button.classList.contains('ljh-pending')) return callback(time);
        Object.defineProperty(proto,'matches',{...matches,get() {
          if (this.media !== '(prefers-reduced-motion: reduce)') return matches.get.call(this);
          window.reducedAtLogoFrame = true;
          return true;
        }});
        try { callback(time); } finally {
          Object.defineProperty(proto,'matches',matches);
          if (window.reducedAtLogoFrame) window.requestAnimationFrame = raf;
        }
      });
    });
    await page.locator('[data-system-tab="about"]').click();
    await page.waitForFunction(()=>window.reducedAtLogoFrame);
    assert(await logo.locator('.ljh-sheet').isVisible(),'cancelled startup must reveal the static mark before the change event');
    assert(await logo.isDisabled(),'cancelled startup must disable animation controls');
    assert.equal(await page.evaluate(()=>window.activeLogoWorkers),0,'cancelled startup must not create a worker');
    await page.locator('[data-about-target="guide"]').click();
    await page.locator('[data-system-tab="about"]').click();
    await waitForPlayback();
    // The value can be observable before change is delivered. The very next
    // bitmap must be discarded, even if the notification never arrives.
    const beforeReduction = await page.evaluate(() => {
      Object.defineProperty(window.logoMotion, 'matches', {configurable:true, value:true});
      return window.authorDraws;
    });
    await page.waitForFunction(n => !window.activeLogoWorkers || window.authorDraws > n, beforeReduction);
    assert.equal(await page.evaluate(()=>window.authorDraws),beforeReduction,'a late bitmap must not reach the canvas');
    assert.equal(await page.evaluate(()=>window.activeLogoWorkers),0);
    assert.equal(await logo.getAttribute('aria-pressed'),'false');
    assert(await logo.isDisabled());
    assert(await logo.locator('.ljh-sheet').isVisible());
    assert.equal(await logo.locator('canvas').evaluate(c=>c.width),1);
    await page.evaluate(()=>{delete window.logoMotion.matches;});
    await page.locator('[data-about-target="guide"]').click();
    await page.locator('[data-system-tab="about"]').click();
    await waitForPlayback();
    await reducedMotion(page,'reduce');
    await page.waitForFunction(()=>document.querySelector('[data-author-logo]').getAttribute('aria-pressed')==='false');
    assert.equal(await logo.getAttribute('aria-pressed'),'false','reduced motion must stop playback');
    assert.equal(await page.evaluate(()=>window.activeLogoWorkers),0);
    assert(await logo.locator('.ljh-sheet').isVisible(),'reduced motion displays the finished mark');
    assert(await logo.isDisabled());
    await reducedMotion(page,'no-preference');
    assert(await logo.isEnabled());
    assert.equal(await logo.getAttribute('aria-pressed'),'false','do not restart automatically');
    await logo.press('Enter');
    await waitForPlayback();
    await reducedMotion(page,'reduce');
    assert(await logo.isDisabled());
    assert.equal(await page.evaluate(()=>window.activeLogoWorkers),0);
    await page.setViewportSize({width:390,height:844});
    await page.waitForTimeout(450);
    assert(await page.locator('.author-page').evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert(await logo.evaluate(el=>el.getBoundingClientRect().top>=document.querySelector('.app-update-policy').getBoundingClientRect().bottom),'stacked mark stays below update controls');
    await page.screenshot({path:path.resolve(__dirname,'../build/author-mobile.png'),fullPage:true});
    assert(!requests.some(url=>!url.startsWith('http://mailai.test/')),'logo must use only bundled local resources');
    assert.deepEqual(errors,[]);
    await logo.locator('canvas').evaluate(canvas=>canvas.dispatchEvent(new Event('contextlost')));
    await page.waitForFunction(()=>document.querySelector('[data-author-logo]').dataset.logoState==='fallback');
    assert(await page.locator('.author-avatar').isVisible(),'lost canvas context must restore the static logo');
    assert(await logo.isDisabled());
    await page.screenshot({path:path.resolve(__dirname,'../build/author-fallback.png'),fullPage:true});
    console.log('Author: local assets, lazy load, envelope-to-fold assembly, pause, reduced motion, context fallback, worker cleanup, navigation, 1920/2560/3440px layout, short-window scrolling, mobile, light/dark contrast passed');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
