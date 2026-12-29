'use client';

import {
  Activity,
  Banknote,
  Boxes,
  ChevronRight,
  ClipboardList,
  CreditCard,
  FolderTree,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  RotateCcw,
  ScrollText,
  Settings,
  ShieldAlert,
  Tag,
  Truck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { signOut } from 'next-auth/react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { NotificationBell } from '@/components/notifications/NotificationBell';
import { clearClientSensitiveState } from '@/lib/client/api';
import { BrandMark } from './BrandMark';
import type { ShellSessionUser } from './StorefrontShell';

interface AdminShellProps {
  children: ReactNode;
  sessionUser?: ShellSessionUser | null;
}

const ADMIN_NAV_ITEMS = [
  { href: '/admin', label: 'Overview', icon: LayoutDashboard, exact: true },
  { href: '/admin/orders', label: 'Orders', icon: ClipboardList, exact: false },
  { href: '/admin/dispatch', label: 'Dispatch', icon: Truck, exact: true },
  { href: '/admin/dispatch/failures', label: 'Failed Custody', icon: ShieldAlert, exact: false },
  { href: '/admin/categories', label: 'Categories', icon: FolderTree, exact: false },
  { href: '/admin/products', label: 'Products', icon: Package, exact: false },
  { href: '/admin/inventory', label: 'Inventory', icon: Boxes, exact: false },
  { href: '/admin/offers', label: 'Coupons & Offers', icon: Tag, exact: false },
  { href: '/admin/payments', label: 'Payments', icon: CreditCard, exact: false },
  { href: '/admin/refunds', label: 'Refunds', icon: RotateCcw, exact: false },
  { href: '/admin/finance', label: 'Finance', icon: Banknote, exact: false },
  { href: '/admin/users', label: 'Users', icon: Users, exact: true },
  { href: '/admin/staff/invite', label: 'Invite Staff', icon: UserPlus, exact: false },
  { href: '/admin/audit', label: 'Audit', icon: ScrollText, exact: false },
  { href: '/admin/recovery', label: 'Recovery', icon: Activity, exact: false },
  { href: '/admin/settings', label: 'Settings', icon: Settings, exact: false },
] as const;

function isNavActive(pathname: string, href: string, exact: boolean): boolean {
  if (exact) {
    return pathname === href;
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

interface AdminSidebarContentProps {
  pathname: string;
  sessionUser?: ShellSessionUser | null;
  onSignOut: () => void;
  signingOut: boolean;
  onNavigate?: () => void;
  focusCloseOnMount?: boolean;
}

function AdminSidebarContent({
  pathname,
  sessionUser,
  onSignOut,
  signingOut,
  onNavigate,
  focusCloseOnMount = false,
}: AdminSidebarContentProps) {
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (focusCloseOnMount) {
      closeButtonRef.current?.focus();
    }
  }, [focusCloseOnMount]);

  return (
    <div className="flex h-full flex-col justify-between bg-[#075E46] px-4 py-5 text-white">
      <div>
        <div className="mb-6 flex items-center justify-between">
          <BrandMark href="/admin" inverted subtitle="Store Operations" />
          {onNavigate ? (
            <button
              ref={closeButtonRef}
              type="button"
              onClick={onNavigate}
              aria-label="Close admin navigation drawer"
              className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-white/25 text-white hover:bg-white/10"
            >
              <X aria-hidden="true" className="h-5 w-5" />
            </button>
          ) : null}
        </div>

        <nav aria-label="Administration sections">
          <ul className="space-y-1">
            {ADMIN_NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = isNavActive(pathname, item.href, item.exact);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? 'page' : undefined}
                    className={`flex min-h-[44px] items-center gap-3 rounded-lg px-3 text-sm font-medium ${
                      active
                        ? 'bg-white font-semibold text-[#075E46]'
                        : 'text-white/90 hover:bg-white/15 hover:text-white'
                    }`}
                  >
                    <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
                    <span>{item.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>

      <div className="mt-6 space-y-3 border-t border-white/20 pt-4">
        {sessionUser ? (
          <div className="rounded-lg bg-white/10 px-3 py-2.5 text-xs">
            <p className="truncate font-semibold text-white">{sessionUser.name}</p>
            <p className="truncate text-white/80">{sessionUser.email}</p>
          </div>
        ) : null}

        <div className="grid grid-cols-2 gap-2">
          <Link
            href="/"
            onClick={onNavigate}
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-white/25 px-2.5 text-xs font-semibold text-white hover:bg-white/15"
          >
            Storefront
          </Link>
          <button
            type="button"
            onClick={onSignOut}
            disabled={signingOut}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-white/25 px-2.5 text-xs font-semibold text-white hover:bg-white/15 disabled:opacity-60"
          >
            <LogOut aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{signingOut ? 'Signing out' : 'Sign out'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export function AdminShell({ children, sessionUser = null }: AdminShellProps) {
  const pathname = usePathname() || '/admin';
  const router = useRouter();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);

  const activeItem =
    ADMIN_NAV_ITEMS.find((item) => isNavActive(pathname, item.href, item.exact)) ?? null;
  const activeBreadcrumbLabel =
    pathname === '/notifications' ? 'Notifications' : (activeItem?.label ?? 'Overview');

  const handleSignOut = async (): Promise<void> => {
    if (signingOut) {
      return;
    }
    setSigningOut(true);
    clearClientSensitiveState();
    await signOut({ redirect: false });
    router.push('/login');
    router.refresh();
  };

  useEffect(() => {
    if (!drawerOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setDrawerOpen(false);
        menuButtonRef.current?.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [drawerOpen]);

  const handleCloseDrawer = (): void => {
    setDrawerOpen(false);
    menuButtonRef.current?.focus();
  };

  return (
    <div className="min-h-dvh bg-[#F7FAF8] text-[#142B26] lg:grid lg:grid-cols-[260px_minmax(0,1fr)]">
      <aside className="hidden lg:block lg:min-h-dvh lg:border-r lg:border-[#054936]">
        <AdminSidebarContent
          pathname={pathname}
          sessionUser={sessionUser}
          onSignOut={() => void handleSignOut()}
          signingOut={signingOut}
        />
      </aside>

      {drawerOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Admin navigation menu"
          className="fixed inset-0 z-50 flex lg:hidden"
        >
          <div
            className="fixed inset-0 bg-[#142B26]/50 backdrop-blur-xs"
            onClick={handleCloseDrawer}
          />
          <div className="relative z-10 h-full w-72 max-w-[85vw] overflow-y-auto shadow-xl">
            <AdminSidebarContent
              pathname={pathname}
              sessionUser={sessionUser}
              onSignOut={() => void handleSignOut()}
              signingOut={signingOut}
              onNavigate={handleCloseDrawer}
              focusCloseOnMount
            />
          </div>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-30 border-b border-[#D8E4DE] bg-white px-4 py-3 sm:px-6 lg:px-8">
          <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <button
                ref={menuButtonRef}
                type="button"
                onClick={() => setDrawerOpen(true)}
                aria-expanded={drawerOpen}
                aria-label="Open admin navigation drawer"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] text-[#142B26] hover:border-[#075E46] lg:hidden"
              >
                <Menu aria-hidden="true" className="h-5 w-5" />
              </button>

              <nav
                aria-label="Admin section breadcrumb"
                className="flex min-w-0 items-center gap-1.5 text-sm"
              >
                <Link href="/admin" className="font-medium text-[#3C5750] hover:text-[#075E46]">
                  Admin
                </Link>
                <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-[#3C5750]" />
                <span className="truncate font-semibold text-[#142B26]">
                  {activeBreadcrumbLabel}
                </span>
              </nav>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <NotificationBell />
              {sessionUser ? (
                <Link
                  href="/account"
                  className="hidden rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3 py-1.5 text-xs font-medium text-[#142B26] hover:border-[#075E46] sm:inline-flex"
                >
                  {sessionUser.name} · Active Admin
                </Link>
              ) : null}
              <Link
                href="/"
                className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46] lg:hidden"
              >
                Storefront
              </Link>
            </div>
          </div>
        </header>

        <main
          id="main-content"
          className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 sm:px-6 lg:px-8"
        >
          {children}
        </main>
      </div>
    </div>
  );
}
