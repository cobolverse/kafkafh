// Every part of the drawing is a grid that knows two shapes: what it is in the
// tape drive (a) and what it is in the beetle (b).  Same vertices, same source
// code on its surface; the vertex shader goes from one to the other.
//
// A grid is wrapped round its part: u runs round it, v from one end to the
// other.  Units are the same for both animals: the drive is 6.2 tall.
import { TAU, clamp, mix, smooth, spline, add, sub, mul, mad, dot, cross, norm, len } from './math.js';

// ---- cross-sections -------------------------------------------------------
// u = 0 is the middle of the far side (-y), then -x, the near side (+y), +x.
// Corners get a fixed share of the grid so that small radii stay round.
const CORNER = 0.07;
function roundRect(u, hw, hh, r) {
  r = Math.min(r, hw, hh);
  const q = (((u + 0.125) % 1) + 1) % 1 * 4, side = Math.floor(q), f = q - side; // side 0 = far
  const c = CORNER * 2, pts = [[hw, -hh], [-hw, -hh], [-hw, hh], [hw, hh]];
  const A = pts[side], B = pts[(side + 1) % 4];
  const d = norm([B[0] - A[0], B[1] - A[1], 0]), L = Math.hypot(B[0] - A[0], B[1] - A[1]);
  const inn = side === 0 ? [0, 1] : side === 1 ? [1, 0] : side === 2 ? [0, -1] : [-1, 0];
  if (f < c || f > 1 - c) { // half of the corner arc at either end of the side
    const t = f < c ? (c - f) / c : (f - 1 + c) / c, an = (t * Math.PI) / 4, sg = f < c ? -1 : 1;
    const base = f < c ? r : L - r;
    const along = base + sg * r * Math.sin(an), depth = r * (1 - Math.cos(an));
    return [A[0] + d[0] * along + inn[0] * depth, A[1] + d[1] * along + inn[1] * depth];
  }
  const along = mix(r, L - r, (f - c) / (1 - 2 * c));
  return [A[0] + d[0] * along, A[1] + d[1] * along];
}
const sp = (x, p) => Math.sign(x) * Math.abs(x) ** p;
const oval = (u, a, b, n = 2) => [-a * sp(Math.sin(TAU * u), 2 / n), -b * sp(Math.cos(TAU * u), 2 / n)];

// ---- solids -----------------------------------------------------------------
// Box around a vertical axis; v goes down, so writing on it stands upright.
export function box(x0, x1, y0, y1, z0, z1, r = 0.05) {
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, hw = (x1 - x0) / 2, hh = (z1 - z0) / 2;
  const e = Math.min(r * 0.5, (y1 - y0) / 4);
  return (u, v, i, j, nu, nv) => {
    let s = 1, y;
    if (j === 0) { s = 0; y = y1; } else if (j === nv) { s = 0; y = y0; }
    else if (j === 1) { s = -1; y = y1; } else if (j === nv - 1) { s = -1; y = y0; }
    else y = mix(y1 - e, y0 + e, (j - 2) / (nv - 4));
    if (s === 0) return [cx, y, cz];
    const k = s < 0 ? e : 0, p = roundRect(u, hw - k, hh - k, Math.max(r - k, 0.004));
    return [cx + p[0], y, cz + p[1]];
  };
}
// Turned on a lathe.  prof: [[radius, height], ...]; axis unit vector.
export function lathe(o, axis, prof, e1 = null) {
  const z = norm(axis), x = e1 ? norm(e1) : norm(Math.abs(z[1]) > 0.9 ? cross([0, 0, 1], z) : cross([0, 1, 0], z)), y = cross(z, x);
  return (u, v, i, j, nu, nv) => {
    const t = v * (prof.length - 1), k = Math.min(prof.length - 2, Math.floor(t)), f = t - k;
    const r = mix(prof[k][0], prof[k + 1][0], f), h = mix(prof[k][1], prof[k + 1][1], f), a = TAU * (u + 0.25);
    // seen from the tip of the axis, u runs left to right over the top
    return add(o, add(mul(x, -r * Math.cos(a)), add(mul(y, -r * Math.sin(a)), mul(z, h))));
  };
}
// A body along the front-to-back axis: v = 0 is the front.  prof(v) gives
// { z, a, b, y, n }: position, half width, half height, centre height, squareness.
export function hull(prof) {
  return (u, v) => {
    const p = prof(v), q = oval(u, p.a, p.b, p.n ?? 2);
    return [-q[0] + (p.x ?? 0), q[1] + (p.y ?? 0), p.z];
  };
}
const round = (v, e = 0.5) => Math.max(0, 1 - Math.abs(2 * v - 1) ** (1 / e)) ** e; // 0..1..0 with round ends

