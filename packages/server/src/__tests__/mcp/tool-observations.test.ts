/**
 * The tool observations (spec 002, slice 05, D05-7): what the latest operator listing saw per target, the
 * coverage over the active targets, the 64-character warning, and the all-tools review. An observation
 * never changes a grant (O10).
 */
import { describe, expect, test } from 'bun:test';

import { MockMcpFileStore } from '../../services/core/mcp/files';
import { MockMcpAccessService } from '../../services/core/mcp/access';
import { MockMcpToolObservations, RealMcpToolObservations } from '../../services/core/mcp/tool-observations';
import { mcpPaths } from '../../services/core/mcp/types';

const A = 'abcdefghij';
const B = 'bcdefghijk';
const paths = mcpPaths('/data');
const at = (n: number) => `2026-12-19T10:00:0${n}.000Z`;

function stores() {
  const files = new MockMcpFileStore();
  const real = () => new RealMcpToolObservations(files, paths);
  return { files, real };
}

for (const [label, make] of [
  ['Real', () => stores().real()],
  ['Mock', () => new MockMcpToolObservations()],
] as const) {
  describe(`${label} observation store`, () => {
    test('the latest complete listing wins per target; another target is untouched', async () => {
      const o = make();
      await o.record({
        generation: 1,
        observedAt: at(0),
        targets: [
          { targetId: A, names: ['a', 'b'] },
          { targetId: B, names: ['x'] },
        ],
      });
      await o.record({
        generation: 2,
        observedAt: at(1),
        profile: 'dev',
        targets: [{ targetId: A, names: ['c'], complete: true }],
      });
      const targets = o.observations().targets;
      expect(targets.find((t) => t.targetId === A)).toMatchObject({
        names: ['c'],
        generation: 2,
        profile: 'dev',
        observedAt: at(1),
      });
      expect(targets.find((t) => t.targetId === B)).toMatchObject({ names: ['x'], generation: 1 });
    });

    test('a narrower view removes a name its profile holds by exact grant and did not see; nothing outside the grant (#763)', async () => {
      const o = make();
      await o.record({
        generation: 1,
        observedAt: at(0),
        profile: 'ops',
        targets: [{ targetId: A, names: ['search', 'delete', 'purge'], complete: true }],
      });
      // dev holds ['search', 'delete'] on A and now sees only `search`: the app dropped `delete`.
      await o.record({
        generation: 2,
        observedAt: at(1),
        profile: 'dev',
        targets: [{ targetId: A, names: ['search'], granted: ['search', 'delete'] }],
      });
      expect(o.observations().targets[0]).toMatchObject({ names: ['search', 'purge'], profile: 'ops' });
      // Without a grant list a narrower view still only adds (the earlier behaviour).
      await o.record({
        generation: 3,
        observedAt: at(2),
        profile: 'dev',
        targets: [{ targetId: A, names: ['search'] }],
      });
      expect(o.observations().targets[0]!.names).toEqual(['search', 'purge']);
    });

    test('coverage over active targets is not-observed, partial or complete', async () => {
      const o = make();
      expect(o.summary([A, B]).observed).toBe('not-observed');
      expect(o.summary([]).observed).toBe('not-observed');
      await o.record({ generation: 1, observedAt: at(0), targets: [{ targetId: A, names: ['a'] }] });
      expect(o.summary([A, B], 1).observed).toBe('partial');
      await o.record({ generation: 1, observedAt: at(1), targets: [{ targetId: B, names: ['b'] }] });
      expect(o.summary([A, B], 1)).toMatchObject({ observed: 'complete', lastListingAt: at(1) });
      expect(o.summary([A], 1).observed).toBe('complete');
    });

    test('longNames counts names whose public form (<targetId>_<name>) is over 64 characters', async () => {
      const o = make();
      const fits = 'n'.repeat(64 - A.length - 1);
      await o.record({
        generation: 1,
        observedAt: at(0),
        targets: [{ targetId: A, names: [fits, `${fits}x`, 'short'] }],
      });
      expect(o.summary([A], 1).longNames).toBe(1);
      expect(o.summary([A], 1).perTarget[A]).toMatchObject({ count: 3, longNames: 1, listed: true, observedAt: at(0) });
    });

    test('listed is false after a newer generation, until the target is listed again', async () => {
      const o = make();
      await o.record({ generation: 1, observedAt: at(0), targets: [{ targetId: A, names: ['a'] }] });
      expect(o.summary([A], 2).perTarget[A]!.listed).toBe(false);
      expect(o.summary([A], 2).observed).toBe('not-observed');
      await o.record({ generation: 2, observedAt: at(1), targets: [{ targetId: A, names: ['a'] }] });
      expect(o.summary([A], 2).perTarget[A]!.listed).toBe(true);
    });

    test('a retired target id is dropped, with its reviews', async () => {
      const o = make();
      await o.record({
        generation: 1,
        observedAt: at(0),
        targets: [
          { targetId: A, names: ['a'] },
          { targetId: B, names: ['b'] },
        ],
      });
      await o.acknowledge('dev', [{ targetId: B, acknowledgedAt: at(1) }]);
      await o.retire(new Set([A]));
      expect(o.observations().targets.map((t) => t.targetId)).toEqual([A]);
      expect(o.observations().reviews).toEqual([]);
    });

    test('an all-tools review lists the names added since the acknowledgement; re-acknowledging snapshots again', async () => {
      const o = make();
      await o.record({ generation: 1, observedAt: at(0), targets: [{ targetId: A, names: ['a', 'b'] }] });
      await o.acknowledge('dev', [{ targetId: A, acknowledgedAt: at(1), acknowledgedBy: 'Admin' }]);
      expect(o.observations().reviews).toEqual([
        { profile: 'dev', targetId: A, acknowledgedAt: at(1), acknowledgedBy: 'Admin', added: [] },
      ]);
      expect(o.summary([A], 1).reviewsPending).toBe(0);
      await o.record({ generation: 2, observedAt: at(2), targets: [{ targetId: A, names: ['a', 'b', 'c', 'd'] }] });
      expect(o.observations().reviews[0]!.added).toEqual(['c', 'd']);
      expect(o.summary([A], 2).reviewsPending).toBe(1);
      await o.acknowledge('dev', [{ targetId: A, acknowledgedAt: at(3) }]);
      expect(o.observations().reviews[0]).toMatchObject({ acknowledgedAt: at(3), added: [] });
      expect(o.observations().reviews[0]).not.toHaveProperty('acknowledgedBy');
    });

    test('overlapping changes are applied one after another, none lost', async () => {
      const o = make();
      await o.record({
        generation: 1,
        observedAt: at(0),
        targets: [
          { targetId: A, names: ['a'] },
          { targetId: B, names: ['b'] },
        ],
      });
      await Promise.all([
        o.acknowledge('dev', [{ targetId: A, acknowledgedAt: at(1) }]),
        o.retire(new Set([A])),
        o.record({ generation: 2, observedAt: at(2), targets: [{ targetId: A, names: ['a', 'c'] }] }),
      ]);
      expect(o.observations().targets.map((t) => t.targetId)).toEqual([A]);
      expect(o.observations().reviews).toEqual([{ profile: 'dev', targetId: A, acknowledgedAt: at(1), added: ['c'] }]);
    });

    test('only a complete view replaces a target’s names; a narrower one adds to them', async () => {
      const o = make();
      await o.record({
        generation: 1,
        profile: 'ops',
        observedAt: at(0),
        targets: [{ targetId: A, names: ['a', 'b'], complete: true }],
      });
      await o.record({
        generation: 2,
        profile: 'dev',
        observedAt: at(1),
        targets: [{ targetId: A, names: ['a', 'c'] }],
      });
      expect(o.observations().targets[0]).toEqual({
        targetId: A,
        names: ['a', 'b', 'c'],
        observedAt: at(1),
        profile: 'ops',
        generation: 2,
      });
      await o.record({
        generation: 3,
        profile: 'ops',
        observedAt: at(2),
        targets: [{ targetId: A, names: ['c'], complete: true }],
      });
      expect(o.observations().targets[0]).toEqual({
        targetId: A,
        names: ['c'],
        observedAt: at(2),
        profile: 'ops',
        generation: 3,
      });
    });

    test('forget drops the reviews of a profile, all of them or those outside the kept targets', async () => {
      const o = make();
      await o.acknowledge('dev', [
        { targetId: A, acknowledgedAt: at(0) },
        { targetId: B, acknowledgedAt: at(0) },
      ]);
      await o.forget('dev', new Set([A]));
      expect(o.observations().reviews.map((r) => r.targetId)).toEqual([A]);
      await o.forget('dev');
      expect(o.observations().reviews).toEqual([]);
    });

    test('an acknowledgement before any listing has an empty baseline: everything listed later is added', async () => {
      const o = make();
      await o.acknowledge('dev', [{ targetId: A, acknowledgedAt: at(0) }]);
      await o.record({ generation: 1, observedAt: at(1), targets: [{ targetId: A, names: ['a'] }] });
      expect(o.observations().reviews[0]!.added).toEqual(['a']);
    });

    test('an exact grant is never changed by an observation', async () => {
      const access = new MockMcpAccessService();
      await access.createProfile({ id: 'dev', name: 'Dev' });
      await access.setGrants('dev', [
        { deploymentId: 'd', endpointId: 'e', targetId: A, tools: { kind: 'tools', names: ['a'] } },
      ]);
      const before = JSON.stringify(await access.listProfiles());
      const o = make();
      await o.record({ generation: 1, observedAt: at(0), targets: [{ targetId: A, names: ['a', 'b', 'c'] }] });
      expect(JSON.stringify(await access.listProfiles())).toBe(before);
    });
  });
}

