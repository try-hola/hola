/**
 * The client address a request is attributed to (hola#666).
 *
 * `X-Forwarded-For` is a list anyone can write: a client sends whatever it likes,
 * and each proxy APPENDS the address it received the connection from. Only the
 * entries appended by proxies we run are evidence; everything to their left is
 * the client's own say-so. So the address is read from the RIGHT:
 *
 *  1. The TCP peer (what Bun's `server.requestIP` reports) is the only address
 *     nobody can forge. If the peer is not a platform proxy, the request did not
 *     come through Traefik — an app container attached to the server's network,
 *     or anything else that reaches `hola-server:3001` directly — and the header
 *     is ignored: the client IS the peer.
 *  2. When the peer is a platform proxy, walk the header from the right, skipping
 *     entries that are themselves platform proxies. The first entry that is not
 *     is the hop Traefik appended: the address Traefik accepted the connection
 *     from. The production chain is client → Traefik → hola-web (nginx) → server,
 *     so the server sees `…, <client>, <traefik>` from peer `<hola-web>`.
 *
 * Traefik's own `forwardedHeaders` defaults (no `insecure`, no `trustedIPs`) drop
 * a client-supplied `X-Forwarded-For` at the edge; reading from the right keeps
 * this correct even if an operator relaxes that.
 *
 * Trusted proxies are named, not numbered: `HOLA_TRUSTED_PROXIES` lists hostnames
 * (resolved through Docker's DNS, re-resolved every `ttlMs` because a recreated
 * container changes address) or literal IPs. The default names the production
 * and dev-overlay web proxies and Traefik — names an app may not claim
 * (`PLATFORM_HOLA_ALIASES`). A name that does not resolve trusts nothing, so a
 * misconfiguration attributes every request to the peer: fail closed.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

import { getLogger } from '../../lib/logger';

/** The bucket for a request whose peer is unknown. Never a real address. */
export const UNKNOWN_CLIENT = 'unknown';

export const DEFAULT_TRUSTED_PROXIES: readonly string[] = ['hola-web', 'hola-web-dev', 'traefik'];

/** Parse `HOLA_TRUSTED_PROXIES` (comma/space separated); unset or blank → the default. */
export function trustedProxyNames(raw: string | undefined = process.env.HOLA_TRUSTED_PROXIES): string[] {
  const names = (raw ?? '').split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  return names.length ? names : [...DEFAULT_TRUSTED_PROXIES];
}

/** Canonical text of an address, or null when it is not one. `::ffff:a.b.c.d` → `a.b.c.d`. */
export function normalizeAddress(raw: string | null | undefined): string | null {
  let v = raw?.trim();
  if (!v) return null;
  // `[v6]` or `[v6]:port` (RFC 7239 style) → v6
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(v);
  if (bracketed) v = bracketed[1];
  // `a.b.c.d:port` → a.b.c.d
  const v4port = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(v);
  if (v4port) v = v4port[1];
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(v);
  if (mapped) v = mapped[1];
  const kind = isIP(v);
  if (kind === 4) return v;
  if (kind === 6) return v.toLowerCase();
  return null;
}

/** Resolve a hostname to every address it has. Throws when it has none. */
export type HostResolver = (host: string) => Promise<string[]>;

const dnsResolver: HostResolver = async (host) => (await lookup(host, { all: true })).map((a) => a.address);

/**
 * Pure: the client a forwarded chain is attributed to.
 *
 * @param peer      the TCP peer (normalized), or null when unknown
 * @param forwarded the raw `X-Forwarded-For` header
 * @param trusted   whether an address is a platform proxy
 */
export function attributeClient(peer: string | null, forwarded: string | null, trusted: (address: string) => boolean): string {
  if (!peer) return UNKNOWN_CLIENT;
  if (!trusted(peer)) return peer;
  const hops = (forwarded ?? '').split(',');
  // The nearest proxy we trust so far: if the chain runs out (no header, or only
  // proxies) or turns to garbage before naming a client, the request is
  // attributed to it — never to a value the client wrote.
  let nearest = peer;
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = normalizeAddress(hops[i]);
    if (!hop) return nearest;
    if (!trusted(hop)) return hop;
    nearest = hop;
  }
  return nearest;
}

/** Which addresses belong to platform proxies, re-resolved at most every `ttlMs`. */
export class TrustedProxies {
  private addresses = new Set<string>();
  private resolvedAt = Number.NEGATIVE_INFINITY;
  private inflight: Promise<void> | null = null;
  private warned = false;

  constructor(
    private readonly names: readonly string[] = trustedProxyNames(),
    private readonly resolve: HostResolver = dnsResolver,
    private readonly ttlMs = 10_000,
    private readonly now: () => number = Date.now,
  ) {}

  private async refresh(): Promise<void> {
    const next = new Set<string>();
    const unresolved: string[] = [];
    await Promise.all(
      this.names.map(async (name) => {
        const literal = normalizeAddress(name);
        if (literal) {
          next.add(literal);
          return;
        }
        try {
          for (const a of await this.resolve(name)) {
            const n = normalizeAddress(a);
            if (n) next.add(n);
          }
        } catch {
          unresolved.push(name);
        }
      }),
    );
    // Some names missing is normal (production has no `hola-web-dev`). NONE
    // resolving means every login is attributed to its peer — say so, once.
    if (unresolved.length === this.names.length && this.names.length && !this.warned) {
      this.warned = true;
      getLogger().warn('No trusted proxy name resolved; X-Forwarded-For is ignored and clients are attributed to their TCP peer', {
        names: [...this.names],
      });
    }
    this.addresses = next;
    this.resolvedAt = this.now();
  }

  /** The current trusted set (refreshed when stale). */
  async current(): Promise<ReadonlySet<string>> {
    if (this.now() - this.resolvedAt >= this.ttlMs) {
      this.inflight ??= this.refresh().finally(() => {
        this.inflight = null;
      });
      await this.inflight;
    }
    return this.addresses;
  }
}

const peers = new WeakMap<Request, string>();

/** Record the TCP peer of a request (the Bun.serve entry point does this). */
export function recordPeerAddress(req: Request, address: string | null | undefined): void {
  const n = normalizeAddress(address);
  if (n) peers.set(req, n);
}

/** The TCP peer recorded for a request, if any. */
export function peerAddress(req: Request): string | null {
  return peers.get(req) ?? null;
}

/** Attributes requests to clients for per-client controls (the login throttle). */
export class ClientAddressResolver {
  constructor(private readonly proxies: TrustedProxies = new TrustedProxies()) {}

  async of(req: Request): Promise<string> {
    const peer = peerAddress(req);
    if (!peer) return UNKNOWN_CLIENT;
    const trusted = await this.proxies.current();
    return attributeClient(peer, req.headers.get('x-forwarded-for'), (a) => trusted.has(a));
  }
}
