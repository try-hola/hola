/**
 * Compose network attachment tests (#15/#16 routing last-mile).
 *
 * The ingress service of a deployed app must join the external Traefik network
 * with an alias equal to the routing service name, so Traefik can reach it.
 */

import { describe, test, expect } from 'bun:test';
import { parse } from 'yaml';

import { attachToHolaNetwork, injectEnvironment, isolateProjectNetworks, legacyProjectNetworkNames, projectNetworkName } from '../../services/core/compose-network';

describe('attachToHolaNetwork', () => {
  test('attaches a single-service app to the hola network with the alias and keeps default', () => {
    const input = 'services:\n  gitea:\n    image: gitea/gitea\n';
    const out = parse(attachToHolaNetwork(input, { alias: 'gitea-abc123', ingressService: 'gitea' }));

    expect(out.networks.hola).toEqual({ external: true });
    expect(out.services.gitea.networks.hola).toEqual({ aliases: ['gitea-abc123'] });
    // No declared networks -> preserve implicit default connectivity.
    expect(out.services.gitea.networks.default).toEqual({});
  });

  test('exposes the named ingress service in a multi-service app, not the first', () => {
    const input = [
      'services:',
      '  db:',
      '    image: postgres',
      '  gitea:',
      '    image: gitea/gitea',
      '',
    ].join('\n');
    const out = parse(attachToHolaNetwork(input, { alias: 'gitea-xyz', ingressService: 'gitea' }));

    expect(out.services.gitea.networks.hola).toEqual({ aliases: ['gitea-xyz'] });
    expect(out.services.db.networks).toBeUndefined(); // db not exposed
  });

  test('preserves an explicitly declared network and adds hola', () => {
    const input = 'services:\n  app:\n    image: app\n    networks:\n      - backend\nnetworks:\n  backend: {}\n';
    const out = parse(attachToHolaNetwork(input, { alias: 'app-1' }));

    expect(out.services.app.networks.backend).toEqual({});
    expect(out.services.app.networks.hola).toEqual({ aliases: ['app-1'] });
    // Did not force the default network onto a service that declared its own.
    expect(out.services.app.networks.default).toBeUndefined();
  });

  test('falls back to the first service when the named ingress is absent', () => {
    const input = 'services:\n  web:\n    image: web\n';
    const out = parse(attachToHolaNetwork(input, { alias: 'a-1', ingressService: 'missing' }));
    expect(out.services.web.networks.hola).toEqual({ aliases: ['a-1'] });
  });

  test('returns the input unchanged when there are no services', () => {
    const input = 'networks:\n  x: {}\n';
    expect(attachToHolaNetwork(input, { alias: 'a-1' })).toBe(input);
  });
});

describe('injectEnvironment', () => {
  // A bare `- FOO` list entry is a host passthrough; normalising it to `FOO: ''`
  // would turn an inherited variable into an explicitly empty one (#439).
  test('preserves a bare list entry as a null (passthrough) map value', () => {
    const input = 'services:\n  app:\n    image: app:1\n    environment:\n      - FOO\n      - BAR=1\n';
    const yaml = injectEnvironment(input, { OIDC_ID: 'abc' }, {});
    expect(parse(yaml).services.app.environment).toEqual({ FOO: null, BAR: '1', OIDC_ID: 'abc' });
    expect(yaml).toContain('FOO: null');
  });

  test('a passthrough survives a second round-trip through the map form', () => {
    const once = injectEnvironment('services:\n  app:\n    image: app:1\n    environment:\n      - FOO\n', { A: '1' }, {});
    const twice = injectEnvironment(once, { B: '2' }, {});
    expect(parse(twice).services.app.environment).toEqual({ FOO: null, A: '1', B: '2' });
  });
});

