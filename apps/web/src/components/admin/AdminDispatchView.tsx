'use client';

import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  MapPin,
  RefreshCw,
  Send,
  ShieldAlert,
  Truck,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AdminDispatchEntryDto,
  AdminDispatchOrderInput,
  AdminDispatchQueue,
  AdminRevokeAssignmentInput,
  OrderCommandResultDto,
  PaginationMeta,
} from '@quickcart/contracts';
import { ConfirmActionDialog } from '@/components/identity/ConfirmActionDialog';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { SocketConnectionBanner } from '@/components/orders/SocketConnectionBanner';
import { useSocketContext } from '@/components/providers/SocketProvider';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { createClientIdempotencyKey } from '@/lib/client/checkout-draft';
import {
  formatMinorMoney,
  formatOrderStatusLabel,
  formatOrderTimestamp,
} from '@/lib/client/store-format';

interface AdminDispatchViewProps {
  initialItems: AdminDispatchEntryDto[];
  initialMeta: PaginationMeta;
  initialQueue?: AdminDispatchQueue | undefined;
  initialOrderIdFilter?: string | undefined;
}

const QUEUE_TABS: ReadonlyArray<{
  key: AdminDispatchQueue | 'all';
  label: string;
}> = [
  { key: 'all', label: 'All Dispatchable' },
  { key: 'ready', label: 'Ready' },
  { key: 'open', label: 'Open Offers' },
  { key: 'assigned', label: 'Assigned' },
  { key: 'active', label: 'Active Trips' },
  { key: 'failed', label: 'Failed / Custody' },
];

function formatAssignmentStatusLabel(status: string): string {
  switch (status) {
    case 'Open':
      return 'Open Offer';
    case 'Assigned':
      return 'Courier Assigned';
    case 'PickedUp':
      return 'Picked Up';
    case 'OutForDelivery':
      return 'Out for Delivery';
    case 'Completed':
      return 'Completed';
    case 'Failed':
      return 'Delivery Failed';
    case 'Cancelled':
      return 'Revoked / Cancelled';
    case 'Expired':
      return 'Expired';
    default:
      return status;
  }
}

