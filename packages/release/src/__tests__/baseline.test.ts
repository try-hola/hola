import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { summarizeCatalog } from '../baseline/catalog';
import type { CatalogSource } from '../baseline/catalog';
import { computeFeatures, DeadProbeError } from '../baseline/features';
import { generateBaseline } from '../baseline/generate';
import type { GenerateOptions } from '../baseline/generate';
import { compareSemver, git } from '../baseline/git';
import type { IssueSource } from '../baseline/issues';
import { renderBaseline } from '../baseline/render';
import { BaselineRefError } from '../baseline/types';
import type { FeatureProbe, PlanClaim } from '../baseline/types';

let dir = '';
let shallow = '';
let base = '';

async function sh(cwd: string, ...args: string[]): Promise<string> {
  const r = await git(cwd, args);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

function put(cwd: string, rel: string, content: string): void {
  const p = join(cwd, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
}

async function commit(cwd: string, msg: string, date: string): Promise<void> {
  await sh(cwd, 'add', '-A');
  await git(cwd, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg, '--date', date]);
}

const cliPkg = (v: string) => JSON.stringify({ name: '@hola/cli', version: v });

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), 'hola-baseline-'));
  dir = join(base, 'fixture');
  mkdirSync(dir);
  await sh(dir, 'init', '-q', '-b', 'main');
  await sh(dir, 'config', 'commit.gpgsign', 'false');
  await sh(dir, 'config', 'tag.gpgsign', 'false');
  put(dir, 'packages/cli/package.json', cliPkg('0.1.0'));
  put(dir, 'specs/001-a/spec.md', 'a');
  await commit(dir, 'one', '2026-01-01T00:00:00Z');
  await sh(dir, 'tag', 'cli-v0.1.0');
  put(dir, 'packages/cli/package.json', cliPkg('0.2.0-rc.1'));
  put(dir, 'specs/002-b/spec.md', 'b');
  put(dir, 'src/probe.ts', 'export const probeSymbolXyz = 1;\n');
  await commit(dir, 'two', '2026-02-01T00:00:00Z');
  await sh(dir, 'tag', 'cli-v0.2.0-rc.1');
  await sh(dir, 'branch', 'release/x');
  put(dir, 'extra.txt', 'x');
  await commit(dir, 'three', '2026-03-01T00:00:00Z');
  shallow = join(base, 'shallow');
  await sh(base, 'clone', '-q', '--depth', '1', `file://${dir}`, shallow);
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

const probes = (commitSha: string): FeatureProbe[] => [
  { id: 'spec-001', title: 'A', probe: { kind: 'tree', path: 'specs/001-a' } },
  { id: 'spec-002', title: 'B', probe: { kind: 'tree', path: 'specs/002-b' } },
  { id: 'F99', title: 'Symbol', probe: { kind: 'symbol', path: 'src/probe.ts', grep: 'probeSymbolXyz' } },
  { id: 'C1', title: 'Commit', probe: { kind: 'commit', sha: commitSha } },
];

const stubCatalog = (apps: unknown): CatalogSource => ({ fetch: async () => ({ sha: 'a'.repeat(40), catalog: { apps } }) });
const okIssues: IssueSource = { read: async (_r, n) => ({ state: 'open', title: `issue ${n}` }) };

async function opts(over: Partial<GenerateOptions> = {}): Promise<GenerateOptions> {
  const second = (await sh(dir, 'rev-list', '--reverse', 'main')).split('\n')[1]!;
  return {
    repoDir: dir,
    now: '2026-12-14T00:00:00Z',
    bunVersion: '1.3.14',
    command: 'test',
    catalogSource: stubCatalog([{ id: 'a', versions: [{ channel: 'stable' }] }, { id: 'b', versions: [{ channel: 'beta' }] }, { id: 'c', versions: [{}] }]),
    issueSource: okIssues,
    anchors: ['hola#1'],
    claims: [],
    features: probes(second),
    inventory: false,
    ...over,
  };
}

