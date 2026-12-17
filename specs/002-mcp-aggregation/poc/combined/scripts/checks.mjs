// MCP Gateway 01 — COMBINED PoC checks (test harness only). Started by ../run.sh after the
// platform (Postgres, Authentik, Traefik) and the two app deployments are up and Authentik is
// provisioned. This script owns everything whose ORDER matters to the evidence:
//   secrets layout -> render -> --validate-only -> start adapter + gateway -> gates -> variants
//   (each validated, atomically written, confirmed over the admin socket) -> Authentik outage.
// Writes ../evidence/results.json and results.md. Exit 1 on any FAIL not in KNOWN_FINDINGS.
// No raw credential is ever logged or written to evidence (sanitize() + a final grep in run.sh).
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AUTH = path.resolve(HERE, '../auth');
const { installNetwork, MCP_ORIGIN, RUN_DIR, readJson } = await import(pathToFileURL(path.join(AUTH, 'client/lib/net.mjs')));
const { mintTokens, closeLoopbackListeners, decodeJwt } = await import(pathToFileURL(path.join(AUTH, 'client/lib/authentik.mjs')));
const { chromiumArgs } = await import(pathToFileURL(path.join(AUTH, 'client/lib/net.mjs')));
// Launch Chromium from the NODE_PATH Playwright (as poc/auth's launchBrowser does, minus its
// module-relative resolution, which inside the hola worktree finds the repo's own older Playwright
// whose browser build is not installed). *_proxy vars dropped: the test names never leave the host.
async function launchBrowser() {
  const { chromium } = createRequire('/')('playwright');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_proxy$/i.test(k)));
  return chromium.launch({ args: chromiumArgs(), env });
}
const req = createRequire(path.join(AUTH, 'client/package.json'));
const { Client } = await import(pathToFileURL(req.resolve('@modelcontextprotocol/sdk/client/index.js')));
const { StreamableHTTPClientTransport } = await import(pathToFileURL(req.resolve('@modelcontextprotocol/sdk/client/streamableHttp.js')));

installNetwork();
const E = process.env;
const WORK = E.WORK; const P = 'mcp01-cmb';
const D1 = E.D1; const D2 = E.D2; const T1 = E.T1; const T2 = E.T2;
const AGW = E.AGW_IMAGE; const FIX = E.FIX_IMAGE; const CURL = E.CURL_IMAGE; const BUSYBOX = E.BUSYBOX_IMAGE; const NODE = E.NODE_IMAGE;
const HOLA_UID = 1500; const GW_GID = 1600; const AD_GID = 1601; const AD_UID = 65533; const GW_UID = 65532;
const STATE = path.join(WORK, 'state');          // simulates Hola's data dir (owned by the hola uid, 0700)
const LOGS = path.join(WORK, 'logs');
const AGWCFG = path.join(WORK, 'agw');           // gateway config dir, mounted read-only
const EVID = path.join(HERE, 'evidence');
mkdirSync(EVID, { recursive: true });
const state = readJson(path.join(RUN_DIR, 'state.json'));
const akSecrets = readJson(path.join(RUN_DIR, 'secrets.json'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();
// Characterized findings: the requirement as worded does not hold; each has a recorded alternative.
const KNOWN_FINDINGS = new Set(['SEC-LITERAL', 'HDR-WILDCARD', 'HDR-TARGET-AUTHZ', 'HOST-CNAME-LONG', 'HOST-BARE', 'DNS-NO-MAXTTL', 'HOST-ALIAS-SPOOF']);

// ------------------------------------------------------------------ secrets registry + sanitization
const SECRET_VALUES = new Map();                 // raw value -> label
const secretLabel = (v, label) => { SECRET_VALUES.set(v, label); return v; };
for (const [k, v] of Object.entries(akSecrets.clientSecrets ?? {})) if (v) secretLabel(v, `<ak-client-secret-${k}>`);
for (const [k, v] of Object.entries(akSecrets.users ?? {})) if (v) secretLabel(v, `<pw-${k}>`);
function sanitize(v) {
  let s = typeof v === 'string' ? v : JSON.stringify(v);
  if (s === undefined) return v;
  for (const [needle, label] of SECRET_VALUES) if (needle) s = s.split(needle).join(label);
  s = s.replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '<jwt>').replace(/hola_mcp_[a-z0-9]{12}_[A-Za-z0-9_-]{43}/g, '<hola-mcp-token>');
  return typeof v === 'string' ? s : JSON.parse(s);
}

// ------------------------------------------------------------------ results
const results = [];
async function gate(id, area, title, fn) {
  const t0 = now();
  process.stdout.write(`[${id}] ${title} ... `);
  let r;
  try { r = await fn(); } catch (e) { r = { result: 'FAIL', observed: `exception: ${e.stack?.split('\n').slice(0, 3).join(' | ') ?? e}` }; }
  r = sanitize({ id, area, title, ...r, ms: now() - t0 });
  results.push(r);
  console.log(r.result);
  if (r.result === 'FAIL') console.log(`      expected: ${JSON.stringify(r.expected)}\n      observed: ${JSON.stringify(r.observed).slice(0, 1500)}`);
  return r;
}
const verdict = (ok, expected, observed, extra = {}) => ({ result: ok ? 'PASS' : 'FAIL', expected, observed, ...extra });

// ------------------------------------------------------------------ shell / docker
function run(cmd, args, { input, allowFail = false, timeout = 120_000 } = {}) {
  const r = spawnSync(cmd, args, { input, encoding: 'utf8', timeout, maxBuffer: 64 << 20 });
  const out = { rc: r.status ?? -1, stdout: (r.stdout ?? '').trim(), stderr: (r.stderr ?? '').trim() };
  if (!allowFail && out.rc !== 0) throw new Error(`${cmd} ${args.slice(0, 6).join(' ')} -> rc ${out.rc}: ${(out.stderr || out.stdout).slice(-600)}`);
  return out;
}
const docker = (...args) => run('docker', args).stdout;
const dockerTry = (...args) => run('docker', args, { allowFail: true });
const ipOn = (ctr, net) => docker('inspect', '-f', `{{(index .NetworkSettings.Networks "${net}").IPAddress}}`, ctr);
const NET_FRONT = `${P}-front`; const NET1 = `${P}-app-${D1}`; const NET2 = `${P}-app-${D2}`;
const C1 = `${P}-hola-${D1}-mcp-1`; const C2 = `${P}-hola-${D2}-mcp-1`;
const C2LONG = `${P}-hola-${D2}-mcp-streamable-http-server-1`;
const DB1 = `${P}-hola-${D1}-db-1`;

// The "hola" control plane: a long-lived non-root container (uid 1500, supplementary groups of
// the gateway and adapter secret groups) that performs every secret-file write, exactly as the
// Hola server would: write a temp file in the SAME directory, set its mode, rename over the target.
function holaExec(script, args = [], input) {
  return run('docker', ['exec', '-i', `${P}-hola`, 'node', '-e', script, ...args], { input }).stdout;
}
const WRITE_JS = `
const fs=require('fs'),path=require('path');const [dst,mode]=process.argv.slice(1);
const tmp=path.join(path.dirname(dst),'.'+path.basename(dst)+'.'+process.pid+'.tmp');
const data=fs.readFileSync(0);fs.writeFileSync(tmp,data,{mode:parseInt(mode,8)});fs.chmodSync(tmp,parseInt(mode,8));
fs.renameSync(tmp,dst);const st=fs.statSync(dst);
console.log(JSON.stringify({at:Date.now(),uid:st.uid,gid:st.gid,mode:(st.mode&0o7777).toString(8)}));`;
const holaWrite = (rel, content, mode = '0440') => JSON.parse(holaExec(WRITE_JS, [path.posix.join('/state', rel), mode], content));
const holaSh = (cmd) => run('docker', ['exec', `${P}-hola`, 'sh', '-c', cmd], { allowFail: true });

// ------------------------------------------------------------------ gateway config: render, validate, apply, confirm
const TEMPLATE = readFileSync(path.join(HERE, 'configs/gateway.binds.tmpl.yaml'), 'utf8');
const FRONT_CIDR = docker('network', 'inspect', NET_FRONT, '-f', '{{(index .IPAM.Config 0).Subnet}}');
const ISSUER = state.apps.mcpAud.issuer;
function render() {
  return TEMPLATE.replaceAll('__FRONT_CIDR__', FRONT_CIDR).replaceAll('__ISSUER__', ISSUER)
    .replaceAll('__D1__', D1).replaceAll('__D2__', D2).replaceAll('__T1__', T1).replaceAll('__T2__', T2);
}
function block(text, name, content) {
  const re = new RegExp(`( *)# begin:${name}\\n[\\s\\S]*?^( *)# end:${name}\\n`, 'm');
  if (!re.test(text)) throw new Error(`no block ${name}`);
  return text.replace(re, (m, i1, i2) => `${i1}# begin:${name}\n${content.replace(/\n?$/, '\n')}${i2}# end:${name}\n`);
}
const routeName = (text, n) => block(text, 'route-name', `    - name: ${n}`);
const STRIP_COMMON = ['proxy-authorization', 'cookie', 'x-api-key', 'x-hola-identity-secret', 'x-authentik-username', 'x-authentik-groups', 'x-authentik-entitlements', 'x-authentik-email', 'x-authentik-name', 'x-authentik-uid', 'x-authentik-jwt', 'x-authentik-meta-jwks', 'x-authentik-meta-outpost', 'x-authentik-meta-provider', 'x-authentik-meta-app', 'x-authentik-meta-version', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-port', 'x-forwarded-proto', 'x-forwarded-server', 'x-forwarded-prefix', 'x-forwarded-uri', 'x-forwarded-method', 'x-real-ip', 'forwarded'];
function targetsBlock(list) {
  return list.map((t) => {
    const pol = [];
    if (t.token) pol.push(`              backendAuth: { key: { file: /run/secrets/hola-mcp/${t.token}.token } }`);
    if (t.strip) pol.push(`              requestHeaderModifier:\n                remove: [${t.strip.join(', ')}]`);
    return `          - name: ${t.name}\n            mcp: { host: "${t.host}" }${pol.length ? `\n            policies:\n${pol.join('\n')}` : ''}`;
  }).join('\n');
}
function toRoutesForm(text) {
  const [head, rest] = text.split('binds:\n- port: 3000\n  listeners:\n  - routes:\n');
  return `${head}gateways:\n  default:\n    port: 3000\nroutes:\n${rest.split('\n').map((l) => (l.startsWith('    ') ? l.slice(4) : l)).join('\n')}`;
}
// Gateway runtime posture (ISO-5) + least-privilege secrets mount (gap 4, recommended layout B).
const GW_RUNTIME = ['--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '512', '--memory', '512m', '--group-add', String(GW_GID)];
const GW_SECRETS = path.join(STATE, 'mcp/gateway');
function validate(text, { secretsDir = GW_SECRETS, extraMounts = [], user = [] } = {}) {
  const dir = path.join(WORK, `validate-${randomBytes(4).toString('hex')}`);
  mkdirSync(dir); writeFileSync(path.join(dir, 'config.yaml'), text); chmodSync(dir, 0o755); chmodSync(path.join(dir, 'config.yaml'), 0o644);
  const r = run('docker', ['run', '--rm', '--name', `${P}-validate`, '--network', 'none', ...GW_RUNTIME, ...user,
    '-v', `${dir}:/etc/agentgateway:ro`, '-v', `${secretsDir}:/run/secrets/hola-mcp:ro`, ...extraMounts,
    AGW, '-f', '/etc/agentgateway/config.yaml', '--validate-only'], { allowFail: true });
  return { rc: r.rc, msg: `${r.stdout}\n${r.stderr}`.trim().split('\n').slice(-3).join(' | ').slice(-500) };
}
const SOCK = ['run', '--rm', '--name', `${P}-sockq-${randomBytes(3).toString('hex')}`, '--user', String(GW_UID), '-v', `${P}-agwsock:/run/agentgateway:ro`, CURL, '-s', '--max-time', '5', '--unix-socket'];
const admin = (p, extra = []) => run('docker', [...SOCK, '/run/agentgateway/admin.sock', ...extra, `http://localhost${p}`], { allowFail: true }).stdout;
const runtime = () => { try { return JSON.parse(admin('/api/runtime')); } catch { return {}; } };
const reloadState = (rt) => rt.configReload ?? rt.config_reload ?? null;
async function confirm(marker, timeoutMs = 20_000) {
  const t0 = now();
  while (now() - t0 < timeoutMs) {
    const rl = reloadState(runtime());
    const dump = admin('/config_dump');
    if (rl?.synchronized === true && (rl.lastError ?? rl.last_error ?? null) === null && dump.includes(marker)) return { ok: true, ms: now() - t0, reload: rl };
    await sleep(250);
  }
  return { ok: false, ms: now() - t0, reload: reloadState(runtime()) };
}
let liveConfig;
// Decision 8 flow: validate-only (same image, real secret mounts) -> atomic write -> confirm.
async function apply(text, marker) {
  const v = validate(text);
  if (v.rc !== 0) return { valid: false, validate: v };
  const dst = path.join(AGWCFG, 'config.yaml'); const tmp = path.join(AGWCFG, '.config.yaml.tmp');
  writeFileSync(tmp, text); chmodSync(tmp, 0o644); renameSync(tmp, dst);
  liveConfig = text;
  const c = await confirm(marker);
  return { valid: true, validate: v, confirmed: c.ok, confirmMs: c.ms, reload: c.reload };
}

// ------------------------------------------------------------------ MCP over HTTP (stateless gateway)
const ACCEPT = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
function parseBody(text) {
  const data = text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6));
  try { return JSON.parse(data.length ? data[data.length - 1] : text); } catch { return null; }
}
let rid = 100;
async function rpc(method, params, headers = {}, { origin = MCP_ORIGIN, signal } = {}) {
  const t0 = now();
  try {
    const res = await fetch(`${origin}/mcp`, { method: 'POST', headers: { ...ACCEPT, ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: rid++, method, ...(params ? { params } : {}) }), signal });
    const text = await res.text();
    return { status: res.status, www: res.headers.get('www-authenticate'), sid: res.headers.get('mcp-session-id'), body: parseBody(text), text: text.slice(0, 400), ms: now() - t0 };
  } catch (e) { return { status: 0, error: `${e.name}: ${e.cause?.code ?? e.message}`, ms: now() - t0 }; }
}
const INIT_PARAMS = { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'mcp01-cmb-probe', version: '0' } };
const listTools = async (h) => { const r = await rpc('tools/list', {}, h); return { ...r, names: r.body?.result?.tools?.map((t) => t.name) ?? null }; };
const callTool = (name, args, h, o) => rpc('tools/call', { name, arguments: args ?? {} }, h, o);
const bearer = (t) => ({ authorization: `Bearer ${t}` });
const xkey = (t) => ({ 'x-api-key': t });

