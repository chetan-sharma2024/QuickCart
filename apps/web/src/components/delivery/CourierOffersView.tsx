'use client';

import { CheckCircle2, Clock, MapPin, RefreshCw, ShieldAlert, Truck, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CourierAvailabilityDto,
  CourierClaimInput,
  CourierClaimResultDto,
  CourierDeclineResultDto,
  DeliveryOfferDto,
  PaginationMeta,
} from '@quickcart/contracts';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { useSocketContext } from '@/components/providers/SocketProvider';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { createClientIdempotencyKey } from '@/lib/client/checkout-draft';
import { formatMinorMoney } from '@/lib/client/store-format';

interface CourierOffersViewProps {
  availability: CourierAvailabilityDto;
  initialOffers: DeliveryOfferDto[];
  initialMeta: PaginationMeta;
  compact?: boolean;
}

function formatRemainingTime(
  expiresAtIso: string,
  nowMs: number,
): {
  label: string;
  expired: boolean;
} {
  const targetMs = new Date(expiresAtIso).getTime();
  if (Number.isNaN(targetMs)) {
    return { label: '—', expired: false };
  }
  const diffSec = Math.floor((targetMs - nowMs) / 1000);
  if (diffSec <= 0) {
    return { label: 'Expired', expired: true };
  }
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return {
    label: `${mins}:${String(secs).padStart(2, '0')}`,
    expired: false,
  };
}

