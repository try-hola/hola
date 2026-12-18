/**
 * One structured line per decision (contracts/auth-adapter-extauthz.md § Logging).
 *
 * The line is built from a closed set of fields, so nothing a caller sends can
 * reach it: no token, verifier, secret, `Authorization` value, introspection body
 * or `sub`. The principal is the contract's opaque reference (`token:<id>` or
 * `oauth:<12 hex of sha256(sub)>`).
 */

import { randomBytes } from 'node:crypto';

export interface DecisionLogEntry {
  /** RFC 3339. */
  time: string;
  correlationId: string;
  status: number;
  reason?: string;
  profile?: string;
  principal?: string;
  tokenId?: string;
  via?: string;
  /** The store's `revision` the decision was made against, when a store was readable. */
  revision?: number;
  latencyMs: number;
}

export const newCorrelationId = (): string => randomBytes(8).toString('hex');

/** The JSON line for one decision; only the whitelisted fields, in a fixed order. */
export function decisionLine(e: DecisionLogEntry): string {
  return JSON.stringify({
    time: e.time,
    event: 'decision',
    correlationId: e.correlationId,
    status: e.status,
    reason: e.reason,
    profile: e.profile,
    principal: e.principal,
    tokenId: e.tokenId,
    via: e.via,
    revision: e.revision,
    latencyMs: e.latencyMs,
  });
}

/** A non-decision event (listening, a failed usage write): a fixed `event` name and a reason code. */
export function eventLine(event: string, reason?: string): string {
  return JSON.stringify({ time: new Date().toISOString(), event, reason });
}
