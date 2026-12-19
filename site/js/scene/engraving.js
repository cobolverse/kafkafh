// The press: owns the WebGL context, the plates and the passes.
import { clamp, mix, norm, sub, add, cross, perspective, ortho, lookAt, mmul, ident, trans } from './math.js';
import { parts, tessellate, tapePath, REEL } from './shapes.js';
import { pose } from './beetle.js';
import { filmColours } from './film.js';
import * as S from './shaders.js';

const CHARS = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('') + 'äöüÄÖÜß»«–—…·';
const INDEX = new Map([...CHARS].map((c, i) => [c, i]));
export const glyphOf = (c) => INDEX.get(c) ?? INDEX.get('·');
const KIND = { solid: 0, reel: 1, pack: 2, wing: 3 };
const LIGHT = norm([-0.5, 0.82, 0.52]);

// Cut kafkafh.c into its functions.  The comment above a function goes with it.
export function functionsOf(c) {
  const out = new Map(), lines = c.split('\n');
  let from = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = /^(?:static )?(?:const )?[a-z_A-Z0-9]+ \*?([A-Za-z_0-9]+)\(/.exec(lines[i]);
    if (!m || lines[i].trimEnd().endsWith(';')) continue;
    let end = i; while (end < lines.length && lines[end] !== '}') end++;
    let start = i; while (start > from && lines[start - 1].trim() !== '' ) start--;
    out.set(m[1], { start: start + 1, line: i + 1, end: end + 1, text: lines.slice(start, end + 1).join('\n') });
    from = end + 1; i = end;
  }
  return out;
}

