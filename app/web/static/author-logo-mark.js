// A folded sheet in logo coordinates. Each panel has its own crease direction.
const clamp = (a, b = 0, c = 1) => Math.min(c, Math.max(b, a)),
  mix = (a, b, t) => a + (b - a) * t,
  blend = (a, b, t) => a.map((v, i) => Math.round(mix(v, b[i], t))),
  rgb = (a, t = 1) => 'rgba(' + a.join(',') + ',' + t + ')';
function palette({ dark, mono, background, ink, accent, blue }) {
  const bg = background,
    fg = ink,
    hue = accent;
  let key = mono
    ? hue
    : hue.map((x, k) =>
        clamp(Math.round(mix(x, k === 0 ? 0 : k === 1 && blue ? 145 : 249, dark ? 0.39 : 0.095)), 0, 255)
      );
  if (!mono && !blue) key[2] = clamp(key[2] + (dark ? 5 : 10), 0, 255);
  if (!mono && blue) key[0] = Math.round(key[0] * 0.63);
  const high = dark ? [255, 255, 255] : blend(fg, [0, 0, 0], 0.23);
  const edge = dark ? blend(high, key, 0.12) : blend([255, 255, 255], key, 0.16);

  const tone = (lum, tint = 0) => blend(blend(bg, high, lum), blend(bg, key, Math.min(1, lum * 1.22)), tint);
  // Machined edges keep a dark core even on light paper.
  const black = mono ? [9, 9, 9] : blend([3, 5, 7], key, 0.035);
  const metal = blend(key, [255, 255, 255], dark ? 0.06 : 0.3);
  const alloy = (lum, tint) => blend(blend(black, edge, lum), blend(black, metal, Math.min(1, lum * 1.25)), tint);
  return { dark, bg, fg, key, high, edge, tone, alloy };
}
const poly = (name, points, axis, colors) => ({ name, points, axis, colors });
const panels = [
  poly(
    'J return',
    [
      [-201, 33],
      [-115, 28],
      [-84, 58],
      [-84, 142],
    ],
    [-84, 101, -155, 47],
    [
      [0, 0.55, 0.92],
      [0.5, 0.43, 0.94],
      [1, 0.17, 0.86],
    ]
  ),
  poly(
    'J hook',
    [
      [-84, 58],
      [-26, 12],
      [37, 46],
      [-84, 142],
    ],
    [-65, 108, 11, 42],
    [
      [0, 0.88, 0.8],
      [0.7, 0.68, 0.93],
      [1, 0.35, 0.66],
    ]
  ),
  poly(
    'H spine',
    [
      [157, -91],
      [220, -127],
      [220, 104],
      [157, 68],
    ],
    [175, -110, 200, 90],
    [
      [0, 0.95, 0.25],
      [0.32, 0.74, 0.76],
      [0.56, 0.22, 0.9],
      [0.785, 0.46, 0.92],
      [1, 0.79, 0.77],
    ]
  ),
  poly(
    'H fold',
    [
      [37, -54],
      [106, -10],
      [106, 53],
      [37, 9],
    ],
    [37, -24, 104, -8],
    [
      [0, 0.29, 0.44],
      [0.41, 0.43, 0.88],
      [1, 0.71, 0.94],
    ]
  ),
  poly(
    'H front',
    [
      [106, -10],
      [220, -81],
      [220, -18],
      [106, 53],
    ],
    [110, 48, 197, -64],
    [
      [0, 0.91, 0.41],
      [0.57, 0.79, 0.28],
      [1, 1, 0.04],
    ]
  ),
  poly(
    'J upright',
    [
      [-26, -91],
      [37, -127],
      [37, 46],
      [-26, 95.98],
    ],
    [-5, -111, 27, 75],
    [
      [0, 0.99, 0.05],
      [0.37, 0.93, 0.11],
      [0.76, 0.81, 0.27],
      [1, 0.53, 0.71],
    ]
  ),
  poly(
    'L front',
    [
      [-220, -91],
      [-157, -127],
      [-157, 1],
      [-220, 63],
    ],
    [-184, -119, -209, 50],
    [
      [0, 0.99, 0.04],
      [0.49, 0.93, 0.12],
      [1, 0.61, 0.45],
    ]
  ),
  poly(
    'L foot',
    [
      [-220, 63],
      [-157, 1],
      [-60, 1],
      [-104, 63],
    ],
    [-197, 47, -85, 14],
    [
      [0, 0.39, 0.75],
      [0.6, 0.84, 0.47],
      [1, 1, 0.04],
    ]
  ),
];

