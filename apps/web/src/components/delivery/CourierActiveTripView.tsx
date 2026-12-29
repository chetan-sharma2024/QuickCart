'use client';

import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  LocateFixed,
  MapPin,
  Navigation,
  PackageCheck,
  Pause,
  Phone,
  Play,
  RefreshCw,
  ShieldAlert,
  Truck,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CourierActiveOrderDto,
  CourierPickupInput,
  CourierStartTripInput,
  OrderCommandResultDto,
  TrackingLatestLocationDto,
} from '@quickcart/contracts';
import { ProductMediaImage } from '@/components/catalog/ProductMediaImage';
import { AssignmentChatPanel } from '@/components/chat/AssignmentChatPanel';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { LiveTrackingMap } from '@/components/maps/LiveTrackingMap';
import { SocketConnectionBanner } from '@/components/orders/SocketConnectionBanner';
import { useSocketContext } from '@/components/providers/SocketProvider';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { createClientIdempotencyKey } from '@/lib/client/checkout-draft';
import {
  formatRelativeAgeLabel,
  shouldEmitClientGpsSample,
  type ClientGeoPoint,
} from '@/lib/client/gps-tracking';
import {
  formatMinorMoney,
  formatOrderStatusLabel,
  formatOrderTimestamp,
  formatPaymentMethodLabel,
} from '@/lib/client/store-format';

interface CourierActiveTripViewProps {
  initialActiveOrder: CourierActiveOrderDto;
  gpsPolicy?: {
    minDistanceMeters: number;
    targetIntervalMs: number;
  };
}

type GpsShareState =
  | 'inactive'
  | 'waiting_room'
  | 'sharing'
  | 'paused'
  | 'permission_denied'
  | 'unavailable'
  | 'background_paused';

