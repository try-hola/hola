// Hola-private MCP auth adapter — candidate "minimal shim" (agentgateway extAuthz, HTTP).
// TEST HARNESS / DESIGN PROBE ONLY: it demonstrates the decision logic the spec 002 plan would
// own, it is not product code.
//
// Per request (agentgateway calls POST/GET /check with the client's Authorization, X-API-Key
// and Mcp-Session-Id headers only):
//   1. both credentials present          -> 401 (ambiguous; never fall through)
//   2. X-API-Key                         -> SHA-256 lookup in the token store; revoked/unknown -> 401
//   3. Authorization: Bearer <JWT>       -> RS256 signature (JWKS), exact issuer, audience = the
//                                           canonical MCP resource, exp/nbf, `scope` contains
//                                           hola:mcp (access tokens only — ID tokens carry no
//                                           scope), then RFC 7662 introspection at Authentik
//                                           (cached <= cacheMs) so revocation is per request
//   4. nothing                           -> 401 + RFC 9728 resource_metadata challenge
//   Authentik / JWKS unreachable          -> 503 (fail closed)
// 200 responses carry {profile, principal}; agentgateway exposes them to mcpAuthorization CEL
// as extauthz.profile / extauthz.principal (default-deny per profile).
// The token store is re-read when its mtime changes, so revocation takes effect on the next
// request. Logs carry decisions and reasons only — never a token or key.
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';

import { createRemoteJWKSet, jwtVerify } from 'jose';

const CONFIG = process.env.ADAPTER_CONFIG ?? '/run-state/adapter.json';
const LOG = process.env.ADAPTER_LOG ?? '/logs/adapter.jsonl';
const PORT = Number(process.env.PORT ?? 9001);

let cfg; let cfgMtime = 0; let jwks; let jwksUrl;
function config() {
  const m = statSync(CONFIG).mtimeMs;
  if (m !== cfgMtime) {
    cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
    cfgMtime = m;
    if (cfg.jwksUrl !== jwksUrl) { jwksUrl = cfg.jwksUrl; jwks = createRemoteJWKSet(new URL(jwksUrl), { cooldownDuration: 30_000, cacheMaxAge: 600_000, timeoutDuration: 2000 }); }
  }
  return cfg;
}
const sha = (s) => createHash('sha256').update(s).digest('hex');
const log = (e) => appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), ...e }) + '\n');

const introspected = new Map(); // sha256(token) -> { active, at }
async function introspect(c, token) {
  const key = sha(token);
  const hit = introspected.get(key);
  if (hit && Date.now() - hit.at < c.introspection.cacheMs) return hit.active;
  const body = new URLSearchParams({ token, client_id: c.introspection.clientId, client_secret: c.introspection.clientSecret });
  const res = await fetch(c.introspection.url, { method: 'POST', body, signal: AbortSignal.timeout(2000) });
  if (!res.ok) throw new Error(`introspection HTTP ${res.status}`);
  const active = (await res.json()).active === true;
  introspected.set(key, { active, at: Date.now() });
  return active;
}

function challenge(c, error) {
  return `Bearer resource_metadata="${c.resourceMetadataUrl}"${error ? `, error="${error}"` : ''}`;
}

async function decide(req) {
  const c = config();
  const authz = req.headers.authorization;
  const apiKey = req.headers['x-api-key'];
  if (authz && apiKey) return { status: 401, reason: 'ambiguous-credentials', www: challenge(c, 'invalid_request') };
  if (apiKey) {
    const rec = c.apiKeys.find(k => k.sha256 === sha(apiKey));
    if (!rec) return { status: 401, reason: 'apikey-unknown', www: challenge(c, 'invalid_token') };
    if (rec.revoked) return { status: 401, reason: 'apikey-revoked', name: rec.name, www: challenge(c, 'invalid_token') };
    return { status: 200, profile: rec.profile, principal: `apikey:${rec.name}` };
  }
  if (!authz) return { status: 401, reason: 'missing', www: challenge(c) };
  const m = /^Bearer ([A-Za-z0-9._~+/=-]+)$/.exec(authz);
  if (!m) return { status: 401, reason: 'malformed', www: challenge(c, 'invalid_token') };
  const token = m[1];
  let payload;
  try {
    ({ payload } = await jwtVerify(token, jwks, {
      issuer: c.issuer, audience: c.acceptAudiences, algorithms: ['RS256'], requiredClaims: ['exp', 'iat', 'sub'],
    }));
  } catch (e) {
    if (e?.code === 'ERR_JWKS_TIMEOUT' || /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|timeout/i.test(String(e?.message)) || e?.code === 'ERR_JOSE_GENERIC') {
      return { status: 503, reason: `jwks-unavailable:${e.code ?? 'fetch'}` };
    }
    return { status: 401, reason: `jwt-invalid:${e?.code ?? 'error'}`, www: challenge(c, 'invalid_token') };
  }
  const scopes = typeof payload.scope === 'string' ? payload.scope.split(' ') : [];
  if (!scopes.includes(c.requiredScope)) return { status: 401, reason: 'not-an-access-token-or-missing-scope', www: challenge(c, 'invalid_token') };
  let active;
  try { active = await introspect(c, token); } catch (e) { return { status: 503, reason: `introspection-unavailable:${e.message}` }; }
  if (!active) return { status: 401, reason: 'revoked-or-inactive', www: challenge(c, 'invalid_token') };
  return { status: 200, profile: String(payload.hola_mcp_profile ?? 'none'), principal: `oauth:${sha(String(payload.sub)).slice(0, 12)}` };
}

createServer(async (req, res) => {
  const t0 = performance.now();
  let d;
  try { d = await decide(req); } catch (e) { d = { status: 503, reason: `adapter-error:${e.message}` }; }
  log({ status: d.status, reason: d.reason, profile: d.profile, principal: d.principal, name: d.name, session: req.headers['mcp-session-id'] ? 'yes' : 'no', ms: Math.round(performance.now() - t0) });
  const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
  if (d.www) headers['www-authenticate'] = d.www;
  res.writeHead(d.status, headers).end(JSON.stringify(d.status === 200
    ? { profile: d.profile, principal: d.principal }
    : { error: d.status === 503 ? 'temporarily_unavailable' : 'invalid_token', error_description: d.reason }));
}).listen(PORT, () => log({ event: 'listening', port: PORT }));
