/**
 * The gateway apply protocol on Mocks (spec 002, slice 03, T139, FR-052; contracts/gateway-config.md
 * § Apply protocol). Docker, the gateway's admin socket, the files and the adapter store are Mocks:
 * what the REAL gateway does with the file is proven by `mcp-gateway.it.ts`.
 */
import { describe, test, expect, beforeEach } from 'bun:test';

import { GATEWAY, T1, T2, World, target } from './gateway-world';

let w: World;
beforeEach(() => {
  w = new World();
});

describe('apply: validate', () => {
  test('a candidate that fails validation leaves config.yaml untouched, reports validate-failed with the sanitized last line, and keeps the bars', async () => {
    const gw = w.build();
    await gw.beginBoot();
    w.docker.ephemeralResult = {
      exitCode: 1,
      lastLine:
        'error: bad config at 172.30.0.10\u0007 token hola_mcp_aaaaaaaaaaaa_' + 'x'.repeat(43) + ' ' + 'y'.repeat(900),
    };
    await gw.start();
    await gw.whenSettled();
    expect(w.config).toBeUndefined();
    const s = gw.status();
    expect(s.state).toBe('degraded');
    expect(s.reason).toBe('validate-failed');
    expect(s.lastError).toContain('error: bad config');
    expect(s.lastError!.length).toBeLessThanOrEqual(500);
    expect(s.lastError).not.toMatch(/172\.30\.0\.10|hola_mcp_[a-z2-7]{12}_/);
    expect(s.lastError).not.toContain('\u0007');
    expect(w.log.some((e) => e.startsWith('lowerBarrier'))).toBe(false);
    // The candidate does not linger.
    expect([...w.files.files.keys()].some((p) => p.includes('.candidate-'))).toBe(false);
  });

  test('a narrowing candidate that fails validation still bars the narrowed profile: the wider live configuration never keeps serving it', async () => {
    w.targets = [target(T1), target(T2)];
    w.profiles = [
      {
        id: 'p1',
        grants: [
          { targetId: T1, tools: { kind: 'all' } },
          { targetId: T2, tools: { kind: 'all' } },
        ],
      },
      { id: 'p2', grants: [{ targetId: T1, tools: { kind: 'all' } }] },
    ];
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    const live = w.config!.content;
    w.log.length = 0;
    // p1's grant on T2 is withdrawn, and the candidate that would express it does not validate.
    w.profiles = [
      { id: 'p1', grants: [{ targetId: T1, tools: { kind: 'all' } }] },
      { id: 'p2', grants: [{ targetId: T1, tools: { kind: 'all' } }] },
    ];
    w.docker.ephemeralResult = { exitCode: 1, lastLine: 'error: rejected' };
    gw.requestApply('access');
    await gw.whenSettled();
    expect(w.config!.content).toBe(live);
    expect(gw.status().reason).toBe('validate-failed');
    expect(w.store.current().barred.map((b) => b.profile)).toEqual(['p1']);
    expect(w.log.some((e) => e.startsWith('lowerBarrier'))).toBe(false);
    // The bar lifts only once a later candidate is confirmed.
    w.docker.ephemeralResult = { exitCode: 0, lastLine: 'Configuration is valid!' };
    gw.requestApply('access');
    await gw.whenSettled();
    expect(w.config!.content).not.toBe(live);
    expect(w.store.current().barred).toEqual([]);
    expect(gw.status().state).toBe('healthy');
  });

  test('a narrowing candidate that fails validation, with a barrier that cannot be written, stops the gateway', async () => {
    w.targets = [target(T1), target(T2)];
    w.profiles = [
      {
        id: 'p1',
        grants: [
          { targetId: T1, tools: { kind: 'all' } },
          { targetId: T2, tools: { kind: 'all' } },
        ],
      },
    ];
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    w.targets = [target(T1)];
    w.docker.ephemeralResult = { exitCode: 1, lastLine: 'error: rejected' };
    w.store.failNext = new Error('disk full');
    gw.requestApply('attachment');
    await gw.whenSettled();
    expect(w.docker.containerOps.map((o) => `${o.op}:${o.container}`)).toEqual([`stop:${GATEWAY}`]);
    expect(gw.status().reason).toBe('stopped-fail-closed');
    // A later candidate that validates is written and the gateway started again.
    w.docker.ephemeralResult = { exitCode: 0, lastLine: 'Configuration is valid!' };
    gw.requestApply('attachment');
    await gw.whenSettled();
    expect(w.docker.containerOps.map((o) => `${o.op}:${o.container}`)).toEqual([`stop:${GATEWAY}`, `start:${GATEWAY}`]);
    expect(gw.status().state).toBe('healthy');
  });

  test('a widening candidate that fails validation bars nothing and stops nothing', async () => {
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    w.log.length = 0;
    w.targets = [target(T1), target(T2)];
    w.profiles = [
      {
        id: 'p1',
        grants: [
          { targetId: T1, tools: { kind: 'all' } },
          { targetId: T2, tools: { kind: 'all' } },
        ],
      },
    ];
    w.docker.ephemeralResult = { exitCode: 1, lastLine: 'error: rejected' };
    gw.requestApply('access');
    await gw.whenSettled();
    expect(w.log.some((e) => e.startsWith('raiseBarrier'))).toBe(false);
    expect(w.store.current().barred).toEqual([]);
    expect(w.docker.containerOps).toEqual([]);
  });

  test('the validation run is the pinned image as the gateway uid and groups, with the config and secrets volumes read-only', async () => {
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    const run = w.docker.ephemeralRuns[0]!;
    expect(run.image).toBe('agentgateway:test');
    expect(run.user).toBe('65532:65532');
    expect(run.groupAdd).toEqual([64990]);
    expect(run.readOnlyVolumes).toEqual([
      { volume: 'hola-mcp-gateway', target: '/etc/agentgateway' },
      { volume: 'hola-mcp-secrets', target: '/run/secrets/hola-mcp' },
    ]);
    expect(run.args).toEqual(['-f', '/etc/agentgateway/.candidate-1.yaml', '--validate-only']);
  });
});

