import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { bundleFromJSON } from '@sigstore/bundle';
import { TrustedRoot } from '@sigstore/protobuf-specs';
import { Verifier, toSignedEntity, toTrustMaterial } from '@sigstore/verify';

import embeddedTrustedRoot from './trust/sigstore-trusted-root.json';
import {
  CHECKSUMS_ASSET,
  CHECKSUMS_BUNDLE_ASSET,
  RELEASE_OIDC_ISSUER,
  releaseIdentity,
} from './trust/identities';

/**
 * Release-artifact verification (spec 013, contracts/cli-release-verification.md).
 *
 * A release is trusted through ONE signed object: `SHA256SUMS`, signed keylessly
 * by the release workflow on its own tag (`SHA256SUMS.sigstore.json`). Every
 * asset is then bound by its SHA-256 line. Verification is fully offline: the
 * bundle carries the Rekor inclusion proof and the embedded trusted root carries
 * the Fulcio CA and Rekor keys, so no Sigstore service is contacted.
 *
 *   verified      signature valid for the exact release identity; list parsed.
 *   unsigned      the release publishes no checksum list (legacy, e.g. cli-v0.10.0).
 *   unverifiable  a list exists but its signature could not be evaluated
 *                 (missing/garbled bundle, a CA or log key the trust root lacks).
 *   failed        evidence of tampering or a foreign signer: invalid signature,
 *                 wrong identity or issuer, a malformed list, a hash mismatch or
 *                 an asset the list does not cover. NEVER overridable.
 */
export type ReleaseVerifyStatus = 'verified' | 'unsigned' | 'unverifiable' | 'failed';

export interface ReleaseVerifyResult {
  status: ReleaseVerifyStatus;
  /** Human-readable reason; always names what was (not) checked. */
  reason: string;
  version: string;
  /** asset name → lowercase hex sha256; present when the list was parsed. */
  sums?: Map<string, string>;
  /** Identity the certificate actually carried, when it could be read. */
  observedIdentity?: string;
}

export interface ReleaseTrust {
  /** Sigstore `trusted_root.json` content. */
  trustedRoot: unknown;
  /** Exact certificate SAN required. */
  identity: string;
  issuer: string;
}

/** Error codes from @sigstore/verify that prove tampering or a foreign signer. */
const FAILED_CODES = new Set(['SIGNATURE_ERROR', 'UNTRUSTED_SIGNER_ERROR', 'TLOG_BODY_ERROR']);

/**
 * The Sigstore trusted root: `HOLA_SIGSTORE_TRUSTED_ROOT=<path>` (air-gapped
 * hosts, or a CA rotation newer than this CLI) else the snapshot embedded at
 * build time. An unreadable override is an error, never a silent fallback.
 */
export function loadTrustedRoot(env: NodeJS.ProcessEnv = process.env): unknown {
  const override = env.HOLA_SIGSTORE_TRUSTED_ROOT?.trim();
  if (!override) return embeddedTrustedRoot;
  try {
    return JSON.parse(readFileSync(override, 'utf8'));
  } catch (err) {
    throw new Error(`HOLA_SIGSTORE_TRUSTED_ROOT=${override} could not be read as JSON: ${(err as Error).message}`, { cause: err });
  }
}

/** Default trust for a release version: exact workflow identity on its tag. */
export function releaseTrust(version: string, env: NodeJS.ProcessEnv = process.env): ReleaseTrust {
  return { trustedRoot: loadTrustedRoot(env), identity: releaseIdentity(version), issuer: RELEASE_OIDC_ISSUER };
}

/**
 * Parse a `sha256sum`-format list. Any malformed non-blank line rejects the
 * whole list (a list we cannot read exactly is not evidence of anything).
 */
export function parseSha256Sums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!line.trim()) continue;
    const m = /^([0-9a-fA-F]{64}) [ *]([^/\\\s][^\s]*)$/.exec(line);
    if (!m) throw new Error(`malformed checksum line: ${JSON.stringify(line.slice(0, 120))}`);
    const name = m[2];
    if (out.has(name)) throw new Error(`duplicate checksum entry for ${name}`);
    out.set(name, m[1].toLowerCase());
  }
  if (out.size === 0) throw new Error('checksum list is empty');
  return out;
}

/**
 * `@sigstore/verify` matches the certificate SAN with `String.prototype.match`,
 * i.e. as an UNANCHORED regular expression. An identity passed verbatim would
 * accept any SAN containing it (`…@refs/tags/cli-v1.2.3` would accept the
 * signature of `cli-v1.2.3-rc.1` or `cli-v1.2.30`), and every `.` in it would
 * match any character. Escape it and anchor both ends: exact equality.
 */
