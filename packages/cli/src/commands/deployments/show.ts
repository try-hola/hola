import { HolaSdk } from '@hola/sdk';
import type { GetDeploymentResponse } from '@hola/shared';

import { isUnauthorizedError } from '../../lib/deploy-flow';
import { signatureLines } from '../../lib/signature-text';
import { connectionHint } from '../../lib/saved-credentials';

export interface ShowOptions {
  json?: boolean;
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
    if (opts.json) {
      console.log(JSON.stringify(d, null, 2));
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
    for (const line of signatureLines(d.signature)) console.log(line);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Failed: ${msg}`);
    if (isUnauthorizedError(err)) console.error('Hint: set HOLA_TOKEN to your admin API key.');
    if (/fetch failed|ECONNREFUSED|network|connect/i.test(msg)) console.error(connectionHint());
    process.exitCode = 1;
  }
}