// ------------------------------------------------------------------ logs
const readJsonl = (f) => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } }) : []);
const upLog = (name) => readJsonl(path.join(LOGS, `${name}.jsonl`)).filter((e) => e.kind === 'http');
const adLog = () => readJsonl(path.join(LOGS, 'adapter.jsonl')).filter((e) => !e.event);
const mark = () => ({ up: Object.fromEntries([T1, T2, `${T1}-db`, `${T2}-long`].map((n) => [n, upLog(n).length])), ad: adLog().length });
const since = (m) => ({ up: Object.fromEntries(Object.entries(m.up).map(([n, c]) => [n, upLog(n).slice(c)])), ad: adLog().slice(m.ad) });
const toolCalls = (entries, tool) => entries.filter((e) => e.rpc?.some((r) => r.method === 'tools/call' && (!tool || r.tool === tool)));
const h12 = (v) => `sha256:${createHash('sha256').update(String(v)).digest('hex').slice(0, 12)}`;

// ------------------------------------------------------------------ Hola MCP tokens
const newHolaToken = () => {
  const id = randomBytes(9).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').padEnd(12, '0').slice(0, 12);
  const tok = `hola_mcp_${id}_${randomBytes(32).toString('base64url')}`;
  return { id, tok: secretLabel(tok, `<hola-token-${id}>`) };
};
const TOK = { admin: newHolaToken(), reader: newHolaToken(), revokee: newHolaToken(), expired: newHolaToken(), flagged: newHolaToken() };
// The adapter-store projection of contracts/auth-adapter-extauthz.md: id, sha256 verifier of the
// <secret> part, profile, optional expiresAt / revoked. No name/owner in the projection.
const verifier = (tok) => `sha256:${createHash('sha256').update(tok.slice('hola_mcp_'.length + 12 + 1)).digest('hex')}`; // secret part: after hola_mcp_<12-char id>_
const STORE_EXTRA = [{ id: TOK.expired.id, verifier: verifier(TOK.expired.tok), profile: 'admin', expiresAt: '2026-01-01T00:00:00Z' }, { id: TOK.flagged.id, verifier: verifier(TOK.flagged.tok), profile: 'admin', revoked: true }];
const storeJson = (keys, extra = []) => JSON.stringify({ version: 1, tokens: [...keys.map((k) => ({ id: TOK[k].id, verifier: verifier(TOK[k].tok), profile: k === 'reader' ? 'readonly' : 'admin' })), ...extra] }, null, 2);
const ADMIN = bearer(TOK.admin.tok);

// ============================================================================================
// 0. Secrets layout (gap 4). The hola control plane (uid 1500, non-root) builds the layout.
// ============================================================================================
const UPSTREAM = { [T1]: readFileSync(path.join(WORK, `app-${T1}/upstream.token`), 'utf8').trim(), [T2]: readFileSync(path.join(WORK, `app-${T2}/upstream.token`), 'utf8').trim() };
secretLabel(UPSTREAM[T1], `<upstream-${T1}>`); secretLabel(UPSTREAM[T2], `<upstream-${T2}>`);
const INTROSPECT_SECRET = akSecrets.clientSecrets.mcpAud;

await gate('SEC-LAYOUT', 'secrets', 'Non-root hola uid builds the recommended layout: per-consumer dirs 2750 hola:<consumer-gid> (setgid), files 0440, inside a 0700 hola-owned state dir', async () => {
  const mk = holaSh(`set -e; umask 077; mkdir -p /state/mcp/gateway /state/mcp/adapter /state/mcp-literal/gateway;
    chgrp ${GW_GID} /state/mcp/gateway && chmod 2750 /state/mcp/gateway;
    chgrp ${AD_GID} /state/mcp/adapter && chmod 2750 /state/mcp/adapter; chmod 0700 /state/mcp /state/mcp-literal /state/mcp-literal/gateway`);
  const w = [
    holaWrite(`mcp/gateway/${T1}.token`, UPSTREAM[T1]), holaWrite(`mcp/gateway/${T2}.token`, UPSTREAM[T2]),
    holaWrite('mcp/adapter/tokens.json', storeJson(['admin', 'reader', 'revokee'], STORE_EXTRA)), holaWrite('mcp/adapter/introspection.secret', INTROSPECT_SECRET),
    holaWrite(`mcp-literal/gateway/${T1}.token`, UPSTREAM[T1], '0600'), holaWrite(`mcp-literal/gateway/${T2}.token`, UPSTREAM[T2], '0600'),
  ];
  const ls = holaSh('stat -c "%n %u:%g %a" /state /state/mcp /state/mcp/gateway /state/mcp/gateway/* /state/mcp/adapter /state/mcp/adapter/* /state/mcp-literal/gateway /state/mcp-literal/gateway/*').stdout.split('\n');
  const ok = mk.rc === 0 && w.slice(0, 4).every((x) => x.uid === HOLA_UID && x.mode === '440') && w.slice(0, 2).every((x) => x.gid === GW_GID) && w.slice(2, 4).every((x) => x.gid === AD_GID);
  return verdict(ok, 'mkdir/chgrp/chmod 2750 and temp+rename writes succeed as uid 1500; files inherit the consumer gid (setgid dir) with mode 0440', { mkdirRc: mk.rc, mkdirErr: mk.stderr, writes: w, stat: ls });
});

await gate('SEC-ROOTCHOWN', 'secrets', 'Alternative C (files owned by the gateway uid 65532) needs root: a non-root hola uid cannot chown', async () => {
  const r = holaSh(`cp /state/mcp/gateway/${T1}.token /state/mcp/gateway/.probe && chown ${GW_UID} /state/mcp/gateway/.probe; rc=$?; rm -f /state/mcp/gateway/.probe; exit $rc`);
  return { result: 'INFO', expected: 'EPERM for uid 1500', observed: { rc: r.rc, err: r.stderr.slice(0, 200) } };
});

