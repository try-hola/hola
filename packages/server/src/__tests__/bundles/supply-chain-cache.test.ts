/**
 * Spec 023: only a fully verified result is reused, keyed by digest and trust
 * root; the policy is evaluated on every pull; verified documents live under the
 * data directory and outlive the bundle cache.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { RealBundleService, type CommandRunner, type SignatureSettings } from '../../services/core/bundles';
import { BundleError } from '../../middleware/error-mapping';
import { OFFICIAL_ISSUER } from '../../config/official-trust';
import {
  APP_REF,
  COMPOSE,
  STDERR,
  hexDigest,
  parseAttestationCommand,
  sbomLines,
  scanLines,
} from './fixtures/supply-chain';

const REF = 'ghcr.io/acme/app:1.0.0';
const TRUST = {
  identity: 'https://github.com/acme/c/.github/workflows/p.yml@refs/heads/main',
  issuer: OFFICIAL_ISSUER,
};
const PULL = { appId: 'app', version: '1.0.0', ociRef: REF, source: 'acme', extraAllowlist: ['ghcr.io/acme/*'] };

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
async function temp() {
  const d = await mkdtemp(join(tmpdir(), 'hola-sc-cache-'));
  dirs.push(d);
  return d;
}

const state = { digest: hexDigest('b'), attest: true };
function runner(log: string[]): CommandRunner {
  return async (cmd) => {
    log.push(cmd);
    if (cmd.includes('oras resolve')) return { stdout: state.digest + '\n', stderr: '' };
    if (cmd.startsWith('oras pull')) {
      const out = cmd.match(/-o (\S+)/)![1]!;
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'compose.yaml'), COMPOSE);
      writeFileSync(join(out, 'manifest.json'), '{}');
    }
    if (cmd.includes('cosign verify-attestation')) {
      if (!state.attest) throw new Error(STDERR.noAttestation);
      const { kind, outFile, digest } = parseAttestationCommand(cmd);
      writeFileSync(outFile, kind === 'sbom' ? sbomLines(digest) : scanLines(digest));
    }
    return { stdout: '', stderr: '' };
  };
}

const settings = (over: Partial<SignatureSettings> = {}): SignatureSettings => ({
  policy: 'optional',
  trust: TRUST,
  ...over,
});
const calls = (log: string[]) => log.filter((c) => c.includes('verify-attestation')).length;

async function setup() {
  state.digest = hexDigest('b');
  state.attest = true;
  const cache = await temp();
  const store = await temp();
  const log: string[] = [];
  const svc = (s = settings()) => new RealBundleService(cache, runner(log), s, store);
  return { cache, store, log, svc };
}

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );

describe('supply-chain verdict persistence', () => {
  test('a verified result is reused for the same digest and trust root', async () => {
    const { log, svc } = await setup();
    const first = (await svc().ensurePulled(PULL)).supplyChain!;
    const second = (await svc().ensurePulled(PULL)).supplyChain!;
    expect(calls(log)).toBe(2);
    expect(first.fromCache).toBe(false);
    expect(second.fromCache).toBe(true);
    expect(second.images).toEqual(first.images);
    expect(second.summary).toEqual(first.summary);
    expect(second.sbom.status).toBe('verified');
  });

  test('a new digest or a changed trust root is verified again', async () => {
    const { log, svc } = await setup();
    await svc().ensurePulled(PULL);
    const rotated = { ...TRUST, identity: TRUST.identity.replace('main', 'release') };
    expect((await svc(settings({ trust: rotated })).ensurePulled(PULL)).supplyChain!.fromCache).toBe(false);
    expect(calls(log)).toBe(4);
    state.digest = hexDigest('c');
    expect((await svc(settings({ trust: rotated })).ensurePulled(PULL)).supplyChain).toMatchObject({
      digest: hexDigest('c'),
      fromCache: false,
    });
    expect(calls(log)).toBe(6);
  });

  test('a non-verified result is never persisted', async () => {
    const { cache, store, log, svc } = await setup();
    state.attest = false;
    await svc().ensurePulled(PULL);
    await svc().ensurePulled(PULL);
    expect(calls(log)).toBe(4);
    expect(files(cache).some((f) => f.endsWith('.supply-chain-verdict.json'))).toBe(false);
    expect(files(store)).toEqual([]);
    // ...and once the attestations appear, the next pull sees them.
    state.attest = true;
    expect((await svc().ensurePulled(PULL)).supplyChain!.sbom.status).toBe('verified');
  });

  test('the policy is evaluated on a cache hit', async () => {
    const { svc } = await setup();
    const official = { appId: 'actual', version: '1.0.0', ociRef: 'ghcr.io/try-hola/actual:1.0.0', source: 'hola' };
    const s = settings({
      trust: {},
      official: {
        stableIdentity: 'x',
        prereleaseIdentityRegexp: '^x$',
        issuer: OFFICIAL_ISSUER,
        namespace: 'ghcr.io/try-hola/',
      },
      policy: 'optional',
    });
    state.attest = false;
    await svc(s).ensurePulled(official);
    const err = (await svc({ ...s, policy: 'required' })
      .ensurePulled(official)
      .catch((e) => e)) as BundleError;
    expect(err.code).toBe('SUPPLY_CHAIN_VERIFICATION_FAILED');
  });

  test('documents survive eviction of the bundle cache, and a missing document re-verifies', async () => {
    const { cache, store, log, svc } = await setup();
    const service = svc();
    const record = (await service.ensurePulled(PULL)).supplyChain!;
    const scope = { digest: record.digest!, trustFingerprint: record.trustFingerprint! };
    expect(files(store).filter((f) => f.endsWith('.spdx.json'))).toHaveLength(4);
    expect(files(store).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(files(store).every((f) => f.includes(record.digest!.replace('sha256:', '')))).toBe(true);

    await rm(cache, { recursive: true, force: true });
    expect(JSON.parse(service.documents.readSbom(scope, APP_REF, 'linux/arm64')!).name).toBe(APP_REF);
    // Another trust root's scope sees nothing.
    expect(
      service.documents.readSbom({ ...scope, trustFingerprint: hexDigest('e') }, APP_REF, 'linux/arm64'),
    ).toBeUndefined();

    await svc().ensurePulled(PULL);
    await rm(store, { recursive: true, force: true });
    const before = calls(log);
    expect((await svc().ensurePulled(PULL)).supplyChain!.fromCache).toBe(false);
    expect(calls(log)).toBe(before + 2);
    expect(existsSync(store)).toBe(true);
  });
});
