// MCP Gateway 01 PoC — upstream MCP fixture (Streamable HTTP).
//
// Built on the official MCP TypeScript SDK v1 (@modelcontextprotocol/sdk, pinned in
// package.json) using the LOW-LEVEL Server so tool definitions (JSON Schema, annotations,
// _meta, outputSchema) are emitted byte-for-byte as written here, without SDK-side schema
// conversion. Every HTTP request that reaches the process is appended to a JSONL log
// BEFORE any auth/delay/processing, so "the upstream was never contacted" is provable.
//
// Environment:
//   NAME              fixture identity (a, b, d, e1, ...); appears in every tool result
//   PORT              listen port (default 8080)
//   MCP_PATH          MCP endpoint path (default /mcp)
//   AUTH_TOKEN_FILE   if set, require `Authorization: Bearer <file contents>` (re-read per request)
//   DELAY_MS          delay applied before handling JSON-RPC requests (slow target)
//   DELAY_METHODS     comma list of methods the delay applies to (default tools/list,tools/call)
//   STATELESS         "1" = stateless transport (no Mcp-Session-Id); default stateful
//   LOG_DIR           directory for <NAME>.jsonl request log (default /logs)
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import http from 'node:http';

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import { RICH_INPUT } from './defs.mjs';

const NAME = process.env.NAME ?? 'x';
const PORT = Number(process.env.PORT ?? 8080);
const MCP_PATH = process.env.MCP_PATH ?? '/mcp';
const AUTH_TOKEN_FILE = process.env.AUTH_TOKEN_FILE;
const DELAY_MS = Number(process.env.DELAY_MS ?? 0);
const DELAY_METHODS = (process.env.DELAY_METHODS ?? 'tools/list,tools/call').split(',');
const STATELESS = process.env.STATELESS === '1';
const LOG_DIR = process.env.LOG_DIR ?? '/logs';
const INSTANCE = process.env.HOSTNAME ?? randomUUID().slice(0, 8);

mkdirSync(LOG_DIR, { recursive: true });
const LOG_FILE = `${LOG_DIR}/${NAME}.jsonl`;

const h12 = (v) => (v == null ? null : 'sha256:' + createHash('sha256').update(String(v)).digest('hex').slice(0, 12));
const sleep = (ms, signal) =>
    new Promise((resolve, reject) => {
        const t = setTimeout(resolve, ms);
        signal?.addEventListener('abort', () => {
            clearTimeout(t);
            reject(new Error('aborted'));
        });
    });

function log(entry) {
    const line = JSON.stringify({ ts: new Date().toISOString(), t: Date.now(), upstream: NAME, instance: INSTANCE, ...entry });
    appendFileSync(LOG_FILE, line + '\n');
    process.stdout.write(line + '\n');
}

// Header view that never records a raw credential: only a short hash + presence.
function sanitizedHeaders(headers) {
    const out = {};
    for (const [k, v] of Object.entries(headers)) {
        if (['authorization', 'x-api-key', 'cookie', 'proxy-authorization'].includes(k)) out[k] = h12(v);
        else out[k] = v;
    }
    return out;
}

// ---------------------------------------------------------------- tool definitions
const RICH_OUTPUT = {
    type: 'object',
    properties: { upstream: { type: 'string' }, echo: { type: 'object' }, count: { type: 'integer' } },
    required: ['upstream', 'echo', 'count']
};
const LONG_TOOL = 'long_' + 'n'.repeat(123); // exactly 128 chars, the MCP SHOULD-limit
const META = { 'com.example.hola/fixture': { upstream: NAME, level: 1 }, 'com.example.hola/nested': { a: [1, 2, { b: null }] } };

let dynamicExtra = false;

