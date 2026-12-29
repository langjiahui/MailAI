/* Exercise the real request helper without bootstrapping a mailbox. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {chromium, webkit} = require('playwright');
const app = fs.readFileSync('app/web/static/app.js','utf8');
const api = app.slice(app.indexOf('async function api('), app.indexOf('async function postWithAccountGuardRetry('));
assert(api.startsWith('async function api('));
(async () => {
  for (const [name, engine] of Object.entries({chromium, webkit})) {
    const browser = await engine.launch({headless:true});
    try {
      const page = await browser.newPage();
      const errors = []; page.on('pageerror', error => errors.push(error.message));
      await page.setContent('<html><body></body></html>');
      await page.evaluate(() => {
        window.mailaiText = text => text;
        window.mailaiBindUI = (node, key, value) => { node[key] = value(); };
        window.probes = [];
        window.fetch = async url => {
          probes.push(url);
          return {ok:true, json:async () => ({imap_configured:true})};
        };
      });
      await page.addScriptTag({content:fs.readFileSync('app/web/static/ui-icons.js','utf8')});
      await page.addScriptTag({content:fs.readFileSync('app/web/static/interaction-core.js','utf8')});
      await page.addScriptTag({content:"const API=''; const activeMailAccount=()=>null;\n"+api});
      const read = url => page.evaluate(async url => {
        try { await api(url); return 'ok'; } catch (error) { return error.name; }
      },url);
      await page.evaluate(async () => {
        window.dispatchEvent(new Event('beforeunload', {cancelable:true}));
        await Promise.resolve();
        mailaiConnectionFailed();
      });
      assert.deepEqual(await page.evaluate(() => probes), [], 'Do not wait until pagehide to suppress teardown probes');
      assert.equal(await read('/api/mailbox/list-revision?unified=true'),'AbortError');
      assert.equal(await read('/api/system/config'),'AbortError');
      await page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true}));
        // A background request rejects during navigation and asks for recovery.
        mailaiConnectionFailed(); mailaiConnectionFailed();
      });
      assert.deepEqual(await page.evaluate(() => probes), []);
      assert.equal(await read('/api/system/config'),'AbortError');
      assert.equal(await page.locator('#connection-recovery').count(), 0);
      await page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}));
        mailaiConnectionFailed();
      });
      await page.waitForFunction(() => document.querySelector('#connection-recovery')?.hidden === false && !document.querySelector('#connection-recovery button').disabled);
      assert.deepEqual(await page.evaluate(() => probes), ['/api/health'], 'Returning to a cached page must restore recovery');
      assert.equal(await read('/api/system/config'),'ok');
      assert.deepEqual(await page.evaluate(() => probes),['/api/health','/api/system/config']);
      await page.evaluate(() => mailaiConnectionRestored());
      assert(await page.locator('#connection-recovery').isHidden());
      await page.evaluate(async () => {
        window.addEventListener('beforeunload', event => event.preventDefault(), {once:true});
        window.dispatchEvent(new Event('beforeunload', {cancelable:true}));
        await Promise.resolve();
        mailaiConnectionFailed();
      });
      await page.waitForFunction(() => probes.filter(p=>p==='/api/health').length === 2 && !document.querySelector('#connection-recovery button').disabled);
      assert(await page.locator('#connection-recovery').isVisible(), 'Canceled navigation must keep connection recovery usable');
      assert.equal(await read('/api/mailbox/list-revision?unified=true'),'ok');
      await page.evaluate(async () => {
        window.dispatchEvent(new Event('beforeunload', {cancelable:true}));
        await api('/api/test/mutation', {method:'POST'});
      });
      assert.deepEqual(await page.evaluate(() => probes), [
        '/api/health','/api/system/config','/api/health','/api/mailbox/list-revision?unified=true','/api/test/mutation'
      ],'Only new reads in a departing document are suppressed');
      assert.deepEqual(errors, []);
      console.log(`${name}: navigation suppresses new health probes; restored pages recover normally`);
    } finally { await browser.close(); }
  }
})().catch(error => {console.error(error);process.exitCode=1;});
