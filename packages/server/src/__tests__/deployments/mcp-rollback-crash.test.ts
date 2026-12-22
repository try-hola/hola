/**
 * #792: the MCP consents a rollback prunes (D02-4), and the ones a no-autostart
 * promote records, come back when a server restart interrupts the operation
 * after they changed but before it was recorded.
 *
 * The "crash" parks the operation forever at its display sync, which runs
 * after the pointer move and the consent change, with its locks held; the
 * "restart" is a new process with its own job queue over the same data dir.
 */
import { describe, test, expect, afterEach } from 'bun:test';

import { RealDeploymentService } from '../../services/core/deployment';
import { RealJobService } from '../../services/core/jobs';
import { makeMcpSystem, waitForJob, type McpSystem } from './mcp-fixture';

let sys: McpSystem;
const restoreProto: Array<() => void> = [];
afterEach(async () => {
  while (restoreProto.length) restoreProto.pop()!();
  await sys?.cleanup();
});

/**
 * Patch a method on every `RealDeploymentService` created from now on (the restarted process
 * included, whose job may run before the test can reach its instance). Undone after the test.
 */
function patchService(
  method: string,
  wrap: (original: (...args: unknown[]) => unknown) => (...args: unknown[]) => unknown,
) {
  const proto = RealDeploymentService.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
  const original = proto[method]!;
  proto[method] = wrap(original);
  restoreProto.push(() => {
    proto[method] = original;
  });
}

async function promoteTo(id: string, version: string, request: Record<string, unknown> = {}) {
  const res = (await sys.promote(id, 'mcp-app', version, request)) as { jobId?: string };
  await waitForJob(sys.jobs, res.jobId);
}

/** From now on the deployment's display sync never returns: the server "dies" there. */
function crashAtDisplaySync(deploymentId: string): () => boolean {
  const svc = sys.deployments as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const original = svc.syncReleaseDisplayFields.bind(sys.deployments);
  let reached = false;
  svc.syncReleaseDisplayFields = (...args: unknown[]) => {
    if (args[0] !== deploymentId) return original(...args);
    reached = true;
    return new Promise(() => undefined);
  };
  return () => reached;
}

async function until(predicate: () => boolean) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > 5000) throw new Error('timeout waiting for the crash point');
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** The release pointers as persisted. */
async function pointers(id: string): Promise<{ currentReleaseId?: string; previousReleaseId?: string }> {
  const { currentReleaseId, previousReleaseId } = JSON.parse(
    await sys.storage.readFileAsString(`deployments/${id}/metadata.json`),
  );
  return { currentReleaseId, previousReleaseId };
}

/** Run the interrupted rollback up to the restart; returns what the tests below compare against. */
async function interruptedRollback() {
  sys = await makeMcpSystem({ provider: true });
  const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
  await promoteTo(id, '4.0.0', { mcpConsents: ['tools'] });
  const before = await sys.deployments.getDeployment(id);
  const known = new Set((await sys.jobs.listJobs({ deploymentId: id })).map((j) => j.id));
  const reached = crashAtDisplaySync(id);
  void sys.deployments.rollback(id, {});
  await until(reached);
  return { id, before, known };
}

