/** RFC 7662 introspection: the request, the ≤ 2000 ms cache keyed by sha256(token), the ≤ 3000 ms timeout, fail-closed answers. */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { createIntrospector } from '../../mcp-auth/introspection';
import { OAUTH } from './fixtures';

const SECRET = 'fake-introspection-secret-not-real';
const TOKEN = 'eyFAKE.TOKEN.VALUE';

let server: ReturnType<typeof Bun.serve>;
let hits: { body: URLSearchParams; headers: Headers }[] = [];
let answer: () => Response | Promise<Response> = () => Response.json({ active: true });
const oauth = (over: Partial<typeof OAUTH> = {}) => ({
  ...OAUTH,
  introspectionUrl: `http://127.0.0.1:${server.port}/introspect/`,
  ...over,
});
const secret =
  (value = SECRET) =>
  () => ({ ok: true as const, value });

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      hits.push({ body: new URLSearchParams(await req.text()), headers: req.headers });
      return answer();
    },
  });
});
afterAll(() => server.stop(true));
beforeEach(() => {
  hits = [];
  answer = () => Response.json({ active: true });
});

describe('introspection: the request', () => {
  test('POSTs the token with the client id and the secret read from the secret file', async () => {
    const r = await createIntrospector({ secret: secret() })(TOKEN, oauth());
    expect(r).toEqual({ ok: true, active: true });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.body.get('token')).toBe(TOKEN);
    expect(hits[0]!.body.get('client_id')).toBe(OAUTH.clientId);
    expect(hits[0]!.body.get('client_secret')).toBe(SECRET);
    expect(hits[0]!.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
  });

  test('authenticates as the introspection client when the configuration names one (Authentik 2025.12+ refuses a public client)', async () => {
    await createIntrospector({ secret: secret() })(
      TOKEN,
      oauth({ introspectionClientId: 'introspection-client-fake' }),
    );
    expect(hits[0]!.body.get('client_id')).toBe('introspection-client-fake');
    expect(hits[0]!.body.get('client_secret')).toBe(SECRET);
  });

  test('a rotated secret is used on the next request (read through the reader every time)', async () => {
    let current = 'fake-secret-one';
    const i = createIntrospector({ secret: () => ({ ok: true, value: current }), maxCacheMs: 0 });
    await i(TOKEN, oauth({ introspectionCacheMs: 0 }));
    current = 'fake-secret-two';
    await i(TOKEN, oauth({ introspectionCacheMs: 0 }));
    expect(hits.map((h) => h.body.get('client_secret'))).toEqual(['fake-secret-one', 'fake-secret-two']);
  });

  test('a missing secret file → unavailable, and nothing is sent', async () => {
    expect(await createIntrospector({ secret: () => ({ ok: false, code: 'ENOENT' }) })(TOKEN, oauth())).toEqual({
      ok: false,
    });
    expect(hits).toHaveLength(0);
  });

  test('a redirect is not followed (the secret is never replayed elsewhere)', async () => {
    answer = () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:1/steal' } });
    expect(await createIntrospector({ secret: secret() })(TOKEN, oauth())).toEqual({ ok: false });
    expect(hits).toHaveLength(1);
  });
});

