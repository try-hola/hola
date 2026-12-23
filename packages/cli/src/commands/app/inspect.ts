import { HolaSdk } from '@hola/sdk';
import type { BundleSignatureRecord } from '@hola/shared';

import { isUnauthorizedError } from '../../lib/deploy-flow';
import { supplyChainLines } from '../../lib/supply-chain-text';
import { signatureLines } from '../../lib/signature-text';
import { connectionHint } from '../../lib/saved-credentials';

export interface AppInspectOptions {
  appVersion?: string;
  source?: string;
  channel?: string;
  json?: boolean;
}

/** The signature of a pulled bundle, in the words `hola show` uses for a deployment's. */
function bundleSignatureLines(record: BundleSignatureRecord | undefined): string[] {
  return signatureLines(record ? { ...record, trustChanged: false } : undefined);
}

/** `hola app inspect <appId>` (spec 023): a catalog version's evidence, before installing it. */
export async function runAppInspect(
  target: string,
  opts: AppInspectOptions,
  injected?: { sdk?: HolaSdk },
): Promise<void> {
  const sdk = injected?.sdk ?? new HolaSdk();
  const [appId = target, pinned] = target.split('@');
  try {
    const detail = await sdk.catalog.versionDetail(
      appId,
      opts.appVersion || pinned || 'latest',
      opts.source,
      opts.channel,
    );
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            appId,
            version: detail.version,
            bundleSignature: detail.bundleSignature,
            bundleSupplyChain: detail.bundleSupplyChain,
          },
          null,
          2,
        ),
      );
      return;
    }
    console.log(`${'App:'.padEnd(13)}${appId}`);
    console.log(`${'Version:'.padEnd(13)}${detail.version}`);
    for (const line of bundleSignatureLines(detail.bundleSignature)) console.log(line);
    for (const line of supplyChainLines(detail.bundleSupplyChain)) console.log(line);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Failed: ${msg}`);
    if (isUnauthorizedError(err)) console.error('Hint: set HOLA_TOKEN to your admin API key.');
    if (/fetch failed|ECONNREFUSED|network|connect/i.test(msg)) console.error(connectionHint());
    process.exitCode = 1;
  }
}
