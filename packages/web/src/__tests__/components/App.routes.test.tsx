import type { ReactNode } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The route table only: auth, the shell and the pages are stand-ins.
vi.mock('../../hooks/useAuth', () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => children,
  useAuth: () => ({ status: 'authenticated', configIssue: null, retryConfig: () => {} }),
}));
vi.mock('../../components/layout/AppShell', () => ({
  AppShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock('../../pages/Dashboard', () => ({ Dashboard: () => 'page: Dashboard' }));
vi.mock('../../pages/Apps', () => ({ Apps: () => 'page: Apps' }));
vi.mock('../../pages/Catalog', () => ({ Catalog: () => 'page: Catalog' }));
vi.mock('../../pages/Deployments', () => ({ Deployments: () => 'page: Deployments' }));
vi.mock('../../pages/DeploymentDetail', () => ({ DeploymentDetail: () => 'page: DeploymentDetail' }));
vi.mock('../../pages/InstallWizard', () => ({ InstallWizard: () => 'page: InstallWizard' }));
vi.mock('../../pages/Backups', () => ({ Backups: () => 'page: Backups' }));
vi.mock('../../pages/Notifications', () => ({ Notifications: () => 'page: Notifications' }));
vi.mock('../../pages/Settings', () => ({ Settings: () => 'page: Settings' }));
vi.mock('../../pages/Sessions', () => ({ Sessions: () => 'page: Sessions' }));
vi.mock('../../pages/McpSettings', () => ({ McpSettings: () => 'page: McpSettings' }));

const { default: App } = await import('../../App');

describe('App routes', () => {
  afterEach(() => {
    cleanup();
    window.history.pushState({}, '', '/');
  });

  it.each([
    ['/', 'Apps'],
    ['/apps', 'Apps'],
    ['/dashboard', 'Dashboard'],
    ['/catalog', 'Catalog'],
    ['/catalog/demo/install', 'InstallWizard'],
    ['/install/ref', 'InstallWizard'],
    ['/deployments', 'Deployments'],
    ['/deployments/abc', 'DeploymentDetail'],
    ['/backups', 'Backups'],
    ['/notifications', 'Notifications'],
    ['/settings', 'Settings'],
    ['/settings/sessions', 'Sessions'],
    ['/settings/mcp', 'McpSettings'],
  ])('loads the page for %s', async (url, name) => {
    window.history.pushState({}, '', url);
    render(<App />);

    expect(await screen.findByText(`page: ${name}`)).toBeInTheDocument();
  });
});
