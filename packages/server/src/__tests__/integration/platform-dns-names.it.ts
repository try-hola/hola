/**
 * The attachment reconciler against a REAL Docker daemon: refuse a DNS name
 * that collides with a platform or routing name.
 *
 * Proves what the mock-backed suite can only assume: the names the reconciler
 * judges are the ones Docker itself records for each container on the app's
 * network (`RealDockerService.networkEndpoints`: hostname, aliases, DNSNames),
 * so an app whose compose sets `hostname: authentik-server` on a sibling
 * service (a release that predates the validator's rule) is refused at attach
 * time, an attachment made before is removed, and the platform's resolution of
 * `authentik-server` stays on the platform's own container. An ordinary app on
 * the same host is attached as usual.
 *
 * Uses stand-ins (`busybox` sleeping) for the platform containers, under a
 * unique prefix, on a stand-in for `hola` — never the real network. Gated like
 * the other `*.it.ts` files: skipped, visibly, when no daemon answers. Not part
 * of the default suite (`bun run test`); run with
 * `bun test ./src/__tests__/integration/platform-dns-names.it.ts`.
 * Needs `mirror.gcr.io/library/busybox:1.37` (pulled on first use).
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { exec } from 'child_process';
import { promisify } from 'util';
import { mkdtemp, rm, writeFile, mkdir } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { RealDockerService } from '../../services/core/docker';
import { attachRoutingAlias, defaultNetworkName, isolateProjectNetworks } from '../../services/core/compose-network';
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
if (!dockerOk) console.warn('Docker unavailable: skipping the platform DNS-name integration test');

const RUN = `tdns${Date.now().toString(36)}`;
const SHARED = `${RUN}hola`;
const IMG = 'mirror.gcr.io/library/busybox:1.37';
const CONTAINERS: PlatformContainers = {
  traefik: `${RUN}-traefik`,
  server: `${RUN}-hola-server`,
  ldap: `${RUN}-authentik-ldap`,
  identity: `${RUN}-authentik-server`,
  contracts: `${RUN}-hola-contracts`,
  contractsAlias: `${RUN}-hola-server`,
  mcp: `${RUN}-hola-mcp-gateway`,
};
/** The platform name under test: the identity provider's name on `hola`, which Traefik's forward-auth resolves. */
const PLATFORM_NAME = 'authentik-server';

interface App {
  id: string;
  project: string;
  yaml: string;
  network: string;
}

/** Materialize an app the way `materializeCompose` does under `enforce`. */
function app(letter: string, body: string): App {
  const id = `${RUN}-${letter}`;
  let yaml = `services:\n${body}`;
  yaml = attachRoutingAlias(yaml, { alias: id, ingressService: 'web' });
  yaml = isolateProjectNetworks(yaml, id);
  const project = `hola-${id}`;
  return { id, project, yaml, network: defaultNetworkName(yaml, project) };
}

const sleeper = `    image: ${IMG}\n    command: ["sleep", "600"]\n`;
// The colliding name is on a SIBLING, not the ingress: nothing routes to it,
// it only has to be on the network an attached platform container resolves on.
const COLLIDING = app('a', `  web:\n${sleeper}  side:\n${sleeper}    hostname: ${PLATFORM_NAME}\n`);
const ORDINARY = app('b', `  web:\n${sleeper}  db:\n${sleeper}`);
// A sibling alias spelled with U+0130, which Docker lowercases to an ASCII 'i'
// when it compares names, so it answers for the platform name.
const FOLDED_ALIAS = 'authent\u0130k-server';
const FOLDED = app('c', `  web:\n${sleeper}  side:\n${sleeper}    networks:\n      default:\n        aliases: ["${FOLDED_ALIAS}"]\n`);
const apps = [COLLIDING, ORDINARY, FOLDED];

/** IPv4 addresses `name` resolves to from inside `container`, [] when it does not resolve. */
async function resolveOnce(container: string, name: string): Promise<string[]> {
  // A trailing dot makes the name absolute: busybox nslookup otherwise tries
  // the host's search domain (CI runners set one) and stops at its NXDOMAIN.
  // Docker's resolver answers `name.` exactly as it answers `name`.
  const r = await sh(`docker exec ${container} timeout 3 nslookup -type=a ${name.endsWith('.') ? name : `${name}.`}`);
  // Every IPv4 `Address:` line except the resolver's own (`127.0.0.11:53`),
  // whatever blocks the busybox version prints around them.
  return [...r.stdout.matchAll(/Address:\s*(\d+\.\d+\.\d+\.\d+)(?!:\d)/g)]
    .map((m) => m[1])
    .filter((ip) => !ip.startsWith('127.'));
}

/**
 * The same, retried for a few seconds while it answers nothing, in case the
 * embedded resolver lags a `network connect`/`disconnect`. A wrong answer is
 * returned at once, never retried away.
 */
async function resolve(container: string, name: string): Promise<string[]> {
  for (let attempt = 0; ; attempt++) {
    const answers = await resolveOnce(container, name);
    if (answers.length > 0 || attempt >= 20) return answers;
    await new Promise((r) => setTimeout(r, 500));
  }
}

