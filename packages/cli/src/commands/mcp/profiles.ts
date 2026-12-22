import { MCP_TOOL_NAME_PATTERN, type McpProfile, type McpProfileGrant, type McpToolScope } from '@hola/shared';

import { confirmDestructive, emit, McpCliError, requireArg, table, usage, type McpContext } from './shared';

/** The shared tool-name grammar the server enforces, checked here so a bad name never leaves the machine. */
export const TOOL_NAME: RegExp = MCP_TOOL_NAME_PATTERN;

const idOf = (grant: { deploymentId: string; endpointId: string }): string =>
  `${grant.deploymentId}/${grant.endpointId}`;

function describeScope(scope: McpToolScope): string {
  return scope.kind === 'all'
    ? `ALL tools (acknowledged ${scope.acknowledgedAt}${scope.acknowledgedBy ? ` by ${scope.acknowledgedBy}` : ''})`
    : scope.names.length
      ? scope.names.join(', ')
      : 'no tools';
}

export function describeProfile(p: McpProfile): string[] {
  const lines = [`${p.id}  ${p.name}  (${p.grants.length} grants, ${p.tokenCount} tokens, ${p.bindingCount} bindings)`];
  for (const g of p.grants)
    lines.push(`  ${idOf(g)}${g.state === 'stale' ? ' [stale]' : ''}: ${describeScope(g.tools)}`);
  return lines;
}

export async function runProfileList(ctx: McpContext): Promise<void> {
  const profiles = await ctx.sdk.mcp.profiles.list();
  emit(ctx, profiles, () => {
    if (profiles.length === 0)
      return ['No connection profiles. Create one with: hola mcp profile create <id> --name <name>'];
    return [
      ...table([
        ['ID', 'NAME', 'GRANTS', 'TOKENS', 'BINDINGS'],
        ...profiles.map((p) => [p.id, p.name, String(p.grants.length), String(p.tokenCount), String(p.bindingCount)]),
      ]),
      ...profiles.flatMap((p) => (p.grants.length ? ['', ...describeProfile(p)] : [])),
    ];
  });
}

export async function runProfileCreate(ctx: McpContext, id: string | undefined): Promise<void> {
  const profileId = requireArg(id, 'profile id', 'hola mcp profile create <id> --name <name>');
  const name = ctx.opts.name;
  if (typeof name !== 'string' || !name.trim())
    throw usage('Usage: hola mcp profile create <id> --name <name> (missing --name).');
  const profile = await ctx.sdk.mcp.profiles.create({ id: profileId, name });
  emit(ctx, profile, () => [
    `Created connection profile ${profile.id} (${profile.name}). It grants nothing until you run: hola mcp profile grant ${profile.id} <deploymentId>/<endpointId> --tools <names>`,
  ]);
}

export async function runProfileRename(ctx: McpContext, id: string | undefined): Promise<void> {
  const profileId = requireArg(id, 'profile id', 'hola mcp profile rename <id> --name <name>');
  const name = ctx.opts.name;
  if (typeof name !== 'string' || !name.trim())
    throw usage('Usage: hola mcp profile rename <id> --name <name> (missing --name).');
  const profile = await ctx.sdk.mcp.profiles.rename(profileId, name);
  emit(ctx, profile, () => [`Renamed ${profile.id} to ${profile.name}.`]);
}

export async function runProfileDelete(ctx: McpContext, id: string | undefined): Promise<void> {
  const profileId = requireArg(id, 'profile id', 'hola mcp profile delete <id>');
  await confirmDestructive(
    ctx,
    `delete connection profile ${profileId}`,
    `Delete connection profile ${profileId}? Its tokens are revoked and its bindings dropped; clients using them lose access.`,
  );
  await ctx.sdk.mcp.profiles.remove(profileId);
  emit(ctx, { deleted: profileId }, () => [
    `Deleted connection profile ${profileId}. Its tokens are revoked and its bindings dropped.`,
  ]);
}

function splitTarget(raw: string | undefined, example: string): { deploymentId: string; endpointId: string } {
  const value = requireArg(raw, 'deploymentId/endpointId', example);
  const parts = value.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1])
    throw usage(`Usage: ${example} (the target is <deploymentId>/<endpointId>).`);
  return { deploymentId: parts[0], endpointId: parts[1] };
}

/** `--tools a,b` (or repeated): trimmed, grammar-checked, unique. Never an implicit default. */
function toolNames(raw: unknown): string[] {
  const parts = (Array.isArray(raw) ? raw : [raw]).flatMap((v) => (typeof v === 'string' ? v.split(',') : [undefined]));
  const names = parts.map((p) => (typeof p === 'string' ? p.trim() : p));
  for (const n of names) {
    if (typeof n !== 'string' || !TOOL_NAME.test(n))
      throw usage('--tools takes comma-separated tool names of 1 to 128 characters from A-Z a-z 0-9 _ . -.');
  }
  if (new Set(names).size !== names.length) throw usage('--tools lists a name more than once.');
  return names as string[];
}

