// The engraving.  There are no textures of hatching here: every line that
// shades a surface is a line of text (the handler's own source on the body,
// the first page of Kafka's story on the ground), drawn from signed distances
// so that the same letters get heavier where the light is weaker.

const head = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
precision highp usampler2D;
`;

const morph = `
uniform sampler2D uParts;   // 4 texels a row: film stripe dark delay | text start len widthA widthB | kind side seed - | burst spin
uniform sampler2D uBones;   // 8 texels a row: matrix in the drive, matrix in the beetle
uniform float uMorph, uTime;
layout(location=0) in vec3 aPosA;
layout(location=1) in vec3 aPosB;
layout(location=2) in vec3 aNorA;
layout(location=3) in vec3 aNorB;
layout(location=4) in vec4 aText;
layout(location=5) in vec3 aUvPart; // u v part
mat4 bone(int row, int o) {
  return mat4(texelFetch(uBones, ivec2(o, row), 0), texelFetch(uBones, ivec2(o + 1, row), 0),
              texelFetch(uBones, ivec2(o + 2, row), 0), texelFetch(uBones, ivec2(o + 3, row), 0));
}
float ease(float t) { t = clamp(t, 0., 1.); return t * t * t * (t * (t * 6. - 15.) + 10.); }
vec3 world(out vec3 nrm, out float m) {
  int r = int(aUvPart.z + .5);
  vec4 p0 = texelFetch(uParts, ivec2(0, r), 0), p3 = texelFetch(uParts, ivec2(3, r), 0);
  const float LEN = .34;                        // how long one part takes
  float t = (uMorph - p0.w * (1. - LEN)) / LEN;
  m = ease(t + (aUvPart.y - .5) * .35 * smoothstep(0., .3, t) * smoothstep(1., .7, t));
  mat4 A = bone(r, 0), B = bone(r, 4);
  vec3 a = (A * vec4(aPosA, 1.)).xyz, b = (B * vec4(aPosB, 1.)).xyz;
  vec3 na = normalize(mat3(A) * aNorA + 1e-6), nb = normalize(mat3(B) * aNorB + 1e-6);
  nrm = normalize(mix(na, nb, m) + 1e-5);
  float arc = sin(3.14159 * m);
  vec3 p = mix(a, b, m) + p3.xyz * arc;
  // a twist round the vertical while in the air
  float an = arc * p3.w, c = cos(an), s = sin(an);
  p.xz = mat2(c, s, -s, c) * p.xz; nrm.xz = mat2(c, s, -s, c) * nrm.xz;
  return p;
}
`;

const ink = `
uniform sampler2DArray uGlyphs;
uniform usampler2D uCode;
uniform float uPitch;       // smallest height of a line of text, in pixels
uniform float uZoom;        // >1 under the loupe: magnify, don't re-letter
int letter(int i) { return int(texelFetch(uCode, ivec2(i & 1023, i >> 10), 0).r); }
// One level of lettering: rows lines per unit, P pixels high.
float lines(vec2 w, float rows, float P, float c, vec3 src, float skew) {
  if (c <= .004) return 0.;
  vec2 q = vec2(w.x * rows * 2., w.y * rows);   // a letter is half as wide as it is high
  vec2 cell = floor(q), f = q - cell;
  float K = ceil(src.z * rows * 2.) + 1.;
  float n = mod(cell.y * K + cell.x + skew, src.y);
  int code = letter(int(src.x + n));
  float lod = max(0., log2(80. / P) - .35);
  float d = textureLod(uGlyphs, vec3(f, float(code)), lod).r;
  float aa = 2.857 / P;                          // one pixel, in distance units
  // Up to half tone: dark letters that grow heavier.  Past it they turn into
  // light letters on solid ink that grow finer.  (th against coverage is a
  // straight line for this typeface; see tools/atlas.py.)
  bool dark = c > .48;
  float cover = dark ? max(.02, 1. - c) : c;
  float g = clamp((d - (.6 - .76 * cover)) / aa + .5, 0., 1.) * smoothstep(0., .05, cover);
  return dark ? 1. - g : g;
}
// w: position on the surface; c: how dark it should be
float engrave(vec2 w, float c, vec3 src) {
  vec2 dx = dFdx(w), dy = dFdy(w);
  float g = max(length(vec2(dx.y, dy.y)), 1e-6) * uZoom;  // units per pixel, as on the plate
  float lev = log2(1. / (g * uPitch)), k = floor(lev), f = lev - k;
  float rows = exp2(k), P = uZoom / (rows * g);
  float x = smoothstep(.8, 1., f);               // the next size down takes over
  float a = lines(w, rows, P, c, src, 0.);
  return x > 0. ? mix(a, lines(w, rows * 2., P * .5, c, src, 0.), x) : a;
}
`;

const light = `
uniform highp sampler2DShadow uShadow;
uniform mat4 uLightVP;
uniform vec3 uLight, uEye;
float shadow(vec3 p, vec3 n, float soft) {
  vec4 q = uLightVP * vec4(p + n * .035, 1.);
  vec3 s = q.xyz * .5 + .5;
  if (s.x < 0. || s.x > 1. || s.y < 0. || s.y > 1.) return 1.;
  float a = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) * 6.2832, o = 0.;
  mat2 R = mat2(cos(a), sin(a), -sin(a), cos(a)) * soft;
  const vec2 K[8] = vec2[8](vec2(-.7,-.1), vec2(.35,-.75), vec2(.1,.4), vec2(.8,.25), vec2(-.35,.8), vec2(-.2,-.5), vec2(.55,.75), vec2(-.9,.45));
  for (int i = 0; i < 8; i++) o += texture(uShadow, vec3(s.xy + R * K[i], s.z - .0012));
  return o / 8.;
}
`;

const colour = `
const vec3 PAPER = vec3(.914, .890, .941);
const vec3 INK = vec3(.137, .098, .235);
const vec3 OXIDE = vec3(.36, .145, .12);
// Colour without pigment: the reflections from the two faces of a thin film
// interfere.  d is the optical path at normal incidence in nm; the colours are
// computed over the visible spectrum in film.js.  Tape and beetles both do this.
uniform sampler2D uFilm;
vec3 film(float d, float cosi) {
  float ct = sqrt(1. - (1. - cosi * cosi) / (1.75 * 1.75));
  return texture(uFilm, vec2(d * ct / 1600., .5)).rgb;
}
`;

export const body = {
  vs: `${head}${morph}
