// Keep the toolbar's search and gradient aligned with the resizable mail panes.
(() => {
  const header = document.querySelector('.topbar');
  const layout = document.querySelector('.layout');
  const list = layout?.querySelector(':scope > .list-pane');
  if (!list || !header) return;
  let frame = 0;
  function update() {
    if (frame || layout.classList.contains('pane-resize-preview')) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (layout.classList.contains('pane-resize-preview')) return;
      const width = parseFloat(getComputedStyle(list).width);
      if (!list.getBoundingClientRect().width || !Number.isFinite(width)) return;
      const inset = getComputedStyle(list.querySelector('.list-header')).paddingLeft;
      // Only the toolbar consumes these values. Don't invalidate the mailbox.
      header.style.setProperty('--workspace-list-inset', inset);
      header.style.setProperty('--workspace-list-width', `${width}px`);
    });
  }
  const sizes = new ResizeObserver(update);
  sizes.observe(layout);
  sizes.observe(list);
  // A committed column width changes the header padding via a container
  // query. Schedule the alignment before that frame, not one paint later.
  new MutationObserver(update).observe(list, {attributes:true, attributeFilter:['style']});
  window.addEventListener('resize', update);
  window.addEventListener('mailai:pane-resize-end', update);
  update();
})();
