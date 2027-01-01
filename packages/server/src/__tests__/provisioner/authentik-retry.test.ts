/**
 * Authentik calls against an Authentik that is up but slow (#775), and the
 * bounded wait for one that is restarting (#774).
 *
 * A freshly restarted Authentik, or one serving several forward-auth starts at
 * once, used to fail a start outright: every call had one `fetchTimeoutMs`
 * attempt. Idempotent calls are now retried with backoff; creating POSTs are
 * never repeated; concurrent starts no longer lose each other's provider on the
 * shared embedded outpost. No real sleeps: backoff and readiness polling go
 * through an injected clock, and the only real timer is a 25 ms per-attempt
 * timeout that a hanging fake response always reaches.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { RealAuthentikProvisionerService, isIdempotentAuthentikCall } from '../../services/core/provisioner';
import type { AuthConfig } from '../../config/auth';
import type { ProvisionedAuthRef } from '@hola/shared';
import { FakeAuthentik } from '../helpers/fake-authentik';

const CONFIG: AuthConfig = {
  mode: 'authentik',
  authentikUrl: 'http://authentik-server:9000',
  authentikPublicUrl: 'https://auth.example.com',
  authentikApiToken: 'test-token',
  fetchTimeoutMs: 25,
  readyTimeoutMs: 120_000,
  ldapHost: 'authentik-ldap',
  ldapPort: '3389',
  ldapBaseDn: 'dc=hola,dc=internal',
};

let clock = 0;
let sleeps: number[] = [];
let fake: FakeAuthentik;

function provisioner(config: Partial<AuthConfig> = {}) {
  return new RealAuthentikProvisionerService(
    { ...CONFIG, ...config },
    {
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      random: () => 0,
    },
  );
}

function reuseInput(n: number) {
  const ref: ProvisionedAuthRef = {
    mode: 'forward-auth',
    providerPk: 200 + n,
    applicationSlug: `hola-app${n}-x${n}`,
    outpostPk: 1,
  };
  return {
    deploymentId: `app${n}-x${n}`,
    appName: `app${n}`,
    mode: 'forward-auth' as const,
    host: `app${n}.example.com`,
    existingRef: ref,
  };
}

function freshInput(n: number) {
  return {
    deploymentId: `app${n}-y${n}`,
    appName: `app${n}`,
    mode: 'forward-auth' as const,
    host: `app${n}.example.com`,
  };
}

beforeEach(() => {
  clock = 0;
  sleeps = [];
  fake = new FakeAuthentik(() => clock);
  fake.install();
});

afterEach(() => {
  fake.restore();
});

describe('Authentik call retries (#775)', () => {
  test('a gate update whose first responses exceed the timeout is retried and succeeds', async () => {
    fake.hangs.set('PATCH /api/v3/providers/proxy/201/', 2);
    const result = await provisioner().provision(reuseInput(1));

    expect(result.middleware?.name).toBe('ak-hola-app1-x1');
    expect(fake.count('PATCH', '/api/v3/providers/proxy/201/')).toBe(3);
    expect(sleeps).toEqual([1000, 2000]); // exponential backoff, no jitter with random() = 0
    expect(fake.outpost.providers).toEqual([201]);
  });

  test('a gateway error (503) on an idempotent call is retried', async () => {
    fake.failures.set('GET /api/v3/outposts/instances/', [503, 502]);
    await provisioner().provision(reuseInput(1));
    expect(fake.count('GET', '/api/v3/outposts/instances/')).toBe(3);
    expect(fake.outpost.providers).toEqual([201]);
  });

  test('a 500 is an answer, not a stall: reported at once', async () => {
    fake.failures.set('PATCH /api/v3/providers/proxy/201/', [500]);
    await expect(provisioner().provision(reuseInput(1))).rejects.toThrow(
      'PATCH /api/v3/providers/proxy/201/ failed: 500',
    );
    expect(fake.count('PATCH', '/api/v3/providers/proxy/201/')).toBe(1);
    expect(sleeps).toEqual([]);
  });

  test('a creating POST that times out is not repeated, and the error says so', async () => {
    fake.hangs.set('POST /api/v3/providers/proxy/', 1);
    const error = await provisioner()
      .provision(freshInput(1))
      .then(
        () => undefined,
        (e: Error) => e,
      );

    expect(error).toBeDefined();
    expect(fake.count('POST', '/api/v3/providers/proxy/')).toBe(1);
    expect(error!.message).toContain('Authentik POST /api/v3/providers/proxy/ timed out after 25 ms');
    expect(error!.message).toContain('not retried');
    expect(error!.message).toContain('HOLA_AUTHENTIK_FETCH_TIMEOUT_MS');
  });

  test('a creating POST answered 503 is not repeated either', async () => {
    fake.failures.set('POST /api/v3/core/applications/', [503]);
    await expect(provisioner().provision(freshInput(1))).rejects.toThrow('failed to create Authentik application');
    expect(fake.count('POST', '/api/v3/core/applications/')).toBe(1);
    expect(fake.count('POST', '/api/v3/providers/proxy/')).toBe(1);
  });

  test('exhausted retries name Authentik, the call and the timeout setting', async () => {
    fake.hangs.set('PATCH /api/v3/providers/proxy/201/', 99);
    const error = await provisioner()
      .provision(reuseInput(1))
      .then(
        () => undefined,
        (e: Error) => e,
      );

    expect(error).toBeDefined();
    expect(fake.count('PATCH', '/api/v3/providers/proxy/201/')).toBe(4);
    expect(error!.message).toContain('Authentik PATCH /api/v3/providers/proxy/201/ timed out after 25 ms');
    expect(error!.message).toContain('gave up after 4 attempts');
    expect(error!.message).toContain('HOLA_AUTHENTIK_FETCH_TIMEOUT_MS=25 ms');
    expect(sleeps).toEqual([1000, 2000, 4000]);
  });

  test('concurrent starts of several forward-auth apps against a slow Authentik all succeed', async () => {
    fake.outpostReadDelayMs = 5; // every outpost read is in flight while the others start
    for (let n = 1; n <= 5; n++) fake.hangs.set(`PATCH /api/v3/providers/proxy/${200 + n}/`, 1);
    fake.hangs.set('GET /api/v3/outposts/instances/', 2);
    const svc = provisioner();

    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => svc.provision(reuseInput(n))));

    expect(results.map((r) => r.middleware?.name)).toEqual([1, 2, 3, 4, 5].map((n) => `ak-hola-app${n}-x${n}`));
    // No start dropped another's provider from the shared outpost's list.
    expect([...fake.outpost.providers].sort()).toEqual([201, 202, 203, 204, 205]);
  });

  test('concurrent first installs neither duplicate a create nor lose an outpost binding', async () => {
    fake.outpostReadDelayMs = 5;
    const svc = provisioner();
    const results = await Promise.all([1, 2, 3].map((n) => svc.provision(freshInput(n))));

    expect(fake.count('POST', '/api/v3/providers/proxy/')).toBe(3);
    expect(fake.count('POST', '/api/v3/core/applications/')).toBe(3);
    const pks = results.map((r) => r.ref.providerPk!).sort();
    expect([...fake.outpost.providers].sort()).toEqual(pks);
  });

  test('concurrent first installs restricted to the same new group create it once', async () => {
    fake.outpostReadDelayMs = 5;
    fake.groupReadDelayMs = 30; // both lookups are in flight before either creates
    const svc = provisioner();
    await Promise.all(
      [1, 2].map((n) => svc.provision({ ...freshInput(n), forwardAuth: { allowedGroups: ['finance'] } })),
    );
    expect(fake.count('POST', '/api/v3/core/groups/')).toBe(1);
    expect(fake.count('POST', '/api/v3/policies/bindings/')).toBe(2);
  });

  test('only state-setting POSTs count as idempotent', () => {
    expect(isIdempotentAuthentikCall('PATCH', '/api/v3/providers/proxy/7/')).toBe(true);
    expect(isIdempotentAuthentikCall('GET', '/api/v3/core/groups/?name=x')).toBe(true);
    expect(isIdempotentAuthentikCall('DELETE', '/api/v3/core/applications/x/')).toBe(true);
    expect(
      isIdempotentAuthentikCall(
        'POST',
        '/api/v3/rbac/permissions/assigned_by_roles/5b0b3c1e-8d2a-4c61-9f3e-2a7d1c0e9b44/assign/',
      ),
    ).toBe(true);
    expect(isIdempotentAuthentikCall('POST', '/api/v3/core/groups/abc/add_user/')).toBe(true);
    expect(isIdempotentAuthentikCall('POST', '/api/v3/core/users/9/set_password/')).toBe(true);
    for (const create of [
      '/api/v3/providers/proxy/',
      '/api/v3/core/applications/',
      '/api/v3/core/groups/',
      '/api/v3/rbac/roles/',
      '/api/v3/policies/bindings/',
      '/api/v3/core/tokens/',
      '/api/v3/core/users/9/recovery/',
    ]) {
      expect(isIdempotentAuthentikCall('POST', create)).toBe(false);
    }
  });
});

describe('waiting for a restarting Authentik (#774)', () => {
  test('waits until the readiness probe answers, then reports ready', async () => {
    fake.downUntil = 45_000;
    const waiting: string[] = [];
    const readiness = await provisioner().waitUntilReady({ onWaiting: (d) => void waiting.push(d) });

    expect(readiness).toEqual({ ready: true, boundMs: 120_000 });
    expect(clock).toBeGreaterThanOrEqual(45_000);
    expect(waiting).toEqual(['Authentik answered 503']); // told once, not on every poll
    expect(fake.apiCalls()).toEqual([]); // probes only, no API call
    expect(Math.max(...sleeps)).toBe(10_000); // polling backs off to its cap
  });

  test('gives up at the bound and says why', async () => {
    fake.downUntil = Infinity;
    const readiness = await provisioner({ readyTimeoutMs: 30_000 }).waitUntilReady();
    expect(readiness).toEqual({ ready: false, boundMs: 30_000, detail: 'Authentik answered 503' });
    expect(clock).toBe(30_000);
  });

  test('timeoutMs 0 probes exactly once', async () => {
    fake.downUntil = Infinity;
    const readiness = await provisioner().waitUntilReady({ timeoutMs: 0 });
    expect(readiness.ready).toBe(false);
    expect(fake.count('GET', '/-/health/ready/')).toBe(1);
    expect(sleeps).toEqual([]);
  });

  test('an unreachable Authentik is not ready; a probe that times out is not ready', async () => {
    fake.unreachable = true;
    expect((await provisioner().waitUntilReady({ timeoutMs: 0 })).detail).toContain('Authentik is unreachable');
    fake.unreachable = false;
    fake.hangs.set('GET /-/health/ready/', 1);
    expect((await provisioner().waitUntilReady({ timeoutMs: 0 })).detail).toBe('Authentik did not answer within 25 ms');
  });

  test('concurrent waiters share one probe', async () => {
    const svc = provisioner();
    const [a, b, c] = await Promise.all([svc.waitUntilReady(), svc.waitUntilReady(), svc.waitUntilReady()]);
    expect([a.ready, b.ready, c.ready]).toEqual([true, true, true]);
    expect(fake.count('GET', '/-/health/ready/')).toBe(1);
  });

  test('the health check reports the state now, without retrying', async () => {
    fake.failures.set('GET /api/v3/admin/version/', [503]);
    const health = await provisioner().healthCheck();
    expect(health.healthy).toBe(false);
    expect(fake.count('GET', '/api/v3/admin/version/')).toBe(1);
  });
});
