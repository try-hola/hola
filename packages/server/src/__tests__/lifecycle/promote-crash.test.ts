/**
 * #672: a server that stops in the middle of a promote.
 *
 * The promote's deploy job is created before the active-release pointer moves
 * and completed once the promote is recorded. A crash in between leaves a
 * queued job still marked incomplete, which the next process runs: it undoes
 * what the promote had changed instead of deploying. Before, the job was
 * created last, and a crash after the pointer move left the record naming a
 * release no container was created from, with no job to reconcile it.
 *
 * The "crash" is a promote parked forever at one line with the deployment lock
 * held; the "restart" is a second set of services over the same data dir.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComposeHealthContainer } from '../../services/core/docker';
import {
  ControlledDocker,
  finalizedDraft,
  makeLifecycleSystem,
  installApp,
  waitForJob,
  waitUntil,
  type LifecycleSystem,
} from './harness';

describe("a crash between a promote's job creation and its pointer move or completion (#672)", () => {
  let dataRoot: string;
  let sys: LifecycleSystem;
  const versions = { '1.0.0': {}, '2.0.0': {} };

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-crash-gap-'));
    sys = makeLifecycleSystem(dataRoot, { versions });
  });
  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  /**
   * The "dead" process: from now on `method` never returns for this
   * deployment, so the promote stops there with the lock held, as a server
   * killed at that line would leave the data dir. Nothing of it runs again.
   */
  function crashAt(method: 'promoteRelease' | 'syncReleaseDisplayFields', deploymentId: string) {
    const svc = sys.deployments as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const original = svc[method].bind(sys.deployments);
    let reached = false;
    svc[method] = (...args: unknown[]) => {
      if (args[0] !== deploymentId) return original(...args);
      reached = true;
      return new Promise(() => undefined);
    };
    return () => reached;
  }

  /** "Restart" the server on the same data dir; Docker reports `containers` for the project. */
  async function restartWith(deploymentId: string, containers: ComposeHealthContainer[]) {
    const docker = new ControlledDocker();
    docker.healthByProject.set(`hola-${deploymentId}`, containers);
    const next = makeLifecycleSystem(dataRoot, { versions, docker });
    next.deployments.bootHealScheduler = (fn, ms) => {
      void fn;
      void ms;
      const t = setTimeout(() => {}, 1 << 30);
      clearTimeout(t);
      return t;
    };
    await next.deployments.warmUp();
    return next;
  }

  /** The active-release pointer as persisted. */
  async function pointer(on: LifecycleSystem, deploymentId: string): Promise<string | undefined> {
    return JSON.parse(await on.storage.readFileAsString(`deployments/${deploymentId}/metadata.json`)).currentReleaseId;
  }

  /** The one job the dead promote left for this deployment, run to its end by the new process. */
  async function promoteJob(on: LifecycleSystem, deploymentId: string, installJobId: string | undefined) {
    let jobs: Awaited<ReturnType<LifecycleSystem['jobs']['listJobs']>> = [];
    await waitUntil(async () => {
      jobs = (await on.jobs.listJobs({ deploymentId })).filter((j) => j.id !== installJobId);
      return jobs.length > 0;
    });
    expect(jobs).toHaveLength(1);
    return waitForJob(on.jobs, jobs[0].id);
  }

  it('after the pointer moved: the job undoes the promote instead of deploying, and the record names the running release', async () => {
    const installed = await installApp(sys, '1.0.0');
    const reached = crashAt('syncReleaseDisplayFields', installed.deploymentId);
    void sys.deployments.promote(installed.deploymentId, { draftId: await finalizedDraft(sys, '2.0.0') });
    await waitUntil(reached);
    const promotedTo = await pointer(sys, installed.deploymentId);
    expect(promotedTo).not.toBe(installed.releaseId); // the gap: the pointer moved, no job was released

    const next = await restartWith(installed.deploymentId, [
      { name: 'fixture', state: 'running', status: 'Up 1 hour', release: installed.releaseId },
    ]);
    const job = await promoteJob(next, installed.deploymentId, installed.jobId);
    expect(job.status).toBe('failed');
    expect(job.error).toMatch(/interrupted by a server restart before its deploy job was ready/);

    expect(await pointer(next, installed.deploymentId)).toBe(installed.releaseId);
    expect(await next.deployments.getDeployment(installed.deploymentId)).toMatchObject({
      version: '1.0.0',
      status: 'running',
    });
    const releases = await next.deployments.getReleases(installed.deploymentId);
    expect(releases.find((r) => r.id === promotedTo)?.status).toBe('failed');
    // Nothing was pulled or started for the release that never ran.
    expect(next.docker.composeCalls.filter((c) => c.command === 'pull' || c.command === 'up')).toEqual([]);
    // The runtime compose describes the release that is running.
    const raw = await next.storage.readFileAsString(`deployments/${installed.deploymentId}/runtime/docker-compose.yml`);
    expect(raw).toContain(`sh.hola.release: ${installed.releaseId}`);
  });

  it('before the pointer moved: the job fails and nothing changes', async () => {
    const installed = await installApp(sys, '1.0.0');
    const reached = crashAt('promoteRelease', installed.deploymentId);
    void sys.deployments.promote(installed.deploymentId, { draftId: await finalizedDraft(sys, '2.0.0') });
    await waitUntil(reached);

    const next = await restartWith(installed.deploymentId, [
      { name: 'fixture', state: 'running', status: 'Up 1 hour', release: installed.releaseId },
    ]);
    const job = await promoteJob(next, installed.deploymentId, installed.jobId);
    expect(job.status).toBe('failed');
    expect(job.error).toMatch(/before it switched releases; nothing changed/);
    expect(await pointer(next, installed.deploymentId)).toBe(installed.releaseId);
    expect(await next.deployments.getDeployment(installed.deploymentId)).toMatchObject({
      version: '1.0.0',
      status: 'running',
    });
    expect(next.docker.composeCalls.filter((c) => c.command === 'pull' || c.command === 'up')).toEqual([]);
  });

  it('a promote that finished recording itself deploys as before', async () => {
    const installed = await installApp(sys, '1.0.0');
    const promoted = await sys.deployments.promote(installed.deploymentId, {
      draftId: await finalizedDraft(sys, '2.0.0'),
    });
    expect((await waitForJob(sys.jobs, promoted.jobId!)).status).toBe('completed');
    expect(await sys.deployments.getDeployment(installed.deploymentId)).toMatchObject({
      version: '2.0.0',
      status: 'running',
    });
    expect(await pointer(sys, installed.deploymentId)).toBe(promoted.releaseId);
  });
});
