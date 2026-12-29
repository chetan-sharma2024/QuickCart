'use client';

import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  MapPin,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Truck,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import type {
  AdminDispatchEntryDto,
  AdminOrderDetailBundleDto,
  AdminResolveFailureDecision,
  AdminResolveFailureInput,
  OrderCommandResultDto,
  PaginationMeta,
  ResolveFailureItemInput,
} from '@quickcart/contracts';
import { ProductMediaImage } from '@/components/catalog/ProductMediaImage';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { SocketConnectionBanner } from '@/components/orders/SocketConnectionBanner';
import { useSocketContext } from '@/components/providers/SocketProvider';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { createClientIdempotencyKey } from '@/lib/client/checkout-draft';
import {
  formatMinorMoney,
  formatOrderStatusLabel,
  formatOrderTimestamp,
  formatPaymentMethodLabel,
  formatPaymentStatusLabel,
} from '@/lib/client/store-format';
import type { AdminFailureQueueEntry } from '@/lib/server/tracking';

interface AdminFailureResolutionViewProps {
  initialItems: AdminFailureQueueEntry[];
  initialMeta: PaginationMeta;
  initialOrderIdFilter?: string | undefined;
}

interface OrderResolutionDraft {
  decision: AdminResolveFailureDecision;
  reason: string;
  items: Record<
    string,
    {
      returnedSellableQty: number;
      damagedQty: number;
      missingQty: number;
    }
  >;
}

function buildDefaultDraft(bundle: AdminOrderDetailBundleDto): OrderResolutionDraft {
  const items: OrderResolutionDraft['items'] = {};
  for (const item of bundle.order.items) {
    items[item.productId] = {
      returnedSellableQty: item.quantity,
      damagedQty: 0,
      missingQty: 0,
    };
  }
  return {
    decision: 'Retry',
    reason: '',
    items,
  };
}

function parseNonNegativeInt(raw: string): number {
  const cleaned = raw.replace(/[^\d]/g, '');
  if (!cleaned) {
    return 0;
  }
  const parsed = Number.parseInt(cleaned, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return 0;
  }
  return parsed;
}

