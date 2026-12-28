/**
 * The adapter store writer (spec 002 foundation, contracts/adapter-store.md §
 * Writer protocol). Slice 03 raises and lowers the withdrawal barrier through
 * it; slice 04 replaces the access sections. One write at a time; every write
 * re-serializes the whole document from the in-memory state and bumps
 * `revision`; a failed write throws and changes nothing.
 *
 * The writer never logs a verifier: it logs `revision`, counts and barred
 * profile ids.
 */

import { getLogger, type Logger } from '../../../lib/logger';
import { parseAdapterStore, serializeAdapterStore } from './adapter-codec';
import {
  MCP_ADAPTER_GROUP_GID,
  MCP_GROUP_DIR_MODE,
  MCP_GROUP_FILE_MODE,
  type McpAdapterStoreV1,
  type McpAdapterStoreWriter,
  type McpFileStore,
  type McpPaths,
} from './types';

type AccessSections = Parameters<McpAdapterStoreWriter['setAccess']>[0];

const EMPTY_SOURCE = { epoch: '0'.repeat(32), revision: 0 };

function emptyStore(): McpAdapterStoreV1 {
  return { version: 1, revision: 0, source: { ...EMPTY_SOURCE }, tokens: [], subjects: [], profiles: [], barred: [] };
}

function copy(store: McpAdapterStoreV1): McpAdapterStoreV1 {
  return structuredClone(store);
}

/**
 * The state and rules both implementations share: the barrier arithmetic and
 * the `barAll` memory. Pure over `McpAdapterStoreV1`.
 */
class StoreState {
  store: McpAdapterStoreV1 = emptyStore();
  /** While set, every profile is barred at this generation (start-up). */
  barAllGeneration: number | undefined;

  /** The state a mutation would produce; nothing is committed until the write lands. */
  draft(mutate: (store: McpAdapterStoreV1, state: { barAllGeneration: number | undefined }) => void): {
    store: McpAdapterStoreV1;
    barAllGeneration: number | undefined;
  } {
    const store = copy(this.store);
    const state = { barAllGeneration: this.barAllGeneration };
    mutate(store, state);
    applyBarAll(store, state.barAllGeneration);
    store.revision += 1;
    return { store, barAllGeneration: state.barAllGeneration };
  }

  commit(draft: { store: McpAdapterStoreV1; barAllGeneration: number | undefined }): void {
    this.store = draft.store;
    this.barAllGeneration = draft.barAllGeneration;
  }

  seed(loaded: McpAdapterStoreV1): void {
    this.store = copy(loaded);
  }
}

function raise(store: McpAdapterStoreV1, profiles: string[], generation: number, now: string): void {
  for (const profile of profiles) {
    const existing = store.barred.find((b) => b.profile === profile);
    if (!existing) store.barred.push({ profile, generation, since: now });
    else if (existing.generation < generation) existing.generation = generation;
  }
}

function applyBarAll(store: McpAdapterStoreV1, generation: number | undefined): void {
  if (generation !== undefined) raise(store, store.profiles, generation, new Date().toISOString());
}

function lower(store: McpAdapterStoreV1, state: { barAllGeneration: number | undefined }, confirmed: number): void {
  store.barred = store.barred.filter((b) => b.generation > confirmed);
  if (state.barAllGeneration !== undefined && state.barAllGeneration <= confirmed) state.barAllGeneration = undefined;
}

const now = (): string => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

