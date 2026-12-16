import { createHash } from 'node:crypto';

import { canonicalJson } from '../trusted-root/compare';
import type { CandidateFreeze } from './types';

/**
 * The identity of a candidate: the record without its own `fingerprint` and `verification`
 * (data-model.md section 2). Every named ref is part of it, bundle digests included: a bundle
 * tag is mutable, so the digest is what names the artifact that evidence was produced against.
 * Re-verifying refs therefore never changes the fingerprint (`verification` is a lookup result),
 * while pinning or changing any ref, a digest included, does (research R3).
 */
export function identityOf(record: CandidateFreeze): unknown {
  const rest: Record<string, unknown> = { ...record };
  delete rest.fingerprint;
  delete rest.verification;
  return rest;
}

export function canonicalFingerprint(record: CandidateFreeze): string {
  return createHash('sha256').update(canonicalJson(identityOf(record))).digest('hex');
}
