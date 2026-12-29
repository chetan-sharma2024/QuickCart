'use client';

import { CheckCircle2, Lock, Radio, WifiOff } from 'lucide-react';
import { useState } from 'react';
import type { CourierAvailabilityDto, CourierAvailabilityPatchInput } from '@quickcart/contracts';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { useSocketContext } from '@/components/providers/SocketProvider';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { formatOrderTimestamp } from '@/lib/client/store-format';

interface CourierAvailabilityToggleProps {
  initialAvailability: CourierAvailabilityDto;
  onUpdated?: (next: CourierAvailabilityDto) => void;
}

export function CourierAvailabilityToggle({
  initialAvailability,
  onUpdated,
}: CourierAvailabilityToggleProps) {
  const { connectionState, emitHeartbeat } = useSocketContext();
  const [availability, setAvailability] = useState<CourierAvailabilityDto>(initialAvailability);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);

  const hasActiveTripLock = Boolean(availability.activeAssignmentId || availability.activeOrderId);
  const isSocketConnected = connectionState === 'connected';

  const handleToggle = async (): Promise<void> => {
    if (saving) {
      return;
    }
    const desired = !availability.isAvailable;
    if (desired && hasActiveTripLock) {
      setErrorState({
        message:
          'You already have an active trip assignment lock. Complete or await revocation first.',
      });
      return;
    }

    setSaving(true);
    setErrorState(null);
    setStatusMessage(null);

    const payload: CourierAvailabilityPatchInput = {
      isAvailable: desired,
      expectedVersion: availability.version,
    };

    try {
      const response = await apiFetch<CourierAvailabilityDto>('/api/delivery/availability', {
        method: 'PATCH',
        body: payload,
      });

      let updated = response.data;

      // Sync socket room membership immediately instead of waiting for periodic 25s heartbeat.
      const ack = await emitHeartbeat();
      if (ack) {
        updated = {
          ...updated,
          isOnline: true,
          eligibleToClaim: ack.eligibleToClaim,
          lastSeenAt: ack.serverTime,
        };
      }

      setAvailability(updated);
      onUpdated?.(updated);
      setStatusMessage(
        updated.isAvailable
          ? 'You are marked available to receive delivery offers.'
          : 'You are marked unavailable; open offer broadcasts are paused.',
      );
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setErrorState({ message: 'Unable to update availability right now.' });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      aria-label="Courier availability controls"
      className="rounded-xl border border-[#D8E4DE] bg-white p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-[#142B26]">Offer availability</h2>
            <span
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-semibold ${
                availability.isAvailable
                  ? 'border-[#B7E4C7] bg-[#ECFDF3] text-[#0E4E31]'
                  : 'border-[#D8E4DE] bg-[#F7FAF8] text-[#3C5750]'
              }`}
            >
              {availability.isAvailable ? 'Available' : 'Unavailable'}
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium ${
                isSocketConnected || availability.isOnline
                  ? 'border-[#B7E4C7] bg-[#F7FAF8] text-[#075E46]'
                  : 'border-[#F2D3A4] bg-[#FFFBEB] text-[#7A4300]'
              }`}
            >
              {isSocketConnected || availability.isOnline ? (
                <>
                  <Radio aria-hidden="true" className="h-3 w-3" />
                  <span>Online</span>
                </>
              ) : (
                <>
                  <WifiOff aria-hidden="true" className="h-3 w-3" />
                  <span>Heartbeat pending</span>
                </>
              )}
            </span>
          </div>

          <p className="text-xs text-[#3C5750]">
            {hasActiveTripLock
              ? 'Active trip lock engaged — availability cannot be switched on until your current assignment finishes or is revoked.'
              : `Last heartbeat: ${formatOrderTimestamp(availability.lastSeenAt)} · Account v${availability.version}`}
          </p>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={availability.isAvailable}
          disabled={saving || (hasActiveTripLock && !availability.isAvailable)}
          onClick={() => void handleToggle()}
          className={`inline-flex min-h-[44px] min-w-[156px] shrink-0 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold transition-colors disabled:opacity-60 ${
            availability.isAvailable
              ? 'border border-[#D8E4DE] bg-white text-[#142B26] hover:border-[#B42318] hover:text-[#B42318]'
              : 'bg-[#075E46] text-white hover:bg-[#054936]'
          }`}
        >
          {hasActiveTripLock && !availability.isAvailable ? (
            <>
              <Lock aria-hidden="true" className="h-4 w-4" />
              <span>Trip Lock Active</span>
            </>
          ) : saving ? (
            <span>Saving...</span>
          ) : availability.isAvailable ? (
            <span>Go Unavailable</span>
          ) : (
            <span>Go Available</span>
          )}
        </button>
      </div>

      {statusMessage ? (
        <div
          role="status"
          className="mt-3 flex items-center gap-2 rounded-lg border border-[#B7E4C7] bg-[#ECFDF3] px-3 py-2 text-xs font-medium text-[#0E4E31]"
        >
          <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      ) : null}

      {errorState ? (
        <div className="mt-3">
          <FormErrorSummary
            title="Availability update rejected"
            message={errorState.message}
            correlationId={errorState.correlationId}
          />
        </div>
      ) : null}
    </section>
  );
}
