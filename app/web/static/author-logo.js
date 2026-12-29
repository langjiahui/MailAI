// Only the visible author panel needs a stylesheet, mark geometry or animation worker.
const mark = document.querySelector('[data-author-logo]');
if (mark) installLogo(mark);

function installLogo(button) {
  const panel = button.closest('.system-panel');
  const workspace = document.getElementById('system-view');
  const open = () => !panel.classList.contains('hidden') && !workspace.classList.contains('hidden');
  let controller,
    loading,
    wasOpen = false,
    revision = 0;

  function resources() {
    // Avoid flashing the finished fallback image while loading the first
    // animated entrance. Keep a single live preference through playback.
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    if (!reduced.matches) button.dataset.logoState = 'loading';
    const css = new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.onload = resolve;
      link.onerror = reject;
      link.href = new URL('./author-ljh.css?v=10', import.meta.url);
      document.head.append(link);
    });
    return Promise.all([import('./author-logo-mark.js?v=8'), css]).then(([geometry]) =>
      createLogo(button, open, geometry, reduced)
    );
  }
  async function sync() {
    const visible = open();
    if (wasOpen === visible) return;
    wasOpen = visible;
    const next = ++revision;
    if (!visible) {
      controller?.leave();
      return;
    }
    try {
      loading ??= resources();
      controller = await loading;
      if (next === revision && open()) controller.enter();
    } catch {
      button.dataset.logoState = 'fallback';
      button.disabled = true;
    }
  }
  const panels = new MutationObserver(sync);
  for (const node of [panel, workspace]) panels.observe(node, { attributes: true, attributeFilter: ['class'] });
  sync();
}