// Validation under each layout, run as the gateway runs (uid 65532, group-add 1600, read-only, cap-drop ALL).
const baseConfig = render();
writeFileSync(path.join(EVID, 'gateway.config.validated.yaml'), `# Rendered from configs/gateway.binds.tmpl.yaml by scripts/checks.mjs on ${new Date().toISOString()}\n${baseConfig}`);
await gate('SEC-LITERAL', 'secrets', 'Decision 4 as written (dir 0700 / files 0600 owned by the hola uid) mounted into the gateway (uid 65532): can the gateway read its upstream credential?', async () => {
  const v = validate(baseConfig, { secretsDir: path.join(STATE, 'mcp-literal/gateway') });
  return verdict(v.rc === 0, 'gateway reads its files (validate-only rc 0)', v, { note: 'FAIL = owner-only for the HOLA uid is unreadable by the gateway uid; see SEC-B / SEC-C for the working layouts' });
});
await gate('SEC-B', 'secrets', 'Recommended layout B (dir 2750 hola:1600, files 0440): gateway (uid 65532 + supplementary gid 1600) validates and reads its files', async () => {
  const v = validate(baseConfig);
  return verdict(v.rc === 0, 'validate-only rc 0', { withGroup: v });
});
await gate('SEC-B-CONTROL', 'secrets', 'Control: the same gateway WITHOUT the supplementary group cannot read layout B', async () => {
  const dir = path.join(WORK, 'validate-nogroup'); mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, 'config.yaml'), baseConfig); chmodSync(dir, 0o755); chmodSync(path.join(dir, 'config.yaml'), 0o644);
  const r = run('docker', ['run', '--rm', '--name', `${P}-validate-ng`, '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '-v', `${dir}:/etc/agentgateway:ro`, '-v', `${GW_SECRETS}:/run/secrets/hola-mcp:ro`, AGW, '-f', '/etc/agentgateway/config.yaml', '--validate-only'], { allowFail: true });
  return verdict(r.rc !== 0, 'validate-only fails (permission denied)', { rc: r.rc, msg: `${r.stdout} ${r.stderr}`.trim().slice(-300) });
});
await gate('SEC-B-CROSS', 'secrets', 'Least privilege: gateway identity reads ONLY gateway files; adapter identity reads ONLY adapter files (both dirs mounted into each probe)', async () => {
  const probe = (user, groups) => run('docker', ['run', '--rm', '--name', `${P}-perm-probe`, '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--user', user, ...groups.flatMap((g) => ['--group-add', String(g)]),
    '-v', `${GW_SECRETS}:/g:ro`, '-v', `${path.join(STATE, 'mcp/adapter')}:/a:ro`, BUSYBOX, 'sh', '-c',
    `for f in /g/${T1}.token /g/${T2}.token /a/tokens.json /a/introspection.secret; do if cat $f >/dev/null 2>&1; then echo "$f readable"; else echo "$f DENIED"; fi; done; ls /g >/dev/null 2>&1 && echo "/g listable" || echo "/g list DENIED"; ls /a >/dev/null 2>&1 && echo "/a listable" || echo "/a list DENIED"`], { allowFail: true }).stdout.split('\n');
  const gw = probe(`${GW_UID}:${GW_UID}`, [GW_GID]); const ad = probe(`${AD_UID}:${AD_UID}`, [AD_GID]); const app = probe('1000:1000', []);
  const ok = gw.filter((l) => l.startsWith('/g') && l.includes('readable')).length === 2 && gw.filter((l) => l.startsWith('/a') && /DENIED/.test(l)).length === 3
    && ad.filter((l) => l.startsWith('/a') && l.includes('readable')).length === 2 && ad.filter((l) => l.startsWith('/g') && /DENIED/.test(l)).length === 3
    && app.every((l) => /DENIED/.test(l));
  return verdict(ok, 'gateway: /g read, /a denied; adapter: /a read, /g denied; an app uid (1000): all denied', { gatewayIdentity: gw, adapterIdentity: ad, appUid1000: app });
});
await gate('SEC-B-GW-NOREAD-STORE', 'secrets', 'The gateway process itself cannot read the token-hash store even if it were mounted (config pointing backendAuth at it fails validation)', async () => {
  const bad = baseConfig.replace(`/run/secrets/hola-mcp/${T1}.token`, '/run/secrets/hola-mcp-adapter/tokens.json');
  const v = validate(bad, { extraMounts: ['-v', `${path.join(STATE, 'mcp/adapter')}:/run/secrets/hola-mcp-adapter:ro`] });
  return verdict(v.rc !== 0 && /denied|ermission/i.test(v.msg), 'validate-only fails with permission denied', v);
});
await gate('SEC-C', 'secrets', 'Alternative C (root-written: dir 0700 + file 0400 owned by uid 65532, no group): gateway reads, adapter uid cannot', async () => {
  const c = path.join(STATE, 'mcp-c/gateway');
  run('docker', ['run', '--rm', '--name', `${P}-rootw`, '--user', '0', '-v', `${STATE}:/state`, BUSYBOX, 'sh', '-c',
    `set -e; mkdir -p /state/mcp-c/gateway; for t in ${T1} ${T2}; do cp /state/mcp/gateway/$t.token /state/mcp-c/gateway/.$t.tmp; chown ${GW_UID}:${GW_UID} /state/mcp-c/gateway/.$t.tmp; chmod 0400 /state/mcp-c/gateway/.$t.tmp; mv /state/mcp-c/gateway/.$t.tmp /state/mcp-c/gateway/$t.token; done; chown ${GW_UID}:${GW_UID} /state/mcp-c/gateway; chmod 0700 /state/mcp-c/gateway`]);
  const dir = path.join(WORK, 'validate-c'); mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, 'config.yaml'), baseConfig); chmodSync(dir, 0o755); chmodSync(path.join(dir, 'config.yaml'), 0o644);
  const v = run('docker', ['run', '--rm', '--name', `${P}-validate-c`, '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '-v', `${dir}:/etc/agentgateway:ro`, '-v', `${c}:/run/secrets/hola-mcp:ro`, AGW, '-f', '/etc/agentgateway/config.yaml', '--validate-only'], { allowFail: true });
  const other = run('docker', ['run', '--rm', '--name', `${P}-perm-probe-c`, '--network', 'none', '--user', `${AD_UID}:${AD_UID}`, '-v', `${c}:/g:ro`, BUSYBOX, 'sh', '-c', `cat /g/${T1}.token >/dev/null 2>&1 && echo readable || echo DENIED`], { allowFail: true }).stdout;
  return verdict(v.rc === 0 && other === 'DENIED', 'gateway validate rc 0; other uid DENIED', { gatewayValidateRc: v.rc, otherUid: other, note: 'requires a root writer (SEC-ROOTCHOWN); the shipped Hola server runs as root (packages/server/Dockerfile has no USER)' });
});

// ============================================================================================
// 1. Start the adapter and the gateway (after validation), confirm over the admin socket.
// ============================================================================================
const adapterCfg = {
  resource: `${MCP_ORIGIN}/mcp`,
  resourceMetadataUrl: `${MCP_ORIGIN}/.well-known/oauth-protected-resource/mcp`,
  issuer: ISSUER,
  acceptAudiences: [`${MCP_ORIGIN}/mcp`],
  requiredScope: 'hola:mcp',
  jwksUrl: `http://${P}-ak-server:9000/application/o/${state.apps.mcpAud.slug}/jwks/`,
  tokenStore: '/run/secrets/hola-mcp-adapter/tokens.json',
  introspection: { url: `http://${P}-ak-server:9000/application/o/introspect/`, clientId: state.apps.mcpAud.clientId, secretFile: '/run/secrets/hola-mcp-adapter/introspection.secret', cacheMs: 2000 },
};
mkdirSync(path.join(WORK, 'adapter-config'), { recursive: true });
writeFileSync(path.join(WORK, 'adapter-config/adapter.json'), JSON.stringify(adapterCfg, null, 2)); chmodSync(path.join(WORK, 'adapter-config'), 0o755); chmodSync(path.join(WORK, 'adapter-config/adapter.json'), 0o644);
function startAdapter() {
  dockerTry('rm', '-f', `${P}-adapter`);
  docker('run', '-d', '--name', `${P}-adapter`, '--network', NET_FRONT, '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--user', `${AD_UID}:${AD_UID}`, '--group-add', String(AD_GID), '-w', '/app',
    '-v', `${path.join(HERE, 'adapter')}:/app/adapter:ro`, '-v', `${path.join(AUTH, 'client/node_modules')}:/app/node_modules:ro`,
    '-v', `${path.join(WORK, 'adapter-config')}:/etc/hola-mcp-adapter:ro`, '-v', `${path.join(STATE, 'mcp/adapter')}:/run/secrets/hola-mcp-adapter:ro`, '-v', `${LOGS}:/logs`,
    NODE, 'node', '/app/adapter/adapter.mjs');
}
function createGateway() {
  dockerTry('rm', '-f', `${P}-agw`);
  docker('create', '--name', `${P}-agw`, '--network', NET_FRONT, ...GW_RUNTIME, '-e', 'RUST_LOG=info',
    '-v', `${AGWCFG}:/etc/agentgateway:ro`, '-v', `${GW_SECRETS}:/run/secrets/hola-mcp:ro`, '-v', `${P}-agwsock:/run/agentgateway`,
    AGW, '-f', '/etc/agentgateway/config.yaml');
  for (const n of [NET1, NET2]) docker('network', 'connect', n, `${P}-agw`);
  docker('start', `${P}-agw`);
}
async function waitServing(headers = ADMIN, timeoutMs = 30_000) {
  const t0 = now(); let last;
  while (now() - t0 < timeoutMs) { last = await listTools(headers); if (last.status === 200 && last.names?.length) return { ms: now() - t0, status: 200, tools: last.names.length }; await sleep(200); }
  return { ms: now() - t0, status: last?.status, error: last?.error ?? last?.text };
}

// Restart the adapter on a DIFFERENT IP (a squatter takes its old address), as happens whenever
// the front network's free addresses shift while it is down. Returns timings for the caller.
const SQUAT = `${P}-ipsquat`;
const adapterListening = () => readJsonl(path.join(LOGS, 'adapter.jsonl')).filter((e) => e.event === 'listening').length;
async function restartAdapterOnNewIp() {
  const before = ipOn(`${P}-adapter`, NET_FRONT);
  docker('stop', '-t', '2', `${P}-adapter`);
  dockerTry('rm', '-f', SQUAT);
  docker('run', '-d', '--name', SQUAT, '--network', NET_FRONT, '--ip', before, BUSYBOX, 'sleep', '900');
  const l0 = adapterListening(); const t0 = now();
  docker('start', `${P}-adapter`);
  const whileStarting = (await listTools(ADMIN)).status;
  while (adapterListening() === l0 && now() - t0 < 30_000) await sleep(100);
  return { t0, before, after: ipOn(`${P}-adapter`, NET_FRONT), listeningMs: now() - t0, holaWhileStarting: whileStarting };
}
async function pollHola(t0, limitMs) {
  let st; const seen = {};
  while (now() - t0 < limitMs) { st = (await listTools(ADMIN)).status; seen[st] = (seen[st] ?? 0) + 1; if (st === 200) return { recoveredMs: now() - t0, statuses: seen }; await sleep(250); }
  return { recoveredMs: null, stillFailingAfterMs: now() - t0, statuses: seen };
}

