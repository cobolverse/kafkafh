// The live run: the form, the listing, the terminal, and the beetle acting out
// what the handler reports.
import { Broker } from './broker.js';
import { run, OPS } from './runner.js';
import { MOUTH, TAIL, PER_UNIT } from './stage.js';

const TOPIC = 'orders', GROUP = 'cobol';
const SEED = ['ORD00001 widgets      12  4.50', 'ORD00002 gadgets       3 19.99', 'ORD00003 sprockets   144  0.25', 'ORD00004 cogs          7  2.10', 'ORD00005 springs      60  0.80', 'ORD00006 levers        2 31.00'];
const DISK = 'ORD00001 widgets      12  4.50\nORD00002 gadgets       3 19.99\nORD00003 sprockets   144  0.25\n';
const SAID = {
  '00': 'It worked.', '04': 'The message and the record have different lengths.', '05': 'Optional topic, not there.', 10: 'AT END.',
  30: 'The broker, a delivery or a commit failed.', 31: 'Bad topic name or option.', 35: 'No such topic, or no such file.', 37: 'A topic can’t be opened I-O.',
};
const $ = (s) => document.querySelector(s);
const bytes = (s) => new TextEncoder().encode(s);
const text = (b) => new TextDecoder().decode(b).replace(/\0/g, ' ').trimEnd();
const isTopic = (n) => /^kafka:/i.test(n);

export class LiveRun {
  constructor(stage) {
    this.stage = stage; this.broker = new Broker(); this.job = null; this.marks = []; this.pins = $('#pins');
    this.broker.on((e) => this.heard(e));
    this.seed(1); this.sources = {};
    $('#job').addEventListener('submit', (e) => { e.preventDefault(); this.start(); });
    $('#kill').addEventListener('click', () => this.kill());
    for (const r of document.querySelectorAll('[name=program]')) r.addEventListener('change', () => this.choose());
    for (const b of document.querySelectorAll('[data-dd]')) b.addEventListener('click', () => { $('#dd').value = b.dataset.dd; this.named(); this.start(); });
    $('#dd').addEventListener('input', () => this.named());
    $('#quick').checked = stage?.still.matches ?? false;
    $('#other').addEventListener('submit', (e) => { e.preventDefault(); this.write(); });
    $('#plug').addEventListener('change', (e) => this.broker.setUp(!e.target.checked));
    $('#three').addEventListener('change', () => this.reset());
    $('#reset').addEventListener('click', () => this.reset());
    if (stage) stage.onframe = () => this.pinUp();
    this.choose(); this.tell();
  }
  get program() { return $('[name=program]:checked').value; }
  get quick() { return $('#quick').checked; }

  seed(n) {
    this.broker.create(TOPIC, n);
    for (const r of SEED) this.broker.produce(TOPIC, bytes(r.slice(0, 8)), bytes(r));
    this.snapshot = null; this.group = GROUP;
    this.lay(); this.park(true);
  }
  reset() {
    this.stop(); this.broker.setUp(true); $('#plug').checked = false;
    this.broker.drop(TOPIC); this.seed($('#three').checked ? 3 : 1);
    this.status('--', 'A fresh topic with six records.'); $('#out code').textContent = ''; this.tell(); this.act({ flip: 0 });
  }
  act(o) { if (this.stage) { Object.assign(this.stage.live, o); this.stage.dirty = true; } }

