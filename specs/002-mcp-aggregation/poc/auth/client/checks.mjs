// MCP Gateway 01 — AUTH proof-of-concept checks (test harness only).
// Runs every automated gate against the live mcp01-auth stack and writes
// evidence/results.json (+ small sanitized logs). Exit code 1 if any gate FAILs.
//
// Each gate asserts the behaviour of the RECOMMENDED configuration, or — for gates tagged
// `kind: 'finding'` — asserts that a characterized gap reproduces (so a silent upstream fix
// shows up as a changed result, not as a pass). Tokens, keys and passwords never reach a log.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';

import { SignJWT, exportSPKI, importJWK } from 'jose';

import {
  AUTH_ORIGIN, MCP_ORIGIN, MCP_RESOURCE, POC_DIR, RUN_DIR, installNetwork, readJson,
} from './lib/net.mjs';
import {
  authorizeInBrowser, authorizeUrl, closeLoopbackListeners, decodeJwt, exchangeCode, launchBrowser, mintTokens, pkcePair,
} from './lib/authentik.mjs';
import { HarnessOAuthProvider, sdkOAuthConnect } from './lib/sdk.mjs';

installNetwork();
const EVID = path.join(POC_DIR, 'evidence');
mkdirSync(EVID, { recursive: true });
const state = readJson(path.join(RUN_DIR, 'state.json'));
const secrets = readJson(path.join(RUN_DIR, 'secrets.json'));
const env = Object.fromEntries(readFileSync(path.join(RUN_DIR, 'env'), 'utf8').trim().split('\n').map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ------------------------------------------------------------------ sanitization
const REDACT = new Map();
for (const [k, a] of Object.entries(state.apps)) REDACT.set(a.clientId, `<${k}-client-id>`);
function sanitize(v) {
  let s = typeof v === 'string' ? v : JSON.stringify(v);
  if (s === undefined) return v;
  for (const [needle, label] of REDACT) s = s.split(needle).join(label);
  s = s.replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '<jwt>').replace(/hola_mcp_[A-Za-z0-9_-]{20,}/g, '<hola-mcp-token>');
  return typeof v === 'string' ? s : JSON.parse(s);
}
const claimsView = (p) => sanitize({ ...p, sub: p.sub && '<sub>', uid: p.uid && '<uid>', email: p.email && '<email>', sid: p.sid && '<sid>', nonce: p.nonce && '<nonce>' });

// ------------------------------------------------------------------ results
const results = [];
async function gate(id, area, title, fn, { kind = 'gate' } = {}) {
  if (ONLY && !ONLY.has(id) && !ONLY.has(area)) return;
  // Gates that use the shared admin/reader tokens get fresh ones (they live 5 minutes, and a
  // filtered run may skip the gates that mint them).
  if (/\b(adminAud|readerAud)\b/.test(fn.toString())) await ensureTokens();
  const t0 = Date.now();
  process.stdout.write(`[${id}] ${title} ... `);
  let r;
  try { r = await fn(); } catch (e) { r = { result: 'FAIL', observed: `exception: ${e.message}` }; }
  r = { id, area, kind, title, ...r, ms: Date.now() - t0 };
  results.push(sanitize(r));
  console.log(r.result);
  if (r.result === 'FAIL') console.log(`      expected: ${sanitize(JSON.stringify(r.expected))}\n      observed: ${sanitize(JSON.stringify(r.observed))}`);
}
const verdict = (ok, expected, observed, extra = {}) => ({ result: ok ? 'PASS' : 'FAIL', expected, observed, ...extra });

// ------------------------------------------------------------------ HTTP / MCP helpers
const ACCEPT = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'mcp01-raw-probe', version: '0' } } };
function parseBody(text) {
  const data = text.split('\n').filter(l => l.startsWith('data: ')).map(l => l.slice(6));
  try { return JSON.parse(data.length ? data[data.length - 1] : text); } catch { return null; }
}
async function post(p, msg, headers = {}) {
  const res = await fetch(`${MCP_ORIGIN}${p}`, { method: 'POST', headers: { ...ACCEPT, ...headers }, body: JSON.stringify(msg) });
  const text = await res.text();
  return { status: res.status, www: res.headers.get('www-authenticate'), sid: res.headers.get('mcp-session-id'), body: parseBody(text), text: text.slice(0, 300) };
}
async function session(p, headers) {
  const init = await post(p, INIT, headers);
  if (init.status !== 200 || !init.sid) return { init };
  const h = { ...headers, 'mcp-session-id': init.sid };
  await post(p, { jsonrpc: '2.0', method: 'notifications/initialized' }, h);
  let n = 10;
  return {
    init, sid: init.sid,
    list: () => post(p, { jsonrpc: '2.0', id: n++, method: 'tools/list' }, h),
    call: (name, hh = h) => post(p, { jsonrpc: '2.0', id: n++, method: 'tools/call', params: { name, arguments: { message: 'probe' } } }, hh),
    headers: h,
  };
}
const bearer = (t) => ({ authorization: `Bearer ${t}` });
const apikey = (name) => ({ 'x-api-key': secrets.apiKeys[name] });
const toolNames = (r) => r?.body?.result?.tools?.map(t => t.name) ?? null;
const callOk = (r) => r.status === 200 && Boolean(r.body?.result?.content);

