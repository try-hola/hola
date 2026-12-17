// MCP fixture upstream for the MCP Gateway 01 auth PoC (test harness only).
// Stateless Streamable HTTP server with two tools: `whoami` (any MCP profile) and
// `admin_echo` (admin profile only, used to prove default-deny per-profile authorization). Every HTTP request it receives
// is appended to UPSTREAM_LOG as one JSON line, recording only whether credential-bearing
// headers were present (never their values) — so the harness can prove that
//   (a) denied requests never reach the upstream, and
//   (b) the client's Authorization / X-API-Key never reach the upstream.
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const LOG = process.env.UPSTREAM_LOG ?? '/logs/upstream.jsonl';
const PORT = Number(process.env.PORT ?? 8080);

function log(entry) {
  appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
}

function buildServer() {
  const server = new McpServer({ name: 'mcp01-auth-fixture', version: '0.0.1' });
  server.registerTool(
    'whoami',
    {
      description: 'Echo a message back (auth PoC fixture).',
      inputSchema: { message: z.string().max(200) },
    },
    async ({ message }) => ({ content: [{ type: 'text', text: `fixture says: ${message}` }] }),
  );
  server.registerTool(
    'admin_echo',
    {
      description: 'Admin-only echo (auth PoC fixture).',
      inputSchema: { message: z.string().max(200) },
    },
    async ({ message }) => ({ content: [{ type: 'text', text: `admin fixture says: ${message}` }] }),
  );
  return server;
}

createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  let rpc;
  try { rpc = raw ? JSON.parse(raw) : undefined; } catch { rpc = undefined; }
  log({
    method: req.method,
    path: req.url,
    rpcMethod: Array.isArray(rpc) ? rpc.map(r => r.method) : rpc?.method,
    hasAuthorization: 'authorization' in req.headers,
    hasXApiKey: 'x-api-key' in req.headers,
    hasCookie: 'cookie' in req.headers,
  });
  if (req.url !== '/mcp') { res.writeHead(404).end(); return; }
  if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST' }).end(); return; }
  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, rpc);
}).listen(PORT, () => log({ event: 'listening', port: PORT }));
