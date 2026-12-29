'use client';

import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  CreditCard,
  MapPin,
  MessageSquare,
  Navigation,
  Receipt,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useMemo, useState } from 'react';
import type {
  CustomerOrderCancelInput,
  OrderCommandResultDto,
  OrderDetailDto,
  OrderStatus,
} from '@quickcart/contracts';
import { ProductMediaImage } from '@/components/catalog/ProductMediaImage';
import { ConfirmActionDialog } from '@/components/identity/ConfirmActionDialog';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { SocketConnectionBanner } from '@/components/orders/SocketConnectionBanner';
import { OrderRefundRequestSection } from '@/components/orders/OrderRefundRequestSection';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { createClientIdempotencyKey } from '@/lib/client/checkout-draft';
import {
  useSingleOrderRealtimeRecovery,
  type TrackedOrderTarget,
} from '@/lib/client/use-order-realtime';
import {
  formatDistanceLabel,
  formatMinorMoney,
  formatOrderStatusLabel,
  formatOrderTimestamp,
  formatPaymentMethodLabel,
  formatPaymentStatusLabel,
} from '@/lib/client/store-format';

interface OrderReceiptViewProps {
  initialOrder: OrderDetailDto;
  justPlaced?: boolean;
}

function getCancellationRefundNote(order: OrderDetailDto): {
  title: string;
  body: string;
  tone: 'info' | 'success' | 'danger';
} {
  if (order.paymentMethod === 'cod') {
    return {
      title: 'Cash on Delivery cancelled',
      body: 'No payment was collected for this Cash on Delivery order.',
      tone: 'info',
    };
  }
  switch (order.paymentStatus) {
    case 'RefundPending':
      return {
        title: 'Refund pending with Stripe',
        body: 'Your online payment refund is queued and will settle back to your original payment method shortly.',
        tone: 'info',
      };
    case 'Refunded':
      return {
        title: 'Refund completed',
        body: 'Your Stripe payment has been fully refunded.',
        tone: 'success',
      };
    case 'RefundFailed':
      return {
        title: 'Refund requires retry',
        body: 'Your cancellation is complete, and our finance team can retry the Stripe refund from the refund ledger.',
        tone: 'danger',
      };
    default:
      return {
        title: 'No settled card charge',
        body: 'This order was cancelled before any Stripe payment settled, so you will not be charged.',
        tone: 'info',
      };
  }
}

