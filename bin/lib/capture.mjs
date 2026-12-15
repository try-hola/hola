// bin/lib/capture.mjs — launch media for bin/vm-capture (spec 019, contracts/vm-capture.md).
// TEST-HARNESS ONLY: drives Chromium (Playwright) against a disposable VM that runs an exact,
// qualified Hola release, and writes sanitized screenshots, a timed install replay (for the
// GIF) and the 2–3 minute demo: install -> sign in -> Homepage -> Dozzle -> Backrest.
//
// Subcommands:
//   bun capture.mjs mask < in > out          mask a text stream (the bootstrap transcript)
//   bun capture.mjs record                   run the browser captures (needs Playwright)
//
// Masking is the same function in Node and in the page: the VM's address and its
// `<ip>.sslip.io` names become documentation values before anything is drawn, and every
// known secret becomes `[redacted]`. A person still reviews every frame; this only keeps
// the obvious out of it.
//
// Env (record):
//   CAPTURE_BASE_URL        the dashboard, https://apps.<ip>.sslip.io            (required)
//   CAPTURE_IP              the VM's address                                     (required)
//   CAPTURE_ALIAS           the harness SSH alias of the VM (masked too)
//   CAPTURE_OUT             output directory                                     (required)
//   CAPTURE_TRANSCRIPT      the MASKED, timed bootstrap transcript (<secs>\t<line>)
//   CAPTURE_APPS            JSON [{ "id": "homepage", "url": "https://…" }, …]    (required)
//   CAPTURE_SECRETS_FILE    one known secret per line (outside CAPTURE_OUT); masked, never printed
//   CAPTURE_SSO_PASSWORD    Authentik password (env only, never printed); CAPTURE_SSO_USER default akadmin
//   CAPTURE_SPKI            the test CA leaf's SPKI (trusted TLS, spec 009): certificate errors are NOT ignored
//   CAPTURE_MIN_DEMO / CAPTURE_MAX_DEMO   demo length bounds in seconds (120 / 180)
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const MASK_HOST = 'hola.example';
export const MASK_IP = '192.0.2.10';
export const MASK_ALIAS = 'hola-host';
export const REDACTED = '[redacted]';
export const GIF_MAX_SECONDS = 30;

/** The ordered replacement list. Longest first, so `<ip>.sslip.io` wins over `<ip>`. */
export function buildMasks({ ip = '', alias = '', secrets = [] } = {}) {
  const masks = [];
  for (const s of secrets) if (s && s.length >= 6) masks.push([s, REDACTED]);
  if (ip) {
    const dashed = ip.replaceAll('.', '-');
    for (const zone of ['sslip.io', 'nip.io']) {
      masks.push([`${ip}.${zone}`, MASK_HOST], [`${dashed}.${zone}`, MASK_HOST]);
    }
    masks.push([ip, MASK_IP]);
  }
  if (alias) masks.push([alias, MASK_ALIAS]);
  return masks.sort((a, b) => b[0].length - a[0].length);
}

export function maskText(text, masks) {
  let out = text;
  for (const [from, to] of masks) out = out.split(from).join(to);
  return out;
}

/** Parse a timed transcript (`<seconds>\t<line>`) into events; untimed lines get the previous time. */
export function parseTranscript(text) {
  const events = [];
  let t = 0;
  for (const raw of text.split('\n')) {
    if (!raw) continue;
    const m = /^(\d+(?:\.\d+)?)\t(.*)$/.exec(raw);
    if (m) { t = Number(m[1]); events.push({ t, line: m[2] }); } else events.push({ t, line: raw });
  }
  return events;
}

