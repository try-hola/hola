/**
 * The fixture bundles of the `mcp` phase of `bin/vm-qualify` (spec 002, slice 07, T833), judged by
 * the server's own coercers and Compose rules, so a fixture the VM would refuse fails here first.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { validateComposeDocument } from '@hola/shared/compose-validate';

import { coerceManifestEnvVar } from '../../services/core/catalog';
import { coerceManifestMcp, resolveMcpEndpoints } from '../../services/core/manifest-mcp';

const DIR = join(import.meta.dir, '../../../../../bin/lib/mcp-fixtures');
const logger = {
  warn: () => undefined,
  info: () => undefined,
  error: () => undefined,
  debug: () => undefined,
} as never;
const freeze = JSON.parse(
  readFileSync(join(import.meta.dir, '../../../../../specs/002-mcp-aggregation/qualification/freeze.json'), 'utf8'),
) as { bundles: { app: string; upstreamImages: string[] }[] };

describe.each([
  ['fixture-a', 'none'],
  ['fixture-b', 'bearer'],
])('the %s bundle', (app, auth) => {
  const compose = readFileSync(join(DIR, app, 'compose.yaml'), 'utf8');
  const manifest = JSON.parse(readFileSync(join(DIR, app, 'manifest.json'), 'utf8'));

  test('passes the Compose rules and registers one consentable endpoint', () => {
    expect(validateComposeDocument(compose).filter((i) => i.severity === 'error')).toEqual([]);
    const env = manifest.defaultEnv.map((r: unknown) =>
      coerceManifestEnvVar(r, logger, { appId: app, version: '1.0.0' }),
    );
    const endpoints = coerceManifestMcp(manifest.mcp, env, logger)!;
    expect(manifest.accepts).toEqual(['mcp@1']);
    expect(endpoints.map((e) => [e.id, e.auth.mode])).toEqual([['default', auth]]);
    const filled = env.map((e: { value: string; isSecret: boolean }) =>
      e.isSecret ? { ...e, value: 'x'.repeat(32) } : e,
    );
    expect(resolveMcpEndpoints(endpoints, compose, filled)).toEqual({ default: { status: 'ok', path: '/mcp' } });
  });

  test('the image is built on the base that freeze.json pins', () => {
    const base = /^FROM (\S+)/m.exec(readFileSync(join(DIR, 'Dockerfile'), 'utf8'))![1];
    expect(freeze.bundles.find((b) => b.app === app)!.upstreamImages).toEqual([base!]);
  });
});
