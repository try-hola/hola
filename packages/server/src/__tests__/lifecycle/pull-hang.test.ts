/**
 * #573, reproduced without Docker: a deploy job stuck at "Pulling compose
 * images" when the pull fails on a full disk.
 *
 * Two layers, each with a stand-in for the part of the host a unit test cannot
 * have:
 *
 * 1. The pull itself. A fake `docker` on PATH does what the observed pull did:
 *    it writes the `no space left on device` error, exits 1, and leaves a
 *    background process holding the inherited stdout/stderr pipes. A caller
 *    that settles on the pipes closing (`execFile`) waits as long as that
 *    process lives; `composePull` must return the failure promptly.
 * 2. A pull that never returns at all (the cause not yet reproduced on a real
 *    daemon). The job's deadline must fail the job, free its concurrency slot
 *    for another deployment, and leave the record saying `error` instead of
 *    `installing`.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RealDockerService } from '../../services/core/docker';
import { ControlledDocker, finalizedDraft, makeLifecycleSystem, waitForJob, waitUntil } from './harness';

describe('a compose pull that fails on a full disk (#573)', () => {
  let root: string;
  const prevPath = process.env.PATH;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'hola-pull-hang-'));
  });
  afterEach(async () => {
    process.env.PATH = prevPath;
    await rm(root, { recursive: true, force: true });
  });

  it('returns the failure promptly even though a grandchild still holds the output pipes', async () => {
    const project = join(root, 'runtime');
    const bin = join(root, 'bin');
    await mkdir(project, { recursive: true });
    await mkdir(bin, { recursive: true });
    await writeFile(join(project, 'docker-compose.yml'), 'services:\n  app:\n    image: busybox:1.36\n');
    // The background `sleep` inherits stdout/stderr and outlives the pull by 30 s.
    await writeFile(
      join(bin, 'docker'),
      '#!/bin/sh\n' +
        'echo "failed to extract layer (sha256:17848a0b) to overlayfs: write /var/lib/containerd/x: no space left on device" >&2\n' +
        '(sleep 30 &)\n' +
        'exit 1\n',
    );
    await chmod(join(bin, 'docker'), 0o755);
    process.env.PATH = `${bin}:${prevPath ?? ''}`;

    const started = Date.now();
    const r = await new RealDockerService().composePull(project, 'hola-pull-hang');
    expect(r.success).toBe(false);
    expect(r.output).toContain('no space left on device');
    expect(r.output).toContain('exited with 1');
    // Settled on the child's exit plus the bounded drain, not on the grandchild.
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 20_000);
});

describe('a deploy job whose pull never returns (#573)', () => {
  let dataRoot: string;
  const prevConcurrency = process.env.HOLA_JOBS_CONCURRENCY;
  const prevDeadline = process.env.HOLA_JOB_DEADLINE_MS;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-pull-deadline-'));
    process.env.HOLA_JOBS_CONCURRENCY = '1'; // one slot: a stuck job would block every other deployment
    delete process.env.HOLA_JOB_DEADLINE_MS;
  });
  afterEach(async () => {
    if (prevConcurrency === undefined) delete process.env.HOLA_JOBS_CONCURRENCY;
    else process.env.HOLA_JOBS_CONCURRENCY = prevConcurrency;
    if (prevDeadline === undefined) delete process.env.HOLA_JOB_DEADLINE_MS;
    else process.env.HOLA_JOB_DEADLINE_MS = prevDeadline;
    await rm(dataRoot, { recursive: true, force: true });
  });

  it('fails the job at its deadline, marks the install failed, and frees the slot for another app', async () => {
    const docker = new ControlledDocker();
    const sys = makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {} }, docker });
    // The deadline timers are captured and fired by the test: nothing waits two hours.
    const deadlines: Array<() => void> = [];
    sys.jobs.deadlineScheduler = (fn) => {
      deadlines.push(fn);
      return setTimeout(() => undefined, 1 << 30);
    };
    let stuckProject: string | undefined;
    let pulled = 0;
    docker.composePull = async (projectPath: string, projectName: string) => {
      docker.composeCalls.push({ command: 'pull', projectPath, projectName });
      pulled += 1;
      if (stuckProject === undefined) stuckProject = projectName;
      if (projectName === stuckProject) return new Promise<never>(() => undefined);
      return { success: true, output: 'pulled' };
    };

    const stuck = await sys.deployments.createFromDraft({
      draftId: await finalizedDraft(sys, '1.0.0', { appId: 'immich' }),
      name: 'immich',
    });
    await waitUntil(() => pulled === 1);
    const other = await sys.deployments.createFromDraft({
      draftId: await finalizedDraft(sys, '1.0.0', { appId: 'postiz' }),
      name: 'postiz',
    });
    // One slot, held by the stuck pull: the other install waits.
    await new Promise((r) => setTimeout(r, 50));
    expect((await sys.jobs.getJob(other.jobId!))?.status).toBe('queued');
    expect((await sys.deployments.getDeployment(stuck.deploymentId)).status).toBe('installing');

    expect(deadlines).toHaveLength(1);
    deadlines[0]();
    const failed = await waitForJob(sys.jobs, stuck.jobId!);
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatch(/deadline/);

    // The slot is free: the other app installs.
    expect((await waitForJob(sys.jobs, other.jobId!)).status).toBe('completed');
    // And the stuck install no longer claims to be installing.
    await waitUntil(async () => (await sys.deployments.getDeployment(stuck.deploymentId)).status === 'error');
    const lines = sys.logging.recentLogs({ kind: 'deployment', id: stuck.deploymentId }).map((l) => l.message);
    expect(lines.some((l) => l.includes('exceeded its deadline'))).toBe(true);
  });
});
