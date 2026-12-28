// `hola doctor` (spec 016, US3): deliberate broken DNS / TLS / disk / auth /
// catalog, redaction of everything printed and exported, and the export's
// review-then-confirm rules.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, lstatSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { HolaApiError, type HolaSdk } from '@hola/sdk';
import type { DiagnosticsReport, McpStatusResponse } from '@hola/shared';

import { configCheck, dnsCheck, reachabilityCheck, serverReportFailure } from '../commands/doctor/client-checks';
import { doctorHostProbe, parseDotenv, runDoctor, stackCheck } from '../commands/doctor/doctor';
import { buildSupportBundle } from '../commands/doctor/export';
import type { Runner } from '../lib/runner';
import type { Prompter } from '../install/prompter';
import { FIXTURE_CONFIG, FIXTURE_TEXT, PLANTED } from './fixtures/redaction-fixture';

const ENV = { HOLA_API_URL: 'https://apps.example.test', HOLA_TOKEN: PLANTED.apiKey };

function serverReport(over: Partial<DiagnosticsReport> = {}): DiagnosticsReport {
  return {
    generatedAt: '2026-12-15T00:00:00.000Z',
    version: '0.11.0',
    overall: 'pass',
    checks: [
      { id: 'docker', area: 'docker', status: 'pass', summary: 'Docker daemon is reachable' },
      { id: 'disk', area: 'disk', status: 'pass', summary: 'Enough free disk space' },
    ],
    ...over,
  };
}

function sdkWith(
  opts: {
    status?: () => Promise<unknown>;
    diagnostics?: () => Promise<unknown>;
    jobs?: unknown[];
    mcpStatus?: () => Promise<unknown>;
  } = {},
) {
  return {
    system: {
      status: vi.fn(opts.status ?? (async () => ({}))),
      diagnostics: vi.fn(opts.diagnostics ?? (async () => serverReport())),
    },
    jobs: { list: vi.fn(async () => ({ items: opts.jobs ?? [], page: 1, limit: 20, total: 0 })) },
    mcp: {
      status: vi.fn(
        opts.mcpStatus ??
          (async () => {
            throw new Error('mcp status not planted');
          }),
      ),
    },
  } as unknown as HolaSdk;
}

const okLookup = async () => ['203.0.113.10'];
const yesPrompter: Prompter = { prompt: vi.fn(async () => 'true') } as unknown as Prompter;
const noPrompter: Prompter = { prompt: vi.fn(async () => 'false') } as unknown as Prompter;

