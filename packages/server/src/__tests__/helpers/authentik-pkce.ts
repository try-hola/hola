/* eslint-disable @typescript-eslint/no-explicit-any -- raw JSON from Authentik */
/**
 * A real authorization-code + PKCE (S256) login against Authentik's flow executor API, shared by the
 * Docker-gated MCP suites (spec 002 joint acceptance). It follows the same steps as
 * `integration/mcp-oauth.it.ts` (slice 04), parameterised by a context so a suite owns its own
 * Authentik. Test-only; never imported by production code.
 */
import { createHash, randomBytes } from 'node:crypto';

export interface PkceContext {
  /** Authentik's base URL as the test reaches it (`http://127.0.0.1:<port>`). */
  base: string;
  clientId: string;
  redirect: string;
  /** The MCP resource (`https://<domain>/mcp`). */
  resource: string;
  password: string;
}

export class Jar {
  private cookies = new Map<string, string>();
  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  absorb(res: Response): void {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(';');
      const i = pair!.indexOf('=');
      this.cookies.set(pair!.slice(0, i), pair!.slice(i + 1));
    }
  }
}

export async function hop(jar: Jar, url: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(url, {
    ...init,
    redirect: 'manual',
    headers: { ...(init.headers as Record<string, string>), cookie: jar.header() },
  });
  jar.absorb(res);
  return res;
}

export const b64 = (b: Buffer): string => b.toString('base64url');

/** The flow a UI redirect names: `/if/flow/<slug>/` or `/flows/-/default/<designation>/` (both served by 2025.10 through 2026.11). */
export function flowSlug(pathname: string): string | undefined {
  const legacy = /\/if\/flow\/([^/]+)\//.exec(pathname);
  if (legacy) return legacy[1];
  const modern = /\/flows\/-\/default\/([^/]+)\//.exec(pathname);
  return modern ? `default-${modern[1]}-flow` : undefined;
}

export async function runFlow(
  ctx: PkceContext,
  jar: Jar,
  slug: string,
  query: string,
  username: string,
): Promise<{ redirect?: string; denied?: string }> {
  const exec = `${ctx.base}/api/v3/flows/executor/${slug}/?query=${encodeURIComponent(query)}`;
  const json = { 'content-type': 'application/json', accept: 'application/json' };
  const post = (body: unknown) => hop(jar, exec, { method: 'POST', headers: json, body: JSON.stringify(body) });
  let res = await hop(jar, exec, { headers: { accept: 'application/json' } });
  for (let i = 0; i < 16; i++) {
    // A finished or advanced flow answers a POST with a redirect back to the executor: read it again.
    if (res.status >= 300 && res.status < 400) {
      const to = new URL(res.headers.get('location') ?? '', ctx.base);
      if (!to.pathname.startsWith('/api/v3/flows/executor/')) return { redirect: to.toString() };
      res = await hop(jar, to.toString(), { headers: { accept: 'application/json' } });
      continue;
    }
    const challenge = (await res.json()) as any;
    switch (challenge.component) {
      case 'xak-flow-redirect':
        return { redirect: challenge.to };
      case 'ak-stage-identification':
        res = await post(
          challenge.password_fields ? { uid_field: username, password: ctx.password } : { uid_field: username },
        );
        break;
      case 'ak-stage-password':
        res = await post({ password: ctx.password });
        break;
      case 'ak-stage-consent':
        res = await post({ token: challenge.token });
        break;
      case 'ak-stage-access-denied':
        return { denied: `access-denied:${challenge.error_message ?? ''}` };
      default:
        res = await post({});
    }
  }
  return { denied: 'flow-did-not-finish' };
}

/** Returns the authorization `code`, or the Authentik denial when none is issued. */
export async function authorize(
  ctx: PkceContext,
  username: string,
  opts: {
    challengeMethod?: string;
    clientId?: string;
    redirect?: string;
    scope?: string;
    resource?: string | null;
  } = {},
): Promise<{ code?: string; verifier: string; denied?: string }> {
  const clientId = opts.clientId ?? ctx.clientId;
  const redirect = opts.redirect ?? ctx.redirect;
  const verifier = b64(randomBytes(32));
  const challenge = b64(createHash('sha256').update(verifier).digest());
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    response_type: 'code',
    scope: opts.scope ?? 'openid profile email hola:mcp',
    state: b64(randomBytes(8)),
    code_challenge: opts.challengeMethod === 'plain' ? verifier : challenge,
    code_challenge_method: opts.challengeMethod ?? 'S256',
  });
  const resource = opts.resource === undefined ? ctx.resource : opts.resource;
  if (resource) query.set('resource', resource);
  const jar = new Jar();
  let url = `${ctx.base}/application/o/authorize/?${query}`;
  for (let step = 0; step < 25; step++) {
    const res = await hop(jar, url);
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      const next = new URL(location, ctx.base);
      if (location.startsWith(redirect)) {
        const code = next.searchParams.get('code') ?? undefined;
        return { code, verifier, denied: code ? undefined : (next.searchParams.get('error') ?? 'no-code') };
      }
      const flow = flowSlug(next.pathname);
      if (flow) {
        const outcome = await runFlow(ctx, jar, flow, next.search.replace(/^\?/, ''), username);
        if (outcome.redirect) {
          if (outcome.redirect.startsWith(redirect)) {
            const code = new URL(outcome.redirect).searchParams.get('code') ?? undefined;
            return { code, verifier, denied: code ? undefined : 'no-code' };
          }
          url = new URL(outcome.redirect, ctx.base).toString();
          continue;
        }
        return { verifier, denied: outcome.denied ?? 'flow-ended' };
      }
      url = next.toString();
      continue;
    }
    return { verifier, denied: `unexpected ${res.status}` };
  }
  return { verifier, denied: 'too-many-steps' };
}

/** A full login: the access token and the ID token, or why none was issued. */
export async function tokensFor(
  ctx: PkceContext,
  username: string,
  opts: Parameters<typeof authorize>[2] = {},
): Promise<{ access: string; id: string } | { denied: string }> {
  const got = await authorize(ctx, username, opts);
  if (!got.code) return { denied: got.denied ?? 'no-code' };
  const res = await fetch(`${ctx.base}/application/o/token/`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: got.code,
      redirect_uri: opts.redirect ?? ctx.redirect,
      client_id: opts.clientId ?? ctx.clientId,
      code_verifier: got.verifier,
    }),
  });
  const json = (await res.json()) as any;
  if (!json.access_token) return { denied: `token:${res.status}:${json.error ?? ''}` };
  return { access: json.access_token, id: json.id_token };
}

export const claims = (jwt: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString());
