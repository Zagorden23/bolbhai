import zlib from 'node:zlib';

// The pictures of the “I’m not a robot” puzzle: small 3D scenes, drawn new for every puzzle with other colours, sizes
// and angles. This code is public, so a fixed set of pictures would come with its answers.

const TILE = 120; // pixels; a sheet is three by three tiles
const N = TILE * 2; // two samples per pixel in each direction make smooth edges

const rnd = (from, to) => from + Math.random() * (to - from);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

/* ------------------------------------------------------------------ */
/* Shapes: lists of triangles [a, b, c, colour]. x is right, y is up,  */
/* z comes towards the viewer, and the ground is at y = 0.             */
/* ------------------------------------------------------------------ */

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => {
  const length = Math.hypot(...a) || 1;
  return a.map((n) => n / length);
};

const face = (points, colour) => points.slice(2).map((p, i) => [points[0], points[i + 1], p, colour]);

/** A box around its middle. `top` makes its upper side larger or smaller. */
function box(x, y, z, w, h, d, colour, top = 1) {
  const [a, b, c, e, f, g, i, j] = [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]].map(([sx, sy, sz]) => {
    const size = (sy > 0 ? top : 1) / 2;
    return [x + sx * w * size, y + (sy * h) / 2, z + sz * d * size];
  });
  return [[a, b, c, e], [f, g, i, j], [a, b, g, f], [e, c, i, j], [a, e, j, f], [b, c, i, g]].flatMap((points) => face(points, colour));
}