export function exactIdentityPattern(identity: string): string {
  return `^${identity.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Verify a checksum list against its Sigstore bundle. Pure and synchronous:
 * no network, no filesystem.
 */
export function verifyChecksumsBundle(
  version: string,
  sumsBytes: Uint8Array,
  bundleJson: string,
  trust: ReleaseTrust,
): ReleaseVerifyResult {
  let entity;
  let verifier;
  try {
    const bundle = bundleFromJSON(JSON.parse(bundleJson));
    entity = toSignedEntity(bundle, Buffer.from(sumsBytes));
    verifier = new Verifier(toTrustMaterial(TrustedRoot.fromJSON(trust.trustedRoot)));
  } catch (err) {
    return {
      status: 'unverifiable',
      version,
      reason: `the signature bundle for ${CHECKSUMS_ASSET} could not be read (${(err as Error).message})`,
    };
  }

  let observedIdentity: string | undefined;
  try {
    const signer = verifier.verify(entity, {
      // @sigstore/verify tests `subjectAlternativeName` as a RegExp (unanchored),
      // so pass the exact identity as an anchored, fully escaped pattern.
      subjectAlternativeName: exactIdentityPattern(trust.identity),
      extensions: { issuer: trust.issuer },
    });
    observedIdentity = signer.identity?.subjectAlternativeName;
    // Belt and braces: the policy above must have meant equality.
    if (observedIdentity !== trust.identity) {
      return {
        status: 'failed',
        version,
        observedIdentity,
        reason: `${CHECKSUMS_ASSET} is signed by ${observedIdentity ?? 'an unknown identity'}, not the expected identity ${trust.identity}`,
      };
    }
  } catch (err) {
    const code = (err as { code?: string }).code ?? '';
    const message = (err as Error).message;
    if (FAILED_CODES.has(code)) {
      return {
        status: 'failed',
        version,
        reason:
          code === 'UNTRUSTED_SIGNER_ERROR'
            ? `${CHECKSUMS_ASSET} is not signed by the expected identity ${trust.identity} (issuer ${trust.issuer}): ${message}`
            : `${CHECKSUMS_ASSET} signature is invalid (${code}): ${message}`,
      };
    }
    return {
      status: 'unverifiable',
      version,
      reason: `the signature on ${CHECKSUMS_ASSET} could not be evaluated with the available trust material (${code || 'error'}: ${message}); refresh the trusted root (HOLA_SIGSTORE_TRUSTED_ROOT) or upgrade the CLI`,
    };
  }

  let sums: Map<string, string>;
  try {
    sums = parseSha256Sums(new TextDecoder().decode(sumsBytes));
  } catch (err) {
    return { status: 'failed', version, observedIdentity, reason: `signed ${CHECKSUMS_ASSET} is malformed: ${(err as Error).message}` };
  }
  return {
    status: 'verified',
    version,
    sums,
    observedIdentity,
    reason: `${CHECKSUMS_ASSET} signed by ${observedIdentity ?? trust.identity}`,
  };
}

export interface FetchReleaseOpts {
  version: string;
  /** e.g. https://github.com/try-hola/hola */
  repoBase: string;
  fetchImpl: typeof fetch;
  trust?: ReleaseTrust;
  env?: NodeJS.ProcessEnv;
}

async function getAsset(fetchImpl: typeof fetch, url: string): Promise<Uint8Array | 'missing'> {
  const res = await fetchImpl(url, { headers: { 'User-Agent': 'hola-cli' }, signal: AbortSignal.timeout(60000) });
  if (res.status === 404) return 'missing';
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Download `SHA256SUMS` + its bundle for `cli-v<version>` and verify them. */
export async function verifyReleaseChecksums(opts: FetchReleaseOpts): Promise<ReleaseVerifyResult> {
  const { version, repoBase, fetchImpl } = opts;
  const base = `${repoBase.replace(/\.git$/, '').replace(/\/$/, '')}/releases/download/cli-v${version}`;
  let sums: Uint8Array | 'missing';
  try {
    sums = await getAsset(fetchImpl, `${base}/${CHECKSUMS_ASSET}`);
  } catch (err) {
    return { status: 'unverifiable', version, reason: `could not download ${CHECKSUMS_ASSET}: ${(err as Error).message}` };
  }
  if (sums === 'missing') {
    return { status: 'unsigned', version, reason: `release cli-v${version} publishes no ${CHECKSUMS_ASSET} (unsigned legacy release)` };
  }
  let bundle: Uint8Array | 'missing';
  try {
    bundle = await getAsset(fetchImpl, `${base}/${CHECKSUMS_BUNDLE_ASSET}`);
  } catch (err) {
    return { status: 'unverifiable', version, reason: `could not download ${CHECKSUMS_BUNDLE_ASSET}: ${(err as Error).message}` };
  }
  if (bundle === 'missing') {
    return { status: 'unverifiable', version, reason: `release cli-v${version} has ${CHECKSUMS_ASSET} but no ${CHECKSUMS_BUNDLE_ASSET}` };
  }
  const trust = opts.trust ?? releaseTrust(version, opts.env);
  return verifyChecksumsBundle(version, sums, new TextDecoder().decode(bundle), trust);
}

/** Expected sha256 for an asset from a verified list (undefined otherwise). */
export function expectedSha256(result: ReleaseVerifyResult, asset: string): string | undefined {
  return result.status === 'verified' ? result.sums?.get(asset) : undefined;
}

/**
 * Bind one asset to a verified list. A missing entry or a hash mismatch is
 * `failed`; non-verified results pass through unchanged.
 */
export function verifyAsset(result: ReleaseVerifyResult, asset: string, bytes: Uint8Array): ReleaseVerifyResult {
  if (result.status !== 'verified') return result;
  const want = result.sums?.get(asset);
  if (!want) {
    return { ...result, status: 'failed', reason: `${asset} is not listed in the signed ${CHECKSUMS_ASSET} of cli-v${result.version}` };
  }
  const got = sha256Hex(bytes);
  if (got !== want) {
    return { ...result, status: 'failed', reason: `${asset} sha256 ${got} does not match the signed ${CHECKSUMS_ASSET} (${want})` };
  }
  return { ...result, reason: `${asset} matches ${result.reason}` };
}

export class ReleaseVerificationError extends Error {
  constructor(
    readonly code: 'RELEASE_VERIFICATION_FAILED' | 'RELEASE_UNVERIFIED',
    message: string,
  ) {
    super(message);
    this.name = 'ReleaseVerificationError';
  }
}

/**
 * Apply the CLI policy (default `required`). Returns a warning to print when
 * the operator's explicit `--allow-unverified` lets an unsigned/unverifiable
 * release through; throws otherwise. `failed` is never overridable.
 */
export function enforceReleasePolicy(
  result: ReleaseVerifyResult,
  what: string,
  allowUnverified: boolean,
): { warning?: string } {
  if (result.status === 'verified') return {};
  if (result.status === 'failed') {
    throw new ReleaseVerificationError(
      'RELEASE_VERIFICATION_FAILED',
      `Refusing ${what}: release verification FAILED — ${result.reason}. This is not overridable.`,
    );
  }
  if (!allowUnverified) {
    throw new ReleaseVerificationError(
      'RELEASE_UNVERIFIED',
      `Refusing ${what}: release cli-v${result.version} is ${result.status} — ${result.reason}. ` +
        `Re-run with --allow-unverified to proceed without signature verification.`,
    );
  }
  return {
    warning: `WARNING: ${what} proceeds WITHOUT signature verification (--allow-unverified): release cli-v${result.version} is ${result.status} — ${result.reason}.`,
  };
}

/** Injectable verifier seam (Real/Mock pair) for commands. */
export type ReleaseVerifier = (opts: FetchReleaseOpts) => Promise<ReleaseVerifyResult>;
export const realReleaseVerifier: ReleaseVerifier = verifyReleaseChecksums;

/**
 * The verifier `hola bootstrap` / `hola update` use: the injected one, else the
 * real one. It is `undefined` (verification skipped) ONLY under the vitest
 * runner, which sets `VITEST`, so unit runs never touch the network. It is
 * deliberately NOT keyed on `NODE_ENV=test`: that is an ordinary setting in a
 * developer's or CI shell, and it must never switch release verification off
 * for a real `hola update`.
 */
export function defaultReleaseVerifier(
  injected: ReleaseVerifier | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ReleaseVerifier | undefined {
  if (injected) return injected;
  return env.VITEST ? undefined : realReleaseVerifier;
}

/**
 * Shared by `hola bootstrap` and `hola update`: verify the release's signed
 * SHA256SUMS locally and return the compose archive's expected sha256 for the
 * remote fetch (undefined only when the operator explicitly allowed an
 * unsigned/unverifiable release, or under --dry-run). Throws
 * ReleaseVerificationError per the policy.
 */
export async function verifyComposeArchive(o: {
  verifyRelease: ReleaseVerifier;
  version: string;
  ref: string;
  repoBase: string;
  what: string;
  allowUnverified: boolean;
  dryRun?: boolean;
  out: (msg: string) => void;
  fetchImpl?: typeof fetch;
}): Promise<string | undefined> {
  const asset = `hola-compose-${o.version}.tar.gz`;
  if (o.dryRun) {
    o.out(`# Verify the signed SHA256SUMS of ${o.ref} and pin ${asset} to its sha256 before extraction`);
    return undefined;
  }
  const listed = await o.verifyRelease({ version: o.version, repoBase: o.repoBase, fetchImpl: o.fetchImpl ?? fetch });
  const sha = expectedSha256(listed, asset);
  if (listed.status === 'verified' && !sha) {
    enforceReleasePolicy(
      { ...listed, status: 'failed', reason: `${asset} is not listed in the signed ${CHECKSUMS_ASSET} of ${o.ref}` },
      o.what,
      false,
    );
  }
  const { warning } = enforceReleasePolicy(listed, o.what, o.allowUnverified);
  o.out(warning ?? `==> Verified ${o.ref}: ${listed.reason}`);
  return sha;
}
