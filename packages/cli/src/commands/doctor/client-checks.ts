// Checks `hola doctor` runs from the operator's machine (spec 016, US3):
// is the CLI configured, does the API host resolve, is the API reachable over
// a certificate this machine trusts, is the token accepted. And, with --host,
// the same host requirements bootstrap checks, read over SSH.
//
// Pure where possible; every I/O edge is injected so the classification of
// each failure (and its action) is unit-tested without a network.

import type { DiagnosticCheck, DiagnosticStatus } from '@hola/shared';
import type { CheckResult } from '../../install/checks';
import { connectionHint, credentialSource, type CredentialSource } from '../../lib/saved-credentials';

export const LAN_GUIDE = 'See docs/GETTING_STARTED.md#lan-only-install-trusted-tls-without-a-public-ip';

const TLS_ERROR_RE = /certificate|self[- ]signed|UNABLE_TO_VERIFY|CERT_|DEPTH_ZERO|unable to get local issuer|SSL|TLS/i;

export interface ClientCheckDeps {
  env: NodeJS.ProcessEnv;
  source?: CredentialSource;
  /** Resolve a hostname to addresses; throws with a `code` like ENOTFOUND. */
  lookup(host: string): Promise<string[]>;
  /** Unauthenticated reachability: the server's public status route. */
  ping(): Promise<{ ok: boolean; status?: number }>;
}

function errText(e: unknown): string {
  const code = (e as { code?: string })?.code;
  const msg = e instanceof Error ? e.message : String(e);
  const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
  return [code, msg, cause?.code, cause?.message].filter(Boolean).join(' ');
}

export function apiUrl(env: NodeJS.ProcessEnv): string | undefined {
  const v = env.HOLA_API_URL?.trim();
  return v || undefined;
}

/** CLI configuration: where the URL/token come from. Never prints the token. */
export function configCheck(env: NodeJS.ProcessEnv, source: CredentialSource): DiagnosticCheck {
  const url = apiUrl(env);
  if (!url) {
    return {
      id: 'cli-config', area: 'cli', status: 'fail', summary: 'HOLA_API_URL is not set and no single saved credentials file was found',
      action: connectionHint({ env }).replace(/^Hint: /, ''),
    };
  }
  const from = source.kind === 'saved-file' ? `saved file ${source.path}` : 'environment';
  if (source.kind === 'saved-file' && source.worldReadable) {
    return {
      id: 'cli-config', area: 'cli', status: 'warn', summary: `Using ${url} from ${from}`,
      evidence: 'the credentials file is readable by other users',
      action: `chmod 600 ${source.path}`,
    };
  }
  if (!env.HOLA_TOKEN?.trim()) {
    return { id: 'cli-config', area: 'cli', status: 'warn', summary: `Using ${url} from ${from}, without a token`, action: 'Set HOLA_TOKEN, or fetch it with: hola credentials --host <user@host>' };
  }
  return { id: 'cli-config', area: 'cli', status: 'pass', summary: `Using ${url} from ${from}` };
}

export async function dnsCheck(env: NodeJS.ProcessEnv, lookup: ClientCheckDeps['lookup']): Promise<DiagnosticCheck | undefined> {
  const url = apiUrl(env);
  if (!url) return undefined;
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return { id: 'cli-dns', area: 'dns', status: 'fail', summary: `HOLA_API_URL is not a valid URL: ${url}`, action: 'Set it to the dashboard origin, e.g. https://hola.example.com' };
  }
  if (/^[\d.]+$/.test(host) || host.includes(':') || host === 'localhost') {
    return { id: 'cli-dns', area: 'dns', status: 'pass', summary: `${host} needs no DNS lookup` };
  }
  try {
    const addrs = await lookup(host);
    return { id: 'cli-dns', area: 'dns', status: 'pass', summary: `${host} resolves`, evidence: addrs.join(', ') };
  } catch (e) {
    return {
      id: 'cli-dns', area: 'dns', status: 'fail', summary: `${host} does not resolve from this machine`, evidence: errText(e),
      action: `Create an A record for ${host} pointing at the host's IP (or, on a LAN, an entry in your local DNS). ${LAN_GUIDE}`,
    };
  }
}

