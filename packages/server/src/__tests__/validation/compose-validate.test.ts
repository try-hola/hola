/**
 * Strict Compose validation tests (#13).
 *
 * Exercises the pure validator in @hola/shared across the acceptance-criteria
 * cases: malformed YAML, environment variants, undefined resources, unsupported
 * host-port exposure, and valid multi-service bundles.
 */

import { describe, test, expect } from 'bun:test';
import { validateComposeDocument } from '@hola/shared/compose-validate';
import type { ValidationIssue } from '@hola/shared';

const codes = (issues: ValidationIssue[]) => issues.map((i) => i.code);
const errors = (issues: ValidationIssue[]) => issues.filter((i) => i.severity === 'error');

describe('validateComposeDocument', () => {
  test('malformed YAML yields a single INVALID_YAML error', () => {
    const issues = validateComposeDocument('services: [unclosed');
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe('INVALID_YAML');
    expect(issues[0].severity).toBe('error');
    expect(issues[0].message).toMatch(/Invalid Compose YAML/);
  });

  test('empty document reports NO_SERVICES', () => {
    expect(codes(validateComposeDocument(''))).toContain('NO_SERVICES');
  });

  test('document without services reports NO_SERVICES', () => {
    expect(codes(validateComposeDocument('version: "3"\n'))).toContain('NO_SERVICES');
  });

  test('a valid single-service bundle passes clean', () => {
    const yaml = `
services:
  web:
    image: nginx:1.27
    expose:
      - "80"
    environment:
      - LOG_LEVEL=info
`;
    expect(validateComposeDocument(yaml)).toEqual([]);
  });

  test('a service gated behind a Compose profile passes clean (#162)', () => {
    // An optional heavy dependency (e.g. Postiz's Elasticsearch) is gated behind a
    // `profiles:` key. The validator must not choke on it — it is how the platform
    // makes a service opt-in. `profiles:` publishes no host port, so it is allowed.
    const yaml = `
services:
  app:
    image: ghcr.io/acme/app:1.2.3
    expose:
      - "3000"
  elasticsearch:
    image: elasticsearch:8.15.0
    profiles:
      - elasticsearch
    expose:
      - "9200"
`;
    expect(validateComposeDocument(yaml)).toEqual([]);
  });

  test('a valid multi-service bundle with defined resources passes clean', () => {
    const yaml = `
services:
  app:
    image: ghcr.io/acme/app:1.2.3
    environment:
      APP_ENV: production
    volumes:
      - \${HOLA_APP_DATA}/app:/var/lib/app
      - \${HOLA_APP_DATA}/config:/etc/app:ro
    networks:
      - backend
    secrets:
      - api_key
  db:
    image: postgres:16
    volumes:
      - \${HOLA_APP_DATA}/db:/var/lib/postgresql/data
    networks:
      - backend
networks:
  backend:
secrets:
  api_key:
    external: true
`;
    expect(validateComposeDocument(yaml)).toEqual([]);
  });

  describe('host-port rejection', () => {
    test('short string form is rejected', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    ports:
      - "8080:80"
`;
      const errs = errors(validateComposeDocument(yaml));
      expect(errs).toHaveLength(1);
      expect(errs[0].code).toBe('HOST_PORT_NOT_ALLOWED');
      expect(errs[0].path).toBe('services.web.ports[0]');
    });

    test('host_ip form is rejected', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    ports:
      - "127.0.0.1:8080:80"
`;
      expect(codes(validateComposeDocument(yaml))).toContain('HOST_PORT_NOT_ALLOWED');
    });

    test('long published form is rejected', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    ports:
      - target: 80
        published: 8080
`;
      expect(codes(validateComposeDocument(yaml))).toContain('HOST_PORT_NOT_ALLOWED');
    });

    test('expose (container-internal) is allowed', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    expose:
      - "80"
`;
      expect(validateComposeDocument(yaml)).toEqual([]);
    });

    test('network_mode: host is rejected (publishes all ports on the host)', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    network_mode: host
`;
      const errs = errors(validateComposeDocument(yaml));
      expect(errs).toHaveLength(1);
      expect(errs[0].code).toBe('HOST_NETWORK_MODE_NOT_ALLOWED');
      expect(errs[0].path).toBe('services.web.network_mode');
    });

    test('non-host network_mode (e.g. service:) is allowed', () => {
      const yaml = `
services:
  app:
    image: nginx:1.27
  sidecar:
    image: curlimages/curl:8.7.1
    network_mode: "service:app"
`;
      expect(validateComposeDocument(yaml)).toEqual([]);
    });

    test('a host port hidden behind a YAML merge key is still rejected', () => {
      // Without merge-key resolution, `<<: *ports` would leave `ports` invisible
      // to the validator while Docker Compose still publishes it.
      const yaml = `
x-ports: &ports
  ports:
    - "9090:90"
services:
  web:
    image: nginx:1.27
    <<: *ports
`;
      const errs = errors(validateComposeDocument(yaml));
      expect(errs).toHaveLength(1);
      expect(errs[0].code).toBe('HOST_PORT_NOT_ALLOWED');
    });
  });

  describe('image tag pinning', () => {
    test('explicit mutable tag (latest) is rejected', () => {
      const yaml = `
services:
  web:
    image: nginx:latest
`;
      const errs = errors(validateComposeDocument(yaml));
      expect(errs).toHaveLength(1);
      expect(errs[0].code).toBe('IMAGE_MUTABLE_TAG');
      expect(errs[0].path).toBe('services.web.image');
    });

    test('other mutable tags (stable) are rejected', () => {
      const yaml = `
services:
  web:
    image: traefik:stable
`;
      expect(codes(validateComposeDocument(yaml))).toContain('IMAGE_MUTABLE_TAG');
    });

    test('a specific version tag passes clean', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27.0
`;
      expect(validateComposeDocument(yaml)).toEqual([]);
    });

    test('a digest-pinned image passes clean even with a mutable-looking tag', () => {
      const yaml = `
services:
  web:
    image: nginx:latest@sha256:0000000000000000000000000000000000000000000000000000000000000000
`;
      expect(validateComposeDocument(yaml)).toEqual([]);
    });

    test('a registry-port reference is tagged correctly (not confused with the tag colon)', () => {
      const yaml = `
services:
  web:
    image: registry.example.com:5000/team/app:2.1.0
`;
      expect(validateComposeDocument(yaml)).toEqual([]);
    });

    test('a registry-port reference with no tag is still rejected', () => {
      const yaml = `
services:
  web:
    image: registry.example.com:5000/team/app
`;
      expect(codes(validateComposeDocument(yaml))).toContain('IMAGE_MISSING_TAG');
    });
  });

  describe('service shape', () => {
    test('build alongside image is refused at the build key', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    build: ./web
`;
      const errs = errors(validateComposeDocument(yaml));
      expect(errs).toHaveLength(1);
      expect(errs[0].code).toBe('BUILD_NOT_ALLOWED');
      expect(errs[0].path).toBe('services.web.build');
      expect(errs[0].message).toContain('App services must use a published image');
    });

    test('neither image nor build is rejected', () => {
      const yaml = `
services:
  web:
    environment:
      - A=b
`;
      expect(codes(validateComposeDocument(yaml))).toContain('MISSING_IMAGE_OR_BUILD');
    });

    test('build-only service (context string) is refused and still needs an image', () => {
      const yaml = `
services:
  web:
    build: ./web
`;
      const errs = errors(validateComposeDocument(yaml));
      expect(codes(errs).sort()).toEqual(['BUILD_NOT_ALLOWED', 'MISSING_IMAGE_OR_BUILD']);
      expect(errs.find((i) => i.code === 'BUILD_NOT_ALLOWED')?.path).toBe('services.web.build');
    });

    test('build object form is refused, with or without an image', () => {
      const withImage = `
services:
  web:
    image: registry.example.com/web:1.2.3
    build:
      context: .
      dockerfile: Dockerfile
`;
      const withoutImage = `
services:
  web:
    build:
      context: /
`;
      expect(codes(errors(validateComposeDocument(withImage)))).toEqual(['BUILD_NOT_ALLOWED']);
      expect(codes(errors(validateComposeDocument(withoutImage)))).toContain('BUILD_NOT_ALLOWED');
    });

    test('build inherited through a YAML merge key is refused', () => {
      const yaml = `
x-base: &base
  build: .
services:
  web:
    <<: *base
    image: nginx:1.27
`;
      expect(codes(errors(validateComposeDocument(yaml)))).toContain('BUILD_NOT_ALLOWED');
    });

    test('build on one service of several is refused for that service only', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
  worker:
    image: busybox:1.36
    build: ./worker
`;
      const errs = errors(validateComposeDocument(yaml));
      expect(errs.map((i) => i.path)).toEqual(['services.worker.build']);
    });

    test('image without tag is rejected (implicit :latest is mutable)', () => {
      const yaml = `
services:
  web:
    image: nginx
`;
      const errs = errors(validateComposeDocument(yaml));
      expect(errs).toHaveLength(1);
      expect(errs[0].code).toBe('IMAGE_MISSING_TAG');
      expect(errs[0].path).toBe('services.web.image');
    });

    test('invalid service name is rejected', () => {
      const yaml = `
services:
  "bad name!":
    image: nginx:1.27
`;
      expect(codes(validateComposeDocument(yaml))).toContain('INVALID_SERVICE_NAME');
    });

    test('a user-authored service named hola-docker-proxy is rejected (spec 004: reserved for the platform)', () => {
      const yaml = `
services:
  hola-docker-proxy:
    image: nginx:1.27
`;
      const errs = errors(validateComposeDocument(yaml));
      expect(errs.map((e) => e.code)).toContain('RESERVED_SERVICE_NAME');
    });

    test('a user-authored service named hola-tailscale is rejected (spec 010: reserved for the platform)', () => {
      const yaml = `
services:
  hola-tailscale:
    image: nginx:1.27
`;
      expect(codes(validateComposeDocument(yaml))).toContain('RESERVED_SERVICE_NAME');
    });

    test.each([
      'hola-server',
      'hola-web',
      'traefik',
      'traefik-init',
      'authentik-postgres',
      'authentik-server',
      'authentik-worker',
      'authentik-ldap',
    ])('a service named %s, an alias of a platform container on the shared network, is rejected (#622)', (name) => {
      const yaml = `
services:
  ${name}:
    image: nginx:1.27
`;
      expect(codes(validateComposeDocument(yaml))).toContain('RESERVED_SERVICE_NAME');
    });

    test('platform names are matched case-insensitively (DNS is)', () => {
      expect(codes(validateComposeDocument('services:\n  Traefik:\n    image: nginx:1.27\n'))).toContain(
        'RESERVED_SERVICE_NAME',
      );
    });

    test('a container_name or an alias that is a platform name is rejected, on any network (#622)', () => {
      const cn = 'services:\n  web:\n    image: nginx:1.27\n    container_name: Hola-Server\n';
      expect(codes(validateComposeDocument(cn))).toContain('RESERVED_SERVICE_NAME');
      const alias =
        'services:\n  web:\n    image: nginx:1.27\n    networks:\n      default:\n        aliases: [traefik]\n';
      expect(codes(validateComposeDocument(alias))).toContain('RESERVED_SERVICE_NAME');
      const ok =
        'services:\n  web:\n    image: nginx:1.27\n    container_name: my-web\n    networks:\n      default:\n        aliases: [front]\n';
      expect(codes(validateComposeDocument(ok))).not.toContain('RESERVED_SERVICE_NAME');
    });

    test('a package cannot declare the shared hola network itself (#622)', () => {
      const yaml =
        'services:\n  web:\n    image: nginx:1.27\n    networks: [hola]\nnetworks:\n  hola:\n    external: true\n';
      expect(codes(validateComposeDocument(yaml))).toContain('RESERVED_NETWORK_NAME');
    });

    test('generic names that the platform also uses (server, web) stay valid for apps (#622)', () => {
      const yaml = `
services:
  server:
    image: nginx:1.27
  web:
    image: nginx:1.27
`;
      expect(codes(validateComposeDocument(yaml))).not.toContain('RESERVED_SERVICE_NAME');
    });

    test.each(['hola-ts-backend', 'hola-ts-egress'])('a user-declared network %s is rejected (spec 010)', (net) => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    networks: [${net}]
networks:
  ${net}: {}
`;
      expect(codes(validateComposeDocument(yaml))).toContain('RESERVED_NETWORK_NAME');
    });

    test('a named volume hola-ts-state is refused by the existing named-volume rule (spec 010)', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    volumes:
      - hola-ts-state:/var/lib/tailscale
volumes:
  hola-ts-state: {}
`;
      expect(codes(validateComposeDocument(yaml))).toContain('NAMED_VOLUME_NOT_ALLOWED');
    });

    test('an unrelated network name is still accepted (spec 010)', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    networks: [backend]
networks:
  backend: {}
`;
      expect(errors(validateComposeDocument(yaml))).toEqual([]);
    });
  });

  describe('environment forms', () => {
    test('object form is accepted', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    environment:
      KEY: value
`;
      expect(validateComposeDocument(yaml)).toEqual([]);
    });

    test('duplicate keys in list form warn', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    environment:
      - KEY=a
      - KEY=b
`;
      expect(codes(validateComposeDocument(yaml))).toContain('DUPLICATE_ENV_KEY');
    });

    test('scalar environment is an invalid form', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    environment: "not-a-map"
`;
      expect(codes(validateComposeDocument(yaml))).toContain('INVALID_ENV_FORM');
    });
  });

  describe('undefined resource references', () => {
    test('named volumes are not allowed (must use the app-data root)', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    volumes:
      - data:/var/lib/app
`;
      const errs = errors(validateComposeDocument(yaml));
      expect(errs.map((e) => e.code)).toContain('NAMED_VOLUME_NOT_ALLOWED');
    });

    test('bind mounts must be rooted at the app-data token', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    volumes:
      - ./config:/etc/app:ro
      - /var/run/docker.sock:/var/run/docker.sock
`;
      expect(codes(validateComposeDocument(yaml))).toContain('VOLUME_NOT_UNDER_APP_DATA');
    });

    test('pinned: the docker socket, docker log dir, and their parents are rejected (spec 004 FR-025)', () => {
      const paths = ['/var/run/docker.sock', '/var/lib/docker/containers', '/var/lib/docker', '/var/run'];
      for (const p of paths) {
        const yaml = `services:\n  web:\n    image: nginx:1.27\n    volumes:\n      - ${p}:${p}\n`;
        expect(codes(validateComposeDocument(yaml))).toContain('VOLUME_NOT_UNDER_APP_DATA');
      }
    });

    test('pinned: the docker socket is rejected in long syntax too', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    volumes:
      - type: bind
        source: /var/run/docker.sock
        target: /var/run/docker.sock
`;
      expect(codes(validateComposeDocument(yaml))).toContain('VOLUME_NOT_UNDER_APP_DATA');
    });

    test('bind mounts under the app-data root are accepted', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}/config:/etc/app:ro
      - \${HOLA_APP_DATA}/data:/data
`;
      expect(validateComposeDocument(yaml)).toEqual([]);
    });

    test('known platform tokens in env are accepted', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    environment:
      DOMAIN: https://\${HOLA_APP_HOST}/
      BASE: \${HOLA_BASE_DOMAIN}
      ADMIN_EMAIL: \${HOLA_USER_EMAIL}
      ADMIN_USER: \${HOLA_USER_USERNAME}
`;
      expect(validateComposeDocument(yaml)).toEqual([]);
    });

    test('HOLA_PROFILE_<KEY> switches are accepted: Compose resolves them from the profile selection (#702)', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    environment:
      OLLAMA_ENABLED: \${HOLA_PROFILE_OLLAMA}
      GPU: \${HOLA_PROFILE_GPU_CUDA_V2:-false}
`;
      expect(validateComposeDocument(yaml)).toEqual([]);
    });

    test('unknown HOLA_* token is warned (likely a typo)', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    environment:
      DOMAIN: \${HOLA_APP_HSOT}
`;
      const issues = validateComposeDocument(yaml);
      expect(codes(issues)).toContain('UNKNOWN_PLATFORM_TOKEN');
      // Advisory only — does not block.
      expect(issues.every((i) => i.severity !== 'error')).toBe(true);
    });

    test('undefined network is rejected', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    networks:
      - missing
`;
      expect(codes(validateComposeDocument(yaml))).toContain('UNDEFINED_NETWORK');
    });

    test('undefined secret is rejected', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    secrets:
      - missing
`;
      expect(codes(validateComposeDocument(yaml))).toContain('UNDEFINED_SECRET');
    });
  });

  /**
   * #482: the app-data rule is a *containment* boundary, not a string prefix.
   * The server materialises `${HOLA_APP_DATA}` by textual substitution, so a
   * source that merely starts with the token can still resolve to a sibling
   * directory, to the reserved `.hola` root holding every install's env record,
   * or to an arbitrary host path (`/var/run`, i.e. the Docker socket the rule
   * exists to keep out).
   */
  describe('app-data containment', () => {
    const composeWithSource = (source: string) =>
      `services:\n  web:\n    image: nginx:1.27\n    volumes:\n      - ${source}:/mnt\n`;

    describe('sources that escape the root are rejected', () => {
      const escaping = [
        // the spec 006 reserved root: every install's env.json, secrets included
        '${HOLA_APP_DATA}/../.hola',
        // every other install's data root, read-write
        '${HOLA_APP_DATA}/..',
        // an arbitrary host path
        '${HOLA_APP_DATA}/../../../etc',
        // the Docker socket directory — the case the whole rule exists to block
        '${HOLA_APP_DATA}/../../../var/run',
        // a `..` that only escapes after the normalisation of what precedes it
        '${HOLA_APP_DATA}/data/../../peek',
        // `.` and empty segments must not disguise the climb
        '${HOLA_APP_DATA}/./../peek',
        '${HOLA_APP_DATA}//../peek',
      ];

      test.each(escaping)('%s', (source) => {
        const issues = validateComposeDocument(composeWithSource(source));
        expect(codes(issues)).toContain('VOLUME_ESCAPES_APP_DATA');
        expect(errors(issues).length).toBeGreaterThan(0);
      });

      test('the error names the offending segment and says what the rule is', () => {
        const issues = errors(validateComposeDocument(composeWithSource('${HOLA_APP_DATA}/../.hola')));
        const escape = issues.find((i) => i.code === 'VOLUME_ESCAPES_APP_DATA');
        expect(escape?.message).toContain("'..' segment at position 1");
        expect(escape?.message).toContain('may not traverse out of the app data root');
        expect(escape?.path).toBe('services.web.volumes[0]');
      });

      test('long syntax escapes are rejected too', () => {
        const yaml = `
services:
  web:
    image: nginx:1.27
    volumes:
      - type: bind
        source: \${HOLA_APP_DATA}/../../../var/run
        target: /var/run
`;
        expect(codes(validateComposeDocument(yaml))).toContain('VOLUME_ESCAPES_APP_DATA');
      });
    });

    test('a token prefix with no separator is a sibling directory, not the root', () => {
      // `${HOLA_APP_DATA}-sneaky` → `<appsRoot>/<id>-sneaky`: outside the root
      // entirely, so it is the plain "not under the root" error, not an escape.
      const issues = validateComposeDocument(composeWithSource('${HOLA_APP_DATA}-sneaky'));
      expect(codes(issues)).toContain('VOLUME_NOT_UNDER_APP_DATA');
      expect(codes(issues)).not.toContain('VOLUME_ESCAPES_APP_DATA');
    });

    describe('sources contained in the root are accepted', () => {
      const contained = [
        '${HOLA_APP_DATA}',
        '${HOLA_APP_DATA}/',
        '${HOLA_APP_DATA}/data',
        '${HOLA_APP_DATA}/a/b/c',
        '${HOLA_APP_DATA}/./ok',
        // Contained after normalisation: `a/../b` never leaves the root, so it
        // passes. Pinned deliberately — the rule is containment, not a blanket
        // ban on the `..` character.
        '${HOLA_APP_DATA}/a/../b',
        // a dot-directory inside the root is ordinary storage, not a climb
        '${HOLA_APP_DATA}/.config',
        '${HOLA_APP_DATA}/..config',
      ];

      test.each(contained)('%s', (source) => {
        expect(validateComposeDocument(composeWithSource(source))).toEqual([]);
      });

      test('long syntax under the root is accepted', () => {
        const yaml = `
services:
  web:
    image: nginx:1.27
    volumes:
      - type: bind
        source: \${HOLA_APP_DATA}/data
        target: /data
`;
        expect(validateComposeDocument(yaml)).toEqual([]);
      });
    });

    test('named volumes and absolute host paths keep their existing codes', () => {
      expect(codes(validateComposeDocument(composeWithSource('appdata')))).toContain('NAMED_VOLUME_NOT_ALLOWED');
      for (const source of ['/etc', '/var/run/docker.sock', './config', '../config', '~/config']) {
        expect(codes(validateComposeDocument(composeWithSource(source)))).toContain('VOLUME_NOT_UNDER_APP_DATA');
      }
    });

    /**
     * Regression pin for the published catalog (try-hola/apps): every bind
     * source form in use there, scanned at the time this rule was tightened.
     * Zero bundles used traversal or a no-separator prefix, so this rule shipped
     * with no migration — this list is what stops a future tightening from
     * silently rejecting a published bundle.
     */
    describe('live catalog bind-source forms still validate', () => {
      const catalogSources = [
        '${HOLA_APP_DATA}',
        '${HOLA_APP_DATA}/data',
        '${HOLA_APP_DATA}/config',
        '${HOLA_APP_DATA}/backups',
        '${HOLA_APP_DATA}/postgres',
        '${HOLA_APP_DATA}/redis',
        '${HOLA_APP_DATA}/initdb',
        '${HOLA_APP_DATA}/dind-sock',
        '${HOLA_APP_DATA}/dind-docker',
        '${HOLA_APP_DATA}/custom-cont-init.d',
        '${HOLA_APP_DATA}/books',
        '${HOLA_APP_DATA}/uploads',
        '${HOLA_APP_DATA}/temporal-postgres',
        '${HOLA_APP_DATA}/runner',
        '${HOLA_APP_DATA}/runner-docker',
        '${HOLA_APP_DATA}/pgdata',
        '${HOLA_APP_DATA}/model-cache',
        '${HOLA_APP_DATA}/media',
        '${HOLA_APP_DATA}/library',
        '${HOLA_APP_DATA}/guacd',
        '${HOLA_APP_DATA}/export',
        '${HOLA_APP_DATA}/consume',
        '${HOLA_APP_DATA}/cache',
      ];

      test.each(catalogSources)('%s', (source) => {
        expect(validateComposeDocument(composeWithSource(source))).toEqual([]);
      });
    });
  });

  /**
   * One bind source inside another (NESTED_BIND_SOURCE). Docker re-resolves
   * each bind source whenever it restarts a container on its own, with no
   * server check in between, and a service that can write the outer directory
   * can change what the inner source path is by then. So no bind source may
   * contain another, in one service or across the app's services.
   */
  describe('nested bind sources', () => {
    const nested = (issues: ValidationIssue[]) => issues.filter((i) => i.code === 'NESTED_BIND_SOURCE');

    test('nested inside the same service is refused', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}:/data
      - \${HOLA_APP_DATA}/config:/config
`;
      const found = nested(validateComposeDocument(yaml));
      expect(found).toHaveLength(1);
      expect(found[0].severity).toBe('error');
      expect(found[0].path).toBe('services.web.volumes[1]');
      // The message names both mounts.
      expect(found[0].message).toContain("'${HOLA_APP_DATA}/config' (services.web.volumes[1])");
      expect(found[0].message).toContain("'${HOLA_APP_DATA}' (services.web.volumes[0])");
    });

    test('nested across services is refused, whichever service is declared first', () => {
      const outerFirst = `
services:
  sidecar:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}:/data
  web:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}/config:/app/config
`;
      const innerFirst = `
services:
  web:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}/config:/app/config
  sidecar:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}:/data
`;
      for (const yaml of [outerFirst, innerFirst]) {
        const found = nested(validateComposeDocument(yaml));
        expect(found).toHaveLength(1);
        expect(found[0].path).toBe('services.web.volumes[0]');
        expect(found[0].message).toContain('services.sidecar.volumes[0]');
      }
    });

    test('a deeper nesting is refused, not only a direct child', () => {
      const yaml = `
services:
  a:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}/data:/data
  b:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}/data/x/y:/y
`;
      expect(nested(validateComposeDocument(yaml))).toHaveLength(1);
    });

    test('every inner mount is reported against the outer one', () => {
      // The pre-fix immich shape: one sidecar mounting the whole data root.
      const yaml = `
services:
  server:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}/library:/data
      - \${HOLA_APP_DATA}/config:/config
  init:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}:/data
  db:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}/postgres:/var/lib/postgresql/data
      - \${HOLA_APP_DATA}/backups:/backups
`;
      expect(nested(validateComposeDocument(yaml)).map((i) => i.path)).toEqual([
        'services.server.volumes[0]',
        'services.server.volumes[1]',
        'services.db.volumes[0]',
        'services.db.volumes[1]',
      ]);
    });

    test('long syntax and read-only mounts count the same', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    volumes:
      - type: bind
        source: \${HOLA_APP_DATA}/config
        target: /config
  sidecar:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}:/data:ro