function toolDefs() {
    const tools = [
        {
            name: 'search',
            title: `Search (${NAME})`,
            description: `Same-named tool on every fixture; served by upstream ${NAME}.`,
            inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
            outputSchema: { type: 'object', properties: { upstream: { type: 'string' }, query: { type: 'string' } }, required: ['upstream', 'query'] }
        },
        { name: 'rich_schema', description: 'Rich JSON Schema input/output.', inputSchema: RICH_INPUT, outputSchema: RICH_OUTPUT },
        { name: 'fail_tool', description: 'Always returns isError=true.', inputSchema: { type: 'object', properties: {} } },
        {
            name: 'annotated',
            title: 'Annotated tool',
            description: 'Carries tool annotations and _meta.',
            inputSchema: { type: 'object', properties: {} },
            annotations: { title: 'Annotated (hint title)', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            _meta: META
        },
        {
            name: 'slow',
            description: 'Sleeps for `ms` milliseconds; honours cancellation.',
            inputSchema: { type: 'object', properties: { ms: { type: 'integer', minimum: 0 } }, required: ['ms'] }
        },
        { name: 'headers', description: 'Returns the (sanitized) HTTP request headers this upstream saw.', inputSchema: { type: 'object', properties: {} } },
        { name: 'admin_secret', description: 'Sensitive tool; authz tests must never reach it.', inputSchema: { type: 'object', properties: {} } },
        { name: 'dotted.name-tool', description: 'Name uses . and - (legal in MCP 2025-11-25).', inputSchema: { type: 'object', properties: {} } },
        { name: LONG_TOOL, description: '128-character tool name.', inputSchema: { type: 'object', properties: {} } }
    ];
    if (dynamicExtra) tools.push({ name: 'dynamic_extra', description: 'Appears after /control/toggle.', inputSchema: { type: 'object', properties: {} } });
    return tools;
}

let callCount = 0;
async function callTool(req, extra, httpHeaders) {
    const { name, arguments: args = {} } = req.params;
    callCount++;
    const text = (t) => ({ type: 'text', text: t });
    switch (name) {
        case 'search':
            return { content: [text(`upstream=${NAME} query=${args.query}`)], structuredContent: { upstream: NAME, query: String(args.query) } };
        case 'rich_schema':
            return { content: [text(JSON.stringify(args))], structuredContent: { upstream: NAME, echo: args, count: callCount } };
        case 'fail_tool':
            return { isError: true, content: [text(`deliberate failure from ${NAME}`)], _meta: { 'com.example.hola/error': { code: 'E_FIXTURE', upstream: NAME } } };
        case 'annotated':
            return {
                content: [{ type: 'text', text: `annotated from ${NAME}`, annotations: { audience: ['user'], priority: 0.5 }, _meta: { 'com.example.hola/content': true } }],
                _meta: META
            };
        case 'slow': {
            const started = Date.now();
            try {
                await sleep(Number(args.ms ?? 0), extra.signal);
                log({ kind: 'slow_done', ms: args.ms, elapsed: Date.now() - started });
                return { content: [text(`slept ${args.ms}ms on ${NAME}`)] };
            } catch {
                log({ kind: 'slow_cancelled', ms: args.ms, elapsed: Date.now() - started });
                throw new Error('cancelled');
            }
        }
        case 'headers':
            return { content: [text(JSON.stringify(httpHeaders))], structuredContent: { upstream: NAME, headers: httpHeaders } };
        case 'admin_secret':
            log({ kind: 'admin_secret_invoked' });
            return { content: [text(`SECRET-REACHED-${NAME}`)] };
        case 'dotted.name-tool':
            return { content: [text(`dotted ok ${NAME}`)] };
        case LONG_TOOL:
            return { content: [text(`long ok ${NAME}`)] };
        case 'dynamic_extra':
            return { content: [text(`dynamic ok ${NAME}`)] };
        default:
            return { isError: true, content: [text(`unknown tool ${name}`)] };
    }
}

// ---------------------------------------------------------------- MCP server wiring
const servers = new Set();
const transports = new Map(); // sessionId -> transport

function buildServer(getHeaders) {
    const server = new Server(
        { name: `fixture-${NAME}`, version: '1.0.0' },
        { capabilities: { tools: { listChanged: true } }, instructions: `Fixture upstream ${NAME}.` }
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolDefs() }));
    server.setRequestHandler(CallToolRequestSchema, async (req, extra) => callTool(req, extra, getHeaders()));
    server.onclose = () => servers.delete(server);
    servers.add(server);
    return server;
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

