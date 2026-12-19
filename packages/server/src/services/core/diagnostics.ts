/**
 * Server-side diagnostics (spec 016, US3): what `hola doctor` and the
 * dashboard's operations overview read from `GET /api/system/diagnostics`.
 *
 * Every check is derived from something that MEASURED the thing it reports on.
 * A probe that could not run is `unknown` with the reason — never `pass`. In
 * particular `/api/system/health` (whose per-service "healthy" is hard-coded)
 * is never consulted.
 *
 * Every probe is injected so the checks are testable without Docker, Authentik
 * or a network; `createRealDiagnosticsService` wires the production sources.
 */
import {
  certificateStatus,
  CERT_FAIL_DAYS,
  CERT_WARN_DAYS,
  newRedactionContext,
  isSecretKey,
  overallStatus,
  redactDeep,
  type DeploymentListItem,
  type DiagnosticCheck,
  type DiagnosticsReport,
  type Job,
  type McpStatusResponse,
  type SystemStatus,
} from '@hola/shared';
import type { CertProbeResult } from './cert-probe';
import { mcpChecks, type McpAdapterRead } from './mcp/diagnostics';

const GIB = 1024 ** 3;
/** Disk passes at or above both of these; see contracts/api-system-diagnostics.md. */
export const DISK_WARN_FREE_BYTES = 20 * GIB;
export const DISK_WARN_FREE_RATIO = 0.1;
export const DISK_FAIL_FREE_BYTES = 5 * GIB;
export const DISK_FAIL_FREE_RATIO = 0.05;
/** The catalog refresh is bounded so one dead source cannot hang the report. */
export const CATALOG_REFRESH_TIMEOUT_MS = 15_000;
const FAILED_JOB_WINDOW_MS = 24 * 3_600_000;

const LAN_GUIDE = 'See docs/GETTING_STARTED.md#lan-only-without-a-public-ip-or-port-forwarding';

export interface BrandingStatusLike {
  state: 'applied' | 'unchanged' | 'failed' | 'pending' | 'skipped';
  reason?: string;
}

export interface DiagnosticsDeps {
  systemStatus(): Promise<SystemStatus>;
  /** `authentik` enables the auth checks; anything else omits them. */
  authMode: string;
  /** Authentik liveness over the internal URL. */
  authentikHealth?(): Promise<{ ok: boolean; status?: number; error?: string }>;
  /** Resolve the identity provider's signing keys the way token validation does. */
  oidcDiscovery?(): Promise<{ ok: boolean; error?: string }>;
  branding?(): BrandingStatusLike | undefined;
  /** Platform hostnames whose certificate is checked, e.g. `{ name: 'dashboard', host }`. */
  tlsHosts: Array<{ name: string; host: string }>;
  probeCert(host: string): Promise<CertProbeResult>;
  refreshCatalog(): Promise<Array<{ id: string; name: string; ok: boolean; error?: string }>>;
  listJobs(): Promise<Job[]>;
  listDeployments(): Promise<DeploymentListItem[]>;
  /** The bare base domain, when the platform redirects it (US6). */
  baseDomain?: string;
  /** Hosts deployments are routed at, for the root-redirect conflict check. */
  routedHosts?(): Promise<Array<{ deploymentId: string; host: string }>>;
  /** The MCP status and what the adapter probe saw (slice 05); absent where MCP is not wired. */
  mcp?(): Promise<{ status: McpStatusResponse; adapter: McpAdapterRead }>;
  now?(): Date;
  /** Secret values (from the server's env) to remove wherever a probe echoed them. */
  knownSecrets?: string[];
}

