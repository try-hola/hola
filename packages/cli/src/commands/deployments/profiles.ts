import { HolaSdk } from '@hola/sdk';
import type { GetDeploymentProfilesResponse, GetDeploymentResponse, SetDeploymentProfilesResponse } from '@hola/shared';

import { watchJob, reportDeployError, DeployAbort } from '../../lib/deploy-flow';
import { maybeNotifyUpdate } from '../../lib/update-notice';
import { reportJobFailure } from '../../lib/job-failure';
import { parseProfiles } from '../install/install';
import { clackPrompter, PromptCancelled, type Prompter } from '../../install/prompter';

/**
 * `hola profiles <deploymentId>` — show or change the optional Compose
 * profiles an installed app runs (#702).
 *
 * With no flags, lists the profiles the app declares and marks the selected
 * ones. `--enable` / `--disable` (repeatable, or comma-separated) change the
 * selection: the CLI reads the current one, applies both lists, and sends the
 * COMPLETE set (`PUT /api/deployments/:id/profiles`). The server refuses a key
 * the app does not declare. Turning a profile off stops and removes the
 * services only it ran (their data stays), so on an app that is not stopped
 * that asks for confirmation unless `--yes`.
 */

export interface ProfilesOptions {
  enable?: string | string[];
  disable?: string | string[];
  yes?: boolean;
  noStream?: boolean;
  json?: boolean;
}

export interface ProfilesInjected {
  sdk?: HolaSdk;
  prompter?: Prompter;
  /** Whether a human can answer a prompt. Default: stdin is a TTY. */
  isTTY?: boolean;
}

const out = (m: string) => console.log(m);

function abort(message: string): never {
  throw new DeployAbort(message);
}

function printProfiles(res: GetDeploymentProfilesResponse): void {
  if (res.declared.length === 0) {
    out('This app declares no optional profiles.');
    return;
  }
  const on = new Set(res.selected);
  for (const p of res.declared) {
    out(`[${on.has(p.key) ? 'x' : ' '}] ${p.key} - ${p.label}${p.description ? `: ${p.description}` : ''}`);
  }
}

async function confirm(message: string, opts: ProfilesOptions, injected?: ProfilesInjected): Promise<boolean> {
  if (opts.yes) return true;
  const tty = injected?.isTTY ?? Boolean(process.stdin.isTTY);
  if (!tty) {
    abort('Turning a profile off stops and removes its services and needs confirmation, but there is no terminal to ask on. Re-run with --yes.');
  }
  const prompter = injected?.prompter ?? clackPrompter();
  const answer = await prompter.prompt({ key: 'confirm', type: 'confirm', message, default: 'false' });
  return answer === 'true';
}

/** Watch a job unless `--no-stream`; returns its terminal status. */
async function followJob(sdk: HolaSdk, jobId: string | undefined, opts: ProfilesOptions): Promise<string | undefined> {
  if (!jobId) return undefined;
  if (opts.noStream) {
    const job = (await sdk.jobs.byId(jobId)) as { status?: string };
    return job.status ?? 'queued';
  }
  return watchJob(sdk, jobId, (m) => out(m));
}

export async function runProfiles(
  deploymentId: string,
  opts: ProfilesOptions,
  injected?: ProfilesInjected,
): Promise<GetDeploymentProfilesResponse | SetDeploymentProfilesResponse | undefined> {
  const sdk = injected?.sdk ?? new HolaSdk();
  try {
    const enable = parseProfiles(opts.enable) ?? [];
    const disable = parseProfiles(opts.disable) ?? [];
    const both = enable.filter((k) => disable.includes(k));
    if (both.length) abort(`Cannot both enable and disable: ${both.join(', ')}.`);

    const current = (await sdk.deployments.profiles.get(deploymentId)) as GetDeploymentProfilesResponse;
    if (enable.length === 0 && disable.length === 0) {
      if (opts.json) console.log(JSON.stringify(current, null, 2));
      else printProfiles(current);
      await maybeNotifyUpdate(sdk, opts);
      return current;
    }

    // Unknown keys are left for the server to refuse, so the message names the
    // keys the active release declares rather than the CLI's copy of them.
    const next = [...current.selected.filter((k) => !disable.includes(k)), ...enable.filter((k) => !current.selected.includes(k))];
    const turningOff = current.selected.filter((k) => disable.includes(k));
    if (turningOff.length) {
      const dep = (await sdk.deployments.byId(deploymentId)) as GetDeploymentResponse;
      // The server applies a change at once on any app that is not stopped
      // (running, degraded, errored…), so that is when a removal needs consent.
      if (dep?.status !== 'stopped') {
        const name = dep.name ?? deploymentId;
        out(`Turning off ${turningOff.join(', ')} stops and removes ${turningOff.length === 1 ? 'its' : 'their'} services on ${name}. Their data is kept.`);
        if (!(await confirm(`Change the profiles of ${name}?`, opts, injected))) {
          out('Aborted.');
          return undefined;
        }
      }
    }

    const res = (await sdk.deployments.profiles.set(deploymentId, { profiles: next })) as SetDeploymentProfilesResponse;
    const status = await followJob(sdk, res.jobId, opts);
    const failure = await reportJobFailure(sdk, res.jobId, status ?? '', { deploymentId, json: opts.json });
    if (opts.json) {
      console.log(JSON.stringify({ ...res, ...(status ? { status } : {}), ...(failure?.error ? { error: failure.error } : {}) }, null, 2));
    } else if (!res.changed && !res.jobId) {
      out(`No change: ${res.selected.length ? res.selected.join(', ') : 'no optional profiles'} already selected.`);
    } else if (!res.changed) {
      out(`Re-applied: ${res.selected.length ? res.selected.join(', ') : 'no optional profiles'}`);
      out(status ? `Done (${status}).` : 'Done.');
    } else {
      if (res.enabled.length) out(`Enabled: ${res.enabled.join(', ')}`);
      if (res.disabled.length) out(`Disabled: ${res.disabled.join(', ')}`);
      out(`Now running: ${res.selected.length ? res.selected.join(', ') : 'no optional profiles'}`);
      for (const w of res.warnings ?? []) out(`Warning: ${w}`);
      if (res.jobId) out(status ? `Done (${status}).` : 'Done.');
    }
    if (status === 'failed') process.exitCode = 1;
    await maybeNotifyUpdate(sdk, opts);
    return res;
  } catch (err) {
    if (err instanceof PromptCancelled) {
      out('Aborted.');
      return undefined;
    }
    return reportDeployError(err, { json: opts.json });
  }
}
