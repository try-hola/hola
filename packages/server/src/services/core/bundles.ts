import { exec } from 'child_process';
import { promisify } from 'util';
import { mkdirSync, existsSync, rmSync, statSync, mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  ATTESTATION_KINDS,
  ATTESTATION_PREDICATE_TYPES,
  GRANDFATHERED_OFFICIAL_BUNDLES,
  suggestRegistryGlob,
  type AttestationKind,
  type BundleSignatureRecord,
  type BundleSupplyChainRecord,
  imageKey,
  type GrandfatherEntry,
  type RefNotAllowedDetails,
  type ScanSummaryView,
  type SupplyChainImage,
} from '@hola/shared';
import { getLogger } from '../../lib/logger';
import { getHolaDataDir } from '../../config/paths';
import type { ServiceHealth, HealthCheckable } from './types';
import {
  catalogConfig,
  type CatalogConfig,
  type SignaturePolicy,
  type SignaturePolicySource,
  type SignatureTrust,
} from '../../config/catalog';
import { OFFICIAL_TRUST, type OfficialTrust } from '../../config/official-trust';
import { BundleError } from '../../middleware/error-mapping';
import { BundleCacheManager } from './bundle-cache';
import {
  buildCosignVerifyCommand,
  classifyCosignFailure,
  describePolicyOrigin,
  describeTrust,
  evaluateSignatureConfig,
  isTrustConfigured,
  pinRefToDigest,
  resolveBundleTrust,
  resolveEffectiveSignaturePolicy,
  shellEscape,
  refTag,
  trustFingerprint,
  type ResolvedBundleTrust,
  type SignatureVerdict,
} from './bundle-signature';
import {
  buildCosignVerifyAttestationCommand,
  classifyAttestationFailure,
  composeImages,
  describeSupplyChainRefusal,
  evaluateSupplyChain,
  parseAttestationEnvelopes,
  verdict,
  type AttestationOutcome,
  type SbomDocument,
} from './bundle-supply-chain';
import { VerifiedDocumentStore } from './supply-chain-store';
import {
  BundleVerificationStore,
  RESERVED_BUNDLE_FILE_NAMES,
  VERIFICATION_DIR_NAME,
} from './bundle-verification-store';

const execAsync = promisify(exec);

export type BundleInfo = {
  localPath: string;
  digest?: string;
  sizeBytes?: number;
  /**
   * Signature verdict for this pull (spec 013), on fresh pulls AND cache hits.
   * Set by the real service on every successful pull; optional so the mock and
   * pre-013 fixtures need not invent one.
   */
  signature?: BundleSignatureRecord;
  /** Supply-chain attestation record for this pull (spec 023); set like `signature`. */
  supplyChain?: BundleSupplyChainRecord;
};

/**
 * Credentials for a private OCI pull. Server-internal — NEVER serialized to
 * clients or written to logs. `registry` is the host (optionally host/path) the
 * credential authorizes; it both extends the pull allowlist and keys the auth
 * file entry. Resolved from a stored RegistryCredentialRecord by the caller.
 */
export interface PullCredentials {
  registry: string;
  username: string;
  password: string;
}

export type EnsurePulledOpts = {
  appId: string;
  version: string;
  ociRef: string;
  /**
   * Catalog source id (default `hola`). Namespaces the bundle cache so two
   * sources publishing the same appId/version can't alias each other. The `hola`
   * default keeps the on-disk path byte-identical to the single-source layout.
   */
  source?: string;
  /** When set, authenticate the `oras pull` for a private registry. */
  credentials?: PullCredentials;
  /**
   * Additional registry glob patterns to permit for this pull (extends the
   * server baseline `HOLA_REGISTRY_ALLOWLIST`). Used to honor a catalog
   * source's `allowRegistries` consent — e.g. an operator-added source that
   * declares `ghcr.io/pofallon/*` unlocks pulls from that namespace without a
   * registered credential (which is only needed for *private* packages).
   */
  extraAllowlist?: string[];
};

/**
 * What to verify. Verification is a question about a REGISTRY artifact — a
 * repository plus a manifest digest — not about a local directory, which is why
 * this no longer takes a bundle path: the old `verifySignature(bundlePath)`
 * signature could not express the thing cosign actually checks.
 */
export type VerifySignatureRequest = {
  ociRef: string;
  /** The manifest digest to pin verification to. Absent => `unverifiable`. */
  digest?: string;
  credentials?: PullCredentials;
  /**
   * Catalog source the bundle came from (spec 013). Only an EXPLICIT `hola`
   * selects the official trust root; absent means "not known to be official".
   */
  source?: string;
  /** Catalog version; a semver pre-release selects the official pre-release identity. */
  version?: string;
};

export interface BundleService {
  ensurePulled(opts: EnsurePulledOpts): Promise<BundleInfo>;
  validateLayout(bundlePath: string): Promise<{ ok: boolean; errors: string[]; warnings: string[] }>;
  verifySignature?(req: VerifySignatureRequest): Promise<SignatureVerdict>;
  /** Verified SBOMs and scan summaries (spec 023); the mock verifies nothing and has none. */
  documents?: VerifiedDocumentStore;
  cleanup?(): Promise<{ evicted: number; freedBytes: number }>;
  healthCheck(): Promise<ServiceHealth>;
}

/** Command runner seam so tests can stub the `oras`/`cosign` invocations. */
export type CommandRunner = (cmd: string) => Promise<{ stdout: string; stderr: string }>;

/**
 * The host's signature posture, resolved once and injectable so a test can
 * exercise every policy without cosign installed (which is how F05's evidence
 * was produced in the first place).
 */