export interface DiagnosticsService {
  run(): Promise<DiagnosticsReport>;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} timed out after ${Math.round(ms / 1000)}s`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function gib(bytes: number): string {
  return `${(bytes / GIB).toFixed(1)} GiB`;
}

export function diskCheck(disk: { freeBytes: number; totalBytes: number } | undefined): DiagnosticCheck {
  if (!disk || !Number.isFinite(disk.freeBytes) || !Number.isFinite(disk.totalBytes) || disk.totalBytes <= 0) {
    return {
      id: 'disk', area: 'disk', status: 'unknown',
      summary: 'Disk usage could not be read',
      action: 'Check free space on the host with: df -h',
    };
  }
  const ratio = disk.freeBytes / disk.totalBytes;
  const evidence = `${gib(disk.freeBytes)} free of ${gib(disk.totalBytes)} (${Math.round(ratio * 100)}%)`;
  if (disk.freeBytes < DISK_FAIL_FREE_BYTES || ratio < DISK_FAIL_FREE_RATIO) {
    return {
      id: 'disk', area: 'disk', status: 'fail', summary: 'Disk is nearly full', evidence,
      action: 'Free space now (docker system prune, remove old backups) — installs and upgrades will fail.',
    };
  }
  if (disk.freeBytes < DISK_WARN_FREE_BYTES || ratio < DISK_WARN_FREE_RATIO) {
    return {
      id: 'disk', area: 'disk', status: 'warn', summary: 'Disk space is low', evidence,
      action: 'Free space (docker system prune, remove old backups) or grow the disk; Hola recommends 20 GiB free.',
    };
  }
  return { id: 'disk', area: 'disk', status: 'pass', summary: 'Enough free disk space', evidence };
}

export function tlsCheck(name: string, host: string, r: CertProbeResult): DiagnosticCheck {
  const id = `tls-${name}`;
  if (!r.ok) {
    return {
      id, area: 'tls', status: 'unknown', summary: `Certificate for ${host} could not be read`,
      evidence: r.error,
      action: `Check that Traefik is running and serves ${host} (docker compose ps traefik).`,
    };
  }
  const evidence = [
    r.daysLeft !== undefined ? `${r.daysLeft} days left` : undefined,
    r.validTo ? `expires ${r.validTo}` : undefined,
    r.issuer ? `issuer ${r.issuer}` : undefined,
  ].filter(Boolean).join(', ');
  const byDays = certificateStatus(r.daysLeft);
  if (byDays === 'fail') {
    return {
      id, area: 'tls', status: 'fail',
      summary: (r.daysLeft ?? 0) < 0 ? `Certificate for ${host} has expired` : `Certificate for ${host} expires in under ${CERT_FAIL_DAYS} days`,
      evidence,
      action: 'Check Traefik\'s ACME log (docker compose logs traefik) for the renewal error; DNS and ports 80/443 must still reach the host.',
    };
  }
  if (r.isTraefikDefault) {
    return {
      id, area: 'tls', status: 'warn', summary: `${host} is served Traefik's default self-signed certificate`, evidence,
      action: `No certificate was issued for ${host}. Check DNS and the ACME log (docker compose logs traefik). ${LAN_GUIDE}`,
    };
  }
  if (r.hostnameMismatch) {
    return {
      id, area: 'tls', status: 'warn', summary: `Certificate served for ${host} does not cover that name`, evidence,
      action: 'Check the certificate resolver configuration and that the hostname in .env matches DNS.',
    };
  }
  if (r.isStaging) {
    return {
      id, area: 'tls', status: 'warn', summary: `${host} uses a Let's Encrypt staging certificate (not trusted by browsers)`, evidence,
      action: 'Switch the ACME CA server back to production and restart Traefik.',
    };
  }
  if (byDays === 'warn') {
    return {
      id, area: 'tls', status: 'warn', summary: `Certificate for ${host} expires in under ${CERT_WARN_DAYS} days`, evidence,
      action: 'Renewal normally starts 30 days before expiry; check Traefik\'s ACME log (docker compose logs traefik).',
    };
  }
  if (byDays === 'unknown') {
    return { id, area: 'tls', status: 'unknown', summary: `Expiry of the certificate for ${host} is unknown`, evidence, action: 'Inspect it with: openssl s_client -connect <host>:443' };
  }
  return { id, area: 'tls', status: 'pass', summary: `Certificate for ${host} is valid`, evidence };
}

export class RealDiagnosticsService implements DiagnosticsService {
  constructor(private readonly deps: DiagnosticsDeps) {}

  private async mcpChecks(read: NonNullable<DiagnosticsDeps['mcp']>) {
    try {
      return mcpChecks(await read());
    } catch (e) {
      return mcpChecks({ statusError: message(e) });
    }
  }