/** Compress the real timeline into `seconds` of replay, keeping order and relative gaps. */
export function replaySchedule(events, seconds = 25) {
  if (events.length === 0) return [];
  const span = Math.max(events.at(-1).t - events[0].t, 1);
  const scale = (seconds * 1000) / span;
  return events.map((e) => ({ at: Math.round((e.t - events[0].t) * scale), line: e.line }));
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** A self-contained terminal page that replays the transcript on its schedule. */
export function replayHtml(schedule, title = 'hola bootstrap') {
  const data = JSON.stringify(schedule.map((s) => [s.at, esc(s.line)]));
  return `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{margin:0;background:#0f1115;color:#d7dae0;font:15px/1.45 ui-monospace,Menlo,monospace}
header{padding:10px 16px;background:#1a1d24;color:#9aa0ab}pre{margin:0;padding:16px;white-space:pre-wrap}</style>
<header>${esc(title)}</header><pre id="t"></pre>
<script>const d=${data};const t=document.getElementById('t');const s=performance.now();
(function step(){const n=performance.now()-s;while(d.length&&d[0][0]<=n){t.innerHTML+=d.shift()[1]+'\\n';window.scrollTo(0,document.body.scrollHeight);}
if(d.length)requestAnimationFrame(step);else document.title='done';})();</script>`;
}

/** The demo's scene plan: [name, minimum seconds on screen]. Sums to ~150 s. */
export const SCENES = Object.freeze([
  ['install', 30], ['sign-in', 25], ['apps', 12], ['catalog', 10], ['homepage', 25], ['dozzle', 25], ['backrest', 25],
]);

/** Fail-closed demo length check. */
export function demoLengthProblem(seconds, min = 120, max = 180) {
  if (!(seconds >= min)) return `demo is ${seconds.toFixed(1)} s, shorter than ${min} s`;
  if (seconds > max) return `demo is ${seconds.toFixed(1)} s, longer than ${max} s`;
  return null;
}

// The in-page masker, installed before any page script runs. Rewrites text nodes, input
// values, placeholders and the title, and keeps doing so as the page changes.
function pageMasker(masks) {
  const apply = (s) => { let o = s; for (const [f, t] of masks) o = o.split(f).join(t); return o; };
  const fix = (root) => {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) { const v = apply(n.nodeValue); if (v !== n.nodeValue) n.nodeValue = v; }
    if (root.querySelectorAll) {
      for (const el of root.querySelectorAll('input,textarea')) {
        if (el.type !== 'password' && el.value) { const v = apply(el.value); if (v !== el.value) el.value = v; }
        if (el.placeholder) el.placeholder = apply(el.placeholder);
      }
    }
    if (document.title) { const v = apply(document.title); if (v !== document.title) document.title = v; }
  };
  const start = () => {
    fix(document.documentElement);
    new MutationObserver((ms) => { for (const m of ms) fix(m.target.nodeType === 1 ? m.target : m.target.parentNode || document.documentElement); })
      .observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['value', 'placeholder'] });
  };
  if (document.documentElement) start(); else document.addEventListener('DOMContentLoaded', start);
}

