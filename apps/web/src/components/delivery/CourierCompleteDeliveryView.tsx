'use client';

import {
  AlertTriangle,
  ArrowLeft,
  Banknote,
  CheckCircle2,
  CreditCard,
  KeyRound,
  MapPin,
  Phone,
  ShieldAlert,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CourierActiveOrderDto,
  OrderCommandResultDto,
  VerifyDeliveryOtpInput,
} from '@quickcart/contracts';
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

interface CourierCompleteDeliveryViewProps {
  initialActiveOrder: CourierActiveOrderDto;
}

const ATTEMPT_REJECTION_CODES = new Set([
  'OTP_INVALID',
  'OTP_EXPIRED',
  'OTP_ROTATED',
  'OTP_ATTEMPTS_LIMITED',
  'COD_CONFIRMATION_REQUIRED',
  'VERSION_CONFLICT',
  'ORDER_NOT_OUT_FOR_DELIVERY',
]);

export function CourierCompleteDeliveryView({
  initialActiveOrder,
}: CourierCompleteDeliveryViewProps) {
  const router = useRouter();
  const {
    recoveryEpoch,
    subscribeOrderEvents,
    subscribeAssignmentAccessRevoked,
    subscribePrincipalReset,
    emitHeartbeat,
  } = useSocketContext();

  const [activeState, setActiveState] = useState<CourierActiveOrderDto>(initialActiveOrder);
  const [otpDigits, setOtpDigits] = useState('');
  const [codConfirmed, setCodConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorState, setErrorState] = useState<{
    code?: string;
    message: string;
    correlationId?: string;
  } | null>(null);
  const [endedNotice, setEndedNotice] = useState<string | null>(null);
  const [completedResult, setCompletedResult] = useState<{
    result: OrderCommandResultDto;
    earnedPayoutMinor: number;
    currency: string;
  } | null>(null);

  const otpInputRef = useRef<HTMLInputElement | null>(null);
  const attemptKeyRef = useRef<{ signature: string; key: string } | null>(null);

  const reloadActiveOrder = useCallback(async (): Promise<void> => {
    try {
      const res = await apiFetch<CourierActiveOrderDto>('/api/delivery/active-order');
      setActiveState(res.data);
      if (res.data.order?.orderStatus !== 'OutForDelivery') {
        setOtpDigits('');
        setCodConfirmed(false);
      }
    } catch {
      // Preserve UI state on transient reload failure
    }
  }, []);

  const clearHandoverInputs = useCallback((): void => {
    setOtpDigits('');
    setCodConfirmed(false);
    attemptKeyRef.current = null;
  }, []);

  const orderId = activeState.order?.id ?? null;
  const assignmentId = activeState.assignment?.id ?? null;

  useEffect(() => {
    const unsubOrders = subscribeOrderEvents((event) => {
      if (!orderId || event.orderId !== orderId) {
        return;
      }
      if (event.status !== 'OutForDelivery') {
        clearHandoverInputs();
        if (event.status !== 'Delivered') {
          setEndedNotice(
            `Order ${activeState.order?.orderNumber ?? ''} transitioned to ${formatOrderStatusLabel(event.status)}. OTP handover is closed.`,
          );
          setActiveState({
            order: null,
            assignment: null,
            custodyResolutionPending: event.status === 'DeliveryFailed',
          });
        } else {
          void reloadActiveOrder();
        }
      }
    });

    const unsubAccessRevoked = subscribeAssignmentAccessRevoked((event) => {
      if (assignmentId && event.assignmentId && event.assignmentId !== assignmentId) {
        return;
      }
      clearHandoverInputs();
      if (event.reason !== 'assignment_completed') {
        setEndedNotice(
          'Your active assignment access ended. Customer details and handover controls have been cleared.',
        );
        setActiveState({
          order: null,
          assignment: null,
          custodyResolutionPending: event.reason === 'assignment_failed',
        });
      }
    });

    const unsubReset = subscribePrincipalReset(() => {
      clearHandoverInputs();
      setCompletedResult(null);
      setActiveState({
        order: null,
        assignment: null,
        custodyResolutionPending: false,
      });
    });

    return () => {
      unsubOrders();
      unsubAccessRevoked();
      unsubReset();
    };
  }, [
    activeState.order?.orderNumber,
    assignmentId,
    clearHandoverInputs,
    orderId,
    reloadActiveOrder,
    subscribeAssignmentAccessRevoked,
    subscribeOrderEvents,
    subscribePrincipalReset,
  ]);

  useEffect(() => {
    if (recoveryEpoch <= 0 || completedResult) {
      return;
    }
    let cancelled = false;
    void apiFetch<CourierActiveOrderDto>('/api/delivery/active-order')
      .then((res) => {
        if (cancelled) {
          return;
        }
        setActiveState(res.data);
        if (res.data.order?.orderStatus !== 'OutForDelivery') {
          setOtpDigits('');
          setCodConfirmed(false);
        }
      })
      .catch(() => {
        // Keep current handover workspace intact on transient reconnect failure
      });
    return () => {
      cancelled = true;
    };
  }, [completedResult, recoveryEpoch]);

  useEffect(() => {
    return () => {
      clearHandoverInputs();
    };
  }, [clearHandoverInputs]);

  if (completedResult) {
    const { result, earnedPayoutMinor, currency } = completedResult;
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-medium text-[#3C5750]">Delivery Complete · D04</p>
            <h1 className="qc-tabular text-xl font-semibold text-[#142B26]">
              Delivered · {result.order.orderNumber}
            </h1>
          </div>
          <Link
            href="/delivery"
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-4 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Courier Dashboard</span>
          </Link>
        </div>

        <section
          aria-label="Delivery completion receipt"
          data-testid="courier-delivery-completed-receipt"
          className="space-y-4 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-5 text-[#0E4E31]"
        >
          <div className="flex items-start gap-3">
            <CheckCircle2 aria-hidden="true" className="mt-0.5 h-6 w-6 shrink-0" />
            <div className="space-y-1">
              <h2 className="text-base font-semibold">Handover verified and order delivered</h2>
              <p className="text-xs leading-5">
                Your single-active-order lock has been released and live GPS tracking is permanently
                stopped.
              </p>
            </div>
          </div>

          <dl className="grid gap-3 rounded-xl border border-[#B7E4C7] bg-white p-4 text-xs sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-0.5">
              <dt className="text-[#3C5750]">Order status</dt>
              <dd className="font-semibold text-[#142B26]">
                {formatOrderStatusLabel(result.order.orderStatus)}
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="text-[#3C5750]">Payment status</dt>
              <dd className="font-semibold text-[#142B26]">
                {formatPaymentStatusLabel(result.order.paymentStatus, result.order.paymentMethod)}
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="text-[#3C5750]">Earned courier payout</dt>
              <dd className="qc-tabular font-semibold text-[#075E46]">
                {formatMinorMoney(earnedPayoutMinor, currency)}
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="text-[#3C5750]">Delivered at</dt>
              <dd className="qc-tabular font-semibold text-[#142B26]">
                {formatOrderTimestamp(result.order.deliveredAt, result.order.timeZone)}
              </dd>
            </div>
          </dl>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Link
              href="/delivery/assignments"
              className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              Return to Offer Queue
            </Link>
            <Link
              href="/delivery/active"
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
            >
              Active Trip Workspace
            </Link>
          </div>
        </section>
      </div>
    );
  }

  const order = activeState.order;
  const assignment = activeState.assignment;

  if (activeState.custodyResolutionPending && assignment) {
    return (
      <div className="space-y-5">
        <Link
          href="/delivery/active"
          className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-semibold text-[#075E46] hover:underline"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          <span>Back to Active Trip</span>
        </Link>

        <section className="rounded-xl border border-[#F2D3A4] bg-[#FFFBEB] p-5 text-[#7A4300]">
          <div className="flex items-start gap-3">
            <ShieldAlert aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
            <div className="space-y-1.5">
              <h1 className="text-base font-semibold">Custody resolution pending</h1>
              <p className="text-xs leading-5">
                Attempt #{assignment.attemptNumber} is marked Delivery Failed. OTP handover is
                disabled while an administrator reconciles returned or damaged goods.
              </p>
            </div>
          </div>
        </section>
      </div>
    );
  }

  if (endedNotice || !order || !assignment || order.orderStatus !== 'OutForDelivery') {
    return (
      <div className="space-y-5">
        <Link
          href="/delivery/active"
          className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-semibold text-[#075E46] hover:underline"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          <span>Back to Active Trip</span>
        </Link>

        <section className="rounded-xl border border-[#D8E4DE] bg-white p-6">
          <h1 className="text-base font-semibold text-[#142B26]">
            Handover OTP verification is not ready
          </h1>
          <p className="mt-1 text-xs leading-5 text-[#3C5750]">
            {endedNotice
              ? endedNotice
              : order
                ? `Order ${order.orderNumber} is currently "${formatOrderStatusLabel(order.orderStatus)}". Start the delivery trip on the Active Trip workspace before entering the customer's handover OTP.`
                : 'You do not currently have an Out for Delivery assignment.'}
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Link
              href="/delivery/active"
              className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              Go to Active Trip
            </Link>
            <Link
              href="/delivery/assignments"
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
            >
              Offer Queue
            </Link>
          </div>
        </section>
      </div>
    );
  }

  const isCodOrder = order.paymentMethod === 'cod';
  const normalizedDigits = otpDigits.replace(/\D/g, '').slice(0, 6);
  const formattedTotal = formatMinorMoney(order.pricing.totalMinor, order.currency);

  const handleOtpInputChange = (rawValue: string): void => {
    const cleaned = rawValue.replace(/\D/g, '').slice(0, 6);
    setOtpDigits(cleaned);
    if (errorState) {
      setErrorState(null);
    }
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (submitting) {
      return;
    }

    if (!/^\d{6}$/.test(normalizedDigits)) {
      setErrorState({
        message: 'Enter the exact 6-digit handover OTP shown by the customer.',
      });
      otpInputRef.current?.focus();
      return;
    }

    if (isCodOrder && !codConfirmed) {
      setErrorState({
        code: 'COD_CONFIRMATION_REQUIRED',
        message: `Confirm cash collection of ${formattedTotal} before completing this Cash on Delivery handover.`,
      });
      return;
    }

    setSubmitting(true);
    setErrorState(null);

    const payloadSignature = `${assignment.id}:v${assignment.version}:${normalizedDigits}:${isCodOrder ? String(codConfirmed) : 'stripe'}`;
    if (!attemptKeyRef.current || attemptKeyRef.current.signature !== payloadSignature) {
      attemptKeyRef.current = {
        signature: payloadSignature,
        key: createClientIdempotencyKey(),
      };
    }

    const bodyPayload: VerifyDeliveryOtpInput = {
      code: normalizedDigits,
      expectedVersion: assignment.version,
      ...(isCodOrder
        ? {
            codCollected: true,
            collectedAmountMinor: order.pricing.totalMinor,
          }
        : {}),
    };

    try {
      const response = await apiFetch<OrderCommandResultDto>(
        `/api/delivery/assignments/${encodeURIComponent(assignment.id)}/verify-otp`,
        {
          method: 'POST',
          headers: { 'Idempotency-Key': attemptKeyRef.current.key },
          body: bodyPayload,
        },
      );

      clearHandoverInputs();
      setCompletedResult({
        result: response.data,
        earnedPayoutMinor:
          response.data.assignment?.courierPayoutMinor ?? assignment.courierPayoutMinor,
        currency: response.data.order.currency || assignment.currency,
      });
      void emitHeartbeat();
      router.refresh();
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        if (ATTEMPT_REJECTION_CODES.has(error.code)) {
          // Ensure the next submission after an explicit server attempt rejection mints a fresh key.
          attemptKeyRef.current = null;
        }
        setErrorState({
          code: error.code,
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
        if (
          error.code === 'OTP_INVALID' ||
          error.code === 'OTP_ROTATED' ||
          error.code === 'OTP_EXPIRED' ||
          error.code === 'OTP_ATTEMPTS_LIMITED'
        ) {
          setOtpDigits('');
          otpInputRef.current?.focus();
        }
        if (error.code === 'VERSION_CONFLICT' || error.code === 'ORDER_NOT_OUT_FOR_DELIVERY') {
          await reloadActiveOrder();
        }
      } else {
        setErrorState({
          message:
            'Network interruption while verifying OTP. Keep the same code and retry safely without double-counting.',
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-[#3C5750]">Delivery Handover · D04</p>
          <h1 className="qc-tabular text-xl font-semibold text-[#142B26]">
            Verify OTP &amp; complete · {order.orderNumber}
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/delivery/active"
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-4 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Back to Active Trip</span>
          </Link>
          <Link
            href="/delivery/active/fail"
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#F3C5C1] bg-white px-4 text-xs font-semibold text-[#B42318] hover:bg-[#FEF3F2]"
          >
            <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Report Delivery Failure</span>
          </Link>
        </div>
      </div>

      <SocketConnectionBanner onManualRefresh={() => void reloadActiveOrder()} />

      {errorState ? (
        <FormErrorSummary
          title={
            errorState.code === 'OTP_ATTEMPTS_LIMITED' || errorState.code === 'OTP_EXPIRED'
              ? 'Customer OTP must be regenerated'
              : errorState.code === 'OTP_ROTATED'
                ? 'Customer issued a newer OTP'
                : 'Delivery OTP verification failed'
          }
          message={errorState.message}
          correlationId={errorState.correlationId}
        />
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="space-y-5 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6"
        >
          <div className="space-y-1 border-b border-[#D8E4DE] pb-3">
            <div className="flex items-center gap-2">
              <KeyRound aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
              <h2 className="text-base font-semibold text-[#142B26]">
                Customer handover verification
              </h2>
            </div>
            <p className="text-xs leading-5 text-[#3C5750]">
              Ask the customer for the 6-digit Delivery OTP shown on their live tracking page when
              handing over the parcel.
            </p>
          </div>

          <div className="space-y-2">
            <label
              htmlFor="delivery-otp-input"
              className="block text-sm font-semibold text-[#142B26]"
            >
              Customer 6-digit Delivery OTP
            </label>
            <input
              ref={otpInputRef}
              id="delivery-otp-input"
              name="otpCode"
              type="text"
              inputMode="numeric"
              pattern="\d{6}"
              autoComplete="one-time-code"
              maxLength={6}
              required
              disabled={submitting}
              value={normalizedDigits}
              onChange={(event) => handleOtpInputChange(event.target.value)}
              onPaste={(event) => {
                const pasted = event.clipboardData.getData('text');
                if (pasted) {
                  event.preventDefault();
                  handleOtpInputChange(pasted);
                }
              }}
              placeholder="000000"
              aria-describedby="delivery-otp-help"
              className="qc-tabular w-full rounded-lg border border-[#D8E4DE] bg-white px-4 py-3 font-mono text-2xl font-bold tracking-[0.28em] text-[#142B26] placeholder:text-[#94A39E] focus:border-[#075E46]"
            />
            <p id="delivery-otp-help" className="text-xs text-[#3C5750]">
              Leading zeros are preserved. Incorrect guesses lock after 5 tries until the customer
              regenerates their code.
            </p>
          </div>

          {isCodOrder ? (
            <section
              aria-label="Cash on Delivery collection"
              className="space-y-3 rounded-xl border border-[#F2D3A4] bg-[#FFFBEB] p-4 text-[#7A4300]"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <Banknote aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
                  <div>
                    <p className="text-sm font-semibold">Cash on Delivery — Collect cash first</p>
                    <p className="text-xs leading-5">
                      Collect the exact payable total before confirming completion.
                    </p>
                  </div>
                </div>
                <p className="qc-tabular shrink-0 text-lg font-bold text-[#142B26]">
                  {formattedTotal}
                </p>
              </div>

              <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border border-[#F2D3A4] bg-white px-3.5 py-2.5 text-xs font-semibold text-[#142B26]">
                <input
                  type="checkbox"
                  checked={codConfirmed}
                  disabled={submitting}
                  onChange={(event) => {
                    setCodConfirmed(event.target.checked);
                    if (errorState?.code === 'COD_CONFIRMATION_REQUIRED') {
                      setErrorState(null);
                    }
                  }}
                  className="h-4 w-4 accent-[#075E46]"
                />
                <span>I confirm that I have collected {formattedTotal} from the customer.</span>
              </label>
            </section>
          ) : (
            <section
              aria-label="Online payment verification status"
              className="flex items-start gap-2.5 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-4 text-xs text-[#0E4E31]"
            >
              <CreditCard aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="space-y-0.5">
                <p className="font-semibold">Paid via Stripe — no cash collection required</p>
                <p className="leading-5">
                  This order was already settled online. Confirming the 6-digit OTP completes
                  delivery immediately.
                </p>
              </div>
            </section>
          )}

          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[#D8E4DE] pt-4">
            <Link
              href="/delivery/active"
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
            >
              Cancel
            </Link>
            <button
              type="submit"
              disabled={
                submitting || normalizedDigits.length !== 6 || (isCodOrder && !codConfirmed)
              }
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
              <span>{submitting ? 'Verifying OTP...' : 'Verify OTP & Complete Delivery'}</span>
            </button>
          </div>
        </form>

        <aside className="space-y-4">
          <section className="rounded-xl border border-[#D8E4DE] bg-white p-5">
            <h2 className="border-b border-[#D8E4DE] pb-3 text-base font-semibold text-[#142B26]">
              Assignment &amp; settlement summary
            </h2>
            <dl className="mt-3 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#3C5750]">Order number</dt>
                <dd className="qc-tabular font-mono font-semibold text-[#142B26]">
                  {order.orderNumber}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#3C5750]">Current status</dt>
                <dd className="font-semibold text-[#142B26]">
                  {formatOrderStatusLabel(order.orderStatus)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#3C5750]">Assignment version</dt>
                <dd className="qc-tabular font-medium text-[#142B26]">
                  Attempt #{assignment.attemptNumber} · v{assignment.version}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#3C5750]">Payment method</dt>
                <dd className="font-semibold text-[#142B26]">
                  {formatPaymentMethodLabel(order.paymentMethod)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#3C5750]">Order payable total</dt>
                <dd className="qc-tabular font-semibold text-[#142B26]">{formattedTotal}</dd>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-[#D8E4DE] pt-2.5">
                <dt className="text-[#3C5750]">Locked payout</dt>
                <dd className="qc-tabular text-sm font-bold text-[#075E46]">
                  {formatMinorMoney(assignment.courierPayoutMinor, assignment.currency)}
                </dd>
              </div>
            </dl>
          </section>

          <section className="rounded-xl border border-[#D8E4DE] bg-white p-5">
            <div className="flex items-center gap-2 border-b border-[#D8E4DE] pb-3">
              <MapPin aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
              <h2 className="text-base font-semibold text-[#142B26]">Recipient &amp; drop-off</h2>
            </div>
            <div className="mt-3 space-y-1.5 text-sm text-[#142B26]">
              <p className="font-semibold">{order.customerName}</p>
              <p className="qc-tabular flex items-center gap-1.5 text-xs font-medium text-[#075E46]">
                <Phone aria-hidden="true" className="h-3.5 w-3.5" />
                <span>{order.contactPhone}</span>
              </p>
              <p className="pt-1 text-xs leading-5 text-[#3C5750]">
                {order.deliveryAddress.line1}
                {order.deliveryAddress.line2 ? `, ${order.deliveryAddress.line2}` : ''},{' '}
                {order.deliveryAddress.city}, {order.deliveryAddress.state}{' '}
                {order.deliveryAddress.postalCode}
              </p>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
