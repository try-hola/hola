import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  BLOCK_BEGIN,
  BLOCK_END,
  DRAFT_BANNER,
  bodyDisagreements,
  hasBlock,
  hasDraftBanner,
  renderCandidateBlock,
  replaceBlock,
} from '../decision/block';
import { PUBLIC_BETA_DOCS } from '../decision/cli';
import { decide } from '../decision/decide';
import { loadInputs } from '../decision/inputs';
import { checkDocs, cliCommands, OWNED_DOCS } from '../docs/check';
import { scanText } from '../launch/sanitize';
import { frozenCandidate } from './fixtures/candidate';

const root = resolve(import.meta.dir, '../../../..');
const release = join(root, 'docs/release');
const read = (rel: string): string => readFileSync(join(release, rel), 'utf8');
const candidate = (): unknown => JSON.parse(read('candidate.json'));

describe('public-beta documents', () => {
  for (const rel of PUBLIC_BETA_DOCS) {
    describe(rel, () => {
      const text = read(rel);
      test('exists, is owned by the docs check and opens with the draft banner', () => {
        expect(OWNED_DOCS).toContain(`docs/release/${rel}`);
        expect(hasDraftBanner(text)).toBe(true);
        expect(text).toContain(DRAFT_BANNER);
      });
      test('has exactly one candidate block and it equals the generated block', () => {
        expect(text.split(BLOCK_BEGIN).length - 1).toBe(1);
        expect(text.split(BLOCK_END).length - 1).toBe(1);
        expect(hasBlock(text)).toBe(true);
        expect(replaceBlock(text, renderCandidateBlock(candidate()))).toBe(text);
      });
      test('prints no version, tag or digest outside the block that disagrees with the record', () => {
        expect(bodyDisagreements(text, candidate())).toEqual([]);
      });
      test('a perturbed copy that names another version fails', () => {
        const rec = frozenCandidate();
        const good = replaceBlock(text, renderCandidateBlock(rec));
        expect(bodyDisagreements(good, rec)).toEqual([]);
        expect(bodyDisagreements(`${good}\nFixed in 0.11.1.\n`, rec).length).toBe(1);
      });
    });
  }

  test('the notes name the experimental Tailscale limit and the catalog qualification levels', () => {
    const notes = read('public-beta/RELEASE_NOTES.md');
    const tailscale = notes.split(/\n\s*\n/).filter((p) => /tailscale/i.test(p));
    expect(tailscale.length).toBeGreaterThan(0);
    for (const p of tailscale) expect(p).toMatch(/experimental/i);
    expect(notes).toContain('`community`');
    expect(notes).toContain('`experimental`');
    expect(notes).toMatch(/MCP aggregation across apps is not shipped/);
    expect(notes).toContain('## Known limitations');
  });

  test('the runbook uses registered hola commands and its links resolve', () => {
    const runbook = read('public-beta/ROLLBACK_AND_RECOVERY.md');
    const registered = cliCommands(readFileSync(join(root, 'packages/cli/src/index.ts'), 'utf8'));
    for (const word of ['update', 'rollback', 'doctor']) expect(registered.has(word)).toBe(true);
    expect(runbook).toContain('hola update --host user@host --ref <previous tag>');
    expect(runbook).toContain('hola rollback <deploymentId> --restore-data');
    expect(runbook).toContain('hola doctor');
    const ownedPaths = PUBLIC_BETA_DOCS.map((r) => `docs/release/${r}`);
    const report = checkDocs(root, { owned: ownedPaths, linkOnly: [] });
    expect(report.issues).toEqual([]);
  });

  test('the release order names repository, artifact, precondition and owner approval for every step, and performs none', () => {
    const order = read('public-beta/RELEASE_ORDER.md');
    const rows = order.split('\n').filter((l) => /^\| \d\. /.test(l));
    expect(rows.length).toBe(7);
    for (const row of rows) {
      const cells = row
        .split('|')
        .slice(1, -1)
        .map((c) => c.trim());
      expect(cells.length).toBe(5);
      for (const c of cells) expect(c.length).toBeGreaterThan(0);
      expect(cells[4]).toMatch(/Required/);
    }
    expect(order).toMatch(/No step below is\s+performed by the work that produced this draft/);
    expect(order).toContain('| Step | Repository | Artifact | Precondition | Owner approval |');
  });

  test('install notes call out the unpinned README install and the unsigned-release refusal', () => {
    const install = read('public-beta/VERIFY_AND_INSTALL.md');
    expect(install).toContain('hola#695');
    expect(install).toMatch(/not from a pinned tag/);
    expect(install).toContain('ARTIFACT_TRUST.md#verify-by-hand');
  });

  test('the docs check is clean over all owned documents', () => {
    expect(checkDocs(root).issues).toEqual([]);
  });
});