export function AdminDispatchView({
  initialItems,
  initialMeta,
  initialQueue,
  initialOrderIdFilter,
}: AdminDispatchViewProps) {
  const {
    recoveryEpoch,
    subscribeOrderEvents,
    subscribeDeliveryRequests,
    subscribeAssignmentTaken,
    subscribeAssignmentRevoked,
  } = useSocketContext();

  const [items, setItems] = useState<AdminDispatchEntryDto[]>(initialItems);
  const [meta, setMeta] = useState<PaginationMeta>(initialMeta);
  const [queueFilter, setQueueFilter] = useState<AdminDispatchQueue | 'all'>(initialQueue ?? 'all');
  const [orderIdFilter, setOrderIdFilter] = useState<string>(initialOrderIdFilter ?? '');
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [dispatchingOrderId, setDispatchingOrderId] = useState<string | null>(null);
  const [dispatchKeys, setDispatchKeys] = useState<Record<string, string>>({});

  const [notice, setNotice] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);

  const [revokeTarget, setRevokeTarget] = useState<AdminDispatchEntryDto | null>(null);
  const [revokeKey, setRevokeKey] = useState<string>(() => createClientIdempotencyKey());
  const [revokePending, setRevokePending] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const liveRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const buildQueryString = useCallback(
    (nextQueue: AdminDispatchQueue | 'all', nextOrderId: string, cursor?: string): string => {
      const params = new URLSearchParams();
      params.set('limit', '20');
      if (nextQueue !== 'all') {
        params.set('queue', nextQueue);
      }
      if (nextOrderId.trim().length > 0) {
        params.set('orderId', nextOrderId.trim());
      }
      if (cursor) {
        params.set('cursor', cursor);
      }
      return params.toString();
    },
    [],
  );

  const fetchDispatchQueue = useCallback(
    async (
      nextQueue: AdminDispatchQueue | 'all',
      nextOrderId: string,
      options: { cursor?: string; append?: boolean; silent?: boolean } = {},
    ): Promise<void> => {
      if (options.append) {
        setLoadingMore(true);
      } else if (!options.silent) {
        setLoading(true);
      }
      if (!options.silent) {
        setErrorState(null);
      }

      try {
        const qs = buildQueryString(nextQueue, nextOrderId, options.cursor);
        const res = await apiFetch<AdminDispatchEntryDto[]>(`/api/admin/dispatch?${qs}`);
        setItems((prev) => (options.append ? [...prev, ...res.data] : res.data));
        setMeta(res.meta ?? { nextCursor: null, limit: 20 });
      } catch (error: unknown) {
        if (!options.silent) {
          if (error instanceof ApiRequestError) {
            setErrorState({
              message: error.message,
              ...(error.correlationId ? { correlationId: error.correlationId } : {}),
            });
          } else {
            setErrorState({ message: 'Unable to load the dispatch board right now.' });
          }
        }
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [buildQueryString],
  );

  const scheduleLiveRefresh = useCallback((): void => {
    if (liveRefreshTimerRef.current !== null) {
      clearTimeout(liveRefreshTimerRef.current);
    }
    liveRefreshTimerRef.current = setTimeout(() => {
      void fetchDispatchQueue(queueFilter, orderIdFilter, { silent: true });
    }, 250);
  }, [fetchDispatchQueue, orderIdFilter, queueFilter]);

  useEffect(() => {
    const unsubOrders = subscribeOrderEvents(() => {
      scheduleLiveRefresh();
    });
    const unsubOffers = subscribeDeliveryRequests(() => {
      scheduleLiveRefresh();
    });
    const unsubTaken = subscribeAssignmentTaken(() => {
      scheduleLiveRefresh();
    });
    const unsubRevoked = subscribeAssignmentRevoked(() => {
      scheduleLiveRefresh();
    });

    return () => {
      unsubOrders();
      unsubOffers();
      unsubTaken();
      unsubRevoked();
      if (liveRefreshTimerRef.current !== null) {
        clearTimeout(liveRefreshTimerRef.current);
      }
    };
  }, [
    scheduleLiveRefresh,
    subscribeAssignmentRevoked,
    subscribeAssignmentTaken,
    subscribeDeliveryRequests,
    subscribeOrderEvents,
  ]);

  useEffect(() => {
    if (recoveryEpoch <= 0) {
      return;
    }
    let cancelled = false;
    const qs = buildQueryString(queueFilter, orderIdFilter);
    void apiFetch<AdminDispatchEntryDto[]>(`/api/admin/dispatch?${qs}`)
      .then((res) => {
        if (cancelled) {
          return;
        }
        setItems(res.data);
        setMeta(res.meta ?? { nextCursor: null, limit: 20 });
      })
      .catch(() => {
        // Silent reconnect refresh leaves current list intact on transient errors
      });
    return () => {
      cancelled = true;
    };
  }, [buildQueryString, orderIdFilter, queueFilter, recoveryEpoch]);

  const handleSelectQueueTab = (nextQueue: AdminDispatchQueue | 'all'): void => {
    setQueueFilter(nextQueue);
    setNotice(null);
    void fetchDispatchQueue(nextQueue, orderIdFilter);
  };

  const handleDispatchOrder = async (entry: AdminDispatchEntryDto): Promise<void> => {
    if (dispatchingOrderId) {
      return;
    }
    setDispatchingOrderId(entry.order.id);
    setErrorState(null);
    setNotice(null);

    const slot = `dispatch:${entry.order.id}:v${entry.order.version}`;
    const key = dispatchKeys[slot] ?? createClientIdempotencyKey();
    if (!dispatchKeys[slot]) {
      setDispatchKeys((prev) => ({ ...prev, [slot]: key }));
    }

    const payload: AdminDispatchOrderInput = {
      expectedVersion: entry.order.version,
    };

    try {
      const response = await apiFetch<OrderCommandResultDto>(
        `/api/admin/orders/${encodeURIComponent(entry.order.id)}/actions/dispatch`,
        {
          method: 'POST',
          headers: {
            'Idempotency-Key': key,
          },
          body: payload,
        },
      );

      const assignment = response.data.assignment;
      setNotice(
        assignment
          ? `Dispatched offer for ${response.data.order.orderNumber} (Payout ${formatMinorMoney(assignment.courierPayoutMinor, response.data.order.currency)}, expires ${formatOrderTimestamp(assignment.expiresAt, response.data.order.timeZone)}).`
          : `Dispatched delivery offer for ${response.data.order.orderNumber}.`,
      );
      await fetchDispatchQueue(queueFilter, orderIdFilter, { silent: true });
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
        await fetchDispatchQueue(queueFilter, orderIdFilter, { silent: true });
      } else {
        setErrorState({ message: 'Unable to dispatch delivery offer right now.' });
      }
    } finally {
      setDispatchingOrderId(null);
    }
  };

  const handleOpenRevokeDialog = (entry: AdminDispatchEntryDto): void => {
    setRevokeError(null);
    setRevokeKey(createClientIdempotencyKey());
    setRevokeTarget(entry);
  };

  const handleConfirmRevoke = async (reason: string): Promise<void> => {
    if (!revokeTarget || !revokeTarget.assignment || revokePending) {
      return;
    }
    setRevokePending(true);
    setRevokeError(null);
    setNotice(null);

    const payload: AdminRevokeAssignmentInput = {
      assignmentId: revokeTarget.assignment.id,
      reason,
      expectedVersion: revokeTarget.assignment.version,
    };

    try {
      const response = await apiFetch<OrderCommandResultDto>(
        `/api/admin/orders/${encodeURIComponent(revokeTarget.order.id)}/actions/revoke`,
        {
          method: 'POST',
          headers: {
            'Idempotency-Key': revokeKey,
          },
          body: payload,
        },
      );
      const formerCourier = revokeTarget.assignment.courierName;
      const attempt = revokeTarget.assignment.attemptNumber;
      setRevokeTarget(null);
      setNotice(
        formerCourier
          ? `Revoked attempt #${attempt} from ${formerCourier} for ${response.data.order.orderNumber}. Former courier access has been cleared and the order is ready for redispatch.`
          : `Cancelled open offer attempt #${attempt} for ${response.data.order.orderNumber}. The order is ready for redispatch.`,
      );
      await fetchDispatchQueue(queueFilter, orderIdFilter, { silent: true });
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setRevokeError(error.message);
        await fetchDispatchQueue(queueFilter, orderIdFilter, { silent: true });
      } else {
        setRevokeError('Unable to revoke delivery assignment right now.');
      }
    } finally {
      setRevokePending(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[#3C5750]">
            Fulfillment &amp; Courier Dispatch · M10
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-[#142B26]">
            Dispatch queue &amp; active attempts
          </h1>
          <p className="max-w-2xl text-sm text-[#3C5750]">
            Broadcast bounded offers for ReadyForPickup orders, monitor courier claims, and revoke
            pre-pickup assignments cleanly before redispatching.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/admin/dispatch/failures"
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F2D3A4] bg-[#FFFBEB] px-4 text-sm font-semibold text-[#7A4300] hover:border-[#075E46]"
          >
            <ShieldAlert aria-hidden="true" className="h-4 w-4" />
            <span>Failed Custody (M11)</span>
          </Link>
          <button
            type="button"
            disabled={loading}
            onClick={() => void fetchDispatchQueue(queueFilter, orderIdFilter)}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
          >
            <RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            <span>{loading ? 'Refreshing...' : 'Refresh queue'}</span>
          </button>
        </div>
      </div>

      <SocketConnectionBanner
        onManualRefresh={() => void fetchDispatchQueue(queueFilter, orderIdFilter)}
      />

      {notice ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-4 text-sm text-[#0E4E31]"
        >
          <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
          <p className="font-medium">{notice}</p>
        </div>
      ) : null}

      {errorState ? (
        <FormErrorSummary
          title="Dispatch command failed"
          message={errorState.message}
          correlationId={errorState.correlationId}
        />
      ) : null}

      {/* Filter Bar */}
      <section
        aria-label="Dispatch queue filters"
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#D8E4DE] bg-white p-4"
      >
        <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Queue views">
          {QUEUE_TABS.map((tab) => {
            const active = queueFilter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleSelectQueueTab(tab.key)}
                className={`inline-flex min-h-[40px] items-center rounded-lg px-3.5 text-xs font-semibold transition-colors ${
                  active
                    ? 'bg-[#075E46] text-white'
                    : 'border border-[#D8E4DE] bg-[#F7FAF8] text-[#142B26] hover:border-[#075E46]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {orderIdFilter ? (
          <div className="flex items-center gap-2">
            <span className="qc-tabular rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-2.5 py-1.5 font-mono text-xs text-[#142B26]">
              Order ID: {orderIdFilter}
            </span>
            <button
              type="button"
              onClick={() => {
                setOrderIdFilter('');
                void fetchDispatchQueue(queueFilter, '');
              }}
              className="text-xs font-semibold text-[#075E46] hover:underline"
            >
              Clear filter
            </button>
          </div>
        ) : null}
      </section>

      {/* Queue List */}
      {items.length === 0 ? (
        <section className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
          <Truck aria-hidden="true" className="mx-auto h-8 w-8 text-[#3C5750]" />
          <h2 className="mt-3 text-base font-semibold text-[#142B26]">
            No dispatch entries match this queue view
          </h2>
          <p className="mt-1 text-sm text-[#3C5750]">
            Orders appear here once prepared and marked Ready for Pickup on the order operations
            board.
          </p>
          <div className="mt-4">
            <Link
              href="/admin/orders"
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#075E46] px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
            >
              Open orders queue
            </Link>
          </div>
        </section>
      ) : (
        <section aria-label="Dispatch entries" className="space-y-4">
          <div className="overflow-x-auto rounded-xl border border-[#D8E4DE] bg-white">
            <table className="w-full min-w-[760px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[#D8E4DE] bg-[#F7FAF8] text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                  <th className="px-4 py-3">Order &amp; Area</th>
                  <th className="px-4 py-3">Order State</th>
                  <th className="px-4 py-3">Attempt &amp; Offer Window</th>
                  <th className="px-4 py-3">Courier &amp; Payout</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D8E4DE]/80">
                {items.map((entry) => {
                  const assignment = entry.assignment;
                  const isDispatching = dispatchingOrderId === entry.order.id;
                  const custodyHeld = assignment?.custodyStatus === 'Held';

                  return (
                    <tr
                      key={`${entry.order.id}:${assignment?.id ?? 'unassigned'}`}
                      className="align-top hover:bg-[#F7FAF8]/60"
                    >
                      <td className="px-4 py-3.5">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <Link
                              href={`/admin/orders/${encodeURIComponent(entry.order.id)}`}
                              className="qc-tabular font-mono text-sm font-semibold text-[#075E46] hover:underline"
                            >
                              {entry.order.orderNumber}
                            </Link>
                            <span className="qc-tabular text-xs text-[#3C5750]">
                              Order v{entry.order.version}
                            </span>
                          </div>
                          <p className="text-xs font-medium text-[#142B26]">
                            {entry.order.coarseArea}
                          </p>
                          <p className="qc-tabular text-xs text-[#3C5750]">
                            {entry.order.itemCount} {entry.order.itemCount === 1 ? 'item' : 'items'}{' '}
                            · Total {formatMinorMoney(entry.order.totalMinor, entry.order.currency)}
                          </p>
                        </div>
                      </td>

                      <td className="px-4 py-3.5">
                        <div className="space-y-1">
                          <span className="inline-flex items-center rounded-md border border-[#D8E4DE] bg-[#F7FAF8] px-2 py-0.5 text-xs font-semibold text-[#142B26]">
                            {formatOrderStatusLabel(entry.order.orderStatus)}
                          </span>
                          <p className="qc-tabular text-xs text-[#3C5750]">
                            {formatOrderTimestamp(entry.order.placedAt, entry.order.timeZone)}
                          </p>
                        </div>
                      </td>

                      <td className="px-4 py-3.5">
                        {assignment ? (
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="qc-tabular text-xs font-semibold text-[#142B26]">
                                Attempt #{assignment.attemptNumber} ·{' '}
                                {formatAssignmentStatusLabel(assignment.status)}
                              </span>
                              <span className="qc-tabular text-xs text-[#3C5750]">
                                (v{assignment.version})
                              </span>
                            </div>

                            {assignment.expiresAt ? (
                              <p className="qc-tabular flex items-center gap-1 text-xs text-[#3C5750]">
                                <Clock aria-hidden="true" className="h-3.5 w-3.5 text-[#075E46]" />
                                <span>
                                  Expires{' '}
                                  {formatOrderTimestamp(assignment.expiresAt, entry.order.timeZone)}
                                </span>
                              </p>
                            ) : null}

                            {custodyHeld ? (
                              <p className="flex items-center gap-1 text-xs font-semibold text-[#B42318]">
                                <ShieldAlert aria-hidden="true" className="h-3.5 w-3.5" />
                                <span>Physical Custody Held</span>
                              </p>
                            ) : null}

                            {assignment.cancellationReason ? (
                              <p className="text-xs text-[#3C5750]">
                                Reason: {assignment.cancellationReason}
                              </p>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-xs text-[#3C5750]">
                            Awaiting initial offer broadcast
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3.5">
                        {assignment ? (
                          <div className="space-y-1">
                            <p className="text-xs font-semibold text-[#142B26]">
                              {assignment.courierName ??
                                (assignment.status === 'Open' ? 'Open broadcast' : 'Unassigned')}
                            </p>
                            <p className="qc-tabular text-xs font-medium text-[#075E46]">
                              Payout:{' '}
                              {formatMinorMoney(assignment.courierPayoutMinor, assignment.currency)}
                            </p>
                          </div>
                        ) : (
                          <span className="text-xs text-[#3C5750]">Locked on dispatch</span>
                        )}
                      </td>

                      <td className="px-4 py-3.5 text-right">
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          {entry.allowedActions.canDispatch ? (
                            <button
                              type="button"
                              disabled={Boolean(dispatchingOrderId) || revokePending}
                              onClick={() => void handleDispatchOrder(entry)}
                              className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#075E46] px-3.5 text-xs font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
                            >
                              <Send aria-hidden="true" className="h-3.5 w-3.5" />
                              <span>{isDispatching ? 'Dispatching...' : 'Dispatch Offer'}</span>
                            </button>
                          ) : null}

                          {entry.allowedActions.canRevoke && assignment ? (
                            <button
                              type="button"
                              disabled={Boolean(dispatchingOrderId) || revokePending}
                              onClick={() => handleOpenRevokeDialog(entry)}
                              className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F3C5C1] bg-white px-3.5 text-xs font-semibold text-[#B42318] hover:bg-[#FEF3F2] disabled:opacity-60"
                            >
                              <XCircle aria-hidden="true" className="h-3.5 w-3.5" />
                              <span>Revoke Attempt</span>
                            </button>
                          ) : null}

                          {entry.order.orderStatus === 'DeliveryFailed' ||
                          (custodyHeld &&
                            (entry.order.orderStatus === 'PickedUp' ||
                              entry.order.orderStatus === 'OutForDelivery')) ? (
                            <Link
                              href={`/admin/dispatch/failures?orderId=${encodeURIComponent(entry.order.id)}`}
                              className={`inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 text-xs font-semibold ${
                                entry.order.orderStatus === 'DeliveryFailed'
                                  ? 'bg-[#B42318] text-white hover:bg-[#911B12]'
                                  : 'border border-[#F2D3A4] bg-[#FFFBEB] text-[#7A4300] hover:bg-[#FEF3C7]'
                              }`}
                            >
                              <ShieldAlert aria-hidden="true" className="h-3.5 w-3.5" />
                              <span>
                                {entry.order.orderStatus === 'DeliveryFailed'
                                  ? 'Resolve Failure'
                                  : 'Resolve Custody (M11)'}
                              </span>
                            </Link>
                          ) : null}

                          {entry.order.orderStatus === 'Assigned' ||
                          entry.order.orderStatus === 'PickedUp' ||
                          entry.order.orderStatus === 'OutForDelivery' ||
                          entry.order.orderStatus === 'DeliveryFailed' ? (
                            <Link
                              href={`/orders/${encodeURIComponent(entry.order.id)}/tracking`}
                              className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
                            >
                              <MapPin aria-hidden="true" className="h-3.5 w-3.5 text-[#075E46]" />
                              <span>Live Map</span>
                            </Link>
                          ) : null}

                          {!entry.allowedActions.canDispatch &&
                          !entry.allowedActions.canRevoke &&
                          entry.order.orderStatus !== 'DeliveryFailed' ? (
                            <Link
                              href={`/admin/orders/${encodeURIComponent(entry.order.id)}`}
                              className="inline-flex min-h-[40px] items-center rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
                            >
                              Inspect Order
                            </Link>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {meta.nextCursor ? (
            <div className="flex justify-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() =>
                  void fetchDispatchQueue(queueFilter, orderIdFilter, {
                    cursor: meta.nextCursor ?? undefined,
                    append: true,
                  })
                }
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D8E4DE] bg-white px-5 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
              >
                {loadingMore ? 'Loading more...' : 'Load more dispatch entries'}
              </button>
            </div>
          ) : null}
        </section>
      )}

      {revokeTarget && revokeTarget.assignment ? (
        <ConfirmActionDialog
          open={Boolean(revokeTarget)}
          title="Revoke delivery attempt before pickup"
          entityLabel={`${revokeTarget.order.orderNumber} · Attempt #${revokeTarget.assignment.attemptNumber} (Assignment v${revokeTarget.assignment.version})`}
          consequence={
            revokeTarget.assignment.courierName
              ? `Immediately cancels assignment for ${revokeTarget.assignment.courierName}, releases their active trip lock, evicts their assignment socket access, and returns ${revokeTarget.order.orderNumber} to ReadyForPickup for redispatch.`
              : `Cancels the active open delivery offer for ${revokeTarget.order.orderNumber} so a new offer attempt can be dispatched.`
          }
          confirmLabel="Confirm Revocation"
          destructive
          requireReason
          reasonLabel="Operational revocation reason"
          reasonPlaceholder="e.g., Courier unable to reach store within pickup SLA; reassigning"
          pending={revokePending}
          errorMessage={revokeError}
          onCancel={() => {
            if (!revokePending) {
              setRevokeTarget(null);
            }
          }}
          onConfirm={handleConfirmRevoke}
        />
      ) : null}

      <div className="flex items-start gap-2.5 rounded-xl border border-[#D8E4DE] bg-white px-4 py-3 text-xs text-[#3C5750]">
        <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#075E46]" />
        <p>
          Optimistic version guide: <strong className="text-[#142B26]">Dispatch Offer</strong>{' '}
          checks <code className="font-mono text-[#142B26]">Order.version</code>, while{' '}
          <strong className="text-[#142B26]">Revoke Attempt</strong> checks{' '}
          <code className="font-mono text-[#142B26]">DeliveryAssignment.version</code>.
        </p>
      </div>
    </div>
  );
}
