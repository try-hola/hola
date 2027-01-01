/**
 * App Compose key allowlists (#887).
 *
 * Service keys, lifecycle-hook keys and network definition keys are checked
 * against allowlists, so a key Compose adds later is refused until someone
 * decides Hola supports it. Two recorded fixtures pin the inputs:
 *
 * - `catalog-compose-keys.json`: every key the catalog bundles use. Each must
 *   stay accepted.
 * - `compose-spec-keys.json`: every key the Compose schema defines. Each must
 *   be classified (allowed, refused, or `build`, which `validateImage` owns),
 *   and every allowlisted key must be one the schema defines. Refreshing the
 *   fixture from a newer schema is how a new Compose key gets noticed.
 */

import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ValidationIssue } from '@hola/shared';
import {
  validateComposeDocument,
  ALLOWED_SERVICE_KEYS,
  ALLOWED_HOOK_KEYS,
  ALLOWED_NETWORK_KEYS,
  ALLOWED_BRIDGE_DRIVER_OPTS,
} from '@hola/shared/compose-validate';

interface KeyFixture {
  serviceKeys: string[];
  hookKeys: string[];
  networkKeys: string[];
}
interface CatalogFixture extends KeyFixture {
  apps: Record<string, { services: string[]; hooks: string[]; networks: string[] }>;
}

const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(join(import.meta.dir, '../fixtures', name), 'utf8')) as T;
const catalog = fixture<CatalogFixture>('catalog-compose-keys.json');
const spec = fixture<KeyFixture>('compose-spec-keys.json');

const ALLOWLIST_CODES = new Set([
  'UNKNOWN_SERVICE_KEY',
  'PRIVILEGED_KEY_NOT_ALLOWED',
  'INVALID_HOOK',
  'HOOK_KEY_NOT_ALLOWED',
  'UNKNOWN_NETWORK_KEY',
  'NETWORK_DRIVER_NOT_ALLOWED',
  'NETWORK_DRIVER_OPT_NOT_ALLOWED',
]);
const errors = (issues: ValidationIssue[]) => issues.filter((i) => i.severity === 'error');
const errorsOf = (yaml: string) => errors(validateComposeDocument(yaml));
const allowlistErrors = (yaml: string) => errorsOf(yaml).filter((i) => ALLOWLIST_CODES.has(i.code));

const service = (body: string) => `services:\n  app:\n    image: nginx:1.27\n${body}`;
const network = (body: string) =>
  `services:\n  app:\n    image: nginx:1.27\n    networks: [backend]\nnetworks:\n  backend:\n${body}`;

/** A value of the right shape for each key the catalog uses. */
const SAMPLE_VALUES: Record<string, unknown> = {
  command: ['true'],
  configs: [],
  depends_on: [],
  entrypoint: ['sh'],
  environment: { A: '1' },
  expose: ['80'],
  healthcheck: { test: ['CMD', 'true'] },
  image: 'nginx:1.27',
  init: true,
  labels: { a: 'b' },
  privileged: true,
  profiles: ['extra'],
  read_only: true,
  restart: 'unless-stopped',
  shm_size: '64m',
  stop_grace_period: '10s',
  tmpfs: ['/tmp'],
  user: '1000:1000',
  volumes: ['${HOLA_APP_DATA}/data:/data'],
};

describe('the catalog still validates (#887)', () => {
  test('the fixture records the catalog keys', () => {
    expect(Object.keys(catalog.apps).length).toBeGreaterThanOrEqual(30);
    expect(catalog.serviceKeys.length).toBeGreaterThan(0);
  });

  test.each(catalog.serviceKeys)('catalog service key `%s` is allowlisted', (key) => {
    expect(ALLOWED_SERVICE_KEYS.has(key)).toBe(true);
  });

  test('every catalog hook key and network key is allowlisted (none are used today)', () => {
    for (const key of catalog.hookKeys) expect(ALLOWED_HOOK_KEYS.has(key)).toBe(true);
    for (const key of catalog.networkKeys) expect(ALLOWED_NETWORK_KEYS.has(key)).toBe(true);
  });

  test.each(Object.entries(catalog.apps))(
    'a service with every key `%s` uses validates with no errors',
    (_app, keys) => {
      const svc: Record<string, unknown> = {};
      for (const key of keys.services) {
        expect(SAMPLE_VALUES).toHaveProperty(key);
        svc[key] = SAMPLE_VALUES[key];
      }
      expect(errors(validateComposeDocument(JSON.stringify({ services: { app: svc } })))).toEqual([]);
    },
  );
});

