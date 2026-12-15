import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isPinnedUses, lintWorkflows, lintWorkflowText, usesRefs } from '../workflows/lint';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const WORKFLOWS = join(ROOT, '.github/workflows');
const SHA = 'a'.repeat(40);

describe('workflow lint rules', () => {
  test('pinning: full SHA, local and docker digest pass; tags, branches and short SHAs fail', () => {
    expect(isPinnedUses(`actions/checkout@${SHA}`)).toBe(true);
    expect(isPinnedUses('./.github/actions/x')).toBe(true);
    expect(isPinnedUses(`docker://alpine@sha256:${'b'.repeat(64)}`)).toBe(true);
    expect(isPinnedUses('actions/checkout@v7')).toBe(false);
    expect(isPinnedUses('actions/checkout@main')).toBe(false);
    expect(isPinnedUses('actions/checkout@3d3c42e')).toBe(false);
    expect(isPinnedUses('docker://alpine:3.20')).toBe(false);
    expect(usesRefs(`steps:\n  - uses: a/b@${SHA} # v1\n  - name: x\n    uses: "c/d@v2"\n`)).toEqual([`a/b@${SHA}`, 'c/d@v2']);
  });

  test('flags a missing or writable workflow-level token, stray id-token and injected inputs', () => {
    const bad = [
      'on: workflow_dispatch',
      'permissions:',
      '  contents: write',
      'jobs:',
      '  a:',
      '    runs-on: ubuntu-latest',
      '    permissions:',
      '      id-token: write',
      '    steps:',
      '      - run: echo "${{ github.event.inputs.package }}"',
      '      - run: echo "${{ github.head_ref }}"',
      '      - run: echo "$PKG"',
      '        env:',
      '          PKG: ${{ inputs.package }}',
    ].join('\n');
    const rules = lintWorkflowText('x.yml', bad).map((f) => f.rule);
    expect(rules).toEqual(['workflow-level-write', 'id-token-outside-allowed', 'untrusted-input-in-run', 'untrusted-input-in-run']);
    expect(lintWorkflowText('x.yml', bad, { idTokenAllowed: ['x.yml'] }).map((f) => f.rule)).not.toContain('id-token-outside-allowed');
    expect(lintWorkflowText('y.yml', 'on: push\njobs: {}\n').map((f) => f.rule)).toEqual(['no-top-level-permissions']);
    expect(lintWorkflowText('z.yml', 'on: push\npermissions: write-all\njobs: {}\n').map((f) => f.rule)).toEqual(['workflow-level-write']);
  });
});

