/**
 * The adapter's in-memory view of `store.json`, indexed once per re-read so a
 * decision is a few map lookups (contracts/adapter-store.md). Pure.
 */

import type { McpAdapterStoreV1, McpStoreToken } from '../services/core/mcp/types';

export interface StoreView {
  store: McpAdapterStoreV1;
  tokens: Map<string, McpStoreToken>;
  /** `sha256:<hex of sub>` → profile id. */
  subjects: Map<string, string>;
  profiles: Set<string>;
  barred: Set<string>;
}

export function indexStore(store: McpAdapterStoreV1): StoreView {
  return {
    store,
    tokens: new Map(store.tokens.map((t) => [t.id, t])),
    subjects: new Map(store.subjects.map((s) => [s.subject, s.profile])),
    profiles: new Set(store.profiles),
    barred: new Set(store.barred.map((b) => b.profile)),
  };
}
