/**
 * DNS names an app may hold (compose validator).
 *
 * Platform containers (Traefik, the contract gateway, the identity services)
 * are attached to app networks and resolve their upstreams by name there, and
 * Docker answers a name from the first attached network in lexical order. So
 * an app may not hold a platform name, a dotted name or a routing name under
 * ANY of the ways a compose file gives a container a name: its service key,
 * `container_name`, `hostname` or a network alias. Every comparison is
 * case-insensitive and ignores a trailing dot, as Docker's resolver does.
 */

import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parse as parseYAML } from 'yaml';

import {
  PLATFORM_HOLA_ALIASES,
  PLATFORM_HOLA_GENERIC_ALIASES,
  appDnsNameProblem,
  isRoutingNameShaped,
  normalizeDnsName,
  validateComposeDocument,
} from '@hola/shared/compose-validate';
import type { ValidationIssue } from '@hola/shared';
import { coreRoutesFromEnv } from '../../services/core/routing';
import { CONTRACTS_UPSTREAM_ALIAS, platformContainers } from '../../services/core/platform-attachments';

const errorCodes = (yaml: string) =>
  validateComposeDocument(yaml)
    .filter((i: ValidationIssue) => i.severity === 'error')
    .map((i) => i.code);

const withHostname = (hostname: string, key = 'web') => `services:\n  ${key}:\n    image: nginx:1.27\n    hostname: "${hostname}"\n`;
const withAlias = (alias: string) => `services:\n  web:\n    image: nginx:1.27\n    networks:\n      default:\n        aliases: ["${alias}"]\n`;
const withContainerName = (name: string) => `services:\n  web:\n    image: nginx:1.27\n    container_name: "${name}"\n`;
const withKey = (key: string) => `services:\n  "${key}":\n    image: nginx:1.27\n`;

describe('hostname', () => {
  test.each(['authentik-server', 'hola-web', 'hola-api', 'authentik-postgres', 'traefik', 'hola-contracts'])(
    'hostname %s (a name a platform container resolves) is refused',
    (name) => {
      expect(errorCodes(withHostname(name))).toContain('HOSTNAME_NOT_ALLOWED');
    },
  );

  test("a hostname equal to another deployment's id is refused", () => {
    expect(errorCodes(withHostname('gitea-3f9a2c7b'))).toContain('HOSTNAME_NOT_ALLOWED');
  });

  test('case and trailing-dot variants of a platform name are refused', () => {
    for (const name of ['Authentik-Server', 'AUTHENTIK-SERVER', 'authentik-server.']) {
      expect(errorCodes(withHostname(name))).toContain('HOSTNAME_NOT_ALLOWED');
    }
  });

  test('a hostname that only restates the service key is allowed, in any case', () => {
    expect(errorCodes(withHostname('web'))).toEqual([]);
    expect(errorCodes(withHostname('Web'))).toEqual([]);
  });

  test('a hostname restating the key with a dot is refused', () => {
    expect(errorCodes(withHostname('web.'))).toContain('HOSTNAME_NOT_ALLOWED');
    expect(errorCodes(withHostname('web.hola'))).toContain('HOSTNAME_NOT_ALLOWED');
  });

  test('any other hostname is refused, naming the service', () => {
    const issue = validateComposeDocument(withHostname('my-box')).find((i) => i.code === 'HOSTNAME_NOT_ALLOWED');
    expect(issue?.path).toBe('services.web.hostname');
    expect(issue?.message).toContain("'web'");
  });

  test('a domainname is refused', () => {
    const yaml = 'services:\n  web:\n    image: nginx:1.27\n    domainname: example.test\n';
    expect(errorCodes(yaml)).toContain('DOMAINNAME_NOT_ALLOWED');
  });
});

describe('dotted names', () => {
  test('a dotted service key naming a qualified platform name is refused', () => {
    expect(errorCodes(withKey('authentik-server.hola'))).toEqual(expect.arrayContaining(['RESERVED_SERVICE_NAME']));
    expect(errorCodes(withKey('db.internal'))).toContain('DNS_NAME_NOT_ALLOWED');
  });

  test('a dotted container_name or alias is refused', () => {
    expect(errorCodes(withContainerName('web.example.test'))).toContain('DNS_NAME_NOT_ALLOWED');
    expect(errorCodes(withAlias('auth.example.test'))).toContain('DNS_NAME_NOT_ALLOWED');
  });

  test('a trailing dot does not hide a platform name', () => {
    expect(errorCodes(withAlias('hola-web.'))).toContain('RESERVED_SERVICE_NAME');
    expect(errorCodes(withAlias('Hola-Api.'))).toContain('RESERVED_SERVICE_NAME');
  });
});

