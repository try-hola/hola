// `hola refresh [--source <id>]` (spec 016, #615): force the server to re-fetch
// its catalog sources now instead of waiting for the cache to expire (24 h by
// default). The web UI's refresh button calls the same endpoint.

import { HolaSdk } from '@hola/sdk';
import type { RefreshCatalogResponse } from '@hola/shared';

import { reportDeployError } from '../../lib/deploy-flow';
import { redactForDisplay } from '../../lib/redact';

export interface RefreshOptions {
  /** Only report (and judge the exit status by) this source. */
  source?: string;
  json?: boolean;
}

export async function runRefresh(opts: RefreshOptions, injected?: { sdk?: HolaSdk }): Promise<RefreshCatalogResponse | undefined> {
  const sdk = injected?.sdk ?? new HolaSdk();
  try {
    const res = (await sdk.catalog.refresh(true)) as RefreshCatalogResponse;
    // A source error can echo its URL, credentials included (FR-016).
    let sources = (res.sources ?? []).map((s) => (s.error ? { ...s, error: redactForDisplay(s.error) } : s));
    if (opts.source) {
      const one = sources.filter((s) => s.id === opts.source);
      if (!one.length) {
        const known = sources.map((s) => s.id).join(', ') || '(none)';
        const message = `Unknown catalog source '${opts.source}'. Known: ${known}`;
        process.exitCode = 1;
        if (opts.json) console.log(JSON.stringify({ error: { code: 'UNKNOWN_SOURCE', message } }, null, 2));
        else console.error(message);
        return undefined;
      }
      sources = one;
    }
    const failed = sources.filter((s) => !s.ok);
    if (failed.length) process.exitCode = 1;
    if (opts.json) {
      console.log(JSON.stringify({ ...res, sources }, null, 2));
    } else {
      for (const s of sources) {
        if (s.ok) console.log(`✔ ${s.id} (${s.name})`);
        else console.error(`✖ ${s.id} (${s.name}): ${s.error ?? 'unknown error'}`);
      }
      if (failed.length) {
        console.error('The server keeps using its cached index for the sources that failed. Check their URL with: hola source list');
      }
    }
    return { ...res, sources };
  } catch (err) {
    return reportDeployError(err, { json: opts.json });
  }
}
