/* Share the foreground timer with mail refresh. Focus, wake and reconnect
 * only deliver overdue work, never one request per event or missed hour. */
const APP_UPDATE_INTERVAL = 60 * 60 * 1000;
(() => {
  const energy = window.mailaiEnergy;
  const online = () => navigator.onLine !== false;
  let retrying = false;
  energy.register('app-update', async () => {
    const result = await checkForAppUpdate(false);
    // Only a failed lookup returns null. A busy or superseded check is skipped.
    retrying = result === null && !retrying;
    if (retrying) energy.reschedule('app-update', 15 * 60 * 1000);
  }, APP_UPDATE_INTERVAL, () => online() && !appUpdateLastCheck?.development);
  energy.reschedule('app-update', 1800);
  window.addEventListener('online', energy.refresh);
  window.addEventListener('pageshow', energy.refresh);

  // A locally verified package can be ready even when we launch offline.
  if (!online()) {
    void refreshAppUpdateTask().then(state => {
      if (state.running) return monitorAppUpdateInstall();
    }).catch(() => {});
  }
})();
