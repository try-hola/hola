/**
 * A small in-process stand-in for the Authentik endpoints the forward-auth
 * provisioning path calls, installed over `globalThis.fetch`, for the SSO
 * readiness (#774) and retry (#775) tests. It can be DOWN until a point on an
 * injected clock (every call, the readiness probe included, answers 503), HANG
 * the first N requests to an endpoint until the caller's timeout aborts them,
 * and delay the outpost reads so concurrent read-modify-writes interleave.
 * Test-only; never imported by production code.
 */

export interface FakeAuthentikCall {
  method: string;
  path: string;
  body?: unknown;
  /** The injected clock when the call arrived. */
  at: number;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** A response that never comes: rejects as an abort once the caller's signal fires. */
function hangUntilAborted(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise((_, reject) => {
    const abort = () => reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }));
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}

export class FakeAuthentik {
  readonly calls: FakeAuthentikCall[] = [];
  /** Every call answers 503 while `now() < downUntil`. `Infinity`: down for good. */
  downUntil = 0;
  /** Refuse every connection, as a stopped Authentik container does. */
  unreachable = false;
  /** Remaining hangs per `METHOD /pathname` (the query is ignored). */
  readonly hangs = new Map<string, number>();
  /** Statuses to answer per `METHOD /pathname`, consumed one per call before the normal answer. */
  readonly failures = new Map<string, number[]>();
  /** Real milliseconds every outpost read waits before answering what it read on arrival. */
  outpostReadDelayMs = 0;
  readonly outpost: { pk: number; providers: number[]; config: Record<string, unknown> } = {
    pk: 1,
    providers: [],
    config: {},
  };
  /** Real milliseconds a group lookup waits before answering what it found on arrival. */
  groupReadDelayMs = 0;
  /** Groups by name → pk; Authentik refuses a second group with the same name. */
  readonly groups = new Map<string, string>();
  private nextProviderPk = 100;
  private original?: typeof globalThis.fetch;

  constructor(private readonly now: () => number = () => 0) {}

  /** Calls to the API proper (the readiness probe excluded). */
  apiCalls(): FakeAuthentikCall[] {
    return this.calls.filter((c) => c.path.startsWith('/api/'));
  }

  count(method: string, pathname: string): number {
    return this.calls.filter((c) => c.method === method && c.path.split('?')[0] === pathname).length;
  }

  install(): void {
    this.original ??= globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      this.calls.push({ method, path: url.pathname + url.search, body, at: this.now() });
      if (this.unreachable) throw new TypeError('connect ECONNREFUSED');
      if (this.now() < this.downUntil) return new Response('authentik starting', { status: 503 });

      const key = `${method} ${url.pathname}`;
      const hangs = this.hangs.get(key) ?? 0;
      if (hangs > 0) {
        this.hangs.set(key, hangs - 1);
        return hangUntilAborted(init?.signal);
      }
      const failure = this.failures.get(key)?.shift();
      if (failure !== undefined) return new Response('unavailable', { status: failure });
      return this.answer(method, url, body);
    }) as typeof globalThis.fetch;
  }

  restore(): void {
    if (this.original) globalThis.fetch = this.original;
  }

  private async answer(method: string, url: URL, body: Record<string, unknown> | undefined): Promise<Response> {
    const p = url.pathname;
    if (p === '/-/health/ready/') return new Response(null, { status: 204 });
    if (method === 'GET' && /^\/api\/v3\/flows\/instances\/[^/]+\/$/.test(p)) {
      return json({ pk: `flow-${p.split('/').slice(-2, -1)[0]}` });
    }
    if (method === 'POST' && p === '/api/v3/providers/proxy/') return json({ pk: this.nextProviderPk++ }, 201);
    if (method === 'PATCH' && /^\/api\/v3\/providers\/proxy\/\d+\/$/.test(p))
      return json({ pk: Number(p.split('/')[5]) });
    if (method === 'POST' && p === '/api/v3/core/applications/')
      return json({ pk: `app-${String(body?.slug)}`, slug: body?.slug }, 201);
    if (p.startsWith('/api/v3/outposts/instances/')) {
      if (method === 'GET') {
        // Read when the request arrives, answer later: what network latency does to a reader.
        const snapshot = {
          pk: this.outpost.pk,
          name: 'authentik Embedded Outpost',
          providers: [...this.outpost.providers],
          config: { ...this.outpost.config },
        };
        if (this.outpostReadDelayMs) await new Promise((r) => setTimeout(r, this.outpostReadDelayMs));
        return json(p === '/api/v3/outposts/instances/' ? { results: [snapshot] } : snapshot);
      }
      if (method === 'PATCH') {
        const patch = body as { providers?: number[]; config?: Record<string, unknown> };
        if (patch.providers) this.outpost.providers = [...patch.providers];
        if (patch.config) this.outpost.config = { ...patch.config };
        return json({ pk: this.outpost.pk });
      }
    }
    if (p === '/api/v3/core/groups/') {
      const name = String(method === 'GET' ? url.searchParams.get('name') : body?.name);
      if (method === 'GET') {
        // Answered later, from what was there on arrival.
        const found = this.groups.has(name) ? [{ pk: this.groups.get(name) }] : [];
        if (this.groupReadDelayMs) await new Promise((r) => setTimeout(r, this.groupReadDelayMs));
        return json({ results: found });
      }
      if (method === 'POST') {
        if (this.groups.has(name)) return json({ name: ['group with this name already exists.'] }, 400);
        this.groups.set(name, `grp-${name}`);
        return json({ pk: `grp-${name}` }, 201);
      }
    }
    if (method === 'GET' && p === '/api/v3/policies/bindings/') return json({ results: [] });
    if (method === 'POST' && p === '/api/v3/policies/bindings/')
      return json({ pk: `binding-${String(body?.target)}` }, 201);
    if (method === 'DELETE') return new Response(null, { status: 204 });
    return new Response(`unexpected ${method} ${p}`, { status: 500 });
  }
}
