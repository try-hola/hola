import type { DeploymentDetail, DeploymentGrantChangeOutcome, DeploymentGrantChangeResponse } from '@hola/shared';

import { watchJob } from '../../lib/deploy-flow';
import { grantChangeSummary } from '../../lib/grant-change';
import { reportJobFailure } from '../../lib/job-failure';
import { confirmDestructive, emit, McpCliError, requireArg, table, usage, type McpContext } from './shared';

export async function runTargetList(ctx: McpContext): Promise<void> {
  const rows = await ctx.sdk.mcp.targets();
  emit(ctx, rows, () => {
    if (rows.length === 0) return ['No app declares an MCP endpoint.'];
    return table([
      ['DEPLOYMENT', 'ENDPOINT', 'APP', 'APP STATE', 'TARGET STATE', 'PARTICIPATION', 'TOOLS', 'PROFILES'],
      ...rows.map((r) => [
        r.deploymentName && r.deploymentName !== r.deploymentId
          ? `${r.deploymentName} (${r.deploymentId})`
          : r.deploymentId,
        r.endpointId,
        r.app,
        String(r.appState),
        r.target?.state ?? '-',
        r.participation.state + (r.participation.reason ? ` (${r.participation.reason})` : ''),
        r.tools ? String(r.tools.count) : '-',
        String(r.grantedProfiles),
      ]),
    ]);
  });
}

const CONSENTABLE = new Set(['declared', 'pending-consent']);

async function afterChange(
  ctx: McpContext,
  deploymentId: string,
  res: DeploymentGrantChangeResponse,
): Promise<{ status?: string; error?: string }> {
  let status: string | undefined;
  if (res.jobId && ctx.opts.noStream !== true)
    status = await watchJob(ctx.sdk, res.jobId, (m) => {
      if (!ctx.json) ctx.err(m);
    });
  const failure = await reportJobFailure(ctx.sdk, res.jobId, status ?? '', { deploymentId, json: ctx.json });
  if (status === 'failed') process.exitCode = 1;
  return { ...(status ? { status } : {}), ...(failure?.error ? { error: failure.error } : {}) };
}

export async function runTargetEnable(
  ctx: McpContext,
  deploymentId: string | undefined,
  endpointIds: string[],
): Promise<void> {
  const id = requireArg(
    deploymentId,
    'deployment id',
    'hola mcp target enable <deploymentId> (<endpointId>… | --all-declared)',
  );
  const all = ctx.opts.allDeclared === true;
  if (all === endpointIds.length > 0) {
    throw usage(
      'Usage: hola mcp target enable <deploymentId> (<endpointId>… | --all-declared): name the endpoints to consent to, or pass --all-declared, not both and not neither.',
    );
  }
  const detail = (await ctx.sdk.deployments.byId(id)) as DeploymentDetail;
  const mcp = detail.contracts?.mcp;
  const declared = mcp?.endpoints ?? [];
  let names: string[];
  if (all) {
    const consentable = new Set(
      (mcp?.participation ?? []).filter((p) => CONSENTABLE.has(p.state)).map((p) => p.endpointId),
    );
    names = declared.map((e) => e.id).filter((e) => consentable.has(e));
    if (names.length === 0)
      throw new McpCliError('NO_CONSENTABLE_ENDPOINTS', `${id} has no declared MCP endpoint waiting for consent.`);
  } else {
    names = [...new Set(endpointIds)];
    const unknown = names.filter((n) => !declared.some((e) => e.id === n));
    if (unknown.length)
      throw new McpCliError(
        'MCP_ENDPOINT_UNKNOWN',
        `${id} does not declare the MCP endpoint ${unknown.join(', ')}.`,
        'See `hola mcp target list`',
      );
  }
  // Consenting to a bearer endpoint hands the gateway the app's own secret: say so before it happens.
  for (const name of names) {
    const endpoint = declared.find((e) => e.id === name);
    if (endpoint?.auth.mode === 'bearer') {
      ctx.err(
        `Endpoint ${name} uses an upstream credential: Hola reads the app's ${endpoint.auth.secretEnv} secret and the gateway sends it as a bearer token to the app on every MCP request. Revoking the consent removes it from the gateway.`,
      );
    }
  }
  if (!ctx.json) ctx.err(`Consenting to MCP endpoint${names.length > 1 ? 's' : ''} ${names.join(', ')} on ${id}…`);
  const res = await ctx.sdk.deployments.grants.add(id, { mcpConsents: names });
  const { status, error } = await afterChange(ctx, id, res);
  const summary = ctx.json ? '' : await grantChangeSummary(ctx.sdk, res, status, detail.status);
  emit(ctx, { ...res, ...(status ? { status } : {}), ...(error ? { error } : {}) }, () => [summary]);
}

export async function runTargetDisable(
  ctx: McpContext,
  deploymentId: string | undefined,
  endpointIds: string[],
): Promise<void> {
  const id = requireArg(deploymentId, 'deployment id', 'hola mcp target disable <deploymentId> [<endpointId>…]');
  const names = [...new Set(endpointIds)];
  const what = names.length ? `MCP endpoint${names.length > 1 ? 's' : ''} ${names.join(', ')}` : 'every MCP endpoint';
  await confirmDestructive(
    ctx,
    `withdraw ${what} on ${id}`,
    `Withdraw ${what} on ${id}? MCP clients lose those tools; the app itself is not restarted.`,
  );
  const grants = names.length ? names.map((n) => `mcp:${n}`) : ['mcp:*'];
  // Each result carries the server's `outcome` (#780) when it sent one; a server older than
  // #780 sends none, and the result then omits it rather than guessing.
  const results: Array<{
    grant: string;
    jobId?: string;
    outcome?: DeploymentGrantChangeOutcome;
    status?: string;
    error?: string;
  }> = [];
  for (const grant of grants) {
    if (!ctx.json) ctx.err(`Withdrawing ${grant} on ${id}…`);
    const res = await ctx.sdk.deployments.grants.revoke(id, grant);
    const { status, error } = await afterChange(ctx, id, res);
    results.push({
      grant,
      ...(res.jobId ? { jobId: res.jobId } : {}),
      ...(res.outcome ? { outcome: res.outcome } : {}),
      ...(status ? { status } : {}),
      ...(error ? { error } : {}),
    });
  }
  emit(ctx, { deploymentId: id, results }, () => ['Done.']);
}
