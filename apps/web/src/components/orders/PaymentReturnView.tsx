'use client';

import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import type { OrderPaymentStateDto } from '@quickcart/contracts';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import {
  formatMinorMoney,
  formatOrderStatusLabel,
  formatOrderTimestamp,
  formatPaymentStatusLabel,
} from '@/lib/client/store-format';

interface PaymentReturnViewProps {
  orderId: string | null;
  initialState: OrderPaymentStateDto | null;
  initialErrorMessage?: string | null;
  cancelledFlag?: boolean;
}

const MAX_POLL_ATTEMPTS = 24;
const POLL_INTERVAL_MS = 2500;

export function PaymentReturnView({
  orderId,
  initialState,
  initialErrorMessage = null,
  cancelledFlag = false,
}: PaymentReturnViewProps) {
  const [state, setState] = useState<OrderPaymentStateDto | null>(initialState);
  const [loading, setLoading] = useState(false);
  const [pollAttempts, setPollAttempts] = useState(0);
  const [errorState, setErrorState] = useState<{
    message: string;
    correlationId?: string;
  } | null>(initialErrorMessage ? { message: initialErrorMessage } : null);

  const refreshPaymentState = useCallback(async () => {
    if (!orderId) {
      return;
    }
    setLoading(true);
    setErrorState(null);
    try {
      const response = await apiFetch<OrderPaymentStateDto>(
        `/api/orders/${encodeURIComponent(orderId)}/payment`,
      );
      setState(response.data);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setErrorState({
          message: 'Unable to check payment verification status right now.',
        });
      }
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  const isAwaitingVerification = Boolean(
    state &&
    !cancelledFlag &&
    state.orderStatus === 'Pending' &&
    state.paymentStatus !== 'Paid' &&
    pollAttempts < MAX_POLL_ATTEMPTS,
  );

  useEffect(() => {
    if (!isAwaitingVerification || !orderId) {
      return;
    }
    const timer = setTimeout(() => {
      setPollAttempts((prev) => prev + 1);
      void refreshPaymentState();
    }, POLL_INTERVAL_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [isAwaitingVerification, orderId, pollAttempts, refreshPaymentState]);

  if (!orderId) {
    return (
      <div className="mx-auto max-w-xl space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-6">
        <h1 className="text-xl font-semibold text-[#142B26]">Order reference missing</h1>
        <p className="text-sm text-[#3C5750]">
          We need an order ID to look up verified Stripe payment settlement status. Open your order
          list to view receipts and retry any pending payment.
        </p>
        <Link
          href="/orders"
          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
        >
          <span>View your orders</span>
          <ArrowRight aria-hidden="true" className="h-4 w-4" />
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="space-y-1">
        <p className="text-xs font-medium text-[#3C5750]">Stripe Checkout Return · C07</p>
        <h1 className="text-2xl font-semibold tracking-tight text-[#142B26]">
          {state
            ? state.orderStatus === 'Confirmed' && state.paymentStatus === 'Paid'
              ? `Payment verified for ${state.orderNumber}`
              : state.orderStatus === 'Cancelled'
                ? `Order ${state.orderNumber} was cancelled`
                : cancelledFlag
                  ? `Checkout paused for ${state.orderNumber}`
                  : `Confirming Stripe payment for ${state.orderNumber}`
            : 'Checking payment status'}
        </h1>
        <p className="text-sm text-[#3C5750]">
          Redirect parameters never confirm payment on their own. QuickCart awaits verified Stripe
          webhook or server reconciliation before confirming your order.
        </p>
      </div>

      {errorState ? (
        <FormErrorSummary
          title="Could not verify current payment state"
          message={errorState.message}
          correlationId={errorState.correlationId}
        />
      ) : null}

      {state ? (
        <section className="space-y-5 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
          {state.orderStatus === 'Confirmed' && state.paymentStatus === 'Paid' ? (
            <div
              role="status"
              className="flex items-start gap-3 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-4 text-sm text-[#0E4E31]"
            >
              <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#16794B]" />
              <div>
                <p className="font-semibold">Stripe payment settled &amp; order confirmed</p>
                <p className="mt-0.5 text-xs">
                  Inventory has been committed and your order receipt is ready.
                </p>
              </div>
            </div>
          ) : state.orderStatus === 'Cancelled' ? (
            <div
              role="status"
              className="flex items-start gap-3 rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] p-4 text-sm text-[#7A1B14]"
            >
              <XCircle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#B42318]" />
              <div>
                <p className="font-semibold">Reservation expired or order cancelled</p>
                <p className="mt-0.5 text-xs">
                  {state.refunds.length > 0
                    ? 'A late Stripe payment was detected after cancellation and an automatic full refund has been recorded.'
                    : 'This Pending reservation is no longer active. Place a fresh order from your cart.'}
                </p>
              </div>
            </div>
          ) : cancelledFlag ? (
            <div
              role="status"
              className="flex items-start gap-3 rounded-xl border border-[#F6D3A8] bg-[#FEF6EE] p-4 text-sm text-[#7C4100]"
            >
              <AlertTriangle
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-[#8A4A00]"
              />
              <div>
                <p className="font-semibold">Hosted Stripe Checkout was exited before completion</p>
                <p className="mt-0.5 text-xs">
                  Your stock reservation remains held until{' '}
                  {formatOrderTimestamp(state.reservationExpiresAt)}. You can resume checkout or
                  start a new attempt from the payment page.
                </p>
              </div>
            </div>
          ) : (
            <div
              role="status"
              className="flex items-start gap-3 rounded-xl border border-[#B2DDFF] bg-[#EFF8FF] p-4 text-sm text-[#175CD3]"
            >
              <Clock aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
              <div>
                <p className="font-semibold">
                  {isAwaitingVerification
                    ? 'Awaiting Stripe webhook verification...'
                    : 'Verification check paused'}
                </p>
                <p className="mt-0.5 text-xs">
                  {isAwaitingVerification
                    ? 'Polling authoritative server status automatically while Stripe finalizes the event.'
                    : 'Use Refresh status below or manage your attempt on the order payment page.'}
                </p>
              </div>
            </div>
          )}

          <dl className="grid gap-3 rounded-xl border border-[#D8E4DE] bg-[#F7FAF8] p-4 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-[#3C5750]">Order number</dt>
              <dd className="qc-tabular font-semibold text-[#142B26]">{state.orderNumber}</dd>
            </div>
            <div>
              <dt className="text-xs text-[#3C5750]">Amount</dt>
              <dd className="qc-tabular font-semibold text-[#142B26]">
                {formatMinorMoney(state.amountMinor, state.currency)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[#3C5750]">Fulfillment status</dt>
              <dd className="font-medium text-[#142B26]">
                {formatOrderStatusLabel(state.orderStatus)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[#3C5750]">Verified payment status</dt>
              <dd className="font-medium text-[#142B26]">
                {formatPaymentStatusLabel(state.paymentStatus, state.paymentMethod)}
              </dd>
            </div>
          </dl>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={loading}
              onClick={() => void refreshPaymentState()}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
            >
              <RefreshCw
                aria-hidden="true"
                className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}
              />
              <span>{loading ? 'Refreshing...' : 'Refresh status'}</span>
            </button>

            <Link
              href={`/orders/${encodeURIComponent(state.orderId)}/payment`}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              <ShieldCheck aria-hidden="true" className="h-4 w-4" />
              <span>Manage payment &amp; attempts</span>
            </Link>

            <Link
              href={`/orders/${encodeURIComponent(state.orderId)}`}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
            >
              <span>View order receipt</span>
              <ArrowRight aria-hidden="true" className="h-4 w-4" />
            </Link>
          </div>
        </section>
      ) : null}
    </div>
  );
}
