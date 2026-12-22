/**
 * Slice 05's part of the runtime: the tool-observation store and the operator's tool listing (D05-6, D05-7).
 * Built beside the gateway and access slots; nothing here starts anything.
 */
import { RealMcpToolListing, gatewayEndpointResolver } from './tool-listing';
import { RealMcpToolObservations } from './tool-observations';
import { MCP_TOKEN, type McpRuntime, type McpRuntimeDeps } from './types';

/** A label for the profile a pasted credential belongs to: a Hola token's own id, or a JWT's bound user. */
async function profileOf(rt: McpRuntime, credential: string): Promise<string | undefined> {
  const token = MCP_TOKEN.exec(credential);
  if (token) return (await rt.access.listTokens()).find((t) => t.id === token[1])?.profile;
  const payload = credential.split('.')[1];
  if (!payload) return undefined;
  const sub = (JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { sub?: unknown }).sub;
  if (typeof sub !== 'string' || sub.length === 0 || sub.length > 256) return undefined;
  return (await rt.access.listBindings()).find((b) => b.userUuid === sub)?.profile;
}

/** The target ids a profile holds all tools on: where its listing is a full view (D05-7). */
export async function allToolsTargetsOf(rt: Pick<McpRuntime, 'access'>, profile: string): Promise<ReadonlySet<string>> {
  const grants = (await rt.access.listProfiles()).find((p) => p.id === profile)?.grants ?? [];
  return new Set(grants.filter((g) => g.tools.kind === 'all').map((g) => g.targetId));
}

/** The exact tool names a profile holds per target (`tools` grants): what its listing must see if the app still offers them (#763). */
export async function grantedToolsOf(
  rt: Pick<McpRuntime, 'access'>,
  profile: string,
): Promise<ReadonlyMap<string, readonly string[]>> {
  const grants = (await rt.access.listProfiles()).find((p) => p.id === profile)?.grants ?? [];
  const out = new Map<string, string[]>();
  for (const g of grants) {
    if (g.tools.kind !== 'tools') continue;
    out.set(g.targetId, [...(out.get(g.targetId) ?? []), ...g.tools.names]);
  }
  return out;
}

export function buildListingParts(rt: McpRuntime, deps: McpRuntimeDeps): void {
  const env = deps.env ?? process.env;
  const observations = new RealMcpToolObservations(rt.files, rt.paths);
  rt.observations = observations;
  rt.toolListing = new RealMcpToolListing({
    endpoint: gatewayEndpointResolver(deps.docker, env.HOLA_MCP_GATEWAY_CONTAINER?.trim() || 'hola-mcp-gateway'),
    observations,
    profileOf: (credential) => profileOf(rt, credential).catch(() => undefined),
    allToolsTargetsOf: (profile) => allToolsTargetsOf(rt, profile),
    grantedToolsOf: (profile) => grantedToolsOf(rt, profile),
    generation: () => rt.gateway.status().desiredGeneration,
  });
}