mkdirSync(AGWCFG, { recursive: true }); chmodSync(AGWCFG, 0o755);
await gate('CFG-VALIDATE', 'config', 'The ONE combined config (binds form) passes --validate-only with the real secret mounts, as the gateway user', async () => {
  const v = validate(baseConfig);
  writeFileSync(path.join(AGWCFG, 'config.yaml'), baseConfig); chmodSync(path.join(AGWCFG, 'config.yaml'), 0o644); liveConfig = baseConfig;
  return verdict(v.rc === 0, 'rc 0', v);
});
await gate('CFG-ROUTESFORM-VALIDATE', 'config', 'The same config in the non-deprecated top-level gateways:+routes: form also validates (binds is documented "Deprecated" in v1.8.1, types/local.rs:372)', async () => {
  const v = validate(toRoutesForm(baseConfig));
  return verdict(v.rc === 0, 'rc 0', v);
});
await gate('CFG-NO-JWKS', 'config', 'Rendered config carries no JWKS URL, no jwtAuth, no mcpAuthentication, no apiKey, no raw credential', async () => {
  const yamlOnly = baseConfig.split('\n').filter((l) => !/^\s*#/.test(l)).map((l) => l.replace(/\s+#.*$/, '')).join('\n');
  // Match configuration KEYS and JWKS URLs, not header names (the strip list legitimately names
  // `x-authentik-meta-jwks`).
  const patterns = { jwksKeyOrUrl: /(^|\s)jwks\w*\s*:|\/jwks\b|\/\.well-known\/jwks/im, jwtAuth: /(^|\s)jwtAuth\s*:/m, mcpAuthentication: /(^|\s)mcpAuthentication\s*:/m, apiKey: /(^|\s)apiKey\s*:/m, keyHash: /keyHash/ };
  const hits = Object.entries(patterns).filter(([, re]) => re.test(yamlOnly)).map(([k]) => k);
  const raw = [...SECRET_VALUES.keys()].filter((s) => s && baseConfig.includes(s)).length + Object.values(TOK).filter((t) => baseConfig.includes(t.tok)).length;
  return verdict(hits.length === 0 && raw === 0, 'none present', { keywordsFound: hits, rawSecretsFound: raw });
});

startAdapter();
createGateway();
await gate('GW-START', 'gateway', 'Gateway (uid 65532, read-only rootfs, cap-drop ALL, read-only config + secrets mounts) starts on the combined config and serves through Traefik', async () => {
  const w = await waitServing();
  const rl = reloadState(runtime());
  return verdict(w.status === 200 && rl?.synchronized === true, 'tools/list 200 via Traefik; configReload.synchronized', { ...w, configReload: rl });
});

// ============================================================================================
// 2. Data plane behaviour of the combined config
// ============================================================================================
let adminList;
await gate('AGG-ALWAYS', 'gateway', 'Aggregate tools/list: every name is <target>_<tool> with the short [a-z0-9] ids (prefixMode always), both deployments present', async () => {
  adminList = await listTools(ADMIN);
  const n = adminList.names ?? [];
  const ok = n.length > 0 && n.every((x) => x.startsWith(`${T1}_`) || x.startsWith(`${T2}_`)) && n.some((x) => x.startsWith(`${T1}_`)) && n.some((x) => x.startsWith(`${T2}_`));
  return verdict(ok, 'all names prefixed; both targets', { status: adminList.status, count: n.length, sample: n.slice(0, 4), longest: Math.max(...n.map((x) => x.length)), over64: n.filter((x) => x.length > 64).length });
});
await gate('CALL-THROUGH', 'gateway', 'tools/call reaches the right deployment, with the per-target credential from its file (upstream requires it)', async () => {
  const a = await callTool(`${T1}_search`, { query: 'q1' }, ADMIN); const b = await callTool(`${T2}_search`, { query: 'q2' }, ADMIN);
  const ua = a.body?.result?.structuredContent?.upstream; const ub = b.body?.result?.structuredContent?.upstream;
  return verdict(ua === T1 && ub === T2, `${T1}_search -> ${T1}; ${T2}_search -> ${T2}`, { a: { status: a.status, upstream: ua }, b: { status: b.status, upstream: ub } });
});
await gate('STATELESS', 'gateway', 'statefulMode stateless: no Mcp-Session-Id to clients; upstream sees initialize + initialized + call + DELETE per call', async () => {
  const m = mark();
  const init = await rpc('initialize', INIT_PARAMS, ADMIN);
  const c = await callTool(`${T1}_search`, { query: 'stateless' }, ADMIN);
  await sleep(300);
  const ev = since(m).up[T1].map((e) => `${e.method} ${e.rpc?.map((r) => r.method ?? (r.result ? 'result' : '?')).join(',') ?? ''}`.trim());
  return verdict(!init.sid && !c.sid && c.status === 200 && ev.some((x) => x.startsWith('DELETE')), 'no session id; per-call upstream session', { initSid: init.sid, callSid: c.sid, upstreamRequestsForOneCall: ev });
});
await gate('AUTHZ-DENY', 'gateway', 'mcpAuthorization on extauthz.profile: admin_secret denied to every profile; readonly sees only *_search; denied calls never reach upstream', async () => {
  const m = mark();
  const r1 = await callTool(`${T1}_admin_secret`, {}, ADMIN); const r2 = await callTool(`${T1}_admin_secret`, {}, bearer(TOK.reader.tok));
  const r3 = await callTool(`${T1}_rich_schema`, {}, bearer(TOK.reader.tok));
  const rl = await listTools(bearer(TOK.reader.tok));
  await sleep(300);
  const s = since(m); const reached = toolCalls([...s.up[T1], ...s.up[T2]]).map((e) => e.rpc.find((r) => r.method === 'tools/call').tool);
  const ok = [r1, r2, r3].every((r) => r.body?.error || r.body?.result?.isError) && reached.length === 0 && rl.names?.length === 2 && rl.names.every((x) => x.endsWith('_search'));
  return verdict(ok, 'all three denied; 0 upstream tools/call; reader list = 2 search tools', { adminAdminSecret: r1.body?.error ?? r1.body?.result, readerAdminSecret: r2.body?.error ?? r2.body?.result, readerRichSchema: r3.body?.error ?? r3.body?.result, readerTools: rl.names, upstreamToolCalls: reached });
});
await gate('PRM-CHALLENGE', 'gateway', 'No credential: 401 with the adapter WWW-Authenticate resource_metadata challenge; PRM served (public, static)', async () => {
  const m = mark();
  const r = await rpc('tools/list', {}, {});
  const prm = await fetch(`${MCP_ORIGIN}/.well-known/oauth-protected-resource/mcp`); const pj = await prm.json().catch(() => null);
  const s = since(m);
  return verdict(r.status === 401 && /resource_metadata=/.test(r.www ?? '') && prm.status === 200 && pj?.resource === `${MCP_ORIGIN}/mcp` && s.up[T1].length + s.up[T2].length === 0,
    '401 + challenge; PRM 200; upstream untouched', { status: r.status, www: r.www, prmStatus: prm.status, prm: pj });
});
await gate('TIMEOUT', 'gateway', 'Route responseIdleTimeout 10s bounds a streamed 14 s tool call', async () => {
  const t0 = now(); const r = await callTool(`${T1}_slow`, { ms: 14000 }, ADMIN); const el = now() - t0;
  return verdict(el >= 9000 && el < 13000, 'ends at ~10 s', { elapsedMs: el, status: r.status, error: r.error, body: r.body ?? r.text?.slice(0, 120) });
});
await gate('FAILOPEN', 'gateway', 'failureMode failOpen: with deployment 2 stopped, tools/list still serves deployment 1 (names still prefixed)', async () => {
  docker('stop', '-t', '2', C2);
  const l = await listTools(ADMIN); const c = await callTool(`${T1}_search`, { query: 'fo' }, ADMIN);
  docker('start', C2); await sleep(1500);
  const after = await listTools(ADMIN);
  return verdict(l.status === 200 && l.names?.length && l.names.every((x) => x.startsWith(`${T1}_`)) && c.status === 200 && after.names?.some((x) => x.startsWith(`${T2}_`)),
    `only ${T1}_* while ${T2} is down; back after restart`, { whileDown: { status: l.status, count: l.names?.length, ms: l.ms }, callT1: c.status, afterRestartCount: after.names?.length });
});

// Network posture
await gate('CIDR-NETAUTHZ', 'gateway', 'frontendPolicies.networkAuthorization (front CIDR): a request from an app network with a VALID token is refused before the adapter is called', async () => {
  const gwip = ipOn(`${P}-agw`, NET1); const m = mark();
  const js = `fetch('http://${gwip}:3000/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream',authorization:'Bearer '+process.env.T},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})}).then(r=>console.log(r.status),e=>console.log('ERR '+(e.cause?.code??e.message)))`;
  const fromApp = run('docker', ['exec', '-e', `T=${TOK.admin.tok}`, DB1, 'node', '-e', js], { allowFail: true }).stdout;
  const front = await listTools(ADMIN);
  await sleep(300); const s = since(m);
  return verdict(!/^200$/.test(fromApp) && front.status === 200 && s.ad.length === 1, 'app network refused; adapter called only for the front request', { fromAppNetwork: fromApp, fromFrontViaTraefik: front.status, adapterCallsDuring: s.ad.length });
});
await gate('SOCKETS', 'gateway', 'Admin/stats/readiness only on unix sockets: TCP 15000/15020/15021 refused from app and front networks; socket API works; storage readOnly refuses POST /api/config; config_dump has no raw secret', async () => {
  const gwApp = ipOn(`${P}-agw`, NET1); const gwFront = ipOn(`${P}-agw`, NET_FRONT);
  const probe = (ctr, ip) => run('docker', ['exec', ctr, 'node', '-e', `Promise.all([15000,15020,15021,3000].map(p=>fetch('http://${ip}:'+p+'/',{signal:AbortSignal.timeout(2000)}).then(r=>p+':'+r.status,e=>p+':'+(e.cause?.code??e.name)))).then(a=>console.log(a.join(' ')))`], { allowFail: true }).stdout;
  const fromApp = probe(DB1, gwApp);
  const frontProbe = run('docker', ['run', '--rm', '--name', `${P}-front-probe`, '--network', NET_FRONT, FIX, 'node', '-e', `Promise.all([15000,15020,15021].map(p=>fetch('http://${gwFront}:'+p+'/',{signal:AbortSignal.timeout(2000)}).then(r=>p+':'+r.status,e=>p+':'+(e.cause?.code??e.name)))).then(a=>console.log(a.join(' ')))`], { allowFail: true }).stdout;
  const rt = reloadState(runtime());
  const ready = run('docker', [...SOCK, '/run/agentgateway/ready.sock', '-o', '/dev/null', '-w', '%{http_code}', 'http://localhost/healthz/ready'], { allowFail: true }).stdout;
  const metrics = run('docker', [...SOCK, '/run/agentgateway/stats.sock', 'http://localhost/metrics'], { allowFail: true }).stdout;
  const post = admin('/api/config', ['-o', '/dev/null', '-w', '%{http_code}', '-X', 'POST', '-H', 'content-type: application/json', '--data', '{}']);
  const dump = admin('/config_dump');
  const leaked = [...SECRET_VALUES.entries()].filter(([v]) => v && dump.includes(v)).map(([, l]) => l).concat(Object.values(TOK).filter((t) => dump.includes(t.tok)).map((t) => t.id));
  const ok = !/:200/.test(fromApp.replace(/3000:\S+/, '')) && !/:200/.test(frontProbe) && rt?.synchronized === true && ready === '200' && /agentgateway_/.test(metrics) && post === '403' && leaked.length === 0;
  return verdict(ok, 'TCP refused; socket runtime synchronized; ready 200; metrics on socket; POST /api/config 403; no secret in config_dump',
    { fromAppNetwork: fromApp, fromFrontNetwork: frontProbe, configReload: rt, readySock: ready, metricsSockLines: metrics.split('\n').length, postApiConfig: post, secretsInConfigDump: leaked, configDumpBytes: dump.length });
});
await gate('ADMIN-SOCK-NONROOT', 'gateway', 'Who can use the admin socket: uid 65532 yes; a non-root hola uid (1500, in gid 1600) — the socket is created by the gateway with its own mode', async () => {
  const ls = run('docker', ['run', '--rm', '--name', `${P}-sockls`, '-v', `${P}-agwsock:/s:ro`, BUSYBOX, 'ls', '-ln', '/s'], { allowFail: true }).stdout;
  const asHola = run('docker', ['run', '--rm', '--name', `${P}-sockq-hola`, '--user', `${HOLA_UID}:${HOLA_UID}`, '--group-add', String(GW_GID), '-v', `${P}-agwsock:/run/agentgateway:ro`, CURL, '-s', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '5', '--unix-socket', '/run/agentgateway/admin.sock', 'http://localhost/api/runtime'], { allowFail: true });
  const asRoot = run('docker', ['run', '--rm', '--name', `${P}-sockq-root`, '--user', '0', '-v', `${P}-agwsock:/run/agentgateway:ro`, CURL, '-s', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '5', '--unix-socket', '/run/agentgateway/admin.sock', 'http://localhost/api/runtime'], { allowFail: true });
  return { result: 'INFO', expected: 'recorded', observed: { socketDir: ls, nonRootHolaUid: { rc: asHola.rc, http: asHola.stdout }, root: { rc: asRoot.rc, http: asRoot.stdout } } };
});
await gate('POSTURE', 'gateway', 'Runtime posture of the running gateway', async () => {
  const j = JSON.parse(docker('inspect', `${P}-agw`))[0];
  const pid = j.State.Pid; let status = '';
  try { status = readFileSync(`/proc/${pid}/status`, 'utf8'); } catch { /* not visible */ }
  const o = { user: j.Config.User, groupAdd: j.HostConfig.GroupAdd, readOnlyRootfs: j.HostConfig.ReadonlyRootfs, capDrop: j.HostConfig.CapDrop, securityOpt: j.HostConfig.SecurityOpt, ports: j.HostConfig.PortBindings, mounts: j.Mounts.map((m) => ({ dst: m.Destination, rw: m.RW })), networks: Object.keys(j.NetworkSettings.Networks), procUid: /Uid:\s+(\d+)/.exec(status)?.[1], procGroups: /Groups:\s*([\d ]*)/.exec(status)?.[1]?.trim() };
  const ok = o.readOnlyRootfs && o.capDrop?.includes('ALL') && o.mounts.find((m) => m.dst === '/etc/agentgateway')?.rw === false && o.mounts.find((m) => m.dst === '/run/secrets/hola-mcp')?.rw === false && Object.keys(o.ports ?? {}).length === 0 && (o.procUid === undefined || o.procUid === String(GW_UID));
  return verdict(ok, 'uid 65532, groups 1600, ro rootfs, cap-drop ALL, ro config + secrets, no ports, no docker socket', o);
});

// ============================================================================================
// 3. Hola MCP tokens through the adapter (gap 2)
// ============================================================================================
await gate('TOK-PRESENT', 'auth', 'Hola token accepted as Authorization: Bearer hola_mcp_… (also lowercase scheme) and as X-API-Key', async () => {
  const a = await callTool(`${T1}_search`, { query: 'b' }, ADMIN);
  const b = await callTool(`${T1}_search`, { query: 'k' }, xkey(TOK.admin.tok));
  const c = await callTool(`${T1}_search`, { query: 'l' }, { authorization: `bearer ${TOK.admin.tok}` });
  const r = await listTools(bearer(TOK.reader.tok));
  return verdict([a, b, c].every((x) => x.status === 200 && x.body?.result?.structuredContent?.upstream === T1) && r.names?.length === 2, 'all 200; reader profile applied', { bearer: a.status, xApiKey: b.status, lowercaseBearer: c.status, readerTools: r.names });
});
await gate('TOK-REJECT', 'auth', 'Wrong / unknown / malformed / expired / revoked-flag Hola tokens, garbage bearer, both headers: 401, upstream untouched, decided on the right path', async () => {
  await sleep(500); // let the previous gate's stateless fan-out finish its DELETE teardown
  const m = mark();
  const wrong = `hola_mcp_${TOK.admin.id}_${randomBytes(32).toString('base64url')}`; secretLabel(wrong, '<wrong-secret-token>');
  const unknown = `hola_mcp_${'z'.repeat(12)}_${randomBytes(32).toString('base64url')}`; secretLabel(unknown, '<unknown-id-token>');
  const cases = {
    wrongSecretBearer: await listTools(bearer(wrong)), unknownIdBearer: await listTools(bearer(unknown)), malformedHolaBearer: await listTools(bearer('hola_mcp_short')),
    wrongSecretXApiKey: await listTools(xkey(wrong)), garbageXApiKey: await listTools(xkey('not-a-hola-token')), garbageBearer: await listTools(bearer('abc.def.ghi')),
    bothHeaders: await listTools({ ...ADMIN, ...xkey(TOK.admin.tok) }),
    expiredRecord: await listTools(bearer(TOK.expired.tok)), revokedFlagRecord: await listTools(xkey(TOK.flagged.tok)),
  };
  await sleep(300); const s = since(m);
  const reasons = s.ad.map((e) => `${e.status} ${e.reason} via=${e.via ?? '-'}`);
  const ok = Object.values(cases).every((c) => c.status === 401) && s.up[T1].length + s.up[T2].length === 0
    && reasons.slice(0, 5).every((r) => /token-(unknown|malformed)/.test(r)) && /jwt-invalid/.test(reasons[5] ?? '') && /ambiguous/.test(reasons[6] ?? '')
    && /token-expired/.test(reasons[7] ?? '') && /token-revoked/.test(reasons[8] ?? '');
  return verdict(ok, 'all 401; hola-format values never reach the JWT verifier', { status: Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, v.status])), adapterDecisions: reasons, upstreamRequests: s.up[T1].length + s.up[T2].length });
});
await gate('TOK-STORE-DOWN', 'auth', 'Token store unreadable (file removed): Hola tokens fail closed (503), restored store serves again with no restart', async () => {
  holaSh('mv /state/mcp/adapter/tokens.json /state/mcp/adapter/.parked');
  const down = await listTools(ADMIN);
  holaSh('mv /state/mcp/adapter/.parked /state/mcp/adapter/tokens.json');
  const back = await listTools(ADMIN);
  return verdict(down.status === 503 && back.status === 200, '503 then 200', { whileMissing: down.status, afterRestore: back.status });
});
await gate('TOK-REVOKE', 'auth', 'Revocation: removing a token from the store denies the NEXT request of an already-connected SDK client (TS SDK 1.32.2, Bearer hola_mcp_…)', async () => {
  const transport = new StreamableHTTPClientTransport(new URL(`${MCP_ORIGIN}/mcp`), { requestInit: { headers: bearer(TOK.revokee.tok) } });
  const client = new Client({ name: 'mcp01-cmb-sdk', version: '0' });
  await client.connect(transport);
  const before = await client.callTool({ name: `${T1}_search`, arguments: { query: 'pre' } });
  const w = holaWrite('mcp/adapter/tokens.json', storeJson(['admin', 'reader'], STORE_EXTRA));
  const m = mark(); const tries = []; let deniedAt;
  for (let i = 0; i < 100 && !deniedAt; i++) {
    const t = now();
    try { const r = await client.callTool({ name: `${T1}_search`, arguments: { query: `post${i}` } }); tries.push({ ok: !r.isError, at: t - w.at }); }
    catch (e) { deniedAt = now(); tries.push({ ok: false, at: t - w.at, err: e.message.slice(0, 120) }); }
  }
  await client.close().catch(() => {});
  await sleep(300); const s = since(m);
  const okAfter = tries.filter((x) => x.ok).length;
  return verdict(Boolean(before.structuredContent?.upstream === T1) && deniedAt && okAfter === 0 && toolCalls(s.up[T1]).length === 0,
    'first request after the store rename is denied; 0 upstream calls after', { beforeRevocation: before.structuredContent?.upstream, writeToFirstDenialMs: deniedAt - w.at, successfulCallsAfterWrite: okAfter, firstAttempt: tries[0], storeWrite: { mode: w.mode, gid: w.gid } });
});