export function AdminFailureResolutionView({
  initialItems,
  initialMeta,
  initialOrderIdFilter,
}: AdminFailureResolutionViewProps) {
  const { recoveryEpoch, subscribeOrderEvents } = useSocketContext();

  const [entries, setEntries] = useState<AdminFailureQueueEntry[]>(initialItems);
  const [meta, setMeta] = useState<PaginationMeta>(initialMeta);
  const [orderIdFilter, setOrderIdFilter] = useState<string>(initialOrderIdFilter ?? '');
  const [drafts, setDrafts] = useState<Record<string, OrderResolutionDraft>>(() => {
    const map: Record<string, OrderResolutionDraft> = {};
    for (const item of initialItems) {
      map[item.bundle.order.id] = buildDefaultDraft(item.bundle);
    }
    return map;
  });

  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [submittingOrderId, setSubmittingOrderId] = useState<string | null>(null);
  const [submitKeys, setSubmitKeys] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);

  const syncDraftsWithEntries = useCallback((nextEntries: AdminFailureQueueEntry[]) => {
    setDrafts((prev) => {
      const updated = { ...prev };
      for (const item of nextEntries) {
        const orderId = item.bundle.order.id;
        if (!updated[orderId]) {
          updated[orderId] = buildDefaultDraft(item.bundle);
        }
      }
      return updated;
    });
  }, []);

  const fetchFailedQueue = useCallback(
    async (
      nextOrderId: string,
      options: { cursor?: string; append?: boolean; silent?: boolean } = {},
    ): Promise<void> => {
      if (options.append) {
        setLoadingMore(true);
      } else if (!options.silent) {
        setRefreshing(true);
      }
      if (!options.silent) {
        setErrorState(null);
      }

      try {
        const params = new URLSearchParams({ queue: 'failed', limit: '20' });
        if (nextOrderId.trim().length > 0) {
          params.set('orderId', nextOrderId.trim());
        }
        if (options.cursor) {
          params.set('cursor', options.cursor);
        }

        const dispatchRes = await apiFetch<AdminDispatchEntryDto[]>(
          `/api/admin/dispatch?${params.toString()}`,
        );
        const bundles = await Promise.all(
          dispatchRes.data.map(async (entry) => {
            const detailRes = await apiFetch<AdminOrderDetailBundleDto>(
              `/api/admin/orders/${encodeURIComponent(entry.order.id)}`,
            );
            return detailRes.data;
          }),
        );

        const nextEntries: AdminFailureQueueEntry[] = dispatchRes.data.map((entry, index) => ({
          entry,
          bundle: bundles[index]!,
        }));

        syncDraftsWithEntries(nextEntries);
        setEntries((prev) => (options.append ? [...prev, ...nextEntries] : nextEntries));
        setMeta(dispatchRes.meta ?? { nextCursor: null, limit: 20 });
      } catch (error: unknown) {
        if (!options.silent) {
          if (error instanceof ApiRequestError) {
            setErrorState({
              message: error.message,
              ...(error.correlationId ? { correlationId: error.correlationId } : {}),
            });
          } else {
            setErrorState({
              message: 'Unable to load failed delivery custody queue right now.',
            });
          }
        }
      } finally {
        setRefreshing(false);
        setLoadingMore(false);
      }
    },
    [syncDraftsWithEntries],
  );

  useEffect(() => {
    const unsubOrders = subscribeOrderEvents((event) => {
      if (
        event.status === 'DeliveryFailed' ||
        event.status === 'ReadyForPickup' ||
        event.status === 'Cancelled' ||
        (orderIdFilter.trim().length > 0 &&
          (event.status === 'PickedUp' || event.status === 'OutForDelivery'))
      ) {
        void fetchFailedQueue(orderIdFilter, { silent: true });
      }
    });
    return () => unsubOrders();
  }, [fetchFailedQueue, orderIdFilter, subscribeOrderEvents]);

  useEffect(() => {
    if (recoveryEpoch <= 0) {
      return;
    }
    let cancelled = false;
    const params = new URLSearchParams({ queue: 'failed', limit: '20' });
    if (orderIdFilter.trim().length > 0) {
      params.set('orderId', orderIdFilter.trim());
    }
    void apiFetch<AdminDispatchEntryDto[]>(`/api/admin/dispatch?${params.toString()}`)
      .then(async (dispatchRes) => {
        const bundles = await Promise.all(
          dispatchRes.data.map(async (entry) => {
            const detailRes = await apiFetch<AdminOrderDetailBundleDto>(
              `/api/admin/orders/${encodeURIComponent(entry.order.id)}`,
            );
            return detailRes.data;
          }),
        );
        if (cancelled) {
          return;
        }
        const nextEntries: AdminFailureQueueEntry[] = dispatchRes.data.map((entry, index) => ({
          entry,
          bundle: bundles[index]!,
        }));
        syncDraftsWithEntries(nextEntries);
        setEntries(nextEntries);
        setMeta(dispatchRes.meta ?? { nextCursor: null, limit: 20 });
      })
      .catch(() => {
        // Leave existing list intact on transient reconnect error
      });
    return () => {
      cancelled = true;
    };
  }, [orderIdFilter, recoveryEpoch, syncDraftsWithEntries]);

  const updateDraftDecision = (orderId: string, decision: AdminResolveFailureDecision): void => {
    setDrafts((prev) => {
      const current = prev[orderId];
      if (!current) {
        return prev;
      }
      return {
        ...prev,
        [orderId]: {
          ...current,
          decision,
        },
      };
    });
  };

  const updateDraftReason = (orderId: string, reason: string): void => {
    setDrafts((prev) => {
      const current = prev[orderId];
      if (!current) {
        return prev;
      }
      return {
        ...prev,
        [orderId]: {
          ...current,
          reason,
        },
      };
    });
  };

  const updateItemQty = (
    orderId: string,
    productId: string,
    field: 'returnedSellableQty' | 'damagedQty' | 'missingQty',
    rawValue: string,
  ): void => {
    const nextQty = parseNonNegativeInt(rawValue);
    setDrafts((prev) => {
      const current = prev[orderId];
      if (!current) {
        return prev;
      }
      const existingItem = current.items[productId] ?? {
        returnedSellableQty: 0,
        damagedQty: 0,
        missingQty: 0,
      };
      return {
        ...prev,
        [orderId]: {
          ...current,
          items: {
            ...current.items,
            [productId]: {
              ...existingItem,
              [field]: nextQty,
            },
          },
        },
      };
    });
  };

  const handleSubmitResolution = async (record: AdminFailureQueueEntry): Promise<void> => {
    if (submittingOrderId) {
      return;
    }
    const order = record.bundle.order;
    const failedAssignment =
      record.entry.assignment ??
      record.bundle.assignments.find(
        (item) => item.id === order.currentAssignmentId && item.status === 'Failed',
      ) ??
      record.bundle.assignments.find((item) => item.status === 'Failed') ??
      null;

    if (!failedAssignment) {
      setErrorState({
        message: `Order ${order.orderNumber} has no failed delivery assignment attached for resolution.`,
      });
      return;
    }

    const draft = drafts[order.id] ?? buildDefaultDraft(record.bundle);
    const trimmedReason = draft.reason.trim();
    if (trimmedReason.length < 3) {
      setErrorState({
        message: 'Enter a custody resolution reason (at least 3 characters) before submitting.',
      });
      return;
    }

    const resolutionItems: ResolveFailureItemInput[] = [];
    for (const item of order.items) {
      const counts = draft.items[item.productId] ?? {
        returnedSellableQty: item.quantity,
        damagedQty: 0,
        missingQty: 0,
      };
      const reconciled = counts.returnedSellableQty + counts.damagedQty + counts.missingQty;
      if (reconciled !== item.quantity) {
        setErrorState({
          message: `Item "${item.name}" reconciles to ${reconciled}, which must equal its committed quantity (${item.quantity}).`,
        });
        return;
      }
      resolutionItems.push({
        productId: item.productId,
        returnedSellableQty: counts.returnedSellableQty,
        damagedQty: counts.damagedQty,
        missingQty: counts.missingQty,
      });
    }

    setSubmittingOrderId(order.id);
    setErrorState(null);
    setNotice(null);

    const payloadSignature = JSON.stringify({
      decision: draft.decision,
      reason: trimmedReason,
      items: resolutionItems,
      v: order.version,
    });
    const slot = `resolve:${order.id}:${payloadSignature}`;
    const key = submitKeys[slot] ?? createClientIdempotencyKey();
    if (!submitKeys[slot]) {
      setSubmitKeys((prev) => ({ ...prev, [slot]: key }));
    }

    const payload: AdminResolveFailureInput = {
      assignmentId: failedAssignment.id,
      decision: draft.decision,
      items: resolutionItems,
      reason: trimmedReason,
      expectedVersion: order.version,
    };

    try {
      const response = await apiFetch<OrderCommandResultDto>(
        `/api/admin/orders/${encodeURIComponent(order.id)}/actions/resolve-failure`,
        {
          method: 'POST',
          headers: {
            'Idempotency-Key': key,
          },
          body: payload,
        },
      );

      const resolvedOrder = response.data.order;
      setNotice(
        draft.decision === 'Retry'
          ? `Resolved custody for ${resolvedOrder.orderNumber}: replacement stock verified, courier lock cleared with zero payout, and order returned to Ready for Pickup for redispatch.`
          : response.data.refund
            ? `Resolved custody for ${resolvedOrder.orderNumber}: sellable stock restored, damage ledger updated, courier lock cleared, and Stripe refund (${formatMinorMoney(response.data.refund.amountMinor, response.data.refund.currency)}) queued.`
            : `Resolved custody for ${resolvedOrder.orderNumber}: sellable stock restored, damage ledger updated, courier lock cleared, and COD order cancelled.`,
      );
      await fetchFailedQueue(orderIdFilter, { silent: true });
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
        if (error.code === 'VERSION_CONFLICT' || error.code === 'INVALID_TRANSITION') {
          await fetchFailedQueue(orderIdFilter, { silent: true });
        }
      } else {
        setErrorState({
          message: 'Unable to submit failed delivery custody resolution right now.',
        });
      }
    } finally {
      setSubmittingOrderId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[#3C5750]">
            Custody Reconciliation &amp; Failure Resolution · M11
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-[#142B26]">
            Failed delivery custody queue
          </h1>
          <p className="max-w-3xl text-sm text-[#3C5750]">
            Verify returned, damaged, and missing units held by the courier after a failed attempt,
            then either deduct replacement stock to retry dispatch or cancel cleanly with a
            Stripe-only refund.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/admin/dispatch"
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            <span>Dispatch Board (M10)</span>
          </Link>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void fetchFailedQueue(orderIdFilter)}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`}
            />
            <span>{refreshing ? 'Refreshing...' : 'Refresh queue'}</span>
          </button>
        </div>
      </div>

      <SocketConnectionBanner onManualRefresh={() => void fetchFailedQueue(orderIdFilter)} />

      {orderIdFilter ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#D8E4DE] bg-white px-4 py-3 text-xs">
          <span className="qc-tabular font-mono text-[#142B26]">
            Filtering order ID: {orderIdFilter}
          </span>
          <button
            type="button"
            onClick={() => {
              setOrderIdFilter('');
              void fetchFailedQueue('');
            }}
            className="font-semibold text-[#075E46] hover:underline"
          >
            Show all failed deliveries
          </button>
        </div>
      ) : null}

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
          title="Custody resolution failed"
          message={errorState.message}
          correlationId={errorState.correlationId}
        />
      ) : null}

      {entries.length === 0 ? (
        <section className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
          <ShieldAlert aria-hidden="true" className="mx-auto h-8 w-8 text-[#075E46]" />
          <h2 className="mt-3 text-base font-semibold text-[#142B26]">
            No failed delivery orders awaiting custody resolution
          </h2>
          <p className="mt-1 text-sm text-[#3C5750]">
            When a courier reports a delivery failure, the held goods and courier lock remain listed
            here until an administrator records item custody.
          </p>
          <div className="mt-4">
            <Link
              href="/admin/dispatch"
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#075E46] px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
            >
              Return to Dispatch Board
            </Link>
          </div>
        </section>
      ) : (
        <div className="space-y-6">
          {entries.map((record) => {
            const order = record.bundle.order;
            const detailAssignment = record.entry.assignment;
            const summaryAssignment =
              detailAssignment ??
              record.bundle.assignments.find(
                (item) => item.id === order.currentAssignmentId && item.status === 'Failed',
              ) ??
              record.bundle.assignments.find((item) => item.status === 'Failed') ??
              null;
            const draft = drafts[order.id] ?? buildDefaultDraft(record.bundle);
            const isSubmitting = submittingOrderId === order.id;

            const allItemsBalanced = order.items.every((item) => {
              const counts = draft.items[item.productId] ?? {
                returnedSellableQty: item.quantity,
                damagedQty: 0,
                missingQty: 0,
              };
              return (
                counts.returnedSellableQty + counts.damagedQty + counts.missingQty === item.quantity
              );
            });

            return (
              <section
                key={order.id}
                aria-label={`Custody resolution for ${order.orderNumber}`}
                className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6"
              >
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#D8E4DE] pb-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="qc-tabular font-mono text-lg font-semibold text-[#142B26]">
                        {order.orderNumber}
                      </span>
                      <span className="inline-flex items-center rounded-md border border-[#F3C5C1] bg-[#FEF3F2] px-2.5 py-0.5 text-xs font-semibold text-[#B42318]">
                        {formatOrderStatusLabel(order.orderStatus)}
                      </span>
                      <span className="qc-tabular rounded-md border border-[#D8E4DE] bg-[#F7FAF8] px-2 py-0.5 text-xs font-medium text-[#142B26]">
                        Order v{order.version}
                      </span>
                      {summaryAssignment ? (
                        <span className="inline-flex items-center rounded-md border border-[#F2D3A4] bg-[#FFFBEB] px-2 py-0.5 text-xs font-semibold text-[#7A4300]">
                          Custody: {summaryAssignment.custodyStatus}
                        </span>
                      ) : null}
                    </div>

                    <p className="text-xs text-[#3C5750]">
                      Courier:{' '}
                      <strong className="text-[#142B26]">
                        {summaryAssignment?.courierName ?? order.courierName ?? 'Unknown'}
                      </strong>{' '}
                      {detailAssignment ? `· Attempt #${detailAssignment.attemptNumber}` : ''} ·{' '}
                      {formatPaymentMethodLabel(order.paymentMethod)} (
                      {formatPaymentStatusLabel(order.paymentStatus, order.paymentMethod)}) · Total{' '}
                      <span className="qc-tabular font-semibold text-[#142B26]">
                        {formatMinorMoney(order.pricing.totalMinor, order.currency)}
                      </span>
                    </p>

                    {detailAssignment?.failureReason ? (
                      <p className="rounded-lg border border-[#F3C5C1] bg-[#FEF3F2] px-3 py-1.5 text-xs text-[#7A1B14]">
                        Courier failure report:{' '}
                        <strong>
                          {detailAssignment.failureReasonType
                            ? `${detailAssignment.failureReasonType}: `
                            : ''}
                          {detailAssignment.failureReason}
                        </strong>
                        {detailAssignment.failedAt
                          ? ` (${formatOrderTimestamp(detailAssignment.failedAt, order.timeZone)})`
                          : ''}
                      </p>
                    ) : order.orderStatus === 'PickedUp' || order.orderStatus === 'OutForDelivery' ? (
                      <p className="rounded-lg border border-[#F2D3A4] bg-[#FFFBEB] px-3 py-1.5 text-xs text-[#7A4300]">
                        <strong>Manual custody override:</strong> This order is still{' '}
                        {formatOrderStatusLabel(order.orderStatus)} with physical custody held by
                        the courier. Submitting a resolution reconciles every unit, invalidates any
                        active handover OTP, releases the courier lock, and moves the order to
                        Ready for Pickup or Cancelled (version-checked against Order v
                        {order.version}).
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={`/orders/${encodeURIComponent(order.id)}/tracking`}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
                    >
                      <MapPin aria-hidden="true" className="h-3.5 w-3.5 text-[#075E46]" />
                      <span>Tracking Snapshot (C11)</span>
                    </Link>
                    <Link
                      href={`/admin/orders/${encodeURIComponent(order.id)}`}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
                    >
                      <span>Order Detail (M03)</span>
                    </Link>
                  </div>
                </div>

                {/* Per-item physical custody reconciliation */}
                <div className="mt-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-[#142B26]">
                      Per-item physical reconciliation ({order.items.length}{' '}
                      {order.items.length === 1 ? 'SKU' : 'SKUs'})
                    </h2>
                    <span
                      className={`text-xs font-semibold ${
                        allItemsBalanced ? 'text-[#075E46]' : 'text-[#B42318]'
                      }`}
                    >
                      {allItemsBalanced
                        ? 'All line-item quantities reconcile cleanly'
                        : 'Each item sum must equal its committed quantity'}
                    </span>
                  </div>

                  <div className="overflow-x-auto rounded-lg border border-[#D8E4DE]">
                    <table className="w-full min-w-[680px] border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-[#D8E4DE] bg-[#F7FAF8] font-semibold text-[#3C5750]">
                          <th className="px-3 py-2.5">Product</th>
                          <th className="px-3 py-2.5 text-center">Committed</th>
                          <th className="px-3 py-2.5">Returned Sellable</th>
                          <th className="px-3 py-2.5">Damaged</th>
                          <th className="px-3 py-2.5">Missing</th>
                          <th className="px-3 py-2.5 text-right">Check</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#D8E4DE]/70">
                        {order.items.map((item) => {
                          const counts = draft.items[item.productId] ?? {
                            returnedSellableQty: item.quantity,
                            damagedQty: 0,
                            missingQty: 0,
                          };
                          const sum =
                            counts.returnedSellableQty + counts.damagedQty + counts.missingQty;
                          const balanced = sum === item.quantity;

                          return (
                            <tr key={item.productId}>
                              <td className="px-3 py-2.5">
                                <div className="flex items-center gap-2.5">
                                  <div className="w-10 shrink-0">
                                    <ProductMediaImage src={item.imageUrl} alt={item.name} />
                                  </div>
                                  <div className="min-w-0">
                                    <p className="truncate font-semibold text-[#142B26]">
                                      {item.name}
                                    </p>
                                    <p className="qc-tabular text-[#3C5750]">
                                      SKU {item.sku} · {item.unit}
                                    </p>
                                  </div>
                                </div>
                              </td>
                              <td className="qc-tabular px-3 py-2.5 text-center text-sm font-semibold text-[#142B26]">
                                {item.quantity}
                              </td>
                              <td className="px-3 py-2.5">
                                <input
                                  type="number"
                                  min={0}
                                  max={item.quantity}
                                  inputMode="numeric"
                                  aria-label={`${item.name} returned sellable quantity`}
                                  value={counts.returnedSellableQty}
                                  onChange={(e) =>
                                    updateItemQty(
                                      order.id,
                                      item.productId,
                                      'returnedSellableQty',
                                      e.target.value,
                                    )
                                  }
                                  className="qc-tabular w-24 rounded-lg border border-[#D8E4DE] bg-white px-2.5 py-1.5 text-sm font-medium text-[#142B26] focus:border-[#075E46] focus:outline-none"
                                />
                              </td>
                              <td className="px-3 py-2.5">
                                <input
                                  type="number"
                                  min={0}
                                  max={item.quantity}
                                  inputMode="numeric"
                                  aria-label={`${item.name} damaged quantity`}
                                  value={counts.damagedQty}
                                  onChange={(e) =>
                                    updateItemQty(
                                      order.id,
                                      item.productId,
                                      'damagedQty',
                                      e.target.value,
                                    )
                                  }
                                  className="qc-tabular w-24 rounded-lg border border-[#D8E4DE] bg-white px-2.5 py-1.5 text-sm font-medium text-[#142B26] focus:border-[#075E46] focus:outline-none"
                                />
                              </td>
                              <td className="px-3 py-2.5">
                                <input
                                  type="number"
                                  min={0}
                                  max={item.quantity}
                                  inputMode="numeric"
                                  aria-label={`${item.name} missing quantity`}
                                  value={counts.missingQty}
                                  onChange={(e) =>
                                    updateItemQty(
                                      order.id,
                                      item.productId,
                                      'missingQty',
                                      e.target.value,
                                    )
                                  }
                                  className="qc-tabular w-24 rounded-lg border border-[#D8E4DE] bg-white px-2.5 py-1.5 text-sm font-medium text-[#142B26] focus:border-[#075E46] focus:outline-none"
                                />
                              </td>
                              <td className="qc-tabular px-3 py-2.5 text-right font-semibold">
                                {balanced ? (
                                  <span className="text-[#075E46]">
                                    OK ({sum}/{item.quantity})
                                  </span>
                                ) : (
                                  <span className="text-[#B42318]">
                                    {sum}/{item.quantity}
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Decision + Reason */}
                <div className="mt-5 grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                  <fieldset className="space-y-2.5 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-4">
                    <legend className="px-1 text-xs font-semibold text-[#142B26]">
                      Resolution outcome
                    </legend>
                    <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#D8E4DE] bg-white p-3">
                      <input
                        type="radio"
                        name={`decision-${order.id}`}
                        value="Retry"
                        checked={draft.decision === 'Retry'}
                        onChange={() => updateDraftDecision(order.id, 'Retry')}
                        className="mt-0.5 h-4 w-4 accent-[#075E46]"
                      />
                      <div className="space-y-0.5 text-xs">
                        <p className="flex items-center gap-1.5 font-semibold text-[#142B26]">
                          <Truck aria-hidden="true" className="h-3.5 w-3.5 text-[#075E46]" />
                          <span>Retry delivery (return to ReadyForPickup)</span>
                        </p>
                        <p className="text-[#3C5750]">
                          Logs damaged/missing replacement stock deductions from unreserved
                          inventory (fails with 409 if short), releases courier lock with zero
                          payout, and re-opens the order for dispatch.
                        </p>
                      </div>
                    </label>

                    <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#D8E4DE] bg-white p-3">
                      <input
                        type="radio"
                        name={`decision-${order.id}`}
                        value="Cancel"
                        checked={draft.decision === 'Cancel'}
                        onChange={() => updateDraftDecision(order.id, 'Cancel')}
                        className="mt-0.5 h-4 w-4 accent-[#B42318]"
                      />
                      <div className="space-y-0.5 text-xs">
                        <p className="flex items-center gap-1.5 font-semibold text-[#B42318]">
                          <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                          <span>Cancel order (restock sellable + Stripe refund)</span>
                        </p>
                        <p className="text-[#3C5750]">
                          Restores only returned sellable stock to inventory, logs damage/loss
                          movements, clears courier lock with zero payout, and queues a full{' '}
                          <code className="font-mono">FailedDelivery</code> refund for paid Stripe
                          orders (none for COD).
                        </p>
                      </div>
                    </label>
                  </fieldset>

                  <div className="flex flex-col justify-between space-y-3 rounded-lg border border-[#D8E4DE] bg-white p-4">
                    <div className="space-y-2">
                      <label
                        htmlFor={`resolution-reason-${order.id}`}
                        className="block text-xs font-semibold text-[#142B26]"
                      >
                        Custody resolution reason <span className="text-[#B42318]">*</span>
                      </label>
                      <textarea
                        id={`resolution-reason-${order.id}`}
                        rows={3}
                        maxLength={300}
                        placeholder="e.g., Courier returned cold-bag items intact to dispatch desk; retry evening slot"
                        value={draft.reason}
                        onChange={(e) => updateDraftReason(order.id, e.target.value)}
                        className="w-full rounded-lg border border-[#D8E4DE] bg-white p-3 text-sm text-[#142B26] focus:border-[#075E46] focus:outline-none"
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span className="flex items-center gap-1.5 text-xs text-[#3C5750]">
                        <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 text-[#7A4300]" />
                        <span>Checks Order v{order.version}</span>
                      </span>

                      <button
                        type="button"
                        disabled={
                          isSubmitting || !allItemsBalanced || draft.reason.trim().length < 3
                        }
                        onClick={() => void handleSubmitResolution(record)}
                        className={`inline-flex min-h-[44px] items-center justify-center rounded-lg px-5 text-sm font-semibold text-white disabled:opacity-50 ${
                          draft.decision === 'Cancel'
                            ? 'bg-[#B42318] hover:bg-[#911B12]'
                            : 'bg-[#075E46] hover:bg-[#054936]'
                        }`}
                      >
                        {isSubmitting
                          ? 'Resolving Custody...'
                          : draft.decision === 'Retry'
                            ? 'Confirm Custody & Retry Order'
                            : 'Confirm Custody & Cancel Order'}
                      </button>
                    </div>
                  </div>
                </div>
              </section>
            );
          })}

          {meta.nextCursor ? (
            <div className="flex justify-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() =>
                  void fetchFailedQueue(orderIdFilter, {
                    cursor: meta.nextCursor ?? undefined,
                    append: true,
                  })
                }
                className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-5 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
              >
                {loadingMore ? 'Loading more...' : 'Load more failed deliveries'}
              </button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