describe('routing names', () => {
  test.each([
    ['a service key', withKey('gitea-3f9a2c7b')],
    ['a container_name', withContainerName('Gitea-3F9A2C7B')],
    ['an alias', withAlias('uptime-kuma-0a1b2c3d')],
    ['a legacy UUID id as an alias', withAlias('0b6e1f4a-9c2d-4e8f-a1b3-5d7c9e0f2a4b')],
  ])("%s with a deployment id's shape is refused", (_what, yaml) => {
    expect(errorCodes(yaml)).toContain('DNS_NAME_NOT_ALLOWED');
  });

  test('names that merely end in digits are not routing names', () => {
    expect(isRoutingNameShaped('postgres-16')).toBe(false);
    expect(isRoutingNameShaped('cache2')).toBe(false);
    expect(isRoutingNameShaped('worker-1')).toBe(false);
    expect(isRoutingNameShaped('deadbeef')).toBe(false);
    expect(isRoutingNameShaped('gitea-3f9a2c7b')).toBe(true);
    expect(isRoutingNameShaped('Gitea-3F9A2C7B.')).toBe(true);
  });
});

describe('reserved platform names', () => {
  test('names under a platform prefix are reserved, in any case', () => {
    for (const yaml of [withKey('hola-anything'), withAlias('Authentik-Outpost'), withContainerName('HOLA-thing')]) {
      expect(errorCodes(yaml)).toContain('RESERVED_SERVICE_NAME');
    }
  });

  test('ordinary names, including the generic ones the platform also uses, stay valid', () => {
    for (const name of ['web', 'server', 'contracts', 'db', 'postgres', 'redis', 'backrest-hola-autowire', 'immich-server']) {
      expect(appDnsNameProblem(name)).toBeUndefined();
    }
  });

  test('normalizeDnsName folds case and a trailing dot', () => {
    expect(normalizeDnsName(' Authentik-Server. ')).toBe('authentik-server');
  });
});

describe('MCP aggregation names (spec 002, D02-8)', () => {
  const names = ['hola-mcp-gateway', 'hola-mcp-auth', 'Hola-MCP-Gateway', 'HOLA-MCP-AUTH', 'hola-mcp-gateway.'];

  test('are in the explicit reserved list the reconciler reads', () => {
    expect(PLATFORM_HOLA_ALIASES).toContain('hola-mcp-gateway');
    expect(PLATFORM_HOLA_ALIASES).toContain('hola-mcp-auth');
  });

  test.each(names)('%s is refused as a hostname', (name) => {
    expect(errorCodes(withHostname(name))).toContain('HOSTNAME_NOT_ALLOWED');
  });

  test.each(names)('%s is refused as a network alias', (name) => {
    expect(errorCodes(withAlias(name)).length).toBeGreaterThan(0);
  });

  test.each(names)('%s is refused as a container_name and as a service key', (name) => {
    expect(errorCodes(withContainerName(name)).length).toBeGreaterThan(0);
    expect(errorCodes(withKey(name)).length).toBeGreaterThan(0);
  });

  test.each(['hola-mcp-gateway', 'hola-mcp-auth', 'HOLA-MCP-GATEWAY.'])('appDnsNameProblem(%s) is reserved', (name) => {
    expect(appDnsNameProblem(name)).toBe('reserved');
  });
});

