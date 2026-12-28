/**
 * Spec 002, slice 07 (T812): every MCP service pair answers the same calls the same way. A test
 * that uses a Mock is only evidence if the Mock refuses what the Real service refuses.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MockMcpAccessService } from '../../services/core/mcp/access';
import { MockMcpAdapterStoreWriter, RealMcpAdapterStoreWriter } from '../../services/core/mcp/adapter-store-writer';
import { MockMcpAuditLog, RealMcpAuditLog } from '../../services/core/mcp/audit-log';
import { MockMcpFileStore, RealMcpFileStore } from '../../services/core/mcp/files';
import { MockMcpGatewayService, type McpGatewayService } from '../../services/core/mcp/gateway';
import { MockMcpProviderSwitch, RealMcpProviderSwitch } from '../../services/core/mcp/provider-switch';
import { MockMcpToolListing, RealMcpToolListing } from '../../services/core/mcp/tool-listing';
import { MockMcpToolObservations } from '../../services/core/mcp/tool-observations';
import {
  mcpPaths,
  type McpAccessControl,
  type McpFileStore,
  type McpProviderSwitch,
} from '../../services/core/mcp/types';
import { MockMcpUpstreamCredentials, RealMcpUpstreamCredentials } from '../../services/core/mcp/upstream-credentials';
import { MockMcpAggregationService, RealMcpAggregationService } from '../../services/core/mcp-aggregation';
import { started, TARGET } from './access-harness';
import { World } from './gateway-world';

const paths = mcpPaths('/data');
const UUID = '11111111-2222-4333-8444-555555555555';
const temps: string[] = [];
afterAll(async () => {
  for (const d of temps) await rm(d, { recursive: true, force: true });
});

/** The error's code (or message), or `ok`: what a caller can branch on. */
async function outcome(work: () => unknown): Promise<string> {
  try {
    await work();
    return 'ok';
  } catch (error) {
    return (error as { code?: string }).code ?? 'error';
  }
}

describe('McpFileStore: Real and Mock', () => {
  const gid = process.getgid!();
  const script = async (files: McpFileStore, root: string) => {
    const dir = join(root, 'd');
    await files.ensureGroupDir(dir, gid);
    await files.writeGroupFile(join(dir, 'b'), 'two', gid);
    await files.writeGroupFile(join(dir, 'a'), new TextEncoder().encode('one'), gid);
    await files.writePrivateFile(join(root, 'p', 'q'), 'private');
    const seen = [
      await files.list(dir),
      await files.read(join(dir, 'a')),
      await files.read(join(dir, 'missing')),
      await files.list(join(root, 'none')),
    ];
    await files.remove(join(dir, 'a'));
    await files.remove(join(dir, 'a'));
    return [...seen, await files.list(dir), await files.read(join(root, 'p', 'q'))];
  };

  test('write, read, list and remove behave alike', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mcp-contract-'));
    temps.push(root);
    const real = await script(new RealMcpFileStore(), root);
    expect(await script(new MockMcpFileStore(), '/mock')).toEqual(real);
    expect(real).toEqual([['a', 'b'], 'one', undefined, [], ['b'], 'private']);
  });
});

describe('McpAdapterStoreWriter: Real and Mock', () => {
  test('the same writes give the same document', async () => {
    const run = async (w: RealMcpAdapterStoreWriter | MockMcpAdapterStoreWriter) => {
      await w.load();
      await w.setAccess({
        tokens: [],
        subjects: [],
        profiles: ['alpha', 'beta'],
        source: { epoch: 'a'.repeat(32), revision: 1 },
      });
      await w.barAll(2);
      await w.raiseBarrier(['alpha'], 3);
      const barred = w
        .current()
        .barred.map((b) => [b.profile, b.generation])
        .sort();
      await w.lowerBarrier(3);
      const { profiles, revision, source, barred: after } = w.current();
      return { barred, profiles, revision, source, after };
    };
    expect(await run(new MockMcpAdapterStoreWriter())).toEqual(
      await run(new RealMcpAdapterStoreWriter(new MockMcpFileStore(), paths)),
    );
  });
});

