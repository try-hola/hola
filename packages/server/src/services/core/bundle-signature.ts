/**
 * Bundle signature verification: the decision logic, kept pure (F05).
 *
 * ## What was wrong
 *
 * `RealBundleService.verifySignature` used to run `cosign version` and return
 * `{ verified: true }`. It never verified a signature, a trusted identity, a
 * key, or an artifact digest — and the one log line admitting that was at
 * `debug`, so in normal operation the platform simply reported every bundle as
 * verified.
 *
 * The inversion that made it dangerous: cosign **absent** produced
 * `verified: false`, so a `required` policy failed closed; cosign **present**
 * produced `verified: true`, so the same policy passed having checked nothing.
 * Installing cosign — exactly the remediation an operator performs when
 * `required` starts failing — is what converted a safe error into a false pass.
 * The security posture degraded the more diligent the operator was.
 *
 * ## The shape of the fix
 *
 * A boolean cannot express "nothing was checked", and that conflation *was* the
 * bug. The outcome is therefore a three-state verdict:
 *
 * - `verified`     — a signature over THIS manifest digest matched the
 *                    configured trust root. The only status that satisfies
 *                    `required`.
 * - `unsigned`     — a determinate negative: the registry holds no signature
 *                    over this digest that the configured trust root accepts.
 *                    Covers both "no signature at all" and "a signature that
 *                    does not match our trust"; the `reason` distinguishes
 *                    them, the gate does not (neither is trustworthy).
 * - `unverifiable` — we do not know: no trust root configured, no resolvable
 *                    digest to verify, cosign missing, registry unreachable, or
 *                    an output we cannot classify. Never treated as success.
 *
 * Verification is always pinned to `<repo>@sha256:...`, never to the tag: a tag
 * is mutable and therefore not a verifiable identity.
 *
 * ## No invented trust root
 *
 * There is deliberately no default key, identity or issuer. A hardcoded trust
 * root is worse than none — it would look like verification while proving
 * nothing about who signed. With nothing configured the verdict is
 * `unverifiable`, which `required` refuses and `optional` reports.
 */

import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import type { SignaturePolicy, SignaturePolicySource, SignatureTrust } from '../../config/catalog';
import type { OfficialTrust } from '../../config/official-trust';
import { OFFICIAL_SOURCE_ID } from '../../config/official-trust';

/** See the module header: `verified` is the only status that means anything was proved. */
export type SignatureStatus = 'verified' | 'unsigned' | 'unverifiable';

export interface SignatureVerdict {
  status: SignatureStatus;
  /** Operator-actionable explanation. Always set unless the status is `verified`. */
  reason?: string;
  /** The OCI manifest digest this verdict is about (absent only when none could be resolved). */
  digest?: string;
  /**
   * Fingerprint of the trust configuration that produced a `verified`. Persisted
   * with the verdict so a trust change invalidates the previous decision.
   */
  trust?: string;
  /** Which trust root judged it (spec 013). */
  trustSource?: BundleTrustSource;
  /** Human description of that trust root. */
  trustDescription?: string;
}

