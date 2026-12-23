import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { coerceScanSummary } from '@hola/shared';
import { VerifiedDocumentStore } from '../../services/core/supply-chain-store';
import { hexDigest, scanSummary } from '../bundles/fixtures/supply-chain';

// Spec 024 (amendment A2): a verified summary read back from the data directory
// keeps the KEV record and the not-affected justifications, so a deployment's
// rule 3 notice and a rollback's warning see what install time saw.
describe('VerifiedDocumentStore keeps amendment A2 fields', () => {
  test('kev and notAffected survive the round trip', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hola-024-store-'));
    try {
      const digest = hexDigest('c');
      const view = coerceScanSummary(
        scanSummary(digest, {
          waivers: [
            {
              id: 'CVE-2026-0002',
              repository: 'ghcr.io/example/app',
              expires: '2027-01-21',
              notAffected: 'component_not_present',
            },
          ],
          kev: { catalogVersion: '2026.12.22', dateReleased: '2026-12-22', sha256: 'b'.repeat(64), exploited: [] },
        }),
      )!;
      const store = new VerifiedDocumentStore(dir);
      const scope = { digest, trustFingerprint: hexDigest('f') };
      const name = store.writeSummary(scope, view);
      expect(store.readSummary(scope, name)).toEqual(view);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