// ============================================================================================
// 4. OAuth (Authentik JWT) through the same adapter, then the Authentik outage (gap 2 + 3)
// ============================================================================================
let browser; const ctxs = {};
async function mint(user) {
  if (!browser) browser = await launchBrowser();
  // One browser context per user: a shared context keeps the first user's Authentik session
  // cookie, and every later "user" would silently be minted as that first user.
  ctxs[user] ??= await browser.newContext();
  const r = await mintTokens(ctxs[user], { app: state.apps.mcpAud, user, password: akSecrets.users[user], redirectUri: state.callback });
  if (!r.tokens) throw new Error(`mint ${user}: ${JSON.stringify(r.authorize ?? r.exchange).slice(0, 300)}`);
  return r.tokens;
}
let jwtAdmin; let jwtReader;
await gate('JWT-OK', 'auth', 'Authentik access token (code + S256 via headless Chromium) on the same /mcp: admin lists+calls, reader sees only search, ID token refused', async () => {
  jwtAdmin = await mint('mcp-admin'); jwtReader = await mint('mcp-reader');
  const l = await listTools(bearer(jwtAdmin.access_token)); const c = await callTool(`${T2}_search`, { query: 'jwt' }, bearer(jwtAdmin.access_token));
  const r = await listTools(bearer(jwtReader.access_token)); const idt = await listTools(bearer(jwtAdmin.id_token));
  const claims = decodeJwt(jwtAdmin.access_token).payload;
  const reasons = adLog().slice(-4).map((e) => `${e.status} ${e.reason ?? ''} via=${e.via}`);
  return verdict(l.status === 200 && c.body?.result?.structuredContent?.upstream === T2 && r.names?.length === 2 && idt.status === 401,
    'admin 200 (list+call); reader 2 search tools; ID token 401', { adminList: l.names?.length, adminCall: c.status, readerTools: r.names, idToken: idt.status, aud: claims.aud, scope: claims.scope, profile: claims.hola_mcp_profile, adapterDecisions: reasons });
});

