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
import { ControlledDocker, deferred, installApp, makeLifecycleSystem } from './harness';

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
    docker.healthByProject.set(`hola-${deploymentId}`, [running, oneShot]);
    expect((await sys.deployments.getObservedDeployment(deploymentId)).status).toBe('running');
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
