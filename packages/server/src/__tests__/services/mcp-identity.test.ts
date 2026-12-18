/** Deterministic MCP target ids (spec 002, slice 02, D02-11). */
import { describe, test, expect } from 'bun:test';

import { createHash } from 'node:crypto';

import { mcpTargetId } from '../../services/core/mcp-identity';

describe('mcpTargetId', () => {
  test('is deterministic, 10 characters and lowercase base32', () => {
    const a = mcpTargetId('dep-1', 'notes', []);
    expect(a).toBe(mcpTargetId('dep-1', 'notes', []));
    expect(a).toMatch(/^[a-z2-7]{10}$/);
  });

  test('differs by deployment and by endpoint, and the NUL separator stops ("a","bc") and ("ab","c") colliding', () => {
    const ids = new Set([mcpTargetId('d1', 'a'), mcpTargetId('d2', 'a'), mcpTargetId('d1', 'b'), mcpTargetId('a', 'bc'), mcpTargetId('ab', 'c')]);
    expect(ids.size).toBe(5);
  });

  test('a taken id for the SAME pair is not a collision', () => {
    const own = mcpTargetId('d1', 'notes');
    expect(mcpTargetId('d1', 'notes', [{ targetId: own, deploymentId: 'd1', endpointId: 'notes' }])).toBe(own);
  });

  test('a host-wide collision with a different pair extends to 12 characters, the same prefix', () => {
    const ten = mcpTargetId('d1', 'notes');
    const twelve = mcpTargetId('d1', 'notes', [{ targetId: ten, deploymentId: 'other', endpointId: 'x' }]);
    expect(twelve).toMatch(/^[a-z2-7]{12}$/);
    expect(twelve.startsWith(ten)).toBe(true);
  });

  test('a collision at 12 characters as well throws rather than guessing', () => {
    const ten = mcpTargetId('d1', 'notes');
    const twelve = mcpTargetId('d1', 'notes', [{ targetId: ten, deploymentId: 'other', endpointId: 'x' }]);
    expect(() =>
      mcpTargetId('d1', 'notes', [
        { targetId: ten, deploymentId: 'other', endpointId: 'x' },
        { targetId: twelve, deploymentId: 'other', endpointId: 'y' },
      ]),
    ).toThrow(/no free MCP target id/);
  });

  test('an id never contains characters outside the alphabet over many inputs', () => {
    for (let i = 0; i < 200; i++) expect(mcpTargetId(`dep-${i}`, `e${i % 7}`)).toMatch(/^[a-z2-7]{10}$/);
  });
});

describe('mcpTargetId with a service and a retired set (slice 03, D03-8)', () => {
  const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
  /** An independent base32 of a SHA-256 over the documented salt, to pin the candidate sequence. */
  function digest(...parts: string[]): string {
    const bytes = createHash('sha256').update(parts.join('\0')).digest();
    let bits = 0;
    let value = 0;
    let out = '';
    for (const byte of bytes) {
      value = (value << 8) | byte;
      bits += 8;
      while (bits >= 5) {
        out += ALPHABET[(value >>> (bits - 5)) & 31];
        bits -= 5;
      }
    }
    return out;
  }

  test('without options the sequence is the slice 02 one: the first digest, 10 then 12', () => {
    expect(mcpTargetId('d1', 'notes')).toBe(digest('d1', 'notes').slice(0, 10));
    expect(mcpTargetId('d1', 'notes', [], { service: 'api' })).toBe(digest('d1', 'notes').slice(0, 10));
  });

  test('a retired first candidate is skipped: the 12-character form of the same digest comes next', () => {
    const first = digest('d1', 'notes');
    expect(mcpTargetId('d1', 'notes', [], { retired: new Set([first.slice(0, 10)]) })).toBe(first.slice(0, 12));
  });

  test('with a service, retiring both forms of the first digest moves to the service-salted digest', () => {
    const first = digest('d1', 'notes');
    const retired = new Set([first.slice(0, 10), first.slice(0, 12)]);
    expect(mcpTargetId('d1', 'notes', [], { retired, service: 'api' })).toBe(digest('d1', 'notes', 'api').slice(0, 10));
  });

  test('then the numbered salts follow, 2 first', () => {
    const a = digest('d1', 'notes');
    const b = digest('d1', 'notes', 'api');
    const retired = new Set([a.slice(0, 10), a.slice(0, 12), b.slice(0, 10), b.slice(0, 12)]);
    expect(mcpTargetId('d1', 'notes', [], { retired, service: 'api' })).toBe(digest('d1', 'notes', 'api', '2').slice(0, 10));
  });

  test('a held id of a different pair extends a salted candidate to 12 characters too', () => {
    const b = digest('d1', 'notes', 'api');
    const a = digest('d1', 'notes');
    const retired = new Set([a.slice(0, 10), a.slice(0, 12)]);
    const id = mcpTargetId('d1', 'notes', [{ targetId: b.slice(0, 10), deploymentId: 'other', endpointId: 'x' }], { retired, service: 'api' });
    expect(id).toBe(b.slice(0, 12));
  });

  test('a retired id is never issued again, however many times the same pair asks', () => {
    const retired = new Set<string>();
    const seen: string[] = [];
    for (let i = 0; i < 6; i++) {
      const id = mcpTargetId('d1', 'notes', [], { retired, service: 'api' });
      expect(seen).not.toContain(id);
      seen.push(id);
      retired.add(id);
    }
    expect(new Set(seen).size).toBe(6);
  });

  test('is deterministic for the same inputs, and the alphabet and lengths are unchanged', () => {
    const retired = new Set([digest('d1', 'notes').slice(0, 10)]);
    const a = mcpTargetId('d1', 'notes', [], { retired, service: 'web' });
    expect(a).toBe(mcpTargetId('d1', 'notes', [], { retired, service: 'web' }));
    expect(a).toMatch(/^[a-z2-7]{10,12}$/);
  });

  test('exhausting every candidate throws rather than guessing', () => {
    const retired = new Set<string>();
    for (let i = 0; i < 400; i++) {
      try {
        retired.add(mcpTargetId('d1', 'notes', [], { retired, service: 'api' }));
      } catch (e) {
        expect(String(e)).toMatch(/no free MCP target id/);
        return;
      }
    }
    throw new Error('expected the candidate sequence to be exhausted');
  });
});