const OUT = {};
await gate('OUT-PREP', 'outage', 'Fresh access token minted, then Authentik server + worker stopped', async () => {
  OUT.jwt = (await mint('mcp-admin')).access_token;
  OUT.exp = decodeJwt(OUT.jwt).payload.exp * 1000;
  const pre = await listTools(bearer(OUT.jwt));
  docker('stop', '-t', '5', `${P}-ak-server`, `${P}-ak-worker`);
  OUT.stoppedAt = now();
  return { result: pre.status === 200 ? 'PASS' : 'FAIL', expected: 'JWT 200 before the outage', observed: { preOutageJwt: pre.status, tokenSecondsLeft: Math.round((OUT.exp - now()) / 1000) } };
});
await gate('OUT-C1', 'outage', '(c) OAuth during the outage, adapter running (JWKS cached): fails closed — status recorded; upstream untouched', async () => {
  await sleep(2500); // past the 2 s introspection cache
  const m = mark(); const r = await listTools(bearer(OUT.jwt)); await sleep(200); const s = since(m);
  return verdict([401, 503].includes(r.status) && s.up[T1].length + s.up[T2].length === 0, '503 or 401, no upstream contact', { status: r.status, adapter: s.ad.map((e) => `${e.status} ${e.reason}`) });
});
await gate('OUT-B1', 'outage', '(b) Hola tokens keep working during the outage (bearer and X-API-Key)', async () => {
  const a = await callTool(`${T1}_search`, { query: 'out' }, ADMIN); const b = await listTools(xkey(TOK.reader.tok));
  return verdict(a.status === 200 && a.body?.result?.structuredContent && b.status === 200, '200', { bearerCall: a.status, xApiKeyList: b.status });
});
await gate('OUT-A1', 'outage', '(a) Gateway RESTART during the outage: starts and serves (no JWKS in its config)', async () => {
  const t0 = now(); docker('restart', '-t', '5', `${P}-agw`); const w = await waitServing(ADMIN, 30_000);
  const logs = run('docker', ['logs', '--since', `${Math.ceil((now() - t0) / 1000) + 2}s`, `${P}-agw`], { allowFail: true });
  const fatal = `${logs.stdout}\n${logs.stderr}`.split('\n').filter((l) => /JWKS|failed to load|panic|Error:/i.test(l)).slice(0, 5);
  return verdict(w.status === 200, 'serves Hola-token requests after restart', { restartToServingMs: now() - t0, ...w, jwksErrorsInLog: fatal });
});
await gate('OUT-A2', 'outage', '(a) Gateway COLD CREATE (rm + create + start) during the outage: starts and serves', async () => {
  const t0 = now(); createGateway(); const w = await waitServing(ADMIN, 30_000);
  const running = docker('inspect', '-f', '{{.State.Status}} restarts={{.RestartCount}}', `${P}-agw`);
  return verdict(w.status === 200, 'serves', { createToServingMs: now() - t0, ...w, state: running });
});
await gate('OUT-C2', 'outage', '(c) OAuth after the ADAPTER restarts during the outage (empty JWKS cache, and a NEW IP on the front network): fails closed; Hola tokens recover without touching the gateway', async () => {
  const r0 = await restartAdapterOnNewIp();
  const rec = await pollHola(r0.t0, 45_000);
  const m = mark(); const r = await listTools(bearer(OUT.jwt)); const h = await listTools(ADMIN); await sleep(200); const s = since(m);
  dockerTry('rm', '-f', SQUAT);
  return verdict([401, 503].includes(r.status) && h.status === 200 && r0.holaWhileStarting === 503 && rec.recoveredMs !== null && rec.recoveredMs <= r0.listeningMs + 10_000,
    'JWT 503/401; Hola 503 while the adapter starts, then 200 within dns.maxTtl (5 s) of it listening',
    { jwt: r.status, hola: h.status, adapterIp: { before: r0.before, after: r0.after }, adapterRestartToListeningMs: r0.listeningMs, holaWhileAdapterStarting: r0.holaWhileStarting, holaRecovery: rec, adapter: s.ad.map((e) => `${e.status} ${e.reason ?? ''}`) });
});
await gate('OUT-D', 'outage', '(d) Authentik back: OAuth served again without touching the gateway or the adapter', async () => {
  const t0 = now(); docker('start', `${P}-ak-server`, `${P}-ak-worker`);
  let r; let tok = OUT.jwt; let minted = false;
  while (now() - t0 < 240_000) {
    if (now() > OUT.exp - 5000 && !minted) { try { tok = (await mint('mcp-admin')).access_token; minted = true; } catch { /* AK not ready */ } }
    r = await listTools(bearer(tok));
    if (r.status === 200) break;
    await sleep(1000);
  }
  const reasons = adLog().slice(-3).map((e) => `${e.status} ${e.reason ?? ''}`);
  const gwRestarts = docker('inspect', '-f', '{{.RestartCount}} {{.State.StartedAt}}', `${P}-agw`);
  return verdict(r?.status === 200, 'JWT 200 again, no operator action', { startToServingMs: now() - t0, outageMs: now() - OUT.stoppedAt, usedFreshToken: minted, lastAdapterDecisions: reasons, gateway: gwRestarts });
});
if (browser) { await browser.close(); closeLoopbackListeners(); }

// ============================================================================================
// 5. Header stripping (gap 5)
// ============================================================================================
const HOSTILE = {
  cookie: 'sid=leak', 'proxy-authorization': 'Basic bGVhazpsZWFr', 'x-hola-identity-secret': 'leak',
  'x-authentik-username': 'akadmin', 'x-authentik-groups': 'hola-admins', 'x-authentik-entitlements': 'all', 'x-authentik-email': 'a@b', 'x-authentik-name': 'n', 'x-authentik-uid': 'u', 'x-authentik-jwt': 'leak',
  'x-authentik-meta-jwks': 'x', 'x-authentik-meta-outpost': 'x', 'x-authentik-meta-provider': 'x', 'x-authentik-meta-app': 'x', 'x-authentik-meta-version': 'x',
  'x-forwarded-for': '6.6.6.6', 'x-forwarded-host': 'evil', 'x-forwarded-proto': 'http', 'x-forwarded-port': '1', 'x-forwarded-server': 'evil', 'x-forwarded-prefix': '/x', 'x-forwarded-uri': '/x', 'x-forwarded-method': 'GET',
  'x-real-ip': '6.6.6.6', forwarded: 'for=6.6.6.6',
};
const FORBIDDEN = new Set([...Object.keys(HOSTILE), 'x-api-key']);
async function headerProbe(presentation) {
  const m = mark();
  const h = { ...HOSTILE, ...(presentation === 'bearer' ? ADMIN : xkey(TOK.admin.tok)) };
  const calls = { [T1]: await callTool(`${T1}_headers`, {}, h), [T2]: await callTool(`${T2}_headers`, {}, h) };
  await sleep(300); const s = since(m);
  const leaks = {}; const authz = {};
  for (const t of [T1, T2]) {
    const seen = s.up[t].flatMap((e) => Object.keys(e.headers ?? {}));
    leaks[t] = [...new Set(seen.filter((k) => FORBIDDEN.has(k) || k.startsWith('x-authentik-') || k.startsWith('x-forwarded-')))];
    authz[t] = [...new Set(s.up[t].map((e) => e.headers?.authorization ?? null))].map((v) => (v === h12(`Bearer ${UPSTREAM[t]}`) ? 'gateway-file-bearer' : v === null ? 'absent' : `OTHER:${v}`));
  }
  return { status: Object.fromEntries(Object.entries(calls).map(([k, v]) => [k, v.status])), upstreamRequests: Object.fromEntries([T1, T2].map((t) => [t, s.up[t].length])), leaks, authorizationAtUpstream: authz };
}
const clean = (o) => Object.values(o.leaks).every((l) => l.length === 0) && Object.values(o.authorizationAtUpstream).every((a) => a.length === 1 && a[0] === 'gateway-file-bearer') && Object.values(o.status).every((s) => s === 200);
await gate('HDR-EXACT', 'headers', 'Exact-name strip list (route + every target): none of 26 hostile/identity headers nor the client credential reaches either upstream (Bearer and X-API-Key presentations; X-Forwarded-*/X-Real-Ip are Traefik-set)', async () => {
  const a = await headerProbe('bearer'); const b = await headerProbe('x-api-key');
  return verdict(clean(a) && clean(b), 'no forbidden header; Authorization at upstream = the gateway file bearer only', { bearer: a, xApiKey: b });
});
async function variant(id, title, text, marker, expectFn, { finding = false } = {}) {
  return gate(id, 'headers', title, async () => {
    const ap = await apply(text, marker);
    if (!ap.valid) return { result: 'FAIL', expected: 'valid', observed: ap };
    const o = await headerProbe('bearer');
    const ok = expectFn(o);
    return { ...verdict(ok, finding ? 'see note' : 'clean', { apply: { confirmed: ap.confirmed, confirmMs: ap.confirmMs }, ...o }) };
  });
}
const base = render();
const WILD = ['proxy-authorization', 'cookie', 'x-api-key', 'x-hola-identity-secret', 'x-authentik-*', 'x-forwarded-*', 'x-real-ip', 'forwarded'];
await variant('HDR-WILDCARD', 'Wildcards: remove [x-authentik-*, x-forwarded-*] (route + targets) — accepted by --validate-only, but are they honoured?',
  routeName(block(block(base, 'route-strip', `        requestHeaderModifier:\n          remove: [authorization, ${WILD.join(', ')}]`), 'targets',
    targetsBlock([{ name: T1, host: `http://mcp-${D1}:8080/mcp`, token: T1, strip: WILD }, { name: T2, host: `http://mcp-${D2}:8080/mcp`, token: T2, strip: WILD }])), 'mcp-v-wildcard'),
  'mcp-v-wildcard', (o) => clean(o), { finding: true });
