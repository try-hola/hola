/**
 * Compose rewrites for app network isolation (spec 012, ADR 0008).
 *
 * Under `enforce` an app is never declared on the shared `hola` network: the
 * routing alias goes on the ingress service's own `default` network (which the
 * platform attaches Traefik to), and a contract provider's services are put on
 * `default` (which the platform attaches the API to).
 */

import { describe, test, expect } from 'bun:test';
import { parse } from 'yaml';

import {
  attachRoutingAlias,
  defaultNetworkName,
  ensureServicesOnDefault,
  isolateProjectNetworks,
} from '../../services/core/compose-network';

type Doc = {
  networks?: Record<string, Record<string, unknown> | null>;
  services: Record<string, { networks?: Record<string, { aliases?: string[] } | null> | string[] }>;
};

describe('attachRoutingAlias', () => {
  test('puts the alias on the ingress service default network and never declares hola', () => {
    const out = attachRoutingAlias('services:\n  db:\n    image: postgres:16\n  web:\n    image: nginx:1.27\n', {
      alias: 'web-1234',
      ingressService: 'web',
    });
    const doc = parse(out) as Doc;
    expect((doc.services.web.networks as Record<string, { aliases?: string[] }>).default.aliases).toEqual(['web-1234']);
    expect(doc.services.db.networks).toBeUndefined();
    expect(out).not.toContain('hola');
    expect(out).not.toContain('external');
  });

  test('falls back to the first service when the declared ingress does not exist', () => {
    const doc = parse(attachRoutingAlias('services:\n  app:\n    image: a:1\n', { alias: 'x', ingressService: 'missing' })) as Doc;
    expect((doc.services.app.networks as Record<string, { aliases?: string[] }>).default.aliases).toEqual(['x']);
  });

  test('a service with declared networks keeps them and also joins default with the alias', () => {
    const doc = parse(
      attachRoutingAlias('services:\n  app:\n    image: a:1\n    networks: [backend]\nnetworks:\n  backend: {}\n', { alias: 'x' }),
    ) as Doc;
    const nets = doc.services.app.networks as Record<string, { aliases?: string[] } | null>;
    expect(Object.keys(nets).sort()).toEqual(['backend', 'default']);
    expect(nets.default?.aliases).toEqual(['x']);
  });

  test('is idempotent: the alias is not duplicated', () => {
    const once = attachRoutingAlias('services:\n  app:\n    image: a:1\n', { alias: 'x' });
    const twice = attachRoutingAlias(once, { alias: 'x' });
    expect((parse(twice) as Doc).services.app.networks).toEqual({ default: { aliases: ['x'] } });
  });
});

describe('ensureServicesOnDefault', () => {
  test('adds default to services that declared networks, leaves undeclared ones alone, skips the logs proxy', () => {
    const input = [
      'services:',
      '  app:',
      '    image: a:1',
      '    networks: [backend]',
      '  worker:',
      '    image: w:1',
      '  hola-docker-proxy:',
      '    image: p:1',
      '    networks: [logs]',
      'networks:',
      '  backend: {}',
      '  logs: {}',
      '',
    ].join('\n');
    const doc = parse(ensureServicesOnDefault(input, { skipServices: ['hola-docker-proxy'] })) as Doc;
    expect(Object.keys(doc.services.app.networks as object).sort()).toEqual(['backend', 'default']);
    expect(doc.services.worker.networks).toBeUndefined();
    expect(doc.services['hola-docker-proxy'].networks).toEqual(['logs']);
    expect(JSON.stringify(doc)).not.toContain('hola"');
  });
});

describe('defaultNetworkName', () => {
  test('is the per-app name once the networks are isolated', () => {
    const isolated = isolateProjectNetworks('services:\n  app:\n    image: a:1\n', 'myapp-1');
    expect(defaultNetworkName(isolated, 'hola-myapp-1')).toBe('app-myapp-1');
  });

  test("is Compose's own name when the default network was left unrenamed", () => {
    expect(defaultNetworkName('services:\n  app:\n    image: a:1\n', 'hola-myapp-1')).toBe('hola-myapp-1_default');
  });
});
