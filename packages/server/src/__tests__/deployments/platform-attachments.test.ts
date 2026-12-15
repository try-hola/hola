/**
 * Platform attachments to per-app networks (spec 012, ADR 0008): which
 * platform services a deployment is entitled to on its own network, and the
 * reconciler that makes Docker match.
 */

import { describe, test, expect } from 'bun:test';

import { MockDockerService } from '../../services/core/docker';
import {
  PlatformAttachmentReconciler,
  attachIntervalMs,
  desiredAttachments,
  isAppNetwork,
  platformContainers,
  resolveIsolationMode,
  type ReconcileTarget,
} from '../../services/core/platform-attachments';

const containers = platformContainers({});
const base = { network: 'app-x', traefikRoute: false, contractChannel: false, ssoEnabled: true, identityPublicUrlSet: true };

describe('resolveIsolationMode', () => {
  test('unset and enforce are enforce', () => {
    expect(resolveIsolationMode(undefined)).toEqual({ mode: 'enforce' });
    expect(resolveIsolationMode('')).toEqual({ mode: 'enforce' });
    expect(resolveIsolationMode(' Enforce ')).toEqual({ mode: 'enforce' });
  });
  test('legacy is legacy', () => {
    expect(resolveIsolationMode('legacy')).toEqual({ mode: 'legacy' });
  });
  test('an unknown value fails closed to enforce with a warning', () => {
    const r = resolveIsolationMode('off');
    expect(r.mode).toBe('enforce');
    expect(r.warning).toContain("'off'");
  });
});

describe('platformContainers', () => {
  test('production names by default, env overrides for the dev overlay', () => {
    expect(containers).toEqual({ traefik: 'traefik', server: 'hola-server', ldap: 'authentik-ldap', identity: 'authentik-server' });
    expect(platformContainers({ HOLA_SERVER_CONTAINER: 'hola-server-dev' }).server).toBe('hola-server-dev');
  });
});

describe('desiredAttachments', () => {
  const reasons = (input: Partial<typeof base> & { authMode?: string }) =>
    desiredAttachments({ ...base, ...input }, containers).map((a) => `${a.container}:${a.reason}`);

  test('an ordinary routed app gets Traefik only', () => {
    expect(reasons({ traefikRoute: true })).toEqual(['traefik:routing']);
  });
  test('a tailscale-only app with no channel gets nothing', () => {
    expect(reasons({})).toEqual([]);
  });
  test('a brokered-contract provider gets the API server', () => {
    expect(reasons({ traefikRoute: true, contractChannel: true })).toEqual(['traefik:routing', 'hola-server:contract']);
  });
  test('a native-ldap app gets the LDAP outpost, only with SSO on', () => {
    expect(reasons({ authMode: 'native-ldap' })).toEqual(['authentik-ldap:directory']);
    expect(reasons({ authMode: 'native-ldap', ssoEnabled: false })).toEqual([]);
  });
  test('a native-oidc app gets the identity provider ONLY when no public URL is configured', () => {
    expect(reasons({ authMode: 'native-oidc' })).toEqual([]);
    expect(reasons({ authMode: 'native-oidc', identityPublicUrlSet: false })).toEqual(['authentik-server:identity']);
  });
  test('forward-auth needs no channel: Traefik asks the outpost, not the app', () => {
    expect(reasons({ traefikRoute: true, authMode: 'forward-auth' })).toEqual(['traefik:routing']);
  });
});

describe('isAppNetwork', () => {
  test('app-owned networks only', () => {
    expect(isAppNetwork('app-x')).toBe(true);
    expect(isAppNetwork('hola-x_default')).toBe(true);
    expect(isAppNetwork('hola')).toBe(false);
    expect(isAppNetwork('hola-identity')).toBe(false);
    expect(isAppNetwork('bridge')).toBe(false);
  });
});

describe('attachIntervalMs', () => {
  test('60 s by default, overridable, 0 disables, junk falls back', () => {
    expect(attachIntervalMs(undefined)).toBe(60_000);
    expect(attachIntervalMs('5000')).toBe(5000);
    expect(attachIntervalMs('0')).toBe(0);
    expect(attachIntervalMs('nope')).toBe(60_000);
  });
});