const UPLOG = path.join(RUN_DIR, 'logs/upstream.jsonl');
const upLines = () => (existsSync(UPLOG) ? readFileSync(UPLOG, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(e => !e.event) : []);
const upMark = () => upLines().length;
const upSince = (m) => upLines().slice(m);

// Authentik admin API (the Hola control plane's role in production).
async function ak(method, p, body) {
  const res = await fetch(`${AUTH_ORIGIN}${p}`, { method, headers: { authorization: `Bearer ${env.AK_BOOTSTRAP_TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text();
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status} ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : undefined;
}
async function revokeUserTokens(userKey, appKey) {
  const list = (await ak('GET', `/api/v3/oauth2/access_tokens/?user=${state.users[userKey]}&provider=${state.apps[appKey].providerPk}&page_size=100`)).results;
  for (const t of list) await ak('DELETE', `/api/v3/oauth2/access_tokens/${t.pk}/`);
  return list.length;
}
const docker = (...args) => execFileSync('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
// Container logs go to stdout AND stderr; agentgateway prints its fatal startup error on stderr.
const dockerLogs = (...args) => { const r = spawnSync('docker', ['logs', ...args], { encoding: 'utf8' }); return `${r.stdout}\n${r.stderr}`; };
async function waitFor(pred, timeoutMs, stepMs = 1000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) { try { if (await pred()) return Date.now() - t0; } catch { /* retry */ } await sleep(stepMs); }
  return -1;
}
const authentikUp = async () => (await fetch(`${AUTH_ORIGIN}/api/v3/admin/version/`, { headers: { authorization: `Bearer ${env.AK_BOOTSTRAP_TOKEN}` } })).ok;

// ------------------------------------------------------------------ token minting
const browser = await launchBrowser();
const contexts = {};
const ctxFor = async (user) => (contexts[user] ??= await browser.newContext());
const pw = (user) => secrets.users[user];
async function mint(appKey, user = 'mcp-admin', opts = {}) {
  const r = await mintTokens(await ctxFor(user), {
    app: state.apps[appKey], clientSecret: state.apps[appKey].clientType === 'confidential' ? secrets.clientSecrets[appKey] : undefined,
    user, password: pw(user), redirectUri: opts.redirectUri ?? (appKey === 'otherApp' ? 'https://other.mcp01.test/oauth/callback' : state.callback), ...opts,
  });
  return r;
}
async function mustMint(appKey, user, opts) {
  const r = await mint(appKey, user, opts);
  if (!r.tokens) throw new Error(`could not mint ${appKey} for ${user}: ${JSON.stringify(sanitize(r.authorize))} ${r.exchange?.status ?? ''}`);
  return r.tokens;
}

// =================================================================== D: discovery
await gate('D1', 'discovery', 'Unauthenticated MCP request: 401 + RFC 9728 resource_metadata challenge, upstream untouched', async () => {
  const m = upMark();
  const r = await post('/mcp', INIT);
  const expect = `Bearer resource_metadata="${MCP_ORIGIN}/.well-known/oauth-protected-resource/mcp"`;
  const up = upSince(m).length;
  return verdict(r.status === 401 && r.www === expect && up === 0, { status: 401, www: expect, upstreamRequests: 0 }, { status: r.status, www: r.www, upstreamRequests: up, body: r.text });
});

let prm;
await gate('D2', 'discovery', 'Protected resource metadata names the canonical resource and the Authentik issuer', async () => {
  const res = await fetch(`${MCP_ORIGIN}/.well-known/oauth-protected-resource/mcp`);
  prm = await res.json();
  const ok = res.status === 200 && prm.resource === MCP_RESOURCE && prm.authorization_servers?.length === 1 && prm.authorization_servers[0] === state.apps.mcpAud.issuer;
  return verdict(ok, { resource: MCP_RESOURCE, authorization_servers: [state.apps.mcpAud.issuer] }, { status: res.status, prm },
    { note: 'agentgateway hard-codes mcp_protocol_version "2025-06-18" in the PRM body (types/agent.rs:3092) regardless of the negotiated version; harmless extra member.' });
});

await gate('D3', 'discovery', 'Authorization-server discovery of Authentik from the PRM issuer (RFC 8414 / OIDC)', async () => {
  const issuer = prm.authorization_servers[0];
  const u = new URL(issuer); const p = u.pathname.replace(/\/$/, '');
  const candidates = [
    [`RFC 8414 path-insert (SDK form, no trailing slash)`, `${u.origin}/.well-known/oauth-authorization-server${p}`],
    [`RFC 8414 path-insert with trailing slash`, `${u.origin}/.well-known/oauth-authorization-server${p}/`],
    [`OIDC path-insert`, `${u.origin}/.well-known/openid-configuration${p}`],
    [`OIDC append`, `${u.origin}${p}/.well-known/openid-configuration`],
  ];
  const probes = [];
  let meta;
  for (const [name, url] of candidates) {
    const res = await fetch(url);
    probes.push(`${name}: ${res.status}`);
    if (res.ok && !meta) meta = await res.json(); else await res.body?.cancel();
  }
  const facts = meta && {
    issuer: meta.issuer, issuerMatchesPrm: meta.issuer === issuer,
    code_challenge_methods_supported: meta.code_challenge_methods_supported,
    registration_endpoint: meta.registration_endpoint ?? null,
    client_id_metadata_document_supported: meta.client_id_metadata_document_supported ?? null,
    token_endpoint_auth_methods_supported: meta.token_endpoint_auth_methods_supported,
    grant_types_supported: meta.grant_types_supported,
    introspection_endpoint: meta.introspection_endpoint, revocation_endpoint: meta.revocation_endpoint,
    id_token_signing_alg_values_supported: meta.id_token_signing_alg_values_supported,
  };
  const ok = facts && facts.issuerMatchesPrm && facts.code_challenge_methods_supported?.includes('S256');
  return verdict(ok, { issuerMatchesPrm: true, S256: true }, { probes, facts },
    { note: 'No registration_endpoint and no client_id_metadata_document_supported: Authentik 2025.10.4 advertises neither DCR nor CIMD. token_endpoint_auth_methods_supported omits "none" although public clients work.' });
});

await gate('D4', 'discovery', 'agentgateway `provider: authentik` + clientId mode: what it advertises (gateway-hosted registration)', async () => {
  const prmAk = await (await fetch(`${MCP_ORIGIN}/.well-known/oauth-protected-resource/mcp-ak`)).json();
  const asUrl = `${MCP_ORIGIN}/.well-known/oauth-authorization-server/mcp-ak`;
  const asRes = await fetch(asUrl);
  const as = asRes.ok ? await asRes.json() : null;
  const reg = await fetch(as?.registration_endpoint ?? `${asUrl}/client-registration`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://attacker.example/cb'], client_name: 'anything' }) });
  const regBody = await reg.json().catch(() => null);
  const observed = {
    prm_authorization_servers: prmAk.authorization_servers, as_status: asRes.status, as_issuer: as?.issuer,
    as_registration_endpoint: as?.registration_endpoint, as_authorization_endpoint: as?.authorization_endpoint,
    registration_status: reg.status, registration_response: regBody,
  };
  // Finding: the gateway presents ITSELF as the authorization server and answers "DCR" with the
  // static pre-registered client_id, echoing back any redirect_uris (which Authentik will still
  // refuse at /authorize unless they are on its strict allowlist).
  const reproduced = reg.status === 201 && regBody?.client_id === state.apps.mcp.clientId && regBody?.redirect_uris?.[0] === 'https://attacker.example/cb';
  return { result: reproduced ? 'PASS' : 'FAIL', expected: 'mock DCR reproduces (registration_endpoint advertised; static client_id returned for any redirect_uris)', observed };
}, { kind: 'finding' });

// =================================================================== AS: Authentik behaviour
let adminAud; let readerAud;
const fresh = (t) => t && decodeJwt(t.access_token).payload.exp - Date.now() / 1000 > 120;
async function ensureTokens() {
  if (!fresh(adminAud)) adminAud = await mustMint('mcpAud', 'mcp-admin', { resource: MCP_RESOURCE });
  if (!fresh(readerAud)) readerAud = await mustMint('mcpAud', 'mcp-reader', { resource: MCP_RESOURCE });
}
await gate('AS1', 'authentik', 'RFC 8707 `resource` is accepted but ignored; aud is the client_id by default', async () => {
  const t = await mustMint('mcp', 'mcp-admin', { resource: 'https://elsewhere.example/mcp' });
  const at = decodeJwt(t.access_token).payload;
  const ok = at.aud === state.apps.mcp.clientId;
  return { result: ok ? 'PASS' : 'FAIL', expected: { aud: '<mcp-client-id>', resourceRejected: false }, observed: { aud: at.aud, requestedResource: 'https://elsewhere.example/mcp' }, note: 'No invalid_target error and no resource-derived audience: Authentik 2025.10.4 has no RFC 8707 support (no `resource` handling anywhere in authentik/providers/oauth2).' };
}, { kind: 'finding' });

await gate('AS2', 'authentik', 'Audience binding: a provider scope mapping sets aud to the exact canonical MCP resource', async () => {
  const t = await mustMint('mcpAud', 'mcp-admin', { resource: MCP_RESOURCE });
  adminAud = t;
  const at = decodeJwt(t.access_token).payload; const it = decodeJwt(t.id_token).payload;
  return verdict(at.aud === MCP_RESOURCE, { accessTokenAud: MCP_RESOURCE }, { accessTokenAud: at.aud, idTokenAud: it.aud },
    { note: 'id_token.py merges scope-mapping claims last (IDToken.to_dict -> update(claims)), so the mapping overrides aud — in BOTH the access token and the ID token.' });
});

await gate('AS3', 'authentik', 'Native PKCE behaviour without a policy (baseline provider): PKCE optional, `plain` accepted', async () => {
  const none = await mint('mcpNoPolicy', 'mcp-admin', { pkce: null });
  const plain = await mint('mcpNoPolicy', 'mcp-admin', { pkce: 'plain' });
  const defaultPlain = await mint('mcpNoPolicy', 'mcp-admin', { pkce: 'plain-implicit' });
  const observed = { noPkce: none.exchange?.status ?? none.authorize, plain: plain.exchange?.status ?? plain.authorize, challengeWithoutMethod_defaultsToPlain: defaultPlain.exchange?.status ?? defaultPlain.authorize };
  const reproduced = none.exchange?.status === 200 && plain.exchange?.status === 200 && defaultPlain.exchange?.status === 200;
  return { result: reproduced ? 'PASS' : 'FAIL', expected: 'all three issue tokens (gap reproduced)', observed, note: 'authorize.py:141 defaults code_challenge_method to "plain"; token.py:221-237 only checks PKCE when the code carried a challenge.' };
}, { kind: 'finding' });

await gate('AS4', 'authentik', 'PKCE S256 required: Authentik expression policy on the MCP application', async () => {
  const none = await mint('mcpAud', 'mcp-admin', { pkce: null });
  const plain = await mint('mcpAud', 'mcp-admin', { pkce: 'plain' });
  const s256 = await mint('mcpAud', 'mcp-admin', { pkce: 'S256' });
  const wrong = await mint('mcpAud', 'mcp-admin', { pkce: 'S256', verifierOverride: pkcePair().verifier });
  const observed = {
    noPkce: none.tokens ? 'TOKEN ISSUED' : (none.authorize.errorText ?? none.authorize.error),
    plain: plain.tokens ? 'TOKEN ISSUED' : (plain.authorize.errorText ?? plain.authorize.error),
    s256: s256.exchange?.status,
    s256WrongVerifier: `${wrong.exchange?.status} ${wrong.exchange?.json?.error}`,
  };
  const ok = !none.tokens && !plain.tokens && s256.exchange?.status === 200 && wrong.exchange?.status === 400;
  return verdict(ok, { noPkce: 'denied', plain: 'denied', s256: 200, s256WrongVerifier: '400 invalid_grant' }, observed);
});

await gate('AS5', 'authentik', 'Exact redirect URI matching (strict mode, as Hola provisions)', async () => {
  const variants = {
    differentPort: 'http://127.0.0.1:33419/callback',
    trailingSlash: 'http://127.0.0.1:33418/callback/',
    otherPath: 'http://127.0.0.1:33418/cb',
    localhostName: 'http://localhost:33418/callback',
    extraQuery: 'http://127.0.0.1:33418/callback?x=1',
  };
  const observed = {};
  const ctx = await ctxFor('mcp-admin');
  for (const [k, uri] of Object.entries(variants)) {
    const { challenge } = pkcePair();
    const r = await authorizeInBrowser(ctx, authorizeUrl({ clientId: state.apps.mcpAud.clientId, redirectUri: uri, challenge }), { user: 'mcp-admin', password: pw('mcp-admin'), callbackPrefix: 'http://127.0.0.1:33418/', timeoutMs: 15000 });
    observed[k] = r.callbackUrl ? 'REDIRECTED (accepted)' : (/redirect.?uri/i.test(r.errorText ?? '') ? 'rejected: redirect URI error' : `unexpected: ${r.errorText?.slice(0, 160)}`);
  }
  const ok = Object.values(observed).every(v => v.startsWith('rejected'));
  return verdict(ok, 'every non-identical redirect URI rejected before any redirect', observed,
    { note: 'Strict matching also rejects other loopback ports: clients that pick a random loopback port (RFC 8252 §7.3) need each port pre-registered or a REGEX entry — an owner decision (spec 002 forbids wildcards).' });
});

await gate('AS6', 'authentik', 'Application access policy: a user outside the allowed groups is refused at authorize', async () => {
  const r = await mint('mcpAud', 'outsider');
  return verdict(!r.tokens, 'no code/token for outsider', r.tokens ? 'TOKEN ISSUED' : (r.authorize.errorText ?? r.authorize.error));
});

await gate('AS7', 'authentik', 'Token format: RS256 + kid present in JWKS; access vs ID token claim differences', async () => {
  const jwks = await (await fetch(`${AUTH_ORIGIN}/application/o/${state.apps.mcpAud.slug}/jwks/`)).json();
  const at = decodeJwt(adminAud.access_token); const it = decodeJwt(adminAud.id_token);
  const kids = jwks.keys.map(k => k.kid);
  const diff = { onlyInAccessToken: Object.keys(at.payload).filter(k => !(k in it.payload)), onlyInIdToken: Object.keys(it.payload).filter(k => !(k in at.payload)) };
  const ok = at.header.alg === 'RS256' && kids.includes(at.header.kid) && jwks.keys.every(k => k.kty === 'RSA');
  return verdict(ok, { alg: 'RS256', kidInJwks: true }, {
    accessTokenHeader: at.header, idTokenHeader: it.header, jwks: jwks.keys.map(k => ({ kty: k.kty, alg: k.alg, use: k.use })), diff,
    sameIssAudTyp: at.payload.iss === it.payload.iss && JSON.stringify(at.payload.aud) === JSON.stringify(it.payload.aud) && at.header.typ === it.header.typ,
  }, { note: 'Both tokens are typ "JWT" with identical iss/aud/kid; only scope/azp/uid distinguish the access token (id_token.py to_access_token). No RFC 9068 "at+jwt".' });
});

await gate('AS8', 'authentik', 'Group / profile claims in the access token (scope mapping on hola:mcp)', async () => {
  readerAud = await mustMint('mcpAud', 'mcp-reader');
  const a = decodeJwt(adminAud.access_token).payload; const r = decodeJwt(readerAud.access_token).payload;
  const ok = a.hola_mcp_profile === 'admin' && r.hola_mcp_profile === 'readonly' && Array.isArray(a.groups);
  return verdict(ok, { admin: 'admin', reader: 'readonly', groups: 'array' }, { admin: { profile: a.hola_mcp_profile, groups: a.groups }, reader: { profile: r.hola_mcp_profile, groups: r.groups }, accessTokenClaims: claimsView(a) },
    { note: 'Claims are evaluated at token issuance: a group change is NOT reflected until a new token is minted (see RV5).' });
});

await gate('AS9', 'authentik', 'Client registration: no DCR endpoint, no CIMD (URL client_id) in Authentik 2025.10.4', async () => {
  const dcr = {};
  for (const p of ['/application/o/register/', `/application/o/${state.apps.mcpAud.slug}/register/`, '/application/o/registration/']) {
    const res = await fetch(`${AUTH_ORIGIN}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [state.callback], token_endpoint_auth_method: 'none' }) });
    const text = await res.text();
    let clientId = null; try { clientId = JSON.parse(text).client_id ?? null; } catch { /* html error page */ }
    dcr[p] = { status: res.status, issuedClientId: Boolean(clientId), page: (text.match(/<title>([^<]*)<\/title>/)?.[1] ?? '').trim() };
  }
  const meta = await (await fetch(`${state.apps.mcpAud.issuer}.well-known/openid-configuration`)).json();
  const { challenge } = pkcePair();
  const cimdUrl = authorizeUrl({ clientId: 'https://client.mcp01.test/oauth/client-metadata.json', redirectUri: state.callback, challenge });
  const cimd = await fetch(cimdUrl, { redirect: 'manual' });
  await cimd.body?.cancel();
  const ok = Object.values(dcr).every(d => d.status >= 400 && !d.issuedClientId) && !meta.registration_endpoint
    && !meta.client_id_metadata_document_supported && cimd.status >= 400;
  return verdict(ok,
    { dcr: 'no 2xx, no client_id issued on any candidate path', registration_endpoint: null, client_id_metadata_document_supported: null, cimdAuthorize: '4xx (unknown client)' },
    { dcr, registration_endpoint: meta.registration_endpoint ?? null, client_id_metadata_document_supported: meta.client_id_metadata_document_supported ?? null, cimdAuthorizeStatus: cimd.status },
    { note: 'The 403s are Django CSRF error pages from the catch-all, not a registration endpoint. Source: no registration view in authentik/providers/oauth2/urls.py (version/2025.10.4); authorize resolves client_id strictly by OAuth2Provider.client_id (authorize.py resolve_provider_application -> get_object_or_404). Upstream tracking: goauthentik/authentik#8751.' });
});

