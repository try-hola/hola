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

import { UPLOAD_LANE_ADDRESS } from '../../services/core/routing';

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
      expect(cmd).toContain('--entrypoints.uploads.transport.respondingTimeouts.readTimeout=3600s');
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

  test('the lane is never published on a host port', () => {
    const doc = parseYAML(readFileSync(join(COMPOSE_DIR, 'docker-compose.yml'), 'utf8'));
    const ports = (doc.services.traefik.ports ?? []) as string[];
    expect(ports.some(p => String(p).includes('8443'))).toBe(false);
  });

  test('the server is told the lane exists by the file that defines it', () => {
    expect(serverEnv('docker-compose.yml')).toContain('HOLA_INGRESS_UPLOAD_LANE=on');
  });
});
