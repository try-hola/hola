/**
 * hola#789: a deployment whose containers exited outside Hola (`docker kill`,
 * `docker stop`: Docker does not restart a container it considers manually
 * stopped under `unless-stopped`) must not go on reading as `running`. The
 * recorded status follows the containers on the next detail read and on every
 * reconcile pass.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideObservedStatus } from '../../services/core/startup-reconcile';
import type { ComposeHealthContainer } from '../../services/core/docker';
import { OBSERVED_STATUS_TTL_MS } from '../../services/core/deployment';
import { ControlledDocker, deferred, installApp, makeLifecycleSystem, waitForJob } from './harness';

const running: ComposeHealthContainer = { name: 'web', state: 'running', status: 'Up 2 minutes' };
const killed: ComposeHealthContainer = {
  name: 'web',
  state: 'exited',
  status: 'Exited (137) 1 minute ago',
  exitCode: 137,
};
const oneShot: ComposeHealthContainer = {
  name: 'migrate',
  state: 'exited',
  status: 'Exited (0) 1 hour ago',
  exitCode: 0,
};

describe('decideObservedStatus (pure)', () => {
  it('a running record with nothing up becomes stopped, naming what exited and how to start it', () => {
    const d = decideObservedStatus('app-1', 'running', { kind: 'containers', containers: [killed, oneShot] });
    expect(d).toMatchObject({ status: 'stopped', lifecycleState: 'stopped' });
    expect(d?.reason).toContain('web (exit 137)');
    expect(d?.reason).toContain('`hola start app-1`');
    const gone = decideObservedStatus('app-1', 'running', { kind: 'containers', containers: [] });
    expect(gone).toMatchObject({ status: 'stopped' });
    expect(gone?.reason).toContain('no containers');
  });

  it('stands when anything is up, when Docker cannot be asked, and for any other status', () => {
    expect(
      decideObservedStatus('a', 'running', { kind: 'containers', containers: [running, oneShot] }),
    ).toBeUndefined();
    expect(
      decideObservedStatus('a', 'running', {
        kind: 'containers',
        containers: [{ name: 'web', state: 'restarting', status: 'Restarting (1) 2 seconds ago' }],
      }),
    ).toBeUndefined();
    expect(decideObservedStatus('a', 'running', { kind: 'unreachable', error: 'x' })).toBeUndefined();
    expect(decideObservedStatus('a', 'error', { kind: 'containers', containers: [killed] })).toBeUndefined();
    expect(decideObservedStatus('a', 'stopped', { kind: 'containers', containers: [killed] })).toBeUndefined();
  });
});

describe('a deployment whose containers exited outside Hola', () => {
  let dataRoot: string;
  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-observed-status-'));
  });
  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  async function setup() {
    const docker = new ControlledDocker();
    const sys = makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {} }, docker });
    const { deploymentId } = await installApp(sys, '1.0.0');
    expect((await sys.deployments.getDeployment(deploymentId)).status).toBe('running');
    return { docker, sys, deploymentId };
  }

  it('reads as stopped on the next detail read, persisted, with a deployment-log line', async () => {
    const { docker, sys, deploymentId } = await setup();
    docker.healthByProject.set(`hola-${deploymentId}`, [killed]);

    expect((await sys.deployments.getObservedDeployment(deploymentId)).status).toBe('stopped');
    const listed = await sys.deployments.listDeployments({});
    expect(listed.items.find((d) => d.id === deploymentId)?.status).toBe('stopped');
    const record = JSON.parse(await sys.storage.readFileAsString(`deployments/${deploymentId}/metadata.json`)) as {
      status: string;
    };
    expect(record.status).toBe('stopped');
    const lines = sys.logging.recentLogs({ kind: 'deployment', id: deploymentId }).map((l) => JSON.stringify(l));
    expect(lines.some((l) => l.includes(`hola start ${deploymentId}`))).toBe(true);
  });

  it('leaves internal reads alone: getDeployment never asks Docker', async () => {
    const { docker, sys, deploymentId } = await setup();
    docker.healthByProject.set(`hola-${deploymentId}`, [killed]);
    expect((await sys.deployments.getDeployment(deploymentId)).status).toBe('running');
    expect((await sys.deployments.getObservedDeployment(deploymentId)).status).toBe('stopped');
  });

  it('reads as stopped after one reconcile pass, without any detail read', async () => {
    const { docker, sys, deploymentId } = await setup();
    docker.healthByProject.set(`hola-${deploymentId}`, [killed]);

    await sys.deployments.requestMcpReconcile();
    const listed = await sys.deployments.listDeployments({});
    expect(listed.items.find((d) => d.id === deploymentId)?.status).toBe('stopped');
  });

  it('keeps running while a container is up, and when Docker cannot be asked', async () => {
    const { docker, sys, deploymentId } = await setup();
    const clock = observedClock(sys);
    docker.healthByProject.set(`hola-${deploymentId}`, [running, oneShot]);
    expect((await sys.deployments.getObservedDeployment(deploymentId)).status).toBe('running');
    clock.t += OBSERVED_STATUS_TTL_MS; // past the window, so the next read asks Docker (#895)
    docker.healthByProject.set(`hola-${deploymentId}`, [killed]);
    docker.failHealthChecks = true;
    expect((await sys.deployments.getObservedDeployment(deploymentId)).status).toBe('running');
  });

  it('leaves a deployment a job is moving to the job', async () => {
    const { docker, sys, deploymentId } = await setup();
    docker.healthByProject.set(`hola-${deploymentId}`, [killed]);
    const gate = deferred<void>();
    const held = sys.jobs.runExclusive(deploymentId, () => gate.promise);
    expect((await sys.deployments.getObservedDeployment(deploymentId)).status).toBe('running');
    gate.resolve();
    await held;
  });
});

/** Drive the observed-status window's clock (#895). */
function observedClock(sys: ReturnType<typeof makeLifecycleSystem>) {
  const c = { t: Date.now() };
  (sys.deployments as unknown as { observedStatusNow: () => number }).observedStatusNow = () => c.t;
  return c;
}

