// Only the visible author panel starts this module worker.
import { clamp, mix, rgb, palette, model, resting } from './author-logo-mark.js?v=8';

const sm = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const duration = 3.93;
const sheet = model(0, 0, 0);
const middle = ([x, y], [u, v]) => [(x + u) / 2, (y + v) / 2];
function trace(g, points) {
  g.beginPath();
  g.moveTo(...points[0]);
  for (let i = 1; i < points.length; i++) g.lineTo(...points[i]);
  g.closePath();
}
function paintFace(g, face, tone) {
  const fill = g.createLinearGradient(...face.axis);
  for (const [stop, light, tint] of face.colors) fill.addColorStop(stop, rgb(tone(light, tint)));
  return fill;
}

// One envelope per fold. The centre joint catches first, then the two runs
// of paper join outwards to the tips. Coordinates are in the SVG viewBox.
// x, y, width, roll, bend x/y, first contact, start vertex of the join
const routes = {
  'J hook':    [-187,  152, 116,  .28,   78,  17,  .95, 1],
  'J upright': [ 120, -145, 120,  .24,  -79, -12,  .98, 3],
  'J return':  [-403,   84, 104, -.28,   35,  61, 1.14, 2],
  'H fold':    [ 206,  153,  87, -.26,   72, -28, 1.16, 0],
  'L foot':    [-175, -150,  88, -.21,  -88,  43, 1.39, 2],
  'H front':   [ 443,   57, 119,  .22,   -4, -72, 1.41, 3],
  'L front':   [-436,  -77, 119,  .21,   28, -55, 1.68, 3],
  'H spine':   [ 382, -107, 103, -.28,  -38, -31, 1.71, 3],
};
function divide(a, b, c) {
  const ab = middle(a, b), bc = middle(b, c), ca = middle(c, a);
  return [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]];
}
function triangle(points) {
  const [a, b, c] = points;
  const x = (a[0] + b[0] + c[0]) / 3, y = (a[1] + b[1] + c[1]) / 3;
  return { x, y, local: points.map(([u, v]) => [u - x, v - y]) };
}

// Subdivide the flaps and the destination panel in the same order. Every
// moving triangle owns one patch of the finished surface, even on low tiers.
function envelope({ name, points }) {
  const [x, y, width, roll, bendX, bendY, contact, corner] = routes[name];
  const paper = [[-.5, -.32], [.5, -.32], [.5, .32], [-.5, .32]];
  const centre = middle(middle(points[0], points[2]), middle(points[1], points[3]));
  const distance = (u, v) => Math.hypot(u - points[corner][0], v - points[corner][1]);
  const length = Math.max(...points.map(pt => distance(...pt)));
  const pieces = [];
  let last = 0;
  for (let flap = 0; flap < 4; flap++) {
    const next = (flap + 1) % 4;
    const from = divide(paper[flap], paper[next], [0, flap === 0 ? .12 : -.055]);
    const to = divide(points[flap], points[next], centre);
    to.forEach((target, i) => {
      const end = triangle(target);
      const order = distance(end.x, end.y) / length;
      const land = contact + .64 * order;
      const launch = .16 + (contact - .95) * .84 + .39 * order;
      last = Math.max(last, land);
      const angle = i * 2.4 + flap * 1.57 + roll * 5;
      const cos = Math.cos(angle), sin = Math.sin(angle);
      pieces.push({
        from: triangle(from[i]), end, target, flap, launch, land,
        dx: bendX + 34 * cos, dy: bendY + 24 * sin,
        spin: .68 * sin, yaw: 1.42 * cos, pitch: 1.1 * sin, depth: 48 + 68 * cos,
      });
    });
  }
  return { x, y, width, roll, pieces, last, delay: (contact - .95) * .22 };
}
const letters = sheet.planes.map(envelope);
const joined = Math.max(...letters.map(letter => letter.last));

