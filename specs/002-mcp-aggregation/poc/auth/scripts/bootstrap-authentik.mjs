// Provision the Authentik objects the auth PoC needs, through the same REST API and with
// the same shapes Hola's RealAuthentikProvisionerService uses (packages/server/src/services/
// core/provisioner.ts): OAuth2 provider + application, strict redirect URIs, sub_mode
// hashed_user_id, the first certificate keypair as an asymmetric signing key, the managed
// openid/email/profile scope mappings, the implicit-consent authorization flow and the
// default invalidation flow. Idempotent: objects are found by name/slug and reused.
//
// Writes .run/state.json (non-secret ids) and .run/secrets.json (0600; client secrets
// and user passwords for the harness). Never prints a secret.
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID, randomBytes } from 'node:crypto';
import path from 'node:path';

import { AUTH_ORIGIN, MCP_RESOURCE, RUN_DIR, installNetwork } from '../client/lib/net.mjs';

installNetwork();
const env = Object.fromEntries(readFileSync(path.join(RUN_DIR, 'env'), 'utf8').trim().split('\n').map(l => {
  const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1)];
}));
const TOKEN = env.AK_BOOTSTRAP_TOKEN;
export const CALLBACK = 'http://127.0.0.1:33418/callback';      // the pre-registered loopback redirect