// =================================================================== GW: gateway validation
await gate('GW1', 'gateway', 'Valid access token: initialize, tools/list, tools/call through agentgateway', async () => {
  const s = await session('/mcp', bearer(adminAud.access_token));
  const l = await s.list?.(); const c = await s.call?.('whoami');
  return verdict(s.sid && toolNames(l)?.length === 2 && callOk(c), { init: 200, tools: ['whoami', 'admin_echo'], call: 'ok' }, { init: s.init.status, tools: toolNames(l), call: c?.body?.result?.content?.[0]?.text });
});

await gate('GW2', 'gateway', 'ID token presented as bearer is rejected before any upstream contact', async () => {
  const m = upMark();
  const r = await post('/mcp', INIT, bearer(adminAud.id_token));
  const up = upSince(m).length;
  return verdict([401, 403].includes(r.status) && up === 0, { status: '401/403', upstreamRequests: 0 }, { status: r.status, upstreamRequests: up },
    { note: 'Enforced by the route `authorization` rule requiring the access-token-only `scope` claim (mcpAuthentication alone cannot tell the two apart).' });
});

await gate('GW2b', 'gateway', 'Same ID token on a route with mcpAuthentication only (no access-token rule): accepted, upstream contacted', async () => {
  const m = upMark();
  const s = await session('/mcp-naive', bearer(adminAud.id_token));
  const c = await s.call?.('admin_echo');
  const up = upSince(m);
  const reproduced = s.init.status === 200 && callOk(c) && up.length > 0;
  return { result: reproduced ? 'PASS' : 'FAIL', expected: 'gap reproduced: ID token opens the session and calls tools', observed: { init: s.init.status, adminCall: c?.status, upstreamRequests: up.map(e => e.rpcMethod) } };
}, { kind: 'finding' });

