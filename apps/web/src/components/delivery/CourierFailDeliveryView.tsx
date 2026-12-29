'use client';

import { AlertTriangle, ArrowLeft, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  FAILURE_REASON_TYPES,
  type CourierActiveOrderDto,
  type CourierFailDeliveryInput,
  type FailureReasonType,
  type OrderCommandResultDto,
} from '@quickcart/contracts';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { createClientIdempotencyKey } from '@/lib/client/checkout-draft';
import { formatOrderStatusLabel } from '@/lib/client/store-format';

interface CourierFailDeliveryViewProps {
  initialActiveOrder: CourierActiveOrderDto;
}

const FAILURE_REASON_LABELS: Record<FailureReasonType, { title: string; description: string }> = {
  CustomerUnavailable: {
    title: 'Customer unavailable',
    description: 'Recipient did not answer phone or door after waiting attempts.',
  },
  WrongAddress: {
    title: 'Wrong or inaccessible address',
    description:
      'Street unit, building access, or drop-off location could not be found or reached.',
  },
  VehicleIssue: {
    title: 'Vehicle or transit issue',
    description: 'Delivery vehicle issue or transit incident prevented safe completion.',
  },
  Other: {
    title: 'Other operational reason',
    description: 'Provide clear notes describing why delivery failed.',
  },
};

export function CourierFailDeliveryView({ initialActiveOrder }: CourierFailDeliveryViewProps) {
  const router = useRouter();
  const order = initialActiveOrder.order;
  const assignment = initialActiveOrder.assignment;

  const [reasonType, setReasonType] = useState<FailureReasonType>('CustomerUnavailable');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorState, setErrorState] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);
  const [idempotencyKey] = useState<string>(() => createClientIdempotencyKey());

  if (initialActiveOrder.custodyResolutionPending && assignment) {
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
              <h1 className="text-base font-semibold">Delivery failure already recorded</h1>
              <p className="text-xs leading-5">
                Attempt #{assignment.attemptNumber} is awaiting administrator custody verification.
                Customer details are hidden until goods custody resolves.
              </p>
            </div>
          </div>
        </section>
      </div>
    );
  }

  const canFail =
    order !== null &&
    assignment !== null &&
    (order.orderStatus === 'PickedUp' || order.orderStatus === 'OutForDelivery');

  if (!canFail || !order || !assignment) {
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
            Delivery failure cannot be reported right now
          </h1>
          <p className="mt-1 text-xs text-[#3C5750]">
            {order
              ? `Order ${order.orderNumber} is currently "${formatOrderStatusLabel(order.orderStatus)}". Failures may only be reported after physical pickup (PickedUp or OutForDelivery).`
              : 'You do not currently have an active picked-up trip.'}
          </p>
        </section>
      </div>
    );
  }

  const requiresNotes = reasonType === 'Other';
  const trimmedNotes = notes.trim();
  const notesValid = !requiresNotes || trimmedNotes.length >= 3;

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (submitting || !notesValid) {
      if (!notesValid) {
        setErrorState({
          message: 'Please provide at least 3 characters of failure notes when selecting "Other".',
        });
      }
      return;
    }

    setSubmitting(true);
    setErrorState(null);

    const payload: CourierFailDeliveryInput = {
      reasonType,
      ...(trimmedNotes.length > 0 ? { notes: trimmedNotes } : {}),
      expectedVersion: assignment.version,
    };

    try {
      await apiFetch<OrderCommandResultDto>(
        `/api/delivery/assignments/${encodeURIComponent(assignment.id)}/fail`,
        {
          method: 'POST',
          headers: { 'Idempotency-Key': idempotencyKey },
          body: payload,
        },
      );
      router.push('/delivery/active');
      router.refresh();
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setErrorState({ message: 'Unable to record delivery failure right now.' });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-[#3C5750]">Failure Exception · D05</p>
          <h1 className="text-xl font-semibold text-[#142B26]">
            Report failed delivery · {order.orderNumber}
          </h1>
        </div>
        <Link
          href="/delivery/active"
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-4 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
        >
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Back to Active Trip</span>
        </Link>
      </div>

      {errorState ? (
        <FormErrorSummary
          title="Could not report delivery failure"
          message={errorState.message}
          correlationId={errorState.correlationId}
        />
      ) : null}

      <section className="rounded-xl border border-[#F2D3A4] bg-[#FFFBEB] p-4 text-xs text-[#7A4300]">
        <div className="flex items-start gap-2.5">
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <p className="leading-5">
            Submitting a delivery failure immediately stops GPS sharing, invalidates any active
            customer handover OTP, hides customer contact details, and holds your courier assignment
            lock until a store administrator reconciles returned/damaged goods.
          </p>
        </div>
      </section>

      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="space-y-5 rounded-xl border border-[#D8E4DE] bg-white p-5"
      >
        <fieldset className="space-y-2.5">
          <legend className="text-sm font-semibold text-[#142B26]">
            Select delivery failure reason
          </legend>
          <div className="space-y-2">
            {FAILURE_REASON_TYPES.map((code) => {
              const info = FAILURE_REASON_LABELS[code];
              const selected = reasonType === code;
              return (
                <label
                  key={code}
                  className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3.5 transition-colors ${
                    selected
                      ? 'border-[#075E46] bg-[#EBF5F0]/60'
                      : 'border-[#D8E4DE] bg-white hover:border-[#075E46]/50'
                  }`}
                >
                  <input
                    type="radio"
                    name="failureReasonType"
                    value={code}
                    checked={selected}
                    onChange={() => setReasonType(code)}
                    className="mt-0.5 h-4 w-4 accent-[#075E46]"
                  />
                  <div>
                    <p className="text-sm font-semibold text-[#142B26]">{info.title}</p>
                    <p className="text-xs text-[#3C5750]">{info.description}</p>
                  </div>
                </label>
              );
            })}
          </div>
        </fieldset>

        <div>
          <label
            htmlFor="failure-notes"
            className="mb-1.5 block text-sm font-semibold text-[#142B26]"
          >
            Operational notes {requiresNotes ? '(required)' : '(optional)'}
          </label>
          <textarea
            id="failure-notes"
            rows={3}
            maxLength={500}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder={
              requiresNotes
                ? 'Describe why delivery could not be completed (minimum 3 characters)...'
                : 'Add gate details, call attempt notes, or parcel condition observations...'
            }
            className="w-full rounded-lg border border-[#D8E4DE] bg-white p-3 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
          />
          <p className="mt-1 text-xs text-[#3C5750]">{notes.length}/500 characters</p>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[#D8E4DE] pt-4">
          <Link
            href="/delivery/active"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            Cancel
          </Link>
          <button
            type="submit"
            disabled={submitting || !notesValid}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#B42318] px-5 text-sm font-semibold text-white hover:bg-[#912018] disabled:opacity-60"
          >
            <AlertTriangle aria-hidden="true" className="h-4 w-4" />
            <span>{submitting ? 'Submitting Failure...' : 'Confirm Failed Delivery'}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