`;
      expect(nested(validateComposeDocument(yaml))).toHaveLength(1);
    });

    describe('identical sources are allowed', () => {
      // Two mounts of one directory: neither can replace the other's source
      // path (it is the mount point in both), and sharing the contents is the
      // point of mounting it twice.
      test('across services', () => {
        const yaml = `
services:
  web:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}/config:/app/config
  sidecar:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}/config:/config
`;
        expect(validateComposeDocument(yaml)).toEqual([]);
      });

      test('in one service, and when only normalisation makes them equal', () => {
        const yaml = `
services:
  web:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}/config:/a
      - \${HOLA_APP_DATA}/config/:/b
      - \${HOLA_APP_DATA}/./config:/c
      - \${HOLA_APP_DATA}//config:/d:ro
      - \${HOLA_APP_DATA}/other/../config:/e
`;
        expect(validateComposeDocument(yaml)).toEqual([]);
      });

      test('the data root itself, mounted twice', () => {
        const yaml = `
services:
  a:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}:/data
  b:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}/:/data
`;
        expect(validateComposeDocument(yaml)).toEqual([]);
      });
    });

    test('siblings that share a name prefix are not nested', () => {
      const yaml = `
services:
  a:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}/data/a:/a
      - \${HOLA_APP_DATA}/config:/config
  b:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}/data/ab:/ab
      - \${HOLA_APP_DATA}/config-extra:/extra