await gate('GW9', 'gateway', 'Footgun: a route-level jwtAuth next to mcpAuthentication silently replaces it (anonymous initialize reaches the upstream)', async () => {
  const m = upMark();
  const anon = await post('/mcp-shadow', INIT);
  const up = upSince(m).map(e => e.rpcMethod);
  const reproduced = anon.status === 200 && up.length > 0 && !anon.www;
  return { result: reproduced ? 'PASS' : 'FAIL', expected: 'gap reproduced: no 401 challenge, anonymous initialize forwarded upstream', observed: { anonymousInitialize: anon.status, www: anon.www ?? null, upstreamRequests: up },
    note: 'Both policies compile to the route\'s single TrafficPolicy::JwtAuth (crates/agentgateway/src/types/local.rs:5999-6006, 6037-6043); no load-time warning. Production config must never combine them; a config lint in Hola should reject it.' };
}, { kind: 'finding' });

await gate('GW3', 'gateway', 'Tokens minted for other Hola surfaces are rejected (dashboard, native-oidc app, plain MCP provider)', async () => {
  const dash = await mustMint('dashboard', 'mcp-admin');
  const other = await mustMint('otherApp', 'mcp-admin');
  const plain = await mustMint('mcp', 'mcp-admin');
  const m = upMark();
  const observed = {};
  for (const [k, t] of Object.entries({ dashboardAT: dash.access_token, otherAppAT: other.access_token, plainMcpProviderAT: plain.access_token })) {
    const r = await post('/mcp', INIT, bearer(t)); observed[k] = { status: r.status, www: r.www };
  }
  const up = upSince(m).length;
  const ok = Object.values(observed).every(o => o.status === 401) && up === 0;
  return verdict(ok, 'all 401 with invalid_token challenge, no upstream contact', { ...observed, upstreamRequests: up });
});

