'use client';

import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  LocateFixed,
  MapPin,
  MessageSquare,
  Radio,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CustomerOtpDto,
  RegenerateOtpResultDto,
  TrackingConnectionState,
  TrackingDto,
  UserRole,
} from '@quickcart/contracts';
import { ConfirmActionDialog } from '@/components/identity/ConfirmActionDialog';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { LiveTrackingMap } from '@/components/maps/LiveTrackingMap';
import { SocketConnectionBanner } from '@/components/orders/SocketConnectionBanner';
import { useSocketContext } from '@/components/providers/SocketProvider';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { createClientIdempotencyKey } from '@/lib/client/checkout-draft';
import { formatRelativeAgeLabel } from '@/lib/client/gps-tracking';
import { formatOrderStatusLabel, formatOrderTimestamp } from '@/lib/client/store-format';

interface OrderLiveTrackingViewProps {
  initialTracking: TrackingDto;
  viewerRole?: UserRole;
}

interface CustomerOtpViewState {
  loading: boolean;
  otp: CustomerOtpDto | null;
  errorCode: string | null;
  errorMessage: string | null;
  cooldownUntilMs: number | null;
}

const INITIAL_OTP_VIEW_STATE: CustomerOtpViewState = {
  loading: false,
  otp: null,
  errorCode: null,
  errorMessage: null,
  cooldownUntilMs: null,
};