uniform mat4 uVP, uView;
out vec3 vPos, vNor, vNorV;
out vec4 vText;
out vec3 vUvM;
flat out int vPart;
out float vDepth;
void main() {
  float m; vec3 n, p = world(n, m);
  vPos = p; vNor = n; vNorV = mat3(uView) * n; vText = aText; vUvM = vec3(aUvPart.xy, m);
  vPart = int(aUvPart.z + .5);
  vDepth = -(uView * vec4(p, 1.)).z;
  gl_Position = uVP * vec4(p, 1.);
}`,
  fs: `${head}${ink}${light}${colour}
uniform sampler2D uParts;
uniform float uTime, uGlow, uFocus;
in vec3 vPos, vNor, vNorV;
in vec4 vText;
in vec3 vUvM;
flat in int vPart;
in float vDepth;
layout(location=0) out vec4 oCol;
layout(location=1) out vec4 oAux;
void main() {
  vec4 p0 = texelFetch(uParts, ivec2(0, vPart), 0), p1 = texelFetch(uParts, ivec2(1, vPart), 0), p2 = texelFetch(uParts, ivec2(2, vPart), 0);
  float m = vUvM.z;
  int kind = int(p2.x + .5);
  vec2 uv = vUvM.xy;
  vec3 V = normalize(uEye - vPos), N = normalize(vNor), Nv = normalize(vNorV);
  if (dot(N, V) < 0.) { N = -N; Nv = -Nv; }
  // the three windows in a reel
  if (kind == 1 && m < .5 && ((uv.y > .46 && uv.y < .53) || (uv.y > .832 && uv.y < .887)) && abs(fract(uv.x * 3.) - .5) < .33) discard;
  float nv = clamp(dot(N, V), 0., 1.);
  float sh = shadow(vPos, N, .0022);
  float nl = dot(N, uLight);
  float dif = clamp(nl, 0., 1.) * sh;
  vec3 H = normalize(uLight + V);
  float sp = pow(clamp(dot(N, H), 0., 1.), mix(40., 90., m)) * sh;
  // a long window reflected in the shell
  vec3 R = reflect(-V, N);
  float win = smoothstep(.55, .75, R.y) * smoothstep(.98, .8, R.y) * smoothstep(.25, 0., abs(R.x + .25)) * m;
  float lum = .2 + .78 * dif + .16 * (.5 + .5 * N.y) + .12 * clamp(dot(N, normalize(vec3(.8, .25, .6))), 0., 1.);
  float tone = 1. - lum;
  tone += p0.z * mix(1., .55, m) + .5 * pow(1. - nv, 3.5);
  tone = mix(tone, tone - .9, clamp(sp * 1.1 + win * .55, 0., 1.));
  if (kind == 2) tone = mix(tone + .12, tone, m);
  tone = clamp(tone * .96, .04, .93);

  vec2 w = mix(vText.xy, vText.zw, m);
  vec3 src = vec3(p1.x, p1.y, m < .5 ? p1.z : p1.w);
  float k;
  if (kind == 3) {                                 // a wing: veins and lettering, no skin
    float veins = 1.;
    for (int i = 0; i < 7; i++) {
      float y = float(i) / 6.4, c = y * mix(1., .55 + .45 * y, uv.x) + .05 * sin(uv.x * 7. + float(i) * 2.);
      veins = min(veins, abs(uv.y - c) / (fwidth(uv.y) * 1.2 + .004));
    }
    float cross_ = abs(fract(uv.x * 9. + sin(uv.y * 14.) * .35 + floor(uv.y * 6.4) * .37) - .5) / (fwidth(uv.x * 9.) * 1.1 + .02);
    float edge = min(min(uv.y, 1. - uv.y) / (fwidth(uv.y) * 1.6 + .006), (1. - uv.x) / (fwidth(uv.x) * 1.5 + .003));
    k = max(clamp(1.3 - min(veins, edge), 0., 1.), .8 * clamp(1.2 - cross_, 0., 1.));
    k = max(k, engrave(w, .2 + .25 * (1. - nv), src));
    if (k < .35) discard;
    vec3 f = film(p0.x + 420. * uv.y + 160. * uv.x, nv);
    oCol = vec4(mix(INK, f * .6, .72), 1.);
    oAux = vec4(Nv.xy * .5 + .5, vDepth, 0.);
    return;
  }
  k = engrave(w, tone, src);

  // the wash under the lines
  float d = p0.x;
  if (p0.y > .5) {                                  // the elytra: a copper stripe, green between
    float q = abs(uv.x * 1.25 - .125 - .52) ;
    d += 125. * smoothstep(.17, .04, q) * smoothstep(.0, .2, uv.y) * smoothstep(1., .86, uv.y) - 60. * smoothstep(.7, 1., uv.y);
  }
  vec3 f = film(d, nv);
  f = mix(vec3(dot(f, vec3(.3, .55, .15))), f, .88);
  vec3 skin = mix(PAPER, f, .92);
  float shade = mix(.42, 1.12, clamp(lum, 0., 1.));
  skin *= shade;
  skin = mix(skin, vec3(1.), clamp(sp * 1.25 + win * .45, 0., .95));
  vec3 paper = PAPER * mix(.9, 1.02, clamp(lum, 0., 1.));
  if (kind == 2) paper = mix(OXIDE * 1.9, OXIDE * 2.6, clamp(lum, 0., 1.));
  vec3 base = mix(paper, skin, smoothstep(.35, 1., m));
  vec3 line = mix(INK, f * .16 + INK * .35, smoothstep(.4, 1., m) * .85);
  vec3 col = mix(base, line, k);
  oCol = vec4(col, 1.);
  oAux = vec4(Nv.xy * .5 + .5, vDepth, 1.);
}`,
};

export const depthOnly = {
  vs: `${head}${morph}
