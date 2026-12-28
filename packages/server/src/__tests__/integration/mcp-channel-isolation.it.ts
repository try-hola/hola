/**
 * The MCP channel against a REAL Docker daemon (spec 002, slice 02; SC-012, D02-7/D02-9).
 *
 * Proves what the mock-backed suites can only assume. With Hola's own
 * `PlatformAttachmentReconciler` and a stand-in gateway (an `alpine` container named by
 * `HOLA_MCP_GATEWAY_CONTAINER`, whose admin listener is bound to the stand-in `hola` network's
 * address only) and two enabled apps whose MCP services share the Compose service name `api`
 * (a `traefik/whoami` each), plus one app that never enabled MCP:
 *  - (a) a container on an enabled app's network cannot resolve or reach the other app, by name
 *    or by IP, including through the gateway's address on the other app's network;
 *  - (b) it cannot connect to the gateway's admin listener on any of the gateway's addresses;
 *  - (d) the address read by `readMcpEndpointAddress` reaches each deployment's OWN service, so
 *    two same-named services never cross;
 *  - (e) an app that did not enable MCP gets no gateway attachment; no app publishes a host port
 *    and no app shares a network with another;
 *  - (f) with the gateway stopped every app still serves and a new app still deploys;
 *  - disable, revoke, switch to `legacy`, uninstall, a service that never runs, and an app that
 *    answers to the gateway's name each leave the gateway on no app network that should not have it.
 *
 * NOT RUN here (slice 03, needs the real data plane): SC-012 (c), a request from an app to the
 * data plane refused with a valid credential, and the gateway-call half of SC-018.
 *
 * Uses stand-ins under a unique prefix on a stand-in for `hola`; never the real network. Skipped,
 * visibly, when no daemon answers. Not part of the default suite (`bun run test`); run with
 * `bun test ./src/__tests__/integration/mcp-channel-isolation.it.ts`. Needs `alpine:3.20` and
 * `traefik/whoami:v1.11.0`.
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { exec } from 'child_process';
import { promisify } from 'util';
import { mkdtemp, rm, writeFile, mkdir } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { RealDockerService } from '../../services/core/docker';
import { resolvesFrom } from '../helpers/network-probes';
import { anonymousVolumesOf, expectVolumesRemoved } from '../helpers/anonymous-volumes';
import { defaultNetworkName, isolateProjectNetworks } from '../../services/core/compose-network';
import { readMcpEndpointAddress } from '../../services/core/mcp-identity';
import {
  PlatformAttachmentReconciler,
  desiredAttachments,
  type PlatformContainers,
  type ReconcileTarget,
} from '../../services/core/platform-attachments';

const execAsync = promisify(exec);

async function sh(cmd: string): Promise<{ stdout: string; ok: boolean }> {
  try {
    const { stdout } = await execAsync(cmd, { timeout: 120_000 });
    return { stdout, ok: true };
  } catch (error) {
    return { stdout: (error as { stdout?: string }).stdout ?? '', ok: false };
  }
}

const dockerOk = await (async () => {
  const r = await sh('docker version --format "{{.Server.Version}}"');
  return r.ok && r.stdout.trim().length > 0;
})();
if (!dockerOk) console.warn('[spec 002] Docker unavailable: skipping the MCP channel isolation integration test');

const RUN = `t002${Date.now().toString(36)}`;
const SHARED = `${RUN}hola`;
const IMG = 'alpine:3.20';
const WHOAMI = 'traefik/whoami:v1.11.0';
const ADMIN_PORT = 9901;
const CONTAINERS: PlatformContainers = {
  traefik: `${RUN}-traefik`,
  server: `${RUN}-hola-server`,
  ldap: `${RUN}-authentik-ldap`,
  identity: `${RUN}-authentik-server`,
  contracts: `${RUN}-hola-contracts`,
  contractsAlias: `${RUN}-hola-server`,
  mcp: `${RUN}-hola-mcp-gateway`,
};

interface App {
  id: string;
  project: string;
  yaml: string;
  network: string;
}

/** An app whose `api` service is a whoami (answers its own hostname) and carries Hola's deployment label. */
function app(letter: string, api: 'whoami' | 'exits' | 'impostor' = 'whoami'): App {
  const id = `${RUN}-${letter}`;
  const image =
    api === 'whoami' ? `image: ${WHOAMI}\n    command: ["--port", "3000"]` : `image: ${IMG}\n    command: ["true"]`;
  const alias = api === 'impostor' ? `    networks:\n      default:\n        aliases: ["${CONTAINERS.mcp}"]\n` : '';
  const yaml = `services:\n  api:\n    ${image}\n    labels:\n      sh.hola.deployment: ${id}\n${alias}`;
  const isolated = isolateProjectNetworks(yaml, id);
  const project = `hola-${id}`;
  return { id, project, yaml: isolated, network: defaultNetworkName(isolated, project) };
}

