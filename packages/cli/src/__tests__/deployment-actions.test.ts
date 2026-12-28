import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { runDeploymentAction, runRollback, runUninstall, runUpgrade } from '../commands/deployments/actions';
import { HolaApiError, type HolaSdk } from '@hola/sdk';
import { scriptedPrompter } from '../install/prompter';

function makeSdk(overrides: { deployments?: Record<string, unknown>; jobs?: Record<string, unknown> } = {}) {
  const calls: string[] = [];
  return {
    calls,
    deployments: {
      action: vi.fn(async () => {
        calls.push('action');
        return { ok: true, jobId: 'j1' };
      }),
      rollback: vi.fn(async () => {
        calls.push('rollback');
        return { jobId: 'j1', targetReleaseId: 'r0', previousReleaseId: 'r1' };
      }),
      promote: vi.fn(async () => {
        calls.push('promote');
        return { deploymentId: 'dep1', releaseId: 'r2', jobId: 'j1' };
      }),
      byId: vi.fn(async () => {
        calls.push('byId');
        return { id: 'dep1', name: 'Gitea' };
      }),
      delete: vi.fn(async () => {
        calls.push('delete');
      }),
      ...(overrides.deployments ?? {}),
    },
    jobs: { byId: vi.fn(async () => ({ status: 'completed' })), ...(overrides.jobs ?? {}) },
  };
}

