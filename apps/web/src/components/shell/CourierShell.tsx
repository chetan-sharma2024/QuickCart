'use client';

import { Banknote, Compass, ListChecks, LogOut, User } from 'lucide-react';
import { signOut } from 'next-auth/react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { NotificationBell } from '@/components/notifications/NotificationBell';
import { clearClientSensitiveState } from '@/lib/client/api';
import { BrandMark } from './BrandMark';
import type { ShellSessionUser } from './StorefrontShell';

interface CourierShellProps {
  children: ReactNode;
  sessionUser?: ShellSessionUser | null;
}

const COURIER_TABS = [
  { href: '/delivery', label: 'Home', icon: Compass, exact: true },
  { href: '/delivery/assignments', label: 'Offers', icon: ListChecks, exact: false },
  { href: '/delivery/earnings', label: 'Earnings', icon: Banknote, exact: false },
  { href: '/delivery/profile', label: 'Profile', icon: User, exact: false },
] as const;

function isTabActive(pathname: string, href: string, exact: boolean): boolean {
  if (exact) {
    return pathname === href;
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function CourierShell({ children, sessionUser = null }: CourierShellProps) {
  const pathname = usePathname() || '/delivery';
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);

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

  return (
    <div className="flex min-h-dvh flex-col bg-[#F7FAF8] text-[#142B26]">
      <header className="sticky top-0 z-40 border-b border-[#D8E4DE] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-xl items-center justify-between gap-3 px-4 py-2.5">
          <BrandMark href="/delivery" subtitle="Courier App" />
          <div className="flex items-center gap-2">
            <NotificationBell compact />
            {sessionUser ? (
              <span className="hidden min-h-[32px] items-center rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-2.5 text-xs font-medium text-[#142B26] sm:inline-flex">
                {sessionUser.status === 'Active' ? 'Active courier' : 'Verification pending'}
              </span>
            ) : null}
            <Link
              href="/"
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
            >
              Store
            </Link>
            {sessionUser ? (
              <button
                type="button"
                onClick={() => void handleSignOut()}
                disabled={signingOut}
                aria-label="Sign out"
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#D8E4DE] bg-white px-2.5 text-xs font-semibold text-[#142B26] hover:border-[#B42318] hover:text-[#B42318] disabled:opacity-60"
              >
                <LogOut aria-hidden="true" className="h-4 w-4" />
              </button>
            ) : null}
          </div>
        </div>
      </header>

      <main id="main-content" className="mx-auto w-full max-w-xl flex-1 px-4 py-5 pb-24">
        {children}
      </main>

      <nav
        aria-label="Courier primary navigation"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-[#D8E4DE] bg-white/95 shadow-lg backdrop-blur-md"
      >
        <ul className="mx-auto grid max-w-xl grid-cols-4">
          {COURIER_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = isTabActive(pathname, tab.href, tab.exact);
            return (
              <li key={tab.href}>
                <Link
                  href={tab.href}
                  aria-current={active ? 'page' : undefined}
                  className={`flex min-h-[52px] flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-xs font-medium ${
                    active
                      ? 'bg-[#EBF5F0] font-semibold text-[#075E46]'
                      : 'text-[#3C5750] hover:text-[#142B26]'
                  }`}
                >
                  <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
                  <span className="truncate">{tab.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