describe('re-enable in the same process (slice 05)', () => {
  test('a generation spent by a candidate that never validated is not handed out again, so the disable bars lower on the confirmed apply', async () => {
    await w.store.setAccess({
      tokens: [],
      subjects: [],
      profiles: ['p1'],
      source: { epoch: 'e'.repeat(32), revision: 1 },
    });
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    expect(gw.status().state).toBe('healthy');
    expect(w.store.current().barred).toEqual([]);
    // A widening candidate fails validation: generation 2 is spent in memory, never persisted or written.
    w.targets = [target(T1), target(T2)];
    w.docker.ephemeralResult = { exitCode: 1, lastLine: 'error: rejected' };
    gw.requestApply('attachment');
    await gw.whenSettled();
    expect(gw.status().reason).toBe('validate-failed');
    // Disable, as the runtime does: bar every profile past the current generation, then stop.
    await w.store.barAll(gw.status().desiredGeneration + 1);
    await gw.stop();
    expect(w.store.current().barred.map((b) => b.profile)).toEqual(['p1']);
    // The change is reverted and the operator enables MCP again: the boot order runs in this process.
    w.targets = [target(T1)];
    w.docker.ephemeralResult = { exitCode: 0, lastLine: 'Configuration is valid!' };
    await gw.beginBoot();
    await gw.start();
    await gw.whenSettled();
    expect(gw.status().state).toBe('healthy');
    expect(w.store.current().barred).toEqual([]);
  });
});

describe('apply: barrier', () => {
  test('the first apply bars every profile before the rename (unknown applied state)', async () => {
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    expect(w.log).toEqual([
      'barAll(1)',
      'candidate',
      'validate',
      'raiseBarrier(["p1"],1)',
      'rename',
      'lowerBarrier(1)',
      'retain',
      'state',
    ]);
  });

  test('a widening apply (a target added) raises no barrier', async () => {
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    w.log.length = 0;
    w.targets = [target(T1), target(T2)];
    w.profiles = [
      {
        id: 'p1',
        grants: [
          { targetId: T1, tools: { kind: 'all' } },
          { targetId: T2, tools: { kind: 'all' } },
        ],
      },
    ];
    gw.requestApply('access');
    await gw.whenSettled();
    expect(w.log.some((e) => e.startsWith('raiseBarrier'))).toBe(false);
    expect(w.log).toEqual(['candidate', 'validate', 'rename', 'lowerBarrier(2)', 'retain', 'state']);
  });

  test('a narrowing apply (a target removed) raises the barrier for the affected profile BEFORE the rename', async () => {
    w.targets = [target(T1), target(T2)];
    w.profiles = [
      {
        id: 'p1',
        grants: [
          { targetId: T1, tools: { kind: 'all' } },
          { targetId: T2, tools: { kind: 'all' } },
        ],
      },
      { id: 'p2', grants: [{ targetId: T1, tools: { kind: 'all' } }] },
    ];
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    w.log.length = 0;
    w.targets = [target(T1)];
    gw.requestApply('attachment');
    await gw.whenSettled();
    expect(w.log).toEqual([
      'candidate',
      'validate',
      'raiseBarrier(["p1"],2)',
      'rename',
      'lowerBarrier(2)',
      'retain',
      'state',
    ]);
  });
});

