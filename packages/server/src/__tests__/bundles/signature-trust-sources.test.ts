/**
 * Spec 013 — per-source signature trust and the recorded verdict.
 *
 * The official `hola` source carries a built-in trust root (the try-hola/apps
 * publishing workflow's keyless identity); custom sources and install-by-ref
 * never receive it. Every pull returns a BundleSignatureRecord, on fresh pulls
 * and cache hits alike, naming the trust root that judged it.
 *
 * Driven through RealBundleService's CommandRunner seam: no network, no cosign.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  RealBundleService,
  resolveSignatureSettings,
  type CommandRunner,
  type SignatureSettings,
} from '../../services/core/bundles';
import {
  buildCosignVerifyCommand,
  evaluateSignatureConfig,
  isPrereleaseVersion,
  refTag,
  resolveBundleTrust,
} from '../../services/core/bundle-signature';
import {
  OFFICIAL_ISSUER,
  OFFICIAL_PRERELEASE_IDENTITY_REGEXP,
  OFFICIAL_STABLE_IDENTITY,
  OFFICIAL_TRUST,
} from '../../config/official-trust';
import { BundleError } from '../../middleware/error-mapping';

const DIGEST = 'sha256:' + 'a'.repeat(64);
const OFFICIAL_REF = 'ghcr.io/try-hola/actual:1.0.0';
const ENV_TRUST = {
  identity: 'https://github.com/acme/catalog/.github/workflows/pub.yml@refs/heads/main',
  issuer: OFFICIAL_ISSUER,
};

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function makeCache() {
  const base = await mkdtemp(join(tmpdir(), 'hola-sig013-'));
  dirs.push(base);
  return base;
}

function runner(log: string[], cosign: 'ok' | 'unsigned' = 'ok'): CommandRunner {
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
      return { stdout: '[{"critical":{}}]', stderr: '' };
    }
    return { stdout: '', stderr: '' };
  };
}

/** Production-shaped settings: the official root injected, operator trust from "env". */
function prodSettings(policy: SignatureSettings['policy'], trust: SignatureSettings['trust'] = {}): SignatureSettings {
  return resolveSignatureSettings({ signaturePolicy: policy, signatureTrust: trust });
}

// Signature verifications only: `verify-attestation` (spec 023) is counted by its own suites.
const cosignCalls = (log: string[]) => log.filter((c) => c.includes('cosign verify --output'));

