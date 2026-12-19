// Stands between the page and the press: which picture belongs to which place
// on the page, the pointer, the loupe, and how much the machine can take.
import { Engraving } from './scene/engraving.js';
import { clamp, mix, smooth } from './scene/math.js';
import { CYCLE } from './scene/beetle.js';
import { PER_UNIT, write, windowOf } from './scene/tapes.js';

const RING = 1024;                       // byte columns kept on the GPU per tape
export const MOUTH = 3.05 * PER_UNIT, TAIL = -3.35 * PER_UNIT; // columns from the middle of the beetle

// The picture at every station.  `at` is what the camera looks at.
const VIEW = {
  hero:    { morph: 0, yaw: 0.52, pitch: 0.12, dist: 19.5, at: [0, 3.02, 0], x: 0.36, y: 0.02, tapes: 0, fly: 0, gait: 0, letter: 5.5 },
  monday:  { morph: 0, yaw: 0.3, pitch: 0.06, dist: 13.5, at: [0, 3.5, 0.4], x: 0.4, y: 0, tapes: 0, fly: 0, gait: 0, letter: 6 },
  tuesday: { morph: 1, yaw: 0.62, pitch: 0.4, dist: 18.5, at: [0, 0.75, 0.5], x: 0.49, y: 0, tapes: 0, fly: 0, gait: 0, letter: 5.5 },
  parts:   { morph: 1, yaw: Math.PI, pitch: 1.42, dist: 21, at: [0, 0.6, 0.55], x: 0.36, y: 0, tapes: 0, fly: 0, gait: 0, letter: 5 },
  run:     { morph: 1, yaw: -0.36, pitch: 0.78, dist: 20.5, at: [0, 0.3, 1.7], x: 0.52, y: 0.1, tapes: 1, fly: 0, gait: 1, letter: 5.5 },
  end:     { morph: 1, yaw: 0.6, pitch: 0.66, dist: 23, at: [0, 1.9, 0.2], x: 0.46, y: 0, tapes: 0, fly: 1, gait: 0, letter: 5.5 },
};
// Close-ups of single parts, for reading.  Beetle coordinates.
export const CLOSE = {
  elytron:  { yaw: 1.62, pitch: 0.72, dist: 6, at: [0.7, 1.5, -0.7] },
  pronotum: { yaw: Math.PI, pitch: 1.2, dist: 6, at: [0, 1.6, 1.15] },
  head:     { yaw: Math.PI, pitch: 1.35, dist: 4.4, at: [0, 1.4, 2.1] },
  eye:      { yaw: 1.35, pitch: 0.4, dist: 2.7, at: [0.62, 1.3, 2.15] },
  jaw:      { yaw: 1.5, pitch: 0.55, dist: 5, at: [0.55, 1.5, 3.2] },
  feeler:   { yaw: 2.2, pitch: 0.8, dist: 4.2, at: [0.95, 1.4, 3.0] },
  femur:    { yaw: 0.9, pitch: 0.8, dist: 3.6, at: [1.0, 0.95, 0.25] },
  tibia:    { yaw: 0.75, pitch: 0.4, dist: 3.8, at: [1.85, 0.6, 0.35] },
  belly:    { yaw: 1.1, pitch: 0.5, dist: 6.4, at: [0.2, 0.9, -0.5], flip: 1 },
};
const KEYS = ['morph', 'yaw', 'pitch', 'dist', 'x', 'y', 'tapes', 'fly', 'gait', 'letter'];

export class Stage {
  constructor(canvas, lensRing, assets) {
    this.canvas = canvas; this.ring = lensRing;
    this.press = new Engraving(canvas, assets);
    this.still = matchMedia('(prefers-reduced-motion: reduce)');
    this.stations = [...document.querySelectorAll('[data-view]')];
    this.now = structuredClone({ ...VIEW.hero, flip: 0 });
    this.target = structuredClone(this.now);
    this.close = null; this.live = { morph: 1, walk: 0, jaw: 0, flip: 0, feel: 0, down: 0 };
    this.time = 0; this.walk = 0; this.reel = [0.3, 0.9]; this.loops = [1.3, 1.9]; this.run = 0; this.spin = 1;
    this.orbit = [0, 0]; this.look = [0, 0]; this.pointer = null; this.lens = 0; this.lensOn = false;
    this.quality = 1; this.slow = 0; this.fast = 0; this.dirty = true; this.frames = 0;
    this.tapes = [{ pos: 0, hide: 1e9 }];
    this.setTapes([[]]);
    addEventListener('resize', () => this.resize()); this.resize();
    addEventListener('scroll', () => { this.dirty = true; }, { passive: true });
    this.pointers();
    this.last = performance.now();
    const loop = (t) => { requestAnimationFrame(loop); this.tick(t); };
    requestAnimationFrame(loop);
  }

