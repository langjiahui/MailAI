/* One foreground heartbeat for optional UI work. Sending and reminder delivery
 * stay in the backend and do not depend on the window being visible. */
(() => {
  // Only switch off expensive effects on constrained desktop shells. WebKit
  // commonly omits deviceMemory, so an unknown value is not a low-memory hint.
  const root = document.documentElement;
  if (root.classList?.contains('desktop-native-window') && !root.dataset.perfTier) {
    const {hardwareConcurrency: threads, deviceMemory: memory} = navigator;
    if ((memory > 0 && memory <= 2) || (threads > 0 && threads <= 2 && !(memory > 4))) {
      root.dataset.perfTier = 'low';
    }
  }
  const jobs = new Map();
  let timer = 0, paused = false, nativeHidden = false, nativeRevision = -1;
  const active = () => !paused && !nativeHidden && !document.hidden && (!document.hasFocus || document.hasFocus());
  const syncMotion = () => document.documentElement.toggleAttribute('data-ui-motion-paused', !active());
  const enabled = job => active() && (!job.visible || job.visible());
  const schedule = () => {
    clearTimeout(timer); timer = 0;
    if (!active()) return;
    const due = [...jobs.values()].filter(job => enabled(job) && !job.running).map(job => job.force ? Date.now() : job.next);
    if (due.length) timer = setTimeout(tick, Math.max(100, Math.min(...due) - Date.now()));
  };
  const run = async (job, force = false) => {
    job.force = job.force || force;
    if (job.running || !enabled(job)) return;
    job.running = true;
    job.next = Date.now() + job.interval;
    const requested = job.force; job.force = false;
    try { await job.callback(requested); }
    catch (error) { console.warn('后台界面更新未完成', error.message); }
    finally { job.running = false; schedule(); }
  };
  const tick = () => {
    const now = Date.now();
    for (const job of jobs.values()) if ((job.force || job.next <= now) && enabled(job)) run(job);
    schedule();
  };
  window.mailaiEnergy = {
    active,
    register(name, callback, interval, visible) {
      jobs.set(name, {callback, interval, visible, next:Date.now()+interval, running:false}); schedule();
    },
    run(name, force = false) { const job = jobs.get(name); if (job) return run(job, force); },
    pause() { paused = true; clearTimeout(timer); timer = 0; syncMotion(); },
    resume() {
      paused = false;
      syncMotion();
      // Focus changes are frequent (menus, dialogs, switching apps). Preserve
      // deadlines and deliver only overdue work or explicitly deferred changes.
      const now = Date.now();
      for (const job of jobs.values()) if (job.force || job.next <= now) run(job);
      schedule();
    },
    nativeVisibility(revision, visible) {
      if (revision < nativeRevision) return;
      nativeRevision = revision; nativeHidden = !visible;
      document.dispatchEvent(new CustomEvent('mailai:foreground-changed',{detail:{visible}}));
      if (visible) window.mailaiEnergy.resume();
      else window.mailaiEnergy.pause();
    },
    reschedule(name, delay) {
      const job = jobs.get(name);
      if (job) { job.next = Date.now() + Math.max(100, delay); schedule(); }
    },
    refresh: schedule,
  };
  const observe = new MutationObserver(schedule);
  for (const node of document.querySelectorAll('.layout,#task-center')) observe.observe(node,{attributes:true,attributeFilter:['class']});
  observe.observe(document.body,{attributes:true,attributeFilter:['class']});
  const accounts=document.getElementById('account-mailbox-nav');
  if (accounts) observe.observe(accounts,{childList:true,attributes:true,attributeFilter:['data-active-account']});
  window.addEventListener('blur', () => { clearTimeout(timer); timer=0; syncMotion(); });
  window.addEventListener('focus', () => window.mailaiEnergy.resume());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { clearTimeout(timer); timer=0; syncMotion(); }
    else window.mailaiEnergy.resume();
  });
  syncMotion();
})();