describe.skipIf(!dockerOk)('attachment reconciler refuses a platform-colliding DNS name (real Docker)', () => {
  const docker = new RealDockerService();
  const reconciler = new PlatformAttachmentReconciler(docker, CONTAINERS);
  let dir: string | undefined;

  const target = (a: App): ReconcileTarget => ({
    deploymentId: a.id,
    projectName: a.project,
    network: a.network,
    attachments: desiredAttachments(
      { network: a.network, traefikRoute: true, contractChannel: false, ssoEnabled: true, identityPublicUrlSet: true },
      CONTAINERS,
    ),
    foreignRoutingNames: apps.filter((o) => o !== a).map((o) => o.id),
  });
  const networksOf = async (container: string) =>
    (await sh(`docker inspect ${container} --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}'`)).stdout.trim().split(/\s+/);
  const ipOn = async (container: string, net: string) =>
    (await sh(`docker inspect ${container} --format '{{(index .NetworkSettings.Networks "${net}").IPAddress}}'`)).stdout.trim();

  beforeAll(async () => {
    expect((await sh(`docker network create ${SHARED}`)).ok).toBe(true);
    expect((await sh(`docker run -d --name ${CONTAINERS.traefik} --network ${SHARED} ${IMG} sleep 600`)).ok).toBe(true);
    // The real identity provider answers to its platform name on `hola`.
    expect((await sh(`docker run -d --name ${CONTAINERS.identity} --network ${SHARED} --network-alias ${PLATFORM_NAME} ${IMG} sleep 600`)).ok).toBe(true);
    dir = await mkdtemp(join(tmpdir(), 'hola-dns-names-it-'));
    for (const a of apps) {
      const appDir = join(dir, a.id);
      await mkdir(appDir, { recursive: true });
      await writeFile(join(appDir, 'docker-compose.yml'), a.yaml);
      const res = await docker.composeUp(appDir, a.project, undefined, undefined, { timeoutMs: 120_000 });
      expect(res.success).toBe(true);
    }
  }, 300_000);

  afterAll(async () => {
    if (dir) {
      await reconciler.detachAll(apps.map((a) => a.network)).catch(() => undefined);
      for (const a of apps) await sh(`docker compose -p ${a.project} -f ${join(dir, a.id, 'docker-compose.yml')} down -t 1 -v --remove-orphans`);
    }
    for (const name of Object.values(CONTAINERS)) await sh(`docker rm -f ${name}`);
    for (const a of apps) await sh(`docker network rm ${a.network}`);
    await sh(`docker network rm ${SHARED}`);
    if (dir) await rm(dir, { recursive: true, force: true });
  }, 180_000);

  test('Docker registers the hostname as a DNS name on the app network, and networkEndpoints reports it', async () => {
    const side = (await docker.networkEndpoints(COLLIDING.network)).find((e) => e.service === 'side');
    expect(side?.project).toBe(COLLIDING.project);
    expect(side?.dnsNames.map((n) => n.toLowerCase())).toContain(PLATFORM_NAME);
  });

  test('an attachment made before is removed, a new one is refused, and the ordinary app is attached', async () => {
    // As if Traefik had been attached before the rule existed.
    expect((await sh(`docker network connect ${COLLIDING.network} ${CONTAINERS.traefik}`)).ok).toBe(true);
    const results = await reconciler.reconcileAll(apps.map(target));

    const refused = results.get(COLLIDING.id);
    expect(refused?.refused).toContain(`'${PLATFORM_NAME}'`);
    expect(refused?.connected).toEqual([]);
    expect(refused?.disconnected).toEqual([{ container: CONTAINERS.traefik, network: COLLIDING.network }]);
    expect(results.get(ORDINARY.id)?.refused).toBeUndefined();

    const nets = await networksOf(CONTAINERS.traefik);
    expect(nets).not.toContain(COLLIDING.network);
    expect(nets).toContain(ORDINARY.network);

    // A later pass reaches the same decision.
    expect((await reconciler.reconcileDeployment(target(COLLIDING))).refused).toContain(`'${PLATFORM_NAME}'`);
    expect(await networksOf(CONTAINERS.traefik)).not.toContain(COLLIDING.network);
  }, 120_000);

  test('an alias Docker folds into the platform name is answered for it, and refused', async () => {
    const side = (await docker.networkEndpoints(FOLDED.network)).find((e) => e.service === 'side');
    expect(side?.aliases).toContain(FOLDED_ALIAS);
    // On the app's own network the ASCII name reaches the app's container:
    // an attached platform container would resolve it there first.
    expect(await resolve(`${FOLDED.project}-web-1`, PLATFORM_NAME)).toEqual([await ipOn(`${FOLDED.project}-side-1`, FOLDED.network)]);
    const r = await reconciler.reconcileDeployment(target(FOLDED));
    expect(r.refused).toContain('named like a platform service');
    expect(r.connected).toEqual([]);
    expect(await networksOf(CONTAINERS.traefik)).not.toContain(FOLDED.network);
  }, 60_000);

  test("the platform's lookup of the name reaches the platform's own container", async () => {
    const answers = await resolve(CONTAINERS.traefik, PLATFORM_NAME);
    expect(answers).toEqual([await ipOn(CONTAINERS.identity, SHARED)]);
    // ...and the ordinary app is still routable by its own routing name.
    expect(await resolve(CONTAINERS.traefik, ORDINARY.id)).toEqual([await ipOn(`${ORDINARY.project}-web-1`, ORDINARY.network)]);
  }, 60_000);
});
