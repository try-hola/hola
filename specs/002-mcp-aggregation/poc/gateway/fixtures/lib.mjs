// Shared helpers for the PoC driver: raw MCP-over-HTTP (JSON or SSE responses),
// fixture log access, hashing. Raw requests are used where the test needs exact control
// of headers / method names (guessed tools, stale session IDs, protocol headers).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

export const GW = process.env.GW_URL ?? 'http://mcp01-gw-gw:3000/mcp';
export const LOG_DIR = process.env.LOG_DIR ?? '/logs';
export const h12 = (v) => 'sha256:' + createHash('sha256').update(String(v)).digest('hex').slice(0, 12);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseBody(text, contentType = '') {
    if (contentType.includes('text/event-stream')) {
        const msgs = [];
        for (const block of text.split(/\r?\n\r?\n/)) {
            const data = block
                .split(/\r?\n/)
                .filter((l) => l.startsWith('data:'))
                .map((l) => l.slice(5).trimStart())
                .join('\n');
            if (data) {
                try {
                    msgs.push(JSON.parse(data));
                } catch {
                    msgs.push({ unparsed: data });
                }
            }
        }
        return msgs;
    }
    if (!text) return [];
    try {
        const j = JSON.parse(text);
        return Array.isArray(j) ? j : [j];
    } catch {
        return [{ unparsed: text }];
    }
}

let nextId = 1;
/** POST one JSON-RPC message. Returns {status, headers, messages, response (matching id), ms}. */
export async function rpc(method, params, { headers = {}, session, protocol, url = GW, notification = false, signal, id } = {}) {
    const msg = { jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) };
    if (!notification) msg.id = id ?? nextId++;
    const h = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers };
    if (session) h['mcp-session-id'] = session;
    if (protocol) h['mcp-protocol-version'] = protocol;
    const t0 = Date.now();
    const res = await fetch(url, { method: 'POST', headers: h, body: JSON.stringify(msg), signal });
    const text = await res.text();
    const messages = parseBody(text, res.headers.get('content-type') ?? '');
    return {
        status: res.status,
        headers: Object.fromEntries(res.headers.entries()),
        messages,
        response: messages.find((m) => m.id === msg.id) ?? messages.find((m) => m.result || m.error),
        text: text.slice(0, 2000),
        ms: Date.now() - t0
    };
}

export const INIT_PARAMS = (pv = '2025-06-18') => ({ protocolVersion: pv, capabilities: {}, clientInfo: { name: 'mcp01-gw-driver', version: '0.0.0' } });

/** Legacy handshake: initialize + notifications/initialized. Returns {session, init}. */
export async function legacyInit(headers, pv = '2025-06-18', url = GW) {
    const init = await rpc('initialize', INIT_PARAMS(pv), { headers, url });
    const session = init.headers['mcp-session-id'];
    if (init.status === 200) await rpc('notifications/initialized', undefined, { headers, session, protocol: pv, notification: true, url });
    return { session, init, pv };
}

export function readLog(name) {
    const f = `${LOG_DIR}/${name}.jsonl`;
    if (!existsSync(f)) return [];
    return readFileSync(f, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
}

/** Log entries for `name` with t >= since. */
export const logSince = (name, since) => readLog(name).filter((e) => e.t >= since);
export const toolCallsIn = (entries) => entries.filter((e) => e.kind === 'http').flatMap((e) => e.rpc.filter((r) => r.method === 'tools/call').map((r) => r.tool));
