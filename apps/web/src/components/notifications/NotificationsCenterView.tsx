'use client';

import {
  NOTIFICATION_EVENT_TYPES,
  type NoticeDto,
  type NotificationEventType,
  type PaginationMeta,
  type UserRole,
} from '@quickcart/contracts';
import { ArrowRight, Bell, Check, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNotificationsContext } from '@/components/notifications/NotificationProvider';
import { ApiRequestError, apiFetch, isAbortError } from '@/lib/client/api';
import { formatOrderTimestamp } from '@/lib/client/store-format';

interface NotificationsCenterViewProps {
  role: UserRole;
  initialItems: NoticeDto[];
  initialMeta: PaginationMeta;
  initialUnreadCount: number;
  initialUnreadOnly: boolean;
  initialTypeFilter: NotificationEventType | '';
  initialError?: string | null;
}

const EVENT_TYPE_LABELS: Record<NotificationEventType, string> = {
  'orders.confirmed': 'Order confirmed',
  'orders.preparing': 'Order preparing',
  'orders.ready_for_pickup': 'Ready for pickup',
  'orders.assigned': 'Courier assigned',
  'orders.picked_up': 'Order picked up',
  'orders.out_for_delivery': 'Out for delivery',
  'orders.delivered': 'Order delivered',
  'orders.delivery_failed': 'Delivery failed',
  'orders.cancelled': 'Order cancelled',
  'orders.reservation_expired': 'Reservation expired',
  'payments.paid': 'Payment confirmed',
  'payments.refund_queued': 'Refund queued',
  'payments.refund_succeeded': 'Refund completed',
  'payments.refund_failed': 'Refund action needed',
  'payments.settlement_mismatch': 'Settlement mismatch',
  'dispatch.assignment_revoked': 'Assignment revoked',
  'dispatch.delivery_completed': 'Delivery completed',
  'dispatch.delivery_failed': 'Failed delivery alert',
  'dispatch.custody_resolved': 'Custody resolved',
};

function formatEventTypeLabel(type: string): string {
  if (type in EVENT_TYPE_LABELS) {
    return EVENT_TYPE_LABELS[type as NotificationEventType];
  }
  return type.replaceAll('.', ' · ').replaceAll('_', ' ');
}

function resolveNotificationTarget(
  notice: NoticeDto,
  role: UserRole,
): { href: string; label: string } | null {
  const { resourceType, resourceId, type } = notice;

  if (role === 'customer') {
    if (resourceType === 'Order' && resourceId) {
      return { href: `/orders/${resourceId}`, label: 'View order' };
    }
    if (resourceType === 'PaymentAttempt' || resourceType === 'Refund') {
      return { href: '/orders', label: 'View order payments' };
    }
    if (resourceType === 'DeliveryAssignment') {
      return { href: '/orders', label: 'View orders' };
    }
    return null;
  }

  if (role === 'admin') {
    if (resourceType === 'Order' && resourceId) {
      return { href: `/admin/orders/${resourceId}`, label: 'Inspect order' };
    }
    if (resourceType === 'PaymentAttempt') {
      return { href: '/admin/payments', label: 'Open payments console' };
    }
    if (resourceType === 'Refund') {
      return { href: '/admin/refunds', label: 'Open refunds console' };
    }
    if (resourceType === 'DeliveryAssignment') {
      if (type === 'dispatch.delivery_failed') {
        return { href: '/admin/dispatch/failures', label: 'Review failed custody' };
      }
      return { href: '/admin/dispatch', label: 'Open dispatch console' };
    }
    return null;
  }

  // role === 'delivery'
  if (resourceType === 'DeliveryAssignment') {
    if (type === 'dispatch.delivery_completed') {
      return { href: '/delivery/earnings', label: 'View earned summary' };
    }
    return { href: '/delivery', label: 'Open courier workspace' };
  }
  if (resourceType === 'Order') {
    return { href: '/delivery', label: 'Open courier workspace' };
  }
  return null;
}

function resolveRoleHomeTarget(role: UserRole): { href: string; label: string } {
  if (role === 'admin') {
    return { href: '/admin', label: 'Admin dashboard' };
  }
  if (role === 'delivery') {
    return { href: '/delivery', label: 'Courier workspace' };
  }
  return { href: '/orders', label: 'Your orders' };
}

