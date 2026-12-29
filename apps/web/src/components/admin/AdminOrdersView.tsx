'use client';

import { ArrowRight, ClipboardList, RefreshCw, Search } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  type AdminOrderConfirmInput,
  type AdminOrderPrepareInput,
  type AdminOrderReadyInput,
  type AdminOrderSummaryDto,
  type OrderCommandResultDto,
  type OrderStatus,
  type PaginationMeta,
  type PaymentStatus,
} from '@quickcart/contracts';
import { ConfirmActionDialog } from '@/components/identity/ConfirmActionDialog';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { SocketConnectionBanner } from '@/components/orders/SocketConnectionBanner';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { createClientIdempotencyKey } from '@/lib/client/checkout-draft';
import {
  useOrderListRealtimeRecovery,
  type TrackedOrderTarget,
} from '@/lib/client/use-order-realtime';
import {
  formatMinorMoney,
  formatOrderStatusLabel,
  formatOrderTimestamp,
  formatPaymentMethodLabel,
  formatPaymentStatusLabel,
} from '@/lib/client/store-format';

export interface AdminOrdersFilterState {
  q: string;
  customerId: string;
  courierId: string;
  orderStatus: string;
  paymentStatus: string;
  from: string;
  to: string;
}

interface AdminOrdersViewProps {
  initialItems: AdminOrderSummaryDto[];
  initialMeta: PaginationMeta;
  initialFilters: AdminOrdersFilterState;
  initialError?: string | null;
}

function buildAdminOrdersQueryString(
  filters: AdminOrdersFilterState,
  cursor?: string | null,
): string {
  const params = new URLSearchParams();
  params.set('limit', '20');
  if (filters.q.trim()) {
    params.set('q', filters.q.trim());
  }
  if (filters.customerId.trim()) {
    params.set('customerId', filters.customerId.trim());
  }
  if (filters.courierId.trim()) {
    params.set('courierId', filters.courierId.trim());
  }
  if (filters.orderStatus) {
    params.set('orderStatus', filters.orderStatus);
  }
  if (filters.paymentStatus) {
    params.set('paymentStatus', filters.paymentStatus);
  }
  if (filters.from) {
    params.set('from', filters.from);
  }
  if (filters.to) {
    params.set('to', filters.to);
  }
  if (cursor) {
    params.set('cursor', cursor);
  }
  return params.toString();
}

function getOrderStatusDotColor(status: OrderStatus): string {
  switch (status) {
    case 'Delivered':
    case 'ReadyForPickup':
      return 'bg-[#075E46]';
    case 'Cancelled':
    case 'DeliveryFailed':
      return 'bg-[#B42318]';
    case 'Pending':
      return 'bg-[#8A4A00]';
    default:
      return 'bg-[#0E7A5B]';
  }
}

