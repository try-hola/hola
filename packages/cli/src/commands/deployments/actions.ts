import { HolaApiError, HolaSdk } from '@hola/sdk';
import type {
  GetDeploymentResponse,
  PostDeploymentActionResponse,
  RollbackResponse,
  PromoteDeploymentResponse,
} from '@hola/shared';

import { watchJob, reportDeployError, printJsonError, DeployAbort } from '../../lib/deploy-flow';
import { maybeNotifyUpdate } from '../../lib/update-notice';
import type { Prompter } from '../../install/prompter';
import { requireConfirmation, reportConfirmationError } from '../../lib/confirm';
import { reportJobFailure } from '../../lib/job-failure';
import { supersessionLines } from '../../lib/supersession-text';

export interface ActionOptions {
  noStream?: boolean;
  json?: boolean;
}

const ACTION_VERBS: Record<'start' | 'stop' | 'restart', string> = {
  start: 'Starting',
  stop: 'Stopping',
  restart: 'Restarting',
};

/** start/stop/restart a deployment via POST /api/deployments/:id/actions, watching any job. */
export async function runDeploymentAction(
  action: 'start' | 'stop' | 'restart',
  deploymentId: string,
  opts: ActionOptions,
  injected?: { sdk?: HolaSdk },
): Promise<{ jobId?: string; status?: string } | undefined> {
  const sdk = injected?.sdk ?? new HolaSdk();
  // Under --json stdout carries exactly one JSON document (the result or the error),
  // so progress prose is suppressed and errors are reported as JSON, like rollback.
  const out = (m: string) => {
    if (!opts.json) console.log(m);
  };
  try {
    out(`${ACTION_VERBS[action]} ${deploymentId}…`);
    const res = (await sdk.deployments.action(deploymentId, { action })) as PostDeploymentActionResponse;

    let status: string | undefined;
    if (res.jobId && !opts.noStream) {
      status = await watchJob(sdk, res.jobId, (m) => out(m));
    } else if (res.jobId) {
      const job = (await sdk.jobs.byId(res.jobId)) as { status?: string };
      status = job.status ?? 'queued';
    }

    // #619: a failed job names its id, the reason and the next command.
    const failure = await reportJobFailure(sdk, res.jobId, status ?? '', { deploymentId, json: opts.json });
    if (opts.json) {
      console.log(JSON.stringify({ ...res, status, ...(failure?.error ? { error: failure.error } : {}) }, null, 2));
    } else {
      out(status ? `Done (${status}).` : 'Done.');
    }
    if (status === 'failed') process.exitCode = 1;
    await maybeNotifyUpdate(sdk, opts);
    return { jobId: res.jobId, status };
  } catch (err) {
    return reportDeployError(err, { json: opts.json });
  }
}

export interface RollbackOptions extends ActionOptions {
  to?: string;
  reason?: string;
  /** Also restore the pre-upgrade data snapshot taken when the target release
   *  was last active (#284 Phase 1, #584). */
  restoreData?: boolean;
  /** Acknowledge an image-only rollback across a one-way upgrade, which the
   *  server otherwise refuses (ROLLBACK_REQUIRES_DATA_RESTORE, #584). */
  imageOnly?: boolean;
  /** Skip the confirmation `--restore-data` asks for (spec 016, #616). */
  yes?: boolean;
}

export interface UpgradeOptions extends ActionOptions {
  /** Target catalog version (default: the deployment's latest available version). */
  appVersion?: string;
  /** Force a pre-upgrade snapshot even when the target doesn't require one. */
  snapshot?: boolean;
  /** Answers to the upgrade's grant delta (spec 012): repeatable or comma-separated ids. */
  grant?: string | string[];
  declineGrant?: string | string[];
  acceptElevated?: string | string[];
  declineElevated?: string | string[];
  /** Spec 024: confirm an explicit superseded target / the operator's known-exploited override. */
  allowSuperseded?: boolean;
  allowExploited?: boolean;
}

