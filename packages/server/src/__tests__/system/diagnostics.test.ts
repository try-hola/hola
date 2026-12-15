import { describe, expect, it } from 'bun:test';
import type { DeploymentListItem, Job, SystemStatus } from '@hola/shared';
import {
  CATALOG_REFRESH_TIMEOUT_MS,
  MockDiagnosticsService,
  RealDiagnosticsService,
  diskCheck,
  tlsCheck,
  type DiagnosticsDeps,
} from '../../services/core/diagnostics';

const GIB = 1024 ** 3;
const NOW = new Date('2026-12-15T12:00:00Z');

function status(over: Partial<SystemStatus> = {}): SystemStatus {
  return {
    docker: { ok: true, version: '27.3.1' },
    disk: { freeBytes: 100 * GIB, totalBytes: 200 * GIB },
    version: { hola: '0.9.0', compose: '2.29' },
    ...over,
  } as SystemStatus;
}

function deps(over: Partial<DiagnosticsDeps> = {}): DiagnosticsDeps {
  return {
    systemStatus: async () => status(),
    authMode: 'authentik',
    authentikHealth: async () => ({ ok: true, status: 200 }),
    oidcDiscovery: async () => ({ ok: true }),
    tlsHosts: [{ name: 'dashboard', host: 'hola.example.com' }],
    probeCert: async () => ({ ok: true, daysLeft: 60, validTo: '2027-02-13', issuer: "Let's Encrypt R11" }),
    refreshCatalog: async () => [{ id: 'hola', name: 'Hola apps', ok: true }],
    listJobs: async () => [],
    listDeployments: async () => [],
    now: () => NOW,
    ...over,
  };
}

const byId = (r: { checks: Array<{ id: string }> }, id: string) => r.checks.find(c => c.id === id) as
  { id: string; status: string; summary: string; evidence?: string; action?: string } | undefined;

