import { HolaApiError, HolaSdk } from '@hola/sdk';
import { API } from '@hola/shared';
import type { CreateDeploymentFromDraftResponse, GetDraftResponse, PreflightDraftRequest } from '@hola/shared';

import { redactForDisplay } from './redact';
import { connectionHint } from './saved-credentials';
import { streamSSE } from './sse';

/** Raised after a user-facing failure has been reported; callers set the exit code. */
export class DeployAbort extends Error {
  /** `code`/`details` ride the `--json` error document (e.g. spec 024's SUPERSEDED_VERSION). */
  constructor(
    message: string,
    readonly info: { code?: string; details?: unknown } = {},
  ) {
    super(message);
  }
}

export interface DeployResult {
  deploymentId: string;
  releaseId: string;
  jobId?: string;
  status: string;
  /** Release channel the new deployment follows (#428); `stable` when absent
   *  on the create response (older server, or the deployment is on stable). */
  channel?: string;
}

/**
 * The shared tail of every deploy: validate → preflight → finalize → create
 * deployment → watch the job. Used by `install` (draft seeded from the
 * catalog). Throws `DeployAbort` on validation/preflight failure (after
 * reporting it).
 */
export async function finalizeAndDeploy(
  sdk: HolaSdk,
  draftId: string,
  opts: {
    name?: string;
    strict?: boolean;
    noStream?: boolean;
    allowMultiple?: boolean;
    profiles?: string[];
    grants?: string[];
    elevatedConsents?: string[];
    /** Spec 024: confirm a superseded version / the operator's known-exploited override. */
    allowSuperseded?: boolean;
    allowExploited?: boolean;
  },
  out: (msg: string) => void,
): Promise<DeployResult> {
  out('Validating…');
  const report = (await sdk.drafts.validate(draftId)) as {
    ok?: boolean;
    errors?: Array<{ message: string }>;
    warnings?: Array<{ message: string }>;
  };
  for (const w of report.warnings ?? []) out(`  warning: ${w.message}`);
  if (report.errors?.length) {
    for (const e of report.errors) console.error(`  error: ${e.message}`);
    if (opts.strict || report.ok === false) throw new DeployAbort('Validation failed.');
  }

  out('Preflight…');
  // The intended install (spec 015, hola#453): preflight judges the host and
  // single-instance guard for THIS name, the way create will.
  const intended: PreflightDraftRequest = {};
  if (opts.name) intended.name = opts.name;
  if (opts.allowMultiple !== undefined) intended.allowMultiple = opts.allowMultiple;
  const preflight = (await sdk.drafts.preflight(draftId, intended)) as {
    ok?: boolean;
    checks?: Array<{ name: string; status: string; detail?: string }>;
  };
  for (const c of preflight.checks ?? []) {
    if (c.status !== 'pass') out(`  ${c.status}: ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
  }
  // `preflight.ok` is the server's "everything perfect" flag — it is false on ANY
  // non-pass check, including advisory WARNINGS (disk under the 2 GB soft threshold,
  // an image not yet pulled locally, an unconventional env-var name). Those must not
  // block a normal install — only a hard `fail` check does (Docker down, a port or
  // routing conflict, an env ERROR). `--strict` still gates on the full `ok` flag
  // for callers (e.g. CI) that want a spotless preflight.
  const hardFail = (preflight.checks ?? []).some((c) => c.status === 'fail');
  if (opts.strict ? preflight.ok === false : hardFail) {
    // The reasons ride the abort itself: `--json` silences `out`, so the check lines
    // above never reach a JSON caller, and the one error document must say why.
    const blocking = (preflight.checks ?? []).filter(
      (c) => c.status !== 'pass' && (opts.strict || c.status === 'fail'),
    );
    throw new DeployAbort(preflightFailureMessage(blocking), {
      code: 'PREFLIGHT_FAILED',
      details: { checks: blocking },
    });
  }

  out('Finalizing…');
  await sdk.drafts.finalize(draftId);

  // Name the host the install will claim (spec 015, hola#624, FR-013): any
  // `${HOLA_APP_HOST}` value resolves to it. Printed with or without `--name`
  // (#649). Best-effort: an older server or a failed lookup just skips the line.
  const host = await intendedHost(sdk, draftId, opts.name);
  if (host) out(`Host: ${host}`);

  out('Creating deployment…');
  const dep = (await sdk.deployments.create({
    draftId,
    name: opts.name,
    allowMultiple: opts.allowMultiple,
    profiles: opts.profiles,
    grants: opts.grants,
    elevatedConsents: opts.elevatedConsents,
    ...(opts.allowSuperseded ? { allowSuperseded: true } : {}),
    ...(opts.allowExploited ? { allowExploited: true } : {}),
  })) as CreateDeploymentFromDraftResponse;
  out(`Deployment ${dep.deploymentId} created (release ${dep.releaseId}).`);

  let status = 'created';
  if (dep.jobId && !opts.noStream) {
    status = await watchJob(sdk, dep.jobId, out);
  } else if (dep.jobId) {
    const job = (await sdk.jobs.byId(dep.jobId)) as { status?: string };
    status = job.status ?? 'queued';
  }

  return { deploymentId: dep.deploymentId, releaseId: dep.releaseId, jobId: dep.jobId, status, channel: dep.channel };
}

/** `Preflight failed: <check>: <detail>; …` for the checks that blocked the install. */
function preflightFailureMessage(checks: Array<{ name: string; status: string; detail?: string }>): string {
  if (checks.length === 0) return 'Preflight failed.';
  return `Preflight failed: ${checks.map((c) => `${c.name}${c.detail ? `: ${c.detail}` : ` (${c.status})`}`).join('; ')}`;
}

/**
 * The `<subdomain>.<base>` the install will claim, or undefined. Without a
 * name, create derives the subdomain from the draft's app id (deployment.ts
 * `deriveSubdomain`) — the install-by-ref path, which passes no name. A
 * nameless draft that restores a copy is the one exception: create then
 * defaults to the restored copy's own subdomain, which only the server
 * knows, so no host is guessed. `hola install` never reaches it (a catalog
 * install, the only one that restores, always passes a name).
 */
async function intendedHost(sdk: HolaSdk, draftId: string, name: string | undefined): Promise<string | undefined> {
  try {
    let label = name;
    if (!label) {
      const draft = (await sdk.drafts.byId(draftId)) as Partial<GetDraftResponse> | undefined;
      if (draft?.restoreFrom || typeof draft?.appId !== 'string' || !draft.appId) return undefined;
      label = draft.appId;
    }
    const res = await sdk.deployments.subdomainAvailable(label);
    return typeof res?.host === 'string' && res.host ? res.host : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The note for a catalog miss the server retried after a refresh (#614), from
 * `details.catalogRefreshed` / `details.refreshError` — or undefined.
 */
export function catalogRefreshNote(details: unknown): string | undefined {
  if (!details || typeof details !== 'object') return undefined;
  const d = details as { catalogRefreshed?: unknown; refreshError?: unknown };
  const why = typeof d.refreshError === 'string' && d.refreshError ? redactForDisplay(d.refreshError) : undefined;
  if (d.catalogRefreshed === true) {
    return why
      ? `the catalog was refreshed, but some sources failed (${why}). Check them with 'hola refresh'.`
      : `the catalog was refreshed, so this is what the catalog publishes now. List versions with 'hola catalog'.`;
  }
  if (d.catalogRefreshed === false) {
    return `catalog refresh failed${why ? ` (${why})` : ''}; the cached catalog was used. Retry with 'hola refresh'.`;
  }
  return undefined;
}

/**
 * The operator-facing sentence for a platform-floor refusal (spec 015,
 * hola#417), from the error's structured `details` — or undefined when the
 * error is not one.
 */
export function platformCompatHint(details: unknown): string | undefined {
  if (!details || typeof details !== 'object') return undefined;
  const d = details as { code?: unknown; required?: unknown; running?: unknown; newestCompatible?: unknown };
  const required = typeof d.required === 'string' ? d.required : undefined;
  const running = typeof d.running === 'string' ? d.running : 'an unknown version';
  const fallback =
    typeof d.newestCompatible === 'string'
      ? ` The newest version this host can run is ${d.newestCompatible} (--app-version ${d.newestCompatible}).`
      : '';
  if (d.code === 'HOLA_VERSION_TOO_OLD' && required) {
    return `Hint: requires Hola ≥ ${required} (this host runs ${running}). Upgrade Hola, or install an earlier version of this app.${fallback}`;
  }
  if (d.code === 'HOLA_VERSION_UNKNOWN' && required) {
    return `Hint: requires Hola ≥ ${required}, and this host cannot report its own version. Repair or reinstall Hola, or install an earlier version of this app.${fallback}`;
  }
  if (d.code === 'MIN_HOLA_VERSION_MALFORMED') {
    return 'Hint: this app version declares a Hola requirement this host cannot read. Install a different version of this app.';
  }
  return undefined;
}

/**
 * Exit code for "the job's outcome is unknown" (hola#790): the CLI lost contact
 * with the API while following a job and could not learn how it ended. Distinct
 * from 1 (the command or the job failed) so a script can tell "it failed" from
 * "go and look". 3 is the code the qualification harness already uses for a
 * run that could not reach a verdict.
 */
export const EXIT_OUTCOME_UNKNOWN = 3;

/**
 * The API stayed unreachable while following a job, past every retry (hola#790).
 * The job itself may still be running or may have finished: the message says
 * so, never that it failed.
 */
export class JobOutcomeUnknownError extends Error {
  constructor(
    readonly jobId: string,
    readonly deploymentId: string | undefined,
    readonly lastError: unknown,
  ) {
    const why = lastError instanceof Error ? lastError.message : String(lastError);
    super(
      `Lost contact with the Hola API while following job ${jobId} (${why}). ` +
        `The job's outcome is unknown: it may still be running, or it may have finished.`,
    );
    this.name = 'JobOutcomeUnknownError';
  }
}