  async run(): Promise<DiagnosticsReport> {
    const d = this.deps;
    const now = d.now ? d.now() : new Date();
    const checks: DiagnosticCheck[] = [];

    let status: SystemStatus | undefined;
    let statusError: string | undefined;
    try {
      status = await d.systemStatus();
    } catch (e) {
      statusError = message(e);
    }

    if (!status) {
      checks.push({ id: 'docker', area: 'docker', status: 'unknown', summary: 'System status could not be read', evidence: statusError, action: 'Check the server log: docker compose logs hola-server' });
    } else if (status.docker?.ok) {
      checks.push({ id: 'docker', area: 'docker', status: 'pass', summary: 'Docker daemon is reachable', evidence: status.docker.version ? `Docker ${status.docker.version}` : undefined });
    } else {
      checks.push({
        id: 'docker', area: 'docker', status: 'fail', summary: 'Docker daemon unreachable from the server',
        action: 'On the host: systemctl status docker; check the server has the Docker socket mounted.',
      });
    }
    checks.push(diskCheck(status?.disk));

    const [authChecks, tls, catalog, health, redirect] = await Promise.all([
      this.authChecks(),
      Promise.all(d.tlsHosts.map(async ({ name, host }) => {
        try {
          return tlsCheck(name, host, await d.probeCert(host));
        } catch (e) {
          return tlsCheck(name, host, { ok: false, error: message(e) });
        }
      })),
      this.catalogChecks(),
      this.healthChecks(now),
      this.redirectCheck(),
    ]);
    checks.push(...authChecks, ...tls, ...catalog, ...health);
    if (redirect) checks.push(redirect);
    if (d.mcp) checks.push(...(await this.mcpChecks(d.mcp)));

    const version = status?.version?.hola ?? 'unknown';
    checks.push({ id: 'version', area: 'health', status: 'pass', summary: `Hola ${version}`, evidence: status?.version?.compose ? `compose ${status.version.compose}` : undefined });

    // Probe errors are echoed as evidence; a URL with credentials or a token in
    // an upstream error must not reach the operator's screen or a support file.
    const redacted = redactDeep(checks, newRedactionContext(d.knownSecrets ?? []));
    return { generatedAt: now.toISOString(), version, checks: redacted, overall: overallStatus(redacted) };
  }

  private async authChecks(): Promise<DiagnosticCheck[]> {
    const d = this.deps;
    if (d.authMode !== 'authentik') return [];
    const out: DiagnosticCheck[] = [];
    if (d.authentikHealth) {
      try {
        const h = await d.authentikHealth();
        out.push(h.ok
          ? { id: 'auth-provider', area: 'auth', status: 'pass', summary: 'Authentik is live' }
          : {
              id: 'auth-provider', area: 'auth', status: 'fail', summary: 'Authentik is not healthy',
              evidence: h.status ? `HTTP ${h.status}` : h.error,
              action: 'Check: docker compose logs authentik-server authentik-worker authentik-postgresql',
            });
      } catch (e) {
        out.push({ id: 'auth-provider', area: 'auth', status: 'unknown', summary: 'Authentik health could not be checked', evidence: message(e), action: 'Check: docker compose ps authentik-server' });
      }
    }
    if (d.oidcDiscovery) {
      try {
        const r = await d.oidcDiscovery();
        out.push(r.ok
          ? { id: 'auth-oidc-discovery', area: 'auth', status: 'pass', summary: "Server can fetch the identity provider's signing keys" }
          : {
              id: 'auth-oidc-discovery', area: 'auth', status: 'fail',
              summary: "Server cannot fetch the identity provider's keys — every sign-in will be rejected",
              evidence: r.error,
              action: `If the issuer uses a certificate the server does not trust, set NODE_EXTRA_CA_CERTS. ${LAN_GUIDE}`,
            });
      } catch (e) {
        out.push({ id: 'auth-oidc-discovery', area: 'auth', status: 'unknown', summary: 'OIDC discovery could not be checked', evidence: message(e), action: LAN_GUIDE });
      }
    }
    const b = d.branding?.();
    if (b) {
      if (b.state === 'applied' || b.state === 'unchanged') {
        out.push({ id: 'auth-branding', area: 'auth', status: 'pass', summary: 'Sign-in pages are branded as Hola' });
      } else if (b.state === 'failed') {
        out.push({ id: 'auth-branding', area: 'auth', status: 'warn', summary: 'Sign-in page branding could not be applied', evidence: b.reason, action: 'Sign-in still works. Check the server log for "Authentik branding".' });
      } else {
        out.push({ id: 'auth-branding', area: 'auth', status: 'unknown', summary: `Sign-in page branding ${b.state}`, evidence: b.reason, action: 'Restart the server once Authentik is healthy.' });
      }
    }
    return out;
  }

