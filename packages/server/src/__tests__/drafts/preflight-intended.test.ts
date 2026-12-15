/**
 * Draft preflight judges the INTENDED install (spec 015, hola#453/apps#148).
 *
 * `hola install remo --name remo-beta` used to fail preflight because the
 * routing check always tested `<appId>.<base>` — the name only reached
 * create. Preflight now takes `{name, allowMultiple}`, checks the host create
 * will claim, and reports the single-instance guard create would apply. A
 * floored bundle gets a `platform-compat` check.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import type { Draft } from '@hola/shared';
import { RealValidationService, parsePreflightIntent } from '../../services/core/validation';
import { RealRoutingService } from '../../services/core/routing';
import { MockDockerService } from '../../services/core/docker';
import { MockStorageService } from '../../services/core/storage';
import { setRunningHolaVersionForTests } from '../../services/core/platform-compat';
import { RealDeploymentService } from '../../services/core/deployment';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockProvisionerService } from '../../services/core/provisioner';

type SystemArg = ConstructorParameters<typeof RealValidationService>[1];
type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const system = {
  getSystemStatus: async () => ({ disk: { freeBytes: 100 * 1024 ** 3 } }),
} as unknown as SystemArg;

function draftOf(over: Partial<Draft> = {}): Draft {
  return {
    draftId: 'd1',
    appId: 'remo',
    version: '1.0.0',
    appEnv: [],
    systemOverrides: [],
    ports: [],
    files: [],
    ...over,
  } as unknown as Draft;
}

describe('preflight: intended install', () => {
  let routing: RealRoutingService;
  let validation: RealValidationService;

  beforeEach(async () => {
    const storage = new MockStorageService();
    routing = new RealRoutingService(storage, { baseDomain: 'example.com' });
    await routing.activateRoute(routing.generateRule({ deploymentId: 'remo-a', appName: 'remo' }));
    validation = new RealValidationService(new MockDockerService(), system, storage, routing);
  });

  afterEach(() => setRunningHolaVersionForTests(undefined));

  const check = (res: Awaited<ReturnType<RealValidationService['preflightCheck']>>, name: string) =>
    res.checks.find((c) => c.name === name);

  test('a distinct name is judged on its own host', async () => {
    const res = await validation.preflightCheck(draftOf(), undefined, { name: 'remo-beta' });
    expect(check(res, 'routing')).toMatchObject({ status: 'pass', detail: "Host 'remo-beta.example.com' is available" });
  });

  test('no name keeps today\'s behaviour: the app-id host, which is taken', async () => {
    expect(check(await validation.preflightCheck(draftOf()), 'routing')?.status).toBe('fail');
    expect(check(await validation.preflightCheck(draftOf(), undefined, {}), 'routing')?.status).toBe('fail');
  });

  test('the instance verdict is reported as given, pass or fail', async () => {
    const refused = await validation.preflightCheck(draftOf(), undefined, {
      name: 'remo-beta',
      instance: { ok: false, message: "'remo' is already installed as 'remo'. This app is single-instance." },
    });
    expect(check(refused, 'instance')).toMatchObject({ status: 'fail', code: 'ALREADY_INSTALLED' });
    expect(refused.ok).toBe(false);

    const allowed = await validation.preflightCheck(draftOf(), undefined, { name: 'remo-beta', instance: { ok: true, reason: 'operator-override' } });
    expect(check(allowed, 'instance')?.status).toBe('pass');
  });

  test('platform-compat is reported only for a floored draft', async () => {
    setRunningHolaVersionForTests('0.11.0');
    expect(check(await validation.preflightCheck(draftOf()), 'platform-compat')).toBeUndefined();
    const res = await validation.preflightCheck(draftOf({ minHolaVersion: '0.12.0' }));
    expect(check(res, 'platform-compat')).toMatchObject({ status: 'fail', type: 'platform', code: 'hola-version-too-old' });
    setRunningHolaVersionForTests('0.12.0');
    expect(check(await validation.preflightCheck(draftOf({ minHolaVersion: '0.12.0' })), 'platform-compat')?.status).toBe('pass');
  });

  test('parsePreflightIntent: absent, empty, non-JSON and wrong-typed bodies', () => {
    expect(parsePreflightIntent('')).toBeUndefined();
    expect(parsePreflightIntent('not json')).toBeUndefined();
    expect(parsePreflightIntent('[1]')).toBeUndefined();
    expect(parsePreflightIntent('{}')).toEqual({});
    expect(parsePreflightIntent('{"name":"remo-beta","allowMultiple":true}')).toEqual({ name: 'remo-beta', allowMultiple: true });
    expect(parsePreflightIntent('{"name":42,"allowMultiple":"yes"}')).toEqual({});
  });
});

describe('preflight and create agree on the single-instance guard', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-preflight-instance-'));
  });
  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  function makeSystem(multiInstance?: boolean) {
    const storage = new RealStorageService({ holaDir: dataRoot });
    const database = new RealDatabaseService(storage);
    const logging = new RealLoggingService(storage);
    const jobs = new RealJobService(database, logging);
    const routing = new RealRoutingService(storage, { baseDomain: 'example.com' });
    const catalog = {
      getApp: async (appId: string) => ({ id: appId, name: appId, icon: 'x' }),
      getVersionDetail: async () => ({ version: '1.0.0', defaultEnv: [], defaults: { ports: [], volumes: [] }, multiInstance }),
    } as unknown as CatalogArg;
    const validation = new RealValidationService(new MockDockerService(), system, storage, routing) as unknown as ValidationArg;
    const drafts = new RealDraftService(storage, catalog, validation, undefined, routing);
    const deployments = new RealDeploymentService(storage, jobs, new MockDockerService(), drafts, routing, logging, new MockProvisionerService());
    drafts.setDeploymentsService(deployments);
    return { drafts, deployments };
  }

  async function installFirst(sys: ReturnType<typeof makeSystem>) {
    const { draftId } = await sys.drafts.createDraft({ appId: 'webtop', version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, { composeOverride: 'services:\n  app:\n    image: busybox:1.36\n' });
    await sys.drafts.finalizeDraft(draftId);
    await sys.deployments.createFromDraft({ draftId, name: 'webtop' });
  }

  test('single-instance: fail without the override, pass with it', async () => {
    const sys = makeSystem(undefined);
    await installFirst(sys);
    const { draftId } = await sys.drafts.createDraft({ appId: 'webtop', version: '1.0.0' });

    const without = await sys.drafts.preflightCheck(draftId, { name: 'webtop-2' });
    expect(without.checks.find((c) => c.name === 'instance')).toMatchObject({ status: 'fail', code: 'ALREADY_INSTALLED' });
    expect(without.checks.find((c) => c.name === 'routing')?.status).toBe('pass');

    const withOverride = await sys.drafts.preflightCheck(draftId, { name: 'webtop-2', allowMultiple: true });
    expect(withOverride.checks.find((c) => c.name === 'instance')?.status).toBe('pass');
  });

  test('multiInstance: a second copy passes without any override', async () => {
    const sys = makeSystem(true);
    await installFirst(sys);
    const { draftId } = await sys.drafts.createDraft({ appId: 'webtop', version: '1.0.0' });
    const res = await sys.drafts.preflightCheck(draftId, { name: 'webtop-2' });
    expect(res.checks.find((c) => c.name === 'instance')?.status).toBe('pass');
  });

  test('without a body, no instance check is added (unchanged behaviour)', async () => {
    const sys = makeSystem(undefined);
    await installFirst(sys);
    const { draftId } = await sys.drafts.createDraft({ appId: 'webtop', version: '1.0.0' });
    const res = await sys.drafts.preflightCheck(draftId);
    expect(res.checks.find((c) => c.name === 'instance')).toBeUndefined();
  });
});
