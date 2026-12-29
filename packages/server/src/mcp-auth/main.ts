/**
 * The Hola MCP auth adapter's process (plan D04-1): the gateway's ext_authz
 * target. `POST /check` decides one request from the two credential headers
 * and the `origin` header;
 * `GET /healthz` answers 200 with no body. All I/O of the adapter is here.
 *
 * Files it reads (read-only mount, re-read on change): `store.json`,
 * `config.json`, `introspection.secret` under `MCP_AUTH_DIR`. The one file it
 * writes is `usage.json` in `MCP_AUTH_USAGE_DIR`.
 *
 * It imports only `node:*`, `jose` and the pure foundation modules; a test
 * enforces that boundary. It never reaches Authentik or anything else by a
 * platform name: every URL comes from `config.json`.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';

import { MCP_ADAPTER_PORT } from '../services/core/mcp/types';
import { configReader, secretReader } from './config-reader';
import { decide, type DecideDeps, type Decision } from './decide';
import { createIntrospector } from './introspection';
import { createJwtVerifier } from './jwt';
import { decisionLine, eventLine, newCorrelationId } from './log';
import { storeReader } from './store-reader';
import { createUsageRecorder, type UsageRecorder } from './usage';

export interface AdapterOptions {
  /** Read-only directory with `store.json`, `config.json`, `introspection.secret`. */
  dir: string;
  /** The adapter's own writable directory (`usage.json`). */
  usageDir: string;
  port: number;
  host?: string;
  /** Log sink; one line per call. */
  out?: (line: string) => void;
}

export interface RunningAdapter {
  server: Server;
  port: number;
  usage: UsageRecorder;
  close(): Promise<void>;
}

const JSON_HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' } as const;

function body(d: Decision): string {
  if (d.status === 200) return JSON.stringify({ profile: d.profile, principal: d.principal });
  return JSON.stringify({ error: d.error ?? 'invalid_token', error_description: d.reason });
}

export function startAdapter(options: AdapterOptions): Promise<RunningAdapter> {
  const out = options.out ?? ((line: string) => void process.stdout.write(`${line}\n`));
  const readStore = storeReader(join(options.dir, 'store.json'));
  const readConfig = configReader(join(options.dir, 'config.json'));
  const readSecret = secretReader(join(options.dir, 'introspection.secret'));
  const usage = createUsageRecorder({
    dir: options.usageDir,
    known: () => {
      const s = readStore();
      return s.ok ? new Set(s.value.tokens.keys()) : undefined;
    },
    onError: (reason) => out(eventLine('usage-error', reason)),
  });
  const deps: DecideDeps = {
    now: () => new Date(),
    store: readStore,
    config: readConfig,
    verifyJwt: createJwtVerifier(),
    introspect: createIntrospector({ secret: readSecret }),
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    req.resume(); // the body is ignored
    const path = new URL(req.url ?? '/', 'http://adapter').pathname;
    if (path === '/healthz') {
      res.writeHead(req.method === 'GET' || req.method === 'HEAD' ? 200 : 405, { 'cache-control': 'no-store' }).end();
      return;
    }
    if (path !== '/check') {
      res.writeHead(404, JSON_HEADERS).end(JSON.stringify({ error: 'not_found' }));
      return;
    }
    const started = performance.now();
    const header = (name: string): string | undefined => {
      const v = req.headers[name];
      return Array.isArray(v) ? v.join(', ') : v;
    };
    const decision = await decide(
      { authorization: header('authorization'), apiKey: header('x-api-key'), origin: header('origin') },
      deps,
    );
    if (decision.status === 200 && decision.tokenId) usage.record(decision.tokenId);
    const store = readStore();
    out(
      decisionLine({
        time: new Date().toISOString(),
        correlationId: newCorrelationId(),
        status: decision.status,
        reason: decision.reason,
        profile: decision.profile,
        principal: decision.principal,
        tokenId: decision.tokenId,
        via: decision.via,
        revision: store.ok ? store.value.store.revision : undefined,
        latencyMs: Math.round(performance.now() - started),
      }),
    );
    const headers: Record<string, string> = { ...JSON_HEADERS };
    if (decision.challenge) headers['www-authenticate'] = decision.challenge;
    res.writeHead(decision.status, headers).end(body(decision));
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(503, JSON_HEADERS);
      res.end(JSON.stringify({ error: 'temporarily_unavailable', error_description: 'adapter-error' }));
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host ?? '0.0.0.0', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : options.port;
      out(eventLine('listening', String(port)));
      resolve({
        server,
        port,
        usage,
        close: () =>
          new Promise<void>((done) => {
            usage.stop();
            server.close(() => done());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}

if (import.meta.main) {
  const env = process.env;
  startAdapter({
    dir: env.MCP_AUTH_DIR || '/etc/hola-mcp-auth',
    usageDir: env.MCP_AUTH_USAGE_DIR || '/var/lib/hola-mcp-auth',
    port: Number(env.MCP_AUTH_PORT) || MCP_ADAPTER_PORT,
  }).catch((error: unknown) => {
    process.stderr.write(`${eventLine('start-failed', (error as NodeJS.ErrnoException)?.code ?? 'error')}\n`);
    process.exit(1);
  });
}