describe('resolveBundleTrust', () => {
  test('official only for an explicit hola source in the official namespace', () => {
    const base = { ociRef: OFFICIAL_REF, envTrust: {}, official: OFFICIAL_TRUST };
    expect(resolveBundleTrust({ ...base, source: 'hola', version: '1.0.0' }).trustSource).toBe('official');
    expect(resolveBundleTrust({ ...base, source: undefined, version: '1.0.0' }).trustSource).toBe('none');
    expect(resolveBundleTrust({ ...base, source: '(ref)', version: '1.0.0' }).trustSource).toBe('none');
    expect(resolveBundleTrust({ ...base, source: 'acme', version: '1.0.0' }).trustSource).toBe('none');
    expect(resolveBundleTrust({ ...base, source: 'hola', ociRef: 'ghcr.io/someone/x:1.0.0' }).trustSource).toBe('none');
    // A look-alike namespace is not the official one.
    expect(resolveBundleTrust({ ...base, source: 'hola', ociRef: 'ghcr.io/try-hola-evil/x:1.0.0' }).trustSource).toBe(
      'none',
    );
    // Without the injected official root, F05 behaviour: operator only.
    expect(resolveBundleTrust({ ...base, official: undefined, source: 'hola' }).trustSource).toBe('none');
  });

  test('stable gets the exact main identity; only pre-releases get the anchored pattern', () => {
    const stable = resolveBundleTrust({
      source: 'hola',
      ociRef: OFFICIAL_REF,
      version: '1.0.0',
      envTrust: {},
      official: OFFICIAL_TRUST,
    });
    expect(stable.trust).toEqual({ identity: OFFICIAL_STABLE_IDENTITY, issuer: OFFICIAL_ISSUER });
    const rc = resolveBundleTrust({
      source: 'hola',
      ociRef: 'ghcr.io/try-hola/actual:1.1.0-rc.1',
      version: '1.1.0-rc.1',
      envTrust: {},
      official: OFFICIAL_TRUST,
    });
    expect(rc.trust).toEqual({ identityRegexp: OFFICIAL_PRERELEASE_IDENTITY_REGEXP, issuer: OFFICIAL_ISSUER });
    // A digest-only ref has no tag to contradict the version.
    const byDigest = resolveBundleTrust({
      source: 'hola',
      ociRef: `ghcr.io/try-hola/actual@sha256:${'e'.repeat(64)}`,
      version: '1.1.0-rc.1',
      envTrust: {},
      official: OFFICIAL_TRUST,
    });
    expect(byDigest.trust.identityRegexp).toBe(OFFICIAL_PRERELEASE_IDENTITY_REGEXP);
    // A pre-release LABEL on a stable TAG is held to the exact main identity.
    const mislabelled = resolveBundleTrust({
      source: 'hola',
      ociRef: OFFICIAL_REF,
      version: '1.1.0-rc.1',
      envTrust: {},
      official: OFFICIAL_TRUST,
    });
    expect(mislabelled.trust).toEqual({ identity: OFFICIAL_STABLE_IDENTITY, issuer: OFFICIAL_ISSUER });
    // Non-semver versions are treated as stable (strictest).
    expect(
      resolveBundleTrust({
        source: 'hola',
        ociRef: OFFICIAL_REF,
        version: 'latest',
        envTrust: {},
        official: OFFICIAL_TRUST,
      }).trust.identity,
    ).toBe(OFFICIAL_STABLE_IDENTITY);
  });

  test('the official root wins over operator trust for official bundles only', () => {
    const o = resolveBundleTrust({
      source: 'hola',
      ociRef: OFFICIAL_REF,
      version: '1.0.0',
      envTrust: ENV_TRUST,
      official: OFFICIAL_TRUST,
    });
    expect(o.trustSource).toBe('official');
    const c = resolveBundleTrust({
      source: 'acme',
      ociRef: 'ghcr.io/acme/x:1',
      version: '1',
      envTrust: ENV_TRUST,
      official: OFFICIAL_TRUST,
    });
    expect(c).toEqual({ trustSource: 'operator', trust: ENV_TRUST });
  });

  test('refTag reads the tag, ignoring a registry port and a digest', () => {
    expect(refTag('ghcr.io/try-hola/actual:1.0.0')).toBe('1.0.0');
    expect(refTag('localhost:5000/a/b:2.0.0-rc.1@sha256:abc')).toBe('2.0.0-rc.1');
    expect(refTag('localhost:5000/a/b')).toBeUndefined();
    expect(refTag('ghcr.io/a/b@sha256:abc')).toBeUndefined();
  });

  test('isPrereleaseVersion', () => {
    expect(isPrereleaseVersion('1.2.3-rc.1')).toBe(true);
    expect(isPrereleaseVersion('1.2.3-beta+build.5')).toBe(true);
    expect(isPrereleaseVersion('1.2.3')).toBe(false);
    expect(isPrereleaseVersion('1.2.3+build')).toBe(false);
    expect(isPrereleaseVersion('latest')).toBe(false);
    expect(isPrereleaseVersion(undefined)).toBe(false);
  });

  test('the pre-release pattern is anchored and matches only main or PR merge refs', () => {
    const re = new RegExp(OFFICIAL_PRERELEASE_IDENTITY_REGEXP);
    const wf = 'https://github.com/try-hola/apps/.github/workflows/build-and-publish.yml';
    expect(re.test(`${wf}@refs/pull/12/merge`)).toBe(true);
    expect(re.test(`${wf}@refs/heads/main`)).toBe(true);
    expect(re.test(`${wf}@refs/pull/0/merge`)).toBe(false);
    expect(re.test(`${wf}@refs/heads/feature`)).toBe(false);
    expect(re.test(`${wf}@refs/pull/12/head`)).toBe(false);
    expect(re.test(`x${wf}@refs/heads/main`)).toBe(false);
    expect(re.test(`${wf}@refs/heads/main/x`)).toBe(false);
    expect(re.test(wf.replace('try-hola/apps', 'evil/apps') + '@refs/heads/main')).toBe(false);
  });
});