// A limb: a tube along a path, with parallel-transported frames.
export function limb(path, radius, flat = 1, up = [0, 1, 0], N = 64) {
  const P = [], X = [], Y = [];
  for (let i = 0; i <= N; i++) P.push(path(i / N));
  let y = up;
  for (let i = 0; i <= N; i++) {
    const t = norm(sub(P[Math.min(N, i + 1)], P[Math.max(0, i - 1)]));
    y = norm(mad(y, t, -dot(y, t)));
    Y.push(y); X.push(norm(cross(y, t)));
  }
  return (u, v) => {
    const f = v * N, i = Math.min(N - 1, Math.floor(f)), g = f - i, r = radius(v), q = oval(u, r, r * flat);
    const c = [0, 1, 2].map((k) => mix(P[i][k], P[i + 1][k], g));
    return add(c, add(mul(X[i], q[0]), mul(Y[i], q[1])));
  };
}
// Tube bent round a closed outline (bezels and rims).
export function ring(outline, r, nrm) {
  return (u, v) => {
    const c = outline(v), d = norm(sub(outline(v + 0.002), outline(v - 0.002))), n = nrm, m = cross(d, n), a = TAU * u;
    return add(c, add(mul(m, r * Math.cos(a)), mul(n, r * Math.sin(a))));
  };
}
// The left half of the animal: mirrored, and walked the other way round so the
// writing on it is not mirrored too.
export const mirror = (f) => (u, v, i, j, nu, nv) => {
  const p = f(1 - u, v, nu - i, j, nu, nv);
  return [-p[0], p[1], p[2]];
};

// ---- the beetle ----------------------------------------------------------------
// After the rainbow stag beetle: long upturned jaws and a shell you can see
// yourself in.  Origin: middle of the body, z towards the head.
const tail = (v) => Math.sqrt(Math.max(0, 1 - clamp((v - 0.5) / 0.5) ** 2.6));
const W = (v) => 1.15 * tail(v) * smooth(-0.1, 0.05, v) * (0.9 + 0.1 * smooth(0, 0.45, v));
const elyH = (v) => 0.67 * Math.sqrt(Math.max(0, 1 - clamp((v - 0.4) / 0.6) ** 2.2)) * smooth(-0.12, 0.06, v) * (0.9 + 0.1 * smooth(0, 0.4, v));
const elytron = (u, v) => {
  const q = v < 0.04 ? 0 : 1 - (1 - (v - 0.04) / 0.96) ** 1.35, z = mix(0.58, -2.9, q), w = v === 0 ? 0 : W(q), h = v === 0 ? 0 : elyH(q);
  const inner = u < 0.1 || u > 0.9;
  const k = inner ? (u > 0.9 ? (u - 0.9) / 0.2 : (u + 0.1) / 0.2) : 1 - (u - 0.1) / 0.8; // 0 suture .. 1 side
  const ph = mix(Math.PI / 2, -0.28, k), sh = inner ? 0.94 : 1;
  const groove = inner ? 0 : 0.02 * Math.sin(Math.PI * clamp(v * 1.02)) ** 0.6 * smooth(0, 0.05, k) * smooth(1, 0.93, k)
    * (1 - Math.abs(Math.cos(Math.PI * 9 * k)) ** 0.45);
  const n = 2.25, cx = sp(Math.cos(ph), 2 / n), sy = sp(Math.sin(ph), 2 / n);
  return [0.008 + (w * sh - groove) * cx, (h * sh - groove) * sy + (inner ? -0.01 : 0) + 0.02, z + (1 - sh) * (v < 0.5 ? -0.6 : 0.6)];
};
const pronotum = hull((v) => {
  const s = round(v, 0.36);
  return { z: mix(1.82, 0.5, v), a: s * spline([0.62, 0.86, 0.99, 1.0, 0.94], v), b: s * spline([0.4, 0.52, 0.6, 0.62, 0.6], v), y: 0.03, n: 2.35 };
});
const headShape = hull((v) => {
  const s = round(v, 0.34);
  return { z: mix(2.6, 1.62, v), a: s * spline([0.5, 0.58, 0.56, 0.62], v), b: s * spline([0.2, 0.27, 0.33, 0.36], v), y: -0.02, n: 2.6 };
});
const belly = hull((v) => {
  const s = round(v, 0.3), seg = 0.022 * Math.abs(Math.sin(v * Math.PI * 9)) ** 0.4;
  return { z: mix(0.75, -2.72, v), a: s * (spline([0.8, 0.96, 1.0, 0.98, 0.88, 0.62], v) + seg), b: s * (spline([0.46, 0.5, 0.5, 0.47, 0.4, 0.3], v) + seg), y: -0.06 };
});
const JAW = [[0.2, -0.02, 2.46], [0.46, 0.02, 2.8], [0.68, 0.14, 3.2], [0.7, 0.36, 3.62], [0.52, 0.62, 4.0], [0.27, 0.84, 4.22]];
const jaw = limb((t) => spline(JAW, t), (v) => 0.185 * Math.max(0, 1 - v) ** 0.66 * smooth(-0.04, 0.06, v) + 0.0, 0.8);
const tooth = (at, dir, r) => limb((t) => mad(spline(JAW, at), dir, t), (v) => r * (1 - v) ** 0.8);
const FEELER = [[0.34, 0.1, 2.42], [0.7, 0.26, 2.72], [1.02, 0.34, 2.96], [1.2, 0.22, 3.2], [1.36, 0.08, 3.44], [1.52, 0.02, 3.62]];
const feeler = limb((t) => sub(spline(FEELER, t), FEELER[0]), (v) => {
  const beads = 0.006 * Math.abs(Math.sin(v * 24)), club = 0.07 * smooth(0.74, 0.86, v) * smooth(1.01, 0.95, v) * (0.75 + 0.25 * Math.abs(Math.sin(v * 46)));
  return (mix(0.042, 0.022, v) + beads + club) * smooth(-0.01, 0.02, v) * smooth(1.0, 0.985, v);
}, 0.8);
export const FEELER_ROOT = FEELER[0];