`;
      expect(validateComposeDocument(yaml)).toEqual([]);
    });

    test('normalisation applies before comparing: a nesting hidden by `.`, `//` or `..` is found', () => {
      for (const [outer, inner] of [
        ['${HOLA_APP_DATA}/./data', '${HOLA_APP_DATA}/data/sub'],
        ['${HOLA_APP_DATA}/data', '${HOLA_APP_DATA}//data//sub'],
        ['${HOLA_APP_DATA}/data', '${HOLA_APP_DATA}/other/../data/sub'],
        ['${HOLA_APP_DATA}/', '${HOLA_APP_DATA}/data'],
      ]) {
        const yaml = `services:\n  web:\n    image: nginx:1.27\n    volumes:\n      - ${outer}:/o\n      - ${inner}:/i\n`;
        expect(nested(validateComposeDocument(yaml))).toHaveLength(1);
      }
    });

    describe('`./` and `${HOLA_APP_DATA}` forms', () => {
      const compose = (a: string, b: string) =>
        `services:\n  web:\n    image: nginx:1.27\n    volumes:\n      - ${a}:/a\n      - ${b}:/b\n`;

      test('a `./` source and a `${HOLA_APP_DATA}` source are different roots, never nested', () => {
        // `./` resolves against the Compose project directory, not the app data
        // root, so the pair is not a nesting. `./data` is refused on its own.
        for (const [a, b] of [
          ['./data', '${HOLA_APP_DATA}/data/sub'],
          ['${HOLA_APP_DATA}', './data'],
          ['.', '${HOLA_APP_DATA}/data'],
        ]) {
          const issues = validateComposeDocument(compose(a, b));
          expect(nested(issues)).toEqual([]);
          expect(codes(issues)).toContain('VOLUME_NOT_UNDER_APP_DATA');
        }
      });

      test('`./` sources are normalised and compared among themselves', () => {
        expect(nested(validateComposeDocument(compose('./data', './data/sub')))).toHaveLength(1);
        expect(nested(validateComposeDocument(compose('.', './data')))).toHaveLength(1);
        expect(nested(validateComposeDocument(compose('./data', './sub/../data/x')))).toHaveLength(1);
        expect(nested(validateComposeDocument(compose('./data', './data/')))).toEqual([]);
        expect(nested(validateComposeDocument(compose('./data', './database')))).toEqual([]);
      });

      test('sources already refused as undecidable are not compared again', () => {
        // An interpolated or escaping source gets its own error; no nesting is
        // claimed for a path that cannot be placed.
        for (const inner of ['${HOLA_APP_DATA}/${SUB}', '${HOLA_APP_DATA}/../peek']) {
          const issues = validateComposeDocument(compose('${HOLA_APP_DATA}', inner));
          expect(nested(issues)).toEqual([]);
          expect(errors(issues).length).toBeGreaterThan(0);
        }
      });
    });

    test('named volumes and tmpfs mounts are not bind sources', () => {
      const yaml = `
services:
  web:
    image: nginx:1.27
    volumes:
      - \${HOLA_APP_DATA}:/data
      - appdata:/data/named
      - type: tmpfs
        target: /data/tmp
      - type: volume
        source: other
        target: /data/other
`;
      const issues = validateComposeDocument(yaml);
      expect(nested(issues)).toEqual([]);
      expect(codes(issues)).toContain('NAMED_VOLUME_NOT_ALLOWED');
    });
  });

  test('unsupported top-level key warns', () => {
    const yaml = `
bogus: true
services:
  web:
    image: nginx:1.27
`;
    const issues = validateComposeDocument(yaml);
    expect(errors(issues)).toEqual([]);
    expect(codes(issues)).toContain('UNSUPPORTED_KEY');
  });
});