export interface SignatureSettings {
  /**
   * The configured policy. Under `policySource: 'default'` it is the base for
   * non-official sources only; the official catalog is raised to `required` per
   * bundle (`resolveEffectiveSignaturePolicy`).
   */
  policy: SignaturePolicy;
  /**
   * Whether `policy` is HOLA_SIGNATURE_POLICY's unset default or the operator's
   * explicit value. Absent in hand-built settings, which are read as `operator`:
   * the policy given is the policy applied, for every source.
   */
  policySource?: SignaturePolicySource;
  trust: SignatureTrust;
  /**
   * The configuration cannot do what it claims (e.g. `required` with no trust
   * root). Reported at construction, in `healthCheck`, and in every install it
   * blocks — but deliberately NOT fatal at startup: see `enforceSignaturePolicy`.
   */
  configError?: string;
  /**
   * The malformed-`HOLA_SIGNATURE_POLICY` part of `configError`, kept apart so
   * it still applies to official bundles while operator-trust errors do not.
   */
  policyConfigError?: string;
  /**
   * Built-in trust root of the official catalog (spec 013). Injected by
   * `resolveSignatureSettings`; absent in hand-built settings, which then
   * behave exactly as F05 (operator trust only).
   */
  official?: OfficialTrust;
  /**
   * Official bundles published before attestations (spec 023). Defaults to the
   * frozen list shipped with Hola; injectable for tests only.
   */
  grandfathered?: readonly GrandfatherEntry[];
}

export function resolveSignatureSettings(
  cfg: Pick<CatalogConfig, 'signaturePolicy' | 'signatureTrust' | 'signaturePolicyConfigError'> &
    Partial<Pick<CatalogConfig, 'signaturePolicySource'>> = catalogConfig,
): SignatureSettings {
  const policy = cfg.signaturePolicy;
  const trust = cfg.signatureTrust;
  return {
    policy,
    policySource: cfg.signaturePolicySource ?? 'operator',
    trust,
    // With the official root built in, `required` without operator trust is a
    // working configuration (official bundles verify; others are refused).
    configError: cfg.signaturePolicyConfigError ?? evaluateSignatureConfig(policy, trust, { officialTrust: true }),
    policyConfigError: cfg.signaturePolicyConfigError,
    official: OFFICIAL_TRUST,
  };
}

/** A verified attestation set, persisted in the server-owned verification store (spec 023). */
type SupplyChainMarker = {
  digest: string;
  trust: string;
  sbom: 'verified';
  scan: 'verified';
  images: SupplyChainImage[];
  /** File name of the verified scan summary in the document store. */
  summaryPath: string;
};

/** Provenance of a signature decision, persisted in the server-owned verification store. */
type VerdictMarker = {
  status: 'verified';
  /** The digest the verdict is about — a different digest is a different artifact. */
  digest: string;
  /** Fingerprint of the trust material that produced it — rotated trust invalidates it. */
  trust: string;
  verifiedAt: string;
};

export class RealBundleService implements BundleService, HealthCheckable {
  private logger = getLogger().child({ service: 'RealBundleService' });
  private baseCache: string;
  private cacheManager: BundleCacheManager;
  private run: CommandRunner;
  private signature: SignatureSettings;
  /** Verified SBOMs and scan summaries (spec 023); read by the API. */
  readonly documents: VerifiedDocumentStore;
  /** Pulled digests and verified verdicts, written only by this service. */
  readonly verification: BundleVerificationStore;

  constructor(
    baseCache = join(getHolaDataDir(), 'cache', 'bundles'),
    run: CommandRunner = execAsync,
    signature: SignatureSettings = resolveSignatureSettings(),
    documentDir = join(getHolaDataDir(), 'supply-chain'),
    verificationDir = join(baseCache, VERIFICATION_DIR_NAME),
  ) {
    this.documents = new VerifiedDocumentStore(documentDir);
    this.verification = new BundleVerificationStore(verificationDir);
    this.baseCache = baseCache;
    this.cacheManager = new BundleCacheManager(baseCache);
    this.run = run;
    this.signature = signature;
    if (signature.configError) {
      // At `error`, not `debug`. The predecessor's one admission that it verified
      // nothing was a debug line, which is why nobody noticed for so long.
      this.logger.error('Bundle signature configuration is unsatisfiable', undefined, {
        policy: signature.policy,
        policySource: signature.policySource ?? 'operator',
        trust: describeTrust(signature.trust),
        configError: signature.configError,
      });
    }
  }

  async healthCheck(): Promise<ServiceHealth> {
    // An unsatisfiable signature configuration is a health fact, not just a
    // per-install surprise: it means every install from now on will be refused.
    if (this.signature.configError) {
      return { healthy: false, lastCheck: new Date(), error: this.signature.configError };
    }
    try {
      await this.getOrasVersion();
      return { healthy: true, lastCheck: new Date() };
    } catch (error) {
      return { healthy: false, lastCheck: new Date(), error: error instanceof Error ? error.message : String(error) };
    }
  }

