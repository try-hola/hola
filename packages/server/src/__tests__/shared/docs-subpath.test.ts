/**
 * #535: the API documentation tooling is server-side and lives at the
 * `@hola/shared/docs` subpath. The root `@hola/shared` entry is the dashboard's
 * import graph, so nothing from the docs subtree may be reachable from it.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as root from '@hola/shared';
import * as docs from '@hola/shared/docs';

describe('@hola/shared docs subpath', () => {
  test('the docs tooling is published at @hola/shared/docs', () => {
    expect(typeof docs.generateOpenAPISpec).toBe('function');
    expect(typeof docs.generateSwaggerUI).toBe('function');
    expect(typeof docs.generateReDocUI).toBe('function');
    expect(typeof docs.generateExamplesHTML).toBe('function');
    expect(typeof docs.generateChangelogHTML).toBe('function');
    expect(Array.isArray(docs.API_ENDPOINTS)).toBe(true);
    expect(docs.DOCUMENTATION_CONFIG.title).toBe('Hola API Documentation');
  });

  test('the root barrel re-exports none of the docs tooling', () => {
    const leaked = Object.keys(docs).filter((name) => name in root);
    expect(leaked).toEqual([]);
  });

  test('the root barrel does not import the docs subtree', () => {
    const barrel = readFileSync(new URL('../../../../shared/src/index.ts', import.meta.url), 'utf8');
    const docsImports = barrel.split('\n').filter((line) => /from\s+['"]\.\/docs(\/[^'"]*)?['"]/.test(line));
    expect(docsImports).toEqual([]);
  });
});