export function CourierOffersView({
  availability,
  initialOffers,
  initialMeta,
  compact = false,
}: CourierOffersViewProps) {
  const router = useRouter();
  const {
    recoveryEpoch,
    subscribeDeliveryRequests,
    subscribeAssignmentTaken,
    subscribeAssignmentRevoked,
    emitHeartbeat,
  } = useSocketContext();

  const [offers, setOffers] = useState<DeliveryOfferDto[]>(initialOffers);
  const [meta, setMeta] = useState<PaginationMeta>(initialMeta);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [claimKeys, setClaimKeys] = useState<Record<string, string>>({});
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [notice, setNotice] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);

  const hasActiveTripLock = Boolean(availability.activeAssignmentId || availability.activeOrderId);
  const isQueueEligible = availability.isAvailable && !hasActiveTripLock;
  const visibleOffers = isQueueEligible ? offers : [];
  const prevSyncRef = useRef({ eligible: isQueueEligible, recoveryEpoch });

  // Live 1s countdown ticker for offer expiry windows
  useEffect(() => {
    if (visibleOffers.length === 0) {
      return;
    }
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(interval);
  }, [visibleOffers.length]);

  const reloadOffers = useCallback(
    async (
      options: { cursor?: string; append?: boolean; silent?: boolean } = {},
    ): Promise<void> => {
      if (!isQueueEligible) {
        setOffers([]);
        setMeta({ nextCursor: null, limit: compact ? 5 : 20 });
        return;
      }

      if (options.append) {
        setLoadingMore(true);
      } else if (!options.silent) {
        setLoading(true);
      }

      try {
        const params = new URLSearchParams();
        params.set('limit', compact ? '5' : '20');
        if (options.cursor) {
          params.set('cursor', options.cursor);
        }
        const res = await apiFetch<DeliveryOfferDto[]>(
          `/api/delivery/assignments?${params.toString()}`,
        );
        setOffers((prev) => (options.append ? [...prev, ...res.data] : res.data));
        setMeta(res.meta ?? { nextCursor: null, limit: compact ? 5 : 20 });
      } catch (error: unknown) {
        if (!options.silent) {
          if (error instanceof ApiRequestError) {
            setErrorState({
              message: error.message,
              ...(error.correlationId ? { correlationId: error.correlationId } : {}),
            });
          } else {
            setErrorState({ message: 'Unable to refresh delivery offers right now.' });
          }
        }
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [compact, isQueueEligible],
  );

  // Sync offers silently when availability toggles on or socket reconnects
  useEffect(() => {
    const prev = prevSyncRef.current;
    prevSyncRef.current = { eligible: isQueueEligible, recoveryEpoch };
    const becameEligible = !prev.eligible && isQueueEligible;
    const recovered = recoveryEpoch > 0 && recoveryEpoch !== prev.recoveryEpoch && isQueueEligible;
    if (!becameEligible && !recovered) {
      return;
    }

    let cancelled = false;
    const params = new URLSearchParams();
    params.set('limit', compact ? '5' : '20');
    void apiFetch<DeliveryOfferDto[]>(`/api/delivery/assignments?${params.toString()}`)
      .then((res) => {
        if (cancelled) {
          return;
        }
        setOffers(res.data);
        setMeta(res.meta ?? { nextCursor: null, limit: compact ? 5 : 20 });
      })
      .catch(() => {
        // Silent background sync preserves current list on transient error
      });

    return () => {
      cancelled = true;
    };
  }, [compact, isQueueEligible, recoveryEpoch]);

  // Real-time offer queue listeners
  useEffect(() => {
    const unsubNew = subscribeDeliveryRequests((event) => {
      if (!isQueueEligible) {
        return;
      }
      const nextOffer: DeliveryOfferDto = {
        id: event.id,
        orderId: event.orderId,
        orderNumber: event.orderNumber,
        attemptNumber: event.attemptNumber,
        coarseArea: event.coarseArea,
        itemCount: event.itemCount,
        payoutMinor: event.payoutMinor,
        currency: event.currency,
        expiresAt: event.expiresAt,
        version: event.version,
      };

      setOffers((prev) => {
        const withoutDup = prev.filter((item) => item.id !== nextOffer.id);
        return [nextOffer, ...withoutDup].sort(
          (a, b) => new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime(),
        );
      });
    });

    const unsubTaken = subscribeAssignmentTaken((event) => {
      setOffers((prev) => prev.filter((item) => item.id !== event.assignmentId));
    });

    const unsubRevoked = subscribeAssignmentRevoked((event) => {
      setOffers((prev) => prev.filter((item) => item.id !== event.assignmentId));
    });

    return () => {
      unsubNew();
      unsubTaken();
      unsubRevoked();
    };
  }, [
    isQueueEligible,
    subscribeAssignmentRevoked,
    subscribeAssignmentTaken,
    subscribeDeliveryRequests,
  ]);

  const handleClaimOffer = async (offer: DeliveryOfferDto): Promise<void> => {
    if (busyId) {
      return;
    }
    setBusyId(offer.id);
    setErrorState(null);
    setNotice(null);

    const slot = `claim:${offer.id}:v${offer.version}`;
    const key = claimKeys[slot] ?? createClientIdempotencyKey();
    if (!claimKeys[slot]) {
      setClaimKeys((prev) => ({ ...prev, [slot]: key }));
    }

    const payload: CourierClaimInput = {
      expectedVersion: offer.version,
    };

    try {
      const response = await apiFetch<CourierClaimResultDto>(
        `/api/delivery/assignments/${encodeURIComponent(offer.id)}/claim`,
        {
          method: 'POST',
          headers: {
            'Idempotency-Key': key,
          },
          body: payload,
        },
      );

      // Trigger server heartbeat room sync so role:delivery_partners leaves immediately
      void emitHeartbeat();

      setNotice(`Claimed ${response.data.order.orderNumber}! Opening your active trip view...`);
      router.push('/delivery/active');
      router.refresh();
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
        if (error.status === 409) {
          setOffers((prev) => prev.filter((item) => item.id !== offer.id));
          await reloadOffers({ silent: true });
        }
      } else {
        setErrorState({ message: 'Unable to claim this delivery offer right now.' });
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleDeclineOffer = async (offer: DeliveryOfferDto): Promise<void> => {
    if (busyId) {
      return;
    }
    setBusyId(offer.id);
    setErrorState(null);
    setNotice(null);

    try {
      await apiFetch<CourierDeclineResultDto>(
        `/api/delivery/assignments/${encodeURIComponent(offer.id)}/decline`,
        {
          method: 'POST',
        },
      );
      setOffers((prev) => prev.filter((item) => item.id !== offer.id));
      setNotice(`Declined offer ${offer.orderNumber}. Other eligible couriers can still claim it.`);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
        if (error.status === 409) {
          setOffers((prev) => prev.filter((item) => item.id !== offer.id));
          await reloadOffers({ silent: true });
        }
      } else {
        setErrorState({ message: 'Unable to decline this delivery offer right now.' });
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section aria-label="Open delivery offers" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-[#3C5750]">
          Open delivery offers ({visibleOffers.length})
        </h2>
        <div className="flex items-center gap-3">
          {compact ? (
            <Link
              href="/delivery/assignments"
              className="text-xs font-semibold text-[#075E46] hover:underline"
            >
              Open queue
            </Link>
          ) : null}
          <button
            type="button"
            disabled={loading || !isQueueEligible}
            onClick={() => void reloadOffers()}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-50"
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
            />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {notice ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-3.5 text-xs font-medium text-[#0E4E31]"
        >
          <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      ) : null}

      {errorState ? (
        <FormErrorSummary
          title="Offer action error"
          message={errorState.message}
          correlationId={errorState.correlationId}
        />
      ) : null}

      {hasActiveTripLock ? (
        <div className="rounded-xl border border-[#B7E4C7] bg-white p-5">
          <p className="text-sm font-semibold text-[#142B26]">Active trip lock in progress</p>
          <p className="mt-1 text-xs text-[#3C5750]">
            You have an active assigned delivery. New open offers remain hidden until your active
            trip is completed or revoked.
          </p>
          <div className="mt-4">
            <Link
              href="/delivery/active"
              className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              Open Active Trip
            </Link>
          </div>
        </div>
      ) : !availability.isAvailable ? (
        <div className="rounded-xl border border-[#D8E4DE] bg-white p-5 text-center">
          <Truck aria-hidden="true" className="mx-auto h-7 w-7 text-[#3C5750]" />
          <p className="mt-2 text-sm font-semibold text-[#142B26]">
            Go Available to see open delivery offers
          </p>
          <p className="mt-1 text-xs text-[#3C5750]">
            Toggle availability on above to receive live coarse-area requests and claim offers.
          </p>
        </div>
      ) : visibleOffers.length === 0 ? (
        <div className="rounded-xl border border-[#D8E4DE] bg-white p-6 text-center">
          <Truck aria-hidden="true" className="mx-auto h-7 w-7 text-[#3C5750]" />
          <p className="mt-2 text-sm font-semibold text-[#142B26]">No open offers right now</p>
          <p className="mt-1 text-xs text-[#3C5750]">
            Keep your app open and Available — newly dispatched orders appear here automatically.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {visibleOffers.map((offer) => {
            const countdown = formatRemainingTime(offer.expiresAt, nowMs);
            const busy = busyId === offer.id;
            return (
              <article
                key={offer.id}
                className="rounded-xl border border-[#D8E4DE] bg-white p-4 sm:p-5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="qc-tabular font-mono text-base font-semibold text-[#142B26]">
                        {offer.orderNumber}
                      </span>
                      <span className="qc-tabular text-xs font-medium text-[#3C5750]">
                        Attempt #{offer.attemptNumber} · v{offer.version}
                      </span>
                    </div>
                    <p className="flex items-center gap-1.5 text-sm text-[#3C5750]">
                      <MapPin aria-hidden="true" className="h-4 w-4 shrink-0 text-[#075E46]" />
                      <span>
                        {offer.coarseArea} · {offer.itemCount}{' '}
                        {offer.itemCount === 1 ? 'item' : 'items'}
                      </span>
                    </p>
                    <p
                      className={`qc-tabular flex items-center gap-1.5 text-xs font-semibold ${
                        countdown.expired ? 'text-[#B42318]' : 'text-[#075E46]'
                      }`}
                    >
                      <Clock aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {countdown.expired ? 'Offer expired' : `Expires in ${countdown.label}`}
                      </span>
                    </p>
                  </div>

                  <div className="text-right">
                    <p className="text-xs text-[#3C5750]">Locked payout</p>
                    <p className="qc-tabular text-lg font-semibold text-[#075E46]">
                      {formatMinorMoney(offer.payoutMinor, offer.currency)}
                    </p>
                  </div>
                </div>

                <div className="mt-3 flex items-center gap-2 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3 py-2 text-xs text-[#3C5750]">
                  <ShieldAlert aria-hidden="true" className="h-4 w-4 shrink-0 text-[#075E46]" />
                  <span>
                    Exact street address and phone stay private until you claim this offer.
                  </span>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    disabled={Boolean(busyId) || countdown.expired}
                    onClick={() => void handleClaimOffer(offer)}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
                  >
                    {busy ? 'Claiming...' : 'Claim Offer'}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyId)}
                    onClick={() => void handleDeclineOffer(offer)}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#B42318] hover:text-[#B42318] disabled:opacity-60"
                  >
                    <X aria-hidden="true" className="h-4 w-4" />
                    <span>Decline</span>
                  </button>
                </div>
              </article>
            );
          })}

          {!compact && meta.nextCursor ? (
            <div className="flex justify-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() =>
                  void reloadOffers({
                    cursor: meta.nextCursor ?? undefined,
                    append: true,
                  })
                }
                className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-5 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
              >
                {loadingMore ? 'Loading more...' : 'Load more offers'}
              </button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