  // ---- the tape under the beetle
  lay(hot = null) {
    const logs = (this.broker.topics.get(TOPIC) ?? []).map((p) => p.log);
    if (!logs.length) return;
    const tag = new Map(); logs.forEach((l, p) => l.forEach((r) => tag.set(r, [p, r.offset])));
    this.stage?.setTapes(logs, {
      ghost: (r) => this.snapshot && tag.get(r)[1] >= this.snapshot[tag.get(r)[0]],
      hot: (r) => hot && tag.get(r)[0] === hot[0] && tag.get(r)[1] === hot[1],
    });
  }
  next(p) { const c = this.broker.committed(this.group, TOPIC, p); return c < 0 ? 0 : c; }
  // Put the mouth in front of the first record the group hasn't read.
  async park(now = false) {
    if (!this.stage) return;
    await Promise.all(this.stage.tapes.map((t, p) => { t.hide = 1e9; return this.walkTo(p, this.stage.recordAt(p, this.next(p)) - MOUTH - 4, now || this.quick ? 0 : 700); }));
  }
  walkTo(p, pos, ms) {
    const s = this.stage, t = s?.tapes[p];
    if (!t) return Promise.resolve();
    const from = t.pos, way = (pos - from) / PER_UNIT;
    if (ms <= 0 || Math.abs(way) < 0.01) { t.pos = pos; s.walk += s.still.matches ? 0 : way * 0.2; s.dirty = true; return Promise.resolve(); }
    const job = this.job, t0 = performance.now(), w0 = s.walk;
    s.live.busy = true;
    return new Promise((done) => {
      let last = 0;
      const step = (now) => {
        const q = Math.min(1, Math.max(0, (now - t0) / ms)), e = q < 0.5 ? 2 * q * q : 1 - (2 - 2 * q) ** 2 / 2;
        t.pos = from + (pos - from) * e; s.walk += way * (e - last); last = e; s.dirty = true;
        if (q < 1 && s.tapes[p] === t && this.job === job) requestAnimationFrame(step); else { t.pos = this.job === job ? pos : t.pos; s.live.busy = false; done(); }
      };
      requestAnimationFrame(step);
    });
  }
  // flags on the tape: where the group's next run starts, where this run ends
  pinUp() {
    const s = this.stage, want = [];
    if (s.inRun > 0.6 && s.live.morph === 1 && s.now.morph > 0.95 && s.live.flip < 0.5) {
      s.tapes.forEach((t, p) => {
        want.push(['at', p, s.recordAt(p, this.next(p)) - 3, s.docked || s.tapes.length > 1 ? `${this.group}: ${this.next(p)}` : `group ${this.group} starts here`]);
        if (this.snapshot) want.push(['end', p, s.recordAt(p, this.snapshot[p]) - 2, s.docked || s.tapes.length > 1 ? 'end' : 'end of file, noted at OPEN']);
      });
    }
    while (this.pins.children.length < want.length) { const d = document.createElement('div'); d.append(document.createElement('span')); this.pins.append(d); }
    const k = s.ratio, strip = s.strips;
    [...this.pins.children].forEach((d, i) => {
      const w = want[i]; if (!w) { d.hidden = true; return; }
      const [kind, p, col, label] = w, at = s.place(p, col), side = strip[p].width / 2;
      const [x, y, z] = s.press.project([at[0] + side, 0, at[2]]);
      d.hidden = Math.abs(at[2]) > 7.4 || z < 1 || x / k < (s.docked ? 0 : s.css[0] * 0.5) || x / k > s.css[0] - 40;
      d.className = `pin ${kind}${x / k > s.css[0] - 230 ? ' left' : ''}`; d.style.transform = `translate(${(x / k).toFixed(1)}px, ${(y / k).toFixed(1)}px)`;
      if (d.firstChild.textContent !== label) d.firstChild.textContent = label;
    });
  }

