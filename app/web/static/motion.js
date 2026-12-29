/* Scoped feedback: no polling/DOM-wide observation and no delays before controls work. */
(() => {
  const running = new WeakMap(), pending = new WeakMap(), bound = new WeakSet();
  // WebKit can retain the old MediaQueryList value until the next frame.
  // Read the preference at the interaction, including the first click after a change.
  const motionOff = () => document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches ||
    document.documentElement.matches('[data-ui-motion-paused],[data-perf-tier="low"]');
  const reduce = () => motionOff() || document.documentElement.classList.contains('windows-performance');
  const easing = 'cubic-bezier(.22,.75,.25,1)';
  const effects = new WeakMap(), lastChange = new WeakMap();
  // Replace only our own effect. Never cancel a panel transition or wait for
  // an animation to resolve before updating data, focus or user controls.
  function play(node, name, frames, duration = 160) {
    if (!node?.isConnected || !node.animate) return;
    effects.get(node)?.cancel();
    if (reduce()) return;
    const animation = node.animate(frames, {duration, easing, id:'mailai-' + name});
    effects.set(node, animation);
    const done = () => { if (effects.get(node) === animation) effects.delete(node); };
    animation.onfinish = animation.oncancel = done;
    return animation;
  }
  function change(node, name, direction = 0) {
    if (!node?.isConnected) return;
    const now = performance.now(), previous = lastChange.get(node);
    lastChange.set(node, now);
    if (now - previous < 145) { effects.get(node)?.cancel(); return; }
    // Never transform the reading surface or its embedded documents.
    const frames = direction
      ? [{opacity:.58, translate:Math.sign(direction)*8+'px 0'}, {opacity:1, translate:'0 0'}]
      : [{opacity:.72}, {opacity:1}];
    return play(node, name, frames, direction ? 175 : 135);
  }
  // Scale around the source without stretching text or moving the hit target
  // across the screen. Coordinates stay relative across zoom and window sizes.
  function origin(surface, source) {
    if (!surface) return;
    surface.style.removeProperty('--motion-origin');
    if (!source?.isConnected || reduce()) return;
    const r = source.getBoundingClientRect();
    if (!r.width || !r.height || r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return;
    const percent = value => Math.max(0, Math.min(100, value * 100)).toFixed(1) + '%';
    surface.style.setProperty('--motion-origin', percent((r.left+r.width/2)/innerWidth)+' '+percent((r.top+r.height/2)/innerHeight));
  }
  // An explicit removal starts immediately. List reconciliation owns the
  // final layout, so slow networks never show a collapsed row popping back.
  function removing(row) {
    return play(row, 'removing', [{opacity:1}, {opacity:.55, offset:.72}, {opacity:.78}], 190);
  }
  function check(node) {
    play(node, 'mark', [{scale:'.84', opacity:.62}, {scale:'1.10', offset:.58}, {scale:'1', opacity:1}], 190);
  }
  function savedFile(link) {
    const svg = link.querySelector('svg');
    if (!svg?.isConnected || reduce()) return;
    const tick = document.createElementNS(svg.namespaceURI, 'path');
    tick.setAttribute('d', 'M4 10l4 4 8-9');
    tick.setAttribute('class', 'file-saved');
    svg.prepend(tick);
    const animation = play(tick, 'download', [{opacity:1}, {opacity:1, offset:.72}, {opacity:0}], 650);
    if (animation) animation.finished.then(() => tick.remove(), () => tick.remove());
    else tick.remove();
  }
  function chipChange(host, items) {
    const key = (child, i) => items ? items[i] :
      child.dataset.removeFilter || child.dataset.removeSearchToken || child.textContent;
    if (!host || reduce() || host.childElementCount > 24) return;
    const positions = new Map();
    Array.from(host.children).forEach((child, i) => positions.set(key(child, i), child.getBoundingClientRect()));
    return () => {
      if (host.childElementCount > 24 || !host.childElementCount) return;
      const children = Array.from(host.children);
      const rects = children.map(child => child.getBoundingClientRect());
      const zoom = parseFloat(getComputedStyle(document.body).zoom) || 1;
      children.forEach((child, index) => {
        const old = positions.get(key(child, index)), rect = rects[index];
        // Keep labels and their hit areas full-size from the first frame.
        if (!old) return play(child, 'chip-in', [{opacity:0}, {opacity:1}], 175);
        const dx = (old.x-rect.x)/zoom, dy = (old.y-rect.y)/zoom;
        // A wrapped chip should not travel across the entire field.
        if (Math.abs(dx) > 240 || Math.abs(dy) > 64) return change(child, 'chip-wrap');
        if (dx || dy) play(child, 'chip-move', [{translate:dx+'px '+dy+'px'}, {translate:'0 0'}], 185);
      });
    };
  }
  function reveal(node) {
    return play(node, 'reveal', [{opacity:.55},{opacity:1}], 180);
  }
  // Fit the page into the selected menu row. Only the outer edges are
  // cropped while the aspect ratios meet. Labels and icons scale uniformly.
  function securityFrames(view, source) {
    const box = view.getBoundingClientRect();
    const w = Math.min(1, source.width / box.width);
    const h = Math.min(1, source.height / box.height);
    const scale = Math.max(w, h);
    const x = (source.left + source.width / 2 - box.left) / box.width;
    const y = (source.top + source.height / 2 - box.top) / box.height;
    // The toolbar itself sits just above the workspace when returning.
    const tx = Math.min(1 - w/2, Math.max(w/2, x)) - scale/2;
    const ty = Math.min(1 - h/2, Math.max(h/2, y)) - scale/2;
    const crop = (size) => (1 - size / scale) * 50 + '%';
    const start = {
      transform:'translate3d('+tx*100+'%,'+ty*100+'%,0) scale('+scale+')',
      clipPath:'inset('+crop(h)+' '+crop(w)+' round '+10/scale+'px)',
      opacity:.74,
    };
    return [
      start,
      {offset:.36, clipPath:'inset(-4% -4% round 20px)', opacity:1},
      {transform:'translate3d(0%,0%,0) scale(1)', clipPath:'inset(-5% -5% round 20px)', opacity:1},
    ];
  }

  // Keep the outgoing workspace in the same grid cell until the new one
  // covers it. A switch between security pages must never flash the inbox.
  let transition;
  function workspaceMotion(view, below, open, kind, source) {
    const host = view.parentElement;
    const key = kind + 'Motion';
    if (motionOff() || !view.animate || (source && (!source.width || !source.height))) {
      transition?.finish();
      return;
    }
    if (transition?.view === view) {
      transition.place(below, open);
      transition.animation.reverse();
      return;
    }
    transition?.finish();
    let back;
    function place(node, opening) {
      if (back && back !== node) {
        delete back.dataset.workspaceLayer;
        back.inert = false;
      }
      back = node;
      host.dataset[key] = opening ? 'opening' : 'closing';
      view.dataset.workspaceLayer = 'front';
      back.dataset.workspaceLayer = 'back';
      view.inert = !opening;
      back.inert = opening;
    }
    place(below, open);
    const frames = source ? securityFrames(view, source) :
      [{transform:'translate3d(0,100%,0)'},{transform:'translate3d(0,0,0)'}];
    const token = source ? '--motion-security-' : '--motion-drawer-';
    const duration = parseFloat(getComputedStyle(host).getPropertyValue(token + (open ? 'open' : 'close')));
    const animation = view.animate(frames, {
      id:source ? 'mailai-security-expand' : 'mailai-settings-drawer',
      duration, fill:'both', direction:open ? 'normal' : 'reverse',
      // Reversed playback mirrors the easing as well as the keyframes.
      easing:!open ? 'cubic-bezier(.32,.73,.62,1)' :
        source ? 'cubic-bezier(.30,.48,.19,1)' : 'cubic-bezier(.22,.76,.24,1)',
    });
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    const pause = () => { if (motionOff()) finish(); };
    const observer = new MutationObserver(pause);
    function finish() {
      if (transition?.animation !== animation) return;
      transition = null;
      observer.disconnect();
      preference.removeEventListener('change', pause);
      document.removeEventListener('visibilitychange', pause);
      delete host.dataset[key];
      delete view.dataset.workspaceLayer;
      delete back.dataset.workspaceLayer;
      back.inert = view.inert = false;
      animation.cancel();
    }
    transition = {view, animation, finish, place};
    animation.onfinish = animation.oncancel = finish;
    observer.observe(document.documentElement, {attributes:true, attributeFilter:['data-ui-motion-paused','data-perf-tier','class']});
    preference.addEventListener('change', pause);
    document.addEventListener('visibilitychange', pause);
  }
  function settingsDrawer(view, below, open, immediate) {
    if (!immediate) return workspaceMotion(view, below, open, 'settings');
    if (transition?.view === view) transition.finish();
  }
  function securityView(view, below, open, source) {
    workspaceMotion(view, below, open, 'security', source);
  }
  function leave(node) {
    if (!node?.isConnected || reduce() || !node.animate || document.hidden) return Promise.resolve();
    const height = node.getBoundingClientRect().height / (parseFloat(getComputedStyle(document.body).zoom) || 1);
    const style = getComputedStyle(node);
    const animation = node.animate([
      {height:height+'px', opacity:1, transform:'translate3d(0,0,0)', paddingTop:style.paddingTop, paddingBottom:style.paddingBottom, overflow:'hidden'},
      {height:height+'px', opacity:.35, transform:'translate3d(8px,0,0)', paddingTop:style.paddingTop, paddingBottom:style.paddingBottom, overflow:'hidden', offset:.32},
      {height:'0px', opacity:0, transform:'translate3d(12px,0,0)', paddingTop:'0px', paddingBottom:'0px', overflow:'hidden'},
    ], {duration:180, easing:'cubic-bezier(.22,1,.36,1)'});
    return animation.finished.catch(() => {}).finally(() => animation.cancel());
  }
  async function completeTodo(rowNode, shouldLeave = false) {
    if (!rowNode?.isConnected || reduce() || document.hidden) return;
    rowNode.classList.add('is-completing');
    // Beat 1: checkmark draw + title ink sweep before collapsing the row.
    await new Promise(resolve => setTimeout(resolve, 175));
    if (shouldLeave && rowNode.isConnected) await leave(rowNode);
    rowNode.classList.remove('is-completing');
  }
  function settleComposeDraft() {
    const editor = document.getElementById('compose-message');
    if (!editor || reduce() || document.hidden) return;
    editor.classList.remove('compose-draft-settled');
    void editor.offsetWidth;
    editor.classList.add('compose-draft-settled');
    setTimeout(() => editor.classList.remove('compose-draft-settled'), 700);
  }
  window.mailaiMotion = {
    reduce, play, change, origin, check, chipChange, removing, savedFile,
    reveal, settingsDrawer, securityView,
    leave,
    completeTodo,
    settleComposeDraft,
    pending(node, {fade = true} = {}) {
      if (!node) return () => {};
      const previous = pending.get(node);
      const state = {busy:previous ? previous.busy : node.getAttribute('aria-busy')};
      pending.set(node, state);
      node.setAttribute('aria-busy', 'true');
      node.setAttribute('data-motion-pending', '');
      return () => {
        if (pending.get(node) !== state) return;
        pending.delete(node);
        node.removeAttribute('data-motion-pending');
        if (state.busy === null) node.removeAttribute('aria-busy');
        else node.setAttribute('aria-busy', state.busy);
        if (fade) reveal(node);
      };
    },
    bindDisclosures,
  };
  // Measured disclosures also work in desktop WebKit. Keep the actual content
  // and native keyboard semantics; a second click reverses the current motion.
  function bindDisclosures(doc) {
    if (bound.has(doc)) return;
    bound.add(doc);
    doc.addEventListener('click', event => {
      const summary = event.target.closest?.('summary');
      const details = summary?.parentElement;
      if (!details?.matches('.compose-extra-recipients,.message-recipients details,.assistant-sources,.mail-reading-fold,details[data-mailai-fold],.directory-editor-details,.directory-sheet details,.directory-review-row,.directory-pending-preview,.productivity-help,.diagnostic-help,.todo-group-details,.todo-sources-more')) return;
      if (event.target.closest('a,button,input,select,textarea') || !details.animate) return;
      const previous = running.get(details);
      const opening = previous ? !previous.opening : !details.open;
      if (reduce()) {
        if (previous) { event.preventDefault(); previous.finish(opening); }
        return;
      }
      event.preventDefault();
      const start = details.offsetHeight;
      if (previous) { previous.animation.onfinish = null; previous.animation.cancel(); }
      const overflow = previous?.overflow ?? details.style.overflow;
      const height = previous?.height ?? details.style.height;
      details.style.height = height;
      details.open = opening;
      if (details.matches('.todo-group-details')) window.mailaiSizeTodoTitles?.();
      const end = details.offsetHeight;
      details.open = true;
      details.style.overflow = 'hidden';
      // Hold the measured endpoint until finish() commits the native open
      // state and cancels the effect, even when the finish event is delayed.
      const animation = details.animate([{height:`${start}px`},{height:`${end}px`}], {
        duration:opening ? 240 : 180, easing:'cubic-bezier(.2,.8,.2,1)', fill:'forwards'
      });
      const finish = (value = opening) => {
        animation.onfinish = null;
        animation.cancel();
        details.open = value;
        details.style.overflow = overflow;
        details.style.height = height;
        running.delete(details);
      };
      running.set(details, {animation, opening, overflow, height, finish});
      animation.onfinish = () => finish();
    });
  }
  bindDisclosures(document);
})();
