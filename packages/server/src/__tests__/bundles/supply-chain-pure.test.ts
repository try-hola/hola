/**
 * Spec 023: the pure half of attestation verification: command building,
 * envelope parsing, coverage against the compose, failure classification.
 */

import { describe, expect, test } from 'bun:test';
import { imageKey } from '@hola/shared';
import {
  buildCosignVerifyAttestationCommand,
  classifyAttestationFailure,
  composeImages,
  evaluateSupplyChain,
  parseAttestationEnvelopes,
  type AttestationOutcome,
} from '../../services/core/bundle-supply-chain';
import { classifyCosignFailure } from '../../services/core/bundle-signature';
import {
  OFFICIAL_ISSUER,
  OFFICIAL_PRERELEASE_IDENTITY_REGEXP,
  OFFICIAL_STABLE_IDENTITY,
} from '../../config/official-trust';
import {
  APP_REF,
  COMPOSE,
  DB_REF,
  STDERR,
  allPairs,
  envelope,
  hexDigest,
  sbomLines,
  scanLines,
  scanSummary,
  summaryImage,
} from './fixtures/supply-chain';

const DIGEST = hexDigest('b');
const PINNED = `ghcr.io/try-hola/actual@${DIGEST}`;
const SBOM = 'https://spdx.dev/Document';
const SCAN = 'https://cosign.sigstore.dev/attestation/vuln/v1';

describe('buildCosignVerifyAttestationCommand', () => {
  test('exact identity and issuer, output redirected to the file', () => {
    const cmd = buildCosignVerifyAttestationCommand(
      PINNED,
      { identity: OFFICIAL_STABLE_IDENTITY, issuer: OFFICIAL_ISSUER },
      'sbom',
      '/tmp/a b/sbom.jsonl',
    );
    expect(cmd).toBe(
      `cosign verify-attestation --type spdxjson --certificate-identity ${OFFICIAL_STABLE_IDENTITY} ` +
        `--certificate-oidc-issuer ${OFFICIAL_ISSUER} ${PINNED} > '/tmp/a b/sbom.jsonl'`,
    );
  });

  test('the pre-release pattern is quoted, the scan type is vuln, credentials travel by DOCKER_CONFIG', () => {
    const cmd = buildCosignVerifyAttestationCommand(
      PINNED,
      { identityRegexp: OFFICIAL_PRERELEASE_IDENTITY_REGEXP, issuer: OFFICIAL_ISSUER },
      'scan',
      '/tmp/scan.jsonl',
      { dockerConfigDir: '/tmp/auth' },
    );
    expect(cmd.startsWith('DOCKER_CONFIG=/tmp/auth cosign verify-attestation --type vuln ')).toBe(true);
    expect(cmd).toContain(`--certificate-identity-regexp '${OFFICIAL_PRERELEASE_IDENTITY_REGEXP}'`);
    expect(cmd).not.toContain('--certificate-identity ');
  });

  test('a key replaces the keyless flags', () => {
    const cmd = buildCosignVerifyAttestationCommand(PINNED, { keyPath: '/k.pub' }, 'scan', '/tmp/o');
    expect(cmd).toContain('--key /k.pub');
    expect(cmd).not.toContain('--certificate');
  });
});

describe('parseAttestationEnvelopes', () => {
  test('keeps only statements about this digest with this predicate type', () => {
    const text = [
      envelope(SBOM, DIGEST, { name: 'ours' }),
      envelope(SBOM, hexDigest('c'), { name: 'another bundle' }),
      envelope(SCAN, DIGEST, { name: 'another type' }),
      'not json',
      JSON.stringify({ payload: 'bm90IGpzb24=' }),
    ].join('\n');
    const r = parseAttestationEnvelopes(text, DIGEST, SBOM);
    expect(r.parsed).toBe(3);
    expect(r.statements.map((s) => (s.predicate as { name: string }).name)).toEqual(['ours']);
  });

  test('noise and empty output parse nothing', () => {
    expect(parseAttestationEnvelopes('', DIGEST, SBOM).parsed).toBe(0);
    expect(parseAttestationEnvelopes('[{"critical":{}}]', DIGEST, SBOM).parsed).toBe(0);
  });
});

describe('composeImages', () => {
  test('every service, profile-gated and anchored ones included', () => {
    const images = composeImages(
      `x-base: &base\n  image: ${DB_REF}\nservices:\n  a:\n    <<: *base\n  b:\n    extends: { service: a }\n  c:\n    image: ${APP_REF}\n    profiles: [x]\n`,
    )!;
    expect(images.map((i) => [i.service, i.ref])).toEqual([
      ['a', DB_REF],
      ['b', DB_REF],
      ['c', APP_REF],
    ]);
    expect(images.every((i) => i.key)).toBe(true);
  });

  test('unpinned, built, image-less and included services cannot be covered', () => {
    const images = composeImages(
      `include: [other.yaml]\nservices:\n  a:\n    image: nginx:1\n  b:\n    build: .\n    image: ${APP_REF}\n  c: {}\n`,
    )!;
    expect(images.map((i) => i.key)).toEqual([undefined, undefined, undefined, undefined]);
  });

  test('a document that is not a compose file is undefined', () => {
    expect(composeImages(': : :')).toBeUndefined();
    expect(composeImages('just text')).toBeUndefined();
  });

  test('image identity ignores the tag and writes Docker Hub names out', () => {
    const d = hexDigest('2');
    expect(imageKey(`postgres:16@${d}`)).toBe(`docker.io/library/postgres@${d}`);
    expect(imageKey(`docker.io/library/postgres@${d}`)).toBe(`docker.io/library/postgres@${d}`);
    expect(imageKey(`index.docker.io/pgvector/pgvector:pg16@${d}`)).toBe(`docker.io/pgvector/pgvector@${d}`);
    expect(imageKey(`localhost:5000/x:1@${d}`)).toBe(`localhost:5000/x@${d}`);
    expect(imageKey('postgres:16')).toBeUndefined();
    expect(imageKey('${IMAGE}@' + d)).toBeUndefined();
  });
});