function createLogo(button, open, { palette, model, resting, rgb, clamp }, reduced) {
  const root = document.documentElement;
  const canvas = button.querySelector('canvas');
  const forced = matchMedia('(forced-colors: active)');
  const active = () => open() && !document.hidden && (window.mailaiEnergy?.active() ?? document.hasFocus());
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
  button.parentElement.append(probe);

  // Resolve CSS variables once per theme change. The worker has no access to the DOM.
  function color(variable, fallback) {
    probe.style.setProperty('color', 'var(' + variable + ',' + rgb(fallback) + ')', 'important');
    const value = getComputedStyle(probe).color;
    const parts = value.match(/[\d.]+/g);
    if (!parts || parts.length < 3) return fallback;
    if (value.startsWith('rgb')) return parts.slice(0, 3).map(Number);
    if (value.startsWith('color(srgb ')) return parts.slice(0, 3).map((v) => Math.round(clamp(Number(v)) * 255));
    return fallback;
  }
  function paint() {
    const dark = root.dataset.theme === 'dark';
    const ink = color('--desk-ink', dark ? [245, 245, 245] : [28, 28, 28]);
    return {
      dark,
      ink,
      mono: root.dataset.rewardTheme === 'theme_monochrome',
      blue: root.dataset.rewardTheme === 'theme_baowu',
      accent: color('--desk-accent', ink),
      background: color('--desk-surface', dark ? [13, 13, 13] : [251, 251, 251]),
    };
  }
  const svg = (tag, attrs) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, val] of Object.entries(attrs)) el.setAttribute(key, val);
    return el;
  };
  const sheet = svg('svg', { class: 'ljh-sheet', viewBox: '-560 -270 1120 540', 'aria-hidden': 'true' });
  const folds = svg('g', { transform: 'scale(1.107) translate(0 -7)' });
  const defs = svg('defs', {});
  sheet.append(defs, folds);
  const relief = svg('g', { class: 'ljh-sides' });
  folds.append(relief);
  const coords = (points) => points.map((p) => p.join(',')).join(' ');
  const faces = [...resting.sides, ...resting.planes].map(({ colors }, index) => {
    const side = index < resting.sides.length;
    const id = 'ljh-fold-' + index;
    const grad = svg('linearGradient', { id, gradientUnits: 'userSpaceOnUse' });
    defs.append(grad);
    const face = svg('polygon', {
      fill: 'url(#' + id + ')',
      'stroke-width': side ? 1.1 : 0.75,
      'stroke-linejoin': 'round',
    });
    (side ? relief : folds).append(face);
    const stops = colors.map(([offset, lum, tint]) => {
      const stop = svg('stop', { offset });
      grad.append(stop);
      return (p) => stop.setAttribute('stop-color', rgb((side ? p.alloy : p.tone)(lum, tint)));
    });
    return { face, grad, stops };
  });
  const rim = svg('polygon', { fill: 'none', 'stroke-width': 1.65, 'stroke-linejoin': 'round' });
  folds.append(rim);
  let currentMesh;
  function pose(mesh) {
    if (currentMesh === mesh) return;
    currentMesh = mesh;
    let top = -148;
    const facets = [...mesh.sides, ...mesh.planes];
    for (let i = 0; i < facets.length; i++) {
      const { points, axis } = facets[i];
      const { face, grad } = faces[i];
      face.setAttribute('points', coords(points));
      if (!points.length) continue;
      for (const point of points) top = Math.min(top, point[1]);
      grad.setAttribute('x1', axis[0]);
      grad.setAttribute('y1', axis[1]);
      grad.setAttribute('x2', axis[2]);
      grad.setAttribute('y2', axis[3]);
    }
    // Frame steep drag angles inside the scrollport without measuring layout.
    folds.setAttribute('transform', 'scale(1.107) translate(0 ' + (-7 - 148 - top) + ')');
    rim.setAttribute('points', coords(mesh.outline));
  }

  // The card receives a softer, slightly foreshortened silhouette. Build its
  // mask once; during pointer motion only its position and opacity change.
  const receiver = document.createElement('span');
  receiver.className = 'ljh-receiver';
  receiver.setAttribute('aria-hidden', 'true');
  const shadow = document.createElement('span');
  shadow.className = 'ljh-shadow';
  const silhouette = resting.outline.map(([x, y]) => 50 + 0.17 * x + '% ' + (50 + 0.26 * y) + '%');
  shadow.style.setProperty('--ljh-outline', 'polygon(' + silhouette.join(',') + ')');
  receiver.append(shadow);
  button.append(receiver, sheet);

  let ctx, worker, timer, pending, colors, drag, listeners;
  let elapsed = 0,
    shown = false,
    played = false,
    failed = false,
    suppressClick = false,
    lost = false;
  function capacity() {
    const threads = navigator.hardwareConcurrency || 4,
      memory = navigator.deviceMemory || 4;
    if (
      failed ||
      lost ||
      root.hasAttribute('data-ui-motion-paused') ||
      reduced.matches ||
      forced.matches ||
      navigator.connection?.saveData ||
      threads < 2 ||
      memory < 2 ||
      typeof Worker === 'undefined' ||
      typeof OffscreenCanvas === 'undefined' ||
      !OffscreenCanvas.prototype.transferToImageBitmap
    )
      return -1;
    if (threads < 4 || memory <= 2) return 0;
    return threads < 8 || innerWidth < 600 ? 1 : 2;
  }
  // A visibility callback can observe the new media value before "change".
  // Apply it on that same read, including when a bitmap is already in flight.
  function syncMotion() {
    const level = capacity();
    const still = level < 0;
    if (button.disabled !== still) {
      button.disabled = still;
      if (still) suspend();
      else language();
    }
    return level;
  }
  function language() {
    const still = button.disabled;
    const key = still ? 'about.logoStill' : worker ? 'about.logoPause' : 'about.logoPlay';
    const fallback = still
      ? 'langjiahui 的 LJH 标识'
      : worker
        ? 'LJH 标识，点击暂停邮件汇聚动画，移动或拖动可旋转'
        : 'LJH 标识，点击播放邮件汇聚动画，移动或拖动可旋转';
    const label = window.mailaiT?.(key) || fallback;
    if (button.title !== label) button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(!!worker));
  }
  let viewFrame = 0,
    lastInput = 0,
    yaw = 0,
    pitch = 0,
    targetYaw = 0,
    targetPitch = 0;
  function resetView() {
    cancelAnimationFrame(viewFrame);
    viewFrame = lastInput = yaw = pitch = targetYaw = targetPitch = 0;
    button.classList.remove('ljh-tilted');
    button.style.removeProperty('--ljh-shift');
    button.style.removeProperty('--ljh-yaw');
    button.style.removeProperty('--ljh-pitch');
    pose(resting);
  }
  // Merge high-frequency pointer events. A short ease finishes at the exact
  // resting mesh, then no more frames are requested.
  function updateView(now) {
    viewFrame = 0;
    if (!shown || !active()) return resetView();
    if (syncMotion() < 0) return;
    const live = button.classList.contains('ljh-live');
    const light = live || button.classList.contains('ljh-economy');
    const delta = lastInput ? Math.min(36, now - lastInput) : 16;
    const step = light || drag ? 1 : 1 - Math.exp(-delta / 42);
    const approach = (from, to) => (Math.abs(to - from) < 0.3 ? to : from + (to - from) * step);
    yaw = approach(yaw, targetYaw);
    pitch = approach(pitch, targetPitch);
    if (!yaw && !pitch && !targetYaw && !targetPitch) return resetView();
    button.classList.toggle('ljh-tilted', !!(targetYaw || targetPitch));
    button.style.setProperty('--ljh-shift', -yaw * 0.48 + 'px');
    button.style.setProperty('--ljh-yaw', yaw + 'deg');
    button.style.setProperty('--ljh-pitch', pitch + 'deg');
    if (!live) pose(model(yaw * 0.77, pitch * 0.75));
    lastInput = now;
    if (yaw !== targetYaw || pitch !== targetPitch) viewFrame = requestAnimationFrame(updateView);
  }
  function tilt(horizontal = 0, vertical = 0) {
    if (button.disabled) return;
    const x = Math.round(clamp(horizontal, -28, 28));
    const y = Math.round(clamp(vertical, -14, 14));
    if (targetYaw === x && targetPitch === y) return;
    targetYaw = x;
    targetPitch = y;
    if (!viewFrame) viewFrame = requestAnimationFrame(updateView);
  }
  function finish(paused = false) {
    clearTimeout(timer);
    cancelAnimationFrame(pending);
    pending = 0;
    if (worker) {
      worker.onmessage = worker.onerror = null;
      worker.terminate();
      worker = null;
    }
    if (!paused) {
      elapsed = 0;
      button.classList.remove('ljh-live', 'ljh-pending', 'ljh-forming', 'is-rotating');
      if (canvas.width !== 1) canvas.width = canvas.height = 1;
      drag = null;
      resetView();
    }
    language();
  }
  function start() {
    // A manual start can win the race with an already queued entrance.
    cancelAnimationFrame(pending);
    pending = 0;
    if (worker) return;
    if (!active() || !shown) return suspend();
    const level = syncMotion();
    if (level < 0) return;
    played = true;
    const fail = () => {
      failed = true;
      syncMotion();
    };
    try {
      const width = canvas.clientWidth;
      if (width < 32) {
        finish();
        return;
      }
      ctx ??= canvas.getContext('2d');
      if (!ctx) {
        fail();
        return;
      }
      const job = (worker = new Worker(new URL('./author-logo-scene.js?v=9', import.meta.url), {
        type: 'module',
        name: 'LJH',
      }));
      job.onerror = (event) => {
        event.preventDefault();
        if (worker === job) fail();
      };
      job.onmessage = ({ data: { bmp, end, level, forming, elapsed: time } }) => {
        if (worker !== job || syncMotion() < 0) {
          bmp?.close();
          return;
        }
        clearTimeout(timer);
        if (end || !active() || !shown || !bmp) {
          bmp?.close();
          finish();
          return;
        }
        try {
          if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
            canvas.width = bmp.width;
            canvas.height = bmp.height;
          }
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(bmp, 0, 0);
          elapsed = time;
          if (level === 0) button.classList.add('ljh-economy');
          button.classList.add('ljh-live');
          button.classList.toggle('ljh-forming', forming);
          button.classList.remove('ljh-pending');
          // No queue of images when the renderer is occupied with mail UI.
          job.postMessage('ok');
          timer = setTimeout(finish, 580);
        } catch {
          fail();
        } finally {
          bmp.close();
        }
      };
      job.postMessage({
        width: width * clamp(devicePixelRatio, 1.4, 2),
        level,
        offset: elapsed,
        paint: colors,
      });
      timer = setTimeout(finish, 800);
      language();
    } catch {
      fail();
    }
  }
  function sync() {
    if (!active() || !shown) {
      if (worker || pending || elapsed || viewFrame || yaw || pitch) suspend();
      return;
    }
    if (syncMotion() < 0) return;
    if (!played && !pending && !worker) {
      pending = requestAnimationFrame(start);
    }
  }
  function refresh() {
    if (!open()) return;
    finish();
    colors = paint();
    const p = palette(colors);
    folds.setAttribute('stroke', rgb(p.edge, 0.35));
    rim.setAttribute('stroke', rgb(p.edge, 0.69));
    for (const face of faces) for (const update of face.stops) update(p);
    button.classList.toggle(
      'ljh-economy',
      (navigator.hardwareConcurrency || 4) < 4 ||
        (navigator.deviceMemory || 4) <= 2 ||
        !!navigator.connection?.saveData
    );
    if (syncMotion() < 0) played = true;
    button.dataset.logoState = lost ? 'fallback' : 'ready';
    if (!played && active()) button.classList.add('ljh-pending');
    sync();
  }
  const observer = new IntersectionObserver(
    (entries) => {
      const last = entries[entries.length - 1];
      shown = last.isIntersecting && last.intersectionRatio >= 0.2;
      sync();
    },
    { threshold: [0, 0.2] }
  );
  const appearance = new MutationObserver((entries) => {
    if (entries.some((e) => root.getAttribute(e.attributeName) !== e.oldValue)) refresh();
  });
  function suspend() {
    played = true;
    finish();
  }
  canvas.addEventListener('contextlost', () => {
    lost = true;
    refresh();
  });
  canvas.addEventListener('contextrestored', () => {
    lost = false;
    refresh();
  });

  // Tilt only on input. A drag must never toggle playback.
  button.addEventListener('pointerdown', (e) => {
    if (button.disabled || e.button !== 0 || e.pointerType === 'touch') return;
    suppressClick = false;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
  });
  button.addEventListener('pointermove', (e) => {
    if (button.disabled || e.pointerType === 'touch') return;
    if (drag && e.pointerId === drag.id) {
      const x = e.clientX - drag.x,
        y = e.clientY - drag.y;
      if (!suppressClick && Math.hypot(x, y) < 3) return;
      suppressClick = true;
      button.classList.add('is-rotating');
      if (!button.hasPointerCapture(e.pointerId)) button.setPointerCapture(e.pointerId);
      tilt(x * 0.2, -y * 0.14);
    } else {
      const b = button.getBoundingClientRect();
      tilt(((e.clientX - b.left) / b.width - 0.5) * 38, (0.5 - (e.clientY - b.top) / b.height) * 20);
    }
  });
  function release(e) {
    if (e.pointerId !== drag?.id) return;
    drag = null;
    button.classList.remove('is-rotating');
    if (e.type === 'pointercancel') {
      suppressClick = false;
      tilt();
    }
  }
  button.addEventListener('pointerup', release);
  button.addEventListener('pointercancel', release);
  button.addEventListener('pointerleave', () => {
    if (!button.classList.contains('is-rotating')) {
      drag = null;
      tilt();
    }
  });
  button.addEventListener('click', (e) => {
    if (suppressClick && e.detail) {
      suppressClick = false;
      return;
    }
    if (worker) finish(button.classList.contains('ljh-live'));
    else start();
  });
  const interrupt = (e) => {
    if (!worker && !pending && !elapsed) return;
    if (!button.contains(e.target) || e.key === 'Escape') suspend();
  };
  // Neither document input nor preference changes do any logo work in the inbox.
  function enter() {
    listeners = new AbortController();
    const signal = listeners.signal;
    const bind = (target, event, handler) => target?.addEventListener?.(event, handler, { signal });
    bind(reduced, 'change', refresh);
    bind(forced, 'change', refresh);
    bind(navigator.connection, 'change', refresh);
    bind(document, 'mailai:language-changed', language);
    bind(document, 'mailai:foreground-changed', sync);
    bind(document, 'visibilitychange', sync);
    bind(window, 'focus', sync);
    bind(window, 'blur', suspend);
    bind(window, 'pagehide', suspend);
    bind(window, 'pageshow', sync);
    document.addEventListener('pointerdown', interrupt, { passive: true, capture: true, signal });
    document.addEventListener('keydown', interrupt, { capture: true, signal });
    appearance.observe(root, {
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ['data-theme', 'data-reward-theme', 'data-ui-motion-paused'],
    });
    observer.observe(button);
    played = false;
    refresh();
  }
  function leave() {
    listeners?.abort();
    appearance.disconnect();
    observer.disconnect();
    shown = false;
    suspend();
  }
  return { enter, leave };
}