  private async catalogChecks(): Promise<DiagnosticCheck[]> {
    try {
      const sources = await withTimeout(this.deps.refreshCatalog(), CATALOG_REFRESH_TIMEOUT_MS, 'Catalog refresh');
      if (sources.length === 0) {
        return [{ id: 'catalog', area: 'catalog', status: 'warn', summary: 'No catalog sources are configured', action: 'Add one with: hola source add <url>' }];
      }
      return sources.map(s => s.ok
        ? { id: `catalog-${s.id}`, area: 'catalog', status: 'pass', summary: `Catalog source ${s.name} refreshed` }
        : {
            id: `catalog-${s.id}`, area: 'catalog', status: 'fail', summary: `Catalog source ${s.name} could not be refreshed`,
            evidence: s.error,
            action: 'Check the source URL and the host\'s outbound network; retry with: hola refresh',
          });
    } catch (e) {
      return [{ id: 'catalog', area: 'catalog', status: 'unknown', summary: 'Catalog refresh did not complete', evidence: message(e), action: 'Retry with: hola refresh' }];
    }
  }

  private async healthChecks(now: Date): Promise<DiagnosticCheck[]> {
    const out: DiagnosticCheck[] = [];
    try {
      const since = now.getTime() - FAILED_JOB_WINDOW_MS;
      const failed = (await this.deps.listJobs())
        .filter(j => j.status === 'failed')
        .filter(j => Date.parse(j.finishedAt ?? j.startedAt) >= since)
        .sort((a, b) => Date.parse(b.finishedAt ?? b.startedAt) - Date.parse(a.finishedAt ?? a.startedAt));
      if (failed.length === 0) {
        out.push({ id: 'jobs-failed', area: 'health', status: 'pass', summary: 'No failed jobs in the last 24 hours' });
      } else {
        const newest = failed[0]!;
        out.push({
          id: 'jobs-failed', area: 'health', status: 'warn',
          summary: `${failed.length} failed job${failed.length === 1 ? '' : 's'} in the last 24 hours`,
          evidence: `newest: ${newest.id} (${newest.type}${newest.deploymentName ? `, ${newest.deploymentName}` : ''}): ${newest.error ?? 'no error recorded'}`,
          action: newest.deploymentId ? `Inspect with: hola logs ${newest.deploymentId}` : 'Inspect the job on the dashboard\'s Jobs page.',
        });
      }
    } catch (e) {
      out.push({ id: 'jobs-failed', area: 'health', status: 'unknown', summary: 'Job history could not be read', evidence: message(e), action: 'Check the server log.' });
    }
    try {
      const bad = (await this.deps.listDeployments()).filter(dep => dep.status === 'error');
      out.push(bad.length === 0
        ? { id: 'deployments-unhealthy', area: 'health', status: 'pass', summary: 'No deployments in an error state' }
        : {
            id: 'deployments-unhealthy', area: 'health', status: 'warn',
            summary: `${bad.length} deployment${bad.length === 1 ? '' : 's'} in an error state`,
            evidence: bad.map(dep => dep.name).join(', '),
            action: `Inspect with: hola logs ${bad[0]!.id}`,
          });
    } catch (e) {
      out.push({ id: 'deployments-unhealthy', area: 'health', status: 'unknown', summary: 'Deployments could not be listed', evidence: message(e), action: 'Check the server log.' });
    }
    return out;
  }

  private async redirectCheck(): Promise<DiagnosticCheck | undefined> {
    const { baseDomain, routedHosts } = this.deps;
    if (!baseDomain || !routedHosts) return undefined;
    try {
      const clash = (await routedHosts()).find(r => r.host.toLowerCase() === baseDomain.toLowerCase());
      return clash
        ? {
            id: 'root-redirect-conflict', area: 'dns', status: 'warn',
            summary: `Deployment ${clash.deploymentId} is routed at the bare base domain ${baseDomain}`,
            action: 'Move that deployment to a subdomain, or set HOLA_ROOT_REDIRECT=off.',
          }
        : { id: 'root-redirect-conflict', area: 'dns', status: 'pass', summary: `${baseDomain} redirects to the dashboard` };
    } catch (e) {
      return { id: 'root-redirect-conflict', area: 'dns', status: 'unknown', summary: 'Routes could not be read', evidence: message(e) };
    }
  }
}

