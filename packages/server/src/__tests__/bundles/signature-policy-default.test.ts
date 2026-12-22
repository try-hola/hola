/**
 * Spec 013 clarification (2026-12-20): the effective signature policy is
 * resolved PER SOURCE.
 *
 *   - `HOLA_SIGNATURE_POLICY` unset/blank: the official `hola` catalog (exactly
 *     the bundles the built-in official trust root applies to) is `required`;
 *     every other source and install-by-ref stays `optional`.
 *   - Set explicitly to none|optional|required: that value applies to every
 *     source (operator override).
 *   - Malformed: `required` for every source, with a config error.
 *
 * Every verdict records the effective policy and where it came from, and a
 * refusal says how to override it. Driven through RealBundleService's
 * CommandRunner seam: no network, no cosign.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { parseSignaturePolicy } from '../../config/catalog';
import { RealBundleService, resolveSignatureSettings, type CommandRunner } from '../../services/core/bundles';
import { resolveEffectiveSignaturePolicy } from '../../services/core/bundle-signature';
import { OFFICIAL_ISSUER } from '../../config/official-trust';
import { BundleError } from '../../middleware/error-mapping';
import { attested } from './fixtures/supply-chain';

const DIGEST = 'sha256:' + 'b'.repeat(64);
const OFFICIAL_REF = 'ghcr.io/try-hola/actual:1.0.0';
const CUSTOM_REF = 'ghcr.io/acme/app:1.0.0';
const ENV_TRUST = {
  identity: 'https://github.com/acme/catalog/.github/workflows/pub.yml@refs/heads/main',
  issuer: OFFICIAL_ISSUER,
};

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function makeCache() {
  const base = await mkdtemp(join(tmpdir(), 'hola-sigpol-'));
  dirs.push(base);
  return base;
}

type Cosign = 'ok' | 'unsigned' | 'unreachable';

function runner(log: string[], cosign: Cosign = 'ok'): CommandRunner {
  return async (cmd) => {
    log.push(cmd);
    if (cmd.includes('oras resolve')) return { stdout: DIGEST + '\n', stderr: '' };
    if (cmd.startsWith('oras pull')) {
      const out = cmd.match(/-o (\S+)/)?.[1];
      if (out) {
        mkdirSync(out, { recursive: true });
        writeFileSync(join(out, 'compose.yaml'), 'services: {}');
        writeFileSync(join(out, 'manifest.json'), '{}');
      }
      return { stdout: '', stderr: '' };
    }
    if (cmd.includes('cosign verify')) {
      if (cosign === 'unsigned')
        throw new Error('Error: no matching signatures: none of the expected identities matched');
      if (cosign === 'unreachable')
        throw new Error('Error: Get "https://tuf-repo-cdn.sigstore.dev": dial tcp: no such host');
      return { stdout: '[{"critical":{}}]', stderr: '' };
    }
    return { stdout: '', stderr: '' };
  };
}

/** Settings exactly as production builds them from a raw HOLA_SIGNATURE_POLICY value. */
function fromEnv(raw: string | undefined, trust = {}) {
  const parsed = parseSignaturePolicy(raw);
  return resolveSignatureSettings({
    signaturePolicy: parsed.policy,
    signaturePolicySource: parsed.source,
    signaturePolicyConfigError: parsed.configError,
    signatureTrust: trust,
  });
}

const official = { appId: 'actual', version: '1.0.0', ociRef: OFFICIAL_REF, source: 'hola' };
const custom = {
  appId: 'app',
  version: '1.0.0',
  ociRef: CUSTOM_REF,
  source: 'acme',
  extraAllowlist: ['ghcr.io/acme/*'],
};
const byRef = { appId: 'actual', version: '1.0.0', ociRef: OFFICIAL_REF, source: '(ref)' };

async function refusal(p: Promise<unknown>): Promise<BundleError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(BundleError);
    return err as BundleError;
  }
  throw new Error('expected the pull to be refused');
}