/** Count (and optionally hold) `composeHealth` calls. */
function countHealth(docker: ControlledDocker) {
  const original = docker.composeHealth.bind(docker);
  const counter = { calls: 0, gate: undefined as Promise<void> | undefined };
  docker.composeHealth = async (project: string) => {
    counter.calls++;
    if (counter.gate) await counter.gate;
    return original(project);
  };
  return counter;
}

// #895: the detail page polls the observed read, and each refresh is a
// `docker compose` call. It runs at most once per window per deployment.
describe('the observed-status check is rate-limited per deployment', () => {
  let dataRoot: string;
  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-observed-window-'));
  });
  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  async function setup() {
    const docker = new ControlledDocker();
    const sys = makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {} }, docker });
    const { deploymentId } = await installApp(sys, '1.0.0');
    const clock = observedClock(sys);
    const health = countHealth(docker);
    return { docker, sys, deploymentId, clock, health };
  }

  it('two reads within the window ask Docker once; after it, again', async () => {
    const { docker, sys, deploymentId, clock, health } = await setup();
    expect((await sys.deployments.getObservedDeployment(deploymentId)).status).toBe('running');
    expect(health.calls).toBe(1);
    clock.t += OBSERVED_STATUS_TTL_MS - 1;
    docker.healthByProject.set(`hola-${deploymentId}`, [killed]);
    expect((await sys.deployments.getObservedDeployment(deploymentId)).status).toBe('running');
    expect(health.calls).toBe(1);
    clock.t += 1;
    expect((await sys.deployments.getObservedDeployment(deploymentId)).status).toBe('stopped');
    expect(health.calls).toBe(2);
  });

  it('concurrent reads share one check', async () => {
    const { docker, sys, deploymentId, health } = await setup();
    docker.healthByProject.set(`hola-${deploymentId}`, [killed]);
    const gate = deferred<void>();
    health.gate = gate.promise;
    const reads = Array.from({ length: 5 }, () => sys.deployments.getObservedDeployment(deploymentId));
    await new Promise((r) => setTimeout(r, 5));
    expect(health.calls).toBe(1);
    gate.resolve();
    expect((await Promise.all(reads)).map((d) => d.status)).toEqual(Array(5).fill('stopped'));
    expect(health.calls).toBe(1);
  });

  it('a lifecycle job ending ends the window: the next read follows the containers at once', async () => {
    const { docker, sys, deploymentId, health } = await setup();
    expect((await sys.deployments.getObservedDeployment(deploymentId)).status).toBe('running');
    expect(health.calls).toBe(1);
    const { jobId } = await sys.deployments.executeAction(deploymentId, { action: 'restart' });
    await waitForJob(sys.jobs, jobId!);
    health.calls = 0; // the restart's own health wait asks Docker too
    // The clock has not moved: only the job can have ended the window.
    docker.healthByProject.set(`hola-${deploymentId}`, [killed]);
    expect((await sys.deployments.getObservedDeployment(deploymentId)).status).toBe('stopped');
    expect(health.calls).toBe(1);
  });

  it('a job ends the window even when it leaves the record exactly as it was', async () => {
    const { docker, sys, deploymentId, health } = await setup();
    const before = await sys.deployments.getObservedDeployment(deploymentId);
    const { jobId } = await sys.deployments.executeAction(deploymentId, { action: 'restart' });
    await waitForJob(sys.jobs, jobId!);
    // Put the record back as the check saw it, so only the job's end can count.
    const records = (
      sys.deployments as unknown as { deployments: Map<string, { status: string; lastUpdated: string }> }
    ).deployments;
    Object.assign(records.get(deploymentId)!, { status: before.status, lastUpdated: before.lastUpdated });
    health.calls = 0;
    docker.healthByProject.set(`hola-${deploymentId}`, [killed]);
    expect((await sys.deployments.getObservedDeployment(deploymentId)).status).toBe('stopped');
    expect(health.calls).toBe(1);
  });

  it('a read while a job is moving the deployment asks nothing and keeps no window', async () => {
    const { docker, sys, deploymentId, health } = await setup();
    const gate = deferred<void>();
    const held = sys.jobs.runExclusive(deploymentId, () => gate.promise);
    expect((await sys.deployments.getObservedDeployment(deploymentId)).status).toBe('running');
    expect(health.calls).toBe(0);
    gate.resolve();
    await held;
    docker.healthByProject.set(`hola-${deploymentId}`, [killed]);
    expect((await sys.deployments.getObservedDeployment(deploymentId)).status).toBe('stopped');
    expect(health.calls).toBe(1);
  });

  it('each deployment has its own window', async () => {
    const { sys, deploymentId, health } = await setup();
    const other = await installApp(sys, '1.0.0', { appId: 'other' });
    health.calls = 0; // the install's own health wait asks Docker too
    await sys.deployments.getObservedDeployment(deploymentId);
    await sys.deployments.getObservedDeployment(other.deploymentId);
    await sys.deployments.getObservedDeployment(deploymentId);
    await sys.deployments.getObservedDeployment(other.deploymentId);
    expect(health.calls).toBe(2);
  });
});
