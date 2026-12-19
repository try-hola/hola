import { open } from 'node:fs/promises';

import { emit, McpCliError, type McpContext } from './shared';

async function readProcessStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString('utf8');
}

const missing = (): McpCliError =>
  new McpCliError('CREDENTIAL_MISSING', 'No MCP credential was given. It is read from a file or standard input, never from a flag value.', 'Pass --token-file <path>, or --token-file - to read standard input');

/** The credential from `--token-file <path>` or `-`. A file others can read is refused. Never echoed. */
async function readCredential(ctx: McpContext): Promise<string> {
  const raw = ctx.opts.tokenFile;
  // `--token-file -` reaches us as `true` (the parser drops a lone `-`); `--token-file=-` as '-'.
  const source = raw === true ? '-' : raw;
  if (typeof source !== 'string' || !source) throw missing();
  let text: string;
  if (source === '-') {
    text = await (ctx.injected.readStdin ?? readProcessStdin)();
  } else {
    let handle;
    try {
      handle = await open(source, 'r');
    } catch {
      throw new McpCliError('CREDENTIAL_MISSING', `The credential file ${source} cannot be read.`, 'Pass --token-file <path> to a file you own, or --token-file -');
    }
    try {
      const stat = await handle.stat();
      if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
        throw new McpCliError(
          'CREDENTIAL_FILE_MODE',
          `${source} is readable by group or others.`,
          `Restrict it first: chmod 600 ${source}`,
        );
      }
      text = await handle.readFile('utf8');
    } finally {
      await handle.close();
    }
  }
  const credential = text.trim();
  if (!credential) throw new McpCliError('CREDENTIAL_MISSING', 'The credential is empty.', 'Pass --token-file <path> to a file holding one token');
  return credential;
}

export async function runToolsList(ctx: McpContext): Promise<void> {
  const credential = await readCredential(ctx);
  const listing = await ctx.sdk.mcp.tools.list(credential);
  emit(ctx, listing, () => {
    const lines = [`Listed at ${listing.listedAt}${listing.profile ? ` as profile ${listing.profile}` : ''} (generation ${listing.generation}, protocol ${listing.protocolVersion}).`];
    if (listing.targets.length === 0) lines.push('No tools are visible to that credential.');
    for (const t of listing.targets) {
      lines.push(`${t.deploymentId}/${t.endpointId} (target ${t.targetId}): ${t.tools.length} tools`);
      for (const tool of t.tools) lines.push(`  ${tool.name}${tool.long ? '  [public name over 64 characters]' : ''}`);
    }
    if (listing.unmatched) lines.push(`${listing.unmatched} names matched no known target.`);
    if (listing.notCovered.length) lines.push(`Targets this listing did not see: ${listing.notCovered.join(', ')}`);
    if (listing.truncated) lines.push('The listing was cut short at a bound.');
    for (const r of listing.reviews) lines.push(`Review: ${r.profile} on ${r.targetId} gained ${r.added.join(', ')}`);
    return lines;
  });
}

export async function runToolsShow(ctx: McpContext): Promise<void> {
  const obs = await ctx.sdk.mcp.tools.observations();
  emit(ctx, obs, () => {
    const lines: string[] = [];
    if (obs.targets.length === 0) lines.push('No tool names have been observed yet. Run: hola mcp tools list --token-file <path>');
    for (const t of obs.targets) {
      lines.push(`${t.targetId}: ${t.names.length} tools observed ${t.observedAt}${t.profile ? ` as ${t.profile}` : ''} (generation ${t.generation})`);
      for (const n of t.names) lines.push(`  ${n}`);
    }
    if (obs.reviews.length) {
      lines.push('', 'Pending reviews (tools added since an all-tools acknowledgement):');
      for (const r of obs.reviews) lines.push(`  ${r.profile} on ${r.targetId}: ${r.added.join(', ')} (acknowledged ${r.acknowledgedAt})`);
    }
    return lines;
  });
}
