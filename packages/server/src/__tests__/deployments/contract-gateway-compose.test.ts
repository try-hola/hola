/**
 * Static check of the contract channel gateway in the platform compose stack
 * (hola#660, ADR 0008): the container the server attaches to a provider's
 * network forwards `/api/contracts/` and nothing else, to a name only the API
 * server answers to on `hola`, on the port the provider's API URL names — and
 * exposes nothing else (no API, no dashboard, no Docker provider, no socket, no
 * published port). The behaviour against a real daemon is covered by
 * `integration/app-network-isolation.it.ts`, which runs this exact service.
 */

import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parse as parseYAML } from 'yaml';

import { PLATFORM_HOLA_ALIASES } from '@hola/shared/compose-validate';
import {
  CONTRACTS_UPSTREAM_ALIAS,
  DEFAULT_INTERNAL_API_URL,
  platformContainers,
} from '../../services/core/platform-attachments';

const COMPOSE = parseYAML(readFileSync(join(import.meta.dir, '../../../../compose/docker-compose.yml'), 'utf8')) as {
  services: Record<string, Record<string, unknown>>;
};
const gateway = COMPOSE.services.contracts as {
  image: string;
  container_name: string;
  entrypoint: string[];
  command: string[];
  ports?: unknown;
  volumes?: unknown;
  networks?: unknown;
};
const script = gateway.command.join('\n');

/** The routing file the gateway writes for itself (the heredoc in its command). */
function routes(): {
  http: {
    routers: Record<string, { entryPoints: string[]; rule: string; service: string }>;
    services: Record<string, { loadBalancer: { servers: Array<{ url: string }> } }>;
  };
} {
  const m = script.match(/<<'ROUTES'\n([\s\S]*?)\nROUTES\n/);
  if (!m) throw new Error('the contracts service no longer writes its routing file inline');
  return parseYAML(m[1]);
}

describe('platform compose: contract channel gateway (hola#660)', () => {
  const apiPort = new URL(DEFAULT_INTERNAL_API_URL).port;

  test('is the container the server attaches, on the same image as the ingress proxy', () => {
    expect(gateway.container_name).toBe(platformContainers({}).contracts);
    expect(gateway.image).toBe(COMPOSE.services.traefik.image as string);
  });

  test('routes /api/contracts/ and nothing else', () => {
    const { routers } = routes().http;
    expect(Object.keys(routers)).toEqual(['contracts']);
    expect(routers.contracts.rule).toBe('PathPrefix(`/api/contracts/`)');
    expect(routers.contracts.entryPoints).toEqual(['contracts']);
  });

  test('forwards to the API server by a name distinct from the one it answers to', () => {
    const { routers, services } = routes().http;
    const urls = services[routers.contracts.service].loadBalancer.servers.map((s) => new URL(s.url));
    expect(urls.map((u) => `${u.hostname}:${u.port}`)).toEqual([`${CONTRACTS_UPSTREAM_ALIAS}:${apiPort}`]);
    // Were the upstream the provider-facing alias, the gateway would resolve its
    // own alias first on the provider network and forward to itself.
    expect(CONTRACTS_UPSTREAM_ALIAS).not.toBe(platformContainers({}).contractsAlias);
    const serverNets = COMPOSE.services.server.networks as { default: { aliases: string[] } };
    expect(serverNets.default.aliases).toContain(CONTRACTS_UPSTREAM_ALIAS);
  });

  test("listens on the port of the provider's API URL", () => {
    expect(script).toContain(`--entrypoints.contracts.address=:${apiPort}`);
  });

  test('exposes nothing but the contract entrypoint', () => {
    expect(gateway.ports).toBeUndefined();
    expect(gateway.volumes).toBeUndefined();
    expect(gateway.networks).toBeUndefined(); // the default `hola` network only
    expect(script).not.toMatch(/--api\b/);
    expect(script).not.toMatch(/--providers\.docker/);
    expect(script.match(/--entrypoints\.[a-z]+\.address/g)).toEqual(['--entrypoints.contracts.address']);
  });

  test('its names are reserved, so no app can answer for them (#622)', () => {
    expect(PLATFORM_HOLA_ALIASES).toContain(platformContainers({}).contracts);
    expect(PLATFORM_HOLA_ALIASES).toContain(CONTRACTS_UPSTREAM_ALIAS);
    expect(PLATFORM_HOLA_ALIASES).toContain(platformContainers({}).contractsAlias);
  });
});