// Legs: hips, resting footprints and segment lengths, right side, front first.
export const LEGS = [
  { hip: [0.5, -0.34, 1.12], foot: [1.75, 0, 2.5], femur: 1.12, tibia: 1.25, toe: 0.62 },
  { hip: [0.56, -0.42, 0.22], foot: [2.3, 0, 0.35], femur: 1.2, tibia: 1.34, toe: 0.66 },
  { hip: [0.56, -0.42, -0.5], foot: [2.05, 0, -2.15], femur: 1.34, tibia: 1.5, toe: 0.74 },
];
// Segments point along +z and start at the origin.
const along = (L) => (t) => [0, 0, L * t];
const femur = (L) => limb(along(L), (v) => 0.135 * round(v, 0.42) * spline([0.75, 1.1, 1.15, 0.95, 0.72], v), 0.72);
const tibia = (L) => limb(along(L), (v) => round(v, 0.12) * spline([0.052, 0.06, 0.068, 0.08, 0.1], v), 0.7);
const tarsus = (L) => limb(along(L), (v) => {
  const k = v * 5, b = k % 1;
  return (v >= 1 ? 0 : 0.026 + 0.034 * Math.sin(Math.PI * Math.min(1, b * 1.02)) ** 0.7 * (k > 4 ? 0.7 : 1)) * smooth(-0.01, 0.01, v);
}, 0.75);
const spike = (o, d, r) => limb((t) => mad(o, d, t), (v) => r * (1 - v), 1, [0.1, 1, 0.2]);

// Hind wings, unfolded.  u is the span, v the chord.
const wing = (u, v) => {
  const x = 4.4 * u, lead = 0.35 * Math.sin(u * 2.6) - 0.25 * u * u, chord = 1.75 * Math.sin(Math.PI * clamp(0.14 + u * 0.83)) ** 0.62;
  return [0.2 + x, 0.1 * Math.sin(u * 3) + 0.05 * Math.sin(v * 9 + u * 5), 0.35 + lead - chord * v * (0.35 + 0.65 * smooth(0, 0.18, u))];
};