  // ---- the form
  async choose() {
    const p = this.program;
    $('#reading').hidden = p !== 'kread'; $('#writing').hidden = p !== 'kwrite'; $('#go').textContent = `Run ${p}`;
    this.named();
    const src = (this.sources[p] ??= await fetch(`examples/${p}.cob`).then((r) => r.text()));
    if (this.program !== p) return;
    const ol = $('#listing ol'); ol.replaceChildren(...src.trimEnd().split('\n').map((l) => { const li = document.createElement('li'); li.textContent = l.slice(6) || ' '; if (/^\s*\*>/.test(l)) li.className = 'remark'; return li; }));
    $('#listing').scrollTop = 0;
  }
  named() {
    const topic = this.program === 'kwrite' || isTopic($('#dd').value.trim());
    this.act({ morph: topic ? 1 : 0 });
  }
  status(code, said) { $('#code').textContent = code; $('#said').textContent = said; $('#status').className = /^0/.test(code) || code === '10' ? 'good' : /^\d/.test(code) ? 'bad' : ''; }
  print(line, err) { const s = document.createElement('span'); if (err) s.className = 'err'; s.textContent = line + '\n'; const o = $('#out'); o.firstElementChild.append(s); o.scrollTop = o.scrollHeight; }
  tell() {
    const logs = this.broker.topics.get(TOPIC) ?? [], n = logs.reduce((a, p) => a + p.log.length, 0), left = logs.reduce((a, p, i) => a + Math.max(0, p.log.length - this.next(i)), 0);
    $('#where').textContent = !this.broker.up ? 'The broker is unplugged. Whatever needs it waits for timeout=, 10 seconds by default, then gets status 30.'
      : `orders holds ${n} records. Group ${this.group} has ${left === 0 ? 'read them all' : left === n ? 'read none of them' : `${left} left to read`}.`;
  }
  heard(e) {
    if (e.topic === TOPIC && e.type === 'produce' && !this.writing && this.stage) { this.lay(); }
    if (e.type === 'up' || e.type === 'down') this.act({ down: e.type === 'down' ? 1 : 0 });
    if (document.readyState !== 'loading') this.tell();
  }
  write() {
    const t = $('#text').value; if (!t) return;
    if (!this.broker.up) { $('#where').textContent = 'The broker is unplugged. Nobody can write to it.'; return; }
    this.broker.produce(TOPIC, bytes(t.slice(0, 8)), bytes(t));
    $('#text').value = t.replace(/\d{5}/, (d) => String(+d + 1).padStart(5, '0'));
  }

  // ---- a job
  async load() {
    return (this.wasm ??= (async () => {
      const [m, module] = await Promise.all([import('../wasm/kafkafh.mjs'), WebAssembly.compileStreaming(fetch('wasm/kafkafh.wasm')).catch(async () => WebAssembly.compile(await (await fetch('wasm/kafkafh.wasm')).arrayBuffer()))]);
      return { factory: m.default, module };
    })().catch((e) => { this.wasm = null; throw e; }));
  }
  stop() { this.job?.kill(); this.job = null; this.writing = false; $('#kill').disabled = true; this.act({ busy: false, jaw: 0, feel: 0 }); }
  mark(line) { const L = $('#listing'), li = L.querySelectorAll('li'), old = L.querySelector('.now'); old?.classList.remove('now'); const x = li[line - 1]; if (!x) return; x.classList.add('now'); const y = x.offsetTop - L.clientHeight * 0.45; if (Math.abs(L.scrollTop - y) > L.clientHeight * 0.28) L.scrollTop = y; }