// A shared drift keeps each envelope closed until its first flap peels off.
// Rotation is around each fragment's own centre, with perspective in flight.
function flight(piece, letter, t) {
  const { from, end, launch, land } = piece;
  const u = sm(launch, land, t);
  const air = 4 * u * (1 - u);
  const drift = sm(letter.delay - .15, 1.35, t);
  const roll = letter.roll * (1.24 - .94 * drift);
  const width = letter.width * (.86 + .14 * sm(letter.delay, letter.delay + .4, t));
  const sx = letter.x * (1.04 - .21 * drift) + width * (from.x * Math.cos(roll) - from.y * Math.sin(roll));
  const sy = letter.y * (1 - .21 * drift) + width * (from.x * Math.sin(roll) + from.y * Math.cos(roll));
  const x = mix(sx, end.x, u) + piece.dx * air, y = mix(sy, end.y, u) + piece.dy * air;
  const z = piece.depth * air + (piece.flap === 0 ? 2 : 0) * (1 - u);
  const spin = roll * (1 - u) + piece.spin * air;
  const cr = Math.cos(spin), sr = Math.sin(spin);
  const cy = Math.cos(piece.yaw * air), syaw = Math.sin(piece.yaw * air);
  const cp = Math.cos(piece.pitch * air), sp = Math.sin(piece.pitch * air);
  const points = from.local.map(([a, b], i) => {
    const dx = mix(a * width, end.local[i][0], u), dy = mix(b * width, end.local[i][1], u);
    const ax = dx * cy + dy * sp * syaw, ay = dy * cp;
    const k = (1 - .15 * air) * 720 / (720 - z + dx * syaw - dy * sp * cy);
    return [x + (ax * cr - ay * sr) * k, y + (ax * sr + ay * cr) * k];
  });
  return { piece, points, x, y, z, u, air, alpha: sm(letter.delay - .06, letter.delay + .26, t) };
}

// A short taper follows the leading corner, disappearing before contact.
function trail(g, { piece, x, y, air, u }, ink) {
  const dx = piece.end.x - x, dy = piece.end.y - y;
  const length = Math.hypot(dx, dy);
  if (length < 24 || air < .12) return;
  const tail = Math.min(60, length * .29) * air;
  const tx = dx / length, ty = dy / length;
  const w = 1.7 * air;
  trace(g, [[x + ty * w, y - tx * w], [x - tx * tail, y - ty * tail], [x - ty * w, y + tx * w]]);
  g.fillStyle = ink;
  g.globalAlpha = air * (.14 + .28 * u);
  g.fill();
}

function drawFlight(g, p, shard, detail) {
  const { piece, points, u, air, alpha, surface } = shard;
  const paper = [.97, .46, .78, .58][piece.flap];
  const bounce = .65 + .32 * Math.sin(piece.spin * 3 + u * 5);
  const light = mix(paper, bounce, air);
  const fuse = sm(.82, 1, u);
  trace(g, points);
  g.globalAlpha = alpha;
  if (detail && air > .03) {
    const grad = g.createLinearGradient(...points[0], ...points[2]);
    grad.addColorStop(0, rgb(p.tone(clamp(light + .22 * air), .27)));
    grad.addColorStop(1, rgb(p.tone(clamp(light - .14 * air), .82)));
    g.fillStyle = grad;
  } else g.fillStyle = rgb(p.tone(light, .52));
  g.fill();
  // Match the precise destination gradient as the paper turns face-on.
  if (fuse) {
    g.globalAlpha = fuse;
    g.fillStyle = surface;
    g.fill();
  }
  g.globalAlpha = alpha;
  g.lineWidth = 1.1;
  g.strokeStyle = air < .04 ? g.fillStyle : rgb(p.edge, .35 + .46 * air);
  g.stroke();
  g.globalAlpha = 1;
}

function assembling(g, p, t, detail) {
  const moving = [];
  for (let i = 0; i < letters.length; i++) {
    const letter = letters[i], face = sheet.planes[i];
    const surface = paintFace(g, face, p.tone);
    if (t >= letter.last) {
      trace(g, face.points);
      g.fillStyle = surface;
      g.fill();
      g.lineWidth = .75;
      g.strokeStyle = rgb(p.edge, .35);
      g.stroke();
    }
    for (const piece of letter.pieces) {
      if (t < piece.land) {
        const shard = flight(piece, letter, t);
        shard.surface = surface;
        moving.push(shard);
        continue;
      }
      // Fill only the tiles that have physically arrived. At the last join
      // the same gradient can cover the entire fold without a visible swap.
      const age = t - piece.land;
      if (age > .27 && t >= letter.last) continue;
      trace(g, piece.target);
      if (t < letter.last) {
        g.strokeStyle = g.fillStyle = surface;
        g.lineWidth = 1.2;
        g.stroke();
        g.fill();
      }
      if (age < .27) {
        const weld = 1 - sm(0, .27, age);
        g.fillStyle = rgb(p.bg, weld * .26);
        g.fill();
        g.lineWidth = 1.7;
        g.strokeStyle = rgb(p.dark ? p.edge : p.key, weld * .9);
        g.stroke();
      }
    }
  }
  if (detail) {
    const ink = rgb(p.key);
    for (const shard of moving) {
      if (detail === 2 || shard.piece.flap === 0) trail(g, shard, ink);
    }
    g.globalAlpha = 1;
  }
  moving.sort((a, b) => a.z - b.z);
  for (const shard of moving) drawFlight(g, p, shard, detail);
}