describe('hola doctor', () => {
  let out: string[];
  let err: string[];
  beforeEach(() => {
    process.exitCode = 0;
    out = [];
    err = [];
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = 0;
  });
  const io = () => ({ out: (l: string) => out.push(l), err: (l: string) => err.push(l) });

  it('merges client and server checks; exit 0 when nothing fails', async () => {
    const r = await runDoctor({}, { sdk: sdkWith(), env: ENV, lookup: okLookup, ...io() });
    expect(r?.checks.map((c) => c.id)).toEqual(['cli-version', 'cli-config', 'cli-dns', 'cli-api', 'docker', 'disk']);
    expect(r?.overall).toBe('pass');
    expect(process.exitCode).toBe(0);
    expect(out.join('\n')).toContain('Overall: PASS');
  });

  it('broken DNS: fails with an A-record action and skips the API call', async () => {
    const sdk = sdkWith();
    const lookup = async () => {
      throw Object.assign(new Error('getaddrinfo ENOTFOUND apps.example.test'), { code: 'ENOTFOUND' });
    };
    const r = await runDoctor({}, { sdk, env: ENV, lookup, ...io() });
    const dns = r!.checks.find((c) => c.id === 'cli-dns')!;
    expect(dns.status).toBe('fail');
    expect(dns.action).toContain('A record for apps.example.test');
    expect(sdk.system.status).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('broken TLS: an untrusted certificate fails with the LAN guide', async () => {
    const sdk = sdkWith({
      status: async () => {
        throw Object.assign(new TypeError('fetch failed'), {
          cause: { code: 'DEPTH_ZERO_SELF_SIGNED_CERT', message: 'self-signed certificate' },
        });
      },
    });
    const r = await runDoctor({}, { sdk, env: ENV, lookup: okLookup, ...io() });
    const api = r!.checks.find((c) => c.id === 'cli-api')!;
    expect(api.status).toBe('fail');
    expect(api.area).toBe('tls');
    expect(api.action).toContain('GETTING_STARTED');
    expect(sdk.system.diagnostics).not.toHaveBeenCalled();
  });

  it('server failures (disk, auth, catalog) come through with their actions', async () => {
    const sdk = sdkWith({
      diagnostics: async () =>
        serverReport({
          overall: 'fail',
          checks: [
            {
              id: 'disk',
              area: 'disk',
              status: 'fail',
              summary: 'Disk is nearly full',
              evidence: '3.0 GiB free',
              action: 'Free space now',
            },
            {
              id: 'auth-oidc-discovery',
              area: 'auth',
              status: 'fail',
              summary: "Server cannot fetch the identity provider's keys",
              action: 'NODE_EXTRA_CA_CERTS',
            },
            {
              id: 'catalog-hola',
              area: 'catalog',
              status: 'fail',
              summary: 'Catalog source Hola could not be refreshed',
              evidence: 'HTTP 503',
              action: 'hola refresh',
            },
          ],
        }),
    });
    const r = await runDoctor({}, { sdk, env: ENV, lookup: okLookup, ...io() });
    expect(r!.overall).toBe('fail');
    const text = out.join('\n');
    expect(text).toContain('FAIL');
    expect(text).toContain('→ Free space now');
    expect(text).toContain('→ hola refresh');
    expect(process.exitCode).toBe(1);
  });

  it('a rejected token is an auth failure with the credentials command', async () => {
    const sdk = sdkWith({
      diagnostics: async () => {
        throw new HolaApiError('Unauthorized', 401);
      },
    });
    const r = await runDoctor({}, { sdk, env: ENV, lookup: okLookup, ...io() });
    expect(r!.checks.find((c) => c.id === 'cli-auth')?.action).toContain('hola credentials --host');
    expect(serverReportFailure(new HolaApiError('Forbidden', 403)).summary).toContain('not an administrator token');
  });

  it('never prints the token or any secret the server echoed', async () => {
    const sdk = sdkWith({
      diagnostics: async () =>
        serverReport({
          checks: [{ id: 'jobs-failed', area: 'health', status: 'warn', summary: 'failed', evidence: FIXTURE_TEXT }],
        }),
    });
    await runDoctor({ json: true }, { sdk, env: ENV, lookup: okLookup, ...io() });
    const text = out.join('\n');
    // Without the host's config only the token in use is a KNOWN value; every
    // other planted secret in the text must be caught by its shape. (The three
    // shape-less ones are covered by --export with the config, below.)
    const shapeless = new Set<string>([PLANTED.bootstrapToken, PLANTED.dashboardPassword, PLANTED.cfToken]);
    for (const v of Object.values(PLANTED)) if (!shapeless.has(v)) expect(text).not.toContain(v);
    expect(text).toContain('gitea-ab12cd34'); // non-secret context survives
  });

  describe('--host', () => {
    const probeOut = [
      'docker=ok',
      'curl=ok',
      'tar=ok',
      'compose=ok',
      'dockerperm=ok',
      'install=present',
      `mem_kb=${8 * 1024 * 1024}`,
      `disk_kb=${3 * 1024 * 1024}`,
      'arch=x86_64',
      'os=ubuntu-24.04',
      'port80=busy',
      'port443=busy',
      'ip=203.0.113.10',
      'svc server running',
      'svc traefik running',
      'svc authentik-server exited',
      'svc traefik-init exited',
    ].join('\n');
    const runner = (env = 'HOLA_AUTH_MODE=authentik\nHOLA_API_KEY=' + PLANTED.apiKey + '\n'): Runner =>
      ({
        ssh: vi.fn(async (_h: string, cmd: string) =>
          cmd.startsWith('cat ') ? { code: 0, stdout: env, stderr: '' } : { code: 0, stdout: probeOut, stderr: '' },
        ),
        local: vi.fn(),
      }) as unknown as Runner;

    it('reports host disk and stopped containers with actions', async () => {
      const r = await runDoctor(
        { host: 'admin@h' },
        { sdk: sdkWith(), env: ENV, lookup: okLookup, runner: runner(), ...io() },
      );
      const disk = r!.checks.find((c) => c.id === 'host-disk-space')!;
      expect(disk.status).toBe('fail');
      expect(disk.action).toBeTruthy();
      const stack = r!.checks.find((c) => c.id === 'host-stack')!;
      expect(stack.status).toBe('fail');
      expect(stack.evidence).toBe('authentik-server=exited');
      // Ports held by the existing install are not a problem.
      expect(r!.checks.some((c) => c.id.startsWith('host-port'))).toBe(false);
    });

    it('never prints a host secret the server echoed, whatever its key is called', async () => {
      const pgPass = 'pg-pass-value-0f9e8d7c';
      const sdk = sdkWith({
        diagnostics: async () =>
          serverReport({
            checks: [
              {
                id: 'auth-provider',
                area: 'auth',
                status: 'fail',
                summary: 'Authentik is not healthy',
                evidence: `db auth failed for ${pgPass}`,
              },
            ],
          }),
      });
      await runDoctor(
        { host: 'admin@h', json: true },
        {
          sdk,
          env: ENV,
          lookup: okLookup,
          runner: runner(`HOLA_AUTH_MODE=authentik\nAUTHENTIK_PG_PASS=${pgPass}\n`),
          ...io(),
        },
      );
      expect(out.join('\n')).not.toContain(pgPass);
      expect(out.join('\n')).toContain('[REDACTED:value]');
    });

    it('unreachable SSH is one failing check', async () => {
      const dead = {
        ssh: vi.fn(async () => ({
          code: 255,
          stdout: '',
          stderr: 'ssh: connect to host h port 22: Connection refused',
        })),
        local: vi.fn(),
      } as unknown as Runner;
      const r = await runDoctor(
        { host: 'admin@h' },
        { sdk: sdkWith(), env: ENV, lookup: okLookup, runner: dead, ...io() },
      );
      expect(r!.checks.find((c) => c.id === 'host-ssh')?.status).toBe('fail');
    });

    it('stackCheck: no install, no containers, all running', () => {
      expect(stackCheck('', 'h', '/opt/hola', false).action).toContain('hola bootstrap --host h');
      expect(stackCheck('', 'h', '/opt/hola', true).status).toBe('fail');
      expect(stackCheck('svc server running\nsvc web running', 'h', '/opt/hola', true).status).toBe('pass');
      expect(doctorHostProbe('/opt/my hola')).toContain("'/opt/my hola'");
    });
  });

  describe('--export', () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'hola-doctor-'));
    });

    it('shows the bundle, asks, then writes it 0600 with no secret in it', async () => {
      const file = join(dir, 'bundle.json');
      const sdk = sdkWith({
        jobs: [{ id: 'job-1', type: 'install', status: 'failed', startedAt: 't', error: FIXTURE_TEXT }],
      });
      const run: Runner = {
        ssh: vi.fn(async (_h: string, cmd: string) =>
          cmd.startsWith('cat ')
            ? {
                code: 0,
                stdout: Object.entries(FIXTURE_CONFIG)
                  .map(([k, v]) => `${k}=${v}`)
                  .join('\n'),
                stderr: '',
              }
            : {
                code: 0,
                stdout: 'docker=ok\ncompose=ok\ndockerperm=ok\ncurl=ok\ntar=ok\ninstall=present\nsvc server running',
                stderr: '',
              },
        ),
        local: vi.fn(),
      } as unknown as Runner;
      await runDoctor(
        { export: file, host: 'admin@h' },
        { sdk, env: ENV, lookup: okLookup, runner: run, prompter: yesPrompter, isTTY: true, ...io() },
      );
      expect(err.join('\n')).toContain('review before sharing');
      expect(yesPrompter.prompt).toHaveBeenCalled();
      const written = readFileSync(file, 'utf8');
      for (const v of Object.values(PLANTED)) expect(written).not.toContain(v);
      expect(written).toContain('apps.example.test');
      expect(statSync(file).mode & 0o777).toBe(0o600);
      const bundle = JSON.parse(written);
      expect(bundle.kind).toBe('hola-support-bundle');
      expect(bundle.config.values.HOLA_API_KEY).toBe('[REDACTED:key]');
      expect(bundle.failedJobs[0].id).toBe('job-1');
      // Everything shown for review is redacted too.
      for (const v of Object.values(PLANTED)) expect(err.join('\n')).not.toContain(v);
    });

    it('refuses non-interactively without --yes and writes nothing', async () => {
      const file = join(dir, 'b.json');
      await runDoctor({ export: file }, { sdk: sdkWith(), env: ENV, lookup: okLookup, isTTY: false, ...io() });
      expect(err.join('\n')).toContain('refusing to write a support bundle non-interactively; pass --yes');
      expect(existsSync(file)).toBe(false);
      expect(process.exitCode).toBe(1);
    });

    it('a declined review writes nothing and exits 1', async () => {
      const file = join(dir, 'b.json');
      await runDoctor(
        { export: file },
        { sdk: sdkWith(), env: ENV, lookup: okLookup, prompter: noPrompter, isTTY: true, ...io() },
      );
      expect(existsSync(file)).toBe(false);
      expect(err.join('\n')).toContain('Aborted.');
      expect(process.exitCode).toBe(1);
    });

    it('--force replaces the file itself: never writes through a symlink or under the old mode (review of spec 016)', async () => {
      const target = join(dir, 'elsewhere.txt');
      writeFileSync(target, 'not yours');
      const link = join(dir, 'link.json');
      symlinkSync(target, link);
      await runDoctor(
        { export: link, yes: true, force: true },
        { sdk: sdkWith(), env: ENV, lookup: okLookup, ...io() },
      );
      expect(readFileSync(target, 'utf8')).toBe('not yours');
      expect(lstatSync(link).isSymbolicLink()).toBe(false);
      expect(statSync(link).mode & 0o777).toBe(0o600);

      const loose = join(dir, 'loose.json');
      writeFileSync(loose, 'old', { mode: 0o644 });
      await runDoctor(
        { export: loose, yes: true, force: true },
        { sdk: sdkWith(), env: ENV, lookup: okLookup, ...io() },
      );
      expect(statSync(loose).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(loose, 'utf8')).kind).toBe('hola-support-bundle');
    });

    it('refuses to overwrite without --force', async () => {
      const file = join(dir, 'b.json');
      writeFileSync(file, 'keep me');
      await runDoctor({ export: file, yes: true }, { sdk: sdkWith(), env: ENV, lookup: okLookup, ...io() });
      expect(readFileSync(file, 'utf8')).toBe('keep me');
      expect(err.join('\n')).toContain('pass --force');
      await runDoctor(
        { export: file, yes: true, force: true },
        { sdk: sdkWith(), env: ENV, lookup: okLookup, ...io() },
      );
      expect(JSON.parse(readFileSync(file, 'utf8')).kind).toBe('hola-support-bundle');
    });
  });
});

