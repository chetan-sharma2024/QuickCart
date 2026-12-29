'use client';

import { ClipboardList, Home, LogOut, Search, ShoppingBag, User } from 'lucide-react';
import { signOut } from 'next-auth/react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, type FormEvent, type ReactNode } from 'react';
import type { UserRole, UserStatus } from '@quickcart/contracts';
import { CartSyncManager } from '@/components/cart/CartSyncManager';
import { NotificationBell } from '@/components/notifications/NotificationBell';
import { clearClientSensitiveState } from '@/lib/client/api';
import { selectCartHydrated, selectTotalCartUnits, useAppSelector } from '@/store/hooks';
import { BrandMark } from './BrandMark';

export interface ShellSessionUser {
  userId?: string;
  name: string;
  email: string;
  role: UserRole;
  status: UserStatus;
}

interface StorefrontShellProps {
  children: ReactNode;
  sessionUser?: ShellSessionUser | null;
}

const MOBILE_NAV_ITEMS = [
  { href: '/', label: 'Home', icon: Home, matchExact: true },
  { href: '/products', label: 'Search', icon: Search, matchExact: false },
  { href: '/cart', label: 'Cart', icon: ShoppingBag, matchExact: false },
  { href: '/orders', label: 'Orders', icon: ClipboardList, matchExact: false },
  { href: '/account', label: 'Account', icon: User, matchExact: false },
] as const;