// ---- the tape drive --------------------------------------------------------------
export const REEL = { y: 4.42, x: 0.665, z: 0.84, r: 0.6 };
const reel = (x) => lathe([x, REEL.y, REEL.z], [0, 0, 1], [
  [0, 0.31], [0.1, 0.31], [0.15, 0.3], [0.17, 0.25], [0.18, 0.232], [0.4, 0.232], [0.585, 0.232], [0.6, 0.225], [0.6, 0.205], [0.585, 0.2], [0.35, 0.2], [0, 0.2]], [1, 0, 0]);
const eye = lathe([0.5, 0.06, 2.05], [0.86, 0.36, 0.36], [[0, 0.25], [0.09, 0.238], [0.17, 0.195], [0.225, 0.12], [0.245, 0.03], [0.235, -0.04], [0.2, -0.09], [0.12, -0.12], [0, -0.12]]);
const pack = (x, r) => lathe([x, REEL.y, REEL.z], [0, 0, 1], [[0, 0.18], [0.3, 0.18], [r - 0.01, 0.18], [r, 0.17], [r, 0.04], [0.1, 0.02], [0, 0.02]], [1, 0, 0]);
const drum = (x, y, r, z0, z1) => lathe([x, y, 0], [0, 0, 1], [[0, z1], [r * 0.5, z1], [r * 0.55, z1 - 0.02], [r * 0.9, z1 - 0.02], [r, z1 - 0.035], [r, z0], [0, z0]], [1, 0, 0]);
const rectLoop = (x0, x1, y0, y1, z, r) => (v) => {
  const p = roundRect(v, (x1 - x0) / 2, (y1 - y0) / 2, r);
  return [(x0 + x1) / 2 + p[0], (y0 + y1) / 2 + p[1], z];
};

// The tape's way through the drive: reel, vacuum column, head, column, reel.
// `l` and `r` are the bottoms of the two loops, which rise and fall.
export function tapePath(l, r) {
  const P = [];
  const arc = (cx, cy, rad, a0, a1, n) => { for (let i = 0; i <= n; i++) { const a = mix(a0, a1, i / n); P.push([cx + rad * Math.cos(a), cy + rad * Math.sin(a)]); } };
  const D = Math.PI / 180;
  arc(-REEL.x, REEL.y, 0.47, 40 * D, 222 * D, 18);
  arc(-1.07, 3.2, 0.085, 60 * D, 180 * D, 6);
  arc(-0.95, l, 0.205, 180 * D, 360 * D, 12);
  arc(-0.66, 3.2, 0.085, 180 * D, 75 * D, 5);
  arc(0, 3.06, 0.3, 105 * D, 75 * D, 5);
  arc(0.66, 3.2, 0.085, 105 * D, 0, 5);
  arc(0.95, r, 0.205, 180 * D, 360 * D, 12);
  arc(1.07, 3.2, 0.085, 0, 120 * D, 6);
  arc(REEL.x, REEL.y, 0.47, -42 * D, 140 * D, 18);
  return P;
}

