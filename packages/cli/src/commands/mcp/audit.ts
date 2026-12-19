import { emit, table, usage, wholeNumber, type McpContext } from './shared';

export async function runAudit(ctx: McpContext): Promise<void> {
  const { source, limit, before } = ctx.opts;
  if (source !== undefined && source !== 'control' && source !== 'decisions') throw usage("--source must be 'control' or 'decisions'.");
  const query = {
    ...(source ? { source } : {}),
    ...(limit !== undefined ? { limit: wholeNumber(limit, '--limit', 500) } : {}),
    ...(before !== undefined ? { before: String(before) } : {}),
  } as { source?: 'control' | 'decisions'; limit?: number; before?: string };
  const page = await ctx.sdk.mcp.audit(query);
  emit(ctx, page, () => {
    if (page.source === 'control') {
      const lines = page.events.length
        ? table([['TIME', 'ACTION', 'OUTCOME', 'BY', 'TARGET', 'REASON'], ...page.events.map((e) => [e.at, e.action, e.outcome ?? '-', e.by ?? '-', e.target ?? '-', e.reason ?? '-'])])
        : ['No control-plane events.'];
      if (page.truncated) lines.push('', 'More events exist; narrow with --before <time> or raise --limit.');
      return lines;
    }
    const lines = page.entries.length
      ? table([['TIME', 'STATUS', 'REASON', 'PROFILE', 'PRINCIPAL', 'VIA', 'MS'], ...page.entries.map((e) => [e.time, String(e.status), e.reason ?? '-', e.profile ?? '-', e.principal ?? '-', e.via ?? '-', String(e.latencyMs)])])
      : ['No decision entries.'];
    if (page.adapter !== 'read') lines.push('', `The adapter's log is ${page.adapter}.`);
    if (page.dropped) lines.push(`${page.dropped} unreadable lines were left out.`);
    if (page.truncated) lines.push('More entries exist; narrow with --before <time> or raise --limit.');
    return lines;
  });
}
