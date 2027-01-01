/**
 * A fresh pull resolves the ref once and pulls that digest; every later step
 * (verification, attestations, the cache record) is about that digest. The
 * records that let a later pull reuse a verification live in a server-owned
 * store, never in the directory an artifact is extracted into.
 *
 * Everything runs through RealBundleService's CommandRunner seam: no network,
 * no oras, no cosign.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { RealBundleService, type CommandRunner, type SignatureSettings } from '../../services/core/bundles';
import { BundleCacheManager } from '../../services/core/bundle-cache';
import { trustFingerprint } from '../../services/core/bundle-signature';
import {
  BundleVerificationStore,
  RESERVED_BUNDLE_FILE_NAMES,
  VERIFICATION_DIR_NAME,
} from '../../services/core/bundle-verification-store';
import { BundleError } from '../../middleware/error-mapping';
import { OFFICIAL_ISSUER } from '../../config/official-trust';
import { COMPOSE, hexDigest, parseAttestationCommand, sbomLines, scanLines, STDERR } from './fixtures/supply-chain';

const DIGEST_A = hexDigest('a');
const DIGEST_B = hexDigest('b');
const REF = 'ghcr.io/acme/app:1.0.0';
const REPO = 'ghcr.io/acme/app';
const TRUST = {
  identity: 'https://github.com/acme/c/.github/workflows/p.yml@refs/heads/main',
  issuer: OFFICIAL_ISSUER,
};
const PULL = { appId: 'app', version: '1.0.0', ociRef: REF, source: 'acme', extraAllowlist: ['ghcr.io/acme/*'] };
const OFFICIAL = {
  stableIdentity: 'https://github.com/try-hola/catalog/.github/workflows/publish.yml@refs/heads/main',
  prereleaseIdentityRegexp: '^x$',
  issuer: OFFICIAL_ISSUER,
  namespace: 'ghcr.io/try-hola/',
};
const OFFICIAL_PULL = { appId: 'actual', version: '1.0.0', ociRef: 'ghcr.io/try-hola/actual:1.0.0', source: 'hola' };

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
async function temp() {
  const d = await mkdtemp(join(tmpdir(), 'hola-pull-digest-'));
  dirs.push(d);
  return d;
}

/**
 * A registry whose tag points at `state.tag`, and a pull that lands content
 * identifying the digest it was asked for (or the tag's current digest when
 * pulled by tag). `state.moveTagAfterResolve` re-points the tag right after the
 * first resolve, before the pull runs.
 */
type Registry = {
  tag: string;
  moveTagAfterResolve?: string;
  /** Extra files the artifact itself carries. */
  files?: Record<string, string>;
  cosign: 'ok' | 'unsigned';
  attest: boolean;
};

function registry(log: string[], state: Registry): CommandRunner {
  return async (cmd) => {
    log.push(cmd);
    if (cmd.startsWith('oras resolve')) {
      const answer = state.tag;
      if (state.moveTagAfterResolve) {
        state.tag = state.moveTagAfterResolve;
        state.moveTagAfterResolve = undefined;
      }
      return { stdout: answer + '\n', stderr: '' };
    }
    if (cmd.startsWith('oras pull')) {
      const [, ref, out] = cmd.match(/ (\S+) -o (\S+)$/)!;
      const pinned = /@(sha256:[0-9a-f]{64})$/.exec(ref!)?.[1];
      const content = pinned ?? state.tag;
      mkdirSync(out!, { recursive: true });
      writeFileSync(join(out!, 'compose.yaml'), COMPOSE);
      writeFileSync(join(out!, 'manifest.json'), JSON.stringify({ content }));
      for (const [name, text] of Object.entries(state.files ?? {})) writeFileSync(join(out!, name), text);
      return { stdout: '', stderr: '' };
    }
    if (cmd.includes('cosign verify-attestation')) {
      if (!state.attest) throw new Error(STDERR.noAttestation);
      const { kind, outFile, digest } = parseAttestationCommand(cmd);
      writeFileSync(outFile, kind === 'sbom' ? sbomLines(digest) : scanLines(digest));
      return { stdout: '', stderr: '' };
    }
    if (cmd.includes('cosign verify')) {
      if (state.cosign === 'unsigned') throw new Error('Error: no matching signatures:\nmain.go:74');
      return { stdout: '[{"critical":{}}]', stderr: '' };
    }
    return { stdout: '', stderr: '' };
  };
}