/** A round bar between two points, or a cone when one end is thinner. */
function bar(from, to, r1, r2, colour, sides = 14) {
  const axis = unit(sub(to, from));
  const u = unit(cross(axis, Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  const v = cross(axis, u);
  const circle = (middle, r) =>
    Array.from({ length: sides }, (_, i) => {
      const t = (2 * Math.PI * i) / sides;
      return middle.map((m, k) => m + r * (Math.cos(t) * u[k] + Math.sin(t) * v[k]));
    });
  const [a, b] = [circle(from, r1), circle(to, r2)];
  return [...a.flatMap((p, i) => face([p, a[(i + 1) % sides], b[(i + 1) % sides], b[i]], colour)), ...face(a, colour), ...face(b, colour)];
}

/** An egg, or its upper part when `to` is below 1. Several colours make stripes. */
function ball(x, y, z, rx, ry, rz, colours, to = 1) {
  const [sides, rows] = rx < 0.25 ? [8, 5] : [16, 9];
  const list = [colours].flat();
  const corners = Array.from({ length: sides * (rows + 1) }, (_, k) => {
    const [t, a] = [(2 * Math.PI * (k % sides)) / sides, (Math.PI * to * Math.floor(k / sides)) / rows];
    return [x + rx * Math.sin(a) * Math.cos(t), y + ry * Math.cos(a), z + rz * Math.sin(a) * Math.sin(t)];
  });
  return Array.from({ length: sides * rows }, (_, k) => {
    const next = k % sides === sides - 1 ? k + 1 - sides : k + 1;
    return face([corners[k], corners[next], corners[next + sides], corners[k + sides]], list[(k % sides) % list.length]);
  }).flat();
}

/** A standing ring, or a `part` of it from `start` (in turns). */
function ring(x, y, z, radius, r, colour, start = 0, part = 1) {
  const steps = 16;
  const at = (i) => {
    const t = 2 * Math.PI * (start + (part * i) / steps);
    return [x + radius * Math.cos(t), y + radius * Math.sin(t), z];
  };
  return Array.from({ length: steps }, (_, i) => bar(at(i), at(i + 1), r, r, colour, 6)).flat();
}

/* ------------------------------------------------------------------ */
/* The things to look for                                              */
/* ------------------------------------------------------------------ */

const PAINT = [0xd8433b, 0x2f7fc4, 0xf0a51e, 0x2f9e5b, 0x8a4bb0, 0xe8743b, 0x17a096, 0xe9e4da];
const [DARK, STEEL, GLASS, WOOD, WHITE] = [0x2a2a30, 0xc6cad2, 0xa6d8f0, 0x8f5d37, 0xf7f5f0];

const both = (part) => [1, -1].flatMap(part);
const wheels = (xs, z, r) => xs.flatMap((x) => both((s) => [...bar([x, r, s * (z - 0.14)], [x, r, s * z], r, r, DARK), ...bar([x, r, s * z], [x, r, s * (z + 0.02)], r * 0.55, r * 0.55, STEEL, 10)]));

// `turn` is how far a thing may be turned away from its best side.
const THINGS = {
  cars: { place: 'road', turn: 0.85, build: (c) => [
    box(0, 0.55, 0, 2.5, 0.46, 1.1, c),
    box(-0.12, 1.0, 0, 1.6, 0.46, 1.0, GLASS, 0.76),
    box(-0.12, 1.25, 0, 1.24, 0.07, 0.78, c),
    box(-0.12, 1.0, 0, 0.1, 0.48, 1.04, c, 0.76),
    both((s) => [...box(1.25, 0.6, s * 0.36, 0.05, 0.16, 0.24, 0xfff0a8), ...box(-1.25, 0.62, s * 0.38, 0.05, 0.14, 0.2, 0xb3201a)]),
    wheels([-0.8, 0.8], 0.57, 0.3),
  ] },
  buses: { place: 'road', turn: 0.75, build: (c) => [
    box(0, 1.08, 0, 2.9, 1.5, 1.05, c),
    box(0, 0.72, 0, 2.92, 0.09, 1.07, WHITE),
    [-1.1, -0.55, 0, 0.55, 1.1].map((x) => box(x, 1.36, 0, 0.44, 0.52, 1.08, GLASS)).flat(),
    box(1.45, 1.3, 0, 0.03, 0.66, 0.86, GLASS),
    both((s) => box(1.46, 0.62, s * 0.36, 0.04, 0.14, 0.2, 0xfff0a8)),
    wheels([-0.9, 0.9], 0.55, 0.3),
  ] },
  bicycles: { place: 'road', turn: 0.6, build: (c) => {
    const [back, front, pedal, seat, head] = [[-0.75, 0.5, 0], [0.78, 0.5, 0], [-0.08, 0.46, 0], [-0.28, 1.12, 0], [0.55, 1.14, 0]];
    const tube = (a, b, r = 0.05) => bar(a, b, r, r, c, 8);
    return [
      both((s) => [...ring(s > 0 ? front[0] : back[0], 0.5, 0, 0.47, 0.05, DARK), ...[0, 1, 2].flatMap((k) => {
        const [x, t] = [s > 0 ? front[0] : back[0], (Math.PI * k) / 3];
        return bar([x - 0.45 * Math.cos(t), 0.5 - 0.45 * Math.sin(t), 0], [x + 0.45 * Math.cos(t), 0.5 + 0.45 * Math.sin(t), 0], 0.014, 0.014, STEEL, 4);
      })]),
      tube(back, pedal), tube(back, seat, 0.04), tube(pedal, seat), tube(pedal, head), tube(seat, head), tube(head, front),
      tube(head, [0.48, 1.36, 0]), bar([0.48, 1.36, -0.32], [0.48, 1.36, 0.32], 0.045, 0.045, DARK, 8),
      box(-0.33, 1.22, 0, 0.42, 0.1, 0.2, DARK), bar([-0.08, 0.46, -0.05], [-0.08, 0.46, 0.05], 0.14, 0.14, STEEL),
    ];
  } },
  boats: { place: 'water', turn: 0.7, build: (c) => [
    box(0, 0.24, 0, 1.5, 0.5, 0.44, c, 1.5),
    box(0, 0.5, 0, 2.2, 0.05, 0.6, WOOD),
    bar([0.05, 0.5, 0], [0.05, 2.5, 0], 0.04, 0.03, WOOD, 8),
    face([[0.14, 0.72, 0.02], [0.14, 2.4, 0.02], [1.12, 0.72, 0.16]], WHITE),
    face([[-0.04, 0.72, 0.02], [-0.04, 2.15, 0.02], [-0.92, 0.72, 0.14]], pick(PAINT)),
    face([[0.05, 2.5, 0], [0.05, 2.32, 0], [0.4, 2.41, 0]], 0xd8433b),
  ] },
  planes: { place: 'air', turn: 0.8, tilt: [0.5, 0.95], build: (c) => [
    bar([-1.0, 1, 0], [0.95, 1, 0], 0.25, 0.27, WHITE),
    ball(0.95, 1, 0, 0.45, 0.27, 0.27, WHITE),
    bar([-1.65, 1.14, 0], [-1.0, 1, 0], 0.07, 0.25, WHITE),
    both((s) => face([[0.42, 0.95, s * 0.2], [-0.2, 0.95, s * 0.2], [-0.62, 1.02, s * 1.6], [-0.34, 1.02, s * 1.6]], c)),
    both((s) => face([[-1.2, 1.12, s * 0.05], [-1.55, 1.14, s * 0.05], [-1.75, 1.16, s * 0.6], [-1.55, 1.16, s * 0.6]], c)),
    face([[-1.12, 1.15, 0], [-1.58, 1.15, 0], [-1.82, 1.8, 0], [-1.56, 1.8, 0]], c),
    both((s) => bar([-0.1, 0.82, s * 0.62], [0.34, 0.82, s * 0.62], 0.11, 0.13, STEEL, 10)),
    both((s) => [-0.6, -0.3, 0, 0.3, 0.6].flatMap((x) => box(x, 1.08, s * 0.25, 0.12, 0.11, 0.03, DARK))),
    both((s) => box(1.12, 1.11, s * 0.17, 0.16, 0.1, 0.12, DARK)),
  ] },
  trees: { place: 'grass', turn: 3, build: () => {
    const leaf = pick([0x3f9142, 0x2f7d4a, 0x6fa53a, 0xd98324]);
    return Math.random() < 0.5
      ? [bar([0, 0, 0], [0, 0.6, 0], 0.16, 0.14, WOOD), [0, 1, 2].flatMap((k) => bar([0, 0.5 + k * 0.52, 0], [0, 1.45 + k * 0.5, 0], 0.88 - k * 0.22, 0.03, leaf, 12))]
      : [bar([0, 0, 0], [0, 1.1, 0], 0.17, 0.11, WOOD), ball(0, 1.75, 0, 0.72, 0.66, 0.72, leaf), ball(-0.52, 1.42, 0.12, 0.46, 0.42, 0.46, leaf), ball(0.54, 1.46, -0.08, 0.48, 0.44, 0.48, leaf)];
  } },
  houses: { place: 'grass', turn: 0.65, build: (c) => {
    const wall = pick([0xf3e3c3, 0xf7f5f0, 0xe9c9a6, 0xcfe0e8]);
    const [l, r, y, top] = [-1.12, 1.12, 1.16, 1.95];
    return [
      box(0, 0.6, 0, 2, 1.2, 1.4, wall),
      both((s) => face([[s, 1.2, 0.7], [s, 1.2, -0.7], [s, 1.88, 0]], wall)),
      both((s) => face([[l, y - 0.08, s * 0.86], [r, y - 0.08, s * 0.86], [r, top, 0], [l, top, 0]], c)),
      box(0.55, 1.85, -0.3, 0.22, 0.62, 0.22, 0xa3523c),
      box(-0.42, 0.42, 0.71, 0.4, 0.84, 0.04, WOOD),
      box(0.42, 0.68, 0.71, 0.56, 0.5, 0.04, WHITE),
      box(0.42, 0.68, 0.73, 0.44, 0.38, 0.04, GLASS),
      both((s) => box(s * 1.01, 0.68, 0, 0.03, 0.42, 0.44, GLASS)),
    ];
  } },
  umbrellas: { place: 'room', turn: 3, build: (c) => [
    ball(0, 1.3, 0, 1.15, 0.85, 1.15, [c, c, 0xf2e2b8, 0xf2e2b8], 0.5),
    bar([0, 0.3, 0], [0, 2.3, 0], 0.04, 0.03, WOOD, 8),
    ring(0.16, 0.3, 0, 0.16, 0.05, WOOD, 0.5, 0.5),
  ] },
  cups: { place: 'room', turn: 0.9, tilt: [0.25, 0.55], build: (c) => [
    bar([0, 0, 0], [0, 0.08, 0], 0.62, 0.98, WHITE, 22),
    bar([0, 0.08, 0], [0, 1.12, 0], 0.46, 0.62, c, 22),
    bar([0, 1.12, 0], [0, 1.13, 0], 0.55, 0.55, 0x4a2a18, 22),
    ring(0.66, 0.64, 0, 0.29, 0.075, c),
  ] },
  'traffic lights': { place: 'road', turn: 0.6, build: () => {
    const on = Math.floor(Math.random() * 3);
    return [
      bar([0, 0, 0], [0, 1, 0], 0.09, 0.09, 0x6d7178),
      box(0, 1.75, 0, 0.78, 1.8, 0.42, DARK),
      [[2.3, 0xff3b30, 0x5e1a16], [1.75, 0xffc400, 0x5c4a10], [1.2, 0x2fd158, 0x14491f]].flatMap(([y, bright, dim], i) => [
        ...ball(0, y, 0.2, 0.22, 0.22, 0.12, i === on ? bright : dim),
        ...box(0, y + 0.25, 0.34, 0.5, 0.05, 0.3, 0x4a4a54),
      ]),
    ];
  } },
  chairs: { place: 'room', turn: 0.9, build: (c) => [
    box(0, 0.95, 0, 1.1, 0.13, 1.05, c),
    both((s) => [...box(s * 0.46, 0.46, 0.44, 0.12, 0.92, 0.12, WOOD), ...box(s * 0.46, 1.12, -0.46, 0.12, 2.24, 0.12, WOOD)]),
    box(0, 2.05, -0.46, 0.84, 0.3, 0.08, c),
    box(0, 1.55, -0.46, 0.84, 0.22, 0.08, c),
  ] },
  snowmen: { place: 'snow', turn: 0.7, build: (c) => [
    ball(0, 0.58, 0, 0.66, 0.62, 0.66, WHITE), ball(0, 1.38, 0, 0.47, 0.45, 0.47, WHITE), ball(0, 2.02, 0, 0.34, 0.33, 0.34, WHITE),
    bar([0, 2.24, 0], [0, 2.3, 0], 0.46, 0.46, DARK), bar([0, 2.3, 0], [0, 2.74, 0], 0.29, 0.29, DARK),
    bar([0, 2, 0.3], [0.05, 1.96, 0.72], 0.075, 0.01, 0xf08a24, 8),
    both((s) => [...ball(s * 0.13, 2.1, 0.3, 0.05, 0.05, 0.05, DARK), ...bar([s * 0.4, 1.45, 0], [s * 1.1, 1.85, 0.1], 0.035, 0.025, WOOD, 6)]),
    bar([0, 1.68, 0], [0, 1.82, 0], 0.39, 0.36, c),
    [1.52, 1.3].flatMap((y) => ball(0, y, 0.45, 0.05, 0.05, 0.05, DARK)),
  ] },
  'ice creams': { place: 'room', turn: 3, build: () => {
    const [a, b] = pick([[0xf49ac1, 0xfaf0d2], [0x7a4a2c, 0xf49ac1], [0xa8e0c0, 0x7a4a2c], [0xfaf0d2, 0xa8e0c0]]);
    return [
      bar([0, 0, 0], [0, 1.25, 0], 0.03, 0.5, 0xd9a05b, 12), bar([0, 1.2, 0], [0, 1.32, 0], 0.53, 0.55, 0xc4853f, 16),
      ball(0, 1.6, 0, 0.56, 0.5, 0.56, a), ball(0, 2.2, 0, 0.44, 0.42, 0.44, b), ball(0, 2.68, 0, 0.12, 0.12, 0.12, 0xd8232a),
    ];
  } },
  mushrooms: { place: 'grass', turn: 3, build: () => {
    const cap = pick([0xd8322b, 0xc9702c, 0xb8433a]);
    return [
      bar([0, 0, 0], [0, 1, 0], 0.36, 0.27, 0xf3e8d2), bar([0, 0.94, 0], [0, 0.98, 0], 1.0, 1.0, 0xe9d8b8, 18), ball(0, 0.96, 0, 1.02, 0.85, 1.02, cap, 0.5),
      [[0, 0.02], [0.17, 0.5], [0.42, 0.62], [0.67, 0.48], [0.9, 0.7], [0.3, 0.9], [0.56, 0.92], [0.04, 0.92], [0.79, 0.95]].flatMap(([t, a]) => {
        const [turn, down] = [2 * Math.PI * t, (Math.PI / 2) * a];
        return ball(1.0 * Math.sin(down) * Math.cos(turn), 0.96 + 0.83 * Math.cos(down), 1.0 * Math.sin(down) * Math.sin(turn), 0.13, 0.1, 0.13, WHITE);
      }),
    ];
  } },
  fish: { place: 'sea', turn: 0.6, build: (c) => [
    ball(0.1, 1, 0, 0.95, 0.52, 0.3, c),
    face([[-0.7, 1, 0], [-1.45, 1.55, 0], [-1.25, 1, 0], [-1.45, 0.45, 0]], pick(PAINT)),
    face([[0.45, 1.45, 0], [-0.4, 1.4, 0], [-0.3, 1.82, 0]], WHITE), face([[0.2, 0.55, 0], [-0.3, 0.6, 0], [-0.3, 0.25, 0]], WHITE),
    both((s) => [...ball(0.62, 1.14, s * 0.2, 0.12, 0.12, 0.08, WHITE), ...ball(0.66, 1.15, s * 0.26, 0.06, 0.06, 0.05, DARK)]),
    both((s) => face([[0.15, 0.95, s * 0.3], [-0.3, 1.1, s * 0.42], [-0.3, 0.78, s * 0.42]], WHITE)),
  ] },
  rockets: { place: 'space', turn: 3, build: (c) => [
    bar([0, 0.7, 0], [0, 1.9, 0], 0.4, 0.4, WHITE, 16), bar([0, 1.9, 0], [0, 2.75, 0], 0.4, 0.02, c, 16), bar([0, 0.55, 0], [0, 0.7, 0], 0.28, 0.4, DARK, 16),
    [0, 1, 2, 3].flatMap((k) => {
      const [x, z] = [Math.cos((Math.PI * k) / 2 + 0.5), Math.sin((Math.PI * k) / 2 + 0.5)];
      return face([[x * 0.38, 1.25, z * 0.38], [x * 0.38, 0.62, z * 0.38], [x * 0.92, 0.3, z * 0.92], [x * 0.88, 0.75, z * 0.88]], c);
    }),
    [0, 1, 2].flatMap((k) => ball(0.38 * Math.cos(k * 2.1 + 0.4), 1.55, 0.38 * Math.sin(k * 2.1 + 0.4), 0.17, 0.17, 0.17, GLASS)),
    bar([0, 0.55, 0], [0, -0.35, 0], 0.24, 0.01, 0xffa21f, 12),
  ] },
  ducks: { place: 'water', turn: 0.8, build: () => {
    const yellow = pick([0xf9cf2d, 0xf7b92b, 0xfbe07a]);
    return [
      ball(0, 0.55, 0, 0.95, 0.56, 0.66, yellow), ball(0.5, 1.4, 0, 0.48, 0.46, 0.46, yellow), bar([-0.6, 0.75, 0], [-1.15, 1.15, 0], 0.32, 0.03, yellow),
      bar([0.88, 1.34, 0], [1.28, 1.28, 0], 0.17, 0.09, 0xf0761f, 10),
      both((s) => [...ball(0.68, 1.55, s * 0.36, 0.08, 0.1, 0.08, DARK), ...ball(-0.15, 0.72, s * 0.52, 0.5, 0.3, 0.2, yellow)]),
    ];
  } },
};
export const NAMES = Object.keys(THINGS);

/* ------------------------------------------------------------------ */
/* Drawing                                                             */
/* ------------------------------------------------------------------ */

const DAY = [[0x6db7e8, 0xd9eef7], [0x8fc3dd, 0xf4e6cf], [0xf2a65a, 0xfbe3b9], [0x7a86c9, 0xf3c3c0]];
// Colours from the top to the horizon, and from there to the bottom.
const PLACES = {
  road: () => [pick(DAY), pick([[0x8a8d94, 0x5b5e66], [0xa59a8c, 0x6f675d]])],
  grass: () => [pick(DAY), pick([[0x9ccc65, 0x4f8a3c], [0xb9c767, 0x7d8f3e]])],
  water: () => [pick(DAY), pick([[0x7cc4dc, 0x1f6f9c], [0x74cdbd, 0x1d7f83]])],
  snow: () => [pick([[0x7fb2dc, 0xdcebf5], [0x5b6fae, 0xd8c8e0]]), [0xf4f8fc, 0xc3d3e4]],
  room: () => [pick([[0xc9b29b, 0xe9dac6], [0x7f9aa3, 0xc9dadd], [0xb5838d, 0xefd3cf], [0x6d6875, 0xb8adc4]]), pick([[0xa9794f, 0x7a5233], [0xd8c3a5, 0xa88f6c]])],
  air: () => [pick(DAY), null],
  sea: () => [pick([[0x3fb0c9, 0x14587f], [0x4c8fd0, 0x1b3a73]]), null],
  space: () => [pick([[0x1a1c3d, 0x4b3a78], [0x0f2438, 0x2f6480], [0x6db7e8, 0xd9eef7]]), null],
};

const split = (colour) => [colour >> 16, (colour >> 8) & 255, colour & 255];
const mix = (a, b, t) => split(a).map((n, i) => n + (split(b)[i] - n) * t);
const pack = (rgb, light = 1) => rgb.reduce((sum, n) => (sum << 8) | Math.max(0, Math.min(255, Math.round(n * light))), 0);

/** Fills a triangle where nothing nearer was drawn before. Without a `depth` it only darkens what is there. */
function fill(pixels, [ax, ay, az], [bx, by, bz], [cx, cy, cz], colour, depth) {
  const whole = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
  if (Math.abs(whole) < 1e-9) return;
  const [stepA, stepB] = [(by - cy) / whole, (cy - ay) / whole];
  const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5));
  const x1 = Math.min(N - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
  const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5));
  const y1 = Math.min(N - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
  for (let y = y0; y <= y1; y += 1) {
    let a = stepA * (x0 + 0.5 - cx) + ((cx - bx) / whole) * (y + 0.5 - cy);
    let b = stepB * (x0 + 0.5 - cx) + ((ax - cx) / whole) * (y + 0.5 - cy);
    let entered = false;
    for (let x = x0; x <= x1; x += 1) {
      if (a >= 0 && b >= 0 && a + b <= 1) {
        entered = true;
        const i = y * N + x;
        const z = a * az + b * bz + (1 - a - b) * cz;
        if (!depth) pixels[i] -= (pixels[i] >> 3) & 0x1f1f1f;
        else if (z > depth[i]) {
          depth[i] = z;
          pixels[i] = colour;
        }
      } else if (entered) break;
      a += stepA;
      b += stepB;
    }
  }
}