describe('McpAuditLog: Real and Mock', () => {
  test('a closed event set, newest first, paged the same way', async () => {
    const run = async (log: RealMcpAuditLog | MockMcpAuditLog) => {
      const written = [];
      for (const target of ['a', 'b', 'c'])
        written.push(await log.append({ action: 'profile.create', by: 'op', target }));
      written.push(await log.append({ action: 'not-an-action' as never }));
      const page = await log.page({ limit: 2 });
      return { written, targets: page.events.map((e) => e.target), truncated: page.truncated };
    };
    const real = await run(new RealMcpAuditLog(new MockMcpFileStore(), paths));
    expect(await run(new MockMcpAuditLog())).toEqual(real);
    expect(real.written).toEqual([true, true, true, false]);
  });
});

describe('McpUpstreamCredentialWriter: Real and Mock', () => {
  test('verdicts and refusals', async () => {
    const run = async (w: RealMcpUpstreamCredentials | MockMcpUpstreamCredentials) => ({
      set: await w.prepare('abcdefghij', 'value'),
      empty: await w.prepare('abcdefghij', ''),
      unset: await w.prepare('abcdefghij', undefined),
      bad: await outcome(() => w.prepare('../etc/passwd', 'value')),
      retain: await outcome(() => w.retain([])),
    });
    const real = await run(new RealMcpUpstreamCredentials(new MockMcpFileStore(), paths));
    expect(await run(new MockMcpUpstreamCredentials())).toEqual(real);
    expect(real.bad).toBe('error');
  });
});

describe('McpProviderSwitch: Real and Mock', () => {
  const env = { HOLA_MCP_ENABLED: 'true', HOLA_AUTH_MODE: 'none' } as NodeJS.ProcessEnv;
  test('refusals, state and reasons', async () => {
    const run = async (s: McpProviderSwitch) => {
      await s.load();
      const seen: unknown[] = [s.effective(), s.operator().state, s.exposure()];
      seen.push(await outcome(() => s.set({})));
      seen.push(await outcome(() => s.set({ enabled: 'yes' as never })));
      seen.push(await outcome(() => s.set({ exposure: 'public' })));
      seen.push(await outcome(() => s.set({ exposure: 'public', acknowledgePublicExposure: true })));
      await s.set({ enabled: false }, 'op');
      seen.push(s.effective(), s.operator().state, (s.operator() as { reason?: string }).reason);
      await s.quarantine();
      seen.push((s.operator() as { reason?: string }).reason);
      return seen;
    };
    const real = await run(new RealMcpProviderSwitch(new MockMcpFileStore(), paths, { env }));
    expect(await run(new MockMcpProviderSwitch({ env, hostGate: true }))).toEqual(real);
  });

  test('the host gate off refuses every write the same way', async () => {
    const off = {} as NodeJS.ProcessEnv;
    const real = await outcome(() =>
      new RealMcpProviderSwitch(new MockMcpFileStore(), paths, { env: off }).set({ enabled: true }),
    );
    expect(await outcome(() => new MockMcpProviderSwitch({ env: off }).set({ enabled: true }))).toBe(real);
    expect(real).toBe('MCP_NOT_INSTALLED');
  });
});