  resize() {
    const r = this.canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
    this.box = r; this.css = [this.canvas.clientWidth, this.canvas.clientHeight];
    this.ratio = dpr;
    const w = Math.round(this.css[0] * dpr), h = Math.round(this.css[1] * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    // small screens get their picture in a window above the text
    this.docked = matchMedia('(max-width: 60rem)').matches;
    this.dirty = true;
  }

  pointers() {
    const c = this.canvas; let from = null;
    const place = (e) => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    addEventListener('pointermove', (e) => {
      const p = place(e); this.pointer = p[1] <= this.css[1] ? { x: p[0], y: p[1], touch: e.pointerType === 'touch', over: e.target === c || e.target.closest?.('.scene') && !e.target.closest('a,button,input,textarea,pre,.panel') } : null;
      this.look = [clamp((p[0] / this.css[0]) * 2 - 1, -1, 1), clamp(1 - (p[1] / this.css[1]) * 2, -1, 1)];
      if (from && !this.lensOn) { this.orbit[0] = from.o[0] - (p[0] - from.x) * 0.008; this.orbit[1] = clamp(from.o[1] + (p[1] - from.y) * 0.004, -0.5, 0.9); }
      this.dirty = true;
    });
    c.addEventListener('pointerdown', (e) => { const p = place(e); from = { x: p[0], y: p[1], o: [...this.orbit] }; this.pointer = { x: p[0], y: p[1], touch: e.pointerType === 'touch', over: true }; c.setPointerCapture(e.pointerId); this.dirty = true; });
    for (const k of ['pointerup', 'pointercancel']) c.addEventListener(k, (e) => { from = null; if (e.pointerType === 'touch') this.pointer = null; this.dirty = true; });
    document.addEventListener('pointerleave', () => { this.pointer = null; this.dirty = true; });
    this.held = () => from !== null;
  }

  // Where are we between two stations?  Every station holds still for a while.
  aim() {
    const mid = innerHeight / 2, L = this.stations.map((el) => { const r = el.getBoundingClientRect(); return { v: el.dataset.view, top: r.top - mid, end: r.bottom - mid }; });
    let a = L[0], b = L[0], t = 0;
    for (let i = 0; i < L.length; i++) {
      const s = L[i], slack = Math.min((s.end - s.top) / 2, innerHeight * 0.36), t0 = s.top + slack, t1 = s.end - slack;
      if (t0 <= 0 && t1 >= 0) { a = b = s; t = 0; break; }
      if (t1 < 0) { a = b = s; t = 0; const n = L[i + 1]; if (n) { const n0 = n.top + Math.min((n.end - n.top) / 2, innerHeight * 0.36); if (n0 > 0) { b = n; t = clamp(-t1 / (n0 - t1)); break; } } }
    }
    this.here = t < 0.5 ? a.v : b.v;
    const A = VIEW[a.v], B = VIEW[b.v], T = this.target, e = smooth(0, 1, t);
    for (const k of KEYS) T[k] = mix(A[k], B[k], k === 'morph' ? t : e);
    T.at = A.at.map((v, i) => mix(v, B.at[i], e));
    T.flip = 0; T.read = 0;
    if (this.tapes.length > 1) { T.yaw += 0.2 * T.tapes; T.x += 0.06 * T.tapes; }
    const inRun = (a.v === 'run' ? 1 - e : 0) + (b.v === 'run' ? e : 0);
    if (a.v === 'run' && b.v === 'run') this.inRun = 1; else this.inRun = inRun;
    if (this.inRun > 0) {
      const l = this.live;
      T.morph = Math.min(T.morph, mix(1, l.morph, smooth(0.3, 0.8, this.inRun)));
      const q = (1 - l.morph) * smooth(0.5, 1, this.inRun);
      T.at = [T.at[0], mix(T.at[1], 3, q), T.at[2]]; T.pitch = mix(T.pitch, 0.15, q); T.dist = mix(T.dist, 18.5, q); T.tapes *= l.morph > 0.5 ? 1 : 0;
      T.flip = l.flip * smooth(0.5, 1, this.inRun);
    }
    if (this.close && this.here === 'parts') { const c = CLOSE[this.close]; Object.assign(T, { yaw: c.yaw, pitch: c.pitch, dist: c.dist, at: c.at, letter: 11.5, x: 0.48, flip: c.flip ?? 0 }); T.read = 1; }
  }

  // ---- the topic, as tape ----------------------------------------------------------
  setTapes(logs, marks = {}) {
    this.laid = write(logs, marks); this.logs = logs;
    const n = logs.length, gap = 0.34, total = Math.min(5.4, 3 * n), w = total / n - gap * (n > 1 ? 1 : 0);
    while (this.tapes.length < n) this.tapes.push({ pos: 0, hide: 1e9 });
    this.tapes.length = n;
    this.strips = logs.map((_, i) => ({ x: n === 1 ? 0 : (i - (n - 1) / 2) * (total / n), width: w, row: i }));
    this.upload(); this.dirty = true;
  }
  upload() {
    this.tapes.forEach((t) => { t.from = Math.floor(t.pos) - 300; });
    const data = new Uint8Array(this.laid.length * RING * 4);
    this.laid.forEach((l, r) => { const w = windowOf([l], this.tapes[r].from, RING); for (let i = 0; i < RING; i++) { const at = (((this.tapes[r].from + i) % RING) + RING) % RING; data.set(w.subarray(i * 4, i * 4 + 4), (r * RING + at) * 4); } });
    this.press.tapeData(this.laid.length, RING, data); this.press.layTapes(this.strips, PER_UNIT, 11);
  }
  recordAt(p, offset) { const a = this.laid[p]?.at; if (!a) return 0; if (offset < a.length) return a[offset][0]; const last = a[a.length - 1]; return last ? last[0] + last[1] + 8 : 0; }
  // world position of a column of a tape
  place(p, col) { const s = this.strips[p]; return [s.x, 0.02, (col - this.tapes[p].pos) / PER_UNIT]; }

  // ---- every frame --------------------------------------------------------------------
  tick(ms) {
    const dt = Math.min(0.05, (ms - this.last) / 1000); this.last = ms;
    const r = this.canvas.getBoundingClientRect();
    if (document.hidden || r.bottom < 1 || this.covered) return;
    this.aim();
    const still = this.still.matches;
    if (still && !this.dirty && !this.moving) return;
    this.dirty = false;
    const n = this.now, T = this.target, k = still ? 1 : 1 - Math.exp(-dt * 7), slow = still ? 1 : 1 - Math.exp(-dt * 4.2);
    let move = 0;
    for (const q of [...KEYS, 'flip']) {
      let d = T[q] - n[q]; if (q === 'yaw') d = Math.atan2(Math.sin(d), Math.cos(d));
      const s = q === 'morph' ? (still ? 1 : Math.min(1, dt * 3.2)) : q === 'flip' ? (still ? 1 : 1 - Math.exp(-dt * 6)) : this.close || this.wasClose ? slow : k;
      n[q] += d * s; move = Math.max(move, Math.abs(d));
    }
    n.at = n.at.map((v, i) => v + (T.at[i] - v) * (this.close || this.wasClose ? slow : k));
    if (this.close) this.wasClose = true; else if (move < 0.02) this.wasClose = false;
    if (!this.held()) this.orbit = this.orbit.map((v) => v * (still ? 0 : Math.exp(-dt * 1.4)));
    if (!still) this.time += dt;
    const L = this.live;
    // the drive: reels, and loops that start and stop
    const speed = still ? 0 : (1 - clamp(n.morph * 4)) * (0.55 + 0.45 * Math.sign(Math.sin(this.time * 0.9) + 0.35)) * this.spin;
    this.reel[0] += dt * speed * 3; this.reel[1] += dt * speed * 3.5; this.run += dt * speed * 22;
    this.loops[0] = 1.35 + 0.35 * Math.sin(this.time * 1.7) * (0.4 + 0.6 * speed); this.loops[1] = 1.8 - 0.4 * Math.sin(this.time * 1.5 + 0.8) * (0.4 + 0.6 * speed);
    const drive = n.morph < 0.06;
    if (drive) this.press.threadDrive(this.loops[0], this.loops[1], PER_UNIT);
    for (const t of this.tapes) if (Math.abs(t.pos - 300 - t.from) > 260) { this.upload(); break; }

    const aspect = this.css[0] / this.css[1];
    const fit = this.docked ? Math.max(1, 1.12 / aspect) : Math.max(1, 1.62 / aspect);
    const yaw = n.yaw + this.orbit[0] + (still ? 0 : this.look[0] * 0.05 * (1 - n.morph * 0.4) * (this.close ? 0.2 : 1)), pitch = clamp(n.pitch + this.orbit[1] - (still ? 0 : this.look[1] * 0.03), -0.02, 1.5);
    this.lens += ((this.wantLens() ? 1 : 0) - this.lens) * (still ? 1 : 1 - Math.exp(-dt * 14));
    const px = this.ratio, p = this.pointer, rad = (this.docked ? 74 : 118) * this.lens;
    const lens = p && this.lens > 0.05 ? { x: p.x * px, y: (p.touch ? p.y - 110 : p.y) * px, r: rad * px, zoom: 3.8 } : null;
    this.ring.style.opacity = lens ? 1 : 0;
    if (lens) { this.ring.style.transform = `translate(${lens.x / px}px, ${lens.y / px}px)`; this.ring.style.setProperty('--r', rad + 'px'); }
    const t0 = performance.now();
    const f = {
      time: this.time, morph: clamp(n.morph), scale: this.superscale(), pitch: n.letter * px, tapes: clamp(n.tapes) * (1 - 0.7 * (L.down ?? 0)), strips: this.tapes, reach: 8.2, tapeRun: this.run, ground: 1, lens,
      camera: { yaw, pitch, dist: n.dist * fit, at: n.at, fov: 0.45, shift: this.docked ? [n.x * 0.06, n.y - 0.02] : [n.x, n.y] },
      pose: { time: this.time, walk: this.walk, gait: n.gait, reelL: this.reel[0], reelR: this.reel[1], jaw: L.jaw, look: n.gait > 0.5 || this.close ? [0, 0] : [this.look[0] * Math.cos(yaw), this.look[1]], fly: clamp(n.fly), flip: clamp(n.flip), feel: L.feel, kick: 0 },
    };
    this.press.render(f);
    this.onframe?.(f);
    this.moving = move > 0.0005 || L.busy;
    this.budget(dt);
    this.frames++;
  }
  wantLens() { const p = this.pointer; return !!p && p.over && (this.lensOn || (this.here === 'parts' && !p.touch && !this.close && this.inPlate(p))); }
  inPlate(p) { return this.docked || p.x > this.css[0] * 0.42; }
  superscale() { const want = this.ratio >= 1.75 ? 1 : this.ratio >= 1.4 ? 1.25 : 1.6; const room = Math.sqrt(6.5e6 / (this.canvas.width * this.canvas.height)); return Math.max(0.5, Math.min(want, room) * this.quality); }
  // Draw smaller if frames come late, larger again if there's room.
  budget(dt) {
    if (dt > 0.03) { this.slow++; this.fast = 0; } else if (dt < 0.019) { this.fast++; this.slow = Math.max(0, this.slow - 0.5); }
    if (this.slow > 14 && this.quality > 0.45) { this.quality *= 0.82; this.slow = 0; }
    if (this.fast > 600 && this.quality < 1) { this.quality = Math.min(1, this.quality * 1.12); this.fast = 0; }
  }
}
export { CYCLE, PER_UNIT };
