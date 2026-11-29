/**
 * Shared-network DNS aliases, proved against a REAL Docker daemon (#622).
 *
 * Establishes what `hola-network-names.ts` relies on: that a container joined to
 * a shared network answers to its compose SERVICE NAME there (not only to the
 * routing alias Hola adds), that an internal sibling is NOT visible there, and
 * that the sibling lookup of another app's container really does land on the
 * wrong container. The names the pure module reports are compared with the
 * aliases Docker actually holds. Uses a throwaway network, never `hola`.
 *
 * Gated like the other `*.it.ts` files: skipped, visibly, when no daemon
 * answers. Needs `alpine:3.20` (pulled on first use).
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { exec } from 'child_process';
import { promisify } from 'util';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { attachToHolaNetwork } from '../../services/core/compose-network';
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

const RUN = `holaalias${Date.now().toString(36)}`;
// Sorts before `<project>_default` ('-' < '_'), the order in which the shared
// network wins a sibling lookup; see the module comment in hola-network-names.ts.
const SHARED = `${RUN}-a-shared`;
const PROJECT_A = `${RUN}-a`;
const PROJECT_B = `${RUN}-b`;
const IMG = 'alpine:3.20';

const svc = (name: string) => `  ${name}:\n    image: ${IMG}\n    command: ["sleep", "600"]\n`;
const COMPOSE_A = `services:\n${svc('web')}${svc('omnigraph')}`;
const COMPOSE_B = `services:\n${svc('omnigraph')}`;

describe.skipIf(!dockerOk)('shared-network aliases against real Docker (#622)', () => {
  let dir: string;
  const fileA = () => join(dir, 'a.yml');
  const fileB = () => join(dir, 'b.yml');

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'hola-alias-it-'));
    expect((await sh(`docker network create ${SHARED}`)).ok).toBe(true);
    await writeFile(fileA(), attachToHolaNetwork(COMPOSE_A, { alias: `${RUN}-id-a`, ingressService: 'web', networkName: SHARED }));
    await writeFile(fileB(), attachToHolaNetwork(COMPOSE_B, { alias: `${RUN}-id-b`, ingressService: 'omnigraph', networkName: SHARED }));
    expect((await sh(`docker compose -p ${PROJECT_A} -f ${fileA()} up -d`)).ok).toBe(true);
    expect((await sh(`docker compose -p ${PROJECT_B} -f ${fileB()} up -d`)).ok).toBe(true);
  }, 240_000);

  afterAll(async () => {
    await sh(`docker compose -p ${PROJECT_A} -f ${fileA()} down -t 1 --remove-orphans`);
    await sh(`docker compose -p ${PROJECT_B} -f ${fileB()} down -t 1 --remove-orphans`);
    await sh(`docker network rm ${SHARED}`);
    await rm(dir, { recursive: true, force: true });
  }, 120_000);

  async function aliasesOnShared(project: string, service: string): Promise<string[]> {
    const r = await sh(
      `docker inspect ${project}-${service}-1 --format '{{range $k,$v := .NetworkSettings.Networks}}{{if eq $k "${SHARED}"}}{{range $v.Aliases}}{{.}} {{end}}{{end}}{{end}}'`,
    );
    return r.stdout.trim().split(/\s+/).filter(Boolean);
  }

  test('an attached service answers to its service name on the shared network; an internal one does not', async () => {
    const web = await aliasesOnShared(PROJECT_A, 'web');
    expect(web).toContain('web'); // the compose service name, added by Compose
    expect(web).toContain(`${RUN}-id-a`); // Hola's routing alias
    expect(await aliasesOnShared(PROJECT_A, 'omnigraph')).toEqual([]); // not on the network at all
  });

  test('holaNetworkNames reports exactly the service names Docker holds on the network', async () => {
    const a = holaNetworkNames(COMPOSE_A, { ingressService: 'web', ingressAttached: true, providerAttached: false });
    const b = holaNetworkNames(COMPOSE_B, { ingressService: 'omnigraph', ingressAttached: true, providerAttached: false });
    expect(a).toEqual({ attached: ['web'], internal: ['omnigraph'] });
    expect(b).toEqual({ attached: ['omnigraph'], internal: [] });
    for (const [project, svcName, names] of [[PROJECT_A, 'web', a], [PROJECT_B, 'omnigraph', b]] as const) {
      const held = await aliasesOnShared(project, svcName);
      for (const n of names.attached) expect(held).toContain(n);
    }
  });

  test("the hazard is real: A's ingress resolves its own sibling 'omnigraph' to B's container, and the guard predicts it", async () => {
    const ipOnShared = async (project: string, service: string) =>
      (await sh(`docker inspect ${project}-${service}-1 --format '{{(index .NetworkSettings.Networks "${SHARED}").IPAddress}}'`)).stdout.trim();
    const bIp = await ipOnShared(PROJECT_B, 'omnigraph');
    const resolved = (await sh(`docker exec ${PROJECT_A}-web-1 getent hosts omnigraph`)).stdout.trim().split(/\s+/)[0];
    expect(resolved).toBe(bIp);

    // What the install-time guard says about B being installed beside A.
    const a = holaNetworkNames(COMPOSE_A, { ingressService: 'web', ingressAttached: true, providerAttached: false });
    const b = holaNetworkNames(COMPOSE_B, { ingressService: 'omnigraph', ingressAttached: true, providerAttached: false });
    const found = findHolaAliasCollisions(b, [{ id: PROJECT_A, name: 'a', names: a }]);
    expect(found).toEqual([expect.objectContaining({ name: 'omnigraph', kind: 'shadows-internal', severity: 'refuse' })]);
  });
});
