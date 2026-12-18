/** The readers of `config.json` and `introspection.secret` (contracts/adapter-store.md). */

import { parseAdapterConfig } from '../services/core/mcp/adapter-codec';
import type { McpAdapterConfigV1 } from '../services/core/mcp/types';
import { realWatchedFs, watchFile, type Watched, type WatchedFs } from './watched';

export function configReader(path: string, fs: WatchedFs = realWatchedFs): () => Watched<McpAdapterConfigV1> {
  return watchFile(path, parseAdapterConfig, fs);
}

/** One line; an empty file is a failure. */
export function secretReader(path: string, fs: WatchedFs = realWatchedFs): () => Watched<string> {
  return watchFile(
    path,
    (text) => {
      const secret = text.trim();
      if (!secret) throw new Error('empty');
      return secret;
    },
    fs,
  );
}
