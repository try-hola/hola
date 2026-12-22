/**
 * The tool observations (spec 002, slice 05, D05-7; data-model.md § 17): what the operator's latest listing
 * saw per target, and the snapshot an all-tools acknowledgement takes as its review baseline.
 *
 * `config/mcp/tool-observations.json`, `0600`, written through temp + rename. Names only: no credential, no
 * subject and no tool schema ever reaches this file. An observation informs the operator; it never edits a
 * grant, so an exact tool list changes only by an operator's own grant.
 */
import type { McpToolCoverage, McpToolObservations } from '@hola/shared';

import { getLogger } from '../../../lib/logger';
import type { McpFileStore, McpObservationStore, McpObservedTarget, McpPaths, McpToolSummary } from './types';

const TARGET_ID = /^[a-z2-7]{10,12}$/;
const PROFILE_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const NAME_MAX = 128;
export const MCP_OBSERVED_NAMES_PER_TARGET = 2000;
export const MCP_OBSERVED_TARGETS = 200;
/** The longest public tool name the platform considers safe (FR-055). */
export const MCP_PUBLIC_NAME_LIMIT = 64;

interface ReviewRecord {
  names: string[];
  acknowledgedAt: string;
  acknowledgedBy?: string;
}

interface State {
  targets: Map<string, McpObservedTarget>;
  reviews: Map<string, Map<string, ReviewRecord>>;
}

const emptyState = (): State => ({ targets: new Map(), reviews: new Map() });

function cloneState(s: State): State {
  return {
    targets: new Map([...s.targets].map(([id, t]) => [id, { ...t, names: [...t.names] }])),
    reviews: new Map(
      [...s.reviews].map(([p, m]) => [p, new Map([...m].map(([id, r]) => [id, { ...r, names: [...r.names] }]))]),
    ),
  };
}

const cleanNames = (names: readonly unknown[]): string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const n of names) {
    if (typeof n !== 'string' || n.length === 0 || n.length > NAME_MAX || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
    if (out.length >= MCP_OBSERVED_NAMES_PER_TARGET) break;
  }
  return out;
};

abstract class ObservationBase implements McpObservationStore {
  protected state: State = emptyState();
  private serial: Promise<unknown> = Promise.resolve();

  abstract load(): Promise<void>;
  /** Persist `next`; throws when it cannot be written. The in-memory state is replaced only afterwards. */
  protected abstract persist(next: State): Promise<void>;

  /**
   * One change at a time, each built from the state the previous one left: a retire from the gateway's
   * change callback can overlap an operator's listing or acknowledgement, and a change built from a stale
   * copy would drop the other's write. `build` answers `undefined` when there is nothing to write.
   */
  private change(build: (current: State) => State | undefined): Promise<void> {
    const run = this.serial.then(async () => {
      const next = build(this.state);
      if (!next) return;
      await this.persist(next);
      this.state = next;
    });
    this.serial = run.catch(() => undefined);
    return run;
  }

  record(listing: {
    generation: number;
    profile?: string;
    observedAt: string;
    targets: { targetId: string; names: string[]; complete?: boolean; granted?: string[] }[];
  }): Promise<void> {
    return this.change((current) => {
      const next = cloneState(current);
      for (const t of listing.targets) {
        if (!TARGET_ID.test(t.targetId)) continue;
        const prior = next.targets.get(t.targetId);
        // A listing sees what its credential's profile may call. Only a complete view (a profile holding all
        // tools on the target, not truncated) replaces the names; a narrower one adds what it saw, so an
        // exact-tools listing cannot hide a tool an all-tools review must show.
        const replace = t.complete === true || !prior;
        const profile = replace
          ? listing.profile && PROFILE_ID.test(listing.profile)
            ? listing.profile
            : undefined
          : prior.profile;
        // #763: a narrower view still knows about the names its profile holds by exact grant. Such a name it did
        // not see is gone from the app (the profile would have been shown it), so it leaves the picker. Nothing
        // outside the grant is touched, so no tool another view saw can be hidden by this one.
        const seen = new Set(t.names);
        const gone = new Set((t.granted ?? []).filter((n) => !seen.has(n)));
        next.targets.set(t.targetId, {
          names: cleanNames(replace ? t.names : [...prior.names.filter((n) => !gone.has(n)), ...t.names]),
          observedAt: listing.observedAt,
          ...(profile ? { profile } : {}),
          generation: listing.generation,
        });
      }
      // Bounded: the oldest observations go first.
      if (next.targets.size > MCP_OBSERVED_TARGETS) {
        const oldest = [...next.targets].sort((a, b) => (a[1].observedAt < b[1].observedAt ? -1 : 1));
        for (const [id] of oldest.slice(0, next.targets.size - MCP_OBSERVED_TARGETS)) next.targets.delete(id);
      }
      return next;
    });
  }

