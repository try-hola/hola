/**
 * Which containers make the next `up` move an app off its old networks, and which
 * only keep the old network alive (#622). Only services `up` starts count.
 */
import { describe, test, expect } from 'bun:test';

import {
  planLegacyNetworks,
  cleanupLegacyNetworks,
  describeKeptNetwork,
  networkCreateSpec,
  prepareRenamedNetworks,
} from '../../services/core/legacy-networks';
import { networkCreateArgs, type NetworkContainer, type NetworkCreateSpec } from '../../services/core/docker';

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

describe('networkCreateSpec (#741)', () => {
  const labels = { 'com.docker.compose.project': PROJECT, 'com.docker.compose.network': 'backend' };

  test('takes every setting docker network create has, and adds the Compose labels', () => {
    const spec = networkCreateSpec(
      {
        name: `app-${ID}_backend`,
        driver: 'bridge',
        driver_opts: { 'com.docker.network.bridge.enable_icc': 'true' },
        internal: true,
        attachable: true,
        enable_ipv6: false,
        labels: { team: 'x' },
        ipam: { driver: 'default', options: { foo: 'bar' }, config: [] },
        'x-note': 'ignored',
      },
      PROJECT,
      'backend',
    );
    expect(spec).toEqual({
      driver: 'bridge',
      options: { 'com.docker.network.bridge.enable_icc': 'true' },
      internal: true,
      attachable: true,
      ipv6: false,
      labels: { team: 'x', ...labels },
      ipamDriver: 'default',
      ipamOptions: { foo: 'bar' },
    });
    expect(networkCreateArgs(`app-${ID}_backend`, spec as NetworkCreateSpec)).toEqual([
      'network',
      'create',
      '--driver',
      'bridge',
      '--opt',
      'com.docker.network.bridge.enable_icc=true',
      '--internal',
      '--attachable',
      '--ipv6=false',
      '--label',
      'team=x',
      '--label',
      `com.docker.compose.project=${PROJECT}`,
      '--label',
      'com.docker.compose.network=backend',
      '--ipam-driver',
      'default',
      '--ipam-opt',
      'foo=bar',
      `app-${ID}_backend`,
    ]);
  });

  test('a setting it cannot reproduce is a reason, never a dropped setting', () => {
    expect(networkCreateSpec({ name: 'n', ipam: { config: [{ gateway: '10.0.0.1' }] } }, PROJECT, 'default')).toEqual({
      reason: expect.stringContaining('ipam config'),
    });
    expect(networkCreateSpec({ name: 'n', something_new: 1 }, PROJECT, 'default')).toEqual({
      reason: expect.stringContaining('something_new'),
    });
    expect(networkCreateSpec({ name: 'n', internal: 'yes' }, PROJECT, 'default')).toEqual({
      reason: expect.stringContaining('internal'),
    });
    expect(networkCreateSpec({ name: 'n', driver_opts: { a: { b: 1 } } }, PROJECT, 'default')).toEqual({
      reason: expect.stringContaining('non-scalar'),
    });
  });
});

describe('prepareRenamedNetworks (#741)', () => {
  const resolved = {
    services: { web: { networks: { default: null, backend: null } } },
    networks: {
      default: { name: `app-${ID}`, ipam: {} },
      backend: { name: `app-${ID}_backend`, internal: true, ipam: {} },
      unused: { name: `app-${ID}_unused` },
    },
  };
  const yaml = `services:
  web: { image: a:1, networks: [default, backend] }
networks:
  backend: { internal: true }
  unused: {}
`;
  const creator = (existing: string[] = []) => ({
    calls: [] as Array<{ name: string; spec: NetworkCreateSpec }>,
    createNetwork: async function (
      this: { calls: Array<{ name: string; spec: NetworkCreateSpec }> },
      name: string,
      spec: NetworkCreateSpec,
    ) {
      this.calls.push({ name, spec });
      return { success: true, output: '', existed: existing.includes(name) };
    },
  });

  test('creates the renamed network of each old network that exists, and only those', async () => {
    const d = creator();
    const r = await prepareRenamedNetworks(d, resolved, yaml, ID, PROJECT, {
      networks: [`${PROJECT}_backend`],
      migrating: true,
      unknown: false,
    });
    expect(r).toEqual({ created: [`app-${ID}_backend`], existing: [], skipped: [] });
    expect(d.calls[0].spec).toEqual({
      internal: true,
      labels: { 'com.docker.compose.project': PROJECT, 'com.docker.compose.network': 'backend' },
    });
  });

  test('unknown state: every renamed network a service joins; one already there is reported, not an error', async () => {
    const d = creator([`app-${ID}`]);
    const r = await prepareRenamedNetworks(d, resolved, yaml, ID, PROJECT, {
      networks: [],
      migrating: true,
      unknown: true,
    });
    expect(d.calls.map((c) => c.name).sort()).toEqual([`app-${ID}`, `app-${ID}_backend`]);
    expect(r).toEqual({ created: [`app-${ID}_backend`], existing: [`app-${ID}`], skipped: [] });
  });

  test('no old network: nothing is created', async () => {
    const d = creator();
    expect(
      await prepareRenamedNetworks(d, resolved, yaml, ID, PROJECT, { networks: [], migrating: false, unknown: false }),
    ).toEqual({ created: [], existing: [], skipped: [] });
    expect(d.calls).toEqual([]);
  });

  test('a failed create is reported and left to Compose', async () => {
    const d = { createNetwork: async () => ({ success: false, output: 'boom', existed: false }) };
    const r = await prepareRenamedNetworks(d, resolved, yaml, ID, PROJECT, {
      networks: [LEGACY],
      migrating: true,
      unknown: false,
    });
    expect(r.skipped).toEqual([{ network: `app-${ID}`, reason: expect.stringContaining('boom') }]);
  });
});