/**
 * Whether an error reading a job is worth retrying (hola#790): the API could
 * not be reached or answered from a proxy that could not reach it (a dropped
 * connection, a timeout, a 502/503/504 while the server is busy restarting
 * containers). A refusal the API itself made (401, 404, …) is not.
 */
export function isTransientApiError(err: unknown): boolean {
  if (err instanceof HolaApiError) return [408, 429, 502, 503, 504].includes(err.status);
  const msg =
    err instanceof Error
      ? `${err.name} ${err.message} ${String((err as { cause?: unknown }).cause ?? '')}`
      : String(err);
  return /fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|EAI_AGAIN|socket hang up|network|timed? ?out|terminated|other side closed/i.test(
    msg,
  );
}

/** How `watchJob` rides out an unreachable API (hola#790). Overridable for tests. */
export interface WatchJobRetry {
  /** Consecutive failed reads tolerated before giving up. Default 60 (about two minutes with the default delay). */
  attempts?: number;
  /** Wait between failed reads, in ms. Default 2000. */
  delayMs?: number;
}

/**
 * Stream job logs and poll until the job reaches a terminal state.
 *
 * A transient failure reading the job (hola#790) is retried, so a server busy
 * restarting containers, or a proxy answering 502 meanwhile, does not end the
 * command with a false failure; the job's real outcome is reported once the
 * API answers again. Past the retry budget it throws
 * {@link JobOutcomeUnknownError}, which `reportDeployError` reports as an
 * unknown outcome with exit code {@link EXIT_OUTCOME_UNKNOWN}. The log stream is
 * best-effort throughout: a dropped stream never decides the outcome.
 */
