import { emit, type McpContext } from './shared';

export async function runClientSetup(ctx: McpContext): Promise<void> {
  const setup = await ctx.sdk.mcp.clientSetup();
  emit(ctx, setup, () => {
    const lines = [
      `Endpoint:  ${setup.endpoint}`,
      `Exposure:  ${setup.exposure}`,
      '',
      "Replace <HOLA_MCP_TOKEN> with a token from `hola mcp token create`. Hola never edits a client's configuration; copy a snippet where you need it.",
    ];
    for (const c of setup.configurations) lines.push('', `${c.label} [proof: ${c.proof} row ${c.proofRow}]`, c.snippet);
    if (setup.oauth) {
      lines.push(
        '',
        `OAuth sign-in [proof: ${setup.oauth.proof}]`,
        `  issuer:        ${setup.oauth.issuer}`,
        `  client id:     ${setup.oauth.clientId}`,
        `  scope:         ${setup.oauth.scope}`,
        ...setup.oauth.redirectUris.map((u) => `  redirect URI:  ${u}`),
      );
    }
    lines.push('', 'Named clients (not yet qualified):');
    for (const n of setup.namedClients) lines.push(`  ${n.name} — ${n.status}: ${n.note}`);
    lines.push('', 'Notes:');
    for (const n of setup.notes) lines.push(`  - ${n}`);
    return lines;
  });
}
