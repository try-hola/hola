// Hola-private MCP auth adapter — COMBINED PoC version (agentgateway extAuthz, HTTP).
// TEST HARNESS / DESIGN PROBE ONLY, not product code.
//
// Derived from poc/auth/fixtures/adapter/adapter.mjs (kept unchanged as that PoC's evidence).
// What this version adds, per the combined-PoC gaps:
//   * Hola MCP tokens `hola_mcp_<id>_<secret>` accepted as `Authorization: Bearer …` AND as
//     `X-API-Key: …`. A bearer value is routed to the Hola-token path iff it starts with the
//     literal prefix `hola_mcp_` (a JWS compact token always starts with base64url("{") = "ey"),
//     so the two credential kinds are discriminated deterministically and a Hola token is never
//     handed to the JWT verifier (and never needs Authentik).
//   * Hola tokens are verified against SHA-256 verifiers of the <secret> part (lookup by <id>,
//     constant-time compare; `revoked` and `expiresAt` honoured) in a token-store FILE written by Hola
//     (owner-only, read-only mount). The store is re-stat'ed on every request; a changed file is
//     re-read, so removing an entry revokes on the next request. Unreadable/invalid store => 503
//     for Hola tokens (fail closed); JWT decisions are unaffected.
//   * The Authentik introspection client secret is read from its own secret FILE, not from the
//     (non-secret) adapter config.
// Unchanged from the auth PoC: OAuth = RS256 via remote JWKS (cached by jose), exact issuer,
// audience, exp/nbf, `scope` ∋ hola:mcp, then RFC 7662 introspection with a short cache;
// JWKS/introspection unreachable => 503; both credentials => 401; none => 401 + RFC 9728 challenge.
// Logs carry decisions, reasons and the (non-secret) token id only — never a token or key.
import { createHash, timingSafeEqual } from 'node:crypto';
import { appendFileSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';

import { createRemoteJWKSet, jwtVerify } from 'jose';

const CONFIG = process.env.ADAPTER_CONFIG ?? '/etc/hola-mcp-adapter/adapter.json';
const LOG = process.env.ADAPTER_LOG ?? '/logs/adapter.jsonl';
const PORT = Number(process.env.PORT ?? 9001);
const HOLA_TOKEN = /^hola_mcp_([a-z0-9]{12})_([A-Za-z0-9_-]{43})$/;

const sha = (s) => createHash('sha256').update(s).digest('hex');
const log = (e) => { try { appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), ...e }) + '\n'); } catch { /* log dir is best effort */ } };

// A file re-read only when its identity/mtime/size changes (atomic rename => new inode).
function watchedFile(path, parse) {
  let sig; let value; let error;
  return () => {
    let st;
    try { st = statSync(path); } catch (e) { sig = undefined; value = undefined; error = `${e.code ?? 'stat'}`; throw new Error(error); }
    const s = `${st.ino}:${st.mtimeMs}:${st.size}`;
    if (s !== sig) {
      try { value = parse(readFileSync(path, 'utf8')); error = undefined; } catch (e) { value = undefined; error = `${e.code ?? e.message}`; }
      sig = s;
    }
    if (error) throw new Error(error);
    return value;
  };
}

const config = watchedFile(CONFIG, (t) => JSON.parse(t));
let jwks; let jwksUrl;
let store; let storePath; let secret; let secretPath;
function cfg() {
  const c = config();
  if (c.jwksUrl !== jwksUrl) { jwksUrl = c.jwksUrl; jwks = createRemoteJWKSet(new URL(jwksUrl), { cooldownDuration: 30_000, cacheMaxAge: 600_000, timeoutDuration: 2000 }); }
  if (c.tokenStore !== storePath) {
    storePath = c.tokenStore;
    store = watchedFile(storePath, (t) => {
      const j = JSON.parse(t);
      if (!Array.isArray(j.tokens)) throw new Error('store: tokens[] missing');
      return new Map(j.tokens.map((r) => [r.id, r]));
    });
  }
  if (c.introspection.secretFile !== secretPath) { secretPath = c.introspection.secretFile; secret = watchedFile(secretPath, (t) => t.trim()); }
  return c;
}

const introspected = new Map(); // sha256(token) -> { active, at }
async function introspect(c, token) {
  const key = sha(token);
  const hit = introspected.get(key);
  if (hit && Date.now() - hit.at < c.introspection.cacheMs) return hit.active;
  const body = new URLSearchParams({ token, client_id: c.introspection.clientId, client_secret: secret() });
  const res = await fetch(c.introspection.url, { method: 'POST', body, signal: AbortSignal.timeout(2000) });
  if (!res.ok) throw new Error(`introspection HTTP ${res.status}`);
  const active = (await res.json()).active === true;
  introspected.set(key, { active, at: Date.now() });
  return active;
}