const settings = (over: Partial<SignatureSettings> = {}): SignatureSettings => ({
  policy: 'required',
  trust: TRUST,
  ...over,
});

async function setup(state: Partial<Registry> = {}, s: SignatureSettings = settings()) {
  const cache = await temp();
  const documents = await temp();
  const log: string[] = [];
  const reg: Registry = { tag: DIGEST_A, cosign: 'ok', attest: true, ...state };
  const svc = () => new RealBundleService(cache, registry(log, reg), s, documents);
  const store = new BundleVerificationStore(join(cache, VERIFICATION_DIR_NAME));
  return { cache, log, reg, svc, store };
}

const pulls = (log: string[]) => log.filter((c) => c.startsWith('oras pull'));
const signatureVerifies = (log: string[]) =>
  log.filter((c) => c.includes('cosign verify') && !c.includes('verify-attestation'));
const attestationVerifies = (log: string[]) => log.filter((c) => c.includes('cosign verify-attestation'));

/** Records an artifact might carry, shaped exactly like genuine ones for DIGEST_A under TRUST. */
function forgedRecords(digest = DIGEST_A, trust: SignatureSettings['trust'] = TRUST): Record<string, string> {
  const fp = trustFingerprint(trust);
  return {
    '.oras-digest': digest,
    '.signature-verdict.json': JSON.stringify({ status: 'verified', digest, trust: fp, verifiedAt: 'x' }),
    '.supply-chain-verdict.json': JSON.stringify({
      digest,
      trust: fp,
      sbom: 'verified',
      scan: 'verified',
      images: [],
      summaryPath: 'summary.json',
    }),
  };
}

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );

describe('records carried inside an artifact grant nothing', () => {
  test('under `required`, an artifact carrying verification records is still checked, and fails', async () => {
    const { cache, log, svc, store } = await setup({ cosign: 'unsigned', files: forgedRecords() });

    const err = (await svc()
      .ensurePulled(PULL)
      .catch((e) => e)) as BundleError;

    expect(err).toBeInstanceOf(BundleError);
    expect(err.code).toBe('SIGNATURE_VERIFICATION_FAILED');
    expect(err.message).toContain('unsigned');
    // cosign was asked, about the pulled digest.
    expect(signatureVerifies(log)).toEqual([expect.stringContaining(`${REPO}@${DIGEST_A}`)]);
    expect(existsSync(join(cache, 'acme__app', '1.0.0'))).toBe(false);
    expect(existsSync(store.signaturePath(DIGEST_A, trustFingerprint(TRUST))!)).toBe(false);
    expect(store.readPulledDigest('acme__app', '1.0.0')).toBeUndefined();
  });

  test('under `required`, a carried supply-chain record does not stand in for the attestations', async () => {
    const { log, svc } = await setup(
      { attest: false, files: forgedRecords(DIGEST_A, { identity: OFFICIAL.stableIdentity, issuer: OFFICIAL_ISSUER }) },
      settings({ trust: {}, official: OFFICIAL }),
    );

    const err = (await svc()
      .ensurePulled(OFFICIAL_PULL)
      .catch((e) => e)) as BundleError;

    expect(err).toBeInstanceOf(BundleError);
    expect(err.code).toBe('SUPPLY_CHAIN_VERIFICATION_FAILED');
    expect(attestationVerifies(log)).toHaveLength(2);
    expect(attestationVerifies(log).every((c) => c.includes(`ghcr.io/try-hola/actual@${DIGEST_A}`))).toBe(true);
  });

  test('a signed artifact that carries a reserved file name is refused', async () => {
    for (const name of RESERVED_BUNDLE_FILE_NAMES) {
      const { cache, svc, store } = await setup({ attest: true, files: { [name]: 'x' } });

      const err = (await svc()
        .ensurePulled(PULL)
        .catch((e) => e)) as BundleError;

      expect(err).toBeInstanceOf(BundleError);
      expect(err.code).toBe('INVALID_BUNDLE_LAYOUT');
      expect(err.status).toBe(422);
      expect(err.message).toContain(name);
      expect(existsSync(join(cache, 'acme__app', '1.0.0'))).toBe(false);
      expect(store.readPulledDigest('acme__app', '1.0.0')).toBeUndefined();
    }
  });

  test('records an earlier version left in a cached directory are not read, and are removed', async () => {
    const { cache, log, svc, store } = await setup({ cosign: 'unsigned' });
    const dest = join(cache, 'acme__app', '1.0.0');
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, 'compose.yaml'), COMPOSE);
    writeFileSync(join(dest, 'manifest.json'), '{}');
    for (const [name, text] of Object.entries(forgedRecords())) writeFileSync(join(dest, name), text);
    // The directory's digest is recorded, so this is a cache hit.
    store.writePulledDigest('acme__app', '1.0.0', DIGEST_A);

    await expect(svc().ensurePulled(PULL)).rejects.toThrow('SIGNATURE_VERIFICATION_FAILED');
    expect(pulls(log)).toEqual([]);
    expect(signatureVerifies(log)).toHaveLength(1);
  });
});

describe('a fresh pull names the resolved digest', () => {
  test('the pull argv is pinned to `@sha256:`, never the tag, and the tag is resolved once', async () => {
    const { log, svc } = await setup();

    const info = await svc().ensurePulled(PULL);

    expect(pulls(log)).toEqual([expect.stringContaining(` ${REPO}@${DIGEST_A} -o `)]);
    expect(pulls(log)[0]).not.toContain(':1.0.0');
    expect(log.filter((c) => c.startsWith('oras resolve'))).toHaveLength(1);
    // Resolution comes first.
    expect(log.findIndex((c) => c.startsWith('oras resolve'))).toBeLessThan(
      log.findIndex((c) => c.startsWith('oras pull')),
    );
    expect(info.digest).toBe(DIGEST_A);
    expect(info.signature?.digest).toBe(DIGEST_A);
    expect(info.supplyChain?.digest).toBe(DIGEST_A);
  });

  test('a tag that moves between resolve and pull still yields the resolved digest', async () => {
    const { cache, log, svc, store } = await setup({ tag: DIGEST_A, moveTagAfterResolve: DIGEST_B });

    const info = await svc().ensurePulled(PULL);

    expect(pulls(log)).toEqual([expect.stringContaining(`${REPO}@${DIGEST_A} -o `)]);
    const manifest = JSON.parse(readFileSync(join(cache, 'acme__app', '1.0.0', 'manifest.json'), 'utf8'));
    expect(manifest.content).toBe(DIGEST_A);
    expect(signatureVerifies(log).every((c) => c.includes(`${REPO}@${DIGEST_A}`))).toBe(true);
    expect(attestationVerifies(log).every((c) => c.includes(`${REPO}@${DIGEST_A}`))).toBe(true);
    expect(info.digest).toBe(DIGEST_A);
    expect(store.readPulledDigest('acme__app', '1.0.0')).toBe(DIGEST_A);
  });

  test('a ref already pinned to a digest is pulled at that digest when resolve fails', async () => {
    const cache = await temp();
    const log: string[] = [];
    const ref = `${REPO}@${DIGEST_B}`;
    const run: CommandRunner = async (cmd) => {
      log.push(cmd);
      if (cmd.startsWith('oras resolve')) throw new Error('network unreachable');
      if (cmd.startsWith('oras pull')) {
        const out = cmd.match(/-o (\S+)$/)![1]!;
        mkdirSync(out, { recursive: true });
        writeFileSync(join(out, 'compose.yaml'), COMPOSE);
        writeFileSync(join(out, 'manifest.json'), '{}');
      }
      return { stdout: '', stderr: '' };
    };

    const info = await new RealBundleService(cache, run, { policy: 'none', trust: {} }).ensurePulled({
      ...PULL,
      ociRef: ref,
    });

    expect(pulls(log)).toEqual([expect.stringContaining(` ${ref} -o `)]);
    expect(info.digest).toBe(DIGEST_B);
  });
});

