// Purely decorative. Only the author panel starts this module worker.
import { clamp, mix, rgb, palette, model, resting } from './author-logo-mark.js?v=8';
const sm = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const wave = (x, w) => Math.exp((-x * x) / w / w);
function trace(g, p) {
  g.beginPath();
  g.moveTo(...p[0]);
  for (let k = 1; k < p.length; k++) g.lineTo(...p[k]);
  g.closePath();
}
function paperLogo(g, p, shine, time) {
  const lift = sm(1.72, 2.95, time);
  const { sides, planes, outline } = lift === 1 ? resting : model(0, 0, lift);
  g.save();
  g.translate(0, -7 + (1 - lift) * 17);
  if (time > 1.7) {
    g.globalAlpha = sm(1.7, 2.78, time);
    g.lineWidth = 1.1;
    g.strokeStyle = rgb(p.edge, 0.39);
    for (const { points, axis, colors } of sides) {
      if (!points.length) continue;
      const grad = g.createLinearGradient(...axis);
      for (const [t, l, c] of colors) grad.addColorStop(t, rgb(p.alloy(l, c)));
      g.fillStyle = grad;
      trace(g, points);
      g.fill();
      g.stroke();
    }
  }
  for (let j = 0; j < planes.length; j++) {
    const { points, axis, colors } = planes[j];
    const roll = [0.08, 0.13, 0.15, 0.06, 0.125, 0.035, 0.075, 0][j];
    const a = sm(0.57 + roll, 1.69 + roll, time),
      gl = sm(1.23 + roll, 2.6 + roll, time);
    const grad = g.createLinearGradient(...axis);
    for (const [t, l, c] of colors) grad.addColorStop(t, rgb(p.tone(l, c)));
    g.fillStyle = grad;
    trace(g, points);
    g.globalAlpha = 0.29 * a + 0.71 * gl;
    g.fill();
    if (time < 2.66) {
      g.globalAlpha = sm(0.54 + roll, 1.56 + roll, time) * (1 - sm(1.75 + roll, 2.59, time));
      g.save();
      g.lineWidth = 1.13;
      const ll = g.createLinearGradient(...axis);
      ll.addColorStop(0, rgb(p.key, 0.35));
      ll.addColorStop(0.46, rgb(p.fg, 0.91));
      ll.addColorStop(1, rgb(p.key, 0.65));
      g.strokeStyle = ll;
      g.setLineDash([880, 900]);
      g.lineDashOffset = 880 * (1 - sm(0.49 + roll, 1.64 + roll, time));
      g.stroke();
      g.restore();
      g.globalAlpha = 0.29 * a + 0.71 * gl;
    }

    g.save();
    g.clip();
    if (shine > -1.5 && shine < 1.5) {
      const x = shine * 310,
        gl = g.createLinearGradient(x - 80, -33, x + 80, 33);
      for (const [t, k] of [
        [0, 0],
        [0.36, 0.15],
        [0.52, 0.61],
        [0.54, 0.44],
        [1, 0],
      ])
        gl.addColorStop(t, rgb(p.edge, k * (p.dark ? 0.87 : 0.59)));
      g.fillStyle = gl;
      g.fillRect(-250, -170, 500, 340);
    }
    g.lineWidth = 1.48;
    g.strokeStyle = rgb(p.edge, 0.4);
    g.stroke();
    g.restore();
  }
  if (lift > 0) {
    trace(g, outline);
    g.globalAlpha = lift;
    g.lineWidth = 1.65;
    g.strokeStyle = rgb(p.edge, 0.69);
    g.stroke();
  }
  g.restore();
}
const duration = 3.93;
function noise(seed) {
  return () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
}
const layers = [
  // flight start, initial size, roll, arch, onset, dissolve, target, orbit handedness
  [-0.806, -0.31, 113, -0.31, -129, 0.01, 2.19, -188, -49, 1],
  [0.763, 0.37, 123, -0.36, 113, 0.04, 2.34, 183, 23, 1],
  [-0.74, 0.53, 86, 0.26, 115, 0.16, 2.04, -113, 64, -1],
  [0.81, -0.46, 92, 0.27, -89, 0.17, 2.02, 174, -48, -1],
  [-0.3, 0.76, 46, -0.43, 60, 0.14, 1.48, -62, 88, 1],
  [0.29, -0.78, 52, -0.26, -50, 0.07, 1.57, 28, -66, 1],
  [0.92, 0.07, 57, -0.05, -91, 0.31, 1.74, 128, -4, -1],
  [-0.9, 0.16, 61, 0.15, -82, 0.25, 1.79, -184, 0, 1],
  [-0.45, -0.73, 45, 0.24, 43, 0.53, 1.79, -8, -56, -1],
  [0.54, 0.77, 46, 0.28, -62, 0.4, 1.8, 111, 21, 1],
];
function envelopeState(f, t) {
  const [xx, yy, size, roll, arch, start, end, x, y, spin] = f;
  const u = clamp((t - start) / (end - start)),
    v = sm(0, 1, u);
  const ext = (1 - sm(0, 0.23, u)) * 0.17;
  const k = 0.33 * v + 0.16 * u - ext;
  return [
    mix(xx * 549, x, k) - spin * 18 * Math.sin(Math.PI * u),
    // Keep the upper envelopes inside the scrollport, above the card lip.
    mix(yy * 185, y, k) + arch * 1.52 * (0.42 * v + 0.22 * u) * (1 - k),
    size * (0.68 + 0.32 * sm(-0.14, 0.21, u)) * (1 - 0.27 * v - 0.73 * sm(0.724, 1, u)),
    roll + spin * (0.21 * Math.sin(3.2 * u) - 0.28 * v),
    sm(-0.09, 0.19, u) * (1 - sm(0.77, 0.999, u)),
    u,
  ];
}
function drawEnvelope(g, f, t, p) {
  const [x, y, size, roll, alpha, u] = envelopeState(f, t);
  if (alpha < 0.008 || size < 1 || t < f[5]) return;
  const spin = f[9],
    pitch = 0.28 * spin + 0.47 * Math.sin(4 * u + spin),
    yaw = spin * (0.52 - 0.8 * u) + 0.25 * Math.cos(u * 3 + f[1] * 2);
  const tiltX = Math.sin(pitch),
    tiltY = Math.sin(yaw),
    cy = Math.cos(yaw),
    cx = Math.cos(pitch);
  function vertex(a, b, z) {
    const Y = b * cx - z * tiltX,
      Z = b * tiltX + z * cx,
      X = cy * a + tiltY * Z;
    const proj = 1 / (1 - (Z * cy - a * tiltY) * 0.0038);
    return [X * proj, Y * proj];
  }
  const a = vertex(-50, -33, 0),
    b = vertex(50, -33, 0),
    c = vertex(50, 33, 0),
    d = vertex(-50, 33, 0);
  const m = vertex(0, -6, 4),
    r = vertex(0, 9, 7),
    q = vertex(0, 12, 5);
  g.save();
  g.translate(x, y);
  g.rotate(roll);
  g.scale(size / 100, size / 100);
  g.globalAlpha = alpha;
  const facet = (pts, start, end, l, h, c) => {
    const gr = g.createLinearGradient(...start, ...end);
    gr.addColorStop(0, rgb(p.tone(l, c)));
    gr.addColorStop(1, rgb(p.tone(h, 0.68 * c)));
    trace(g, pts);
    g.fillStyle = gr;
    g.fill();
    g.lineWidth = 0.55;
    g.strokeStyle = rgb(p.edge, 0.48);
    g.stroke();
  };
  facet([a, b, c, d], a, c, 0.94, 0.49, 0.36);
  facet([a, d, m], a, m, 0.88, 0.41, 0.69);
  facet([b, c, m], c, m, 0.69, 0.32, 0.89);
  facet([d, m, c], m, c, 0.69, 0.91, 0.25);
  trace(g, [a, b, q]);
  g.fillStyle = rgb(p.bg, 0.38);
  g.fill();
  facet([a, b, r], a, r, 0.98, 0.82, 0.18);
  g.restore();
}
function sampleTarget(rng, plane) {
  const pts = plane.points;
  const a = pts[0],
    b = pts[1],
    c = pts[2],
    d = pts[3];
  let u = rng(),
    v = rng();
  if (rng() < 0.18) {
    if (rng() < 0.5) u = +(rng() < 0.5);
    else v = +(rng() < 0.5);
  }
  return [mix(mix(a[0], b[0], u), mix(d[0], c[0], u), v), mix(mix(a[1], b[1], u), mix(d[1], c[1], u), v) - 7];
}
// Precompute a deterministic flight for each particle. Targets lie on the final SVG folds.
function bake(count) {
  const random = noise(416),
    out = [];
  const order = [
    [6, 7, 6, 6, 7],
    [2, 2, 4, 4, 3],
    [0, 1, 0, 1, 7],
    [2, 4, 3, 2],
    [0, 1, 1, 5],
    [5, 5, 3, 5],
    [2, 3, 4, 3],
    [6, 7, 7],
    [5, 5, 6],
    [4, 2, 1],
  ];
  for (let i = 0; i < count; i++) {
    const fi = i % layers.length,
      f = layers[fi],
      ids = order[fi],
      id = ids[Math.floor(random() * ids.length)];
    const [x, y] = sampleTarget(random, resting.planes[id]);
    const t0 = f[5] + (f[6] - f[5]) * (0.035 + 0.912 * Math.pow(random(), 0.93));
    const [x0, y0, w, roll] = envelopeState(f, t0);
    const offx = (random() - 0.5) * w,
      offy = (random() - 0.5) * w * 0.64;
    const a = x0 + offx * Math.cos(roll) - offy * Math.sin(roll),
      b = y0 + offy * Math.cos(roll) + offx * Math.sin(roll);
    const end = Math.max(t0 + 0.61, 0.94 + 0.76 * t0 + 0.29 * random() + 0.37 * random() + (0.095 * x) / 220);
    const arc = f[4] * (0.71 + random() * 0.46),
      whirl = random() ** 4 * 36 + 3;
    const h = fi === 4 || fi === 5 || fi >= 8 ? 1 : 0;
    const xx = mix(a, f[7], 0.6) + Math.sign(a) * (h ? 109 : 30) + whirl * (random() - 0.5);
    const yy = mix(b, f[8], 0.5) + arc + whirl * (random() - 0.5);
    const size = 0.55 + Math.pow(random(), 3) * 2.46;
    out.push({
      x,
      y,
      a,
      b,
      c: xx,
      d: yy,
      ex: mix(f[7], x, 0.22) - Math.sign(a) * 55,
      ey: mix(f[8], y, 0.31) + 0.14 * arc,
      from: t0,
      to: end,
      size,
      whirl,
      angle: 6.28 * random(),
      tint: Math.floor(random() * 4),
      z: random(),
    });
  }
  return out;
}
function texture(p) {
  const c = new OffscreenCanvas(256, 64);
  const g = c.getContext('2d');
  const hues = [p.key, p.fg, p.edge, p.tone(0.72, 0.7)];
  if (!p.dark) hues[2] = p.high;
  hues.forEach((h, i) => {
    const x = 32 + 64 * i;
    const grad = g.createRadialGradient(x, 32, 0, x, 32, 32);
    for (const [t, k] of [
      [0, 1],
      [0.115, 1],
      [0.156, 0.58],
      [0.23, 0.19],
      [0.51, 0.05],
      [1, 0],
    ])
      grad.addColorStop(t, rgb(h, k));
    g.fillStyle = grad;
    g.fillRect(i * 64, 0, 64, 64);
  });
  return c;
}
function tracks(g, t, p) {
  for (const [i, f] of layers.entries()) {
    if (t <= f[5] + 0.05 || t > 3.22) continue;
    const u = sm(f[5], f[6] + 0.48, t),
      alpha = sm(0.0, 0.42, u) * (1 - sm(0.57, 1, u));
    if (alpha < 0.01) continue;
    for (let j = 0; j < 3; j++) {
      const [sx, sy] = envelopeState(f, t * 0.67 - j * 0.03),
        ex = f[7],
        ey = f[8],
        h = f[4] * (0.96 + j * 0.15);
      const speed = clamp((t - f[5] - 0.08) * 1.08);
      const line = g.createLinearGradient(sx, sy, ex, ey);
      line.addColorStop(0, rgb(p.key, 0));
      line.addColorStop(clamp(speed * 0.86, 0.01, 0.96), rgb(p.key, (1 - j * 0.25) * alpha * 0.54));
      line.addColorStop(clamp(speed, 0.02, 1), rgb(p.key, 0));
      g.lineWidth = j === 0 ? 1.04 : 0.58;
      g.strokeStyle = line;
      g.beginPath();
      g.moveTo(sx, sy);
      g.bezierCurveTo(
        mix(sx, ex, 0.56) + Math.sign(sx) * 40,
        mix(sy, ey, 0.5) + h,
        ex - Math.sign(sx) * 55,
        ey + h * 0.14,
        ex,
        ey
      );
      g.stroke();
    }
  }
}
// Draw motion streaks on light paper, using a cached sprite for dark-mode highlights.
function stream(g, t, p, pts, atlas, unit) {
  tracks(g, t, p);
  const scale = Math.max(0.95, Math.min(2.1, Math.sqrt(1 / unit) * 1.15));
  const base = [rgb(p.key), rgb(p.fg), rgb(p.dark ? p.edge : p.high), rgb(p.tone(0.73, 0.75))];
  let last;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    if (t < a.from || t > a.to + 0.7) continue;
    const r = clamp((t - a.from) / (a.to - a.from)),
      v = (r + r * r * (3 - 2 * r)) * 0.5,
      m = 1 - v;
    const alpha =
      (0.5 + 0.5 * a.z) *
      sm(a.from, a.from + 0.095, t) *
      (1 - sm(Math.max(a.to, 1.86) + 0.03, Math.max(a.to, 1.86) + 0.62, t));
    if (alpha < 0.018) continue;
    const travel = (1 - Math.abs(2 * v - 1) ** 2) * a.whirl;
    const x =
      m * m * m * a.a +
      3 * v * m * m * a.c +
      3 * v * v * m * a.ex +
      v * v * v * a.x +
      travel * Math.cos(v * 7 + a.angle);
    const y =
      m * m * m * a.b +
      3 * v * m * m * a.d +
      3 * v * v * m * a.ey +
      v * v * v * a.y +
      travel * Math.sin(v * 7 + a.angle);
    const size =
      a.size * scale * (p.dark ? 1 : 0.92) * (1 + 0.21 * Math.cos(6 * v + a.angle) + 0.23 * sm(0.9, 0.99, v));
    g.globalAlpha = alpha * (p.dark ? 1 : 0.83) * (1 - 0.77 * sm(1.69, 2.28, t) * sm(0.65, 1, r));
    if (p.dark && (a.z > 0.8 || a.size > 2.16)) {
      const d = 7.2 * size;
      g.drawImage(atlas, 64 * a.tint, 0, 64, 64, x - d * 0.5, y - d * 0.5, d, d);
    } else {
      if (last !== a.tint) {
        last = a.tint;
        g.fillStyle = base[a.tint];
      }
      if (r < 0.9 && a.z > 0.25) {
        const dx = m * m * (a.c - a.a) + 2 * m * v * (a.ex - a.c) + v * v * (a.x - a.ex),
          dy = m * m * (a.d - a.b) + 2 * m * v * (a.ey - a.d) + v * v * (a.y - a.ey);
        const distance = 0.025 + 0.042 * a.z;
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x - dx * distance, y - dy * distance);
        g.strokeStyle = base[a.tint];
        g.lineWidth = size * 0.71;
        g.stroke();
      } else if (size > 1.75) {
        g.beginPath();
        g.moveTo(x - size * 0.75, y);
        g.lineTo(x + size * 0.55, y - size * 0.56);
        g.lineTo(x + size * 0.21, y + size * 0.59);
        g.fill();
      } else g.fillRect(x - 0.5 * size, y - 0.5 * size, size, size);
    }
  }
  g.globalAlpha = 1;
}
class Signature {
  constructor(canvas, amount, p) {
    this.surface = canvas;
    this.g = canvas.getContext('2d');
    this.pts = bake(amount);
    this.p = p;
    this.atlas = p.dark ? texture(p) : null;
  }
  frame(t) {
    const { surface: c, g, p } = this,
      w = c.width,
      h = c.height;
    const unit = Math.min(w / 1120, h / 540);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    g.save();
    g.translate(w / 2, h / 2);
    g.scale(unit, unit);

    const show = 0.92 + 0.187 * sm(1.95, 2.96, t) + 0.075 * wave(t - 2.91, 0.255);
    g.scale(show, show);
    if (t < 3.66) {
      const light = g.createRadialGradient(0, 0, 8, 0, 0, 301);
      light.addColorStop(0, rgb(p.key, (p.dark ? 0.14 : 0.07) * wave(t - 2.09, 0.73)));
      light.addColorStop(1, rgb(p.bg, 0));
      g.fillStyle = light;
      g.fillRect(-310, -310, 620, 620);
    }
    if (t > 0.51) {
      const shine = mix(-1.55, 1.55, sm(2.64, 3.88, t));
      paperLogo(g, p, shine, t);
      g.globalAlpha = 1;
    }
    if (t < 3.7) {
      stream(g, t, p, this.pts, this.atlas, unit);
      if (t < 2.4) for (let i = layers.length - 1; i >= 0; i--) drawEnvelope(g, layers[i], t, p);
    }
    g.restore();
  }
}
// Worker owns the animation sampler and drawing context. Only a single image can be in flight.
let job = null,
  began = 0,
  previous = 0,
  throttle = 0,
  sent = 0,
  waiting = false;
