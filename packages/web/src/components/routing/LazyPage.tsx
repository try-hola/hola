import React, { Suspense } from 'react';
import { Loader2 } from 'lucide-react';

/** Shown in the page area, under the app shell, while a page's code is fetched. */
const PageLoading: React.FC = () => (
  <div role="status" aria-label="Loading page" className="flex justify-center py-16">
    <Loader2 className="w-6 h-6 text-primary animate-spin" aria-hidden="true" />
  </div>
);

/**
 * A page's code can fail to load: the network dropped, or the dashboard was
 * updated while this tab was open and the old file names are gone. React.lazy
 * remembers the failure, so only a reload recovers.
 */
class PageLoadBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    console.error('Page failed to load:', error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="py-16 text-center">
        <p className="text-sm text-text-muted">
          This page could not be shown. Hola may have been updated since this tab was opened.
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-4 rounded-md bg-brand px-4 py-2 text-sm font-medium text-brand-contrast hover:bg-brand/90"
        >
          Reload
        </button>
      </div>
    );
  }
}

/**
 * The loading and failure states around one lazy page. Give each page its own
 * `key`: a new boundary shows the spinner at once (the router navigates in a
 * transition, which would otherwise leave the previous page up), and leaving a
 * failed page clears its error.
 */
export const LazyPage: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <PageLoadBoundary>
    <Suspense fallback={<PageLoading />}>{children}</Suspense>
  </PageLoadBoundary>
);
