// Run with node mobile/art/render.cjs after changing the illustration or folded M.
// Only transparent bitmap layers ship in the native clients.
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const mobile = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(__dirname, 'pocket.svg'), 'utf8');

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 288, height: 288 } });
    await page.setContent(`<style>body{margin:0}svg{display:block;width:100%}
      #logo{--brand-front:#16594e;--brand-back:#7aa88d;--brand-shade:#10483e;
        --brand-reflection:#397263;--brand-back-shade:#558570}
      #logo.dark{--brand-front:#b2edda;--brand-back:#74beaa;--brand-shade:#82c7af;
        --brand-reflection:#dbfff1;--brand-back-shade:#4b9989}</style>
      <div id="logo" data-brand-mark></div><div id="bird">${source}</div>`);
    await page.addScriptTag({ path: path.join(mobile, '../app/web/static/brand.js') });
    const layers = await page.locator('#bird svg > g').evaluateAll(gs => gs.map(g => g.id));
    for (const layer of [...layers, 'logo', 'logo_dark']) {
      await page.evaluate(layer => {
        const logo = document.querySelector('#logo');
        logo.hidden = !layer.startsWith('logo');
        logo.classList.toggle('dark', layer === 'logo_dark');
        document.querySelectorAll('#bird svg > g').forEach(g => {
          g.style.display = g.id === layer ? 'inline' : 'none';
        });
      }, layer);
      const name = 'pocket_' + layer;
      const png = await page.screenshot({ omitBackground: true });
      fs.writeFileSync(path.join(mobile, 'android/app/src/main/res/drawable-nodpi', name + '.png'), png);
      const imageset = path.join(mobile, 'ios/Resources/Assets.xcassets', name + '.imageset');
      fs.mkdirSync(imageset, { recursive: true });
      fs.writeFileSync(path.join(imageset, name + '.png'), png);
      fs.writeFileSync(path.join(imageset, 'Contents.json'), JSON.stringify({
        images: [{ idiom: 'universal', filename: name + '.png', scale: '3x' }],
        info: { author: 'xcode', version: 1 }
      }, null, 2) + '\n');
    }
  } finally {
    await browser.close();
  }
})();
