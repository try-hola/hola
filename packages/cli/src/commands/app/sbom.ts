import { writeFileSync } from 'node:fs';
import { HolaSdk } from '@hola/sdk';

import { isUnauthorizedError } from '../../lib/deploy-flow';
import { connectionHint } from '../../lib/saved-credentials';

export interface AppSbomOptions {
  image?: string;
  platform?: string;
  output?: string;
}

/**
 * `hola app sbom <deploymentId>` (spec 023): the SBOM the server verified, byte
 * for byte. Exits 1 with the server's reason when there is none to serve.
 */
export async function runAppSbom(
  deploymentId: string,
  opts: AppSbomOptions,
  injected?: { sdk?: HolaSdk },
): Promise<void> {
  if (!opts.image || !opts.platform) {
    console.error('Failed: --image <ref> and --platform <os/arch> are required (`hola show` lists them)');
    process.exitCode = 1;
    return;
  }
  const sdk = injected?.sdk ?? new HolaSdk();
  try {
    const body = await sdk.deployments.sbom(deploymentId, { image: opts.image, platform: opts.platform });
    if (opts.output) {
      writeFileSync(opts.output, body);
      console.error(`Wrote ${opts.output}`);
    } else {
      process.stdout.write(body);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Failed: ${msg}`);
    if (isUnauthorizedError(err)) console.error('Hint: set HOLA_TOKEN to your admin API key.');
    if (/fetch failed|ECONNREFUSED|network|connect/i.test(msg)) console.error(connectionHint());
    process.exitCode = 1;
  }
}
