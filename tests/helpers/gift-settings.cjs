const assert = require('node:assert/strict');
const {reducedMotion} = require('./media.cjs');

async function checkGiftSettings(page) {
  const viewport = page.viewportSize();
  const initial = await page.evaluate(() => ({
    language: currentI18nLanguage(), theme: document.documentElement.dataset.themeMode,
    motion: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduce' : 'no-preference',
  }));
  const panel = page.locator('[data-system-panel="xiaoyou"]');
  const dialog = page.locator('#companion-growth-dialog');
  let reads = 0;
  const countRead = request => {
    if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/work/memory/settings') reads++;
  };
  try {
    await page.setViewportSize({width:390, height:844});
    await reducedMotion(page, 'reduce');
    await page.evaluate(() => { setI18nLanguage('en'); applyTheme('dark'); showSystemView('xiaoyou'); });
    await panel.locator('[data-memory-summary] p').first().waitFor();
    page.on('request', countRead);

    // Reveal the scrollbar first, then reach the bottom with its gutter active.
    await panel.evaluate(n => { n.scrollTop = 20; });
    await page.locator('[data-system-panel="xiaoyou"].scrollbar-visible').waitFor();
    await panel.evaluate(n => { n.scrollTop = n.scrollHeight; });
    const gift = panel.locator('#companion-gift-settings');
    const box = await gift.boundingBox();
    const point = {x:box.x + box.width / 2, y:box.y + box.height / 2};
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    try {
      // A jump can itself fire another scroll event and immediately reveal the
      // scrollbar again. Fail on the lost target instead of timing out in that loop.
      await page.waitForFunction(({x, y}) => {
        const button = document.getElementById('companion-gift-settings');
        return !button.closest('.scrollbar-visible') || !button.contains(document.elementFromPoint(x, y));
      }, point);
      assert(await gift.evaluate((n, p) => n.contains(document.elementFromPoint(p.x, p.y)), point),
        'Hiding the scrollbar must not move the gift button out from under the pointer');
    } finally { await page.mouse.up(); }
    await dialog.locator('.pet-gift-panel').waitFor();
    assert.equal(reads, 0, 'Showing or hiding the scrollbar must not reload memory settings');
  } finally {
    page.off('request', countRead);
    if (await dialog.isVisible()) {
      await dialog.locator('[data-pet-close]').click();
      await dialog.waitFor({state:'hidden'});
    }
    await page.evaluate(({language, theme}) => { hideSystemView(); setI18nLanguage(language); applyTheme(theme); }, initial);
    await page.setViewportSize(viewport);
    await reducedMotion(page, initial.motion);
  }
}

module.exports = {checkGiftSettings};