/** One thing in its place, as N × N samples. */
function scene(name) {
  const { place, turn, tilt = [0.12, 0.42], build } = THINGS[name];
  const parts = build(pick(PAINT)).flat();
  const [yaw, pitch, mirror] = [rnd(-turn, turn), rnd(...tilt), pick([1, -1])];
  const [cosY, sinY, cosP, sinP] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  const view = ([x0, y0, z0]) => {
    const x = x0 * mirror * cosY + z0 * sinY;
    const z = z0 * cosY - x0 * mirror * sinY;
    const near = (y0 - 1) * sinP + z * cosP;
    const size = 7 / (7 - near);
    return [x * size, (z * sinP - (y0 - 1) * cosP) * size, near];
  };
  // Its size on the picture and, for the shadow, on the ground.
  let [left, right, top, bottom, wide, deep] = [Infinity, -Infinity, Infinity, -Infinity, 0, 0];
  const seen = new Map(); // corner → where it is seen; most corners belong to several triangles
  for (const part of parts) {
    for (let k = 0; k < 3; k += 1) {
      const corner = part[k];
      if (seen.has(corner)) continue;
      const at = view(corner);
      seen.set(corner, at);
      left = Math.min(left, at[0]);
      right = Math.max(right, at[0]);
      top = Math.min(top, at[1]);
      bottom = Math.max(bottom, at[1]);
      if (corner[1] < 0.7) {
        wide = Math.max(wide, Math.abs(corner[0]));
        deep = Math.max(deep, Math.abs(corner[2]));
      }
    }
  }
  const scale = (N * rnd(0.68, 0.84)) / Math.max(right - left, bottom - top);
  const [dx, dy] = [N * rnd(0.46, 0.54) - (scale * (left + right)) / 2, N * rnd(0.5, 0.55) - (scale * (top + bottom)) / 2];
  const put = ([x, y, z]) => [x * scale + dx, y * scale + dy, z];
  for (const [corner, at] of seen) seen.set(corner, put(at));

  const [sky, ground] = PLACES[place]();
  const horizon = ground ? N * rnd(0.42, 0.6) : N;
  const pixels = new Uint32Array(N * N);
  for (let y = 0; y < N; y += 1) {
    const colour = y < horizon ? pack(mix(...sky, y / horizon)) : pack(mix(...ground, (y - horizon) / (N - horizon)));
    pixels.fill(colour, y * N, (y + 1) * N);
  }
  if (ground) {
    // The shadow: three flat ovals on the ground, one in the other.
    for (const size of [1.25, 1.1, 0.95]) {
      const oval = Array.from({ length: 20 }, (_, i) => put(view([wide * size * Math.cos((Math.PI * i) / 10), 0, deep * size * Math.sin((Math.PI * i) / 10)])));
      for (const [a, b, c] of face(oval)) fill(pixels, a, b, c);
    }
  }

  const depth = new Float32Array(N * N).fill(-Infinity);
  const light = unit([rnd(-0.7, 0.7), 0.9, 0.75]);
  for (const part of parts) {
    const [a, b, c] = [seen.get(part[0]), seen.get(part[1]), seen.get(part[2])];
    const [ux, uy, uz, vx, vy, vz] = [b[0] - a[0], b[1] - a[1], (b[2] - a[2]) * scale, c[0] - a[0], c[1] - a[1], (c[2] - a[2]) * scale];
    const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(nx, ny, nz) * (nz < 0 ? -1 : 1) || 1; // the side that we see
    const shine = (nx * light[0] - ny * light[1] + nz * light[2]) / length; // a picture's y goes down
    fill(pixels, a, b, c, pack(split(part[3]), 0.56 + 0.52 * Math.max(0, shine)), depth);
  }
  return pixels;
}

