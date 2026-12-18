import { MCP_TOKEN } from '../../services/core/mcp/types';

/**
 * The secret half of a `hola_mcp_<id>_<secret>` token. The secret is base64url and may itself
 * contain `_`, so it is taken with the production pattern, never by splitting on `_`.
 */
export function tokenSecret(token: string): string {
  const m = MCP_TOKEN.exec(token);
  if (!m) throw new Error('not a Hola MCP token');
  return m[2]!;
}
