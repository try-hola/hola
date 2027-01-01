/**
 * App network isolation against a REAL Docker daemon (spec 012, ADR 0008).
 *
 * Proves the property the mock-backed suites can only assume: with apps
 * materialized the `enforce` way (no `hola` membership, routing alias on the
 * app's own network) and the platform attached by `PlatformAttachmentReconciler`,
 *  - an ordinary app can neither resolve nor reach another app's containers,
 *    the API server, the dashboard, the identity provider or its database;
 *  - Traefik resolves and reaches every routed app (the one cross-network path);
 *  - a brokered-contract provider reaches the contract channel through the
 *    contract gateway (the real `contracts` service of
 *    `packages/compose/docker-compose.yml`, run from its own entrypoint and
 *    command), which forwards `/api/contracts/` only: every other API path is
 *    a 404 from the proxy, and the API server itself is neither resolvable nor
 *    reachable by IP from the provider (hola#660); an ordinary app reaches
 *    neither;
 *  - the identity database, on an `internal` network, is reachable from the
 *    identity provider only;
 *  - a recreated Traefik (which loses every runtime attachment) is re-attached
 *    by the next reconcile pass, and `detachAll` lets `compose down` remove the
 *    app network.
 *
 * Uses stand-ins (`alpine` sleeping) for the platform containers, under a unique
 * prefix, on a stand-in for `hola` — never the real network. Gated like the
 * other `*.it.ts` files: skipped, visibly, when no daemon answers. Not part of
 * the default suite (`bun run test`); run with
 * `bun test ./src/__tests__/integration/app-network-isolation.it.ts`.
 * Needs `alpine:3.20`, the pinned `traefik:v3.5.6` and `traefik/whoami:v1.11.0` (pulled on first use).
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { exec, execFile } from 'child_process';
import { readFileSync } from 'fs';
import { promisify } from 'util';
import { mkdtemp, rm, writeFile, mkdir } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { parse as parseYAML } from 'yaml';

import { RealDockerService } from '../../services/core/docker';
import { resolvesFrom } from '../helpers/network-probes';
import {
  attachRoutingAlias,
  defaultNetworkName,
  ensureServicesOnDefault,
  isolateProjectNetworks,
} from '../../services/core/compose-network';
import {
  CONTRACTS_UPSTREAM_ALIAS,
  PlatformAttachmentReconciler,
  desiredAttachments,
  type PlatformContainers,
  type ReconcileTarget,
} from '../../services/core/platform-attachments';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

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
if (!dockerOk) console.warn('[spec 012] Docker unavailable: skipping the app network isolation integration test');

const RUN = `t012${Date.now().toString(36)}`;
const SHARED = `${RUN}hola`;
const IDENTITY = `${RUN}hola-identity`;
const IMG = 'alpine:3.20';
const CONTAINERS: PlatformContainers = {
  traefik: `${RUN}-traefik`,
  server: `${RUN}-hola-server`,
  ldap: `${RUN}-authentik-ldap`,
  identity: `${RUN}-authentik-server`,
  contracts: `${RUN}-hola-contracts`,
  // The host a provider's HOLA_API_URL names: on its network, the gateway.
  contractsAlias: `${RUN}-hola-server`,
  mcp: `${RUN}-hola-mcp-gateway`,
};
const WEB = `${RUN}-hola-web`;
const PG = `${RUN}-authentik-postgres`;
/** The platform's pinned gateway image (tag and digest, #891); the compose file must match it. */
const GATEWAY_IMG = 'traefik:v3.5.6@sha256:16acb89c6db341182970d6fdafece31303b0a380a8ed7aa51682e225229bf1d2';
/** Answers 200 for EVERY path, echoing the request line: the API server stand-in. */
const ECHO_IMG = 'traefik/whoami:v1.11.0';

/** The production gateway's entrypoint + command, verbatim from the platform compose file. */
const gateway = (() => {
  const doc = parseYAML(readFileSync(join(import.meta.dir, '../../../../compose/docker-compose.yml'), 'utf8'));
  const svc = doc.services.contracts as { image: string; entrypoint: string[]; command: string[] };
  return { image: svc.image, entrypoint: svc.entrypoint, command: svc.command };
})();

const svc = (name: string) => `  ${name}:\n    image: ${IMG}\n    command: ["sleep", "600"]\n`;

interface App {
  id: string;
  project: string;
  yaml: string;
  network: string;
  provider: boolean;
}

/** Materialize an app the way `materializeCompose` does under `enforce`. */
function app(letter: string, services: string[], opts: { provider?: boolean } = {}): App {
  const id = `${RUN}-${letter}`;
  let yaml = `services:\n${services.map(svc).join('')}`;
  yaml = attachRoutingAlias(yaml, { alias: id, ingressService: services[0] });
  if (opts.provider) yaml = ensureServicesOnDefault(yaml);
  yaml = isolateProjectNetworks(yaml, id);
  const project = `hola-${id}`;
  return { id, project, yaml, network: defaultNetworkName(yaml, project), provider: Boolean(opts.provider) };
}