export class RealMcpAdapterStoreWriter implements McpAdapterStoreWriter {
  private readonly state = new StoreState();
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly files: McpFileStore,
    private readonly paths: McpPaths,
    private readonly logger: Logger = getLogger().child({ service: 'mcp-adapter-store' }),
  ) {}

  async load(): Promise<McpAdapterStoreV1 | undefined> {
    let text: string | undefined;
    try {
      text = await this.files.read(this.paths.adapterStore);
    } catch (error) {
      this.logger.warn('adapter store unreadable at start-up', {
        reason: error instanceof Error ? error.message : 'read failed',
      });
      return undefined;
    }
    if (text === undefined) return undefined;
    let loaded: McpAdapterStoreV1;
    try {
      loaded = parseAdapterStore(text);
    } catch (error) {
      this.logger.warn('adapter store unparseable at start-up', {
        reason: error instanceof Error ? error.message : 'parse failed',
      });
      return undefined;
    }
    // Seed everything, so the first write after a restart keeps tokens and bars
    // until the owner of each section replaces them.
    this.state.seed(loaded);
    return copy(loaded);
  }

  setAccess(access: AccessSections): Promise<void> {
    return this.write('setAccess', (store) => {
      store.tokens = structuredClone(access.tokens);
      store.subjects = structuredClone(access.subjects);
      store.profiles = [...access.profiles];
      store.source = { ...access.source };
    });
  }

  raiseBarrier(profiles: string[], generation: number): Promise<void> {
    return this.write('raiseBarrier', (store) => raise(store, profiles, generation, now()));
  }

  lowerBarrier(confirmed: number): Promise<void> {
    return this.write('lowerBarrier', (store, state) => lower(store, state, confirmed));
  }

  barAll(generation: number): Promise<void> {
    return this.write('barAll', (_store, state) => {
      state.barAllGeneration = Math.max(state.barAllGeneration ?? generation, generation);
    });
  }

  current(): McpAdapterStoreV1 {
    return copy(this.state.store);
  }

  /** Serialized: each write sees the state the previous one committed. */
  private write(op: string, mutate: Parameters<StoreState['draft']>[0]): Promise<void> {
    const run = async (): Promise<void> => {
      const draft = this.state.draft(mutate);
      const text = serializeAdapterStore(draft.store);
      await this.files.ensureGroupDir(this.paths.adapterDir, MCP_ADAPTER_GROUP_GID, MCP_GROUP_DIR_MODE);
      await this.files.writeGroupFile(this.paths.adapterStore, text, MCP_ADAPTER_GROUP_GID, MCP_GROUP_FILE_MODE);
      this.state.commit(draft);
      this.logger.info('adapter store written', {
        op,
        revision: draft.store.revision,
        tokens: draft.store.tokens.length,
        subjects: draft.store.subjects.length,
        profiles: draft.store.profiles.length,
        barred: draft.store.barred.map((b) => b.profile),
      });
    };
    const result = this.tail.then(run, run);
    this.tail = result.catch(() => undefined);
    return result;
  }
}

/** In-memory writer for tests: the same rules, no files, recorded calls, injectable failure. */
export class MockMcpAdapterStoreWriter implements McpAdapterStoreWriter {
  private readonly state = new StoreState();
  readonly calls: Array<{ method: string; args: unknown[] }> = [];
  /** The next mutating call rejects with this, once, and changes nothing. */
  failNext?: Error;

  constructor(private readonly seeded?: McpAdapterStoreV1) {}

  async load(): Promise<McpAdapterStoreV1 | undefined> {
    this.calls.push({ method: 'load', args: [] });
    if (!this.seeded) return undefined;
    this.state.seed(this.seeded);
    return copy(this.seeded);
  }

  async setAccess(access: AccessSections): Promise<void> {
    await this.apply('setAccess', [access], (store) => {
      store.tokens = structuredClone(access.tokens);
      store.subjects = structuredClone(access.subjects);
      store.profiles = [...access.profiles];
      store.source = { ...access.source };
    });
  }

  raiseBarrier(profiles: string[], generation: number): Promise<void> {
    return this.apply('raiseBarrier', [profiles, generation], (store) => raise(store, profiles, generation, now()));
  }

  lowerBarrier(confirmed: number): Promise<void> {
    return this.apply('lowerBarrier', [confirmed], (store, state) => lower(store, state, confirmed));
  }

  barAll(generation: number): Promise<void> {
    return this.apply('barAll', [generation], (_store, state) => {
      state.barAllGeneration = Math.max(state.barAllGeneration ?? generation, generation);
    });
  }

  current(): McpAdapterStoreV1 {
    return copy(this.state.store);
  }

  private async apply(method: string, args: unknown[], mutate: Parameters<StoreState['draft']>[0]): Promise<void> {
    this.calls.push({ method, args });
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = undefined;
      throw error;
    }
    const draft = this.state.draft(mutate);
    serializeAdapterStore(draft.store); // refuses what the real writer would refuse to write
    this.state.commit(draft);
  }
}
