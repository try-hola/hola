import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ClaimsRegistry } from '../launch/claims';
import { checkDraft, checkDrafts, isAllowedHost, splitDraft } from '../launch/drafts';
import type { Ledger } from '../ledger/types';

// Assembled so this file never contains the literal placeholder or a planted value.
const j = (...p: string[]) => p.join('');
const LANDING = j('{{', 'HOLA_LANDING_URL', '}}');

const ledger = {
  tasks: [
    { id: '13', status: 'In progress', gates: [] },
    { id: '45', status: 'Not started', gates: [] },
  ],
  gates: [],
} as unknown as Ledger;

const reg: ClaimsRegistry = {
  schemaVersion: 1,
  placeholders: { HOLA_LANDING_URL: { value: null, owner: 'prompt 09', note: '' } },
  allowedUrlPrefixes: ['https://github.com/try-hola/'],
  claims: [
    { id: 'HC-001', statement: 'Traefik is the front door.', kind: 'capability', sources: [{ path: 'docs/ARCHITECTURE.md' }], ledger: 'task:13' },
    { id: 'HC-002', statement: 'No preview has run.', kind: 'limit', sources: [{ url: 'https://github.com/try-hola/hola/issues/1' }], ledger: 'task:45' },
    { id: 'HC-003', statement: 'No aggregation.', kind: 'limit', sources: [{ path: 'README.md' }], ledger: null },
    { id: 'HC-004', statement: 'One-click install.', kind: 'cut', sources: [], ledger: null, reason: 'never shipped', forbid: ['one-click'] },
  ],
};

const TABLE = [
  '## Claims',
  '',
  '| ID | Claim | Source | Ledger |',
  '|---|---|---|---|',
  '| HC-001 | Traefik is the front door. | `docs/ARCHITECTURE.md` | task 13: In progress |',
  '| HC-002 | No preview has run. | <https://github.com/try-hola/hola/issues/1> | task 45: Not started |',
  '| HC-003 | No aggregation. | `README.md` | limit |',
].join('\n');

const BODY = '# Hola\n\nOne front door [HC-001]. No preview yet [HC-002]. No aggregation [HC-003].\n';
const clean = `${BODY}\nSee ${LANDING} and https://github.com/try-hola/hola.\n\n${TABLE}\n`;

const rules = (file: string, text: string, deny: string[] = []) => {
  const r = checkDraft(file, text, reg, ledger, { deny });
  return [...r.issues.map((i) => i.rule), ...r.findings.map((f) => f.rule)];
};

