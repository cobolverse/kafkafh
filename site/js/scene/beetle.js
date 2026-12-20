// Where every part is at a given moment: reels turning in the drive, six legs
// walking under the beetle.
import { TAU, clamp, mix, smooth, add, sub, mul, mad, dot, cross, norm, len, mix3, ident, mmul, chain, trans, scale, rotX, rotY, rotZ, frame, apply, rotate } from './math.js';
import { LEGS, REEL, FEELER_ROOT } from './shapes.js';

const HEIGHT = 1.14;             // of the body over the ground
const STRIDE = 1.25, DUTY = 0.62; // step length, share of a cycle on the ground
export const CYCLE = STRIDE / DUTY;

const about = (p, r) => chain(trans(...p), r, trans(-p[0], -p[1], -p[2]));
const seg = (a, b, up) => {       // frame with z along a->b
  const z = norm(sub(b, a)), x = norm(cross(up, z));
  return frame(x, cross(z, x), z, a);
};

// s: { time, walk (distance), gait 0..1, reelL, reelR, jaw 0..1, look [x,y],
//      fly 0..1, flip 0..1, feel, crouch }
export function pose(s) {
  const B = {}, t = s.time;
  const breathe = Math.sin(t * 1.7) * 0.012, bob = Math.sin((s.walk / CYCLE) * TAU * 2) * 0.02 * s.gait;
  const fly = smooth(0, 1, s.fly), flip = s.flip;
  // on its back, like Gregor: turned over, resting on the shell
  const roll = flip * Math.PI + flip * Math.sin(t * 2.1) * 0.07 + Math.sin((s.walk / CYCLE) * TAU) * 0.018 * s.gait;
  const h = mix(HEIGHT + breathe + bob - 0.25 * (s.crouch ?? 0), 0.63, flip) + fly * (1.5 + 0.14 * Math.sin(t * 3.1)) + Math.sin(Math.PI * clamp(flip)) * 0.9;
  const body = chain(trans(0, h, 0), rotX(-0.035 - fly * 0.22), rotZ(roll));
  B.still = ident();
  B.body = body;
  B.reelL = about([-REEL.x, REEL.y, 0], rotZ(-s.reelL));
  B.reelR = about([REEL.x, REEL.y, 0], rotZ(-s.reelR));
  const look = s.look ?? [0, 0];
  const head = mmul(body, about([0, 0, 1.75], mmul(rotY(look[0] * 0.28 + Math.sin(t * 0.6) * 0.03), rotX(-look[1] * 0.14 + 0.03 * Math.sin(t * 0.9)))));
  B.head = head;
  const bite = 0.2 * s.jaw + 0.03 * Math.sin(t * 1.3);
  for (const [side, k] of [['R', 1], ['L', -1]]) {
    B['jaw' + side] = mmul(head, about([k * 0.26, 0, 2.46], rotY(k * bite)));
    const tw = s.feel ?? 0;
    B['feeler' + side] = chain(head, trans(k * FEELER_ROOT[0], FEELER_ROOT[1], FEELER_ROOT[2]),
      rotY(k * (0.12 * Math.sin(t * 1.9 + k) + 0.25 * tw * Math.sin(t * 7 + k * 1.3))), rotX(0.1 * Math.sin(t * 2.3 + k * 2) + 0.22 * tw * Math.sin(t * 9 + k)));
    // elytra hinge at the shoulders: up, out and forward
    B['shell' + side] = mmul(body, about([k * 0.34, 0.42, 0.5], chain(rotY(k * -1.0 * fly), rotX(0.62 * fly), rotZ(k * 0.5 * fly))));
    const beat = Math.sin(t * 34 + 0.2) * 0.62 * smooth(0.55, 1, s.fly), open = smooth(0.35, 0.95, s.fly);
    B['wing' + side] = chain(body, trans(0, 0.46, 0.25), rotZ(k * (beat + 0.1)), rotY(k * mix(1.35, 0.12, open)), scale(Math.max(0.0001, open)));
  }
  // ---- legs: alternating tripods, as insects do
  const cyc = s.walk / CYCLE;
  const kick = s.kick ?? 0;
  LEGS.forEach((g, i) => {
    for (const k of [1, -1]) {
      const side = k > 0 ? 'R' : 'L', phase = (((cyc + ((i + (k > 0 ? 0 : 1)) % 2) * 0.5 + i * 0.03) % 1) + 1) % 1;
      let dz, lift = 0;
      if (phase < DUTY) dz = STRIDE * (0.5 - phase / DUTY);
      else { const q = (phase - DUTY) / (1 - DUTY), e = q * q * (3 - 2 * q); dz = STRIDE * (-0.5 + e); lift = Math.sin(Math.PI * q) * 0.42; }
      const hip = apply(body, [k * g.hip[0], g.hip[1], g.hip[2]]);
      let foot = [k * g.foot[0], lift * s.gait + 0.05, g.foot[2] + dz * s.gait];
      // in the air, or helpless on its back, the legs belong to the body
      const free = Math.max(flip, smooth(0.15, 0.6, s.fly));
      if (free > 0) {
        const w = t * (flip > 0.5 ? 7 : 2) + i * 2.1 + k * 0.9, amp = flip > 0.5 ? 1 : 0.2;
        const local = flip > 0.5
          ? [k * (1.25 + 0.28 * Math.sin(w) * amp), -1.45 + 0.3 * Math.cos(w * 1.1) * amp, g.foot[2] * 0.55 + 0.4 * Math.sin(w * 0.9 + 1) * amp]
          : [k * (1.35 + 0.06 * Math.sin(w)), -0.95, g.foot[2] * 0.72 - 0.35];
        foot = mix3(foot, apply(body, local), free);
      }
      if (kick && !free) foot = mad(foot, [0, 0.25 * Math.max(0, Math.sin(t * 11 + i * 2 + k)), 0.1 * Math.sin(t * 9 + i)], kick);
      // two-bone reach from hip to foot, knee upwards (or outwards)
      const up = norm(add(mul(rotate(body, [0, 1, 0]), 1), rotate(body, [k * 0.35, 0, 0])));
      let d = sub(foot, hip), L = len(d);
      const max = (g.femur + g.tibia) * 0.985;
      if (L > max) { foot = mad(hip, d, max / L); d = sub(foot, hip); L = max; }
      const x = (g.femur ** 2 - g.tibia ** 2 + L * L) / (2 * L), y = Math.sqrt(Math.max(0, g.femur ** 2 - x * x)), dir = mul(d, 1 / L);
      const side_ = norm(mad(up, dir, -dot(up, dir)));
      const knee = add(hip, add(mul(dir, x), mul(side_, y)));
      B[`femur${i}${side}`] = seg(hip, knee, side_);
      B[`tibia${i}${side}`] = seg(knee, foot, side_);
      const out = norm([d[0], 0, d[2]]);
      let toe = mad(foot, norm([out[0] * 0.75, 0, out[2] * 0.55 + (i === 2 ? -0.5 : 0.45)]), g.toe);
      toe[1] = foot[1] + lift * 0.25 * s.gait - 0.02;
      if (free > 0) toe = mix3(toe, mad(foot, norm(add(mul(dir, 0.6), rotate(body, [k * 0.5, -0.25, 0]))), g.toe), free);
      B[`tarsus${i}${side}`] = seg(foot, toe, [0, 1, 0]);
    }
  });
  return B;
}