async function rollbackJobOf(next: { jobs: McpSystem['jobs'] }, id: string, known: Set<string>) {
  const start = Date.now();
  for (;;) {
    const left = (await next.jobs.listJobs({ deploymentId: id })).filter((j) => !known.has(j.id) && j.type === 'start');
    if (left.length) return waitForJob(next.jobs, left[0]!.id);
    if (Date.now() - start > 5000) throw new Error('no job was left by the interrupted rollback');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const consents = (d: { mcpConsents?: Array<{ endpointId: string; targetId?: string }> }) =>
  (d.mcpConsents ?? []).map((c) => [c.endpointId, c.targetId]).sort();

describe('MCP consents across an interrupted pointer move (#792)', () => {
  test('a rollback interrupted after pruning a consent gets it back on restart', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    await promoteTo(id, '4.0.0', { mcpConsents: ['tools'] });
    const before = await sys.deployments.getDeployment(id);
    const pointersBefore = await pointers(id);
    expect(consents(before).map(([e]) => e)).toEqual(['notes', 'tools']);
    const known = new Set((await sys.jobs.listJobs({ deploymentId: id })).map((j) => j.id));

    const reached = crashAtDisplaySync(id);
    void sys.deployments.rollback(id, {});
    await until(reached);
    // The gap: the rollback pruned `tools`, and nothing records it.
    const pruned = JSON.parse(await sys.storage.readFileAsString(`deployments/${id}/metadata.json`));
    expect((pruned.mcpConsents as Array<{ endpointId: string }>).map((c) => c.endpointId)).toEqual(['notes']);

    const next = await sys.restartProcess();
    const start = Date.now();
    const leftJobs = async () => (await next.jobs.listJobs({ deploymentId: id })).filter((j) => !known.has(j.id));
    while (!(await leftJobs()).length) {
      if (Date.now() - start > 5000) throw new Error('no job was left by the interrupted rollback');
      await new Promise((r) => setTimeout(r, 10));
    }
    const left = await leftJobs();
    expect(left).toHaveLength(1);
    const job = await waitForJob(next.jobs, left[0]!.id);
    expect(job?.status).toBe('failed');
    expect(job?.error).toMatch(/rollback to release .* was interrupted by a server restart/);

    const after = await next.deployments.getDeployment(id);
    expect(await pointers(id)).toEqual(pointersBefore);
    // Same consents, same target ids: the pruned one is back as it was.
    expect(consents(after)).toEqual(consents(before));
    expect(after.mcpEnabled).toBe(true);
    expect(after.grantHistory?.at(-1)).toMatchObject({ action: 'reverted' });
  });

  test('a no-autostart promote interrupted after recording a consent is undone on restart', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const before = await sys.deployments.getDeployment(id);
    const pointersBefore = await pointers(id);
    const known = (await sys.jobs.listJobs({ deploymentId: id })).map((j) => j.id).sort();

    const reached = crashAtDisplaySync(id);
    void sys.promote(id, 'mcp-app', '4.0.0', { mcpConsents: ['tools'], options: { autoStart: false } });
    await until(reached);
    const recorded = JSON.parse(await sys.storage.readFileAsString(`deployments/${id}/metadata.json`));
    expect((recorded.mcpConsents as Array<{ endpointId: string }>).map((c) => c.endpointId).sort()).toEqual([
      'notes',
      'tools',
    ]);

    const next = await sys.restartProcess();
    const after = await next.deployments.getDeployment(id);
    expect(await pointers(id)).toEqual(pointersBefore);
    expect(after.version).toBe(before.version);
    expect(consents(after)).toEqual(consents(before));
    expect(after.grantHistory?.at(-1)).toMatchObject({ action: 'reverted' });
    // Settled at startup from the intent record: no job was ever created for it.
    expect((await next.jobs.listJobs({ deploymentId: id })).map((j) => j.id).sort()).toEqual(known);
  });

  test('the gateway is reconciled once a settle gives a pruned consent back', async () => {
    const { id, before, known } = await interruptedRollback();
    const scheduled: string[] = [];
    patchService(
      'scheduleMcpReconcile',
      (original) =>
        function (this: unknown, ...args: unknown[]) {
          scheduled.push(String(args[0]));
          return original.apply(this, args);
        },
    );
    const next = await sys.restartProcess();
    const job = await rollbackJobOf(next, id, known);
    expect(job?.status).toBe('failed');
    expect(consents(await next.deployments.getDeployment(id))).toEqual(consents(before));
    // The startup pass read the pruned record; the restored consent must not wait for the periodic pass.
    expect(scheduled).toContain(id);
    await next.deployments.settleMcpReconciles();
  });

  test('grant changes made after the restart, before the settle, are not taken for the rollback', async () => {
    const { id, before, known } = await interruptedRollback();
    // The restarted queue cannot dispatch the left job yet (every slot busy, or out-of-queue work holding
    // the deployment): it stays queued while the operator works.
    let open!: () => void;
    const gate = new Promise<void>((r) => {
      open = r;
    });
    const jobsProto = RealJobService.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
    const recover = jobsProto.recoverAndStart!;
    jobsProto.recoverAndStart = function (this: RealJobService, ...args: unknown[]) {
      void this.runExclusive(id, () => gate);
      return recover.apply(this, args);
    };
    restoreProto.push(() => {
      jobsProto.recoverAndStart = recover;
    });
    const next = await sys.restartProcess();
    // The operator revokes `notes`, then consents to it again.
    await next.deployments.revokeGrant(id, 'mcp:notes');
    await next.deployments.addGrants(id, { mcpConsents: ['notes'] });
    open();
    const job = await rollbackJobOf(next, id, known);
    expect(job?.status).toBe('failed');

    // `notes` is held, as the operator left it; `tools` (the rollback's prune) is back.
    const after = await next.deployments.getDeployment(id);
    expect(consents(after)).toEqual(consents(before));
    await next.deployments.settleMcpReconciles();
  });
});
