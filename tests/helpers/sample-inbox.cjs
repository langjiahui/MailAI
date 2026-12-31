// Exercise the real guest view. Mail, model and draft activity is forbidden.
const assert = require('node:assert/strict');

module.exports = async function sampleInbox(page) {
  const el = selector => page.locator(selector);
  const scene = () => el('.first-intro').getAttribute('data-scene');
  const animation = selector => el(selector).evaluate(node => getComputedStyle(node).animationName);
  const mutations = [];
  const watch = request => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/(?:assistant|drafts|mail\/send|system\/mail\/login|system\/model)/.test(path) ||
        (request.method() !== 'GET' && path !== '/api/ui-preferences')) mutations.push(path);
  };
  assert.equal(await scene(),'intro');
  await page.evaluate(() => applyTheme('light'));
  assert.ok(await el('.valley-day').isVisible());
  assert.ok(!await el('.valley-night').first().isVisible());
  const before = await el('#first-next').boundingBox();
  await el('#first-bird').click();
  assert.equal(await scene(),'greeting');
  assert.match(await el('#first-speech').textContent(), /读书会/);
  assert.deepEqual(await el('#first-next').boundingBox(),before);
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await animation('.valley-plane'),'none');
  assert.equal(await animation('.valley-clouds'),'none');
  await page.evaluate(() => {applyTheme('dark'); document.body.classList.add('companion-paused');});
  await page.emulateMedia({reducedMotion:'no-preference'});
  assert.equal(await animation('.valley-clouds'),'none');
  await page.evaluate(() => document.body.classList.remove('companion-paused'));
  assert.ok(await el('.valley-night').first().isVisible());
  assert.ok(!await el('.valley-day').isVisible());
  page.on('request', watch);
  await el('#first-try').click();
  assert.equal(await el('[data-example]').count(),3);
  assert.match(await el('#example-mailbox header').textContent(),/本地预置/);
  await el('#example-ask').click();
  assert.match(await el('#example-answer').textContent(),/8 个座位/);
  await el('#example-source').click();
  assert.deepEqual(await el('tr.example-source td').allTextContents(),['22','14']);
  await el('[data-example="1"]').click();
  await el('#example-ask').click();
  const draft = el('#example-answer textarea');
  await draft.fill('sample reply only');
  await page.evaluate(() => setI18nLanguage('en'));
  assert.equal(await draft.inputValue(),'sample reply only');
  await el('[data-example="2"]').click();
  await el('#example-ask').click();
  assert.match(await el('#example-answer').textContent(),/code/);
  assert.equal(await el('#example-mailbox a').count(),0);
  await el('[data-example="1"]').click();
  await el('#example-ask').click();
  assert.equal(await draft.inputValue(),'sample reply only');
  await page.keyboard.press('Escape');
  assert.equal(await el('#example-mailbox').innerHTML(),'');
  assert.equal(await page.evaluate(() => document.activeElement.id),'first-try');
  await el('#first-try').click();
  await el('[data-example="1"]').click();
  await el('#example-ask').click();
  assert.notEqual(await draft.inputValue(),'sample reply only');
  await el('#example-close').click();
  page.off('request', watch);
  assert.deepEqual(mutations,[]);
  await page.evaluate(() => setI18nLanguage('zh-CN'));
  await el('#first-address').fill('sample@qq.com');
  await el('#first-next').click();
  assert.equal(await scene(),'private');
  await el('#onboarding-password').fill('synthetic-code');
  await el('#onboarding-form .mail-login-password-toggle').click();
  assert.equal(await el('#onboarding-password').getAttribute('type'),'text');
  for (const [width,height,zoom,theme] of [[1440,900,1,''],[900,640,1.25,'theme_baowu'],[780,620,1.1,'theme_monochrome']]) {
    await page.setViewportSize({width,height});
    await page.evaluate(({zoom,theme}) => {
      document.body.style.zoom = zoom;
      document.documentElement.style.setProperty('--fz',zoom);
      if (theme) document.documentElement.dataset.rewardTheme=theme;
      else delete document.documentElement.dataset.rewardTheme;
    }, {zoom,theme});
    for (const selector of ['#onboarding-password','#onboarding-submit']) {
      const visible = await el(selector).evaluate(node => {
        const b = node.getBoundingClientRect();
        return b.top>=0 && b.bottom<=innerHeight && node.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
      });
      assert.ok(visible,selector + ' visible at ' + [width,height,zoom].join('/'));
    }
  }
  await el('#onboarding-later').click();
  assert.equal(await el('#onboarding-password').inputValue(),'');
  assert.equal(await el('#onboarding-password').getAttribute('type'),'password');
  await el('.start-card .action-primary').click();
  assert.equal(await el('#first-address').isVisible(),true);
  await page.setViewportSize({width:1440,height:1000});
  await page.evaluate(() => {
    delete document.documentElement.dataset.rewardTheme;
    document.body.style.zoom = '1';
    document.documentElement.style.setProperty('--fz','1');
  });
};
