/**
 * Superseded vulnerable versions (spec 024) at the service level: the draft's
 * assessment, the install/promote refusal and acknowledgement, rollback's
 * warning, and the update check's rule 3 notice.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { rm } from 'fs/promises';
import { ConflictError } from '../../middleware/error-mapping';
import { COMPOSE, CVE, kev, makeStack, record, summary, waitForJob, waived, type Versions } from './fixtures';

const OLD_WAIVED = (over: Parameters<typeof waived>[0] = {}, k?: ReturnType<typeof kev>) =>
  record(summary({ fixable: [], waivers: [waived(over)], kev: k }));
const FIXED = (k?: ReturnType<typeof kev>) => record(summary({ fixable: [], waivers: [], kev: k }));

let stack: Awaited<ReturnType<typeof makeStack>> | undefined;
afterEach(async () => {
  if (stack) await rm(stack.dataRoot, { recursive: true, force: true });
  stack = undefined;
});

async function setup(versions: Versions) {
  stack = await makeStack(versions);
  return stack;
}

async function finalizedDraft(s: Awaited<ReturnType<typeof makeStack>>, version: string) {
  const created = await s.drafts.createDraft({ appId: 'demo', version });
  await s.drafts.updateDraft(created.draftId, { composeOverride: COMPOSE });
  await s.drafts.finalizeDraft(created.draftId);
  return created;
}

async function refusal(p: Promise<unknown>): Promise<ConflictError> {
  try {
    await p;
  } catch (error) {
    expect(error).toBeInstanceOf(ConflictError);
    return error as ConflictError;
  }
  throw new Error('expected a refusal');
}

describe('install (rule 1)', () => {
  test('a superseded version is assessed on the draft and refused without the confirmation', async () => {
    const s = await setup({ '1.0.0': { supplyChain: OLD_WAIVED() }, '1.1.0': { supplyChain: FIXED() } });
    const created = await finalizedDraft(s, '1.0.0');
    expect(created.supersession).toMatchObject({ status: 'superseded', version: '1.0.0', fixedVersion: '1.1.0' });
    expect(created.supersession!.findings.map((f) => f.id)).toEqual([CVE]);

    const err = await refusal(s.deployments.createFromDraft({ draftId: created.draftId, name: 'demo' }));
    expect(err.code).toBe('SUPERSEDED_VERSION');
    expect(err.message).toContain('1.1.0');
    expect(err.details).toMatchObject({ code: 'SUPERSEDED_VERSION', supersession: { status: 'superseded' } });
    expect((await s.deployments.listDeployments({})).items).toHaveLength(0);
  });

  test('with the confirmation it installs, and the release records who and what', async () => {
    const s = await setup({ '1.0.0': { supplyChain: OLD_WAIVED() }, '1.1.0': { supplyChain: FIXED() } });
    const { draftId } = await finalizedDraft(s, '1.0.0');
    const out = await s.deployments.createFromDraft({
      draftId,
      name: 'demo',
      allowSuperseded: true,
      supersessionActor: 'user:alice',
    });
    expect((await waitForJob(s.jobs, out.jobId!)).status).toBe('completed');
    const [release] = await s.deployments.getReleases(out.deploymentId);
    expect(release!.supersession).toMatchObject({
      kind: 'confirmed',
      by: 'user:alice',
      assessment: { fixedVersion: '1.1.0' },
    });
    expect(
      s.warned.some((w) => w.message.includes('Superseded version installed') && w.meta?.actor === 'user:alice'),
    ).toBe(true);
  });

  test('the newest version, a still-fixable finding, or a not-affected waiver: no refusal and no extra pull', async () => {
    const s = await setup({
      '1.0.0': { supplyChain: OLD_WAIVED({ notAffected: 'vulnerable_code_not_in_execute_path' }) },
      '1.1.0': { supplyChain: FIXED() },
    });
    const newest = await finalizedDraft(s, '1.1.0');
    expect(newest.supersession).toBeUndefined();
    expect(s.catalog.pulls).toEqual(['1.1.0']);
    const notAffected = await finalizedDraft(s, '1.0.0');
    expect(notAffected.supersession).toBeUndefined();
    await s.deployments.createFromDraft({ draftId: notAffected.draftId, name: 'demo' });
  });

  test('a fixed version whose summary cannot be verified asks for confirmation; it never refuses outright', async () => {
    const s = await setup({
      '1.0.0': { supplyChain: OLD_WAIVED({}, kev([CVE])) },
      '1.1.0': { supplyChain: record(undefined) },
    });
    const { draftId, supersession } = await finalizedDraft(s, '1.0.0');
    expect(supersession).toMatchObject({ status: 'unverified' });
    expect(supersession!.reason).toContain('unverifiable');
    const err = await refusal(s.deployments.createFromDraft({ draftId, name: 'demo' }));
    expect(err.code).toBe('SUPERSEDED_VERSION');
    await s.deployments.createFromDraft({ draftId, name: 'demo', allowSuperseded: true });
  });

  test('a candidate without a verified official summary is not assessed', async () => {
    const s = await setup({
      '1.0.0': { supplyChain: { ...OLD_WAIVED(), trustSource: 'operator' } },
      '1.1.0': { supplyChain: FIXED() },
    });
    expect((await finalizedDraft(s, '1.0.0')).supersession).toBeUndefined();
  });

  test('a stable candidate is only superseded by a stable version (owner decision 1)', async () => {
    const s = await setup({
      '1.0.0': { supplyChain: OLD_WAIVED() },
      '1.1.0-rc.1': { channel: 'rc', supplyChain: FIXED() },
    });
    expect((await finalizedDraft(s, '1.0.0')).supersession).toBeUndefined();
  });

  test('a draft patch cannot remove the assessment', async () => {
    const s = await setup({ '1.0.0': { supplyChain: OLD_WAIVED() }, '1.1.0': { supplyChain: FIXED() } });
    const { draftId } = await s.drafts.createDraft({ appId: 'demo', version: '1.0.0' });
    const forged = { composeOverride: COMPOSE, supersession: null } as unknown as Parameters<
      typeof s.drafts.updateDraft
    >[1];
    const patched = await s.drafts.updateDraft(draftId, forged);
    expect(patched.draft.supersession).toMatchObject({ status: 'superseded' });
  });
});

describe('install by registry address (FR-006)', () => {
  test('an older tag in the official namespace is assessed like the catalog version', async () => {
    const s = await setup({ '1.0.0': { supplyChain: OLD_WAIVED() }, '1.1.0': { supplyChain: FIXED() } });
    const created = await s.drafts.createDraft({ ociRef: 'ghcr.io/try-hola/apps/demo:1.0.0' });
    expect(created.supersession).toMatchObject({ status: 'superseded', version: '1.0.0', fixedVersion: '1.1.0' });
  });

  test('a ref pinned by digest alone (no version to order) is not judged superseded by every catalog version', async () => {
    const s = await setup({ '1.0.0': { supplyChain: OLD_WAIVED() }, '1.1.0': { supplyChain: FIXED() } });
    const created = await s.drafts.createDraft({ ociRef: `ghcr.io/try-hola/apps/demo@sha256:${'e'.repeat(64)}` });
    expect(created.supersession).toBeUndefined();
    expect(s.catalog.officialPulls).toEqual([]);
  });

  test('a ref outside the official namespace is never assessed', async () => {
    const s = await setup({ '1.0.0': { supplyChain: OLD_WAIVED() }, '1.1.0': { supplyChain: FIXED() } });
    const created = await s.drafts.createDraft({ ociRef: 'registry.example.com/team/demo:1.0.0' });
    expect(created.supersession).toBeUndefined();
    expect(s.catalog.officialPulls).toEqual([]);
  });
});

describe('install (rule 2: known exploited)', () => {
  test('refused even with the confirmation; the operator override installs and is recorded', async () => {
    const s = await setup({ '1.0.0': { supplyChain: OLD_WAIVED() }, '1.1.0': { supplyChain: FIXED(kev([CVE])) } });
    const { draftId, supersession } = await finalizedDraft(s, '1.0.0');
    expect(supersession).toMatchObject({ status: 'superseded-exploited' });
    expect(supersession!.findings[0]!.exploited).toBe(true);

    const err = await refusal(s.deployments.createFromDraft({ draftId, name: 'demo', allowSuperseded: true }));
    expect(err.code).toBe('SUPERSEDED_EXPLOITED');
    expect(err.message).toContain('known exploited');

    const out = await s.deployments.createFromDraft({
      draftId,
      name: 'demo',
      allowExploited: true,
      supersessionActor: 'admin',
    });
    const [release] = await s.deployments.getReleases(out.deploymentId);
    expect(release!.supersession).toMatchObject({ kind: 'exploited-override', by: 'admin' });
    expect(
      s.warned.some((w) => w.message.includes('operator override') && (w.meta?.advisoryIds as string[]).includes(CVE)),
    ).toBe(true);
  });
});

describe('promote and rollback', () => {
  async function upgraded(versions: Versions) {
    const s = await setup(versions);
    const first = await finalizedDraft(s, '1.0.0');
    const out = await s.deployments.createFromDraft({ draftId: first.draftId, name: 'demo', allowExploited: true });
    expect((await waitForJob(s.jobs, out.jobId!)).status).toBe('completed');
    const next = await finalizedDraft(s, '1.1.0');
    const promoted = await s.deployments.promote(out.deploymentId, { draftId: next.draftId });
    expect((await waitForJob(s.jobs, promoted.jobId!)).status).toBe('completed');
    return { s, deploymentId: out.deploymentId };
  }

  test('promote onto an explicit superseded version is enforced like an install', async () => {
    const s = await setup({ '1.0.0': { supplyChain: OLD_WAIVED() }, '1.1.0': { supplyChain: FIXED() } });
    const first = await finalizedDraft(s, '1.1.0');
    const out = await s.deployments.createFromDraft({ draftId: first.draftId, name: 'demo' });
    expect((await waitForJob(s.jobs, out.jobId!)).status).toBe('completed');
    const older = await finalizedDraft(s, '1.0.0');
    const err = await refusal(s.deployments.promote(out.deploymentId, { draftId: older.draftId }));
    expect(err.code).toBe('SUPERSEDED_VERSION');
    expect((await s.deployments.getDeployment(out.deploymentId)).version).toBe('1.1.0');
    const ok = await s.deployments.promote(out.deploymentId, { draftId: older.draftId, allowSuperseded: true });
    expect((await waitForJob(s.jobs, ok.jobId!)).status).toBe('completed');
  });

  test('rollback onto a known-exploited superseded version runs, with the warning everywhere', async () => {
    const { s, deploymentId } = await upgraded({
      '1.0.0': { supplyChain: OLD_WAIVED() },
      '1.1.0': { supplyChain: FIXED(kev([CVE])) },
    });
    const pullsBefore = s.catalog.pulls.length;
    const detail = await s.deployments.getDeployment(deploymentId);
    expect(detail.rollbackTarget?.supersession).toMatchObject({
      status: 'superseded-exploited',
      fixedVersion: '1.1.0',
    });
    expect(s.catalog.pulls.length).toBe(pullsBefore); // the detail read never pulls

    // The job's record carries the warning: capture the payloads it is written with.
    const payloads: Array<Record<string, unknown>> = [];
    const createJob = s.jobs.createJob.bind(s.jobs);
    s.jobs.createJob = (async (params: Parameters<typeof createJob>[0]) => {
      if (params.payload) payloads.push(params.payload as Record<string, unknown>);
      return createJob(params);
    }) as typeof s.jobs.createJob;
    const rolled = await s.deployments.rollback(deploymentId, {});
    expect(rolled.supersession).toMatchObject({ status: 'superseded-exploited' });
    const job = await waitForJob(s.jobs, rolled.jobId);
    expect(job.status).toBe('completed');
    expect(payloads.find((p) => p.action === 'rollback')?.supersession).toMatchObject({ version: '1.0.0' });
    expect((await s.deployments.getDeployment(deploymentId)).version).toBe('1.0.0');
    const line = s.warned.find((w) => w.message === 'Rollback onto a superseded version');
    expect(line?.meta).toMatchObject({ deploymentId, version: '1.0.0', advisoryIds: [CVE] });
  });

  test('a failing assessment never blocks a rollback', async () => {
    const { s, deploymentId } = await upgraded({
      '1.0.0': { supplyChain: OLD_WAIVED() },
      '1.1.0': { supplyChain: FIXED() },
    });
    s.catalog.getVersions = async () => {
      throw new Error('catalog unreachable');
    };
    const rolled = await s.deployments.rollback(deploymentId, {});
    expect(rolled.supersession).toBeUndefined();
    expect((await waitForJob(s.jobs, rolled.jobId)).status).toBe('completed');
  });
});

describe('rollback is never delayed (FR-012)', () => {
  test('a fixed-version pull that does not answer is abandoned at the bound; the rollback proceeds', async () => {
    const versions: Versions = { '1.0.0': { supplyChain: OLD_WAIVED() }, '1.1.0': { supplyChain: FIXED() } };
    const s = await setup(versions);
    const first = await finalizedDraft(s, '1.0.0');
    const out = await s.deployments.createFromDraft({ draftId: first.draftId, name: 'demo', allowSuperseded: true });
    expect((await waitForJob(s.jobs, out.jobId!)).status).toBe('completed');
    const next = await finalizedDraft(s, '1.1.0');
    const promoted = await s.deployments.promote(out.deploymentId, { draftId: next.draftId });
    expect((await waitForJob(s.jobs, promoted.jobId!)).status).toBe('completed');

    // A newer catalog version whose summary no release holds, and whose pull hangs.
    versions['1.2.0'] = { supplyChain: FIXED() };
    s.catalog.getVersionDetail = (() => new Promise(() => {})) as typeof s.catalog.getVersionDetail;
    (s.deployments as unknown as { rollbackSupersessionBoundMs: number }).rollbackSupersessionBoundMs = 50;

    const started = Date.now();
    const rolled = await s.deployments.rollback(out.deploymentId, {});
    expect(Date.now() - started).toBeLessThan(2000);
    expect(rolled.supersession).toBeUndefined();
    expect(s.warned.some((w) => w.message.includes('rollback target timed out'))).toBe(true);
    expect((await waitForJob(s.jobs, rolled.jobId)).status).toBe('completed');
  });
});

describe('update check (rule 3)', () => {
  async function installed(versions: Versions, version = '1.0.0') {
    const s = await setup(versions);
    const { draftId } = await finalizedDraft(s, version);
    const out = await s.deployments.createFromDraft({ draftId, name: 'demo', allowSuperseded: true });
    expect((await waitForJob(s.jobs, out.jobId!)).status).toBe('completed');
    return { s, deploymentId: out.deploymentId };
  }

  test('the update check reports the fix, and list and detail show it while the versions match', async () => {
    const { s, deploymentId } = await installed({
      '1.0.0': { supplyChain: OLD_WAIVED() },
      '1.1.0': { supplyChain: FIXED() },
    });
    const before = (await s.deployments.listDeployments({})).items[0]!;
    expect(before.updateFixNotice).toBeUndefined(); // nothing until a check has run

    const check = await s.deployments.getUpdateCheck(deploymentId);
    expect(check.fixesWaivedFindings).toMatchObject({ status: 'superseded', version: '1.0.0', fixedVersion: '1.1.0' });
    expect((await s.deployments.listDeployments({})).items[0]!.updateFixNotice).toMatchObject({
      fixedVersion: '1.1.0',
    });
    expect((await s.deployments.getDeployment(deploymentId)).updateFixNotice).toMatchObject({ status: 'superseded' });
  });

  test('a newer catalog version hides the stale notice until the next check', async () => {
    const versions: Versions = { '1.0.0': { supplyChain: OLD_WAIVED() }, '1.1.0': { supplyChain: FIXED() } };
    const { s, deploymentId } = await installed(versions);
    await s.deployments.getUpdateCheck(deploymentId);
    versions['1.2.0'] = { supplyChain: FIXED() };
    expect((await s.deployments.listDeployments({})).items[0]!.updateFixNotice).toBeUndefined();
    await s.deployments.getUpdateCheck(deploymentId);
    expect((await s.deployments.listDeployments({})).items[0]!.updateFixNotice).toMatchObject({
      fixedVersion: '1.2.0',
    });
  });

  test('recording the notice emits no deployment_update event (a GET must not trigger its own refetch)', async () => {
    const { s, deploymentId } = await installed({
      '1.0.0': { supplyChain: OLD_WAIVED() },
      '1.1.0': { supplyChain: FIXED() },
    });
    const svc = s.deployments as unknown as {
      eventBus: { emit: (e: unknown) => void };
      persistDeployment: (d: { updateFixCheck?: unknown }, o?: { quiet?: boolean }) => Promise<void>;
    };
    const events: unknown[] = [];
    svc.eventBus = { emit: (e: unknown) => events.push(e) };
    const writes: Array<{ notice: boolean; quiet: boolean }> = [];
    const persist = svc.persistDeployment.bind(svc);
    svc.persistDeployment = async (d, o) => {
      writes.push({ notice: d.updateFixCheck !== undefined, quiet: o?.quiet === true });
      return persist(d, o);
    };
    const check = await s.deployments.getUpdateCheck(deploymentId);
    expect(check.fixesWaivedFindings).toMatchObject({ status: 'superseded' });
    // The write that records the notice is quiet; only other (status) writes emit.
    expect(writes).toContainEqual({ notice: true, quiet: true });
    expect(events).toHaveLength(writes.filter((w) => !w.quiet).length);
  });

  test('the stored notice judges KEV staleness when it is shown, not when it was recorded', async () => {
    const { s, deploymentId } = await installed({
      '1.0.0': { supplyChain: OLD_WAIVED() },
      '1.1.0': { supplyChain: FIXED({ ...kev([]), dateReleased: new Date().toISOString() }) },
    });
    await s.deployments.getUpdateCheck(deploymentId);
    const stored = (
      s.deployments as unknown as {
        deployments: Map<
          string,
          { updateFixCheck?: { assessment: { kev?: { dateReleased: string; stale: boolean } } } }
        >;
      }
    ).deployments.get(deploymentId)!.updateFixCheck!;
    expect(stored.assessment.kev?.stale).toBe(false);
    stored.assessment.kev!.dateReleased = '2020-01-01T00:00:00Z'; // the snapshot has aged since
    expect((await s.deployments.listDeployments({})).items[0]!.updateFixNotice?.kev?.stale).toBe(true);
  });

  test('a target that cannot be verified says so; it never says "no fix"', async () => {
    const { s, deploymentId } = await installed({
      '1.0.0': { supplyChain: OLD_WAIVED() },
      '1.1.0': { supplyChain: record(undefined) },
    });
    const check = await s.deployments.getUpdateCheck(deploymentId);
    expect(check.fixesWaivedFindings).toMatchObject({ status: 'unverified' });
  });

  test('an update that does not fix the waived finding carries no notice', async () => {
    const { s, deploymentId } = await installed({
      '1.0.0': { supplyChain: OLD_WAIVED() },
      '1.1.0': { supplyChain: OLD_WAIVED() },
    });
    const check = await s.deployments.getUpdateCheck(deploymentId);
    expect(check.updateAvailable).toBe(true);
    expect(check.fixesWaivedFindings).toBeUndefined();
  });
});