describe('RealDiagnosticsService', () => {
  it('reports pass everywhere on a healthy stack', async () => {
    const r = await new RealDiagnosticsService(deps()).run();
    expect(r.overall).toBe('pass');
    expect(r.version).toBe('0.9.0');
    expect(r.generatedAt).toBe(NOW.toISOString());
    for (const id of ['docker', 'disk', 'auth-provider', 'auth-oidc-discovery', 'tls-dashboard', 'catalog-hola', 'jobs-failed', 'deployments-unhealthy', 'version']) {
      expect(byId(r, id)?.status).toBe('pass');
    }
  });

  it('fails docker when the daemon is unreachable, with an action', async () => {
    const r = await new RealDiagnosticsService(deps({ systemStatus: async () => status({ docker: { ok: false } as SystemStatus['docker'] }) })).run();
    expect(byId(r, 'docker')?.status).toBe('fail');
    expect(byId(r, 'docker')?.action).toContain('systemctl status docker');
    expect(r.overall).toBe('fail');
  });

  it('reports unknown (not pass) when system status cannot be read', async () => {
    const r = await new RealDiagnosticsService(deps({ systemStatus: async () => { throw new Error('boom'); } })).run();
    expect(byId(r, 'docker')?.status).toBe('unknown');
    expect(byId(r, 'disk')?.status).toBe('unknown');
  });

  it('applies the disk thresholds', () => {
    expect(diskCheck({ freeBytes: 30 * GIB, totalBytes: 100 * GIB }).status).toBe('pass');
    expect(diskCheck({ freeBytes: 15 * GIB, totalBytes: 100 * GIB }).status).toBe('warn');
    expect(diskCheck({ freeBytes: 50 * GIB, totalBytes: 800 * GIB }).status).toBe('warn'); // 6.25% < 10%
    expect(diskCheck({ freeBytes: 4 * GIB, totalBytes: 50 * GIB }).status).toBe('fail');
    expect(diskCheck({ freeBytes: 30 * GIB, totalBytes: 700 * GIB }).status).toBe('fail');
    expect(diskCheck(undefined).status).toBe('unknown');
    const warn = diskCheck({ freeBytes: 15 * GIB, totalBytes: 100 * GIB });
    expect(warn.action).toBeTruthy();
    expect(warn.evidence).toContain('15.0 GiB free');
  });

  it('fails auth-provider when Authentik is unreachable', async () => {
    const r = await new RealDiagnosticsService(deps({ authentikHealth: async () => ({ ok: false, error: 'ECONNREFUSED' }) })).run();
    expect(byId(r, 'auth-provider')?.status).toBe('fail');
    expect(byId(r, 'auth-provider')?.evidence).toBe('ECONNREFUSED');
  });

  it('fails OIDC discovery with the LAN guide as the action', async () => {
    const r = await new RealDiagnosticsService(deps({ oidcDiscovery: async () => ({ ok: false, error: 'self-signed certificate' }) })).run();
    const c = byId(r, 'auth-oidc-discovery');
    expect(c?.status).toBe('fail');
    expect(c?.action).toContain('NODE_EXTRA_CA_CERTS');
    expect(c?.action).toContain('GETTING_STARTED');
  });

  it('omits auth checks when SSO is off', async () => {
    const r = await new RealDiagnosticsService(deps({ authMode: 'none' })).run();
    expect(r.checks.some(c => c.id.startsWith('auth-'))).toBe(false);
  });

  it('reports branding state honestly', async () => {
    const failed = await new RealDiagnosticsService(deps({ branding: () => ({ state: 'failed', reason: 'HTTP 403' }) })).run();
    expect(byId(failed, 'auth-branding')?.status).toBe('warn');
    const pending = await new RealDiagnosticsService(deps({ branding: () => ({ state: 'pending' }) })).run();
    expect(byId(pending, 'auth-branding')?.status).toBe('unknown');
  });

  it('classifies certificates: expired fails, 18 days warns, unreadable is unknown', async () => {
    expect(tlsCheck('dashboard', 'h', { ok: true, daysLeft: -2 }).status).toBe('fail');
    expect(tlsCheck('dashboard', 'h', { ok: true, daysLeft: -2 }).summary).toContain('expired');
    expect(tlsCheck('dashboard', 'h', { ok: true, daysLeft: 5 }).status).toBe('fail');
    expect(tlsCheck('dashboard', 'h', { ok: true, daysLeft: 18 }).status).toBe('warn');
    expect(tlsCheck('dashboard', 'h', { ok: false, error: 'ECONNREFUSED' }).status).toBe('unknown');
    expect(tlsCheck('dashboard', 'h', { ok: true, daysLeft: 300, isTraefikDefault: true }).status).toBe('warn');
    expect(tlsCheck('dashboard', 'h', { ok: true, daysLeft: 80, isStaging: true }).status).toBe('warn');
    expect(tlsCheck('dashboard', 'h', { ok: true, daysLeft: 80, hostnameMismatch: true }).status).toBe('warn');
    const r = await new RealDiagnosticsService(deps({ probeCert: async () => { throw new Error('socket hang up'); } })).run();
    expect(byId(r, 'tls-dashboard')?.status).toBe('unknown');
  });

  it('fails a catalog source that errors and times out a hung refresh', async () => {
    const r = await new RealDiagnosticsService(deps({
      refreshCatalog: async () => [{ id: 'hola', name: 'Hola apps', ok: false, error: 'HTTP 503' }],
    })).run();
    expect(byId(r, 'catalog-hola')?.status).toBe('fail');
    expect(byId(r, 'catalog-hola')?.action).toContain('hola refresh');
    expect(CATALOG_REFRESH_TIMEOUT_MS).toBe(15_000);
  });

  it('warns about failed jobs in the last 24 hours, naming the newest', async () => {
    const jobs: Job[] = [
      { id: 'job-old', type: 'install', status: 'failed', startedAt: '2026-12-10T00:00:00Z', finishedAt: '2026-12-10T00:01:00Z', error: 'old' },
      { id: 'job-a', type: 'install', status: 'failed', startedAt: '2026-12-15T09:00:00Z', finishedAt: '2026-12-15T09:01:00Z', deploymentId: 'dep-1', deploymentName: 'gitea', error: 'pull failed' },
      { id: 'job-b', type: 'upgrade', status: 'failed', startedAt: '2026-12-15T10:00:00Z', finishedAt: '2026-12-15T10:01:00Z', deploymentId: 'dep-2', error: 'health timeout' },
      { id: 'job-ok', type: 'install', status: 'completed', startedAt: '2026-12-15T11:00:00Z' },
    ] as Job[];
    const r = await new RealDiagnosticsService(deps({ listJobs: async () => jobs })).run();
    const c = byId(r, 'jobs-failed');
    expect(c?.status).toBe('warn');
    expect(c?.summary).toContain('2 failed jobs');
    expect(c?.evidence).toContain('job-b');
    expect(c?.action).toBe('Inspect with: hola logs dep-2');
  });

  it('warns about deployments in an error state', async () => {
    const deployments = [
      { id: 'dep-1', name: 'gitea', status: 'error' },
      { id: 'dep-2', name: 'wiki', status: 'running' },
    ] as DeploymentListItem[];
    const r = await new RealDiagnosticsService(deps({ listDeployments: async () => deployments })).run();
    expect(byId(r, 'deployments-unhealthy')?.status).toBe('warn');
    expect(byId(r, 'deployments-unhealthy')?.evidence).toBe('gitea');
  });

  it('warns when a deployment is routed at the bare base domain', async () => {
    const r = await new RealDiagnosticsService(deps({
      baseDomain: 'example.com',
      routedHosts: async () => [{ deploymentId: 'dep-1', host: 'Example.com' }],
    })).run();
    expect(byId(r, 'root-redirect-conflict')?.status).toBe('warn');
  });

  it('removes known secret values (from the server env) wherever a probe echoed them', async () => {
    const r = await new RealDiagnosticsService(deps({
      knownSecrets: ['akbt-71c0ffee-2b4d-4c9e'],
      refreshCatalog: async () => [{ id: 'hola', name: 'Hola apps', ok: false, error: 'bootstrap akbt-71c0ffee-2b4d-4c9e rejected' }],
    })).run();
    expect(JSON.stringify(r)).not.toContain('akbt-71c0ffee-2b4d-4c9e');
  });

  it('never includes a secret value the probes saw', async () => {
    const secret = 's3cretPassw0rdValue';
    const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhZG1pbiJ9.c2lnbmF0dXJlLXZhbHVl';
    const r = await new RealDiagnosticsService(deps({
      oidcDiscovery: async () => ({ ok: false, error: `fetch https://admin:${secret}@auth.example.com failed; Authorization: Bearer ${jwt}` }),
      refreshCatalog: async () => [{ id: 'hola', name: 'Hola apps', ok: false, error: `GET https://x.example/index.json?token=${secret} 401` }],
    })).run();
    const text = JSON.stringify(r);
    expect(text).not.toContain(secret);
    expect(text).not.toContain(jwt);
    expect(text).toContain('[REDACTED');
  });
});

describe('MockDiagnosticsService', () => {
  it('reports unknown, never pass', async () => {
    const r = await new MockDiagnosticsService().run();
    expect(r.overall).toBe('unknown');
    expect(r.checks.every(c => c.status === 'unknown')).toBe(true);
  });
});
