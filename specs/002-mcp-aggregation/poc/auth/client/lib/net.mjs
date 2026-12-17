// Network plumbing for the harness (test only). The deterministic *.mcp01.test names
// resolve to the Traefik container's address on the mcp01-auth-net bridge; TLS is verified
// against the throwaway test CA in .run/tls/ca.pem (never a verification bypass).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Agent, fetch as undiciFetch, setGlobalDispatcher } from 'undici';

export const POC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// MCP01_RUN_DIR / MCP01_TRAEFIK / MCP01_NET let poc/combined reuse this module against its own
// mcp01-cmb-* stack; unset, the auth PoC's own names apply unchanged.
export const RUN_DIR = process.env.MCP01_RUN_DIR ?? path.join(POC_DIR, '.run');
const TRAEFIK = process.env.MCP01_TRAEFIK ?? 'mcp01-auth-traefik';
const TRAEFIK_NET = process.env.MCP01_NET ?? 'mcp01-auth-net';
export const CA_PEM = path.join(RUN_DIR, 'tls/ca.pem');

export const AUTH_HOST = 'auth.mcp01.test';
export const MCP_HOST = 'mcp.mcp01.test';
export const AUTH_ORIGIN = `https://${AUTH_HOST}`;
export const MCP_ORIGIN = `https://${MCP_HOST}`;
export const MCP_RESOURCE = `${MCP_ORIGIN}/mcp`;

export function traefikIp() {
  return execFileSync('docker', [
    'inspect', '-f', `{{(index .NetworkSettings.Networks "${TRAEFIK_NET}").IPAddress}}`, TRAEFIK,
  ]).toString().trim();
}

let installed = false;
/** Route *.mcp01.test to Traefik and trust the test CA for every fetch in this process. */
export function installNetwork() {
  if (installed) return;
  const ip = traefikIp();
  const agent = new Agent({
    connect: {
      ca: readFileSync(CA_PEM),
      lookup: (hostname, opts, cb) => {
        if (hostname.endsWith('.mcp01.test')) {
          if (opts && opts.all) return cb(null, [{ address: ip, family: 4 }]);
          return cb(null, ip, 4);
        }
        return cb(new Error(`harness refuses to resolve non-test host ${hostname}`));
      },
    },
  });
  setGlobalDispatcher(agent);
  globalThis.fetch = (input, init) => undiciFetch(input, { ...init, dispatcher: agent });
  installed = true;
}

/** Chromium flags: resolve the test names to Traefik, bypass the agent proxy for them, and
 * trust exactly the test leaf (SPKI pin — the spec 009 browser pattern). */
export function chromiumArgs() {
  const ip = traefikIp();
  const spki = execFileSync('sh', ['-c',
    `openssl x509 -in '${path.join(RUN_DIR, 'tls/leaf.pem')}' -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`,
  ]).toString().trim();
  return [
    `--host-resolver-rules=MAP *.mcp01.test ${ip}`,
    '--no-proxy-server',
    `--ignore-certificate-errors-spki-list=${spki}`,
  ];
}

export function readJson(p) { return JSON.parse(readFileSync(p, 'utf8')); }
