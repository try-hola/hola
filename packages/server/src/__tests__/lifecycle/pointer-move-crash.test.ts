/**
 * #792: a server that stops in the middle of a rollback, or of a promote made
 * with `autoStart: false`.
 *
 * #672 gave promote a deploy job created before the pointer moves, completed
 * once the promote is recorded. A rollback used to move the pointer (and prune
 * MCP consents) before creating its job, and a no-autostart promote creates no
 * job at all, so a crash in between left the record naming a release no
 * container was created from, with nothing to reconcile it. Now a rollback's
 * job is created first and marked incomplete the same way, and a no-autostart
 * promote writes the same payload as an intent record that startup settles.
 *
 * The "crash" is an operation parked forever at one line with its locks held;
 * the "restart" is a second set of services over the same data dir.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  crashAt,
  finalizedDraft,
  installApp,
  makeLifecycleSystem,
  persistedPointer,
  restartWith,
  waitForJob,
  waitUntil,
  type LifecycleSystem,
} from './harness';

describe('a crash part-way through a rollback or a no-autostart promote (#792)', () => {
  let dataRoot: string;
  let sys: LifecycleSystem;
  const versions = { '1.0.0': {}, '2.0.0': {} };

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-crash-792-'));
    sys = makeLifecycleSystem(dataRoot, { versions });
  });
  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  /** Install 1.0.0, then promote to 2.0.0 and let it run: the starting point of every rollback below. */
  async function upgraded() {
    const installed = await installApp(sys, '1.0.0');
    const promoted = await sys.deployments.promote(installed.deploymentId, {
      draftId: await finalizedDraft(sys, '2.0.0'),
    });
    expect((await waitForJob(sys.jobs, promoted.jobId!)).status).toBe('completed');
    const known = new Set((await sys.jobs.listJobs({ deploymentId: installed.deploymentId })).map((j) => j.id));
    return { deploymentId: installed.deploymentId, v1: installed.releaseId, v2: promoted.releaseId, known };
  }

  /** The one job the dead operation left for this deployment, run to its end by the new process. */
  async function leftJob(on: LifecycleSystem, deploymentId: string, known: Set<string>) {
    let jobs: Awaited<ReturnType<LifecycleSystem['jobs']['listJobs']>> = [];
    await waitUntil(async () => {
      jobs = (await on.jobs.listJobs({ deploymentId })).filter((j) => !known.has(j.id));
      return jobs.length > 0;
    });
    expect(jobs).toHaveLength(1);
    return waitForJob(on.jobs, jobs[0].id);
  }

  async function record(on: LifecycleSystem, deploymentId: string) {
    return JSON.parse(await on.storage.readFileAsString(`deployments/${deploymentId}/metadata.json`)) as {
      currentReleaseId?: string;
      previousReleaseId?: string;
    };
  }

  describe('rollback', () => {
    it('after the pointer moved: the job undoes the rollback instead of running it', async () => {
      const { deploymentId, v1, v2, known } = await upgraded();
      expect((await record(sys, deploymentId)).previousReleaseId).toBe(v1);
      const reached = crashAt(sys, 'syncReleaseDisplayFields', deploymentId);
      void sys.deployments.rollback(deploymentId, {});
      await waitUntil(reached);
      expect(await persistedPointer(sys, deploymentId)).toBe(v1); // the gap: the pointer moved

      const next = await restartWith(dataRoot, versions, deploymentId, [
        { name: 'fixture', state: 'running', status: 'Up 1 hour', release: v2 },
      ]);
      const job = await leftJob(next, deploymentId, known);
      expect(job.status).toBe('failed');
      expect(job.error).toMatch(/rollback to release .* was interrupted by a server restart before its job was ready/);

      // The pointer AND the rollback pointer are as before the rollback.
      expect(await record(next, deploymentId)).toMatchObject({ currentReleaseId: v2, previousReleaseId: v1 });
      expect(await next.deployments.getDeployment(deploymentId)).toMatchObject({ version: '2.0.0', status: 'running' });
      // The release rolled back to ran before; it is not marked as one that failed.
      const releases = await next.deployments.getReleases(deploymentId);
      expect(releases.find((r) => r.id === v1)?.status).not.toBe('failed');
      expect(next.docker.composeCalls.filter((c) => c.command === 'pull' || c.command === 'up')).toEqual([]);
      const raw = await next.storage.readFileAsString(`deployments/${deploymentId}/runtime/docker-compose.yml`);
      expect(raw).toContain(`sh.hola.release: ${v2}`);
    });

    it('before the pointer moved: the job fails and nothing changes', async () => {
      const { deploymentId, v1, v2, known } = await upgraded();
      const reached = crashAt(sys, 'promoteRelease', deploymentId);
      void sys.deployments.rollback(deploymentId, {});
      await waitUntil(reached);

      const next = await restartWith(dataRoot, versions, deploymentId, [
        { name: 'fixture', state: 'running', status: 'Up 1 hour', release: v2 },
      ]);
      const job = await leftJob(next, deploymentId, known);
      expect(job.status).toBe('failed');
      expect(job.error).toMatch(/rollback to release .* before it switched releases; nothing changed/);
      expect(await record(next, deploymentId)).toMatchObject({ currentReleaseId: v2, previousReleaseId: v1 });
      expect(await next.deployments.getDeployment(deploymentId)).toMatchObject({ version: '2.0.0', status: 'running' });
      expect(next.docker.composeCalls.filter((c) => c.command === 'pull' || c.command === 'up')).toEqual([]);
    });

    it('a rollback that finished recording itself runs as before', async () => {
      const { deploymentId, v1 } = await upgraded();
      const finals: Array<{ id: string; payload: Record<string, unknown> }> = [];
      const replace = sys.jobs.replacePendingPayload.bind(sys.jobs);
      sys.jobs.replacePendingPayload = async (id, payload) => {
        finals.push({ id, payload });
        return replace(id, payload);
      };
      const rb = await sys.deployments.rollback(deploymentId, {});
      expect((await waitForJob(sys.jobs, rb.jobId)).status).toBe('completed');
      expect(await persistedPointer(sys, deploymentId)).toBe(v1);
      expect(await sys.deployments.getDeployment(deploymentId)).toMatchObject({ version: '1.0.0', status: 'running' });
      // Its job was given a final payload without the marker or what an interrupted rollback would restore.
      expect(finals.map((f) => f.id)).toEqual([rb.jobId]);
      expect(finals[0]!.payload).toMatchObject({ action: 'rollback', targetReleaseId: v1 });
      expect(finals[0]!.payload).not.toHaveProperty('pointerMoveIncomplete');
      expect(finals[0]!.payload).not.toHaveProperty('revertGrants');
    });
  });

  describe('promote with autoStart: false', () => {
    it('after the pointer moved: startup puts the record back, and no job is created', async () => {
      const installed = await installApp(sys, '1.0.0');
      const reached = crashAt(sys, 'syncReleaseDisplayFields', installed.deploymentId);
      void sys.deployments.promote(installed.deploymentId, {
        draftId: await finalizedDraft(sys, '2.0.0'),
        options: { autoStart: false },
      });
      await waitUntil(reached);
      const promotedTo = await persistedPointer(sys, installed.deploymentId);
      expect(promotedTo).not.toBe(installed.releaseId); // the gap: the pointer moved, nothing records it

      const next = await restartWith(dataRoot, versions, installed.deploymentId, [
        { name: 'fixture', state: 'running', status: 'Up 1 hour', release: installed.releaseId },
      ]);
      expect(await persistedPointer(next, installed.deploymentId)).toBe(installed.releaseId);
      expect(await next.deployments.getDeployment(installed.deploymentId)).toMatchObject({
        version: '1.0.0',
        status: 'running',
      });
      const releases = await next.deployments.getReleases(installed.deploymentId);
      expect(releases.find((r) => r.id === promotedTo)?.status).toBe('failed');
      expect((await next.jobs.listJobs({ deploymentId: installed.deploymentId })).map((j) => j.id)).toEqual([
        installed.jobId!,
      ]);
      const logged = next.logging.recentLogs({ kind: 'deployment', id: installed.deploymentId }).map((l) => l.message);
      expect(
        logged.some((m) => /upgrade to release .* was interrupted by a server restart before it was recorded/.test(m)),
      ).toBe(true);
      expect(await next.storage.fileExists(`deployments/${installed.deploymentId}/pointer-move-intent.json`)).toBe(
        false,
      );
      expect(next.docker.composeCalls.filter((c) => c.command === 'pull' || c.command === 'up')).toEqual([]);
    });

    it('before the pointer moved: startup reports that nothing changed', async () => {
      const installed = await installApp(sys, '1.0.0');
      const reached = crashAt(sys, 'promoteRelease', installed.deploymentId);
      void sys.deployments.promote(installed.deploymentId, {
        draftId: await finalizedDraft(sys, '2.0.0'),
        options: { autoStart: false },
      });
      await waitUntil(reached);

      const next = await restartWith(dataRoot, versions, installed.deploymentId, [
        { name: 'fixture', state: 'running', status: 'Up 1 hour', release: installed.releaseId },
      ]);
      expect(await persistedPointer(next, installed.deploymentId)).toBe(installed.releaseId);
      const logged = next.logging.recentLogs({ kind: 'deployment', id: installed.deploymentId }).map((l) => l.message);
      expect(logged.some((m) => /before it switched releases; nothing changed/.test(m))).toBe(true);
      expect(await next.storage.fileExists(`deployments/${installed.deploymentId}/pointer-move-intent.json`)).toBe(
        false,
      );
    });

    it('a no-autostart promote that finished leaves no intent record, and a restart keeps it', async () => {
      const installed = await installApp(sys, '1.0.0');
      const promoted = await sys.deployments.promote(installed.deploymentId, {
        draftId: await finalizedDraft(sys, '2.0.0'),
        options: { autoStart: false },
      });
      expect(promoted.jobId).toBeUndefined();
      expect(await sys.storage.fileExists(`deployments/${installed.deploymentId}/pointer-move-intent.json`)).toBe(
        false,
      );
      const next = await restartWith(dataRoot, versions, installed.deploymentId, [
        { name: 'fixture', state: 'running', status: 'Up 1 hour', release: installed.releaseId },
      ]);
      expect(await persistedPointer(next, installed.deploymentId)).toBe(promoted.releaseId);
    });
  });
});
