// Keep the toolbar's search and gradient aligned with the resizable mail panes.
(() => {
  const header = document.querySelector('.topbar');
  const layout = document.querySelector('.layout');
  const list = layout?.querySelector(':scope > .list-pane');
  const listHeader = list?.querySelector('.list-header');
  if (!listHeader || !header) return;
  let frame = 0;
  function align() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (layout.classList.contains('pane-resize-preview') || !list.getBoundingClientRect().width) return;
    const width = getComputedStyle(list).width;
    if (!Number.isFinite(parseFloat(width))) return;
    const inset = getComputedStyle(listHeader).paddingLeft;
    // Only the toolbar consumes these values. Don't invalidate the mailbox.
    header.style.setProperty('--workspace-list-inset', inset);
    header.style.setProperty('--workspace-list-width', width);
  }
  function update() {
    if (!frame && !layout.classList.contains('pane-resize-preview')) frame = requestAnimationFrame(align);
  }
  // Toolbar items are themselves observed by the native title bar. Avoid
  // resizing them inside a ResizeObserver delivery at the same DOM depth.
  const sizes = new ResizeObserver(update);
  sizes.observe(layout);
  sizes.observe(list);
  sizes.observe(listHeader);
  // Once a pane width is committed, read its new container-query padding
  // in this microtask, including the last refit after an interface zoom.
  new MutationObserver(align).observe(list, {attributes:true, attributeFilter:['style']});
  window.addEventListener('resize', update);
  window.addEventListener('mailai:pane-resize-end', update);
  update();
})();

// All primary workspaces live below the same toolbar. Keep logical visibility
// synchronous, even when the outgoing surface is still being drawn.
function currentWorkspace() {
  return document.querySelector('#app > :is(#system-view,#rules-view,#dashboard-view):not(.hidden)') ||
    document.querySelector('.layout');
}

function securityTrigger() {
  const trigger = document.getElementById('btn-security-menu');
  return trigger.getClientRects().length ? trigger : document.getElementById('btn-mobile-more');
}

function openSecurityView(name, source) {
  const view = document.getElementById(name + '-view');
  const below = currentWorkspace();
  const origin = source?.width ? source : securityTrigger().getBoundingClientRect();
  hideSystemView(true);
  if (name === 'dashboard') hideRulesView(false);
  else hideDashboard(false);
  document.querySelector('.layout').classList.add('hidden');
  view.classList.remove('hidden');
  globalThis.MailAIState?.set('ui', {view:name});
  if (below !== view) window.mailaiMotion?.securityView(view, below, true, origin);
}

function closeSecurityView(name, showLayout) {
  const view = document.getElementById(name + '-view');
  if (view.classList.contains('hidden')) return;
  // The toolbar stays put. Read its geometry and restore focus before showing
  // the inbox so WebKit doesn't lay out the full mail list twice in one click.
  const trigger = showLayout && securityTrigger();
  const origin = trigger && trigger.getBoundingClientRect();
  if (trigger) trigger.focus({preventScroll:true});
  view.classList.add('hidden');
  if (!showLayout) return;
  const layout = document.querySelector('.layout');
  layout.classList.remove('hidden');
  globalThis.MailAIState?.set('ui', {view:'mailbox'});
  window.mailaiMotion?.securityView(view, layout, false, origin);
}

function setSystemViewVisible(open, immediate = false, below) {
  const view = document.getElementById('system-view');
  const layout = document.querySelector('.layout');
  const toggle = document.getElementById('btn-preferences');
  const changed = view.classList.contains('hidden') === open;
  if (!open && !immediate && view.contains(document.activeElement)) {
    const trigger = toggle.getClientRects().length ? toggle : document.getElementById('btn-mobile-more');
    trigger?.focus({preventScroll:true});
  }
  view.classList.toggle('hidden', !open);
  toggle.setAttribute('aria-expanded', String(open));
  if (open || (document.getElementById('dashboard-view').classList.contains('hidden') &&
      document.getElementById('rules-view').classList.contains('hidden'))) {
    layout.classList.toggle('hidden', open);
  }
  if (changed || immediate) window.mailaiMotion?.settingsDrawer(view, below || layout, open, immediate);
}
