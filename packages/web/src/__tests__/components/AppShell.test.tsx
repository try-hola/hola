import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { AppShell } from '../../components/layout/AppShell';
import { SIDEBAR_ID } from '../../components/layout/Sidebar';
import { DESKTOP_MEDIA_QUERY } from '../../hooks/useMediaQuery';

vi.mock('../../hooks/useGlobalEvents', () => ({ useGlobalEvents: () => {} }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ applied: 'dark', toggle: () => {} }) }));
vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ user: { name: 'Admin' }, mode: 'none', logout: async () => {} }),
}));
vi.mock('../../utils/api-hybrid', () => ({
  api: {
    system: {
      updateCheck: async () => ({ current: '0.9.0', latest: '0.9.0', updateAvailable: false, releaseUrl: null }),
    },
  },
}));

/** Make `(min-width: 48rem)` match (desktop) or not (phone), as the browser would. */
function setViewport(desktop: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: desktop && query === DESKTOP_MEDIA_QUERY,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

function CurrentPath() {
  const location = useLocation();
  return <div data-testid="current-path">{location.pathname}</div>;
}

function shell(path = '/apps') {
  return (
    <MemoryRouter initialEntries={[path]}>
      <AppShell>
        <Routes>
          <Route path="*" element={<CurrentPath />} />
        </Routes>
      </AppShell>
    </MemoryRouter>
  );
}

function renderShell(path = '/apps') {
  return render(shell(path));
}

const menuButton = () => screen.getByRole('button', { name: 'Open navigation' });
const sidebar = () => document.getElementById(SIDEBAR_ID) as HTMLElement;

function openDrawer() {
  fireEvent.click(menuButton());
  expect(menuButton()).toHaveAttribute('aria-expanded', 'true');
}

function expectClosed() {
  expect(menuButton()).toHaveAttribute('aria-expanded', 'false');
  expect(sidebar()).toHaveAttribute('inert');
  expect(screen.queryByTestId('mobile-nav-backdrop')).not.toBeInTheDocument();
  expect(document.body.style.overflow).toBe('');
  expect(document.documentElement.style.overflow).toBe('');
}

describe('AppShell navigation drawer (below md)', () => {
  const originalMatchMedia = window.matchMedia;
  beforeEach(() => setViewport(false));
  afterEach(() => {
    window.matchMedia = originalMatchMedia;
  });

  it('starts closed, with the menu button wired to the drawer', () => {
    renderShell();
    expect(menuButton()).toHaveAttribute('aria-controls', SIDEBAR_ID);
    expectClosed();
    // The desktop-only collapse control is not offered inside the drawer.
    expect(within(sidebar()).queryByText('Collapse')).not.toBeInTheDocument();
  });

  it('opens from the menu button: focus moves in, the page behind stops scrolling', () => {
    renderShell();
    openDrawer();
    expect(sidebar()).not.toHaveAttribute('inert');
    expect(screen.getByTestId('mobile-nav-backdrop')).toBeInTheDocument();
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.documentElement.style.overflow).toBe('hidden');
    expect(sidebar()).toContainElement(document.activeElement as HTMLElement);
    expect(within(sidebar()).getByRole('link', { name: /Apps/ })).toHaveAttribute('aria-current', 'page');
  });

  it('closes on a backdrop tap and returns focus to the menu button', () => {
    renderShell();
    openDrawer();
    fireEvent.click(screen.getByTestId('mobile-nav-backdrop'));
    expectClosed();
    expect(menuButton()).toHaveFocus();
  });

  it('closes on Escape and returns focus to the menu button', () => {
    renderShell();
    openDrawer();
    fireEvent.keyDown(document, { key: 'Escape' });
    expectClosed();
    expect(menuButton()).toHaveFocus();
  });

  it('closes from its own close button', () => {
    renderShell();
    openDrawer();
    fireEvent.click(within(sidebar()).getByRole('button', { name: 'Close navigation' }));
    expectClosed();
    expect(menuButton()).toHaveFocus();
  });

  it('closes when a navigation link is followed', () => {
    renderShell('/apps');
    openDrawer();
    fireEvent.click(within(sidebar()).getByRole('link', { name: /Deployments/ }));
    expect(screen.getByTestId('current-path')).toHaveTextContent('/deployments');
    expectClosed();
  });

  it('forgets an open drawer once the sidebar docks, so narrowing again does not reopen it', () => {
    const { rerender } = renderShell();
    openDrawer();

    // Widen past md (a phone turned to landscape): the sidebar docks.
    setViewport(true);
    rerender(shell());
    expect(sidebar()).not.toHaveAttribute('inert');
    expect(document.body.style.overflow).toBe('');

    // Narrow again: the drawer stays closed until it is asked for.
    setViewport(false);
    rerender(shell());
    expectClosed();
  });

  it('keeps Tab focus inside the open drawer', () => {
    renderShell();
    openDrawer();
    const focusables = Array.from(sidebar().querySelectorAll<HTMLElement>('a[href], button:not([disabled])'));
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    expect(first).toHaveFocus();

    act(() => last.focus());
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(first).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
  });
});

describe('AppShell sidebar (md and up)', () => {
  const originalMatchMedia = window.matchMedia;
  beforeEach(() => setViewport(true));
  afterEach(() => {
    window.matchMedia = originalMatchMedia;
  });

  it('is docked, reachable and keeps the Collapse control', () => {
    renderShell();
    expect(sidebar()).not.toHaveAttribute('inert');
    expect(within(sidebar()).queryByRole('button', { name: 'Close navigation' })).not.toBeInTheDocument();
    expect(within(sidebar()).getByText('Dashboard')).toBeInTheDocument();

    fireEvent.click(within(sidebar()).getByText('Collapse'));
    // Collapsed to the icon rail: labels go, the links stay.
    expect(within(sidebar()).queryByText('Dashboard')).not.toBeInTheDocument();
    expect(within(sidebar()).getByTitle('Dashboard')).toBeInTheDocument();
  });

  it('does not lock scrolling or trap focus when the menu button is used at desktop width', () => {
    renderShell();
    fireEvent.click(menuButton());
    expect(menuButton()).toHaveAttribute('aria-expanded', 'false');
    expect(document.body.style.overflow).toBe('');
  });
});