/** Quote a value for the shell the CommandRunner hands the command to. */
export function shellEscape(s: string): string {
  if (/^[A-Za-z0-9@%_+=:,./-]*$/.test(s)) return s;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

/**
 * Is there anything to verify *against*? Key-based needs the key; keyless needs
 * BOTH an identity and an issuer — an identity with no issuer would accept a
 * certificate for that identity from any issuer, which is not a trust root.
 */
export function isTrustConfigured(trust: SignatureTrust): boolean {
  if (trust.keyPath) return true;
  return Boolean((trust.identity || trust.identityRegexp) && trust.issuer);
}

/**
 * Does a regular expression have a `|` outside every group? `^a|b$` passes a
 * naive "starts with ^ and ends with $" check yet means `(^a)|(b$)`: each
 * alternative is anchored at one end only. Escapes and character classes are
 * skipped, since a `|` there is literal.
 */
export function hasTopLevelAlternation(re: string): boolean {
  let depth = 0;
  let inClass = false;
  for (let i = 0; i < re.length; i++) {
    const c = re[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (inClass) {
      if (c === ']') inClass = false;
      continue;
    }
    if (c === '[') inClass = true;
    else if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === '|' && depth === 0) return true;
  }
  return false;
}

/** Human-readable trust summary for logs/messages. Carries no secret material. */
export function describeTrust(trust: SignatureTrust): string {
  if (trust.keyPath) return `key ${trust.keyPath}`;
  if (trust.identity && trust.issuer) return `identity ${trust.identity} issued by ${trust.issuer}`;
  if (trust.identityRegexp && trust.issuer)
    return `identity matching ${trust.identityRegexp} issued by ${trust.issuer}`;
  return 'none';
}

/**
 * A stable fingerprint of the *effective* trust material — for a key that means
 * the key's CONTENT, not its path, so rotating a key in place invalidates every
 * persisted verdict that key produced. An unreadable key fingerprints
 * distinctly, which invalidates too (and then fails closed on re-verification).
 */
export function trustFingerprint(trust: SignatureTrust): string {
  const parts: string[] = [];
  if (trust.keyPath) parts.push(`key=${keyMaterialHash(trust.keyPath)}`);
  if (trust.identity) parts.push(`identity=${trust.identity}`);
  if (trust.identityRegexp) parts.push(`identityRegexp=${trust.identityRegexp}`);
  if (trust.issuer) parts.push(`issuer=${trust.issuer}`);
  return 'sha256:' + createHash('sha256').update(parts.sort().join('\n')).digest('hex');
}

function keyMaterialHash(path: string): string {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  } catch {
    return `unreadable:${path}`;
  }
}

/**
 * Report a signature configuration that cannot do what it claims. Returned as a
 * string rather than thrown: the server still has to manage already-installed
 * apps, so a bad *catalog-pull* setting must not take the host down (see
 * OPERATIONS.md). It is logged at `error` on construction and every affected
 * install fails with it.
 */
export function evaluateSignatureConfig(
  policy: SignaturePolicy,
  trust: SignatureTrust,
  opts: { officialTrust?: boolean } = {},
): string | undefined {
  // Under `none` nothing is attempted, so a confused trust root is inert — and
  // an inert setting must not make the service report itself unhealthy.
  if (policy === 'none') return undefined;
  if (trust.identity && trust.identityRegexp) {
    return (
      'HOLA_SIGNATURE_TRUST_IDENTITY and HOLA_SIGNATURE_TRUST_IDENTITY_REGEXP are both set; cosign accepts one ' +
      'or the other. Keep the exact identity unless you need a pattern.'
    );
  }
  if (
    trust.identityRegexp &&
    (!/^\^.*\$$/s.test(trust.identityRegexp) || hasTopLevelAlternation(trust.identityRegexp))
  ) {
    return (
      'HOLA_SIGNATURE_TRUST_IDENTITY_REGEXP must be anchored (start with ^ and end with $, with any `|` inside ' +
      'a group, e.g. ^https://x@refs/(heads/main|tags/v.*)$); an unanchored pattern — or `^a|b$`, which anchors ' +
      'each alternative at one end only — would accept any identity that merely contains it.'
    );
  }
  if (trust.keyPath && (trust.identity || trust.identityRegexp || trust.issuer)) {
    return (
      'HOLA_SIGNATURE_TRUST_KEY is set together with keyless trust (HOLA_SIGNATURE_TRUST_IDENTITY/ISSUER); ' +
      'cosign accepts one or the other. Unset whichever you do not mean to use.'
    );
  }
  if ((trust.identity || trust.identityRegexp) && !trust.issuer) {
    return (
      'HOLA_SIGNATURE_TRUST_IDENTITY is set without HOLA_SIGNATURE_TRUST_ISSUER; an identity with no issuer is ' +
      'not a trust root (any issuer could mint a certificate for it). Set HOLA_SIGNATURE_TRUST_ISSUER too.'
    );
  }
  if (trust.issuer && !trust.identity && !trust.identityRegexp) {
    return (
      'HOLA_SIGNATURE_TRUST_ISSUER is set without HOLA_SIGNATURE_TRUST_IDENTITY; an issuer alone would accept ' +
      'any identity it has ever signed for. Set HOLA_SIGNATURE_TRUST_IDENTITY too.'
    );
  }
  // With the official catalog's built-in root (spec 013) `required` works without
  // operator trust: official bundles verify, every other source is refused.
  if (policy === 'required' && !isTrustConfigured(trust) && !opts.officialTrust) {
    return (
      'HOLA_SIGNATURE_POLICY=required but no signing trust root is configured, so no bundle can ever be ' +
      'verified and every install will be refused. Set HOLA_SIGNATURE_TRUST_KEY (a cosign public key), or both ' +
      'HOLA_SIGNATURE_TRUST_IDENTITY and HOLA_SIGNATURE_TRUST_ISSUER — or lower HOLA_SIGNATURE_POLICY.'
    );
  }
  return undefined;
}

