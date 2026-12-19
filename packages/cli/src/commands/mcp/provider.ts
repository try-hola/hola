import { describeStatus } from './status';
import { confirmDestructive, emit, McpCliError, usage, type McpContext } from './shared';

export async function runEnable(ctx: McpContext): Promise<void> {
  const status = await ctx.sdk.mcp.setProvider({ enabled: true });
  emit(ctx, status, () => ['MCP aggregation is on.', ...describeStatus(status)]);
}

export async function runDisable(ctx: McpContext): Promise<void> {
  await confirmDestructive(ctx, 'disable MCP aggregation', 'Switch MCP aggregation off? Every MCP client loses access until it is switched on again.');
  const status = await ctx.sdk.mcp.setProvider({ enabled: false });
  emit(ctx, status, () => ['MCP aggregation is off.', ...describeStatus(status)]);
}

export async function runExposure(ctx: McpContext, mode: string | undefined): Promise<void> {
  if (mode !== 'private' && mode !== 'public') throw usage('Usage: hola mcp exposure private|public [--accept-public-exposure]');
  if (mode === 'public' && ctx.opts.acceptPublicExposure !== true) {
    throw new McpCliError(
      'MCP_PUBLIC_UNACKNOWLEDGED',
      'Public exposure makes the MCP endpoint reachable from the internet. It needs --accept-public-exposure; --yes does not stand in for it.',
      'Confirm public exposure explicitly with --accept-public-exposure',
    );
  }
  const status = await ctx.sdk.mcp.setProvider(mode === 'public' ? { exposure: 'public', acknowledgePublicExposure: true } : { exposure: 'private' });
  emit(ctx, status, () => [`MCP exposure is ${status.exposure.mode}.`, ...describeStatus(status)]);
}

export async function runReconcile(ctx: McpContext): Promise<void> {
  const res = await ctx.sdk.mcp.reconcile();
  emit(ctx, res, () => [`Reconcile requested: the gateway will apply generation ${res.desiredGeneration}.`]);
}
