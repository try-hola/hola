import { HolaSdk } from '@hola/sdk';
import type { DeploymentDetail, DeploymentGrantChangeResponse } from '@hola/shared';

import type { Prompter } from '../../install/prompter';
import { requireConfirmation, reportConfirmationError } from '../../lib/confirm';
import { reportDeployError, printJsonError, watchJob } from '../../lib/deploy-flow';
import { grantChangeSummary } from '../../lib/grant-change';
import { reportJobFailure } from '../../lib/job-failure';

export interface GrantsOptions {
  noStream?: boolean;
  json?: boolean;
  /** Skip the confirmation `revoke` asks for (spec 016, #616). */
  yes?: boolean;
}

/**
 * A provider role is a contract ref (`backup@1`); an MCP endpoint is `mcp:<endpointId>` (spec 002,
 * slice 05); an elevated permission is `<type>:<service>`.
 */
export function grantRequestFor(grantId: string): {
  grants?: string[];
  elevatedConsents?: string[];
  mcpConsents?: string[];
} {
  if (grantId.startsWith('mcp:') && grantId.length > 4) return { mcpConsents: [grantId.slice(4)] };
  return grantId.includes('@') ? { grants: [grantId] } : { elevatedConsents: [grantId] };
}

/** The human-readable grants view of a deployment detail. */
export function describeGrants(detail: DeploymentDetail): string[] {
  const c = detail.contracts ?? {};
  const lines: string[] = [];
  const section = (title: string, items: string[]) => {
    lines.push(`${title}:${items.length ? '' : ' none'}`);
    for (const item of items) lines.push(`  ${item}`);
  };
  section('Provider roles granted', c.granted ?? []);
  section(
    'Elevated permissions granted',
    (c.elevated ?? []).map((g) => `${g.id} — ${g.reason}${g.consentedBy ? ` (by ${g.consentedBy})` : ''}`),
  );
  const legacy = [
    ...(c.legacyGranted ?? []).map((k) => `legacy:${k} — self-declared, never consented`),
    ...(c.legacyElevated ?? []).map(
      (g) => `legacy:${g.type}:${g.service} — in use before consent existed; ends at the next upgrade`,
    ),
  ];
  if (legacy.length) section('Legacy (not consented)', legacy);
  if (c.declaredNotGranted?.length) section('Declared but not granted', c.declaredNotGranted);
  section(
    'History',
    // The note says why for entries no principal answered: a legacy migration,
    // or an upgrade that never started and was reverted (`reverted *`).
    (detail.grantHistory ?? []).map(
      (h) =>
        `${h.at}  ${h.action.padEnd(15)} ${h.grant}${h.principal ? `  by ${h.principal}` : ''}${h.note ? `  — ${h.note}` : ''}`,
    ),
  );
  return lines;
}

/**
 * `hola grants list|add|revoke <deploymentId> [grantId]` (spec 012, US3).
 * `list` is readable by any signed-in principal; `add` and `revoke` need the
 * administrator-only `manage:grants` capability and re-apply a running app.
 */
export async function runGrants(
  action: string,
  deploymentId: string,
  grantId: string | undefined,
  opts: GrantsOptions,
  injected?: { sdk?: HolaSdk; prompter?: Prompter; isTTY?: boolean },
): Promise<DeploymentDetail | DeploymentGrantChangeResponse | undefined> {
  const sdk = injected?.sdk ?? new HolaSdk();
  const out = (m: string) => {
    if (!opts.json) console.log(m);
  };
  try {
    if (action === 'list') {
      const detail = (await sdk.deployments.byId(deploymentId)) as DeploymentDetail;
      if (opts.json) {
        console.log(
          JSON.stringify(
            { deploymentId, contracts: detail.contracts ?? {}, grantHistory: detail.grantHistory ?? [] },
            null,
            2,
          ),
        );
      } else {
        for (const line of describeGrants(detail)) out(line);
      }
      return detail;
    }
    if ((action !== 'add' && action !== 'revoke') || !grantId) {
      const message = `Usage: hola grants list <deploymentId> | hola grants add|revoke <deploymentId> <grantId>`;
      if (opts.json) printJsonError({ code: 'USAGE', message });
      else console.error(message);
      process.exitCode = 1;
      return undefined;
    }
    // `mcp:*` is the revoke-everything id; consenting names the endpoints one by one (FR-048).
    if (action === 'add' && grantId === 'mcp:*') {
      const message =
        'Name the endpoint to consent to: hola grants add <deploymentId> mcp:<endpointId>. `mcp:*` only revokes.';
      if (opts.json) printJsonError({ code: 'USAGE', message });
      else console.error(message);
      process.exitCode = 1;
      return undefined;
    }
    // Revoking takes access away from a running app and restarts it (#616).
    if (action === 'revoke') {
      await requireConfirmation({
        yes: opts.yes,
        action: `revoke grants on ${deploymentId}`,
        message: `Revoke ${grantId} on ${deploymentId}? The app loses that access and is restarted.`,
        prompter: injected?.prompter,
        isTTY: injected?.isTTY,
      });
    }
    out(`${action === 'add' ? 'Granting' : 'Revoking'} ${grantId} on ${deploymentId}…`);
    const res =
      action === 'add'
        ? await sdk.deployments.grants.add(deploymentId, grantRequestFor(grantId))
        : await sdk.deployments.grants.revoke(deploymentId, grantId);
    let status: string | undefined;
    if (res.jobId && !opts.noStream) status = await watchJob(sdk, res.jobId, (m) => out(m));
    const failure = await reportJobFailure(sdk, res.jobId, status ?? '', { deploymentId, json: opts.json });
    if (opts.json)
      console.log(
        JSON.stringify(
          { ...res, ...(status ? { status } : {}), ...(failure?.error ? { error: failure.error } : {}) },
          null,
          2,
        ),
      );
    else out(await grantChangeSummary(sdk, res, status));
    if (status === 'failed') process.exitCode = 1;
    return res;
  } catch (err) {
    if (reportConfirmationError(err, opts.json)) return undefined;
    return reportDeployError(err, { json: opts.json });
  }
}
