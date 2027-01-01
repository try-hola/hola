/**
 * The Authentik the integration suites run, read from the shipped Compose file (#862).
 *
 * The suites start Authentik with `docker run`, not Compose, so they used to carry their
 * own image strings, which drifted from the pin (a floating `2025.10` tag while Compose
 * named a digest). Reading the pin here keeps them on the bytes a release installs, and
 * `authentikRunFlags` carries the settings of the Compose services that the pinned
 * release needs and a bare `docker run` would miss. A hermetic test
 * (`routing/authentik-upgrade-path.test.ts`) fails when a suite names an Authentik image
 * itself.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYAML } from 'yaml';

interface Service {
  image?: string;
  shm_size?: string | number;
  environment?: Record<string, string> | string[];
}

const COMPOSE_FILE = join(import.meta.dir, '../../../../compose/docker-compose.yml');
const services = (parseYAML(readFileSync(COMPOSE_FILE, 'utf8')) as { services: Record<string, Service> }).services;

function service(name: string): Service {
  const s = services[name];
  if (!s?.image) throw new Error(`${COMPOSE_FILE} has no image for ${name}`);
  return s;
}

/** `ghcr.io/goauthentik/server:<version>@sha256:…`, as `authentik-server` pins it (the worker runs the same). */
export const AUTHENTIK_SERVER_IMAGE = service('authentik-server').image!;
/** `ghcr.io/goauthentik/ldap:<version>@sha256:…`, as `authentik-ldap` pins it. */
export const AUTHENTIK_LDAP_IMAGE = service('authentik-ldap').image!;

/** The Compose services' `shm_size` (upstream's Compose file sets it from 2026.2). */
export const AUTHENTIK_SHM_SIZE = String(service('authentik-server').shm_size ?? '');
if (!AUTHENTIK_SHM_SIZE) throw new Error(`${COMPOSE_FILE}: authentik-server has no shm_size`);

/**
 * `docker run` arguments for an Authentik server or worker, beyond the database and
 * bootstrap settings each suite passes: the `/dev/shm` size, and the Base URL, which
 * Authentik 2026.11 requires before a fresh instance starts (Compose sets it from
 * `HOLA_AUTHENTIK_PUBLIC_URL`). `baseUrl` is the origin the suite reaches Authentik at.
 */
export function authentikRunFlags(baseUrl: string): string[] {
  return ['--shm-size', AUTHENTIK_SHM_SIZE, '-e', `AUTHENTIK_WEB__BASE_URL=${baseUrl}`];
}

/** A TCP port on 127.0.0.1 that was free a moment ago, to publish Authentik on a known origin. */
export function freeLocalPort(): number {
  const s = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const port = s.port;
  void s.stop(true);
  if (!port) throw new Error('could not reserve a local port');
  return port;
}