describe('this repository workflows (SC-005)', () => {
  test('every workflow is pinned, read-only by default, and free of injected inputs', () => {
    const { files, findings } = lintWorkflows(WORKFLOWS, { idTokenAllowed: ['cli-release.yml'] });
    expect(files.length).toBeGreaterThan(0);
    expect(findings).toEqual([]);
  });

  const release = readFileSync(join(WORKFLOWS, 'cli-release.yml'), 'utf8');
  const doc = Bun.YAML.parse(release) as { permissions: unknown; jobs: Record<string, { permissions?: Record<string, string>; needs?: string | string[] }> };

  test('cli-release never overwrites a published asset', () => {
    expect(release.includes('--clobber')).toBe(false);
    expect(release).toContain('already has');
    expect(release).toContain('already exists; versions are immutable');
  });

  test('cli-release moves :latest only for a stable (hyphen-free) version', () => {
    expect(release).toMatch(/if \[\[ "\$VERSION" == \*-\* \]\]; then\s+echo "stable=false"/);
    expect(release).toMatch(/if \[\[ "\$STABLE" == "true" \]\]; then tags\+=\(-t "\$img:latest"\); fi/);
    const code = release.split('\n').filter((l) => !l.trim().startsWith('#'));
    expect(code.filter((l) => l.includes(':latest'))).toHaveLength(1); // only the gated tag
  });

  test('cli-release signs, attests and checksums, with write scopes only where used', () => {
    expect(doc.permissions).toEqual({});
    expect(release).toContain('cosign sign --yes "$img@$digest"');
    expect(release).toContain('cosign sign-blob --yes --bundle SHA256SUMS.sigstore.json SHA256SUMS');
    expect(release).toContain('subject-checksums: dist-bin/SHA256SUMS');
    expect(release).toContain('HOLA_SERVER_IMAGE=ghcr.io/try-hola/server@%s');
    const idToken = Object.entries(doc.jobs)
      .filter(([, j]) => j.permissions?.['id-token'] === 'write')
      .map(([id]) => id)
      .sort();
    expect(idToken).toEqual(['publish-images', 'release']);
    expect(doc.jobs.images?.permissions?.['id-token']).toBeUndefined();
    expect(doc.jobs.scan?.permissions).toEqual({ contents: 'read', packages: 'read' });
    // Images are scanned before they are tagged or signed.
    expect(doc.jobs['publish-images']?.needs).toEqual(['images', 'scan']);
  });

  test('cli-release: the job that can sign runs no dependency install or project build', () => {
    type Step = { uses?: string; run?: string };
    const jobs = doc.jobs as Record<string, { permissions?: Record<string, string>; steps?: Step[] }>;
    for (const [id, job] of Object.entries(jobs)) {
      if (job.permissions?.['id-token'] !== 'write') continue;
      for (const step of job.steps ?? []) {
        expect({ id, run: /\bbun (install|build|run)\b|\bnpm (ci|install)\b/.test(step.run ?? '') }).toEqual({ id, run: false });
        expect({ id, uses: (step.uses ?? '').startsWith('oven-sh/setup-bun') }).toEqual({ id, uses: false });
      }
    }
    // The build lives in a job with a read-only token and no OIDC identity.
    expect(doc.jobs.assets?.permissions).toEqual({ contents: 'read' });
    expect(doc.jobs.release?.needs).toEqual(['images', 'assets']);
  });

  test('cli-release immutability checks fail closed on registry/API errors', () => {
    expect(release).toContain('cannot tell whether ghcr.io/try-hola/$repo:$VERSION exists');
    expect(release).toContain('cannot tell whether $img:$VERSION exists');
    expect(release).toContain('cannot tell whether release $GITHUB_REF_NAME already has assets');
    expect(release).not.toMatch(/imagetools inspect [^\n]*>\/dev\/null 2>&1; then/);
  });
});

describe('sigstore-trusted-root.yml (hola#651)', () => {
  const text = readFileSync(join(WORKFLOWS, 'sigstore-trusted-root.yml'), 'utf8');
  type Step = { uses?: string; run?: string };
  type Job = { permissions?: Record<string, string>; needs?: string; if?: string; steps?: Step[] };
  const doc = Bun.YAML.parse(text) as { on: Record<string, unknown>; permissions: unknown; jobs: Record<string, Job> };

  test('runs weekly and on demand, with a read-only default token', () => {
    expect(Object.keys(doc.on).sort()).toEqual(['pull_request', 'schedule', 'workflow_dispatch']);
    expect(doc.permissions).toEqual({ contents: 'read' });
    expect(doc.jobs.compare?.permissions).toEqual({ contents: 'read' });
    expect(doc.jobs.compare?.steps?.some((s) => (s.run ?? '').includes('bun packages/release/src/trusted-root/cli.ts --report'))).toBe(true);
  });

  test('is report-only: never commits, pushes or opens a pull request; only the issue job can write, and it runs no repository code', () => {
    const code = text.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
    expect(code).not.toMatch(/contents:\s*write|pull-requests:\s*write|git (commit|push)|gh pr create/);
    const writers = Object.entries(doc.jobs).filter(([, j]) => Object.values(j.permissions ?? {}).includes('write'));
    expect(writers.map(([id, j]) => [id, j.permissions])).toEqual([['report', { issues: 'write' }]]);
    const report = doc.jobs.report!;
    expect(report.needs).toBe('compare');
    expect(report.if).toContain("github.event_name != 'pull_request'");
    for (const step of report.steps ?? []) {
      expect(step.uses).toBeUndefined(); // no checkout, no third-party action
      expect(step.run ?? '').not.toMatch(/\bbun\b|\bnpm\b|\bnode\b/);
    }
  });
});
