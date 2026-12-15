/**
 * Hermetic regression invariants for the September security review findings that have no
 * runtime test of their own (spec 018, research R5): F13 (the web typecheck gate), F14 (CI
 * runs the CLI suite) and F16 (the dependency audit runs in CI). Also proves that every test
 * file the findings record cites exists, so the record cannot point at a deleted test.
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');
const scripts = (p: string) => (JSON.parse(read(p)) as { scripts: Record<string, string> }).scripts;

/** Steps that run a command in a workflow file: `run: <command>` lines (single-line form). */
const runSteps = (workflow: string) => [...read(workflow).matchAll(/^\s*(?:-\s*)?run:\s*(.+)$/gm)].map((m) => m[1]!.trim());

describe('September findings: gate invariants', () => {
  test('F13: the web typecheck checks all three TypeScript projects', () => {
    const tc = scripts('packages/web/package.json').typecheck ?? '';
    for (const project of ['tsconfig.app.json', 'tsconfig.node.json', 'tsconfig.test.json']) {
      expect(tc).toContain(`-p ${project}`);
    }
  });

  test('F14: the root test script runs the CLI suite, and CI runs the root test script', () => {
    const s = scripts('package.json');
    expect(s.test ?? '').toContain('bun run test:cli');
    expect(s['test:cli'] ?? '').toContain('packages/cli');
    expect(runSteps('.github/workflows/ci-bun.yml')).toContain('bun run test');
  });

  test('F16: CI runs the dependency audit with bun', () => {
    expect(runSteps('.github/workflows/audit.yml')).toContain('bun audit');
  });
});

describe('September findings record', () => {
  test('every test path the record cites exists', () => {
    const doc = read('docs/security/september-findings.md');
    const cited = [...new Set([...doc.matchAll(/`(packages\/[\w./-]+\.(?:test|it)\.tsx?)`/g)].map((m) => m[1]!))];
    expect(cited.length).toBeGreaterThanOrEqual(16);
    const missing = cited.filter((p) => !existsSync(resolve(root, p)));
    expect(missing).toEqual([]);
  });

  test('the record has one section per finding, each with a real-host line that is never a pass', () => {
    const doc = read('docs/security/september-findings.md');
    for (let n = 1; n <= 16; n++) {
      const id = `F${String(n).padStart(2, '0')}`;
      const section = doc.split(new RegExp(`^## ${id}\\b`, 'm'))[1]?.split(/^## /m)[0];
      expect(section, id).toBeDefined();
      expect(section!, id).toMatch(/\*\*Real host:\*\* NOT RUN/);
    }
  });
});
