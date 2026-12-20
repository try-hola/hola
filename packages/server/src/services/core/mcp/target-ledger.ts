/**
 * The target-id ledger (spec 002, slice 03, D03-8): `config/mcp/target-ledger.json` records every
 * MCP target id Hola has issued so that an id is never reissued after it was retired, a changed
 * service gets a new id, and an unreadable ledger refuses new consents instead of guessing.
 *
 * Mutators are synchronous (callers sit in synchronous consent-building code); persistence is a
 * serialized queue of atomic `0600` writes. The document holds ids, names and states only.
 */
import { mcpTargetId, type TakenMcpTarget } from '../mcp-identity';
import type { McpFileStore } from './types';

export const MCP_TARGET_LEDGER_UNAVAILABLE = 'MCP_TARGET_LEDGER_UNAVAILABLE';

export type McpLedgerState = 'consented' | 'reserved';
export type McpRetireReason = 'service-changed' | 'endpoint-dropped' | 'deployment-deleted';

const REASONS: readonly McpRetireReason[] = ['service-changed', 'endpoint-dropped', 'deployment-deleted'];
const ID = /^[a-z2-7]{10,12}$/;

export interface McpLedgerEntry {
  deploymentId: string;
  endpointId: string;
  service: string;
  state: McpLedgerState;
}

export interface McpLedgerConsent {
  targetId: string;
  deploymentId: string;
  endpointId: string;
  service: string;
}

export class McpTargetLedgerUnavailableError extends Error {
  readonly code = MCP_TARGET_LEDGER_UNAVAILABLE;
  constructor(reason: string) {
    super(`The MCP target ledger is unavailable (${reason}); new MCP consents are refused until it is readable`);
    this.name = 'McpTargetLedgerUnavailableError';
  }
}

interface LedgerDoc {
  version: 1;
  current: Record<string, McpLedgerEntry>;
  retired: Record<string, { retiredAt: string; reason: McpRetireReason }>;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Parse strictly; throws a short reason on any deviation (never echoes values). */
function parseDoc(text: string): LedgerDoc {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('not valid JSON');
  }
  if (!isObject(raw)) throw new Error('not an object');
  const keys = Object.keys(raw).sort().join(',');
  if (keys !== 'current,retired,version') throw new Error('unexpected document keys');
  if (raw.version !== 1) throw new Error('unsupported version');
  const { current, retired } = raw;
  if (!isObject(current) || !isObject(retired)) throw new Error('malformed sections');
  const out: LedgerDoc = { version: 1, current: {}, retired: {} };
  for (const [id, e] of Object.entries(current)) {
    if (!ID.test(id) || !isObject(e)) throw new Error('malformed current entry');
    const { deploymentId, endpointId, service, state } = e;
    if (typeof deploymentId !== 'string' || typeof endpointId !== 'string' || typeof service !== 'string')
      throw new Error('malformed current entry');
    if (state !== 'consented' && state !== 'reserved') throw new Error('malformed current entry');
    out.current[id] = { deploymentId, endpointId, service, state };
  }
  for (const [id, e] of Object.entries(retired)) {
    if (!ID.test(id) || !isObject(e)) throw new Error('malformed retired entry');
    const { retiredAt, reason } = e;
    if (typeof retiredAt !== 'string' || !REASONS.includes(reason as McpRetireReason))
      throw new Error('malformed retired entry');
    out.retired[id] = { retiredAt, reason: reason as McpRetireReason };
  }
  return out;
}

const sorted = <T>(o: Record<string, T>): Record<string, T> =>
  Object.fromEntries(
    Object.keys(o)
      .sort()
      .map((k) => [k, o[k] as T]),
  );

export class McpTargetLedger {
  private current = new Map<string, McpLedgerEntry>();
  private retiredMap = new Map<string, { retiredAt: string; reason: McpRetireReason }>();
  private unavailable: string | undefined;
  private dirty = false;
  private chain: Promise<void> = Promise.resolve();

  private constructor(
    private readonly files: McpFileStore,
    private readonly path: string,
    private readonly now: () => Date,
  ) {}

  static async load(files: McpFileStore, path: string, now: () => Date = () => new Date()): Promise<McpTargetLedger> {
    const ledger = new McpTargetLedger(files, path, now);
    await ledger.reload();
    return ledger;
  }

  /** A ledger nothing has been read into yet: it refuses new consents until `reload()` has read the file. */
  static unloaded(files: McpFileStore, path: string, now: () => Date = () => new Date()): McpTargetLedger {
    const ledger = new McpTargetLedger(files, path, now);
    ledger.unavailable = 'not loaded yet';
    return ledger;
  }

  get available(): boolean {
    return this.unavailable === undefined;
  }

  get unavailableReason(): string | undefined {
    return this.unavailable;
  }

  /** Re-read the file. Absent → empty and available; unreadable or malformed → unavailable (never reset). */
  async reload(): Promise<void> {
    await this.settled();
    let text: string | undefined;
    try {
      text = await this.files.read(this.path);
    } catch (e) {
      this.unavailable = `unreadable: ${(e as Error).message}`;
      return;
    }
    if (text === undefined) {
      this.current.clear();
      this.retiredMap.clear();
      this.unavailable = undefined;
      return;
    }
    try {
      const doc = parseDoc(text);
      this.current = new Map(Object.entries(doc.current));
      this.retiredMap = new Map(Object.entries(doc.retired));
      this.unavailable = undefined;
    } catch (e) {
      this.unavailable = `malformed: ${(e as Error).message}`;
    }
  }

  assertAvailable(): void {
    if (this.unavailable !== undefined) throw new McpTargetLedgerUnavailableError(this.unavailable);
  }

