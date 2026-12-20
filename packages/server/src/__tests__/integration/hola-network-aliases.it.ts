/**
 * Shared-network DNS aliases, proved against a REAL Docker daemon (#622).
 *
 * Pins what the fix relies on, none of which Docker documents:
 *  - a container joined to a shared network answers to its compose SERVICE NAME
 *    there, not only to the routing alias Hola adds, and an internal sibling is
 *    not visible there (what `hola-network-names.ts` computes);
 *  - a container on both its project network and a shared network resolves a
 *    name from the FIRST network, in lexical order of the network name, that has
 *    it. With Hola's old network name (`hola-<id>_default`, which sorts AFTER
 *    `hola`) another app's container of the same name wins: the bug;
 *  - with `isolateProjectNetworks` (`app-<id>`, which sorts before `hola`) an
 *    app's own sibling always wins: ingress containers, contract-provider
 *    services, a declared custom network, and across restart and
 *    `up --force-recreate`;
 *  - an app brought up under the old names and then under the new ones is
 *    recreated cleanly, and its old network is the one `legacyProjectNetworkNames`
 *    reports and can be removed.
 *
 *  - the first `up` after the rename must RECREATE every container: Compose
 *    recreates running ones but restarts exited one-shots (`restart: "no"`
 *    init/migrate services) in place on the old network, so without
 *    `--force-recreate` (what Hola passes for that one `up`) a migrate service
 *    that needs the database fails and the app stays down, or the next `up` fails
 *    once the old network is removed under the exited container. Named, anonymous
 *    and bind-mounted data survive, and a half-failed migration is retried safely.
 *
 * If one of the ordering tests fails after a Docker upgrade, the resolver order
 * changed: the install-time check (the second layer) is then the only defence.
 *
 * Uses throwaway names under a unique prefix and a stand-in for `hola`, never
 * the real network. Gated like the other `*.it.ts` files: skipped, visibly, when
 * no daemon answers. Needs `alpine:3.20` (pulled on first use).
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { exec } from 'child_process';
import { promisify } from 'util';
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { RealDockerService, type DockerService } from '../../services/core/docker';
import {
  planLegacyNetworks,
  cleanupLegacyNetworks,
  describeKeptNetwork,
  prepareRenamedNetworks,
} from '../../services/core/legacy-networks';
import {
  attachToHolaNetwork,
  attachContractServicesToHolaNetwork,
  isolateProjectNetworks,
} from '../../services/core/compose-network';
import { holaNetworkNames, findHolaAliasCollisions } from '../../services/core/hola-network-names';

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
if (!dockerOk) console.warn('[#622] Docker unavailable: skipping the shared-network alias integration test');

const RUN = `t622${Date.now().toString(36)}`;
// The stand-in for `hola`, and project names shaped like Hola's (`hola-<id>`):
// the legacy project network `<SHARED>-<letter>_default` sorts after SHARED
// exactly as `hola-<id>_default` sorts after `hola`.
const SHARED = `${RUN}hola`;
const IMG = 'alpine:3.20';

const svc = (name: string, extra = '') => `  ${name}:\n    image: ${IMG}\n    command: ["sleep", "600"]\n${extra}`;
// A: ingress `web`, internal siblings `omnigraph` and `api`.
const COMPOSE_A = `services:\n${svc('web')}${svc('omnigraph')}${svc('api')}`;
// B: its ingress is named like A's internal sibling.
const COMPOSE_B = `services:\n${svc('omnigraph')}`;
// C: a contract provider (every service on the shared network); its `api`
// sibling shares a name with another app's ingress.
const COMPOSE_C = `services:\n${svc('console')}${svc('api')}`;
// D: the sibling is reached over a DECLARED network.
const COMPOSE_D = `services:\n${svc('front', '    networks: [backend]\n')}${svc('omnigraph', '    networks: [backend]\n')}networks:\n  backend: {}\n`;
// E: an ingress named `api`.
const COMPOSE_E = `services:\n${svc('api')}`;

interface App {
  id: string;
  project: string;
  yaml: string;
}

const docker = new RealDockerService();

function app(letter: string, compose: string, ingress: string, opts: { provider?: boolean; isolate: boolean }): App {
  const id = `${RUN}-${letter}`;
  let yaml = attachToHolaNetwork(compose, { alias: id, ingressService: ingress, networkName: SHARED });
  if (opts.provider) yaml = attachContractServicesToHolaNetwork(yaml, { networkName: SHARED });
  if (opts.isolate) yaml = isolateProjectNetworks(yaml, id);
  return { id, project: `${SHARED}-${letter}`, yaml };
}

describe.skipIf(!dockerOk)('shared-network aliases against real Docker (#622)', () => {
  let dir: string | undefined;
  const files = new Map<string, string>();
  const projects: string[] = [];
  let sharedCreated = false;

  async function write(a: App, tag: string): Promise<string> {
    const file = join(dir!, `${a.id}-${tag}.yml`);
    await writeFile(file, a.yaml);
    files.set(a.project, file);
    if (!projects.includes(a.project)) projects.push(a.project);
    return file;
  }
  /** `docker compose down -v` plus the pre-rename network, tolerant of any of it being gone. */
  async function teardown(...apps: App[]): Promise<void> {
    for (const a of apps) {
      const file = files.get(a.project);
      if (file) await sh(`docker compose --profile '*' -p ${a.project} -f ${file} down -t 1 -v --remove-orphans`);
      await sh(`docker network rm ${a.project}_default`);
    }
  }
  /**
   * What Hola does for one `up` of a project, with the real DockerService and the
   * real planning/preparation/cleanup code: the renamed networks of a project
   * that still has old ones are created first (#741); while a current service is
   * attached to a pre-rename network (or Docker cannot be asked) the `up`
   * recreates everything, and afterwards an old network is removed only if no
   * container references it. `force: false` is the code before #622's fix: the
   * same `up` without `--force-recreate`.
   */
  async function holaUp(
    a: App,
    tag: string,
    dockerLike: Pick<
      DockerService,
      'networkExists' | 'containersOnNetwork' | 'removeNetwork' | 'createNetwork'
    > = docker,
    profiles?: string[],
    opts: { force?: false } = {},
  ): Promise<{
    ok: boolean;
    forced: boolean;
    unknown: boolean;
    removed: string[];
    kept: string[];
    notes: string[];
    output: string;
  }> {
    const appDir = join(dir!, `${a.id}-${tag}`);
    await mkdir(appDir, { recursive: true });
    await writeFile(join(appDir, 'docker-compose.yml'), a.yaml);
    files.set(a.project, join(appDir, 'docker-compose.yml'));
    if (!projects.includes(a.project)) projects.push(a.project);
    const plan = await planLegacyNetworks(dockerLike, a.yaml, a.id, a.project, profiles);
    if (plan.unknown || plan.networks.length > 0) {
      const resolved = await docker.composeConfig(appDir, a.project, profiles);
      expect(resolved.success).toBe(true);
      const prep = await prepareRenamedNetworks(dockerLike, resolved.config, a.yaml, a.id, a.project, plan);
      expect(prep.skipped).toEqual([]);
    }
    const forced = opts.force === false ? false : plan.migrating;
    const res = await docker.composeUp(appDir, a.project, undefined, profiles, {
      timeoutMs: 120_000,
      forceRecreate: forced,
    });
    let removed: string[] = [];
    let kept: string[] = [];
    let notes: string[] = [];
    if (res.success) {
      const c = await cleanupLegacyNetworks(dockerLike, a.yaml, a.id, a.project, profiles);
      removed = c.removed;
      kept = c.kept.map((k) => k.network);
      notes = c.kept.map(describeKeptNetwork);
    }
    return { ok: res.success, forced, unknown: plan.unknown, removed, kept, notes, output: res.output };
  }
  const states = async (a: App) =>
    Object.fromEntries(
      (
        await sh(
          `docker ps -a --filter label=com.docker.compose.project=${a.project} --format '{{.Label "com.docker.compose.service"}}={{.State}}:{{.Status}}'`,
        )
      ).stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => l.split('=') as [string, string]),
    ) as Record<string, string>;
  const netsOf = async (a: App, service: string) =>
    (
      await sh(
        `docker inspect ${ctr(a, service)} --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}'`,
      )
    ).stdout
      .trim()
      .split(/\s+/);
  const up = async (a: App, tag = 'compose', extra = '') => {
    const file = await write(a, tag);
    return sh(`docker compose -p ${a.project} -f ${file} up -d ${extra}`);
  };
  const ctr = (a: App, service: string) => `${a.project}-${service}-1`;
  const resolve = async (a: App, from: string, name: string) =>
    (await sh(`docker exec ${ctr(a, from)} getent hosts ${name}`)).stdout.trim().split(/\s+/)[0];
  const ip = async (a: App, service: string, net: string) =>
    (
      await sh(`docker inspect ${ctr(a, service)} --format '{{(index .NetworkSettings.Networks "${net}").IPAddress}}'`)
    ).stdout.trim();
  const aliasesOnShared = async (a: App, service: string): Promise<string[]> =>
    (
      await sh(
        `docker inspect ${ctr(a, service)} --format '{{range $k,$v := .NetworkSettings.Networks}}{{if eq $k "${SHARED}"}}{{range $v.Aliases}}{{.}} {{end}}{{end}}{{end}}'`,
      )
    ).stdout
      .trim()
      .split(/\s+/)
      .filter(Boolean);

  beforeAll(async () => {
    sharedCreated = (await sh(`docker network create ${SHARED}`)).ok;
    dir = await mkdtemp(join(tmpdir(), 'hola-alias-it-'));
    expect(sharedCreated).toBe(true);
  }, 120_000);

  // Cleanup never depends on setup having finished: every step is attempted,
  // and each tolerates the thing not existing.
  afterAll(async () => {
    for (const project of projects) {
      const file = files.get(project);
      if (file) await sh(`docker compose --profile '*' -p ${project} -f ${file} down -t 1 -v --remove-orphans`);
    }
    // The pre-rename networks of the tests that start from old names.
    for (const project of projects) await sh(`docker network rm ${project}_default`);
    if (sharedCreated) await sh(`docker network rm ${SHARED}`);
    if (dir) await rm(dir, { recursive: true, force: true });
  }, 180_000);

  describe('what is on the shared network', () => {
    const A = app('a', COMPOSE_A, 'web', { isolate: true });
    const B = app('b', COMPOSE_B, 'omnigraph', { isolate: true });

    beforeAll(async () => {
      expect((await up(A)).ok).toBe(true);
      expect((await up(B)).ok).toBe(true);
    }, 240_000);
    afterAll(() => teardown(A, B), 120_000);

    test('an attached service answers to its service name and routing alias; an internal one is not on it', async () => {
      const web = await aliasesOnShared(A, 'web');
      expect(web).toContain('web');
      expect(web).toContain(A.id);
      expect(await aliasesOnShared(A, 'omnigraph')).toEqual([]);
    });

    test('holaNetworkNames reports the names Docker holds, and the guard flags the pair', async () => {
      const a = holaNetworkNames(COMPOSE_A, {
        ingressService: 'web',
        ingressAttached: true,
        providerAttached: false,
        routingAlias: A.id,
      });
      const b = holaNetworkNames(COMPOSE_B, {
        ingressService: 'omnigraph',
        ingressAttached: true,
        providerAttached: false,
        routingAlias: B.id,
      });
      expect(a.attached).toEqual(['web']);
      expect(b.attached).toEqual(['omnigraph']);
      for (const [x, svcName, names] of [
        [A, 'web', a],
        [B, 'omnigraph', b],
      ] as const) {
        const held = await aliasesOnShared(x, svcName);
        for (const n of [...names.attached, names.routingAlias!]) expect(held).toContain(n);
      }
      // A is on renamed networks (a warning); the same app still on its old network is refused.
      expect(findHolaAliasCollisions(b, [{ id: A.id, name: 'a', names: a }])).toEqual([
        expect.objectContaining({ name: 'omnigraph', kind: 'shadows-internal', severity: 'warn' }),
      ]);
      const aLegacy = holaNetworkNames(COMPOSE_A, {
        ingressService: 'web',
        ingressAttached: true,
        providerAttached: false,
        onLegacyNetwork: true,
      });
      expect(findHolaAliasCollisions(b, [{ id: A.id, name: 'a', names: aLegacy }])).toEqual([
        expect.objectContaining({ name: 'omnigraph', kind: 'shadows-internal', severity: 'refuse' }),
      ]);
    });
  });

  describe("the bug, under Hola's old network names (the project network sorts after the shared one)", () => {
    const A = app('c', COMPOSE_A, 'web', { isolate: false });
    const B = app('d', COMPOSE_B, 'omnigraph', { isolate: false });

    afterAll(() => teardown(A, B), 120_000);

    test("A's ingress resolves its own sibling 'omnigraph' to B's container", async () => {
      expect((await up(A)).ok).toBe(true);
      expect((await up(B)).ok).toBe(true);
      expect(await resolve(A, 'web', 'omnigraph')).toBe(await ip(B, 'omnigraph', SHARED));
    }, 240_000);
  });

  describe('the fix: the project network is named to sort before the shared one', () => {
    const A = app('e', COMPOSE_A, 'web', { isolate: true });
    const B = app('f', COMPOSE_B, 'omnigraph', { isolate: true });
    const C = app('g', COMPOSE_C, 'console', { isolate: true, provider: true });
    const D = app('h', COMPOSE_D, 'front', { isolate: true });
    const E = app('i', COMPOSE_E, 'api', { isolate: true });

    const own = async (x: App, from: string, name: string, net: string) => {
      const service = name.toLowerCase();
      expect(await resolve(x, from, name)).toBe(await ip(x, service, net));
    };

    beforeAll(async () => {
      for (const x of [A, B, C, D, E]) expect((await up(x)).ok).toBe(true);
    }, 300_000);
    afterAll(() => teardown(A, B, C, D, E), 180_000);

    test('the project networks Hola names sort before the shared one', () => {
      expect(`app-${A.id}` < SHARED).toBe(true);
    });

    test("an ingress container's sibling lookup lands on its own sibling, not the same-named foreign ingress", async () => {
      await own(A, 'web', 'omnigraph', `app-${A.id}`);
      // The foreign container is still reachable on the shared network, by its routing alias.
      expect(await resolve(A, 'web', B.id)).toBe(await ip(B, 'omnigraph', SHARED));
    });

    test('a contract provider (every service on the shared network) reaches its own sibling', async () => {
      expect(await aliasesOnShared(C, 'api')).toContain('api'); // really on the shared network
      await own(C, 'console', 'api', `app-${C.id}`);
      await own(C, 'api', 'console', `app-${C.id}`);
    });

    test('a sibling reached over a declared network is the own one too', async () => {
      await own(D, 'front', 'omnigraph', `app-${D.id}_backend`);
    });

    test('lookups are case-insensitive', async () => {
      await own(A, 'web', 'OmniGraph', `app-${A.id}`);
    });

    test('still right after a restart and after up --force-recreate; the second layer still flags the pairs', async () => {
      expect((await sh(`docker compose -p ${A.project} -f ${files.get(A.project)} restart -t 1`)).ok).toBe(true);
      await own(A, 'web', 'omnigraph', `app-${A.id}`);
      expect((await up(A, 'recreate', '--force-recreate')).ok).toBe(true);
      await own(A, 'web', 'omnigraph', `app-${A.id}`);
      // The second layer: a warning once both apps are on renamed networks, a refusal while one is exposed.
      const e = holaNetworkNames(COMPOSE_E, { ingressService: 'api', ingressAttached: true, providerAttached: false });
      const c = (onLegacyNetwork: boolean) =>
        holaNetworkNames(COMPOSE_C, {
          ingressService: 'console',
          ingressAttached: true,
          providerAttached: true,
          onLegacyNetwork,
        });
      expect(findHolaAliasCollisions(c(false), [{ id: E.id, name: 'e', names: e }])).toEqual([
        expect.objectContaining({ name: 'api', kind: 'both-attached', severity: 'warn' }),
      ]);
      expect(findHolaAliasCollisions(c(true), [{ id: E.id, name: 'e', names: e }])).toEqual([
        expect.objectContaining({ name: 'api', kind: 'both-attached', severity: 'refuse' }),
      ]);
    }, 240_000);
  });

  // The transition for an app that is already running under the old names, run
  // the way Hola runs it: `docker compose -p hola-<id> up -d` from a materialized
  // compose, with `--force-recreate` for the one `up` that moves the project.
  describe('an app that predates the rename moves to the renamed networks', () => {
    const pair = (letter: string, compose: string, ingress: string, provider = false) => ({
      legacy: app(letter, compose, ingress, { isolate: false, provider }),
      renamed: app(letter, compose, ingress, { isolate: true, provider }),
    });
    const pathTo = (letter: string) => join(dir!, `bind-${letter}`);

    // (a) a migrate one-shot that NEEDS the database, gating the app.
    const migrateCompose = (bind: string) => `services:
${svc('db', `    volumes: ["${bind}:/bind"]\n`)}  migrate:
    image: ${IMG}
    restart: "no"
    command: ["sh", "-c", "if [ -f /bind/fail ]; then exit 1; fi; getent hosts db && echo ran >> /bind/migrate-runs"]
    volumes: ["${bind}:/bind"]
    depends_on: { db: { condition: service_started } }
  web:
    image: ${IMG}
    command: ["sleep", "600"]
    depends_on: { migrate: { condition: service_completed_successfully } }
`;
    // (b) a one-shot that needs no network at all.
    const quietCompose = `services:
${svc('web', '    depends_on: { init: { condition: service_completed_successfully } }\n')}  init:
    image: ${IMG}
    restart: "no"
    command: ["true"]
`;

    test('(a) without --force-recreate the migrate one-shot stays on the old network and the app stays down (why Hola forces it)', async () => {
      const bind = pathTo('m1');
      await mkdir(bind, { recursive: true });
      const { legacy, renamed } = pair('m1', migrateCompose(bind), 'web');
      try {
        expect((await up(legacy, 'old')).ok).toBe(true);
        expect((await states(legacy)).migrate).toContain('exited');
        const plain = await holaUp(renamed, 'new', docker, undefined, { force: false }); // what the code did before the fix
        expect(plain.ok).toBe(false);
        expect((await states(renamed)).web).toContain('created');
      } finally {
        await teardown(renamed);
      }
    }, 240_000);

    test('(a) with it: the migrate one-shot re-runs on the new network, the app comes up, the old network is removed, and later ups are plain', async () => {
      const bind = pathTo('m2');
      await mkdir(bind, { recursive: true });
      const { legacy, renamed } = pair('m2', migrateCompose(bind), 'web');
      try {
        expect((await up(legacy, 'old')).ok).toBe(true);
        const r = await holaUp(renamed, 'new');
        expect(r).toMatchObject({ ok: true, forced: true, kept: [] });
        expect(r.removed).toEqual([`${renamed.project}_default`]);
        const st = await states(renamed);
        expect(st.web).toContain('running');
        expect(st.migrate).toContain('Exited (0)');
        expect(await netsOf(renamed, 'migrate')).toContain(`app-${renamed.id}`);
        expect((await readFile(join(bind, 'migrate-runs'), 'utf8')).trim().split('\n')).toHaveLength(2); // old + new
        // next up: no old network, no forcing, and the one-shot's container is not on a missing network
        const again = await holaUp(renamed, 'again');
        expect(again).toMatchObject({ ok: true, forced: false });
        expect((await states(renamed)).web).toContain('running');
      } finally {
        await teardown(renamed);
      }
    }, 300_000);

    test('(a) a migrating up that fails midway is retried safely: the old network is kept until it succeeds', async () => {
      const bind = pathTo('m3');
      await mkdir(bind, { recursive: true });
      const { legacy, renamed } = pair('m3', migrateCompose(bind), 'web');
      try {
        expect((await up(legacy, 'old')).ok).toBe(true);
        await writeFile(join(bind, 'fail'), '');
        const first = await holaUp(renamed, 'first');
        expect(first).toMatchObject({ ok: false, forced: true, removed: [] });
        expect(await docker.networkExists(`${renamed.project}_default`)).toBe(true); // still there
        await rm(join(bind, 'fail'));
        const retry = await holaUp(renamed, 'retry');
        // The failed `up` had already recreated every container onto the new network, so no current
        // service is left on the old one: the retry is a plain `up` (the one-shot re-runs there), and
        // it is the retry that removes the old network.
        expect(retry).toMatchObject({ ok: true, forced: false, kept: [] });
        expect(retry.removed).toEqual([`${renamed.project}_default`]);
        expect((await states(renamed)).web).toContain('running');
      } finally {
        await teardown(renamed);
      }
    }, 300_000);

    test('(b) a no-network one-shot: without the fix the NEXT up fails once the old network is removed; with it, both ups work', async () => {
      const { legacy, renamed } = pair('q1', quietCompose, 'web');
      const { legacy: legacy2, renamed: renamed2 } = pair('q2', quietCompose, 'web');
      try {
        // Before: plain up, then remove the old network (Docker allows it: the exited init holds no endpoint).
        expect((await up(legacy, 'old')).ok).toBe(true);
        expect((await holaUp(renamed, 'new', docker, undefined, { force: false })).ok).toBe(true);
        expect((await docker.containersOnNetwork(`${renamed.project}_default`)).length).toBeGreaterThan(0); // the init still references it
        expect((await sh(`docker network rm ${renamed.project}_default`)).ok).toBe(true);
        expect((await up(renamed, 'next')).ok).toBe(false);

        // After: the same transition through the fix.
        expect((await up(legacy2, 'old')).ok).toBe(true);
        const r = await holaUp(renamed2, 'new');
        expect(r).toMatchObject({ ok: true, forced: true, kept: [] });
        expect(await netsOf(renamed2, 'init')).toEqual([`app-${renamed2.id}`]);
        expect((await holaUp(renamed2, 'next')).ok).toBe(true);
        expect((await states(renamed2)).web).toContain('running');
      } finally {
        await teardown(renamed, renamed2);
      }
    }, 300_000);

    test('a legacy network that a container still references is not removed', async () => {
      const { legacy, renamed } = pair('q3', quietCompose, 'web');
      try {
        expect((await up(legacy, 'old')).ok).toBe(true);
        // A foreign container (not part of the project) holds the old network.
        const holder = `${RUN}-holder`;
        expect(
          (await sh(`docker run -d --name ${holder} --network ${legacy.project}_default ${IMG} sleep 600`)).ok,
        ).toBe(true);
        try {
          const r = await holaUp(renamed, 'new');
          expect(r).toMatchObject({ ok: true, removed: [], kept: [`${renamed.project}_default`] });
        } finally {
          await sh(`docker rm -f ${holder}`);
        }
      } finally {
        await teardown(renamed);
      }
    }, 240_000);

    test('an orphan of the same project (a service the release dropped) holds the old network without forcing every later up', async () => {
      const withOld = `services:\n${svc('web')}${svc('gone')}`;
      const withoutOld = `services:\n${svc('web')}`;
      const legacy = app('o1', withOld, 'web', { isolate: false });
      const renamed = app('o1', withoutOld, 'web', { isolate: true });
      try {
        expect((await up(legacy, 'old')).ok).toBe(true);
        // The release dropped `gone`; its container is stopped and left behind (Hola passes no --remove-orphans).
        expect((await sh(`docker stop -t 1 ${ctr(legacy, 'gone')}`)).ok).toBe(true);

        const first = await holaUp(renamed, 'first');
        expect(first).toMatchObject({ ok: true, forced: true, removed: [], kept: [`${renamed.project}_default`] });
        expect(first.notes[0]).toContain(ctr(renamed, 'gone'));
        expect(first.notes[0]).toContain('docker rm');
        expect((await states(renamed)).web).toContain('running');
        // Later ups are plain: the orphan alone is not a reason to recreate.
        for (const tag of ['second', 'third']) {
          const again = await holaUp(renamed, tag);
          expect(again).toMatchObject({ ok: true, forced: false, removed: [] });
          expect(again.kept).toEqual([`${renamed.project}_default`]);
        }
        // The operator removes the orphan; the next up removes the network, still without forcing.
        expect((await sh(`docker rm -f ${ctr(renamed, 'gone')}`)).ok).toBe(true);
        expect(await holaUp(renamed, 'fourth')).toMatchObject({
          ok: true,
          forced: false,
          removed: [`${renamed.project}_default`],
        });
      } finally {
        await teardown(renamed);
      }
    }, 300_000);

    test('a container of a service whose profile is no longer selected holds the old network without forcing every up', async () => {
      const compose = `services:\n${svc('web')}  extra:\n    image: ${IMG}\n    command: ["sleep", "600"]\n    profiles: [extras]\n`;
      const { legacy, renamed } = pair('r1', compose, 'web');
      try {
        // Started once with the profile on, as an app that had it enabled would have been.
        const file = await write(legacy, 'old');
        expect((await sh(`COMPOSE_PROFILES=extras docker compose -p ${legacy.project} -f ${file} up -d`)).ok).toBe(
          true,
        );
        expect((await states(legacy)).extra).toContain('running');

        const first = await holaUp(renamed, 'first', docker, []);
        expect(first).toMatchObject({ ok: true, forced: true, removed: [], kept: [`${renamed.project}_default`] });
        expect(first.notes[0]).toContain('profile is not enabled');
        expect(first.notes[0]).toContain(ctr(renamed, 'extra'));
        expect(first.notes[0]).not.toContain('no longer has');
        // `up` never moves it: it is still running, on the old network.
        expect((await states(renamed)).extra).toContain('running');
        expect(await netsOf(renamed, 'extra')).toContain(`${renamed.project}_default`);
        // ...and it does not make every later up recreate everything (it did: 3 of 3 forced).
        for (const tag of ['second', 'third', 'fourth']) {
          expect(await holaUp(renamed, tag, docker, [])).toMatchObject({ ok: true, forced: false, removed: [] });
        }
        // Once the operator enables the profile the next up moves it, and the old network goes.
        expect(await holaUp(renamed, 'enabled', docker, ['extras'])).toMatchObject({
          ok: true,
          forced: true,
          removed: [`${renamed.project}_default`],
        });
        expect(await netsOf(renamed, 'extra')).toContain(`app-${renamed.id}`);
      } finally {
        await teardown(renamed);
      }
    }, 300_000);

    test('a foreign container holding the old network is reported by name and does not force later ups', async () => {
      const { legacy, renamed } = pair('o2', quietCompose, 'web');
      const holder = `${RUN}-foreign`;
      try {
        expect((await up(legacy, 'old')).ok).toBe(true);
        expect(
          (await sh(`docker run -d --name ${holder} --network ${legacy.project}_default ${IMG} sleep 600`)).ok,
        ).toBe(true);
        const first = await holaUp(renamed, 'first');
        expect(first).toMatchObject({ ok: true, forced: true, kept: [`${renamed.project}_default`] });
        expect(first.notes[0]).toContain(holder);
        expect(await holaUp(renamed, 'second')).toMatchObject({ ok: true, forced: false });
      } finally {
        await sh(`docker rm -f ${holder}`);
        await teardown(renamed);
      }
    }, 300_000);

    test('when Docker cannot be asked the state is unknown: the up recreates (the one-shot case still works) and nothing is removed', async () => {
      const bind = pathTo('u1');
      await mkdir(bind, { recursive: true });
      const { legacy, renamed } = pair('u1', migrateCompose(bind), 'web');
      const broken = {
        networkExists: async () => {
          throw new Error('docker unavailable');
        },
        containersOnNetwork: async () => {
          throw new Error('docker unavailable');
        },
        removeNetwork: async (n: string) => docker.removeNetwork(n),
        createNetwork: async (n: string, spec: Parameters<DockerService['createNetwork']>[1]) =>
          docker.createNetwork(n, spec),
      };
      try {
        expect((await up(legacy, 'old')).ok).toBe(true);
        const r = await holaUp(renamed, 'new', broken);
        expect(r).toMatchObject({ ok: true, forced: true, unknown: true, removed: [], kept: [] });
        expect((await states(renamed)).web).toContain('running'); // the migrate one-shot found `db` on the new network
        expect(await docker.networkExists(`${renamed.project}_default`)).toBe(true); // nothing removed on an unknown state
        // Docker answers again: the move is already done, the network is removed.
        expect(await holaUp(renamed, 'later')).toMatchObject({
          ok: true,
          forced: false,
          removed: [`${renamed.project}_default`],
        });
      } finally {
        await teardown(renamed);
      }
    }, 300_000);

    test('a multi-service app keeps its named volume, anonymous volume and bind mount, and its healthcheck gates the new containers', async () => {
      const bind = pathTo('v1');
      await mkdir(bind, { recursive: true });
      const nv = `${RUN}-nv`;
      const compose = `services:
  db:
    image: ${IMG}
    command: ["sh", "-c", "[ -f /named/marker ] || echo named-marker > /named/marker; sleep 600"]
    volumes: ["${nv}:/named", "${bind}:/bind"]
    healthcheck: { test: ["CMD", "test", "-f", "/named/marker"], interval: 1s, retries: 30 }
  job:
    image: ${IMG}
    restart: "no"
    command: ["sh", "-c", "getent hosts db && { [ -f /anon/marker ] || echo anon-marker > /anon/marker; echo bind-marker > /bind/marker; }"]
    volumes: ["/anon", "${bind}:/bind"]
    depends_on: { db: { condition: service_healthy } }
  web:
    image: ${IMG}
    command: ["sleep", "600"]
    depends_on: { job: { condition: service_completed_successfully } }
volumes:
  ${nv}: {}
`;
      const { legacy, renamed } = pair('v1', compose, 'web');
      try {
        expect((await up(legacy, 'old')).ok).toBe(true);
        // Data written by the OLD containers, and a marker only they could have left.
        expect((await sh(`docker exec ${ctr(legacy, 'db')} sh -c 'echo before-rename > /named/before'`)).ok).toBe(true);
        expect(
          (
            await sh(
              `docker run --rm --volumes-from ${ctr(legacy, 'job')} ${IMG} sh -c 'echo anon-before > /anon/before'`,
            )
          ).ok,
        ).toBe(true);
        await writeFile(join(bind, 'before'), 'bind-before');

        const r = await holaUp(renamed, 'new');
        expect(r).toMatchObject({ ok: true, forced: true, kept: [] });
        const st = await states(renamed);
        expect(st.db).toContain('healthy');
        expect(st.web).toContain('running');

        const read = async (cmd: string) => (await sh(cmd)).stdout.trim();
        expect(await read(`docker exec ${ctr(renamed, 'db')} cat /named/before`)).toBe('before-rename');
        expect(await read(`docker exec ${ctr(renamed, 'db')} cat /named/marker`)).toBe('named-marker');
        expect(await read(`docker run --rm --volumes-from ${ctr(renamed, 'job')} ${IMG} cat /anon/before`)).toBe(
          'anon-before',
        );
        expect(await read(`docker run --rm --volumes-from ${ctr(renamed, 'job')} ${IMG} cat /anon/marker`)).toBe(
          'anon-marker',
        );
        expect((await readFile(join(bind, 'before'), 'utf8')).trim()).toBe('bind-before');
        expect((await readFile(join(bind, 'marker'), 'utf8')).trim()).toBe('bind-marker');
      } finally {
        // `down -v` leaves the job's anonymous volume behind once the job has exited.
        const anon = (
          await sh(
            `docker inspect ${ctr(renamed, 'job')} --format '{{range .Mounts}}{{if eq .Destination "/anon"}}{{.Name}}{{end}}{{end}}'`,
          )
        ).stdout.trim();
        await teardown(renamed);
        if (anon) await sh(`docker volume rm ${anon}`);
      }
    }, 300_000);

    test('a contract-provider-shaped app (every service on the shared network, with a one-shot) moves and resolves its own siblings', async () => {
      const compose = `services:
${svc('console')}${svc('api')}  setup:
    image: ${IMG}
    restart: "no"
    command: ["sh", "-c", "getent hosts api"]
    depends_on: { api: { condition: service_started } }
`;
      const { legacy, renamed } = pair('p1', compose, 'console', true);
      const foreign = app('p2', `services:\n${svc('api')}`, 'api', { isolate: true });
      try {
        expect((await up(foreign)).ok).toBe(true);
        expect((await up(legacy, 'old')).ok).toBe(true);
        expect(await holaUp(renamed, 'new')).toMatchObject({ ok: true, forced: true, kept: [] });
        expect(await aliasesOnShared(renamed, 'api')).toContain('api'); // really attached to the shared network
        expect(await netsOf(renamed, 'setup')).toContain(`app-${renamed.id}`);
        expect(await resolve(renamed, 'console', 'api')).toBe(await ip(renamed, 'api', `app-${renamed.id}`));
        expect((await states(renamed)).setup).toContain('Exited (0)');
      } finally {
        await teardown(renamed, foreign);
      }
    }, 300_000);
  });
});
