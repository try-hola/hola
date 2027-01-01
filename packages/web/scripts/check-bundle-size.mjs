// Fails the build when the dashboard's JavaScript outgrows its budget. Runs after
// `vite build` and reads dist/. Sizes are minified, before compression, in the
// same kB (1000 bytes) Vite prints.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BUDGET_KB = {
  // The entry chunk: app shell, sign-in pages and what they import.
  entry: 100,
  // Everything index.html fetches before first paint: entry plus preloads.
  initial: 500,
  // Any single chunk, lazy or not.
  chunk: 300,
};

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const html = readFileSync(path.join(dist, 'index.html'), 'utf8');
const kB = (file) => statSync(path.join(dist, file)).size / 1000;
const referenced = (pattern) => [...html.matchAll(pattern)].map((m) => m[1]);

const entries = referenced(/<script type="module"[^>]*\ssrc="\/([^"]+\.js)"/g);
const preloads = referenced(/<link rel="modulepreload"[^>]*\shref="\/([^"]+\.js)"/g);
if (entries.length !== 1) {
  console.error(`bundle size: expected one entry script in dist/index.html, found ${entries.length}`);
  process.exit(1);
}

const chunks = readdirSync(path.join(dist, 'assets')).filter((f) => f.endsWith('.js'));
const largest = chunks.map((f) => `assets/${f}`).sort((a, b) => kB(b) - kB(a))[0];

const checks = [
  ['entry chunk', kB(entries[0]), BUDGET_KB.entry],
  ['initial JavaScript', [...entries, ...preloads].reduce((sum, f) => sum + kB(f), 0), BUDGET_KB.initial],
  [`largest chunk (${largest})`, kB(largest), BUDGET_KB.chunk],
];

let failed = false;
for (const [name, size, budget] of checks) {
  const over = size > budget;
  failed ||= over;
  console.log(`bundle size: ${name} ${size.toFixed(1)} kB, budget ${budget} kB${over ? ' — OVER BUDGET' : ''}`);
}
if (failed) process.exit(1);
