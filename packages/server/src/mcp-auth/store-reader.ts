/** The reader of `store.json` (contracts/adapter-store.md § Adapter read rules). */

import { parseAdapterStore } from '../services/core/mcp/adapter-codec';
import { indexStore, type StoreView } from './view';
import { realWatchedFs, watchFile, type Watched, type WatchedFs } from './watched';

/** Any failure is a failure on every request until a valid file is in place; no last-good reuse. */
export function storeReader(path: string, fs: WatchedFs = realWatchedFs): () => Watched<StoreView> {
  return watchFile(path, (text) => indexStore(parseAdapterStore(text)), fs);
}
