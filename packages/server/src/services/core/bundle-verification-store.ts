/**
 * Server-owned verification records for pulled bundles (spec 013, spec 023).
 *
 * Three records, all written only by this server and never inside a directory an
 * artifact is extracted into:
 *
 * - the digest a bundle cache directory was pulled at, keyed by cache key and
 *   version (the directory's identity);
 * - a `verified` signature verdict, keyed by manifest digest and trust fingerprint;
 * - a `verified` supply-chain result, keyed the same way.
 *
 * The root sits in the bundle cache under a name `sanitize` can never produce
 * (it contains `@`), so no cache key or version can resolve into it, and the
 * cache manager skips it. Writes go to a temp file and are renamed into place,
 * so a reader sees a whole record or none.
 *
 * Earlier versions kept these records as dot-files inside each bundle directory.
 * Those files are never read: a host that upgrades re-verifies instead.
 */

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';

/** Name of the verification root inside the bundle cache. */
export const VERIFICATION_DIR_NAME = '@verification';

/**
 * File names earlier versions wrote into a bundle directory. A pulled artifact
 * carrying one of them at its top level is refused, and a cached directory from
 * an earlier version has them removed.
 */
export const RESERVED_BUNDLE_FILE_NAMES: readonly string[] = [
  '.oras-digest',
  '.signature-verdict.json',
  '.supply-chain-verdict.json',
];

const DIGEST_RE = /^sha256:([0-9a-f]{64})$/;

function safeSegment(s: string): string {
  return s.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function hexOf(digest: string | undefined): string | undefined {
  return digest ? DIGEST_RE.exec(digest)?.[1] : undefined;
}

export class BundleVerificationStore {
  constructor(readonly root: string) {}

  /** Where the pulled digest of one cache directory is recorded. */
  pulledDigestPath(cacheKey: string, version: string): string {
    return join(this.root, 'pulled', safeSegment(cacheKey), `${safeSegment(version)}.digest`);
  }

  /** Where a verified signature verdict for (digest, trust) is recorded. */
  signaturePath(digest: string, trustFingerprint: string): string | undefined {
    return this.recordPath('signature', digest, trustFingerprint);
  }

  /** Where a verified supply-chain result for (digest, trust) is recorded. */
  supplyChainPath(digest: string, trustFingerprint: string): string | undefined {
    return this.recordPath('supply-chain', digest, trustFingerprint);
  }

  readPulledDigest(cacheKey: string, version: string): string | undefined {
    const text = this.readText(this.pulledDigestPath(cacheKey, version))?.trim();
    return text && DIGEST_RE.test(text) ? text : undefined;
  }

  writePulledDigest(cacheKey: string, version: string, digest: string): void {
    if (!DIGEST_RE.test(digest)) throw new Error(`not a manifest digest: ${digest}`);
    this.writeAtomic(this.pulledDigestPath(cacheKey, version), digest);
  }

  clearPulledDigest(cacheKey: string, version: string): void {
    rmSync(this.pulledDigestPath(cacheKey, version), { force: true });
  }

  readSignature(digest: string, trustFingerprint: string): unknown {
    return this.readJson(this.signaturePath(digest, trustFingerprint));
  }

  writeSignature(digest: string, trustFingerprint: string, record: unknown): void {
    const path = this.signaturePath(digest, trustFingerprint);
    if (path) this.writeAtomic(path, JSON.stringify(record));
  }

  clearSignature(digest: string, trustFingerprint: string): void {
    const path = this.signaturePath(digest, trustFingerprint);
    if (path) rmSync(path, { force: true });
  }

  readSupplyChain(digest: string, trustFingerprint: string): unknown {
    return this.readJson(this.supplyChainPath(digest, trustFingerprint));
  }

  writeSupplyChain(digest: string, trustFingerprint: string, record: unknown): void {
    const path = this.supplyChainPath(digest, trustFingerprint);
    if (path) this.writeAtomic(path, JSON.stringify(record));
  }

  clearSupplyChain(digest: string, trustFingerprint: string): void {
    const path = this.supplyChainPath(digest, trustFingerprint);
    if (path) rmSync(path, { force: true });
  }

  private recordPath(kind: string, digest: string, trustFingerprint: string): string | undefined {
    const d = hexOf(digest);
    const t = hexOf(trustFingerprint);
    return d && t ? join(this.root, kind, d, `${t}.json`) : undefined;
  }

  private readText(path: string | undefined): string | undefined {
    if (!path) return undefined;
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return undefined;
    }
  }

  private readJson(path: string | undefined): unknown {
    const text = this.readText(path);
    if (text === undefined) return undefined;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return undefined;
    }
  }

  private writeAtomic(path: string, text: string): void {
    mkdirSync(join(path, '..'), { recursive: true });
    const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    try {
      writeFileSync(tmp, text, { mode: 0o644 });
      renameSync(tmp, path);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
}
