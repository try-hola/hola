/**
 * The control-plane audit log (spec 002, slice 05, D05-11): `config/mcp/audit.jsonl`, a ring of the
 * newest 2,000 `McpAuditEvent` lines, `0600`, rewritten through temp + rename under one in-process
 * lock. Fields are a CLOSED set; free text never enters: a caller's extra key is dropped, and a
 * value that is not the shape of its field (an id, a short code) is dropped rather than written.
 *
 * An append never throws into the mutation that caused it: a failure is logged and reported as
 * `false`. The adapter-decision view (the adapter container's log) is read elsewhere and is not
 * stored here.
 */
import { newRedactionContext, redactDeep } from '@hola/shared';
import type { McpAuditAction, McpAuditEvent, McpAuditPage, McpDecisionEntry } from '@hola/shared';

import { getLogger } from '../../../lib/logger';
import { McpAccessError } from './access-store';
import type { DockerService } from '../docker';
import type { McpAuditInput, McpAuditLog, McpFileStore, McpPaths } from './types';

export const MCP_AUDIT_MAX_LINES = 2000;

const ACTIONS: ReadonlySet<string> = new Set<McpAuditAction>([
  'provider.enable', 'provider.disable', 'exposure.set', 'reconcile.request', 'gateway.apply',
  'profile.create', 'profile.rename', 'profile.grants', 'profile.delete',
  'binding.create', 'binding.delete',
  'token.create', 'token.rotate', 'token.revoke',
  'restore.quarantine',
  'grant.mcp-consent', 'grant.mcp-revoke', 'grant.mcp-disable',
  'params.reconsent', 'tools.list',
]);
const OUTCOMES: ReadonlySet<string> = new Set(['ok', 'refused', 'failed', 'confirmed', 'validate-failed', 'apply-unconfirmed', 'stopped-fail-closed']);

/** `by` is a principal's name as grant history records it: one printable line, bounded. */
const BY = /^[^\p{Cc}]{1,128}$/u;
/** Profile id, token id, `oauth:<12 hex>`, `<deploymentId>/<endpointId>`, `all`. */
const TARGET = /^[A-Za-z0-9_.:/-]{1,160}$/;
/** A closed code: kebab or dotted lower-case words. */
const REASON = /^[a-z0-9][a-z0-9._:-]{0,63}$/;

const SECRET_SHAPE = /hola_mcp_|hola%5fmcp/i;

const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1_000_000;

/** Build the closed record, or `undefined` when the action is not one of the known ones. */
export function closeAuditEvent(input: unknown, at: string): McpAuditEvent | undefined {
  if (typeof input !== 'object' || input === null) return undefined;
  const e = input as Record<string, unknown>;
  if (typeof e.action !== 'string' || !ACTIONS.has(e.action)) return undefined;
  const out: McpAuditEvent = { at, action: e.action as McpAuditAction };
  if (typeof e.by === 'string' && BY.test(e.by) && !SECRET_SHAPE.test(e.by)) out.by = e.by;
  if (typeof e.target === 'string' && TARGET.test(e.target) && !SECRET_SHAPE.test(e.target)) out.target = e.target;
  if (typeof e.outcome === 'string' && OUTCOMES.has(e.outcome)) out.outcome = e.outcome as McpAuditEvent['outcome'];
  if (typeof e.reason === 'string' && REASON.test(e.reason)) out.reason = e.reason;
  if (count(e.generation)) out.generation = e.generation;
  if (typeof e.counts === 'object' && e.counts !== null) {
    const c = e.counts as Record<string, unknown>;
    const counts: NonNullable<McpAuditEvent['counts']> = {};
    if (count(c.targets)) counts.targets = c.targets;
    if (count(c.tools)) counts.tools = c.tools;
    if (Object.keys(counts).length > 0) out.counts = counts;
  }
  return out;
}

/** One stored line back into an event, closed again; `undefined` for a line of another shape. */
function readLine(line: string): McpAuditEvent | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return undefined;
  }
  const at = (raw as { at?: unknown } | null)?.at;
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) return undefined;
  return closeAuditEvent(raw, at);
}

const unavailable = (): McpAccessError =>
  new McpAccessError('MCP_AUDIT_UNAVAILABLE', 'The MCP audit log cannot be read.', 503, undefined, { action: 'See the mcp-provider check of `hola doctor`' });

function pageOf(events: McpAuditEvent[], query: { before?: string; limit: number }): { events: McpAuditEvent[]; truncated: boolean } {
  const newestFirst = events.slice().reverse();
  const cutoff = query.before === undefined ? undefined : Date.parse(query.before);
  const eligible = cutoff === undefined || Number.isNaN(cutoff) ? newestFirst : newestFirst.filter((e) => Date.parse(e.at) < cutoff);
  return { events: eligible.slice(0, query.limit), truncated: eligible.length > query.limit };
}

export class RealMcpAuditLog implements McpAuditLog {
  private readonly log = getLogger().child({ service: 'mcp-audit' });
  private serial: Promise<unknown> = Promise.resolve();
  private readonly now: () => Date;

  constructor(
    private readonly files: McpFileStore,
    private readonly paths: McpPaths,
    options: { now?: () => Date } = {},
  ) {
    this.now = options.now ?? (() => new Date());
  }

  append(event: McpAuditInput): Promise<boolean> {
    const run = this.serial.then(() => this.write(event));
    this.serial = run;
    return run;
  }

