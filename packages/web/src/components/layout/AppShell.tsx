import React, { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Sidebar, SIDEBAR_ID } from './Sidebar';
import { Topbar } from './Topbar';
import { UpdateAvailableBanner } from '../UpdateAvailableBanner';
import { useGlobalEvents } from '../../hooks/useGlobalEvents';
import { useIsDesktop } from '../../hooks/useMediaQuery';

interface AppShellProps {
  children: ReactNode;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Keeps keyboard focus inside `container` while `active`, moves it in on
 * activation and hands it back to `returnTo` afterwards (the WAI-ARIA modal
 * dialog pattern, which the open navigation drawer follows).
 */
function useFocusTrap(
  container: React.RefObject<HTMLElement | null>,
  returnTo: React.RefObject<HTMLElement | null>,
  active: boolean,
) {
  useEffect(() => {
    if (!active) return;
    const root = container.current;
    if (!root) return;
    const focusables = () => Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE));
    focusables()[0]?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      const current = document.activeElement;
      if (event.shiftKey && (current === first || !root.contains(current))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (current === last || !root.contains(current))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    const target = returnTo.current;
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      target?.focus();
    };
  }, [active, container, returnTo]);
}

/** Stops the page behind the open drawer from scrolling. */
function useScrollLock(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const { documentElement, body } = document;
    const previousRoot = documentElement.style.overflow;
    const previousBody = body.style.overflow;
    documentElement.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
    return () => {
      documentElement.style.overflow = previousRoot;
      body.style.overflow = previousBody;
    };
  }, [active]);
}

export const AppShell: React.FC<AppShellProps> = ({ children }) => {
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false);
  const isDesktop = useIsDesktop();
  const location = useLocation();
  const sidebarRef = useRef<HTMLElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  // One global SSE subscription for the whole authenticated app (#291) — drives
  // live list/detail updates so the views don't depend on polling.
  useGlobalEvents();

  // Any navigation (a link, back/forward) dismisses the drawer.
  const [navigationKey, setNavigationKey] = useState(location.key);
  if (navigationKey !== location.key) {
    setNavigationKey(location.key);
    setIsMobileNavOpen(false);
  }

  // The drawer only exists below `md`; widening the window (or turning a phone
  // to landscape) docks the sidebar and forgets the open drawer, so narrowing
  // it again does not reopen the drawer, lock the page and steal focus.
  if (isDesktop && isMobileNavOpen) setIsMobileNavOpen(false);
  const drawerOpen = isMobileNavOpen && !isDesktop;
  const closeMobileNav = useCallback(() => setIsMobileNavOpen(false), []);
  const openMobileNav = useCallback(() => setIsMobileNavOpen(true), []);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsMobileNavOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen]);

  useFocusTrap(sidebarRef, menuButtonRef, drawerOpen);
  useScrollLock(drawerOpen);

  return (
    // Below `md` the document itself scrolls, so iOS Safari can collapse its
    // toolbars and nothing sits hidden under them; from `md` up the shell is
    // viewport-high and only <main> scrolls, exactly as before. With
    // viewport-fit=cover a landscape phone is `md` wide, so the docked shell
    // keeps clear of the notch and rounded corners itself.
    <div className="min-h-dvh w-full bg-surface-0 text-text-strong font-sans md:flex md:h-screen md:min-h-0 md:overflow-hidden md:pl-[env(safe-area-inset-left)] md:pr-[env(safe-area-inset-right)]">
      <Sidebar
        ref={sidebarRef}
        isCollapsed={isDesktop && isSidebarCollapsed}
        onToggleCollapse={() => setIsSidebarCollapsed((v) => !v)}
        isDesktop={isDesktop}
        mobileOpen={drawerOpen}
        onMobileClose={closeMobileNav}
      />
      {drawerOpen && (
        <div
          data-testid="mobile-nav-backdrop"
          aria-hidden="true"
          onClick={closeMobileNav}
          className="fixed inset-0 z-30 bg-black/55 animate-fadein md:hidden"
        />
      )}
      <div className="flex flex-1 flex-col min-w-0">
        <Topbar
          menuButtonRef={menuButtonRef}
          mobileNavId={SIDEBAR_ID}
          mobileNavOpen={drawerOpen}
          onOpenMobileNav={openMobileNav}
        />
        <UpdateAvailableBanner />
        <main className="flex-1 relative md:overflow-y-auto">
          <div className="px-4 pt-5 pb-[calc(1.75rem+env(safe-area-inset-bottom))] sm:px-6 md:px-8 md:pt-7 max-w-[1280px] mx-auto">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
};