describe('apply: confirmation', () => {
  test('confirmation lowers the bars first, then retains the credential files of the rendered targets, then persists the state', async () => {
    w.targets = [target(T1), target(T2)];
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    const order = w.log.filter((e) => ['lowerBarrier(1)', 'retain', 'state'].includes(e));
    expect(order).toEqual(['lowerBarrier(1)', 'retain', 'state']);
    expect(w.retained).toEqual([[T1, T2]]);
    expect(gw.status()).toMatchObject({ state: 'healthy', desiredGeneration: 1, appliedGeneration: 1 });
    expect(gw.status().lastGood).toBeDefined();
  });

  test('a reload error is not a confirmation, even with the marker present', async () => {
    w.reload = { synchronized: false, lastError: 'invalid config' };
    const gw = w.build({
      timings: {
        confirmPollMs: 100,
        confirmBoundMs: 300,
        retryInitialMs: 1000,
        retryMaxMs: 60_000,
        withdrawBoundMs: 60,
      },
    });
    w.onSleep = (_d, n) => {
      if (n > 6) gw.stop();
    };
    await gw.beginBoot();
    await gw.start();
    await gw.whenSettled();
    expect(w.log.some((e) => e.startsWith('lowerBarrier'))).toBe(false);
    expect(w.retained).toEqual([]);
    expect(gw.status().state).toBe('degraded');
    expect(gw.status().reason).toBe('apply-unconfirmed');
  });

  test('while a retry of an unconfirmed apply is polling, the status stays degraded (never healthy)', async () => {
    w.confirm = false;
    const gw = w.build();
    const seen: string[] = [];
    w.onSleep = (d) => {
      // 100 ms is a confirmation poll; one seen after a backoff delay belongs to a retry pass.
      if (d === 100 && w.delays.some((x) => x === 1000)) seen.push(`${gw.status().state}:${gw.status().reason}`);
      if (w.delays.filter((x) => x === 100).length > 25) gw.stop();
    };
    await gw.beginBoot();
    await gw.start();
    await gw.whenSettled();
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set(['degraded:apply-unconfirmed']));
  });

  test('an unconfirmed apply keeps the bars, retains nothing, and retries with backoff 1 s to 60 s, then recovers', async () => {
    w.confirm = false;
    const gw = w.build();
    w.onSleep = (_d, n) => {
      if (w.retryDelays().length === 8) w.confirm = true;
      void n;
    };
    await gw.beginBoot();
    await gw.start();
    await gw.whenSettled();
    expect(w.retryDelays()).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]);
    expect(w.retained.length).toBe(1);
    expect(gw.status().state).toBe('healthy');
    // Bars were kept until the confirmation: the only lowerBarrier is the last one.
    expect(w.log.filter((e) => e.startsWith('lowerBarrier')).length).toBe(1);
  });

  test('gateway-state.json holds the desired and applied generation and the applied hash, and nothing else', async () => {
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    expect(Object.keys(w.state!).sort()).toEqual(['appliedGeneration', 'appliedHash', 'desiredGeneration', 'version']);
    expect(w.state).toMatchObject({ version: 1, desiredGeneration: 1, appliedGeneration: 1 });
    expect(w.state!.appliedHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(w.files.files.get('/data/config/mcp/gateway-state.json')!.mode).toBe(0o600);
  });
});

