// hola#814: a browser that cannot read /api/auth/config must never be shown a
// login method the install does not use. Only a real config response decides
// the mode; until then the login screen shows a retry state.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import { AuthProvider, SSO_SIGNED_OUT_KEY } from '../../hooks/useAuth';
import { Login } from '../../pages/Login';
import { AUTH_CONFIG_RETRY_MAX_MS } from '../../utils/auth-config';

const OIDC_CONFIG = {
  authRequired: true,
  mode: 'oidc',
  oidc: {
    issuer: 'https://auth.example.test/application/o/hola/',
    clientId: 'hola-dashboard',
    redirectUri: 'https://hola.example.test/auth/callback',
    audience: 'hola-dashboard',
    scopes: ['openid', 'profile', 'email'],
  },
};

type ConfigAnswer = () => Response | Promise<Response>;

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const networkError: ConfigAnswer = () => Promise.reject(new TypeError('Failed to fetch'));

let configCalls = 0;

/** Stub fetch: /api/auth/config answers from `answers` in order (the last one repeats). */
function stubFetch(answers: ConfigAnswer[]) {
  configCalls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/config')) {
        const answer = answers[Math.min(configCalls, answers.length - 1)];
        configCalls += 1;
        return answer();
      }
      if (url.includes('/api/auth/me')) return jsonResponse({ error: { code: 'UNAUTHORIZED' } }, 401);
      return jsonResponse({});
    }),
  );
}

const renderLogin = () =>
  render(
    <MemoryRouter>
      <AuthProvider>
        <Login />
      </AuthProvider>
    </MemoryRouter>,
  );

/** Let pending fetches and React updates settle, advancing fake time by `ms`. */
async function advance(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const keyForm = () => screen.queryByPlaceholderText('hola admin key');

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  // Only timers are faked: React's scheduler keeps running on its own.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('AuthProvider — auth config unreachable (hola#814)', () => {
  it('shows the retry state and never the admin-key form, however many retries fail', async () => {
    stubFetch([networkError]);
    renderLogin();
    await advance();

    expect(screen.getByRole('status')).toHaveTextContent('Can’t reach Hola, retrying…');
    expect(keyForm()).not.toBeInTheDocument();

    // Ten minutes of failures: still no key form, and the backoff stays bounded.
    for (let elapsed = 0; elapsed < 10 * 60_000; elapsed += 5_000) {
      await advance(5_000);
      expect(keyForm()).not.toBeInTheDocument();
      expect(screen.queryByText('Sign in with SSO')).not.toBeInTheDocument();
    }
    expect(screen.getByRole('status')).toHaveTextContent('Can’t reach Hola, retrying…');
    // 1+2+4+8+16 s, then every 30 s: about 25 attempts in ten minutes.
    expect(configCalls).toBeGreaterThan(15);
    expect(configCalls).toBeLessThan(30);

    // Once at the cap, exactly one attempt per cap interval.
    const before = configCalls;
    await advance(AUTH_CONFIG_RETRY_MAX_MS);
    expect(configCalls).toBe(before + 1);
  });

  it('treats 5xx answers as unreachable and keeps retrying', async () => {
    stubFetch([() => new Response('Bad Gateway', { status: 502 })]);
    renderLogin();
    await advance(60_000);
    expect(screen.getByRole('status')).toHaveTextContent('Can’t reach Hola, retrying…');
    expect(screen.getByRole('status')).toHaveTextContent('HTTP 502');
    expect(keyForm()).not.toBeInTheDocument();
  });

  it('shows the OIDC sign-in once the config arrives after several failures', async () => {
    // Skip the automatic SSO redirect so the manual button is what renders.
    window.sessionStorage.setItem(SSO_SIGNED_OUT_KEY, '1');
    stubFetch([
      networkError,
      () => new Response('Service Unavailable', { status: 503 }),
      networkError,
      networkError,
      () => jsonResponse(OIDC_CONFIG),
    ]);
    renderLogin();
    await advance();
    expect(screen.getByRole('status')).toBeInTheDocument();

    for (let i = 0; i < 6 && configCalls < 5; i++) {
      await advance(30_000);
      expect(keyForm()).not.toBeInTheDocument();
    }
    await advance();

    expect(configCalls).toBe(5);
    expect(screen.getByText('Sign in with SSO')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(keyForm()).not.toBeInTheDocument();
  });

  it('still shows the admin-key form on an install that really uses apikey', async () => {
    stubFetch([() => jsonResponse({ authRequired: true, mode: 'apikey' })]);
    renderLogin();
    await advance();
    expect(keyForm()).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('fetches immediately when Retry now is pressed', async () => {
    stubFetch([networkError, () => jsonResponse({ authRequired: true, mode: 'apikey' })]);
    renderLogin();
    await advance();
    expect(configCalls).toBe(1);

    const retry = screen.getByRole('button', { name: 'Retry now' });
    retry.focus();
    expect(retry).toHaveFocus();
    fireEvent.click(retry);
    await advance(); // no fake time passes: the retry does not wait for the backoff

    expect(configCalls).toBe(2);
    expect(keyForm()).toBeInTheDocument();
  });

  it('shows a clear error, not a login form, when something other than Hola answers', async () => {
    // A captive portal or proxy page: 200 with HTML, then a proxy 404.
    stubFetch([
      () => new Response('<html>Sign in to Wi-Fi</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      () => new Response('404 page not found', { status: 404 }),
    ]);
    renderLogin();
    await advance();
    expect(screen.getByRole('status')).toHaveTextContent('Hola sent an unexpected response, retrying…');
    expect(screen.getByRole('status')).toHaveTextContent('response was not JSON');
    expect(keyForm()).not.toBeInTheDocument();

    await advance(1_000);
    expect(configCalls).toBe(2);
    expect(screen.getByRole('status')).toHaveTextContent('HTTP 404');
    expect(keyForm()).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry now' })).toBeInTheDocument();
  });

  it('does not accept an oidc answer that lacks the client settings', async () => {
    stubFetch([() => jsonResponse({ authRequired: true, mode: 'oidc' })]);
    renderLogin();
    await advance();
    expect(screen.getByRole('status')).toHaveTextContent('Hola sent an unexpected response, retrying…');
    expect(keyForm()).not.toBeInTheDocument();
  });

  it('leaves no timers behind after unmount', async () => {
    stubFetch([networkError]);
    const { unmount } = renderLogin();
    await advance(3_000);
    expect(screen.getByRole('status')).toBeInTheDocument();

    unmount();
    expect(vi.getTimerCount()).toBe(0);
    const calls = configCalls;
    await advance(10 * 60_000);
    expect(configCalls).toBe(calls);
  });

  it('leaves no timers behind when unmounted mid-fetch', async () => {
    let started = false;
    stubFetch([
      () => {
        started = true;
        return new Promise<Response>(() => {});
      },
    ]);
    const { unmount } = renderLogin();
    await advance();
    expect(started).toBe(true);

    unmount();
    await advance();
    expect(vi.getTimerCount()).toBe(0);
  });
});
