import { describe, expect, spyOn, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
import { PUBLIC_BETA_DOCS, RENDER_COMMAND, main, renderAll } from '../decision/cli';
import { decide } from '../decision/decide';
import { loadInputs } from '../decision/inputs';
import { frozenCandidate, draftCandidate } from './fixtures/candidate';
import { approve, goInputs, writeDir } from './fixtures/decision/load';

const root = resolve(import.meta.dir, '../../../..');
const release = join(root, 'docs/release');

function run(argv: string[]): { code: number; out: string; err: string } {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  const error = spyOn(console, 'error').mockImplementation(() => {});
  try {
    const code = main(argv);
    return {
      code,
      out: log.mock.calls.map((c) => c.join(' ')).join('\n'),
      err: error.mock.calls.map((c) => c.join(' ')).join('\n'),
    };
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
}

const docTemplate = (title: string): string =>
  `# ${title}\n\n> **${DRAFT_BANNER}**\n\nText.\n\n${BLOCK_BEGIN}\n${BLOCK_END}\n\nMore text.\n`;
const templates = (): Record<string, string> =>
  Object.fromEntries(PUBLIC_BETA_DOCS.map((rel) => [rel, docTemplate(rel)]));

/** A scratch release directory: GO fixture inputs plus draft public-beta documents. */
function scratch(inputs = goInputs()): string {
  const dir = mkdtempSync(join(tmpdir(), 'decision-'));
  writeDir(dir, inputs, templates());
  return dir;
}

describe('candidate block', () => {
  test('lists the values the record holds and nothing else', () => {
    const block = renderCandidateBlock(frozenCandidate());
    expect(block.startsWith(BLOCK_BEGIN)).toBe(true);
    expect(block.endsWith(BLOCK_END)).toBe(true);
    expect(block).toContain('| Version | 0.11.0 |');
    expect(block).toContain('cli-v0.11.0');
    expect(block).toContain('| Frozen | yes |');
    expect(block).toContain(frozenCandidate().fingerprint);
  });
  test('a draft says why it is not frozen', () => {
    const block = renderCandidateBlock(draftCandidate());
    expect(block).toContain('| Version | not chosen |');
    expect(block).toContain('| Frozen | no |');
    expect(block).toContain('Not frozen because:');
  });
  test('an invalid record renders a pointer, not values', () => {
    const block = renderCandidateBlock({ nonsense: true });
    expect(block).toContain('invalid');
    expect(block).not.toContain('Fingerprint');
  });
  test('replaceBlock needs exactly one pair and is idempotent', () => {
    const block = renderCandidateBlock(frozenCandidate());
    const once = replaceBlock(docTemplate('x'), block);
    expect(replaceBlock(once, block)).toBe(once);
    expect(() => replaceBlock('no block here', block)).toThrow();
    expect(() => replaceBlock(`${docTemplate('x')}\n${BLOCK_BEGIN}\n${BLOCK_END}\n`, block)).toThrow();
  });
  test('hasBlock and hasDraftBanner', () => {
    expect(hasBlock(docTemplate('x'))).toBe(true);
    expect(hasBlock('# x')).toBe(false);
    expect(hasDraftBanner(docTemplate('x'))).toBe(true);
    expect(hasDraftBanner('# x\n\nno banner')).toBe(false);
  });
});

describe('bodyDisagreements', () => {
  const rec = frozenCandidate();
  const doc = (body: string): string => `${docTemplate('x')}\n${body}\n`;
  test('text with no candidate values is fine, block contents are ignored', () => {
    expect(
      bodyDisagreements(replaceBlock(doc('Nothing special, see 3 steps.'), renderCandidateBlock(rec)), rec),
    ).toEqual([]);
  });
  test("the record's own tag and version are allowed outside the block", () => {
    expect(bodyDisagreements(doc('Install cli-v0.11.0, which is version 0.11.0.'), rec)).toEqual([]);
  });
  test('another version, tag or digest is flagged', () => {
    expect(bodyDisagreements(doc('This fixes things in 0.11.1.'), rec).join()).toContain('version 0.11.1');
    expect(bodyDisagreements(doc('Use cli-v0.10.0 instead.'), rec).join()).toContain('tag cli-v0.10.0');
    expect(bodyDisagreements(doc(`Digest sha256:${'7'.repeat(64)}.`), rec).join()).toContain('digest');
  });
  test('with no version chosen, any version or tag is flagged', () => {
    const d = draftCandidate();
    expect(bodyDisagreements(doc('Install 0.11.0 now.'), d).length).toBe(1);
    expect(bodyDisagreements(doc('Install cli-v0.11.0 now.'), d).length).toBe(1);
  });
  test('four-part addresses and sentence-ending versions behave', () => {
    expect(bodyDisagreements(doc('Host 192.0.2.10 is documentation space.'), rec)).toEqual([]);
    expect(bodyDisagreements(doc('It was 0.11.0.'), rec)).toEqual([]);
  });
});

describe('decision render and check on a directory', () => {
  test('render writes the outputs and check then passes', () => {
    const dir = scratch();
    expect(run(['render', '--dir', dir]).code).toBe(0);
    const json = JSON.parse(readFileSync(join(dir, 'go-no-go.json'), 'utf8')) as { decision: string };
    expect(json.decision).toBe('GO');
    const ann = JSON.parse(readFileSync(join(dir, 'announce-go-no-go.json'), 'utf8')) as { decision: string };
    expect(ann.decision).toBe('GO');
    expect(readFileSync(join(dir, 'public-beta/RELEASE_NOTES.md'), 'utf8')).toContain('| Version | 0.11.0 |');
    const check = run(['check', '--dir', dir]);
    expect(check.code).toBe(0);
    expect(check.out).toContain('decision ok: GO');
  });

  test('render is byte-identical when run twice', () => {
    const dir = scratch();
    run(['render', '--dir', dir]);
    const outputs = [
      'go-no-go.json',
      'GO_NO_GO.md',
      'announce-go-no-go.json',
      'ANNOUNCE_GO_NO_GO.md',
      ...PUBLIC_BETA_DOCS,
    ];
    const first = outputs.map((f) => readFileSync(join(dir, f), 'utf8'));
    run(['render', '--dir', dir]);
    expect(outputs.map((f) => readFileSync(join(dir, f), 'utf8'))).toEqual(first);
  });

  test('check lists each stale output with the regeneration command, and --json reports them', () => {
    const dir = scratch();
    run(['render', '--dir', dir]);
    writeFileSync(join(dir, 'GO_NO_GO.md'), readFileSync(join(dir, 'GO_NO_GO.md'), 'utf8') + 'x');
    writeFileSync(
      join(dir, 'public-beta/RELEASE_ORDER.md'),
      readFileSync(join(dir, 'public-beta/RELEASE_ORDER.md'), 'utf8').replace(
        frozenCandidate().fingerprint,
        'f'.repeat(64),
      ),
    );
    const res = run(['check', '--dir', dir]);
    expect(res.code).toBe(1);
    expect(res.err).toContain('GO_NO_GO.md: stale');
    expect(res.err).toContain('public-beta/RELEASE_ORDER.md: stale');
    expect(res.err).toContain(RENDER_COMMAND);
    const json = JSON.parse(run(['check', '--dir', dir, '--json']).out) as { decision: string; stale: string[] };
    expect(json.stale).toEqual(['GO_NO_GO.md', 'public-beta/RELEASE_ORDER.md']);
    expect(json.decision).toBe('GO');
  });

  test('changing the candidate record changes the generated block, so check names the documents', () => {
    const dir = scratch();
    run(['render', '--dir', dir]);
    const candidate = JSON.parse(readFileSync(join(dir, 'candidate.json'), 'utf8')) as {
      verification: { checkedOn: string };
    };
    candidate.verification.checkedOn = '2026-12-30';
    writeFileSync(join(dir, 'candidate.json'), JSON.stringify(candidate, null, 2) + '\n');
    const res = run(['check', '--dir', dir]);
    expect(res.code).toBe(1);
    expect(res.err).toContain('public-beta/RELEASE_NOTES.md: stale');
  });

  test('a document that prints another version fails check and refuses render', () => {
    const dir = scratch();
    run(['render', '--dir', dir]);
    const p = join(dir, 'public-beta/RELEASE_NOTES.md');
    writeFileSync(p, readFileSync(p, 'utf8') + '\nFixed in 0.11.1.\n');
    expect(run(['check', '--dir', dir]).err).toContain('version 0.11.1 disagrees');
    const render = run(['render', '--dir', dir]);
    expect(render.code).toBe(1);
    expect(render.err).toContain('refusing to render');
  });

  test('a document without the banner or the block fails', () => {
    const dir = scratch();
    writeFileSync(join(dir, 'public-beta/RELEASE_NOTES.md'), '# Notes\n\nno banner, no block\n');
    const res = run(['check', '--dir', dir]);
    expect(res.code).toBe(1);
    expect(res.err).toContain('RELEASE_NOTES.md: missing the draft banner');
    expect(res.err).toContain('RELEASE_NOTES.md: needs exactly one generated candidate block');
  });

  test('render refuses an invalid ledger and an invalid candidate, naming the file', () => {
    const inputs = goInputs();
    inputs.ledger.tasks[0]!.status = 'Verified';
    inputs.ledger.tasks[0]!.evidence = [];
    const dir = scratch(inputs);
    const res = run(['render', '--dir', dir]);
    expect(res.code).toBe(1);
    expect(res.err).toContain('ledger.json');
    expect(res.err).toContain('refusing to render from invalid inputs');
    expect(existsSync(join(dir, 'go-no-go.json'))).toBe(false);

    const bad = goInputs();
    (bad.candidate as { fingerprint: string }).fingerprint = 'a'.repeat(64);
    expect(run(['render', '--dir', scratch(bad)]).err).toContain('candidate.json');
  });

  test('usage errors exit 2', () => {
    expect(run([]).code).toBe(2);
    expect(run(['bogus']).code).toBe(2);
    expect(run(['render', '--nope']).code).toBe(2);
  });

  test('an approval on disk that matches makes GO; one edit to the ledger makes it stale', () => {
    const inputs = goInputs();
    const dir = scratch(inputs);
    run(['render', '--dir', dir]);
    expect(decide(loadInputs(dir).inputs, 'release').approval.state).toBe('matches');
    expect(decide(loadInputs(dir).inputs, 'announcement').approval.state).toBe('matches');
    const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { tasks: { notes?: string }[] };
    ledger.tasks[3]!.notes = 'edited after approval';
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger, null, 2) + '\n');
    for (const name of ['release', 'announcement'] as const) {
      const after = decide(loadInputs(dir).inputs, name);
      expect(after.approval.state).toBe('stale');
      expect(after.decision).toBe('NO-GO');
    }
  });

  test('qualification reports on disk are hashed into the fingerprint', () => {
    const inputs = goInputs();
    const dir = scratch(inputs);
    const before = decide(loadInputs(dir).inputs, 'release').inputFingerprint;
    const q = inputs.qualification[0]!;
    writeFileSync(
      join(dir, q.file),
      JSON.stringify({ ...(q.report as object), harness: { sha: '0'.repeat(40), dirty: true } }, null, 2) + '\n',
    );
    expect(decide(loadInputs(dir).inputs, 'release').inputFingerprint).not.toBe(before);
  });

  test('a committed report carrying an mcp phase is a problem: MCP evidence is not release evidence', () => {
    const dir = scratch();
    mkdirSync(join(dir, 'qualification'), { recursive: true });
    const report = { verdict: 'QUALIFIED', phases: [{ name: 'fresh' }, { name: 'mcp' }] };
    writeFileSync(join(dir, 'qualification', 'mcp.json'), JSON.stringify(report));
    const { code, err } = run(['check', '--dir', dir]);
    expect(code).not.toBe(0);
    expect(err).toContain('qualification/mcp.json: carries an mcp phase');
  });

  test('renderAll reports an unreadable input rather than throwing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'decision-empty-'));
    mkdirSync(join(dir, 'preview'));
    const { rendered, problems } = renderAll(dir);
    expect(rendered).toBeNull();
    expect(problems.join('\n')).toContain('ledger.json: unreadable');
  });
});

