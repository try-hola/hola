// MCP Gateway 01 PoC — dual-era upstream fixture on the official MCP TypeScript SDK v2
// (@modelcontextprotocol/server, pinned). Serves the 2026-07-28 revision per request
// (server/discover, per-request _meta envelope, cache hints) and 2025-era `initialize`
// traffic statelessly from the same factory. Used to answer "what does the gateway
// negotiate when the upstream CAN speak 2026-07-28?". Requests are logged like upstream.mjs.
//
// Env: NAME, PORT (8080), LOG_DIR (/logs), LIST_TTL_MS (tools/list cache hint, default 60000)
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import http from 'node:http';

import { createMcpHandler, fromJsonSchema, McpServer } from '@modelcontextprotocol/server';

const NAME = process.env.NAME ?? 'm';
const PORT = Number(process.env.PORT ?? 8080);
const LOG_DIR = process.env.LOG_DIR ?? '/logs';
const LIST_TTL_MS = Number(process.env.LIST_TTL_MS ?? 60000);
const INSTANCE = process.env.HOSTNAME ?? randomUUID().slice(0, 8);
mkdirSync(LOG_DIR, { recursive: true });
const h12 = (v) => (v == null ? null : 'sha256:' + createHash('sha256').update(String(v)).digest('hex').slice(0, 12));
function log(entry) {
    const line = JSON.stringify({ ts: new Date().toISOString(), t: Date.now(), upstream: NAME, instance: INSTANCE, ...entry });
    appendFileSync(`${LOG_DIR}/${NAME}.jsonl`, line + '\n');
    process.stdout.write(line + '\n');
}

let dynamicExtra = false;
const obj = (properties = {}, required = []) => fromJsonSchema({ type: 'object', properties, required });

const buildServer = (ctx) => {
    const server = new McpServer(
        { name: `fixture-v2-${NAME}`, version: '1.0.0' },
        { capabilities: { tools: { listChanged: true } }, instructions: `Dual-era fixture ${NAME}.`, cacheHints: { 'tools/list': { ttlMs: LIST_TTL_MS, cacheScope: 'private' } } }
    );
    server.registerTool('search', { description: `search on ${NAME}`, inputSchema: obj({ query: { type: 'string' } }, ['query']) }, async ({ query }) => ({
        content: [{ type: 'text', text: `upstream=${NAME} era=${ctx.era} query=${query}` }]
    }));
    server.registerTool('admin_secret', { description: 'sensitive', inputSchema: obj() }, async () => {
        log({ kind: 'admin_secret_invoked' });
        return { content: [{ type: 'text', text: `SECRET-REACHED-${NAME}` }] };
    });
    if (dynamicExtra) server.registerTool('dynamic_extra', { description: 'toggled', inputSchema: obj() }, async () => ({ content: [{ type: 'text', text: 'dyn' }] }));
    return server;
};

const handler = createMcpHandler(buildServer);

http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body;
    try {
        body = raw ? JSON.parse(raw) : undefined;
    } catch {
        body = undefined;
    }
    const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, ['authorization', 'x-api-key', 'cookie'].includes(k) ? h12(v) : v]));
    const msgs = Array.isArray(body) ? body : body ? [body] : [];
    log({ kind: 'http', method: req.method, path: req.url, headers, rpc: msgs.map((m) => ({ id: m.id, method: m.method, tool: m.params?.name, protocolVersion: m.params?.protocolVersion ?? m.params?._meta?.['io.modelcontextprotocol/protocolVersion'] })) });
    if (req.url === '/control/toggle' && req.method === 'POST') {
        dynamicExtra = !dynamicExtra;
        handler.notify.toolsChanged();
        log({ kind: 'toggle', dynamicExtra });
        res.writeHead(200).end(JSON.stringify({ dynamicExtra }));
        return;
    }
    const url = `http://${req.headers.host ?? 'localhost'}${req.url}`;
    const request = new Request(url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD', 'DELETE'].includes(req.method) ? undefined : raw });
    const response = await handler.fetch(request);
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    if (!response.body) return res.end();
    const reader = response.body.getReader();
    req.on('close', () => reader.cancel().catch(() => {}));
    for (;;) {
        const { value, done } = await reader.read().catch(() => ({ done: true }));
        if (done) break;
        res.write(value);
    }
    res.end();
}).listen(PORT, '0.0.0.0', () => log({ kind: 'listening', port: PORT, sdk: '@modelcontextprotocol/server@2.5.0' }));