function isRouteActive(pathname: string, href: string, matchExact: boolean): boolean {
  if (matchExact) {
    return pathname === href;
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function StorefrontShell({ children, sessionUser = null }: StorefrontShellProps) {
  const pathname = usePathname() || '/';
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);
  const cartHydrated = useAppSelector(selectCartHydrated);
  const rawTotalUnits = useAppSelector(selectTotalCartUnits);
  const totalUnits = cartHydrated ? rawTotalUnits : 0;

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

  const handleSearchSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const rawQuery = formData.get('q');
    const query = typeof rawQuery === 'string' ? rawQuery.trim() : '';
    router.push(query ? `/products?q=${encodeURIComponent(query)}` : '/products');
  };

  return (
    <div className="flex min-h-dvh flex-col bg-[#F7FAF8] text-[#142B26]">
      <CartSyncManager
        sessionUserId={sessionUser?.userId ?? null}
        sessionUserRole={sessionUser?.role ?? null}
      />

      <header className="sticky top-0 z-40 border-b border-[#D8E4DE] bg-white/95 shadow-xs backdrop-blur-md">
        <div className="mx-auto max-w-[1440px] px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center justify-between gap-3 py-2.5 md:flex-nowrap md:gap-4">
            <div className="flex min-w-0 items-center gap-3">
              <BrandMark href="/" />
            </div>

            <form
              action="/products"
              method="get"
              role="search"
              onSubmit={handleSearchSubmit}
              className="order-last w-full md:order-none md:max-w-md md:flex-1"
            >
              <label htmlFor="storefront-search" className="sr-only">
                Search groceries
              </label>
              <div className="relative">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#3C5750]"
                />
                <input
                  id="storefront-search"
                  name="q"
                  type="search"
                  placeholder="Search groceries (apples, milk, rice...)"
                  className="h-11 w-full rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] pl-9 pr-3 text-sm text-[#142B26] placeholder:text-[#3C5750] focus:border-[#075E46] focus:bg-white"
                />
              </div>
            </form>

            <nav
              aria-label="Primary storefront navigation"
              className="flex shrink-0 items-center gap-1.5 sm:gap-2"
            >
              {sessionUser?.role === 'admin' ? (
                <Link
                  href="/admin"
                  className="hidden min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46] lg:inline-flex"
                >
                  Admin
                </Link>
              ) : null}
              {sessionUser?.role === 'delivery' ? (
                <Link
                  href="/delivery"
                  className="hidden min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46] lg:inline-flex"
                >
                  Courier
                </Link>
              ) : null}

              <Link
                href="/orders"
                className="hidden min-h-[44px] items-center rounded-lg px-3 text-sm font-medium text-[#142B26] hover:bg-[#EBF5F0] md:inline-flex"
              >
                Orders
              </Link>

              {sessionUser ? (
                <>
                  <Link
                    href="/account"
                    className="hidden min-h-[44px] max-w-[160px] items-center gap-1.5 truncate rounded-lg px-3 text-sm font-medium text-[#142B26] hover:bg-[#EBF5F0] sm:inline-flex"
                  >
                    <User aria-hidden="true" className="h-4 w-4 shrink-0 text-[#075E46]" />
                    <span className="truncate">{sessionUser.name}</span>
                  </Link>
                  <button
                    type="button"
                    onClick={() => void handleSignOut()}
                    disabled={signingOut}
                    aria-label="Sign out"
                    className="hidden min-h-[44px] items-center gap-1 rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#142B26] hover:border-[#B42318] hover:text-[#B42318] disabled:opacity-60 sm:inline-flex"
                  >
                    <LogOut aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>{signingOut ? 'Signing out...' : 'Sign out'}</span>
                  </button>
                </>
              ) : (
                <Link
                  href="/login"
                  className="hidden min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-sm font-semibold text-[#142B26] hover:border-[#075E46] sm:inline-flex"
                >
                  Sign in
                </Link>
              )}

              <NotificationBell compact />

              <Link
                href="/cart"
                aria-label={`Open shopping cart (${totalUnits} ${totalUnits === 1 ? 'item' : 'items'})`}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-3.5 text-sm font-semibold text-white hover:bg-[#054936]"
              >
                <ShoppingBag aria-hidden="true" className="h-4 w-4" />
                <span className="qc-tabular whitespace-nowrap">Cart ({totalUnits})</span>
              </Link>
            </nav>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-[#D8E4DE]/70 py-0.5 text-xs sm:hidden">
            {sessionUser ? (
              <>
                <Link
                  href="/account"
                  className="inline-flex min-h-[44px] min-w-0 items-center truncate font-medium text-[#142B26] hover:underline"
                >
                  <span className="truncate">
                    {sessionUser.name} ({sessionUser.role})
                  </span>
                </Link>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  disabled={signingOut}
                  className="inline-flex min-h-[44px] shrink-0 items-center rounded-md px-2 font-semibold text-[#B42318]"
                >
                  {signingOut ? 'Signing out...' : 'Sign out'}
                </button>
              </>
            ) : (
              <>
                <Link
                  href="/register"
                  className="inline-flex min-h-[44px] items-center font-medium text-[#3C5750] hover:text-[#075E46]"
                >
                  Create account
                </Link>
                <Link
                  href="/login"
                  className="ml-auto inline-flex min-h-[44px] items-center rounded-md px-2 font-semibold text-[#075E46] hover:underline"
                >
                  Sign in
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main
        id="main-content"
        className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 pb-24 sm:px-6 md:pb-10 lg:px-8"
      >
        {children}
      </main>

      <footer className="hidden border-t border-[#D8E4DE] bg-white py-5 text-xs text-[#3C5750] md:block">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-6 lg:px-8">
          <p className="font-medium text-[#142B26]">QuickCart Hyperlocal Grocery Commerce</p>
          <div className="flex flex-wrap items-center gap-4">
            <Link href="/products" className="hover:text-[#075E46] hover:underline">
              Catalog
            </Link>
            <Link href="/orders" className="hover:text-[#075E46] hover:underline">
              Orders
            </Link>
            <Link href="/account" className="hover:text-[#075E46] hover:underline">
              Account
            </Link>
            {sessionUser?.role === 'admin' ? (
              <Link href="/admin" className="hover:text-[#075E46] hover:underline">
                Store Admin
              </Link>
            ) : null}
            {sessionUser?.role === 'delivery' ? (
              <Link href="/delivery" className="hover:text-[#075E46] hover:underline">
                Delivery Partner
              </Link>
            ) : null}
          </div>
        </div>
      </footer>

      <nav
        aria-label="Mobile storefront navigation"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-[#D8E4DE] bg-white/95 shadow-lg backdrop-blur-md md:hidden"
      >
        <ul className="grid grid-cols-5">
          {MOBILE_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = isRouteActive(pathname, item.href, item.matchExact);
            const isCartItem = item.href === '/cart';
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  aria-label={isCartItem ? `Cart (${totalUnits} items)` : item.label}
                  className={`flex min-h-[52px] flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] font-medium ${
                    active
                      ? 'bg-[#EBF5F0] font-semibold text-[#075E46]'
                      : 'text-[#3C5750] hover:text-[#142B26]'
                  }`}
                >
                  <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
                  <span className="qc-tabular truncate">
                    {isCartItem && totalUnits > 0 ? `Cart (${totalUnits})` : item.label}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
