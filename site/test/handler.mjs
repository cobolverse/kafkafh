// The checks of test/e2e.sh that don't need a real broker, run on the page's
// version of the handler.  It needs no Docker, so it's also a quick test of
// src/kafkafh.c.        node site/test/handler.mjs build/site
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Broker } from '../js/broker.js';
import { run } from '../js/runner.js';

const dir = resolve(process.argv[2] ?? 'build/site');
const factory = (await import(pathToFileURL(join(dir, 'wasm/kafkafh.mjs')))).default;
const module = await WebAssembly.compile(readFileSync(join(dir, 'wasm/kafkafh.wasm')));
const broker = new Broker(), bytes = (s) => new TextEncoder().encode(s);
const go = async (program, env = {}, files = {}) => {
  const out = [];
  const r = await run({ program, env, files, broker, factory, module, onOut: (s) => out.push(s) }).done;
  return { text: out.join('\n'), files: r.files };
};
let failed = 0;
const check = (name, want, got) => {
  const ok = got.includes(want); failed += !ok;
  console.log(ok ? `ok   ${name}` : `FAIL ${name}\n     expected: ${want}\n     got:      ${got}`);
};
const orders = 'ORD00001 widgets      12  4.50\nORD00002 gadgets       3 19.99\nORD00003 sprockets   144  0.25\n';
const kread = (dd, files) => go('kread', { DD_ORDERSIN: dd }, files);
const kcheck = (mode, topic, n) => go('kcheck', { DD_KTOPIC: `Kafka:${topic}`, KCHECK_MODE: mode, ...(n ? { KCHECK_COUNT: String(n) } : {}) });
const kstat = (mode, topic, optional) => go('kstat', { [optional ? 'DD_KSTATOPT' : 'DD_KSTAT']: `Kafka:${topic}`, KSTAT_MODE: mode, ...(optional ? { KSTAT_OPT: 'Y' } : {}) });

check('kwrite writes 3 records', 'wrote 000003 records', (await go('kwrite', {}, { 'orders.txt': orders })).text);
check('key=1:8 sets the message key', 'ORD00001', new TextDecoder().decode(broker.topics.get('orders')[0].log[0].key));
const back = await kread('Kafka:orders');
check('kread reads 3 records', 'read 000003 records', back.text);
check('records come back unchanged', 'same', new TextDecoder().decode(back.files['received.txt']) === orders ? 'same' : 'different');
check('group resumes after commit', 'read 000000 records', (await kread('Kafka:orders')).text);
check('from=beginning re-reads all', 'read 000003 records', (await kread('Kafka:orders?from=beginning')).text);
check('same program reads disk file', 'read 000003 records', (await kread('orders.txt', { 'orders.txt': orders })).text);

check('write 1000 binary records', 'WROTE=00001000 CLOSE-STATUS=00', (await kcheck('WRITE', 'bin', 1000)).text);
check('read them back in order', 'READ=00001000 SUM=0000000000500500 BAD=00000000 ORDERED=Y CLOSE-STATUS=00', (await kcheck('READ', 'bin')).text);
await kcheck('WRITE', 'bin', 5);
check('next run reads only new records', 'READ=00000005 SUM=0000000000000015 BAD=00000000', (await kcheck('READ', 'bin')).text);

check('write 999 keyed records', 'WROTE=00000999 CLOSE-STATUS=00', (await kcheck('WRITE', 'part?partitions=3&key=9:4', 999)).text);
check('read all 999 across partitions', 'READ=00000999 SUM=0000000000499500 BAD=00000000', (await kcheck('READ', 'part?group=g')).text);
check('all partitions committed', 'READ=00000000', (await kcheck('READ', 'part?group=g')).text);

setTimeout(() => kcheck('WRITE', 'bin', 7), 400);
check('follow= picks up records written after OPEN', 'READ=00000007 SUM=0000000000000028', (await kcheck('READ', 'bin?follow=1200')).text);

// a transaction's marker takes up the last offset and is never delivered
broker.create('txn', 1); broker.produce('txn', null, bytes('one')); broker.produce('txn', null, bytes('two')); broker.marker('txn', 0);
check('reads up to a transaction marker', 'read 000002 records', (await kread('Kafka:txn?timeout=500')).text);
check('...and commits past it', 'read 000000 records', (await kread('Kafka:txn?timeout=500')).text);

check('OPEN INPUT, no such topic: 35', 'OPEN=35', (await kstat('INPUT', 'none1')).text);
check('OPTIONAL, no such topic: 05 then 10', 'OPEN=05 READ=10 CLOSE=00', (await kstat('INPUT', 'none2', true)).text);
check('OPEN EXTEND, no such topic: 35', 'OPEN=35', (await kstat('EXTEND', 'none3')).text);
check('OPTIONAL EXTEND creates it: 05', 'OPEN=05 WRITE=00 CLOSE=00', (await kstat('EXTEND', 'none4', true)).text);
check('OPEN OUTPUT creates the topic', 'OPEN=00 WRITE=00 CLOSE=00', (await kstat('OUTPUT', 'new')).text);
check('...and it reads back', 'OPEN=00 READ=00 REC=hello', (await kstat('INPUT', 'new')).text);
check('OPEN I-O: 37', 'OPEN=37', (await kstat('IO', 'new')).text);
check('bad option: 31', 'OPEN=31', (await kstat('INPUT', 'new?key=x')).text);
check('unknown client property: 31', 'OPEN=31', (await kstat('INPUT', 'new?akcs=all')).text);
check('record longer than FD: 04', 'READ=04 REC=ORD00001 w', (await kstat('INPUT', 'orders?from=beginning')).text);
broker.setUp(false);
check('no broker: 30', 'OPEN=30', (await kstat('INPUT', 'orders?timeout=300')).text);
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