/** Test/development stand-in: nothing is measured, so everything is `unknown`. */
export class MockDiagnosticsService implements DiagnosticsService {
  async run(): Promise<DiagnosticsReport> {
    const checks: DiagnosticCheck[] = (['docker', 'disk'] as const).map(id => ({
      id, area: id, status: 'unknown' as const, summary: 'mock', action: 'mock diagnostics: nothing was measured',
    }));
    return { generatedAt: new Date().toISOString(), version: 'mock', checks, overall: overallStatus(checks) };
  }
}

/** Traefik's service name on the stack's default network. */
export const TRAEFIK_CONNECT_HOST = 'traefik';

export interface RealDiagnosticsSources {
  systemMonitoring: { getSystemStatus(): Promise<SystemStatus> };
  catalog: { refresh(force?: boolean): Promise<Array<{ id: string; name: string; ok: boolean; error?: string }>> };
  jobs: { listJobs(): Promise<Job[]> };
  deployments: { listDeployments(req: { page?: number; limit?: number; status?: 'all' }): Promise<{ items: DeploymentListItem[] }> };
  branding?: () => BrandingStatusLike | undefined;
  routedHosts?: () => Promise<Array<{ deploymentId: string; host: string }>>;
  /** MCP status and adapter probe (slice 05). */
  mcp?: DiagnosticsDeps['mcp'];
}

/** Wire the production probes. Hostnames come from the same env the stack routes by. */
export function createRealDiagnosticsService(
  src: RealDiagnosticsSources,
  opts: {
    env?: NodeJS.ProcessEnv;
    authMode: string;
    authentikUrl?: string;
    oidcIssuer?: () => string | undefined;
    rootRedirect?: boolean;
    fetchImpl?: typeof fetch;
  },
): RealDiagnosticsService {
  const env = opts.env ?? process.env;
  const doFetch = opts.fetchImpl ?? fetch;
  const tlsHosts: Array<{ name: string; host: string }> = [];
  const dashboard = env.HOLA_DOMAIN?.trim();
  if (dashboard) tlsHosts.push({ name: 'dashboard', host: dashboard });
  const authHost = env.HOLA_AUTHENTIK_DOMAIN?.trim();
  if (opts.authMode === 'authentik' && authHost && authHost !== dashboard) tlsHosts.push({ name: 'auth', host: authHost });
  const base = env.HOLA_BASE_DOMAIN?.trim();
  const redirectBase = opts.rootRedirect && base && base !== dashboard ? base : undefined;
  if (redirectBase) tlsHosts.push({ name: 'base', host: redirectBase });

  return new RealDiagnosticsService({
    systemStatus: () => src.systemMonitoring.getSystemStatus(),
    authMode: opts.authMode,
    authentikHealth: opts.authentikUrl
      ? async () => {
          const res = await doFetch(`${opts.authentikUrl}/-/health/live/`, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
          return { ok: res.status >= 200 && res.status < 300, status: res.status };
        }
      : undefined,
    oidcDiscovery: opts.oidcIssuer
      ? async () => {
          const issuer = opts.oidcIssuer?.();
          if (!issuer) return { ok: false, error: 'the dashboard OIDC client is not provisioned yet' };
          try {
            const { fetchJwksUri } = await import('../auth/oidc-discovery');
            const { jwksUri } = await fetchJwksUri(issuer, {
              internalUrl: opts.authentikUrl,
              selfProvisioned: !env.HOLA_OIDC_ISSUER,
              fetchImpl: doFetch,
              timeoutMs: 5000,
            });
            const keys = await doFetch(jwksUri, { signal: AbortSignal.timeout(5000) });
            return keys.ok ? { ok: true } : { ok: false, error: `HTTP ${keys.status} ${jwksUri}` };
          } catch (e) {
            return { ok: false, error: message(e) };
          }
        }
      : undefined,
    branding: src.branding,
    tlsHosts,
    probeCert: async host => {
      const { probeCertificate } = await import('./cert-probe');
      return probeCertificate({ host, connectHost: TRAEFIK_CONNECT_HOST, port: 443, timeoutMs: 5000 });
    },
    refreshCatalog: () => src.catalog.refresh(true),
    listJobs: () => src.jobs.listJobs(),
    listDeployments: async () => (await src.deployments.listDeployments({ page: 1, limit: 1000, status: 'all' })).items,
    baseDomain: redirectBase,
    routedHosts: redirectBase ? src.routedHosts : undefined,
    mcp: src.mcp,
    knownSecrets: Object.entries(env).filter(([k, v]) => isSecretKey(k) && typeof v === 'string' && v.length > 0).map(([, v]) => v as string),
  });
}