/**
 * Rewrite a ref so it names the manifest digest we actually pulled. Verifying
 * the tag would verify whatever the tag points at *now*, which is not
 * necessarily what is in the cache — the same-tag-republish case the digest
 * marker already exists to catch.
 */
export function pinRefToDigest(ociRef: string, digest: string): string {
  const at = ociRef.lastIndexOf('@');
  let repo = at >= 0 ? ociRef.slice(0, at) : ociRef;
  // Strip a tag, but not a registry port: only a ':' after the last '/' is a tag.
  const slash = repo.lastIndexOf('/');
  const colon = repo.lastIndexOf(':');
  if (colon > slash) repo = repo.slice(0, colon);
  return `${repo}@${digest}`;
}

/**
 * The cosign invocation. `--registry-config`-style auth does not exist for
 * cosign, so a private pull passes its scoped docker-config directory through
 * `DOCKER_CONFIG` — same reason as the `oras` path: the token must not appear on
 * argv, where `ps` would show it.
 */
export function buildCosignVerifyCommand(
  pinnedRef: string,
  trust: SignatureTrust,
  opts: { dockerConfigDir?: string } = {},
): string {
  const args = ['cosign', 'verify', '--output', 'json'];
  if (trust.keyPath) {
    args.push('--key', shellEscape(trust.keyPath));
  } else {
    if (trust.identityRegexp) args.push('--certificate-identity-regexp', shellEscape(trust.identityRegexp));
    else args.push('--certificate-identity', shellEscape(trust.identity!));
    args.push('--certificate-oidc-issuer', shellEscape(trust.issuer!));
  }
  args.push(shellEscape(pinnedRef));
  const prefix = opts.dockerConfigDir ? `DOCKER_CONFIG=${shellEscape(opts.dockerConfigDir)} ` : '';
  return prefix + args.join(' ');
}

const COSIGN_MISSING = /command not found|: not found|executable file not found|ENOENT/i;
const NO_TRUSTED_SIGNATURE = /no matching signatures|no signatures found|MANIFEST_UNKNOWN|signature not found/i;
const REGISTRY_TROUBLE = /401|403|unauthorized|denied|dial tcp|no such host|i\/o timeout|timed? ?out|x509|tls/i;

/**
 * Turn a cosign failure into a verdict. The distinction that matters is
 * "we know there is no trusted signature" (`unsigned` — a determinate negative)
 * versus "we could not find out" (`unverifiable`). Anything unrecognised is
 * `unverifiable`: guessing `unsigned` would be a claim we cannot support, and
 * guessing `verified` is the bug this replaces.
 */
export function classifyCosignFailure(message: string): {
  status: Exclude<SignatureStatus, 'verified'>;
  reason: string;
} {
  const text = (message || '').trim();
  const excerpt = text.slice(0, 300) || 'no output';
  if (COSIGN_MISSING.test(text)) {
    return {
      status: 'unverifiable',
      reason: 'cosign is not installed in the server image, so no signature can be checked',
    };
  }
  if (NO_TRUSTED_SIGNATURE.test(text)) {
    return {
      status: 'unsigned',
      reason: `the registry holds no signature over this digest that the configured trust root accepts: ${excerpt}`,
    };
  }
  if (REGISTRY_TROUBLE.test(text)) {
    return { status: 'unverifiable', reason: `could not reach the registry to check the signature: ${excerpt}` };
  }
  return { status: 'unverifiable', reason: `cosign verify failed in a way we cannot classify: ${excerpt}` };
}

/** Which trust root judged a bundle (spec 013). Mirrors `TrustSource` in @hola/shared. */
export type BundleTrustSource = 'official' | 'operator' | 'none';

export interface ResolvedBundleTrust {
  trustSource: BundleTrustSource;
  /** The trust root to verify with; empty (unconfigured) for `none`. */
  trust: SignatureTrust;
}