describe('introspection: answers', () => {
  test('active:false → ok, not active', async () => {
    answer = () => Response.json({ active: false });
    expect(await createIntrospector({ secret: secret() })(TOKEN, oauth())).toEqual({ ok: true, active: false });
  });

  test.each([
    ['500', () => new Response('x', { status: 500 })],
    ['401', () => Response.json({ error: 'invalid_client' }, { status: 401 })],
    ['not JSON', () => new Response('nope')],
    ['no active member', () => Response.json({ scope: 'x' })],
    ['active as a string', () => Response.json({ active: 'true' })],
  ])('%s → unavailable (503), never "active"', async (_n, make) => {
    answer = make;
    expect(await createIntrospector({ secret: secret() })(TOKEN, oauth())).toEqual({ ok: false });
  });

  test('an unreachable endpoint → unavailable', async () => {
    const dead = Bun.serve({ port: 0, fetch: () => new Response('x') });
    const port = dead.port;
    dead.stop(true);
    expect(
      await createIntrospector({ secret: secret() })(TOKEN, oauth({ introspectionUrl: `http://127.0.0.1:${port}/i/` })),
    ).toEqual({ ok: false });
  });

  test('a slow endpoint times out at introspectionTimeoutMs (≤ 3000) → unavailable', async () => {
    answer = () => new Promise<Response>(() => undefined);
    const started = performance.now();
    const r = await createIntrospector({ secret: secret() })(TOKEN, oauth({ introspectionTimeoutMs: 500 }));
    const took = performance.now() - started;
    expect(r).toEqual({ ok: false });
    expect(took).toBeGreaterThanOrEqual(450);
    expect(took).toBeLessThan(1500);
  });

  test('the timeout is capped at 3000 ms even if a config asks for more', async () => {
    answer = () => new Promise<Response>(() => undefined);
    const started = performance.now();
    const r = await createIntrospector({ secret: secret(), maxTimeoutMs: 600 })(
      TOKEN,
      oauth({ introspectionTimeoutMs: 3000 }),
    );
    expect(r).toEqual({ ok: false });
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

describe('introspection: the cache', () => {
  test('a repeat inside introspectionCacheMs is served from the cache; one past it asks again', async () => {
    let t = 1_000_000;
    const i = createIntrospector({ secret: secret(), now: () => t });
    await i(TOKEN, oauth({ introspectionCacheMs: 2000 }));
    t += 1999;
    await i(TOKEN, oauth({ introspectionCacheMs: 2000 }));
    expect(hits).toHaveLength(1);
    t += 2;
    await i(TOKEN, oauth({ introspectionCacheMs: 2000 }));
    expect(hits).toHaveLength(2);
  });

  test('a revocation is seen once the cache entry ages out (≤ 2 s + the timeout)', async () => {
    let t = 0;
    const i = createIntrospector({ secret: secret(), now: () => t });
    expect(await i(TOKEN, oauth())).toEqual({ ok: true, active: true });
    answer = () => Response.json({ active: false });
    t += 2001;
    expect(await i(TOKEN, oauth())).toEqual({ ok: true, active: false });
  });

  test('cacheMs 0 disables the cache; the config cannot widen it past 2000', async () => {
    const off = createIntrospector({ secret: secret() });
    await off(TOKEN, oauth({ introspectionCacheMs: 0 }));
    await off(TOKEN, oauth({ introspectionCacheMs: 0 }));
    expect(hits).toHaveLength(2);
    hits = [];
    let t = 0;
    const capped = createIntrospector({ secret: secret(), now: () => t });
    await capped(TOKEN, oauth({ introspectionCacheMs: 60_000 }));
    t += 2500;
    await capped(TOKEN, oauth({ introspectionCacheMs: 60_000 }));
    expect(hits).toHaveLength(2);
  });

  test('the cache is keyed by the token: another token is asked separately', async () => {
    const i = createIntrospector({ secret: secret() });
    await i('token-one', oauth());
    await i('token-two', oauth());
    expect(hits).toHaveLength(2);
  });

  test('a failure is never cached', async () => {
    const i = createIntrospector({ secret: secret() });
    answer = () => new Response('x', { status: 500 });
    expect(await i(TOKEN, oauth())).toEqual({ ok: false });
    answer = () => Response.json({ active: true });
    expect(await i(TOKEN, oauth())).toEqual({ ok: true, active: true });
  });

  test('the cache is bounded; identical in-flight requests are coalesced', async () => {
    const i = createIntrospector({ secret: secret(), maxEntries: 2 });
    for (const n of [1, 2, 3]) await i(`token-${n}`, oauth());
    hits = [];
    await i('token-1', oauth()); // evicted
    expect(hits).toHaveLength(1);
    hits = [];
    answer = () => new Promise<Response>((r) => setTimeout(() => r(Response.json({ active: true })), 50));
    await Promise.all([i('same', oauth()), i('same', oauth()), i('same', oauth())]);
    expect(hits).toHaveLength(1);
  });
});

describe('introspection: nothing leaks', () => {
  test('a failing call returns no detail that could carry the token or the secret', async () => {
    answer = () => new Response(`${TOKEN} ${SECRET}`, { status: 500 });
    const r = await createIntrospector({ secret: secret() })(TOKEN, oauth());
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });
});