function rpcSummary(body) {
    const msgs = Array.isArray(body) ? body : body ? [body] : [];
    return msgs.map((m) => ({ id: m.id, method: m.method, tool: m.params?.name, protocolVersion: m.params?.protocolVersion, metaKeys: m.params?._meta ? Object.keys(m.params._meta) : undefined, result: m.result !== undefined, error: m.error?.code }));
}

const httpServer = http.createServer(async (req, res) => {
    const raw = await readBody(req).catch(() => '');
    let body;
    try {
        body = raw ? JSON.parse(raw) : undefined;
    } catch {
        body = undefined;
    }
    const headers = sanitizedHeaders(req.headers);
    log({ kind: 'http', method: req.method, path: req.url, remote: req.socket.remoteAddress, headers, rpc: rpcSummary(body) });

    // Control plane for the PoC harness (reached via `docker exec`, never through the gateway).
    if (req.url === '/control/toggle' && req.method === 'POST') {
        dynamicExtra = !dynamicExtra;
        let notified = 0;
        for (const s of servers) {
            try {
                await s.sendToolListChanged();
                notified++;
            } catch {
                /* closed session */
            }
        }
        log({ kind: 'toggle', dynamicExtra, notified });
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ dynamicExtra, notified }));
        return;
    }
    if (req.url === '/healthz') {
        res.writeHead(200).end('ok');
        return;
    }
    if (!req.url?.startsWith(MCP_PATH)) {
        res.writeHead(404).end('not found');
        return;
    }

    if (AUTH_TOKEN_FILE) {
        let expected;
        try {
            expected = readFileSync(AUTH_TOKEN_FILE, 'utf8').trim();
        } catch {
            expected = undefined;
        }
        if (!expected || req.headers.authorization !== `Bearer ${expected}`) {
            log({ kind: 'auth_reject', authorization: h12(req.headers.authorization) });
            res.writeHead(401, { 'www-authenticate': 'Bearer realm="fixture"', 'content-type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }));
            return;
        }
    }
    if (DELAY_MS > 0 && (Array.isArray(body) ? body : [body]).some((m) => DELAY_METHODS.includes(m?.method))) await sleep(DELAY_MS);

    try {
        if (STATELESS) {
            const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: false });
            const server = buildServer(() => headers);
            res.on('close', () => {
                transport.close();
                server.close();
            });
            await server.connect(transport);
            await transport.handleRequest(req, res, body);
            return;
        }
        const sid = req.headers['mcp-session-id'];
        let transport = sid ? transports.get(sid) : undefined;
        if (!transport) {
            const isInit = (Array.isArray(body) ? body : [body]).some((m) => m?.method === 'initialize');
            if (sid || !isInit) {
                log({ kind: 'unknown_session', sid });
                res.writeHead(sid ? 404 : 400, { 'content-type': 'application/json' }).end(
                    JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: sid ? 'Session not found' : 'Bad Request: no session' }, id: null })
                );
                return;
            }
            let current = headers;
            transport = new StreamableHTTPServerTransport({
                sessionIdGenerator: () => randomUUID(),
                onsessioninitialized: (id) => {
                    transports.set(id, transport);
                    log({ kind: 'session_open', sid: id });
                }
            });
            transport.onclose = () => {
                if (transport.sessionId) transports.delete(transport.sessionId);
                log({ kind: 'session_close', sid: transport.sessionId });
            };
            transport._holaHeaders = (h) => (current = h);
            const server = buildServer(() => current);
            await server.connect(transport);
        }
        transport._holaHeaders?.(headers);
        await transport.handleRequest(req, res, body);
    } catch (err) {
        log({ kind: 'error', message: String(err?.message ?? err) });
        if (!res.headersSent) res.writeHead(500).end('internal error');
    }
});

httpServer.listen(PORT, '0.0.0.0', () => log({ kind: 'listening', port: PORT, path: MCP_PATH, stateless: STATELESS, auth: Boolean(AUTH_TOKEN_FILE), delayMs: DELAY_MS }));