await gate('GW4', 'gateway', 'Same issuer, wrong audience is rejected (global-issuer pair isolates the aud check)', async () => {
  const good = await mustMint('mcpGlobal', 'mcp-admin');
  const bad = await mustMint('dashGlobal', 'mcp-admin');
  const gi = decodeJwt(good.access_token).payload.iss; const bi = decodeJwt(bad.access_token).payload.iss;
  const m = upMark();
  const rb = await post('/mcp-g', INIT, bearer(bad.access_token));
  const upBad = upSince(m).length;
  const rg = await post('/mcp-g', INIT, bearer(good.access_token));
  return verdict(gi === bi && rb.status === 401 && upBad === 0 && rg.status === 200, { sameIss: true, wrongAud: 401, rightAud: 200 }, { sameIss: gi === bi, wrongAud: rb.status, wrongAudWww: rb.www, rightAud: rg.status, upstreamOnWrongAud: upBad },
    { note: 'Global issuer mode issues iss = https://auth.mcp01.test/ (models.py get_issuer -> root-redirect), but no discovery document exists at that issuer (/.well-known/openid-configuration and /.well-known/oauth-authorization-server both 404), so an MCP client cannot discover the AS from the PRM. Global mode is used here only to isolate the audience check.' });
});

await gate('GW5', 'gateway', 'Signature/alg attacks rejected: alg=none, HS256 keyed with the RSA public key, foreign RSA key (same kid / new kid), tampered payload', async () => {
  const jwks = await (await fetch(`${AUTH_ORIGIN}/application/o/${state.apps.mcpAud.slug}/jwks/`)).json();
  const jwk = jwks.keys[0];
  const pubPem = await exportSPKI(await importJWK({ ...jwk, alg: 'RS256' }, 'RS256'));
  const claims = { ...decodeJwt(adminAud.access_token).payload };
  const now = Math.floor(Date.now() / 1000); claims.iat = now; claims.exp = now + 300;
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const forged = {
    algNone: `${b64({ alg: 'none', typ: 'JWT', kid: jwk.kid })}.${b64(claims)}.`,
    hs256WithPublicKey: await new SignJWT(claims).setProtectedHeader({ alg: 'HS256', typ: 'JWT', kid: jwk.kid }).sign(new TextEncoder().encode(pubPem)),
  };
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  forged.foreignKeySameKid = await new SignJWT(claims).setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: jwk.kid }).sign(privateKey);
  forged.foreignKeyNewKid = await new SignJWT(claims).setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'attacker' }).sign(privateKey);
  const [h, , s] = adminAud.access_token.split('.');
  forged.tamperedPayload = `${h}.${b64({ ...decodeJwt(adminAud.access_token).payload, hola_mcp_profile: 'admin', exp: now + 9999 })}.${s}`;
  const m = upMark();
  const observed = {};
  for (const [k, t] of Object.entries(forged)) {
    observed[k] = { mcp: (await post('/mcp', INIT, bearer(t))).status, adapter: (await post('/mcp-a', INIT, bearer(t))).status };
  }
  const up = upSince(m).length;
  const ok = Object.values(observed).every(o => o.mcp === 401 && o.adapter === 401) && up === 0;
  return verdict(ok, 'every forged token 401 on both the native and the adapter route; no upstream contact', { ...observed, upstreamRequests: up },
    { note: 'agentgateway derives allowed algorithms from the JWK family (http/jwt.rs:381-456) and requires a kid; the adapter pins RS256.' });
});

await gate('GW6', 'gateway', 'Client credentials never reach the upstream; cookies stripped', async () => {
  const entries = upLines().filter(e => e.method === 'POST');
  const leaked = entries.filter(e => e.hasAuthorization || e.hasXApiKey || e.hasCookie).length;
  return verdict(entries.length > 0 && leaked === 0, { upstreamRequestsWithClientCredential: 0 }, { upstreamRequests: entries.length, withCredential: leaked });
});

await gate('GW7', 'gateway', 'Default-deny per-profile authorization (OAuth profile claim)', async () => {
  const r = await session('/mcp', bearer(readerAud.access_token));
  const l = await r.list(); const deny = await r.call('admin_echo'); const allow = await r.call('whoami');
  const ok = JSON.stringify(toolNames(l)) === '["whoami"]' && !callOk(deny) && callOk(allow);
  return verdict(ok, { readerTools: ['whoami'], adminEcho: 'denied', whoami: 'ok' }, { readerTools: toolNames(l), adminEcho: deny.body?.error ?? deny.status, whoami: allow.status },
    { note: 'A denied tools/call surfaces as JSON-RPC -32602 "unknown resource" (indistinguishable from a missing tool).' });
});

// =================================================================== CB: combined auth
await gate('CB1', 'combined', 'Native: OAuth and named X-API-Key tokens on one /mcp endpoint, no fall-through, per-profile default deny', async () => {
  const m = upMark();
  const ro = await session('/mcp', apikey('ci-bot'));
  const roTools = toolNames(await ro.list()); const roDeny = await ro.call('admin_echo');
  const admin = await session('/mcp', apikey('ops-bot'));
  const adminTools = toolNames(await admin.list());
  const none = await session('/mcp', apikey('nobody-bot'));
  const noneTools = toolNames(await none.list());
  const mBad = upMark();
  const badKeyGoodBearer = await post('/mcp', INIT, { 'x-api-key': 'hola_mcp_not-a-real-token-000000000000', ...bearer(adminAud.access_token) });
  const badKey = await post('/mcp', INIT, { 'x-api-key': 'hola_mcp_not-a-real-token-000000000000' });
  const both = await post('/mcp', INIT, { ...apikey('ci-bot'), ...bearer(adminAud.access_token) });
  const upBad = upSince(mBad).length;
  const observed = { readonlyTools: roTools, readonlyAdminEcho: roDeny.body?.error?.message ?? roDeny.status, adminTools, noneProfileTools: noneTools, invalidKeyPlusValidBearer: badKeyGoodBearer.status, invalidKey: badKey.status, validKeyPlusBearer: both.status, upstreamOnRejected: upBad, totalUpstream: upSince(m).length };
  const ok = JSON.stringify(roTools) === '["whoami"]' && adminTools?.length === 2 && JSON.stringify(noneTools) === '[]' && badKeyGoodBearer.status === 401 && badKey.status === 401 && both.status === 403 && upBad === 0;
  return verdict(ok, { readonlyTools: ['whoami'], adminTools: 2, noneProfileTools: [], invalidKeyPlusValidBearer: 401, invalidKey: 401, validKeyPlusBearer: 403, upstreamOnRejected: 0 }, observed,
    { note: 'Two routes on one path, split by the presence of X-API-Key (route match), each with exactly one authenticator. The key route returns 401 WITHOUT a resource_metadata challenge.' });
});