// ---- the parts list -----------------------------------------------------------------
// text: which function of kafkafh.c is engraved on it
// film: optical thickness in nm of the colour-giving layer; delay: when it turns
// dir: 'u' = lines run round the part, 'v' = along it
export function parts() {
  const L = [];
  const part = (name, o) => L.push({ name, nu: 32, nv: 20, dirA: 'u', dirB: 'u', film: 300, delay: 0.5, boneA: 'still', boneB: 'body', kind: 'solid', dark: 0, ...o });
  // both sides at once: shapes are given for the right-hand side of the beetle
  const pair = (name, o) => {
    for (const s of [1, -1]) {
      const side = s > 0 ? 'R' : 'L';
      const { a, b, boneB, boneA, ...rest } = o;
      part(name + side, { ...rest, side: s, a: a(s), b: s > 0 ? b : mirror(b), boneB: boneB ? boneB + side : 'body', boneA: boneA ? boneA + side : 'still' });
    }
  };
  const flip = (f) => (s) => (s > 0 ? f : mirror(f));

  pair('elytron', { nu: 144, nv: 56, a: flip(box(0.012, 1.35, 0.3, 6.2, -1.0, 0.6, 0.09)), b: elytron, boneB: 'shell', dirB: 'v', text: 'do_read', film: 1340, stripe: 1, delay: 0.62 });
  part('pronotum', { nu: 72, nv: 36, a: box(-1.35, 1.35, 5.34, 6.2, 0.62, 0.98, 0.07), b: pronotum, text: 'do_open', film: 965, delay: 0.44 });
  part('belly', { nu: 64, nv: 60, a: box(-1.35, 1.35, 3.0, 5.27, 0.62, 0.8, 0.05), b: belly, text: 'open_input', film: 620, dark: 0.1, delay: 0.5 });
  part('head', { nu: 56, nv: 28, a: box(-0.3, 0.3, 3.28, 3.66, 0.8, 1.2, 0.06), b: headShape, boneB: 'head', text: 'parse_options', film: 1370, delay: 0.3 });
  pair('eye', { nu: 64, nv: 36, kind: 'reel', a: (s) => reel(s * REEL.x), b: eye, boneA: 'reel', boneB: 'head', text: 'topic_partitions', film: 765, delay: 0.22 });
  pair('pack', { nu: 48, nv: 14, kind: 'pack', a: (s) => pack(s * REEL.x, s > 0 ? 0.4 : 0.47), b: lathe([0.48, 0.05, 2.03], [0.86, 0.36, 0.36], [[0, 0.1], [0.1, 0.06], [0.1, 0], [0, -0.05]]), boneA: 'reel', boneB: 'head', text: 'find_part', film: 560, dark: 0.35, delay: 0.24 });
  pair('jaw', { nu: 32, nv: 56, a: flip(box(0.66, 1.24, 0.46, 3.0, 0.62, 0.78, 0.05)), b: jaw, boneB: 'jaw', dirB: 'v', text: 'deliver', film: 1130, dark: 0.22, delay: 0.14 });
  part('keel', { nu: 40, nv: 24, a: box(-0.56, 0.56, 0.46, 2.9, 0.62, 0.86, 0.05), b: hull((v) => ({ z: mix(1.6, -0.9, v), a: 0.6 * round(v, 0.4), b: 0.3 * round(v, 0.4), y: -0.32 })), text: 'create_topic', film: 610, delay: 0.56 });
  part('plinth', { nu: 40, nv: 12, a: box(-1.28, 1.28, 0.1, 0.3, -0.94, 0.9, 0.06), b: hull((v) => ({ z: mix(0.6, -0.95, v), a: 0.82 * round(v, 0.3), b: 0.2 * round(v, 0.3), y: -0.42 })), text: 'load_config_file', film: 600, dark: 0.3, delay: 0.7 });
  part('scutellum', { nu: 24, nv: 12, a: box(-1.22, -0.42, 5.82, 6.04, 0.97, 1.0, 0.02), b: hull((v) => ({ z: mix(0.62, 0.2, v), a: 0.2 * (1 - v) ** 0.7 * smooth(-0.01, 0.12, v), b: 0.05 * round(v, 0.4), y: 0.615 })), text: 'KAFKAFH', film: 1450, delay: 0.48 });
  part('bezel', { nu: 12, nv: 96, loop: 1, a: ring(rectLoop(-1.28, 1.28, 2.98, 5.24, 0.82, 0.12), 0.035, [0, 0, 1]), b: ring((v) => [0.93 * Math.sin(TAU * v), 0.0 + 0.58 * -Math.cos(TAU * v), 0.6], 0.03, [0, 0, 1]), text: 'finish', film: 1420, dark: 0.2, delay: 0.46 });
  pair('rim', { nu: 12, nv: 72, loop: 1, a: (s) => ring(rectLoop(s > 0 ? 0.66 : -1.24, s > 0 ? 1.24 : -0.66, 0.46, 2.92, 0.8, 0.08), 0.028, [0, 0, 1]), b: (u, v) => { const a = TAU * u, t = 1 - Math.abs(2 * v - 1), p = elytron(0.1, clamp(t * 0.97 + 0.015)); return [p[0] + 0.022 * Math.cos(a), p[1] + 0.022 * Math.sin(a), p[2]]; }, boneB: 'shell', text: 'set_status', film: 1440, dark: 0.2, delay: 0.6 });
  pair('feeler', { nu: 14, nv: 90, a: (s) => lathe([s * 0.36, 3.3, 0], [0, 0, 1], [[0, 1.12], [0.05, 1.12], [0.055, 1.1], [0.1, 1.1], [0.11, 1.08], [0.11, 0.8], [0, 0.8]], [1, 0, 0]), b: feeler, boneB: 'feeler', dirB: 'v', text: 'kafka_spec', film: 1240, dark: 0.3, delay: 0.1 });
  pair('toothA', { nu: 16, nv: 16, a: flip(drum(0.66, 3.2, 0.085, 0.8, 1.1)), b: tooth(0.5, [-0.34, 0.06, 0.12], 0.09), boneB: 'jaw', text: 'do_read', film: 1120, dark: 0.25, delay: 0.12 });
  pair('toothB', { nu: 16, nv: 16, a: flip(drum(1.07, 3.2, 0.085, 0.8, 1.1)), b: tooth(0.78, [-0.15, 0.02, 0.16], 0.055), boneB: 'jaw', text: 'do_read', film: 1100, dark: 0.25, delay: 0.12 });
  pair('palp', { nu: 14, nv: 20, a: flip(drum(0.2, 3.94, 0.06, 0.8, 1.0)), b: limb((t) => spline([[0.16, -0.18, 2.5], [0.24, -0.3, 2.72], [0.2, -0.42, 2.86]], t), (v) => 0.045 * round(v, 0.3)), boneB: 'head', text: 'conf_set', film: 500, dark: 0.2, delay: 0.16 });

  const post = [[1.335, 1.365, 0.6], [1.335, 1.365, -0.98], [0.0, 0.0, 0]]; // corner trims
  LEGS.forEach((g, i) => {
    const dl = 0.34 + i * 0.1;
    pair(`coxa${i}`, { nu: 20, nv: 14, a: flip(drum([0.95, 1.18, 0.26][i], [3.98, 3.75, 3.94][i], 0.045, 0.8, 0.92)), b: hull((v) => ({ z: g.hip[2] + mix(0.24, -0.24, v), x: g.hip[0], a: 0.22 * round(v), b: 0.19 * round(v), y: g.hip[1] })), text: 'starts_with_ci', film: 1290, dark: 0.15, delay: dl });
    const px = i < 2 ? post[i] : [1.36, 1.4, -0.2];
    pair(`femur${i}`, { nu: 28, nv: 30, a: flip(box(px[0], px[1] + 0.012, i < 2 ? 0.3 : 3.2, 6.16, px[2] - 0.03, px[2] + (i < 2 ? 0.05 : 0.5), 0.015)), b: femur(g.femur), boneB: `femur${i}`, dirA: 'v', dirB: 'v', text: 'do_write', film: [1190, 1205, 1220][i], delay: dl + 0.04 });
    pair(`tibia${i}`, { nu: 20, nv: 30, a: flip(box(1.345, 1.4, 1.2 + i * 0.5, 1.5 + i * 0.5, -0.62, 0.3, 0.02)), b: tibia(g.tibia), boneB: `tibia${i}`, dirB: 'v', text: 'do_close', film: [1120, 1135, 1150][i], dark: 0.08, delay: dl + 0.08 });
    pair(`tarsus${i}`, { nu: 16, nv: 50, a: flip(lathe([[1.1, 1.1, 0.4][i], 0, [0.72, -0.72, 0.72][i]], [0, 1, 0], [[0, 0.12], [0.1, 0.12], [0.11, 0.06], [0.07, 0.05], [0.07, 0.02], [0.12, 0.01], [0, 0.0]])), b: tarsus(g.toe), boneB: `tarsus${i}`, dirB: 'v', text: 'part_done', film: 1400, dark: 0.25, delay: dl + 0.12 });
    for (let k = 0; k < 2; k++) {
      pair(`claw${i}${k}`, { nu: 10, nv: 12, a: flip(box(0.14 + (i * 2 + k) * 0.19, 0.25 + (i * 2 + k) * 0.19, 5.5, 5.62, 0.97, 1.03, 0.02)), b: limb((t) => [(k ? 1 : -1) * 0.07 * Math.sin(t * 2), -0.035 * t * t, g.toe - 0.02 + 0.15 * t], (v) => 0.02 * (1 - v)), boneB: `tarsus${i}`, text: 'finish', film: 520, dark: 0.3, delay: dl + 0.16 });
    }
    for (let k = 0; k < 3; k++) {
      const t = 0.5 + k * 0.17;
      pair(`spine${i}${k}`, { nu: 10, nv: 10, a: flip(lathe([[1.22, 1.22, 0.1][i], [5.2, 3.06, 5.2][i] - k * 0, 0.8], [0, 0, 1], [[0, 0.02], [0.025, 0.02], [0.03, 0], [0, 0]])), b: spike([0, -0.05, g.tibia * t], [0, -0.16, 0.12], 0.028), boneB: `tibia${i}`, text: 'finish', film: 1000, dark: 0.3, delay: dl + 0.1 });
    }
  });
  pair('wing', { nu: 96, nv: 10, kind: 'wing', a: () => () => [0, 0, 0], b: wing, boneB: 'wing', text: 'on_delivery', film: 930, delay: 0.5, open: 1 });
  return L;
}

