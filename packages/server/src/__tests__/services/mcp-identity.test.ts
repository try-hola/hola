/** Deterministic MCP target ids (spec 002, slice 02, D02-11). */
import { describe, test, expect } from 'bun:test';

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
