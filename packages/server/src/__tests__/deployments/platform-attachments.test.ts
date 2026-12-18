/**
 * Platform attachments to per-app networks (spec 012, ADR 0008): which
 * platform services a deployment is entitled to on its own network, and the
 * reconciler that makes Docker match.
 */

import { describe, test, expect } from 'bun:test';

import { MockDockerService, endpointFromInspect } from '../../services/core/docker';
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
    expect(containers).toEqual({
      traefik: 'traefik',
      server: 'hola-server',
      ldap: 'authentik-ldap',
      identity: 'authentik-server',
      contracts: 'hola-contracts',
      contractsAlias: 'hola-server',
      mcp: 'hola-mcp-gateway',
    });
    expect(platformContainers({ HOLA_SERVER_CONTAINER: 'hola-server-dev' }).server).toBe('hola-server-dev');
    expect(platformContainers({ HOLA_CONTRACTS_CONTAINER: 'hola-contracts-dev' }).contracts).toBe('hola-contracts-dev');
  });

  // hola#660: the gateway answers, on a provider's network, to whatever host the
  // provider's HOLA_API_URL names, so an override keeps the channel reachable.
  test('the gateway alias is the host of the provider API URL; a forwarding loop falls back to the default', () => {
    expect(platformContainers({ HOLA_INTERNAL_API_URL: 'http://api.internal:3001' }).contractsAlias).toBe('api.internal');
    expect(platformContainers({ HOLA_INTERNAL_API_URL: 'http://hola-api:3001' }).contractsAlias).toBe('hola-server');
    expect(platformContainers({ HOLA_INTERNAL_API_URL: 'not a url' }).contractsAlias).toBe('hola-server');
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
  // hola#660: the provider reaches the contract channel through the gateway,
  // which forwards `/api/contracts/` only, and never joins the API server.
  test('a brokered-contract provider gets the contract gateway, answering as the API host, never the API server', () => {
    expect(reasons({ traefikRoute: true, contractChannel: true })).toEqual(['traefik:routing', 'hola-contracts:contract']);
    const contract = desiredAttachments({ ...base, contractChannel: true }, containers).find((a) => a.reason === 'contract');
    expect(contract?.aliases).toEqual(['hola-server']);
    expect(desiredAttachments({ ...base, traefikRoute: true, contractChannel: true }, containers).some((a) => a.container === 'hola-server')).toBe(false);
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

  test('the contract gateway is attached with its alias, and a pre-gateway API server attachment is detached (hola#660)', async () => {
    const { docker, reconciler, target } = setup();
    docker.containerAttachments.get('hola-server')!.add('app-x'); // attached before the gateway existed
    const r = await reconciler.reconcileDeployment(target(desiredAttachments({ ...base, contractChannel: true }, containers)));
    expect(r.connected.map((a) => a.container)).toEqual(['hola-contracts']);
    expect(docker.attachAliases.get('hola-contracts@app-x')).toEqual(['hola-server']);
    expect(r.disconnected).toEqual([{ container: 'hola-server', network: 'app-x' }]);
    expect(docker.containerAttachments.get('hola-server')!.has('app-x')).toBe(false);
  });

  test('refuses when an app container is named like the gateway or its upstream (hola#660)', async () => {
    for (const name of ['hola-contracts', 'hola-api']) {
      const { docker, reconciler, target } = setup();
      docker.existingNetworks.set('app-x', [{ id: '1', name: `hola-x-${name}-1`, project: 'hola-x', service: name, state: 'running' }]);
      const r = await reconciler.reconcileDeployment(target(desiredAttachments({ ...base, contractChannel: true }, containers)));
      expect(r.refused).toContain('named like a platform service');
      expect(r.connected).toEqual([]);
    }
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

/**
 * The reconciler judges the names Docker itself records for every container on
 * the app's network (hostname, aliases, DNSNames), not the compose file, so a
 * release that predates the validator's rules is still caught at attach time
 * and on every later pass.
 */
describe('PlatformAttachmentReconciler: DNS names on the app network', () => {
  const ID = 'gitea-3f9a2c7b';
  const NET = `app-${ID}`;
  const routing = [{ container: 'traefik', network: NET, reason: 'routing' as const }];
  const tgt = (foreignRoutingNames?: string[]): ReconcileTarget => ({
    deploymentId: ID,
    projectName: `hola-${ID}`,
    network: NET,
    attachments: routing,
    ...(foreignRoutingNames ? { foreignRoutingNames } : {}),
  });
  const member = (over: Record<string, unknown> = {}) => ({
    id: 'c0ffee000001aa', name: `hola-${ID}-side-1`, project: `hola-${ID}`, service: 'side', state: 'running', ...over,
  });
  function on(members: Array<ReturnType<typeof member>>, opts: { traefikAttached?: boolean } = {}) {
    const docker = new MockDockerService();
    for (const c of Object.values(containers)) docker.containerAttachments.set(c, new Set(['hola']));
    if (opts.traefikAttached) docker.containerAttachments.get('traefik')!.add(NET);
    docker.existingNetworks.set(NET, members);
    return { docker, reconciler: new PlatformAttachmentReconciler(docker, containers) };
  }

  test.each(['authentik-server', 'hola-web', 'hola-api', 'authentik-postgres'])(
    'a container whose hostname registers %s is refused, and an existing attachment is detached',
    async (name) => {
      const { docker, reconciler } = on([member({ hostname: name })], { traefikAttached: true });
      const r = await reconciler.reconcileDeployment(tgt());
      expect(r.refused).toContain(`'${name}'`);
      expect(r.refused).toContain('named like a platform service');
      expect(r.connected).toEqual([]);
      expect(r.disconnected).toEqual([{ container: 'traefik', network: NET }]);
      expect(docker.containerAttachments.get('traefik')!.has(NET)).toBe(false);
    },
  );

  test('a platform name in DNSNames is refused in any case and with a trailing dot', async () => {
    for (const dns of ['Authentik-Server', 'HOLA-WEB.', 'hola-contracts']) {
      const { reconciler } = on([member({ dnsNames: [`hola-${ID}-side-1`, 'side', dns] })]);
      expect((await reconciler.reconcileDeployment(tgt())).refused).toContain(`'${dns}'`);
    }
  });

  test("an alias equal to another deployment's routing name is refused, whatever its shape", async () => {
    const { reconciler } = on([member({ aliases: [`hola-${ID}-side-1`, 'side', 'Old-Install'] })]);
    const r = await reconciler.reconcileDeployment(tgt(['old-install', 'uptime-kuma-0a1b2c3d']));
    expect(r.refused).toContain("another deployment's routing name");
    expect(r.connected).toEqual([]);
  });

  test('an id-shaped name that is no deployment\'s routing name does not detach an existing release', async () => {
    // The validator refuses the shape in new releases; at runtime only real
    // routing names count, so an older release named like `backup-20240101`
    // keeps its route.
    const { docker, reconciler } = on([member({ dnsNames: ['side', 'backup-20240101'] })], { traefikAttached: true });
    const r = await reconciler.reconcileDeployment(tgt(['nextcloud-deadbeef']));
    expect(r.refused).toBeUndefined();
    expect(docker.containerAttachments.get('traefik')!.has(NET)).toBe(true);
  });

  test('the same name is refused once a deployment with that id exists', async () => {
    const { reconciler } = on([member({ dnsNames: ['side', 'backup-20240101'] })]);
    expect((await reconciler.reconcileDeployment(tgt(['backup-20240101']))).refused).toContain("another deployment's routing name");
  });

  test("the app's own routing name on its ingress container is not a refusal", async () => {
    const { docker, reconciler } = on([member({ service: 'web', name: `hola-${ID}-web-1`, aliases: [`hola-${ID}-web-1`, 'web', ID], dnsNames: [`hola-${ID}-web-1`, 'web', ID.toUpperCase()] })]);
    const r = await reconciler.reconcileDeployment(tgt(['other-1a2b3c4d']));
    expect(r.refused).toBeUndefined();
    expect(r.connected.map((a) => a.container)).toEqual(['traefik']);
    expect(docker.containerAttachments.get('traefik')!.has(NET)).toBe(true);
  });

  test('a dotted name is refused (a qualified platform name, or an external host)', async () => {
    for (const dns of ['authentik-server.hola', 'acme-v02.api.letsencrypt.org']) {
      const { reconciler } = on([member({ dnsNames: ['side', dns] })]);
      expect((await reconciler.reconcileDeployment(tgt())).refused).toContain('contains a dot');
    }
  });

  test('a non-ASCII alias that Docker folds into a platform name is refused', async () => {
    // Docker compares names after Go's per-code-point lowercase: U+0130 → 'i'.
    const folded = 'authent\u0130k-server';
    const { docker, reconciler } = on([member({ aliases: [`hola-${ID}-side-1`, 'side', folded] })], { traefikAttached: true });
    const r = await reconciler.reconcileDeployment(tgt());
    expect(r.refused).toContain('named like a platform service');
    expect(docker.containerAttachments.get('traefik')!.has(NET)).toBe(false);
  });

  test('any other name that is not a plain ASCII label is refused', async () => {
    for (const dns of ['caf\u00e9', 'po\u017ftgres', ' side', '${CN}']) {
      const { reconciler } = on([member({ dnsNames: ['side', dns] })]);
      expect((await reconciler.reconcileDeployment(tgt())).refused).toContain('not a plain ASCII DNS name');
    }
  });

  test('a domainname is refused', async () => {
    const { reconciler } = on([member({ hostname: 'side', domainname: 'example.test' })]);
    expect((await reconciler.reconcileDeployment(tgt())).refused).toContain("'side.example.test'");
  });

  test('ordinary names attach', async () => {
    const { reconciler } = on([member(), member({ id: 'c0ffee000002bb', name: `hola-${ID}-db-1`, service: 'db' })]);
    const r = await reconciler.reconcileDeployment(tgt(['other-1a2b3c4d']));
    expect(r.refused).toBeUndefined();
    expect(r.connected.map((a) => a.container)).toEqual(['traefik']);
  });

  test('when the names cannot be read it fails closed: nothing attached, an existing attachment detached', async () => {
    const { docker, reconciler } = on([member()], { traefikAttached: true });
    docker.failEndpointInspect = true;
    const r = await reconciler.reconcileDeployment(tgt());
    expect(r.refused).toContain('could not be read');
    expect(r.errors.join('\n')).toContain(NET);
    expect(r.connected).toEqual([]);
    expect(docker.containerAttachments.get('traefik')!.has(NET)).toBe(false);
  });

  test('every pass re-checks: a name that appears after attaching detaches the platform', async () => {
    const { docker, reconciler } = on([member()]);
    await reconciler.reconcileAll([tgt()]);
    expect(docker.containerAttachments.get('traefik')!.has(NET)).toBe(true);
    docker.existingNetworks.set(NET, [member({ hostname: 'authentik-server' })]);
    const results = await reconciler.reconcileAll([tgt()]);
    expect(results.get(ID)?.refused).toContain('authentik-server');
    expect(docker.containerAttachments.get('traefik')!.has(NET)).toBe(false);
  });
});

describe('endpointFromInspect', () => {
  // Shape measured from `docker inspect` on Docker 29 (trimmed).
  const inspected = {
    Id: '2012e31fe7ae8dde5758f72c01ca1b3b0906cd383426eae8958902daec00003e',
    Name: '/hola-x-web-1',
    State: { Status: 'exited' },
    Config: { Hostname: 'Authentik-Server', Domainname: 'example.test', Labels: { 'com.docker.compose.project': 'hola-x', 'com.docker.compose.service': 'web' } },
    NetworkSettings: {
      Networks: {
        'app-x': { Aliases: ['hola-x-web-1', 'web', 'Foo.Bar'], DNSNames: ['hola-x-web-1', 'web', 'Foo.Bar', '2012e31fe7ae', 'Authentik-Server'] },
        other: { Aliases: ['elsewhere'], DNSNames: ['elsewhere'] },
      },
    },
  };

  test('reads the names on the requested network only', () => {
    expect(endpointFromInspect(inspected, 'app-x')).toEqual({
      id: inspected.Id,
      name: 'hola-x-web-1',
      project: 'hola-x',
      service: 'web',
      state: 'exited',
      hostname: 'Authentik-Server',
      domainname: 'example.test',
      aliases: ['hola-x-web-1', 'web', 'Foo.Bar'],
      dnsNames: ['hola-x-web-1', 'web', 'Foo.Bar', '2012e31fe7ae', 'Authentik-Server'],
      ipv4Address: '',
      deploymentLabel: '',
    });
  });

  test('a container not on the network, or with no labels, yields empty names rather than a guess', () => {
    const ep = endpointFromInspect({ ...inspected, Config: { Hostname: 'h' } }, 'missing');
    expect(ep).toMatchObject({ project: '', service: '', aliases: [], dnsNames: [], hostname: 'h' });
    expect(endpointFromInspect(null, 'app-x')).toBeUndefined();
  });
});


// ---- spec 002, slice 02: the `mcp` row (D02-9) ---------------------------------------------------

describe('desiredAttachments: the mcp row', () => {
  const mcpRows = (input: Partial<typeof base> & { mcpServices?: string[] }) =>
    desiredAttachments({ ...base, ...input }, containers).filter((a) => a.reason === 'mcp');

  test('no consented service: no row', () => {
    expect(mcpRows({})).toEqual([]);
    expect(mcpRows({ mcpServices: [] })).toEqual([]);
  });
  test('consented services: one row for the gateway, no alias, gated on those services (deduplicated)', () => {
    const rows = mcpRows({ mcpServices: ['api', 'api', 'tools'] });
    expect(rows).toEqual([{ container: 'hola-mcp-gateway', network: 'app-x', reason: 'mcp', whenServicesRunning: ['api', 'tools'] }]);
    expect(rows[0]!.aliases).toBeUndefined();
  });
  test('it is independent of the other channels', () => {
    const all = desiredAttachments({ ...base, traefikRoute: true, contractChannel: true, mcpServices: ['api'] }, containers).map((a) => a.reason);
    expect(all).toEqual(['routing', 'contract', 'mcp']);
  });
});

describe('PlatformAttachmentReconciler: the mcp channel', () => {
  const ID = 'notes-3f9a2c7b';
  const NET = `app-${ID}`;
  const row = { container: 'hola-mcp-gateway', network: NET, reason: 'mcp' as const, whenServicesRunning: ['api'] };
  const tgt = (attachments: ReconcileTarget['attachments'] = [row]): ReconcileTarget => ({ deploymentId: ID, projectName: `hola-${ID}`, network: NET, attachments });
  const svc = (over: Record<string, unknown> = {}) => ({
    id: 'c0ffee000002bb', name: `hola-${ID}-api-1`, project: `hola-${ID}`, service: 'api', state: 'running', ipv4Address: '172.30.0.10', deploymentLabel: ID, ...over,
  });
  function on(members: Array<ReturnType<typeof svc>>) {
    const docker = new MockDockerService();
    for (const c of Object.values(containers)) docker.containerAttachments.set(c, new Set(['hola']));
    docker.existingNetworks.set(NET, members);
    const seen: Array<[string, unknown]> = [];
    const reconciler = new PlatformAttachmentReconciler(docker, containers, (id, o) => seen.push([id, o]));
    return { docker, reconciler, seen };
  }

  test('a running consented service gets the gateway attached, with no alias', async () => {
    const { docker, reconciler, seen } = on([svc()]);
    const r = await reconciler.reconcileDeployment(tgt());
    expect(r.connected.map((a) => a.container)).toEqual(['hola-mcp-gateway']);
    expect(docker.containerAttachments.get('hola-mcp-gateway')!.has(NET)).toBe(true);
    expect(r.mcp).toEqual({ services: { api: 'ok' }, gatewayPresent: true });
    expect(seen).toEqual([[ID, r.mcp]]);
  });

  test('no running service: nothing is attached, an existing attachment is detached, and the reason is named', async () => {
    const { docker, reconciler } = on([svc({ state: 'exited' })]);
    docker.containerAttachments.get('hola-mcp-gateway')!.add(NET);
    const r = await reconciler.reconcileDeployment(tgt());
    expect(r.connected).toEqual([]);
    expect(r.disconnected).toEqual([{ container: 'hola-mcp-gateway', network: NET }]);
    expect(r.mcp?.services).toEqual({ api: 'not-running' });
  });

  test('two replicas: not attached, named multi-replica', async () => {
    const { reconciler } = on([svc(), svc({ id: 'c0ffee000003cc', name: `hola-${ID}-api-2` })]);
    const r = await reconciler.reconcileDeployment(tgt());
    expect(r.connected).toEqual([]);
    expect(r.mcp?.services).toEqual({ api: 'multi-replica' });
  });

  test('a running service with no readable IPv4 address is not attached', async () => {
    const { reconciler } = on([svc({ ipv4Address: '' })]);
    const r = await reconciler.reconcileDeployment(tgt());
    expect(r.connected).toEqual([]);
    expect(r.mcp?.services).toEqual({ api: 'unreadable' });
  });

  test('a container of another deployment with the same service name is never counted', async () => {
    const { reconciler } = on([svc({ deploymentLabel: 'other-0a1b2c3d' })]);
    expect((await reconciler.reconcileDeployment(tgt())).mcp?.services).toEqual({ api: 'not-running' });
  });

  test('an app container named like the gateway is refused, and the gateway detached', async () => {
    const { docker, reconciler } = on([svc(), svc({ id: 'c0ffee000004dd', name: 'hola-mcp-gateway', service: 'impostor' })]);
    docker.containerAttachments.get('hola-mcp-gateway')!.add(NET);
    const r = await reconciler.reconcileDeployment(tgt());
    expect(r.refused).toContain('named like a platform service');
    expect(r.connected).toEqual([]);
    expect(docker.containerAttachments.get('hola-mcp-gateway')!.has(NET)).toBe(false);
    expect(r.mcp?.refused).toBeDefined();
  });

  test('a hostname equal to the other reserved gateway name is refused', async () => {
    const { reconciler } = on([svc({ hostname: 'hola-mcp-auth' })]);
    expect((await reconciler.reconcileDeployment(tgt())).refused).toContain("'hola-mcp-auth'");
  });

  test('unreadable endpoints fail closed: no mcp row survives, the gateway is detached, the reason is named', async () => {
    const { docker, reconciler } = on([svc()]);
    docker.containerAttachments.get('hola-mcp-gateway')!.add(NET);
    docker.failEndpointInspect = true;
    const r = await reconciler.reconcileDeployment(tgt());
    expect(r.connected).toEqual([]);
    expect(r.refused).toContain('could not be read');
    expect(docker.containerAttachments.get('hola-mcp-gateway')!.has(NET)).toBe(false);
  });

  test('the gateway missing from the host is reported through the observation, with no error line per pass (slice 03, T158)', async () => {
    const { docker, reconciler } = on([svc()]);
    docker.containerAttachments.delete('hola-mcp-gateway');
    const r = await reconciler.reconcileDeployment(tgt());
    expect(r.errors).toEqual([]);
    expect(r.connected).toEqual([]);
    expect(r.mcp?.gatewayPresent).toBe(false);
    // And the same on every later pass.
    expect((await reconciler.reconcileDeployment(tgt())).errors).toEqual([]);
  });

  test('a platform container other than the gateway that is missing is still an error', async () => {
    const { docker, reconciler, target } = setup();
    docker.containerAttachments.delete('traefik');
    const r = await reconciler.reconcileDeployment(target([{ container: 'traefik', network: 'app-x', reason: 'routing' }]));
    expect(r.errors.join('\n')).toContain("platform container 'traefik' does not exist");
  });

  test('reconcileAll detaches the gateway from an app network no deployment claims', async () => {
    const { docker, reconciler } = on([svc()]);
    docker.containerAttachments.get('hola-mcp-gateway')!.add('app-ghost-1a2b3c4d');
    await reconciler.reconcileAll([tgt()]);
    expect(docker.containerAttachments.get('hola-mcp-gateway')!.has('app-ghost-1a2b3c4d')).toBe(false);
    expect(docker.containerAttachments.get('hola-mcp-gateway')!.has('hola')).toBe(true);
  });

  test('a target that asks for no mcp channel reports no observation', async () => {
    const { reconciler, seen } = on([svc()]);
    const r = await reconciler.reconcileDeployment(tgt([]));
    expect(r.mcp).toBeUndefined();
    expect(seen).toEqual([[ID, undefined]]);
  });
});
