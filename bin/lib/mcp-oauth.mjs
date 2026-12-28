// OAuth sign-in for the `mcp` phase of bin/vm-qualify (spec 002, slice 07). TEST-HARNESS ONLY.
//
// Authorization code with PKCE (S256) against the VM's Authentik, with the pre-registered
// client and an exact loopback callback. Writes the access and ID tokens to 0600 files and
// prints only their claims' non-secret parts (issuer, audience, expiry).
//
// Env: MCP_ISSUER, MCP_CLIENT_ID, MCP_RESOURCE, MCP_REDIRECT, MCP_USER, MCP_PASSWORD (never
// printed), MCP_ACCESS_FILE, MCP_ID_FILE, MCP_SPKI (optional, the test leaf's SPKI for Chromium).
import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import http from 'node:http';

import { chromium } from 'playwright';

import { authentikFlow } from './authentik-login.mjs';

const env = process.env;
const b64 = (b) => Buffer.from(b).toString('base64url');
const verifier = b64(randomBytes(32));
const challenge = b64(createHash('sha256').update(verifier).digest());
const state = b64(randomBytes(8));
const redirect = new URL(env.MCP_REDIRECT);

const discovery = await (await fetch(new URL('.well-known/openid-configuration', env.MCP_ISSUER))).json();
const authorize = new URL(discovery.authorization_endpoint);
for (const [k, v] of Object.entries({
  response_type: 'code',
  client_id: env.MCP_CLIENT_ID,
  redirect_uri: env.MCP_REDIRECT,
  scope: 'openid profile email hola:mcp',
  code_challenge: challenge,
  code_challenge_method: 'S256',
  resource: env.MCP_RESOURCE,
  state,
}))
  authorize.searchParams.set(k, v);

let code;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, redirect);
  if (url.pathname === redirect.pathname && url.searchParams.get('state') === state)
    code = url.searchParams.get('code') ?? undefined;
  res.end('signed in; you can close this window');
});
await new Promise((resolve) => server.listen(Number(redirect.port), redirect.hostname, resolve));

const browser = await chromium.launch({
  args: env.MCP_SPKI ? [`--ignore-certificate-errors-spki-list=${env.MCP_SPKI}`] : [],
});
try {
  const context = await browser.newContext({ ignoreHTTPSErrors: !env.MCP_SPKI });
  const page = await context.newPage();
  await page.goto(authorize.href);
  await authentikFlow(page, {
    authHost: authorize.host,
    user: env.MCP_USER,
    password: env.MCP_PASSWORD,
    isDone: () => code !== undefined,
    target: 'the loopback callback',
  });
} finally {
  await browser.close();
  server.close();
}

const res = await fetch(discovery.token_endpoint, {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: env.MCP_CLIENT_ID,
    code,
    redirect_uri: env.MCP_REDIRECT,
    code_verifier: verifier,
    resource: env.MCP_RESOURCE,
  }),
});
const tokens = await res.json();
if (!res.ok || !tokens.access_token) {
  process.stderr.write(`mcp-oauth: token endpoint answered ${res.status} ${tokens.error ?? ''}\n`);
  process.exit(1);
}
writeFileSync(env.MCP_ACCESS_FILE, tokens.access_token, { mode: 0o600 });
if (tokens.id_token) writeFileSync(env.MCP_ID_FILE, tokens.id_token, { mode: 0o600 });
const claims = JSON.parse(Buffer.from(tokens.access_token.split('.')[1], 'base64url').toString('utf8'));
process.stdout.write(`${JSON.stringify({ iss: claims.iss, aud: claims.aud, exp: claims.exp })}\n`);