const budgets = [
  { count: 350, width: 560, hz: 20 },
  { count: 840, width: 850, hz: 30 },
  { count: 1760, width: 1240, hz: 36 },
];
function tune() {
  const b = budgets[job.level],
    w = Math.round(Math.min(b.width, job.width)),
    h = Math.max(1, Math.round((w * 540) / 1120));
  job.gap = 1000 / b.hz;
  job.fx = new Signature(new OffscreenCanvas(w, h), b.count, palette(job.paint));
}
function paint() {
  if (waiting || !job) return;
  const now = performance.now(),
    delta = previous ? now - previous : 0,
    elapsed = (now - began) / 1000;
  if (elapsed >= duration || delta > 340) {
    postMessage({ end: true });
    return;
  }
  previous = now;
  const fx = job.fx;
  fx.frame(0.12 + elapsed);
  const bmp = fx.surface.transferToImageBitmap(),
    cost = performance.now() - now;
  if (cost > job.gap * 0.62 || delta > Math.max(68, job.gap * 1.7)) throttle += 1;
  else throttle = Math.max(throttle - 0.55, 0);
  if (throttle >= 3) {
    if (job.level > 0) {
      job.level--;
      tune();
      throttle = 0;
    } else {
      bmp.close();
      postMessage({ end: true });
      return;
    }
  }
  sent = performance.now();
  waiting = true;
  postMessage({ bmp, level: job.level, elapsed }, [bmp]);
}
self.onmessage = (e) => {
  if (e.data === 'ok') {
    if (!job || !waiting) return;
    waiting = false;
    if (performance.now() - sent > 260) {
      postMessage({ end: true });
      return;
    }
    setTimeout(paint, Math.max(0, job.gap - (performance.now() - previous)));
    return;
  }
  job = e.data;
  tune();
  began = performance.now() - job.offset * 1000;
  paint();
};