describe('every Compose schema key is classified (#887)', () => {
  test('every allowlisted key is one the Compose schema defines', () => {
    for (const key of ALLOWED_SERVICE_KEYS) expect(spec.serviceKeys).toContain(key);
    for (const key of ALLOWED_HOOK_KEYS) expect(spec.hookKeys).toContain(key);
    for (const key of ALLOWED_NETWORK_KEYS) expect(spec.networkKeys).toContain(key);
  });

  const refusedServiceKeys = spec.serviceKeys.filter((k) => !ALLOWED_SERVICE_KEYS.has(k) && k !== 'build');

  test.each(refusedServiceKeys)('service key `%s` is refused, naming the key and the service', (key) => {
    const issues = errorsOf(JSON.stringify({ services: { app: { image: 'nginx:1.27', [key]: 'x' } } }));
    const refusal = issues.find((i) => i.path === `services.app.${key}`);
    expect(refusal).toBeDefined();
    expect(['UNKNOWN_SERVICE_KEY', 'PRIVILEGED_KEY_NOT_ALLOWED']).toContain(refusal!.code);
    expect(refusal!.message).toContain(`'${key}'`);
    expect(refusal!.message).toContain(`Service 'app'`);
  });

  const refusedHookKeys = spec.hookKeys.filter((k) => !ALLOWED_HOOK_KEYS.has(k));
  test.each(refusedHookKeys)('hook key `%s` is refused', (key) => {
    const yaml = JSON.stringify({
      services: { app: { image: 'nginx:1.27', post_start: [{ command: 'true', [key]: 'x' }] } },
    });
    expect(errorsOf(yaml).map((i) => [i.code, i.path])).toContainEqual([
      'HOOK_KEY_NOT_ALLOWED',
      `services.app.post_start[0].${key}`,
    ]);
  });

  const refusedNetworkKeys = spec.networkKeys.filter((k) => !ALLOWED_NETWORK_KEYS.has(k));
  test.each(refusedNetworkKeys)('network key `%s` is refused', (key) => {
    const yaml = JSON.stringify({
      services: { app: { image: 'nginx:1.27', networks: ['backend'] } },
      networks: { backend: { [key]: 'x' } },
    });
    const refusal = errorsOf(yaml).find((i) => i.path === `networks.backend.${key}`);
    expect(refusal?.code).toBe('UNKNOWN_NETWORK_KEY');
    expect(refusal?.message).toContain(`'${key}'`);
  });
});

describe('service keys (#887)', () => {
  // Named in the issue: keys Compose added after the old denylist was written.
  test.each(['develop', 'gpus', 'provider', 'models', 'deploy', 'logging', 'links', 'external_links', 'umask'])(
    '`%s` is an unknown service key',
    (key) => {
      const refusal = errorsOf(service(`    ${key}: x\n`)).find((i) => i.code === 'UNKNOWN_SERVICE_KEY');
      expect(refusal?.path).toBe(`services.app.${key}`);
      expect(refusal?.message).toContain(`'${key}'`);
    },
  );

  test('a misspelled key is refused, not ignored', () => {
    const refusal = errorsOf(service('    enviroment:\n      A: "1"\n')).find((i) => i.code === 'UNKNOWN_SERVICE_KEY');
    expect(refusal?.path).toBe('services.app.enviroment');
  });

  test('an unknown key with no value is still refused', () => {
    expect(allowlistErrors(service('    gpus:\n')).map((i) => i.path)).toEqual(['services.app.gpus']);
  });

  test('a newer `pre_start` init container is refused with its reason', () => {
    const refusal = errorsOf(service('    pre_start:\n      - image: busybox:1.36\n        privileged: true\n')).find(
      (i) => i.path === 'services.app.pre_start',
    );
    expect(refusal?.code).toBe('PRIVILEGED_KEY_NOT_ALLOWED');
    expect(refusal?.message).toContain('init container');
  });

  test('an unknown key hidden behind a YAML merge key is refused', () => {
    const yaml = 'x-base: &base\n  gpus: all\nservices:\n  app:\n    <<: *base\n    image: nginx:1.27\n';
    expect(allowlistErrors(yaml).map((i) => i.path)).toEqual(['services.app.gpus']);
  });

  test('extension keys (`x-*`) stay allowed', () => {
    expect(errorsOf(service('    x-hola-note: anything\n'))).toEqual([]);
  });

  test('`build` is left to the image rule', () => {
    expect(allowlistErrors('services:\n  app:\n    build: ./app\n')).toEqual([]);
  });

  test('the harmless non-catalog keys are accepted', () => {
    const yaml = service(
      '    working_dir: /app\n    stop_signal: SIGINT\n    tty: true\n    stdin_open: true\n    mem_limit: 512m\n    cpus: "1.5"\n    cap_drop: [ALL]\n',
    );
    expect(errorsOf(yaml)).toEqual([]);
  });
});