describe('isolateProjectNetworks (#622)', () => {
  const ID = 'app-1a2b3c4d';
  const names = (yaml: string): Record<string, Record<string, unknown>> => parse(yaml).networks;

  test('names the implicit default network so it sorts before hola', () => {
    const out = isolateProjectNetworks('services:\n  web:\n    image: a:1\n', ID);
    expect(names(out).default.name).toBe(`app-${ID}`);
    expect((names(out).default.name as string) < 'hola').toBe(true);
  });

  test('composes with the attach helper: hola stays external and untouched', () => {
    const attached = attachToHolaNetwork('services:\n  web:\n    image: a:1\n', { alias: ID, ingressService: 'web' });
    const out = parse(isolateProjectNetworks(attached, ID));
    expect(out.networks.hola).toEqual({ external: true });
    expect(out.networks.default.name).toBe(`app-${ID}`);
    expect(out.services.web.networks.default).toEqual({});
  });

  test('renames declared networks too, keeping their settings; leaves external, self-named and platform ones', () => {
    const yaml = [
      'services:',
      '  web:',
      '    image: a:1',
      '    networks: [backend]',
      'networks:',
      '  backend:',
      '    driver: bridge',
      '  other:',
      '    external: true',
      '  named:',
      '    name: my-own-net',
      '  hola-ts-backend:',
      '    internal: true',
      '  default:',
      '    driver: bridge',
      '',
    ].join('\n');
    const n = names(isolateProjectNetworks(yaml, ID));
    expect(n.backend).toEqual({ driver: 'bridge', name: `app-${ID}_backend` });
    expect(n.other).toEqual({ external: true });
    expect(n.named).toEqual({ name: 'my-own-net' });
    expect(n['hola-ts-backend']).toEqual({ internal: true });
    expect(n.default).toEqual({ driver: 'bridge', name: `app-${ID}` });
  });

  test('every network it names sorts before hola; the legacy names are recoverable for cleanup', () => {
    const out = isolateProjectNetworks('services:\n  web:\n    image: a:1\nnetworks:\n  backend: {}\n', ID);
    for (const def of Object.values(names(out))) expect((def.name as string) < 'hola').toBe(true);
    expect(legacyProjectNetworkNames(out, ID, `hola-${ID}`).sort()).toEqual([`hola-${ID}_backend`, `hola-${ID}_default`]);
    // Before the rename (no networks declared) the legacy name is still the default one.
    expect(legacyProjectNetworkNames('services:\n  web:\n    image: a:1\n', ID, `hola-${ID}`)).toEqual([`hola-${ID}_default`]);
    expect(projectNetworkName(ID, 'default')).toBe(`app-${ID}`);
  });

  test('a network with a fixed ipam subnet keeps its name (the old one would still hold the subnet), and says why', () => {
    const yaml = [
      'services:', '  web:', '    image: a:1', '    networks: [pinned, free]',
      'networks:',
      '  pinned:', '    ipam:', '      config:', '        - subnet: 10.9.0.0/24',
      '  free:', '    driver: bridge',
      '  default:', '    ipam:', '      config:', '        - subnet: 10.8.0.0/24', '',
    ].join('\n');
    const skipped: Array<[string, string]> = [];
    const out = parse(isolateProjectNetworks(yaml, ID, (n, r) => skipped.push([n, r])));
    expect(out.networks.pinned.name).toBeUndefined();
    expect(out.networks.default.name).toBeUndefined();
    expect(out.networks.free.name).toBe(`app-${ID}_free`);
    expect(skipped.map(([n]) => n).sort()).toEqual(['default', 'pinned']);
    expect(skipped[0][1]).toContain('ipam');
    // Only the renamed ones are legacy-cleaned.
    expect(legacyProjectNetworkNames(isolateProjectNetworks(yaml, ID), ID, `hola-${ID}`)).toEqual([`hola-${ID}_free`]);
  });

  test('a compose with no services is returned as is', () => {
    expect(isolateProjectNetworks('services: {}\n', ID)).toBe('services: {}\n');
  });
});