function formatCountdownMmSs(remainingSeconds: number): string {
  const safe = Math.max(0, Math.floor(remainingSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function getConnectionBadgeMeta(state: TrackingConnectionState): {
  label: string;
  className: string;
  description: string;
} {
  switch (state) {
    case 'active':
      return {
        label: 'Live',
        className: 'border-[#A6D8C5] bg-[#EBF5F0] text-[#075E46]',
        description: 'Receiving validated foreground courier GPS updates in real time.',
      };
    case 'stale':
      return {
        label: 'Signal stale',
        className: 'border-[#F2D3A4] bg-[#FFFBEB] text-[#7A4300]',
        description:
          'No fresh GPS location sample arrived within the store staleness window. Displaying the last known coordinates.',
      };
    case 'inactive':
      return {
        label: 'Awaiting trip start',
        className: 'border-[#D8E4DE] bg-[#F7FAF8] text-[#3C5750]',
        description: 'Courier GPS broadcasting starts once the courier begins the delivery trip.',
      };
    case 'ended':
      return {
        label: 'Tracking ended',
        className: 'border-[#F3C5C1] bg-[#FEF3F2] text-[#7A1B14]',
        description:
          'Live GPS tracking has stopped and courier location data is cleared for this attempt.',
      };
  }
}

export function OrderLiveTrackingView({ initialTracking, viewerRole }: OrderLiveTrackingViewProps) {
  const {
    connectionState: socketConnectionState,
    recoveryEpoch,
    subscribeTracking,
    subscribeCourierLocationUpdated,
    subscribeTrackingStale,
    subscribeOrderEvents,
    subscribeAssignmentAccessRevoked,
    subscribePrincipalReset,
  } = useSocketContext();

  const isCustomerViewer = viewerRole === 'customer';

  const [tracking, setTracking] = useState<TrackingDto>(initialTracking);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);
  const [subscriptionError, setSubscriptionError] = useState<string | null>(null);
  const [clockMs, setClockMs] = useState<number>(() => Date.now());
  const [serverClockOffsetMs, setServerClockOffsetMs] = useState<number>(0);

  // In-memory-only customer handover OTP state (never persisted to browser storage or URL).
  const [otpView, setOtpView] = useState<CustomerOtpViewState>(INITIAL_OTP_VIEW_STATE);
  const [otpRevealed, setOtpRevealed] = useState(false);
  const [regenerateDialogOpen, setRegenerateDialogOpen] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [regenerateError, setRegenerateError] = useState<string | null>(null);
  const [regenerateNotice, setRegenerateNotice] = useState<string | null>(null);
  const [regenerateIdempotencyKey, setRegenerateIdempotencyKey] = useState<string>(() =>
    createClientIdempotencyKey(),
  );

  const reconcilePendingRef = useRef<boolean>(false);
  const otpRequestSeqRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const orderStatusRef = useRef(tracking.orderStatus);

  useEffect(() => {
    orderStatusRef.current = tracking.orderStatus;
  }, [tracking.orderStatus]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      otpRequestSeqRef.current += 1;
      setOtpView(INITIAL_OTP_VIEW_STATE);
      setOtpRevealed(false);
    };
  }, []);

  const clearInMemoryOtp = useCallback((): void => {
    otpRequestSeqRef.current += 1;
    setOtpView(INITIAL_OTP_VIEW_STATE);
    setOtpRevealed(false);
    setRegenerateDialogOpen(false);
    setRegenerateError(null);
  }, []);

  const fetchCustomerOtp = useCallback(async (): Promise<void> => {
    if (!isCustomerViewer || orderStatusRef.current !== 'OutForDelivery') {
      clearInMemoryOtp();
      return;
    }

    const seq = ++otpRequestSeqRef.current;
    setOtpView((prev) => ({
      ...prev,
      loading: true,
      errorCode: null,
      errorMessage: null,
    }));

    try {
      const res = await apiFetch<CustomerOtpDto>(
        `/api/orders/${encodeURIComponent(tracking.orderId)}/otp`,
      );
      if (!isMountedRef.current || seq !== otpRequestSeqRef.current) {
        return;
      }
      if (orderStatusRef.current !== 'OutForDelivery') {
        clearInMemoryOtp();
        return;
      }

      const nowMs = Date.now();
      const alignedServerMs = res.serverTimeMs ?? nowMs;
      if (res.serverTimeMs !== undefined) {
        setServerClockOffsetMs(res.serverTimeMs - nowMs);
      }
      setClockMs(nowMs);

      const cooldownUntilMs =
        typeof res.data.retryAfterSeconds === 'number' && res.data.retryAfterSeconds > 0
          ? alignedServerMs + res.data.retryAfterSeconds * 1000
          : null;

      setOtpView({
        loading: false,
        otp: res.data,
        errorCode: null,
        errorMessage: null,
        cooldownUntilMs,
      });
    } catch (error: unknown) {
      if (!isMountedRef.current || seq !== otpRequestSeqRef.current) {
        return;
      }
      if (orderStatusRef.current !== 'OutForDelivery') {
        clearInMemoryOtp();
        return;
      }
      if (error instanceof ApiRequestError) {
        const nowMs = Date.now();
        const alignedServerMs = error.serverTimeMs ?? nowMs;
        if (error.serverTimeMs !== undefined) {
          setServerClockOffsetMs(error.serverTimeMs - nowMs);
        }
        setClockMs(nowMs);
        const cooldownUntilMs =
          typeof error.retryAfterSeconds === 'number' && error.retryAfterSeconds > 0
            ? alignedServerMs + error.retryAfterSeconds * 1000
            : null;
        setOtpView((prev) => ({
          loading: false,
          otp: null,
          errorCode: error.code,
          errorMessage: error.message,
          cooldownUntilMs: cooldownUntilMs ?? prev.cooldownUntilMs,
        }));
      } else {
        setOtpView({
          loading: false,
          otp: null,
          errorCode: 'OTP_LOAD_FAILED',
          errorMessage: 'Unable to load your handover OTP right now. Refresh status to retry.',
          cooldownUntilMs: null,
        });
      }
    }
  }, [clearInMemoryOtp, isCustomerViewer, tracking.orderId]);

  const fetchLatestTracking = useCallback(
    async (silent = false): Promise<TrackingDto | null> => {
      if (!silent) {
        setRefreshing(true);
        setRefreshError(null);
      }
      try {
        const res = await apiFetch<TrackingDto>(
          `/api/orders/${encodeURIComponent(tracking.orderId)}/tracking`,
        );
        orderStatusRef.current = res.data.orderStatus;
        setTracking(res.data);
        setClockMs(Date.now());
        if (res.data.connectionState === 'ended') {
          setSubscriptionError(null);
        }
        if (res.data.orderStatus !== 'OutForDelivery') {
          clearInMemoryOtp();
        } else if (isCustomerViewer) {
          void fetchCustomerOtp();
        }
        return res.data;
      } catch (error: unknown) {
        if (!silent) {
          if (error instanceof ApiRequestError) {
            setRefreshError({
              message: error.message,
              ...(error.correlationId ? { correlationId: error.correlationId } : {}),
            });
          } else {
            setRefreshError({
              message: 'Unable to refresh live tracking status right now.',
            });
          }
        }
        return null;
      } finally {
        if (!silent) {
          setRefreshing(false);
        }
      }
    },
    [clearInMemoryOtp, fetchCustomerOtp, isCustomerViewer, tracking.orderId],
  );

  // Subscribe to tracking:{assignmentId} room when socket is connected and tracking hasn't ended
  useEffect(() => {
    if (
      socketConnectionState !== 'connected' ||
      !tracking.assignmentId ||
      tracking.connectionState === 'ended'
    ) {
      return;
    }

    let cancelled = false;
    void subscribeTracking({
      orderId: tracking.orderId,
      assignmentId: tracking.assignmentId,
    }).then((res) => {
      if (cancelled) {
        return;
      }
      if (!res.ok) {
        setSubscriptionError(res.errorMessage ?? 'Unable to subscribe to live GPS updates.');
      } else {
        setSubscriptionError(null);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    socketConnectionState,
    subscribeTracking,
    tracking.assignmentId,
    tracking.connectionState,
    tracking.orderId,
  ]);

  // Listen to live courier coordinates, staleness transitions, and order lifecycle transitions
  useEffect(() => {
    const unsubLocation = subscribeCourierLocationUpdated((event) => {
      setTracking((prev) => {
        if (
          !prev.assignmentId ||
          event.assignmentId !== prev.assignmentId ||
          prev.connectionState === 'ended'
        ) {
          return prev;
        }
        if (prev.latestLocation && event.sequence < prev.latestLocation.sequence) {
          return prev;
        }
        return {
          ...prev,
          connectionState: 'active',
          stale: false,
          updatedAt: event.acceptedAt,
          latestLocation: {
            lat: event.lat,
            lng: event.lng,
            accuracyMeters: event.accuracyMeters,
            capturedAt: event.capturedAt,
            acceptedAt: event.acceptedAt,
            sequence: event.sequence,
          },
        };
      });
      setClockMs(Date.now());
    });

    const unsubStale = subscribeTrackingStale((event) => {
      setTracking((prev) => {
        if (!prev.assignmentId || event.assignmentId !== prev.assignmentId) {
          return prev;
        }
        const ended = event.status === 'ended';
        return {
          ...prev,
          connectionState: event.status,
          stale: event.status === 'stale',
          updatedAt: new Date().toISOString(),
          latestLocation: ended ? null : prev.latestLocation,
        };
      });
      setClockMs(Date.now());
    });

    const unsubOrders = subscribeOrderEvents((event) => {
      if (event.orderId !== tracking.orderId) {
        return;
      }
      if (event.version < tracking.orderVersion) {
        return;
      }
      if (event.status !== 'OutForDelivery') {
        orderStatusRef.current = event.status;
        clearInMemoryOtp();
      }
      if (reconcilePendingRef.current) {
        return;
      }
      reconcilePendingRef.current = true;
      void fetchLatestTracking(true).finally(() => {
        reconcilePendingRef.current = false;
      });
    });

    const unsubAccessRevoked = subscribeAssignmentAccessRevoked((event) => {
      if (event.orderId === tracking.orderId || event.reason === 'assignment_completed') {
        clearInMemoryOtp();
        void fetchLatestTracking(true);
      }
    });

    const unsubPrincipalReset = subscribePrincipalReset(() => {
      clearInMemoryOtp();
    });

    return () => {
      unsubLocation();
      unsubStale();
      unsubOrders();
      unsubAccessRevoked();
      unsubPrincipalReset();
    };
  }, [
    clearInMemoryOtp,
    fetchLatestTracking,
    subscribeAssignmentAccessRevoked,
    subscribeCourierLocationUpdated,
    subscribeOrderEvents,
    subscribePrincipalReset,
    subscribeTrackingStale,
    tracking.orderId,
    tracking.orderVersion,
  ]);

  // Auto-load protected customer OTP whenever order enters OutForDelivery; wipe otherwise.
  useEffect(() => {
    if (!isCustomerViewer || tracking.orderStatus !== 'OutForDelivery') {
      clearInMemoryOtp();
      return;
    }
    void fetchCustomerOtp();
  }, [clearInMemoryOtp, fetchCustomerOtp, isCustomerViewer, tracking.orderStatus]);

  // Reconcile full tracking & customer OTP state over REST after socket reconnection
  useEffect(() => {
    if (recoveryEpoch <= 0) {
      return;
    }
    let cancelled = false;
    void apiFetch<TrackingDto>(`/api/orders/${encodeURIComponent(tracking.orderId)}/tracking`)
      .then((res) => {
        if (cancelled) {
          return;
        }
        orderStatusRef.current = res.data.orderStatus;
        setTracking(res.data);
        setClockMs(Date.now());
        if (res.data.connectionState === 'ended') {
          setSubscriptionError(null);
        }
        if (res.data.orderStatus !== 'OutForDelivery') {
          clearInMemoryOtp();
        } else if (isCustomerViewer) {
          void fetchCustomerOtp();
        }
      })
      .catch(() => {
        // Keep current view intact on transient reconnect failure
      });
    return () => {
      cancelled = true;
    };
  }, [clearInMemoryOtp, fetchCustomerOtp, isCustomerViewer, recoveryEpoch, tracking.orderId]);

  const hasActiveOtpTimer =
    isCustomerViewer &&
    tracking.orderStatus === 'OutForDelivery' &&
    Boolean(otpView.otp?.expiresAt || otpView.cooldownUntilMs);

  // Keep relative freshness label & OTP expiry/cooldown countdowns ticking every second when active
  useEffect(() => {
    const needsLocationTick =
      Boolean(tracking.latestLocation) && tracking.connectionState !== 'ended';
    if (!needsLocationTick && !hasActiveOtpTimer) {
      return;
    }
    const timer = setInterval(() => {
      setClockMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [hasActiveOtpTimer, tracking.connectionState, tracking.latestLocation]);

  const handleOpenRegenerateDialog = (): void => {
    setRegenerateError(null);
    setRegenerateNotice(null);
    setRegenerateIdempotencyKey(createClientIdempotencyKey());
    setRegenerateDialogOpen(true);
  };

  const handleConfirmRegenerateOtp = async (): Promise<void> => {
    if (regenerating || !isCustomerViewer || orderStatusRef.current !== 'OutForDelivery') {
      return;
    }
    setRegenerating(true);
    setRegenerateError(null);
    setRegenerateNotice(null);

    // Wipe previous visible OTP digits immediately before calling regeneration.
    otpRequestSeqRef.current += 1;
    setOtpRevealed(false);
    setOtpView((prev) => ({
      ...prev,
      otp: prev.otp ? { ...prev.otp, code: '••••••' } : null,
    }));

    try {
      const payload =
        otpView.otp?.codeVersion !== undefined
          ? { expectedCodeVersion: otpView.otp.codeVersion }
          : {};
      const res = await apiFetch<RegenerateOtpResultDto>(
        `/api/orders/${encodeURIComponent(tracking.orderId)}/otp/regenerate`,
        {
          method: 'POST',
          headers: { 'Idempotency-Key': regenerateIdempotencyKey },
          body: payload,
        },
      );

      const nowMs = Date.now();
      const alignedServerMs = res.serverTimeMs ?? nowMs;
      if (res.serverTimeMs !== undefined) {
        setServerClockOffsetMs(res.serverTimeMs - nowMs);
      }
      setClockMs(nowMs);
      setOtpView({
        loading: true,
        otp: null,
        errorCode: null,
        errorMessage: null,
        cooldownUntilMs:
          res.data.retryAfterSeconds > 0
            ? alignedServerMs + res.data.retryAfterSeconds * 1000
            : null,
      });
      setRegenerateDialogOpen(false);
      setRegenerateNotice(
        `Generated handover code v${res.data.codeVersion}. Previous codes are now invalid.`,
      );
      await fetchCustomerOtp();
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        const nowMs = Date.now();
        const alignedServerMs = error.serverTimeMs ?? nowMs;
        if (error.serverTimeMs !== undefined) {
          setServerClockOffsetMs(error.serverTimeMs - nowMs);
        }
        setClockMs(nowMs);
        if (error.retryAfterSeconds !== undefined && error.retryAfterSeconds > 0) {
          setOtpView((prev) => ({
            ...prev,
            cooldownUntilMs: alignedServerMs + error.retryAfterSeconds! * 1000,
          }));
        }
        if (error.code === 'VERSION_CONFLICT') {
          setRegenerateDialogOpen(false);
          await fetchCustomerOtp();
        }
        setRegenerateError(error.message);
      } else {
        setRegenerateError('Unable to generate a new handover OTP right now.');
      }
    } finally {
      setRegenerating(false);
    }
  };

  const serverAlignedNowMs = clockMs + serverClockOffsetMs;
  const otpExpiresRemainingSeconds = otpView.otp?.expiresAt
    ? Math.max(0, Math.ceil((Date.parse(otpView.otp.expiresAt) - serverAlignedNowMs) / 1000))
    : 0;
  const otpCooldownRemainingSeconds = otpView.cooldownUntilMs
    ? Math.max(0, Math.ceil((otpView.cooldownUntilMs - serverAlignedNowMs) / 1000))
    : 0;
  const isLocalExpired = Boolean(otpView.otp && otpExpiresRemainingSeconds <= 0);

  const badge = getConnectionBadgeMeta(tracking.connectionState);
  const showCourierMarker = tracking.connectionState !== 'ended';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#3C5750]">
            <span>Live Delivery Tracking · C11</span>
            <span>·</span>
            <span className="font-semibold text-[#142B26]">
              {formatOrderStatusLabel(tracking.orderStatus)}
            </span>
            <span>·</span>
            <span className="qc-tabular">Order v{tracking.orderVersion}</span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="qc-tabular text-2xl font-semibold tracking-tight text-[#142B26]">
              {tracking.orderNumber}
            </h1>
            <span
              data-testid="tracking-connection-badge"
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold ${badge.className}`}
            >
              <Radio aria-hidden="true" className="h-3.5 w-3.5" />
              <span>{badge.label}</span>
            </span>
          </div>
          <p className="text-sm text-[#3C5750]">{badge.description}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/orders/${encodeURIComponent(tracking.orderId)}`}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            <span>Order receipt</span>
          </Link>
          <Link
            href={`/orders/${encodeURIComponent(tracking.orderId)}/chat`}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
          >
            <MessageSquare aria-hidden="true" className="h-4 w-4" />
            <span>Courier chat</span>
          </Link>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void fetchLatestTracking(false)}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`}
            />
            <span>{refreshing ? 'Refreshing...' : 'Refresh status'}</span>
          </button>
        </div>
      </div>

      <SocketConnectionBanner onManualRefresh={() => void fetchLatestTracking(false)} />

      {refreshError ? (
        <FormErrorSummary
          title="Unable to refresh live tracking"
          message={refreshError.message}
          correlationId={refreshError.correlationId}
        />
      ) : null}

      {subscriptionError && tracking.connectionState !== 'ended' ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-[#F2D3A4] bg-[#FFFBEB] p-3.5 text-xs text-[#7A4300]"
        >
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{subscriptionError}</p>
        </div>
      ) : null}

      {tracking.connectionState === 'stale' ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-[#F2D3A4] bg-[#FFFBEB] p-4 text-sm text-[#7A4300]"
        >
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
          <div className="space-y-0.5">
            <p className="font-semibold">Courier location signal is temporarily stale</p>
            <p className="text-xs">
              Updates exceed the store&apos;s {tracking.staleAfterSeconds}-second staleness
              threshold. The map shows the last accepted courier position while awaiting a new
              foreground fix.
            </p>
          </div>
        </div>
      ) : null}

      {tracking.connectionState === 'ended' ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] p-4 text-sm text-[#7A1B14]"
        >
          <ShieldAlert aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
          <div className="space-y-0.5">
            <p className="font-semibold">
              {tracking.orderStatus === 'DeliveryFailed'
                ? 'Delivery failed · Live tracking ended'
                : tracking.orderStatus === 'Delivered'
                  ? 'Order delivered · Live tracking ended'
                  : 'Tracking session closed'}
            </p>
            <p className="text-xs">
              {tracking.orderStatus === 'DeliveryFailed'
                ? 'Courier GPS sharing stopped immediately when delivery failure was recorded, and goods custody is pending store review.'
                : 'No active courier coordinates are broadcast once a trip ends.'}
            </p>
          </div>
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        {/* Live Map Panel */}
        <section
          aria-label="Live delivery map"
          className="rounded-xl border border-[#D8E4DE] bg-white p-4 sm:p-5"
        >
          <LiveTrackingMap
            destination={tracking.destination}
            latestLocation={tracking.latestLocation}
            showCourierMarker={showCourierMarker}
            heightClassName="h-80 sm:h-[420px]"
            title={`Live delivery tracking map for ${tracking.orderNumber}`}
          />
        </section>

        {/* Textual Telemetry & Status Fallback Panel */}
        <aside className="space-y-4">
          <section className="rounded-xl border border-[#D8E4DE] bg-white p-5">
            <div className="flex items-center gap-2 border-b border-[#D8E4DE] pb-3">
              <LocateFixed aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
              <h2 className="text-base font-semibold text-[#142B26]">Telemetry summary</h2>
            </div>

            <dl className="mt-3 space-y-2.5 text-sm">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#3C5750]">Order status</dt>
                <dd className="font-semibold text-[#142B26]">
                  {formatOrderStatusLabel(tracking.orderStatus)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#3C5750]">Stream state</dt>
                <dd className="font-semibold text-[#142B26]">{badge.label}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#3C5750]">Stale threshold</dt>
                <dd className="qc-tabular font-medium text-[#142B26]">
                  {tracking.staleAfterSeconds} seconds
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#3C5750]">Last state update</dt>
                <dd className="qc-tabular text-xs font-medium text-[#142B26]">
                  {formatOrderTimestamp(tracking.updatedAt)}
                </dd>
              </div>
            </dl>
          </section>

          <section className="rounded-xl border border-[#D8E4DE] bg-white p-5">
            <div className="flex items-center gap-2 border-b border-[#D8E4DE] pb-3">
              <Clock aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
              <h2 className="text-base font-semibold text-[#142B26]">Last courier fix</h2>
            </div>

            {showCourierMarker && tracking.latestLocation ? (
              <dl className="mt-3 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#3C5750]">Last GPS update</dt>
                  <dd className="qc-tabular font-semibold text-[#075E46]">
                    {formatRelativeAgeLabel(tracking.latestLocation.acceptedAt, clockMs)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#3C5750]">Accepted at</dt>
                  <dd className="qc-tabular font-medium text-[#142B26]">
                    {formatOrderTimestamp(tracking.latestLocation.acceptedAt)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#3C5750]">Coordinates</dt>
                  <dd className="qc-tabular font-mono font-medium text-[#142B26]">
                    {tracking.latestLocation.lat.toFixed(5)},{' '}
                    {tracking.latestLocation.lng.toFixed(5)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#3C5750]">Reported accuracy</dt>
                  <dd className="qc-tabular font-medium text-[#142B26]">
                    ±{Math.round(tracking.latestLocation.accuracyMeters)} m
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#3C5750]">Sequence</dt>
                  <dd className="qc-tabular font-mono font-medium text-[#142B26]">
                    #{tracking.latestLocation.sequence}
                  </dd>
                </div>
              </dl>
            ) : (
              <p className="mt-3 text-xs leading-5 text-[#3C5750]">
                {tracking.connectionState === 'ended'
                  ? 'Live courier coordinates have been cleared because tracking is closed.'
                  : 'No courier GPS fix has arrived yet. Coordinates appear as soon as the courier starts the trip.'}
              </p>
            )}
          </section>

          {/* Customer-only Handover Delivery OTP Card (C11) */}
          {isCustomerViewer && tracking.orderStatus === 'OutForDelivery' ? (
            <section
              aria-label="Delivery handover OTP"
              data-testid="customer-delivery-otp-card"
              className="rounded-xl border border-[#D8E4DE] bg-white p-5"
            >
              <div className="flex items-start justify-between gap-2 border-b border-[#D8E4DE] pb-3">
                <div className="flex items-center gap-2">
                  <KeyRound aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                  <h2 className="text-base font-semibold text-[#142B26]">Delivery OTP</h2>
                </div>
                {otpView.otp ? (
                  <span className="qc-tabular text-xs font-medium text-[#3C5750]">
                    Code v{otpView.otp.codeVersion}
                  </span>
                ) : null}
              </div>

              <div className="mt-3 space-y-3">
                <p className="text-xs leading-5 text-[#3C5750]">
                  Share this 6-digit code only in person during physical handover. Never share your
                  OTP over chat or phone before the courier arrives.
                </p>

                {regenerateNotice ? (
                  <div
                    role="status"
                    className="rounded-lg border border-[#B7E4C7] bg-[#ECFDF3] px-3 py-2 text-xs font-medium text-[#0E4E31]"
                  >
                    {regenerateNotice}
                  </div>
                ) : null}

                {regenerateError ? (
                  <p
                    role="alert"
                    className="rounded-lg border border-[#F3C5C1] bg-[#FEF3F2] px-3 py-2 text-xs font-medium text-[#7A1B14]"
                  >
                    {regenerateError}
                  </p>
                ) : null}

                {otpView.loading && !otpView.otp ? (
                  <div className="rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-4 py-4 text-xs font-medium text-[#3C5750]">
                    Loading protected handover code...
                  </div>
                ) : otpView.errorCode ? (
                  <div
                    role="alert"
                    className="space-y-2 rounded-lg border border-[#F3C5C1] bg-[#FEF3F2] p-3.5 text-xs text-[#7A1B14]"
                  >
                    <p className="font-semibold">
                      {otpView.errorCode === 'OTP_EXPIRED'
                        ? 'Delivery OTP expired'
                        : otpView.errorCode === 'OTP_ATTEMPTS_LIMITED'
                          ? 'Verification attempt limit reached'
                          : otpView.errorCode === 'OTP_REGENERATION_LIMIT_REACHED'
                            ? 'Maximum code regenerations reached'
                            : 'Delivery OTP unavailable'}
                    </p>
                    <p className="leading-5">{otpView.errorMessage}</p>
                    {otpView.errorCode === 'OTP_EXPIRED' ||
                    otpView.errorCode === 'OTP_ATTEMPTS_LIMITED' ? (
                      <button
                        type="button"
                        disabled={regenerating || otpCooldownRemainingSeconds > 0}
                        onClick={handleOpenRegenerateDialog}
                        className="mt-1 inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-[#075E46] px-4 text-xs font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
                      >
                        {otpCooldownRemainingSeconds > 0
                          ? `Regenerate available in ${formatCountdownMmSs(otpCooldownRemainingSeconds)}`
                          : 'Regenerate OTP'}
                      </button>
                    ) : null}
                  </div>
                ) : otpView.otp ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#A6D8C5] bg-[#EBF5F0]/70 px-4 py-3">
                      <span
                        data-testid="customer-otp-code-value"
                        className="qc-tabular font-mono text-2xl font-bold tracking-[0.22em] text-[#142B26]"
                      >
                        {isLocalExpired ? 'Expired' : otpRevealed ? otpView.otp.code : '••••••'}
                      </span>
                      <button
                        type="button"
                        aria-pressed={otpRevealed}
                        onClick={() => setOtpRevealed((prev) => !prev)}
                        className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg border border-[#075E46] bg-white px-3.5 text-xs font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
                      >
                        {otpRevealed ? (
                          <>
                            <EyeOff aria-hidden="true" className="h-3.5 w-3.5" />
                            <span>Hide code</span>
                          </>
                        ) : (
                          <>
                            <Eye aria-hidden="true" className="h-3.5 w-3.5" />
                            <span>Show code</span>
                          </>
                        )}
                      </button>
                    </div>

                    <div className="flex items-center justify-between text-xs text-[#3C5750]">
                      <span>{isLocalExpired ? 'Code status' : 'Expires in'}</span>
                      <span
                        className={`qc-tabular font-semibold ${
                          isLocalExpired ? 'text-[#B42318]' : 'text-[#142B26]'
                        }`}
                      >
                        {isLocalExpired
                          ? 'Expired · Regenerate below'
                          : formatCountdownMmSs(otpExpiresRemainingSeconds)}
                      </span>
                    </div>

                    <div className="pt-1">
                      <button
                        type="button"
                        disabled={
                          regenerating ||
                          otpCooldownRemainingSeconds > 0 ||
                          (!otpView.otp.canRegenerate && !isLocalExpired)
                        }
                        onClick={handleOpenRegenerateDialog}
                        className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-4 text-xs font-semibold text-[#142B26] hover:border-[#075E46] disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {otpCooldownRemainingSeconds > 0
                          ? `Regenerate available in ${formatCountdownMmSs(otpCooldownRemainingSeconds)}`
                          : !otpView.otp.canRegenerate && !isLocalExpired
                            ? 'Regeneration temporarily paused'
                            : 'Regenerate OTP'}
                      </button>
                    </div>
                  </>
                ) : null}
              </div>
            </section>
          ) : isCustomerViewer && tracking.orderStatus === 'Delivered' ? (
            <section
              aria-label="Delivery completed"
              className="rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-4 text-xs text-[#0E4E31]"
            >
              <div className="flex items-start gap-2.5">
                <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="space-y-1">
                  <p className="font-semibold">Delivery completed</p>
                  <p className="leading-5">
                    Handover verification succeeded and the temporary OTP is permanently retired.
                  </p>
                </div>
              </div>
            </section>
          ) : null}

          <section className="rounded-xl border border-[#D8E4DE] bg-[#F7FAF8] p-4 text-xs text-[#3C5750]">
            <div className="flex items-start gap-2">
              {tracking.destination ? (
                <MapPin aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#075E46]" />
              ) : (
                <CheckCircle2
                  aria-hidden="true"
                  className="mt-0.5 h-4 w-4 shrink-0 text-[#075E46]"
                />
              )}
              <div className="space-y-1">
                <p className="font-semibold text-[#142B26]">Chat &amp; handover boundary</p>
                <p className="leading-5">
                  Assignment-scoped real-time courier chat stays available on the Courier chat view.
                  {isCustomerViewer
                    ? ' Present your 6-digit Delivery OTP only to the courier at your door.'
                    : ' Customer handover OTP codes are exclusively visible to the ordering customer.'}
                </p>
              </div>
            </div>
          </section>
        </aside>
      </div>

      <ConfirmActionDialog
        open={regenerateDialogOpen}
        title="Regenerate Delivery OTP"
        entityLabel={tracking.orderNumber}
        consequence="Generating a fresh 6-digit code immediately invalidates any previously issued code. Only confirm if your old code expired or failed."
        confirmLabel="Generate new OTP"
        pending={regenerating}
        errorMessage={regenerateError}
        onCancel={() => {
          if (!regenerating) {
            setRegenerateDialogOpen(false);
          }
        }}
        onConfirm={() => handleConfirmRegenerateOtp()}
      />
    </div>
  );
}
