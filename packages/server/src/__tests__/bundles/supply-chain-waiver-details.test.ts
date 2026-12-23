/**
 * Spec 023 contract amendment A1: a scan summary whose applied waivers carry the
 * reviewed reason and tracking issue verifies under the official `required`
 * policy exactly as one without them, survives the persisted-verification round
 * trip, and a malformed one is refused like any other malformed summary.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { parseSignaturePolicy } from '../../config/catalog';
import { RealBundleService, resolveSignatureSettings, type CommandRunner } from '../../services/core/bundles';
import { BundleError } from '../../middleware/error-mapping';
import {
  COMPOSE,
  hexDigest,
  parseAttestationCommand,
  sbomLines,
  scanLines,
  scanSummary,
} from './fixtures/supply-chain';

const DIGEST = hexDigest('b');
const REF = 'ghcr.io/try-hola/actual:1.0.0';
const PULL = { appId: 'actual', version: '1.0.0', ociRef: REF, source: 'hola' };
const REASON = 'Present in the pinned image when the publish gate was introduced.';
const ISSUE = 'https://github.com/try-hola/apps/issues/281';
const WAIVER = { id: 'CVE-2026-0002', repository: 'ghcr.io/example/app', expires: '2027-01-21' };

const dirs: string[] = [];
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});
async function temp() {
  const d = await mkdtemp(join(tmpdir(), 'hola-sc-wvr-'));
  dirs.push(d);
  return d;
}

function runner(waivers: unknown[]): CommandRunner {
  return async (cmd) => {
    if (cmd.includes('oras resolve')) return { stdout: DIGEST + '\n', stderr: '' };
    if (cmd.startsWith('oras pull')) {
      const out = cmd.match(/-o (\S+)/)![1]!;
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'compose.yaml'), COMPOSE);
      writeFileSync(join(out, 'manifest.json'), '{}');
      return { stdout: '', stderr: '' };
    }
    if (cmd.includes('cosign verify-attestation')) {
      const { kind, outFile } = parseAttestationCommand(cmd);
      writeFileSync(outFile, kind === 'sbom' ? sbomLines(DIGEST) : scanLines(DIGEST, scanSummary(DIGEST, { waivers })));
      return { stdout: '', stderr: '' };
    }
    return { stdout: '[{"critical":{}}]', stderr: '' };
  };
}

async function service(waivers: unknown[], dirs?: { cache: string; store: string }) {
  const parsed = parseSignaturePolicy('required');
  const settings = resolveSignatureSettings({
    signaturePolicy: parsed.policy,
    signaturePolicySource: parsed.source,
    signaturePolicyConfigError: parsed.configError,
    signatureTrust: {},
  });
  const { cache, store } = dirs ?? { cache: await temp(), store: await temp() };
  return new RealBundleService(cache, runner(waivers), settings, store);
}

describe('waiver reason and issue under the official required policy', () => {
  test('a summary without them still verifies, unchanged', async () => {
    const record = (await (await service([WAIVER])).ensurePulled(PULL)).supplyChain!;
    expect(record.scan.status).toBe('verified');
    expect(record.summary!.waivers).toEqual([WAIVER]);
  });

  test('a summary with them verifies, keeps them, and keeps them through the persisted verification', async () => {
    const store = { cache: await temp(), store: await temp() };
    const detailed = { ...WAIVER, reason: REASON, issue: ISSUE };
    const first = (await (await service([detailed], store)).ensurePulled(PULL)).supplyChain!;
    expect(first.scan.status).toBe('verified');
    expect(first.summary!.waivers).toEqual([detailed]);

    const again = (await (await service([detailed], store)).ensurePulled(PULL)).supplyChain!;
    expect(again.fromCache).toBe(true);
    expect(again.summary!.waivers).toEqual([detailed]);
  });

  test.each([
    ['an over-long reason', { reason: 'x'.repeat(501) }],
    ['a non-string reason', { reason: 7 }],
    ['an issue outside try-hola', { issue: 'https://github.com/elsewhere/apps/issues/1' }],
  ])('%s refuses the bundle as a malformed scan summary', async (_label, over) => {
    const err = (await (await service([{ ...WAIVER, ...over }])).ensurePulled(PULL).catch((e) => e)) as BundleError;
    expect(err).toBeInstanceOf(BundleError);
    expect(err.code).toBe('SUPPLY_CHAIN_VERIFICATION_FAILED');
    expect(err.message).toContain('scan is unsigned');
    expect((err.details as { scan: { reason: string } }).scan.reason).toContain('malformed scan summary');
  });
});