export function CourierActiveTripView({
  initialActiveOrder,
  gpsPolicy = { minDistanceMeters: 25, targetIntervalMs: 5000 },
}: CourierActiveTripViewProps) {
  const {
    connectionState,
    recoveryEpoch,
    joinOrderRoom,
    emitDriverLocationUpdate,
    subscribeOrderEvents,
    subscribeAssignmentRevoked,
    subscribeAssignmentAccessRevoked,
    subscribePrincipalReset,
    emitHeartbeat,
  } = useSocketContext();

  const [activeState, setActiveState] = useState<CourierActiveOrderDto>(initialActiveOrder);
  const [revokedNotice, setRevokedNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [commandError, setCommandError] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);
  const [commandNotice, setCommandNotice] = useState<string | null>(null);
  const [commandBusy, setCommandBusy] = useState<'pickup' | 'start' | null>(null);
  const [commandKeys, setCommandKeys] = useState<Record<string, string>>({});

  const [trackingEpochState, setTrackingEpochState] = useState<{
    scopeKey: string;
    epoch: string;
  } | null>(null);
  const [gpsPaused, setGpsPaused] = useState(false);
  const [gpsRuntimeState, setGpsRuntimeState] = useState<
    'ready' | 'permission_denied' | 'background_paused'
  >('ready');
  const [gpsErrorMessage, setGpsErrorMessage] = useState<string | null>(null);
  const [latestCourierPoint, setLatestCourierPoint] = useState<TrackingLatestLocationDto | null>(
    null,
  );
  const [clockMs, setClockMs] = useState<number>(() => Date.now());

  const gpsSequenceRef = useRef<number>(0);
  const lastSentGpsRef = useRef<{ coordinates: ClientGeoPoint; sentAtMs: number } | null>(null);
  const sendingGpsRef = useRef<boolean>(false);

  const resetGpsRuntime = useCallback((): void => {
    setTrackingEpochState(null);
    gpsSequenceRef.current = 0;
    lastSentGpsRef.current = null;
    sendingGpsRef.current = false;
    setLatestCourierPoint(null);
    setGpsErrorMessage(null);
    setGpsRuntimeState('ready');
  }, []);

  const wipePrivateTripState = useCallback(
    (reasonMessage?: string) => {
      resetGpsRuntime();
      setActiveState({
        order: null,
        assignment: null,
        custodyResolutionPending: false,
      });
      setRoomError(null);
      setCommandNotice(null);
      if (reasonMessage) {
        setRevokedNotice(reasonMessage);
      }
      void emitHeartbeat();
    },
    [emitHeartbeat, resetGpsRuntime],
  );

  const reloadActiveOrder = useCallback(
    async (silent = false): Promise<void> => {
      if (!silent) {
        setRefreshing(true);
      }
      setLoadError(null);

      try {
        const res = await apiFetch<CourierActiveOrderDto>('/api/delivery/active-order');
        setActiveState(res.data);
        if (res.data.order || res.data.custodyResolutionPending) {
          setRevokedNotice(null);
        }
        if (res.data.order?.orderStatus !== 'OutForDelivery') {
          resetGpsRuntime();
        }
      } catch (error: unknown) {
        if (!silent) {
          setLoadError(
            error instanceof ApiRequestError
              ? error.message
              : 'Unable to refresh active trip state right now.',
          );
        }
      } finally {
        setRefreshing(false);
      }
    },
    [resetGpsRuntime],
  );

  const orderId = activeState.order?.id ?? null;
  const orderStatus = activeState.order?.orderStatus ?? null;
  const assignmentId = activeState.assignment?.id ?? null;
  const activeEpochScopeKey =
    connectionState === 'connected' && orderId && assignmentId
      ? `${orderId}:${assignmentId}`
      : null;
  const trackingEpoch =
    activeEpochScopeKey && trackingEpochState?.scopeKey === activeEpochScopeKey
      ? trackingEpochState.epoch
      : null;

  // Join scoped assignment room and obtain fresh trackingEpoch
  const refreshRoomEpoch = useCallback(async (): Promise<void> => {
    if (connectionState !== 'connected' || !orderId || !assignmentId) {
      return;
    }
    const scopeKey = `${orderId}:${assignmentId}`;
    const res = await joinOrderRoom({ orderId, assignmentId });
    if (!res.ok) {
      setRoomError(res.errorMessage ?? 'Unable to subscribe to live trip room updates.');
      setTrackingEpochState(null);
    } else {
      setRoomError(null);
      if (res.trackingEpoch) {
        setTrackingEpochState({ scopeKey, epoch: res.trackingEpoch });
        gpsSequenceRef.current = 0;
      }
    }
  }, [assignmentId, connectionState, joinOrderRoom, orderId]);

  useEffect(() => {
    if (connectionState !== 'connected' || !orderId || !assignmentId) {
      return;
    }

    const scopeKey = `${orderId}:${assignmentId}`;
    let cancelled = false;
    void joinOrderRoom({ orderId, assignmentId }).then((res) => {
      if (cancelled) {
        return;
      }
      if (!res.ok) {
        setRoomError(res.errorMessage ?? 'Unable to subscribe to live trip room updates.');
        setTrackingEpochState(null);
      } else {
        setRoomError(null);
        if (res.trackingEpoch) {
          setTrackingEpochState({ scopeKey, epoch: res.trackingEpoch });
          gpsSequenceRef.current = 0;
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, [assignmentId, connectionState, joinOrderRoom, orderId, orderStatus]);

  // Listen for revocation, order transitions, failure/end, and principal reset — stop GPS & wipe PII cleanly
  useEffect(() => {
    const unsubRevoked = subscribeAssignmentRevoked((event) => {
      if (!assignmentId || event.assignmentId === assignmentId) {
        wipePrivateTripState(
          `Your assignment was revoked before pickup: ${event.reason}. Order and customer details have been cleared.`,
        );
      }
    });

    const unsubAccessRevoked = subscribeAssignmentAccessRevoked((event) => {
      if (!assignmentId || !event.assignmentId || event.assignmentId === assignmentId) {
        if (event.reason === 'assignment_failed') {
          resetGpsRuntime();
          setCommandNotice('Delivery failure recorded. GPS tracking stopped immediately.');
          void reloadActiveOrder(true);
        } else if (event.reason === 'assignment_completed') {
          wipePrivateTripState(
            'Delivery completed via OTP handover. Customer details have been cleared and your earned payout is locked.',
          );
        } else {
          wipePrivateTripState(
            'Your assignment access was revoked by an administrator. Order and customer details have been cleared.',
          );
        }
      }
    });

    const unsubOrders = subscribeOrderEvents((event) => {
      if (orderId && event.orderId === orderId) {
        if (
          event.status === 'Cancelled' ||
          event.status === 'ReadyForPickup' ||
          event.status === 'Delivered'
        ) {
          wipePrivateTripState(
            `Order ${activeState.order?.orderNumber ?? ''} transitioned to ${formatOrderStatusLabel(event.status)}. Your active trip lock has ended.`,
          );
        } else if (event.status === 'DeliveryFailed') {
          resetGpsRuntime();
          void reloadActiveOrder(true);
        } else {
          void reloadActiveOrder(true);
        }
      }
    });

    const unsubReset = subscribePrincipalReset(() => {
      wipePrivateTripState();
    });

    return () => {
      unsubRevoked();
      unsubAccessRevoked();
      unsubOrders();
      unsubReset();
    };
  }, [
    activeState.order?.orderNumber,
    assignmentId,
    orderId,
    reloadActiveOrder,
    resetGpsRuntime,
    subscribeAssignmentAccessRevoked,
    subscribeAssignmentRevoked,
    subscribeOrderEvents,
    subscribePrincipalReset,
    wipePrivateTripState,
  ]);

  // Recover authoritative state after Socket reconnect
  useEffect(() => {
    if (recoveryEpoch <= 0) {
      return;
    }
    let cancelled = false;
    void apiFetch<CourierActiveOrderDto>('/api/delivery/active-order')
      .then((res) => {
        if (cancelled) {
          return;
        }
        setActiveState(res.data);
        if (res.data.order || res.data.custodyResolutionPending) {
          setRevokedNotice(null);
        }
        if (res.data.order?.orderStatus !== 'OutForDelivery') {
          resetGpsRuntime();
        }
      })
      .catch(() => {
        // Keep current workspace intact on transient reconnect failure
      });
    return () => {
      cancelled = true;
    };
  }, [recoveryEpoch, resetGpsRuntime]);

  // Periodic ticker for relative last-update display while sharing
  useEffect(() => {
    if (orderStatus !== 'OutForDelivery' || !latestCourierPoint) {
      return;
    }
    const timer = setInterval(() => {
      setClockMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [latestCourierPoint, orderStatus]);

  const hasBrowserGeolocation =
    typeof navigator !== 'undefined' && typeof navigator.geolocation !== 'undefined';

  // Derive foreground GPS status without synchronous setState calls inside effects
  const gpsState: GpsShareState = (() => {
    if (orderStatus !== 'OutForDelivery' || !assignmentId) {
      return 'inactive';
    }
    if (gpsPaused) {
      return 'paused';
    }
    if (!hasBrowserGeolocation) {
      return 'unavailable';
    }
    if (gpsRuntimeState === 'permission_denied') {
      return 'permission_denied';
    }
    if (gpsRuntimeState === 'background_paused') {
      return 'background_paused';
    }
    if (!trackingEpoch || connectionState !== 'connected') {
      return 'waiting_room';
    }
    return 'sharing';
  })();

  // Foreground-only GPS watcher during OutForDelivery
  useEffect(() => {
    if (
      orderStatus !== 'OutForDelivery' ||
      !assignmentId ||
      gpsPaused ||
      !hasBrowserGeolocation ||
      !trackingEpoch ||
      connectionState !== 'connected'
    ) {
      return;
    }

    let cancelled = false;

    const transmitSample = async (position: GeolocationPosition): Promise<void> => {
      if (cancelled || sendingGpsRef.current) {
        return;
      }
      const nowMs = Date.now();
      const lat = Number(position.coords.latitude.toFixed(6));
      const lng = Number(position.coords.longitude.toFixed(6));
      if (lat === 0 && lng === 0) {
        return;
      }

      const shouldSend = shouldEmitClientGpsSample({
        current: { lat, lng },
        lastSent: lastSentGpsRef.current,
        nowMs,
        minDistanceMeters: gpsPolicy.minDistanceMeters,
        targetIntervalMs: gpsPolicy.targetIntervalMs,
      });
      if (!shouldSend) {
        return;
      }

      sendingGpsRef.current = true;
      const nextSequence = gpsSequenceRef.current + 1;
      const capturedAt = new Date(position.timestamp || nowMs).toISOString();
      const accuracyMeters = Number.isFinite(position.coords.accuracy)
        ? Math.max(0, Math.min(5000, Math.round(position.coords.accuracy * 10) / 10))
        : 20;

      try {
        const ack = await emitDriverLocationUpdate({
          assignmentId,
          lat,
          lng,
          accuracyMeters,
          capturedAt,
          sequence: nextSequence,
          streamEpoch: trackingEpoch,
        });
        if (cancelled) {
          return;
        }
        if (ack.ok && ack.data) {
          gpsSequenceRef.current = nextSequence;
          lastSentGpsRef.current = {
            coordinates: { lat, lng },
            sentAtMs: nowMs,
          };
          setGpsErrorMessage(null);
          setLatestCourierPoint({
            lat,
            lng,
            accuracyMeters,
            capturedAt,
            acceptedAt: ack.data.acceptedAt,
            sequence: nextSequence,
          });
          setClockMs(Date.now());
        } else if (ack.code === 'STREAM_EPOCH_INVALID') {
          setGpsErrorMessage('Refreshing tracking stream epoch...');
          void refreshRoomEpoch();
        } else if (ack.code !== 'RATE_LIMITED') {
          setGpsErrorMessage(ack.errorMessage ?? 'Live GPS update rejected by server.');
        }
      } finally {
        sendingGpsRef.current = false;
      }
    };

    const watchId = navigator.geolocation.watchPosition(
      (position) => {
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
          return;
        }
        void transmitSample(position);
      },
      (geoError) => {
        if (cancelled) {
          return;
        }
        if (geoError.code === geoError.PERMISSION_DENIED) {
          setGpsRuntimeState('permission_denied');
          setGpsErrorMessage(
            'Location permission denied. Enable foreground location permission in your browser to share live GPS.',
          );
        } else {
          setGpsErrorMessage(
            'Waiting for an accurate GPS fix. Ensure location services are active in the foreground.',
          );
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 15_000,
      },
    );

    const handleVisibilityChange = (): void => {
      if (document.visibilityState !== 'visible') {
        setGpsRuntimeState('background_paused');
      } else {
        setGpsRuntimeState('ready');
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      navigator.geolocation.clearWatch(watchId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [
    assignmentId,
    connectionState,
    emitDriverLocationUpdate,
    gpsPaused,
    gpsPolicy.minDistanceMeters,
    gpsPolicy.targetIntervalMs,
    hasBrowserGeolocation,
    orderStatus,
    refreshRoomEpoch,
    trackingEpoch,
  ]);

  const handleConfirmPickup = async (): Promise<void> => {
    if (!activeState.assignment || commandBusy) {
      return;
    }
    const assignment = activeState.assignment;
    setCommandBusy('pickup');
    setCommandError(null);
    setCommandNotice(null);

    const slot = `pickup:${assignment.id}:v${assignment.version}`;
    const key = commandKeys[slot] ?? createClientIdempotencyKey();
    if (!commandKeys[slot]) {
      setCommandKeys((prev) => ({ ...prev, [slot]: key }));
    }

    const payload: CourierPickupInput = {
      expectedVersion: assignment.version,
    };

    try {
      const response = await apiFetch<OrderCommandResultDto>(
        `/api/delivery/assignments/${encodeURIComponent(assignment.id)}/pickup`,
        {
          method: 'POST',
          headers: { 'Idempotency-Key': key },
          body: payload,
        },
      );
      await reloadActiveOrder(true);
      setCommandNotice(
        `Physical pickup confirmed for ${response.data.order.orderNumber}. Physical custody is now Held.`,
      );
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setCommandError({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
        await reloadActiveOrder(true);
      } else {
        setCommandError({ message: 'Unable to confirm physical pickup right now.' });
      }
    } finally {
      setCommandBusy(null);
    }
  };

  const handleStartTrip = async (): Promise<void> => {
    if (!activeState.assignment || commandBusy) {
      return;
    }
    const assignment = activeState.assignment;
    setCommandBusy('start');
    setCommandError(null);
    setCommandNotice(null);

    const slot = `start:${assignment.id}:v${assignment.version}`;
    const key = commandKeys[slot] ?? createClientIdempotencyKey();
    if (!commandKeys[slot]) {
      setCommandKeys((prev) => ({ ...prev, [slot]: key }));
    }

    const payload: CourierStartTripInput = {
      expectedVersion: assignment.version,
    };

    try {
      const response = await apiFetch<OrderCommandResultDto>(
        `/api/delivery/assignments/${encodeURIComponent(assignment.id)}/start`,
        {
          method: 'POST',
          headers: { 'Idempotency-Key': key },
          body: payload,
        },
      );
      setGpsPaused(false);
      await reloadActiveOrder(true);
      setCommandNotice(
        `Delivery trip started for ${response.data.order.orderNumber}. Protected handover OTP provisioned and foreground GPS sharing is ready.`,
      );
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setCommandError({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
        await reloadActiveOrder(true);
      } else {
        setCommandError({ message: 'Unable to start delivery trip right now.' });
      }
    } finally {
      setCommandBusy(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-[#3C5750]">Courier Trip · D03</p>
          <h1 className="text-xl font-semibold text-[#142B26]">Active trip workspace</h1>
        </div>
        <button
          type="button"
          disabled={refreshing}
          onClick={() => void reloadActiveOrder(false)}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-4 text-xs font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
        >
          <RefreshCw
            aria-hidden="true"
            className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
          />
          <span>{refreshing ? 'Refreshing...' : 'Refresh trip'}</span>
        </button>
      </div>

      <SocketConnectionBanner onManualRefresh={() => void reloadActiveOrder(false)} />

      {revokedNotice ? (
        <section
          role="alert"
          className="rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] p-5 text-sm text-[#7A1B14]"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
            <div className="space-y-2">
              <h2 className="font-semibold">Assignment access ended</h2>
              <p className="text-xs leading-5">{revokedNotice}</p>
              <div className="pt-1">
                <Link
                  href="/delivery/assignments"
                  className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-xs font-semibold text-white hover:bg-[#054936]"
                >
                  Return to Offer Queue
                </Link>
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {commandNotice ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-4 text-xs font-medium text-[#0E4E31]"
        >
          <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{commandNotice}</p>
        </div>
      ) : null}

      {commandError ? (
        <FormErrorSummary
          title="Trip action failed"
          message={commandError.message}
          correlationId={commandError.correlationId}
        />
      ) : null}

      {loadError ? (
        <div
          role="alert"
          className="rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] p-4 text-xs font-medium text-[#7A1B14]"
        >
          {loadError}
        </div>
      ) : null}

      {roomError ? (
        <div
          role="status"
          className="rounded-xl border border-[#F2D3A4] bg-[#FFFBEB] p-3.5 text-xs text-[#7A4300]"
        >
          {roomError}
        </div>
      ) : null}

      {activeState.custodyResolutionPending && activeState.assignment ? (
        <section
          aria-label="Custody resolution pending"
          className="rounded-xl border border-[#F2D3A4] bg-[#FFFBEB] p-5 text-[#7A4300]"
        >
          <div className="flex items-start gap-3">
            <ShieldAlert aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
            <div className="space-y-2">
              <h2 className="text-base font-semibold">Custody resolution pending</h2>
              <p className="text-xs leading-5">
                Attempt #{activeState.assignment.attemptNumber} is marked{' '}
                <strong>Delivery Failed</strong> while goods custody (
                {activeState.assignment.custodyStatus}) awaits administrator reconciliation.
                Customer address and contact details remain hidden and new offer claims stay locked
                until custody resolves.
              </p>
              {activeState.assignment.failureReason ? (
                <p className="rounded-lg border border-[#F2D3A4] bg-white/75 px-3 py-2 text-xs">
                  Recorded failure reason: <strong>{activeState.assignment.failureReason}</strong>
                </p>
              ) : null}
            </div>
          </div>
        </section>
      ) : !activeState.order || !activeState.assignment ? (
        <section className="rounded-xl border border-[#D8E4DE] bg-white p-6 text-center">
          <Truck aria-hidden="true" className="mx-auto h-8 w-8 text-[#3C5750]" />
          <h2 className="mt-3 text-base font-semibold text-[#142B26]">No active delivery trip</h2>
          <p className="mt-1 text-xs text-[#3C5750]">
            Claim an open offer from the queue to unlock full pickup &amp; customer delivery
            details.
          </p>
          <div className="mt-4">
            <Link
              href="/delivery/assignments"
              className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              Browse Open Offers
            </Link>
          </div>
        </section>
      ) : (
        <div className="space-y-4">
          {/* Assignment summary card */}
          <section className="rounded-xl border border-[#D8E4DE] bg-white p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="qc-tabular font-mono text-lg font-semibold text-[#142B26]">
                    {activeState.order.orderNumber}
                  </span>
                  <span className="inline-flex items-center rounded-md border border-[#B7E4C7] bg-[#ECFDF3] px-2 py-0.5 text-xs font-semibold text-[#0E4E31]">
                    {formatOrderStatusLabel(activeState.order.orderStatus)}
                  </span>
                  <span className="inline-flex items-center rounded-md border border-[#D8E4DE] bg-[#F7FAF8] px-2 py-0.5 text-xs font-medium text-[#142B26]">
                    Custody: {activeState.assignment.custodyStatus}
                  </span>
                </div>
                <p className="qc-tabular text-xs text-[#3C5750]">
                  Attempt #{activeState.assignment.attemptNumber} · Assignment v
                  {activeState.assignment.version} · Claimed{' '}
                  {formatOrderTimestamp(
                    activeState.assignment.acceptedAt,
                    activeState.order.timeZone,
                  )}
                </p>
              </div>

              <div className="text-right">
                <p className="text-xs text-[#3C5750]">Locked payout</p>
                <p className="qc-tabular text-lg font-semibold text-[#075E46]">
                  {formatMinorMoney(
                    activeState.assignment.courierPayoutMinor,
                    activeState.assignment.currency,
                  )}
                </p>
              </div>
            </div>

            {/* Stage 12 Trip Action Bar */}
            <div className="mt-4 flex flex-wrap items-center gap-2.5 border-t border-[#D8E4DE] pt-4">
              {activeState.order.orderStatus === 'Assigned' ? (
                <button
                  type="button"
                  disabled={commandBusy !== null}
                  onClick={() => void handleConfirmPickup()}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
                >
                  <PackageCheck aria-hidden="true" className="h-4 w-4" />
                  <span>
                    {commandBusy === 'pickup' ? 'Confirming Pickup...' : 'Confirm Physical Pickup'}
                  </span>
                </button>
              ) : null}

              {activeState.order.orderStatus === 'PickedUp' ? (
                <button
                  type="button"
                  disabled={commandBusy !== null}
                  onClick={() => void handleStartTrip()}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
                >
                  <Navigation aria-hidden="true" className="h-4 w-4" />
                  <span>
                    {commandBusy === 'start' ? 'Starting Trip...' : 'Start Delivery Trip'}
                  </span>
                </button>
              ) : null}

              {activeState.order.orderStatus === 'OutForDelivery' ? (
                <Link
                  href="/delivery/active/complete"
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
                >
                  <KeyRound aria-hidden="true" className="h-4 w-4" />
                  <span>Complete Delivery &amp; Verify OTP</span>
                </Link>
              ) : null}

              {activeState.order.orderStatus === 'PickedUp' ||
              activeState.order.orderStatus === 'OutForDelivery' ? (
                <Link
                  href="/delivery/active/fail"
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#F3C5C1] bg-white px-4 text-sm font-semibold text-[#B42318] hover:bg-[#FEF3F2]"
                >
                  <AlertTriangle aria-hidden="true" className="h-4 w-4" />
                  <span>Report Delivery Failure</span>
                </Link>
              ) : null}
            </div>
          </section>

          {/* Foreground GPS Sharing Card while OutForDelivery */}
          {activeState.order.orderStatus === 'OutForDelivery' ? (
            <section
              aria-label="Foreground GPS telemetry"
              className="space-y-3 rounded-xl border border-[#D8E4DE] bg-white p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <LocateFixed aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                    <h2 className="text-base font-semibold text-[#142B26]">
                      Foreground GPS sharing
                    </h2>
                  </div>
                  <p className="text-xs text-[#3C5750]">
                    {gpsState === 'sharing'
                      ? 'Active in browser foreground — transmitting validated coordinates to authorized tracking viewers.'
                      : gpsState === 'paused'
                        ? 'GPS sharing manually paused by courier.'
                        : gpsState === 'permission_denied'
                          ? 'Location permission denied by browser.'
                          : gpsState === 'background_paused'
                            ? 'Paused automatically while tab is backgrounded.'
                            : gpsState === 'waiting_room'
                              ? 'Connecting to trip stream epoch...'
                              : 'Geolocation unavailable on this device.'}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setGpsPaused((prev) => !prev)}
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3.5 text-xs font-semibold ${
                    gpsPaused
                      ? 'border-[#075E46] bg-[#075E46] text-white'
                      : 'border-[#D8E4DE] bg-[#F7FAF8] text-[#142B26] hover:border-[#075E46]'
                  }`}
                >
                  {gpsPaused ? (
                    <>
                      <Play aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>Resume GPS</span>
                    </>
                  ) : (
                    <>
                      <Pause aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>Pause GPS</span>
                    </>
                  )}
                </button>
              </div>

              {gpsErrorMessage ? (
                <div
                  role="status"
                  className="rounded-lg border border-[#F2D3A4] bg-[#FFFBEB] px-3 py-2 text-xs text-[#7A4300]"
                >
                  {gpsErrorMessage}
                </div>
              ) : null}

              {latestCourierPoint ? (
                <p className="qc-tabular text-xs font-medium text-[#075E46]">
                  Last accepted sample: Seq #{latestCourierPoint.sequence} · Accuracy ±
                  {Math.round(latestCourierPoint.accuracyMeters)}m ·{' '}
                  {formatRelativeAgeLabel(latestCourierPoint.acceptedAt, clockMs)}
                </p>
              ) : (
                <p className="text-xs text-[#3C5750]">
                  Awaiting first foreground GPS coordinate fix...
                </p>
              )}

              <LiveTrackingMap
                destination={activeState.order.deliveryLocation}
                latestLocation={latestCourierPoint}
                heightClassName="h-64 sm:h-72"
                title="Courier route map"
              />
            </section>
          ) : null}

          {/* Authorized Customer Delivery Address & Contact */}
          <section className="rounded-xl border border-[#D8E4DE] bg-white p-4 sm:p-5">
            <div className="flex items-center gap-2 border-b border-[#D8E4DE] pb-3">
              <MapPin aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
              <h2 className="text-base font-semibold text-[#142B26]">Customer drop-off details</h2>
            </div>

            <div className="mt-3 space-y-1.5 text-sm text-[#142B26]">
              <p className="font-semibold">{activeState.order.customerName}</p>
              <p className="qc-tabular flex items-center gap-1.5 text-xs font-medium text-[#075E46]">
                <Phone aria-hidden="true" className="h-3.5 w-3.5" />
                <span>{activeState.order.contactPhone}</span>
              </p>
              <p className="pt-1">
                {activeState.order.deliveryAddress.line1}
                {activeState.order.deliveryAddress.line2
                  ? `, ${activeState.order.deliveryAddress.line2}`
                  : ''}
              </p>
              {activeState.order.deliveryAddress.landmark ? (
                <p className="text-xs text-[#3C5750]">
                  Landmark: {activeState.order.deliveryAddress.landmark}
                </p>
              ) : null}
              <p className="qc-tabular text-xs text-[#3C5750]">
                {activeState.order.deliveryAddress.city}, {activeState.order.deliveryAddress.state}{' '}
                {activeState.order.deliveryAddress.postalCode}
              </p>
              {activeState.order.deliveryAddress.deliveryInstructions ? (
                <p className="rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3 py-2 text-xs text-[#142B26]">
                  Note: {activeState.order.deliveryAddress.deliveryInstructions}
                </p>
              ) : null}
            </div>
          </section>

          {/* Packing list & payment summary */}
          <section className="rounded-xl border border-[#D8E4DE] bg-white p-4 sm:p-5">
            <div className="flex items-center justify-between border-b border-[#D8E4DE] pb-3">
              <div className="flex items-center gap-2">
                <PackageCheck aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                <h2 className="text-base font-semibold text-[#142B26]">
                  Items in custody ({activeState.order.items.length})
                </h2>
              </div>
              <span className="text-xs font-medium text-[#3C5750]">
                {formatPaymentMethodLabel(activeState.order.paymentMethod)} ·{' '}
                {formatMinorMoney(activeState.order.pricing.totalMinor, activeState.order.currency)}
              </span>
            </div>

            <ul className="divide-y divide-[#D8E4DE]/70">
              {activeState.order.items.map((item) => (
                <li key={item.productId} className="flex items-center gap-3 py-3">
                  <div className="w-12 shrink-0">
                    <ProductMediaImage src={item.imageUrl} alt={item.name} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-[#142B26]">{item.name}</p>
                    <p className="qc-tabular text-xs text-[#3C5750]">
                      Qty {item.quantity} · {item.unit}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          {/* Stage 13 Assignment-Scoped Courier-Customer Real-Time Chat */}
          {activeState.order.orderStatus === 'Assigned' ||
          activeState.order.orderStatus === 'PickedUp' ||
          activeState.order.orderStatus === 'OutForDelivery' ? (
            <AssignmentChatPanel
              key={activeState.assignment.id}
              assignmentId={activeState.assignment.id}
              orderId={activeState.order.id}
              role="delivery"
              autoJoinRoom={false}
              onAccessLost={(reason) => {
                wipePrivateTripState(reason);
              }}
            />
          ) : null}

          {/* Handover OTP verification guidance / D04 link */}
          <section className="rounded-xl border border-[#D8E4DE] bg-[#F7FAF8] p-4 text-xs text-[#3C5750]">
            <p className="font-semibold text-[#142B26]">
              Handover OTP verification &amp; delivery completion
            </p>
            <p className="mt-1 leading-5">
              {activeState.order.orderStatus === 'OutForDelivery'
                ? 'At the customer doorstep, collect the 6-digit Delivery OTP from the customer (and exact cash if Cash on Delivery) on the completion screen to finish this trip.'
                : 'A protected 6-digit handover OTP is generated automatically as soon as you start the delivery trip.'}
            </p>
            {activeState.order.orderStatus === 'OutForDelivery' ? (
              <div className="mt-3">
                <Link
                  href="/delivery/active/complete"
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-xs font-semibold text-white hover:bg-[#054936]"
                >
                  <KeyRound aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>Open Handover &amp; OTP Verification (D04)</span>
                </Link>
              </div>
            ) : null}
          </section>
        </div>
      )}
    </div>
  );
}
