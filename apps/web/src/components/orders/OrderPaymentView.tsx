'use client';

import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import type {
  OrderPaymentStateDto,
  RetryOrderPaymentInput,
  RetryOrderPaymentResultDto,
} from '@quickcart/contracts';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { createClientIdempotencyKey } from '@/lib/client/checkout-draft';
import {
  formatMinorMoney,
  formatOrderStatusLabel,
  formatOrderTimestamp,
  formatPaymentAttemptStatusLabel,
  formatPaymentMethodLabel,
  formatPaymentStatusLabel,
  formatRefundReasonLabel,
} from '@/lib/client/store-format';

interface OrderPaymentViewProps {
  initialState: OrderPaymentStateDto;
}

function getStableRetryIdempotencyKey(orderId: string, orderVersion: number): string {
  const storageKey = `quickcart:payment-retry:${orderId}:v${orderVersion}`;
  try {
    const existing = window.sessionStorage.getItem(storageKey);
    if (existing && existing.length >= 16) {
      return existing;
    }
    const created = createClientIdempotencyKey();
    window.sessionStorage.setItem(storageKey, created);
    return created;
  } catch {
    return createClientIdempotencyKey();
  }
}

function clearRetryIdempotencyKey(orderId: string, orderVersion: number): void {
  try {
    window.sessionStorage.removeItem(`quickcart:payment-retry:${orderId}:v${orderVersion}`);
  } catch {
    // Ignore storage cleanup errors
  }
}

