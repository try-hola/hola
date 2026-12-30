// hola#814: the app gate must not redirect to /login (which would have to pick
// a login form) while the auth config cannot be read.
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import { RequireAuth } from '../../components/auth/RequireAuth';
import type { AuthConfigIssue } from '../../hooks/useAuth';

let authState: { status: string; configIssue: AuthConfigIssue | null };

vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ ...authState, retryConfig: vi.fn() }),
}));

const renderGate = () =>
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/login" element={<div>login page</div>} />
        <Route
          path="/"
          element={
            <RequireAuth>
              <div>the app</div>
            </RequireAuth>
          }
        />
      </Routes>
    </MemoryRouter>,
  );

describe('RequireAuth — auth config unreachable', () => {
  it('shows the retry state instead of redirecting to the login page', () => {
    authState = {
      status: 'loading',
      configIssue: { problem: 'unreachable', detail: 'HTTP 502', failures: 1, retryInMs: 1000, checking: false },
    };
    renderGate();
    expect(screen.getByRole('status')).toHaveTextContent('Can’t reach Hola, retrying…');
    expect(screen.getByRole('button', { name: 'Retry now' })).toBeInTheDocument();
    expect(screen.queryByText('login page')).not.toBeInTheDocument();
    expect(screen.queryByText('the app')).not.toBeInTheDocument();
  });

  it('redirects to the login page once the config says the user is signed out', () => {
    authState = { status: 'unauthenticated', configIssue: null };
    renderGate();
    expect(screen.getByText('login page')).toBeInTheDocument();
  });
});
