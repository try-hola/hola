import { lazy } from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LazyPage } from '../../components/routing/LazyPage';

describe('LazyPage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows a loading status until the page code arrives', async () => {
    let arrive!: (module: { default: () => React.JSX.Element }) => void;
    const Page = lazy(() => new Promise<{ default: () => React.JSX.Element }>((resolve) => (arrive = resolve)));
    render(
      <LazyPage>
        <Page />
      </LazyPage>,
    );

    expect(screen.getByRole('status', { name: 'Loading page' })).toBeInTheDocument();
    arrive({ default: () => <h1>The page</h1> });
    expect(await screen.findByRole('heading', { name: 'The page' })).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('offers a reload when the page code cannot be fetched', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Page = lazy(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module')));
    render(
      <>
        <nav>Navigation</nav>
        <LazyPage>
          <Page />
        </LazyPage>
      </>,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('This page could not be shown');
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(screen.getByText('Navigation')).toBeInTheDocument();
  });
});