describe('apply: no change, coalescing, boot', () => {
  test('an identical render (same content hash as the applied one) is not re-applied', async () => {
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    const runs = w.docker.ephemeralRuns.length;
    const before = w.config!.content;
    gw.requestApply('periodic');
    gw.requestApply('attachment');
    await gw.whenSettled();
    expect(w.docker.ephemeralRuns.length).toBe(runs);
    expect(w.config!.content).toBe(before);
    expect(gw.status().desiredGeneration).toBe(1);
  });

  test('requests that arrive during a run coalesce into exactly one more run', async () => {
    const gw = w.build();
    await gw.beginBoot();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held = false;
    w.docker.onEphemeral = async () => {
      if (!held) {
        held = true;
        await gate;
      }
      return undefined;
    };
    const first = gw.start();
    await new Promise((r) => setTimeout(r, 10));
    w.targets = [target(T1), target(T2)];
    for (let i = 0; i < 5; i++) gw.requestApply('attachment');
    release();
    await first;
    await gw.whenSettled();
    expect(w.docker.ephemeralRuns.length).toBe(2);
    expect(gw.status().appliedGeneration).toBe(2);
  });

  test('beginBoot bars every profile at the next generation: 1 with no state, persisted + 1 otherwise', async () => {
    await w.build().beginBoot();
    expect(w.log).toEqual(['barAll(1)']);
    w.log.length = 0;
    w.files.files.set('/data/config/mcp/gateway-state.json', {
      content: JSON.stringify({
        version: 1,
        desiredGeneration: 4,
        appliedGeneration: 3,
        appliedHash: `sha256:${'0'.repeat(64)}`,
      }),
      gid: undefined,
      mode: 0o600,
    });
    await w.build().beginBoot();
    expect(w.log).toEqual(['barAll(5)']);
  });

  test('a failure to bar at boot is reported and the first apply still runs', async () => {
    w.store.failNext = new Error('disk full');
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    expect(gw.status().appliedGeneration).toBe(1);
  });

  test('a render with no adapter address writes nothing and reports adapter-absent', async () => {
    w.docker.existingNetworks.set('hola', []);
    const gw = w.build();
    w.onSleep = () => gw.stop();
    await gw.beginBoot();
    await gw.start();
    await gw.whenSettled();
    expect(w.config).toBeUndefined();
    expect(gw.status()).toMatchObject({ state: 'degraded', reason: 'adapter-absent' });
    expect(w.docker.ephemeralRuns).toEqual([]);
  });

  test('no front subnet writes nothing and reports gateway-absent', async () => {
    w.docker.networkSubnetList.set('hola', []);
    const gw = w.build();
    w.onSleep = () => gw.stop();
    await gw.beginBoot();
    await gw.start();
    await gw.whenSettled();
    expect(w.config).toBeUndefined();
    expect(gw.status().state).toBe('degraded');
  });

  test('legacy isolation: nothing is written and the status is disabled with reason legacy-isolation', async () => {
    const gw = w.build();
    (
      w.gateway as unknown as { rt: { deployments(): { networkIsolationMode(): string } } }
    ).rt.deployments().networkIsolationMode = () => 'legacy';
    await gw.beginBoot();
    await gw.start();
    expect(w.config).toBeUndefined();
    expect(gw.status()).toMatchObject({ state: 'disabled', reason: 'legacy-isolation' });
  });
});

describe('apply: fail closed', () => {
  test('a barrier that could not be written and no confirmation within the bound stops the gateway; a later validated candidate starts it again', async () => {
    w.targets = [target(T1), target(T2)];
    w.profiles = [
      {
        id: 'p1',
        grants: [
          { targetId: T1, tools: { kind: 'all' } },
          { targetId: T2, tools: { kind: 'all' } },
        ],
      },
    ];
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    // A narrowing, with the store failing and the gateway not confirming.
    w.targets = [target(T1)];
    w.profiles = [{ id: 'p1', grants: [{ targetId: T1, tools: { kind: 'all' } }] }];
    w.store.failNext = new Error('disk full');
    w.confirm = false;
    w.onSleep = () => {
      if (w.docker.containerOps.some((o) => o.op === 'stop')) {
        w.onSleep = undefined;
        w.confirm = true;
      }
    };
    gw.requestApply('attachment');
    await gw.whenSettled();
    expect(w.docker.containerOps.map((o) => `${o.op}:${o.container}`)).toEqual([`stop:${GATEWAY}`, `start:${GATEWAY}`]);
    // The restart came after a later candidate was validated and written.
    const writes = w.files.renames.filter((p) => p.endsWith('/config.yaml'));
    expect(writes.length).toBeGreaterThanOrEqual(3);
    expect(w.docker.stoppedContainers.has(GATEWAY)).toBe(false);
    expect(gw.status().state).toBe('healthy');
  });

  test('while the gateway is stopped fail-closed the status says so', async () => {
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    w.targets = [];
    w.profiles = [{ id: 'p1', grants: [] }];
    w.store.failNext = new Error('disk full');
    w.confirm = false;
    let seen: string | undefined;
    w.onSleep = () => {
      seen ??= w.docker.containerOps.some((o) => o.op === 'stop') ? gw.status().reason : undefined;
      if (seen) gw.stop();
    };
    gw.requestApply('attachment');
    await gw.whenSettled();
    expect(seen).toBe('stopped-fail-closed');
  });

  test('a barrier that could not be written but a gateway that confirms is a success (nothing is stopped)', async () => {
    const gw = w.build();
    await gw.beginBoot();
    w.store.failNext = new Error('disk full');
    await gw.start();
    expect(w.docker.containerOps).toEqual([]);
    expect(gw.status().appliedGeneration).toBe(1);
  });
});