await gate('CB2', 'combined', 'Adapter (ext_authz): OAuth + X-API-Key on one route, ambiguous credentials refused, per-profile default deny', async () => {
  const ro = await session('/mcp-a', apikey('ci-bot'));
  const roTools = toolNames(await ro.list());
  const oauth = await session('/mcp-a', bearer(adminAud.access_token));
  const oTools = toolNames(await oauth.list());
  const rd = await session('/mcp-a', bearer(readerAud.access_token));
  const rdDeny = await rd.call('admin_echo');
  const idt = await post('/mcp-a', INIT, bearer(adminAud.id_token));
  const both = await post('/mcp-a', INIT, { ...apikey('ci-bot'), ...bearer(adminAud.access_token) });
  const none = await post('/mcp-a', INIT);
  const observed = { apikeyReadonlyTools: roTools, oauthAdminTools: oTools, readerAdminEcho: rdDeny.body?.error?.message ?? rdDeny.status, idToken: idt.status, ambiguous: both.status, ambiguousWww: both.www, noCredential: none.status, noCredentialWww: none.www };
  const ok = JSON.stringify(roTools) === '["whoami"]' && oTools?.length === 2 && !callOk(rdDeny) && idt.status === 401 && both.status === 401 && none.status === 401 && /resource_metadata=/.test(none.www ?? '');
  return verdict(ok, 'as described', observed);
});

// =================================================================== E2E: MCP TypeScript SDK
await gate('E2E1', 'e2e', 'MCP TypeScript SDK: discover -> pre-registered public client -> auth code + PKCE S256 via Authentik -> list/call through agentgateway (/mcp)', async () => {
  const ctx = await browser.newContext();
  const provider = new HarnessOAuthProvider({ clientId: state.apps.mcpAud.clientId, redirectUrl: state.callback });
  const o = await sdkOAuthConnect({ serverUrl: MCP_RESOURCE, provider, browserContext: ctx, user: 'mcp-admin', password: pw('mcp-admin'), callbackPrefix: 'http://127.0.0.1:33418/' });
  await ctx.close();
  const ok = !o.error && o.authorizeRequest?.code_challenge_method === 'S256' && o.authorizeRequest?.resource === MCP_RESOURCE && o.tools?.includes('whoami') && /fixture says/.test(o.callText ?? '');
  return verdict(ok, { codeChallengeMethod: 'S256', resource: MCP_RESOURCE, tools: 'whoami,admin_echo', call: 'ok' }, o);
});

await gate('E2E2', 'e2e', 'MCP TypeScript SDK end-to-end through the ext_authz adapter route (/mcp-a)', async () => {
  const ctx = await browser.newContext();
  const provider = new HarnessOAuthProvider({ clientId: state.apps.mcpAud.clientId, redirectUrl: state.callback });
  const o = await sdkOAuthConnect({ serverUrl: `${MCP_ORIGIN}/mcp-a`, provider, browserContext: ctx, user: 'mcp-reader', password: pw('mcp-reader'), callbackPrefix: 'http://127.0.0.1:33418/' });
  await ctx.close();
  const ok = !o.error && JSON.stringify(o.tools) === '["whoami"]' && /fixture says/.test(o.callText ?? '');
  return verdict(ok, { tools: ['whoami'] }, o);
});

await gate('E2E3', 'e2e', 'SDK without a pre-registered client (DCR) and with a CIMD URL: both impossible against Authentik', async () => {
  const ctx = await browser.newContext();
  const dcr = await sdkOAuthConnect({ serverUrl: MCP_RESOURCE, provider: new HarnessOAuthProvider({ redirectUrl: state.callback }), browserContext: ctx, user: 'mcp-admin', password: pw('mcp-admin'), callbackPrefix: 'http://127.0.0.1:33418/' });
  const cimd = await sdkOAuthConnect({ serverUrl: MCP_RESOURCE, provider: new HarnessOAuthProvider({ redirectUrl: state.callback, clientMetadataUrl: 'https://client.mcp01.test/oauth/client-metadata.json' }), browserContext: ctx, user: 'mcp-admin', password: pw('mcp-admin'), callbackPrefix: 'http://127.0.0.1:33418/' });
  await ctx.close();
  const reproduced = /dynamic client registration|registration/i.test(dcr.error ?? '') && /dynamic client registration|registration/i.test(cimd.error ?? '');
  return { result: reproduced ? 'PASS' : 'FAIL', expected: 'SDK stops with "does not support dynamic client registration" in both cases', observed: { dcr: dcr.error, cimd: cimd.error, cimdFetchLog: cimd.fetchLog } };
}, { kind: 'finding' });

await gate('E2E4', 'e2e', 'SDK with NO client config against agentgateway provider mode (/mcp-ak): gateway mock-DCR hands out the static client_id', async () => {
  const ctx = await browser.newContext();
  const provider = new HarnessOAuthProvider({ redirectUrl: state.callback });
  const o = await sdkOAuthConnect({ serverUrl: `${MCP_ORIGIN}/mcp-ak`, provider, browserContext: ctx, user: 'mcp-admin', password: pw('mcp-admin'), callbackPrefix: 'http://127.0.0.1:33418/' });
  await ctx.close();
  const ok = !o.error && provider.registered?.client_id === state.apps.mcp.clientId && o.tools?.length === 2;
  return { result: ok ? 'PASS' : 'FAIL', expected: 'flow completes with the pre-registered client_id obtained via the gateway\'s fake registration', observed: { ...o, registeredClientId: provider.registered?.client_id } };
}, { kind: 'finding' });

// =================================================================== GW-EXP: expiry
await gate('GW8', 'gateway', 'Expiry: native validation honours exp with jsonwebtoken\'s default 60 s leeway; adapter rejects at exp', async () => {
  const pk = state.apps.mcpAud.providerPk;
  await ak('PATCH', `/api/v3/providers/oauth2/${pk}/`, { access_token_validity: 'seconds=8' });
  let t;
  try { t = await mustMint('mcpAud', 'mcp-admin'); } finally { await ak('PATCH', `/api/v3/providers/oauth2/${pk}/`, { access_token_validity: 'minutes=5' }); }
  const exp = decodeJwt(t.access_token).payload.exp;
  const waitUntil = async (sec) => { const ms = sec * 1000 - Date.now(); if (ms > 0) await sleep(ms); };
  await waitUntil(exp + 5);
  const at5 = { mcp: (await post('/mcp', INIT, bearer(t.access_token))).status, adapter: (await post('/mcp-a', INIT, bearer(t.access_token))).status };
  await waitUntil(exp + 63);
  const at63 = { mcp: (await post('/mcp', INIT, bearer(t.access_token))).status, adapter: (await post('/mcp-a', INIT, bearer(t.access_token))).status };
  const ok = at63.mcp === 401 && at5.adapter === 401 && at63.adapter === 401;
  return verdict(ok, { 'exp+5s': { mcp: '200 (leeway)', adapter: 401 }, 'exp+63s': { mcp: 401, adapter: 401 } }, { 'exp+5s': at5, 'exp+63s': at63 },
    { note: 'agentgateway uses jsonwebtoken::Validation defaults (leeway 60 s, http/jwt.rs:453); not configurable in v1.8.1 config.' });
});