/** One grant-answer field for the promote body, omitted when the flag was not given. */
function answerList<K extends string>(key: K, value?: string | string[]): Partial<Record<K, string[]>> {
  const ids =
    value === undefined
      ? []
      : [
          ...new Set(
            (Array.isArray(value) ? value : [value])
              .flatMap((v) => String(v).split(','))
              .map((v) => v.trim())
              .filter(Boolean),
          ),
        ];
  return ids.length ? ({ [key]: ids } as Partial<Record<K, string[]>>) : {};
}

/** Upgrade a deployment to a newer catalog version via POST /api/deployments/:id/promote.
 *  The server carries the current env/secrets forward and runs the upgrade skip-guard +
 *  pre-upgrade snapshot before switching the active release. */
export async function runUpgrade(
  deploymentId: string,
  opts: UpgradeOptions,
  injected?: { sdk?: HolaSdk },
): Promise<PromoteDeploymentResponse | undefined> {
  const sdk = injected?.sdk ?? new HolaSdk();
  // Under --json stdout carries exactly one JSON document (the result or the error),
  // so progress prose is suppressed and errors are reported as JSON, like rollback.
  const out = (m: string) => {
    if (!opts.json) console.log(m);
  };
  try {
    out(`Upgrading ${deploymentId}${opts.appVersion ? ` to ${opts.appVersion}` : ' to the latest version'}…`);
    const res = (await sdk.deployments.promote(deploymentId, {
      ...(opts.appVersion ? { version: opts.appVersion } : {}),
      ...(opts.snapshot ? { snapshot: true } : {}),
      ...answerList('grants', opts.grant),
      ...answerList('declinedGrants', opts.declineGrant),
      ...answerList('elevatedConsents', opts.acceptElevated),
      ...answerList('declinedElevated', opts.declineElevated),
      ...(opts.allowSuperseded ? { allowSuperseded: true } : {}),
      ...(opts.allowExploited ? { allowExploited: true } : {}),
    })) as PromoteDeploymentResponse;

    let status: string | undefined;
    if (res.jobId && !opts.noStream) {
      status = await watchJob(sdk, res.jobId, (m) => out(m));
    } else if (res.jobId) {
      const job = (await sdk.jobs.byId(res.jobId)) as { status?: string };
      status = job.status ?? 'queued';
    }

    // #619: a failed job names its id, the reason and the next command.
    const failure = await reportJobFailure(sdk, res.jobId, status ?? '', { deploymentId, json: opts.json });
    if (opts.json) {
      console.log(JSON.stringify({ ...res, status, ...(failure?.error ? { error: failure.error } : {}) }, null, 2));
    } else {
      out(status ? `Done (${status}).` : 'Done.');
    }
    if (status === 'failed') process.exitCode = 1;
    await maybeNotifyUpdate(sdk, opts);
    return res;
  } catch (err) {
    return reportDeployError(err, { json: opts.json });
  }
}