describe.skipIf(!dockerOk)('the MCP channel against real Docker (spec 002, slice 02)', () => {
  const docker = new RealDockerService();
  const reconciler = new PlatformAttachmentReconciler(docker, CONTAINERS);
  let dir: string | undefined;
  const A = app('a');
  const B = app('b');
  const C = app('c'); // never enables MCP
  const E = app('e', 'exits'); // its MCP service never runs
  const G = app('g', 'impostor'); // answers to the gateway's name
  const apps = [A, B, C, E, G];
  const created = new Set<string>();

  const target = (a: App, mcp: boolean): ReconcileTarget => ({
    deploymentId: a.id,
    projectName: a.project,
    network: a.network,
    attachments: desiredAttachments(
      {
        network: a.network,
        traefikRoute: false,
        contractChannel: false,
        ssoEnabled: false,
        identityPublicUrlSet: false,
        ...(mcp ? { mcpServices: ['api'] } : {}),
      },
      CONTAINERS,
    ),
  });
  const ctr = (a: App) => `${a.project}-api-1`;
  const gatewayNets = async () => {
    const r = await sh(
      `docker inspect ${CONTAINERS.mcp} --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}'`,
    );
    return r.stdout.trim().split(/\s+/).filter(Boolean).sort();
  };
  const ipOn = async (container: string, net: string) => {
    const ip = (
      await sh(`docker inspect ${container} --format '{{(index .NetworkSettings.Networks "${net}").IPAddress}}'`)
    ).stdout.trim();
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) throw new Error(`${container} has no IPv4 address on ${net}: '${ip}'`);
    return ip;
  };
  /** Run a shell line inside `container`'s network namespace; ok = exit 0. */
  const fromNs = async (container: string, line: string) =>
    await sh(`docker run --rm --init --network container:${container} ${IMG} sh -c '${line}'`);
  const connects = async (container: string, ip: string, port: number) =>
    (await fromNs(container, `timeout 3 nc -z -w 2 ${ip} ${port}`)).ok;
  const pings = async (container: string, ip: string) => (await fromNs(container, `ping -c1 -W2 ${ip}`)).ok;
  /** The body a GET returns, fetched from the gateway stand-in (which holds wget). */
  const fromGateway = async (url: string) => {
    const r = await sh(`docker exec ${CONTAINERS.mcp} wget -q -T 4 -O - ${url}`);
    return r.ok ? r.stdout : null;
  };
  const up = async (a: App) => {
    const appDir = join(dir!, a.id);
    await mkdir(appDir, { recursive: true });
    await writeFile(join(appDir, 'docker-compose.yml'), a.yaml);
    created.add(a.id);
    return docker.composeUp(appDir, a.project, undefined, undefined, { timeoutMs: 120_000 });
  };
  const address = (a: App) =>
    readMcpEndpointAddress(docker, { network: a.network, project: a.project, deploymentId: a.id, service: 'api' });

  beforeAll(async () => {
    expect((await sh(`docker network create ${SHARED}`)).ok).toBe(true);
    // The stand-in gateway: its admin listener is bound to its address on the stand-in `hola` network only.
    expect((await sh(`docker run -d --name ${CONTAINERS.mcp} --network ${SHARED} ${IMG} sleep 900`)).ok).toBe(true);
    const sharedIp = await ipOn(CONTAINERS.mcp, SHARED);
    expect((await sh(`docker exec -d ${CONTAINERS.mcp} nc -ll -s ${sharedIp} -p ${ADMIN_PORT} -e /bin/true`)).ok).toBe(
      true,
    );
    dir = await mkdtemp(join(tmpdir(), 'hola-mcp-it-'));
    for (const a of [A, B, C, E, G]) {
      const res = await up(a);
      expect(res.success).toBe(true);
    }
    // Every enabled app and the one that never enabled MCP, through the real reconciler.
    await reconciler.reconcileAll([target(A, true), target(B, true), target(C, false), target(E, true)]);
  }, 300_000);

  afterAll(async () => {
    const volumes = await anonymousVolumesOf([CONTAINERS.mcp!, ...apps.map((a) => ctr(a))]);
    if (dir) {
      await reconciler.detachAll(apps.map((a) => a.network)).catch(() => undefined);
      for (const a of apps)
        if (created.has(a.id))
          await sh(
            `docker compose -p ${a.project} -f ${join(dir, a.id, 'docker-compose.yml')} down -t 1 -v --remove-orphans`,
          );
    }
    await sh(`docker rm -f -v ${CONTAINERS.mcp}`);
    for (const a of apps) await sh(`docker network rm ${a.network}`);
    await sh(`docker network rm ${SHARED}`);
    if (dir) await rm(dir, { recursive: true, force: true });
    await expectVolumesRemoved(volumes);
  }, 180_000);

  test('no app publishes a host port, and no app shares a network with another', async () => {
    for (const a of [A, B, C]) {
      expect((await sh(`docker port ${ctr(a)}`)).stdout.trim()).toBe('');
      const nets = (
        await sh(`docker inspect ${ctr(a)} --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}'`)
      ).stdout
        .trim()
        .split(/\s+/);
      expect(nets).toEqual([a.network]);
    }
    expect(new Set([A, B, C].map((a) => a.network)).size).toBe(3);
  });

  test('the stand-in gateway has an endpoint on the enabled networks only', async () => {
    // E enabled MCP but its service never runs, so it is not attached either.
    expect(await gatewayNets()).toEqual([A.network, B.network, SHARED].sort());
  });

  test('(e) an app that did not enable MCP gets no gateway attachment and no mcp row', async () => {
    expect(
      desiredAttachments(
        {
          network: C.network,
          traefikRoute: false,
          contractChannel: false,
          ssoEnabled: false,
          identityPublicUrlSet: false,
        },
        CONTAINERS,
      ),
    ).toEqual([]);
    expect(await gatewayNets()).not.toContain(C.network);
  });

  test('(d) two apps whose MCP services share a service name each route to their own', async () => {
    const [a, b] = [await address(A), await address(B)];
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.ip).not.toBe(b.ip);
    const hostOf = (body: string | null) => body?.match(/^Hostname: (.+)$/m)?.[1];
    const [bodyA, bodyB] = [await fromGateway(`http://${a.ip}:3000/`), await fromGateway(`http://${b.ip}:3000/`)];
    expect(hostOf(bodyA)).toBe((await sh(`docker inspect ${ctr(A)} --format '{{.Config.Hostname}}'`)).stdout.trim());
    expect(hostOf(bodyB)).toBe((await sh(`docker inspect ${ctr(B)} --format '{{.Config.Hostname}}'`)).stdout.trim());
    expect(hostOf(bodyA)).not.toBe(hostOf(bodyB));
  }, 60_000);

  test('an app that is not running, or that is C (never enabled), yields no readable address', async () => {
    expect(await address(E)).toEqual({ ok: false, reason: 'not-running' });
  });

  test("(a) an enabled app cannot resolve or reach the other app, by name, by IP, or via the gateway's other address", async () => {
    const from = ctr(A);
    const names = [B.id, `${B.project}-api-1`, C.id, CONTAINERS.server];
    expect(await Promise.all(names.map((n) => resolvesFrom(from, n)))).toEqual(names.map(() => false));
    const bIp = await ipOn(ctr(B), B.network);
    const gatewayOnB = await ipOn(CONTAINERS.mcp, B.network);
    const gatewayOnShared = await ipOn(CONTAINERS.mcp, SHARED);
    expect(await Promise.all([bIp, gatewayOnB, gatewayOnShared].map((ip) => pings(from, ip)))).toEqual([
      false,
      false,
      false,
    ]);
    expect(await Promise.all([bIp, gatewayOnB].map((ip) => connects(from, ip, 3000)))).toEqual([false, false]);
  }, 90_000);

  test("(b) an enabled app cannot connect to the gateway's admin listener on any address", async () => {
    const from = ctr(A);
    // Control: the listener answers where it is bound.
    expect(await connects(CONTAINERS.mcp, await ipOn(CONTAINERS.mcp, SHARED), ADMIN_PORT)).toBe(true);
    for (const net of [A.network, B.network, SHARED]) {
      expect(await connects(from, await ipOn(CONTAINERS.mcp, net), ADMIN_PORT)).toBe(false);
    }
  }, 90_000);

  test("an app that answers to the gateway's name is refused, and a gateway already on it is detached", async () => {
    await sh(`docker network connect ${G.network} ${CONTAINERS.mcp}`);
    expect(await gatewayNets()).toContain(G.network);
    const r = await reconciler.reconcileDeployment(target(G, true));
    expect(r.refused).toContain('named like a platform service');
    expect(await gatewayNets()).not.toContain(G.network);
  }, 60_000);

  test('a service that never runs is not attached', async () => {
    const r = await reconciler.reconcileDeployment(target(E, true));
    expect(r.connected).toEqual([]);
    expect(r.mcp?.services).toEqual({ api: 'not-running' });
    expect(await gatewayNets()).not.toContain(E.network);
  }, 60_000);

  test('revoking the last consent detaches the gateway from that app only', async () => {
    await reconciler.reconcileDeployment(target(B, false));
    expect(await gatewayNets()).toEqual([A.network, SHARED].sort());
    await reconciler.reconcileDeployment(target(B, true)); // re-consent
    expect(await gatewayNets()).toEqual([A.network, B.network, SHARED].sort());
  }, 90_000);

  test('switching to legacy (no targets) leaves the gateway on no app network; enforce restores it', async () => {
    await reconciler.reconcileAll([]);
    expect(await gatewayNets()).toEqual([SHARED]);
    await reconciler.reconcileAll([target(A, true), target(B, true)]);
    expect(await gatewayNets()).toEqual([A.network, B.network, SHARED].sort());
  }, 120_000);

  test('uninstall: detaching lets compose down remove the app network, and nothing stale remains', async () => {
    expect(await reconciler.detachAll([B.network])).toEqual([]);
    const down = await docker.composeDown(join(dir!, B.id), B.project);
    expect(down.success).toBe(true);
    expect(await docker.networkExists(B.network)).toBe(false);
    expect(await gatewayNets()).toEqual([A.network, SHARED].sort());
  }, 120_000);

  test('(f) with the gateway stopped, every app still serves and a new app still deploys', async () => {
    expect((await sh(`docker stop -t 1 ${CONTAINERS.mcp}`)).ok).toBe(true);
    expect((await fromNs(ctr(A), `wget -q -T 4 -O - http://127.0.0.1:3000/ | grep -q Hostname`)).ok).toBe(true);
    const D = app('d');
    apps.push(D);
    expect((await up(D)).success).toBe(true);
    // The reconciler answers for a stopped gateway instead of throwing, and does not refuse the app.
    const r = await reconciler.reconcileDeployment(target(A, true));
    expect(r.refused).toBeUndefined();
    expect(r.mcp?.services).toEqual({ api: 'ok' });
  }, 240_000);
});
