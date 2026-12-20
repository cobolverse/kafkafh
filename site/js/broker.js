// A Kafka broker small enough to live in a web page: topics, partitions,
// offsets and consumer groups.  No network, no replication, no retention.
// site/wasm/rdkafka_page.c is its only Kafka client; the page also writes to
// it directly, as "another program" would.

// librdkafka's default partitioner is consistent_random: CRC-32 of the key,
// and a random partition when there is no key.
const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
export function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export class Broker {
  constructor() {
    this.up = true;
    this.topics = new Map(); // name -> [partition]; partition = { log: [record] }
    this.groups = new Map(); // "group\0topic\0partition" -> offset
    this.waiters = new Set();
    this.listeners = new Set();
    this.last = null;        // the record handed out most recently
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(e) { for (const f of this.listeners) f(e); }

  partitions(t) { return this.topics.get(t)?.length ?? 0; }
  create(t, n) {
    if (this.topics.has(t)) return false;
    this.topics.set(t, Array.from({ length: n }, () => ({ log: [] })));
    this.emit({ type: 'create', topic: t, partitions: n });
    return true;
  }
  drop(t) {
    this.topics.delete(t);
    for (const k of this.groups.keys()) if (k.split('\0')[1] === t) this.groups.delete(k);
    this.emit({ type: 'drop', topic: t });
  }
  produce(t, key, value) {
    if (!this.topics.has(t)) this.create(t, 1);
    const parts = this.topics.get(t);
    const p = key && key.length ? crc32(key) % parts.length : Math.floor(Math.random() * parts.length);
    const rec = { offset: parts[p].log.length, key, value, time: Date.now() };
    parts[p].log.push(rec);
    this.emit({ type: 'produce', topic: t, partition: p, record: rec });
    for (const w of [...this.waiters]) w();
    return p;
  }
  // A transaction marker takes up an offset but is never delivered.
  marker(t, p) {
    const log = this.topics.get(t)[p].log;
    log.push({ offset: log.length, marker: true });
  }
  low() { return 0; }
  high(t, p) { return this.topics.get(t)?.[p]?.log.length ?? 0; }
  fetch(t, p, from) {
    const log = this.topics.get(t)?.[p]?.log ?? [];
    for (let o = Math.max(0, from); o < log.length; o++) if (!log[o].marker) { this.last = { topic: t, partition: p, offset: o }; return log[o]; }
    return null;
  }
  committed(g, t, p) { return this.groups.get(`${g}\0${t}\0${p}`) ?? -1; }
  commit(g, t, p, off) {
    this.groups.set(`${g}\0${t}\0${p}`, off);
    this.emit({ type: 'commit', group: g, topic: t, partition: p, offset: off });
  }
  setUp(up) { this.up = up; this.emit({ type: up ? 'up' : 'down' }); for (const w of [...this.waiters]) w(); }

  // Resolves after `ms`, or as soon as somebody produces.
  wait(ms) {
    return new Promise((done) => {
      const end = () => { clearTimeout(t); this.waiters.delete(end); done(); };
      const t = setTimeout(end, ms);
      this.waiters.add(end);
    });
  }
}