export async function watchJob(
  sdk: HolaSdk,
  jobId: string,
  out: (msg: string) => void,
  retry: WatchJobRetry = {},
): Promise<string> {
  const base = process.env.HOLA_API_URL || 'http://localhost:3001';
  const token = process.env.HOLA_TOKEN;
  const controller = new AbortController();

  const streaming = streamSSE(
    `${base}${API.jobs.logs(jobId)}`,
    { headers: token ? { Authorization: `Bearer ${token}` } : undefined, signal: controller.signal },
    (msg) => {
      try {
        const evt = JSON.parse(msg.data) as { data?: { message?: string } };
        if (evt?.data?.message) out(`  ${evt.data.message}`);
      } catch {
        // ignore non-JSON frames (heartbeats)
      }
    },
  ).catch(() => {
    /* aborted or stream error — non-fatal */
  });

  const attempts = retry.attempts ?? 60;
  const delayMs = retry.delayMs ?? 2000;
  let failures = 0;
  let deploymentId: string | undefined;
  try {
    for (;;) {
      let job: { status?: string; deploymentId?: string };
      try {
        job = (await sdk.jobs.byId(jobId)) as { status?: string; deploymentId?: string };
      } catch (err) {
        if (!isTransientApiError(err)) throw err;
        failures += 1;
        if (failures > attempts) throw new JobOutcomeUnknownError(jobId, deploymentId, err);
        if (failures === 1) {
          out(`  Could not reach the Hola API (${err instanceof Error ? err.message : String(err)}); retrying…`);
        }
        await sleep(delayMs);
        continue;
      }
      if (failures > 0) out('  Reconnected to the Hola API.');
      failures = 0;
      if (typeof job.deploymentId === 'string') deploymentId = job.deploymentId;
      const status = job.status ?? 'queued';
      if (status === 'completed' || status === 'failed') {
        return status;
      }
      await sleep(500);
    }
  } finally {
    controller.abort();
    await streaming;
  }
}