  retired(): ReadonlySet<string> {
    return new Set(this.retiredMap.keys());
  }

  held(): TakenMcpTarget[] {
    return [...this.current].map(([targetId, e]) => ({
      targetId,
      deploymentId: e.deploymentId,
      endpointId: e.endpointId,
    }));
  }

  idOf(deploymentId: string, endpointId: string): string | undefined {
    for (const [id, e] of this.current) if (e.deploymentId === deploymentId && e.endpointId === endpointId) return id;
    return undefined;
  }

  /** First-start seeding from slice 02 consents; never overwrites or revives anything the ledger already knows. */
  seed(consents: readonly McpLedgerConsent[]): void {
    if (!this.available) return;
    let changed = false;
    for (const c of consents) {
      if (this.current.has(c.targetId) || this.retiredMap.has(c.targetId)) continue;
      if (this.idOf(c.deploymentId, c.endpointId) !== undefined) continue;
      this.current.set(c.targetId, {
        deploymentId: c.deploymentId,
        endpointId: c.endpointId,
        service: c.service,
        state: 'consented',
      });
      changed = true;
    }
    if (changed) this.persist();
  }

  /** The id for a consented endpoint: keep or restore the held one, re-mint on a service change. */
  mint(deploymentId: string, endpointId: string, service: string, taken: Iterable<TakenMcpTarget>): string {
    this.assertAvailable();
    const existing = this.idOf(deploymentId, endpointId);
    if (existing !== undefined) {
      const entry = this.current.get(existing)!;
      if (entry.service === service) {
        if (entry.state !== 'consented') {
          entry.state = 'consented';
          this.persist();
        }
        return existing;
      }
      this.retire(existing, 'service-changed');
    }
    const id = mcpTargetId(deploymentId, endpointId, [...taken, ...this.held()], { service, retired: this.retired() });
    this.current.set(id, { deploymentId, endpointId, service, state: 'consented' });
    this.persist();
    return id;
  }

  /** A consent was revoked: keep the id reserved for the same service, never reissue it to another pair. */
  reserve(deploymentId: string, endpointId: string): void {
    if (!this.available) return;
    const id = this.idOf(deploymentId, endpointId);
    const entry = id === undefined ? undefined : this.current.get(id);
    if (entry && entry.state !== 'reserved') {
      entry.state = 'reserved';
      this.persist();
    }
  }

  retireEndpoint(deploymentId: string, endpointId: string, reason: McpRetireReason): void {
    if (!this.available) return;
    const id = this.idOf(deploymentId, endpointId);
    if (id !== undefined) {
      this.retire(id, reason);
      this.persist();
    }
  }

  retireDeployment(deploymentId: string, reason: McpRetireReason): void {
    if (!this.available) return;
    let changed = false;
    for (const [id, e] of [...this.current]) {
      if (e.deploymentId === deploymentId) {
        this.retire(id, reason);
        changed = true;
      }
    }
    if (changed) this.persist();
  }

  /**
   * Reconcile with the live consents: unbacked entries of a loaded deployment become reserved; entries of a
   * deployment with positive evidence of deletion (`deletedDeploymentIds`) retire. A deployment that is merely
   * absent from `knownDeploymentIds` (its directory could not be listed, or its record did not load) is left
   * exactly as it is (#746): retiring is permanent, and a transient read error must not re-key its targets.
   */
  sync(
    consentsNow: readonly McpLedgerConsent[],
    knownDeploymentIds: ReadonlySet<string>,
    deletedDeploymentIds: ReadonlySet<string>,
  ): void {
    if (!this.available) return;
    const live = new Set(consentsNow.map((c) => c.targetId));
    let changed = false;
    for (const [id, e] of [...this.current]) {
      if (!knownDeploymentIds.has(e.deploymentId)) {
        if (deletedDeploymentIds.has(e.deploymentId)) {
          this.retire(id, 'deployment-deleted');
          changed = true;
        }
      } else if (live.has(id)) {
        if (e.state !== 'consented') {
          e.state = 'consented';
          changed = true;
        }
      } else if (e.state !== 'reserved') {
        e.state = 'reserved';
        changed = true;
      }
    }
    if (changed) this.persist();
  }

  /** The deployments the ledger holds an id for. */
  heldDeploymentIds(): Set<string> {
    return new Set([...this.current.values()].map((e) => e.deploymentId));
  }

  /** Resolves when every queued write has finished (success or failure). */
  async settled(): Promise<void> {
    await this.chain;
  }

  /** Write the current state now; a success clears an earlier write failure. */
  async flush(): Promise<void> {
    this.dirty = true;
    this.enqueue();
    await this.settled();
  }

  private retire(id: string, reason: McpRetireReason): void {
    this.current.delete(id);
    this.retiredMap.set(id, { retiredAt: this.now().toISOString(), reason });
  }

  private persist(): void {
    this.dirty = true;
    this.enqueue();
  }

  private enqueue(): void {
    this.chain = this.chain.then(async () => {
      if (!this.dirty) return;
      const doc: LedgerDoc = {
        version: 1,
        current: sorted(Object.fromEntries(this.current)),
        retired: sorted(Object.fromEntries(this.retiredMap)),
      };
      const text = `${JSON.stringify({ current: doc.current, retired: doc.retired, version: 1 }, null, 2)}\n`;
      this.dirty = false;
      try {
        await this.files.writePrivateFile(this.path, text);
        if (this.unavailable?.startsWith('write failed')) this.unavailable = undefined;
      } catch (e) {
        this.dirty = true;
        this.unavailable = `write failed: ${(e as Error).message}`;
      }
    });
  }
}