const challenge = (c, error) => `Bearer resource_metadata="${c.resourceMetadataUrl}"${error ? `, error="${error}"` : ''}`;

function decideHola(c, token, via) {
  const m = HOLA_TOKEN.exec(token);
  if (!m) return { status: 401, reason: 'token-malformed', via, www: challenge(c, 'invalid_token') };
  let s;
  try { s = store(); } catch (e) { return { status: 503, reason: `token-store-unavailable:${e.message}`, via }; }
  const [, id, secretPart] = m;
  const rec = s.get(id);
  // Lookup by id, then constant-time compare of sha256(secret) with the stored verifier. An unknown
  // id still pays for one hash and gets the same reason code as a mismatch (no id oracle).
  const want = Buffer.from(String(rec?.verifier ?? '').replace(/^sha256:/, '').padEnd(64, '0').slice(0, 64), 'hex');
  const got = Buffer.from(sha(secretPart), 'hex');
  const match = timingSafeEqual(want, got) && Boolean(rec);
  if (!match) return { status: 401, reason: 'token-unknown', via, tokenId: id, www: challenge(c, 'invalid_token') };
  if (rec.revoked === true) return { status: 401, reason: 'token-revoked', via, tokenId: id, www: challenge(c, 'invalid_token') };
  if (rec.expiresAt && !(Date.parse(rec.expiresAt) > Date.now())) return { status: 401, reason: 'token-expired', via, tokenId: id, www: challenge(c, 'invalid_token') };
  return { status: 200, profile: String(rec.profile ?? 'none'), principal: `token:${id}`, via, tokenId: id };
}

async function decide(req) {
  const c = cfg();
  const authz = req.headers.authorization;
  const apiKey = req.headers['x-api-key'];
  if (authz && apiKey) return { status: 401, reason: 'ambiguous-credentials', www: challenge(c, 'invalid_request') };
  if (apiKey) return decideHola(c, apiKey, 'x-api-key');
  if (!authz) return { status: 401, reason: 'missing', www: challenge(c) };
  const m = /^Bearer ([A-Za-z0-9._~+/=-]+)$/i.exec(authz);
  if (!m) return { status: 401, reason: 'malformed', www: challenge(c, 'invalid_token') };
  const token = m[1];
  if (token.startsWith('hola_mcp_')) return decideHola(c, token, 'bearer');
  let payload;
  try {
    ({ payload } = await jwtVerify(token, jwks, {
      issuer: c.issuer, audience: c.acceptAudiences, algorithms: ['RS256'], requiredClaims: ['exp', 'iat', 'sub'],
    }));
  } catch (e) {
    if (e?.code === 'ERR_JWKS_TIMEOUT' || /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|timeout/i.test(String(e?.message)) || e?.code === 'ERR_JOSE_GENERIC') {
      return { status: 503, reason: `jwks-unavailable:${e.code ?? 'fetch'}`, via: 'jwt' };
    }
    return { status: 401, reason: `jwt-invalid:${e?.code ?? 'error'}`, via: 'jwt', www: challenge(c, 'invalid_token') };
  }
  const scopes = typeof payload.scope === 'string' ? payload.scope.split(' ') : [];
  if (!scopes.includes(c.requiredScope)) return { status: 401, reason: 'not-an-access-token-or-missing-scope', via: 'jwt', www: challenge(c, 'invalid_token') };
  let active;
  try { active = await introspect(c, token); } catch (e) { return { status: 503, reason: `introspection-unavailable:${e.message}`, via: 'jwt' }; }
  if (!active) return { status: 401, reason: 'revoked-or-inactive', via: 'jwt', www: challenge(c, 'invalid_token') };
  return { status: 200, profile: String(payload.hola_mcp_profile ?? 'none'), principal: `oauth:${sha(String(payload.sub)).slice(0, 12)}`, via: 'jwt' };
}

createServer(async (req, res) => {
  const t0 = performance.now();
  let d;
  try { d = await decide(req); } catch (e) { d = { status: 503, reason: `adapter-error:${e.message}` }; }
  log({ status: d.status, reason: d.reason, via: d.via, profile: d.profile, principal: d.principal, tokenId: d.tokenId, ms: Math.round(performance.now() - t0) });
  const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
  if (d.www) headers['www-authenticate'] = d.www;
  res.writeHead(d.status, headers).end(JSON.stringify(d.status === 200
    ? { profile: d.profile, principal: d.principal }
    : { error: d.status === 503 ? 'temporarily_unavailable' : 'invalid_token', error_description: d.reason }));
}).listen(PORT, () => log({ event: 'listening', port: PORT, uid: process.getuid?.(), groups: process.getgroups?.() }));