  acknowledge(
    profile: string,
    entries: { targetId: string; acknowledgedAt: string; acknowledgedBy?: string }[],
  ): Promise<void> {
    if (entries.length === 0 || !PROFILE_ID.test(profile)) return Promise.resolve();
    return this.change((current) => {
      const next = cloneState(current);
      const forProfile = next.reviews.get(profile) ?? new Map<string, ReviewRecord>();
      for (const e of entries) {
        if (!TARGET_ID.test(e.targetId)) continue;
        forProfile.set(e.targetId, {
          names: [...(next.targets.get(e.targetId)?.names ?? [])],
          acknowledgedAt: e.acknowledgedAt,
          ...(e.acknowledgedBy ? { acknowledgedBy: e.acknowledgedBy } : {}),
        });
      }
      next.reviews.set(profile, forProfile);
      return next;
    });
  }

  forget(profile: string, keepTargetIds?: ReadonlySet<string>): Promise<void> {
    return this.change((current) => {
      const reviews = current.reviews.get(profile);
      if (!reviews || ![...reviews.keys()].some((id) => !keepTargetIds?.has(id))) return undefined;
      const next = cloneState(current);
      const m = next.reviews.get(profile)!;
      for (const id of [...m.keys()]) if (!keepTargetIds?.has(id)) m.delete(id);
      if (m.size === 0) next.reviews.delete(profile);
      return next;
    });
  }

  retire(liveTargetIds: ReadonlySet<string>): Promise<void> {
    return this.change((current) => {
      const staleTargets = [...current.targets.keys()].filter((id) => !liveTargetIds.has(id));
      const staleReviews = [...current.reviews.values()].some((m) =>
        [...m.keys()].some((id) => !liveTargetIds.has(id)),
      );
      if (staleTargets.length === 0 && !staleReviews) return undefined;
      const next = cloneState(current);
      for (const id of staleTargets) next.targets.delete(id);
      for (const [profile, m] of next.reviews) {
        for (const id of [...m.keys()]) if (!liveTargetIds.has(id)) m.delete(id);
        if (m.size === 0) next.reviews.delete(profile);
      }
      return next;
    });
  }

  observations(): McpToolObservations {
    const targets = [...this.state.targets]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([targetId, t]) => ({
        targetId,
        names: [...t.names],
        observedAt: t.observedAt,
        ...(t.profile ? { profile: t.profile } : {}),
        generation: t.generation,
      }));
    const reviews: McpToolObservations['reviews'] = [];
    for (const [profile, m] of [...this.state.reviews].sort(([a], [b]) => (a < b ? -1 : 1))) {
      for (const [targetId, r] of [...m].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const known = new Set(r.names);
        const added = (this.state.targets.get(targetId)?.names ?? []).filter((n) => !known.has(n));
        reviews.push({
          profile,
          targetId,
          acknowledgedAt: r.acknowledgedAt,
          ...(r.acknowledgedBy ? { acknowledgedBy: r.acknowledgedBy } : {}),
          added,
        });
      }
    }
    return { targets, reviews };
  }

  summary(activeTargetIds: string[], generation?: number): McpToolSummary {
    const perTarget: McpToolSummary['perTarget'] = {};
    let listed = 0;
    let longNames = 0;
    let lastListingAt: string | undefined;
    for (const id of activeTargetIds) {
      const t = this.state.targets.get(id);
      if (!t) continue;
      const isListed = generation === undefined || t.generation >= generation;
      const long = t.names.filter((n) => id.length + 1 + n.length > MCP_PUBLIC_NAME_LIMIT).length;
      perTarget[id] = { count: t.names.length, longNames: long, listed: isListed, observedAt: t.observedAt };
      if (isListed) listed += 1;
      longNames += long;
      if (!lastListingAt || t.observedAt > lastListingAt) lastListingAt = t.observedAt;
    }
    const observed: McpToolCoverage =
      listed === 0 ? 'not-observed' : listed === activeTargetIds.length ? 'complete' : 'partial';
    const active = new Set(activeTargetIds);
    const reviewsPending = this.observations().reviews.filter(
      (r) => active.has(r.targetId) && r.added.length > 0,
    ).length;
    return { observed, ...(lastListingAt ? { lastListingAt } : {}), longNames, reviewsPending, perTarget };
  }
}

