/**
 * Client setup for the platform MCP endpoint (spec 002, slice 05, D05-15, Q5, O14).
 *
 * Only what a harness row proved is offered, and each configuration cites the row that ran it. Every
 * snippet carries the literal placeholder `<HOLA_MCP_TOKEN>`; no token is ever produced here, and Hola
 * never writes an external client's configuration. Named clients stay `NOT RUN` until slice 07.
 */
import type { McpClientSetup, McpExposure } from '@hola/shared';

import { MCP_OAUTH_REDIRECT_URIS } from './access';
import { resolveMcpSettings } from './settings';

export const MCP_TOKEN_PLACEHOLDER = '<HOLA_MCP_TOKEN>';

type ConfigurationId = McpClientSetup['configurations'][number]['id'];

/**
 * The harness row behind each offered form: the joint suite's J1 (`integration/mcp-gateway-auth.it.ts`)
 * lists and calls through the gateway with the `Authorization: Bearer` header and with `X-API-Key`.
 * `marker` is the source text the harness sends, checked by a test so a renamed row cannot go stale.
 * A form with no row (the TypeScript SDK) is not offered.
 */
export const HARNESS_ROWS: Partial<Record<ConfigurationId, { row: string; marker: string }>> = {
  'streamable-http-bearer': { row: 'J1', marker: 'headers.authorization = `Bearer ${auth.bearer}`' },
  'streamable-http-x-api-key': { row: 'J1', marker: "headers['x-api-key'] = auth.apiKey" },
};

const NAMED_CLIENTS: McpClientSetup['namedClients'] = [
  { name: 'Claude Code', status: 'NOT RUN', note: 'Not yet qualified; use a configuration above.' },
  { name: 'Claude Desktop', status: 'NOT RUN', note: 'Not yet qualified; use a configuration above.' },
  { name: 'Cursor', status: 'NOT RUN', note: 'Not yet qualified; use a configuration above.' },
  { name: 'VS Code', status: 'NOT RUN', note: 'Not yet qualified; use a configuration above.' },
];

const NOTES: readonly string[] = [
  'The gateway is stateless: a client keeps no session, and a changed tool list is seen when the client lists tools again, so refresh the client after a grant changes.',
  'A token works until it expires or is revoked or rotated; revoking it stops the next request.',
  '"Last used" on a token is updated about every two minutes, not on every request.',
  'The snippets use the placeholder; Hola shows a token once, when it is created.',
];

export interface ClientSetupInput {
  env: NodeJS.ProcessEnv;
  exposure: McpExposure;
  /** The provisioned OAuth resource, when there is one. */
  oauth?: { issuer: string; clientId: string };
}

export function buildClientSetup(input: ClientSetupInput): McpClientSetup {
  const settings = resolveMcpSettings(input.env);
  const endpoint = `https://${settings.domain ?? '<HOLA_MCP_DOMAIN>'}/mcp`;
  const curl = (header: string): string =>
    [
      `curl -sS -X POST ${endpoint} \\`,
      `  -H "${header}: ${header === 'Authorization' ? `Bearer ${MCP_TOKEN_PLACEHOLDER}` : MCP_TOKEN_PLACEHOLDER}" \\`,
      '  -H "Content-Type: application/json" \\',
      '  -H "Accept: application/json, text/event-stream" \\',
      '  -H "MCP-Protocol-Version: 2025-06-18" \\',
      `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
    ].join('\n');
  const forms: Record<'streamable-http-bearer' | 'streamable-http-x-api-key', { label: string; snippet: string }> = {
    'streamable-http-bearer': {
      label: 'Streamable HTTP, Authorization: Bearer header',
      snippet: curl('Authorization'),
    },
    'streamable-http-x-api-key': { label: 'Streamable HTTP, X-API-Key header', snippet: curl('X-API-Key') },
  };
  const configurations: McpClientSetup['configurations'] = [];
  for (const id of ['streamable-http-bearer', 'streamable-http-x-api-key'] as const) {
    const proof = HARNESS_ROWS[id];
    if (!proof) continue;
    configurations.push({
      id,
      label: forms[id].label,
      proof: 'harness',
      proofRow: proof.row,
      snippet: forms[id].snippet,
    });
  }
  const oauthReady = (input.env.HOLA_AUTH_MODE ?? 'none') === 'authentik' && input.oauth !== undefined;
  const notes = [...NOTES];
  if (settings.domain === undefined)
    notes.unshift('HOLA_MCP_DOMAIN is not set, so the endpoint above is a placeholder; set it and run `hola update`.');
  return {
    endpoint,
    exposure: input.exposure,
    configurations,
    ...(oauthReady && input.oauth
      ? {
          oauth: {
            issuer: input.oauth.issuer,
            clientId: input.oauth.clientId,
            redirectUris: [...MCP_OAUTH_REDIRECT_URIS],
            scope: 'hola:mcp' as const,
            proof: 'harness' as const,
          },
        }
      : {}),
    namedClients: NAMED_CLIENTS,
    notes,
  };
}