/** Roll a deployment back via POST /api/deployments/:id/rollback, watching the job. */
export async function runRollback(
  deploymentId: string,
  opts: RollbackOptions,
  injected?: { sdk?: HolaSdk; prompter?: Prompter; isTTY?: boolean },
): Promise<RollbackResponse | undefined> {
  const sdk = injected?.sdk ?? new HolaSdk();
  // Under --json stdout carries exactly one JSON document (the result, or the
  // refusal via reportDeployError), so the progress prose is suppressed.
  const out = (m: string) => {
    if (!opts.json) console.log(m);
  };
  try {
    if (opts.restoreData && opts.imageOnly) {
      const message = '--restore-data and --image-only are mutually exclusive: pick one.';
      if (opts.json) printJsonError({ code: 'ROLLBACK_OPTIONS_CONFLICT', message });
      else console.error(message);
      process.exitCode = 1;
      return undefined;
    }
    // Restoring data overwrites the app's current data with the snapshot: a
    // destructive step that must be confirmed (spec 016, #616).
    if (opts.restoreData) {
      await requireConfirmation({
        yes: opts.yes,
        action: `restore data for ${deploymentId}`,
        message: `Roll back ${deploymentId} and REPLACE its current data with the pre-upgrade snapshot? Changes made since that upgrade are lost.`,
        prompter: injected?.prompter,
        isTTY: injected?.isTTY,
      });
    }
    out(
      `Rolling back ${deploymentId}${opts.to ? ` to ${opts.to}` : ' to the previous release'}` +
        `${opts.restoreData ? ', restoring its pre-upgrade data snapshot' : opts.imageOnly ? ' (image only)' : ''}…`,
    );
    const res = (await sdk.deployments.rollback(deploymentId, {
      ...(opts.to ? { targetReleaseId: opts.to } : {}),
      ...(opts.reason ? { reason: opts.reason } : {}),
      ...(opts.restoreData ? { restoreData: true } : {}),
      ...(opts.imageOnly ? { imageOnly: true } : {}),
    })) as RollbackResponse;
    out(`Target release ${res.targetReleaseId} (was ${res.previousReleaseId}).`);
    // Spec 024: a rollback onto a superseded version is warned, never refused.
    if (res.supersession && !opts.json) {
      for (const line of supersessionLines(res.supersession, 'rollback')) console.error(line);
    }

    let status: string | undefined;
    if (res.jobId && !opts.noStream) {
      status = await watchJob(sdk, res.jobId, (m) => out(m));
    } else if (res.jobId) {
      const job = (await sdk.jobs.byId(res.jobId)) as { status?: string };
      status = job.status ?? 'queued';
    }

    // #619: a failed job names its id, the reason and the next command.
    const failure = await reportJobFailure(sdk, res.jobId, status ?? '', { deploymentId, json: opts.json });
    if (opts.json) {
      console.log(JSON.stringify({ ...res, status, ...(failure?.error ? { error: failure.error } : {}) }, null, 2));
    } else {
      out(status ? `Done (${status}).` : 'Done.');
    }
    if (status === 'failed') process.exitCode = 1;
    await maybeNotifyUpdate(sdk, opts);
    return res;
  } catch (err) {
    if (reportConfirmationError(err, opts.json)) return undefined;
    return reportDeployError(err, { json: opts.json });
  }
}

export interface UninstallOptions {
  yes?: boolean;
  json?: boolean;
  /**
   * Remove the deployment even when its containers cannot be confirmed stopped
   * (F09). The plain uninstall refuses in that case rather than deleting the
   * data root out from under a live database; this is the explicit way past it
   * for a genuinely wedged container, and it can orphan containers.
   */
  force?: boolean;
}

/** The server's own "not found" answer (HTTP 404), as opposed to any other failure. */
function isNotFound(err: unknown): err is HolaApiError {
  return err instanceof HolaApiError && err.status === 404;
}

const ALREADY_REMOVED_NOTE =
  "The server's reply to the first uninstall request was not received, so any warnings it carried are not shown.";

/**
 * hola#811: the uninstall DELETE answered 404 for a deployment the CLI's own GET
 * had just found. The HTTP client can resend a DELETE whose connection closed
 * before the reply arrived, and the server's DELETE is not idempotent, so that
 * 404 can be the answer to a second copy after the first one completed. Read the
 * deployment again to tell the cases apart: still absent means it was removed,
 * still present means the uninstall did not happen. Returns only when it is gone.
 */
