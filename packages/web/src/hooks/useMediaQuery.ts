import { useSyncExternalStore } from 'react';

/**
 * Tailwind's `md` breakpoint (48rem). The app shell switches between the
 * off-canvas navigation drawer and the docked sidebar here, so the JS state and
 * the `md:` utility classes always agree on which layout is showing.
 */
export const DESKTOP_MEDIA_QUERY = '(min-width: 48rem)';

function mediaQueryList(query: string): MediaQueryList | undefined {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
  return window.matchMedia(query);
}

/** Whether `query` currently matches, re-rendering when it starts or stops matching. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = mediaQueryList(query);
      if (!mql) return () => {};
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    },
    () => mediaQueryList(query)?.matches ?? false,
    () => false,
  );
}

/** True at the `md` breakpoint and wider, where the sidebar is docked. */
export function useIsDesktop(): boolean {
  return useMediaQuery(DESKTOP_MEDIA_QUERY);
}
