import { HolaSdk } from '@hola/sdk';
import type { GetDeploymentResponse, NetworkIsolationMode, NetworkIsolationNotInForce } from '@hola/shared';

import { isUnauthorizedError } from '../../lib/deploy-flow';
import { signatureLines } from '../../lib/signature-text';
import { supplyChainLines } from '../../lib/supply-chain-text';
import { supersessionLines } from '../../lib/supersession-text';
import { waitingOnDetail } from '../../lib/waiting-on-text';
import { connectionHint } from '../../lib/saved-credentials';

export interface ShowOptions {
  json?: boolean;
}

/**
 * The host-wide app network isolation mode (spec 012, FR-010), worded so that
 * `legacy` reads as isolation being OFF. Absent from a server that predates it.
 * Under `enforce`, an app that still has containers on the shared network says
 * so instead of claiming its own network (#848).
 */
export function isolationText(
  mode: NetworkIsolationMode | undefined,
  notInForce?: NetworkIsolationNotInForce,
): string | undefined {
  if (mode === 'enforce' && notInForce) return `NOT in force for this app: ${notInForce.message}`;
  if (mode === 'enforce') return 'enforced (this app runs on its own network)';
  if (mode === 'legacy')
    return 'OFF (host-wide legacy mode: every app shares the hola network; HOLA_APP_NETWORK_ISOLATION=legacy)';
  return undefined;
}

/**
 * `hola show <deploymentId>` (spec 013): one deployment's facts, including the
 * bundle signature verdict of its active release, in the same vocabulary as the
 * dashboard. `--json` prints the API response verbatim.
 */
export async function runShow(deploymentId: string, opts: ShowOptions, injected?: { sdk?: HolaSdk }): Promise<void> {
  const sdk = injected?.sdk ?? new HolaSdk();
  try {
    const d = (await sdk.deployments.byId(deploymentId)) as GetDeploymentResponse;
    // Spec 024 rule 3: the update check says whether the offered update fixes a
    // waived vulnerability (and records it for the list). Best-effort: an older
    // server or a failed check just leaves it out.
    const updateCheck = d.updateAvailable
      ? await sdk.deployments.updateCheck(deploymentId).catch(() => undefined)
      : undefined;
    if (opts.json) {
      console.log(JSON.stringify(updateCheck ? { ...d, updateCheck } : d, null, 2));
      return;
    }
    const rows: Array<[string, string | undefined]> = [
      ['ID', d.id],
      ['Name', d.name],
      ['App', d.app],
      ['Version', d.version],
      ['Channel', d.channel],
      ['Status', d.status],
      ['URL', d.url],
    ];
    for (const [k, v] of rows) if (v) console.log(`${`${k}:`.padEnd(13)}${v}`);
    // hola#789: a stopped app (including one whose containers exited outside Hola) starts with `hola start`.
    if (d.status === 'stopped') console.log(`${'Hint:'.padEnd(13)}start it with 'hola start ${d.id}'`);
    // #774: why the status has not moved, when queued work waits on SSO.
    if (d.waitingOn) console.log(`${'Waiting:'.padEnd(13)}${waitingOnDetail(d.waitingOn)}`);
    const isolation = isolationText(d.networkIsolation?.mode, d.networkIsolation?.notInForce);
    if (isolation) console.log(`${'Isolation:'.padEnd(13)}${isolation}`);
    for (const line of signatureLines(d.signature)) console.log(line);
    for (const line of supplyChainLines(d.supplyChain)) console.log(line);
    // The update check that just ran replaces (and may have cleared) the stored notice
    // the deployment read carried; that one is shown only when the check failed.
    const fix = updateCheck ? updateCheck.fixesWaivedFindings : d.updateFixNotice;
    if (fix) for (const line of supersessionLines(fix, 'installed', d.id)) console.log(line);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Failed: ${msg}`);
    if (isUnauthorizedError(err)) console.error('Hint: set HOLA_TOKEN to your admin API key.');
    if (/fetch failed|ECONNREFUSED|network|connect/i.test(msg)) console.error(connectionHint());
    process.exitCode = 1;
  }
}