async function api(method, p, body) {
  const res = await fetch(`${AUTH_ORIGIN}${p}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status} ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : undefined;
}
const list = async (p) => (await api('GET', p)).results ?? [];

async function waitReady() {
  for (let i = 0; i < 120; i++) {
    try {
      const flows = await list('/api/v3/flows/instances/?slug=default-provider-authorization-implicit-consent');
      const inval = await list('/api/v3/flows/instances/?slug=default-provider-invalidation-flow');
      const keys = await list('/api/v3/crypto/certificatekeypairs/?has_key=true&ordering=name');
      const maps = await list('/api/v3/propertymappings/provider/scope/?managed=goauthentik.io/providers/oauth2/scope-openid');
      if (flows.length && inval.length && keys.length && maps.length) return;
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 3000));
  }
  throw new Error('Authentik did not become ready (flows/keys/scope mappings) in time');
}

async function ensureGroup(name) {
  const found = (await list(`/api/v3/core/groups/?name=${encodeURIComponent(name)}`)).find(g => g.name === name);
  return found ?? api('POST', '/api/v3/core/groups/', { name });
}

async function ensureUser(username, password, groupPks) {
  let user = (await list(`/api/v3/core/users/?username=${encodeURIComponent(username)}`)).find(u => u.username === username);
  if (!user) user = await api('POST', '/api/v3/core/users/', { username, name: username, email: `${username}@mcp01.test`, is_active: true, groups: groupPks, path: 'mcp01' });
  else user = await api('PATCH', `/api/v3/core/users/${user.pk}/`, { is_active: true, groups: groupPks });
  await api('POST', `/api/v3/core/users/${user.pk}/set_password/`, { password });
  return user;
}

async function ensureScopeMapping(name, scopeName, expression) {
  const managed = `mcp01.test/poc/${name}`;
  const body = { name, scope_name: scopeName, expression, managed, description: 'mcp01 auth PoC' };
  // NB: ?managed= on /propertymappings/all/ only accepts EXISTING managed values (HTTP 400
  // otherwise), so look the mapping up by name instead.
  const found = (await list(`/api/v3/propertymappings/provider/scope/?name=${encodeURIComponent(name)}`)).find(m => m.name === name);
  if (found) { await api('PATCH', `/api/v3/propertymappings/provider/scope/${found.pk}/`, body); return found.pk; }
  return (await api('POST', '/api/v3/propertymappings/provider/scope/', body)).pk;
}

async function ensureExpressionPolicy(name, expression) {
  const found = (await list(`/api/v3/policies/expression/?name=${encodeURIComponent(name)}`)).find(p => p.name === name);
  if (found) return api('PATCH', `/api/v3/policies/expression/${found.pk}/`, { expression });
  return api('POST', '/api/v3/policies/expression/', { name, expression, execution_logging: true });
}

async function ensureBinding(appPk, policyPk, order) {
  const existing = await list(`/api/v3/policies/bindings/?target=${appPk}`);
  if (existing.some(b => b.policy === policyPk)) return;
  await api('POST', '/api/v3/policies/bindings/', { target: appPk, policy: policyPk, order, enabled: true, negate: false, timeout: 30 });
}

/** One OAuth2 provider + application, shaped like Hola's provisionOidc / provisionPlatformOidc. */
// NB: the applications list is filtered by the caller's own policy access unless superuser_full_list=true,
// so an application whose policies deny akadmin would look absent and be re-created (400).
async function ensureOAuthApp({ slug, name, clientType, redirectUris, mappings, issuerMode = 'per_provider', validity = 'minutes=5', engineMode = 'any' }, common) {
  const app = (await list(`/api/v3/core/applications/?slug=${encodeURIComponent(slug)}&superuser_full_list=true`)).find(a => a.slug === slug);
  const body = {
    name,
    authorization_flow: common.authFlow,
    invalidation_flow: common.invalidationFlow,
    client_type: clientType,
    redirect_uris: redirectUris.map(url => ({ matching_mode: 'strict', url })),
    property_mappings: mappings,
    sub_mode: 'hashed_user_id',
    signing_key: common.signingKey,
    issuer_mode: issuerMode,
    access_token_validity: validity,
    include_claims_in_id_token: true,
  };
  let provider;
  if (app?.provider) {
    provider = await api('PATCH', `/api/v3/providers/oauth2/${app.provider}/`, body);
  } else {
    provider = await api('POST', '/api/v3/providers/oauth2/', {
      ...body, client_id: randomUUID(), ...(clientType === 'confidential' ? { client_secret: randomBytes(32).toString('hex') } : {}),
    });
    await api('POST', '/api/v3/core/applications/', { name, slug, provider: provider.pk, meta_launch_url: 'https://mcp.mcp01.test/', policy_engine_mode: engineMode });
  }
  const application = await api('PATCH', `/api/v3/core/applications/${slug}/`, { policy_engine_mode: engineMode });
  return { provider, application };
}

await waitReady();
const [authFlow] = await list('/api/v3/flows/instances/?slug=default-provider-authorization-implicit-consent');
const [invalidationFlow] = await list('/api/v3/flows/instances/?slug=default-provider-invalidation-flow');
const [signingKey] = await list('/api/v3/crypto/certificatekeypairs/?has_key=true&ordering=name');
const all = await list('/api/v3/propertymappings/provider/scope/?page_size=200');
const std = ['openid', 'email', 'profile'].map(s => all.find(m => m.managed === `goauthentik.io/providers/oauth2/scope-${s}`)?.pk).filter(Boolean);
const common = { authFlow: authFlow.pk, invalidationFlow: invalidationFlow.pk, signingKey: signingKey.pk };

// Groups / users. hola-admins is Hola's DEFAULT_ADMIN_GROUP (packages/server/src/config/oidc.ts).
const admins = await ensureGroup('hola-admins');
const mcpUsers = await ensureGroup('hola-mcp-readonly');
const secrets = {
  users: {
    'mcp-admin': env.MCP_USER_PASSWORD,
    'mcp-reader': env.MCP_USER_PASSWORD,
    outsider: env.OTHER_USER_PASSWORD,
  },
};
const users = {
  'mcp-admin': (await ensureUser('mcp-admin', secrets.users['mcp-admin'], [admins.pk])).pk,
  'mcp-reader': (await ensureUser('mcp-reader', secrets.users['mcp-reader'], [mcpUsers.pk])).pk,
  outsider: (await ensureUser('outsider', secrets.users.outsider, [])).pk,
};

// Profile/group claim on the MCP scope (G-CLAIMS): a deterministic profile name plus the
// user's group names, so gateway CEL can authorize per profile.
const mcpScope = await ensureScopeMapping('mcp01 hola:mcp profile claim', 'hola:mcp', [
  'groups = [g.name for g in request.user.ak_groups.all()]',
  'if "hola-admins" in groups:',
  '    profile = "admin"',
  'elif "hola-mcp-readonly" in groups:',
  '    profile = "readonly"',
  'else:',
  '    profile = "none"',
  'return {"hola_mcp_profile": profile, "groups": groups}',
].join('\n'));
// Audience override candidate (G-AUD-OVERRIDE): a scope mapping whose `aud` claim replaces the
// client_id audience Authentik sets by default (id_token.py merges mapping claims last).
const audScope = await ensureScopeMapping('mcp01 hola:mcp aud override', 'hola:mcp', `return {"aud": "${MCP_RESOURCE}"}`);

// Authorization-time policies for the MCP application (engine mode ALL):
//  - access: platform admin group or the read-only MCP group;
//  - PKCE: Authentik 2025.10 treats PKCE as optional and defaults the method to `plain`,
//    so require S256 at the authorize step (request.context carries oauth_code_challenge*).
const pAccess = await ensureExpressionPolicy('mcp01-mcp-access-groups',
  'return ak_is_group_member(request.user, name="hola-admins") or ak_is_group_member(request.user, name="hola-mcp-readonly")');
const pPkce = await ensureExpressionPolicy('mcp01-mcp-require-pkce-s256', [
  'ctx = request.context',
  'if ctx.get("oauth_grant_type") != "authorization_code":',
  '    ak_message("MCP clients must use the authorization code grant")',
  '    return False',
  'if not ctx.get("oauth_code_challenge") or ctx.get("oauth_code_challenge_method") != "S256":',
  '    ak_message("PKCE with S256 is required")',
  '    return False',
  'return True',
].join('\n'));

const mcp = await ensureOAuthApp({ slug: 'hola-mcp', name: 'Hola MCP', clientType: 'public', redirectUris: [CALLBACK], mappings: [...std, mcpScope], engineMode: 'all' }, common);
await ensureBinding(mcp.application.pk, pAccess.pk, 0);
await ensureBinding(mcp.application.pk, pPkce.pk, 1);
// Same provider shape WITHOUT the PKCE policy, to measure Authentik's native PKCE behaviour.
const mcpNoPolicy = await ensureOAuthApp({ slug: 'hola-mcp-nopolicy', name: 'Hola MCP (no policies, baseline)', clientType: 'public', redirectUris: [CALLBACK], mappings: [...std, mcpScope] }, common);
// Audience-override variant (same as hola-mcp plus the aud mapping).
const mcpAud = await ensureOAuthApp({ slug: 'hola-mcp-aud', name: 'Hola MCP (aud override)', clientType: 'public', redirectUris: [CALLBACK], mappings: [...std, mcpScope, audScope], engineMode: 'all' }, common);
await ensureBinding(mcpAud.application.pk, pAccess.pk, 0);
await ensureBinding(mcpAud.application.pk, pPkce.pk, 1);
// Another Hola surface: the dashboard (public PKCE, provisionPlatformOidc) and a native-oidc app
// (confidential, provisionOidc). Tokens from either must never open /mcp.
const dashboard = await ensureOAuthApp({ slug: 'hola-dashboard', name: 'Hola Dashboard', clientType: 'public', redirectUris: [CALLBACK], mappings: std }, common);
const otherApp = await ensureOAuthApp({ slug: 'hola-otherapp-0a1b2c3d', name: 'otherapp (0a1b2c3d)', clientType: 'confidential', redirectUris: ['https://other.mcp01.test/oauth/callback'], mappings: std }, common);
// Global-issuer pair: same `iss`, different `aud` — isolates the gateway's audience check.
const mcpGlobal = await ensureOAuthApp({ slug: 'hola-mcp-g', name: 'Hola MCP (global issuer)', clientType: 'public', redirectUris: [CALLBACK], mappings: [...std, mcpScope], issuerMode: 'global' }, common);
const dashGlobal = await ensureOAuthApp({ slug: 'hola-dash-g', name: 'Hola Dashboard (global issuer)', clientType: 'public', redirectUris: [CALLBACK], mappings: std, issuerMode: 'global' }, common);

const providers = { mcp, mcpNoPolicy, mcpAud, dashboard, otherApp, mcpGlobal, dashGlobal };
const state = {
  callback: CALLBACK,
  signingKey: signingKey.pk,
  users,
  groups: { admins: admins.pk, readonly: mcpUsers.pk },
  apps: Object.fromEntries(Object.entries(providers).map(([k, v]) => [k, {
    slug: v.application.slug, clientId: v.provider.client_id, providerPk: v.provider.pk, clientType: v.provider.client_type,
    issuerMode: v.provider.issuer_mode,
    issuer: v.provider.issuer_mode === 'global' ? `${AUTH_ORIGIN}/` : `${AUTH_ORIGIN}/application/o/${v.application.slug}/`,
  }])),
  policies: { access: pAccess.pk, pkce: pPkce.pk },
};
secrets.clientSecrets = Object.fromEntries(Object.entries(providers).map(([k, v]) => [k, v.provider.client_secret]));
writeFileSync(path.join(RUN_DIR, 'state.json'), JSON.stringify(state, null, 2));
writeFileSync(path.join(RUN_DIR, 'secrets.json'), JSON.stringify(secrets, null, 2));
chmodSync(path.join(RUN_DIR, 'secrets.json'), 0o600);
console.log(`bootstrap ok: ${Object.keys(providers).length} providers, ${Object.keys(users).length} users`);
