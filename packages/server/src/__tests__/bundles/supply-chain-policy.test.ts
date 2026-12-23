/**
 * Spec 023: install-time attestation policy, per type x outcome x policy x
 * source, through RealBundleService's CommandRunner seam (no network, no cosign).
 *
 * Refused under `required` only for an official bundle that is not on the
 * grandfather list; everything else installs and records what was found.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AttestationKind } from '@hola/shared';
import { parseSignaturePolicy } from '../../config/catalog';
import {
  RealBundleService,
  resolveSignatureSettings,
  type CommandRunner,
  type EnsurePulledOpts,
} from '../../services/core/bundles';
import { BundleError } from '../../middleware/error-mapping';
import { OFFICIAL_ISSUER } from '../../config/official-trust';
import {
  COMPOSE,
  DB_REF,
  STDERR,
  allPairs,
  hexDigest,
  parseAttestationCommand,
  sbomLines,
  scanLines,
  scanSummary,
  summaryImage,
  APP_REF,
  PLATFORMS,
} from './fixtures/supply-chain';

const DIGEST = hexDigest('b');
const OFFICIAL_REF = 'ghcr.io/try-hola/actual:1.0.0';
const CUSTOM_REF = 'ghcr.io/acme/app:1.0.0';
const ENV_TRUST = {
  identity: 'https://github.com/acme/catalog/.github/workflows/pub.yml@refs/heads/main',
  issuer: OFFICIAL_ISSUER,
};

const dirs: string[] = [];
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});
async function temp() {
  const d = await mkdtemp(join(tmpdir(), 'hola-sc-pol-'));
  dirs.push(d);
  return d;
}

type Outcome = 'verified' | 'missing' | 'foreign' | 'gap' | 'unverifiable' | 'unparseable';
const OUTCOMES: Outcome[] = ['verified', 'missing', 'foreign', 'gap', 'unverifiable', 'unparseable'];
const EXPECTED = {
  verified: 'verified',
  missing: 'unsigned',
  foreign: 'unsigned',
  gap: 'unsigned',
  unverifiable: 'unverifiable',
  unparseable: 'unverifiable',
} as const;

function runner(log: string[], outcome: Record<AttestationKind, Outcome>): CommandRunner {
  return async (cmd) => {
    log.push(cmd);
    if (cmd.includes('oras resolve')) return { stdout: DIGEST + '\n', stderr: '' };
    if (cmd.startsWith('oras pull')) {
      const out = cmd.match(/-o (\S+)/)![1]!;
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'compose.yaml'), COMPOSE);
      writeFileSync(join(out, 'manifest.json'), '{}');
      return { stdout: '', stderr: '' };
    }
    if (cmd.includes('cosign verify-attestation')) {
      const { kind, outFile } = parseAttestationCommand(cmd);
      const o = outcome[kind];
      if (o === 'missing') throw new Error(STDERR.wrongPredicate);
      if (o === 'foreign') throw new Error(STDERR.noAttestation);
      if (o === 'unverifiable') throw new Error(STDERR.registry);
      let text = kind === 'sbom' ? sbomLines(DIGEST) : scanLines(DIGEST);
      if (o === 'gap') {
        text =
          kind === 'sbom'
            ? sbomLines(
                DIGEST,
                allPairs().filter(([ref]) => ref !== DB_REF),
              )
            : scanLines(DIGEST, scanSummary(DIGEST, { images: PLATFORMS.map((p) => summaryImage('app', APP_REF, p)) }));
      }
      writeFileSync(outFile, o === 'unparseable' ? 'garbage\n' : text);
      return { stdout: '', stderr: '' };
    }
    return { stdout: '[{"critical":{}}]', stderr: '' };
  };
}

type Source = 'official' | 'grandfathered' | 'custom-trusted' | 'custom-untrusted' | 'by-ref';
const SOURCES: Source[] = ['official', 'grandfathered', 'custom-trusted', 'custom-untrusted', 'by-ref'];
type Policy = 'required' | 'optional' | 'none' | 'unset';
const POLICIES: Policy[] = ['required', 'optional', 'none', 'unset'];

const PULL: Record<Source, EnsurePulledOpts> = {
  official: { appId: 'actual', version: '1.0.0', ociRef: OFFICIAL_REF, source: 'hola' },
  grandfathered: { appId: 'actual', version: '1.0.0', ociRef: OFFICIAL_REF, source: 'hola' },
  'custom-trusted': {
    appId: 'app',
    version: '1.0.0',
    ociRef: CUSTOM_REF,
    source: 'acme',
    extraAllowlist: ['ghcr.io/acme/*'],
  },
  'custom-untrusted': {
    appId: 'app',
    version: '1.0.0',
    ociRef: CUSTOM_REF,
    source: 'acme',
    extraAllowlist: ['ghcr.io/acme/*'],
  },
  'by-ref': { appId: 'actual', version: '1.0.0', ociRef: OFFICIAL_REF, source: '(ref)' },
};

async function service(source: Source, policy: Policy, run: CommandRunner) {
  const parsed = parseSignaturePolicy(policy === 'unset' ? undefined : policy);
  const settings = resolveSignatureSettings({
    signaturePolicy: parsed.policy,
    signaturePolicySource: parsed.source,
    signaturePolicyConfigError: parsed.configError,
    signatureTrust: source === 'custom-trusted' ? ENV_TRUST : {},
  });
  if (source === 'grandfathered') {
    settings.grandfathered = [{ ref: OFFICIAL_REF, version: '1.0.0', digest: DIGEST }];
  }
  return new RealBundleService(await temp(), run, settings, await temp());
}

const attestationCalls = (log: string[]) => log.filter((c) => c.includes('cosign verify-attestation'));

describe.each(['sbom', 'scan'] as AttestationKind[])('%s attestation', (kind) => {
  describe.each(SOURCES)('%s bundle', (source) => {
    for (const policy of POLICIES) {
      test.each(OUTCOMES)(`${policy} policy, %s`, async (outcome) => {
        const log: string[] = [];
        const outcomes = { sbom: 'verified', scan: 'verified', [kind]: outcome } as Record<AttestationKind, Outcome>;
        const svc = await service(source, policy, runner(log, outcomes));
        const pull = svc.ensurePulled(PULL[source]);

        const official = source === 'official' || source === 'grandfathered';
        const effective = policy === 'unset' ? (official ? 'required' : 'optional') : policy;
        const judged = official || source === 'custom-trusted';

        // A source with no trust root cannot pass an operator's `required` at all:
        // the signature gate refuses it first, exactly as before.
        if (!judged && effective === 'required') {
          expect(((await pull.catch((e) => e)) as BundleError).code).toBe('SIGNATURE_VERIFICATION_FAILED');
          expect(attestationCalls(log)).toEqual([]);
          return;
        }

        if (source === 'official' && effective === 'required' && outcome !== 'verified') {
          const err = (await pull.catch((e) => e)) as BundleError;
          expect(err).toBeInstanceOf(BundleError);
          expect(err.code).toBe('SUPPLY_CHAIN_VERIFICATION_FAILED');
          expect(err.message).toContain(OFFICIAL_REF);
          expect(err.message).toContain(`${kind} is ${EXPECTED[outcome]}`);
          expect(err.message).toContain('HOLA_SIGNATURE_POLICY=optional');
          expect(err.details).toMatchObject({
            digest: DIGEST,
            [kind]: { status: EXPECTED[outcome] },
            policy: 'required',
            trustSource: 'official',
            grandfathered: false,
          });
          return;
        }

        const record = (await pull).supplyChain!;
        expect(record.policy).toBe(effective);
        expect(record.grandfathered).toBe(source === 'grandfathered');
        expect(record.required).toBe(source === 'official' && effective === 'required');
        if (effective === 'none') {
          expect(attestationCalls(log)).toEqual([]);
          expect(record[kind].reason).toContain('nothing was checked');
          expect(record[kind].status).toBe('unverifiable');
          expect(record.images).toEqual([]);
          expect(record.summary).toBeUndefined();
          return;
        }
        if (!judged) {
          expect(attestationCalls(log)).toEqual([]);
          expect([record.sbom.status, record.scan.status]).toEqual(['unverifiable', 'unverifiable']);
          return;
        }
        expect(record[kind].status).toBe(EXPECTED[outcome]);
        expect(record[kind === 'sbom' ? 'scan' : 'sbom'].status).toBe('verified');
        // Evidence appears only with the matching verified verdict.
        expect(record.summary !== undefined).toBe(record.scan.status === 'verified');
        expect(record.images.some((i) => i.sbomAvailable)).toBe(record.sbom.status === 'verified');
      });
    }
  });
});

describe('record and ordering', () => {
  test('attestations are verified with the same trust root as the signature, after it', async () => {
    const log: string[] = [];
    const svc = await service('official', 'unset', runner(log, { sbom: 'verified', scan: 'verified' }));
    const record = (await svc.ensurePulled(PULL.official)).supplyChain!;
    const calls = log.filter((c) => c.startsWith('cosign '));
    expect(calls.map((c) => c.split(' ')[1])).toEqual(['verify', 'verify-attestation', 'verify-attestation']);
    const trust = (c: string) => c.match(/--certificate-identity \S+ --certificate-oidc-issuer \S+/)![0];
    expect(new Set(calls.map(trust)).size).toBe(1);
    expect(calls.every((c) => c.includes(`@${DIGEST}`))).toBe(true);
    expect(record).toMatchObject({ trustSource: 'official', digest: DIGEST, fromCache: false, required: true });
    expect(record.trustFingerprint).toMatch(/^sha256:/);
  });

  test('a pre-release is verified with the pre-release pattern, as its signature is', async () => {
    const log: string[] = [];
    const svc = await service('official', 'unset', runner(log, { sbom: 'verified', scan: 'verified' }));
    await svc.ensurePulled({ ...PULL.official, version: '1.1.0-rc.1', ociRef: 'ghcr.io/try-hola/actual:1.1.0-rc.1' });
    expect(attestationCalls(log).every((c) => c.includes('--certificate-identity-regexp'))).toBe(true);
  });

  test('a different digest under a grandfathered reference is not grandfathered', async () => {
    const svc = await service('grandfathered', 'unset', runner([], { sbom: 'missing', scan: 'missing' }));
    (svc as unknown as { signature: { grandfathered: unknown } }).signature.grandfathered = [
      { ref: OFFICIAL_REF, version: '1.0.0', digest: hexDigest('c') },
    ];
    const err = (await svc.ensurePulled(PULL.official).catch((e) => e)) as BundleError;
    expect(err.code).toBe('SUPPLY_CHAIN_VERIFICATION_FAILED');
  });

  test('by default the shipped list is used, and an unlisted bundle is not on it', async () => {
    const svc = await service('official', 'optional', runner([], { sbom: 'missing', scan: 'missing' }));
    expect((await svc.ensurePulled(PULL.official)).supplyChain!.grandfathered).toBe(false);
  });
});
