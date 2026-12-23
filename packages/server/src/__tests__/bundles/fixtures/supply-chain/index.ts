/**
 * Synthetic attestation fixtures (spec 023). cosign's own verification is
 * stubbed at the CommandRunner, so these carry no real signatures: they are what
 * `cosign verify-attestation` prints AFTER it has verified, one DSSE envelope per
 * line, for a two-service compose.
 */

import { writeFileSync } from 'fs';
import { join } from 'path';
import { ATTESTATION_PREDICATE_TYPES, SCAN_SUMMARY_SCHEMA_ID, type AttestationKind } from '@hola/shared';
import type { CommandRunner } from '../../../../services/core/bundles';

export const hexDigest = (c: string) => 'sha256:' + c.repeat(64);

export const APP_REF = `ghcr.io/example/app:2.1.0@${hexDigest('1')}`;
export const DB_REF = `postgres:16@${hexDigest('2')}`;
export const PLATFORMS = ['linux/amd64', 'linux/arm64'];

export const COMPOSE = `services:
  app:
    image: ${APP_REF}
  db:
    image: ${DB_REF}
    profiles: [bundled-db]
`;

export function spdx(ref: string, platform: string) {
  const arch = platform.split('/')[1];
  return {
    spdxVersion: 'SPDX-2.3',
    name: ref,
    packages: [
      {
        name: ref,
        primaryPackagePurpose: 'CONTAINER',
        externalRefs: [
          {
            referenceCategory: 'PACKAGE-MANAGER',
            referenceType: 'purl',
            referenceLocator: `pkg:oci/x@${hexDigest('9')}?arch=${arch}&repository_url=example`,
          },
        ],
      },
    ],
  };
}

export function summaryImage(service: string, ref: string, platform: string) {
  return {
    service,
    ref,
    digest: ref.slice(ref.indexOf('@') + 1),
    platform,
    sbomName: ref,
    counts: { critical: 0, high: 2, medium: 3, low: 1, unknown: 0 },
    fixable: { critical: 0, high: 1 },
    fixableIds: { critical: [] as string[], high: ['CVE-2026-0001'] },
    upstreamSignature: 'not-declared',
  };
}

export function scanSummary(digest: string, over: Record<string, unknown> = {}) {
  return {
    schema: SCAN_SUMMARY_SCHEMA_ID,
    bundle: { ref: 'ghcr.io/try-hola/actual:1.0.0', version: '1.0.0', digest },
    scanner: { name: 'trivy', version: '0.70.0' },
    db: { ref: `mirror.gcr.io/aquasec/trivy-db@${hexDigest('d')}`, updatedAt: '2026-12-22T19:13:42Z' },
    scannedAt: '2026-12-22T20:23:06Z',
    images: [
      ...PLATFORMS.map((p) => summaryImage('app', APP_REF, p)),
      ...PLATFORMS.map((p) => summaryImage('db', DB_REF, p)),
    ],
    waivers: [{ id: 'CVE-2026-0002', repository: 'ghcr.io/example/app', expires: '2027-01-21' }],
    gate: { result: 'pass', blocking: [] },
    ...over,
  };
}

export function envelope(predicateType: string, digest: string, predicate: unknown): string {
  const statement = {
    _type: 'https://in-toto.io/Statement/v0.1',
    predicateType,
    subject: [{ name: 'bundle', digest: { sha256: digest.replace('sha256:', '') } }],
    predicate,
  };
  return JSON.stringify({
    payloadType: 'application/vnd.in-toto+json',
    payload: Buffer.from(JSON.stringify(statement)).toString('base64'),
    signatures: [{ sig: 'synthetic' }],
  });
}

export function sbomLines(digest: string, pairs: Array<[string, string]> = allPairs()): string {
  return pairs.map(([ref, p]) => envelope(ATTESTATION_PREDICATE_TYPES.sbom, digest, spdx(ref, p))).join('\n') + '\n';
}

export function allPairs(): Array<[string, string]> {
  return [APP_REF, DB_REF].flatMap((ref) => PLATFORMS.map((p): [string, string] => [ref, p]));
}

export function scanLines(digest: string, summary: unknown = scanSummary(digest)): string {
  return (
    envelope(ATTESTATION_PREDICATE_TYPES.scan, digest, {
      scanner: { uri: 'https://github.com/aquasecurity/trivy', version: '0.70.0', result: summary },
    }) + '\n'
  );
}

/** cosign's stderr, as the runner surfaces it in the thrown error. */
export const STDERR = {
  noAttestation:
    'Error: no matching attestations: none of the expected identities matched what was in the certificate',
  wrongPredicate: 'Error: none of the attestations matched the predicate type: vuln, found: https://slsa.dev/provenance/v1',
  registry: 'Error: Get "https://ghcr.io/v2/": dial tcp: lookup ghcr.io: no such host',
  missing: '/bin/sh: 1: cosign: not found',
};

/** The file a `verify-attestation ... > <file>` command redirects to, and the digest it verifies. */
export function parseAttestationCommand(cmd: string): { kind: AttestationKind; outFile: string; digest: string } {
  const kind: AttestationKind = /--type spdxjson/.test(cmd) ? 'sbom' : 'scan';
  const outFile = cmd.match(/> '?([^\s']+)'?$/)![1]!;
  const digest = cmd.match(/@(sha256:[0-9a-f]{64})/)![1]!;
  return { kind, outFile, digest };
}

/**
 * Wrap a signature-test runner so the bundle it pulls is an attested one: the
 * pulled compose pins the fixture images and both attestations verify. The inner
 * runner still sees (and may fail) every command.
 */
export function attested(inner: CommandRunner): CommandRunner {
  return async (cmd) => {
    const result = await inner(cmd);
    if (cmd.startsWith('oras pull')) {
      const out = cmd.match(/-o (\S+)/)?.[1];
      if (out) writeFileSync(join(out, 'compose.yaml'), COMPOSE);
    }
    if (cmd.includes('cosign verify-attestation')) {
      const { kind, outFile, digest } = parseAttestationCommand(cmd);
      writeFileSync(outFile, kind === 'sbom' ? sbomLines(digest) : scanLines(digest));
    }
    return result;
  };
}
