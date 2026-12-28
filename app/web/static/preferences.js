/* Persist the existing localStorage preference API outside the changing origin.
 * Tiny, infrequent settings writes are synchronous deliberately: once a toggle
 * returns, quitting the native window cannot discard a queued save. No mail,
 * credentials or attachment data is accepted by this allowlisted store. */
(() => {
  const seed = window.mailaiPreferenceSeed;
  const language = () => seed?.['mailai-language'] || window.localStorage.getItem('mailai-language');
  const copy = (zh, en) => language() === 'en' ? en : zh;
  if (!seed || typeof seed !== 'object') return;
  const keys = new Set([
    'mailai.productivity.preferences.v1',
    'mailai.preferences.theme.v1','mailai.preferences.showServerFolders.v1',
    'mailai-language','mailai-density', "mailai-mail-list-view", "mailai-mail-list-avatars", "mailai-link-threads", "mailai-mail-table-columns", "mailai.workspace.tablePaneSizes.v1",'mailai-font-scale','mailai-companion-motion','mailai-companion-sound','mailai-companion-chatter',
    'mailai-assistant-floating','mailai-assistant-layout-v1','mailai.workspace.paneSizes.v1','mailai.workspace.sidebarCompact.v1',
    'mailai.assistant.dockWidth.v1',
    'mailai-companion-position-v1',
    'mailai-browsing-account','mailai.sidebar.accountOrder.v1','mailai.onboarding.v2','mailai.attachments.view.v1',
  ]);
  const allowed = key => keys.has(key) || /^(alias:|collapsed:|mailai-secretary-focus:)[\w.-]*$/.test(key);
  const store = window.localStorage;
  const nativeGet = Storage.prototype.getItem;
  const nativeSet = Storage.prototype.setItem;
  const nativeRemove = Storage.prototype.removeItem;
  const send = payload => {
    const request = new XMLHttpRequest();
    request.open('POST', '/api/ui-preferences', false);
    request.setRequestHeader('Content-Type', 'application/json');
    request.send(JSON.stringify(payload));
    if (request.status !== 200) throw new Error(copy('本地偏好保存失败', 'Could not save local preferences'));
  };
  const save = (key, value) => {
    send({key, value});
    seed[key] = value;
  };
  const reportSaveError = error => {
    window.alert(copy('设置未能保存到本地，请检查磁盘空间或目录权限后重试。', 'Settings could not be saved locally. Check disk space or folder permissions and retry.'));
    throw error;
  };
  window.mailaiSaveUIPreferences = (preferences, leaving = false) => {
    const payload = {preferences};
    if (leaving) {
      const data = new Blob([JSON.stringify(payload)], {type:'application/json'});
      if (!navigator.sendBeacon('/api/ui-preferences', data))
        void fetch('/api/ui-preferences', {method:'POST', body:data, keepalive:true}).catch(console.warn);
    } else {
      try { send(payload); } catch (error) { reportSaveError(error); }
    }
    for (const [key, value] of Object.entries(preferences)) {
      seed[key] = value;
      try {
        if (value === null) nativeRemove.call(store, key);
        else nativeSet.call(store, key, value);
      } catch (_) { /* The local server holds the preference. */ }
    }
  };
  // Migrate only currently accessible legacy preferences; disk wins otherwise.
  for (const key of Object.keys(store)) {
    if (allowed(key) && !Object.hasOwn(seed, key)) {
      try { save(key, nativeGet.call(store, key)); } catch (error) { console.warn(error); }
    }
  }
  Storage.prototype.getItem = function(key) {
    if (this === store && allowed(key) && Object.hasOwn(seed, key)) return seed[key];
    return nativeGet.call(this, key);
  };
  const change = (storage, key, value, nativeOperation) => {
    if (storage === store && allowed(key)) {
      try { save(key, value); }
      catch (error) { reportSaveError(error); }
    }
    try { nativeOperation(); } catch (error) {
      if (!(storage === store && allowed(key))) throw error;
    }
  };
  Storage.prototype.setItem = function(key, value) {
    change(this, String(key), String(value), () => nativeSet.call(this, key, value));
  };
  Storage.prototype.removeItem = function(key) {
    change(this, String(key), null, () => nativeRemove.call(this, key));
  };
})();