export function NotificationsCenterView({
  role,
  initialItems,
  initialMeta,
  initialUnreadCount,
  initialUnreadOnly,
  initialTypeFilter,
  initialError = null,
}: NotificationsCenterViewProps) {
  const {
    unreadCount: providerUnreadCount,
    signalVersion,
    refreshUnreadCount,
    broadcastSync,
  } = useNotificationsContext();

  const [items, setItems] = useState<NoticeDto[]>(initialItems);
  const [meta, setMeta] = useState<PaginationMeta>(initialMeta);
  const [unreadOnly, setUnreadOnly] = useState<boolean>(initialUnreadOnly);
  const [typeFilter, setTypeFilter] = useState<NotificationEventType | ''>(initialTypeFilter);
  const [localUnreadHint, setLocalUnreadHint] = useState<number>(initialUnreadCount);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialError);
  const [markingIds, setMarkingIds] = useState<Record<string, boolean>>({});
  const [actionError, setActionError] = useState<string | null>(null);

  const listAbortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef<number>(0);
  const lastSignalVersionRef = useRef<number>(signalVersion);

  const displayedUnreadCount =
    providerUnreadCount > 0 || localUnreadHint === 0 ? providerUnreadCount : localUnreadHint;

  const fetchNotifications = useCallback(
    async (options: {
      unreadOnly: boolean;
      typeFilter: NotificationEventType | '';
      cursor?: string | null;
      append?: boolean;
    }): Promise<void> => {
      const append = Boolean(options.append && options.cursor);
      if (!append) {
        listAbortRef.current?.abort();
      }
      const controller = new AbortController();
      if (!append) {
        listAbortRef.current = controller;
      }

      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;

      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      setErrorMessage(null);

      try {
        const searchParams = new URLSearchParams();
        searchParams.set('limit', '20');
        searchParams.set('sort', 'created_desc');
        if (options.unreadOnly) {
          searchParams.set('unreadOnly', 'true');
        }
        if (options.typeFilter) {
          searchParams.set('type', options.typeFilter);
        }
        if (options.cursor) {
          searchParams.set('cursor', options.cursor);
        }

        const response = await apiFetch<NoticeDto[]>(
          `/api/notifications?${searchParams.toString()}`,
          { signal: controller.signal },
        );

        if (requestSeqRef.current !== seq && !append) {
          return;
        }

        setItems((prev) => {
          if (!append) {
            return response.data;
          }
          const existingIds = new Set(prev.map((row) => row.id));
          const merged = [...prev];
          for (const nextRow of response.data) {
            if (!existingIds.has(nextRow.id)) {
              merged.push(nextRow);
            }
          }
          return merged;
        });
        setMeta(response.meta ?? { nextCursor: null, limit: 20 });
      } catch (error: unknown) {
        if (isAbortError(error) || controller.signal.aborted) {
          return;
        }
        setErrorMessage(
          error instanceof ApiRequestError
            ? error.message
            : 'Unable to load notifications right now. Please try again.',
        );
      } finally {
        if (append) {
          setLoadingMore(false);
        } else if (requestSeqRef.current === seq) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (signalVersion > lastSignalVersionRef.current) {
      lastSignalVersionRef.current = signalVersion;
      void fetchNotifications({ unreadOnly, typeFilter });
    }
  }, [signalVersion, unreadOnly, typeFilter, fetchNotifications]);

  useEffect(() => {
    return () => {
      listAbortRef.current?.abort();
    };
  }, []);

  const handleToggleUnread = (nextUnreadOnly: boolean): void => {
    setUnreadOnly(nextUnreadOnly);
    setActionError(null);
    void fetchNotifications({ unreadOnly: nextUnreadOnly, typeFilter });
  };

  const handleTypeFilterChange = (nextType: string): void => {
    const validatedType = (NOTIFICATION_EVENT_TYPES as readonly string[]).includes(nextType)
      ? (nextType as NotificationEventType)
      : '';
    setTypeFilter(validatedType);
    setActionError(null);
    void fetchNotifications({ unreadOnly, typeFilter: validatedType });
  };

  const handleRefresh = (): void => {
    setActionError(null);
    void Promise.all([fetchNotifications({ unreadOnly, typeFilter }), refreshUnreadCount()]);
  };

  const handleMarkAsRead = async (noticeId: string): Promise<void> => {
    if (markingIds[noticeId]) {
      return;
    }
    setActionError(null);
    setMarkingIds((prev) => ({ ...prev, [noticeId]: true }));

    try {
      const response = await apiFetch<NoticeDto>(`/api/notifications/${noticeId}/read`, {
        method: 'PATCH',
        body: {},
      });
      const updatedNotice = response.data;
      setItems((prev) => {
        if (unreadOnly) {
          return prev.filter((item) => item.id !== updatedNotice.id);
        }
        return prev.map((item) => (item.id === updatedNotice.id ? updatedNotice : item));
      });
      const syncedCount = await refreshUnreadCount();
      if (typeof syncedCount === 'number') {
        setLocalUnreadHint(syncedCount);
      }
      broadcastSync();
    } catch (error: unknown) {
      setActionError(
        error instanceof ApiRequestError
          ? error.message
          : 'Unable to update read status. Please try again.',
      );
    } finally {
      setMarkingIds((prev) => {
        const next = { ...prev };
        delete next[noticeId];
        return next;
      });
    }
  };

  const homeTarget = resolveRoleHomeTarget(role);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#142B26] sm:text-[28px] sm:leading-[36px]">
            Notifications
          </h1>
          <p className="mt-1 text-sm text-[#3C5750]">
            Account-scoped order, payment, and dispatch alerts.{' '}
            <span className="qc-tabular font-semibold text-[#142B26]">
              {displayedUnreadCount} unread
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={loading}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-4 w-4 text-[#075E46] ${loading ? 'animate-spin' : ''}`}
            />
            <span>Refresh</span>
          </button>
          <Link
            href={homeTarget.href}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
          >
            <span>{homeTarget.label}</span>
            <ArrowRight aria-hidden="true" className="h-4 w-4" />
          </Link>
        </div>
      </div>

      <section
        aria-label="Notification filters"
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#D8E4DE] bg-white p-4"
      >
        <div
          role="group"
          aria-label="Read status filter"
          className="inline-flex rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-1"
        >
          <button
            type="button"
            onClick={() => handleToggleUnread(false)}
            aria-pressed={!unreadOnly}
            className={`min-h-[38px] rounded-md px-3.5 text-sm font-semibold ${
              !unreadOnly ? 'bg-[#075E46] text-white' : 'text-[#3C5750] hover:text-[#142B26]'
            }`}
          >
            All notifications
          </button>
          <button
            type="button"
            onClick={() => handleToggleUnread(true)}
            aria-pressed={unreadOnly}
            className={`min-h-[38px] rounded-md px-3.5 text-sm font-semibold ${
              unreadOnly ? 'bg-[#075E46] text-white' : 'text-[#3C5750] hover:text-[#142B26]'
            }`}
          >
            Unread only
          </button>
        </div>

        <div className="flex w-full items-center gap-2 sm:w-auto">
          <label
            htmlFor="notification-type-filter"
            className="shrink-0 text-xs font-semibold uppercase tracking-wide text-[#3C5750]"
          >
            Alert type
          </label>
          <select
            id="notification-type-filter"
            value={typeFilter}
            onChange={(event) => handleTypeFilterChange(event.target.value)}
            className="h-11 w-full rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3 text-sm text-[#142B26] focus:border-[#075E46] focus:bg-white sm:w-60"
          >
            <option value="">All alert types</option>
            {NOTIFICATION_EVENT_TYPES.map((eventType) => (
              <option key={eventType} value={eventType}>
                {formatEventTypeLabel(eventType)}
              </option>
            ))}
          </select>
        </div>
      </section>

      {actionError ? (
        <div
          role="alert"
          className="rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] px-4 py-3 text-sm text-[#7A1B14]"
        >
          {actionError}
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] p-5 text-sm text-[#7A1B14]"
        >
          <p>{errorMessage}</p>
          <button
            type="button"
            onClick={handleRefresh}
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            Retry
          </button>
        </div>
      ) : null}

      <section
        aria-label="Notification list"
        className="rounded-xl border border-[#D8E4DE] bg-white"
      >
        {loading && items.length === 0 ? (
          <div className="divide-y divide-[#D8E4DE]" aria-busy="true">
            {[0, 1, 2].map((skeletonIdx) => (
              <div key={skeletonIdx} className="space-y-2 p-5">
                <div className="h-3 w-36 animate-pulse rounded bg-[#EBF5F0]" />
                <div className="h-5 w-64 animate-pulse rounded bg-[#EBF5F0]" />
                <div className="h-4 w-full max-w-xl animate-pulse rounded bg-[#F7FAF8]" />
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
            <Bell aria-hidden="true" className="h-8 w-8 text-[#075E46]" />
            <h2 className="mt-3 text-base font-semibold text-[#142B26]">
              {unreadOnly ? 'All caught up' : 'No notifications yet'}
            </h2>
            <p className="mt-1 max-w-md text-sm text-[#3C5750]">
              {unreadOnly || typeFilter
                ? 'No notifications match your active filters.'
                : 'New order updates, payment events, and delivery status changes will appear here automatically.'}
            </p>
            {unreadOnly || typeFilter ? (
              <button
                type="button"
                onClick={() => {
                  setUnreadOnly(false);
                  setTypeFilter('');
                  void fetchNotifications({ unreadOnly: false, typeFilter: '' });
                }}
                className="mt-4 inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
              >
                Show all notifications
              </button>
            ) : null}
          </div>
        ) : (
          <ul className="divide-y divide-[#D8E4DE]">
            {items.map((notice) => {
              const isUnread = notice.readAt === null;
              const isMarking = Boolean(markingIds[notice.id]);
              const target = resolveNotificationTarget(notice, role);

              return (
                <li
                  key={notice.id}
                  data-testid={`notification-row-${notice.id}`}
                  className={`flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-start ${
                    isUnread ? 'bg-[#F7FAF8]' : 'bg-white'
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                      <span
                        className={`font-semibold uppercase tracking-wide ${
                          isUnread ? 'text-[#075E46]' : 'text-[#3C5750]'
                        }`}
                      >
                        {isUnread ? 'Unread' : 'Read'}
                      </span>
                      <span aria-hidden="true" className="text-[#D8E4DE]">
                        /
                      </span>
                      <span className="font-medium text-[#3C5750]">
                        {formatEventTypeLabel(notice.type)}
                      </span>
                      <span aria-hidden="true" className="text-[#D8E4DE]">
                        /
                      </span>
                      <time dateTime={notice.createdAt} className="qc-tabular text-[#3C5750]">
                        {formatOrderTimestamp(notice.createdAt)}
                      </time>
                    </div>

                    <h2 className="text-base font-semibold text-[#142B26]">{notice.title}</h2>
                    <p className="text-sm text-[#3C5750]">{notice.body}</p>
                    {notice.readAt ? (
                      <p className="qc-tabular text-xs text-[#3C5750]">
                        Read {formatOrderTimestamp(notice.readAt)}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
                    {isUnread ? (
                      <button
                        type="button"
                        onClick={() => void handleMarkAsRead(notice.id)}
                        disabled={isMarking}
                        data-testid={`mark-read-${notice.id}`}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-xs font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
                      >
                        <Check aria-hidden="true" className="h-3.5 w-3.5 text-[#075E46]" />
                        <span>{isMarking ? 'Saving...' : 'Mark as read'}</span>
                      </button>
                    ) : null}

                    {target ? (
                      <Link
                        href={target.href}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-xs font-semibold text-[#075E46] hover:border-[#075E46] hover:bg-[#EBF5F0]"
                      >
                        <span>{target.label}</span>
                        <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
                      </Link>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {meta.nextCursor ? (
          <div className="border-t border-[#D8E4DE] px-5 py-4">
            <button
              type="button"
              onClick={() =>
                void fetchNotifications({
                  unreadOnly,
                  typeFilter,
                  cursor: meta.nextCursor,
                  append: true,
                })
              }
              disabled={loadingMore}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
            >
              {loadingMore ? 'Loading older notifications...' : 'Load older notifications'}
            </button>
          </div>
        ) : null}
      </section>
    </div>
  );
}