// =================================================================== RV: revocation
async function measureUntilDenied(fnCall, limitMs, stepMs = 250) {
  const t0 = performance.now();
  let n = 0;
  while (performance.now() - t0 < limitMs) {
    const r = await fnCall(); n++;
    if (!callOk(r)) return { deniedAfterMs: Math.round(performance.now() - t0), status: r.status, attempts: n, body: r.body?.error ?? r.text?.slice(0, 120) };
    await sleep(stepMs);
  }
  return { deniedAfterMs: null, attempts: n };
}

await gate('RV1', 'revocation', 'Native X-API-Key revocation (config re-render + hot reload) on an existing session with a cached tools list', async () => {
  const s = await session('/mcp', apikey('ci-bot'));
  const tools = toolNames(await s.list());
  const before = callOk(await s.call('whoami'));
  execFileSync('node', [path.join(POC_DIR, 'scripts/render-config.mjs'), '--revoke', 'ci-bot']);
  const tRevoke = Date.now(); const m = upMark();
  const res = await measureUntilDenied(() => s.call('whoami'), 20000);
  const after = upSince(m).filter(e => e.rpcMethod === 'tools/call' && Date.parse(e.ts) > tRevoke + (res.deniedAfterMs ?? 0));
  execFileSync('node', [path.join(POC_DIR, 'scripts/render-config.mjs')]);   // restore
  await sleep(4000);
  const ok = before && tools?.includes('whoami') && res.deniedAfterMs !== null && res.deniedAfterMs <= 10000 && after.length === 0;
  return verdict(ok, { deniedWithinMs: 10000, upstreamCallsAfterDenial: 0 }, { cachedTools: tools, callBefore: before, ...res, upstreamCallsAfterDenial: after.length });
});

await gate('RV2', 'revocation', 'Native OAuth: deleting the token in Authentik has NO effect on the self-contained JWT until it expires', async () => {
  const t = await mustMint('mcpAud', 'mcp-admin');
  const s = await session('/mcp', bearer(t.access_token));
  const before = callOk(await s.call('whoami'));
  const deleted = await revokeUserTokens('mcp-admin', 'mcpAud');
  const res = await measureUntilDenied(() => s.call('whoami'), 15000, 1000);
  const reproduced = before && deleted > 0 && res.deniedAfterMs === null;
  return { result: reproduced ? 'PASS' : 'FAIL', expected: 'still accepted 15 s after revocation (gap reproduced; bounded only by access_token_validity, 5 min here)', observed: { callBefore: before, tokensDeleted: deleted, ...res } };
}, { kind: 'finding' });

await gate('RV3', 'revocation', 'Adapter OAuth: Authentik token deletion denies the next request on an existing session (introspection, 2 s cache)', async () => {
  const t = await mustMint('mcpAud', 'mcp-admin');
  const s = await session('/mcp-a', bearer(t.access_token));
  const tools = toolNames(await s.list());
  const before = callOk(await s.call('whoami'));
  const deleted = await revokeUserTokens('mcp-admin', 'mcpAud');
  const tRevoke = Date.now(); const m = upMark();
  const res = await measureUntilDenied(() => s.call('whoami'), 15000);
  const after = upSince(m).filter(e => e.rpcMethod === 'tools/call' && Date.parse(e.ts) > tRevoke + (res.deniedAfterMs ?? 0));
  const ok = before && deleted > 0 && res.deniedAfterMs !== null && res.deniedAfterMs <= 10000 && after.length === 0;
  return verdict(ok, { deniedWithinMs: 10000, upstreamCallsAfterDenial: 0 }, { cachedTools: tools, callBefore: before, tokensDeleted: deleted, ...res, upstreamCallsAfterDenial: after.length });
});

await gate('RV4', 'revocation', 'Adapter X-API-Key revocation (token store update) on an existing session', async () => {
  const s = await session('/mcp-a', apikey('ops-bot'));
  const tools = toolNames(await s.list());
  const before = callOk(await s.call('admin_echo'));
  execFileSync('node', [path.join(POC_DIR, 'scripts/render-config.mjs'), '--revoke', 'ops-bot']);
  const tRevoke = Date.now(); const m = upMark();
  const res = await measureUntilDenied(() => s.call('admin_echo'), 15000, 100);
  const after = upSince(m).filter(e => e.rpcMethod === 'tools/call' && Date.parse(e.ts) > tRevoke + (res.deniedAfterMs ?? 0));
  execFileSync('node', [path.join(POC_DIR, 'scripts/render-config.mjs')]);
  await sleep(4000);
  const ok = before && res.deniedAfterMs !== null && res.deniedAfterMs <= 10000 && after.length === 0;
  return verdict(ok, { deniedWithinMs: 10000, upstreamCallsAfterDenial: 0 }, { cachedTools: tools, callBefore: before, ...res, upstreamCallsAfterDenial: after.length },
    { note: 'This harness also rewrites the native gateway config (both routes share the token list), so the same render revokes ops-bot on /mcp.' });
});

await gate('RV5', 'revocation', 'Removing the user from the MCP group vs deactivating the user: effect on an already-issued token', async () => {
  const uri = `/api/v3/core/users/${state.users['mcp-reader']}/`;
  const grp = `/api/v3/core/groups/${state.groups.readonly}`;
  const probe = async (t) => {
    const a = await session('/mcp-a', bearer(t.access_token)); const ac = await a.call?.('whoami');
    const n = await session('/mcp', bearer(t.access_token)); const nc = await n.call?.('whoami');
    return { adapter: ac && callOk(ac) ? 'accepted' : `denied ${a.init.status}/${ac?.status ?? '-'}`, native: nc && callOk(nc) ? 'accepted' : `denied ${n.init.status}/${nc?.status ?? '-'}` };
  };
  // (a) group removal: the token's hola_mcp_profile claim was minted while the user was a member.
  const t1 = await mustMint('mcpAud', 'mcp-reader');
  const before = await probe(t1);
  await ak('POST', `${grp}/remove_user/`, { pk: Number(state.users['mcp-reader']) });
  await sleep(3000);
  const afterGroupRemoval = await probe(t1);
  const reMint = await mint('mcpAud', 'mcp-reader');
  await ak('POST', `${grp}/add_user/`, { pk: Number(state.users['mcp-reader']) });
  // (b) deactivation.
  const t2 = await mustMint('mcpAud', 'mcp-reader');
  await ak('PATCH', uri, { is_active: false });
  await sleep(3000);
  const afterDeactivate = await probe(t2);
  await ak('PATCH', uri, { is_active: true });
  const observed = { before, afterGroupRemoval, newAuthorizeAfterGroupRemoval: reMint.tokens ? 'TOKEN ISSUED' : 'refused at authorize', afterDeactivate };
  const ok = before.adapter === 'accepted' && afterDeactivate.adapter.startsWith('denied') && !reMint.tokens;
  return { result: ok ? 'PASS' : 'FAIL', expected: 'record behaviour; adapter denies after deactivation; new authorize refused after group removal', observed,
    note: 'Deactivation: post_save receiver user_deactivated (authentik/providers/oauth2/signals.py:136-143) deletes the user\'s access/refresh tokens, so introspection (adapter) goes inactive; the self-contained JWT stays valid on the native path until exp. Group removal deletes nothing: the issued token keeps working on BOTH paths until exp (the claim is baked in); only new authorizations are refused by the group policy. Hola must delete the user\'s MCP access tokens (/api/v3/oauth2/access_tokens/) when it removes MCP access, and keep access_token_validity short.' };
}, { kind: 'finding' });