describe('lifecycle hooks (#887)', () => {
  for (const hook of ['post_start', 'pre_stop']) {
    test(`\`${hook}\` with command, working_dir and environment is accepted`, () => {
      const yaml = service(
        `    ${hook}:\n      - command: ["sh", "-c", "true"]\n        working_dir: /app\n        environment:\n          A: "1"\n`,
      );
      expect(errorsOf(yaml)).toEqual([]);
    });

    test(`\`${hook}\` may not set privileged`, () => {
      const refusal = errorsOf(service(`    ${hook}:\n      - command: "true"\n        privileged: true\n`)).find(
        (i) => i.code === 'HOOK_KEY_NOT_ALLOWED',
      );
      expect(refusal?.path).toBe(`services.app.${hook}[0].privileged`);
      expect(refusal?.message).toContain(`'privileged'`);
      expect(refusal?.message).toContain(`'${hook}'`);
    });

    test(`\`${hook}\` may not set privileged, even to false`, () => {
      const yaml = service(`    ${hook}:\n      - command: "true"\n        privileged: false\n`);
      expect(allowlistErrors(yaml).map((i) => i.path)).toEqual([`services.app.${hook}[0].privileged`]);
    });

    test(`\`${hook}\` may not set user`, () => {
      const refusal = errorsOf(service(`    ${hook}:\n      - command: "true"\n        user: root\n`)).find(
        (i) => i.code === 'HOOK_KEY_NOT_ALLOWED',
      );
      expect(refusal?.path).toBe(`services.app.${hook}[0].user`);
      expect(refusal?.message).toContain(`'user'`);
    });

    test(`an unknown key in \`${hook}\` is refused`, () => {
      const yaml = service(`    ${hook}:\n      - command: "true"\n        image: busybox:1.36\n`);
      expect(allowlistErrors(yaml).map((i) => [i.code, i.path])).toEqual([
        ['HOOK_KEY_NOT_ALLOWED', `services.app.${hook}[0].image`],
      ]);
    });

    test(`\`${hook}\` that is not a list of mappings is refused`, () => {
      expect(allowlistErrors(service(`    ${hook}:\n      command: "true"\n`)).map((i) => [i.code, i.path])).toEqual([
        ['INVALID_HOOK', `services.app.${hook}`],
      ]);
      expect(allowlistErrors(service(`    ${hook}:\n      - "true"\n`)).map((i) => [i.code, i.path])).toEqual([
        ['INVALID_HOOK', `services.app.${hook}[0]`],
      ]);
    });
  }

  test('a later hook entry is checked, not only the first', () => {
    const yaml = service('    post_start:\n      - command: "true"\n      - command: "true"\n        user: "0"\n');
    expect(allowlistErrors(yaml).map((i) => i.path)).toEqual(['services.app.post_start[1].user']);
  });

  test("a hook's environment is checked like the service's", () => {
    const yaml = service('    post_start:\n      - command: "true"\n        environment:\n          - "1BAD=x"\n');
    expect(errorsOf(yaml).map((i) => [i.code, i.path])).toEqual([
      ['INVALID_ENV_FORM', 'services.app.post_start[0].environment[0]'],
    ]);
  });

  test('extension keys in a hook stay allowed', () => {
    expect(errorsOf(service('    post_start:\n      - command: "true"\n        x-note: hi\n'))).toEqual([]);
  });
});