describe('preview kit documents', () => {
  const parts = ['README', 'CONSENT', 'OBSERVATION', 'FEEDBACK'].map((n) => `preview/${n}.md`);
  for (const rel of parts) {
    describe(rel, () => {
      test('exists, is owned by the docs check and states it requires owner authorization', () => {
        expect(existsSync(join(release, rel))).toBe(true);
        expect(OWNED_DOCS).toContain(`docs/release/${rel}`);
        expect(read(rel)).toMatch(/requires owner authorization/i);
      });
      test('holds no email, phone-like number, @handle or credential-like string', () => {
        const text = read(rel);
        expect(scanText(text, rel, { secrets: [], deny: [] })).toEqual([]);
        expect(text).not.toMatch(/\+?\d[\d\s().-]{8,}\d/);
        expect(text).not.toMatch(/(^|[\s(])@[A-Za-z0-9_-]{2,}/m);
        expect(text).not.toMatch(/\b(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/i);
      });
    });
  }

  test('the consent page states retention, deletion and withdrawal', () => {
    const consent = read('preview/CONSENT.md');
    expect(consent).toContain('90 days');
    expect(consent).toMatch(/delete/i);
    expect(consent).toMatch(/withdraw/i);
  });

  test('the readme points diagnostics at the redacted export and the sanitize gate', () => {
    const readme = read('preview/README.md');
    expect(readme).toContain('hola doctor --export');
    expect(readme).toContain('launch sanitize');
    expect(readme).toMatch(/nothing in this kit contacts anyone/i);
  });
});

describe('no announcement copy in the repository (FR-021)', () => {
  const NAME = /^(announcement|invitation|launch-post)/i;
  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === '.git') continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, out);
      else out.push(p);
    }
    return out;
  }

  test('no tracked-style file under docs/release, docs/launch or the repository root is announcement or invitation copy', () => {
    const files = [
      ...walk(join(root, 'docs/release')),
      ...walk(join(root, 'docs/launch')),
      ...readdirSync(root)
        .map((n) => join(root, n))
        .filter((p) => statSync(p).isFile()),
    ];
    expect(files.filter((f) => NAME.test(f.slice(f.lastIndexOf('/') + 1)))).toEqual([]);
  });

  test('docs/launch/claims.json keeps its structure', () => {
    const claims = JSON.parse(readFileSync(join(root, 'docs/launch/claims.json'), 'utf8')) as Record<string, unknown>;
    expect(Object.keys(claims).sort()).toEqual(['allowedUrlPrefixes', 'claims', 'placeholders', 'schemaVersion']);
    expect(Array.isArray(claims.claims)).toBe(true);
  });

  test("G11 is not passed while task 41's website blocker is open, and the owner is told about the private staging pages", () => {
    const { inputs, problems } = loadInputs(release);
    expect(problems).toEqual([]);
    const task41 = inputs.ledger.tasks.find((t) => t.id === '41')!;
    expect(task41.blockers.some((b) => b.open && /get2know\.io redesign/.test(b.what))).toBe(true);
    const d = decide(inputs, 'announcement');
    const g11 = d.gates.find((g) => g.id === 'G11')!;
    expect(g11.passed).toBe(false);
    expect(g11.openBlockers.some((b) => /get2know\.io redesign/.test(b.what))).toBe(true);
    const actions = d.ownerActions.map((a) => a.action);
    expect(actions).toContain('Review private Notion drafts: announcement, preview invitation, community post');
    expect(actions).toContain('Website deferred to the get2know.io redesign (prompt 09)');
    const md = read('ANNOUNCE_GO_NO_GO.md');
    expect(md).toContain('Review private Notion drafts: announcement, preview invitation, community post');
    // G11 and the private drafts belong to the announcement: the release decision does not hold them.
    const rel = decide(inputs, 'release');
    expect(rel.gates.some((g) => g.id === 'G11')).toBe(false);
    expect(rel.ownerActions.map((a) => a.action)).not.toContain(
      'Review private Notion drafts: announcement, preview invitation, community post',
    );
  });
});

describe('preview in the decision (T041)', () => {
  test('with no preview, outcomes read "none yet" and G10 is not passed', () => {
    const { inputs } = loadInputs(release);
    const d = decide(inputs, 'announcement');
    expect(d.preview.outcomes).toBe('none yet');
    expect(d.preview.authorized).toBe(false);
    expect(d.gates.find((g) => g.id === 'G10')!.passed).toBe(false);
    expect(d.reasons.some((r) => r.rule === 'preview-not-authorized')).toBe(true);
    // The preview is G10, which the owner moved to the announcement decision.
    const r = decide(inputs, 'release');
    expect(r.gates.some((g) => g.id === 'G10')).toBe(false);
    expect(r.reasons.some((x) => x.rule.startsWith('preview-'))).toBe(false);
  });
});
