'use client';

import { Bell } from 'lucide-react';
import Link from 'next/link';
import { useNotificationsContext } from './NotificationProvider';

interface NotificationBellProps {
  compact?: boolean;
}

export function NotificationBell({ compact = false }: NotificationBellProps) {
  const { isActiveUser, unreadCount } = useNotificationsContext();

  if (!isActiveUser) {
    return null;
  }

  const label = unreadCount > 0 ? `Notifications (${unreadCount} unread)` : 'Notifications';
  const badgeText = unreadCount > 99 ? '99+' : String(unreadCount);

  return (
    <Link
      href="/notifications"
      aria-label={label}
      data-testid="notification-bell"
      className={`relative inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white text-[#142B26] hover:border-[#075E46] hover:bg-[#F7FAF8] ${
        compact ? 'min-w-[44px] px-2.5' : 'min-w-[44px] px-3'
      }`}
    >
      <Bell aria-hidden="true" className="h-4 w-4 shrink-0 text-[#075E46]" />
      {!compact ? <span className="hidden text-xs font-semibold sm:inline">Alerts</span> : null}
      {unreadCount > 0 ? (
        <span
          data-testid="notification-bell-badge"
          className="qc-tabular inline-flex min-w-[20px] items-center justify-center rounded-md bg-[#075E46] px-1.5 py-0.5 text-[11px] font-semibold leading-none text-white"
        >
          {badgeText}
        </span>
      ) : null}
    </Link>
  );
}
