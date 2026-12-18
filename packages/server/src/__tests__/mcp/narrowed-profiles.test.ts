/**
 * `narrowedProfiles(applied, candidate)` (spec 002, slice 03, D03-4): the profiles whose
 * reach in the candidate is not a superset of their reach in the last confirmed generation.
 */
import { describe, test, expect } from 'bun:test';

import { narrowedProfiles, reachOf } from '../../services/core/mcp/render';
import type { McpRenderInput, McpRenderProfile, McpRenderTarget } from '../../services/core/mcp/types';

const target = (targetId: string): McpRenderTarget => ({ targetId, ip: '10.0.0.2', port: 80, path: '/mcp', auth: 'none', deploymentId: 'd', endpointId: 'e' });
const A = 'aaaaaaaaaa';
const B = 'bbbbbbbbbb';

function reach(profiles: McpRenderProfile[], targets: string[] = [A, B]) {
  const input: McpRenderInput = {
    generation: 1,
    frontCidrs: ['10.0.0.0/8'],
    adapter: { ip: '10.0.0.9', port: 9001 },
    limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 120 },
    targets: targets.map(target),
    profiles,
  };
  return reachOf(input);
}
const all = (targetId: string) => ({ targetId, tools: { kind: 'all' as const } });
const tools = (targetId: string, ...names: string[]) => ({ targetId, tools: { kind: 'tools' as const, names } });

describe('narrowedProfiles', () => {
  test('a withdrawn target narrows every profile that reached it', () => {
    const applied = reach([{ id: 'p', grants: [all(A), all(B)] }, { id: 'q', grants: [all(B)] }, { id: 'r', grants: [all(A)] }]);
    const candidate = reach([{ id: 'p', grants: [all(A), all(B)] }, { id: 'q', grants: [all(B)] }, { id: 'r', grants: [all(A)] }], [A]);
    expect(narrowedProfiles(applied, candidate)).toEqual(['p', 'q']);
  });

  test('a removed grant narrows its profile only', () => {
    const applied = reach([{ id: 'p', grants: [all(A), all(B)] }, { id: 'q', grants: [all(A)] }]);
    const candidate = reach([{ id: 'p', grants: [all(A)] }, { id: 'q', grants: [all(A)] }]);
    expect(narrowedProfiles(applied, candidate)).toEqual(['p']);
  });

  test('all → tools narrows; tools → all widens', () => {
    expect(narrowedProfiles(reach([{ id: 'p', grants: [all(A)] }]), reach([{ id: 'p', grants: [tools(A, 'search')] }]))).toEqual(['p']);
    expect(narrowedProfiles(reach([{ id: 'p', grants: [tools(A, 'search')] }]), reach([{ id: 'p', grants: [all(A)] }]))).toEqual([]);
  });

  test('a removed tool narrows; an added tool and an equal set do not', () => {
    const two = reach([{ id: 'p', grants: [tools(A, 'a', 'b')] }]);
    expect(narrowedProfiles(two, reach([{ id: 'p', grants: [tools(A, 'a')] }]))).toEqual(['p']);
    expect(narrowedProfiles(reach([{ id: 'p', grants: [tools(A, 'a')] }]), two)).toEqual([]);
    expect(narrowedProfiles(two, reach([{ id: 'p', grants: [tools(A, 'b', 'a')] }]))).toEqual([]);
  });

  test('a deleted profile that had reach is narrowed; one that had none is not', () => {
    const applied = reach([{ id: 'p', grants: [all(A)] }, { id: 'empty', grants: [] }]);
    expect(narrowedProfiles(applied, reach([]))).toEqual(['p']);
  });

  test('a new profile, a widening and an equal reach are not affected', () => {
    const applied = reach([{ id: 'p', grants: [all(A)] }]);
    expect(narrowedProfiles(applied, reach([{ id: 'p', grants: [all(A), all(B)] }, { id: 'new', grants: [all(A)] }]))).toEqual([]);
    expect(narrowedProfiles(applied, applied)).toEqual([]);
  });

  test('a grant naming a target that was never rendered is not part of the reach', () => {
    const applied = reach([{ id: 'p', grants: [all(A), all(B)] }], [A]);
    // B appears later: widening, not narrowing; and B disappearing again is not a narrowing either.
    expect(narrowedProfiles(applied, reach([{ id: 'p', grants: [all(A), all(B)] }], [A, B]))).toEqual([]);
    expect(narrowedProfiles(reach([{ id: 'p', grants: [all(A), all(B)] }], [A, B]), applied)).toEqual(['p']);
  });

  test('unknown applied state (first apply of a server lifetime) affects every profile the candidate holds', () => {
    expect(narrowedProfiles(undefined, reach([{ id: 'p', grants: [] }, { id: 'q', grants: [all(A)] }]))).toEqual(['p', 'q']);
  });
});
