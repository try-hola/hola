import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { check } from '../ledger/cli';
import { render } from '../ledger/render';
import type { Ledger } from '../ledger/types';

const root = resolve(import.meta.dir, '../../../..');
const ledger = JSON.parse(readFileSync(resolve(root, 'docs/release/ledger.json'), 'utf8')) as Ledger;
const md = readFileSync(resolve(root, 'docs/release/LEDGER.md'), 'utf8');

describe('ledger render', () => {
  test('is deterministic', () => {
    expect(render(ledger)).toBe(render(structuredClone(ledger)));
  });

  test('committed LEDGER.md equals render(ledger.json)', () => {
    expect(
      md === render(ledger),
      'LEDGER.md is stale: run `bun run --cwd packages/release ledger render`',
    ).toBe(true);
  });

  test('groups by priority and group, and has a gate table and prompt matrix', () => {
    const out = render(ledger);
    expect(out).toContain('## P0 tasks');
    expect(out).toContain('## P1 tasks');
    expect(out).toContain('### Security and trust');
    expect(out).toContain('### Marketing and community');
    expect(out).toContain('## Gates');
    expect(out).toContain('| G12 |');
    expect(out).toContain('## Prompt matrix');
  });

  test('check flags a stale LEDGER.md', () => {
    expect(check(ledger, md).code).toBe(0);
    const stale = check(ledger, md + 'x');
    expect(stale.code).toBe(1);
    expect(stale.lines.join('\n')).toContain('ledger render');
  });
});