export function OrderPaymentView({ initialState }: OrderPaymentViewProps) {
  const [state, setState] = useState<OrderPaymentStateDto>(initialState);
  const [refreshing, setRefreshing] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [errorState, setErrorState] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const refreshState = useCallback(async (): Promise<void> => {
    setRefreshing(true);
    setErrorState(null);
    try {
      const response = await apiFetch<OrderPaymentStateDto>(
        `/api/orders/${encodeURIComponent(state.orderId)}/payment`,
      );
      setState(response.data);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setErrorState({ message: 'Unable to refresh payment details right now.' });
      }
    } finally {
      setRefreshing(false);
    }
  }, [state.orderId]);

  const handleRetryPayment = async (): Promise<void> => {
    if (retrying) {
      return;
    }
    setRetrying(true);
    setErrorState(null);
    setNotice(null);

    const payload: RetryOrderPaymentInput = {
      expectedVersion: state.orderVersion,
    };
    const idempotencyKey = getStableRetryIdempotencyKey(state.orderId, state.orderVersion);

    try {
      const response = await apiFetch<RetryOrderPaymentResultDto>(
        `/api/orders/${encodeURIComponent(state.orderId)}/retry-payment`,
        {
          method: 'POST',
          headers: {
            'Idempotency-Key': idempotencyKey,
          },
          body: payload,
        },
      );
      clearRetryIdempotencyKey(state.orderId, state.orderVersion);

      const nextCheckoutUrl = response.data.checkoutUrl ?? response.data.payment.checkoutUrl;
      if (nextCheckoutUrl) {
        window.location.assign(nextCheckoutUrl);
        return;
      }

      setNotice(
        'A fresh Stripe payment attempt has been queued. Refreshing payment status in a moment...',
      );
      await refreshState();
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
        if (error.code === 'VERSION_CONFLICT') {
          await refreshState();
        }
      } else {
        setErrorState({
          message: 'Unable to start a new Stripe payment attempt right now.',
        });
      }
    } finally {
      setRetrying(false);
    }
  };

  const reservationExpiresMs = Date.parse(state.reservationExpiresAt);
  const reservationExpired = Number.isFinite(reservationExpiresMs) && nowMs > reservationExpiresMs;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[#3C5750]">
            Payment &amp; refund status · C08 · {formatOrderStatusLabel(state.orderStatus)}
          </p>
          <h1 className="qc-tabular text-2xl font-semibold tracking-tight text-[#142B26]">
            {state.orderNumber}
          </h1>
          <p className="qc-tabular text-sm text-[#3C5750]">
            {formatMinorMoney(state.amountMinor, state.currency)} ·{' '}
            {formatPaymentMethodLabel(state.paymentMethod)} ·{' '}
            {formatPaymentStatusLabel(state.paymentStatus, state.paymentMethod)}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/orders/${encodeURIComponent(state.orderId)}`}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            <span>Back to receipt</span>
          </Link>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void refreshState()}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`}
            />
            <span>{refreshing ? 'Refreshing...' : 'Refresh status'}</span>
          </button>
        </div>
      </div>

      {errorState ? (
        <FormErrorSummary
          title="Payment action could not complete"
          message={errorState.message}
          correlationId={errorState.correlationId}
        />
      ) : null}

      {notice ? (
        <div
          role="status"
          className="rounded-xl border border-[#B2DDFF] bg-[#EFF8FF] p-4 text-sm text-[#175CD3]"
        >
          {notice}
        </div>
      ) : null}

      {/* Primary Action Card */}
      <section className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D8E4DE] pb-3">
          <div className="flex items-center gap-2">
            <CreditCard aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
            <h2 className="text-base font-semibold text-[#142B26]">Online settlement</h2>
          </div>
          <span className="qc-tabular text-xs text-[#3C5750]">
            Reservation deadline: {formatOrderTimestamp(state.reservationExpiresAt)}
          </span>
        </div>

        {state.paymentStatus === 'Paid' ? (
          <div className="flex items-start gap-3 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-4 text-sm text-[#0E4E31]">
            <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#16794B]" />
            <div>
              <p className="font-semibold">Primary payment settled</p>
              <p className="mt-0.5 text-xs">
                Verified settlement recorded on your order. No further payment is required.
              </p>
            </div>
          </div>
        ) : state.orderStatus !== 'Pending' ? (
          <div className="flex items-start gap-3 rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] p-4 text-sm text-[#7A1B14]">
            <ShieldAlert aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#B42318]" />
            <div>
              <p className="font-semibold">
                Payments closed ({formatOrderStatusLabel(state.orderStatus)})
              </p>
              <p className="mt-0.5 text-xs">
                Online checkout retries are allowed only while the order remains Pending and within
                its active stock reservation window.
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {reservationExpired ? (
              <div className="flex items-start gap-2.5 rounded-xl border border-[#F6D3A8] bg-[#FEF6EE] p-4 text-sm text-[#7C4100]">
                <Clock aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#8A4A00]" />
                <div>
                  <p className="font-semibold">Stock reservation window elapsed</p>
                  <p className="mt-0.5 text-xs">
                    The reservation deadline has passed. New Stripe checkout attempts are disabled
                    while the server closes expired reservations.
                  </p>
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-3">
              {state.checkoutUrl && !reservationExpired ? (
                <a
                  href={state.checkoutUrl}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936]"
                >
                  <span>Continue to Stripe Checkout</span>
                  <ExternalLink aria-hidden="true" className="h-4 w-4" />
                </a>
              ) : null}

              {state.canRetry && !reservationExpired ? (
                <button
                  type="button"
                  disabled={retrying}
                  onClick={() => void handleRetryPayment()}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
                >
                  <RotateCcw aria-hidden="true" className="h-4 w-4" />
                  <span>
                    {retrying
                      ? 'Creating Stripe Checkout session...'
                      : state.paymentMethod === 'cod'
                        ? 'Switch to Stripe Online Checkout'
                        : 'Start new Stripe payment attempt'}
                  </span>
                </button>
              ) : null}
            </div>
          </div>
        )}
      </section>

      {/* Refund Ledger (if any excess/late/cancelled refund exists) */}
      {state.refunds.length > 0 ? (
        <section className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
          <div className="flex items-center gap-2 border-b border-[#D8E4DE] pb-3">
            <AlertTriangle aria-hidden="true" className="h-4 w-4 text-[#8A4A00]" />
            <h2 className="text-base font-semibold text-[#142B26]">
              Refunds ({state.refunds.length})
            </h2>
          </div>

          <ul className="divide-y divide-[#D8E4DE]/70">
            {state.refunds.map((refund) => (
              <li key={refund.id} className="space-y-1.5 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[#142B26]">
                    {formatRefundReasonLabel(refund.reasonType)} ·{' '}
                    <span className="qc-tabular">
                      {formatMinorMoney(refund.amountMinor, refund.currency)}
                    </span>
                  </span>
                  <span
                    className={`rounded-md px-2 py-0.5 text-xs font-semibold ${
                      refund.status === 'Refunded'
                        ? 'bg-[#ECFDF3] text-[#16794B]'
                        : refund.status === 'RefundFailed'
                          ? 'bg-[#FEF3F2] text-[#B42318]'
                          : 'bg-[#FEF6EE] text-[#8A4A00]'
                    }`}
                  >
                    {refund.status}
                  </span>
                </div>
                {refund.reason ? <p className="text-xs text-[#3C5750]">{refund.reason}</p> : null}
                <p className="qc-tabular text-xs text-[#3C5750]">
                  Created {formatOrderTimestamp(refund.createdAt)}
                  {refund.refundedAt ? ` · Settled ${formatOrderTimestamp(refund.refundedAt)}` : ''}
                  {refund.providerRefundId ? ` · Stripe Refund ${refund.providerRefundId}` : ''}
                </p>
                {refund.failureReason ? (
                  <p className="text-xs font-medium text-[#B42318]">{refund.failureReason}</p>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Payment Attempt History */}
      <section className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
        <h2 className="border-b border-[#D8E4DE] pb-3 text-base font-semibold text-[#142B26]">
          Payment attempts ({state.attempts.length})
        </h2>

        <ul className="divide-y divide-[#D8E4DE]/70">
          {state.attempts.map((attempt) => (
            <li key={attempt.id} className="space-y-1 py-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="qc-tabular font-semibold text-[#142B26]">
                  Attempt #{attempt.attemptNumber} · {formatPaymentMethodLabel(attempt.method)} ·{' '}
                  {formatMinorMoney(attempt.amountMinor, attempt.currency)}
                </span>
                <span className="text-xs font-semibold text-[#3C5750]">
                  {formatPaymentAttemptStatusLabel(attempt.status)}
                  {attempt.isPrimary ? ' · Primary' : ''}
                </span>
              </div>
              <p className="qc-tabular text-xs text-[#3C5750]">
                Created {formatOrderTimestamp(attempt.createdAt)}
                {attempt.paidAt ? ` · Paid ${formatOrderTimestamp(attempt.paidAt)}` : ''}
                {attempt.providerSessionId ? ` · Session ${attempt.providerSessionId}` : ''}
              </p>
              {attempt.failureReason ? (
                <p className="text-xs text-[#B42318]">{attempt.failureReason}</p>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