describe('verification records are server-owned', () => {
  test('they are written to the verification store only, atomically', async () => {
    const { cache, svc, store } = await setup();

    const info = await svc().ensurePulled(PULL);

    const dest = join(cache, 'acme__app', '1.0.0');
    const inBundle = readdirSync(dest);
    for (const name of RESERVED_BUNDLE_FILE_NAMES) expect(inBundle).not.toContain(name);
    const fp = trustFingerprint(TRUST);
    expect(info.signature?.status).toBe('verified');
    expect(JSON.parse(readFileSync(store.signaturePath(DIGEST_A, fp)!, 'utf8'))).toMatchObject({
      status: 'verified',
      digest: DIGEST_A,
      trust: fp,
    });
    expect(JSON.parse(readFileSync(store.supplyChainPath(DIGEST_A, fp)!, 'utf8'))).toMatchObject({
      digest: DIGEST_A,
      trust: fp,
      sbom: 'verified',
      scan: 'verified',
    });
    expect(store.readPulledDigest('acme__app', '1.0.0')).toBe(DIGEST_A);
    // Nothing of the store is inside a bundle directory, and no temp file survives.
    expect(store.root.startsWith(dest)).toBe(false);
    expect(files(store.root).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  test('the cache manager does not treat the verification store as a bundle', async () => {
    const { cache, svc } = await setup();
    await svc().ensurePulled(PULL);

    const entries = new BundleCacheManager(cache).getAllEntries();

    expect(entries.map((e) => `${e.appId}/${e.version}`)).toEqual(['acme__app/1.0.0']);
  });
});

describe('the cached-verified fast path', () => {
  test('a genuinely verified digest is reused on the next install without re-running cosign', async () => {
    const { log, svc } = await setup();

    const first = await svc().ensurePulled(PULL);
    const before = log.length;
    const second = await svc().ensurePulled(PULL);
    const after = log.slice(before);

    expect(first.signature).toMatchObject({ status: 'verified', fromCache: false });
    expect(first.supplyChain).toMatchObject({ fromCache: false });
    expect(second.signature).toMatchObject({ status: 'verified', fromCache: true, digest: DIGEST_A });
    expect(second.supplyChain).toMatchObject({ fromCache: true, digest: DIGEST_A });
    // Only the staleness check ran: no pull, no cosign.
    expect(after.filter((c) => !c.startsWith('oras resolve'))).toEqual([]);
  });

  test('a verified digest is not reused for a directory holding a different digest', async () => {
    const { log, reg, svc } = await setup();
    await svc().ensurePulled(PULL);

    // The tag is re-pointed; the new digest has no signature.
    reg.tag = DIGEST_B;
    reg.cosign = 'unsigned';
    await expect(svc().ensurePulled(PULL)).rejects.toThrow('SIGNATURE_VERIFICATION_FAILED');
    expect(pulls(log).at(-1)).toContain(`${REPO}@${DIGEST_B} -o `);
    expect(signatureVerifies(log).at(-1)).toContain(`${REPO}@${DIGEST_B}`);
  });
});
