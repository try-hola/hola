/**
 * Static check of the platform compose stack's large-upload lane (spec 015,
 * hola#623): the `uploads` entrypoint exists in BOTH the base file and the
 * DNS-01 overlay (which restates the whole Traefik command), it is bound to
 * loopback and never published, its timeout is bounded, the platform-wide
 * entrypoints are untouched, and the server is told the lane exists from the
 * same file that defines it.
 */

import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parse as parseYAML } from 'yaml';

import {
  parseUploadLaneReadTimeout,
  UPLOAD_LANE_ADDRESS,
  UPLOAD_LANE_READ_TIMEOUT_DEFAULT,
  uploadLaneEnabled,
} from '../../services/core/routing';

const COMPOSE_DIR = join(import.meta.dir, '../../../../compose');

function traefikCommand(file: string): string[] {
  const doc = parseYAML(readFileSync(join(COMPOSE_DIR, file), 'utf8'));
  return doc.services.traefik.command as string[];
}

function serverEnv(file: string): string[] {
  const doc = parseYAML(readFileSync(join(COMPOSE_DIR, file), 'utf8'));
  return (doc.services.server?.environment ?? []) as string[];
}

describe('platform compose: upload lane', () => {
  for (const file of ['docker-compose.yml', 'docker-compose.dns01.yml']) {
    test(`${file} defines a loopback-only, bounded uploads entrypoint`, () => {
      const cmd = traefikCommand(file);
      expect(cmd).toContain(`--entrypoints.uploads.address=${UPLOAD_LANE_ADDRESS}`);
      // hola#641: operator-overridable through one env var, default 3600s.
      expect(cmd).toContain(
        '--entrypoints.uploads.transport.respondingTimeouts.readTimeout=${HOLA_UPLOAD_LANE_READ_TIMEOUT:-3600s}',
      );
      expect(cmd).toContain('--entrypoints.uploads.proxyProtocol.trustedIPs=127.0.0.1/32');
      expect(cmd).toContain('--entrypoints.uploads.http.tls.certresolver=le');
      // The platform-wide entrypoints keep Traefik's defaults: no timeout,
      // buffering or proxy-protocol flag is set on them.
      for (const flag of cmd) {
        if (/^--entrypoints\.(web|websecure)\./.test(flag)) {
          expect(flag).not.toMatch(/respondingTimeouts|proxyProtocol|forwardedHeaders\.insecure/);
        }
      }
    });
  }

  test('Traefik is pinned to a patch that has the TCP serversTransport proxyProtocol option (#649)', () => {
    // The lane's PROXY protocol rides `tcp.serversTransports.<n>.proxyProtocol`,
    // which Traefik first accepts in v3.5.2. An older Traefik refuses the whole
    // dynamic.yml ("field not found"), taking every app route down, and a
    // floating `v3.5` tag already cached on a host is never re-pulled by
    // `compose up`. So the tag must be an exact patch at or above v3.5.2.
    const doc = parseYAML(readFileSync(join(COMPOSE_DIR, 'docker-compose.yml'), 'utf8'));
    for (const name of ['traefik', 'traefik-init']) {
      const image = String(doc.services[name].image);
      const m = /^traefik:v(\d+)\.(\d+)\.(\d+)@sha256:[0-9a-f]{64}$/.exec(image);
      expect(m, `${name} image ${image} is not an exact traefik patch tag`).not.toBeNull();
      const [major, minor, patch] = m!.slice(1).map(Number);
      expect(major).toBe(3);
      expect(minor > 5 || (minor === 5 && patch >= 2), `${name} image ${image} predates v3.5.2`).toBe(true);
    }
    // No overlay swaps the image back to a floating tag.
    for (const file of ['docker-compose.dns01.yml', 'docker-compose.dev.yml', 'docker-compose.build.yml']) {
      const overlay = parseYAML(readFileSync(join(COMPOSE_DIR, file), 'utf8'));
      for (const name of ['traefik', 'traefik-init']) expect(overlay.services?.[name]?.image).toBeUndefined();
    }
  });

  test('the dev overlay, whose Traefik has no uploads entrypoint, turns the lane off (#649)', () => {
    expect(traefikCommand('docker-compose.dev.yml').some((f) => f.startsWith('--entrypoints.uploads.'))).toBe(false);
    // Compose merges `environment` by key, so this overrides the base `on`.
    const env = serverEnv('docker-compose.dev.yml');
    expect(env).toContain('HOLA_INGRESS_UPLOAD_LANE=off');
    expect(uploadLaneEnabled({ HOLA_INGRESS_UPLOAD_LANE: 'off' })).toBe(false);
  });

  test('the lane is never published on a host port', () => {
    const doc = parseYAML(readFileSync(join(COMPOSE_DIR, 'docker-compose.yml'), 'utf8'));
    const ports = (doc.services.traefik.ports ?? []) as string[];
    expect(ports.some((p) => String(p).includes('8443'))).toBe(false);
  });

  test('the server is told the lane exists by the file that defines it', () => {
    expect(serverEnv('docker-compose.yml')).toContain('HOLA_INGRESS_UPLOAD_LANE=on');
  });

  test('the server sees the same readTimeout Traefik gets, with the same default (hola#641)', () => {
    expect(serverEnv('docker-compose.yml')).toContain(
      'HOLA_UPLOAD_LANE_READ_TIMEOUT=${HOLA_UPLOAD_LANE_READ_TIMEOUT:-3600s}',
    );
    // The default the compose files substitute is the one the server applies
    // when the variable is unset, and it is inside the bound.
    expect(UPLOAD_LANE_READ_TIMEOUT_DEFAULT).toBe('3600s');
    expect(parseUploadLaneReadTimeout(undefined)).toEqual({ ok: true, seconds: 3600 });
  });

  test('the readTimeout substitution is the only lane flag that varies', () => {
    for (const file of ['docker-compose.yml', 'docker-compose.dns01.yml']) {
      const substituted = traefikCommand(file).filter((f) => f.includes('${HOLA_UPLOAD_LANE_READ_TIMEOUT'));
      expect(substituted).toEqual([
        '--entrypoints.uploads.transport.respondingTimeouts.readTimeout=${HOLA_UPLOAD_LANE_READ_TIMEOUT:-3600s}',
      ]);
    }
  });
});
