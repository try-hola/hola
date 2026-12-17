// Headless Authentik sign-in and token minting for the auth PoC (test harness only).
// The sign-in loop follows bin/lib/authentik-login.mjs (identification -> password ->
// consent). Passwords are typed into the form only; nothing here logs a secret or token.
import { createHash, randomBytes } from 'node:crypto';

import { createRequire } from 'node:module';

// Playwright + Chromium are the preinstalled harness copies (resolved via NODE_PATH, which
// ESM imports ignore); see README "Reproduction" for the version used.
const { chromium } = createRequire(import.meta.url)('playwright');

import { AUTH_HOST, AUTH_ORIGIN, chromiumArgs } from './net.mjs';

export const b64url = (buf) => Buffer.from(buf).toString('base64url');
export function pkcePair() {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
}
export function decodeJwt(jwt) {
  const [h, p] = jwt.split('.');
  return { header: JSON.parse(Buffer.from(h, 'base64url')), payload: JSON.parse(Buffer.from(p, 'base64url')) };
}

export async function launchBrowser() {
  // Drop *_proxy vars so Chromium talks to the local bridge directly (the test names are
  // not internet hosts and must never be sent to an egress proxy).
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_proxy$/i.test(k)));
  const browser = await chromium.launch({ args: chromiumArgs(), env });
  return browser;
}

/**
 * Drive `url` (an Authentik authorize URL) in a browser context until the browser is sent to
 * `callbackPrefix` (intercepted, never fetched). Returns { callbackUrl } or { errorText } when
 * Authentik shows an error/denial instead of redirecting.
 */
export async function authorizeInBrowser(context, url, { user, password, callbackPrefix, timeoutMs = 60_000 }) {
  let callbackUrl;
  // Authentik answers the authorize request with an HTTP redirect, which Playwright routing
  // cannot intercept; so, like a real CLI client, listen on the loopback redirect URI.
  const cb = await loopbackListener(callbackPrefix);
  cb.onHit = (u) => { callbackUrl = u; };
  const page = await context.newPage();
  const hostPrefix = (() => { try { const u = new URL(callbackPrefix); return u.hostname === '127.0.0.1' ? null : callbackPrefix; } catch { return null; } })();
  const routeGlob = hostPrefix ? `${hostPrefix}**` : null;
  const handler = async (route) => { callbackUrl = route.request().url(); await route.fulfill({ status: 200, body: 'ok' }); };
  // A redirect hop is not routable either; observe the request instead (the hop still reaches
  // Traefik, which answers 404 for this fictitious host; the code is redeemed by the harness).
  const onRequest = (req) => { if (hostPrefix && req.url().startsWith(hostPrefix)) callbackUrl = req.url(); };
  if (routeGlob) { await context.route(routeGlob, handler); context.on('request', onRequest); }
  try {
    await page.goto(url).catch(() => {});
    await page.waitForLoadState('networkidle').catch(() => {});
    const deadline = Date.now() + timeoutMs;
    let userTries = 0; let pwTries = 0;
    while (Date.now() < deadline) {
      if (callbackUrl) return { callbackUrl };
      const onAuth = (() => { try { return new URL(page.url()).host === AUTH_HOST; } catch { return false; } })();
      const uid = page.locator('input[name="uidField"]');
      const pw = page.locator('input[name="password"]');
      // The flow executor re-renders stages; re-fill (bounded) if a stage is still showing.
      if (userTries < 4 && await uid.isVisible().catch(() => false)) {
        await page.waitForTimeout(userTries ? 1500 : 500);
        if (!(await uid.isVisible().catch(() => false))) continue;
        await uid.fill(user); await page.keyboard.press('Enter'); userTries++; await page.waitForTimeout(1500); continue;
      }
      if (pwTries < 4 && await pw.isVisible().catch(() => false)) {
        await page.waitForTimeout(500);
        await pw.fill(password);
        if ((await pw.inputValue()) !== password) await pw.fill(password);
        await page.keyboard.press('Enter'); pwTries++; await page.waitForTimeout(1500); continue;
      }
      const cont = page.getByRole('button', { name: /^(continue|consent|authorize|allow|accept)/i }).first();
      if (onAuth && await cont.isEnabled().catch(() => false)) { await cont.click(); await page.waitForTimeout(1200); continue; }
      // Authentik renders policy denials / request errors as an access-denied or error card.
      const body = onAuth ? await page.locator('body').innerText().catch(() => '') : '';
      const denied = /permission denied|request has been denied|access denied|not allowed|redirect uri error|error/i;
      if (onAuth && denied.test(body) && !(await uid.isVisible().catch(() => false)) && !(await pw.isVisible().catch(() => false))) {
        // Shadow-DOM text is not in body.innerText; pull the ak-stage text explicitly.
        const txt = await page.evaluate(() => {
          const walk = (n, out) => { if (!n) return; if (n.shadowRoot) walk(n.shadowRoot, out); for (const c of n.childNodes ?? []) { if (c.nodeType === 3) out.push(c.textContent); else walk(c, out); } return out; };
          return walk(document.body, []).map(s => s.trim()).filter(Boolean).join(' | ');
        }).catch(() => body);
        if (/denied|error|not allowed|PKCE|redirect/i.test(txt)) return { errorText: txt.slice(0, 600) };
      }
      await page.waitForTimeout(500);
    }
    const txt = await page.evaluate(() => {
      const walk = (n, out) => { if (!n) return; if (n.shadowRoot) walk(n.shadowRoot, out); for (const c of n.childNodes ?? []) { if (c.nodeType === 3) out.push(c.textContent); else walk(c, out); } return out; };
      return walk(document.body, []).map(s => s.trim()).filter(Boolean).join(' | ');
    }).catch(() => '');
    return { errorText: `timeout at ${page.url().split('?')[0]}: ${txt.slice(0, 600)}` };
  } finally {
    if (routeGlob) { await context.unroute(routeGlob, handler).catch(() => {}); context.off('request', onRequest); }
    cb.onHit = null;
    await page.close().catch(() => {});
  }
}