// ---- turning a shape into vertices ------------------------------------------------------
// Returns positions, normals and the coordinates of the writing, in units of length.
export function tessellate(f, nu, nv, dir, { loop = 0, open = 0 } = {}) {
  const n = (nu + 1) * (nv + 1), P = new Float32Array(n * 3), N = new Float32Array(n * 3), T = new Float32Array(n * 2);
  const id = (i, j) => j * (nu + 1) + i;
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) P.set(f(i / nu, j / nv, i, j, nu, nv), id(i, j) * 3);
  const g = (k) => [P[k * 3], P[k * 3 + 1], P[k * 3 + 2]];
  const acc = (k, v) => { N[k * 3] += v[0]; N[k * 3 + 1] += v[1]; N[k * 3 + 2] += v[2]; };
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = id(i, j), b = id(i + 1, j), c = id(i, j + 1), d = id(i + 1, j + 1);
    const nrm = cross(sub(g(c), g(b)), sub(g(d), g(a))); // area weighted, outward
    const l = len(nrm);
    const w = l > 0 ? mul(nrm, 1 / Math.sqrt(l)) : nrm;
    for (const k of [a, b, c, d]) acc(k, w);
  }
  const join = (a, b) => { for (let k = 0; k < 3; k++) { const s = N[a * 3 + k] + N[b * 3 + k]; N[a * 3 + k] = N[b * 3 + k] = s; } };
  if (!open) for (let j = 0; j <= nv; j++) join(id(0, j), id(nu, j));
  if (loop) for (let i = 0; i <= nu; i++) join(id(i, 0), id(i, nv));
  else if (!open) for (const j of [0, nv]) {
    const s = [0, 0, 0];
    for (let i = 0; i < nu; i++) for (let k = 0; k < 3; k++) s[k] += N[id(i, j) * 3 + k];
    if (len(sub(g(id(0, j)), g(id(nu >> 1, j)))) < 1e-4) for (let i = 0; i <= nu; i++) N.set(s, id(i, j) * 3);
  }
  for (let k = 0; k < n; k++) N.set(norm([N[k * 3], N[k * 3 + 1], N[k * 3 + 2]]), k * 3);
  // writing: lengths along the surface, measured from the middle of the near side
  const S = new Float32Array(n), Q = new Float32Array(n), h = nu >> 1;
  let maxS = 0, maxQ = 0;
  for (let j = 0; j <= nv; j++) {
    for (let i = h + 1; i <= nu; i++) S[id(i, j)] = S[id(i - 1, j)] + len(sub(g(id(i, j)), g(id(i - 1, j))));
    for (let i = h - 1; i >= 0; i--) S[id(i, j)] = S[id(i + 1, j)] - len(sub(g(id(i, j)), g(id(i + 1, j))));
    maxS = Math.max(maxS, S[id(nu, j)] - S[id(0, j)]);
  }
  for (let i = 0; i <= nu; i++) {
    for (let j = 1; j <= nv; j++) Q[id(i, j)] = Q[id(i, j - 1)] + len(sub(g(id(i, j)), g(id(i, j - 1))));
    maxQ = Math.max(maxQ, Q[id(i, nv)]);
  }
  for (let j = 0; j <= nv; j++) { // rows must stay level round the part: use the mean
    let m = 0;
    for (let i = 0; i < nu; i++) m += Q[id(i, j)] / nu;
    for (let i = 0; i <= nu; i++) { const k = id(i, j); if (dir === 'u') { T[k * 2] = S[k]; T[k * 2 + 1] = m; } else { T[k * 2] = m; T[k * 2 + 1] = -S[k]; } }
  }
  return { P, N, T, width: dir === 'u' ? maxS : maxQ };
}
