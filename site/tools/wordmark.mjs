// Letters the name in insect legs: every stroke is a femur, a tibia with
// spines, and a beaded foot with two claws.  Prints the SVG that is pasted
// into index.html (the page works without scripts) and used by js/wordmark.js.
//   node site/tools/wordmark.mjs > site/assets/wordmark.svg
const LETTERS = { // strokes: hip, knee, ankle, toe.  x-height 100, ascender 185, y down
  k: { w: 100, s: [[[12, -186], [4, -96], [12, -14], [34, 0]], [[12, -52], [44, -84], [66, -104], [92, -100]], [[22, -58], [46, -34], [66, -12], [94, 0]]] },
  a: { w: 108, s: [[[78, -102], [32, -108], [6, -62], [10, -34]], [[9, -40], [26, 4], [60, -12], [76, -34]], [[78, -106], [72, -54], [78, -14], [102, 0]]] },
  f: { w: 88, s: [[[32, -152], [26, -78], [32, -14], [54, 0]], [[31, -146], [42, -190], [66, -186], [86, -168]], [[2, -98], [30, -106], [54, -100], [76, -106]]] },
  h: { w: 112, s: [[[12, -186], [4, -96], [12, -14], [34, 0]], [[12, -58], [62, -108], [78, -14], [102, 0]]] },
};
const f = (n) => +n.toFixed(1);
const at = (a, b, t, o = 0) => { // along a->b, o to the left of it
  const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
  return [a[0] + dx * t + (dy / l) * o, a[1] + dy * t - (dx / l) * o];
};
const poly = (P) => 'M' + P.map((p) => `${f(p[0])} ${f(p[1])}`).join('L') + 'Z';
const spindle = (a, b, w) => { // smooth limb, w(t) half width
  const L = [], R = [];
  for (let i = 0; i <= 14; i++) { const t = i / 14; L.push(at(a, b, t, w(t))); R.unshift(at(a, b, t, -w(t))); }
  return poly([...L, ...R]);
};
const femur = (a, b) => spindle(a, b, (t) => 8.6 * Math.sin(Math.PI * (0.06 + 0.9 * t)) ** 0.62 * (1.1 - 0.35 * t));
const tibia = (a, b) => {
  let d = spindle(a, b, (t) => (t < 0.04 ? 2.4 : 3 + 2.1 * t));
  for (const t of [0.42, 0.6, 0.78]) d += poly([at(a, b, t - 0.03, 4), at(a, b, t + 0.12, 11.5), at(a, b, t + 0.05, 4)]);
  return d;
};
const foot = (a, b) => {
  let d = ''; const n = 4;
  for (let i = 0; i < n; i++) d += spindle(at(a, b, i / n + 0.01), at(a, b, (i + 1) / n - 0.01), (t) => 4 * Math.sin(Math.PI * (0.1 + 0.8 * t)) ** 0.7 * (1 - i * 0.1));
  for (const s of [1, -1]) d += poly([at(a, b, 0.97, s * 1.5), at(a, b, 1.2, s * 6.5), at(a, b, 1.02, s * 3.8), at(a, b, 0.98, 0)]);
  return d;
};
let x = 12, out = '';
for (const c of 'kafkafh') {
  const L = LETTERS[c];
  out += `<g transform="translate(${x} 200)">`;
  for (const [h, k, a, t] of L.s) out += `<g class="limb" data-hip="${h}"><path d="${femur(h, k)}"/><g data-knee="${k}"><path d="${tibia(k, a)}"/><g data-ankle="${a}"><path d="${foot(a, t)}"/></g></g></g>`;
  out += '</g>';
  x += L.w;
}
process.stdout.write(`<svg class="wordmark" viewBox="0 0 ${x + 10} 222" role="img" aria-label="kafkafh" xmlns="http://www.w3.org/2000/svg">${out}</svg>\n`);
