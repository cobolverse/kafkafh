// Puts the site together: node site/tools/assemble.mjs OUTDIR
// (the WebAssembly half is made by site/wasm/build.sh OUTDIR/wasm)
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const site = join(dirname(fileURLToPath(import.meta.url)), '..'), root = join(site, '..'), out = process.argv[2];
if (!out) throw new Error('usage: assemble.mjs OUTDIR');
mkdirSync(out, { recursive: true });
for (const d of ['css', 'js', 'assets']) cpSync(join(site, d), join(out, d), { recursive: true });
// The page draws and runs the current source, so that travels with it.
for (const f of ['src/kafkafh.c', 'examples/kread.cob', 'examples/kwrite.cob']) { mkdirSync(dirname(join(out, f)), { recursive: true }); cpSync(join(root, f), join(out, f)); }
const html = readFileSync(join(site, 'index.src.html'), 'utf8');
writeFileSync(join(out, 'index.html'), html.replace('<!--wordmark-->', readFileSync(join(site, 'assets/wordmark.svg'), 'utf8').trim()));
writeFileSync(join(out, '.nojekyll'), '');