describe('withdrawDeployment / include', () => {
  test('excludes the deployment, applies, and resolves once the withdrawal is confirmed', async () => {
    w.targets = [target(T1), target(T2)];
    w.profiles = [
      {
        id: 'p1',
        grants: [
          { targetId: T1, tools: { kind: 'all' } },
          { targetId: T2, tools: { kind: 'all' } },
        ],
      },
    ];
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    w.log.length = 0;
    await gw.withdrawDeployment(`dep-${T2}`);
    expect(w.config!.content).not.toContain(T2);
    expect(w.log).toContain('rename');
    expect(w.log.indexOf('raiseBarrier(["p1"],2)')).toBeLessThan(w.log.indexOf('rename'));
    expect(gw.status().targets.find((t) => t.targetId === T2)).toMatchObject({
      state: 'withdrawn',
      reason: 'excluded',
    });
    gw.include(`dep-${T2}`);
    await gw.whenSettled();
    expect(w.config!.content).toContain(T2);
  });

  test('a withdrawal that is not confirmed in the bound resolves anyway and never throws', async () => {
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    w.confirm = false;
    w.onSleep = () => {
      if (w.delays.length > 40) gw.stop();
    };
    const started = Date.now();
    await gw.withdrawDeployment(`dep-${T1}`);
    expect(Date.now() - started).toBeLessThan(2000);
    gw.stop();
  });

  test('withdrawing a deployment with nothing rendered resolves at once', async () => {
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    await gw.withdrawDeployment('dep-unknown');
    expect(w.docker.ephemeralRuns.length).toBe(1);
  });
});

describe('status', () => {
  test('before start it is starting with the persisted generation; unrendered targets keep their reason', async () => {
    const gw = w.build();
    expect(gw.status()).toMatchObject({
      state: 'starting',
      desiredGeneration: 0,
      appliedGeneration: 0,
      concurrencyBound: 'ingress',
      toolNames: 'not-observed',
      route: 'withheld',
      limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
    });
  });

  test('an unconfirmed apply marks the targets it was adding apply-unconfirmed', async () => {
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    w.confirm = false;
    w.targets = [target(T1), target(T2)];
    w.profiles = [
      {
        id: 'p1',
        grants: [
          { targetId: T1, tools: { kind: 'all' } },
          { targetId: T2, tools: { kind: 'all' } },
        ],
      },
    ];
    w.onSleep = () => gw.stop();
    gw.requestApply('attachment');
    await gw.whenSettled();
    const byId = Object.fromEntries(gw.status().targets.map((t) => [t.targetId, t]));
    expect(byId[T1]).toMatchObject({ state: 'active' });
    expect(byId[T2]).toMatchObject({ state: 'degraded', reason: 'apply-unconfirmed' });
  });

  test('the status carries names, numbers and ids only: no address, no path', async () => {
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    expect(JSON.stringify(gw.status())).not.toMatch(/172\.\d+\.\d+\.\d+|\/mcp\/|\/data\//);
  });

  test('stop() ends the loop: no further sleeps or runs', async () => {
    w.confirm = false;
    const gw = w.build();
    w.onSleep = () => gw.stop();
    await gw.beginBoot();
    await gw.start();
    await gw.whenSettled();
    const runs = w.docker.ephemeralRuns.length;
    gw.requestApply('access');
    await gw.whenSettled();
    expect(w.docker.ephemeralRuns.length).toBe(runs);
  });
});

describe('apply: protected-resource metadata', () => {
  const prm = {
    resource: 'https://mcp.example.test/mcp',
    authorizationServers: ['https://auth.example.test/application/o/hola-mcp/'],
    scopesSupported: ['hola:mcp'] as ['hola:mcp'],
  };
  const applied = async (options: Parameters<World['build']>[0]): Promise<string> => {
    const gw = w.build(options);
    await gw.beginBoot();
    await gw.start();
    const path = w.files.renames.filter((p) => p.endsWith('/config.yaml')).at(-1)!;
    return (await w.files.read(path)) ?? '';
  };

  test('when the access service supplies metadata the gateway renders the protected-resource route', async () => {
    const config = await applied({ prm: () => prm });
    expect(config).toContain('mcp-prm');
    expect(config).toContain('https://auth.example.test/application/o/hola-mcp/');
  });

  test('without metadata no protected-resource route is rendered', async () => {
    const config = await applied({ prm: () => undefined });
    expect(config).not.toContain('mcp-prm');
  });
});