await variant('HDR-ROUTE-ONLY', 'Route-level exact list only (no per-target lists): is the route strip enough for MCP fan-out requests?',
  routeName(block(base, 'targets', targetsBlock([{ name: T1, host: `http://mcp-${D1}:8080/mcp`, token: T1 }, { name: T2, host: `http://mcp-${D2}:8080/mcp`, token: T2 }])), 'mcp-v-routeonly'),
  'mcp-v-routeonly', (o) => clean(o));
await variant('HDR-TARGET-ONLY', 'Per-target exact lists only (no route list; authorization NOT stripped per target because backendAuth overwrites it)',
  routeName(block(base, 'route-strip', ''), 'mcp-v-targetonly'), 'mcp-v-targetonly', (o) => clean(o));
await variant('HDR-TARGET-AUTHZ', 'Per-target list that ALSO removes authorization on a backendAuth target: does the gateway still send its own upstream credential?',
  routeName(block(base, 'targets', targetsBlock([{ name: T1, host: `http://mcp-${D1}:8080/mcp`, token: T1, strip: ['authorization', ...STRIP_COMMON] }, { name: T2, host: `http://mcp-${D2}:8080/mcp`, token: T2, strip: STRIP_COMMON }])), 'mcp-v-targetauthz'),
  'mcp-v-targetauthz', (o) => clean(o), { finding: true });

// ============================================================================================
// 6. Remaining variants of the combined config
// ============================================================================================
await gate('PREFIX-SINGLE', 'gateway', 'prefixMode always with ONE configured target: names still <target>_<tool>', async () => {
  const ap = await apply(routeName(block(base, 'targets', targetsBlock([{ name: T1, host: `http://mcp-${D1}:8080/mcp`, token: T1, strip: STRIP_COMMON }])), 'mcp-v-single'), 'mcp-v-single');
  const l = await listTools(ADMIN);
  return verdict(ap.confirmed && l.names?.length && l.names.every((x) => x.startsWith(`${T1}_`)), `all ${T1}_*`, { confirmed: ap.confirmed, count: l.names?.length, sample: l.names?.slice(0, 3) });
});
await gate('RATE', 'gateway', 'localRateLimit (variant: 3 requests / 60 s): over-budget requests rejected without upstream contact', async () => {
  const ap = await apply(routeName(block(base, 'rate', '        localRateLimit:\n        - { maxTokens: 3, tokensPerFill: 3, fillInterval: 60s, type: requests }'), 'mcp-v-rate'), 'mcp-v-rate');
  await sleep(500);
  const m = mark(); const rs = [];
  for (let i = 0; i < 6; i++) rs.push(await callTool(`${T1}_search`, { query: `r${i}` }, ADMIN));
  await sleep(300); const s = since(m);
  const st = rs.map((r) => (r.status === 200 && !r.body?.error && !r.body?.result?.isError ? 'ok' : `${r.status}${r.body?.error ? ':' + r.body.error.code : ''}${r.body?.result?.isError ? ':isError' : ''}`));
  return verdict(ap.confirmed && st.filter((x) => x === 'ok').length <= 3 && st.filter((x) => x !== 'ok').length >= 3 && toolCalls(s.up[T1]).length === st.filter((x) => x === 'ok').length,
    '<=3 ok, rest rejected; upstream tools/call count == ok count', { confirmed: ap.confirmed, results: st, upstreamToolCalls: toolCalls(s.up[T1]).length });
});
await gate('CIDR-ROUTE', 'gateway', 'Contrast: the same CIDR rule as ROUTE authorization (gateway PoC ISO-3b form) runs AFTER extAuthz — an app network gets 403 but the adapter is consulted (valid/invalid token oracle)', async () => {
  const t = block(base.replace(/frontendPolicies:\n[\s\S]*?\nbinds:/, 'binds:'), 'route-authz', `        authorization:\n          rules:\n          - allow: 'cidr("${FRONT_CIDR}").containsIP(source.address)'`);
  const ap = await apply(routeName(t, 'mcp-v-cidrroute'), 'mcp-v-cidrroute');
  const gwip = ipOn(`${P}-agw`, NET1);
  const js = (tok) => `fetch('http://${gwip}:3000/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream',authorization:'Bearer ${tok}'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})}).then(r=>console.log(r.status),e=>console.log('ERR '+(e.cause?.code??e.message)))`;
  const m = mark();
  const valid = run('docker', ['exec', DB1, 'node', '-e', js(TOK.admin.tok)], { allowFail: true }).stdout;
  const invalid = run('docker', ['exec', DB1, 'node', '-e', js('hola_mcp_zzzzzzzzzzzz_' + 'A'.repeat(43))], { allowFail: true }).stdout;
  await sleep(300); const s = since(m);
  return { result: 'INFO', expected: 'recorded (the networkAuthorization form is the one in the template)', observed: { confirmed: ap.confirmed, validTokenFromApp: valid, invalidTokenFromApp: invalid, adapterCalls: s.ad.length } };
});
await gate('ROUTESFORM-RUN', 'config', 'The gateways:+routes: form of the same config, applied by hot reload, serves the same aggregate', async () => {
  const ap = await apply(toRoutesForm(routeName(base, 'mcp-v-routesform')), 'mcp-v-routesform');
  const l = await listTools(ADMIN); const c = await callTool(`${T2}_search`, { query: 'rf' }, ADMIN);
  return verdict(ap.confirmed && l.names?.length === adminList.names?.length && c.body?.result?.structuredContent?.upstream === T2, 'same tool count; call OK', { confirmed: ap.confirmed, count: l.names?.length, call: c.status });
});