uniform mat4 uVP;
out vec3 vU; flat out int vPart;
void main() { float m; vec3 n, p = world(n, m); vU = vec3(aUvPart.xy, m); vPart = int(aUvPart.z + .5); gl_Position = uVP * vec4(p, 1.); }`,
  fs: `${head}
uniform sampler2D uParts;
in vec3 vU; flat in int vPart;
void main() {
  int kind = int(texelFetch(uParts, ivec2(2, vPart), 0).x + .5);
  if (kind == 1 && vU.z < .5 && ((vU.y > .46 && vU.y < .53) || (vU.y > .832 && vU.y < .887)) && abs(fract(vU.x * 3.) - .5) < .33) discard;
  if (kind == 3 && fract(gl_FragCoord.x * .25 + floor(mod(gl_FragCoord.y, 4.)) * .5) > .4) discard;
}`,
};

export const ground = {
  vs: `${head}
layout(location=0) in vec2 aPos;
uniform mat4 uVP, uView;
out vec3 vPos; out float vDepth;
void main() { vPos = vec3(aPos.x, 0., aPos.y) * 26.; vDepth = -(uView * vec4(vPos, 1.)).z; gl_Position = uVP * vec4(vPos, 1.); }`,
  fs: `${head}${ink}${light}${colour}