export function OrderReceiptView({ initialOrder, justPlaced = false }: OrderReceiptViewProps) {
  const [order, setOrder] = useState<OrderDetailDto>(initialOrder);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [cancelPending, setCancelPending] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelIdempotencyKey, setCancelIdempotencyKey] = useState<string>(() =>
    createClientIdempotencyKey(),
  );

  const fetchLatestOrder = useCallback(async (): Promise<OrderDetailDto | null> => {
    const response = await apiFetch<OrderDetailDto>(`/api/orders/${encodeURIComponent(order.id)}`);
    setOrder((prev) => (response.data.version >= prev.version ? response.data : prev));
    return response.data;
  }, [order.id]);

  const trackedOrder = useMemo<TrackedOrderTarget>(
    () => ({
      orderId: order.id,
      status: order.orderStatus,
      version: order.version,
      updatedAt: order.updatedAt,
    }),
    [order.id, order.orderStatus, order.version, order.updatedAt],
  );

  const fetchAuthoritativeSnapshot = useCallback(async (): Promise<TrackedOrderTarget | null> => {
    const latest = await fetchLatestOrder();
    if (!latest) {
      return null;
    }
    return {
      orderId: latest.id,
      status: latest.orderStatus,
      version: latest.version,
      updatedAt: latest.updatedAt,
    };
  }, [fetchLatestOrder]);

  const handleLiveOrderPatch = useCallback(
    (patch: { status: OrderStatus; version: number; updatedAt: string }) => {
      setOrder((prev) => {
        if (patch.version < prev.version) {
          return prev;
        }
        return {
          ...prev,
          orderStatus: patch.status,
          version: patch.version,
          updatedAt: patch.updatedAt,
          ...(patch.status === 'Confirmed' && !prev.confirmedAt
            ? { confirmedAt: patch.updatedAt }
            : {}),
          ...(patch.status === 'Preparing' && !prev.preparingAt
            ? { preparingAt: patch.updatedAt }
            : {}),
          ...(patch.status === 'ReadyForPickup' && !prev.readyForPickupAt
            ? { readyForPickupAt: patch.updatedAt }
            : {}),
          ...(patch.status === 'PickedUp' && !prev.pickedUpAt
            ? { pickedUpAt: patch.updatedAt }
            : {}),
          ...(patch.status === 'OutForDelivery' && !prev.outForDeliveryAt
            ? { outForDeliveryAt: patch.updatedAt }
            : {}),
          ...(patch.status === 'Delivered' && !prev.deliveredAt
            ? { deliveredAt: patch.updatedAt }
            : {}),
          ...(patch.status === 'Cancelled' && !prev.cancelledAt
            ? { cancelledAt: patch.updatedAt }
            : {}),
        };
      });
    },
    [],
  );

  const { recovering, recoveryFailed, needsAllowedActionsRefresh } = useSingleOrderRealtimeRecovery(
    {
      order: trackedOrder,
      fetchAuthoritativeSnapshot,
      onLiveOrderPatch: handleLiveOrderPatch,
    },
  );

  const handleRefreshStatus = async (): Promise<void> => {
    setRefreshing(true);
    setRefreshError(null);
    try {
      await fetchLatestOrder();
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setRefreshError({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setRefreshError({
          message: 'Unable to refresh order receipt right now.',
        });
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleOpenCancelDialog = (): void => {
    setCancelError(null);
    setCancelIdempotencyKey(createClientIdempotencyKey());
    setCancelDialogOpen(true);
  };

  const handleConfirmCancel = async (reasonInput: string): Promise<void> => {
    if (cancelPending) {
      return;
    }
    setCancelPending(true);
    setCancelError(null);

    const payload: CustomerOrderCancelInput = {
      expectedVersion: order.version,
      ...(reasonInput.trim().length > 0 ? { reason: reasonInput.trim() } : {}),
    };

    try {
      const response = await apiFetch<OrderCommandResultDto>(
        `/api/orders/${encodeURIComponent(order.id)}/cancel`,
        {
          method: 'POST',
          headers: {
            'Idempotency-Key': cancelIdempotencyKey,
          },
          body: payload,
        },
      );
      setCancelDialogOpen(false);
      await fetchLatestOrder();
      setActionNotice(
        response.data.refund
          ? `Order ${order.orderNumber} was cancelled and a full Stripe refund (${formatMinorMoney(response.data.refund.amountMinor, response.data.refund.currency)}) has been queued.`
          : `Order ${order.orderNumber} has been cancelled and reserved stock has been released.`,
      );
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setCancelError(error.message);
        if (error.code === 'VERSION_CONFLICT' || error.code === 'CANCELLATION_NOT_ALLOWED') {
          try {
            await fetchLatestOrder();
          } catch {
            // Keep inline conflict error visible
          }
        }
      } else {
        setCancelError('Unable to cancel this order right now. Please try again.');
      }
    } finally {
      setCancelPending(false);
    }
  };

  const refundNote = order.orderStatus === 'Cancelled' ? getCancellationRefundNote(order) : null;

  return (
    <div className="space-y-6">
      <SocketConnectionBanner
        recovering={recovering}
        snapshotRecoveryFailed={recoveryFailed}
        needsAllowedActionsRefresh={needsAllowedActionsRefresh}
        onManualRefresh={() => void handleRefreshStatus()}
      />

      {justPlaced && order.orderStatus !== 'Cancelled' ? (
        <div
          role="status"
          className="flex flex-wrap items-start gap-3 rounded-xl border border-[#A6D8C5] bg-[#EBF5F0] p-4 text-sm text-[#075E46]"
        >
          <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
          <div className="space-y-0.5">
            <p className="font-semibold">
              {order.paymentMethod === 'stripe'
                ? order.orderStatus === 'Confirmed'
                  ? 'Order confirmed after verified Stripe payment'
                  : 'Stripe order placed · awaiting payment confirmation'
                : 'Cash on Delivery order placed'}
            </p>
            <p className="qc-tabular text-xs text-[#142B26]">
              Order <span className="font-semibold">{order.orderNumber}</span> has reserved your
              grocery items until{' '}
              {formatOrderTimestamp(order.reservation.expiresAt, order.timeZone)}.
            </p>
          </div>
        </div>
      ) : null}

      {actionNotice ? (
        <div
          role="status"
          className="flex flex-wrap items-start gap-3 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-4 text-sm text-[#0E4E31]"
        >
          <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
          <p className="font-medium">{actionNotice}</p>
        </div>
      ) : null}

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#3C5750]">
            <span>Order receipt</span>
            <span>·</span>
            <span className="font-semibold text-[#142B26]">
              {formatOrderStatusLabel(order.orderStatus)}
            </span>
            <span>·</span>
            <span>{formatPaymentStatusLabel(order.paymentStatus, order.paymentMethod)}</span>
          </div>
          <h1 className="qc-tabular text-2xl font-semibold tracking-tight text-[#142B26]">
            {order.orderNumber}
          </h1>
          <p className="qc-tabular text-sm text-[#3C5750]">
            Placed on {formatOrderTimestamp(order.placedAt, order.timeZone)} ({order.timeZone})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/orders"
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            <span>All orders</span>
          </Link>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefreshStatus()}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`}
            />
            <span>{refreshing ? 'Refreshing...' : 'Refresh status'}</span>
          </button>
          {order.allowedActions.canTrack ? (
            <Link
              href={`/orders/${encodeURIComponent(order.id)}/tracking`}
              className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              <Navigation aria-hidden="true" className="h-4 w-4" />
              <span>Live tracking</span>
            </Link>
          ) : null}
          {order.allowedActions.canChat ||
          order.orderStatus === 'ReadyForPickup' ||
          order.orderStatus === 'DeliveryFailed' ||
          order.orderStatus === 'Delivered' ||
          order.orderStatus === 'Cancelled' ? (
            <Link
              href={`/orders/${encodeURIComponent(order.id)}/chat`}
              className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
            >
              <MessageSquare aria-hidden="true" className="h-4 w-4" />
              <span>Courier chat</span>
            </Link>
          ) : null}
          {order.allowedActions.canCancel ? (
            <button
              type="button"
              onClick={handleOpenCancelDialog}
              className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F3C5C1] bg-white px-4 text-sm font-semibold text-[#B42318] hover:bg-[#FEF3F2]"
            >
              <XCircle aria-hidden="true" className="h-4 w-4" />
              <span>Cancel order</span>
            </button>
          ) : null}
        </div>
      </div>

      {refreshError ? (
        <FormErrorSummary
          title="Unable to refresh receipt"
          message={refreshError.message}
          correlationId={refreshError.correlationId}
        />
      ) : null}

      {order.orderStatus === 'Cancelled' ? (
        <div className="grid gap-3 md:grid-cols-2">
          <div
            role="status"
            className="rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] p-4 text-sm text-[#7A1B14]"
          >
            <p className="font-semibold">Fulfillment status: Cancelled</p>
            <p className="mt-1 text-xs">
              {order.cancellationReason ?? 'This order has been cancelled.'}
            </p>
            {order.cancelledAt ? (
              <p className="qc-tabular mt-1 text-xs text-[#7A1B14]/80">
                Cancelled on {formatOrderTimestamp(order.cancelledAt, order.timeZone)}
              </p>
            ) : null}
          </div>

          {refundNote ? (
            <div
              role="status"
              className={`rounded-xl border p-4 text-sm ${
                refundNote.tone === 'success'
                  ? 'border-[#B7E4C7] bg-[#ECFDF3] text-[#0E4E31]'
                  : refundNote.tone === 'danger'
                    ? 'border-[#F3C5C1] bg-[#FEF3F2] text-[#7A1B14]'
                    : 'border-[#D8E4DE] bg-[#F7FAF8] text-[#142B26]'
              }`}
            >
              <p className="font-semibold">
                Payment status: {formatPaymentStatusLabel(order.paymentStatus, order.paymentMethod)}{' '}
                · {refundNote.title}
              </p>
              <p className="mt-1 text-xs opacity-90">{refundNote.body}</p>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Milestone summary strip */}
      {order.orderStatus !== 'Cancelled' ? (
        <section
          aria-label="Fulfillment milestones"
          className="grid gap-3 rounded-xl border border-[#D8E4DE] bg-white p-4 sm:grid-cols-4 lg:grid-cols-7"
        >
          {[
            { label: 'Placed', ts: order.placedAt },
            { label: 'Confirmed', ts: order.confirmedAt },
            { label: 'Preparing', ts: order.preparingAt },
            { label: 'Ready for pickup', ts: order.readyForPickupAt },
            { label: 'Picked up', ts: order.pickedUpAt ?? null },
            { label: 'Out for delivery', ts: order.outForDeliveryAt ?? null },
            { label: 'Delivered', ts: order.deliveredAt ?? null },
          ].map((step) => (
            <div key={step.label} className="space-y-0.5">
              <p className="text-xs font-medium text-[#3C5750]">{step.label}</p>
              <p className="qc-tabular text-xs font-semibold text-[#142B26]">
                {step.ts ? formatOrderTimestamp(step.ts, order.timeZone) : 'Pending'}
              </p>
            </div>
          ))}
        </section>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        {/* Left: Immutable line-item receipt + timeline */}
        <div className="space-y-6">
          <section className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
            <div className="flex items-center justify-between border-b border-[#D8E4DE] pb-3">
              <div className="flex items-center gap-2">
                <Receipt aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                <h2 className="text-base font-semibold text-[#142B26]">
                  Items ordered ({order.items.length})
                </h2>
              </div>
              <span className="qc-tabular text-xs text-[#3C5750]">
                Settings v{order.settingsVersion} · Order v{order.version}
              </span>
            </div>

            <ul className="divide-y divide-[#D8E4DE]/70">
              {order.items.map((item) => (
                <li key={item.productId} className="flex items-start gap-4 py-4">
                  <div className="w-16 shrink-0">
                    <ProductMediaImage src={item.imageUrl} alt={item.name} />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-sm font-semibold text-[#142B26]">{item.name}</p>
                    <p className="qc-tabular text-xs text-[#3C5750]">
                      SKU {item.sku} · {item.unit}
                    </p>
                    <p className="qc-tabular text-xs text-[#3C5750]">
                      {item.quantity} × {formatMinorMoney(item.unitPriceMinor, order.currency)}
                    </p>
                  </div>
                  <p className="qc-tabular shrink-0 text-sm font-semibold text-[#142B26]">
                    {formatMinorMoney(item.lineTotalMinor, order.currency)}
                  </p>
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
            <div className="flex items-center gap-2 border-b border-[#D8E4DE] pb-3">
              <Clock aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
              <h2 className="text-base font-semibold text-[#142B26]">Status timeline</h2>
            </div>

            <ol className="mt-4 space-y-3">
              {order.timeline.map((entry) => (
                <li
                  key={entry.id}
                  className="flex flex-col gap-1 border-l-2 border-[#075E46]/40 pl-3.5 sm:flex-row sm:items-baseline sm:justify-between"
                >
                  <div>
                    <p className="text-sm font-semibold text-[#142B26]">
                      {formatOrderStatusLabel(entry.toStatus)}
                    </p>
                    <p className="text-xs text-[#3C5750]">{entry.reason}</p>
                  </div>
                  <p className="qc-tabular shrink-0 text-xs text-[#3C5750]">
                    {formatOrderTimestamp(entry.occurredAt, order.timeZone)}
                  </p>
                </li>
              ))}
            </ol>
          </section>

          <OrderRefundRequestSection order={order} />
        </div>

        {/* Right: Pricing breakdown, reservation status, payment summary, delivery address */}
        <aside className="space-y-5">
          <section className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
            <h2 className="border-b border-[#D8E4DE] pb-3 text-base font-semibold text-[#142B26]">
              Totals &amp; pricing snapshot
            </h2>
            <dl className="mt-3 space-y-2.5 text-sm">
              {order.pricing.totalDiscountMinor && order.pricing.totalDiscountMinor > 0 ? (
                <>
                  <div className="flex items-center justify-between">
                    <dt className="text-[#3C5750]">Original MRP subtotal</dt>
                    <dd className="qc-tabular text-[#3C5750] line-through">
                      {formatMinorMoney(
                        order.pricing.originalSubtotalMinor ?? order.pricing.subtotalMinor,
                        order.currency,
                      )}
                    </dd>
                  </div>
                  {order.pricing.productDiscountMinor && order.pricing.productDiscountMinor > 0 ? (
                    <div className="flex items-center justify-between text-[#075E46]">
                      <dt>Product offers</dt>
                      <dd className="qc-tabular font-medium">
                        −{formatMinorMoney(order.pricing.productDiscountMinor, order.currency)}
                      </dd>
                    </div>
                  ) : null}
                  {order.pricing.globalDiscountMinor && order.pricing.globalDiscountMinor > 0 ? (
                    <div className="flex items-center justify-between text-[#075E46]">
                      <dt>Campaign ({order.pricing.globalOfferName ?? 'Global offer'})</dt>
                      <dd className="qc-tabular font-medium">
                        −{formatMinorMoney(order.pricing.globalDiscountMinor, order.currency)}
                      </dd>
                    </div>
                  ) : null}
                  {order.pricing.couponDiscountMinor && order.pricing.couponDiscountMinor > 0 ? (
                    <div className="flex items-center justify-between text-[#075E46]">
                      <dt>Coupon ({order.pricing.couponCode ?? 'Applied'})</dt>
                      <dd className="qc-tabular font-medium">
                        −{formatMinorMoney(order.pricing.couponDiscountMinor, order.currency)}
                      </dd>
                    </div>
                  ) : null}
                </>
              ) : null}
              <div className="flex items-center justify-between">
                <dt className="text-[#3C5750]">
                  {order.pricing.totalDiscountMinor && order.pricing.totalDiscountMinor > 0
                    ? 'Net subtotal'
                    : 'Subtotal'}
                </dt>
                <dd className="qc-tabular font-medium text-[#142B26]">
                  {formatMinorMoney(order.pricing.subtotalMinor, order.currency)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-[#3C5750]">
                  Delivery fee
                  {order.pricing.qualifiesForFreeDelivery ? ' (Free threshold met)' : ''}
                </dt>
                <dd className="qc-tabular font-medium text-[#142B26]">
                  {formatMinorMoney(order.pricing.deliveryFeeMinor, order.currency)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-[#3C5750]">Tax</dt>
                <dd className="qc-tabular font-medium text-[#142B26]">
                  {formatMinorMoney(order.pricing.taxMinor, order.currency)}
                </dd>
              </div>
              <div className="flex items-center justify-between border-t border-[#D8E4DE] pt-3 text-base font-semibold text-[#142B26]">
                <dt>
                  {order.paymentMethod === 'cod' && order.paymentStatus === 'Pending'
                    ? 'Cash due on delivery'
                    : 'Order total'}
                </dt>
                <dd className="qc-tabular">
                  {formatMinorMoney(order.pricing.totalMinor, order.currency)}
                </dd>
              </div>
            </dl>
          </section>

          <section className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
            <div className="flex items-center gap-2 border-b border-[#D8E4DE] pb-3">
              <CreditCard aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
              <h2 className="text-base font-semibold text-[#142B26]">Payment &amp; reservation</h2>
            </div>

            <dl className="mt-3 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#3C5750]">Payment method</dt>
                <dd className="font-medium text-[#142B26]">
                  {formatPaymentMethodLabel(order.paymentMethod)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#3C5750]">Payment status</dt>
                <dd className="font-medium text-[#142B26]">
                  {formatPaymentStatusLabel(order.paymentStatus, order.paymentMethod)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#3C5750]">Reservation status</dt>
                <dd className="font-medium text-[#142B26]">{order.reservation.status}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#3C5750]">Reservation window</dt>
                <dd className="qc-tabular font-medium text-[#142B26]">
                  {order.reservation.reservationMinutes} min (until{' '}
                  {formatOrderTimestamp(order.reservation.expiresAt, order.timeZone)})
                </dd>
              </div>
              {order.reservation.committedAt ? (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#3C5750]">Stock committed</dt>
                  <dd className="qc-tabular font-medium text-[#075E46]">
                    {formatOrderTimestamp(order.reservation.committedAt, order.timeZone)}
                  </dd>
                </div>
              ) : null}
              {order.reservation.releasedAt ? (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#3C5750]">Released at</dt>
                  <dd className="qc-tabular font-medium text-[#B42318]">
                    {formatOrderTimestamp(order.reservation.releasedAt, order.timeZone)}
                  </dd>
                </div>
              ) : null}
            </dl>

            <div className="mt-4 border-t border-[#D8E4DE] pt-3">
              <Link
                href={`/orders/${encodeURIComponent(order.id)}/payment`}
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
              >
                {order.allowedActions.canPayOnline && order.orderStatus === 'Pending'
                  ? 'Pay online / manage payment'
                  : 'View payment & refund ledger'}
              </Link>
            </div>

            {!order.allowedActions.canCancel &&
            order.orderStatus !== 'Cancelled' &&
            order.orderStatus !== 'Delivered' ? (
              <p className="mt-3 text-xs text-[#3C5750]">
                Direct cancellation is unavailable once a courier assignment is active.
              </p>
            ) : null}
          </section>

          <section className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
            <div className="flex items-center gap-2 border-b border-[#D8E4DE] pb-3">
              <MapPin aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
              <h2 className="text-base font-semibold text-[#142B26]">Delivery snapshot</h2>
            </div>

            <div className="mt-3 space-y-1 text-sm text-[#142B26]">
              <p className="font-medium">{order.customerName}</p>
              <p className="qc-tabular text-xs text-[#3C5750]">{order.contactPhone}</p>
              <p className="pt-1">
                {order.deliveryAddress.line1}
                {order.deliveryAddress.line2 ? `, ${order.deliveryAddress.line2}` : ''}
              </p>
              {order.deliveryAddress.landmark ? (
                <p className="text-xs text-[#3C5750]">Landmark: {order.deliveryAddress.landmark}</p>
              ) : null}
              <p className="qc-tabular">
                {order.deliveryAddress.city}, {order.deliveryAddress.state}{' '}
                {order.deliveryAddress.postalCode}
              </p>
              <p className="qc-tabular pt-1 text-xs text-[#3C5750]">
                Quoted distance: {formatDistanceLabel(order.serviceability.distanceMeters)} (max{' '}
                {formatDistanceLabel(order.serviceability.radiusMeters)})
              </p>
              {order.deliveryAddress.deliveryInstructions ? (
                <p className="pt-1 text-xs text-[#3C5750]">
                  Instructions: {order.deliveryAddress.deliveryInstructions}
                </p>
              ) : null}
            </div>
          </section>

          <div className="flex flex-wrap gap-2">
            <Link
              href="/products"
              className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              Continue shopping
            </Link>
          </div>
        </aside>
      </div>

      <ConfirmActionDialog
        open={cancelDialogOpen}
        title="Cancel this order"
        entityLabel={order.orderNumber}
        consequence={
          order.paymentMethod === 'stripe' && order.paymentStatus === 'Paid'
            ? 'Cancelling returns committed items back to store stock and queues a full Stripe refund.'
            : 'Cancelling immediately releases reserved stock back to the store catalog and marks this order Cancelled.'
        }
        confirmLabel="Confirm cancellation"
        destructive
        showReasonField
        requireReason={false}
        reasonLabel="Cancellation reason"
        reasonPlaceholder="Optional: let the store know why you cancelled"
        pending={cancelPending}
        errorMessage={cancelError}
        onCancel={() => {
          if (!cancelPending) {
            setCancelDialogOpen(false);
          }
        }}
        onConfirm={handleConfirmCancel}
      />
    </div>
  );
}
