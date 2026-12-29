'use client';

import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  CreditCard,
  MapPin,
  PackageCheck,
  Receipt,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Truck,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useMemo, useState } from 'react';
import type {
  AdminDispatchOrderInput,
  AdminOrderCancelInput,
  AdminOrderConfirmInput,
  AdminOrderDetailBundleDto,
  AdminOrderPrepareInput,
  AdminOrderReadyInput,
  AdminRevokeAssignmentInput,
  OrderCommandResultDto,
  OrderStatus,
} from '@quickcart/contracts';
import { ProductMediaImage } from '@/components/catalog/ProductMediaImage';
import { ConfirmActionDialog } from '@/components/identity/ConfirmActionDialog';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { SocketConnectionBanner } from '@/components/orders/SocketConnectionBanner';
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
  formatPaymentAttemptStatusLabel,
  formatPaymentMethodLabel,
  formatPaymentStatusLabel,
  formatRefundReasonLabel,
} from '@/lib/client/store-format';

interface AdminOrderDetailViewProps {
  initialBundle: AdminOrderDetailBundleDto;
}

export function AdminOrderDetailView({ initialBundle }: AdminOrderDetailViewProps) {
  const [bundle, setBundle] = useState<AdminOrderDetailBundleDto>(initialBundle);
  const [refreshing, setRefreshing] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmPending, setConfirmPending] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [confirmKey, setConfirmKey] = useState<string>(() => createClientIdempotencyKey());

  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelPending, setCancelPending] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelKey, setCancelKey] = useState<string>(() => createClientIdempotencyKey());

  const [transitionKeys, setTransitionKeys] = useState<Record<string, string>>({});

  const [revokeOpen, setRevokeOpen] = useState(false);
  const [revokePending, setRevokePending] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [revokeKey, setRevokeKey] = useState<string>(() => createClientIdempotencyKey());

  const order = bundle.order;
  const actions = bundle.allowedActions;
  const activeAssignment =
    bundle.assignments.find(
      (item) =>
        item.id === order.currentAssignmentId &&
        (item.status === 'Open' || item.status === 'Assigned'),
    ) ?? null;
  const canDispatchOffer =
    order.orderStatus === 'ReadyForPickup' &&
    (!activeAssignment ||
      (activeAssignment.status === 'Open' &&
        activeAssignment.expiresAt !== null &&
        new Date(activeAssignment.expiresAt) <= new Date()));
  const canRevokeAssignment =
    activeAssignment !== null &&
    (order.orderStatus === 'ReadyForPickup' || order.orderStatus === 'Assigned') &&
    activeAssignment.custodyStatus !== 'Held';

  const reloadBundle = useCallback(async (): Promise<AdminOrderDetailBundleDto> => {
    const response = await apiFetch<AdminOrderDetailBundleDto>(
      `/api/admin/orders/${encodeURIComponent(order.id)}`,
    );
    setBundle((prev) => (response.data.order.version >= prev.order.version ? response.data : prev));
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
    const latest = await reloadBundle();
    return {
      orderId: latest.order.id,
      status: latest.order.orderStatus,
      version: latest.order.version,
      updatedAt: latest.order.updatedAt,
    };
  }, [reloadBundle]);

  const handleLiveOrderPatch = useCallback(
    (patch: { status: OrderStatus; version: number; updatedAt: string }) => {
      setBundle((prev) => {
        if (patch.version < prev.order.version) {
          return prev;
        }
        return {
          ...prev,
          order: {
            ...prev.order,
            orderStatus: patch.status,
            version: patch.version,
            updatedAt: patch.updatedAt,
            ...(patch.status === 'Confirmed' && !prev.order.confirmedAt
              ? { confirmedAt: patch.updatedAt }
              : {}),
            ...(patch.status === 'Preparing' && !prev.order.preparingAt
              ? { preparingAt: patch.updatedAt }
              : {}),
            ...(patch.status === 'ReadyForPickup' && !prev.order.readyForPickupAt
              ? { readyForPickupAt: patch.updatedAt }
              : {}),
            ...(patch.status === 'PickedUp' && !prev.order.pickedUpAt
              ? { pickedUpAt: patch.updatedAt }
              : {}),
            ...(patch.status === 'OutForDelivery' && !prev.order.outForDeliveryAt
              ? { outForDeliveryAt: patch.updatedAt }
              : {}),
            ...(patch.status === 'Delivered' && !prev.order.deliveredAt
              ? { deliveredAt: patch.updatedAt }
              : {}),
            ...(patch.status === 'Cancelled' && !prev.order.cancelledAt
              ? { cancelledAt: patch.updatedAt }
              : {}),
          },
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

  const handleRefresh = async (): Promise<void> => {
    setRefreshing(true);
    setErrorState(null);
    try {
      await reloadBundle();
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setErrorState({ message: 'Unable to refresh order detail bundle right now.' });
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleOpenConfirmCod = (): void => {
    setConfirmError(null);
    setConfirmKey(createClientIdempotencyKey());
    setConfirmOpen(true);
  };

  const handleConfirmCod = async (): Promise<void> => {
    if (confirmPending) {
      return;
    }
    setConfirmPending(true);
    setConfirmError(null);

    const payload: AdminOrderConfirmInput = {
      expectedVersion: order.version,
    };

    try {
      const response = await apiFetch<OrderCommandResultDto>(
        `/api/admin/orders/${encodeURIComponent(order.id)}/actions/confirm`,
        {
          method: 'POST',
          headers: {
            'Idempotency-Key': confirmKey,
          },
          body: payload,
        },
      );
      setConfirmOpen(false);
      await reloadBundle();
      setNotice(
        `Confirmed COD order ${response.data.order.orderNumber}; active stock reservation committed.`,
      );
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setConfirmError(error.message);
        if (error.code === 'VERSION_CONFLICT' || error.code === 'RESERVATION_EXPIRED') {
          await reloadBundle().catch(() => undefined);
        }
      } else {
        setConfirmError('Unable to confirm COD order right now.');
      }
    } finally {
      setConfirmPending(false);
    }
  };

  const handlePreparationCommand = async (action: 'prepare' | 'ready'): Promise<void> => {
    if (actionBusy) {
      return;
    }
    setActionBusy(action);
    setErrorState(null);

    const slot = `${action}:${order.version}`;
    const key = transitionKeys[slot] ?? createClientIdempotencyKey();
    if (!transitionKeys[slot]) {
      setTransitionKeys((prev) => ({ ...prev, [slot]: key }));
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
            'Idempotency-Key': key,
          },
          body: payload,
        },
      );
      await reloadBundle();
      setNotice(
        action === 'prepare'
          ? `Order ${response.data.order.orderNumber} is now Preparing.`
          : `Order ${response.data.order.orderNumber} marked Ready for Pickup.`,
      );
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
        if (error.code === 'VERSION_CONFLICT' || error.code === 'INVALID_TRANSITION') {
          await reloadBundle().catch(() => undefined);
        }
      } else {
        setErrorState({ message: 'Unable to advance order status right now.' });
      }
    } finally {
      setActionBusy(null);
    }
  };

  const handleOpenCancel = (): void => {
    setCancelError(null);
    setCancelKey(createClientIdempotencyKey());
    setCancelOpen(true);
  };

  const handleConfirmAdminCancel = async (reason: string): Promise<void> => {
    if (cancelPending) {
      return;
    }
    setCancelPending(true);
    setCancelError(null);

    const payload: AdminOrderCancelInput = {
      reason,
      expectedVersion: order.version,
    };

    try {
      const response = await apiFetch<OrderCommandResultDto>(
        `/api/admin/orders/${encodeURIComponent(order.id)}/actions/cancel`,
        {
          method: 'POST',
          headers: {
            'Idempotency-Key': cancelKey,
          },
          body: payload,
        },
      );
      setCancelOpen(false);
      await reloadBundle();
      setNotice(
        response.data.refund
          ? `Order ${response.data.order.orderNumber} cancelled and full refund (${formatMinorMoney(response.data.refund.amountMinor, response.data.refund.currency)}) queued.`
          : `Order ${response.data.order.orderNumber} cancelled and inventory restored.`,
      );
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setCancelError(error.message);
        if (
          error.code === 'VERSION_CONFLICT' ||
          error.code === 'CUSTODY_HELD' ||
          error.code === 'INVALID_TRANSITION'
        ) {
          await reloadBundle().catch(() => undefined);
        }
      } else {
        setCancelError('Unable to cancel this order right now.');
      }
    } finally {
      setCancelPending(false);
    }
  };

  const handleDispatchOrder = async (): Promise<void> => {
    if (actionBusy) {
      return;
    }
    setActionBusy('dispatch');
    setErrorState(null);

    const slot = `dispatch:${order.version}`;
    const key = transitionKeys[slot] ?? createClientIdempotencyKey();
    if (!transitionKeys[slot]) {
      setTransitionKeys((prev) => ({ ...prev, [slot]: key }));
    }

    const payload: AdminDispatchOrderInput = {
      expectedVersion: order.version,
    };

    try {
      const response = await apiFetch<OrderCommandResultDto>(
        `/api/admin/orders/${encodeURIComponent(order.id)}/actions/dispatch`,
        {
          method: 'POST',
          headers: {
            'Idempotency-Key': key,
          },
          body: payload,
        },
      );
      await reloadBundle();
      setNotice(
        response.data.assignment
          ? `Dispatched offer for ${response.data.order.orderNumber} (Payout ${formatMinorMoney(response.data.assignment.courierPayoutMinor, order.currency)}).`
          : `Dispatched delivery offer for ${response.data.order.orderNumber}.`,
      );
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
        await reloadBundle().catch(() => undefined);
      } else {
        setErrorState({ message: 'Unable to dispatch delivery offer right now.' });
      }
    } finally {
      setActionBusy(null);
    }
  };

  const handleOpenRevoke = (): void => {
    setRevokeError(null);
    setRevokeKey(createClientIdempotencyKey());
    setRevokeOpen(true);
  };

  const handleConfirmRevoke = async (reason: string): Promise<void> => {
    if (revokePending || !activeAssignment) {
      return;
    }
    setRevokePending(true);
    setRevokeError(null);

    const payload: AdminRevokeAssignmentInput = {
      assignmentId: activeAssignment.id,
      reason,
      expectedVersion: activeAssignment.version,
    };

    try {
      const response = await apiFetch<OrderCommandResultDto>(
        `/api/admin/orders/${encodeURIComponent(order.id)}/actions/revoke`,
        {
          method: 'POST',
          headers: {
            'Idempotency-Key': revokeKey,
          },
          body: payload,
        },
      );
      setRevokeOpen(false);
      await reloadBundle();
      setNotice(
        `Revoked pre-pickup assignment on ${response.data.order.orderNumber}; order returned to Ready for Pickup for redispatch.`,
      );
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setRevokeError(error.message);
        await reloadBundle().catch(() => undefined);
      } else {
        setRevokeError('Unable to revoke delivery assignment right now.');
      }
    } finally {
      setRevokePending(false);
    }
  };

  const activeHeldAssignment =
    bundle.assignments.find(
      (item) => item.id === order.currentAssignmentId && item.custodyStatus === 'Held',
    ) ?? null;
  const canResolveFailure = order.orderStatus === 'DeliveryFailed';
  const canOverrideHeldCustody =
    !canResolveFailure &&
    Boolean(activeHeldAssignment) &&
    (order.orderStatus === 'PickedUp' || order.orderStatus === 'OutForDelivery');
  const canViewAdminTrackingMap =
    order.orderStatus === 'Assigned' ||
    order.orderStatus === 'PickedUp' ||
    order.orderStatus === 'OutForDelivery' ||
    order.orderStatus === 'DeliveryFailed';

  const hasAnyAllowedAction =
    actions.canConfirm ||
    actions.canPrepare ||
    actions.canReady ||
    actions.canCancel ||
    canDispatchOffer ||
    canRevokeAssignment ||
    canResolveFailure ||
    canOverrideHeldCustody ||
    canViewAdminTrackingMap;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[#3C5750]">
            Order Operations · M03 · Order v{order.version}
          </p>
          <h1 className="qc-tabular text-2xl font-semibold tracking-tight text-[#142B26]">
            {order.orderNumber}
          </h1>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[#3C5750]">
            <span className="font-semibold text-[#142B26]">
              {formatOrderStatusLabel(order.orderStatus)}
            </span>
            <span>·</span>
            <span>{formatPaymentMethodLabel(order.paymentMethod)}</span>
            <span>·</span>
            <span>{formatPaymentStatusLabel(order.paymentStatus, order.paymentMethod)}</span>
            <span>·</span>
            <span className="qc-tabular">
              Placed {formatOrderTimestamp(order.placedAt, order.timeZone)}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/admin/orders"
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            <span>Back to queue</span>
          </Link>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`}
            />
            <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      <SocketConnectionBanner
        recovering={recovering}
        snapshotRecoveryFailed={recoveryFailed}
        needsAllowedActionsRefresh={needsAllowedActionsRefresh}
        onManualRefresh={() => void handleRefresh()}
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
          title="Order command failed"
          message={errorState.message}
          correlationId={errorState.correlationId}
        />
      ) : null}

      {/* Explicit Stage 09 Command Bar */}
      <section
        aria-label="Order operational commands"
        className="rounded-xl border border-[#D8E4DE] bg-white p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-[#142B26]">Allowed fulfillment actions</h2>
            <p className="text-xs text-[#3C5750]">
              Transitions are guarded by optimistic version checks (expected v{order.version}) and
              server-side stock/payment invariants.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {actions.canConfirm ? (
              <button
                type="button"
                disabled={Boolean(actionBusy)}
                onClick={handleOpenConfirmCod}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
              >
                <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
                <span>Confirm COD order</span>
              </button>
            ) : null}

            {actions.canPrepare ? (
              <button
                type="button"
                disabled={Boolean(actionBusy)}
                onClick={() => void handlePreparationCommand('prepare')}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
              >
                <PackageCheck aria-hidden="true" className="h-4 w-4" />
                <span>{actionBusy === 'prepare' ? 'Updating...' : 'Start preparing'}</span>
              </button>
            ) : null}

            {actions.canReady ? (
              <button
                type="button"
                disabled={Boolean(actionBusy)}
                onClick={() => void handlePreparationCommand('ready')}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
              >
                <PackageCheck aria-hidden="true" className="h-4 w-4" />
                <span>{actionBusy === 'ready' ? 'Updating...' : 'Mark ready for pickup'}</span>
              </button>
            ) : null}

            {canDispatchOffer ? (
              <button
                type="button"
                disabled={Boolean(actionBusy)}
                onClick={() => void handleDispatchOrder()}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
              >
                <Send aria-hidden="true" className="h-4 w-4" />
                <span>
                  {actionBusy === 'dispatch' ? 'Dispatching...' : 'Dispatch delivery offer'}
                </span>
              </button>
            ) : null}

            {canRevokeAssignment ? (
              <button
                type="button"
                disabled={Boolean(actionBusy)}
                onClick={handleOpenRevoke}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F3C5C1] bg-white px-4 text-sm font-semibold text-[#B42318] hover:bg-[#FEF3F2] disabled:opacity-60"
              >
                <XCircle aria-hidden="true" className="h-4 w-4" />
                <span>Revoke assignment</span>
              </button>
            ) : null}

            {actions.canCancel ? (
              <button
                type="button"
                disabled={Boolean(actionBusy)}
                onClick={handleOpenCancel}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F3C5C1] bg-white px-4 text-sm font-semibold text-[#B42318] hover:bg-[#FEF3F2] disabled:opacity-60"
              >
                <XCircle aria-hidden="true" className="h-4 w-4" />
                <span>Cancel order</span>
              </button>
            ) : null}

            {canResolveFailure || canOverrideHeldCustody ? (
              <Link
                href={`/admin/dispatch/failures?orderId=${encodeURIComponent(order.id)}`}
                className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-4 text-sm font-semibold ${
                  canResolveFailure
                    ? 'bg-[#B42318] text-white hover:bg-[#911B12]'
                    : 'border border-[#F2D3A4] bg-[#FFFBEB] text-[#7A4300] hover:bg-[#FEF3C7]'
                }`}
              >
                <ShieldAlert aria-hidden="true" className="h-4 w-4" />
                <span>
                  {canResolveFailure
                    ? 'Resolve delivery failure (M11)'
                    : 'Resolve held custody (M11)'}
                </span>
              </Link>
            ) : null}

            {canViewAdminTrackingMap ? (
              <Link
                href={`/orders/${encodeURIComponent(order.id)}/tracking`}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
              >
                <MapPin aria-hidden="true" className="h-4 w-4" />
                <span>Live tracking map</span>
              </Link>
            ) : null}

            {!hasAnyAllowedAction ? (
              <span className="text-xs font-medium text-[#3C5750]">
                No further pre-pickup commands available for{' '}
                {formatOrderStatusLabel(order.orderStatus)}.
              </span>
            ) : null}
          </div>
        </div>
      </section>

      {order.orderStatus === 'Cancelled' ? (
        <div
          role="status"
          className="rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] p-4 text-sm text-[#7A1B14]"
        >
          <p className="font-semibold">
            Cancelled · Payment status:{' '}
            {formatPaymentStatusLabel(order.paymentStatus, order.paymentMethod)}
          </p>
          <p className="mt-1 text-xs">
            Reason: {order.cancellationReason ?? 'Cancelled'} · Cancelled at{' '}
            {formatOrderTimestamp(order.cancelledAt, order.timeZone)}
          </p>
        </div>
      ) : null}

      {/* Milestones strip */}
      <section
        aria-label="Order milestones"
        className="grid gap-3 rounded-xl border border-[#D8E4DE] bg-white p-4 sm:grid-cols-4 lg:grid-cols-8"
      >
        {[
          { label: 'Placed', ts: order.placedAt },
          { label: 'Confirmed', ts: order.confirmedAt },
          { label: 'Preparing', ts: order.preparingAt },
          { label: 'Ready for pickup', ts: order.readyForPickupAt },
          { label: 'Picked up', ts: order.pickedUpAt ?? null },
          { label: 'Out for delivery', ts: order.outForDeliveryAt ?? null },
          { label: 'Delivered', ts: order.deliveredAt ?? null },
          { label: 'Cancelled', ts: order.cancelledAt },
        ].map((step) => (
          <div key={step.label} className="space-y-0.5">
            <p className="text-xs font-medium text-[#3C5750]">{step.label}</p>
            <p className="qc-tabular text-xs font-semibold text-[#142B26]">
              {step.ts ? formatOrderTimestamp(step.ts, order.timeZone) : '—'}
            </p>
          </div>
        ))}
      </section>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          {/* Items & immutable pricing */}
          <section className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
            <div className="flex items-center justify-between border-b border-[#D8E4DE] pb-3">
              <div className="flex items-center gap-2">
                <Receipt aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                <h2 className="text-base font-semibold text-[#142B26]">
                  Items &amp; pricing ({order.items.length})
                </h2>
              </div>
              <span className="qc-tabular text-xs text-[#3C5750]">
                Settings v{order.settingsVersion}
              </span>
            </div>

            <ul className="divide-y divide-[#D8E4DE]/70">
              {order.items.map((item) => (
                <li key={item.productId} className="flex items-start gap-4 py-3.5">
                  <div className="w-14 shrink-0">
                    <ProductMediaImage src={item.imageUrl} alt={item.name} />
                  </div>
                  <div className="min-w-0 flex-1 space-y-0.5">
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

            <dl className="mt-4 space-y-2 border-t border-[#D8E4DE] pt-3 text-sm">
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
                <dt className="text-[#3C5750]">Delivery fee</dt>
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
              <div className="flex items-center justify-between border-t border-[#D8E4DE] pt-2 text-base font-semibold text-[#142B26]">
                <dt>Total</dt>
                <dd className="qc-tabular">
                  {formatMinorMoney(order.pricing.totalMinor, order.currency)}
                </dd>
              </div>
            </dl>
          </section>

          {/* Status history */}
          <section className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
            <div className="flex items-center gap-2 border-b border-[#D8E4DE] pb-3">
              <Clock aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
              <h2 className="text-base font-semibold text-[#142B26]">Status history timeline</h2>
            </div>

            <ol className="mt-4 space-y-3">
              {order.timeline.map((entry) => (
                <li
                  key={entry.id}
                  className="flex flex-col gap-1 border-l-2 border-[#075E46]/40 pl-3.5 sm:flex-row sm:items-baseline sm:justify-between"
                >
                  <div>
                    <p className="text-sm font-semibold text-[#142B26]">
                      {entry.fromStatus ? `${entry.fromStatus} → ` : ''}
                      {entry.toStatus}{' '}
                      <span className="text-xs font-normal text-[#3C5750]">
                        ({entry.actorType})
                      </span>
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

          {/* Assignments compatibility card */}
          <section className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
            <div className="flex items-center justify-between border-b border-[#D8E4DE] pb-3">
              <div className="flex items-center gap-2">
                <Truck aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                <h2 className="text-base font-semibold text-[#142B26]">
                  Courier assignments ({bundle.assignments.length})
                </h2>
              </div>
              <div className="flex items-center gap-3">
                {order.courierName ? (
                  <span className="text-xs font-semibold text-[#075E46]">{order.courierName}</span>
                ) : null}
                <Link
                  href={`/admin/dispatch?orderId=${encodeURIComponent(order.id)}`}
                  className="text-xs font-semibold text-[#075E46] hover:underline"
                >
                  Open M10
                </Link>
              </div>
            </div>

            {bundle.assignments.length === 0 ? (
              <p className="mt-3 text-xs text-[#3C5750]">
                No courier assignment exists yet. Orders enter dispatch eligibility after being
                marked Ready for Pickup.
              </p>
            ) : (
              <ul className="mt-3 space-y-2 text-xs">
                {bundle.assignments.map((assignment) => (
                  <li
                    key={assignment.id}
                    className="flex items-center justify-between rounded-lg border border-[#D8E4DE] p-3"
                  >
                    <div>
                      <p className="font-semibold text-[#142B26]">
                        {assignment.status} · Custody: {assignment.custodyStatus}
                      </p>
                      <p className="text-[#3C5750]">
                        Courier: {assignment.courierName ?? assignment.courierId ?? 'Unassigned'}
                      </p>
                    </div>
                    <span className="qc-tabular font-semibold text-[#142B26]">
                      v{assignment.version}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        {/* Right column: Customer, Reservation, Payments, Refunds */}
        <aside className="space-y-6">
          <section className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
            <div className="flex items-center gap-2 border-b border-[#D8E4DE] pb-3">
              <MapPin aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
              <h2 className="text-base font-semibold text-[#142B26]">Customer &amp; address</h2>
            </div>

            <div className="mt-3 space-y-1 text-sm text-[#142B26]">
              <p className="font-semibold">{order.customerName}</p>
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
                Distance: {formatDistanceLabel(order.serviceability.distanceMeters)} /{' '}
                {formatDistanceLabel(order.serviceability.radiusMeters)} max
              </p>
              {order.deliveryAddress.deliveryInstructions ? (
                <p className="pt-1 text-xs text-[#3C5750]">
                  Instructions: {order.deliveryAddress.deliveryInstructions}
                </p>
              ) : null}
            </div>
          </section>

          <section className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
            <div className="flex items-center justify-between border-b border-[#D8E4DE] pb-3">
              <h2 className="text-base font-semibold text-[#142B26]">Inventory reservation</h2>
              <Link
                href="/admin/inventory/history"
                className="text-xs font-semibold text-[#075E46] hover:underline"
              >
                Stock ledger
              </Link>
            </div>

            <dl className="mt-3 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#3C5750]">Reservation status</dt>
                <dd className="font-semibold text-[#142B26]">{order.reservation.status}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#3C5750]">Expires at</dt>
                <dd className="qc-tabular font-medium text-[#142B26]">
                  {formatOrderTimestamp(order.reservation.expiresAt, order.timeZone)}
                </dd>
              </div>
              {order.reservation.committedAt ? (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#3C5750]">Committed at</dt>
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
          </section>

          <section className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
            <div className="flex items-center justify-between border-b border-[#D8E4DE] pb-3">
              <div className="flex items-center gap-2">
                <CreditCard aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                <h2 className="text-base font-semibold text-[#142B26]">
                  Payment ledger ({bundle.payments.length})
                </h2>
              </div>
              <Link
                href={`/admin/payments?orderId=${encodeURIComponent(order.id)}`}
                className="text-xs font-semibold text-[#075E46] hover:underline"
              >
                Open M12
              </Link>
            </div>

            {bundle.payments.length === 0 ? (
              <p className="mt-3 text-xs text-[#3C5750]">No payment attempts recorded.</p>
            ) : (
              <ul className="mt-3 space-y-2.5 text-xs">
                {bundle.payments.map((attempt) => (
                  <li key={attempt.id} className="space-y-1 rounded-lg border border-[#D8E4DE] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="qc-tabular font-semibold text-[#142B26]">
                        Attempt #{attempt.attemptNumber} ·{' '}
                        {formatPaymentMethodLabel(attempt.method)}
                        {attempt.isPrimary ? ' (Primary)' : ''}
                      </span>
                      <span className="qc-tabular font-semibold text-[#142B26]">
                        {formatMinorMoney(attempt.amountMinor, attempt.currency)}
                      </span>
                    </div>
                    <p className="text-[#3C5750]">
                      {formatPaymentAttemptStatusLabel(attempt.status)} · v{attempt.version}
                    </p>
                    {attempt.providerPaymentIntentId ? (
                      <p className="qc-tabular truncate text-[#3C5750]">
                        PI: {attempt.providerPaymentIntentId}
                      </p>
                    ) : null}
                    {attempt.failureReason ? (
                      <p className="text-[#B42318]">{attempt.failureReason}</p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
            <div className="flex items-center justify-between border-b border-[#D8E4DE] pb-3">
              <div className="flex items-center gap-2">
                <RotateCcw aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                <h2 className="text-base font-semibold text-[#142B26]">
                  Refunds ({bundle.refunds.length})
                </h2>
              </div>
              <Link
                href={`/admin/refunds?orderId=${encodeURIComponent(order.id)}`}
                className="text-xs font-semibold text-[#075E46] hover:underline"
              >
                Open M13
              </Link>
            </div>

            {bundle.refunds.length === 0 ? (
              <p className="mt-3 text-xs text-[#3C5750]">No refund records for this order.</p>
            ) : (
              <ul className="mt-3 space-y-2.5 text-xs">
                {bundle.refunds.map((refund) => (
                  <li key={refund.id} className="space-y-1 rounded-lg border border-[#D8E4DE] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#142B26]">
                        {formatRefundReasonLabel(refund.reasonType)}
                      </span>
                      <span className="qc-tabular font-semibold text-[#142B26]">
                        {formatMinorMoney(refund.amountMinor, refund.currency)}
                      </span>
                    </div>
                    <p className="text-[#3C5750]">
                      Status: <span className="font-semibold text-[#142B26]">{refund.status}</span>{' '}
                      · Op v{refund.providerOperationVersion}
                    </p>
                    {refund.providerRefundId ? (
                      <p className="qc-tabular truncate text-[#3C5750]">
                        Stripe refund: {refund.providerRefundId}
                      </p>
                    ) : null}
                    {refund.failureReason ? (
                      <p className="text-[#B42318]">{refund.failureReason}</p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>

      <ConfirmActionDialog
        open={confirmOpen}
        title="Confirm Cash on Delivery order"
        entityLabel={`${order.orderNumber} · ${order.customerName} · ${formatMinorMoney(order.pricing.totalMinor, order.currency)}`}
        consequence="Commits the active inventory reservation into deducted store stock, records Commit ledger movements, and transitions this COD order from Pending to Confirmed."
        confirmLabel="Confirm COD order"
        pending={confirmPending}
        errorMessage={confirmError}
        onCancel={() => {
          if (!confirmPending) {
            setConfirmOpen(false);
          }
        }}
        onConfirm={handleConfirmCod}
      />

      <ConfirmActionDialog
        open={cancelOpen}
        title="Cancel order"
        entityLabel={`${order.orderNumber} · ${order.customerName}`}
        consequence={
          order.paymentMethod === 'stripe' && order.paymentStatus === 'Paid'
            ? 'Returns committed inventory back to store on-hand stock, queues a full Stripe refund (RefundPending -> RefundSubmit), and marks this order Cancelled.'
            : order.reservation.status === 'Committed'
              ? 'Returns committed items back to store on-hand stock with Return ledger entries and marks this order Cancelled.'
              : 'Releases reserved inventory back to available stock, expires pending payment sessions if any, and marks this order Cancelled.'
        }
        confirmLabel="Confirm order cancellation"
        destructive
        requireReason
        reasonLabel="Operational cancellation reason"
        reasonPlaceholder="e.g., Customer called to cancel before dispatch; item out of stock in cold storage"
        pending={cancelPending}
        errorMessage={cancelError}
        onCancel={() => {
          if (!cancelPending) {
            setCancelOpen(false);
          }
        }}
        onConfirm={handleConfirmAdminCancel}
      />

      {activeAssignment ? (
        <ConfirmActionDialog
          open={revokeOpen}
          title="Revoke pre-pickup assignment"
          entityLabel={`${order.orderNumber} · Assignment v${activeAssignment.version}`}
          consequence={
            activeAssignment.courierName
              ? `Cancels ${activeAssignment.courierName}'s active trip assignment, clears their courier lock and assignment room access, and returns ${order.orderNumber} to ReadyForPickup.`
              : `Cancels the open offer broadcast on ${order.orderNumber} so a fresh attempt can be dispatched.`
          }
          confirmLabel="Confirm Revocation"
          destructive
          requireReason
          reasonLabel="Operational revocation reason"
          reasonPlaceholder="e.g., Reassigning to closer available courier before pickup"
          pending={revokePending}
          errorMessage={revokeError}
          onCancel={() => {
            if (!revokePending) {
              setRevokeOpen(false);
            }
          }}
          onConfirm={handleConfirmRevoke}
        />
      ) : null}
    </div>
  );
}
