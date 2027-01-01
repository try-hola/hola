/**
 * RFC 7662 token introspection against Authentik (plan D04-4).
 *
 * The request authenticates as `introspectionClientId` (else the MCP provider's
 * `clientId`) with the secret read from `introspection.secret`: from Authentik 2025.12
 * a confidential provider the MCP provider federates with, because Authentik answers
 * a public client's introspection with `active: false`. Results are cached by `sha256(token)` for at most
 * `introspectionCacheMs` (≤ 2000), so a revocation is seen within the cache plus
 * the timeout (≤ 3000) — well inside the 10 s bound. Identical in-flight requests
 * are coalesced. A timeout, a transport error, a non-2xx answer or an answer
 * without a boolean `active` is `{ ok: false }` (the adapter answers 503): never
 * "active", never cached. The token and the secret are never logged or thrown.
 */

import { createHash } from 'node:crypto';

import type { OAuthSettings } from './decide';
import type { Watched } from './watched';

export type IntrospectResult = { ok: true; active: boolean } | { ok: false };
export type Introspector = (token: string, oauth: OAuthSettings) => Promise<IntrospectResult>;

export interface IntrospectorOptions {
  secret: () => Watched<string>;
  fetch?: typeof fetch;
  now?: () => number;
  /** Upper bounds, from the contract. */
  maxCacheMs?: number;
  maxTimeoutMs?: number;
  maxEntries?: number;
}

export function createIntrospector(options: IntrospectorOptions): Introspector {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const maxCacheMs = options.maxCacheMs ?? 2000;
  const maxTimeoutMs = options.maxTimeoutMs ?? 3000;
  const maxEntries = options.maxEntries ?? 1024;
  const cache = new Map<string, { active: boolean; at: number }>();
  const inflight = new Map<string, Promise<IntrospectResult>>();

  const remember = (key: string, active: boolean): void => {
    cache.delete(key);
    cache.set(key, { active, at: now() });
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  };

  const ask = async (token: string, oauth: OAuthSettings, key: string): Promise<IntrospectResult> => {
    const secret = options.secret();
    if (!secret.ok) return { ok: false };
    try {
      const response = await doFetch(oauth.introspectionUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({
          token,
          client_id: oauth.introspectionClientId ?? oauth.clientId,
          client_secret: secret.value,
        }),
        redirect: 'manual',
        signal: AbortSignal.timeout(Math.min(oauth.introspectionTimeoutMs, maxTimeoutMs)),
      });
      if (!response.ok) return { ok: false };
      const body = (await response.json()) as { active?: unknown };
      if (typeof body?.active !== 'boolean') return { ok: false };
      remember(key, body.active);
      return { ok: true, active: body.active };
    } catch {
      return { ok: false };
    }
  };

  return async (token, oauth) => {
    const key = createHash('sha256').update(token).digest('hex');
    const ttl = Math.min(oauth.introspectionCacheMs, maxCacheMs);
    const hit = cache.get(key);
    if (hit && ttl > 0 && now() - hit.at < ttl) return { ok: true, active: hit.active };
    if (hit) cache.delete(key);
    const pending = inflight.get(key);
    if (pending) return pending;
    const run = ask(token, oauth, key).finally(() => inflight.delete(key));
    inflight.set(key, run);
    return run;
  };
}