  async ensurePulled(opts: EnsurePulledOpts): Promise<BundleInfo> {
    // A registered credential's registry extends the allowlist: registering it is
    // the operator's explicit consent to pull from that registry. A catalog
    // source's `allowRegistries` extends it too (operator consent declared at
    // source-add time — useful for public packages in a first-party namespace
    // that don't need a token). Anonymous pulls to a non-baseline registry
    // without a matching consent stay blocked.
    const extraAllowed = [...(opts.credentials ? [opts.credentials.registry] : []), ...(opts.extraAllowlist ?? [])];
    this.enforceAllowlist(opts.ociRef, extraAllowed);

    // Source-qualify the cache key so two sources can't alias the same
    // appId/version. `hola` (the built-in source) keeps the bare appId key, so the
    // on-disk path is byte-identical to the pre-multi-catalog layout (no re-pull).
    const cacheKey = bundleCacheKey(opts.source, opts.appId);

    // Protect this bundle from eviction while we pull and return it: cleanup()
    // runs inside ensurePulled, so a concurrent pull could otherwise rmSync a
    // bundle dir that's mid-pull/in-use. (The cache's "never evict in-use" guard
    // was previously dead because nothing ever marked a bundle in-use.)
    this.cacheManager.markInUse(cacheKey, opts.version);
    try {
      const dest = join(this.baseCache, sanitize(cacheKey), sanitize(opts.version));
      mkdirSync(dest, { recursive: true });

      // Touch cache entry for LRU tracking
      this.cacheManager.touch(cacheKey, opts.version);

      // A cache hit by file presence alone is unsafe: a publisher can push new
      // content under the SAME version tag (no version bump, new digest) —
      // e.g. a hand-pushed test image, or a re-tagged `latest`/by-ref install.
      // The on-disk path is keyed by version string, not digest, so that
      // republish would otherwise be served stale forever. Confirm the
      // registry's current digest still matches what we last pulled before
      // trusting the cache; a resolve failure (offline registry, blip) falls
      // back to trusting the existing cache rather than failing the install.
      //
      // The digest the directory holds is the one this server recorded when it
      // pulled it by that digest. A directory with no such record (pulled by an
      // earlier version, or by tag because no digest could be resolved) is
      // re-pulled when the registry answers, because nothing proves what it holds.
      const filesPresent = existsSync(join(dest, 'compose.yaml')) && existsSync(join(dest, 'manifest.json'));
      let remoteDigest: string | undefined;
      if (filesPresent) {
        remoteDigest = await this.resolveDigest(opts.ociRef, opts.credentials);
        const cachedDigest = this.verification.readPulledDigest(cacheKey, opts.version);
        if (!remoteDigest || remoteDigest === cachedDigest) {
          this.logger.debug('Bundle already cached', { appId: opts.appId, version: opts.version });
          this.removeLegacyMarkers(dest);
          // F05: the signature gate runs on the cache hit too. It used to sit
          // only on the fresh-pull path below, so tightening the policy on a host
          // with a warm cache enforced nothing — every already-cached bundle
          // returned here first. (The cache path was never "trusts file
          // presence": it re-resolves the remote digest and re-pulls when stale.
          // The gap was specifically that policy was never evaluated.)
          const served = cachedDigest;
          const signature = await this.enforceSignaturePolicy({
            dest,
            ociRef: opts.ociRef,
            digest: served,
            credentials: opts.credentials,
            source: opts.source,
            version: opts.version,
          });
          const supplyChain = await this.enforceSupplyChainPolicy({
            dest,
            ociRef: opts.ociRef,
            digest: served,
            credentials: opts.credentials,
            source: opts.source,
            version: opts.version,
          });
          return { localPath: dest, digest: served, ...this.safeStat(dest), signature, supplyChain };
        }
        this.logger.info('Cached bundle digest is stale; re-pulling', {
          appId: opts.appId,
          version: opts.version,
          cachedDigest,
          remoteDigest,
        });
      }

      // Clean dest to avoid mixed content
      try {
        rmSync(dest, { recursive: true, force: true });
      } catch {
        /* ignore existing */
      }
      this.verification.clearPulledDigest(cacheKey, opts.version);
      mkdirSync(dest, { recursive: true });

      // Resolve the tag once, then pull exactly that digest: verification and
      // every later step are about the bytes on disk, and a tag can move between
      // a pull and a resolve. A stale-cache re-pull reuses the digest resolved
      // above. When no digest can be resolved the pull falls back to the ref as
      // given; such a pull has no digest, so it can never be reported verified
      // (and `required` refuses it).
      const pulledDigest =
        remoteDigest ?? (await this.resolveDigest(opts.ociRef, opts.credentials)) ?? digestInRef(opts.ociRef);
      const pullRef = pulledDigest ? pinRefToDigest(opts.ociRef, pulledDigest) : opts.ociRef;

      // Run cache cleanup before pulling new content
      await this.cleanup();

      // For a private pull, materialize a scoped docker-config auth file and pass
      // it via `--registry-config` rather than putting the token on argv (which
      // would leak via `ps`) or in ~/.docker/config.json. Removed in `finally`.
      let authDir: string | undefined;
      const flags: string[] = ['--include-subject'];
      if (opts.credentials) {
        authDir = this.writeRegistryAuth(opts.credentials);
        flags.push(`--registry-config ${shellEscape(join(authDir, 'config.json'))}`);
      }

      // oras pull to a temp dir then move is ideal; for simplicity, pull into dest
      const pullCmd = `oras pull ${flags.join(' ')} ${shellEscape(pullRef)} -o ${shellEscape(dest)}`;
      this.logger.info('Pulling OCI bundle via ORAS', {
        ref: opts.ociRef,
        digest: pulledDigest,
        dest,
        authenticated: Boolean(opts.credentials),
      });
      try {
        const { stdout, stderr } = await this.run(pullCmd);
        this.logger.debug('ORAS pull output', { stdout: stdout?.slice(0, 500), stderr: stderr?.slice(0, 500) });
      } catch (error) {
        this.logger.error('ORAS pull failed', error as Error, { ref: opts.ociRef });
        // Carry oras's own stderr forward — auth failures (401/403), unreachable
        // registries and 5xx all arrive here, and the distinction only exists in
        // that text. Swallowing it leaves the operator with nothing to act on.
        const detail = error instanceof Error ? error.message : String(error);
        throw new BundleError('ORAS_PULL_FAILED', `ORAS_PULL_FAILED: could not pull ${opts.ociRef}: ${detail}`, {
          cause: error,
        });
      } finally {
        if (authDir) {
          try {
            rmSync(authDir, { recursive: true, force: true });
          } catch {
            /* best effort */
          }
        }
      }

      const signature = await this.enforceSignaturePolicy({
        dest,
        ociRef: opts.ociRef,
        digest: pulledDigest,
        credentials: opts.credentials,
        source: opts.source,
        version: opts.version,
      });

      const supplyChain = await this.enforceSupplyChainPolicy({
        dest,
        ociRef: opts.ociRef,
        digest: pulledDigest,
        credentials: opts.credentials,
        source: opts.source,
        version: opts.version,
      });

      // After the gates, so an unsigned artifact is reported as unsigned first.
      this.rejectReservedNames(dest, opts.ociRef);

      // Record the digest just pulled so a FUTURE call can tell a same-tag
      // republish apart from an untouched cache. Best-effort: a failed write
      // only means the next call re-pulls — it never fails the install.
      if (pulledDigest) this.recordPulledDigest(cacheKey, opts.version, pulledDigest);

      return { localPath: dest, digest: pulledDigest, ...this.safeStat(dest), signature, supplyChain };
    } finally {
      this.cacheManager.markNotInUse(cacheKey, opts.version);
    }
  }