const images = composeImages(COMPOSE)!;
const ok = (text: string, type: string): AttestationOutcome => ({
  ok: true,
  statements: parseAttestationEnvelopes(text, DIGEST, type).statements,
});
const evaluate = (sbom: AttestationOutcome, scan: AttestationOutcome) =>
  evaluateSupplyChain({ digest: DIGEST, images, sbom, scan, trustDescription: 'the test trust root' });
const goodSbom = () => ok(sbomLines(DIGEST), SBOM);
const goodScan = () => ok(scanLines(DIGEST), SCAN);

describe('evaluateSupplyChain', () => {
  test('complete attestations verify, with coverage, the summary and one document per image and platform', () => {
    const r = evaluate(goodSbom(), goodScan());
    expect([r.sbom.status, r.scan.status]).toEqual(['verified', 'verified']);
    expect(r.images).toHaveLength(2);
    expect(r.images[1]).toMatchObject({
      service: 'db',
      ref: DB_REF,
      platforms: ['linux/amd64', 'linux/arm64'],
      coverage: { sbom: ['linux/amd64', 'linux/arm64'], scan: true },
      sbomAvailable: true,
    });
    expect(r.sbomDocuments).toHaveLength(4);
    expect(r.summary?.images).toHaveLength(4);
  });

  test('an uncovered image makes the affected type unsigned, naming it', () => {
    const r = evaluate(
      ok(
        sbomLines(
          DIGEST,
          allPairs().filter(([ref]) => ref !== DB_REF),
        ),
        SBOM,
      ),
      goodScan(),
    );
    expect(r.sbom.status).toBe('unsigned');
    expect(r.sbom.reason).toContain(DB_REF);
    expect(r.scan.status).toBe('verified');
    expect(r.images.every((i) => !i.sbomAvailable)).toBe(true);
    expect(r.sbomDocuments).toEqual([]);
  });

  test('a platform one attestation lists must be covered by the other', () => {
    const sbom = evaluate(ok(sbomLines(DIGEST, allPairs().slice(0, 3)), SBOM), goodScan());
    expect(sbom.sbom.reason).toContain('linux/arm64');
    const summary = scanSummary(DIGEST, { images: [summaryImage('app', APP_REF, 'linux/amd64')] });
    const scan = evaluate(goodSbom(), ok(scanLines(DIGEST, summary), SCAN));
    expect(scan.scan.status).toBe('unsigned');
    expect(scan.scan.reason).toContain(DB_REF);
    expect(scan.sbom.status).toBe('verified');
    expect(scan.summary).toBeUndefined();
  });

  test('a single-platform image is covered on its one platform', () => {
    const summary = scanSummary(DIGEST, {
      images: [summaryImage('app', APP_REF, 'linux/amd64'), summaryImage('db', DB_REF, 'linux/amd64')],
    });
    const r = evaluate(
      ok(
        sbomLines(DIGEST, [
          [APP_REF, 'linux/amd64'],
          [DB_REF, 'linux/amd64'],
        ]),
        SBOM,
      ),
      ok(scanLines(DIGEST, summary), SCAN),
    );
    expect([r.sbom.status, r.scan.status]).toEqual(['verified', 'verified']);
  });

  test('a summary about another digest, or a malformed one, is not verified', () => {
    const other = evaluate(goodSbom(), ok(scanLines(DIGEST, scanSummary(hexDigest('c'))), SCAN));
    expect(other.scan).toMatchObject({
      status: 'unsigned',
      reason: 'the attested scan summary names another bundle digest',
    });
    const bad = evaluate(goodSbom(), ok(scanLines(DIGEST, { schema: 'x' }), SCAN));
    expect(bad.scan).toMatchObject({ status: 'unsigned' });
    expect(bad.scan.reason).toContain('malformed');
    expect(bad.summary).toBeUndefined();
  });

  test('statements about nothing relevant are unsigned', () => {
    const r = evaluate(ok(sbomLines(hexDigest('c')), SBOM), goodScan());
    expect(r.sbom.status).toBe('unsigned');
  });

  test('a cosign failure passes through as that type’s verdict', () => {
    const r = evaluate({ ok: false, status: 'unverifiable', reason: 'no network' }, goodScan());
    expect(r.sbom).toMatchObject({ status: 'unverifiable', reason: 'no network', kind: 'sbom', predicateType: SBOM });
    expect(r.scan.status).toBe('verified');
  });
});

describe('classifyAttestationFailure', () => {
  test('"nothing matched" is determinate; everything else is not', () => {
    expect(classifyAttestationFailure(STDERR.noAttestation).status).toBe('unsigned');
    expect(classifyAttestationFailure(STDERR.wrongPredicate).status).toBe('unsigned');
    expect(classifyAttestationFailure(STDERR.registry).status).toBe('unverifiable');
    expect(classifyAttestationFailure(STDERR.missing).status).toBe('unverifiable');
    expect(classifyAttestationFailure('something new').status).toBe('unverifiable');
  });

  test('the signature classifier is unchanged by the attestation messages', () => {
    expect(classifyCosignFailure(STDERR.wrongPredicate).status).toBe('unverifiable');
  });
});