  async start() {
    this.stop();
    const prog = this.program, dd = $('#dd').value.trim(), env = prog === 'kread' ? { DD_ORDERSIN: dd } : {};
    const token = (this.token = {}), ours = () => this.token === token;
    $('#out code').textContent = ''; $('.result').scrollIntoView({ block: 'nearest' });
    this.print(prog === 'kread' ? `$ DD_ORDERSIN='${dd}' ./kread` : '$ ./kwrite');
    let lib; try { lib = await this.load(); } catch (e) { this.print(`The WebAssembly module didn’t load: ${e.message}. Try again.`, true); return; }
    if (!ours()) return;
    const topicName = /^kafka:([^?]*)/i.exec(prog === 'kread' ? dd : 'Kafka:orders')?.[1];
    this.group = prog === 'kread' ? /[?&]group=([^&]+)/.exec(dd)?.[1] ?? GROUP : this.group;
    this.snapshot = null; this.act({ flip: 0, feel: 0, morph: topicName !== undefined ? 1 : 0 }); this.lay(); this.tell();
    const beats = () => (this.quick ? 0 : 1), sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : undefined);
    const again = /[?&]from=beginning/.test(dd) && prog === 'kread';
    const mine = (n) => isTopic(n) || (n === 'ORDERSIN' && isTopic(dd));
    let file = '', steps = 0, shown = performance.now();
    const breathe = async () => { if (this.quick && performance.now() - shown > 30) { await new Promise(requestAnimationFrame); shown = performance.now(); } };
    this.writing = prog === 'kwrite';
    const job = (this.job = run({
      program: prog, env, broker: this.broker, ...lib,
      files: { 'orders.txt': prog === 'kwrite' ? $('#disk').value.replace(/\n*$/, '\n') : DISK },
      onOut: (s, e) => ours() && this.print(s, e),
      onStmt: async (line) => { steps++; if (!this.quick || steps < 400) this.mark(line); await (beats() ? sleep(75) : breathe()); },
      onCall: async (op, fcd, name) => {
        file = name; const verb = OPS[op] ?? op.toString(16);
        if (mine(name) && topicName === TOPIC && verb === 'OPEN INPUT') { // what the handler is about to ask the broker
          this.snapshot = this.broker.topics.get(TOPIC).map((p) => p.log.length); this.lay();
        }
        if (beats() && mine(name)) this.act({ feel: verb.startsWith('OPEN') ? 1 : 0, jaw: verb === 'READ' ? 1 : 0 });
      },
      onReturn: async (op, fcd, st, rec) => {
        const verb = OPS[op] ?? op.toString(16), topic = mine(file);
        if (topic || prog === 'kread' && verb === 'READ' || st[0] !== '0') this.status(st, `${verb} ${topic ? topicName : file === 'ORDERSIN' ? dd : file}. ${st[0] === '0' && verb === 'READ' && st === '00' ? text(rec) : SAID[st] ?? ''}`);
        if (!topic || topicName !== TOPIC || !this.stage) { if (beats()) await sleep(verb === 'READ' && file === 'ORDERSIN' ? 420 : 60); return; }
        const s = this.stage, ms = beats() * 780;
        if (verb === 'OPEN INPUT' && st === '00') {
          await Promise.all(s.tapes.map((t, p) => this.walkTo(p, s.recordAt(p, again ? 0 : this.next(p)) - MOUTH - 4, beats() * 500)));
          this.act({ feel: 0 });
        } else if (verb === 'READ' && st[0] === '0') {
          const { partition: p, offset: o } = this.broker.last;
          if (beats()) this.lay([p, o]);
          const end = s.recordAt(p, o) + rec.length + 2;
          this.act({ jaw: 1 }); if (beats()) await sleep(110); this.act({ jaw: 0 });
          await this.walkTo(p, end - MOUTH, ms);
        } else if (verb === 'READ') { this.act({ jaw: 0, feel: st === '10' ? 1 : 0 }); await sleep(beats() * 900); this.act({ feel: 0 }); }
        else if (verb === 'OPEN OUTPUT') {
          s.tapes.forEach((t, p) => { const end = s.recordAt(p, 1e9); t.hide = 1e9; t.tail = TAIL / PER_UNIT; this.walkTo(p, end - TAIL, beats() * 900); });
          await sleep(beats() * 920); this.act({ feel: 0 });
        } else if (verb === 'WRITE') {
          const logs = this.broker.topics.get(TOPIC), p = logs.findIndex((l) => l.log.at(-1) && l.log.at(-1).time && l.log.length !== s.laid[this.broker.topics.get(TOPIC).indexOf(l)]?.at.length);
          if (p >= 0) { const start = s.recordAt(p, logs[p].log.length - 1); s.tapes[p].hide = start - 4; this.lay([p, logs[p].log.length - 1]); await this.walkTo(p, s.recordAt(p, 1e9) - TAIL, ms); s.tapes[p].hide = 1e9; }
        } else if (verb === 'CLOSE') { this.lay(); this.tell(); await sleep(beats() * 500); }
      },
    }));
    $('#kill').disabled = false;
    const r = await job.done;
    if (!ours() || r.killed) return;
    this.writing = false; this.print(`exit ${r.code}`, r.code !== 0);
    $('#kill').disabled = true; this.job = null; this.lay(); this.tell(); this.act({ jaw: 0, feel: 0 });
    $('#listing .now')?.classList.remove('now');
  }
  kill() {
    const reading = this.program === 'kread' && isTopic($('#dd').value);
    this.token = null; this.stop(); this.lay();
    this.print('Killed', true);
    this.status('--', reading ? 'Killed before CLOSE. Nothing was committed, so the next run reads these records again.' : 'Killed. What was already written stays written.');
    if (reading) this.act({ flip: 1 });
    this.snapshot = null; this.tell();
  }
}
