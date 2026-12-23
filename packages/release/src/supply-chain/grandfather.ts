/**
 * Spec 023: generate the frozen list of official catalog bundles published before
 * attestations (`packages/shared/src/supply-chain-grandfathered.ts`). A reference
 * is listed when its digest lacks an SBOM or a scan attestation. Anonymous and
 * read-only; fails when it cannot tell, so an unreachable registry never puts a
 * bundle on the list or silently leaves one off.
 */

import { createHash } from 'node:crypto';
import type { GrandfatherEntry } from '@hola/shared';

import { catalogEntries, checkRef, type Fetch } from '../artifacts/check';

const OFFICIAL_NAMESPACE = 'ghcr.io/try-hola/';

export async function selectGrandfathered(catalog: unknown, fetchImpl: Fetch): Promise<GrandfatherEntry[]> {
  const out: GrandfatherEntry[] = [];
  for (const { ref, version } of catalogEntries(catalog)) {
    if (!ref.startsWith(OFFICIAL_NAMESPACE)) continue;
    const e = await checkRef(fetchImpl, ref, []);
    const { referrers, fallbackTag } = e.signature;
    const determinate = (s: number | null) => s === 200 || s === 404;
    if (!e.digest || !determinate(referrers) || !determinate(fallbackTag) || !e.attestationsReadable) {
      throw new Error(
        `cannot tell whether ${ref} is attested (manifest ${e.manifestStatus}, referrers ${referrers}, fallback tag ${fallbackTag}` +
          `${e.attestationsReadable ? '' : ', attestation index unreadable'})`,
      );
    }
    if (e.attestations.sbom === 0 || e.attestations.scan === 0) out.push({ ref, version, digest: e.digest });
  }
  return out.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
}

/** The hash the freeze test pins. */
export function listHash(entries: readonly GrandfatherEntry[]): string {
  const canonical = entries.map((e) => ({ ref: e.ref, version: e.version, digest: e.digest }));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function renderModule(entries: GrandfatherEntry[], meta: { generated: string; appsCommit: string }): string {
  const rows = entries.map((e) => `  { ref: '${e.ref}', version: '${e.version}', digest: '${e.digest}' },`);
  return `/**
 * Official catalog bundles published before supply-chain attestations (spec 023).
 * A bundle listed here (same reference AND digest) is never refused for missing
 * attestations. From the first Hola release that ships it this list is FROZEN and
 * never grows: a test pins its hash. See docs/release/ARTIFACT_TRUST.md.
 *
 * Generated ${meta.generated} against try-hola/apps ${meta.appsCommit} by
 * \`bun run --cwd packages/release supply-chain grandfather\`.
 */

import type { GrandfatherEntry } from './supply-chain';

export const GRANDFATHERED_OFFICIAL_BUNDLES: readonly GrandfatherEntry[] = [
${rows.join('\n')}
];
`;
}