describe('RealMcpToolObservations persistence', () => {
  test('survives a restart; the file is private and holds names, never a credential', async () => {
    const { files, real } = stores();
    const o = real();
    await o.record({ generation: 3, observedAt: at(0), profile: 'dev', targets: [{ targetId: A, names: ['a'] }] });
    await o.acknowledge('dev', [{ targetId: A, acknowledgedAt: at(1), acknowledgedBy: 'Admin' }]);
    const file = files.files.get(paths.toolObservations)!;
    expect(file.mode).toBe(0o600);
    expect(JSON.parse(file.content)).toMatchObject({
      version: 1,
      targets: { [A]: { names: ['a'], generation: 3, profile: 'dev' } },
      reviews: { dev: { [A]: { names: ['a'], acknowledgedBy: 'Admin' } } },
    });
    const reopened = real();
    await reopened.load();
    expect(reopened.observations().targets[0]).toMatchObject({ targetId: A, names: ['a'] });
    expect(reopened.observations().reviews[0]).toMatchObject({ profile: 'dev', targetId: A, added: [] });
  });

  test('an unreadable or unrecognized file reads as no observations and never throws', async () => {
    for (const content of ['not json', '{"version":2}', '{"version":1,"targets":{"BAD ID":{"names":["a"]}}}', '[]']) {
      const { files, real } = stores();
      files.files.set(paths.toolObservations, { content, gid: undefined, mode: 0o600 });
      const o = real();
      await o.load();
      expect(o.observations()).toEqual({ targets: [], reviews: [] });
    }
  });

  test('a failed write is reported to the caller and leaves the in-memory state as it was', async () => {
    const { files, real } = stores();
    const o = real();
    await o.record({ generation: 1, observedAt: at(0), targets: [{ targetId: A, names: ['a'] }] });
    files.failWrites = () => true;
    await expect(
      o.record({ generation: 2, observedAt: at(1), targets: [{ targetId: A, names: ['z'] }] }),
    ).rejects.toThrow();
    expect(o.observations().targets[0]!.names).toEqual(['a']);
  });

  test('the store keeps at most 2,000 names per target and 200 targets', async () => {
    const { real } = stores();
    const o = real();
    await o.record({
      generation: 1,
      observedAt: at(0),
      targets: [{ targetId: A, names: Array.from({ length: 2500 }, (_, i) => `t${i}`) }],
    });
    expect(o.observations().targets[0]!.names).toHaveLength(2000);
  });
});
