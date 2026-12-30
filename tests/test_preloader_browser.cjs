const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {chromium, webkit} = require('playwright');

(async () => {
  const root = path.join(__dirname, '../app/web/static');
  const appSource = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const hidePreloaderSource = appSource.slice(
    appSource.indexOf('function hideAppPreloader('),
    appSource.indexOf('// ===== 三栏宽度拖拽与本地记忆 ====='),
  );
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
  const useWebKit = process.env.MAILAI_PRELOADER_WEBKIT === '1';
  const browser = await (useWebKit ? webkit : chromium).launch({...(process.env.CI || useWebKit ? {} : {channel:'chrome'}), headless: true});
  try {
    const page = await browser.newPage({viewport: {width: 1440, height: 900}, recordVideo:{dir:path.resolve(__dirname,'../build/startup-video'),size:{width:1440,height:900}}});
    await page.route('http://mailai.test/**', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/') return route.fulfill({contentType: 'text/html', body: html});
      const file = path.join(root, url.pathname.replace('/static/', ''));
      return fs.existsSync(file) ? route.fulfill({path: file}) : route.abort();
    });
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.goto('http://mailai.test/');
    for (const file of ['i18n.js','i18n-catalog.js','i18n-runtime.js']) await page.addScriptTag({path:path.join(root,file)});
    await page.addScriptTag({path: path.join(root, 'companion.js')});
      await page.addScriptTag({path:path.join(root,'brand.js')});
    await page.addScriptTag({content: hidePreloaderSource});

    const preloader = page.locator('#app-preloader');
    const mascot = page.locator('.preloader-companion .mail-companion');
    assert(await preloader.isVisible(), 'preloader should be visible before initial data resolves');
    assert.equal(await page.locator('.layout').evaluate(el=>getComputedStyle(el).opacity),'0',
      'loaded rows must not show through the startup skeleton');
    assert.equal(await page.locator('#reading-empty').evaluate(el=>getComputedStyle(el).visibility),'hidden',
      'startup copy must not overlap the reading empty state');
    assert.equal(await mascot.count(), 1, 'startup should reuse the XiaoYou vector rig');
    assert.equal(await page.locator('.preloader-route-line path').count(), 1,
      'the mail route must be a single continuous curve');
    assert.equal(await page.locator('.preloader-route-line path').evaluate(el => getComputedStyle(el).vectorEffect), 'non-scaling-stroke',
      'route stroke weight must survive responsive resizing');
    assert.equal(await page.locator('.preloader-mail').count(), 2, 'only two quiet envelope markers remain');
    assert.equal(await page.locator('.preloader-brand [data-brand-mark]').evaluate(el => parseFloat(getComputedStyle(el).width)), 24);
    assert.equal(await page.locator('.preloader-route-line').evaluate(el => parseFloat(getComputedStyle(el).strokeWidth)), 1.1);
    const initialRoute = await page.locator('#preloader-route-path').getAttribute('d');
    const checkRouteCards = async () => {
      const track = await page.locator('.preloader-route').boundingBox();
      for (const card of await page.locator('.preloader-mail').all()) {
        const box = await card.boundingBox();
        assert(box.y >= track.y && box.y + box.height <= track.y + track.height,
          'mail cards must not be clipped by the route');
      }
    };
    await checkRouteCards();
    const checkFrames = async () => {
      // Zoom and responsive layout updates cross rendering frames; wait for
      // actual geometry instead of assuming a CI machine settles in 60 ms.
      await page.waitForFunction(() => [...document.querySelectorAll('[data-startup-pane]')].every(frame => {
        if (frame.hidden) return true;
        const pane = document.querySelector(`.layout > .${frame.dataset.startupPane}`);
        if (!pane) return true;
        const a = frame.getBoundingClientRect(), b = pane.getBoundingClientRect();
        return ['x','y','width','height'].every(key => Math.abs(a[key]-b[key]) < 2);
      }), null, {timeout:3000});
      for (const name of ['sidebar', 'list-pane', 'reading-pane']) {
        const frame = await page.locator(`[data-startup-pane="${name}"]`).boundingBox();
        const pane = await page.locator(`.layout > .${name}`).boundingBox();
        if (!frame || !pane) continue;
        for (const key of ['x', 'y', 'width', 'height']) {
          assert(Math.abs(frame[key]-pane[key]) < 2, `startup ${name} ${key} must match the live layout`);
        }
      }
    };
    assert.equal(await page.locator('.preloader-frame:visible').count(), 3,
      'desktop startup should show the three workspace silhouettes');
    await checkFrames();
    assert(await page.locator('.preloader-companion').evaluate(el => el.classList.contains('introducing')),
      'XiaoYou should begin with an entrance and greeting, not a walking loop');
    assert.equal(await mascot.locator('.companion-arm-left').evaluate(el => getComputedStyle(el).animationName), 'startup-welcome');
    assert.equal(await mascot.locator('.companion-wave').evaluate(el => getComputedStyle(el).animationName), 'none',
      'The occupied wing must not greet independently of the letter');
    assert(await mascot.evaluate(svg => svg.querySelector('.companion-carry').contains(svg.querySelector('.companion-wave')) && svg.querySelector('.companion-carry').contains(svg.querySelector('.companion-bag'))),
      'Startup must preserve the shared holding rig');
    await page.waitForTimeout(700);
    await page.screenshot({path:path.resolve(__dirname,'../build/preloader-welcome.png')});
    await page.waitForTimeout(1200);
    // The one-shot shift can finish while the screenshot is being encoded.
    // Inspect its real CSS timeline in one task, including the held end pose.
    const poses = await mascot.locator('.companion-torso').evaluate(el => {
      const shift = el.getAnimations().find(a => a instanceof CSSAnimation && a.animationName === 'startup-ready');
      if (!shift) throw new Error('The greeting must transition to startup-ready');
      const {duration, iterations} = shift.effect.getTiming();
      const {currentTime, playState} = shift;
      if (!Number.isFinite(duration) || duration <= 0 || iterations !== 1 ||
          !['running', 'finished'].includes(playState) || shift.playbackRate <= 0)
        throw new Error('The weight shift must play forward exactly once');
      shift.pause();
      try {
        return [0, .2, 1].map(progress => {
          shift.currentTime = progress * duration;
          return getComputedStyle(el).transform;
        });
      } finally {
        shift.currentTime = currentTime;
        if (playState === 'finished') shift.finish();
        else shift.play();
      }
    });
    assert(new Set(poses).size>1, 'the wave should flow into a single weight shift');
    await page.waitForTimeout(270); // Preserve the original settling period before the turn checks.
    assert(await mascot.evaluate(svg=>['left','right'].every(side=>!svg.querySelector('.companion-foot-'+side).getAnimations().length)),
      'Feet stay planted instead of walking in place');
    // A turn must never squeeze the new round body or detach its holding wing.
    for(const style of ['nature','ranger']) {
      await page.evaluate(style=>document.body.dataset.petStyle=style,style);
      for(let phase=0;phase<4;phase++) {
        const shape=await mascot.evaluate(svg=>{
          const matrix=selector=>new DOMMatrixReadOnly(getComputedStyle(svg.querySelector(selector)).transform);
          const ratios=['.companion-figure','.companion-facing','.companion-head','.companion-torso'].map(selector=>{
            const m=matrix(selector);return Math.hypot(m.a,m.b)/Math.hypot(m.c,m.d);
          });
          return {ratios,facing:Math.sign(matrix('.companion-heading').a),bodyFacing:Math.sign(matrix('.companion-facing').a),carry:getComputedStyle(svg.querySelector('.companion-wave')).transform,
            letter:getComputedStyle(svg.querySelector('.companion-bag')).transform};
        });
        assert.equal(shape.facing,-1,'Rightward hand-off keeps the tail behind the pet');
        assert.equal(shape.bodyFacing,1,'Startup turns without mirroring the body and holding hand');
        assert(shape.ratios.every(r=>Math.abs(r-1)<.001),`${style}: the ready pose keeps body and face proportions`);
        assert.equal(shape.carry,shape.letter,`${style}: letter and holding wing move together`);
        await page.waitForTimeout(85);
      }
      await page.screenshot({path:path.resolve(__dirname,`../build/preloader-${style}-rigid-walk.png`)});
    }
    await page.evaluate(()=>document.body.dataset.petStyle='nature');
    assert.equal((await page.locator('.preloader-status span').textContent()).trim(), '正在初始化邮件工作台');
    assert((await page.locator('.preloader-brand').boundingBox()).width < 150, 'brand signature must stay compact');
    assert.match(appSource, /app\.preloaderLoading.*正在载入邮箱数据/s,
      'connected startup should report mailbox-data initialization');
    assert.match(appSource, /app\.preloaderConnect.*正在准备邮箱连接/s,
      'first-run startup should not claim that mail is already loading');

    const themes = {};
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
      themes[theme] = await page.evaluate(() => ({
        backdrop: getComputedStyle(document.querySelector('.app-preloader'), '::before').backgroundImage,
        status: getComputedStyle(document.querySelector('.preloader-status span')).color,
        mail: getComputedStyle(document.querySelector('.preloader-mail')).backgroundColor,
      }));
      await page.screenshot({path: path.resolve(__dirname, `../build/preloader-${theme}.png`)});
    }
    assert.notDeepEqual(themes.light, themes.dark, 'light and dark launch themes must be visually distinct');

    await page.setViewportSize({width: 390, height: 844});
    await page.waitForTimeout(550);
    await checkFrames();
    await checkRouteCards();
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
      await page.screenshot({path: path.resolve(__dirname, `../build/preloader-mobile-${theme}.png`)});
    }
    for (const selector of ['.preloader-brand', '.preloader-status', '.preloader-companion']) {
      const box = await page.locator(selector).boundingBox();
      assert(box.x >= 0 && box.x + box.width <= 390, `${selector} should fit the narrow launch viewport`);
      assert(box.y >= 0 && box.y + box.height <= 844, `${selector} should fit the narrow launch viewport`);
    }
    await page.setViewportSize({width: 1440, height: 900});

    // The responsive launcher and startup lane have CSS transitions after
    // leaving the narrow viewport. Sample the stable destination, not its
    // intermediate position on a slower CI runner.
    await page.waitForTimeout(600);

    const before = await page.locator('.preloader-companion').boundingBox();
    const target = await page.locator('#assistant-orb .companion-art').boundingBox();
    await page.evaluate(()=>{
      window.startupPaintSamples=[];
      const sample=()=>{
        const loader=document.getElementById('app-preloader');if(!loader)return;
        startupPaintSamples.push({
          skeleton:Number(getComputedStyle(loader.querySelector('.preloader-workspace')).opacity),
          workspace:Number(getComputedStyle(document.querySelector('.layout')).opacity),
          empty:getComputedStyle(document.getElementById('reading-empty')).visibility,
        });
        requestAnimationFrame(sample);
      };sample();
    });
    await page.evaluate(() => hideAppPreloader());
    await page.waitForTimeout(150);
    assert(await preloader.evaluate(el => el.classList.contains('completion-confirmed')));
    assert.match(await page.locator('.preloader-status span').textContent(), /工作台已就绪|Workspace ready/);
    assert.equal(await page.locator('.preloader-brand .mailai-wordmark-ai').evaluate(el => getComputedStyle(el).display), 'inline');
    await page.screenshot({path:path.resolve(__dirname,'../build/preloader-complete.png')});
    await page.waitForTimeout(750);
    assert(await page.locator('.preloader-workspace').evaluate(el => Number(getComputedStyle(el).opacity) < .5),
      'workspace silhouettes should dissolve as the real panes emerge');
    // Seek the real browser timelines, then resume at the original times. A
    // wall-clock sample can already be in the rebound on a busy runner.
    const shot = await mascot.evaluate(svg => {
      const source=svg.parentElement, motions=source.getAnimations({subtree:true});
      const times=motions.map(a=>a.currentTime);
      // Pause before seeking so WebKit samples the compositor on the same frame as the SVG.
      motions.forEach(a=>a.pause());
      const seek=t=>motions.forEach(a=>{a.currentTime=t*a.effect.getTiming().duration;});
      const css=selector=>getComputedStyle(svg.querySelector(selector));
      const matrix=node=>new DOMMatrixReadOnly(getComputedStyle(node).transform);
      const angle=node=>Math.atan2(matrix(node).b,matrix(node).a);
      const head=svg.querySelector('.companion-head');
      // The stance loads before the body moves. Sample equal time steps to
      // catch a jump to full speed or a roll that starts while still grounded.
      const lift=[0,.16,.175,.19,.205].map(t=>{
        seek(t);
        const {x,y}=source.getBoundingClientRect();
        const body=matrix(svg.querySelector('.companion-figure'));
        return {x,y,roll:angle(svg),lean:angle(svg.querySelector('.companion-torso')),sx:body.a,sy:body.d};
      });
      seek(.223);
      const spring=matrix(svg.querySelector('.companion-figure')).a;
      let rotation=0,last;
      for(let i=0;i<=16;i++){
        seek(.15+i*.025);
        const theta=angle(svg);
        if(i)rotation+=Math.atan2(Math.sin(theta-last),Math.cos(theta-last));
        last=theta;
      }
      seek(.335);
      const middle=source.getBoundingClientRect().toJSON();
      const tucked=matrix(svg.querySelector('.companion-foot-left')).f;
      const shadow=+css('.companion-shadow').opacity;
      const grip=css('.companion-bag').transform===css('.companion-wave').transform;
      seek(.55);const landing=source.getBoundingClientRect().bottom;
      seek(.6);const rebound=source.getBoundingClientRect().bottom;
      seek(.61);const dizzy=+css('.startup-dizzy').opacity===1 && +css('.startup-stars').opacity===1;
      const shake=[.705,.74,.775].map(t=>{seek(t);return angle(head);});
      seek(.865);
      const smiling=+css('.companion-grin').opacity===1 && +css('.companion-happy-eyes').opacity===1 &&
        +css('.startup-stars').opacity===0 && +css('.startup-dizzy').opacity===0 && Math.abs(angle(svg))<.01;
      motions.forEach((a,i)=>{a.currentTime=times[i];a.play();});
      return {middle,lift,spring,rotation,tucked,shadow,grip,landing,rebound,dizzy,shake,smiling,
        finite:motions.every(a=>a.effect.getTiming().iterations===1)};
    });
    const {middle,lift}=shot;
    assert(lift[1].lean<-.1 && lift[0].x===lift[1].x && lift[0].y===lift[1].y,'Wind-up pivots over stationary feet');
    assert(lift[1].sx<.93 && lift[1].sx>.87 && lift[1].sx===lift[1].sy && shot.spring>1,'A uniform contraction releases into a small spring');
    assert(lift.every(p=>Math.abs(p.roll)<.01) && lift[4].y<lift[1].y-5,'Lift before spinning');
    const speeds=lift.slice(2).map((p,i)=>Math.hypot(p.x-lift[i+1].x,p.y-lift[i+1].y));
    assert(speeds[0]>0 && speeds[0]<speeds[1] && speeds[1]<speeds[2],'Acceleration builds progressively at takeoff');
    assert(shot.finite && shot.rotation>4*Math.PI && shot.rotation<4.5*Math.PI,'Two complete forward rolls, then a slight overshoot');
    assert(middle.y<before.y-52 && shot.shadow===0 && shot.tucked<0 && shot.grip,'Airborne with feet tucked, no floating shadow or loose letter');
    assert(shot.landing-shot.rebound>8 && shot.dizzy,'Rebound with spiral eyes and orbiting stars');
    assert(shot.shake[0]<0 && shot.shake[1]>0 && shot.shake[2]<0 && shot.smiling,'Shake off the stars, face forward and grin');
    assert.notEqual(await page.locator('#preloader-route-path').getAttribute('d'), initialRoute,
      'the contour must reshape into the reading pane rather than simply slide away');
    assert(middle.x > before.x && middle.x < target.x,
      'the hand-off should interpolate through an in-between position');
    assert(middle.width < before.width && middle.width > target.width,
      'the hand-off should scale continuously instead of jumping at the end');
    const movingParts = await page.locator('.preloader-companion').evaluate(el =>
      el.getAnimations({subtree:true}).map(animation => animation.effect?.target?.getAttribute?.('class') || ''));
    assert(movingParts.some(value => value.includes('companion-foot-left')),
      'the hand-off should include a foot tuck and landing');
    assert(movingParts.some(value => value.includes('companion-carry')),
      'the envelope bag should follow through during the toss');
    // Inspect exact terminal keyframes while the overlay is still alive.
    // A wall-clock sample 55 ms before removal races on shared CI runners.
    await page.locator('.preloader-companion').evaluate(el => el.getAnimations().forEach(animation => animation.finish()));
    const after = await page.locator('.preloader-companion').boundingBox();
    assert(after.x > before.x + 300, 'XiaoYou should move horizontally toward the persistent launcher');
    assert(Math.abs(after.x - target.x) < 2 && Math.abs(after.y - target.y) < 2,
      'XiaoYou should finish at the persistent launcher’s exact rectangle');
    assert(Math.abs(after.width - target.width) < 2 && Math.abs(after.height - target.height) < 2,
      'XiaoYou should smoothly adopt the persistent launcher’s exact scale');
    const brandOpacity = await page.locator('.topbar .brand').evaluate(el => {
      el.getAnimations().forEach(animation => animation.finish());
      return Number(getComputedStyle(el).opacity);
    });
    assert(brandOpacity > .95, 'the startup brand should cross-fade into the real topbar brand');
    await preloader.waitFor({state:'detached'});
    const samples=await page.evaluate(()=>startupPaintSamples);
    assert(samples.length>2,'handoff must be sampled across rendering frames');
    assert(samples.every(s=>s.empty==='hidden'),'empty state waits for the startup mark to leave');
    assert(samples.every(s=>s.skeleton<.05||s.workspace<.05),'skeleton rows and real rows must not paint over each other');
    assert.equal(await page.locator('.layout').evaluate(el=>getComputedStyle(el).opacity),'1');
    assert.equal(await page.locator('#reading-empty').evaluate(el=>getComputedStyle(el).visibility),'visible');

    // CSS zoom changes visual coordinates; verify the logo's actual pieces,
    // not just the opacity of its parent, before the cross-fade completes.
    await page.reload();
    for (const file of ['i18n.js','i18n-catalog.js','i18n-runtime.js']) await page.addScriptTag({path:path.join(root,file)});
    await page.addScriptTag({path: path.join(root, 'companion.js')});
      await page.addScriptTag({path:path.join(root,'brand.js')});
    await page.addScriptTag({content: hidePreloaderSource});
    await page.evaluate(() => {
      document.body.style.zoom = '1.2';
      document.documentElement.style.setProperty('--fz', '1.2');
      const launcher=document.getElementById('mail-assistant');
      launcher.style.left='12px';
      launcher.style.right='auto';
      launcher.dataset.petDock='left';
      document.body.dataset.petStyle='ranger';
    });
    await page.waitForTimeout(60);
    await checkFrames();
    await page.evaluate(() => {
      hideAppPreloader();
      hideAppPreloader(); // repeated readiness signals must be harmless
    });
    await page.waitForTimeout(200);
    assert(!await preloader.evaluate(el => el.classList.contains('leaving')),
      'fast initialization must not interrupt the birth or welcome');
    await page.waitForFunction(() => document.getElementById('app-preloader')?.dataset.handoff === 'running');
    assert(await mascot.evaluate(svg=>{
      const motion=svg.getAnimations().find(a=>a.effect.getKeyframes().some(k=>k.transform));
      const time=motion.currentTime;
      motion.currentTime=.25*motion.effect.getTiming().duration;
      const tilt=new DOMMatrixReadOnly(getComputedStyle(svg).transform).b;
      motion.currentTime=time;
      return tilt<0;
    }),'The left dock reverses the roll');
    await page.waitForTimeout(1150);
    // A fixed wall-clock delay can sample the route before its final frame on
    // loaded CI runners. Verify the destination with the actual animation done.
    await page.locator('.preloader-route').evaluate(el =>
      el.getAnimations().forEach(animation => animation.finish()));
    const contourAlignment = await page.evaluate(() => {
      const path = document.getElementById('preloader-route-path');
      const p = path.getPointAtLength(path.getTotalLength()/2);
      const point = new DOMPoint(p.x,p.y).matrixTransform(path.getScreenCTM());
      return Math.abs(point.y - (document.querySelector('.layout > .reading-pane').getBoundingClientRect().bottom - 1));
    });
    assert(contourAlignment < 2,
      `zoomed route must land on the real reading pane bottom edge (${contourAlignment.toFixed(2)}px)`);
    await page.locator('.preloader-companion').evaluate(el=>el.getAnimations().forEach(a=>a.finish()));
    const left=await page.locator('.preloader-companion').boundingBox();
    const dock=await page.locator('#assistant-orb .companion-art').boundingBox();
    for (const key of ['x','y','width','height']) assert(Math.abs(left[key]-dock[key])<2,'Zoomed left dock aligns '+key);
    for (const selector of ['[data-brand-mark]', 'strong', 'small']) {
      const from = await page.locator(`.preloader-brand ${selector}`).boundingBox();
      const to = await page.locator(`.topbar .brand ${selector}`).boundingBox();
      if (!from || !to) continue;
      for (const key of ['x', 'y', 'width', 'height']) {
        assert(Math.abs(from[key]-to[key]) < 2, `zoomed brand ${selector} ${key} should align exactly`);
      }
    }
    // Measure cleanup against the actual handoff duration including the wind-up.
    await preloader.waitFor({state:'detached',timeout:1400});
    assert.equal(await preloader.count(), 0, 'handoff should remove its overlay and animation effects');

    for (const width of [1440,980]) {
      const split = width === 1440;
      await page.setViewportSize({width,height:split ? 900 : 720});
      // Hold the welcome pose so a successful click cannot be due to the animation ending.
      await page.reload();
      for (const file of ['i18n.js','i18n-catalog.js','i18n-runtime.js','companion.js','brand.js']) {
        await page.addScriptTag({path:path.join(root,file)});
      }
      await page.addScriptTag({content:hidePreloaderSource});
      await page.waitForFunction(split=>{
        const left=parseFloat(document.getElementById('app-preloader').style.getPropertyValue('--startup-reading-left'));
        return split ? left>0 : left===0;
      },split);
      await page.evaluate(()=>{
        const button=document.createElement('button');
        button.className='email-item';
        button.textContent='Open message';
        window.openCount=0;
        button.addEventListener('click',()=>window.openCount++);
        document.getElementById('email-list').replaceChildren(button);
        document.getElementById('app-preloader').dataset.introUntil=String(performance.now()+5000);
        hideAppPreloader();
      });
      await page.waitForFunction(()=>document.querySelector('#app-preloader.workspace-ready') &&
        Number(getComputedStyle(document.querySelector('.layout')).opacity)>.9);
      assert.equal(await preloader.getAttribute('data-handoff'),split?'welcome':'running',
        'Dock immediately when the list has no separate reading pane for the greeting');
      assert.equal(await preloader.evaluate(el=>getComputedStyle(el).pointerEvents),'none');
      await page.locator('#email-list .email-item').click({timeout:1200});
      assert.equal(await page.evaluate(()=>window.openCount),1,'the very first click must activate the message once');
      assert.equal(await preloader.count(),0,'opening the message releases the reader immediately');
    }
    await page.setViewportSize({width:1440,height:900});

    await page.reload();
    for (const file of ['i18n.js','i18n-catalog.js','i18n-runtime.js']) await page.addScriptTag({path:path.join(root,file)});
    await page.addScriptTag({path: path.join(root, 'companion.js')});
      await page.addScriptTag({path:path.join(root,'brand.js')});
    await page.addScriptTag({content:hidePreloaderSource});
    await page.evaluate(()=>{
      document.getElementById('app-preloader').dataset.introUntil='0';
      hideAppPreloader();
      window.flightAnimations=document.querySelector('.preloader-companion').getAnimations({subtree:true});
      window.dispatchEvent(new Event('blur'));
    });
    await preloader.waitFor({state:'detached',timeout:600});
    assert(await page.evaluate(()=>flightAnimations.length>0 && flightAnimations.every(a=>a.playState!=='running')),
      'Losing focus releases the in-flight rig immediately');
    await page.reload();
    for (const file of ['i18n.js','i18n-catalog.js','i18n-runtime.js','companion.js','brand.js']) await page.addScriptTag({path:path.join(root,file)});
    await page.emulateMedia({reducedMotion: 'reduce'});
    assert.equal(await page.locator('.preloader-mail-one').evaluate(el => getComputedStyle(el).animationName), 'none');
    assert.equal(await page.locator('.preloader-route-sheen').evaluate(el => getComputedStyle(el).animationName), 'none');
    assert(!await page.locator('.preloader-companion').evaluate(el => el.getAnimations({subtree:true}).some(animation => {
      const target = animation.effect?.target;
      return target?.closest?.('.companion-figure');
    })), 'startup XiaoYou must not inherit ambient bobbing or acting clips');
    await page.addScriptTag({content:hidePreloaderSource});
    await page.evaluate(() => hideAppPreloader());
    await page.waitForTimeout(260);
    assert.equal(await preloader.count(), 0, 'reduced motion must skip the welcome hold');
    console.log('preloader theme, toss, dizzy recovery, dock alignment and reduced-motion checks passed');
    const video = page.video();
    await page.close();
    await video.saveAs(path.resolve(__dirname,'../build/startup-walk-review.webm'));
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