async function confirmRemoved(sdk: HolaSdk, deploymentId: string, deleteError: HolaApiError): Promise<void> {
  try {
    await sdk.deployments.byId(deploymentId);
  } catch (err) {
    if (isNotFound(err)) return;
    const msg = err instanceof Error ? err.message : String(err);
    throw new DeployAbort(
      `The uninstall of ${deploymentId} was answered "${deleteError.message}", and checking whether it is gone failed: ${msg}. ` +
        `Check it with 'hola show ${deploymentId}' once the API answers.`,
      { code: 'UNINSTALL_NOT_CONFIRMED', details: { deploymentId } },
    );
  }
  throw new DeployAbort(
    `The uninstall of ${deploymentId} was answered "${deleteError.message}", but the deployment still exists: it was not uninstalled. ` +
      `Check it with 'hola show ${deploymentId}'.`,
    { code: 'UNINSTALL_NOT_CONFIRMED', details: { deploymentId } },
  );
}

/**
 * Uninstall a deployment via DELETE /api/deployments/:id — stops its containers,
 * deprovisions auth, and removes its record, releases, and data. Destructive and
 * synchronous (no job to watch); confirms first unless `--yes`.
 */
export async function runUninstall(
  deploymentId: string,
  opts: UninstallOptions,
  injected?: { sdk?: HolaSdk; prompter?: Prompter; isTTY?: boolean },
): Promise<{ uninstalled: string; alreadyRemoved?: true } | undefined> {
  const sdk = injected?.sdk ?? new HolaSdk();
  // Under --json stdout carries exactly one JSON document (the result or the error),
  // so progress prose is suppressed and errors are reported as JSON, like rollback.
  const out = (m: string) => {
    if (!opts.json) console.log(m);
  };
  try {
    // Resolve the name up front: confirms the deployment exists (fail fast on a
    // typo'd id) and makes the confirmation prompt unambiguous.
    let name = deploymentId;
    try {
      const dep = (await sdk.deployments.byId(deploymentId)) as GetDeploymentResponse;
      if (dep?.name) name = dep.name;
    } catch (err) {
      return reportDeployError(err, { json: opts.json });
    }

    // Without a terminal and without --yes this refuses (exit 1) instead of
    // printing "Aborted." and exiting 0 like a success (#616).
    await requireConfirmation({
      yes: opts.yes,
      action: `uninstall ${deploymentId}`,
      message: opts.force
        ? `FORCE uninstall ${name} (${deploymentId})? This removes its data and auth even if its containers cannot be stopped, which can leave them orphaned.`
        : `Uninstall ${name} (${deploymentId})? This removes its containers, data, and auth.`,
      prompter: injected?.prompter,
      isTTY: injected?.isTTY,
    });

    out(opts.force ? `Force-uninstalling ${deploymentId}…` : `Uninstalling ${deploymentId}…`);
    let result: Awaited<ReturnType<HolaSdk['deployments']['delete']>>;
    let alreadyRemoved = false;
    try {
      result = await sdk.deployments.delete(deploymentId, { force: opts.force === true });
    } catch (err) {
      if (!isNotFound(err)) throw err;
      await confirmRemoved(sdk, deploymentId, err);
      alreadyRemoved = true;
      result = undefined;
    }
    // What is left for the operator to do by hand (spec 010: the private-ingress
    // device record to delete in the Tailscale admin console). Never dropped.
    const warnings = Array.isArray(result?.warnings) ? result.warnings : [];

    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            uninstalled: deploymentId,
            ...(alreadyRemoved ? { alreadyRemoved: true, note: ALREADY_REMOVED_NOTE } : {}),
            ...(warnings.length ? { warnings } : {}),
          },
          null,
          2,
        ),
      );
    } else if (alreadyRemoved) {
      out(`Uninstalled ${name}: already removed (the server had already completed it).`);
      out(`Note: ${ALREADY_REMOVED_NOTE}`);
    } else {
      out(`Uninstalled ${name}.`);
      for (const w of warnings) out(`Warning: ${w}`);
    }
    await maybeNotifyUpdate(sdk, opts);
    return { uninstalled: deploymentId, ...(alreadyRemoved ? { alreadyRemoved: true } : {}) };
  } catch (err) {
    if (reportConfirmationError(err, opts.json)) return undefined;
    return reportDeployError(err, { json: opts.json });
  }
}
