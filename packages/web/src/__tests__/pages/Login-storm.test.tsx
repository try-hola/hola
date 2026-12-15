// hola#452 / spec 016 US4, SC-006: no authorization storm after the server
// rejects a fresh sign-in.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import { Login } from '../../pages/Login';
import {
  FRESH_LOGIN_WINDOW_MS,
  SSO_BACKOFF_MS,
  SSO_REJECTED_KEY,
  markFreshLogin,
  mayAutoRedirect,
  noteAutoRedirect,
  recordUnauthorized,
} from '../../utils/sso-guard';

const login = vi.fn();
vi.mock('../../hooks/useAuth', async (importActual) => {
  const actual = await importActual<typeof import('../../hooks/useAuth')>();
  return {
    ...actual,
    useAuth: () => ({ status: 'unauthenticated', mode: 'oidc', loginError: null, user: null, login, logout: vi.fn(), completeOidcLogin: vi.fn() }),
  };
});

const renderLogin = () => render(<MemoryRouter><Login /></MemoryRouter>);

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
});

describe('sso-guard', () => {
  it('a 401 within the window after a fresh sign-in is a rejection; later ones are not', () => {
    markFreshLogin(1_000);
    expect(recordUnauthorized(1_000 + FRESH_LOGIN_WINDOW_MS + 1)).toBe(false);
    markFreshLogin(10_000);
    expect(recordUnauthorized(10_500)).toBe(true);
    expect(mayAutoRedirect(10_500 + 10 * SSO_BACKOFF_MS)).toBe(false);
  });

  it('allows at most one automatic redirect per back-off window', () => {
    expect(mayAutoRedirect(0)).toBe(true);
    noteAutoRedirect(0);
    expect(mayAutoRedirect(SSO_BACKOFF_MS - 1)).toBe(false);
    expect(mayAutoRedirect(SSO_BACKOFF_MS)).toBe(true);
    expect(SSO_BACKOFF_MS).toBeGreaterThanOrEqual(30_000);
  });
});

describe('Login after a rejected sign-in', () => {
  it('does not redirect on its own; explains and offers Try again', async () => {
    window.sessionStorage.setItem(SSO_REJECTED_KEY, String(Date.now()));
    renderLogin();
    expect(await screen.findByRole('alert')).toHaveTextContent('did not accept your sign-in');
    expect(screen.getByRole('alert')).toHaveTextContent('hola doctor');
    expect(login).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    expect(window.sessionStorage.getItem(SSO_REJECTED_KEY)).toBeNull();
  });

  it('a simulated loop (login → 401 → /login, repeated) redirects once per window', async () => {
    // First visit: auto-redirects once.
    const first = renderLogin();
    await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    first.unmount();
    // Back on /login within the window (the IdP answered instantly and the
    // server 401'd without a fresh-login mark): no second automatic redirect.
    for (let i = 0; i < 5; i++) {
      const again = renderLogin();
      expect(await screen.findByText('Sign in with SSO')).toBeInTheDocument();
      again.unmount();
    }
    expect(login).toHaveBeenCalledTimes(1);
  });
});
