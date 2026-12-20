/**
 * Which containers make the next `up` move an app off its old networks, and which
 * only keep the old network alive (#622). Only services `up` starts count.
 */
import { describe, test, expect } from 'bun:test';

import { planLegacyNetworks, cleanupLegacyNetworks, describeKeptNetwork } from '../../services/core/legacy-networks';
import type { NetworkContainer } from '../../services/core/docker';

const ID = 'app-1a2b3c4d';
const PROJECT = `hola-${ID}`;
const LEGACY = `${PROJECT}_default`;
const COMPOSE = `services:
  web: { image: a:1 }
  worker: { image: a:1, profiles: [extras] }
`;
const c = (service: string, over: Partial<NetworkContainer> = {}): NetworkContainer => ({
  id: service,
  name: `${PROJECT}-${service}-1`,
  project: PROJECT,
  service,
  state: 'exited',
  ...over,
});
const fake = (holders: NetworkContainer[]) => ({
  removed: [] as string[],
  networkExists: async () => true,
  containersOnNetwork: async () => holders,
  removeNetwork: async function (this: { removed: string[] }, n: string) {
    this.removed.push(n);
    return { success: true, output: '' };
  },
});

describe('planLegacyNetworks', () => {
  test('an active service on the old network forces the move', async () => {
    expect(await planLegacyNetworks(fake([c('web')]), COMPOSE, ID, PROJECT, [])).toMatchObject({
      migrating: true,
      unknown: false,
    });
  });

  test('a service whose profile is not selected never forces it; once the profile is selected it does', async () => {
    expect((await planLegacyNetworks(fake([c('worker')]), COMPOSE, ID, PROJECT, [])).migrating).toBe(false);
    expect((await planLegacyNetworks(fake([c('worker')]), COMPOSE, ID, PROJECT, undefined)).migrating).toBe(false);
    expect((await planLegacyNetworks(fake([c('worker')]), COMPOSE, ID, PROJECT, ['other'])).migrating).toBe(false);
    expect((await planLegacyNetworks(fake([c('worker')]), COMPOSE, ID, PROJECT, ['extras'])).migrating).toBe(true);
  });

  test('a dropped service or a foreign container never forces it', async () => {
    expect(
      (await planLegacyNetworks(fake([c('gone'), c('x', { project: '' })]), COMPOSE, ID, PROJECT, [])).migrating,
    ).toBe(false);
  });
});

describe('cleanupLegacyNetworks', () => {
  test('names an inactive-profile container accurately, apart from dropped services and foreign containers', async () => {
    const docker = fake([c('worker', { state: 'running' }), c('gone'), c('x', { project: '', name: 'foreign-one' })]);
    const r = await cleanupLegacyNetworks(docker, COMPOSE, ID, PROJECT, []);
    expect(docker.removed).toEqual([]);
    expect(r.kept).toHaveLength(1);
    expect(r.kept[0].inactive.map((h) => h.service)).toEqual(['worker']);
    expect(r.kept[0].orphans.map((h) => h.service)).toEqual(['gone']);
    expect(r.kept[0].foreign.map((h) => h.name)).toEqual(['foreign-one']);
    const msg = describeKeptNetwork(r.kept[0]);
    expect(msg).toContain('profile is not enabled');
    expect(msg).toContain(`${PROJECT}-worker-1`);
    expect(msg).toContain('running or not');
    expect(msg).toContain('no longer has');
  });

  test('nothing holds it: it is removed', async () => {
    const docker = fake([]);
    expect((await cleanupLegacyNetworks(docker, COMPOSE, ID, PROJECT, [])).removed).toEqual([LEGACY]);
  });
});