function png(rgb, size) {
  const line = size * 3;
  const rows = Buffer.alloc(size * (line + 1));
  for (let y = 0; y < size; y += 1) {
    rows[y * (line + 1)] = 2; // each row is stored as the difference to the one above, which packs well
    for (let x = 0; x < line; x += 1) rows[y * (line + 1) + 1 + x] = rgb[y * line + x] - (y ? rgb[(y - 1) * line + x] : 0);
  }
  const chunk = (type, data) => {
    const [head, body, sum] = [Buffer.alloc(4), Buffer.concat([Buffer.from(type), data]), Buffer.alloc(4)];
    head.writeUInt32BE(data.length);
    sum.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([head, body, sum]);
  };
  const header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 2, 0, 0, 0]); // 8 bits each for red, green and blue
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows, { level: 4 })), chunk('IEND', Buffer.alloc(0))]);
}

/** One PNG with nine pictures, three in a row. */
export function drawSheet(names) {
  const size = TILE * 3;
  const rgb = Buffer.alloc(size * size * 3);
  names.forEach((name, tile) => {
    const pixels = scene(name);
    for (let y = 0; y < TILE; y += 1) {
      for (let x = 0; x < TILE; x += 1) {
        const at = ((Math.floor(tile / 3) * TILE + y) * size + (tile % 3) * TILE + x) * 3;
        const a = (y * N + x) * 2;
        const b = a + N;
        // Red and blue are added up in one number, green in another.
        const redBlue = (pixels[a] & 0xff00ff) + (pixels[a + 1] & 0xff00ff) + (pixels[b] & 0xff00ff) + (pixels[b + 1] & 0xff00ff);
        const green = (pixels[a] & 0xff00) + (pixels[a + 1] & 0xff00) + (pixels[b] & 0xff00) + (pixels[b + 1] & 0xff00);
        rgb[at] = redBlue >> 18;
        rgb[at + 1] = green >> 10;
        rgb[at + 2] = (redBlue >> 2) & 255;
      }
    }
  });
  return png(rgb, size);
}