describe('parseSignaturePolicy reports where the policy came from', () => {
  test('unset and blank are the default; a recognised value is the operator', () => {
    expect(parseSignaturePolicy(undefined)).toEqual({ policy: 'optional', source: 'default' });
    expect(parseSignaturePolicy('  ')).toEqual({ policy: 'optional', source: 'default' });
    expect(parseSignaturePolicy('optional')).toEqual({ policy: 'optional', source: 'operator' });
    expect(parseSignaturePolicy('none')).toEqual({ policy: 'none', source: 'operator' });
    expect(parseSignaturePolicy('required')).toEqual({ policy: 'required', source: 'operator' });
  });

  test('a malformed value is the operator, read as required', () => {
    const typo = parseSignaturePolicy('requird');
    expect(typo.policy).toBe('required');
    expect(typo.source).toBe('operator');
    expect(typo.configError).toMatch(/requird/);
  });
});

describe('resolveEffectiveSignaturePolicy', () => {
  test('default: official is required, everything else keeps the configured base', () => {
    expect(resolveEffectiveSignaturePolicy({ policy: 'optional', source: 'default', official: true })).toEqual({
      policy: 'required',
      source: 'default',
    });
    expect(resolveEffectiveSignaturePolicy({ policy: 'optional', source: 'default', official: false })).toEqual({
      policy: 'optional',
      source: 'default',
    });
  });

  test('an operator value applies to every source, official included', () => {
    for (const policy of ['none', 'optional', 'required'] as const) {
      for (const isOfficial of [true, false]) {
        expect(resolveEffectiveSignaturePolicy({ policy, source: 'operator', official: isOfficial })).toEqual({
          policy,
          source: 'operator',
        });
      }
    }
  });
});

describe('HOLA_SIGNATURE_POLICY unset: official catalog is required', () => {
  test('an unsigned official bundle is refused, and the refusal says how to override', async () => {
    const svc = new RealBundleService(await makeCache(), runner([], 'unsigned'), fromEnv(undefined));
    const err = await refusal(svc.ensurePulled(official));
    expect(err.code).toBe('SIGNATURE_VERIFICATION_FAILED');
    expect(err.message).toContain('unsigned');
    expect(err.message).toMatch(/default for the official catalog/);
    expect(err.message).toMatch(/HOLA_SIGNATURE_POLICY is unset/);
    expect(err.message).toMatch(/HOLA_SIGNATURE_POLICY=optional/);
    expect(err.details).toMatchObject({ policy: 'required', policySource: 'default', status: 'unsigned' });
  });

  test('an unverifiable official bundle (Sigstore unreachable) is refused', async () => {
    const svc = new RealBundleService(await makeCache(), runner([], 'unreachable'), fromEnv(''));
    const err = await refusal(svc.ensurePulled(official));
    expect(err.code).toBe('SIGNATURE_VERIFICATION_FAILED');
    expect(err.details).toMatchObject({ status: 'unverifiable', policy: 'required', policySource: 'default' });
  });

  test('a verified official bundle installs and records the effective policy and its source', async () => {
    // Attested too: under `required` an official bundle also needs verified attestations (spec 023).
    const svc = new RealBundleService(await makeCache(), attested(runner([])), fromEnv(undefined), await makeCache());
    const info = await svc.ensurePulled(official);
    expect(info.signature).toMatchObject({
      status: 'verified',
      trustSource: 'official',
      policy: 'required',
      policySource: 'default',
    });
  });

  test('a custom source with no verification installs with a warning, recorded as optional by default', async () => {
    const log: string[] = [];
    const svc = new RealBundleService(await makeCache(), runner(log), fromEnv(undefined));
    const info = await svc.ensurePulled(custom);
    expect(info.signature).toMatchObject({
      status: 'unverifiable',
      trustSource: 'none',
      policy: 'optional',
      policySource: 'default',
    });
    expect(log.filter((c) => c.includes('cosign verify'))).toHaveLength(0);
  });

  test('a custom source whose operator trust does not match still installs (optional by default)', async () => {
    const svc = new RealBundleService(await makeCache(), runner([], 'unsigned'), fromEnv(undefined, ENV_TRUST));
    const info = await svc.ensurePulled(custom);
    expect(info.signature).toMatchObject({
      status: 'unsigned',
      trustSource: 'operator',
      policy: 'optional',
      policySource: 'default',
    });
  });

  test('install-by-ref of an official-namespace ref stays optional', async () => {
    const svc = new RealBundleService(await makeCache(), runner([], 'unsigned'), fromEnv(undefined));
    const info = await svc.ensurePulled(byRef);
    expect(info.signature).toMatchObject({ trustSource: 'none', policy: 'optional', policySource: 'default' });
  });

  test('a cache hit on the official source is refused too when the verdict is not verified', async () => {
    const base = await makeCache();
    // Warm the cache under an explicit optional...
    await new RealBundleService(base, runner([], 'unsigned'), fromEnv('optional')).ensurePulled(official);
    // ...then the operator removes the override: the cached unsigned bundle is refused.
    const err = await refusal(
      new RealBundleService(base, runner([], 'unsigned'), fromEnv(undefined)).ensurePulled(official),
    );
    expect(err.details).toMatchObject({ policy: 'required', policySource: 'default' });
  });

  test('the default configuration is healthy', async () => {
    const s = fromEnv(undefined);
    expect(s.configError).toBeUndefined();
    expect(s.policySource).toBe('default');
  });
});