const listeners = new Map();
/** A loopback HTTP listener for a redirect URI prefix like http://127.0.0.1:33418/ (reused per port). */
async function loopbackListener(prefix) {
  let u; try { u = new URL(prefix); } catch { return { onHit: null }; }
  if (u.hostname !== '127.0.0.1') return { onHit: null };
  if (listeners.has(u.port)) return listeners.get(u.port);
  const { createServer } = await import('node:http');
  const state = { onHit: null };
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' }).end('mcp01 auth PoC: you can close this window');
    state.onHit?.(`http://127.0.0.1:${u.port}${req.url}`);
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(Number(u.port), '127.0.0.1', resolve));
  server.unref();
  state.server = server;
  listeners.set(u.port, state);
  return state;
}
export function closeLoopbackListeners() { for (const s of listeners.values()) s.server?.close(); listeners.clear(); }

export function authorizeUrl({ clientId, redirectUri, scope = 'openid profile email hola:mcp', pkce = 'S256', challenge, resource, state = b64url(randomBytes(8)), extra = {} }) {
  const u = new URL(`${AUTH_ORIGIN}/application/o/authorize/`);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('scope', scope);
  u.searchParams.set('state', state);
  if (pkce === 'S256') { u.searchParams.set('code_challenge', challenge); u.searchParams.set('code_challenge_method', 'S256'); }
  if (pkce === 'plain') { u.searchParams.set('code_challenge', challenge); u.searchParams.set('code_challenge_method', 'plain'); }
  if (pkce === 'plain-implicit') { u.searchParams.set('code_challenge', challenge); }
  if (resource) u.searchParams.set('resource', resource);
  for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v);
  return u.toString();
}

export async function exchangeCode({ clientId, clientSecret, code, redirectUri, verifier, resource }) {
  const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId });
  if (verifier) body.set('code_verifier', verifier);
  if (clientSecret) body.set('client_secret', clientSecret);
  if (resource) body.set('resource', resource);
  const res = await fetch(`${AUTH_ORIGIN}/application/o/token/`, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

/** Full authorization-code flow in `context`; returns { tokens, authorize, exchange }. */
export async function mintTokens(context, { app, clientSecret, user, password, redirectUri, pkce = 'S256', resource, scope, verifierOverride, extra }) {
  const { verifier, challenge } = pkcePair();
  const url = authorizeUrl({ clientId: app.clientId, redirectUri, scope, pkce, challenge: pkce === 'plain' || pkce === 'plain-implicit' ? verifier : challenge, resource, extra });
  const authz = await authorizeInBrowser(context, url, { user, password, callbackPrefix: redirectUri.replace(/\/[^/]*$/, '/') });
  if (!authz.callbackUrl) return { authorize: authz };
  const cb = new URL(authz.callbackUrl);
  if (cb.searchParams.get('error')) return { authorize: { error: cb.searchParams.get('error'), error_description: cb.searchParams.get('error_description') } };
  const exchange = await exchangeCode({ clientId: app.clientId, clientSecret, code: cb.searchParams.get('code'), redirectUri, verifier: pkce ? (verifierOverride ?? verifier) : undefined, resource });
  return { authorize: { ok: true }, exchange, tokens: exchange.status === 200 ? exchange.json : undefined };
}