// =================================================================== FL: Authentik failure
await gate('FL1', 'failure', 'Authentik down: adapter fails closed (503), native keeps accepting with cached JWKS, no anonymous access', async () => {
  const t = await mustMint('mcpAud', 'mcp-admin');
  const sA = await session('/mcp-a', bearer(t.access_token));
  const sN = await session('/mcp', bearer(t.access_token));
  docker('stop', '-t', '5', 'mcp01-auth-ak-server');
  await sleep(2500);   // > adapter introspection cache
  const m = upMark();
  const adapter = await sA.call('whoami');
  const upAdapter = upSince(m).length;
  const m2 = upMark();
  const anon = await post('/mcp', INIT);
  const upAnon = upSince(m2).length;
  const native = await sN.call('whoami');
  const nativeNew = await post('/mcp', INIT, bearer(t.access_token));
  const observed = { adapterExistingSession: adapter.status, upstreamRequestsForAdapterDenial: upAdapter, anonymous: anon.status, upstreamRequestsForAnonymous: upAnon, nativeExistingSession: native.status, nativeNewSession: nativeNew.status };
  globalThis.__validTokenDuringOutage = t.access_token;
  const ok = adapter.status === 503 && upAdapter === 0 && anon.status === 401 && upAnon === 0;
  return verdict(ok, { adapter: 503, upstreamRequestsForAdapterDenial: 0, anonymous: 401, upstreamRequestsForAnonymous: 0 }, observed,
    { note: 'Native acceptance during the outage is by design of local JWT validation (resource_manager.rs: JWKS TTL 15 min, last good set kept, failed refresh retried after 15 s): signature checks stay sound, revocation is impossible anyway.' });
});

await gate('FL2', 'failure', 'Gateway (re)started while Authentik/JWKS is unreachable: fails closed by refusing to start (whole gateway down, every route)', async () => {
  const m = upMark();
  docker('restart', '-t', '5', 'mcp01-auth-agw');
  await sleep(4000);
  const bearerReq = await post('/mcp', INIT, bearer(globalThis.__validTokenDuringOutage));
  const apiKeyReq = await post('/mcp', INIT, apikey('ops-bot'));
  const anon = await post('/mcp', INIT);
  const up = upSince(m).length;
  const st = docker('inspect', '-f', '{{.State.Status}} exit={{.State.ExitCode}} restarts={{.RestartCount}}', 'mcp01-auth-agw');
  const err = dockerLogs('--since', '30s', 'mcp01-auth-agw').split('\n').filter(l => /^Error:|JWKS/i.test(l)).slice(-1).map(l => l.slice(0, 240));
  const ok = ![bearerReq.status, apiKeyReq.status, anon.status].includes(200) && up === 0 && err.some(l => /failed to load JWKS/.test(l));
  return verdict(ok, { anyRequest: 'not 200 (no gateway serving)', upstreamRequests: 0, startupError: 'failed to load JWKS' },
    { bearer: bearerReq.status, apiKey: apiKeyReq.status, anonymous: anon.status, upstreamRequests: up, container: st, startupError: err },
    { note: 'Fail-closed, but availability-hostile: JWKS is fetched while building the route policy (crates/agentgateway/src/http/jwt.rs:354-358 -> JwkLoadError) and a failure aborts the process at startup, taking down every route, static-token routes included. With restart: unless-stopped it crash-loops until the JWKS URL answers. Mitigation: `jwks: { file: ... }` kept current by Hola, or keep JWT validation in the adapter only.' });
});

await gate('FL3', 'failure', 'Recovery: Authentik back -> both paths accept again; measured time', async () => {
  docker('start', 'mcp01-auth-ak-server');
  const akUp = await waitFor(authentikUp, 180000, 2000);
  const t0 = Date.now();
  const nativeBack = await waitFor(async () => (await post('/mcp', INIT, bearer(globalThis.__validTokenDuringOutage))).status === 200, 90000, 1000);
  const adapterBack = await waitFor(async () => (await post('/mcp-a', INIT, bearer(globalThis.__validTokenDuringOutage))).status === 200, 30000, 1000);
  return verdict(akUp >= 0 && nativeBack >= 0 && adapterBack >= 0, 'both recover with no operator action (gateway restart policy unless-stopped)', { authentikHealthyAfterMs: akUp, nativeRecoveredAfterMsOnceAuthentikUp: nativeBack, adapterRecoveredAfterMs: Date.now() - t0, gateway: docker('inspect', '-f', '{{.State.Status}} restarts={{.RestartCount}}', 'mcp01-auth-agw') });
});

// ------------------------------------------------------------------ teardown + evidence
await browser.close();
closeLoopbackListeners();
const counts = results.reduce((a, r) => (a[r.result] = (a[r.result] ?? 0) + 1, a), {});
const meta = {
  generatedAt: new Date().toISOString(),
  versions: {
    authentik: (await (await fetch(`${AUTH_ORIGIN}/api/v3/admin/version/`, { headers: { authorization: `Bearer ${env.AK_BOOTSTRAP_TOKEN}` } }).catch(() => null))?.json?.().catch(() => null))?.version_current ?? 'unknown',
    agentgateway: docker('inspect', '-f', '{{index .Config.Labels "org.opencontainers.image.version"}} {{index .Config.Labels "org.opencontainers.image.revision"}}', 'mcp01-auth-agw'),
    traefik: docker('inspect', '-f', '{{.Config.Image}}', 'mcp01-auth-traefik'),
    mcpSdk: JSON.parse(readFileSync(path.join(POC_DIR, 'client/node_modules/@modelcontextprotocol/sdk/package.json'), 'utf8')).version,
  },
  counts,
};
writeFileSync(path.join(EVID, 'results.json'), JSON.stringify({ meta, results }, null, 2) + '\n');
console.log(`\nresults: ${JSON.stringify(counts)} -> evidence/results.json`);
process.exit(results.some(r => r.result === 'FAIL') ? 1 : 0);
