// Opens the built page in Chrome, without a GPU, and uses it.
//   npm install --no-save playwright-core && node site/test/page.mjs build/site
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const dir = resolve(process.argv[2] ?? 'build/site');
const TYPE = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const server = createServer(async (q, r) => {
  const path = new URL(q.url, 'http://x').pathname;
  try { const b = await readFile(join(dir, path.endsWith('/') ? path + 'index.html' : path)); r.writeHead(200, { 'content-type': TYPE[extname(path)] ?? 'text/html' }); r.end(b); } catch { r.writeHead(404); r.end(); }
}).listen(0, '127.0.0.1');
await new Promise((ok) => server.once('listening', ok));
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'] });
const errors = [];
let failed = 0;
const check = (name, ok, got = '') => { failed += !ok; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${got}`}`); };

for (const [label, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 800 }]]) {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' || m.text().startsWith('No drawing')) errors.push(`${label}: ${m.text()}`); });
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`${label}: ${r.status()} ${r.url()}`); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction('window.kafkafh', null, { timeout: 120000 });
  check(`${label}: the drawing is up`, await page.evaluate('!!kafkafh.stage && document.documentElement.classList.contains("drawn")'));
  check(`${label}: nothing sticks out sideways`, await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), await page.evaluate('document.documentElement.scrollWidth'));
  // the drawing is slow on a CPU and not needed for the rest
  await page.evaluate('kafkafh.stage.tick = () => {}; document.querySelector("#quick").checked = true');
  const job = async (dd, want) => {
    await page.evaluate((v) => { document.querySelector('#dd').value = v; document.querySelector('#go').click(); }, dd);
    await page.waitForFunction(() => /exit \d/.test(document.querySelector('#out').textContent), null, { timeout: 60000 });
    const got = await page.evaluate(() => document.querySelector('#out').textContent); check(`${label}: ${dd}`, got.includes(want), got);
  };
  await job('Kafka:orders', 'KREAD read 000006 records');
  await job('Kafka:orders', 'KREAD read 000000 records');
  await job('orders.txt', 'KREAD read 000003 records');
  await job('Kafka:ordres', 'open input failed: 35');
  // a program that is following the topic picks up what somebody else writes
  await page.evaluate(() => { document.querySelector('#dd').value = 'Kafka:orders?follow=1500'; document.querySelector('#go').click(); setTimeout(() => document.querySelector('#other [type=submit]').click(), 500); });
  await page.waitForFunction(() => /exit \d/.test(document.querySelector('#out').textContent), null, { timeout: 60000 });
  const heard = await page.evaluate(() => document.querySelector('#out').textContent); check(`${label}: follow= sees a new record`, heard.includes('read 000001 records'), heard);
  await page.evaluate(() => { document.querySelector('[value=kwrite]').click(); document.querySelector('#go').click(); });
  await page.waitForFunction(() => /kwrite[^]*exit \d/.test(document.querySelector('#out').textContent), null, { timeout: 60000 });
  const wrote = await page.evaluate(() => document.querySelector('#out').textContent + document.querySelector('#where').textContent); check(`${label}: kwrite`, wrote.includes('wrote 000003 records') && wrote.includes('holds 10 records'), wrote);
  await page.close();
}
check('no errors on the page', errors.length === 0, errors.join('\n     '));
await browser.close(); server.close();
process.exit(failed ? 1 : 0);