describe('HOLA_SIGNATURE_POLICY set explicitly: applies to every source', () => {
  test('explicit optional lets an unsigned official bundle install, recorded as the operator choice', async () => {
    const svc = new RealBundleService(await makeCache(), runner([], 'unsigned'), fromEnv('optional'));
    const info = await svc.ensurePulled(official);
    expect(info.signature).toMatchObject({
      status: 'unsigned',
      trustSource: 'official',
      policy: 'optional',
      policySource: 'operator',
    });
  });

  test('explicit none checks nothing for the official source either', async () => {
    const log: string[] = [];
    const svc = new RealBundleService(await makeCache(), runner(log, 'unsigned'), fromEnv('none'));
    const info = await svc.ensurePulled(official);
    expect(info.signature).toMatchObject({ status: 'unverifiable', policy: 'none', policySource: 'operator' });
    expect(log.filter((c) => c.includes('cosign verify'))).toHaveLength(0);
  });

  test('explicit required refuses an unverified custom bundle', async () => {
    const svc = new RealBundleService(await makeCache(), runner([]), fromEnv('required'));
    const err = await refusal(svc.ensurePulled(custom));
    expect(err.code).toBe('SIGNATURE_VERIFICATION_FAILED');
    expect(err.message).toMatch(/HOLA_SIGNATURE_POLICY=required/);
    expect(err.details).toMatchObject({ policy: 'required', policySource: 'operator', status: 'unverifiable' });
  });

  test('a malformed value is required for every source', async () => {
    const s = fromEnv('requird', ENV_TRUST);
    expect(s.configError).toMatch(/requird/);
    const off = await refusal(new RealBundleService(await makeCache(), runner([]), s).ensurePulled(official));
    expect(off.details).toMatchObject({ policy: 'required', policySource: 'operator' });
    const cus = await refusal(new RealBundleService(await makeCache(), runner([]), s).ensurePulled(custom));
    expect(cus.details).toMatchObject({ policy: 'required', policySource: 'operator' });
    const ref = await refusal(new RealBundleService(await makeCache(), runner([]), s).ensurePulled(byRef));
    expect(ref.details).toMatchObject({ policy: 'required', policySource: 'operator' });
  });
});