function setup() {
  const docker = new MockDockerService();
  for (const c of Object.values(containers)) docker.containerAttachments.set(c, new Set(['hola']));
  const reconciler = new PlatformAttachmentReconciler(docker, containers);
  const target = (attachments: ReconcileTarget['attachments'], network = 'app-x'): ReconcileTarget => ({
    deploymentId: network.replace(/^app-/, ''),
    projectName: `hola-${network.replace(/^app-/, '')}`,
    network,
    attachments,
  });
  return { docker, reconciler, target };
}

describe('PlatformAttachmentReconciler', () => {
  test('connects a missing attachment and leaves hola alone', async () => {
    const { docker, reconciler, target } = setup();
    const r = await reconciler.reconcileDeployment(target([{ container: 'traefik', network: 'app-x', reason: 'routing' }]));
    expect(r.connected.map((a) => a.container)).toEqual(['traefik']);
    expect([...docker.containerAttachments.get('traefik')!].sort()).toEqual(['app-x', 'hola']);
    expect(docker.containerAttachments.get('hola-server')!.has('app-x')).toBe(false);
  });

  test('disconnects a stale attachment (a grant was revoked)', async () => {
    const { docker, reconciler, target } = setup();
    docker.containerAttachments.get('hola-server')!.add('app-x');
    const r = await reconciler.reconcileDeployment(target([]));
    expect(r.disconnected).toEqual([{ container: 'hola-server', network: 'app-x' }]);
    expect(docker.containerAttachments.get('hola-server')!.has('app-x')).toBe(false);
  });

  test('is a no-op when Docker already matches', async () => {
    const { docker, reconciler, target } = setup();
    docker.containerAttachments.get('traefik')!.add('app-x');
    await reconciler.reconcileDeployment(target([{ container: 'traefik', network: 'app-x', reason: 'routing' }]));
    expect(docker.networkAttachCalls).toEqual([]);
  });

  test('refuses to attach when a container of another project sits on the app network, and detaches instead', async () => {
    const { docker, reconciler, target } = setup();
    docker.containerAttachments.get('traefik')!.add('app-x');
    docker.existingNetworks.set('app-x', [
      { id: '1', name: 'hola-x-app-1', project: 'hola-x', service: 'app', state: 'running' },
      { id: '2', name: 'intruder', project: 'hola-evil', service: 'spy', state: 'running' },
    ]);
    const r = await reconciler.reconcileDeployment(target([{ container: 'traefik', network: 'app-x', reason: 'routing' }]));
    expect(r.refused).toContain('hola-evil');
    expect(r.connected).toEqual([]);
    expect(docker.containerAttachments.get('traefik')!.has('app-x')).toBe(false);
  });

  test('refuses when an app container is named like a platform service', async () => {
    const { docker, reconciler, target } = setup();
    docker.existingNetworks.set('app-x', [{ id: '1', name: 'hola-server', project: 'hola-x', service: 'api', state: 'running' }]);
    const r = await reconciler.reconcileDeployment(target([{ container: 'traefik', network: 'app-x', reason: 'routing' }]));
    expect(r.refused).toContain('named like a platform service');
  });

  test('the real platform container on the network is not a reason to refuse', async () => {
    const { docker, reconciler, target } = setup();
    docker.existingNetworks.set('app-x', [{ id: '9', name: 'traefik', project: 'hola', service: 'traefik', state: 'running' }]);
    const r = await reconciler.reconcileDeployment(target([{ container: 'traefik', network: 'app-x', reason: 'routing' }]));
    expect(r.refused).toBeUndefined();
  });

  test('a missing platform container or a Docker refusal is reported, never thrown', async () => {
    const { docker, reconciler, target } = setup();
    docker.containerAttachments.delete('traefik');
    docker.failAttach = (op, _n, c) => op === 'connect' && c === 'hola-server';
    const r = await reconciler.reconcileDeployment(
      target([
        { container: 'traefik', network: 'app-x', reason: 'routing' },
        { container: 'hola-server', network: 'app-x', reason: 'contract' },
      ]),
    );
    expect(r.connected).toEqual([]);
    expect(r.errors.join('\n')).toContain("'traefik' does not exist");
    expect(r.errors.join('\n')).toContain('could not attach hola-server');
  });

  test('a Docker outage while listing the network is reported and changes nothing', async () => {
    const { docker, reconciler, target } = setup();
    docker.failNetworkChecks = true;
    const r = await reconciler.reconcileDeployment(target([{ container: 'traefik', network: 'app-x', reason: 'routing' }]));
    expect(r.errors.length).toBeGreaterThan(0);
    expect(docker.networkAttachCalls).toEqual([]);
  });

  test('detachAll removes every platform container from the given networks only', async () => {
    const { docker, reconciler } = setup();
    docker.containerAttachments.get('traefik')!.add('app-x').add('app-y');
    docker.containerAttachments.get('hola-server')!.add('app-x');
    expect(await reconciler.detachAll(['app-x'])).toEqual([]);
    expect([...docker.containerAttachments.get('traefik')!].sort()).toEqual(['app-y', 'hola']);
    expect([...docker.containerAttachments.get('hola-server')!]).toEqual(['hola']);
  });

  test('reconcileAll detaches the platform from app networks no deployment claims, never from hola', async () => {
    const { docker, reconciler, target } = setup();
    docker.containerAttachments.get('traefik')!.add('app-gone');
    await reconciler.reconcileAll([target([{ container: 'traefik', network: 'app-x', reason: 'routing' }])]);
    expect([...docker.containerAttachments.get('traefik')!].sort()).toEqual(['app-x', 'hola']);
  });

  // Review finding: a compose SERVICE name is a DNS alias on the network, so an
  // app service called like a platform container answers for it even when the
  // container itself has Compose's generated name.
  test('refuses when an app SERVICE is named like a platform service (any case)', async () => {
    const { docker, reconciler, target } = setup();
    docker.existingNetworks.set('app-x', [{ id: '1', name: 'hola-x-authentik-server-1', project: 'hola-x', service: 'Authentik-Server', state: 'running' }]);
    const r = await reconciler.reconcileDeployment(target([{ container: 'traefik', network: 'app-x', reason: 'routing' }]));
    expect(r.refused).toContain('named like a platform service');
    expect(r.connected).toEqual([]);
  });

  // Review finding: a pre-012 install whose compose named its default network
  // `hola` made `defaultNetworkName` answer `hola`; a refusal (or the app's
  // `down`) then detached every platform container from the platform network.
  test('never attaches to or detaches from a platform network, even when a target names one', async () => {
    const { docker, reconciler, target } = setup();
    docker.existingNetworks.set('hola', [{ id: '2', name: 'other-app-1', project: 'hola-other', service: 'web', state: 'running' }]);
    const r = await reconciler.reconcileDeployment(target([], 'hola'));
    expect(r.refused).toContain('platform network');
    expect(docker.networkAttachCalls).toEqual([]);
    for (const c of Object.values(containers)) expect(docker.containerAttachments.get(c)!.has('hola')).toBe(true);
  });

  test('detachAll skips platform networks and still detaches the app network', async () => {
    const { docker, reconciler } = setup();
    docker.containerAttachments.get('traefik')!.add('app-x').add('hola-identity');
    expect(await reconciler.detachAll(['hola', 'app-x', 'hola-identity', 'bridge'])).toEqual([]);
    expect([...docker.containerAttachments.get('traefik')!].sort()).toEqual(['hola', 'hola-identity']);
    expect(docker.networkAttachCalls).toEqual([{ op: 'disconnect', network: 'app-x', container: 'traefik' }]);
  });

  test('a recreated Traefik (no app networks) is re-attached by the next pass (SC-004)', async () => {
    const { docker, reconciler, target } = setup();
    const t = target([{ container: 'traefik', network: 'app-x', reason: 'routing' }]);
    await reconciler.reconcileAll([t]);
    docker.containerAttachments.set('traefik', new Set(['hola'])); // recreated
    await reconciler.reconcileAll([t]);
    expect(docker.containerAttachments.get('traefik')!.has('app-x')).toBe(true);
  });
});
