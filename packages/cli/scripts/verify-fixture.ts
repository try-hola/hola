/**
 * Spec 013 SC-002: run the CLI's release verifier on the committed real Sigstore
 * fixture, so the same code path can be exercised inside a `bun build --compile`
 * binary (embedded trusted root, no network). Prints one line per case and exits
 * non-zero if any case does not produce its expected status.
 *
 * Usage: verify-fixture <fixtures/sigstore dir>
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { loadTrustedRoot, verifyChecksumsBundle } from '../src/lib/release-verify';
import { RELEASE_OIDC_ISSUER, releaseIdentity } from '../src/lib/trust/identities';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: verify-fixture <fixtures/sigstore dir>');
  process.exit(2);
}
const sums = new Uint8Array(readFileSync(join(dir, 'cosign_checksums.txt')));
const bundle = readFileSync(join(dir, 'cosign_checksums.txt.sigstore.json'), 'utf8');
const trustedRoot = loadTrustedRoot({}); // the EMBEDDED snapshot
const ID = 'keyless@projectsigstore.iam.gserviceaccount.com';
const ISS = 'https://accounts.google.com';

const cases: Array<[string, Uint8Array, string, string, string]> = [
  ['genuine', sums, ID, ISS, 'verified'],
  ['tampered (+1 byte)', new Uint8Array([...sums, 0x0a]), ID, ISS, 'failed'],
  ['unexpected identity (hola release)', sums, releaseIdentity('0.12.0'), ISS, 'failed'],
  ['unexpected issuer (GitHub Actions)', sums, ID, RELEASE_OIDC_ISSUER, 'failed'],
];
let bad = 0;
for (const [name, data, identity, issuer, want] of cases) {
  const r = verifyChecksumsBundle('fixture', data, bundle, { trustedRoot, identity, issuer });
  const ok = r.status === want;
  if (!ok) bad++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${r.status} (expected ${want}) — ${r.reason.slice(0, 140)}`);
}
process.exit(bad ? 1 : 0);
