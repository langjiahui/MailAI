/* Keep the same piece of the current message in view as the columns reflow.
   A DOM Range also works for plain mail rendered as one long text node. */
(() => {
  const pane = document.getElementById('reading-pane');
  const content = document.getElementById('reading-content');
  let anchor, queued = 0, adjusting = 0;
  const zoom = () => pane.getBoundingClientRect().width / pane.offsetWidth || 1;
  function point(doc, x, y, root) {
    const caret = doc.caretPositionFromPoint?.(x,y);
    const legacy = !caret && doc.caretRangeFromPoint?.(x,y);
    const node = caret?.offsetNode || legacy?.startContainer;
    if (node?.nodeType !== Node.TEXT_NODE || !node.length || !root.contains(node)) return;
    const offset = Math.min(caret?.offset ?? legacy.startOffset, node.length - 1);
    const range = doc.createRange();
    range.setStart(node,offset);
    range.setEnd(node,offset+1);
    if (range.getBoundingClientRect().height) return range;
  }
  function top({target,frame}) {
    if (!frame) return target.getBoundingClientRect().top;
    const box = frame.getBoundingClientRect();
    return box.top + target.getBoundingClientRect().top * box.width / frame.offsetWidth;
  }
  function remember() {
    queued = 0;
    if (adjusting) return;
    const body = content.querySelector('.email-body');
    if (!body || pane.scrollTop < 1 || !pane.offsetWidth) { anchor = null; return; }
    // A browser scroll-anchor adjustment can run before the resize observer.
    if (anchor?.body === body && anchor.width !== pane.clientWidth) return;
    anchor = null;
    const view = pane.getBoundingClientRect();
    const frame = body.querySelector('iframe.rich-email-frame');
    const root = frame ? frame.contentDocument?.body : body;
    if (!root) return;
    const rect = (frame || body).getBoundingClientRect();
    const x = Math.max(rect.left,view.left) + Math.min(rect.width,view.width)*.22;
    const y = view.top + Math.min(110,view.height*.18);
    if (y < rect.top || y >= rect.bottom) return;
    const scale = frame ? rect.width/frame.offsetWidth : 1;
    const localX = frame ? (x-rect.left)/scale : x;
    const localY = frame ? (y-rect.top)/scale : y;
    const doc = root.ownerDocument;
    const target = point(doc,localX,localY,root) || doc.elementFromPoint(localX,localY);
    if (!target || target === root || !root.contains(target.startContainer || target)) return;
    anchor = {target, frame, body, width:pane.clientWidth, scale:zoom(), offset:top({target,frame})-view.top};
  }
  pane.addEventListener('scroll', () => {
    if (!queued && !adjusting) queued = requestAnimationFrame(remember);
  }, {passive:true});
  function release() {
    cancelAnimationFrame(adjusting);
    adjusting = 0;
    anchor = null;
  }
  new MutationObserver(release).observe(content,{childList:true});
  function restore() {
    if (!anchor || !anchor.body.isConnected || !pane.offsetWidth ||
        !(anchor.target.startContainer || anchor.target).isConnected ||
        (anchor.frame && !anchor.frame.isConnected)) return release();
    const delta = top(anchor)-pane.getBoundingClientRect().top-anchor.offset;
    if (Math.abs(delta) > 1) pane.scrollTop += delta/zoom();
  }
  new ResizeObserver(() => {
    if (!anchor || (anchor.width === pane.clientWidth && Math.abs(anchor.scale-zoom()) < .005)) return;
    anchor.width = pane.clientWidth;
    anchor.scale = zoom();
    cancelAnimationFrame(adjusting);
    restore();
    // Rich mail frames resize to their new natural height on the next paint.
    if (anchor) adjusting = requestAnimationFrame(() => {
      adjusting = requestAnimationFrame(() => { adjusting = 0; restore(); });
    });
  }).observe(pane);
  for (const type of ['wheel','touchstart','keydown']) pane.addEventListener(type, () => {
    if (adjusting) { release(); remember(); }
  }, {passive:true});
})();