  private async write(input: McpAuditInput): Promise<boolean> {
    const closed = closeAuditEvent(input, this.now().toISOString());
    if (!closed) return false;
    try {
      const text = await this.files.read(this.paths.audit);
      const kept = (text ?? '').split('\n').filter((l) => l.trim().length > 0);
      kept.push(JSON.stringify(closed));
      const trimmed = kept.slice(-MCP_AUDIT_MAX_LINES);
      await this.files.writePrivateFile(this.paths.audit, `${trimmed.join('\n')}\n`);
      return true;
    } catch (error) {
      this.log.warn('Could not append to the MCP audit log', { action: closed.action, error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }

  async page(query: { before?: string; limit: number }): Promise<{ events: McpAuditEvent[]; truncated: boolean }> {
    await this.serial.catch(() => undefined);
    let text: string | undefined;
    try {
      text = await this.files.read(this.paths.audit);
    } catch {
      throw unavailable();
    }
    const events = (text ?? '').split('\n').map(readLine).filter((e): e is McpAuditEvent => e !== undefined);
    return pageOf(events, query);
  }
}

/** The same closed-field rule over memory. */
export class MockMcpAuditLog implements McpAuditLog {
  readonly events: McpAuditEvent[] = [];
  private tick = 0;

  async append(event: McpAuditInput): Promise<boolean> {
    const closed = closeAuditEvent(event, new Date(Date.UTC(2026, 0, 1) + this.tick++).toISOString());
    if (!closed) return false;
    this.events.push(closed);
    return true;
  }

  async page(query: { before?: string; limit: number }): Promise<{ events: McpAuditEvent[]; truncated: boolean }> {
    return pageOf(this.events, query);
  }
}

// ---------------------------------------------------------------------------
// The adapter's decision lines (D05-11)
// ---------------------------------------------------------------------------

const DECISION_TAIL = 500;
const CORRELATION = /^[0-9a-f]{8,32}$/;
const REASON_CODE = /^[a-z0-9][a-z0-9._:-]{0,63}$/;
const PRINCIPAL = /^(?:token:[a-z2-7]{12}|oauth:[0-9a-f]{12})$/;
const TOKEN_ID = /^[a-z2-7]{12}$/;
const SHORT_LABEL = /^[A-Za-z0-9._:-]{1,64}$/;

/** One decision line reduced to the whitelisted fields; `undefined` when it is not a readable decision. */
function decisionOf(message: string): McpDecisionEntry | undefined | 'other' {
  let raw: unknown;
  try {
    raw = JSON.parse(message);
  } catch {
    return undefined;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (r.event !== 'decision') return 'other';
  if (typeof r.time !== 'string' || Number.isNaN(Date.parse(r.time))) return undefined;
  if (typeof r.correlationId !== 'string' || !CORRELATION.test(r.correlationId)) return undefined;
  if (typeof r.status !== 'number' || !Number.isInteger(r.status) || r.status < 100 || r.status > 599) return undefined;
  if (typeof r.latencyMs !== 'number' || !Number.isFinite(r.latencyMs) || r.latencyMs < 0 || r.latencyMs > 3_600_000) return undefined;
  const entry: McpDecisionEntry = { time: r.time, correlationId: r.correlationId, status: r.status, latencyMs: r.latencyMs };
  if (typeof r.reason === 'string' && REASON_CODE.test(r.reason)) entry.reason = r.reason;
  if (typeof r.profile === 'string' && SHORT_LABEL.test(r.profile) && !SECRET_SHAPE.test(r.profile)) entry.profile = r.profile;
  if (typeof r.principal === 'string' && PRINCIPAL.test(r.principal)) entry.principal = r.principal;
  if (typeof r.tokenId === 'string' && TOKEN_ID.test(r.tokenId)) entry.tokenId = r.tokenId;
  if (typeof r.via === 'string' && SHORT_LABEL.test(r.via) && !SECRET_SHAPE.test(r.via)) entry.via = r.via;
  if (typeof r.revision === 'number' && Number.isInteger(r.revision) && r.revision >= 0) entry.revision = r.revision;
  return entry;
}

/**
 * The adapter's recent decisions, newest first, from its container log (the adapter keeps no file). Only the
 * whitelisted fields of lines that are decisions are read; the result is redacted once more on the way out.
 * An absent container and a Docker that cannot answer are reported as such, never as an empty healthy page.
 */
export async function readDecisionPage(
  docker: Pick<DockerService, 'containerRunState' | 'getContainerLogs'>,
  container: string,
  query: { before?: string; limit: number },
): Promise<Extract<McpAuditPage, { source: 'decisions' }>> {
  const empty = (adapter: 'absent' | 'unreadable'): Extract<McpAuditPage, { source: 'decisions' }> => ({ source: 'decisions', entries: [], truncated: false, adapter, dropped: 0 });
  let state: 'running' | 'stopped' | 'absent';
  try {
    state = await docker.containerRunState(container);
  } catch {
    return empty('unreadable');
  }
  if (state === 'absent') return empty('absent');

  let logs;
  try {
    logs = await docker.getContainerLogs(container, undefined, DECISION_TAIL);
  } catch {
    return empty('unreadable');
  }
  let dropped = 0;
  const entries: McpDecisionEntry[] = [];
  for (const line of logs.entries) {
    const decision = decisionOf(line.message);
    if (decision === 'other') continue;
    if (!decision) {
      dropped += 1;
      continue;
    }
    entries.push(decision);
  }
  const cutoff = query.before === undefined ? undefined : Date.parse(query.before);
  const newestFirst = entries.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  const eligible = cutoff === undefined || Number.isNaN(cutoff) ? newestFirst : newestFirst.filter((e) => Date.parse(e.time) < cutoff);
  const page = eligible.slice(0, query.limit);
  return {
    source: 'decisions',
    entries: redactDeep(page, newRedactionContext()),
    // More decisions than the page holds, or the tail window itself was full.
    truncated: eligible.length > query.limit || logs.hasMore,
    adapter: 'read',
    dropped,
  };
}
