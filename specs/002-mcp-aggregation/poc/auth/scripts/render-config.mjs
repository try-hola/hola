// Render .run/agw/config.yaml and .run/adapter/adapter.json from the committed templates and
// the per-run Authentik state. Generates the named static MCP tokens (raw values only in
// .run/secrets.json, 0600); the gateway config and the adapter store only SHA-256 verifiers.
//
// Usage: node scripts/render-config.mjs [--revoke <tokenName>]...   (revocation = re-render)
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { AUTH_ORIGIN, MCP_ORIGIN, MCP_RESOURCE, POC_DIR, RUN_DIR, readJson } from '../client/lib/net.mjs';

const revoke = new Set();
for (let i = 2; i < process.argv.length; i++) if (process.argv[i] === '--revoke') revoke.add(process.argv[++i]);

const state = readJson(path.join(RUN_DIR, 'state.json'));
const secrets = readJson(path.join(RUN_DIR, 'secrets.json'));
// Named, revocable static MCP tokens (spec 002 "Hola MCP access-token path"). Prefixed so a
// leaked value is recognisable; 256 bits of CSPRNG output.
const TOKENS = [
  { name: 'ci-bot', profile: 'readonly' },
  { name: 'ops-bot', profile: 'admin' },
  { name: 'nobody-bot', profile: 'none' },
];
secrets.apiKeys ??= {};
for (const t of TOKENS) secrets.apiKeys[t.name] ??= `hola_mcp_${randomBytes(32).toString('base64url')}`;
writeFileSync(path.join(RUN_DIR, 'secrets.json'), JSON.stringify(secrets, null, 2));
chmodSync(path.join(RUN_DIR, 'secrets.json'), 0o600);
const sha = (s) => createHash('sha256').update(s).digest('hex');

const internal = (slug) => `http://mcp01-auth-ak-server:9000/application/o/${slug}/jwks/`;
const mcp = state.apps.mcpAud;          // the audience-override provider is the primary MCP client
const vars = {
  MCP_ORIGIN,
  MCP_RESOURCE,
  MCP_ISSUER: mcp.issuer,
  MCP_JWKS_INTERNAL: internal(mcp.slug),
  GLOBAL_ISSUER: state.apps.mcpGlobal.issuer,
  GLOBAL_MCP_CLIENT_ID: state.apps.mcpGlobal.clientId,
  GLOBAL_JWKS_INTERNAL: internal(state.apps.mcpGlobal.slug),
  PLAIN_MCP_ISSUER: state.apps.mcp.issuer,
  PLAIN_MCP_CLIENT_ID: state.apps.mcp.clientId,
  API_KEYS: JSON.stringify(TOKENS.filter(t => !revoke.has(t.name)).map(t => ({
    keyHash: `sha256:${sha(secrets.apiKeys[t.name])}`,
    metadata: { name: t.name, profile: t.profile },
  }))),
  ADAPTER_PRM_JSON: JSON.stringify({
    resource: `${MCP_ORIGIN}/mcp-a`,
    authorization_servers: [mcp.issuer],
    scopes_supported: ['openid', 'profile', 'email', 'hola:mcp'],
    bearer_methods_supported: ['header'],
  }),
};
const tmpl = readFileSync(path.join(POC_DIR, 'config/agentgateway/config.tmpl.yaml'), 'utf8');
const out = tmpl.replace(/\$\{([A-Z_]+)\}/g, (m, k) => {
  if (!(k in vars)) throw new Error(`unknown placeholder ${m}`);
  return vars[k];
});
// Atomic replace so the gateway's file watcher never reads a half-written config.
const dst = path.join(RUN_DIR, 'agw/config.yaml');
writeFileSync(`${dst}.tmp`, out);
renameSync(`${dst}.tmp`, dst);

const adapter = {
  resource: `${MCP_ORIGIN}/mcp-a`,
  resourceMetadataUrl: `${MCP_ORIGIN}/.well-known/oauth-protected-resource/mcp-a`,
  issuer: mcp.issuer,
  // /mcp-a is a test-only second mount of the SAME resource; the token audience stays the
  // canonical https://mcp.mcp01.test/mcp that Authentik's aud mapping emits.
  acceptAudiences: [MCP_RESOURCE],
  requiredScope: 'hola:mcp',
  jwksUrl: internal(mcp.slug),
  introspection: {
    url: 'http://mcp01-auth-ak-server:9000/application/o/introspect/',
    clientId: mcp.clientId,
    clientSecret: secrets.clientSecrets.mcpAud,
    cacheMs: Number(process.env.ADAPTER_INTROSPECT_CACHE_MS ?? 2000),
  },
  apiKeys: TOKENS.map(t => ({ name: t.name, profile: t.profile, sha256: sha(secrets.apiKeys[t.name]), revoked: revoke.has(t.name) })),
  authOrigin: AUTH_ORIGIN,
};
const adst = path.join(RUN_DIR, 'adapter/adapter.json');
writeFileSync(`${adst}.tmp`, JSON.stringify(adapter, null, 2));
chmodSync(`${adst}.tmp`, 0o600);
renameSync(`${adst}.tmp`, adst);
console.log(`rendered gateway config (${TOKENS.length - revoke.size} active api keys) and adapter store`);
