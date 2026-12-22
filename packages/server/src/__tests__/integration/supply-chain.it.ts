/**
 * Spec 023: REAL cosign against a REAL attested catalog pre-release. Every other
 * test stubs cosign at the runner; this one proves the flags the server builds
 * are the ones cosign accepts for both attestation types, and that a wrong
 * identity reads as `unsigned` rather than as a failure to check.
 *
 * Needs a Docker daemon (cosign runs from its pinned image unless
 * HOLA_IT_COSIGN names a binary), Sigstore network access, and
 * HOLA_IT_ATTESTED_BUNDLE: `ghcr.io/try-hola/<app>@sha256:…` of a pre-release
 * published by the attesting workflow. Skipped, visibly, without them.
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { exec } from 'child_process';
import { promisify } from 'util';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { coerceScanSummary, ATTESTATION_PREDICATE_TYPES, type AttestationKind } from '@hola/shared';
import { OFFICIAL_ISSUER, OFFICIAL_PRERELEASE_IDENTITY_REGEXP } from '../../config/official-trust';
import {
  buildCosignVerifyAttestationCommand,
  classifyAttestationFailure,
  parseAttestationEnvelopes,
} from '../../services/core/bundle-supply-chain';

const execAsync = promisify(exec);
const COSIGN = process.env.HOLA_IT_COSIGN ?? 'docker run --rm ghcr.io/sigstore/cosign/cosign:v3.1.6';
const REF = process.env.HOLA_IT_ATTESTED_BUNDLE ?? '';
const DIGEST = REF.split('@')[1] ?? '';

const dockerOk = await execAsync('docker version --format "{{.Server.Version}}"', { timeout: 30_000 })
  .then((r) => r.stdout.trim().length > 0)
  .catch(() => false);
const enabled = dockerOk && DIGEST.startsWith('sha256:');
if (!enabled) {
  console.warn('[spec 023] skipping the real verify-attestation test: needs Docker and HOLA_IT_ATTESTED_BUNDLE');
}

describe.skipIf(!enabled)('verify-attestation against a real attested bundle', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'hola-023-it-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const verify = async (kind: AttestationKind, identityRegexp: string) => {
    const out = join(dir, `${kind}.jsonl`);
    const command = buildCosignVerifyAttestationCommand(REF, { identityRegexp, issuer: OFFICIAL_ISSUER }, kind, out);
    await execAsync(command.replace(/^cosign /, `${COSIGN} `), { timeout: 180_000 });
    return parseAttestationEnvelopes(await readFile(out, 'utf8'), DIGEST, ATTESTATION_PREDICATE_TYPES[kind]).statements;
  };

  test('both kinds verify and parse', async () => {
    const sbom = await verify('sbom', OFFICIAL_PRERELEASE_IDENTITY_REGEXP);
    expect(sbom.length).toBeGreaterThan(0);
    const scan = await verify('scan', OFFICIAL_PRERELEASE_IDENTITY_REGEXP);
    const result = (scan[0]!.predicate as { scanner?: { result?: unknown } }).scanner?.result;
    expect(coerceScanSummary(result)).toBeDefined();
  }, 600_000);

  test('a wrong identity is unsigned', async () => {
    const error = await verify('sbom', '^https://github\\.com/nobody/nothing/').then(
      () => undefined,
      (e: Error) => e,
    );
    expect(error).toBeDefined();
    expect(classifyAttestationFailure(error!.message).status).toBe('unsigned');
  }, 600_000);
});