const GRANT_EXAMPLE =
  'hola mcp profile grant <id> <deploymentId>/<endpointId> (--tools <a,b,…> | --all-tools --accept-all-tools-risk)';

const plain = (g: McpProfileGrant & { state?: string }): McpProfileGrant => ({
  deploymentId: g.deploymentId,
  endpointId: g.endpointId,
  targetId: g.targetId,
  tools: g.tools,
});

export async function runProfileGrant(
  ctx: McpContext,
  id: string | undefined,
  target: string | undefined,
): Promise<void> {
  const profileId = requireArg(id, 'profile id', GRANT_EXAMPLE);
  const where = splitTarget(target, GRANT_EXAMPLE);
  const { tools, allTools, acceptAllToolsRisk } = ctx.opts;
  if (tools !== undefined && allTools === true) throw usage('Pass either --tools or --all-tools, not both.');
  if (tools === undefined && allTools !== true) {
    throw usage(`Usage: ${GRANT_EXAMPLE}. There is no default: name the tools, or grant all tools with the risk flag.`);
  }
  let scope: McpToolScope;
  if (allTools === true) {
    // Widening: only its own flag counts; `--yes` is never consent to it.
    if (acceptAllToolsRisk !== true) {
      throw new McpCliError(
        'MCP_ALL_TOOLS_UNACKNOWLEDGED',
        'Granting all tools lets this profile call every tool the app offers now, and every tool it adds later after a review. It needs --accept-all-tools-risk; --yes does not stand in for it.',
        'Prefer an exact list with --tools, or confirm with --accept-all-tools-risk',
      );
    }
    scope = { kind: 'all', acknowledgedAt: (ctx.injected.now?.() ?? new Date()).toISOString() };
  } else {
    scope = { kind: 'tools', names: toolNames(tools) };
  }

  const profile = (await ctx.sdk.mcp.profiles.list()).find((p) => p.id === profileId);
  if (!profile)
    throw new McpCliError(
      'MCP_PROFILE_NOT_FOUND',
      `There is no connection profile ${profileId}.`,
      'See `hola mcp profile list`',
    );
  const row = (await ctx.sdk.mcp.targets()).find(
    (r) => r.deploymentId === where.deploymentId && r.endpointId === where.endpointId,
  );
  if (!row?.targetId) {
    throw new McpCliError(
      'MCP_GRANT_TARGET_UNKNOWN',
      `${idOf(where)} is not a consented MCP endpoint, so it has no target to grant.`,
      `Consent first: hola mcp target enable ${where.deploymentId} ${where.endpointId}`,
    );
  }
  if (scope.kind === 'all') {
    ctx.err(
      'All tools: this profile can call every tool of that target, including tools the app adds later once they are reviewed. Hola shows additions for review; prefer an exact list.',
    );
  }
  const stale = profile.grants.filter((g) => g.state === 'stale' && idOf(g) !== idOf(where));
  if (stale.length) {
    ctx.err(
      `Dropping ${stale.length} stale grant${stale.length > 1 ? 's' : ''} whose target no longer exists: ${stale.map(idOf).join(', ')}.`,
    );
  }
  const kept = profile.grants.filter((g) => g.state === 'current' && idOf(g) !== idOf(where)).map(plain);
  const updated = await ctx.sdk.mcp.profiles.setGrants(profileId, [
    ...kept,
    { ...where, targetId: row.targetId, tools: scope },
  ]);
  emit(ctx, updated, () => [`Granted ${idOf(where)} to ${profileId}.`, ...describeProfile(updated)]);
}

export async function runProfileRevoke(
  ctx: McpContext,
  id: string | undefined,
  target: string | undefined,
): Promise<void> {
  const example = 'hola mcp profile revoke <id> <deploymentId>/<endpointId>';
  const profileId = requireArg(id, 'profile id', example);
  const where = splitTarget(target, example);
  const profile = (await ctx.sdk.mcp.profiles.list()).find((p) => p.id === profileId);
  if (!profile)
    throw new McpCliError(
      'MCP_PROFILE_NOT_FOUND',
      `There is no connection profile ${profileId}.`,
      'See `hola mcp profile list`',
    );
  if (!profile.grants.some((g) => idOf(g) === idOf(where))) {
    throw new McpCliError(
      'MCP_GRANT_NOT_FOUND',
      `${profileId} holds no grant for ${idOf(where)}.`,
      `See: hola mcp profile list`,
    );
  }
  const stale = profile.grants.filter((g) => g.state === 'stale' && idOf(g) !== idOf(where));
  if (stale.length)
    ctx.err(
      `Dropping ${stale.length} stale grant${stale.length > 1 ? 's' : ''} whose target no longer exists: ${stale.map(idOf).join(', ')}.`,
    );
  const kept = profile.grants.filter((g) => g.state === 'current' && idOf(g) !== idOf(where)).map(plain);
  const updated = await ctx.sdk.mcp.profiles.setGrants(profileId, kept);
  emit(ctx, updated, () => [`Revoked ${idOf(where)} from ${profileId}.`, ...describeProfile(updated)]);
}