describe('doctor client checks', () => {
  it('config: missing URL fails naming how to fix it; token never printed', () => {
    const c = configCheck({}, { kind: 'none', candidates: [] });
    expect(c.status).toBe('fail');
    expect(c.action).toContain('hola credentials --host');
    const ok = configCheck(ENV, { kind: 'saved-file', path: '/home/u/.config/hola/hola-h.env', worldReadable: false });
    expect(ok.summary).toContain('saved file /home/u/.config/hola/hola-h.env');
    expect(JSON.stringify(ok)).not.toContain(PLANTED.apiKey);
    expect(configCheck(ENV, { kind: 'saved-file', path: '/p', worldReadable: true }).action).toBe('chmod 600 /p');
  });

  it('dns: IPs and localhost need no lookup', async () => {
    expect(
      (
        await dnsCheck({ HOLA_API_URL: 'http://192.168.1.20:3001' }, async () => {
          throw new Error('x');
        })
      )?.status,
    ).toBe('pass');
    expect((await dnsCheck({ HOLA_API_URL: 'not a url' }, okLookup))?.status).toBe('fail');
  });

  it('reachability: an HTTP error is a health failure', async () => {
    expect((await reachabilityCheck(ENV, async () => ({ ok: false, status: 502 })))?.summary).toContain('HTTP 502');
  });

  it('parseDotenv handles quotes and export', () => {
    expect(parseDotenv('export A="x y"\nB=\'z\'\n# c\nC=1')).toEqual({ A: 'x y', B: 'z', C: '1' });
  });

  it('buildSupportBundle redacts the fixture config and text', () => {
    const b = buildSupportBundle({
      cliVersion: '1',
      doctor: serverReport({ checks: [{ id: 'x', area: 'health', status: 'warn', summary: FIXTURE_TEXT }] }),
      config: FIXTURE_CONFIG,
      failedJobs: [{ id: 'j', type: 'install', error: FIXTURE_TEXT, at: 't' }],
    });
    const text = JSON.stringify(b);
    for (const v of Object.values(PLANTED)) expect(text).not.toContain(v);
    expect(Object.values(b.redactions).reduce((a, n) => a + (n ?? 0), 0)).toBeGreaterThanOrEqual(10);
    expect(b.config?.keys).toContain('HOLA_API_KEY');
  });

  describe('MCP section of the support bundle', () => {
    const TOKEN = 'hola_mcp_PlantedTokenValue0123456789ab';
    const TOOL = 'planted_secret_tool_name';
    const USER = 'planted.username';
    const HASH = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
    const mcpStatus = (): McpStatusResponse =>
      ({
        hostGate: { enabled: true },
        operatorSwitch: { state: 'on', reason: 'operator', changedAt: '2026-12-19T00:00:00Z', changedBy: USER },
        effective: 'on',
        provider: { state: 'degraded', reason: 'apply-unconfirmed' },
        exposure: { mode: 'private', source: 'default' },
        endpoint: {
          url: `https://mcp.example.test/mcp?t=${TOKEN}`,
          route: 'withheld',
          routeReason: 'provider-degraded',
        },
        settingsProblems: ['HOLA_MCP_RATE_LIMIT'],
        auth: { holaTokens: true, oauth: { state: 'ready', issuer: 'https://id.example.test', clientId: HASH } },
        gateway: {
          state: 'degraded',
          reason: 'apply-unconfirmed',
          desiredGeneration: 4,
          appliedGeneration: 3,
          lastError: `failed with ${TOKEN}`,
          barrier: { profiles: 0 },
          route: 'withheld',
          limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 300, maxInFlightRequests: 64 },
          concurrencyBound: 'ingress',
          toolNames: 'partial',
          targets: [
            {
              targetId: 'abcdefghij',
              deploymentId: 'dep-1',
              endpointId: TOOL,
              state: 'degraded',
              reason: 'not-running',
            },
          ],
        },
        counts: {
          targets: { active: 1, pending: 0, degraded: 1, withdrawn: 0 },
          pendingConsent: 0,
          profiles: 2,
          activeTokens: 3,
          bindings: 1,
        },
        tools: { observed: 'partial', longNames: 1, reviewsPending: 0 },
        checkedAt: '2026-12-19T00:00:00Z',
      }) as McpStatusResponse;

    const io = () => ({ out: () => {}, err: () => {} });
    afterEach(() => {
      process.exitCode = 0;
    });

    it('adds states, counts and reasons, and none of the planted values', () => {
      const b = buildSupportBundle({
        cliVersion: '1',
        doctor: serverReport(),
        mcp: mcpStatus(),
        knownSecrets: [TOKEN],
      });
      expect(b.schemaVersion).toBe(1);
      expect(b.mcp).toMatchObject({
        effective: 'on',
        provider: { state: 'degraded', reason: 'apply-unconfirmed' },
        gateway: { state: 'degraded', reason: 'apply-unconfirmed', desiredGeneration: 4, appliedGeneration: 3 },
        counts: { targets: { degraded: 1 }, profiles: 2, activeTokens: 3, bindings: 1 },
        tools: { observed: 'partial', longNames: 1 },
      });
      const text = JSON.stringify(b);
      for (const v of [TOKEN, TOOL, USER, HASH]) expect(text).not.toContain(v);
    });

    it('omits the section when no MCP status was read', () => {
      const b = buildSupportBundle({ cliVersion: '1', doctor: serverReport() });
      expect('mcp' in b).toBe(false);
    });

    it('runDoctor --export fetches sdk.mcp.status() and keeps it in the file', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'hola-doctor-mcp-'));
      const file = join(dir, 'bundle.json');
      const sdk = sdkWith({ mcpStatus: async () => mcpStatus() });
      await runDoctor({ export: file, yes: true }, { sdk, env: ENV, lookup: okLookup, ...io() });
      const written = readFileSync(file, 'utf8');
      expect(JSON.parse(written).mcp.provider.state).toBe('degraded');
      for (const v of [TOKEN, TOOL, USER, HASH]) expect(written).not.toContain(v);
    });

    it('leaves the section out, and still writes, when the status cannot be read', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'hola-doctor-mcp-'));
      const file = join(dir, 'bundle.json');
      await runDoctor({ export: file, yes: true }, { sdk: sdkWith(), env: ENV, lookup: okLookup, ...io() });
      expect('mcp' in JSON.parse(readFileSync(file, 'utf8'))).toBe(false);
    });
  });
});
