import React from 'react';
import { useLocation } from 'react-router-dom';
import { Search, Moon, Sun, LogOut, Menu } from 'lucide-react';
import { useTheme } from '../../hooks/useTheme';
import { useAuth } from '../../hooks/useAuth';

/** Two-letter initials from a name/email for the avatar. */
function initials(label: string | undefined): string {
  if (!label) return 'av';
  const parts = label.split(/[\s@.]+/).filter(Boolean);
  const chars = (parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '');
  return (chars || label.slice(0, 2)).toLowerCase();
}

const TITLES: Record<string, { title: string; crumb: string }> = {
  '/apps': { title: 'Your apps', crumb: 'Installed applications' },
  '/dashboard': { title: 'Dashboard', crumb: 'Server overview' },
  '/catalog': { title: 'Catalog', crumb: 'Browse & install apps' },
  '/deployments': { title: 'Deployments', crumb: 'All deployments' },
  '/backups': { title: 'Backups', crumb: 'Snapshots & restore' },
  '/notifications': { title: 'Notifications', crumb: 'System events' },
  '/settings': { title: 'Settings', crumb: 'Platform configuration' },
};

function pageInfo(pathname: string): { title: string; crumb: string } {
  if (pathname === '/') return TITLES['/apps'];
  if (pathname.startsWith('/catalog/')) return { title: 'Install app', crumb: 'Catalog → Install' };
  if (pathname.startsWith('/deployments/')) return { title: 'Deployment', crumb: 'Deployments → Detail' };
  const key = Object.keys(TITLES).find((k) => pathname.startsWith(k));
  return key ? TITLES[key] : { title: 'Hola', crumb: '' };
}

interface TopbarProps {
  /** Below `md`: the menu button that opens the navigation drawer. */
  menuButtonRef?: React.Ref<HTMLButtonElement>;
  mobileNavId?: string;
  mobileNavOpen?: boolean;
  onOpenMobileNav?: () => void;
}

/** Icon buttons are 44 px tap targets on phones and keep their 36 px size from `md` up. */
const ICON_BUTTON = 'w-11 h-11 md:w-9 md:h-9 flex-none flex items-center justify-center rounded-[9px]';

export const Topbar: React.FC<TopbarProps> = ({
  menuButtonRef,
  mobileNavId,
  mobileNavOpen = false,
  onOpenMobileNav,
}) => {
  const location = useLocation();
  const { applied, toggle } = useTheme();
  const { user, mode, logout } = useAuth();
  const { title, crumb } = pageInfo(location.pathname);
  const showAccount = mode !== null && mode !== 'none';
  const label = user?.name || user?.email;

  return (
    // Sticky below `md`, where the page scrolls under it: z-[25] keeps in-page
    // popovers (z-20) beneath it, and the drawer (z-40) and its backdrop (z-30)
    // above it. Docked, it is static and <main> scrolls below it, as before.
    <header className="sticky top-0 md:static h-[calc(60px+env(safe-area-inset-top))] md:h-[60px] pt-[env(safe-area-inset-top)] md:pt-0 pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] md:px-[22px] flex-none flex items-center gap-2 md:gap-4 border-b border-border bg-surface-0/80 backdrop-blur-md z-[25] md:z-[5]">
      {/* Phones: menu button + logo mark open the off-canvas navigation */}
      <button
        ref={menuButtonRef}
        type="button"
        onClick={onOpenMobileNav}
        aria-label="Open navigation"
        aria-controls={mobileNavId}
        aria-expanded={mobileNavOpen}
        className={`${ICON_BUTTON} md:hidden text-text-muted cursor-pointer hover:text-text-strong hover:bg-surface-2 transition-colors`}
      >
        <Menu className="w-[22px] h-[22px]" />
      </button>
      <div
        aria-hidden="true"
        className="md:hidden w-[30px] h-[30px] flex-none rounded-lg bg-gradient-to-br from-primary to-violet flex items-center justify-center text-white font-bold text-[17px] shadow-[0_2px_10px_rgba(91,140,255,0.4)]"
      >
        h
      </div>
      <div className="min-w-0 ml-1 md:ml-0">
        <div className="text-base font-semibold tracking-[-0.01em] leading-tight truncate">{title}</div>
        <div className="text-xs text-text-faint leading-snug truncate max-md:hidden">{crumb}</div>
      </div>

      <div className="flex-1" />

      {/* Search trigger */}
      <button className="hidden sm:flex items-center gap-[9px] h-9 px-3 bg-surface-1 border border-border rounded-[9px] text-text-faint cursor-pointer min-w-[210px] hover:border-primary transition-colors">
        <Search className="w-4 h-4" />
        <span className="text-[13px] flex-1 text-left">Search apps, deployments…</span>
        <span className="font-mono text-[11px] px-[6px] py-px border border-border rounded-[5px]">⌘K</span>
      </button>

      {/* Health */}
      <div className="hidden md:flex items-center gap-[9px] h-9 px-3 bg-surface-1 border border-border rounded-[9px]">
        <span className="relative flex w-2 h-2">
          <span className="absolute inset-0 rounded-full bg-success" />
          <span className="absolute inset-0 rounded-full bg-success animate-ping-slow" />
        </span>
        <span className="text-[12.5px] text-text-muted">{window.location.hostname}</span>
      </div>

      {/* Theme toggle */}
      <button
        onClick={toggle}
        title="Toggle theme"
        aria-label="Toggle theme"
        className={`${ICON_BUTTON} bg-surface-1 border border-border text-text-muted cursor-pointer hover:text-text-strong hover:border-primary transition-colors`}
      >
        {applied === 'dark' ? <Sun className="w-[18px] h-[18px]" /> : <Moon className="w-[18px] h-[18px]" />}
      </button>

      {/* Avatar + sign out (only when auth is enabled) */}
      <div
        className={`${ICON_BUTTON} bg-surface-2 border border-border text-text-strong font-semibold text-[13px]`}
        title={label ?? 'Account'}
      >
        {initials(label)}
      </div>
      {showAccount && (
        <button
          onClick={() => {
            void logout();
          }}
          title="Sign out"
          aria-label="Sign out"
          className={`${ICON_BUTTON} bg-surface-1 border border-border text-text-muted cursor-pointer hover:text-danger hover:border-danger transition-colors`}
        >
          <LogOut className="w-[18px] h-[18px]" />
        </button>
      )}
    </header>
  );
};
