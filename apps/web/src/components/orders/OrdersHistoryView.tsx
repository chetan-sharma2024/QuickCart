'use client';

import { ArrowRight, Package, RefreshCw, ShoppingBag } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  type OrderStatus,
  type OrderSummaryDto,
  type PaginationMeta,
  type PaymentStatus,
} from '@quickcart/contracts';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { SocketConnectionBanner } from '@/components/orders/SocketConnectionBanner';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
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
import type { OrdersListLoadResult } from '@/lib/server/orders';

export interface OrdersHistoryFilters {
  orderStatus: string;
  paymentStatus: string;
  from: string;
  to: string;
}

interface OrdersHistoryViewProps {
  initialResult: OrdersListLoadResult;
  initialFilters: OrdersHistoryFilters;
}

function getOrderStatusDotColor(status: OrderStatus): string {
  switch (status) {
    case 'Delivered':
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

function buildOrdersQueryString(filters: OrdersHistoryFilters, cursor?: string | null): string {
  const params = new URLSearchParams();
  params.set('limit', '20');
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

export function OrdersHistoryView({ initialResult, initialFilters }: OrdersHistoryViewProps) {
  const [items, setItems] = useState<OrderSummaryDto[]>(
    initialResult.kind === 'ok' ? initialResult.items : [],
  );
  const [meta, setMeta] = useState<PaginationMeta | null>(
    initialResult.kind === 'ok' ? initialResult.meta : null,
  );
  const [filters, setFilters] = useState<OrdersHistoryFilters>(initialFilters);
  const [activeFilters, setActiveFilters] = useState<OrdersHistoryFilters>(initialFilters);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<{ message: string; correlationId?: string } | null>(
    initialResult.kind === 'error' ? { message: initialResult.message } : null,
  );

  const activeFiltersRef = useRef<OrdersHistoryFilters>(initialFilters);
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
    const qs = buildOrdersQueryString(activeFiltersRef.current, null);
    const response = await apiFetch<OrderSummaryDto[]>(`/api/orders?${qs}`);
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
    nextFilters: OrdersHistoryFilters,
    cursor?: string | null,
    append = false,
  ): Promise<void> => {
    if (append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }
    setError(null);

    try {
      const qs = buildOrdersQueryString(nextFilters, cursor);
      const response = await apiFetch<OrderSummaryDto[]>(`/api/orders?${qs}`);
      setItems((prev) => (append ? [...prev, ...response.data] : response.data));
      setMeta(response.meta ?? { nextCursor: null, limit: 20 });
      setActiveFilters(nextFilters);
    } catch (err: unknown) {
      if (err instanceof ApiRequestError) {
        setError({
          message: err.message,
          ...(err.correlationId ? { correlationId: err.correlationId } : {}),
        });
      } else {
        setError({
          message: 'Unable to load orders right now. Please try again.',
        });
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
    const empty: OrdersHistoryFilters = {
      orderStatus: '',
      paymentStatus: '',
      from: '',
      to: '',
    };
    setFilters(empty);
    void loadOrders(empty, null, false);
  };

  const hasActiveFilter = Boolean(
    activeFilters.orderStatus ||
    activeFilters.paymentStatus ||
    activeFilters.from ||
    activeFilters.to,
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[#3C5750]">Customer orders</p>
          <h1 className="text-2xl font-semibold tracking-tight text-[#142B26]">Your orders</h1>
          <p className="text-sm text-[#3C5750]">
            Track Cash on Delivery reservations, order receipts, and payment status across your
            account.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadOrders(activeFilters, null, false)}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
          >
            <RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
          </button>
          <Link
            href="/products"
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
          >
            <ShoppingBag aria-hidden="true" className="h-4 w-4" />
            <span>Shop groceries</span>
          </Link>
        </div>
      </div>

      <SocketConnectionBanner
        recovering={recovering}
        snapshotRecoveryFailed={recoveryFailed}
        onManualRefresh={() => void loadOrders(activeFilters, null, false)}
      />

      {/* Filter panel */}
      <form
        onSubmit={handleApplyFilters}
        className="grid gap-3 rounded-xl border border-[#D8E4DE] bg-white p-4 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1fr_auto]"
      >
        <div className="space-y-1">
          <label htmlFor="filter-order-status" className="block text-xs font-medium text-[#3C5750]">
            Fulfillment status
          </label>
          <select
            id="filter-order-status"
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
          <label
            htmlFor="filter-payment-status"
            className="block text-xs font-medium text-[#3C5750]"
          >
            Payment status
          </label>
          <select
            id="filter-payment-status"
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
          <label htmlFor="filter-date-from" className="block text-xs font-medium text-[#3C5750]">
            From date
          </label>
          <input
            id="filter-date-from"
            type="date"
            value={filters.from}
            onChange={(e) => setFilters((prev) => ({ ...prev, from: e.target.value }))}
            className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="filter-date-to" className="block text-xs font-medium text-[#3C5750]">
            To date
          </label>
          <input
            id="filter-date-to"
            type="date"
            value={filters.to}
            onChange={(e) => setFilters((prev) => ({ ...prev, to: e.target.value }))}
            className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
          />
        </div>

        <div className="flex items-end gap-2">
          <button
            type="submit"
            disabled={loading}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center whitespace-nowrap rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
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

      {error ? (
        <FormErrorSummary
          title="Unable to load order history"
          message={error.message}
          correlationId={error.correlationId}
        />
      ) : null}

      {!loading && items.length === 0 && !error ? (
        <div className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
          <Package aria-hidden="true" className="mx-auto h-8 w-8 text-[#075E46]" />
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-[#142B26]">
              {hasActiveFilter ? 'No matching orders found' : 'You have not placed an order yet'}
            </h2>
            <p className="text-sm text-[#3C5750]">
              {hasActiveFilter
                ? 'Try clearing or widening your status and date filters.'
                : 'Add groceries to your cart and complete checkout to track your orders here.'}
            </p>
          </div>
          <div className="flex justify-center gap-3">
            {hasActiveFilter ? (
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
              >
                Clear filters
              </button>
            ) : (
              <Link
                href="/products"
                className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936]"
              >
                Browse groceries
              </Link>
            )}
          </div>
        </div>
      ) : null}

      {items.length > 0 ? (
        <ul className="space-y-3">
          {items.map((order) => (
            <li
              key={order.id}
              className="rounded-xl border border-[#D8E4DE] bg-white p-4 transition-colors hover:border-[#075E46]/60 sm:p-5"
            >
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Link
                      href={`/orders/${encodeURIComponent(order.id)}`}
                      className="qc-tabular text-base font-semibold text-[#142B26] hover:text-[#075E46] hover:underline"
                    >
                      {order.orderNumber}
                    </Link>
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#142B26]">
                      <span
                        aria-hidden="true"
                        className={`h-2 w-2 rounded-full ${getOrderStatusDotColor(order.orderStatus)}`}
                      />
                      <span>{formatOrderStatusLabel(order.orderStatus)}</span>
                    </span>
                    <span className="text-xs text-[#3C5750]">
                      · {formatPaymentStatusLabel(order.paymentStatus, order.paymentMethod)}
                    </span>
                  </div>

                  <p className="qc-tabular text-xs text-[#3C5750]">
                    Placed {formatOrderTimestamp(order.placedAt, order.timeZone)} ·{' '}
                    {order.itemCount} item{order.itemCount === 1 ? '' : 's'} ({order.totalUnits}{' '}
                    unit{order.totalUnits === 1 ? '' : 's'}) ·{' '}
                    {formatPaymentMethodLabel(order.paymentMethod)}
                  </p>
                  {order.readyForPickupAt ? (
                    <p className="qc-tabular text-xs font-medium text-[#075E46]">
                      Ready for pickup{' '}
                      {formatOrderTimestamp(order.readyForPickupAt, order.timeZone)}
                    </p>
                  ) : order.preparingAt ? (
                    <p className="qc-tabular text-xs font-medium text-[#0E7A5B]">
                      Preparing since {formatOrderTimestamp(order.preparingAt, order.timeZone)}
                    </p>
                  ) : order.cancelledAt ? (
                    <p className="qc-tabular text-xs font-medium text-[#B42318]">
                      Cancelled {formatOrderTimestamp(order.cancelledAt, order.timeZone)}
                    </p>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#D8E4DE] pt-3 sm:border-t-0 sm:pt-0">
                  <div className="text-left sm:text-right">
                    <p className="text-xs text-[#3C5750]">Order total</p>
                    <p className="qc-tabular text-base font-semibold text-[#142B26]">
                      {formatMinorMoney(order.totalMinor, order.currency)}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    {order.paymentMethod === 'stripe' || order.paymentStatus !== 'Pending' ? (
                      <Link
                        href={`/orders/${encodeURIComponent(order.id)}/payment`}
                        className="inline-flex min-h-[44px] shrink-0 items-center whitespace-nowrap rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
                      >
                        Payment
                      </Link>
                    ) : null}
                    <Link
                      href={`/orders/${encodeURIComponent(order.id)}`}
                      className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
                    >
                      <span>View receipt</span>
                      <ArrowRight aria-hidden="true" className="h-4 w-4" />
                    </Link>
                  </div>
                </div>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {meta?.nextCursor ? (
        <div className="flex justify-center pt-2">
          <button
            type="button"
            disabled={loadingMore}
            onClick={() => void loadOrders(activeFilters, meta.nextCursor, true)}
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#075E46] bg-white px-5 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
          >
            {loadingMore ? 'Loading more...' : 'Load more orders'}
          </button>
        </div>
      ) : null}
    </div>
  );
}