describe('baseline generation against a fixture repo', () => {
  test('measures refs, versions and ahead/behind', async () => {
    const b = await generateBaseline(await opts());
    const by = Object.fromEntries(b.platform.refs.map((r) => [r.name, r]));
    expect(Object.keys(by)).toEqual(['main', 'cli-v0.1.0', 'cli-v0.2.0-rc.1', 'release/x']);
    expect(by.main).toMatchObject({ kind: 'branch', version: '0.2.0-rc.1', aheadOfMain: 0, behindMain: 0 });
    expect(by['cli-v0.1.0']).toMatchObject({ kind: 'stable-tag', version: '0.1.0', aheadOfMain: 0, behindMain: 2 });
    expect(by['cli-v0.2.0-rc.1']).toMatchObject({ kind: 'prerelease-tag', version: '0.2.0-rc.1', aheadOfMain: 0, behindMain: 1 });
    expect(by['release/x']).toMatchObject({ kind: 'branch', behindMain: 1 });
    expect(by.main!.sha).toBe(await sh(dir, 'rev-parse', 'main'));
  });

  test('records presence per ref with the method that answered', async () => {
    const b = await generateBaseline(await opts());
    const f = Object.fromEntries(b.features.map((x) => [x.id, x.presence]));
    expect(f['spec-001']!['cli-v0.1.0']).toMatchObject({ present: true, method: 'tree' });
    expect(f['spec-002']!['cli-v0.1.0']).toMatchObject({ present: false, method: 'tree' });
    expect(f['spec-002']!.main).toMatchObject({ present: true, method: 'tree' });
    expect(f.F99!['cli-v0.1.0']).toMatchObject({ present: false, method: 'symbol' });
    expect(f.F99!['cli-v0.2.0-rc.1']).toMatchObject({ present: true, method: 'symbol' });
    expect(f.C1!['cli-v0.1.0']).toMatchObject({ present: false, method: 'ancestry' });
    expect(f.C1!['cli-v0.2.0-rc.1']).toMatchObject({ present: true, method: 'ancestry' });
  });

  test('fails naming the probe when a probe is dead on main', async () => {
    const o = await opts({ features: [{ id: 'DEAD', title: 'x', probe: { kind: 'tree', path: 'specs/999-none' } }] });
    await expect(generateBaseline(o)).rejects.toBeInstanceOf(DeadProbeError);
    await expect(generateBaseline(o)).rejects.toThrow(/DEAD/);
  });

  test('refuses a --depth 1 clone with the shallow error (exit 3)', async () => {
    const o = await opts({ repoDir: shallow });
    const err = await generateBaseline(o).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(BaselineRefError);
    expect((err as BaselineRefError).exitCode).toBe(3);
    expect((err as Error).message).toContain('git fetch');
  });

  test('catalog source stub gives stable-channel counts; a stub failure is Unverified', async () => {
    const ok = await generateBaseline(await opts());
    expect(ok.catalog).toMatchObject({ entries: 3, stableChannelEntries: 2 });
    const bad = await generateBaseline(await opts({ catalogSource: { fetch: async () => { throw new Error('offline'); } } }));
    expect(bad.catalog).toMatchObject({ status: 'unverified', error: 'offline' });
    const badIssues = await generateBaseline(await opts({ issueSource: { read: async () => { throw new Error('no gh'); } } }));
    expect(badIssues.issues).toMatchObject({ status: 'unverified', error: 'no gh' });
  });

  test('a mismatching plan-of-record claim produces a discrepancies row', async () => {
    const claims: PlanClaim[] = [
      { id: 'main-baseline', claim: 'main is the 0.1.0 baseline', source: 'plan', expected: '0.1.0' },
      { id: 'stable-channel-entries', claim: '3 stable entries', source: 'plan', expected: 3 },
    ];
    const b = await generateBaseline(await opts({ claims }));
    expect(b.discrepancies).toHaveLength(2);
    expect(b.discrepancies[0]).toMatchObject({ claim: 'main is the 0.1.0 baseline' });
    expect(b.discrepancies[0]!.measured).toContain('0.2.0-rc.1');
    expect(b.discrepancies[1]!.measured).toBe('2 stable-channel entries');
  });

  test('rendering is deterministic and carries the candidate proposal status', async () => {
    const b = await generateBaseline(await opts());
    expect(renderBaseline(b)).toBe(renderBaseline(structuredClone(b)));
    expect(b.candidate.status).toBe('proposal — awaiting owner decision');
    expect(renderBaseline(b)).toContain('awaiting owner decision');
  });
});

describe('helpers', () => {
  test('semver ordering puts rc.10 after rc.9 and stable after prerelease', () => {
    expect(compareSemver('0.11.0-rc.10', '0.11.0-rc.9')).toBeGreaterThan(0);
    expect(compareSemver('0.11.0', '0.11.0-rc.18')).toBeGreaterThan(0);
    expect(compareSemver('0.10.0', '0.11.0-rc.1')).toBeLessThan(0);
  });

  test('summarizeCatalog rejects a document without apps', () => {
    expect(() => summarizeCatalog('s', {}, 'now')).toThrow();
  });

  test('computeFeatures with strictMain=false records a dead probe instead of throwing', async () => {
    const rows = await computeFeatures(dir, [{ id: 'D', title: 'd', probe: { kind: 'tree', path: 'nope' } }], [{ row: { name: 'main' } as never, rev: 'main' }], false);
    expect(rows[0]!.presence.main!.present).toBe(false);
  });
});
