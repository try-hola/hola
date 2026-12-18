/**
 * The adapter's import boundary (plan D04-1): every module under `src/mcp-auth/`
 * imports only `node:*`, `jose`, `services/core/mcp/types.ts`,
 * `services/core/mcp/adapter-codec.ts` and its own siblings — transitively.
 *
 * TYPE-ONLY imports are erased at runtime and are allowed anywhere: that is how
 * `types.ts` itself names `@hola/shared`, `DeploymentService` and `DockerService`
 * without the adapter ever loading them. The check follows RUNTIME edges only.
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const SRC = resolve(import.meta.dir, '../..');
const ADAPTER_DIR = join(SRC, 'mcp-auth');
const ALLOWED_FOUNDATION = new Set([join(SRC, 'services/core/mcp/types.ts'), join(SRC, 'services/core/mcp/adapter-codec.ts')]);
const ALLOWED_PACKAGES = new Set(['jose']);

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

/** The specifiers a module loads at runtime: type-only imports and exports are dropped. */
export function runtimeImports(source: string): string[] {
  const text = stripComments(source);
  const found: string[] = [];
  // import <clause> from 'x'  |  export <clause> from 'x'
  for (const m of text.matchAll(/\b(import|export)\s+(type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]/g)) {
    const [, , typeKeyword, clause, spec] = m;
    if (typeKeyword) continue;
    const named = /^\{([^}]*)\}$/.exec(clause!.trim());
    if (named) {
      const members = named[1]!.split(',').map((s) => s.trim()).filter(Boolean);
      if (members.length > 0 && members.every((s) => s.startsWith('type '))) continue;
    }
    found.push(spec!);
  }
  // import 'x' (side effect)
  for (const m of text.matchAll(/\bimport\s*['"]([^'"]+)['"]/g)) found.push(m[1]!);
  // import('x') and require('x')
  for (const m of text.matchAll(/\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) found.push(m[1]!);
  return found;
}

function resolveRelative(from: string, spec: string): string | undefined {
  const base = resolve(dirname(from), spec);
  for (const candidate of [base, `${base}.ts`, join(base, 'index.ts')]) if (existsSync(candidate) && candidate.endsWith('.ts')) return candidate;
  return undefined;
}

/** Returns every violation in the runtime closure of `entries`, as readable lines. */
export function boundaryViolations(entries: string[], read: (path: string) => string = (p) => readFileSync(p, 'utf8')): string[] {
  const violations: string[] = [];
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of runtimeImports(read(file))) {
      const where = `${relative(SRC, file)} imports '${spec}'`;
      if (spec.startsWith('node:')) continue;
      if (!spec.startsWith('.')) {
        if (!ALLOWED_PACKAGES.has(spec)) violations.push(`${where}: package not allowed`);
        continue;
      }
      const target = resolveRelative(file, spec);
      if (!target) {
        violations.push(`${where}: unresolved`);
        continue;
      }
      const inAdapter = target.startsWith(`${ADAPTER_DIR}/`);
      if (!inAdapter && !ALLOWED_FOUNDATION.has(target)) {
        violations.push(`${where}: ${relative(SRC, target)} is outside the allowed set`);
        continue;
      }
      queue.push(target);
    }
  }
  return violations;
}

const adapterFiles = (): string[] => readdirSync(ADAPTER_DIR).filter((f) => f.endsWith('.ts')).map((f) => join(ADAPTER_DIR, f));

describe('adapter import boundary', () => {
  test('there are adapter modules to check (the test is not vacuous)', () => {
    const names = adapterFiles().map((f) => relative(ADAPTER_DIR, f));
    for (const expected of ['main.ts', 'decide.ts', 'store-reader.ts', 'config-reader.ts', 'jwt.ts', 'introspection.ts', 'usage.ts', 'log.ts']) expect(names).toContain(expected);
  });

  test('every module imports only node:*, jose, types.ts, adapter-codec.ts and its siblings, transitively', () => {
    expect(boundaryViolations(adapterFiles())).toEqual([]);
  });

  test('the foundation modules the adapter reaches load nothing at runtime beyond node:* (their type imports are erased)', () => {
    expect(boundaryViolations([...ALLOWED_FOUNDATION])).toEqual([]);
    const types = readFileSync([...ALLOWED_FOUNDATION][0]!, 'utf8');
    // types.ts does name services at the type level, which is exactly what the checker must allow.
    expect(types).toMatch(/import type \{[^}]*\} from '\.\.\/deployment'/);
  });

  test('src/mcp-auth is not imported by the rest of the server at runtime except through its own entry point', () => {
    // The adapter is a separate process; nothing in the server graph should drag it in.
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === '__tests__' || entry.name === 'mcp-auth' || entry.name === 'node_modules') continue;
          walk(path);
        } else if (entry.name.endsWith('.ts')) {
          for (const spec of runtimeImports(readFileSync(path, 'utf8'))) if (/mcp-auth(\/|$)/.test(spec)) offenders.push(`${relative(SRC, path)} → ${spec}`);
        }
      }
    };
    walk(SRC);
    expect(offenders).toEqual([]);
  });
});

describe('the checker itself (a boundary test that cannot fail proves nothing)', () => {
  const entry = join(ADAPTER_DIR, 'probe.ts');
  const check = (source: string) => boundaryViolations([entry], (p) => (p === entry ? source : readFileSync(p, 'utf8')));

  test('allows node:*, jose and type-only imports of anything', () => {
    expect(
      check(`
        import { createHash } from 'node:crypto';
        import { jwtVerify } from 'jose';
        import type { DeploymentService } from '../services/core/deployment';
        import { type DockerService } from '../services/core/docker';
        export type { Thing } from '../services/core/deployment';
      `),
    ).toEqual([]);
  });

  test.each([
    ["import { x } from '../services/core/deployment';", 'outside the allowed set'],
    ["import { y } from '../services/core/mcp/files';", 'outside the allowed set'],
    ["import { z } from '@hola/shared';", 'package not allowed'],
    ["import yaml from 'yaml';", 'package not allowed'],
    ["import { a, type B } from '../services/core/docker';", 'outside the allowed set'],
    ["import '../services/core/deployment';", 'outside the allowed set'],
    ["export { q } from '../services/core/deployment';", 'outside the allowed set'],
    ["const m = await import('../services/core/deployment');", 'outside the allowed set'],
    ["const m = require('yaml');", 'package not allowed'],
    ["import fs from 'fs';", 'package not allowed'],
  ])('flags %s', (source, why) => {
    const v = check(source);
    expect(v).toHaveLength(1);
    expect(v[0]).toContain(why);
  });

  test('allows the two foundation modules and a sibling', () => {
    expect(check("import { MCP_TOKEN } from '../services/core/mcp/types';\nimport { parseAdapterStore } from '../services/core/mcp/adapter-codec';\nimport { decide } from './decide';")).toEqual([]);
  });

  test('a comment that mentions an import is not an import', () => {
    expect(check("// import { x } from '../services/core/deployment';\n/* import y from 'yaml'; */\nconst ok = 1;")).toEqual([]);
  });
});