export function AdminOrdersView({
  initialItems,
  initialMeta,
  initialFilters,
  initialError = null,
}: AdminOrdersViewProps) {
  const [items, setItems] = useState<AdminOrderSummaryDto[]>(initialItems);
  const [meta, setMeta] = useState<PaginationMeta>(initialMeta);
  const [filters, setFilters] = useState<AdminOrdersFilterState>(initialFilters);
  const [activeFilters, setActiveFilters] = useState<AdminOrdersFilterState>(initialFilters);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<{
    message: string;
    correlationId?: string;
  } | null>(initialError ? { message: initialError } : null);
  const [notice, setNotice] = useState<string | null>(null);

  const [confirmTarget, setConfirmTarget] = useState<AdminOrderSummaryDto | null>(null);
  const [confirmPending, setConfirmPending] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [confirmKey, setConfirmKey] = useState<string>(() => createClientIdempotencyKey());
  const [rowBusyId, setRowBusyId] = useState<string | null>(null);
  const [rowActionKeys, setRowActionKeys] = useState<Record<string, string>>({});

  const activeFiltersRef = useRef<AdminOrdersFilterState>(initialFilters);
  useEffect(() => {
    activeFiltersRef.current = activeFilters;
  }, [activeFilters]);

  const trackedOrders = useMemo<TrackedOrderTarget[]>(
    () =>
      items.map((order) => ({
        orderId: order.id,
        status: order.orderStatus,
        version: order.version,
        updatedAt: order.updatedAt,
      })),
    [items],
  );

  const fetchAuthoritativeList = useCallback(async (): Promise<TrackedOrderTarget[] | null> => {
    const qs = buildAdminOrdersQueryString(activeFiltersRef.current, null);
    const response = await apiFetch<AdminOrderSummaryDto[]>(`/api/admin/orders?${qs}`);
    setItems((prev) => {
      const prevById = new Map(prev.map((row) => [row.id, row]));
      return response.data.map((row) => {
        const existing = prevById.get(row.id);
        return existing && existing.version > row.version ? existing : row;
      });
    });
    setMeta(response.meta ?? { nextCursor: null, limit: 20 });
    return response.data.map((row) => ({
      orderId: row.id,
      status: row.orderStatus,
      version: row.version,
      updatedAt: row.updatedAt,
    }));
  }, []);

  const handleApplyLiveOrderPatch = useCallback(
    (patch: { orderId: string; status: OrderStatus; version: number; updatedAt: string }) => {
      setItems((prev) =>
        prev.map((order) => {
          if (order.id !== patch.orderId || patch.version < order.version) {
            return order;
          }
          return {
            ...order,
            orderStatus: patch.status,
            version: patch.version,
            updatedAt: patch.updatedAt,
            ...(patch.status === 'Confirmed' && !order.confirmedAt
              ? { confirmedAt: patch.updatedAt }
              : {}),
            ...(patch.status === 'Preparing' && !order.preparingAt
              ? { preparingAt: patch.updatedAt }
              : {}),
            ...(patch.status === 'ReadyForPickup' && !order.readyForPickupAt
              ? { readyForPickupAt: patch.updatedAt }
              : {}),
            ...(patch.status === 'Cancelled' && !order.cancelledAt
              ? { cancelledAt: patch.updatedAt }
              : {}),
          };
        }),
      );
    },
    [],
  );

  const { recovering, recoveryFailed } = useOrderListRealtimeRecovery({
    trackedOrders,
    fetchAuthoritativeList,
    onApplyLiveOrderPatch: handleApplyLiveOrderPatch,
  });

  const loadOrders = async (
    nextFilters: AdminOrdersFilterState,
    cursor?: string | null,
    append = false,
  ): Promise<void> => {
    if (append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }
    setListError(null);

    try {
      const qs = buildAdminOrdersQueryString(nextFilters, cursor);
      const response = await apiFetch<AdminOrderSummaryDto[]>(`/api/admin/orders?${qs}`);
      setItems((prev) => (append ? [...prev, ...response.data] : response.data));
      setMeta(response.meta ?? { nextCursor: null, limit: 20 });
      setActiveFilters(nextFilters);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setListError({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setListError({ message: 'Unable to load the order operations queue right now.' });
      }
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  const handleApplyFilters = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void loadOrders(filters, null, false);
  };

  const handleResetFilters = (): void => {
    const empty: AdminOrdersFilterState = {
      q: '',
      customerId: '',
      courierId: '',
      orderStatus: '',
      paymentStatus: '',
      from: '',
      to: '',
    };
    setFilters(empty);
    void loadOrders(empty, null, false);
  };

  const openConfirmCodModal = (order: AdminOrderSummaryDto): void => {
    setConfirmTarget(order);
    setConfirmError(null);
    setConfirmKey(createClientIdempotencyKey());
  };

  const handleConfirmCodOrder = async (): Promise<void> => {
    if (!confirmTarget || confirmPending) {
      return;
    }
    setConfirmPending(true);
    setConfirmError(null);

    const payload: AdminOrderConfirmInput = {
      expectedVersion: confirmTarget.version,
    };

    try {
      const response = await apiFetch<OrderCommandResultDto>(
        `/api/admin/orders/${encodeURIComponent(confirmTarget.id)}/actions/confirm`,
        {
          method: 'POST',
          headers: {
            'Idempotency-Key': confirmKey,
          },
          body: payload,
        },
      );
      setConfirmTarget(null);
      setNotice(
        `Confirmed COD order ${response.data.order.orderNumber} (v${response.data.order.version}); reserved inventory committed.`,
      );
      await loadOrders(activeFilters, null, false);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setConfirmError(error.message);
        if (error.code === 'VERSION_CONFLICT' || error.code === 'RESERVATION_EXPIRED') {
          await loadOrders(activeFilters, null, false);
        }
      } else {
        setConfirmError('Unable to confirm this COD order right now.');
      }
    } finally {
      setConfirmPending(false);
    }
  };

  const handleQuickTransition = async (
    order: AdminOrderSummaryDto,
    action: 'prepare' | 'ready',
  ): Promise<void> => {
    if (rowBusyId) {
      return;
    }
    setRowBusyId(order.id);
    setListError(null);

    const actionSlot = `${order.id}:${action}:${order.version}`;
    const idempotencyKey = rowActionKeys[actionSlot] ?? createClientIdempotencyKey();
    if (!rowActionKeys[actionSlot]) {
      setRowActionKeys((prev) => ({ ...prev, [actionSlot]: idempotencyKey }));
    }

    const payload: AdminOrderPrepareInput | AdminOrderReadyInput = {
      expectedVersion: order.version,
    };

    try {
      const response = await apiFetch<OrderCommandResultDto>(
        `/api/admin/orders/${encodeURIComponent(order.id)}/actions/${action}`,
        {
          method: 'POST',
          headers: {
            'Idempotency-Key': idempotencyKey,
          },
          body: payload,
        },
      );
      setNotice(
        action === 'prepare'
          ? `Order ${response.data.order.orderNumber} moved to Preparing (v${response.data.order.version}).`
          : `Order ${response.data.order.orderNumber} is now Ready for Pickup (v${response.data.order.version}).`,
      );
      await loadOrders(activeFilters, null, false);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setListError({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
        if (error.code === 'VERSION_CONFLICT' || error.code === 'INVALID_TRANSITION') {
          await loadOrders(activeFilters, null, false);
        }
      } else {
        setListError({ message: 'Unable to update order preparation status right now.' });
      }
    } finally {
      setRowBusyId(null);
    }
  };

  const hasActiveFilter = Boolean(
    activeFilters.q ||
    activeFilters.customerId ||
    activeFilters.courierId ||
    activeFilters.orderStatus ||
    activeFilters.paymentStatus ||
    activeFilters.from ||
    activeFilters.to,
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[#3C5750]">Order Operations · M02</p>
          <h1 className="text-2xl font-semibold tracking-tight text-[#142B26]">
            Order management queue
          </h1>
          <p className="text-sm text-[#3C5750]">
            Confirm eligible Cash on Delivery orders, advance preparation through Ready for Pickup,
            or inspect stock and payment ledgers before cancellation.
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadOrders(activeFilters, null, false)}
          className="inline-flex min-h-[44px] shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
        >
          <RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
        </button>
      </div>

      <SocketConnectionBanner
        recovering={recovering}
        snapshotRecoveryFailed={recoveryFailed}
        onManualRefresh={() => void loadOrders(activeFilters, null, false)}
      />

      {notice ? (
        <div
          role="status"
          className="rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-4 text-sm text-[#0E4E31]"
        >
          {notice}
        </div>
      ) : null}

      <form
        onSubmit={handleApplyFilters}
        className="grid gap-3 rounded-xl border border-[#D8E4DE] bg-white p-4 sm:grid-cols-2 lg:grid-cols-6"
      >
        <div className="space-y-1 lg:col-span-2">
          <label htmlFor="ord-filter-q" className="block text-xs font-medium text-[#3C5750]">
            Search order or customer
          </label>
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#667D77]"
            />
            <input
              id="ord-filter-q"
              type="text"
              placeholder="Order #, name, email, phone, or ID"
              value={filters.q}
              onChange={(e) => setFilters((prev) => ({ ...prev, q: e.target.value }))}
              className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white pr-3 pl-9 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="ord-filter-status" className="block text-xs font-medium text-[#3C5750]">
            Fulfillment status
          </label>
          <select
            id="ord-filter-status"
            value={filters.orderStatus}
            onChange={(e) => setFilters((prev) => ({ ...prev, orderStatus: e.target.value }))}
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
          >
            <option value="">All order statuses</option>
            {ORDER_STATUSES.map((status) => (
              <option key={status} value={status}>
                {formatOrderStatusLabel(status)}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="ord-filter-payment" className="block text-xs font-medium text-[#3C5750]">
            Payment status
          </label>
          <select
            id="ord-filter-payment"
            value={filters.paymentStatus}
            onChange={(e) => setFilters((prev) => ({ ...prev, paymentStatus: e.target.value }))}
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
          >
            <option value="">All payment statuses</option>
            {PAYMENT_STATUSES.map((status: PaymentStatus) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="ord-filter-from" className="block text-xs font-medium text-[#3C5750]">
            From
          </label>
          <input
            id="ord-filter-from"
            type="date"
            value={filters.from}
            onChange={(e) => setFilters((prev) => ({ ...prev, from: e.target.value }))}
            className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="ord-filter-to" className="block text-xs font-medium text-[#3C5750]">
            To
          </label>
          <input
            id="ord-filter-to"
            type="date"
            value={filters.to}
            onChange={(e) => setFilters((prev) => ({ ...prev, to: e.target.value }))}
            className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
          />
        </div>

        {filters.customerId || filters.courierId ? (
          <div className="flex flex-wrap items-center gap-3 text-xs text-[#3C5750] lg:col-span-4">
            {filters.customerId ? (
              <span className="qc-tabular rounded-md border border-[#D8E4DE] bg-[#F7FAF8] px-2.5 py-1">
                Customer: {filters.customerId}
              </span>
            ) : null}
            {filters.courierId ? (
              <span className="qc-tabular rounded-md border border-[#D8E4DE] bg-[#F7FAF8] px-2.5 py-1">
                Courier: {filters.courierId}
              </span>
            ) : null}
          </div>
        ) : (
          <div className="hidden lg:col-span-4 lg:block" />
        )}

        <div className="flex items-end gap-2 lg:col-span-2">
          <button
            type="submit"
            disabled={loading}
            className="inline-flex min-h-[44px] flex-1 items-center justify-center whitespace-nowrap rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
          >
            Apply filters
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={handleResetFilters}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm font-medium text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
          >
            Reset
          </button>
        </div>
      </form>

      {listError ? (
        <FormErrorSummary
          title="Unable to complete order queue request"
          message={listError.message}
          correlationId={listError.correlationId}
        />
      ) : null}

      {!loading && items.length === 0 && !listError ? (
        <div className="space-y-3 rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
          <ClipboardList aria-hidden="true" className="mx-auto h-8 w-8 text-[#075E46]" />
          <h2 className="text-lg font-semibold text-[#142B26]">
            {hasActiveFilter ? 'No orders match these filters' : 'No customer orders yet'}
          </h2>
          <p className="text-sm text-[#3C5750]">
            {hasActiveFilter
              ? 'Adjust or reset your search, status, or calendar filters to inspect orders.'
              : 'New COD and Stripe orders will appear here for store confirmation and kitchen prep.'}
          </p>
        </div>
      ) : null}

      {items.length > 0 ? (
        <>
          <div className="hidden overflow-x-auto rounded-xl border border-[#D8E4DE] bg-white lg:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead className="border-b border-[#D8E4DE] bg-[#F7FAF8] text-xs font-semibold text-[#3C5750]">
                <tr>
                  <th className="px-4 py-3">Order &amp; Placed</th>
                  <th className="px-4 py-3">Customer</th>
                  <th className="px-4 py-3">Fulfillment</th>
                  <th className="px-4 py-3">Payment</th>
                  <th className="px-4 py-3">Total &amp; Items</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D8E4DE]/70">
                {items.map((order) => (
                  <tr key={order.id} className="hover:bg-[#F7FAF8]/70">
                    <td className="px-4 py-3">
                      <Link
                        href={`/admin/orders/${encodeURIComponent(order.id)}`}
                        className="qc-tabular font-semibold text-[#142B26] hover:text-[#075E46] hover:underline"
                      >
                        {order.orderNumber}
                      </Link>
                      <p className="qc-tabular mt-0.5 text-xs text-[#3C5750]">
                        {formatOrderTimestamp(order.placedAt, order.timeZone)} · v{order.version}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-medium text-[#142B26]">{order.customerName}</p>
                      <p className="qc-tabular text-xs text-[#3C5750]">
                        {order.contactPhone} · {order.deliveryCity}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-[#142B26]">
                        <span
                          aria-hidden="true"
                          className={`h-2 w-2 rounded-full ${getOrderStatusDotColor(order.orderStatus)}`}
                        />
                        <span>{formatOrderStatusLabel(order.orderStatus)}</span>
                      </span>
                      {order.readyForPickupAt ? (
                        <p className="qc-tabular mt-0.5 text-[#075E46]">
                          Ready {formatOrderTimestamp(order.readyForPickupAt, order.timeZone)}
                        </p>
                      ) : order.preparingAt ? (
                        <p className="qc-tabular mt-0.5 text-[#3C5750]">
                          Prep {formatOrderTimestamp(order.preparingAt, order.timeZone)}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <p className="font-medium text-[#142B26]">
                        {formatPaymentMethodLabel(order.paymentMethod)}
                      </p>
                      <p className="text-[#3C5750]">
                        {formatPaymentStatusLabel(order.paymentStatus, order.paymentMethod)}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <p className="qc-tabular font-semibold text-[#142B26]">
                        {formatMinorMoney(order.totalMinor, order.currency)}
                      </p>
                      <p className="qc-tabular text-xs text-[#3C5750]">
                        {order.itemCount} item{order.itemCount === 1 ? '' : 's'} ({order.totalUnits}{' '}
                        unit{order.totalUnits === 1 ? '' : 's'})
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        {order.allowedActions.canConfirm ? (
                          <button
                            type="button"
                            disabled={rowBusyId === order.id}
                            onClick={() => openConfirmCodModal(order)}
                            className="inline-flex min-h-[40px] shrink-0 items-center whitespace-nowrap rounded-lg bg-[#075E46] px-3 text-xs font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
                          >
                            Confirm COD
                          </button>
                        ) : null}
                        {order.allowedActions.canPrepare ? (
                          <button
                            type="button"
                            disabled={rowBusyId === order.id}
                            onClick={() => void handleQuickTransition(order, 'prepare')}
                            className="inline-flex min-h-[40px] shrink-0 items-center whitespace-nowrap rounded-lg bg-[#075E46] px-3 text-xs font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
                          >
                            {rowBusyId === order.id ? 'Updating...' : 'Start preparing'}
                          </button>
                        ) : null}
                        {order.allowedActions.canReady ? (
                          <button
                            type="button"
                            disabled={rowBusyId === order.id}
                            onClick={() => void handleQuickTransition(order, 'ready')}
                            className="inline-flex min-h-[40px] shrink-0 items-center whitespace-nowrap rounded-lg bg-[#075E46] px-3 text-xs font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
                          >
                            {rowBusyId === order.id ? 'Updating...' : 'Mark ready'}
                          </button>
                        ) : null}
                        <Link
                          href={`/admin/orders/${encodeURIComponent(order.id)}`}
                          className="inline-flex min-h-[40px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
                        >
                          <span>Manage</span>
                          <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul className="space-y-3 lg:hidden">
            {items.map((order) => (
              <li
                key={order.id}
                className="space-y-3 rounded-xl border border-[#D8E4DE] bg-white p-4 text-sm"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link
                      href={`/admin/orders/${encodeURIComponent(order.id)}`}
                      className="qc-tabular text-base font-semibold text-[#142B26] hover:text-[#075E46]"
                    >
                      {order.orderNumber}
                    </Link>
                    <p className="mt-0.5 text-xs text-[#3C5750]">
                      {order.customerName} · {order.deliveryCity}
                    </p>
                  </div>
                  <p className="qc-tabular shrink-0 font-semibold text-[#142B26]">
                    {formatMinorMoney(order.totalMinor, order.currency)}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#142B26]">
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 rounded-full ${getOrderStatusDotColor(order.orderStatus)}`}
                    />
                    <span>{formatOrderStatusLabel(order.orderStatus)}</span>
                  </span>
                  <span className="text-[#3C5750]">
                    · {formatPaymentMethodLabel(order.paymentMethod)} (
                    {formatPaymentStatusLabel(order.paymentStatus, order.paymentMethod)})
                  </span>
                </div>

                <p className="qc-tabular text-xs text-[#3C5750]">
                  Placed {formatOrderTimestamp(order.placedAt, order.timeZone)} · {order.itemCount}{' '}
                  item{order.itemCount === 1 ? '' : 's'}
                </p>

                <div className="flex flex-wrap items-center gap-2 border-t border-[#D8E4DE] pt-3">
                  {order.allowedActions.canConfirm ? (
                    <button
                      type="button"
                      disabled={rowBusyId === order.id}
                      onClick={() => openConfirmCodModal(order)}
                      className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-3.5 text-xs font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
                    >
                      Confirm COD
                    </button>
                  ) : null}
                  {order.allowedActions.canPrepare ? (
                    <button
                      type="button"
                      disabled={rowBusyId === order.id}
                      onClick={() => void handleQuickTransition(order, 'prepare')}
                      className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-3.5 text-xs font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
                    >
                      Start preparing
                    </button>
                  ) : null}
                  {order.allowedActions.canReady ? (
                    <button
                      type="button"
                      disabled={rowBusyId === order.id}
                      onClick={() => void handleQuickTransition(order, 'ready')}
                      className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-3.5 text-xs font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
                    >
                      Mark ready
                    </button>
                  ) : null}
                  <Link
                    href={`/admin/orders/${encodeURIComponent(order.id)}`}
                    className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1 rounded-lg border border-[#075E46] bg-white px-3.5 text-xs font-semibold text-[#075E46]"
                  >
                    <span>Manage order</span>
                    <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {meta.nextCursor ? (
        <div className="flex justify-center">
          <button
            type="button"
            disabled={loadingMore}
            onClick={() => void loadOrders(activeFilters, meta.nextCursor, true)}
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#075E46] bg-white px-5 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
          >
            {loadingMore ? 'Loading more...' : 'Load more orders'}
          </button>
        </div>
      ) : null}

      <ConfirmActionDialog
        open={Boolean(confirmTarget)}
        title="Confirm Cash on Delivery order"
        entityLabel={
          confirmTarget
            ? `${confirmTarget.orderNumber} · ${confirmTarget.customerName} · ${formatMinorMoney(confirmTarget.totalMinor, confirmTarget.currency)}`
            : ''
        }
        consequence="Commits the active inventory reservation into deducted store stock, transitions this COD order from Pending to Confirmed, and opens it for preparation."
        confirmLabel="Confirm COD order"
        pending={confirmPending}
        errorMessage={confirmError}
        onCancel={() => {
          if (!confirmPending) {
            setConfirmTarget(null);
          }
        }}
        onConfirm={handleConfirmCodOrder}
      />
    </div>
  );
}