// ============================================================================================
// 7. Deployment-unique upstream host names (gap 6)
// ============================================================================================
const ipC1 = ipOn(C1, NET1); const ipC2 = ipOn(C2, NET2); const ipLong = ipOn(C2LONG, NET2);
await gate('HOST-DNS', 'hostnames', 'DNS from a container on BOTH app networks (the gateway\'s position), 500 lookups per name', async () => {
  dockerTry('rm', '-f', `${P}-dualhome`);
  docker('run', '-d', '--name', `${P}-dualhome`, '--network', NET1, FIX, 'sleep', '3600'); docker('network', 'connect', NET2, `${P}-dualhome`);
  const names = ['mcp', `mcp-${D1}`, `mcp-${D2}`, C1, C2, C2LONG];
  const js = `const d=require('dns').promises;(async()=>{const out={};for(const n of ${JSON.stringify(names)}){const s=new Set();for(let i=0;i<500;i++){try{const r=await d.lookup(n,{all:true});s.add(r.map(x=>x.address).sort().join(','))}catch(e){s.add('ERR '+e.code)}}out[n]=[...s]}console.log(JSON.stringify(out))})()`;
  const o = JSON.parse(docker('exec', `${P}-dualhome`, 'node', '-e', js));
  const ok = JSON.stringify(o[`mcp-${D1}`]) === JSON.stringify([ipC1]) && JSON.stringify(o[`mcp-${D2}`]) === JSON.stringify([ipC2]) && JSON.stringify(o[C1]) === JSON.stringify([ipC1]) && JSON.stringify(o[C2]) === JSON.stringify([ipC2]);
  return verdict(ok, 'alias and container name each resolve to exactly their own deployment, every time', { answers: o, ipC1, ipC2, ipLong, nameLengths: Object.fromEntries(names.map((n) => [n, n.length])) });
});
const hostTargets = [
  { name: 'a1', host: `http://mcp-${D1}:8080/mcp`, token: T1, strip: STRIP_COMMON, want: T1 },
  { name: 'a2', host: `http://mcp-${D2}:8080/mcp`, token: T2, strip: STRIP_COMMON, want: T2 },
  { name: 'c1', host: `http://${C1}:8080/mcp`, token: T1, strip: STRIP_COMMON, want: T1 },
  { name: 'c2', host: `http://${C2}:8080/mcp`, token: T2, strip: STRIP_COMMON, want: T2 },
  { name: 'c2long', host: `http://${C2LONG}:8080/mcp`, strip: STRIP_COMMON, want: `${T2}-long` },
  { name: 'bare', host: 'http://mcp:8080/mcp', token: T1, strip: STRIP_COMMON, want: null },
];
let hostApply;
await gate('HOST-GW-VALIDATE', 'hostnames', 'Gateway variant with six targets (alias x2, container name x2, a >63-char container name, bare service name) validates and applies', async () => {
  hostApply = await apply(routeName(block(block(base, 'targets', targetsBlock(hostTargets)), 'rate', '        localRateLimit:\n        - { maxTokens: 5000, tokensPerFill: 5000, fillInterval: 60s, type: requests }'), 'mcp-v-hosts'), 'mcp-v-hosts');
  const l = await listTools(ADMIN);
  const per = Object.fromEntries(hostTargets.map((t) => [t.name, (l.names ?? []).filter((n) => n.startsWith(`${t.name}_`)).length]));
  return verdict(hostApply.valid && hostApply.confirmed, 'valid + confirmed', { apply: hostApply, toolsPerTarget: per });
});
const ITER = 100; const tally = {};
for (const t of hostTargets) {
  const counts = {}; const errors = {};
  for (let i = 0; i < ITER; i++) {
    const r = await callTool(`${t.name}_search`, { query: `${i}` }, ADMIN);
    const u = r.body?.result?.structuredContent?.upstream;
    if (u) counts[u] = (counts[u] ?? 0) + 1; else { const k = `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.result?.content?.[0]?.text ?? r.error ?? '').slice(0, 80)}`; errors[k] = (errors[k] ?? 0) + 1; }
  }
  tally[t.name] = { counts, errors };
}
await gate('HOST-ALIAS', 'hostnames', `Hola-injected per-deployment alias mcp-<deploymentId>: ${ITER}/${ITER} calls per target land on the right deployment`, async () => {
  const ok = tally.a1.counts[T1] === ITER && tally.a2.counts[T2] === ITER;
  return verdict(ok, `${ITER} -> own deployment each`, { a1: tally.a1, a2: tally.a2, aliasLength: `mcp-${D1}`.length });
});
await gate('HOST-CNAME', 'hostnames', `Compose container name <project>-<service>-1: ${ITER}/${ITER} calls per target land on the right deployment`, async () => {
  const ok = tally.c1.counts[T1] === ITER && tally.c2.counts[T2] === ITER;
  return verdict(ok, `${ITER} -> own deployment each`, { c1: tally.c1, c2: tally.c2, nameLength: C1.length });
});
await gate('HOST-CNAME-LONG', 'hostnames', 'Container name longer than 63 characters (one DNS label): resolvable and usable as a target?', async () => {
  const ok = tally.c2long.counts[`${T2}-long`] === ITER;
  return verdict(ok, `${ITER} calls reach the long-named service`, { c2long: tally.c2long, name: C2LONG, length: C2LONG.length, holaEquivalent: `hola-<uuid>-<service>-1 = ${'hola-'.length + 36 + 3}+len(service) chars` });
});
await gate('HOST-BARE', 'hostnames', 'Bare compose service name `mcp` (ISO-4): can it address deployment 2?', async () => {
  const ok = Boolean(tally.bare.counts[T2]) && Boolean(tally.bare.counts[T1]);
  return verdict(ok, 'each deployment addressable (it is not)', { bare: tally.bare, note: 'the name exists on both app networks; the gateway always gets the same one' });
});
await gate('HOST-ALIAS-SPOOF', 'hostnames', 'A service of one deployment declares the network alias mcp-<OTHER deployment> on its own network (something a compose file can say), in both directions: do alias-target calls still land on the right deployment?', async () => {
  const spoof = async (spoofer, net, victimD, target, expectT) => {
    docker('network', 'disconnect', net, spoofer); docker('network', 'connect', '--alias', `mcp-${victimD}`, '--alias', 'db', net, spoofer);
    await sleep(6000); // past dns.maxTtl
    const lookup = docker('exec', `${P}-dualhome`, 'node', '-e', `require('dns').promises.lookup('mcp-${victimD}',{all:true}).then(r=>console.log(r.map(x=>x.address).join(',')))`);
    const c = {};
    for (let i = 0; i < 100; i++) { const r = await callTool(`${target}_search`, { query: 'sp' }, ADMIN); const u = r.body?.result?.structuredContent?.upstream ?? `ERR ${r.status}`; c[u] = (c[u] ?? 0) + 1; }
    const spooferIp = ipOn(spoofer, net);
    docker('network', 'disconnect', net, spoofer); docker('network', 'connect', '--alias', 'db', net, spoofer);
    return { counts: c, dualHomedLookup: lookup, spooferIp, correct: c[expectT] === 100 };
  };
  // Deployment 2's db (on the lexically LATER network) claims deployment 1's alias, then
  // deployment 1's db (on the lexically EARLIER network) claims deployment 2's alias.
  const d2claimsD1 = await spoof(`${P}-hola-${D2}-db-1`, NET2, D1, 'a1', T1);
  const d1claimsD2 = await spoof(DB1, NET1, D2, 'a2', T2);
  await sleep(6000);
  return verdict(d2claimsD1.correct && d1claimsD2.correct, '100/100 on the right deployment in both directions',
    { d2ClaimsD1Alias: d2claimsD1, d1ClaimsD2Alias: d1claimsD2, realIps: { d1: ipOn(C1, NET1), d2: ipOn(C2, NET2) }, networkOrder: [NET1, NET2].sort() });
});
await gate('HOST-RECREATE', 'hostnames', 'After `docker compose up --force-recreate` of deployment 1\'s MCP service on a NEW IP (a squatter holds the old one), both naming schemes route to deployment 1 again within dns.maxTtl, and never to deployment 2', async () => {
  const ipBefore = ipOn(C1, NET1);
  run('docker', ['compose', '-p', `${P}-hola-${D1}`, '-f', path.join(HERE, 'apps/app.compose.yaml'), '--env-file', path.join(WORK, `app-${T1}.env`), 'stop', 'mcp']);
  dockerTry('rm', '-f', SQUAT); docker('run', '-d', '--name', SQUAT, '--network', NET1, '--ip', ipBefore, BUSYBOX, 'sleep', '900');
  const t0 = now();
  run('docker', ['compose', '-p', `${P}-hola-${D1}`, '-f', path.join(HERE, 'apps/app.compose.yaml'), '--env-file', path.join(WORK, `app-${T1}.env`), 'up', '-d', '--force-recreate', '--no-deps', 'mcp']);
  const ipAfter = ipOn(C1, NET1);
  // Until both names answer from deployment 1, record what each call got (errors are expected
  // while the gateway still holds the old address; landing on deployment 2 would be misrouting).
  const transient = {}; let settledMs = null;
  while (now() - t0 < 30_000) {
    const rs = await Promise.all(['a1', 'c1'].map((t) => callTool(`${t}_search`, { query: 'rc' }, ADMIN)));
    const us = rs.map((r) => r.body?.result?.structuredContent?.upstream ?? `ERR ${r.status}${r.body?.error ? ' ' + r.body.error.code : ''}`);
    for (const u of us) transient[u] = (transient[u] ?? 0) + 1;
    if (us.every((u) => u === T1)) { settledMs = now() - t0; break; }
    await sleep(250);
  }
  dockerTry('rm', '-f', SQUAT);
  const res = {};
  for (const t of ['a1', 'c1']) { const c = {}; for (let i = 0; i < 20; i++) { const r = await callTool(`${t}_search`, { query: 'rc' }, ADMIN); const u = r.body?.result?.structuredContent?.upstream ?? `ERR ${r.status}`; c[u] = (c[u] ?? 0) + 1; } res[t] = c; }
  return verdict(ipAfter !== ipBefore && settledMs !== null && !transient[T2] && res.a1[T1] === 20 && res.c1[T1] === 20, 'new IP; settles within 30 s; never deployment 2; then 20/20 each',
    { ipBefore, ipAfter, settledMs, untilSettled: transient, after: res });
});

// restore the main config (and prove the Decision 8 flow once more)
await gate('DNS-NO-MAXTTL', 'gateway', 'Contrast: the same config WITHOUT config.dns.maxTtl (startup-only setting, so the gateway is restarted): adapter comes back on a new IP — how long does the gateway keep calling the old one?', async () => {
  const noTtl = routeName(base, 'mcp-v-nottl').replace(/^  dns:.*\n/m, '');
  if (noTtl.includes('maxTtl')) return { result: 'FAIL', expected: 'variant without maxTtl', observed: 'replace failed' };
  const v = validate(noTtl); if (v.rc !== 0) return { result: 'FAIL', expected: 'valid', observed: v };
  writeFileSync(path.join(AGWCFG, 'config.yaml'), noTtl); docker('restart', '-t', '2', `${P}-agw`);
  const up = await waitServing(); const c0 = await confirm('mcp-v-nottl');
  const r0 = await restartAdapterOnNewIp();
  const rec = await pollHola(r0.t0, 90_000);
  dockerTry('rm', '-f', SQUAT);
  const ttl = run('docker', ['exec', `${P}-adapter`, 'node', '-e', `require('dns').promises.resolve4('${P}-adapter',{ttl:true}).then(r=>console.log(r[0].ttl),e=>console.log('ERR '+e.code))`], { allowFail: true }).stdout;
  writeFileSync(path.join(AGWCFG, 'config.yaml'), routeName(base, 'mcp-main')); docker('restart', '-t', '2', `${P}-agw`);
  const back = await waitServing();
  return verdict(rec.recoveredMs !== null, 'Hola token served again within 90 s (it is not: Docker DNS TTL is 600 s and the gateway honours it)',
    { dockerDnsTtlSeconds: ttl, gatewayUp: up, confirmed: c0.ok, adapterIp: { before: r0.before, after: r0.after }, adapterRestartToListeningMs: r0.listeningMs, holaRecovery: rec, restoredWithRestart: back });
});
await gate('RESTORE', 'config', 'Main config re-applied via validate -> atomic write -> confirm', async () => {
  const ap = await apply(routeName(base, 'mcp-main'), 'mcp-main');
  const l = await listTools(ADMIN);
  return verdict(ap.valid && ap.confirmed && l.status === 200, 'confirmed', { confirmMs: ap.confirmMs, tools: l.names?.length });
});
await gate('SEC-ROTATE', 'secrets', 'Hot rotation under layout B: hola (uid 1500) rotates deployment 1\'s credential (app side, then the gateway file by temp+rename); calls recover with no restart', async () => {
  const fresh = secretLabel(randomBytes(32).toString('base64url'), '<upstream-rotated>');
  writeFileSync(path.join(WORK, `app-${T1}/.u.tmp`), fresh); chmodSync(path.join(WORK, `app-${T1}/.u.tmp`), 0o444); renameSync(path.join(WORK, `app-${T1}/.u.tmp`), path.join(WORK, `app-${T1}/upstream.token`));
  await sleep(300);
  const broken = await callTool(`${T1}_search`, { query: 'rot' }, ADMIN);
  const w = holaWrite(`mcp/gateway/${T1}.token`, fresh);
  let rec; const t0 = now();
  while (now() - t0 < 15000) { const r = await callTool(`${T1}_search`, { query: 'rot' }, ADMIN); if (r.body?.result?.structuredContent?.upstream === T1) { rec = now() - w.at; break; } await sleep(100); }
  return verdict(rec !== undefined && w.gid === GW_GID && w.mode === '440', 'recovers; new file 0440 gid 1600', { beforeGatewayRotation: broken.body?.result?.isError ? 'isError' : broken.status, recoveredMsAfterRename: rec, newFile: w });
});

// ------------------------------------------------------------------ write evidence
writeFileSync(path.join(EVID, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
const md = ['| Gate | Area | What was tested | Result | ms |', '|---|---|---|---|---|', ...results.map((r) => `| ${r.id} | ${r.area} | ${r.title.replace(/\|/g, '\\|')} | ${r.result === 'FAIL' && KNOWN_FINDINGS.has(r.id) ? 'FAIL (finding)' : r.result} | ${r.ms} |`)];
writeFileSync(path.join(EVID, 'results.md'), `# Combined PoC results (${new Date().toISOString()})\n\nGenerated by scripts/checks.mjs. Expected/observed values per gate: results.json.\n\n${md.join('\n')}\n`);
const unexpected = results.filter((r) => r.result === 'FAIL' && !KNOWN_FINDINGS.has(r.id)).map((r) => r.id);
const notFailing = [...KNOWN_FINDINGS].filter((k) => results.find((r) => r.id === k)?.result !== 'FAIL');
console.log(`\n${results.length} gates: ${['PASS', 'FAIL', 'INFO'].map((k) => `${results.filter((r) => r.result === k).length} ${k}`).join(', ')}`);
if (notFailing.length) console.log(`NOTE: known findings not reproduced: ${notFailing.join(' ')}`);
if (unexpected.length) { console.log(`UNEXPECTED FAIL: ${unexpected.join(' ')}`); process.exit(1); }