// The joined sheet takes on thickness with the same camera and lighting
// used by the draggable SVG. A dark reflection precedes the travelling
// highlight so that even the white monochrome finish catches the light.
function sculpture(g, p, t, lift) {
  const mesh = lift === 1 ? resting : model(0, 0, lift);
  const beam = mix(-395, 395, sm(2.72, 3.86, t));
  let reflection;
  if (Math.abs(beam) < 390) {
    reflection = g.createLinearGradient(beam - 82, 26, beam + 82, -26);
    reflection.addColorStop(0, rgb(p.bg, 0));
    reflection.addColorStop(.30, rgb(p.bg, .18));
    reflection.addColorStop(.49, rgb(p.edge, .22));
    reflection.addColorStop(.57, rgb(p.edge, .78));
    reflection.addColorStop(.62, rgb(p.edge, .37));
    reflection.addColorStop(1, rgb(p.edge, 0));
  }
  function draw(face, side) {
    if (!face.points.length) return;
    trace(g, face.points);
    g.fillStyle = paintFace(g, face, side ? p.alloy : p.tone);
    g.fill();
    g.lineWidth = side ? 1.1 : .75;
    g.strokeStyle = rgb(p.edge, .35);
    g.stroke();
    if (reflection) {
      g.fillStyle = reflection;
      g.fill();
    }
  }
  g.globalAlpha = lift;
  for (const side of mesh.sides) draw(side, true);
  g.globalAlpha = 1;
  for (const face of mesh.planes) draw(face, false);
  trace(g, mesh.outline);
  g.lineWidth = 1.65;
  g.strokeStyle = rgb(p.edge, .69 * lift);
  g.stroke();
}

class Signature {
  constructor(canvas, level, p) {
    this.surface = canvas;
    this.g = canvas.getContext('2d');
    this.level = level;
    this.p = p;
  }
  frame(t) {
    const { surface: c, g, p } = this;
    const lift = sm(joined + .22, 3.15, t);
    const unit = Math.min(c.width / 1120, c.height / 540) * mix(.94, 1.107, lift);
    g.resetTransform();
    g.clearRect(0, 0, c.width, c.height);
    g.setTransform(unit, 0, 0, unit, c.width / 2, c.height / 2);
    g.translate(0, -7 * lift);
    g.lineJoin = 'round';
    if (lift < 1) {
      const light = g.createRadialGradient(0, 0, 8, 0, 0, 301);
      const strength = sm(.55, joined, t) * (1 - lift);
      light.addColorStop(0, rgb(p.key, (p.dark ? .115 : .06) * strength));
      light.addColorStop(1, rgb(p.key, 0));
      g.fillStyle = light;
      g.fillRect(-310, -310, 620, 620);
    }
    if (lift === 0) assembling(g, p, t, this.level);
    else sculpture(g, p, t, lift);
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
  { width: 560, hz: 20 },
  { width: 850, hz: 30 },
  { width: 1240, hz: 36 },
];
function tune() {
  const b = budgets[job.level],
    w = Math.round(Math.min(b.width, job.width)),
    h = Math.max(1, Math.round((w * 540) / 1120));
  job.gap = 1000 / b.hz;
  job.fx = new Signature(new OffscreenCanvas(w, h), job.level, palette(job.paint));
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
  const time = elapsed + .1;
  fx.frame(time);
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
  postMessage({ bmp, level: job.level, elapsed, forming: time < joined }, [bmp]);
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
