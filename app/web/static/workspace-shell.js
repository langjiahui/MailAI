// Keep the toolbar's search and gradient aligned with the resizable mail panes.
(() => {
  const root = document.documentElement;
  const layout = document.querySelector('.layout');
  const list = layout?.querySelector(':scope > .list-pane');
  const reading = layout?.querySelector(':scope > .reading-pane');
  if (!list || !reading) return;
  let frame = 0;
  function update() {
    if (frame || layout.classList.contains('pane-resize-preview')) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (layout.classList.contains('pane-resize-preview')) return;
      const width = parseFloat(getComputedStyle(list).width);
      if (!list.getBoundingClientRect().width || !Number.isFinite(width)) return;
      const zoom = parseFloat(getComputedStyle(document.body).zoom) || 1;
      const inset = getComputedStyle(list.querySelector('.list-header')).paddingLeft;
      const readingLeft = reading.getBoundingClientRect().left / zoom;
      root.style.setProperty('--workspace-list-inset', inset);
      root.style.setProperty('--workspace-list-width', `${width}px`);
      root.style.setProperty('--workspace-reading-left', `${readingLeft}px`);
    });
  }
  const sizes = new ResizeObserver(update);
  sizes.observe(layout);
  sizes.observe(list);
  sizes.observe(reading);
  window.addEventListener('resize', update);
  window.addEventListener('mailai:pane-resize-end', update);
  update();
})();