export async function reachabilityCheck(env: NodeJS.ProcessEnv, ping: ClientCheckDeps['ping']): Promise<DiagnosticCheck | undefined> {
  const url = apiUrl(env);
  if (!url) return undefined;
  try {
    const r = await ping();
    if (r.ok) return { id: 'cli-api', area: 'tls', status: 'pass', summary: `${url} is reachable over a trusted connection` };
    return {
      id: 'cli-api', area: 'health', status: 'fail', summary: `${url} answered HTTP ${r.status ?? '?'}`,
      action: 'Check the server on the host: docker compose ps; docker compose logs server',
    };
  } catch (e) {
    const text = errText(e);
    if (TLS_ERROR_RE.test(text)) {
      return {
        id: 'cli-api', area: 'tls', status: 'fail', summary: `This machine does not trust the certificate served for ${url}`, evidence: text,
        action: `Wait for the certificate to be issued (check DNS and ports 80/443), or trust your LAN CA here. ${LAN_GUIDE}`,
      };
    }
    return {
      id: 'cli-api', area: 'health', status: 'fail', summary: `${url} is not reachable`, evidence: text,
      action: 'Check the host is up, ports 443 (and 80) are open, and the stack is running: hola doctor --host <user@host>',
    };
  }
}

/** The server's report could not be fetched: say why, as one check. */
export function serverReportFailure(err: unknown): DiagnosticCheck {
  const status = (err as { status?: number })?.status;
  if (status === 401) {
    return { id: 'cli-auth', area: 'auth', status: 'fail', summary: 'The API rejected the token', action: 'Fetch a fresh one with: hola credentials --host <user@host>' };
  }
  if (status === 403) {
    return { id: 'cli-auth', area: 'auth', status: 'fail', summary: 'The token is valid but is not an administrator token (server diagnostics need manage:system)', action: 'Use the admin API key from: hola credentials --host <user@host>' };
  }
  if (status === 404) {
    return { id: 'cli-auth', area: 'health', status: 'unknown', summary: 'This server has no diagnostics endpoint (older than the CLI)', action: 'Update the host: hola update --host <user@host>' };
  }
  return { id: 'server-report', area: 'health', status: 'unknown', summary: 'Server diagnostics could not be fetched', evidence: errText(err), action: 'See the checks above; fix reachability first.' };
}

export async function clientChecks(deps: ClientCheckDeps): Promise<DiagnosticCheck[]> {
  const source = deps.source ?? credentialSource();
  const checks: DiagnosticCheck[] = [configCheck(deps.env, source)];
  const dns = await dnsCheck(deps.env, deps.lookup);
  if (dns) checks.push(dns);
  // Reaching the API is pointless when its name does not resolve.
  if (dns?.status !== 'fail') {
    const api = await reachabilityCheck(deps.env, deps.ping);
    if (api) checks.push(api);
  }
  return checks;
}

const AREA_BY_NAME: Record<string, DiagnosticCheck['area']> = {
  Memory: 'host', 'Disk space': 'disk', 'CPU architecture': 'host', 'Port 80': 'host', 'Port 443': 'host',
  'Docker + Compose v2': 'docker', 'Docker permission': 'docker',
};

/** Map the bootstrap preflight's results onto diagnostics checks. */
export function hostChecksFrom(results: CheckResult[], host: string): DiagnosticCheck[] {
  return results.map((r) => ({
    id: `host-${r.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`,
    area: AREA_BY_NAME[r.name] ?? 'host',
    status: r.status as DiagnosticStatus,
    summary: `${host}: ${r.name}${r.detail ? ` — ${r.detail}` : ''}`,
    ...(r.status !== 'pass' && r.action ? { action: r.action } : {}),
  }));
}