  /** Resolve the current manifest digest for an OCI ref without pulling blobs. */
  private async resolveDigest(ociRef: string, credentials?: PullCredentials): Promise<string | undefined> {
    let authDir: string | undefined;
    const flags: string[] = [];
    if (credentials) {
      authDir = this.writeRegistryAuth(credentials);
      flags.push(`--registry-config ${shellEscape(join(authDir, 'config.json'))}`);
    }
    try {
      const { stdout } = await this.run(`oras resolve ${flags.join(' ')} ${shellEscape(ociRef)}`);
      const digest = stdout.trim().split('\n').pop()?.trim();
      return digest && /^sha256:[0-9a-f]{64}$/.test(digest) ? digest : undefined;
    } catch (error) {
      this.logger.warn('Failed to resolve remote digest; trusting existing cache if present', {
        ref: ociRef,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    } finally {
      if (authDir) {
        try {
          rmSync(authDir, { recursive: true, force: true });
        } catch {
          /* best effort */
        }
      }
    }
  }

  private recordPulledDigest(cacheKey: string, version: string, digest: string): void {
    try {
      this.verification.writePulledDigest(cacheKey, version, digest);
    } catch (error) {
      this.logger.warn('Could not record the pulled bundle digest; the next install re-pulls', {
        cacheKey,
        version,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Refuse an artifact that carries a name earlier versions used for their own
   * verification records. Nothing reads those names any more, but an artifact
   * has no reason to ship them, and refusing keeps the cache unambiguous.
   */
  private rejectReservedNames(dest: string, ociRef: string): void {
    let names: string[];
    try {
      names = readdirSync(dest);
    } catch {
      return;
    }
    const reserved = names.filter((n) => RESERVED_BUNDLE_FILE_NAMES.includes(n));
    if (reserved.length === 0) return;
    rmSync(dest, { recursive: true, force: true });
    throw new BundleError(
      'INVALID_BUNDLE_LAYOUT',
      `INVALID_BUNDLE_LAYOUT: ${ociRef}: the bundle contains reserved file name(s) ${reserved.join(', ')}`,
      { status: 422, details: { errors: reserved.map((n) => `Reserved file name: ${n}`) } },
    );
  }

  /** Records an earlier version left in a cached bundle directory; never read, so removed. */
  private removeLegacyMarkers(dest: string): void {
    for (const name of RESERVED_BUNDLE_FILE_NAMES) {
      try {
        rmSync(join(dest, name), { force: true });
      } catch {
        /* best effort */
      }
    }
  }

  /**
   * Write a scoped docker-config auth file (0o600, in a private temp dir) for a
   * single registry so `oras pull --registry-config` can authenticate without
   * touching ~/.docker/config.json. Caller removes the returned dir when done.
   */
  private writeRegistryAuth(creds: PullCredentials): string {
    const dir = mkdtempSync(join(tmpdir(), 'hola-oras-'));
    const host = registryHost(creds.registry);
    const auth = Buffer.from(`${creds.username}:${creds.password}`, 'utf8').toString('base64');
    const config = { auths: { [host]: { auth } } };
    writeFileSync(join(dir, 'config.json'), JSON.stringify(config), { mode: 0o600 });
    return dir;
  }

  async validateLayout(bundlePath: string): Promise<{ ok: boolean; errors: string[]; warnings: string[] }> {
    const errors: string[] = [];
    const warnings: string[] = [];
    // Required files
    if (!existsSync(join(bundlePath, 'compose.yaml'))) errors.push('Missing compose.yaml');
    if (!existsSync(join(bundlePath, 'manifest.json'))) errors.push('Missing manifest.json');
    // Optional: metadata.json, icon, service subdirs with Dockerfile
    // If service subdirs exist without Dockerfile, warn
    // We keep this lightweight for now
    return { ok: errors.length === 0, errors, warnings };
  }

  /**
   * Verify a bundle's signature against the configured trust root.
   *
   * Returns a three-state verdict (see `bundle-signature.ts`) because a boolean
   * cannot say "nothing was checked" — and that conflation was F05: the
   * predecessor ran `cosign version` and returned `verified: true`.
   *
   * This never throws for a verification outcome; a failure IS a verdict. Only
   * the policy gate decides whether a verdict blocks an install.
   */
  async verifySignature(req: VerifySignatureRequest): Promise<SignatureVerdict> {
    const { configError, policyConfigError } = this.signature;
    const resolved = this.resolveTrust(req);
    const trust = resolved.trust;
    const provenance = { trustSource: resolved.trustSource, trustDescription: describeTrust(trust) };

    // Operator-trust misconfiguration says nothing about the official root, so
    // only a malformed policy blocks official bundles.
    const blocking = resolved.trustSource === 'official' ? policyConfigError : configError;
    if (blocking) {
      return { status: 'unverifiable', digest: req.digest, reason: blocking, ...provenance };
    }
    if (!isTrustConfigured(trust)) {
      // No invented trust root: a hardcoded key or identity would look like
      // verification while proving nothing about who signed.
      return {
        status: 'unverifiable',
        digest: req.digest,
        reason:
          'no signing trust root is configured, so there is nothing to verify against. Set ' +
          'HOLA_SIGNATURE_TRUST_KEY (a cosign public key), or both HOLA_SIGNATURE_TRUST_IDENTITY and ' +
          'HOLA_SIGNATURE_TRUST_ISSUER.',
        ...provenance,
      };
    }
    if (!req.digest) {
      return {
        ...provenance,
        status: 'unverifiable',
        reason:
          `could not resolve a manifest digest for ${req.ociRef}, and a mutable tag is not a verifiable ` +
          'identity (the registry may be unreachable)',
      };
    }

    const pinned = pinRefToDigest(req.ociRef, req.digest);
    // cosign has no `--registry-config`; a private artifact's credentials travel
    // via DOCKER_CONFIG pointing at the same kind of scoped 0o600 auth dir the
    // `oras` path uses, so the token never lands on argv where `ps` shows it.
    let authDir: string | undefined;
    try {
      if (req.credentials) authDir = this.writeRegistryAuth(req.credentials);
      const cmd = buildCosignVerifyCommand(pinned, trust, { dockerConfigDir: authDir });
      const { stdout, stderr } = await this.run(cmd);
      this.logger.debug('cosign verify output', { stdout: stdout?.slice(0, 500), stderr: stderr?.slice(0, 500) });
      return { status: 'verified', digest: req.digest, trust: trustFingerprint(trust), ...provenance };
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      const { status, reason } = classifyCosignFailure(raw);
      return { status, digest: req.digest, reason, ...provenance };
    } finally {
      if (authDir) {
        try {
          rmSync(authDir, { recursive: true, force: true });
        } catch {
          /* best effort */
        }
      }
    }
  }

  /**
   * Apply the bundle's EFFECTIVE signature policy (per source: see
   * `resolveEffectiveSignaturePolicy`) to a bundle sitting at `dest`. Runs on BOTH the
   * fresh-pull and cache-hit paths — a policy that only bit on a fresh pull
   * enforced nothing on a host with a warm cache.
   *
   * Deliberately not fatal at startup when the configuration is unsatisfiable:
   * this server also manages already-installed apps (start/stop/logs/backups),
   * and refusing to boot over a catalog-pull setting would remove that
   * management for a setting whose only effect is installs. `required` is also
   * not intrinsically unsatisfiable — a signed catalog plus a trust root plus a
   * cosign-bearing image satisfies it — so a hard startup refusal would forbid
   * the correct configuration too. Instead: loud at construction, loud in
   * `healthCheck`, and loud on every install it blocks.
   */
  private async enforceSignaturePolicy(args: {
    dest: string;
    ociRef: string;
    digest?: string;
    credentials?: PullCredentials;
    source?: string;
    version?: string;
  }): Promise<BundleSignatureRecord> {
    const { configError } = this.signature;
    const checkedAt = new Date().toISOString();
    // Resolved before the policy: the official catalog's stricter default applies
    // exactly where the official trust root does (spec 013 clarification).
    const resolved = this.resolveTrust(args);
    const effective = resolveEffectiveSignaturePolicy({
      policy: this.signature.policy,
      source: this.signature.policySource ?? 'operator',
      official: resolved.trustSource === 'official',
    });
    const policy = effective.policy;
    const policySource = effective.source;
    if (policy === 'none') {
      // Nothing attempted, nothing claimed — but recorded, so every surface can
      // say "not checked" instead of implying anything (spec 013).
      return {
        status: 'unverifiable',
        reason: 'signature verification is disabled on this server (HOLA_SIGNATURE_POLICY=none); nothing was checked',
        digest: args.digest,
        trustSource: 'none',
        policy,
        policySource,
        fromCache: false,
        checkedAt,
      };
    }

    const trust = resolved.trust;
    // Reuse persisted provenance only when it is about THIS digest and THIS
    // trust material. Only `verified` is ever persisted, so a stale negative
    // can never be reused as a decision — every non-verified outcome is
    // re-evaluated on every pull.
    let verdict = this.readVerdictMarker(args.digest, resolved);
    let fromCache = Boolean(verdict);
    if (!verdict) {
      verdict = await this.verifySignature({
        ociRef: args.ociRef,
        digest: args.digest,
        credentials: args.credentials,
        source: args.source,
        version: args.version,
      });
      if (verdict.status === 'verified') this.writeVerdictMarker(verdict);
      else this.clearVerdictMarker(args.digest, resolved);
      fromCache = false;
    }
    const configured = isTrustConfigured(trust);
    const record: BundleSignatureRecord = {
      status: verdict.status,
      reason:
        verdict.reason ??
        (verdict.status === 'verified' ? `signature verified against ${describeTrust(trust)}` : 'not verified'),
      digest: verdict.digest ?? args.digest,
      trustSource: verdict.trustSource ?? resolved.trustSource,
      trustFingerprint: configured ? trustFingerprint(trust) : undefined,
      trustDescription: configured ? describeTrust(trust) : undefined,
      policy,
      policySource,
      fromCache,
      checkedAt,
    };

    if (verdict.status === 'verified') {
      this.logger.info('Bundle signature verified', {
        ref: args.ociRef,
        digest: verdict.digest,
        trust: describeTrust(trust),
        trustSource: record.trustSource,
        policy,
        policySource,
        provenance: fromCache ? 'cached' : 'fresh',
      });
      return record;
    }

    if (policy === 'required') {
      this.logger.error('Bundle refused: signature policy is `required` and the bundle is not verified', undefined, {
        ref: args.ociRef,
        digest: args.digest,
        status: verdict.status,
        reason: verdict.reason,
        trust: describeTrust(trust),
        trustSource: record.trustSource,
        policy,
        policySource,
      });
      rmSync(args.dest, { recursive: true, force: true });
      throw new BundleError(
        'SIGNATURE_VERIFICATION_FAILED',
        `SIGNATURE_VERIFICATION_FAILED: ${args.ociRef} is ${verdict.status}: ${(verdict.reason ?? 'not verified').replace(/\.$/, '')}. Refused under ` +
          `${describePolicyOrigin(policy, policySource)}.`,
        {
          details: {
            ref: args.ociRef,
            digest: args.digest,
            status: verdict.status,
            reason: verdict.reason,
            policy,
            policySource,
            trustSource: record.trustSource,
            configError,
          },
        },
      );
    }

    // `optional`: report, never block. Said plainly, because the honest state
    // used to be a debug line and the platform reported every bundle verified.
    this.logger.warn('Bundle is NOT cryptographically verified; the `optional` signature policy does not block it', {
      ref: args.ociRef,
      digest: args.digest,
      status: verdict.status,
      reason: verdict.reason,
      trust: describeTrust(trust),
      trustSource: record.trustSource,
      policy,
      policySource,
    });
    return record;
  }

  /**
   * Run `cosign verify-attestation` for one kind against a digest-pinned ref.
   * Never throws for a verification outcome. cosign writes to a private file:
   * SBOM payloads are too large to buffer from stdout.
   */
  private async verifyAttestation(
    kind: AttestationKind,
    pinned: string,
    digest: string,
    trust: SignatureTrust,
    authDir: string | undefined,
  ): Promise<AttestationOutcome> {
    const out = mkdtempSync(join(tmpdir(), 'hola-attest-'));
    const file = join(out, `${kind}.jsonl`);
    try {
      await this.run(buildCosignVerifyAttestationCommand(pinned, trust, kind, file, { dockerConfigDir: authDir }));
      const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
      const { statements, parsed } = parseAttestationEnvelopes(text, digest, ATTESTATION_PREDICATE_TYPES[kind]);
      if (parsed === 0) {
        return { ok: false, status: 'unverifiable', reason: 'cosign printed no attestation that could be read' };
      }
      return { ok: true, statements };
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      return { ok: false, ...classifyAttestationFailure(raw) };
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }

  /** Is this exact official (ref, digest) on the frozen pre-attestation list? */
  private isGrandfathered(ociRef: string, digest: string | undefined): boolean {
    if (!digest) return false;
    const ref = ociRef.trim().toLowerCase().split('@')[0]!;
    const repo = (r: string) => r.replace(/:[^:/]*$/, '');
    return (this.signature.grandfathered ?? GRANDFATHERED_OFFICIAL_BUNDLES).some(
      (e) => e.digest === digest && (refTag(ref) ? e.ref === ref : repo(e.ref) === ref),
    );
  }

  /**
   * Verify both attestation types with the trust root that judges the bundle's
   * signature, and apply the same effective policy (spec 023). Enforced only for
   * official bundles that are not grandfathered; every other bundle is verified
   * where there is a trust root, reported, and never refused. Runs after the
   * signature gate, on fresh pulls and cache hits alike.
   */
  private async enforceSupplyChainPolicy(args: {
    dest: string;
    ociRef: string;
    digest?: string;
    credentials?: PullCredentials;
    source?: string;
    version?: string;
  }): Promise<BundleSupplyChainRecord> {
    const checkedAt = new Date().toISOString();
    const resolved = this.resolveTrust(args);
    const official = resolved.trustSource === 'official';
    const { policy, source: policySource } = resolveEffectiveSignaturePolicy({
      policy: this.signature.policy,
      source: this.signature.policySource ?? 'operator',
      official,
    });
    const grandfathered = official && this.isGrandfathered(args.ociRef, args.digest);
    const required = official && !grandfathered && policy === 'required';
    const configured = isTrustConfigured(resolved.trust);
    const fingerprint = configured ? trustFingerprint(resolved.trust) : undefined;
    const base = {
      grandfathered,
      required,
      digest: args.digest,
      policy,
      policySource,
      checkedAt,
    };
    const unchecked = (reason: string, images: SupplyChainImage[] = []) => ({
      sbom: verdict('sbom', 'unverifiable', reason),
      scan: verdict('scan', 'unverifiable', reason),
      images,
    });

    if (policy === 'none') {
      return {
        ...base,
        ...unchecked(
          'attestation verification is disabled on this server (HOLA_SIGNATURE_POLICY=none); nothing was checked',
        ),
        trustSource: 'none',
        fromCache: false,
      };
    }

    const cached = this.readSupplyChainMarker(args.digest, fingerprint);
    let record: BundleSupplyChainRecord;
    let documents: SbomDocument[] = [];
    if (cached) {
      record = {
        ...base,
        sbom: verdict('sbom', 'verified', `attestation verified against ${describeTrust(resolved.trust)}`),
        scan: verdict('scan', 'verified', `attestation verified against ${describeTrust(resolved.trust)}`),
        images: cached.images,
        summary: cached.summary,
        trustSource: resolved.trustSource,
        trustFingerprint: fingerprint,
        fromCache: true,
      };
    } else {
      const evaluated = await this.verifySupplyChain(args, resolved);
      documents = evaluated.sbomDocuments;
      const { sbomDocuments: _docs, ...rest } = evaluated;
      void _docs;
      record = {
        ...base,
        ...rest,
        trustSource: resolved.trustSource,
        trustFingerprint: fingerprint,
        fromCache: false,
      };
    }

    const verified = record.sbom.status === 'verified' && record.scan.status === 'verified';
    if (!verified && required) {
      this.logger.error(
        'Bundle refused: signature policy is `required` and its supply-chain attestations are not verified',
        undefined,
        { ref: args.ociRef, digest: args.digest, sbom: record.sbom, scan: record.scan, policy, policySource },
      );
      rmSync(args.dest, { recursive: true, force: true });
      const summary = (v: typeof record.sbom) => ({ status: v.status, reason: v.reason });
      throw new BundleError(
        'SUPPLY_CHAIN_VERIFICATION_FAILED',
        describeSupplyChainRefusal(args.ociRef, record.sbom, record.scan, describePolicyOrigin(policy, policySource)),
        {
          details: {
            ref: args.ociRef,
            digest: args.digest,
            sbom: summary(record.sbom),
            scan: summary(record.scan),
            policy,
            policySource,
            trustSource: resolved.trustSource,
            grandfathered,
          },
        },
      );
    }

    if (!cached) this.persistSupplyChain(record, documents);
    if (verified) {
      this.logger.info('Bundle supply-chain attestations verified', {
        ref: args.ociRef,
        digest: args.digest,
        trustSource: record.trustSource,
        provenance: record.fromCache ? 'cached' : 'fresh',
      });
    } else if (official || configured) {
      this.logger.warn(
        grandfathered
          ? 'Bundle was published before supply-chain attestations; installing without verified attestations'
          : 'Bundle supply-chain attestations are NOT verified; the policy does not block it',
        { ref: args.ociRef, digest: args.digest, sbom: record.sbom, scan: record.scan, policy, policySource },
      );
    }
    return record;
  }

  /** Both attestation types, judged against the images the pulled compose runs. */
  private async verifySupplyChain(
    args: { dest: string; ociRef: string; digest?: string; credentials?: PullCredentials },
    resolved: ResolvedBundleTrust,
  ) {
    const trust = resolved.trust;
    let images: ReturnType<typeof composeImages>;
    try {
      images = composeImages(readFileSync(join(args.dest, 'compose.yaml'), 'utf8'));
    } catch {
      images = undefined;
    }

    // Operator-trust misconfiguration says nothing about the official root (as
    // for the signature), so only a malformed policy blocks official bundles.
    const blocking =
      resolved.trustSource === 'official' ? this.signature.policyConfigError : this.signature.configError;
    const problem =
      blocking ??
      (!isTrustConfigured(trust)
        ? 'no signing trust root applies to this source, so there is nothing to verify against'
        : !args.digest
          ? `could not resolve a manifest digest for ${args.ociRef}, and a mutable tag is not a verifiable identity`
          : undefined);

    let outcomes: Record<AttestationKind, AttestationOutcome>;
    if (problem || !args.digest) {
      const none: AttestationOutcome = { ok: false, status: 'unverifiable', reason: problem ?? 'not checked' };
      outcomes = { sbom: none, scan: none };
    } else {
      const pinned = pinRefToDigest(args.ociRef, args.digest);
      let authDir: string | undefined;
      try {
        if (args.credentials) authDir = this.writeRegistryAuth(args.credentials);
        const results: Partial<Record<AttestationKind, AttestationOutcome>> = {};
        for (const kind of ATTESTATION_KINDS) {
          results[kind] = await this.verifyAttestation(kind, pinned, args.digest, trust, authDir);
        }
        outcomes = results as Record<AttestationKind, AttestationOutcome>;
      } finally {
        if (authDir) rmSync(authDir, { recursive: true, force: true });
      }
    }

    // A compose we cannot read means coverage cannot be judged.
    if (!images) {
      const reason = "the bundle's compose.yaml could not be read, so coverage cannot be checked";
      for (const kind of ATTESTATION_KINDS) {
        if (outcomes[kind].ok) outcomes[kind] = { ok: false, status: 'unverifiable', reason };
      }
    }
    return evaluateSupplyChain({
      digest: args.digest ?? '',
      images: images ?? [],
      sbom: outcomes.sbom,
      scan: outcomes.scan,
      trustDescription: describeTrust(trust),
    });
  }

  /**
   * Store the verified documents and, when BOTH verdicts are verified, the
   * marker that lets a later pull of the same digest under the same trust root
   * reuse them. Anything else is re-evaluated on every pull.
   */
  private persistSupplyChain(record: BundleSupplyChainRecord, documents: SbomDocument[]): void {
    if (!record.digest || !record.trustFingerprint) return;
    const scope = { digest: record.digest, trustFingerprint: record.trustFingerprint };
    try {
      this.verification.clearSupplyChain(record.digest, record.trustFingerprint);
      for (const image of record.images) {
        if (!image.sbomAvailable) continue;
        for (const platform of image.coverage.sbom) {
          const doc = documents.find((d) => d.key === imageKey(image.ref) && d.platform === platform);
          if (doc) this.documents.writeSbom(scope, image.ref, platform, doc.json);
        }
      }
      const summaryPath = record.summary ? this.documents.writeSummary(scope, record.summary) : undefined;
      if (record.sbom.status !== 'verified' || record.scan.status !== 'verified' || !summaryPath) return;
      const marker: SupplyChainMarker = {
        digest: record.digest,
        trust: record.trustFingerprint,
        sbom: 'verified',
        scan: 'verified',
        images: record.images,
        summaryPath,
      };
      this.verification.writeSupplyChain(record.digest, record.trustFingerprint, marker);
    } catch (error) {
      // The install is judged on the verdict; a failed write only loses the download and the reuse.
      this.logger.warn('Could not store verified supply-chain documents', {
        digest: record.digest,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** A persisted verification of THIS digest under THIS trust root, with its documents still present. */
  private readSupplyChainMarker(
    digest: string | undefined,
    fingerprint: string | undefined,
  ): { images: SupplyChainImage[]; summary: ScanSummaryView } | undefined {
    if (!digest || !fingerprint) return undefined;
    try {
      const m = this.verification.readSupplyChain(digest, fingerprint) as SupplyChainMarker | undefined;
      if (!m || m.digest !== digest || m.trust !== fingerprint || m.sbom !== 'verified' || m.scan !== 'verified') {
        return undefined;
      }
      const scope = { digest, trustFingerprint: fingerprint };
      const summary = this.documents.readSummary(scope, m.summaryPath);
      const stored = m.images.every((i) =>
        i.coverage.sbom.every((p) => this.documents.readSbom(scope, i.ref, p) !== undefined),
      );
      return summary && stored ? { images: m.images, summary } : undefined;
    } catch {
      return undefined;
    }
  }

  /** The trust root for one bundle (spec 013): official, operator or none. */
  private resolveTrust(req: { source?: string; ociRef: string; version?: string }): ResolvedBundleTrust {
    return resolveBundleTrust({
      source: req.source,
      ociRef: req.ociRef,
      version: req.version,
      envTrust: this.signature.trust,
      official: this.signature.official,
    });
  }

  /**
   * Read persisted provenance, accepting it only if it is still about the same
   * artifact and the same trust material. Anything else (different digest,
   * rotated key, changed identity, missing/corrupt file) returns undefined and
   * forces re-evaluation — which is what makes a trust change invalidate a
   * previous decision.
   */
  private readVerdictMarker(digest: string | undefined, resolved: ResolvedBundleTrust): SignatureVerdict | undefined {
    if (!digest || !isTrustConfigured(resolved.trust)) return undefined;
    try {
      const fingerprint = trustFingerprint(resolved.trust);
      const parsed = this.verification.readSignature(digest, fingerprint) as VerdictMarker | undefined;
      if (parsed?.status !== 'verified') return undefined;
      if (parsed.digest !== digest) return undefined;
      if (parsed.trust !== fingerprint) return undefined;
      return {
        status: 'verified',
        digest: parsed.digest,
        trust: parsed.trust,
        trustSource: resolved.trustSource,
        trustDescription: describeTrust(resolved.trust),
      };
    } catch {
      return undefined;
    }
  }

  private writeVerdictMarker(verdict: SignatureVerdict): void {
    if (verdict.status !== 'verified' || !verdict.digest || !verdict.trust) return;
    const marker: VerdictMarker = {
      status: 'verified',
      digest: verdict.digest,
      trust: verdict.trust,
      verifiedAt: new Date().toISOString(),
    };
    try {
      this.verification.writeSignature(verdict.digest, verdict.trust, marker);
    } catch {
      /* best effort */
    }
  }

  private clearVerdictMarker(digest: string | undefined, resolved: ResolvedBundleTrust): void {
    if (!digest || !isTrustConfigured(resolved.trust)) return;
    try {
      this.verification.clearSignature(digest, trustFingerprint(resolved.trust));
    } catch {
      /* best effort */
    }
  }

  /**
   * Run cache cleanup using the cache manager
   */
  async cleanup(): Promise<{ evicted: number; freedBytes: number }> {
    const result = this.cacheManager.cleanup();
    return {
      evicted: result.retention.evicted + result.size.evicted,
      freedBytes: result.retention.freedBytes + result.size.freedBytes,
    };
  }

  // Helpers
  private async getOrasVersion(): Promise<string> {
    const { stdout } = await this.run('oras version');
    const m = stdout.match(/oras\s+([^\s]+)/i);
    return m ? m[1] : stdout.trim();
  }

  private enforceAllowlist(ref: string, extraAllowed: string[] = []): void {
    // Base allowlist (e.g. ghcr.io/try-hola/*) plus any registries the operator
    // authorized by registering a credential/source for them. Match by
    // glob/host-prefix (never substring) so `ghcr.io.evil.com` can't slip past a
    // `ghcr.io` entry.
    const allowed = [...catalogConfig.registryAllowlist, ...extraAllowed];
    const ok = allowed.some((pattern) => matchesAllowlist(pattern, ref));
    if (!ok) {
      // Name the allowlist in the message: the operator's fix is either to add
      // `allowRegistries` to the catalog source or to widen HOLA_REGISTRY_ALLOWLIST,
      // and neither is guessable from "not allowed" alone.
      throw new BundleError(
        'REF_NOT_ALLOWED',
        `REF_NOT_ALLOWED: ${ref} is not covered by the registry allowlist (${allowed.join(', ') || 'empty'}). ` +
          `Add the registry to this catalog source's allowRegistries, or to HOLA_REGISTRY_ALLOWLIST.`,
        // Structured detail so a client can OFFER the fix rather than restate the
        // message: `suggestedGlob` is exactly what a caller would PATCH into the
        // source's `allowRegistries`. Clients must not regex the prose message.
        {
          status: 403,
          details: {
            ref,
            suggestedGlob: suggestRegistryGlob(ref),
            allowed,
          } satisfies RefNotAllowedDetails,
        },
      );
    }
  }

  private safeStat(path: string): { sizeBytes?: number } {
    try {
      const s = statSync(path);
      return { sizeBytes: s.size };
    } catch {
      return {};
    }
  }
}

export class MockBundleService implements BundleService {
  private logger = getLogger().child({ service: 'MockBundleService' });

  constructor(private basePath = join(getHolaDataDir(), 'mock-bundles')) {}

  async ensurePulled(opts: EnsurePulledOpts): Promise<BundleInfo> {
    this.logger.debug('Mock ensurePulled', { appId: opts.appId, version: opts.version, source: opts.source });
    const p = join(this.basePath, sanitize(bundleCacheKey(opts.source, opts.appId)), sanitize(opts.version));
    return { localPath: p };
  }
  async validateLayout(bundlePath: string) {
    void bundlePath; // not used in mock
    return { ok: true, errors: [], warnings: [] };
  }
  async healthCheck(): Promise<ServiceHealth> {
    return { healthy: true, lastCheck: new Date() };
  }
}

// Utilities

/** The manifest digest a ref is already pinned to (`repo@sha256:…`), if any. */
function digestInRef(ociRef: string): string | undefined {
  const at = ociRef.lastIndexOf('@');
  const digest = at >= 0 ? ociRef.slice(at + 1).trim() : '';
  return /^sha256:[0-9a-f]{64}$/.test(digest) ? digest : undefined;
}

function sanitize(s: string): string {
  return s.replace(/[^a-zA-Z0-9._-]/g, '_');
}

/**
 * Cache directory key for a bundle. The built-in `hola` source (and an
 * unspecified source) keeps the bare appId so the on-disk cache layout is
 * unchanged from the single-source era; every other source is prefixed so it
 * can't collide with a hola app (or another source) publishing the same appId.
 */
export function bundleCacheKey(source: string | undefined, appId: string): string {
  const s = (source || 'hola').trim();
  return s === 'hola' ? appId : `${sanitize(s)}__${appId}`;
}

/** The registry host (drop any path/tag) used as the docker-config auths key. */
function registryHost(registry: string): string {
  return registry.trim().split('/')[0];
}

/**
 * Does an allowlist pattern permit a ref? Exported so the catalog-source preview
 * can report which of a catalog's registries the baseline already covers using
 * the SAME matcher that gates the pull — a second implementation would be free
 * to drift into telling the operator a ref is allowed when it isn't.
 */
export function matchesAllowlist(pattern: string, ref: string): boolean {
  // Convert simple glob like ghcr.io/org/* to regex start match
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*');
  const re = new RegExp('^' + escaped + '(?:$|[:/])');
  return re.test(ref);
}