uniform vec3 uStory;       // where the story is in the text, and how long
uniform float uGround;
in vec3 vPos; in float vDepth;
layout(location=0) out vec4 oCol;
layout(location=1) out vec4 oAux;
void main() {
  float s = 1. - shadow(vPos, vec3(0., 1., 0.), .006);
  float r = length(vPos.xz * vec2(1., .9) - vec2(0., .3));
  float pool = smoothstep(7.5, .5, r);
  float c = clamp(s * .4 + .05 * pool, 0., 1.) * uGround * smoothstep(13., 6., r);
  float k = engrave(vPos.xz, c, uStory);
  oCol = vec4(mix(PAPER * mix(1., .93, s * uGround), INK, k), 1.);
  oAux = vec4(.5, .5, vDepth, .5);
}`,
};

// Magnetic tape, with the bits made visible.  One row of the data texture per
// tape: each texel is a byte column (value, flags).
export const tape = {
  vs: `${head}
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNor;
layout(location=2) in vec3 aTape;   // column, across 0..1, row of the data texture
uniform mat4 uVP, uView;
uniform float uLift;
out vec3 vPos, vNor, vTape; out float vDepth; out vec3 vNorV;
void main() { vPos = aPos; vNor = aNor; vTape = aTape; vNorV = mat3(uView) * aNor; vDepth = -(uView * vec4(aPos, 1.)).z; gl_Position = uVP * vec4(aPos, 1.); }`,
  fs: `${head}${light}${colour}
