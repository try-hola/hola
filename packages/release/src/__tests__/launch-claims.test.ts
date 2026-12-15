import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkClaims, type ClaimsRegistry, ledgerCell, renderClaims, validateRegistry } from '../launch/claims';
import type { Ledger } from '../ledger/types';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
// Assembled so this test file never contains the placeholder literal itself.
const LANDING = ['{{', 'HOLA_LANDING_URL', '}}'].join('');

const ledger = {
  schemaVersion: 1,
  planOfRecord: { url: 'x', reviewed: '2026-12-12' },
  statusVocabulary: [],
  tasks: [
    { id: '13', status: 'In progress', gates: [] },
    { id: '45', status: 'Not started', gates: [] },
    { id: '41', status: 'Deferred', gates: [] },
  ],
  gates: [{ id: 'G09', status: 'Not started', tasks: [] }],
} as unknown as Ledger;

function base(): ClaimsRegistry {
  return {
    schemaVersion: 1,
    placeholders: { HOLA_LANDING_URL: { value: null, owner: 'prompt 09', note: 'site host undecided' } },
    allowedUrlPrefixes: ['https://github.com/try-hola/'],
    claims: [
      { id: 'HC-001', statement: 'Traefik is the front door.', kind: 'capability', sources: [{ path: 'docs/a.md', anchor: 'front-door' }], ledger: 'task:13' },
      { id: 'HC-002', statement: 'No preview has run.', kind: 'limit', sources: [{ url: 'https://github.com/try-hola/hola/issues/1' }], ledger: 'task:45' },
      { id: 'HC-003', statement: 'Platform MCP aggregation is not shipped.', kind: 'limit', sources: [{ path: 'docs/a.md' }], ledger: null },
      { id: 'HC-004', statement: 'One-click install.', kind: 'cut', sources: [], ledger: null, reason: 'never shipped' },
    ],
  };
}

function repo(extra: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'claims-'));
  for (const [p, c] of Object.entries({ 'docs/a.md': '# A\n## Front door\n', ...extra })) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return root;
}

const rulesOf = (reg: ClaimsRegistry, root = repo(), files?: string[]) => validateRegistry(root, reg, ledger, files ?? []).map((i) => i.rule);

describe('claims registry: validation', () => {
  test('a well-formed registry passes', () => {
    expect(rulesOf(base())).toEqual([]);
  });

  test('ids must be HC-NNN and unique', () => {
    const r = base();
    r.claims[1]!.id = 'HC-1';
    r.claims[2]!.id = 'HC-001';
    expect(rulesOf(r)).toEqual(['id', 'id']);
  });

  test('a missing file, a missing heading and a URL outside the allowed prefixes fail', () => {
    const r = base();
    r.claims[0]!.sources = [{ path: 'docs/missing.md' }, { path: 'docs/a.md', anchor: 'nope' }, { url: 'https://example.com/x' }, { url: 'http://github.com/try-hola/x' }];
    expect(rulesOf(r)).toEqual(['source-path', 'source-anchor', 'source-url', 'source-url']);
  });

  test('a source outside the repository, or one git ignores, is not a source', () => {
    const outside = repo();
    const root = repo({ '.gitignore': 'local/\n', 'local/notes.md': '# Notes\n' });
    expect(spawnSync('git', ['init', '-q'], { cwd: root }).status).toBe(0);
    const r = base();
    r.claims[0]!.sources = [{ path: join(outside, 'docs/a.md') }, { path: `../${basename(outside)}/docs/a.md` }, { path: 'local/notes.md' }, { path: '.' }];
    expect(rulesOf(r, root)).toEqual(['source-path', 'source-path', 'source-path', 'source-path']);
  });

  test('ledger references must resolve, and only limits and cuts may have none', () => {
    const r = base();
    r.claims[0]!.ledger = 'task:99';
    r.claims[1]!.ledger = 'G09';
    r.claims.push({ id: 'HC-005', statement: 'x', kind: 'process', sources: [{ path: 'docs/a.md' }], ledger: null });
    expect(rulesOf(r)).toEqual(['ledger-ref', 'ledger-ref', 'ledger-ref']);
  });

  test('a capability or process resting on a Not started or Deferred entry must be a limit or cut', () => {
    const r = base();
    r.claims[0]!.ledger = 'task:45';
    r.claims.push({ id: 'HC-005', statement: 'x', kind: 'process', sources: [{ path: 'docs/a.md' }], ledger: 'task:41' });
    r.claims.push({ id: 'HC-006', statement: 'x', kind: 'capability', sources: [{ path: 'docs/a.md' }], ledger: 'gate:G09' });
    expect(rulesOf(r)).toEqual(['ledger-status', 'ledger-status', 'ledger-status']);
  });

  test('a cut claim needs a reason', () => {
    const r = base();
    delete r.claims[3]!.reason;
    expect(rulesOf(r)).toEqual(['cut-reason']);
  });

  test('placeholders: exactly the landing URL, and its literal only in docs/launch and specs', () => {
    const r = base();
    r.placeholders = { ...r.placeholders, OTHER: { value: null, owner: 'x', note: '' } };
    expect(rulesOf(r)).toEqual(['placeholder']);
    const root = repo({ 'README.md': `see ${LANDING}`, 'docs/launch/README.md': LANDING, 'specs/019/spec.md': LANDING });
    expect(rulesOf(base(), root, ['README.md', 'docs/launch/README.md', 'specs/019/spec.md'])).toEqual(['placeholder']);
    const spaced = repo({ 'docs/site.md': `go to ${LANDING.replace('{{', '{{ ').replace('}}', ' }}')}` });
    expect(rulesOf(base(), spaced, ['docs/site.md'])).toEqual(['placeholder']);
  });

  test('ledgerCell quotes the current ledger status, or `limit` for a claim without a ledger entry', () => {
    const r = base();
    expect(ledgerCell(ledger, r.claims[0]!)).toBe('task 13: In progress');
    expect(ledgerCell(ledger, r.claims[2]!)).toBe('limit');
  });

  test('the rendered view lists ledger references, never statuses (another spec moving the ledger cannot stale it)', () => {
    const md = renderClaims(base());
    expect(md).toContain('| HC-001 | Traefik is the front door. |');
    expect(md).toContain('task:13');
    expect(md).not.toContain('In progress');
    expect(md).toContain('| HC-004 | One-click install. | never shipped |');
    expect(rulesOf({ ...base(), claims: [{ ...base().claims[0]!, forbid: ['x'] }] })).toEqual(['schema']);
  });
});

describe('claims registry: the committed registry', () => {
  test('passes, and CLAIMS.md is current', () => {
    expect(checkClaims(repoRoot)).toEqual([]);
  });
});