describe('names Docker or Compose would answer differently from how they are written', () => {
  // Docker lowercases a name one code point at a time (Go's strings.ToLower),
  // which folds U+0130 to an ASCII 'i'; a full Unicode lowercase does not.
  const folded = 'authent\u0130k-server';

  test('a non-ASCII letter that Docker folds into a platform name is reserved', () => {
    expect(normalizeDnsName(folded)).toBe('authentik-server');
    expect(errorCodes(withAlias(folded))).toContain('RESERVED_SERVICE_NAME');
    expect(errorCodes(withContainerName('traef\u0130k'))).toContain('RESERVED_SERVICE_NAME');
  });

  test('any other non-ASCII or whitespace character is refused', () => {
    for (const name of ['caf\u00e9', 'po\u017ftgres', ' db', 'db ', 'my db']) {
      expect(errorCodes(withAlias(name))).toContain('DNS_NAME_NOT_ALLOWED');
    }
    expect(errorCodes(withHostname(' web'))).toContain('HOSTNAME_NOT_ALLOWED');
  });

  test('an interpolated container_name or alias is refused: Compose resolves it after validation', () => {
    for (const name of ['${CN}', '${CN:-authentik-server}', '$CN', 'app-${SUFFIX}']) {
      expect(errorCodes(withContainerName(name))).toContain('DNS_NAME_NOT_ALLOWED');
      expect(errorCodes(withAlias(name))).toContain('DNS_NAME_NOT_ALLOWED');
    }
  });

  test('a top-level include is refused: its services carry names never checked', () => {
    const yaml = 'include:\n  - path: ./other.yml\nservices:\n  web:\n    image: nginx:1.27\n';
    expect(errorCodes(yaml)).toContain('INCLUDE_NOT_ALLOWED');
  });

  test('ordinary ASCII names with underscores and digits stay valid', () => {
    for (const name of ['my_db', 'db2', 'Cache-01', '42']) expect(appDnsNameProblem(name)).toBeUndefined();
  });
});

/**
 * The reserved list is derived, not remembered: every name the platform's own
 * stack gives a container, and every upstream host a platform container
 * resolves, must be a name no app can hold.
 */
describe('the reserved list covers every platform name', () => {
  const composeDir = join(import.meta.dir, '../../../../compose');
  const files = ['docker-compose.yml', 'docker-compose.dev.yml', 'docker-compose.dns01.yml', 'docker-compose.build.yml'];

  const platformNames = () => {
    const names = new Set<string>();
    const hosts = new Set<string>();
    const keys = new Set<string>();
    for (const file of files) {
      const text = readFileSync(join(composeDir, file), 'utf8');
      const doc = parseYAML(text) as { services?: Record<string, Record<string, unknown> | null> };
      for (const [key, svc] of Object.entries(doc.services ?? {})) {
        keys.add(key);
        if (typeof svc?.container_name === 'string') names.add(svc.container_name);
        if (typeof svc?.hostname === 'string') names.add(svc.hostname);
        const nets = svc?.networks;
        if (nets && typeof nets === 'object' && !Array.isArray(nets)) {
          for (const cfg of Object.values(nets as Record<string, { aliases?: unknown } | null>)) {
            for (const a of Array.isArray(cfg?.aliases) ? cfg.aliases : []) if (typeof a === 'string') names.add(a);
          }
        }
      }
      // Single-label upstream hosts (`http://authentik-server:9000`): names a
      // platform container resolves through Docker's DNS.
      for (const m of text.matchAll(/https?:\/\/([a-z0-9-]+)[:/]/gi)) hosts.add(m[1]);
    }
    return { names, hosts, keys };
  };

  test('every container_name, hostname and alias in the platform compose files', () => {
    const { names } = platformNames();
    expect(names.size).toBeGreaterThan(0);
    for (const n of names) expect(PLATFORM_HOLA_ALIASES).toContain(n);
  });

  test('every single-label upstream host in the platform compose files', () => {
    const { hosts } = platformNames();
    expect(hosts.size).toBeGreaterThan(0);
    for (const h of hosts) expect(PLATFORM_HOLA_ALIASES).toContain(h);
  });

  test('every platform service key is reserved or a known generic name', () => {
    const { keys } = platformNames();
    for (const k of keys) expect([...PLATFORM_HOLA_ALIASES, ...PLATFORM_HOLA_GENERIC_ALIASES]).toContain(k);
  });

  test("every core route's upstream host and every platform container the server attaches", () => {
    const routes = coreRoutesFromEnv({
      HOLA_DOMAIN: 'hola.example.test',
      HOLA_AUTH_MODE: 'authentik',
      HOLA_AUTHENTIK_DOMAIN: 'auth.example.test',
    } as NodeJS.ProcessEnv);
    const upstreams = routes.flatMap((r) => (r.url ? [new URL(r.url).hostname] : []));
    expect(upstreams.length).toBeGreaterThan(0);
    const { traefik, server, ldap, identity, contracts, contractsAlias } = platformContainers({});
    for (const n of [...upstreams, traefik, server, ldap, identity, contracts, contractsAlias, CONTRACTS_UPSTREAM_ALIAS]) {
      expect(PLATFORM_HOLA_ALIASES).toContain(n);
      expect(appDnsNameProblem(n)).toBe('reserved');
    }
  });
});