export class Engraving {
  constructor(canvas, { glyphs, source, story, shadow = 1536 }) {
    this.canvas = canvas;
    const gl = (this.gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: false }));
    if (!gl) throw new Error('no WebGL 2');
    this.floatTargets = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
    if (!this.floatTargets) throw new Error('no float render targets');
    this.shadowSize = shadow;
    this.prog = {
      body: this.program(S.body.vs, S.body.fs), depth: this.program(S.depthOnly.vs, S.depthOnly.fs),
      ground: this.program(S.ground.vs, S.ground.fs), tape: this.program(S.tape.vs, S.tape.fs), print: this.program(S.quad, S.print),
    };
    this.functions = functionsOf(source);
    this.letterCase(glyphs);
    this.build(story);
    const ft = (this.film = gl.createTexture()); gl.bindTexture(gl.TEXTURE_2D, ft);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, 512, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, filmColours(512, 1600));
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    this.targets = {};
    this.shadowMap();
    this.quad = this.mesh([[0, 2, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1])]], new Uint16Array([0, 1, 2, 2, 1, 3]));
    this.tapes = { data: null, strips: null };
    this.ribbon = this.dynamicStrip(260);
    this.tapeData(1, 64);
  }

  program(vs, fs) {
    const gl = this.gl, p = gl.createProgram();
    for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); gl.attachShader(p, o);
      if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o) + '\n' + s.split('\n').map((l, i) => i + 1 + ' ' + l).slice(0, 0).join('\n'));
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); }
    return { p, u };
  }
  mesh(attrs, index, usage) {
    const gl = this.gl, vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const buffers = attrs.map(([loc, size, data]) => {
      const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, usage ?? gl.STATIC_DRAW);
      gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0); return b;
    });
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, n: index.length, type: index instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, buffers };
  }
  draw(m) { const gl = this.gl; gl.bindVertexArray(m.vao); gl.drawElements(gl.TRIANGLES, m.count ?? m.n, m.type, 0); }

  letterCase(img) {
    const gl = this.gl, w = 40, h = 80, n = img.height / h;
    const c = new OffscreenCanvas(w, img.height), x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(img, 0, 0);
    const rgba = x.getImageData(0, 0, w, img.height).data, a = new Uint8Array(w * img.height);
    for (let i = 0; i < a.length; i++) a[i] = rgba[i * 4];
    const t = (this.glyphs = gl.createTexture()); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8, w, h, n, 0, gl.RED, gl.UNSIGNED_BYTE, a);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  dataTexture(format, internal, type, w, h, data) {
    const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    return t;
  }

  build(story) {
    const gl = this.gl, L = (this.parts = parts());
    // all the text there is, end to end, with where each piece starts
    const at = new Map(); let all = '';
    const put = (key, s) => { s = s.replace(/\s+/g, ' ').trim() + ' '; at.set(key, [all.length, s.length]); all += s; };
    put(' story', story);
    for (const p of L) if (!at.has(p.text)) put(p.text, this.functions.get(p.text)?.text ?? p.text);
    this.characters = all.length - at.get(' story')[1];
    const code = new Uint8Array(1024 * Math.ceil(all.length / 1024));
    for (let i = 0; i < all.length; i++) code[i] = glyphOf(all[i]);
    this.code = this.dataTexture(gl.RED_INTEGER, gl.R8UI, gl.UNSIGNED_BYTE, 1024, code.length / 1024, code);
    this.story = at.get(' story');

    let nV = 0, nI = 0;
    for (const p of L) { nV += (p.nu + 1) * (p.nv + 1); nI += p.nu * p.nv * 6; }
    const pA = new Float32Array(nV * 3), pB = new Float32Array(nV * 3), nA = new Float32Array(nV * 3), nB = new Float32Array(nV * 3), tx = new Float32Array(nV * 4), uv = new Float32Array(nV * 3), ix = new Uint32Array(nI);
    const info = new Float32Array(L.length * 16);
    let v = 0, q = 0;
    L.forEach((p, k) => {
      const a = tessellate(p.a, p.nu, p.nv, p.dirA, p), b = tessellate(p.b, p.nu, p.nv, p.dirB, p), n = (p.nu + 1) * (p.nv + 1);
      pA.set(a.P, v * 3); pB.set(b.P, v * 3); nA.set(a.N, v * 3); nB.set(b.N, v * 3);
      for (let i = 0; i < n; i++) { tx.set([a.T[i * 2], a.T[i * 2 + 1], b.T[i * 2], b.T[i * 2 + 1]], (v + i) * 4); uv.set([(i % (p.nu + 1)) / p.nu, Math.floor(i / (p.nu + 1)) / p.nv, k], (v + i) * 3); }
      for (let j = 0; j < p.nv; j++) for (let i = 0; i < p.nu; i++) { const o = v + j * (p.nu + 1) + i, d = o + p.nu + 1; ix.set([o, d, o + 1, o + 1, d, d + 1], q); q += 6; }
      // where it flies through: away from the middle of both animals
      const mid = (P) => { const c = [0, 0, 0]; for (let i = 0; i < P.length; i++) c[i % 3] += P[i] / n; return c; };
      const ca = mid(a.P), cb = mid(b.P), r = Math.sin(k * 78.233) * 43758.5453, rnd = r - Math.floor(r);
      const dir = norm([ca[0] * 0.6 + cb[0] * 0.5 + (p.side ?? 0) * 0.4, (ca[1] - 3) * 0.3 + 0.35 + rnd * 0.5, 0.9 + rnd * 0.8]);
      const amp = 0.5 + rnd * 1.1, t = at.get(p.text);
      info.set([p.film, p.stripe ?? 0, p.dark, p.delay / 0.75, t[0], t[1], a.width, b.width, KIND[p.kind], p.side ?? 0, k, 0, dir[0] * amp, dir[1] * amp, dir[2] * amp, (rnd - 0.5) * 1.6], k * 16);
      v += n;
    });
    this.solid = this.mesh([[0, 3, pA], [1, 3, pB], [2, 3, nA], [3, 3, nB], [4, 4, tx], [5, 3, uv]], ix);
    this.info = this.dataTexture(gl.RGBA, gl.RGBA32F, gl.FLOAT, 4, L.length, info);
    this.boneData = new Float32Array(L.length * 32);
    this.bones = this.dataTexture(gl.RGBA, gl.RGBA32F, gl.FLOAT, 8, L.length, this.boneData);
    this.land = this.mesh([[0, 2, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1])]], new Uint16Array([0, 2, 1, 2, 3, 1]));
  }

  shadowMap() {
    const gl = this.gl, n = this.shadowSize, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, n, n);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, t, 0); gl.drawBuffers([gl.NONE]);
    this.sun = { f, t };
    this.lightVP = mmul(ortho(7, 7, 1, 26), lookAt([LIGHT[0] * 13, LIGHT[1] * 13 + 1.5, LIGHT[2] * 13], [0, 1.5, 0]));
  }
  target(name, w, h) {
    const gl = this.gl, old = this.targets[name];
    if (old && old.w === w && old.h === h) return old;
    if (old) { gl.deleteTexture(old.col); gl.deleteTexture(old.aux); gl.deleteRenderbuffer(old.z); gl.deleteFramebuffer(old.f); }
    const tex = (internal, format, type, filter) => {
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); return t;
    };
    const col = tex(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR), aux = tex(gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.NEAREST);
    const z = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, z); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, col, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, aux, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, z);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    return (this.targets[name] = { f, col, aux, z, w, h });
  }

  // ---- tape -------------------------------------------------------------------
  dynamicStrip(n) {
    const gl = this.gl, ix = new Uint16Array((n - 1) * 6);
    for (let i = 0; i < n - 1; i++) ix.set([i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3], i * 6);
    const m = this.mesh([[0, 3, new Float32Array(n * 6)], [1, 3, new Float32Array(n * 6)], [2, 3, new Float32Array(n * 6)]], ix, gl.DYNAMIC_DRAW);
    m.max = n; m.arr = [0, 1, 2].map(() => new Float32Array(n * 6));
    return m;
  }
  fill(m, rows) { // rows: [left point, right point, normal, column, row]
    const gl = this.gl, [P, N, T] = m.arr, n = Math.min(rows.length, m.max);
    for (let i = 0; i < n; i++) {
      const r = rows[i];
      P.set(r[0], i * 6); P.set(r[1], i * 6 + 3); N.set(r[2], i * 6); N.set(r[2], i * 6 + 3); T.set([r[3], 0, r[4], r[3], 1, r[4]], i * 6);
    }
    [P, N, T].forEach((a, k) => { gl.bindBuffer(gl.ARRAY_BUFFER, m.buffers[k]); gl.bufferSubData(gl.ARRAY_BUFFER, 0, a); });
    m.count = (n - 1) * 6;
  }
  threadDrive(l, r, perUnit) {
    const path = tapePath(l, r), rows = []; let s = 0;
    path.forEach((p, i) => {
      const a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)], d = norm([b[0] - a[0], b[1] - a[1], 0]);
      if (i) s += Math.hypot(p[0] - path[i - 1][0], p[1] - path[i - 1][1]);
      rows.push([[p[0], p[1], 1.06], [p[0], p[1], 0.86], [-d[1], d[0], 0], s * perUnit, 0]);
    });
    this.fill(this.ribbon, rows);
  }
  // data: Uint8Array rows*columns*4 (byte, flags, letter, 0), repeating
  tapeData(rows, columns, data = new Uint8Array(rows * columns * 4)) {
    const gl = this.gl;
    if (this.tapes.data) gl.deleteTexture(this.tapes.data);
    this.tapes.data = this.dataTexture(gl.RGBA_INTEGER, gl.RGBA8UI, gl.UNSIGNED_BYTE, columns, rows, data);
    this.tapes.columns = columns;
  }
  // strips: [{x, width, row}] along z; perUnit = byte columns per unit of length
  layTapes(strips, perUnit, reach = 11) {
    this.tapes.letters = strips.map((s) => Math.min(0.3, 2.35 / perUnit / s.width + 0.04));
    this.tapes.strips = strips.map((s, i) => {
      const m = this.tapes.strips?.[i] ?? this.dynamicStrip(2);
      this.fill(m, [[[s.x - s.width / 2, 0.012, reach], [s.x + s.width / 2, 0.012, reach], [0, 1, 0], reach * perUnit, s.row],
        [[s.x - s.width / 2, 0.012, -reach], [s.x + s.width / 2, 0.012, -reach], [0, 1, 0], -reach * perUnit, s.row]]);
      return m;
    });
  }

  // ---- one picture -----------------------------------------------------------------
  bind(prog, set) {
    const gl = this.gl; gl.useProgram(prog.p);
    for (const [k, v] of Object.entries(set)) {
      const u = prog.u[k]; if (u === undefined) continue;
      if (typeof v === 'number') gl.uniform1f(u, v);
      else if (v.length === 16) gl.uniformMatrix4fv(u, false, v);
      else gl[`uniform${v.length}f`](u, ...v);
    }
    const tex = { uGlyphs: [0, gl.TEXTURE_2D_ARRAY, this.glyphs], uCode: [1, gl.TEXTURE_2D, this.code], uParts: [2, gl.TEXTURE_2D, this.info], uBones: [3, gl.TEXTURE_2D, this.bones], uShadow: [4, gl.TEXTURE_2D, this.sun.t], uTape: [5, gl.TEXTURE_2D, this.tapes.data], uFilm: [8, gl.TEXTURE_2D, this.film] };
    for (const [k, [unit, kind, t]] of Object.entries(tex)) if (prog.u[k] !== undefined) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(kind, t); gl.uniform1i(prog.u[k], unit); }
  }

  // f: everything about this frame, see page.js
  render(f) {
    const gl = this.gl, W = this.canvas.width, H = this.canvas.height, L = this.parts;
    const B = pose(f.pose);
    L.forEach((p, k) => { this.boneData.set(B[p.boneA] ?? B.still, k * 32); this.boneData.set(B[p.boneB] ?? B.body, k * 32 + 16); });
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, this.bones);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 8, L.length, gl.RGBA, gl.FLOAT, this.boneData);

    const c = f.camera, dir = [Math.sin(c.yaw) * Math.cos(c.pitch), Math.sin(c.pitch), Math.cos(c.yaw) * Math.cos(c.pitch)];
    const eye = [0, 1, 2].map((i) => c.at[i] + dir[i] * c.dist), view = lookAt(eye, c.at, [Math.sin(c.roll ?? 0), Math.cos(c.roll ?? 0), c.pitch > 1.5 ? -1 : 0]);
    const proj = perspective(c.fov, W / H, 0.5, 80);
    proj[8] = -c.shift[0]; proj[9] = -c.shift[1];
    this.camera = { view, proj, vp: mmul(proj, view), eye };

    gl.enable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
    // 1. the light's view
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sun.f); gl.viewport(0, 0, this.shadowSize, this.shadowSize); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(2, 3);
    this.bind(this.prog.depth, { uVP: this.lightVP, uMorph: f.morph, uTime: f.time });
    this.draw(this.solid);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    // 2. the plate, larger than the screen
    const sc = f.scale, full = this.target('main', Math.round(W * sc), Math.round(H * sc));
    this.scene(f, full, this.camera.vp, 1, f.pitch * sc);
    // 3. print it
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H);
    this.printed(full, { uScale: sc, uEdge: f.edge ?? Math.max(1, sc * 0.8), uLens: [0, 0, 0, 0] });
    // 4. the loupe: the same plate, nearer
    if (f.lens) {
      const { x, y, r, zoom } = f.lens, n = Math.round(r * 2 * Math.min(1.5, sc)), t = this.target('lens', n, n);
      const nx = (x / W) * 2 - 1, ny = 1 - (y / H) * 2, kx = (W / (2 * r)) * zoom, ky = (H / (2 * r)) * zoom;
      const pick = ident(); pick[0] = kx; pick[5] = ky; pick[12] = -nx * kx; pick[13] = -ny * ky;
      this.scene(f, t, mmul(pick, this.camera.vp), zoom * (n / (2 * r)) / sc, f.pitch * sc);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(x - r, H - y - r, 2 * r, 2 * r);
      gl.disable(gl.DEPTH_TEST);
      this.printed(t, { uScale: n / (2 * r), uEdge: 1.6, uLens: [x, H - y, r, 1] });
    }
  }
  scene(f, t, vp, zoom, pitch) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.f); gl.viewport(0, 0, t.w, t.h); gl.enable(gl.DEPTH_TEST);
    gl.clearBufferfv(gl.COLOR, 0, [0.914, 0.89, 0.941, 1]); gl.clearBufferfv(gl.COLOR, 1, [0.5, 0.5, 60, 0.5]); gl.clearBufferfv(gl.DEPTH, 0, [1]);
    const common = { uVP: vp, uView: this.camera.view, uEye: this.camera.eye, uLight: LIGHT, uLightVP: this.lightVP, uMorph: f.morph, uTime: f.time, uPitch: pitch, uZoom: zoom };
    this.bind(this.prog.body, common); this.draw(this.solid);
    if (f.morph < 0.45) {
      this.bind(this.prog.tape, { ...common, uScroll: [f.tapeRun ?? 0, 0, 0, 0], uAlpha: 1, uLetters: 0, uFade: 0 });
      if (f.morph < 0.06) this.draw(this.ribbon);
    }
    if (f.tapes > 0.01 && this.tapes.strips) {
      this.bind(this.prog.tape, { ...common, uScroll: [f.tapeRun ?? 0, 0, 0, 0], uAlpha: f.tapes, uLetters: 1, uFade: f.reach ?? 8 });
      const u = this.prog.tape.u.uScroll;
      this.tapes.strips.forEach((s, i) => {
        const t = f.strips?.[i] ?? { pos: f.tapeRun ?? 0 };
        gl.uniform4f(u, t.pos, t.hide ?? 1e9, t.tail ?? 0, this.tapes.letters?.[i] ?? 0.15); this.draw(s);
      });
    }
    this.bind(this.prog.ground, { ...common, uStory: [...this.story, 24], uGround: f.ground ?? 1 }); this.draw(this.land);
  }
  printed(t, u) {
    const gl = this.gl; gl.disable(gl.DEPTH_TEST);
    this.bind(this.prog.print, { uRect: [0, 0, 1, 1], ...u });
    for (const [k, unit, x] of [['uCol', 6, t.col], ['uAux', 7, t.aux]]) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, x); gl.uniform1i(this.prog.print.u[k], unit); }
    this.draw(this.quad);
  }
  // where a point of the model is on the canvas, in pixels
  project(p) {
    const m = this.camera.vp, w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
    return [((m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / w * 0.5 + 0.5) * this.canvas.width, (0.5 - (m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w * 0.5) * this.canvas.height, w];
  }
}
