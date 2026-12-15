/**
 * Compose network policy for app isolation (spec 012, ADR 0008).
 *
 * A shared Docker bridge has no intra-network policy: membership IS
 * reachability. So an app may not join a network it does not own — an
 * `external` one, one it fixes the Docker `name` of, or Docker's default
 * `bridge` — and every app network is named by Hola.
 */

import { describe, test, expect } from 'bun:test';
import { validateComposeDocument } from '@hola/shared/compose-validate';

const codes = (yaml: string) => validateComposeDocument(yaml).filter((i) => i.severity === 'error').map((i) => i.code);

describe('network isolation refusals', () => {
  test('an external network is refused', () => {
    const yaml = 'services:\n  app:\n    image: a:1.0\n    networks: [shared]\nnetworks:\n  shared:\n    external: true\n';
    expect(codes(yaml)).toContain('NETWORK_EXTERNAL_NOT_ALLOWED');
  });

  test("another app's network named through external + name is refused on both counts", () => {
    const yaml = 'services:\n  app:\n    image: a:1.0\n    networks: [other]\nnetworks:\n  other:\n    external: true\n    name: app-victim\n';
    const c = codes(yaml);
    expect(c).toContain('NETWORK_EXTERNAL_NOT_ALLOWED');
    expect(c).toContain('NETWORK_NAME_NOT_ALLOWED');
  });

  test('a fixed network name is refused', () => {
    const yaml = 'services:\n  app:\n    image: a:1.0\n    networks: [backend]\nnetworks:\n  backend:\n    name: shared-backend\n';
    expect(codes(yaml)).toContain('NETWORK_NAME_NOT_ALLOWED');
  });

  test('network_mode: bridge is refused', () => {
    expect(codes('services:\n  app:\n    image: a:1.0\n    network_mode: bridge\n')).toContain('NETWORK_MODE_NOT_ALLOWED');
  });

  // Compose passes any other `network_mode` to the engine as the container's
  // network BY NAME, so a bare network name is a way onto a network the app does
  // not own that no `networks:` check ever sees.
  test.each([
    ['the platform network', 'hola'],
    ['the identity database network', 'hola-identity'],
    ["another app's network", 'app-gitea-3f9a2c7b'],
    ["Docker's default (the bridge)", 'default'],
    ['an interpolated value', '${NET_MODE}'],
  ])('network_mode naming %s is refused', (_label, mode) => {
    expect(codes(`services:\n  app:\n    image: a:1.0\n    network_mode: "${mode}"\n`)).toContain('NETWORK_MODE_NOT_ALLOWED');
  });

  test('an app-owned network, network_mode none and service:<sibling> stay allowed', () => {
    const yaml = [
      'services:',
      '  app:',
      '    image: a:1.0',
      '    networks: [backend]',
      '  sidecar:',
      '    image: s:1.0',
      '    network_mode: service:app',
      '  offline:',
      '    image: o:1.0',
      '    network_mode: none',
      'networks:',
      '  backend:',
      '    internal: true',
      '',
    ].join('\n');
    const c = codes(yaml);
    expect(c).not.toContain('NETWORK_EXTERNAL_NOT_ALLOWED');
    expect(c).not.toContain('NETWORK_NAME_NOT_ALLOWED');
    expect(c).not.toContain('NETWORK_MODE_NOT_ALLOWED');
  });

  test('external: false is not an external network', () => {
    const yaml = 'services:\n  app:\n    image: a:1.0\n    networks: [backend]\nnetworks:\n  backend:\n    external: false\n';
    expect(codes(yaml)).not.toContain('NETWORK_EXTERNAL_NOT_ALLOWED');
  });
});