uniform sampler2DArray uGlyphs;
uniform highp usampler2D uTape;
uniform vec4 uScroll;               // columns scrolled | first column still being written | z of the writer | share of the width for letters
uniform float uAlpha, uLetters, uFade;
in vec3 vPos, vNor, vTape, vNorV; in float vDepth;
layout(location=0) out vec4 oCol;
layout(location=1) out vec4 oAux;
void main() {
  vec3 V = normalize(uEye - vPos), N = normalize(vNor);
  float nv = abs(dot(N, V));
  if (dot(N, V) < 0.) N = -N;
  float far = uFade > 0. ? smoothstep(uFade, uFade * .72, abs(vPos.z + .4)) : 1.;
  // ragged ends instead of a soft fade: this is a print
  if (far < .999 && fract(52.98 * fract(dot(floor(gl_FragCoord.xy * .5), vec2(.0671, .00583)))) > far) discard;
  float sh = shadow(vPos, N, .004);
  float lum = .1 + .9 * clamp(dot(N, uLight), 0., 1.) * sh;
  float col = vTape.x + uScroll.x, c = floor(col), fx = col - c;
  float px = max(fwidth(vTape.x), 1e-5);
  ivec2 size = textureSize(uTape, 0);
  uvec4 d = uvec4(0u);
  float ci = c - floor(c / float(size.x)) * float(size.x);
  d = texelFetch(uTape, ivec2(int(ci), int(vTape.z + .5)), 0);
  if (c >= uScroll.y && vPos.z > uScroll.z) d = uvec4(0u);
  float y = vTape.y;
  float bits = 0.;
  float band = uLetters > 0. ? uScroll.w : 0.;         // letters use the near edge
  float ty = (y - band - .02) / (.95 - band) * 9.;
  float tr = floor(ty), fy = ty - tr;
  bool data = (d.g & 1u) != 0u, label = (d.g & 2u) != 0u, ghost = (d.g & 4u) != 0u, hot = (d.g & 8u) != 0u;
  if (data && tr >= 0. && tr < 9.) {
    uint b = d.r; uint par = 1u;                       // odd parity on the ninth track
    for (uint i = 0u; i < 8u; i++) par ^= (b >> i) & 1u;
    uint on = tr > 7.5 ? par : (b >> uint(7. - tr)) & 1u;
    if (on == 1u) {
      vec2 q = abs(vec2(fx - .5, fy - .5)) / vec2(.36, .3);
      float w = px * 1.4;
      bits = (1. - smoothstep(1. - w, 1. + w, max(q.x, q.y))) * clamp(1.6 - px, 0., 1.);
    }
    bits = mix(bits, on == 1u ? .45 : .0, clamp(px * 1.5 - .5, 0., 1.));
  }
  float letters = 0.;
  if (band > 0. && y < band && (data || label)) {
    vec2 f = vec2(fx, 1. - (y - .03) / (band - .04));
    if (f.y > 0. && f.y < 1.) {
      float lod = max(0., log2(40. * px));
      float s = textureLod(uGlyphs, vec3(f, float(d.b)), lod).r;
      letters = clamp((s - (label ? .42 : .47)) / clamp(px * 1.43, .02, .5) + .5, 0., 1.);
    }
  }
  vec3 base = OXIDE * mix(.5, 1.25, lum) + film(1150., nv) * .13;
  base += .28 * pow(clamp(dot(N, normalize(uLight + V)), 0., 1.), 30.) * sh;
  float edge = min(y, 1. - y) / max(fwidth(y), 1e-5);
  vec3 lit = hot ? vec3(1., .93, .55) : vec3(.97, .86, .86);
  vec3 o = mix(base, lit, max(bits * .88, letters * .95) * (ghost ? .3 : 1.));
  o = mix(INK, o, clamp(edge * .7, 0., 1.));
  oCol = vec4(mix(PAPER, o, uAlpha), 1.);
  oAux = vec4(.5, .5, vDepth, .75);
}`,
};

export const quad = `${head}
layout(location=0) in vec2 aPos;
out vec2 vUv;
void main() { vUv = aPos * .5 + .5; gl_Position = vec4(aPos, 0., 1.); }`;

// Outlines, contact shadow, and down to the size of the screen.
export const print = `${head}${colour}
uniform sampler2D uCol, uAux;
uniform vec4 uRect;                // part of the source to show: offset, size
uniform float uEdge, uScale;
uniform vec4 uLens;                // centre and radius in pixels of the target; w: 1 = this is the lens
in vec2 vUv;
out vec4 o;
vec3 nrm(vec2 e) { vec2 n = e * 2. - 1.; return vec3(n, sqrt(max(0., 1. - dot(n, n)))); }
void main() {
  vec2 uv = uRect.xy + vUv * uRect.zw;
  vec2 px = 1. / vec2(textureSize(uCol, 0));
  if (uLens.w > .5) {
    float r = length(gl_FragCoord.xy - uLens.xy) / uLens.z;
    if (r > 1.) discard;
  }
  // box filter from the bigger buffer
  vec3 c = vec3(0.);
  if (uScale > 1.2) {
    vec2 h = px * uScale * .25;
    c = .25 * (texture(uCol, uv + h).rgb + texture(uCol, uv - h).rgb + texture(uCol, uv + vec2(h.x, -h.y)).rgb + texture(uCol, uv + vec2(-h.x, h.y)).rgb);
  } else c = texture(uCol, uv).rgb;
  vec4 a = texture(uAux, uv);
  float z = a.z, e = 0.;
  vec2 w = px * uEdge;
  vec4 l = texture(uAux, uv - vec2(w.x, 0.)), r = texture(uAux, uv + vec2(w.x, 0.)), t = texture(uAux, uv + vec2(0., w.y)), b = texture(uAux, uv - vec2(0., w.y));
  float lap = abs(l.z + r.z - 2. * z) + abs(t.z + b.z - 2. * z);
  e = smoothstep(.035, .13, lap / (.25 + z * .035));
  vec3 n = nrm(a.xy);
  float crease = (1. - dot(nrm(l.xy), nrm(r.xy))) + (1. - dot(nrm(t.xy), nrm(b.xy)));
  if (a.w > .9 && l.w > .9 && r.w > .9) e = max(e, .7 * smoothstep(.35, 1.1, crease));
  if (max(max(l.w, r.w), max(a.w, max(t.w, b.w))) < .6 && a.w < .6 && a.w > .4) e = 0.;
  // contact shadow
  float ao = 0.;
  float R = uLens.w > .5 ? 0. : 1.;
  if (R > 0.) {
    float an = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) * 6.2832;
    for (int i = 0; i < 12; i++) {
      float f = (float(i) + .5) / 12., q = an + float(i) * 2.39996;
      vec2 s = uv + vec2(cos(q), sin(q)) * sqrt(f) * vec2(textureSize(uCol, 0).y) / vec2(textureSize(uCol, 0)) * .55 / z;
      vec4 q4 = texture(uAux, s); float dz = (a.w < .9 && q4.w < .9) ? 0. : z - q4.z;
      ao += smoothstep(.02, .12, dz) * smoothstep(1.1, .25, dz);
    }
    ao /= 12.;
  }
  c *= mix(vec3(1.), INK * 1.6, ao * .55);
  c = mix(c, INK, e * .92);
  o = vec4(c, 1.);
}`;