describe('McpAccessService: Real and Mock', () => {
  const script = async (svc: McpAccessControl) => {
    const seen: Record<string, unknown> = {};
    seen.empty = [await svc.listProfiles(), await svc.listTokens(), await svc.listBindings()].map((l) => l.length);
    for (const id of ['none', 'hola-internal', 'Bad Id'])
      seen[`create ${id}`] = await outcome(() => svc.createProfile({ id, name: 'x' }));
    seen.create = await outcome(() => svc.createProfile({ id: 'alpha', name: 'A' }));
    seen.again = await outcome(() => svc.createProfile({ id: 'alpha', name: 'A' }));
    seen.emptyName = await outcome(() => svc.createProfile({ id: 'beta', name: '  ' }));
    seen.rename = await outcome(() => svc.renameProfile('ghost', 'x'));
    seen.grantGhost = await outcome(() => svc.setGrants('ghost', []));
    const grant = {
      deploymentId: 'dep1',
      endpointId: 'api',
      targetId: TARGET,
      tools: { kind: 'all' as const, acknowledgedAt: '2026-01-01T00:00:00Z' },
    };
    seen.badToolName = await outcome(() =>
      svc.setGrants('alpha', [{ ...grant, tools: { kind: 'tools', names: ['a b'] } }]),
    );
    seen.grantTwice = await outcome(() => svc.setGrants('alpha', [grant, grant]));
    for (const days of [0, 366, 1.5])
      seen[`token ${days}d`] = await outcome(() =>
        svc.createToken({ name: 't', profile: 'alpha', expiresInDays: days }),
      );
    seen.tokenGhost = await outcome(() => svc.createToken({ name: 't', profile: 'ghost' }));
    const token = await svc.createToken({ name: 't', profile: 'alpha' });
    seen.tokenShape = /^hola_mcp_/.test(token.token);
    await svc.revokeToken(token.id);
    seen.revokeAgain = await outcome(() => svc.revokeToken(token.id));
    seen.revokeGhost = await outcome(() => svc.revokeToken('ghost'));
    seen.rotateRevoked = await outcome(() => svc.rotateToken(token.id));
    seen.unbindUnknown = await outcome(() => svc.unbind(UUID));
    seen.bindBadUuid = await outcome(() => svc.bind('not-a-uuid', 'alpha'));
    seen.listed = (await svc.listTokens()).map((t) => [t.name, t.state, t.revokedReason, 'token' in t]);
    await svc.deleteProfile('alpha');
    seen.deletedAgain = await outcome(() => svc.deleteProfile('alpha'));
    return seen;
  };

  test('the same calls are accepted and refused with the same codes', async () => {
    const real = (await started()).svc;
    await real.ensureOAuth();
    const mock = new MockMcpAccessService();
    mock.attachProvisioner({} as never);
    expect(await script(mock)).toEqual(await script(real));
  });

  test('without OAuth, binding is unavailable in both', async () => {
    const real = (await started({ HOLA_AUTH_MODE: 'none' } as NodeJS.ProcessEnv)).svc;
    const mock = new MockMcpAccessService();
    for (const svc of [real, mock]) await svc.createProfile({ id: 'alpha', name: 'A' });
    expect(await outcome(() => mock.bind(UUID, 'alpha'))).toBe(await outcome(() => real.bind(UUID, 'alpha')));
  });
});

describe('McpToolListingService: Real and Mock', () => {
  test('a value that cannot be a credential is refused before anything is sent', async () => {
    const real = new RealMcpToolListing({
      endpoint: async () => ({ ok: false, reason: 'gateway-unavailable' }) as never,
      observations: new MockMcpToolObservations(),
      profileOf: async () => undefined,
      generation: () => 1,
    });
    const input = { credential: 'plain text with spaces', targets: [] };
    const answer = await outcome(() => real.list(input));
    expect(await outcome(() => new MockMcpToolListing().list(input))).toBe(answer);
    expect(answer).toBe('VALIDATION_ERROR');
  });
});

describe('McpAggregationService: Real and Mock', () => {
  test('provider state and participation for the same conditions', () => {
    const input = {
      deploymentId: 'dep1',
      mcpEnabled: true,
      endpoints: [{ id: 'api' }],
      consents: [{ endpointId: 'api', targetId: TARGET }],
    } as never;
    for (const on of [true, false]) {
      const real = new RealMcpAggregationService({ HOLA_MCP_ENABLED: String(on) });
      const mock = new MockMcpAggregationService();
      mock.provider = on;
      expect(mock.providerStatus()).toEqual(real.providerStatus());
      expect(mock.participation(input)).toEqual(real.participation(input));
    }
  });
});

describe('McpGatewayService: Real and Mock', () => {
  /** What the routes and the deployment lifecycle observe, from boot to a withdrawn deployment. */
  async function observe(gateway: McpGatewayService) {
    await gateway.beginBoot();
    await gateway.start();
    await gateway.whenSettled();
    const booted = gateway.status();
    gateway.setRoute({ state: 'withheld', reason: 'not-ready' });
    const withheld = gateway.status();
    gateway.setRoute({ state: 'emitted' });
    const emitted = gateway.status();
    const withdraw = await outcome(() => gateway.withdrawDeployment('dep-unknown'));
    const include = await outcome(() => gateway.include('dep-unknown'));
    await gateway.whenSettled();
    await gateway.stop();
    const afterStop = await outcome(() => gateway.withdrawDeployment('dep-unknown'));
    return {
      state: booted.state,
      limits: booted.limits,
      concurrencyBound: booted.concurrencyBound,
      withheld: [withheld.route, withheld.routeReason],
      emitted: [emitted.route, emitted.routeReason],
      withdraw,
      include,
      afterStop,
    };
  }

  test('status, the route report and the lifecycle calls behave alike', async () => {
    const real = await observe(new World().build());
    expect(await observe(new MockMcpGatewayService())).toEqual(real);
    expect(real.state).toBe('healthy');
    expect(real.emitted).toEqual(['emitted', undefined]);
  });
});