describe('deployment lifecycle actions', () => {
  beforeEach(() => {
    process.exitCode = 0;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = 0;
  });

  it('stop calls the action endpoint with action=stop and watches the job', async () => {
    const sdk = makeSdk();
    const res = await runDeploymentAction('stop', 'dep1', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.deployments.action).toHaveBeenCalledWith('dep1', { action: 'stop' });
    expect(sdk.jobs.byId).toHaveBeenCalledWith('j1');
    expect(res?.status).toBe('completed');
    expect(process.exitCode).toBe(0);
  });

  it('restart calls the action endpoint with action=restart', async () => {
    const sdk = makeSdk();
    await runDeploymentAction('restart', 'dep1', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.deployments.action).toHaveBeenCalledWith('dep1', { action: 'restart' });
  });

  // #776: `hola start` mirrors stop/restart on the same endpoint.
  it('start calls the action endpoint with action=start and watches the job', async () => {
    const sdk = makeSdk();
    const res = await runDeploymentAction('start', 'dep1', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.deployments.action).toHaveBeenCalledWith('dep1', { action: 'start' });
    expect(sdk.jobs.byId).toHaveBeenCalledWith('j1');
    expect(res).toEqual({ jobId: 'j1', status: 'completed' });
    expect(console.log).toHaveBeenCalledWith('Starting dep1…');
    expect(process.exitCode).toBe(0);
  });

  it('start --json prints the action result with the job status', async () => {
    const sdk = makeSdk();
    await runDeploymentAction('start', 'dep1', { noStream: true, json: true }, { sdk: sdk as unknown as HolaSdk });
    const printed = vi
      .mocked(console.log)
      .mock.calls.map((c) => String(c[0]))
      .find((l) => l.startsWith('{'));
    expect(JSON.parse(printed ?? '{}')).toEqual({ ok: true, jobId: 'j1', status: 'completed' });
  });

  it('start on an unknown deployment reports the error and exits 1', async () => {
    const sdk = makeSdk({
      deployments: {
        action: vi.fn(async () => {
          throw new HolaApiError('Deployment not found: nope', 404, { code: 'NOT_FOUND' });
        }),
      },
    });
    const res = await runDeploymentAction('start', 'nope', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(res).toBeUndefined();
    expect(sdk.jobs.byId).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Deployment not found: nope'));
    expect(process.exitCode).toBe(1);
  });

  it('start exits 1 when the API refuses the request', async () => {
    const sdk = makeSdk({
      deployments: {
        action: vi.fn(async () => {
          throw new HolaApiError('Internal error', 500, { code: 'INTERNAL_ERROR' });
        }),
      },
    });
    const res = await runDeploymentAction('start', 'dep1', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(res).toBeUndefined();
    expect(process.exitCode).toBe(1);
  });

  it('start exits 1 when the start job fails', async () => {
    const sdk = makeSdk({ jobs: { byId: vi.fn(async () => ({ status: 'failed', error: 'SSO setup failed' })) } });
    await runDeploymentAction('start', 'dep1', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledWith('Next: hola logs dep1');
  });

  it('sets exit code 1 when the action job fails', async () => {
    const sdk = makeSdk({ jobs: { byId: vi.fn(async () => ({ status: 'failed' })) } });
    await runDeploymentAction('stop', 'dep1', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(process.exitCode).toBe(1);
  });

  it('reports a friendly error and exits 1 when the action throws', async () => {
    const sdk = makeSdk({
      deployments: {
        action: vi.fn(async () => {
          throw new Error('HTTP 401 Unauthorized');
        }),
      },
    });
    const res = await runDeploymentAction('stop', 'dep1', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(res).toBeUndefined();
    expect(process.exitCode).toBe(1);
  });

  it('rollback passes --to and --reason through to the rollback endpoint', async () => {
    const sdk = makeSdk();
    const res = await runRollback(
      'dep1',
      { to: 'r0', reason: 'bad deploy', noStream: true },
      { sdk: sdk as unknown as HolaSdk },
    );
    expect(sdk.deployments.rollback).toHaveBeenCalledWith('dep1', { targetReleaseId: 'r0', reason: 'bad deploy' });
    expect(res?.targetReleaseId).toBe('r0');
    expect(process.exitCode).toBe(0);
  });

  it('rollback without --to omits targetReleaseId (server uses the previous release)', async () => {
    const sdk = makeSdk();
    await runRollback('dep1', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.deployments.rollback).toHaveBeenCalledWith('dep1', {});
  });

  // #584: data-aware rollback was unreachable from every client.
  it('rollback --restore-data sends restoreData: true', async () => {
    const sdk = makeSdk();
    // --restore-data replaces the app's data, so it needs --yes without a terminal (#616).
    await runRollback('dep1', { restoreData: true, yes: true, noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.deployments.rollback).toHaveBeenCalledWith('dep1', { restoreData: true });
  });

  it('rollback --image-only sends imageOnly: true', async () => {
    const sdk = makeSdk();
    await runRollback('dep1', { to: 'r0', imageOnly: true, noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.deployments.rollback).toHaveBeenCalledWith('dep1', { targetReleaseId: 'r0', imageOnly: true });
  });

  it('rollback refuses --restore-data with --image-only without calling the server', async () => {
    const sdk = makeSdk();
    const res = await runRollback(
      'dep1',
      { restoreData: true, imageOnly: true, noStream: true },
      { sdk: sdk as unknown as HolaSdk },
    );
    expect(res).toBeUndefined();
    expect(sdk.deployments.rollback).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('a ROLLBACK_REQUIRES_DATA_RESTORE refusal with a snapshot suggests --restore-data', async () => {
    const sdk = makeSdk({
      deployments: {
        rollback: vi.fn(async () => {
          throw new HolaApiError('Rolling back to 1.0.0 crosses a one-way upgrade (2.0.0)…', 409, {
            code: 'CONFLICT',
            details: { code: 'ROLLBACK_REQUIRES_DATA_RESTORE', snapshotAvailable: true, boundaryVersions: ['2.0.0'] },
          });
        }),
      },
    });
    const res = await runRollback('dep1', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(res).toBeUndefined();
    expect(process.exitCode).toBe(1);
    const errors = (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0]));
    expect(errors.some((m) => m.includes("'--restore-data'") && m.includes('(2.0.0)'))).toBe(true);
    expect(errors.some((m) => m.includes("'--image-only'"))).toBe(false);
  });

  it('a ROLLBACK_REQUIRES_DATA_RESTORE refusal with no snapshot points at --image-only instead', async () => {
    const sdk = makeSdk({
      deployments: {
        rollback: vi.fn(async () => {
          throw new HolaApiError('Rolling back crosses a one-way upgrade…', 409, {
            code: 'CONFLICT',
            details: { code: 'ROLLBACK_REQUIRES_DATA_RESTORE', snapshotAvailable: false, boundaryVersions: ['2.0.0'] },
          });
        }),
      },
    });
    await runRollback('dep1', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    const errors = (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0]));
    expect(errors.some((m) => m.includes('no pre-upgrade snapshot') && m.includes("'--image-only'"))).toBe(true);
    expect(errors.some((m) => m.includes("Re-run with '--restore-data'"))).toBe(false);
  });

  // `hola rollback --json`: stdout is exactly one JSON document, refusal included.
  const stdout = () =>
    (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0])).join('\n');
  const stderr = () =>
    (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0]));

  // --json on start/stop/restart, upgrade and uninstall: stdout is exactly one
  // JSON document — no progress prose on success, the error as JSON on failure.
  const notFound = () =>
    vi.fn(async () => {
      throw new HolaApiError('Deployment not found: nope', 404, { code: 'NOT_FOUND' });
    });

  it('start --json on success prints only the JSON result (no progress prose)', async () => {
    const sdk = makeSdk();
    await runDeploymentAction('start', 'dep1', { noStream: true, json: true }, { sdk: sdk as unknown as HolaSdk });
    expect(JSON.parse(stdout())).toEqual({ ok: true, jobId: 'j1', status: 'completed' });
  });

  it('start --json on an unknown deployment prints the error as one JSON document', async () => {
    const sdk = makeSdk({ deployments: { action: notFound() } });
    await runDeploymentAction('start', 'nope', { noStream: true, json: true }, { sdk: sdk as unknown as HolaSdk });
    expect(JSON.parse(stdout()).error).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(stderr()).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('upgrade --json on an unknown deployment prints the error as one JSON document', async () => {
    const sdk = makeSdk({ deployments: { promote: notFound() } });
    await runUpgrade('nope', { noStream: true, json: true }, { sdk: sdk as unknown as HolaSdk });
    expect(JSON.parse(stdout()).error).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(stderr()).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('uninstall --json on an unknown deployment prints the error as one JSON document', async () => {
    const sdk = makeSdk({ deployments: { byId: notFound() } });
    await runUninstall('nope', { yes: true, json: true }, { sdk: sdk as unknown as HolaSdk });
    expect(JSON.parse(stdout()).error).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(stderr()).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('uninstall --json on success prints only the JSON result', async () => {
    const sdk = makeSdk();
    await runUninstall('dep1', { yes: true, json: true }, { sdk: sdk as unknown as HolaSdk });
    expect(JSON.parse(stdout())).toEqual({ uninstalled: 'dep1' });
  });

  it('rollback --json prints a ROLLBACK_REQUIRES_DATA_RESTORE refusal as one JSON document', async () => {
    const details = {
      code: 'ROLLBACK_REQUIRES_DATA_RESTORE',
      deploymentId: 'dep1',
      targetReleaseId: 'r0',
      targetVersion: '2.0.2',
      fromVersion: '3.0.0',
      boundaryVersions: ['3.0.0'],
      snapshotAvailable: true,
    };
    const sdk = makeSdk({
      deployments: {
        rollback: vi.fn(async () => {
          throw new HolaApiError('Rolling back to 2.0.2 crosses a one-way upgrade (3.0.0)…', 409, {
            code: 'CONFLICT',
            details,
            requestId: 'req-1',
          });
        }),
      },
    });
    const res = await runRollback('dep1', { json: true, noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(res).toBeUndefined();
    expect(process.exitCode).toBe(1);
    const parsed = JSON.parse(stdout());
    expect(parsed.error).toEqual({
      status: 409,
      code: 'CONFLICT',
      message: 'Rolling back to 2.0.2 crosses a one-way upgrade (3.0.0)…',
      details,
      requestId: 'req-1',
    });
    expect(parsed.error.details.code).toBe('ROLLBACK_REQUIRES_DATA_RESTORE');
    expect(parsed.hints.some((h: string) => h.includes("'--restore-data'"))).toBe(true);
    // Nothing on stderr either: the prose form is not printed alongside.
    expect(stderr()).toEqual([]);
  });

  it('rollback --json on success prints only the JSON result (no progress prose)', async () => {
    const sdk = makeSdk();
    await runRollback('dep1', { json: true, noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(JSON.parse(stdout())).toMatchObject({ targetReleaseId: 'r0', previousReleaseId: 'r1', status: 'completed' });
  });

  it('rollback --json reports the local --restore-data/--image-only conflict as JSON', async () => {
    const sdk = makeSdk();
    await runRollback(
      'dep1',
      { json: true, restoreData: true, imageOnly: true, noStream: true },
      { sdk: sdk as unknown as HolaSdk },
    );
    expect(JSON.parse(stdout()).error).toMatchObject({ code: 'ROLLBACK_OPTIONS_CONFLICT' });
    expect(process.exitCode).toBe(1);
  });

  it('without --json the refusal stays prose on stderr', async () => {
    const sdk = makeSdk({
      deployments: {
        rollback: vi.fn(async () => {
          throw new HolaApiError('refused', 409, {
            code: 'CONFLICT',
            details: { code: 'ROLLBACK_REQUIRES_DATA_RESTORE', snapshotAvailable: true },
          });
        }),
      },
    });
    await runRollback('dep1', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(stderr()[0]).toBe('Failed: refused');
    expect(stderr()[1]).toMatch(/^Hint: .*'--restore-data'/);
    expect(stdout()).not.toMatch(/"error"/);
  });

  it('uninstall deletes after confirmation', async () => {
    const sdk = makeSdk();
    const res = await runUninstall(
      'dep1',
      {},
      {
        sdk: sdk as unknown as HolaSdk,
        prompter: scriptedPrompter({ confirm: 'true' }),
        isTTY: true,
      },
    );
    expect(sdk.deployments.byId).toHaveBeenCalledWith('dep1');
    expect(sdk.deployments.delete).toHaveBeenCalledWith('dep1', { force: false });
    expect(res?.uninstalled).toBe('dep1');
    expect(process.exitCode).toBe(0);
  });

  it('uninstall prints the warnings the server returns (spec 010: the device record left to delete)', async () => {
    const sdk = makeSdk({
      deployments: {
        delete: vi.fn(async () => ({ ok: true, warnings: ["Delete the device record 'hola-omnigraph'."] })),
      },
    });
    const lines: string[] = [];
    vi.mocked(console.log).mockImplementation((m?: unknown) => {
      lines.push(String(m));
    });
    await runUninstall('dep1', { yes: true }, { sdk: sdk as unknown as HolaSdk });
    expect(lines).toContain("Warning: Delete the device record 'hola-omnigraph'.");
  });

  // F09: the server refuses to uninstall when it cannot confirm the containers
  // stopped, so `--force` is the explicit separate operation that removes the
  // deployment anyway. It must reach the wire — a flag that is parsed, printed
  // and then dropped would leave an operator with a wedged container unable to
  // remove it and no indication why.
  it('uninstall --force passes force through and says so in the confirmation', async () => {
    const sdk = makeSdk();
    const prompts: string[] = [];
    const prompter = {
      prompt: async (q: { message: string }) => {
        prompts.push(q.message);
        return 'true';
      },
    };
    const res = await runUninstall(
      'dep1',
      { force: true },
      {
        sdk: sdk as unknown as HolaSdk,
        prompter: prompter as unknown as ReturnType<typeof scriptedPrompter>,
        isTTY: true,
      },
    );
    expect(sdk.deployments.delete).toHaveBeenCalledWith('dep1', { force: true });
    expect(prompts[0]).toMatch(/FORCE uninstall/);
    expect(prompts[0]).toMatch(/orphaned/);
    expect(res?.uninstalled).toBe('dep1');
  });

  it('uninstall aborts (no delete) when the confirmation is declined', async () => {
    const sdk = makeSdk();
    const res = await runUninstall(
      'dep1',
      {},
      {
        sdk: sdk as unknown as HolaSdk,
        prompter: scriptedPrompter({ confirm: 'false' }),
        isTTY: true,
      },
    );
    expect(sdk.deployments.delete).not.toHaveBeenCalled();
    expect(res).toBeUndefined();
    // A declined destructive command did nothing, so it must not look like a
    // success (spec 016, #616): "Aborted." and exit 1.
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledWith('Aborted.');
  });

  it('uninstall --yes skips the prompt and deletes', async () => {
    const sdk = makeSdk();
    await runUninstall('dep1', { yes: true }, { sdk: sdk as unknown as HolaSdk });
    // `--yes` skips the prompt; it never implies `--force` (F09). Skipping a
    // confirmation and overriding a safety refusal are different decisions.
    expect(sdk.deployments.delete).toHaveBeenCalledWith('dep1', { force: false });
  });

  it('upgrade passes --app-version through to promote', async () => {
    const sdk = makeSdk();
    const res = await runUpgrade('dep1', { appVersion: '1.3.0', noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.deployments.promote).toHaveBeenCalledWith('dep1', { version: '1.3.0' });
    expect(res?.deploymentId).toBe('dep1');
    expect(process.exitCode).toBe(0);
  });

  // #428: no new CLI flag for channels — the server's default upgrade target is
  // already channel-filtered, and an explicit --app-version outside the
  // deployment's channel comes back as the server's VERSION_NOT_ON_CHANNEL
  // message, printed verbatim (with its PATCH hint) through the existing
  // reportDeployError path.
  it("upgrade surfaces the server's VERSION_NOT_ON_CHANNEL message verbatim and exits 1", async () => {
    const message =
      "Version 1.3.0-rc.1 is on channel 'rc'; deployment dep1 follows 'stable'. " +
      'Change the deployment\'s channel first (dashboard → Channel, or PATCH /api/deployments/dep1 {"channel":"rc"}), then upgrade.';
    const sdk = makeSdk({
      deployments: {
        promote: vi.fn(async () => {
          throw new Error(message);
        }),
      },
    });
    const res = await runUpgrade(
      'dep1',
      { appVersion: '1.3.0-rc.1', noStream: true },
      { sdk: sdk as unknown as HolaSdk },
    );
    expect(res).toBeUndefined();
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(message));
  });

  it('uninstall fails fast (exit 1, no delete) on an unknown deployment', async () => {
    const sdk = makeSdk({
      deployments: {
        byId: vi.fn(async () => {
          throw new Error('HTTP 404 Not Found');
        }),
      },
    });
    const res = await runUninstall('nope', { yes: true }, { sdk: sdk as unknown as HolaSdk });
    expect(res).toBeUndefined();
    expect(sdk.deployments.delete).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  // --- hola#811: a resent DELETE answered 404 after the first copy removed it ---

  // The GET before the DELETE finds the deployment; what the confirming GET
  // after a 404 DELETE answers is the second value.
  const byIdThen = (after: () => unknown) => {
    let n = 0;
    return vi.fn(async () => {
      n += 1;
      if (n === 1) return { id: 'dep1', name: 'Gitea' };
      return after();
    });
  };
  const deleteNotFound = () =>
    vi.fn(async () => {
      throw new HolaApiError('Deployment not found: dep1', 404, { code: 'NOT_FOUND' });
    });
  const getNotFound = () => {
    throw new HolaApiError('Deployment not found: dep1', 404, { code: 'NOT_FOUND' });
  };

  it('uninstall: a DELETE 404 confirmed gone by a second GET is a success that says it was already removed', async () => {
    const sdk = makeSdk({ deployments: { byId: byIdThen(getNotFound), delete: deleteNotFound() } });
    const res = await runUninstall('dep1', { yes: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.deployments.delete).toHaveBeenCalledTimes(1);
    expect(sdk.deployments.byId).toHaveBeenCalledTimes(2);
    expect(res).toEqual({ uninstalled: 'dep1', alreadyRemoved: true });
    expect(process.exitCode).toBe(0);
    expect(console.log).toHaveBeenCalledWith(
      'Uninstalled Gitea: already removed (the server had already completed it).',
    );
    expect(stdout()).toContain('any warnings it carried are not shown');
    expect(stdout()).not.toContain('Uninstalled Gitea.');
    expect(stderr()).toEqual([]);
  });

  it('uninstall --json: a DELETE 404 confirmed gone prints one JSON result marked alreadyRemoved', async () => {
    const sdk = makeSdk({ deployments: { byId: byIdThen(getNotFound), delete: deleteNotFound() } });
    await runUninstall('dep1', { yes: true, json: true }, { sdk: sdk as unknown as HolaSdk });
    const parsed = JSON.parse(stdout());
    expect(parsed).toEqual({
      uninstalled: 'dep1',
      alreadyRemoved: true,
      note: "The server's reply to the first uninstall request was not received, so any warnings it carried are not shown.",
    });
    expect(parsed.error).toBeUndefined();
    expect(stderr()).toEqual([]);
    expect(process.exitCode).toBe(0);
  });

  it('uninstall: a DELETE 404 for a deployment the confirming GET still finds fails and says it still exists', async () => {
    const sdk = makeSdk({
      deployments: { byId: byIdThen(() => ({ id: 'dep1', name: 'Gitea' })), delete: deleteNotFound() },
    });
    const res = await runUninstall('dep1', { yes: true }, { sdk: sdk as unknown as HolaSdk });
    expect(res).toBeUndefined();
    expect(sdk.deployments.byId).toHaveBeenCalledTimes(2);
    expect(process.exitCode).toBe(1);
    expect(stderr().join('\n')).toContain('the deployment still exists: it was not uninstalled');
    expect(stdout()).not.toMatch(/Uninstalled/);
  });

  it('uninstall --json: a DELETE 404 for a deployment that still exists is one JSON error document', async () => {
    const sdk = makeSdk({
      deployments: { byId: byIdThen(() => ({ id: 'dep1', name: 'Gitea' })), delete: deleteNotFound() },
    });
    await runUninstall('dep1', { yes: true, json: true }, { sdk: sdk as unknown as HolaSdk });
    const parsed = JSON.parse(stdout());
    expect(parsed.error).toMatchObject({ code: 'UNINSTALL_NOT_CONFIRMED', details: { deploymentId: 'dep1' } });
    expect(parsed.error.message).toContain('still exists');
    expect(parsed.uninstalled).toBeUndefined();
    expect(stderr()).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('uninstall: a DELETE 404 whose confirming GET fails otherwise is not reported as removed', async () => {
    const sdk = makeSdk({
      deployments: {
        byId: byIdThen(() => {
          throw new HolaApiError('Internal error', 500, { code: 'INTERNAL_ERROR' });
        }),
        delete: deleteNotFound(),
      },
    });
    const res = await runUninstall('dep1', { yes: true }, { sdk: sdk as unknown as HolaSdk });
    expect(res).toBeUndefined();
    expect(process.exitCode).toBe(1);
    expect(stderr().join('\n')).toContain('checking whether it is gone failed: Internal error');
    expect(stdout()).not.toMatch(/Uninstalled/);
  });

  it('uninstall: a DELETE 500 is still a failure and is not double-checked', async () => {
    const sdk = makeSdk({
      deployments: {
        delete: vi.fn(async () => {
          throw new HolaApiError('Internal error', 500, { code: 'INTERNAL_ERROR' });
        }),
      },
    });
    const res = await runUninstall('dep1', { yes: true }, { sdk: sdk as unknown as HolaSdk });
    expect(res).toBeUndefined();
    expect(sdk.deployments.byId).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Internal error'));
    expect(stdout()).not.toMatch(/Uninstalled/);
  });

  it('uninstall --json: a DELETE 500 is the server error as one JSON document, unchanged', async () => {
    const sdk = makeSdk({
      deployments: {
        delete: vi.fn(async () => {
          throw new HolaApiError('Internal error', 500, { code: 'INTERNAL_ERROR' });
        }),
      },
    });
    await runUninstall('dep1', { yes: true, json: true }, { sdk: sdk as unknown as HolaSdk });
    expect(JSON.parse(stdout()).error).toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'Internal error',
    });
    expect(stderr()).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('uninstall: a 404 from the GET before any DELETE is still "Deployment not found" and exits 1', async () => {
    const sdk = makeSdk({ deployments: { byId: notFound() } });
    const res = await runUninstall('nope', { yes: true }, { sdk: sdk as unknown as HolaSdk });
    expect(res).toBeUndefined();
    expect(sdk.deployments.delete).not.toHaveBeenCalled();
    expect(sdk.deployments.byId).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Deployment not found: nope'));
    expect(stdout()).not.toMatch(/already removed/);
    expect(process.exitCode).toBe(1);
  });

  // --- spec 016: explicit confirmation without a terminal (#616) -------------

  it('uninstall without a terminal and without --yes refuses, deletes nothing, exits 1', async () => {
    const sdk = makeSdk();
    const res = await runUninstall('dep1', {}, { sdk: sdk as unknown as HolaSdk, isTTY: false });
    expect(res).toBeUndefined();
    expect(sdk.deployments.delete).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledWith('refusing to uninstall dep1 non-interactively; pass --yes');
  });

  it('rollback --restore-data without a terminal and without --yes refuses before calling the server', async () => {
    const sdk = makeSdk();
    const res = await runRollback(
      'dep1',
      { restoreData: true, noStream: true },
      { sdk: sdk as unknown as HolaSdk, isTTY: false },
    );
    expect(res).toBeUndefined();
    expect(sdk.deployments.rollback).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledWith('refusing to restore data for dep1 non-interactively; pass --yes');
  });

  it('rollback --restore-data declined on a terminal does nothing and exits 1', async () => {
    const sdk = makeSdk();
    await runRollback(
      'dep1',
      { restoreData: true, noStream: true },
      {
        sdk: sdk as unknown as HolaSdk,
        prompter: scriptedPrompter({ confirm: 'false' }),
        isTTY: true,
      },
    );
    expect(sdk.deployments.rollback).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('an image-only rollback needs no confirmation', async () => {
    const sdk = makeSdk();
    await runRollback('dep1', { noStream: true }, { sdk: sdk as unknown as HolaSdk, isTTY: false });
    expect(sdk.deployments.rollback).toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
  });

  // --- spec 016: job failure detail (#619) -----------------------------------

  it('a failed restart prints the job id, its error and the next command', async () => {
    const sdk = makeSdk();
    sdk.jobs.byId = vi.fn(async () => ({ status: 'failed', error: 'container exited with code 137' })) as never;
    await runDeploymentAction('restart', 'dep1', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringMatching(/^Job \S+ failed: container exited with code 137$/),
    );
    expect(console.error).toHaveBeenCalledWith('Next: hola logs dep1');
  });
});
