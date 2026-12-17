// Official MCP TypeScript SDK client (@modelcontextprotocol/sdk, pinned in package.json) used
// as the "CLI/SDK client", with its own OAuth implementation. Only the browser step is
// automated (Playwright drives Authentik); discovery, registration decisions, PKCE, the
// resource indicator, token exchange and the retry with the bearer are all the SDK's.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { authorizeInBrowser } from './authentik.mjs';

export class HarnessOAuthProvider {
  constructor({ clientId, redirectUrl, clientMetadataUrl, scope }) {
    this._clientInfo = clientId ? { client_id: clientId } : undefined;  // pre-registered
    this._redirectUrl = redirectUrl;
    this.clientMetadataUrl = clientMetadataUrl;                          // CIMD candidate
    this._scope = scope;
    this.registered = undefined;
  }
  get redirectUrl() { return this._redirectUrl; }
  get clientMetadata() {
    return {
      client_name: 'mcp01 auth PoC (MCP TypeScript SDK)',
      redirect_uris: [this._redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(this._scope ? { scope: this._scope } : {}),
    };
  }
  clientInformation() { return this._clientInfo; }
  saveClientInformation(info) { this._clientInfo = info; this.registered = info; }
  tokens() { return this._tokens; }
  saveTokens(t) { this._tokens = t; }
  redirectToAuthorization(url) { this.authUrl = new URL(url); }
  saveCodeVerifier(v) { this._verifier = v; }
  codeVerifier() { return this._verifier; }
}

/** Connect with OAuth end-to-end. Returns a summary; never includes token values. */
export async function sdkOAuthConnect({ serverUrl, provider, browserContext, user, password, callbackPrefix }) {
  const fetchLog = [];
  const loggingFetch = async (url, init) => {
    const res = await fetch(url, init);
    const u = new URL(String(url));
    fetchLog.push(`${init?.method ?? 'GET'} ${u.origin}${u.pathname} -> ${res.status}`);
    return res;
  };
  const out = { fetchLog };
  let transport = new StreamableHTTPClientTransport(new URL(serverUrl), { authProvider: provider, fetch: loggingFetch });
  let client = new Client({ name: 'mcp01-auth-sdk-client', version: '0.0.1' });
  try {
    await client.connect(transport);
    out.connectedWithoutAuth = true;
  } catch (e) {
    if (!(e instanceof UnauthorizedError)) { out.error = `${e.name}: ${e.message}`; return out; }
  }
  if (!provider.authUrl) { out.error = 'SDK did not request authorization'; return out; }
  const a = provider.authUrl;
  out.authorizeRequest = {
    endpoint: `${a.origin}${a.pathname}`,
    client_id_is_preregistered: provider.registered === undefined,
    code_challenge_method: a.searchParams.get('code_challenge_method'),
    has_code_challenge: Boolean(a.searchParams.get('code_challenge')),
    resource: a.searchParams.get('resource'),
    scope: a.searchParams.get('scope'),
    redirect_uri: a.searchParams.get('redirect_uri'),
    has_state: Boolean(a.searchParams.get('state')),
  };
  const r = await authorizeInBrowser(browserContext, a.toString(), { user, password, callbackPrefix });
  if (!r.callbackUrl) { out.error = `authorize did not return to the client: ${r.errorText}`; return out; }
  const cb = new URL(r.callbackUrl);
  if (cb.searchParams.get('error')) { out.error = `authorize error ${cb.searchParams.get('error')}`; return out; }
  try {
    await transport.finishAuth(cb.searchParams.get('code'));
  } catch (e) { out.error = `finishAuth: ${e.message}`; return out; }
  out.tokenType = provider.tokens()?.token_type;
  transport = new StreamableHTTPClientTransport(new URL(serverUrl), { authProvider: provider, fetch: loggingFetch });
  client = new Client({ name: 'mcp01-auth-sdk-client', version: '0.0.1' });
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    out.tools = tools.tools.map(t => t.name);
    const call = await client.callTool({ name: 'whoami', arguments: { message: 'hello from the SDK' } });
    out.callText = call.content?.[0]?.text;
    out.sessionId = transport.sessionId ? 'present' : 'absent';
    await client.close();
  } catch (e) { out.error = `post-auth MCP: ${e.message}`; }
  return out;
}