describe.skipIf(!dockerOk)('app network isolation against real Docker (spec 012)', () => {
  const docker = new RealDockerService();
  const reconciler = new PlatformAttachmentReconciler(docker, CONTAINERS);
  let dir: string | undefined;
  const A = app('a', ['web', 'db']);
  const B = app('b', ['web']);
  const C = app('c', ['web', 'worker'], { provider: true });
  const apps = [A, B, C];

  const target = (a: App): ReconcileTarget => ({
    deploymentId: a.id,
    projectName: a.project,
    network: a.network,
    attachments: desiredAttachments(
      {
        network: a.network,
        traefikRoute: true,
        contractChannel: a.provider,
        ssoEnabled: true,
        identityPublicUrlSet: true,
      },
      CONTAINERS,
    ),
  });
  const ctr = (a: App, service: string) => `${a.project}-${service}-1`;
  // Bounded, and throws when the probe cannot run (see network-probes.ts): an
  // unknown single-label name otherwise costs 10 s of resolver retries.
  const resolves = resolvesFrom;
  /** Several lookups from one container at once, keyed by name so a failure names it. */
  const resolution = async (container: string, names: string[]) =>
    Object.fromEntries(await Promise.all(names.map(async (n) => [n, await resolves(container, n)] as const)));
  const pings = async (container: string, ip: string) => (await sh(`docker exec ${container} ping -c1 -W2 ${ip}`)).ok;
  const ipOn = async (container: string, net: string) => {
    const ip = (
      await sh(`docker inspect ${container} --format '{{(index .NetworkSettings.Networks "${net}").IPAddress}}'`)
    ).stdout.trim();
    // An empty address would make a "cannot reach" ping pass without pinging anything.
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) throw new Error(`${container} has no IPv4 address on ${net}: '${ip}'`);
    return ip;
  };
  const standIn = (name: string, nets: string[]) =>
    sh(`docker run -d --name ${name} --network ${nets[0]} ${IMG} sleep 600`).then(async (r) => {
      for (const n of nets.slice(1)) await sh(`docker network connect ${n} ${name}`);
      return r.ok;
    });

  // The API server stand-in answers EVERY path, so a failure through the
  // gateway is the proxy refusing, never the server lacking the route.
  const serverStandIn = () =>
    sh(
      `docker run -d --name ${CONTAINERS.server} --network ${SHARED} --network-alias ${CONTRACTS_UPSTREAM_ALIAS} ${ECHO_IMG} --port 3001`,
    ).then((r) => r.ok);
  const gatewayStandIn = async () => {
    try {
      await execFileAsync(
        'docker',
        [
          'run',
          '-d',
          '--name',
          CONTAINERS.contracts,
          '--network',
          SHARED,
          '--entrypoint',
          gateway.entrypoint[0],
          gateway.image,
          ...gateway.entrypoint.slice(1),
          ...gateway.command,
        ],
        { timeout: 300_000 },
      );
      return true;
    } catch {
      return false;
    }
  };
  /** Body of a GET, or null on any failure (wget exits non-zero on a 404). */
  const httpGet = async (container: string, url: string) => {
    const r = await sh(`docker exec ${container} wget -q -T 5 -O - ${url}`);
    return r.ok ? r.stdout.trim() : null;
  };

  beforeAll(async () => {
    expect(gateway.image).toBe(GATEWAY_IMG);
    expect((await sh(`docker network create ${SHARED}`)).ok).toBe(true);
    expect((await sh(`docker network create --internal ${IDENTITY}`)).ok).toBe(true);
    for (const name of [CONTAINERS.traefik, CONTAINERS.ldap, WEB]) expect(await standIn(name, [SHARED])).toBe(true);
    expect(await serverStandIn()).toBe(true);
    expect(await gatewayStandIn()).toBe(true);
    expect(await standIn(CONTAINERS.identity, [SHARED, IDENTITY])).toBe(true);
    expect(await standIn(PG, [IDENTITY])).toBe(true);
    dir = await mkdtemp(join(tmpdir(), 'hola-isolation-it-'));
    for (const a of apps) {
      const appDir = join(dir, a.id);
      await mkdir(appDir, { recursive: true });
      await writeFile(join(appDir, 'docker-compose.yml'), a.yaml);
      const res = await docker.composeUp(appDir, a.project, undefined, undefined, { timeoutMs: 120_000 });
      expect(res.success).toBe(true);
    }
    await reconciler.reconcileAll(apps.map(target));
  }, 300_000);

  afterAll(async () => {
    if (dir) {
      await reconciler.detachAll(apps.map((a) => a.network)).catch(() => undefined);
      for (const a of apps)
        await sh(
          `docker compose -p ${a.project} -f ${join(dir, a.id, 'docker-compose.yml')} down -t 1 -v --remove-orphans`,
        );
    }
    for (const name of [...Object.values(CONTAINERS), WEB, PG]) await sh(`docker rm -f ${name}`);
    for (const a of apps) await sh(`docker network rm ${a.network}`);
    await sh(`docker network rm ${SHARED}`);
    await sh(`docker network rm ${IDENTITY}`);
    if (dir) await rm(dir, { recursive: true, force: true });
  }, 180_000);

  test('no app container is on the shared platform network', async () => {
    for (const a of apps) {
      const nets = (
        await sh(
          `docker inspect ${ctr(a, 'web')} --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}'`,
        )
      ).stdout
        .trim()
        .split(/\s+/);
      expect(nets).toEqual([a.network]);
    }
  });

  test('an ordinary app cannot resolve another app, the API, the dashboard, the IdP or its database', async () => {
    const from = ctr(A, 'web');
    const others = [B.id, `${B.project}-web-1`, CONTAINERS.server, WEB, CONTAINERS.identity, PG, CONTAINERS.ldap];
    // None of them resolves; its own sibling still does.
    expect(await resolution(from, [...others, 'db'])).toEqual({
      ...Object.fromEntries(others.map((n) => [n, false])),
      db: true,
    });
  }, 30_000);

  test('an ordinary app cannot reach another app or a platform service by IP either', async () => {
    const from = ctr(A, 'web');
    const ips = await Promise.all([
      ipOn(ctr(B, 'web'), B.network),
      ipOn(CONTAINERS.server, SHARED),
      ipOn(PG, IDENTITY),
    ]);
    // Each ping waits its full 2 s for a reply that never comes, so they run at once.
    expect(await Promise.all(ips.map((ip) => pings(from, ip)))).toEqual([false, false, false]);
  }, 30_000);

  test('Traefik resolves and reaches every routed app — the one cross-network path', async () => {
    for (const a of apps) {
      expect(await resolves(CONTAINERS.traefik, a.id)).toBe(true);
      expect(await pings(CONTAINERS.traefik, await ipOn(ctr(a, 'web'), a.network))).toBe(true);
    }
  });

  test('a contract provider (every service) reaches the contract channel; an ordinary app does not', async () => {
    const api = `http://${CONTAINERS.contractsAlias}:3001`;
    for (const service of ['web', 'worker']) {
      expect(await resolves(ctr(C, service), CONTAINERS.contractsAlias)).toBe(true);
      expect(await httpGet(ctr(C, service), `${api}/api/contracts/backup/status/probe`)).toContain(
        'GET /api/contracts/backup/status/probe',
      );
    }
    expect(await resolves(ctr(A, 'web'), CONTAINERS.contractsAlias)).toBe(false);
    expect(await resolves(ctr(A, 'web'), CONTAINERS.contracts)).toBe(false);
  }, 60_000);

  // hola#660: defence in depth over the contract token. The proxy, not the
  // server, refuses every non-contract path — the stand-in would answer it.
  test('a contract provider cannot reach a non-contract API path, by name or by IP', async () => {
    const from = ctr(C, 'web');
    const api = `http://${CONTAINERS.contractsAlias}:3001`;
    expect(await httpGet(WEB, `http://${CONTAINERS.server}:3001/api/deployments`)).toContain('GET /api/deployments');
    for (const path of [
      '/api/deployments',
      '/api/contracts',
      '/api/contracts/../deployments',
      '/api/contracts/%2e%2e/deployments',
    ]) {
      expect(await httpGet(from, `${api}${path}`)).toBeNull();
    }
    // The API host the provider is given resolves to the gateway, never to the server.
    const answered = (await sh(`docker exec ${from} getent hosts ${CONTAINERS.contractsAlias}`)).stdout
      .trim()
      .split(/\s+/)[0];
    expect(answered).toBe(await ipOn(CONTAINERS.contracts, C.network));
    expect(answered).not.toBe(await ipOn(CONTAINERS.server, SHARED));
    expect(await resolves(from, CONTRACTS_UPSTREAM_ALIAS)).toBe(false);
    expect(await pings(from, await ipOn(CONTAINERS.server, SHARED))).toBe(false);
  }, 60_000);

  test('the identity database is reachable from the identity provider only', async () => {
    const from = [CONTAINERS.identity, CONTAINERS.server, CONTAINERS.traefik];
    expect(await Promise.all(from.map((c) => resolves(c, PG)))).toEqual([true, false, false]);
  }, 30_000);

  test('a recreated Traefik is re-attached by the next reconcile pass', async () => {
    await sh(`docker rm -f ${CONTAINERS.traefik}`);
    expect(await standIn(CONTAINERS.traefik, [SHARED])).toBe(true);
    expect(await resolves(CONTAINERS.traefik, A.id)).toBe(false);
    await reconciler.reconcileAll(apps.map(target));
    expect(await resolves(CONTAINERS.traefik, A.id)).toBe(true);
  }, 120_000);

  test('detachAll lets compose down remove the app network', async () => {
    expect(await reconciler.detachAll([B.network])).toEqual([]);
    const down = await docker.composeDown(join(dir!, B.id), B.project);
    expect(down.success).toBe(true);
    expect(await docker.networkExists(B.network)).toBe(false);
  }, 120_000);
});
