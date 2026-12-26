/* Use the original controls and bindings on both sides of the breakpoint. */
(() => {
  const narrow = matchMedia('(max-width:760px)');
  const bar = document.querySelector('.topbar .global-actions');
  const task = document.getElementById('btn-task-center');
  const badge = task.querySelector('[data-task-count]');
  const security = bar.querySelector('.nav-security-menu');
  const more = document.getElementById('btn-mobile-more');
  const panel = document.getElementById('mobile-more-panel');
  const trigger = security.querySelector('.nav-menu-trigger');
  const items = [task, ...bar.querySelectorAll('#btn-contacts,#btn-attachments,.nav-security-menu,#btn-digest,#btn-preferences,#btn-window-fullscreen')];
  const slots = new Map(items.map(item => {
    const slot = document.createComment('toolbar');
    item.before(slot);
    return [item,slot];
  }));
  const label = document.createElement('span');
  mailaiBindUI(label, 'textContent', () => mailaiT('task.title') || '任务与发件箱');
  task.append(label);

  function close(restore = false) {
    if (panel.hidden) return;
    closeTopMenus();
    panel.hidden = true;
    more.setAttribute('aria-expanded', 'false');
    if (restore) more.focus({preventScroll:true});
  }
  function placeTask() {
    const direct = narrow.matches && !badge.hidden;
    bar.classList.toggle('has-task-alert', direct);
    if (!narrow.matches || (direct ? !panel.contains(task) : panel.contains(task))) return;
    const focused = task === document.activeElement;
    if (direct) slots.get(task).after(task);
    else panel.prepend(task);
    if (focused) (panel.hidden && !direct ? more : task).focus({preventScroll:true});
  }
  function layout() {
    const focused = document.activeElement;
    const inMenu = panel.contains(focused);
    close();
    closeTopMenus();
    if (narrow.matches) panel.append(...items);
    else for (const [item,slot] of slots) slot.after(item);
    placeTask();
    if (narrow.matches && panel.contains(focused)) more.focus({preventScroll:true});
    if (!narrow.matches && (inMenu || focused === more))
      (inMenu && focused.getClientRects().length ? focused : task).focus({preventScroll:true});
  }
  narrow.addEventListener('change',layout);
  new MutationObserver(placeTask).observe(badge,{attributes:true,attributeFilter:['hidden']});
  layout();

  const actions = () => [...panel.querySelectorAll('button:not(:disabled),select:not(:disabled)')].filter(n=>n.getClientRects().length);
  more.addEventListener('click', () => {
    if (!panel.hidden) return close(true);
    if (document.body.classList.contains('mobile-nav-open')) document.getElementById('sidebar-backdrop').click();
    panel.hidden = false;
    more.setAttribute('aria-expanded','true');
    actions()[0]?.focus({preventScroll:true});
    panel.scrollTop = 0;
  });
  panel.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (button && button !== trigger) close(true);
  },true);
  trigger.addEventListener('click', () => {
    if (narrow.matches && trigger.getAttribute('aria-expanded') === 'true')
      security.querySelector('.top-menu-item')?.focus();
  });
  document.addEventListener('keydown', event => {
    if (panel.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (trigger.getAttribute('aria-expanded') === 'true') { closeTopMenus(); trigger.focus(); }
      else close(true);
      return;
    }
    if (event.target.closest('select') || !['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const buttons = actions(), index = buttons.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length-1 : index+(event.key === 'ArrowDown'?1:-1);
    buttons[(next + buttons.length) % buttons.length]?.focus();
  },true);
  const outside = event => {
    if (!panel.hidden && !panel.contains(event.target) && !more.contains(event.target)) close();
  };
  document.addEventListener('pointerdown',outside,true);
  document.addEventListener('focusin',outside,true);
})();
