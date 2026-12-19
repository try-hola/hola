import { render, screen, cleanup } from '@testing-library/react';
import { describe, it, expect, afterEach } from 'vitest';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

import { PlatformCapabilitiesCard } from '../../pages/Settings';

afterEach(cleanup);

describe('Settings → Platform capabilities (MCP)', () => {
  it('links to the MCP settings page', () => {
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <Routes>
          <Route path="/settings" element={<PlatformCapabilitiesCard />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText('Platform capabilities')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /manage mcp/i })).toHaveAttribute('href', '/settings/mcp');
  });
});