describe('cosign command for keyless patterns', () => {
  test('emits --certificate-identity-regexp for a pattern and never both flags', () => {
    const cmd = buildCosignVerifyCommand(`ghcr.io/try-hola/x@${DIGEST}`, {
      identityRegexp: '^a$',
      issuer: OFFICIAL_ISSUER,
    });
    expect(cmd).toContain("--certificate-identity-regexp '^a$'");
    expect(cmd).not.toContain('--certificate-identity ');
  });

  test('operator regexp must be anchored and exclusive with an exact identity', () => {
    expect(evaluateSignatureConfig('optional', { identityRegexp: 'acme', issuer: OFFICIAL_ISSUER })).toMatch(
      /anchored/,
    );
    // `^a|b$` is (^a)|(b$): textually anchored, each alternative only at one end.
    expect(
      evaluateSignatureConfig('optional', { identityRegexp: '^https://github.com/acme/x|y$', issuer: OFFICIAL_ISSUER }),
    ).toMatch(/anchored/);
    // Alternation inside a group, and a literal `|` (escaped or in a class), are fine.
    expect(
      evaluateSignatureConfig('optional', { identityRegexp: '^x@refs/(heads/main|tags/v1)$', issuer: OFFICIAL_ISSUER }),
    ).toBeUndefined();
    expect(
      evaluateSignatureConfig('optional', { identityRegexp: '^a\\|b[|]c$', issuer: OFFICIAL_ISSUER }),
    ).toBeUndefined();
    // The built-in pre-release pattern itself passes the operator rule.
    expect(
      evaluateSignatureConfig('optional', {
        identityRegexp: OFFICIAL_PRERELEASE_IDENTITY_REGEXP,
        issuer: OFFICIAL_ISSUER,
      }),
    ).toBeUndefined();
    expect(
      evaluateSignatureConfig('optional', { identityRegexp: '^acme$', identity: 'x', issuer: OFFICIAL_ISSUER }),
    ).toMatch(/both set/);
    expect(evaluateSignatureConfig('optional', { identityRegexp: '^acme$' })).toMatch(/ISSUER/);
    expect(evaluateSignatureConfig('optional', { identityRegexp: '^acme$', issuer: OFFICIAL_ISSUER })).toBeUndefined();
  });

  test('`required` without operator trust is a working configuration once the official root exists', () => {
    expect(evaluateSignatureConfig('required', {})).toMatch(/no signing trust root/); // F05, unchanged
    expect(evaluateSignatureConfig('required', {}, { officialTrust: true })).toBeUndefined();
    expect(prodSettings('required').configError).toBeUndefined();
  });
});

