// MCP client for the `mcp` phase of bin/vm-qualify (spec 002, slice 07). TEST-HARNESS ONLY.
//
//   rpc   --url U [--key-file F] [--auth apikey|bearer] [--version V] [--method M] [--params JSON]
//         [--host H] [--header 'name: value']... [--timeout MS]
//   burst --url U --key-file F --count N --tool NAME
//   sdk   --url U --key-file F --auth apikey|bearer --major 1|2 --sdk-dir DIR --tool NAME
//
// One JSON line on stdout. A credential is only ever read from a file and is never printed.
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [command, ...rest] = process.argv.slice(2);
const opts = { header: [] };
for (let i = 0; i < rest.length; i += 2) {
  const name = rest[i].replace(/^--/, '');
  if (name === 'header') opts.header.push(rest[i + 1]);
  else opts[name] = rest[i + 1];
}

const out = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const credential = () => (opts['key-file'] ? readFileSync(opts['key-file'], 'utf8').trim() : undefined);

function authHeaders() {
  const key = credential();
  if (!key) return {};
  return opts.auth === 'bearer' ? { authorization: `Bearer ${key}` } : { 'x-api-key': key };
}

/** One POST; a transport failure or a timeout is `status: 0`, never a throw. */
function post(body, timeoutMs) {
  const url = new URL(opts.url);
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': opts.version ?? '2025-06-18',
    ...authHeaders(),
  };
  for (const line of opts.header) {
    const at = line.indexOf(':');
    headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
  }
  if (opts.host) headers.host = opts.host;
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve) => {
    const started = Date.now();
    const done = (status, text, resHeaders = {}) =>
      resolve({ status, text, headers: resHeaders, ms: Date.now() - started });
    const req = lib.request(url, { method: 'POST', headers, servername: url.hostname }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => done(res.statusCode ?? 0, Buffer.concat(chunks).toString('utf8'), res.headers));
      res.on('error', () => done(0, ''));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', () => done(0, ''));
    req.end(body);
  });
}

function parse(text) {
  const data = /^data: (.*)$/m.exec(text);
  try {
    return JSON.parse(data ? data[1] : text);
  } catch {
    return undefined;
  }
}

let nextId = 1;
const message = (method, params) =>
  JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, ...(params ? { params } : {}) });

async function rpc() {
  const method = opts.method ?? 'tools/list';
  const params = opts.params ? JSON.parse(opts.params) : undefined;
  const answer = await post(message(method, params), Number(opts.timeout ?? 30000));
  const body = parse(answer.text);
  out({
    status: answer.status,
    ms: answer.ms,
    bytes: answer.text.length,
    wwwAuthenticate: answer.headers['www-authenticate'] ?? null,
    tools: body?.result?.tools?.map((t) => t.name) ?? null,
    ok: body?.result !== undefined && body?.result?.isError !== true,
    error: body?.error?.message ?? null,
    protocolVersion: body?.result?.protocolVersion ?? null,
    body: answer.text.slice(0, 2000),
  });
}

async function burst() {
  const count = Number(opts.count);
  const answers = await Promise.all(
    Array.from({ length: count }, () =>
      post(message('tools/call', { name: opts.tool, arguments: {} }), 180000),
    ),
  );
  const status = (s) => answers.filter((a) => a.status === s).length;
  out({
    n: count,
    accepted: status(200),
    refused429: status(429),
    other: count - status(200) - status(429),
    slowestMs: Math.max(...answers.map((a) => a.ms)),
  });
}

/** The released SDK clients, installed at the frozen versions in `--sdk-dir`. */
async function sdk() {
  const require = createRequire(join(opts['sdk-dir'], 'package.json'));
  const load = (id) => import(pathToFileURL(require.resolve(id)).href);
  let Client;
  let Transport;
  if (opts.major === '1') {
    ({ Client } = await load('@modelcontextprotocol/sdk/client/index.js'));
    ({ StreamableHTTPClientTransport: Transport } = await load(
      '@modelcontextprotocol/sdk/client/streamableHttp.js',
    ));
  } else {
    ({ Client, StreamableHTTPClientTransport: Transport } = await load('@modelcontextprotocol/client'));
  }
  const client = new Client({ name: 'hola-qualify', version: '1.0.0' });
  await client.connect(new Transport(new URL(opts.url), { requestInit: { headers: authHeaders() } }));
  const listed = await client.listTools();
  const called = await client.callTool({ name: opts.tool, arguments: {} });
  await client.close();
  out({ tools: listed.tools.length, called: called.isError !== true });
}

const commands = { rpc, burst, sdk };
if (!commands[command]) {
  process.stderr.write('usage: mcp-client.mjs rpc|burst|sdk [--name value]...\n');
  process.exit(2);
}
commands[command]().catch((error) => {
  // The message only: an SDK error can carry request headers in its other fields.
  process.stderr.write(`mcp-client: ${String(error?.message ?? error).replace(/hola_mcp_\S+/g, '<token>')}\n`);
  process.exit(1);
});