describe('committed docs/release outputs', () => {
  const committed = (rel: string): string => readFileSync(join(release, rel), 'utf8');

  test('go-no-go.json and GO_NO_GO.md equal a fresh render of the committed inputs', () => {
    const { rendered, problems } = renderAll(release);
    expect(problems).toEqual([]);
    expect(rendered!.documentProblems).toEqual([]);
    for (const [rel, content] of rendered!.files) {
      expect(committed(rel) === content, `${rel} is stale: run \`${RENDER_COMMAND}\``).toBe(true);
    }
    expect(run(['check']).code).toBe(0);
  });

  test('the committed release decision is NO-GO and lists the release gates; GO is never asserted for committed data', () => {
    const report = JSON.parse(committed('go-no-go.json')) as {
      decision: string;
      gates: { id: string }[];
      reasons: unknown[];
    };
    expect(report.decision).toBe('NO-GO');
    expect(report.gates.map((g) => g.id)).toEqual(['G02', 'G03', 'G04', 'G05', 'G06', 'G07', 'G08', 'G09', 'G12']);
    expect(report.reasons.length).toBeGreaterThan(0);
    expect(committed('GO_NO_GO.md')).toContain('## Decision: NO-GO');
  });

  test('the committed announcement decision is NO-GO and lists all 12 gates plus the MCP requirement', () => {
    const report = JSON.parse(committed('announce-go-no-go.json')) as {
      decision: string;
      gates: { id: string }[];
      requirements: { id: string; passed: boolean }[];
      reasons: unknown[];
    };
    expect(report.decision).toBe('NO-GO');
    expect(report.requirements.map((r) => [r.id, r.passed])).toEqual([['R01', false]]);
    expect(report.gates.map((g) => g.id)).toEqual([
      'G01',
      'G02',
      'G03',
      'G04',
      'G05',
      'G06',
      'G07',
      'G08',
      'G09',
      'G10',
      'G11',
      'G12',
    ]);
    expect(report.reasons.length).toBeGreaterThan(0);
    expect(committed('ANNOUNCE_GO_NO_GO.md')).toContain('## Decision: NO-GO');
  });

  for (const file of [
    'go-no-go.json',
    'GO_NO_GO.md',
    'announce-go-no-go.json',
    'ANNOUNCE_GO_NO_GO.md',
    ...PUBLIC_BETA_DOCS,
  ]) {
    test(`a one-character edit to ${file} makes check return 1`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'decision-committed-'));
      for (const rel of [
        'ledger.json',
        'candidate.json',
        'approval.json',
        'announce-approval.json',
        'decisions.json',
        'go-no-go.json',
        'GO_NO_GO.md',
        'announce-go-no-go.json',
        'ANNOUNCE_GO_NO_GO.md',
        'preview',
        'public-beta',
      ])
        cpSync(join(release, rel), join(dir, rel), { recursive: true });
      if (existsSync(join(release, 'qualification')))
        cpSync(join(release, 'qualification'), join(dir, 'qualification'), { recursive: true });
      expect(run(['check', '--dir', dir]).code).toBe(0);
      const text = readFileSync(join(dir, file), 'utf8');
      // The public-beta pages are authored text around one generated block, so the edit goes inside the block.
      const edited = file.startsWith('public-beta/') ? text.replace('| Frozen | no |', '| Frozen | yes |') : text + 'x';
      expect(edited).not.toBe(text);
      writeFileSync(join(dir, file), edited);
      expect(run(['check', '--dir', dir]).code).toBe(1);
    });
  }

  test('every NO-GO reason on committed data is an unmet condition, never an approval of a different thing', () => {
    for (const file of ['go-no-go.json', 'announce-go-no-go.json']) {
      const report = JSON.parse(committed(file)) as {
        reasons: { rule: string }[];
        approval: { state: string };
      };
      expect(report.approval.state).toBe('absent');
      expect(report.reasons.some((r) => r.rule === 'approval-absent')).toBe(true);
    }
  });
});

// Re-approving the fixture keeps `approve` in use for the shuffled-order tests elsewhere.
export { approve };
