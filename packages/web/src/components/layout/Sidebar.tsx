import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  LayoutDashboard,
  LayoutGrid,
  Package,
  Server,
  Shield,
  Bell,
  Settings,
  PanelLeftClose,
  PanelLeftOpen,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { SidebarVersion } from './SidebarVersion';

type NavigationItem = {
  name: string;
  path: string;
  icon: LucideIcon;
  /**
   * Optional count rendered as a pill when expanded and as a dot when
   * collapsed. No item sets one today — the render path below is the hook the
   * notification count was built against, and typing it optional is what keeps
   * that path honest rather than an unreachable property access.
   */
  badge?: number | string;
};

const navigationItems: NavigationItem[] = [
  { name: 'Apps', path: '/apps', icon: LayoutGrid },
  { name: 'Dashboard', path: '/dashboard', icon: LayoutDashboard },
  { name: 'Catalog', path: '/catalog', icon: Package },
  { name: 'Deployments', path: '/deployments', icon: Server },
  { name: 'Backups', path: '/backups', icon: Shield },
  { name: 'Notifications', path: '/notifications', icon: Bell },
  { name: 'Settings', path: '/settings', icon: Settings },
];

/** The element the top bar's menu button controls (`aria-controls`). */
export const SIDEBAR_ID = 'app-sidebar';

interface SidebarProps {
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  /**
   * From `md` up the sidebar is docked (and can collapse to an icon rail);
   * below it, it is an off-canvas drawer the top bar's menu button opens.
   */
  isDesktop?: boolean;
  mobileOpen?: boolean;
  onMobileClose?: () => void;
  ref?: React.Ref<HTMLElement>;
}

export const Sidebar: React.FC<SidebarProps> = ({
  isCollapsed,
  onToggleCollapse,
  isDesktop = true,
  mobileOpen = false,
  onMobileClose,
  ref,
}) => {
  const location = useLocation();
  // A closed drawer is off-screen: keep it out of the tab order and the
  // accessibility tree too.
  const hiddenDrawer = !isDesktop && !mobileOpen;

  const isActive = (path: string) => {
    if (path === '/apps') {
      return location.pathname === '/' || location.pathname.startsWith('/apps');
    }
    return location.pathname.startsWith(path);
  };

  return (
    <aside
      ref={ref}
      id={SIDEBAR_ID}
      aria-label="Main navigation"
      inert={hiddenDrawer}
      // Tailwind v4's translate-x-* set the `translate` property, not `transform`.
      // Visibility is transitioned only on the way out (it stays visible while the
      // drawer slides away); on the way in it must flip at once, or the element is
      // still `visibility: hidden` when the focus trap moves focus into it.
      className={`${isCollapsed ? 'md:w-[64px]' : 'md:w-[228px]'} ${
        mobileOpen
          ? 'max-md:translate-x-0 max-md:shadow-dialog transition-[width,translate]'
          : 'max-md:-translate-x-full max-md:invisible transition-[width,translate,visibility]'
      } fixed inset-y-0 left-0 z-40 w-[280px] max-w-[85vw] md:static md:z-auto md:max-w-none flex-none bg-surface-1 border-r border-border flex flex-col duration-200 overflow-hidden`}
    >
      {/* Brand */}
      <div className="h-[calc(60px+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)] md:h-[60px] md:pt-0 flex-none flex items-center gap-3 px-[18px] border-b border-border-soft">
        {isCollapsed ? (
          <img
            src="/brand/hola-mark-512.png"
            alt="Hola"
            width={30}
            height={30}
            className="w-[30px] h-[30px] flex-none"
          />
        ) : (
          <img src="/brand/hola-logo-480.png" alt="Hola" width={96} height={33} className="h-[33px] w-auto flex-none" />
        )}
        {!isDesktop && (
          <button
            type="button"
            onClick={onMobileClose}
            aria-label="Close navigation"
            className="ml-auto -mr-[6px] w-11 h-11 flex-none flex items-center justify-center rounded-[9px] text-text-muted cursor-pointer hover:bg-surface-2 hover:text-text-strong transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-3 py-3 flex flex-col gap-[3px] overflow-y-auto">
        {navigationItems.map((item) => {
          const Icon = item.icon;
          const active = isActive(item.path);
          return (
            <Link
              key={item.name}
              to={item.path}
              title={item.name}
              aria-current={active ? 'page' : undefined}
              onClick={onMobileClose}
              className={`relative flex items-center gap-3 px-[11px] py-[12px] md:py-[9px] rounded-[9px] text-[13.5px] font-medium whitespace-nowrap transition-colors ${
                active ? 'bg-primary-weak text-primary' : 'text-text-muted hover:bg-surface-2 hover:text-text-strong'
              }`}
            >
              <span className={`flex flex-none ${active ? 'text-primary' : ''}`}>
                <Icon className="w-[18px] h-[18px]" />
              </span>
              {!isCollapsed && <span className="flex-1">{item.name}</span>}
              {item.badge && !isCollapsed && (
                <span className="flex-none min-w-[18px] h-[18px] px-[5px] rounded-full bg-brand text-brand-contrast text-[11px] font-semibold font-mono flex items-center justify-center">
                  {item.badge}
                </span>
              )}
              {item.badge && isCollapsed && <span className="absolute top-0 right-0 w-2 h-2 rounded-full bg-primary" />}
            </Link>
          );
        })}
      </nav>

      {/* Version + collapse */}
      <div className="flex-none p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] border-t border-border-soft flex flex-col gap-px">
        <SidebarVersion isCollapsed={isCollapsed} />
        {/* Collapsing to an icon rail is a docked-sidebar affordance only. */}
        {isDesktop && (
          <button
            onClick={onToggleCollapse}
            className="w-full flex items-center gap-3 px-[11px] py-[9px] rounded-[9px] cursor-pointer text-text-muted text-[13.5px] hover:bg-surface-2 hover:text-text-strong transition-colors"
          >
            <span className="flex flex-none">
              {isCollapsed ? (
                <PanelLeftOpen className="w-[18px] h-[18px]" />
              ) : (
                <PanelLeftClose className="w-[18px] h-[18px]" />
              )}
            </span>
            {!isCollapsed && <span>Collapse</span>}
          </button>
        )}
      </div>
    </aside>
  );
};