async function record() {
  const env = process.env;
  for (const k of ['CAPTURE_BASE_URL', 'CAPTURE_IP', 'CAPTURE_OUT', 'CAPTURE_APPS']) {
    if (!env[k]) { console.error(`[capture] ${k} is required`); process.exit(2); }
  }
  const { chromium } = await import('playwright');
  const { authentikFlow } = await import('./authentik-login.mjs');
  const OUT = env.CAPTURE_OUT;
  const secrets = env.CAPTURE_SECRETS_FILE && existsSync(env.CAPTURE_SECRETS_FILE)
    ? readFileSync(env.CAPTURE_SECRETS_FILE, 'utf8').split('\n').filter(Boolean) : [];
  if (env.CAPTURE_SSO_PASSWORD) secrets.push(env.CAPTURE_SSO_PASSWORD);
  const masks = buildMasks({ ip: env.CAPTURE_IP, alias: env.CAPTURE_ALIAS || '', secrets });
  const apps = JSON.parse(env.CAPTURE_APPS);
  const appUrl = (id) => (apps.find((a) => a.id === id) || {}).url;
  const log = (m) => console.log(`[capture] ${maskText(m, masks)}`);
  const transcript = env.CAPTURE_TRANSCRIPT && existsSync(env.CAPTURE_TRANSCRIPT) ? readFileSync(env.CAPTURE_TRANSCRIPT, 'utf8') : '';
  const minDemo = Number(env.CAPTURE_MIN_DEMO || 120), maxDemo = Number(env.CAPTURE_MAX_DEMO || 180);
  mkdirSync(join(OUT, 'screens'), { recursive: true });
  const videoDir = join(OUT, '.video'); mkdirSync(videoDir, { recursive: true });

  const SPKI = env.CAPTURE_SPKI || '';
  const browser = await chromium.launch({ headless: true, args: SPKI ? [`--ignore-certificate-errors-spki-list=${SPKI}`] : [] });
  const viewport = { width: 1280, height: 720 };
  const newContext = (video) => browser.newContext({ ignoreHTTPSErrors: !SPKI, viewport, ...(video ? { recordVideo: { dir: videoDir, size: viewport } } : {}) });
  const visibleText = async (page) => maskText(await page.evaluate(() => `${document.title}\n${document.body ? document.body.innerText : ''}`), masks);
  const rec = { scenes: [], screens: [] };
  let shotN = 0;
  const shot = async (page, name) => {
    shotN += 1;
    const file = join(OUT, 'screens', `${String(shotN).padStart(2, '0')}-${name}.png`);
    await page.screenshot({ path: file });
    writeFileSync(`${file}.visible.txt`, `${await visibleText(page)}\n`);
    rec.screens.push(file.slice(OUT.length + 1));
    log(`screenshot ${file.slice(OUT.length + 1)}`);
  };
  const dwell = async (page, t0, seconds) => { const left = seconds * 1000 - (Date.now() - t0); if (left > 0) await page.waitForTimeout(left); };
  const replay = replayHtml(replaySchedule(parseTranscript(transcript), 25), 'hola bootstrap --ref <release>');
  let ok = true;

  // 1) The install GIF: the replay alone, in its own recording.
  try {
    const ctx = await newContext(true); const page = await ctx.newPage();
    await page.setContent(replay); await page.waitForFunction(() => document.title === 'done', null, { timeout: 60_000 });
    await page.waitForTimeout(1500);
    await shot(page, 'install');
    const video = page.video(); await ctx.close();
    await video.saveAs(join(OUT, 'install.webm'));
    writeFileSync(join(OUT, 'install.webm.visible.txt'), `${maskText(transcript.replace(/^\d+(?:\.\d+)?\t/gm, ''), masks)}\n`);
  } catch (e) { ok = false; log(`FAIL install replay: ${e.message}`); }

  // 2) The demo: one recording, one scene after another, each held for its minimum time.
  const demoText = [];
  const demoStart = Date.now();
  try {
    const ctx = await newContext(true);
    await ctx.addInitScript(pageMasker, masks);
    const page = await ctx.newPage();
    const scene = async (name, fn) => {
      const t0 = Date.now();
      await fn();
      await dwell(page, t0, SCENES.find((s) => s[0] === name)[1]);
      const secs = (Date.now() - t0) / 1000;
      rec.scenes.push({ name, seconds: Math.round(secs * 10) / 10 });
      demoText.push(`## ${name} (${secs.toFixed(1)} s)\n${await visibleText(page)}`);
    };
    const DASH = new URL(env.CAPTURE_BASE_URL).host;
    await scene('install', async () => { await page.setContent(replay); await page.waitForFunction(() => document.title === 'done', null, { timeout: 60_000 }); });
    await scene('sign-in', async () => {
      await page.goto(env.CAPTURE_BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForURL((u) => u.host !== DASH, { timeout: 30_000 }).catch(() => {});
      if (new URL(page.url()).host !== DASH) {
        await shot(page, 'sign-in');
        if (!env.CAPTURE_SSO_PASSWORD) throw new Error('the dashboard signs in through Authentik but no CAPTURE_SSO_PASSWORD was given');
        await authentikFlow(page, { authHost: new URL(page.url()).host, user: env.CAPTURE_SSO_USER || 'akadmin', password: env.CAPTURE_SSO_PASSWORD,
          isDone: () => new URL(page.url()).host === DASH, target: 'the dashboard' });
      }
      await page.getByText(/your apps/i).first().waitFor({ state: 'visible', timeout: 30_000 });
    });
    await scene('apps', async () => { await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {}); await shot(page, 'apps'); });
    await scene('catalog', async () => {
      await page.getByText('Catalog', { exact: true }).first().click();
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
      await shot(page, 'catalog');
    });
    for (const id of ['homepage', 'dozzle', 'backrest']) {
      await scene(id, async () => {
        const url = appUrl(id); if (!url) throw new Error(`no URL for ${id}`);
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        if (new URL(page.url()).host !== new URL(url).host && env.CAPTURE_SSO_PASSWORD) {
          await authentikFlow(page, { authHost: new URL(page.url()).host, user: env.CAPTURE_SSO_USER || 'akadmin', password: env.CAPTURE_SSO_PASSWORD,
            isDone: () => new URL(page.url()).host === new URL(url).host, target: id });
        }
        await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
        await shot(page, id);
      });
    }
    const video = page.video(); await ctx.close();
    await video.saveAs(join(OUT, 'demo.webm'));
  } catch (e) { ok = false; log(`FAIL demo: ${e.message}`); }
  const demoSeconds = (Date.now() - demoStart) / 1000;
  writeFileSync(join(OUT, 'demo.webm.visible.txt'), `${demoText.join('\n\n')}\n`);
  await browser.close();
  rmSync(videoDir, { recursive: true, force: true });

  const lengthProblem = demoLengthProblem(demoSeconds, minDemo, maxDemo);
  if (lengthProblem) { ok = false; log(`FAIL ${lengthProblem}`); }
  writeFileSync(join(OUT, 'capture.json'), `${JSON.stringify({ ...rec, demoSeconds: Math.round(demoSeconds), ok }, null, 2)}\n`);
  log(ok ? 'PASS captures written' : 'FAIL captures incomplete');
  process.exit(ok ? 0 : 1);
}

if (import.meta.main) {
  const cmd = process.argv[2];
  if (cmd === 'mask') {
    const secrets = process.env.CAPTURE_SECRETS_FILE && existsSync(process.env.CAPTURE_SECRETS_FILE)
      ? readFileSync(process.env.CAPTURE_SECRETS_FILE, 'utf8').split('\n').filter(Boolean) : [];
    const masks = buildMasks({ ip: process.env.CAPTURE_IP || '', alias: process.env.CAPTURE_ALIAS || '', secrets });
    const input = await new Response(Bun.stdin.stream()).text();
    process.stdout.write(maskText(input, masks));
  } else if (cmd === 'record') {
    await record();
  } else {
    console.error('usage: capture.mjs mask | record');
    process.exit(2);
  }
}
