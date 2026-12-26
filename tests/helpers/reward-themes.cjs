const assert = require('node:assert/strict');

// A language change, a profile read and an activity heartbeat all repaint the
// workspace from the equipped items. Keep the fixture consistent across them
// without buying anything or changing the shared preview's saved preferences.
async function withRewardThemes(page, check) {
  const endpoints = '**/api/companion/{growth,heartbeat}';
  const original = await page.evaluate(async () => (await api('/api/companion/growth')).equipped.theme || '');
  let selected = original;
  const profile = async route => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({response});
    const state = await response.json();
    if (selected === null) return route.fulfill({response});
    state.equipped.theme = selected;
    for (const item of state.items) {
      if (item.slot === 'theme' && item.id === selected) item.owned = true;
    }
    await route.fulfill({response, json:state});
  };
  const refresh = async theme => {
    // A direct refresh can be coalesced with an older one. The cross-window
    // notification queues a fresh read even if the previous dialog is loading.
    const [request] = await Promise.all([
      page.waitForRequest('**/api/companion/growth'),
      page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', {key:'mailai-workspace-decor-changed'}))),
    ]);
    const response = await request.response();
    assert(response?.ok(), 'Theme profile should load');
    assert.equal((await response.json()).equipped.theme || '', theme);
    await page.waitForFunction(expected => (document.documentElement.dataset.rewardTheme || '') === expected, theme);
  };
  await page.route(endpoints, profile);
  try {
    return await check(theme => {
      selected = theme;
      return refresh(theme);
    });
  } finally {
    selected = null;
    await page.unroute(endpoints, profile);
    await refresh(original);
  }
}

module.exports = {withRewardThemes};