describe('launch drafts', () => {
  test('a clean announcement passes', () => {
    expect(rules('00-announcement.md', clean)).toEqual([]);
  });

  test('an unregistered or malformed id fails', () => {
    expect(rules('01-x.md', clean.replace('[HC-003]', '[HC-003, HC-099]'))).toContain('unregistered');
    expect(rules('01-x.md', clean.replace('[HC-003]', '[HC-003] (HC-12)'))).toContain('unregistered');
  });

  test('a cut id, or a cut claim\'s forbidden phrase, fails', () => {
    expect(rules('01-x.md', clean.replace('[HC-003]', '[HC-003] [HC-004]'))).toContain('cut');
    expect(rules('01-x.md', clean.replace('No aggregation', 'One-Click install, no aggregation'))).toEqual(['cut']);
  });

  test('a forbidden phrase cannot hide behind a dash variant, emphasis or a line wrap', () => {
    expect(rules('01-x.md', clean.replace('No aggregation', 'One‑Click install, no aggregation'))).toEqual(['cut']);
    expect(rules('01-x.md', clean.replace('No aggregation', 'one-**click** install, no aggregation'))).toEqual(['cut']);
    const wrapped = clean.replace('No aggregation [HC-003].', 'No aggregation [HC-003], and a one-\nclick setup.');
    const r = checkDraft('01-x.md', wrapped, reg, ledger);
    expect(r.issues.map((i) => `${i.rule}:${i.line}`)).toEqual(['cut:3']);
  });

  test('a draft points at no GitHub account but the project\'s own', () => {
    expect(rules('01-x.md', clean.replace('https://github.com/try-hola/hola', j('https://github.com/', 'someone', '/dotfiles')))).toEqual(['unlisted-host']);
    expect(rules('01-x.md', clean.replace('https://github.com/try-hola/hola', j('github.com/', 'someone')))).toEqual(['unlisted-host']);
    expect(rules('01-x.md', clean.replace('https://github.com/try-hola/hola', j('https://ghcr.io/', 'someone', '/img')))).toEqual(['unlisted-host']);
    expect(rules('01-x.md', clean.replace('https://github.com/try-hola/hola', 'https://github.com/orgs/try-hola/discussions and ghcr.io/try-hola/apps'))).toEqual([]);
  });

  test('a source cell must name a registered source exactly, not contain it', () => {
    expect(rules('01-x.md', clean.replace('`README.md` | limit', '`docs/launch/README.md` | limit'))).toEqual(['table-mismatch']);
    expect(rules('01-x.md', clean.replace('`docs/ARCHITECTURE.md`', '`docs/ARCHITECTURE.md#request-topology`'))).toEqual([]);
  });

  test('a draft without a claims table fails', () => {
    expect(rules('01-x.md', BODY)).toEqual(['table-missing']);
  });

  test('body and table must agree, and the source cell must name a registered source', () => {
    expect(rules('01-x.md', clean.replace(' No aggregation [HC-003].', ''))).toEqual(['table-mismatch']);
    expect(rules('01-x.md', clean.replace('| HC-003 | No aggregation. | `README.md` | limit |\n', ''))).toEqual(['table-mismatch']);
    expect(rules('01-x.md', clean.replace('`README.md` | limit', '`docs/other.md` | limit'))).toEqual(['table-mismatch']);
  });

  test('a ledger cell that no longer matches the ledger is stale', () => {
    expect(rules('01-x.md', clean.replace('task 13: In progress', 'task 13: Verified'))).toEqual(['ledger-stale']);
  });

  test('placeholders: undefined ones fail, and the announcement must use the landing placeholder', () => {
    expect(rules('01-x.md', clean.replace(LANDING, j('{{', 'HOLA_SITE', '}}')))).toEqual(['placeholder']);
    expect(rules('00-announcement.md', clean.replace(LANDING, 'the site'))).toEqual(['placeholder']);
    expect(rules('01-x.md', clean.replace(LANDING, 'the site'))).toEqual([]);
  });

  test('a host that is not allowed fails, bare or in a URL; documentation names pass', () => {
    expect(rules('01-x.md', clean.replace('the site', 'x').replace(LANDING, j('https://', 'hola-project', '.com/start')))).toContain('unlisted-host');
    expect(rules('01-x.md', clean.replace(LANDING, j('hola-project', '.dev')))).toContain('unlisted-host');
    expect(isAllowedHost('hola.example')).toBe(true);
    expect(isAllowedHost('docs.github.com')).toBe(true);
    expect(isAllowedHost('ghcr.io')).toBe(true);
    expect(rules('01-x.md', clean.replace('No aggregation', 'No aggregation in install.sh, claims.json or README.md'))).toEqual([]);
  });

  test('sanitize findings in a draft fail it, and the private deny list applies', () => {
    expect(rules('01-x.md', clean.replace('No aggregation', j('Mail ops', '@', 'acme-corp.net'))))
      .toEqual(expect.arrayContaining(['email']));
    expect(rules('01-x.md', clean.replace('No aggregation', 'Written by Jordan Q'), ['jordan q'])).toEqual(['deny-list']);
  });

  test('the series plan is exempt from the table rule but not from the others', () => {
    expect(rules('series-plan.md', '# Plan\n\nPart 1 rests on [HC-001].\n')).toEqual([]);
    expect(rules('series-plan.md', '# Plan\n\nPart 1 rests on [HC-004].\n')).toEqual(['cut']);
  });

  test('splitDraft keeps the table out of the body', () => {
    const s = splitDraft(clean);
    expect(s.table?.map((r) => r.cells[0])).toEqual(['HC-001', 'HC-002', 'HC-003']);
    expect(s.bodyLines.some(([, l]) => l.includes('| HC-001'))).toBe(false);
  });

  test('checkDrafts walks every Markdown file in a directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'drafts-'));
    writeFileSync(join(dir, '00-announcement.md'), clean);
    writeFileSync(join(dir, '01-introduction.md'), BODY);
    writeFileSync(join(dir, 'notes.txt'), 'ignored HC-999');
    const r = checkDrafts(dir, reg, ledger);
    expect(r.files).toEqual(['00-announcement.md', '01-introduction.md']);
    expect(r.issues.map((i) => `${i.file}:${i.rule}`)).toEqual(['01-introduction.md:table-missing']);
  });
});
