// What is on the tape.  A record is written as one block: a byte per column,
// eight bits and odd parity across, the same letters beside them, and the
// record's offset in front.  Blocks are separated by a gap, as on real tape.
import { glyphOf } from './engraving.js';

export const PER_UNIT = 8.5;     // byte columns per unit of length
const DATA = 1, LABEL = 2, GHOST = 4, HOT = 8;

// logs: one array of records per tape.  Returns the texture and where every
// record starts, in columns.
export function write(logs, { ghost = () => false, hot = () => false, label = true, gap = 4 } = {}) {
  const laid = logs.map((log) => {
    const cols = [], at = [];
    for (const r of log) {
      if (r.marker) { at.push([cols.length, 0]); continue; }
      const tag = label ? String(r.offset) : '';
      for (const c of tag) cols.push([0, LABEL, glyphOf(c)]);
      if (label) cols.push([0, 0, 0]);
      const g = (ghost(r) ? GHOST : 0) | (hot(r) ? HOT : 0), from = cols.length;
      const v = r.value ?? [];
      for (const b of v) cols.push([b, DATA | g, b >= 32 && b < 127 ? b - 32 : glyphOf('·')]);
      at.push([from, v.length]);
      for (let i = 0; i < gap; i++) cols.push([0, 0, 0]);
    }
    return { cols, at };
  });
  return laid;
}

// A window of `n` columns starting at column `from` of each tape (tape motion
// is the shader's business; this only has to change when the window does).
export function windowOf(laid, from, n) {
  const out = new Uint8Array(laid.length * n * 4);
  laid.forEach((t, r) => {
    for (let i = 0; i < n; i++) {
      const c = t.cols[from + i];
      if (c) out.set([c[0], c[1], c[2]], (r * n + i) * 4);
    }
  });
  return out;
}