describe('ensurePulled records the verdict and its trust source', () => {
  test('official stable bundle: exact main identity, verified, trustSource official', async () => {
    const log: string[] = [];
    const svc = new RealBundleService(await makeCache(), runner(log), prodSettings('optional'));
    const info = await svc.ensurePulled({ appId: 'actual', version: '1.0.0', ociRef: OFFICIAL_REF, source: 'hola' });
    const [cmd] = cosignCalls(log);
    expect(cmd).toContain(`--certificate-identity ${OFFICIAL_STABLE_IDENTITY}`);
    expect(cmd).toContain(`--certificate-oidc-issuer ${OFFICIAL_ISSUER}`);
    expect(cmd).not.toContain('regexp');
    expect(cmd).toContain(DIGEST);
    expect(info.signature).toMatchObject({
      status: 'verified',
      trustSource: 'official',
      policy: 'optional',
      fromCache: false,
      digest: DIGEST,
    });
    expect(info.signature?.trustFingerprint).toMatch(/^sha256:/);
  });

  test('official pre-release: anchored pattern', async () => {
    const log: string[] = [];
    const svc = new RealBundleService(await makeCache(), runner(log), prodSettings('optional'));
    await svc.ensurePulled({
      appId: 'actual',
      version: '1.1.0-rc.1',
      ociRef: 'ghcr.io/try-hola/actual:1.1.0-rc.1',
      source: 'hola',
    });
    expect(cosignCalls(log)[0]).toContain('--certificate-identity-regexp');
  });

  test('a cache hit reports fromCache and does not re-run cosign', async () => {
    const base = await makeCache();
    const log: string[] = [];
    const svc = new RealBundleService(base, runner(log), prodSettings('optional'));
    await svc.ensurePulled({ appId: 'actual', version: '1.0.0', ociRef: OFFICIAL_REF, source: 'hola' });
    const second = await svc.ensurePulled({ appId: 'actual', version: '1.0.0', ociRef: OFFICIAL_REF, source: 'hola' });
    expect(second.signature).toMatchObject({ status: 'verified', fromCache: true, trustSource: 'official' });
    expect(cosignCalls(log)).toHaveLength(1);
  });

  test('a trust change invalidates the cached verdict', async () => {
    const base = await makeCache();
    const log: string[] = [];
    // Verified under operator trust (custom source)...
    const ref = 'ghcr.io/acme/app:1.0.0';
    await new RealBundleService(base, runner(log), prodSettings('optional', ENV_TRUST)).ensurePulled({
      appId: 'app',
      version: '1.0.0',
      ociRef: ref,
      source: 'acme',
      extraAllowlist: ['ghcr.io/acme/*'],
    });
    // ...then the operator rotates the identity: the persisted verdict is not reused.
    const rotated = { ...ENV_TRUST, identity: ENV_TRUST.identity.replace('main', 'release') };
    const info = await new RealBundleService(
      base,
      runner(log, 'unsigned'),
      prodSettings('optional', rotated),
    ).ensurePulled({ appId: 'app', version: '1.0.0', ociRef: ref, source: 'acme', extraAllowlist: ['ghcr.io/acme/*'] });
    expect(info.signature).toMatchObject({ status: 'unsigned', fromCache: false, trustSource: 'operator' });
    expect(cosignCalls(log)).toHaveLength(2);
  });

  test('custom source with no operator trust: unverifiable, trustSource none, cosign never invoked', async () => {
    const log: string[] = [];
    const svc = new RealBundleService(await makeCache(), runner(log), prodSettings('optional'));
    const info = await svc.ensurePulled({
      appId: 'app',
      version: '1.0.0',
      ociRef: 'ghcr.io/try-hola/app:1.0.0',
      source: 'acme',
    });
    expect(info.signature).toMatchObject({ status: 'unverifiable', trustSource: 'none' });
    expect(info.signature?.trustFingerprint).toBeUndefined();
    expect(cosignCalls(log)).toHaveLength(0);
  });

  test('custom source with operator trust uses the operator identity, not the official one', async () => {
    const log: string[] = [];
    const svc = new RealBundleService(await makeCache(), runner(log), prodSettings('optional', ENV_TRUST));
    const info = await svc.ensurePulled({
      appId: 'app',
      version: '1.0.0',
      ociRef: 'ghcr.io/acme/app:1.0.0',
      source: 'acme',
      extraAllowlist: ['ghcr.io/acme/*'],
    });
    expect(cosignCalls(log)[0]).toContain(ENV_TRUST.identity);
    expect(cosignCalls(log)[0]).not.toContain('try-hola/apps');
    expect(info.signature).toMatchObject({ status: 'verified', trustSource: 'operator' });
  });

  test('install-by-ref never gets the official root, even for an official-namespace ref', async () => {
    const log: string[] = [];
    const svc = new RealBundleService(await makeCache(), runner(log), prodSettings('optional'));
    const info = await svc.ensurePulled({ appId: 'actual', version: '1.0.0', ociRef: OFFICIAL_REF, source: '(ref)' });
    expect(info.signature?.trustSource).toBe('none');
    expect(cosignCalls(log)).toHaveLength(0);
  });

  test('policy none records "not checked" without invoking cosign', async () => {
    const log: string[] = [];
    const svc = new RealBundleService(await makeCache(), runner(log), prodSettings('none'));
    const info = await svc.ensurePulled({ appId: 'actual', version: '1.0.0', ociRef: OFFICIAL_REF, source: 'hola' });
    expect(info.signature).toMatchObject({ status: 'unverifiable', policy: 'none', trustSource: 'none' });
    expect(info.signature?.reason).toMatch(/nothing was checked/);
    expect(cosignCalls(log)).toHaveLength(0);
  });

  test('required refuses an official bundle signed by an unexpected identity', async () => {
    const svc = new RealBundleService(await makeCache(), runner([], 'unsigned'), prodSettings('required'));
    await expect(
      svc.ensurePulled({ appId: 'actual', version: '1.0.0', ociRef: OFFICIAL_REF, source: 'hola' }),
    ).rejects.toBeInstanceOf(BundleError);
  });

  test('operator-trust misconfiguration does not block official bundles; a malformed policy does', async () => {
    const bad = { identity: 'x' }; // identity without issuer
    const s = prodSettings('optional', bad);
    expect(s.configError).toMatch(/ISSUER/);
    const log: string[] = [];
    const ok = await new RealBundleService(await makeCache(), runner(log), s).ensurePulled({
      appId: 'actual',
      version: '1.0.0',
      ociRef: OFFICIAL_REF,
      source: 'hola',
    });
    expect(ok.signature?.status).toBe('verified');
    const custom = await new RealBundleService(await makeCache(), runner([]), s).ensurePulled({
      appId: 'app',
      version: '1.0.0',
      ociRef: 'ghcr.io/acme/app:1.0.0',
      source: 'acme',
      extraAllowlist: ['ghcr.io/acme/*'],
    });
    expect(custom.signature?.status).toBe('unverifiable');

    const typo = resolveSignatureSettings({
      signaturePolicy: 'required',
      signatureTrust: {},
      signaturePolicyConfigError: 'HOLA_SIGNATURE_POLICY="requird" ...',
    });
    await expect(
      new RealBundleService(await makeCache(), runner([]), typo).ensurePulled({
        appId: 'actual',
        version: '1.0.0',
        ociRef: OFFICIAL_REF,
        source: 'hola',
      }),
    ).rejects.toBeInstanceOf(BundleError);
  });
});