interface FileShape {
  version: 1;
  targets: Record<string, McpObservedTarget>;
  reviews: Record<string, Record<string, ReviewRecord>>;
}

const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((n) => typeof n === 'string');

/** Strict: a file that is not exactly this shape reads as no observations, never as a partial one. */
function parseFile(source: string): State | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return undefined;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const f = raw as Partial<FileShape>;
  if (
    f.version !== 1 ||
    typeof f.targets !== 'object' ||
    f.targets === null ||
    typeof f.reviews !== 'object' ||
    f.reviews === null
  )
    return undefined;
  const state = emptyState();
  for (const [id, t] of Object.entries(f.targets)) {
    if (
      !TARGET_ID.test(id) ||
      typeof t !== 'object' ||
      t === null ||
      !isStringList(t.names) ||
      typeof t.observedAt !== 'string' ||
      typeof t.generation !== 'number'
    )
      return undefined;
    state.targets.set(id, {
      names: cleanNames(t.names),
      observedAt: t.observedAt,
      ...(typeof t.profile === 'string' && PROFILE_ID.test(t.profile) ? { profile: t.profile } : {}),
      generation: t.generation,
    });
  }
  for (const [profile, m] of Object.entries(f.reviews)) {
    if (!PROFILE_ID.test(profile) || typeof m !== 'object' || m === null) return undefined;
    const reviews = new Map<string, ReviewRecord>();
    for (const [id, r] of Object.entries(m)) {
      if (
        !TARGET_ID.test(id) ||
        typeof r !== 'object' ||
        r === null ||
        !isStringList(r.names) ||
        typeof r.acknowledgedAt !== 'string'
      )
        return undefined;
      reviews.set(id, {
        names: cleanNames(r.names),
        acknowledgedAt: r.acknowledgedAt,
        ...(typeof r.acknowledgedBy === 'string' ? { acknowledgedBy: r.acknowledgedBy } : {}),
      });
    }
    state.reviews.set(profile, reviews);
  }
  return state;
}

function serialize(s: State): string {
  const out: FileShape = { version: 1, targets: {}, reviews: {} };
  for (const [id, t] of [...s.targets].sort(([a], [b]) => (a < b ? -1 : 1))) out.targets[id] = t;
  for (const [profile, m] of [...s.reviews].sort(([a], [b]) => (a < b ? -1 : 1)))
    out.reviews[profile] = Object.fromEntries([...m].sort(([a], [b]) => (a < b ? -1 : 1)));
  return `${JSON.stringify(out, null, 2)}\n`;
}

export class RealMcpToolObservations extends ObservationBase {
  private readonly log = getLogger().child({ service: 'mcp-tool-observations' });

  constructor(
    private readonly files: McpFileStore,
    private readonly paths: McpPaths,
  ) {
    super();
  }

  async load(): Promise<void> {
    try {
      const text = await this.files.read(this.paths.toolObservations);
      if (text === undefined) return;
      const parsed = parseFile(text);
      if (parsed) this.state = parsed;
      else this.log.warn('The MCP tool observations file is not readable; it is treated as empty');
    } catch (error) {
      this.log.warn('Could not read the MCP tool observations file', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  protected async persist(next: State): Promise<void> {
    await this.files.writePrivateFile(this.paths.toolObservations, serialize(next));
  }
}

export class MockMcpToolObservations extends ObservationBase {
  async load(): Promise<void> {}
  protected async persist(): Promise<void> {}
}