// One continuous, clockwise silhouette. It defines the side walls, front
// bevel and cast shadow, so the recesses between the initials stay open.
const contour = [
  [-220, 63],
  [-220, -91],
  [-157, -127],
  [-157, 1],
  [-60, 1],
  [-93.5, 48.8],
  [-84, 58],
  [-26, 12],
  [-26, -91],
  [37, -127],
  [37, -54],
  [106, -10],
  [157, -41.76],
  [157, -91],
  [220, -127],
  [220, 104],
  [157, 68],
  [157, 21.24],
  [106, 53],
  [37, 9],
  [37, 46],
  [-84, 142],
  [-168.8, 63],
];
const crown = [
  [0, 0.41, 0.84],
  [0.2, 0.68, 0.75],
  [0.34, 0.96, 0.12],
  [0.385, 0.84, 0.28],
  [0.65, 0.61, 0.73],
  [1, 0.32, 0.86],
];
const wall = [
  [0, 0.08, 0.73],
  [0.2, 0.22, 0.85],
  [0.56, 0.13, 0.74],
  [0.83, 0.47, 0.69],
  [1, 0.24, 0.67],
];
const underside = [
  [0, 0.28, 0.76],
  [0.6, 0.06, 0.48],
  [1, 0.18, 0.83],
];

// Project two parallel sections through a perspective camera. Only the
// entrance and pointer input change this geometry; the resting mesh is reused.
function model(yaw = 0, pitch = 0, lift = 1) {
  const y = ((18 * lift + yaw) * Math.PI) / 180;
  const x = ((-15 * lift + pitch) * Math.PI) / 180;
  const sy = Math.sin(y),
    cy = Math.cos(y),
    sx = Math.sin(x),
    cx = Math.cos(x);
  const depth = 43 * lift;
  function project([u, v], z) {
    const d = z * cy - u * sy;
    const k = 1160 / (1160 - v * sx - d * cx);
    return [(u * cy + z * sy) * k + 7 * lift, (v * cx - d * sx) * k - 5 * lift];
  }
  const front = (point) => project(point, depth);
  const outline = contour.map(front);
  const rear = contour.map((point) => project(point, -depth));
  const sides = outline.map((a, i) => {
    const j = (i + 1) % outline.length;
    const b = outline[j],
      c = rear[j],
      d = rear[i];
    const dx = b[0] - a[0],
      dy = b[1] - a[1];
    // Hide back-facing walls, including those inside concave corners.
    const visible = dx * (d[1] - a[1]) < dy * (d[0] - a[0]);
    const rise = contour[j][1] - contour[i][1];
    const stops = contour[j][0] - contour[i][0] > Math.abs(rise) ? crown : rise < 0 ? wall : underside;
    // Slide the reflected strip light across the metal as the view changes.
    const highlight = stops === crown ? 0.14 + (a[0] + b[0]) / 2200 - yaw / 60 : pitch / 72;
    const ox = highlight * dx;
    const oy = highlight * dy;
    return poly('cut', visible ? [a, b, c, d] : [], [a[0] + ox, a[1] + oy, b[0] + ox, b[1] + oy], stops);
  });
  const planes = panels.map(({ name, points, axis, colors }) => {
    const [x1, y1, x2, y2] = axis;
    return poly(name, points.map(front), [...front([x1, y1]), ...front([x2, y2])], colors);
  });
  return { sides, planes, outline };
}
const resting = model();
export { clamp, mix, rgb, palette, model, resting };