describe('network definitions (#887)', () => {
  test('a bridge network, or one with no driver, is accepted', () => {
    expect(errorsOf(network('    driver: bridge\n'))).toEqual([]);
    expect(errorsOf(network('    internal: true\n    labels:\n      a: b\n'))).toEqual([]);
    expect(errorsOf(network('    {}\n'))).toEqual([]);
    expect(
      errorsOf('services:\n  app:\n    image: nginx:1.27\n    networks: [backend]\nnetworks:\n  backend:\n'),
    ).toEqual([]);
  });

  test.each(['macvlan', 'ipvlan', 'overlay', 'host', 'none', 'weave', 'Bridge', '${DRIVER}'])(
    'driver `%s` is refused',
    (driver) => {
      const refusal = errorsOf(network(`    driver: "${driver}"\n`)).find(
        (i) => i.code === 'NETWORK_DRIVER_NOT_ALLOWED',
      );
      expect(refusal?.path).toBe('networks.backend.driver');
      expect(refusal?.message).toContain(`'${driver}'`);
    },
  );

  test('driver_opts on a non-bridge driver are refused with the driver', () => {
    const yaml = network('    driver: macvlan\n    driver_opts:\n      parent: eth0\n');
    expect(allowlistErrors(yaml).map((i) => [i.code, i.path])).toEqual([
      ['NETWORK_DRIVER_NOT_ALLOWED', 'networks.backend.driver'],
      ['NETWORK_DRIVER_OPT_NOT_ALLOWED', 'networks.backend.driver_opts'],
    ]);
  });

  test.each([...ALLOWED_BRIDGE_DRIVER_OPTS])('harmless bridge option `%s` is accepted', (opt) => {
    expect(errorsOf(network(`    driver: bridge\n    driver_opts:\n      ${opt}: "false"\n`))).toEqual([]);
    expect(errorsOf(network(`    driver_opts:\n      ${opt}: "1400"\n`))).toEqual([]);
  });

  test.each([
    'com.docker.network.bridge.name',
    'com.docker.network.bridge.host_binding_ipv4',
    'com.docker.network.bridge.gateway_mode_ipv4',
    'com.docker.network.bridge.inhibit_ipv4',
    'parent',
  ])('bridge option `%s` is refused', (opt) => {
    const refusal = errorsOf(network(`    driver: bridge\n    driver_opts:\n      ${opt}: x\n`)).find(
      (i) => i.code === 'NETWORK_DRIVER_OPT_NOT_ALLOWED',
    );
    expect(refusal?.path).toBe(`networks.backend.driver_opts.${opt}`);
    expect(refusal?.message).toContain(`'${opt}'`);
  });

  test('a harmless option with a non-scalar value is refused', () => {
    const yaml = network('    driver_opts:\n      com.docker.network.driver.mtu:\n        nested: 1\n');
    expect(allowlistErrors(yaml).map((i) => i.path)).toEqual([
      'networks.backend.driver_opts.com.docker.network.driver.mtu',
    ]);
  });

  test('driver_opts that is not a mapping is refused', () => {
    expect(allowlistErrors(network('    driver_opts: [a]\n')).map((i) => i.path)).toEqual([
      'networks.backend.driver_opts',
    ]);
  });

  test('extension keys in a network definition stay allowed', () => {
    expect(errorsOf(network('    x-note: hi\n'))).toEqual([]);
  });

  test('`external: false` stays accepted; `external` and `name` keep their own codes', () => {
    expect(errorsOf(network('    external: false\n'))).toEqual([]);
    expect(errorsOf(network('    external: true\n')).map((i) => i.code)).toEqual(['NETWORK_EXTERNAL_NOT_ALLOWED']);
    expect(errorsOf(network('    name: shared\n')).map((i) => i.code)).toEqual(['NETWORK_NAME_NOT_ALLOWED']);
  });
});
