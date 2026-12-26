const assert = require('node:assert/strict');

module.exports = async function checkGiftMemoryLoading(page) {
  await page.setViewportSize({width:390,height:844});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.locator('#app-preloader').waitFor({state:'detached'});
  const gift = page.locator('#companion-gift-settings');
  const dialog = page.locator('#companion-growth-dialog');
  const panel = page.locator('[data-system-panel="xiaoyou"]');
  const settings = '**/api/work/memory/settings*';
  let release, reads = 0;
  const held = new Promise(resolve => { release = resolve; });
  const delayMemory = async route => {
    reads++;
    const response = await route.fetch();
    await held;
    await route.fulfill({response});
  };
  await page.route(settings, delayMemory);
  try {
    // The memory summary sits above the gift button on narrow screens. Let
    // the real response change its height while a pointer is held still.
    await Promise.all([
      page.waitForRequest(settings),
      page.evaluate(() => { setI18nLanguage('zh-CN'); showSystemView('xiaoyou'); }),
    ]);
    await gift.scrollIntoViewIfNeeded();
    const box = await gift.boundingBox();
    const point = {x:box.x + box.width / 2, y:box.y + box.height / 2};
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    try {
      release();
      await panel.locator('[data-memory-enabled]:enabled').waitFor();
      assert(await gift.evaluate((button, {x,y}) => button.contains(document.elementFromPoint(x,y)), point),
        'Loading the memory summary moved the gift button out from under the pointer');
    } finally {
      await page.mouse.up();
    }
    await dialog.locator('.pet-gift-panel').waitFor();
    const closeAndReadFocus = () => dialog.evaluate(d => new Promise(resolve => {
      d.addEventListener('close', () => resolve(document.activeElement.id), {once:true});
      d.querySelector('[data-pet-close]').click();
    }));
    assert.equal(await closeAndReadFocus(), 'companion-gift-settings');

    // Reopen before the previous dialog's queued native close event fires.
    await page.locator('#companion-growth-settings').click();
    await dialog.waitFor();
    await dialog.evaluate(d => {
      d.querySelector('[data-pet-close]').click();
      document.getElementById('companion-gift-settings').click();
    });
    await dialog.locator('.pet-gift-panel').waitFor();
    assert.equal(await closeAndReadFocus(), 'companion-gift-settings',
      'Closing gifts must return focus to the new opener, not the previous one');

    await panel.locator('[data-memory-clear]').click();
    const confirm = panel.locator('[data-memory-clear-confirm]');
    await confirm.waitFor();
    assert(await panel.evaluate(p => {
      const before = p.scrollTop;
      p.scrollTop = before ? 0 : 5;
      return p.scrollTop !== before;
    }), 'Exercise actual settings scrolling');
    await page.locator('[data-system-panel="xiaoyou"].scrollbar-visible').waitFor();
    await page.locator('[data-system-panel="xiaoyou"]:not(.scrollbar-visible)').waitFor();
    assert(await confirm.isVisible(), 'Scrollbar changes dismissed the memory confirmation');
    assert.equal(reads, 1, 'Scrolling should not reload memory settings');
    await confirm.locator('[data-memory-clear-no]').click();
  } finally {
    release();
    await page.unroute(settings, delayMemory);
  }
};
