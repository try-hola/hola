/**
 * Read the certificate Traefik serves for a host (spec 016, US3).
 *
 * Connects to `connectHost:port` (inside the stack: `traefik:443`) with the
 * platform hostname as SNI, so it sees exactly the certificate a browser would
 * get, without depending on DNS. Verification is off on purpose: the point is
 * to READ the certificate — including Traefik's self-signed default and an
 * expired one — and report on it, never to trust it.
 */
import { connect as tlsConnect, type PeerCertificate, type TLSSocket } from 'tls';

export interface CertProbeResult {
  ok: boolean;
  validTo?: string;
  daysLeft?: number;
  issuer?: string;
  subjectCN?: string;
  /** Traefik's built-in self-signed certificate: no real certificate was issued for this host. */
  isTraefikDefault?: boolean;
  /** Let's Encrypt staging: browsers do not trust it. */
  isStaging?: boolean;
  /** The certificate does not cover the host it was served for. */
  hostnameMismatch?: boolean;
  error?: string;
}

export type TlsConnect = (
  opts: { host: string; port: number; servername: string; rejectUnauthorized: false; timeout?: number },
  onSecure: () => void,
) => TLSSocket;

export interface ProbeOptions {
  host: string;
  connectHost?: string;
  port?: number;
  timeoutMs?: number;
  now?: () => Date;
  connect?: TlsConnect;
}

const DAY_MS = 86_400_000;

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/** Does `pattern` (a cert name, maybe `*.x`) cover `host`? Single-label wildcard only. */
export function certNameMatches(pattern: string, host: string): boolean {
  const p = pattern.toLowerCase();
  const h = host.toLowerCase();
  if (p === h) return true;
  if (p.startsWith('*.')) {
    const rest = p.slice(2);
    const dot = h.indexOf('.');
    return dot > 0 && h.slice(dot + 1) === rest;
  }
  return false;
}

export function describeCertificate(cert: PeerCertificate, host: string, now: Date): CertProbeResult {
  if (!cert || !cert.valid_to) return { ok: false, error: 'no certificate was presented' };
  const validTo = new Date(cert.valid_to);
  const daysLeft = Math.floor((validTo.getTime() - now.getTime()) / DAY_MS);
  const subjectCN = first(cert.subject?.CN);
  const issuerCN = first(cert.issuer?.CN);
  const issuerO = first(cert.issuer?.O);
  const issuer = [issuerO, issuerCN].filter(Boolean).join(' / ') || undefined;
  const names = (cert.subjectaltname ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.startsWith('DNS:'))
    .map((s) => s.slice(4));
  if (subjectCN && !names.length) names.push(subjectCN);
  const isTraefikDefault = /TRAEFIK DEFAULT CERT/i.test(`${subjectCN ?? ''} ${issuerCN ?? ''}`);
  const isStaging = /\(STAGING\)|staging/i.test(`${issuerO ?? ''} ${issuerCN ?? ''}`);
  return {
    ok: true,
    validTo: validTo.toISOString(),
    daysLeft,
    issuer,
    subjectCN,
    isTraefikDefault,
    isStaging,
    hostnameMismatch: !names.some((n) => certNameMatches(n, host)),
  };
}

export async function probeCertificate(opts: ProbeOptions): Promise<CertProbeResult> {
  const connect: TlsConnect = opts.connect ?? ((o, cb) => tlsConnect(o, cb));
  const timeoutMs = opts.timeoutMs ?? 5000;
  const now = (opts.now ?? (() => new Date()))();
  return new Promise<CertProbeResult>((resolve) => {
    let settled = false;
    let socket: TLSSocket | undefined;
    const done = (r: CertProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket?.destroy();
      } catch {
        // ignore
      }
      resolve(r);
    };
    const timer = setTimeout(() => done({ ok: false, error: `no TLS answer within ${timeoutMs} ms` }), timeoutMs);
    try {
      socket = connect(
        {
          host: opts.connectHost ?? opts.host,
          port: opts.port ?? 443,
          servername: opts.host,
          rejectUnauthorized: false,
          timeout: timeoutMs,
        },
        () => done(describeCertificate(socket!.getPeerCertificate(), opts.host, now)),
      );
      socket.on('error', (e: Error) => done({ ok: false, error: e.message }));
    } catch (e) {
      done({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  });
}
