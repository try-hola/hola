/**
 * Verified SBOMs and scan summaries (spec 023), kept under the data directory so
 * an installed app's evidence outlives the bundle cache.
 *
 * Only verified documents are written. Files are written once, atomically, and
 * never replaced; the path includes the trust fingerprint, so a document
 * verified under one trust root is never served under another.
 */

import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { coerceScanSummary, imageKey, SCAN_SUMMARY_SCHEMA_ID, type ScanSummaryView } from '@hola/shared';

export type DocumentScope = { digest: string; trustFingerprint: string };

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export class VerifiedDocumentStore {
  constructor(private root: string) {}

  private dir(scope: DocumentScope): string | undefined {
    const digest = /^sha256:([0-9a-f]{64})$/.exec(scope.digest)?.[1];
    const trust = /^sha256:([0-9a-f]{64})$/.exec(scope.trustFingerprint)?.[1];
    return digest && trust ? join(this.root, digest, trust.slice(0, 16)) : undefined;
  }

  private sbomPath(scope: DocumentScope, ref: string, platform: string): string | undefined {
    const dir = this.dir(scope);
    const key = imageKey(ref);
    return dir && key ? join(dir, 'sbom', `${sha256(`${key}#${platform}`)}.spdx.json`) : undefined;
  }

  private writeOnce(path: string, text: string): void {
    if (existsSync(path)) return;
    mkdirSync(join(path, '..'), { recursive: true });
    const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    try {
      writeFileSync(tmp, text, { mode: 0o644 });
      renameSync(tmp, path);
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  writeSbom(scope: DocumentScope, ref: string, platform: string, json: string): void {
    const path = this.sbomPath(scope, ref, platform);
    if (!path) throw new Error('not a storable image reference');
    this.writeOnce(path, json);
  }

  readSbom(scope: DocumentScope, ref: string, platform: string): string | undefined {
    const path = this.sbomPath(scope, ref, platform);
    if (!path) return undefined;
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return undefined;
    }
  }

  /** Returns the file name, which is derived from the content. */
  writeSummary(scope: DocumentScope, summary: ScanSummaryView): string {
    const dir = this.dir(scope);
    if (!dir) throw new Error('not a storable digest');
    const text = JSON.stringify(summary);
    const name = `scan-summary-${sha256(text).slice(0, 32)}.json`;
    this.writeOnce(join(dir, name), text);
    return name;
  }

  readSummary(scope: DocumentScope, name: string): ScanSummaryView | undefined {
    const dir = this.dir(scope);
    if (!dir || !/^scan-summary-[0-9a-f]{32}\.json$/.test(name)) return undefined;
    try {
      const v = JSON.parse(readFileSync(join(dir, name), 'utf8')) as ScanSummaryView;
      // Re-checked on the way back in, with the envelope fields the stored view omits.
      return coerceScanSummary({
        ...v,
        schema: SCAN_SUMMARY_SCHEMA_ID,
        bundle: { ref: '-', version: '-', digest: scope.digest },
        images: v.images.map((i) => ({ ...i, digest: scope.digest, sbomName: i.ref })),
        gate: { result: 'pass', blocking: [] },
      });
    } catch {
      return undefined;
    }
  }
}