/** A semver pre-release (`1.2.3-rc.1`). Anything else — including non-semver — is treated as stable (strictest identity). */
/** The tag of an OCI reference (`repo:tag` or `repo:tag@sha256:…`), or undefined when it has none. */
export function refTag(ociRef: string): string | undefined {
  const noDigest = ociRef.trim().split('@')[0] ?? '';
  const lastSlash = noDigest.lastIndexOf('/');
  const colon = noDigest.indexOf(':', lastSlash + 1);
  return colon > lastSlash && colon >= 0 ? noDigest.slice(colon + 1) || undefined : undefined;
}

export function isPrereleaseVersion(version: string | undefined): boolean {
  return !!version && /^v?\d+\.\d+\.\d+-[0-9A-Za-z.-]+(\+[0-9A-Za-z.-]+)?$/.test(version.trim());
}

/**
 * Pick the trust root for one bundle (spec 013, research R3):
 *   - `official` when the caller says the bundle comes from the built-in `hola`
 *     source (an absent source never counts), the ref is in the official
 *     namespace, and the official root is configured. Stable versions get the
 *     exact `main` identity; only semver pre-releases get the anchored pattern.
 *   - `operator` when `HOLA_SIGNATURE_TRUST_*` is configured (F05).
 *   - `none` otherwise.
 */
export function resolveBundleTrust(o: {
  source?: string;
  ociRef: string;
  version?: string;
  envTrust: SignatureTrust;
  official?: OfficialTrust;
}): ResolvedBundleTrust {
  const ref = o.ociRef.trim().toLowerCase();
  if (o.official && o.source === OFFICIAL_SOURCE_ID && ref.startsWith(o.official.namespace.toLowerCase())) {
    // The pull-request identity is accepted only for a pre-release, and the version
    // label alone does not decide that: when the ref carries a tag, the tag must be a
    // pre-release too, so a stable `:1.2.3` is always held to the exact `main` identity.
    const tag = refTag(o.ociRef);
    const prerelease = isPrereleaseVersion(o.version) && (tag === undefined || isPrereleaseVersion(tag));
    return {
      trustSource: 'official',
      trust: prerelease
        ? { identityRegexp: o.official.prereleaseIdentityRegexp, issuer: o.official.issuer }
        : { identity: o.official.stableIdentity, issuer: o.official.issuer },
    };
  }
  if (isTrustConfigured(o.envTrust)) return { trustSource: 'operator', trust: o.envTrust };
  return { trustSource: 'none', trust: {} };
}

/**
 * The policy that governs ONE bundle (spec 013 clarification, 2026-12-20).
 *
 * `official` must be exactly "the built-in official trust root applies to this
 * bundle" — `resolveBundleTrust(...).trustSource === 'official'` — so the
 * stricter default can never reach a bundle the official root does not judge
 * (custom sources, install-by-ref, look-alike namespaces).
 *
 *   - `operator` (HOLA_SIGNATURE_POLICY set, or malformed and read as `required`):
 *     the configured value, for every source.
 *   - `default` (unset): `required` for the official catalog, the configured base
 *     (`optional`) for everything else.
 */
export function resolveEffectiveSignaturePolicy(o: {
  policy: SignaturePolicy;
  source: SignaturePolicySource;
  official: boolean;
}): { policy: SignaturePolicy; source: SignaturePolicySource } {
  if (o.source === 'operator') return { policy: o.policy, source: 'operator' };
  return { policy: o.official ? 'required' : o.policy, source: 'default' };
}

/**
 * How to change the policy that refused a bundle, in words an operator can act
 * on. Used in the SIGNATURE_VERIFICATION_FAILED message.
 */
export function describePolicyOrigin(policy: SignaturePolicy, source: SignaturePolicySource): string {
  if (source === 'default') {
    return (
      `signature policy "${policy}" (the default for the official catalog; HOLA_SIGNATURE_POLICY is unset). ` +
      'To install it anyway, for example on a host that cannot reach Sigstore, set HOLA_SIGNATURE_POLICY=optional ' +
      '(report, never block) on the server and restart it'
    );
  }
  return (
    `HOLA_SIGNATURE_POLICY=${policy} (set by the operator; it applies to every source). To install it anyway, ` +
    'set HOLA_SIGNATURE_POLICY=optional, or unset it to require signatures only for the official catalog'
  );
}
