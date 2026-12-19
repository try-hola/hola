import { confirmDestructive, emit, requireArg, table, usage, type McpContext } from './shared';

export async function runBindingList(ctx: McpContext): Promise<void> {
  const bindings = await ctx.sdk.mcp.bindings.list();
  emit(ctx, bindings, () => {
    if (bindings.length === 0) return ['No users are bound to a connection profile.'];
    return table([['USER', 'USERNAME', 'PROFILE', 'BOUND'], ...bindings.map((b) => [b.userUuid, b.username ?? '-', b.profile, b.boundAt])]);
  });
}

export async function runBindingAdd(ctx: McpContext, userUuid: string | undefined): Promise<void> {
  const example = 'hola mcp binding add <userUuid> --profile <id>';
  const user = requireArg(userUuid, 'user id', example);
  const profile = ctx.opts.profile;
  if (typeof profile !== 'string' || !profile) throw usage(`Usage: ${example} (missing --profile).`);
  const binding = await ctx.sdk.mcp.bindings.bind(user, profile);
  emit(ctx, binding, () => [`Bound ${binding.userUuid} to ${binding.profile}.`]);
}

export async function runBindingRemove(ctx: McpContext, userUuid: string | undefined): Promise<void> {
  const user = requireArg(userUuid, 'user id', 'hola mcp binding remove <userUuid>');
  await confirmDestructive(ctx, `remove the binding of ${user}`, `Remove the binding of ${user}? That user's signed-in MCP clients lose access.`);
  await ctx.sdk.mcp.bindings.unbind(user);
  emit(ctx, { unbound: user }, () => [`Removed the binding of ${user}.`]);
}
