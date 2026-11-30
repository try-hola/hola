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
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  attachToHolaNetwork,
  attachContractServicesToHolaNetwork,
  isolateProjectNetworks,
  legacyProjectNetworkNames,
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
  const up = async (a: App, tag = 'compose', extra = '') => {
    const file = await write(a, tag);
    return sh(`docker compose -p ${a.project} -f ${file} up -d ${extra}`);
  };
  const ctr = (a: App, service: string) => `${a.project}-${service}-1`;
  const resolve = async (a: App, from: string, name: string) =>
    (await sh(`docker exec ${ctr(a, from)} getent hosts ${name}`)).stdout.trim().split(/\s+/)[0];
  const ip = async (a: App, service: string, net: string) =>
    (await sh(`docker inspect ${ctr(a, service)} --format '{{(index .NetworkSettings.Networks "${net}").IPAddress}}'`)).stdout.trim();
  const aliasesOnShared = async (a: App, service: string): Promise<string[]> =>
    (
      await sh(
        `docker inspect ${ctr(a, service)} --format '{{range $k,$v := .NetworkSettings.Networks}}{{if eq $k "${SHARED}"}}{{range $v.Aliases}}{{.}} {{end}}{{end}}{{end}}'`,
      )
    ).stdout.trim().split(/\s+/).filter(Boolean);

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
      if (file) await sh(`docker compose -p ${project} -f ${file} down -t 1 --remove-orphans`);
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

    test('an attached service answers to its service name and routing alias; an internal one is not on it', async () => {
      const web = await aliasesOnShared(A, 'web');
      expect(web).toContain('web');
      expect(web).toContain(A.id);
      expect(await aliasesOnShared(A, 'omnigraph')).toEqual([]);
    });

    test('holaNetworkNames reports the names Docker holds, and the guard flags the pair', async () => {
      const a = holaNetworkNames(COMPOSE_A, { ingressService: 'web', ingressAttached: true, providerAttached: false, routingAlias: A.id });
      const b = holaNetworkNames(COMPOSE_B, { ingressService: 'omnigraph', ingressAttached: true, providerAttached: false, routingAlias: B.id });
      expect(a.attached).toEqual(['web']);
      expect(b.attached).toEqual(['omnigraph']);
      for (const [x, svcName, names] of [[A, 'web', a], [B, 'omnigraph', b]] as const) {
        const held = await aliasesOnShared(x, svcName);
        for (const n of [...names.attached, names.routingAlias!]) expect(held).toContain(n);
      }
      expect(findHolaAliasCollisions(b, [{ id: A.id, name: 'a', names: a }])).toEqual([
        expect.objectContaining({ name: 'omnigraph', kind: 'shadows-internal', severity: 'refuse' }),
      ]);
    });
  });

  describe("the bug, under Hola's old network names (the project network sorts after the shared one)", () => {
    const A = app('c', COMPOSE_A, 'web', { isolate: false });
    const B = app('d', COMPOSE_B, 'omnigraph', { isolate: false });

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
      expect(
        findHolaAliasCollisions(
          holaNetworkNames(COMPOSE_C, { ingressService: 'console', ingressAttached: true, providerAttached: true }),
          [{ id: E.id, name: 'e', names: holaNetworkNames(COMPOSE_E, { ingressService: 'api', ingressAttached: true, providerAttached: false }) }],
        ),
      ).toEqual([expect.objectContaining({ name: 'api', kind: 'both-attached', severity: 'refuse' })]);
    }, 240_000);
  });

  describe('an app that predates the rename is recreated cleanly on its next up', () => {
    const legacy = app('j', COMPOSE_A, 'web', { isolate: false });
    const renamed = app('j', COMPOSE_A, 'web', { isolate: true });
    const B = app('k', COMPOSE_B, 'omnigraph', { isolate: true });

    test('the old network is replaced, lookups become the own sibling, the old network is removable', async () => {
      expect((await up(legacy, 'old')).ok).toBe(true);
      expect((await up(B)).ok).toBe(true);
      expect(await resolve(legacy, 'web', 'omnigraph')).toBe(await ip(B, 'omnigraph', SHARED)); // the bug
      const before = (await sh(`docker inspect ${ctr(legacy, 'web')} --format '{{.Id}}'`)).stdout.trim();

      expect((await up(renamed, 'new')).ok).toBe(true);
      const after = (await sh(`docker inspect ${ctr(renamed, 'web')} --format '{{.Id}}'`)).stdout.trim();
      expect(after).not.toBe(before); // recreated, as for any network change
      expect(await resolve(renamed, 'web', 'omnigraph')).toBe(await ip(renamed, 'omnigraph', `app-${renamed.id}`));

      // `up` leaves the pre-rename network behind; the names the server removes are exactly it.
      const stale = legacyProjectNetworkNames(renamed.yaml, renamed.id, renamed.project);
      expect(stale).toEqual([`${renamed.project}_default`]);
      expect((await sh(`docker network ls --format '{{.Name}}'`)).stdout.split('\n')).toContain(stale[0]);
      expect((await sh(`docker network rm ${stale[0]}`)).ok).toBe(true);
      expect(await resolve(renamed, 'web', 'omnigraph')).toBe(await ip(renamed, 'omnigraph', `app-${renamed.id}`));

      // `down` with the new compose removes the new network.
      expect((await sh(`docker compose -p ${renamed.project} -f ${files.get(renamed.project)} down -t 1`)).ok).toBe(true);
      expect((await sh(`docker network ls --format '{{.Name}}'`)).stdout.split('\n')).not.toContain(`app-${renamed.id}`);
    }, 300_000);
  });
});