/**
 * Whether an error is an API 401. The SDK now throws `HolaApiError` carrying the
 * server's OWN message ("Authentication required" / "Invalid key"), which no
 * longer contains the status or the word "unauthorized" the old
 * `HTTP <status> <statusText>` message did — so the status is checked first and
 * the text sniff only remains as the fallback for non-SDK/legacy errors.
 */
export function isUnauthorizedError(err: unknown): boolean {
  if (err instanceof HolaApiError && err.status === 401) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /401|unauthor/i.test(msg);
}

/**
 * Map a CLI error to a friendly message + non-zero exit code. Returns
 * undefined. With `json`, the failure is printed as one JSON document instead
 * (`printJsonError`).
 */
export function reportDeployError(err: unknown, opts: { json?: boolean } = {}): undefined {
  process.exitCode = 1;
  if (err instanceof DeployAbort) {
    if (opts.json)
      printJsonError({
        ...(err.info.code ? { code: err.info.code } : {}),
        message: err.message,
        ...(err.info.details !== undefined ? { details: err.info.details } : {}),
      });
    else console.error(err.message);
    return undefined;
  }
  // hola#790: the job was followed until the API stopped answering. Not a
  // failure: say the outcome is unknown, how to look, and exit distinctly.
  if (err instanceof JobOutcomeUnknownError) {
    process.exitCode = EXIT_OUTCOME_UNKNOWN;
    const check = err.deploymentId
      ? `Check it once the API answers: 'hola show ${err.deploymentId}' (status) and 'hola logs ${err.deploymentId}'.`
      : `Check it once the API answers: 'hola deployments' lists every app's status.`;
    const hints = [check];
    if (!(err.lastError instanceof HolaApiError)) hints.push(connectionHint().replace(/^Hint: /, ''));
    if (opts.json)
      printJsonError({ code: 'JOB_OUTCOME_UNKNOWN', message: err.message, details: { jobId: err.jobId } }, hints);
    else {
      console.error(err.message);
      for (const h of hints) console.error(`Hint: ${h}`);
    }
    return undefined;
  }
  const msg = err instanceof Error ? err.message : String(err);
  // Hints are collected rather than printed so `--json` can carry them inside
  // the one JSON document instead of interleaving prose with it.
  const hints: string[] = [];
  const hint = (m: string) => {
    hints.push(m.replace(/^Hint: /, ''));
  };
  if (isUnauthorizedError(err)) hint('Hint: set HOLA_TOKEN to your admin API key.');
  // #614: the server refreshes the catalog once before reporting a missing
  // app/version, and says whether that refresh happened.
  const refreshNote = catalogRefreshNote(err instanceof HolaApiError ? err.details : undefined);
  if (refreshNote) hint(`Hint: ${refreshNote}`);
  if (/fetch failed|ECONNREFUSED|network|connect/i.test(msg)) hint(connectionHint());

  // Structured ALREADY_INSTALLED conflict (spec 005, contracts/cli.md): the
  // server names the existing copy in `details` rather than in the message
  // (which is deliberately surface-neutral, SC-003 — it contains none of
  // these flags itself), so the hint is built from `details`, not sniffed
  // from the message text.
  const details =
    err instanceof HolaApiError
      ? (err.details as
          | {
              code?: string;
              existing?: { id: string; name: string; channel: string };
              channelPublished?: boolean;
              // Restore-on-install (spec 007, contracts/cli.md).
              candidateVersion?: string;
              targetVersion?: string;
              suggestedVersion?: string;
              missingKeys?: string[];
              required?: string[];
              candidateId?: string;
              candidateName?: string;
              subdomain?: string;
              // The install that was refused was also restoring (#493).
              restore?: { candidateId: string; candidateIsExisting: boolean };
              // ROLLBACK_REQUIRES_DATA_RESTORE (#584).
              snapshotAvailable?: boolean;
              boundaryVersions?: string[];
              // TAILSCALE_SERVICE_NAME_TAKEN (spec 010).
              deploymentId?: string;
              // TAILSCALE_ONLY_UNSUPPORTED_AUTH / TAILSCALE_ONLY_NOT_CONNECTED (#596).
              authMode?: string;
              state?: string;
              // GRANT_CONSENT_REQUIRED / ELEVATED_CONSENT_REQUIRED (spec 012).
              unanswered?: Array<{ id: string; kind: string; impact?: string }>;
              elevated?: Array<{ id: string; reason?: string; impact?: string }>;
            }
          | undefined)
      : undefined;
  // Spec 010: the 400 codes are top-level, the 409 ones ride `details.code`
  // under a CONFLICT envelope; either way one code decides the hint.
  const tsCode = details?.code ?? (err instanceof HolaApiError ? err.code : undefined);
  if (details?.code === 'ALREADY_INSTALLED' && details.existing) {
    const { id, name, channel } = details.existing;
    if (details.restore) {
      // #493: `--restore-from` names a source that is still running, so for a
      // single-instance app this refusal is the NORMAL outcome of the restore
      // path rather than an edge case — and the channel advice below is no
      // route to a restore. Pair the two flags instead. Not implied by the
      // restore choice on purpose: the restored copy comes up live beside the
      // source, with the source's credentials, so it is the operator's call.
      const alongside = details.restore.candidateIsExisting ? 'it' : `'${name}' (${id})`;
      hint(
        `Hint: restoring from '${details.restore.candidateId}' leaves that copy running, so this install is a ` +
          `SECOND live copy of the app alongside ${alongside} — which this app is not marked for. Confirm it ` +
          `deliberately: re-run with '--allow-multiple' and a '--name' that differs from the source's.`,
      );
    } else {
      const channelClause = details.channelPublished
        ? `install a separate copy on another published channel with '--channel <name>', `
        : '';
      hint(
        `Hint: '${name}' (${id}) already follows ${channel}. Switch it with 'hola channel ${id} <channel>', ` +
          channelClause +
          `or force a second copy with '--allow-multiple --name ${name}-2'.`,
      );
    }
  }
  // Restore-on-install refusals (spec 007): one branch per `RESTORE_*` code,
  // hints built from `details` alone — never from the message, for the same
  // reason as ALREADY_INSTALLED above (contracts/cli.md's mapping table).
  else if (details?.code === 'RESTORE_SOURCE_NEWER') {
    hint(
      `Hint: this candidate was captured on ${details.candidateVersion ?? 'a newer version'}, newer than ` +
        `${details.targetVersion ?? 'the version being installed'}. Install ${details.candidateVersion ?? 'that version'} instead: ` +
        `--app-version ${details.candidateVersion ?? '<candidateVersion>'}.`,
    );
  } else if (details?.code === 'RESTORE_UPGRADE_PATH' && details.suggestedVersion) {
    hint(
      `Hint: install ${details.suggestedVersion} first (--app-version ${details.suggestedVersion}), restore there, then promote.`,
    );
  } else if (details?.code === 'RESTORE_ENV_REQUIRED') {
    hint(
      `Hint: this app cannot restore without its captured configuration` +
        (details.missingKeys?.length ? ` (${details.missingKeys.join(', ')})` : '') +
        `. Pick a candidate with an environment record, or use --carry-env.`,
    );
  } else if (details?.code === 'RESTORE_ACK_REQUIRED' && details.required?.length) {
    hint(`Hint: add ${details.required.map((c) => `--ack ${c}`).join(' ')} to proceed.`);
  } else if (details?.code === 'RESTORE_CANDIDATE_GONE' || details?.code === 'RESTORE_CANDIDATE_BUSY') {
    hint('Hint: the candidate changed since it was chosen. Re-read the current set with --restore-list.');
  } else if (details?.code === 'RESTORE_NOT_SUPPORTED') {
    hint('Hint: install-by-ref cannot restore — use the catalog install path instead.');
  } else if (details?.code === 'RESTORE_NOT_ACCEPTED') {
    hint('Hint: this app has not declared that it can be restored; install it fresh and move data in yourself.');
  } else if (details?.code === 'RESTORE_ADDRESS_REQUIRED') {
    // #490: the restore would have defaulted to an address the candidate still
    // holds. The address is the operator's call, so name what is in the way and
    // ask for one — never invent a suffixed slug on their behalf.
    hint(
      `Hint: ${details.candidateName ? `'${details.candidateName}'` : 'the restore source'} still uses ` +
        `${details.subdomain ? `'${details.subdomain}'` : 'that address'}. Give the restored copy its own address ` +
        `with --name (e.g. --name ${details.subdomain ? `${details.subdomain}-restored` : 'myapp-restored'}).`,
    );
  }
  // Spec 012: an upgrade that adds privileges, or an install declaring an
  // elevated permission, needs an explicit answer per grant. The flags are
  // built from `details`, one per id, so nothing is answered wholesale.
  else if (details?.code === 'GRANT_CONSENT_REQUIRED' && details.unanswered?.length) {
    for (const g of details.unanswered) hint(`Hint: ${g.id} — ${g.impact ?? 'needs an answer'}`);
    const flag = (g: { id: string; kind: string }, yes: boolean) =>
      g.kind === 'elevated'
        ? `--${yes ? 'accept' : 'decline'}-elevated ${g.id}`
        : `--${yes ? 'grant' : 'decline-grant'} ${g.id}`;
    hint(
      `Hint: answer each one: consent with ${details.unanswered.map((g) => flag(g, true)).join(' ')}, ` +
        `or decline with ${details.unanswered.map((g) => flag(g, false)).join(' ')}.`,
    );
  } else if (details?.code === 'ELEVATED_CONSENT_REQUIRED' && details.elevated?.length) {
    for (const g of details.elevated) hint(`Hint: ${g.id} — ${g.reason ?? ''}${g.impact ? ` (${g.impact})` : ''}`);
    hint(
      `Hint: after reviewing the host impact, add ${details.elevated.map((g) => `--accept-elevated ${g.id}`).join(' ')}.`,
    );
  }
  // #584: an image-only rollback across a one-way (data-migrating) upgrade.
  // Built from `details`, like the codes above: whether a snapshot exists
  // decides which of the two ways forward is actually available.
  else if (details?.code === 'ROLLBACK_REQUIRES_DATA_RESTORE') {
    const crossing = details.boundaryVersions?.length ? ` (${details.boundaryVersions.join(', ')})` : '';
    if (details.snapshotAvailable) {
      hint(
        `Hint: the upgrade being rolled back${crossing} migrated this app's data, and a pre-upgrade snapshot ` +
          `exists. Re-run with '--restore-data' to restore it along with the release.`,
      );
    } else {
      hint(
        `Hint: the upgrade being rolled back${crossing} migrated this app's data, and no pre-upgrade snapshot ` +
          `exists to restore, so the older release will likely fail to start. Re-run with '--image-only' only ` +
          `if you know it can read the migrated data.`,
      );
    }
  }
  // Private Tailscale ingress (spec 010). Hints never mention the credential.
  else if (tsCode === 'TAILSCALE_SERVICE_NAME_TAKEN') {
    hint(
      `Hint: that Tailscale Service name is already used by ${details?.deploymentId ? `deployment ${details.deploymentId}` : 'another deployment on this host'}. ` +
        `Choose a different --service, or free it with 'hola tailscale disable ${details?.deploymentId ?? '<deploymentId>'}'.`,
    );
  } else if (tsCode === 'TAILSCALE_FORWARD_AUTH_ACK_REQUIRED') {
    hint(
      'Hint: this app is gated by forward-auth at its normal address, and the private address does not pass through that gate. ' +
        'Re-run with --ack-forward-auth to confirm you accept that.',
    );
  } else if (tsCode === 'TAILSCALE_CREDENTIAL_REQUIRED') {
    hint(
      'Hint: supply a Tailscale credential with --auth-key-file <path> or --auth-key-stdin (never as a flag value).',
    );
  } else if (tsCode === 'TAILSCALE_ONLY_ACK_REQUIRED') {
    hint(
      'Hint: Tailscale-only removes the normal address; if the private address stops working the app is unreachable. ' +
        'Re-run with --ack-tailscale-only to confirm you accept that.',
    );
  } else if (tsCode === 'TAILSCALE_ONLY_UNSUPPORTED_AUTH') {
    hint(
      `Hint: this app signs in with ${typeof details?.authMode === 'string' ? details.authMode : 'SSO'}, which is tied to its public hostname. ` +
        'Keep --exposure both (the default).',
    );
  } else if (tsCode === 'TAILSCALE_ONLY_NOT_CONNECTED') {
    hint(
      `Hint: the private address must be connected (it is: ${typeof details?.state === 'string' ? details.state : 'not connected'}) before the normal address is removed. ` +
        "Enable it with --exposure both, wait until 'hola tailscale <deploymentId>' says connected, then re-run with --exposure tailscale-only.",
    );
  } else if (tsCode === 'DEPLOYMENT_BUSY') {
    hint('Hint: another operation is in flight for this deployment. Wait for it to finish, then retry.');
  }
  // Platform floor (spec 015): built from `details`, never the message.
  else if (err instanceof HolaApiError && platformCompatHint(err.details)) {
    hint(platformCompatHint(err.details)!);
  }
  // #246: a single-instance app already installed (older/untyped error shape,
  // e.g. a pre-spec-005 server) — the message already names the
  // --allow-multiple escape hatch, but pair it with the distinct-name it needs.
  else if (/single-instance/i.test(msg)) hint('Hint: pass a distinct name too, e.g. --allow-multiple --name myapp-2.');
  // A taken/reserved/invalid subdomain — the instance name must be distinct.
  else if (/is already in use|reserved by a core|valid DNS label/i.test(msg)) {
    hint('Hint: choose a different instance name with --name (e.g. --name myapp-2).');
  }
  if (opts.json) {
    printJsonError(
      {
        ...(err instanceof HolaApiError
          ? { status: err.status, code: err.code, details: err.details, requestId: err.requestId }
          : {}),
        message: msg,
      },
      hints,
    );
  } else {
    console.error(`Failed: ${msg}`);
    for (const h of hints) console.error(`Hint: ${h}`);
  }
  return undefined;
}

/**
 * A failure under `--json` (#584 follow-up): one JSON document on stdout — the
 * stream `--json` results go to, so `hola … --json | jq` sees the refusal too —
 * shaped like the server's own error envelope (`{ error: { code, message,
 * details, requestId } }`, plus the HTTP `status`), with the CLI's hints
 * alongside. `details.code` is the machine-readable reason
 * (`ROLLBACK_REQUIRES_DATA_RESTORE`, `ALREADY_INSTALLED`, …); undefined fields
 * are dropped by `JSON.stringify`.
 */
export function printJsonError(
  error: {
    status?: number;
    code?: string;
    message: string;
    details?: unknown;
    requestId?: string;
    action?: string;
    reason?: string;
  },
  hints: string[] = [],
): void {
  console.log(JSON.stringify({ error, ...(hints.length ? { hints } : {}) }, null, 2));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
