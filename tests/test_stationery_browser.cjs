const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium, webkit } = require('playwright');

(async () => {
  const source = fs.readFileSync(require.resolve('../app/web/static/app.js'), 'utf8');
  const renderer = source.slice(source.indexOf('function richEmailDocument('), source.indexOf('function syncRichEmailFrameTheme('));
  const browser = await (process.env.MAILAI_BROWSER === 'webkit' ? webkit : chromium).launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<html data-theme="dark"><div class="section-title"></div><div><iframe></iframe></div></html>');
    await page.addScriptTag({content: `
      const protectRichEmailLinks = x => x, mailaiBindUI = (node,key,get) => node[key] = get(), mailaiT = () => null;
      ${renderer}
    `});
    for (const template of [
      '<div style="background-image:linear-gradient(white,ivory)"><p>Message body</p><a>Signature</a></div>',
      '<body background="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="><p>Message body</p><a>Signature</a></body>',
    ]) {
      await page.evaluate(async template => {
        const frame = document.querySelector('iframe');
        const loaded = new Promise(resolve => frame.addEventListener('load', resolve, {once:true}));
        frame.srcdoc = richEmailDocument(template);
        await loaded;
        applyRichEmailFrameTheme(frame);
      }, template);
      const styles = () => page.frameLocator('iframe').locator('p').evaluate(node => {
        const parent = getComputedStyle(node.parentElement);
        return [getComputedStyle(node).color, parent.backgroundImage];
      });
      const original = await styles();
      assert.equal(original[0], 'rgb(37, 45, 41)');
      assert.notEqual(original[1], 'none');
      await page.getByRole('button', {name:'深色阅读'}).click();
      assert.deepEqual(await styles(), ['rgb(237, 241, 245)', 'none']);
      await page.getByRole('button', {name:'查看原始信纸'}).click();
      assert.deepEqual(await styles(), original);
      await page.evaluate(() => applyRichEmailFrameTheme(document.querySelector('iframe'), 'light'));
      assert.equal(await page.getByRole('button').count(), 0);
      assert.deepEqual(await styles(), original);
    }
    console.log('Stationery ink, texture, dark reading and restoration passed');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
