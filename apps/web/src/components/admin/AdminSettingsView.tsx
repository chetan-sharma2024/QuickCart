'use client';

import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  CreditCard,
  Plus,
  RefreshCw,
  Save,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useMemo, useState, type FormEvent } from 'react';
import {
  SUPPORTED_STORE_CURRENCIES,
  isValidIanaTimeZone,
  type ApiErrorDetail,
  type BusinessHoursSlot,
  type GeoPoint,
  type PaymentMethod,
  type StoreSettingsView,
  type UpdateStoreSettingsInput,
} from '@quickcart/contracts';
import {
  ApiRequestError,
  apiFetch,
  clearClientSensitiveState,
  formatUtcDateTime,
} from '@/lib/client/api';
import {
  DAY_NAMES,
  computeSettingsDiff,
  formatDistanceLabel,
  formatMinorMoney,
  minorToMajorInputString,
  minutesToTimeString,
  parseMajorInputToMinor,
  timeStringToMinutes,
} from '@/lib/client/store-format';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { LeafletPinMap } from '@/components/maps/LeafletPinMap';

interface AdminSettingsViewProps {
  initialSettings: StoreSettingsView;
  stripeProviderReady: boolean;
}

interface BusinessHourDraftRow {
  id: string;
  day: number;
  startTime: string;
  endTime: string;
}

interface SettingsDraftState {
  name: string;
  contactPhone: string;
  contactEmail: string;
  location: GeoPoint | undefined;
  deliveryRadiusMeters: string;
  currency: string;
  timeZone: string;
  businessHours: BusinessHourDraftRow[];
  isOrderingEnabled: boolean;
  closedReason: string;
  minimumSubtotalMajor: string;
  deliveryFeeMajor: string;
  freeDeliveryThresholdMajor: string;
  enabledPaymentMethods: PaymentMethod[];
  courierPayoutMajor: string;
  reservationMinutes: string;
  offerMinutes: string;
  staleLocationSeconds: string;
}

const COMMON_TIMEZONES: readonly string[] = [
  'Asia/Kolkata',
  'UTC',
  'Asia/Dubai',
  'Asia/Singapore',
  'Europe/London',
  'America/New_York',
];

const FIELD_ID_MAP: Record<string, string> = {
  name: 'store-name',
  contactPhone: 'store-contact-phone',
  contactEmail: 'store-contact-email',
  location: 'store-pin-lat',
  deliveryRadiusMeters: 'store-radius-meters',
  currency: 'store-currency',
  timeZone: 'store-timezone',
  businessHours: 'store-hours-section',
  isOrderingEnabled: 'store-ordering-enabled',
  closedReason: 'store-closed-reason',
  minimumSubtotalMinor: 'store-min-subtotal',
  deliveryFeeMinor: 'store-delivery-fee',
  freeDeliveryThresholdMinor: 'store-free-threshold',
  enabledPaymentMethods: 'store-payment-cod',
  courierPayoutMinor: 'store-courier-payout',
  reservationMinutes: 'store-reservation-minutes',
  offerMinutes: 'store-offer-minutes',
  staleLocationSeconds: 'store-stale-seconds',
};

function createDraftFromSettings(settings: StoreSettingsView): SettingsDraftState {
  return {
    name: settings.name,
    contactPhone: settings.contactPhone ?? '',
    contactEmail: settings.contactEmail ?? '',
    location: settings.location,
    deliveryRadiusMeters: String(settings.deliveryRadiusMeters),
    currency: settings.currency,
    timeZone: settings.timeZone,
    businessHours: settings.businessHours.map((slot, index) => ({
      id: `slot-${index}-${slot.day}-${slot.startMinute}`,
      day: slot.day,
      startTime: minutesToTimeString(slot.startMinute),
      endTime: minutesToTimeString(slot.endMinute),
    })),
    isOrderingEnabled: settings.isOrderingEnabled,
    closedReason: settings.closedReason ?? '',
    minimumSubtotalMajor: minorToMajorInputString(settings.minimumSubtotalMinor),
    deliveryFeeMajor: minorToMajorInputString(settings.deliveryFeeMinor),
    freeDeliveryThresholdMajor: minorToMajorInputString(settings.freeDeliveryThresholdMinor),
    enabledPaymentMethods: [...settings.enabledPaymentMethods],
    courierPayoutMajor: minorToMajorInputString(settings.courierPayoutMinor),
    reservationMinutes: String(settings.reservationMinutes),
    offerMinutes: String(settings.offerMinutes),
    staleLocationSeconds: String(settings.staleLocationSeconds),
  };
}

function parsePositiveIntInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const num = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(num) ? num : null;
}

export function AdminSettingsView({
  initialSettings,
  stripeProviderReady,
}: AdminSettingsViewProps) {
  const router = useRouter();
  const [baseline, setBaseline] = useState<StoreSettingsView>(initialSettings);
  const [draft, setDraft] = useState<SettingsDraftState>(() =>
    createDraftFromSettings(initialSettings),
  );
  const [saving, setSaving] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [saveSuccessMessage, setSaveSuccessMessage] = useState<string | null>(null);
  const [formError, setFormError] = useState<{
    title: string;
    message: string;
    details?: ApiErrorDetail[];
    correlationId?: string;
    isVersionConflict?: boolean;
  } | null>(null);

  const parsedSlotsResult = useMemo(() => {
    const errors: string[] = [];
    const slots: BusinessHoursSlot[] = [];

    for (let i = 0; i < draft.businessHours.length; i += 1) {
      const row = draft.businessHours[i];
      if (!row) {
        continue;
      }
      const startMinute = timeStringToMinutes(row.startTime);
      const endMinute = timeStringToMinutes(row.endTime);
      if (startMinute === null || endMinute === null) {
        errors.push(`Schedule row ${i + 1}: enter valid HH:MM times (00:00–24:00).`);
        continue;
      }
      if (endMinute <= startMinute) {
        errors.push(
          `Schedule row ${i + 1} (${DAY_NAMES[row.day] ?? 'Day'}): closing time must be after opening time. Split overnight hours across midnight (00:00–24:00).`,
        );
        continue;
      }
      slots.push({
        day: row.day,
        startMinute,
        endMinute,
      });
    }

    const sorted = [...slots].sort((a, b) => a.day - b.day || a.startMinute - b.startMinute);
    for (let i = 1; i < sorted.length; i += 1) {
      const prev = sorted[i - 1];
      const curr = sorted[i];
      if (prev && curr && prev.day === curr.day && curr.startMinute < prev.endMinute) {
        errors.push(
          `${DAY_NAMES[curr.day] ?? 'Day'} schedule slots cannot overlap (${minutesToTimeString(prev.startMinute)}–${minutesToTimeString(prev.endMinute)} overlaps ${minutesToTimeString(curr.startMinute)}–${minutesToTimeString(curr.endMinute)}).`,
        );
      }
    }

    return { slots: sorted, errors };
  }, [draft.businessHours]);

  const parsedDraftNumbers = useMemo(() => {
    const deliveryRadiusMeters = parsePositiveIntInput(draft.deliveryRadiusMeters);
    const minimumSubtotalMinor = parseMajorInputToMinor(draft.minimumSubtotalMajor);
    const deliveryFeeMinor = parseMajorInputToMinor(draft.deliveryFeeMajor);
    const freeDeliveryThresholdMinor = parseMajorInputToMinor(draft.freeDeliveryThresholdMajor);
    const courierPayoutMinor = parseMajorInputToMinor(draft.courierPayoutMajor);
    const reservationMinutes = parsePositiveIntInput(draft.reservationMinutes);
    const offerMinutes = parsePositiveIntInput(draft.offerMinutes);
    const staleLocationSeconds = parsePositiveIntInput(draft.staleLocationSeconds);

    return {
      deliveryRadiusMeters,
      minimumSubtotalMinor,
      deliveryFeeMinor,
      freeDeliveryThresholdMinor,
      courierPayoutMinor,
      reservationMinutes,
      offerMinutes,
      staleLocationSeconds,
    };
  }, [draft]);

  const diffPreview = useMemo(() => {
    const nums = parsedDraftNumbers;
    return computeSettingsDiff(baseline, {
      name: draft.name.trim(),
      contactPhone: draft.contactPhone.trim() || null,
      contactEmail: draft.contactEmail.trim() || null,
      location: draft.location,
      deliveryRadiusMeters: nums.deliveryRadiusMeters ?? baseline.deliveryRadiusMeters,
      currency: draft.currency.trim().toUpperCase(),
      timeZone: draft.timeZone.trim(),
      businessHours:
        parsedSlotsResult.errors.length === 0 ? parsedSlotsResult.slots : baseline.businessHours,
      isOrderingEnabled: draft.isOrderingEnabled,
      closedReason: draft.closedReason.trim() || null,
      minimumSubtotalMinor: nums.minimumSubtotalMinor ?? baseline.minimumSubtotalMinor,
      deliveryFeeMinor: nums.deliveryFeeMinor ?? baseline.deliveryFeeMinor,
      freeDeliveryThresholdMinor:
        nums.freeDeliveryThresholdMinor ?? baseline.freeDeliveryThresholdMinor,
      enabledPaymentMethods: draft.enabledPaymentMethods,
      courierPayoutMinor: nums.courierPayoutMinor ?? baseline.courierPayoutMinor,
      reservationMinutes: nums.reservationMinutes ?? baseline.reservationMinutes,
      offerMinutes: nums.offerMinutes ?? baseline.offerMinutes,
      staleLocationSeconds: nums.staleLocationSeconds ?? baseline.staleLocationSeconds,
    });
  }, [baseline, draft, parsedDraftNumbers, parsedSlotsResult]);

  const handleTogglePaymentMethod = (method: PaymentMethod): void => {
    setDraft((prev) => {
      const exists = prev.enabledPaymentMethods.includes(method);
      const next = exists
        ? prev.enabledPaymentMethods.filter((item) => item !== method)
        : [...prev.enabledPaymentMethods, method];
      return { ...prev, enabledPaymentMethods: next };
    });
  };

  const handleAddHourSlot = (): void => {
    setDraft((prev) => ({
      ...prev,
      businessHours: [
        ...prev.businessHours,
        {
          id: `slot-new-${Date.now()}-${prev.businessHours.length}`,
          day: 1,
          startTime: '09:00',
          endTime: '21:00',
        },
      ],
    }));
  };

  const handleApplyDailyStandardHours = (): void => {
    setDraft((prev) => ({
      ...prev,
      businessHours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
        id: `slot-std-${day}-${Date.now()}`,
        day,
        startTime: '09:00',
        endTime: '21:00',
      })),
    }));
  };

  const handleRemoveHourSlot = (rowId: string): void => {
    setDraft((prev) => ({
      ...prev,
      businessHours: prev.businessHours.filter((row) => row.id !== rowId),
    }));
  };

  const handleUpdateHourSlot = (
    rowId: string,
    patch: Partial<Omit<BusinessHourDraftRow, 'id'>>,
  ): void => {
    setDraft((prev) => ({
      ...prev,
      businessHours: prev.businessHours.map((row) =>
        row.id === rowId ? { ...row, ...patch } : row,
      ),
    }));
  };

  const handleReloadLatest = async (discardUnsavedEdits = false): Promise<void> => {
    if (reloading) {
      return;
    }
    setReloading(true);
    setSaveSuccessMessage(null);
    try {
      const res = await apiFetch<StoreSettingsView>('/api/admin/settings');
      setBaseline(res.data);
      if (discardUnsavedEdits) {
        setDraft(createDraftFromSettings(res.data));
        setFormError(null);
        setSaveSuccessMessage(
          `Loaded latest server settings (v${res.data.version}) and reset form inputs.`,
        );
      } else {
        setFormError(null);
        setSaveSuccessMessage(
          `Reloaded server settings baseline (v${res.data.version}). Your unsaved form edits were preserved — review the diff below before saving.`,
        );
      }
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        if (error.status === 401) {
          clearClientSensitiveState();
          router.push('/login?reason=session_expired');
          return;
        }
        setFormError({
          title: 'Failed to reload latest settings',
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setFormError({
          title: 'Failed to reload latest settings',
          message: 'Unable to fetch the latest store configuration right now.',
        });
      }
    } finally {
      setReloading(false);
    }
  };

  const validateClientDraft = (): {
    valid: boolean;
    details: ApiErrorDetail[];
    payload?: UpdateStoreSettingsInput;
  } => {
    const details: ApiErrorDetail[] = [];
    const trimmedName = draft.name.trim();
    if (trimmedName.length < 2 || trimmedName.length > 120) {
      details.push({
        field: 'name',
        code: 'VALIDATION_ERROR',
        message: 'Store name must be between 2 and 120 characters.',
      });
    }

    const nums = parsedDraftNumbers;
    if (
      nums.deliveryRadiusMeters === null ||
      nums.deliveryRadiusMeters <= 0 ||
      nums.deliveryRadiusMeters > 100_000
    ) {
      details.push({
        field: 'deliveryRadiusMeters',
        code: 'VALIDATION_ERROR',
        message: 'Delivery radius must be a positive integer up to 100,000 meters.',
      });
    }

    const trimmedTz = draft.timeZone.trim();
    if (!isValidIanaTimeZone(trimmedTz)) {
      details.push({
        field: 'timeZone',
        code: 'VALIDATION_ERROR',
        message: 'Enter a valid IANA time zone (e.g. Asia/Kolkata).',
      });
    }

    for (const msg of parsedSlotsResult.errors) {
      details.push({
        field: 'businessHours',
        code: 'VALIDATION_ERROR',
        message: msg,
      });
    }

    if (nums.minimumSubtotalMinor === null) {
      details.push({
        field: 'minimumSubtotalMinor',
        code: 'VALIDATION_ERROR',
        message: 'Minimum subtotal must be a valid non-negative amount (max 2 decimal places).',
      });
    }
    if (nums.deliveryFeeMinor === null) {
      details.push({
        field: 'deliveryFeeMinor',
        code: 'VALIDATION_ERROR',
        message: 'Delivery fee must be a valid non-negative amount (max 2 decimal places).',
      });
    }
    if (nums.freeDeliveryThresholdMinor === null) {
      details.push({
        field: 'freeDeliveryThresholdMinor',
        code: 'VALIDATION_ERROR',
        message:
          'Free delivery threshold must be a valid non-negative amount (max 2 decimal places).',
      });
    }
    if (nums.courierPayoutMinor === null) {
      details.push({
        field: 'courierPayoutMinor',
        code: 'VALIDATION_ERROR',
        message: 'Courier payout must be a valid non-negative amount (max 2 decimal places).',
      });
    }
    if (
      nums.reservationMinutes === null ||
      nums.reservationMinutes < 1 ||
      nums.reservationMinutes > 1440
    ) {
      details.push({
        field: 'reservationMinutes',
        code: 'VALIDATION_ERROR',
        message: 'Reservation minutes must be an integer between 1 and 1440.',
      });
    }
    if (nums.offerMinutes === null || nums.offerMinutes < 1 || nums.offerMinutes > 1440) {
      details.push({
        field: 'offerMinutes',
        code: 'VALIDATION_ERROR',
        message: 'Offer expiry minutes must be an integer between 1 and 1440.',
      });
    }
    if (
      nums.staleLocationSeconds === null ||
      nums.staleLocationSeconds < 5 ||
      nums.staleLocationSeconds > 3600
    ) {
      details.push({
        field: 'staleLocationSeconds',
        code: 'VALIDATION_ERROR',
        message: 'Stale location seconds must be an integer between 5 and 3600.',
      });
    }

    if (draft.isOrderingEnabled) {
      if (!draft.location) {
        details.push({
          field: 'location',
          code: 'SETTINGS_INVALID',
          message: 'Select and confirm a store map pin before enabling ordering.',
        });
      }
      if (parsedSlotsResult.slots.length === 0) {
        details.push({
          field: 'businessHours',
          code: 'SETTINGS_INVALID',
          message: 'Configure at least one business hours slot before enabling ordering.',
        });
      }
      if (draft.enabledPaymentMethods.length === 0) {
        details.push({
          field: 'enabledPaymentMethods',
          code: 'SETTINGS_INVALID',
          message: 'Select at least one payment method before enabling ordering.',
        });
      }
    }

    if (details.length > 0) {
      return { valid: false, details };
    }

    const payload: UpdateStoreSettingsInput = {
      expectedVersion: baseline.version,
    };

    if (trimmedName !== baseline.name) {
      payload.name = trimmedName;
    }

    const nextPhone = draft.contactPhone.trim();
    if ((baseline.contactPhone ?? '') !== nextPhone) {
      payload.contactPhone = nextPhone.length > 0 ? nextPhone : null;
    }

    const nextEmail = draft.contactEmail.trim();
    if ((baseline.contactEmail ?? '') !== nextEmail) {
      payload.contactEmail = nextEmail.length > 0 ? nextEmail : null;
    }

    const baseCoords = baseline.location?.coordinates;
    const nextCoords = draft.location?.coordinates;
    if (
      nextCoords &&
      (!baseCoords || baseCoords[0] !== nextCoords[0] || baseCoords[1] !== nextCoords[1])
    ) {
      payload.location = draft.location;
    }

    if (
      nums.deliveryRadiusMeters !== null &&
      nums.deliveryRadiusMeters !== baseline.deliveryRadiusMeters
    ) {
      payload.deliveryRadiusMeters = nums.deliveryRadiusMeters;
    }

    const nextCurrency = draft.currency.trim().toUpperCase();
    if (nextCurrency !== baseline.currency) {
      payload.currency = nextCurrency;
    }

    if (trimmedTz !== baseline.timeZone) {
      payload.timeZone = trimmedTz;
    }

    if (JSON.stringify(parsedSlotsResult.slots) !== JSON.stringify(baseline.businessHours)) {
      payload.businessHours = parsedSlotsResult.slots;
    }

    if (draft.isOrderingEnabled !== baseline.isOrderingEnabled) {
      payload.isOrderingEnabled = draft.isOrderingEnabled;
    }

    const nextClosedReason = draft.closedReason.trim();
    if ((baseline.closedReason ?? '') !== nextClosedReason) {
      payload.closedReason = nextClosedReason.length > 0 ? nextClosedReason : null;
    }

    if (
      nums.minimumSubtotalMinor !== null &&
      nums.minimumSubtotalMinor !== baseline.minimumSubtotalMinor
    ) {
      payload.minimumSubtotalMinor = nums.minimumSubtotalMinor;
    }

    if (nums.deliveryFeeMinor !== null && nums.deliveryFeeMinor !== baseline.deliveryFeeMinor) {
      payload.deliveryFeeMinor = nums.deliveryFeeMinor;
    }

    if (
      nums.freeDeliveryThresholdMinor !== null &&
      nums.freeDeliveryThresholdMinor !== baseline.freeDeliveryThresholdMinor
    ) {
      payload.freeDeliveryThresholdMinor = nums.freeDeliveryThresholdMinor;
    }

    const sortedBaselineMethods = [...baseline.enabledPaymentMethods].sort();
    const sortedNextMethods = [...draft.enabledPaymentMethods].sort();
    if (JSON.stringify(sortedNextMethods) !== JSON.stringify(sortedBaselineMethods)) {
      payload.enabledPaymentMethods = draft.enabledPaymentMethods;
    }

    if (
      nums.courierPayoutMinor !== null &&
      nums.courierPayoutMinor !== baseline.courierPayoutMinor
    ) {
      payload.courierPayoutMinor = nums.courierPayoutMinor;
    }

    if (
      nums.reservationMinutes !== null &&
      nums.reservationMinutes !== baseline.reservationMinutes
    ) {
      payload.reservationMinutes = nums.reservationMinutes;
    }

    if (nums.offerMinutes !== null && nums.offerMinutes !== baseline.offerMinutes) {
      payload.offerMinutes = nums.offerMinutes;
    }

    if (
      nums.staleLocationSeconds !== null &&
      nums.staleLocationSeconds !== baseline.staleLocationSeconds
    ) {
      payload.staleLocationSeconds = nums.staleLocationSeconds;
    }

    return { valid: true, details: [], payload };
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (saving) {
      return;
    }

    setSaveSuccessMessage(null);
    const validated = validateClientDraft();
    if (!validated.valid || !validated.payload) {
      setFormError({
        title: 'Store configuration requires attention',
        message: validated.details[0]?.message ?? 'Review the highlighted configuration fields.',
        details: validated.details,
      });
      return;
    }

    if (diffPreview.length === 0) {
      setFormError({
        title: 'No changes to save',
        message: 'Modify at least one rule or setting before saving.',
      });
      return;
    }

    setSaving(true);
    setFormError(null);

    try {
      const res = await apiFetch<StoreSettingsView>('/api/admin/settings', {
        method: 'PATCH',
        body: validated.payload,
      });
      setBaseline(res.data);
      setDraft(createDraftFromSettings(res.data));
      setSaveSuccessMessage(
        `Store settings saved (version v${res.data.version}). New rules apply only to future quotes, orders, and dispatch assignments.`,
      );
      router.refresh();
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        if (error.status === 401) {
          clearClientSensitiveState();
          router.push('/login?reason=session_expired');
          return;
        }
        const isConflict = error.code === 'VERSION_CONFLICT';
        setFormError({
          title: isConflict
            ? 'Concurrent settings update conflict (unsaved edits preserved)'
            : 'Could not save store settings',
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
          isVersionConflict: isConflict,
        });
      } else {
        setFormError({
          title: 'Could not save store settings',
          message:
            'An unexpected error occurred while saving settings. Your edits remain on screen.',
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const radiusPreviewMeters =
    parsedDraftNumbers.deliveryRadiusMeters && parsedDraftNumbers.deliveryRadiusMeters > 0
      ? parsedDraftNumbers.deliveryRadiusMeters
      : undefined;

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[#3C5750]">Store configuration (M16)</p>
          <h1 className="text-2xl font-semibold tracking-tight text-[#142B26]">
            Store settings &amp; serviceability
          </h1>
          <p className="text-sm text-[#3C5750]">
            Configure store identity, delivery zone pin, schedule, thresholds, fees, payment
            methods, and dispatch timeouts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="rounded-lg border border-[#D8E4DE] bg-white px-3 py-2 text-xs text-[#3C5750]">
            <span>Current version: </span>
            <span className="qc-tabular font-semibold text-[#142B26]">v{baseline.version}</span>
            <span className="mx-1.5" aria-hidden="true">
              ·
            </span>
            <span>Updated {formatUtcDateTime(baseline.updatedAt)}</span>
          </div>
          <button
            type="button"
            onClick={() => void handleReloadLatest(false)}
            disabled={reloading || saving}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
          >
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
            <span>{reloading ? 'Reloading...' : 'Reload latest'}</span>
          </button>
        </div>
      </div>

      {saveSuccessMessage ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-4 text-sm text-[#0E4E31]"
        >
          <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#16794B]" />
          <span>{saveSuccessMessage}</span>
        </div>
      ) : null}

      {formError ? (
        <div className="space-y-3">
          <FormErrorSummary
            title={formError.title}
            message={formError.message}
            details={formError.details}
            correlationId={formError.correlationId}
            fieldIdMap={FIELD_ID_MAP}
          />
          {formError.isVersionConflict ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F6D3A8] bg-[#FEF6EE] p-4 text-xs text-[#7C4100]">
              <div className="flex items-start gap-2">
                <AlertTriangle
                  aria-hidden="true"
                  className="mt-0.5 h-4 w-4 shrink-0 text-[#8A4A00]"
                />
                <span>
                  Another administrator saved newer settings while you were editing. Your unsaved
                  inputs are still preserved below. Reload the latest version to inspect the diff
                  before saving again.
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleReloadLatest(false)}
                  disabled={reloading}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#8A4A00] px-3.5 text-xs font-semibold text-white hover:bg-[#6E3B00] disabled:opacity-60"
                >
                  <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>Reload latest settings</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleReloadLatest(true)}
                  disabled={reloading}
                  className="inline-flex min-h-[40px] items-center rounded-lg border border-[#D8B48A] bg-white px-3 text-xs font-semibold text-[#7C4100] hover:bg-[#FFF9F2] disabled:opacity-60"
                >
                  Discard edits &amp; load server values
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Section 1: Store identity & public contact */}
      <section className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
        <div>
          <h2 className="text-lg font-semibold text-[#142B26]">
            Store identity &amp; public contact
          </h2>
          <p className="text-xs text-[#3C5750]">
            Shown on the public storefront header and order receipts. Leave contact phone or email
            blank to clear.
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          <div>
            <label htmlFor="store-name" className="mb-1.5 block text-sm font-medium text-[#142B26]">
              Store display name *
            </label>
            <input
              id="store-name"
              type="text"
              required
              maxLength={120}
              value={draft.name}
              onChange={(event) => setDraft((prev) => ({ ...prev, name: event.target.value }))}
              className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
            />
          </div>

          <div>
            <label
              htmlFor="store-contact-phone"
              className="mb-1.5 block text-sm font-medium text-[#142B26]"
            >
              Public contact phone (E.164)
            </label>
            <input
              id="store-contact-phone"
              type="tel"
              value={draft.contactPhone}
              onChange={(event) =>
                setDraft((prev) => ({ ...prev, contactPhone: event.target.value }))
              }
              placeholder="+919876543210"
              className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
            />
          </div>

          <div>
            <label
              htmlFor="store-contact-email"
              className="mb-1.5 block text-sm font-medium text-[#142B26]"
            >
              Public contact email
            </label>
            <input
              id="store-contact-email"
              type="email"
              value={draft.contactEmail}
              onChange={(event) =>
                setDraft((prev) => ({ ...prev, contactEmail: event.target.value }))
              }
              placeholder="support@quickcart.example"
              className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
            />
          </div>
        </div>
      </section>

      {/* Section 2: Map pin & delivery radius */}
      <section className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-[#142B26]">
              Store pin &amp; delivery radius
            </h2>
            <p className="text-xs text-[#3C5750]">
              Server serviceability checks straight-line Haversine distance from this confirmed pin
              (never fake [0, 0]).
            </p>
          </div>
          {!draft.location ? (
            <span className="inline-flex items-center gap-1 rounded-md border border-[#F6D3A8] bg-[#FEF6EE] px-2.5 py-1 text-xs font-semibold text-[#8A4A00]">
              <Clock aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Store pin not yet confirmed</span>
            </span>
          ) : null}
        </div>

        <LeafletPinMap
          idPrefix="store-pin"
          label="Store location pin"
          pinDescription="Click or drag the store marker, or enter coordinates below. Preview circle updates with the radius."
          value={draft.location}
          onChange={(point) => setDraft((prev) => ({ ...prev, location: point }))}
          {...(radiusPreviewMeters !== undefined ? { radiusMeters: radiusPreviewMeters } : {})}
        />

        <div className="max-w-sm">
          <label
            htmlFor="store-radius-meters"
            className="mb-1.5 block text-sm font-medium text-[#142B26]"
          >
            Delivery radius (meters) *
          </label>
          <input
            id="store-radius-meters"
            type="number"
            min={1}
            max={100000}
            step={1}
            value={draft.deliveryRadiusMeters}
            onChange={(event) =>
              setDraft((prev) => ({ ...prev, deliveryRadiusMeters: event.target.value }))
            }
            className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
          />
          <p className="qc-tabular mt-1 text-xs text-[#3C5750]">
            Straight-line inclusive boundary:{' '}
            {parsedDraftNumbers.deliveryRadiusMeters
              ? formatDistanceLabel(parsedDraftNumbers.deliveryRadiusMeters)
              : 'Invalid radius'}
          </p>
        </div>
      </section>

      {/* Section 3: Currency & Time Zone */}
      <section className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
        <div>
          <h2 className="text-lg font-semibold text-[#142B26]">Currency &amp; time zone</h2>
          <p className="text-xs text-[#3C5750]">
            Currency switches are blocked by the server once catalog items or financial records
            exist (`409 CURRENCY_LOCKED`).
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="store-currency"
              className="mb-1.5 block text-sm font-medium text-[#142B26]"
            >
              Store currency (ISO 4217)
            </label>
            <select
              id="store-currency"
              value={draft.currency}
              onChange={(event) => setDraft((prev) => ({ ...prev, currency: event.target.value }))}
              className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
            >
              {SUPPORTED_STORE_CURRENCIES.map((code) => (
                <option key={code} value={code}>
                  {code} (Integer minor units / paise)
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="store-timezone"
              className="mb-1.5 block text-sm font-medium text-[#142B26]"
            >
              IANA time zone *
            </label>
            <input
              id="store-timezone"
              type="text"
              list="quickcart-iana-timezones"
              value={draft.timeZone}
              onChange={(event) => setDraft((prev) => ({ ...prev, timeZone: event.target.value }))}
              placeholder="Asia/Kolkata"
              className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
            />
            <datalist id="quickcart-iana-timezones">
              {COMMON_TIMEZONES.map((tz) => (
                <option key={tz} value={tz} />
              ))}
            </datalist>
            <p className="mt-1 text-xs text-[#3C5750]">
              Controls daily business hours and server-derived storefront open/closed status.
            </p>
          </div>
        </div>
      </section>

      {/* Section 4: Business Hours & Manual Pause */}
      <section
        id="store-hours-section"
        className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-[#142B26]">
              Business hours &amp; ordering status
            </h2>
            <p className="text-xs text-[#3C5750]">
              Non-overlapping intervals in {draft.timeZone || 'store time zone'}. Closing minute is
              exclusive (split overnight hours at 24:00 / 00:00).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleApplyDailyStandardHours}
              className="inline-flex min-h-[40px] items-center rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
            >
              Apply 09:00–21:00 daily
            </button>
            <button
              type="button"
              onClick={handleAddHourSlot}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#075E46] bg-[#EBF5F0] px-3 text-xs font-semibold text-[#075E46] hover:bg-[#075E46] hover:text-white"
            >
              <Plus aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Add slot</span>
            </button>
          </div>
        </div>

        <div className="grid gap-4 rounded-xl border border-[#D8E4DE] bg-[#F7FAF8] p-4 sm:grid-cols-2">
          <label
            htmlFor="store-ordering-enabled"
            className="flex cursor-pointer items-start gap-3 text-sm"
          >
            <input
              id="store-ordering-enabled"
              type="checkbox"
              checked={draft.isOrderingEnabled}
              onChange={(event) =>
                setDraft((prev) => ({ ...prev, isOrderingEnabled: event.target.checked }))
              }
              className="mt-1 h-4 w-4 rounded border-[#D8E4DE] text-[#075E46] focus:ring-[#075E46]"
            />
            <span>
              <span className="block font-semibold text-[#142B26]">
                Allow new orders during open hours
              </span>
              <span className="mt-0.5 block text-xs text-[#3C5750]">
                Requires confirmed store pin, at least one schedule slot, and an enabled payment
                method.
              </span>
            </span>
          </label>

          <div>
            <label
              htmlFor="store-closed-reason"
              className="mb-1 block text-xs font-medium text-[#142B26]"
            >
              Paused / closed reason message (shown to guests when paused)
            </label>
            <input
              id="store-closed-reason"
              type="text"
              maxLength={300}
              value={draft.closedReason}
              onChange={(event) =>
                setDraft((prev) => ({ ...prev, closedReason: event.target.value }))
              }
              placeholder="e.g. Preparing morning inventory restock"
              className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
            />
          </div>
        </div>

        {draft.businessHours.length === 0 ? (
          <p className="rounded-lg border border-dashed border-[#D8E4DE] p-4 text-sm text-[#3C5750]">
            No business hours slots configured yet. Add at least one slot before enabling orders.
          </p>
        ) : (
          <div className="space-y-2.5">
            {draft.businessHours.map((slot, idx) => (
              <div
                key={slot.id}
                className="grid items-end gap-3 rounded-lg border border-[#D8E4DE] bg-white p-3 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]"
              >
                <div>
                  <label
                    htmlFor={`slot-day-${slot.id}`}
                    className="mb-1 block text-xs font-medium text-[#3C5750]"
                  >
                    Day #{idx + 1}
                  </label>
                  <select
                    id={`slot-day-${slot.id}`}
                    value={slot.day}
                    onChange={(event) =>
                      handleUpdateHourSlot(slot.id, {
                        day: Number.parseInt(event.target.value, 10),
                      })
                    }
                    className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
                  >
                    {DAY_NAMES.map((name, dayIdx) => (
                      <option key={name} value={dayIdx}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor={`slot-start-${slot.id}`}
                    className="mb-1 block text-xs font-medium text-[#3C5750]"
                  >
                    Opens (HH:MM)
                  </label>
                  <input
                    id={`slot-start-${slot.id}`}
                    type="text"
                    value={slot.startTime}
                    onChange={(event) =>
                      handleUpdateHourSlot(slot.id, { startTime: event.target.value })
                    }
                    placeholder="09:00"
                    className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
                  />
                </div>

                <div>
                  <label
                    htmlFor={`slot-end-${slot.id}`}
                    className="mb-1 block text-xs font-medium text-[#3C5750]"
                  >
                    Closes (HH:MM, up to 24:00)
                  </label>
                  <input
                    id={`slot-end-${slot.id}`}
                    type="text"
                    value={slot.endTime}
                    onChange={(event) =>
                      handleUpdateHourSlot(slot.id, { endTime: event.target.value })
                    }
                    placeholder="21:00"
                    className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => handleRemoveHourSlot(slot.id)}
                  aria-label={`Remove schedule slot ${idx + 1}`}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#B42318] hover:border-[#B42318] hover:bg-[#FEF3F2]"
                >
                  <Trash2 aria-hidden="true" className="h-4 w-4" />
                  <span>Remove</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Section 5: Minimums, Fees & Payment Methods */}
      <section className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
        <div>
          <h2 className="text-lg font-semibold text-[#142B26]">
            Thresholds, delivery fees &amp; payment methods
          </h2>
          <p className="text-xs text-[#3C5750]">
            Enter major-unit {draft.currency} amounts (up to 2 decimals); stored and submitted as
            exact integer minor units (paise). Free delivery applies when subtotal is at or above
            the threshold.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label
              htmlFor="store-min-subtotal"
              className="mb-1.5 block text-sm font-medium text-[#142B26]"
            >
              Minimum subtotal ({draft.currency})
            </label>
            <input
              id="store-min-subtotal"
              type="text"
              inputMode="decimal"
              value={draft.minimumSubtotalMajor}
              onChange={(event) =>
                setDraft((prev) => ({ ...prev, minimumSubtotalMajor: event.target.value }))
              }
              className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
            />
            <p className="qc-tabular mt-1 text-xs text-[#3C5750]">
              Server value:{' '}
              {parsedDraftNumbers.minimumSubtotalMinor !== null
                ? `${parsedDraftNumbers.minimumSubtotalMinor.toLocaleString('en-IN')} minor units (${formatMinorMoney(parsedDraftNumbers.minimumSubtotalMinor, draft.currency)})`
                : 'Invalid decimal'}
            </p>
          </div>

          <div>
            <label
              htmlFor="store-delivery-fee"
              className="mb-1.5 block text-sm font-medium text-[#142B26]"
            >
              Delivery fee ({draft.currency})
            </label>
            <input
              id="store-delivery-fee"
              type="text"
              inputMode="decimal"
              value={draft.deliveryFeeMajor}
              onChange={(event) =>
                setDraft((prev) => ({ ...prev, deliveryFeeMajor: event.target.value }))
              }
              className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
            />
            <p className="qc-tabular mt-1 text-xs text-[#3C5750]">
              Server value:{' '}
              {parsedDraftNumbers.deliveryFeeMinor !== null
                ? `${parsedDraftNumbers.deliveryFeeMinor.toLocaleString('en-IN')} minor units (${formatMinorMoney(parsedDraftNumbers.deliveryFeeMinor, draft.currency)})`
                : 'Invalid decimal'}
            </p>
          </div>

          <div>
            <label
              htmlFor="store-free-threshold"
              className="mb-1.5 block text-sm font-medium text-[#142B26]"
            >
              Free delivery threshold ({draft.currency})
            </label>
            <input
              id="store-free-threshold"
              type="text"
              inputMode="decimal"
              value={draft.freeDeliveryThresholdMajor}
              onChange={(event) =>
                setDraft((prev) => ({ ...prev, freeDeliveryThresholdMajor: event.target.value }))
              }
              className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
            />
            <p className="qc-tabular mt-1 text-xs text-[#3C5750]">
              Server value:{' '}
              {parsedDraftNumbers.freeDeliveryThresholdMinor !== null
                ? `${parsedDraftNumbers.freeDeliveryThresholdMinor.toLocaleString('en-IN')} minor units (${formatMinorMoney(parsedDraftNumbers.freeDeliveryThresholdMinor, draft.currency)})`
                : 'Invalid decimal'}
            </p>
          </div>
        </div>

        <fieldset className="space-y-3 border-t border-[#D8E4DE] pt-4">
          <legend className="text-sm font-semibold text-[#142B26]">Enabled payment methods</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <label
              htmlFor="store-payment-cod"
              className="flex cursor-pointer items-start gap-3 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-3.5 text-sm"
            >
              <input
                id="store-payment-cod"
                type="checkbox"
                checked={draft.enabledPaymentMethods.includes('cod')}
                onChange={() => handleTogglePaymentMethod('cod')}
                className="mt-1 h-4 w-4 rounded border-[#D8E4DE] text-[#075E46]"
              />
              <span>
                <span className="block font-semibold text-[#142B26]">Cash on Delivery (COD)</span>
                <span className="mt-0.5 block text-xs text-[#3C5750]">
                  Available whenever Cash on Delivery is permitted by store operations.
                </span>
              </span>
            </label>

            <label
              htmlFor="store-payment-stripe"
              className={`flex items-start gap-3 rounded-lg border p-3.5 text-sm ${
                stripeProviderReady
                  ? 'cursor-pointer border-[#D8E4DE] bg-[#F7FAF8]'
                  : 'border-[#F6D3A8] bg-[#FEF6EE]'
              }`}
            >
              <input
                id="store-payment-stripe"
                type="checkbox"
                checked={draft.enabledPaymentMethods.includes('stripe')}
                onChange={() => handleTogglePaymentMethod('stripe')}
                className="mt-1 h-4 w-4 rounded border-[#D8E4DE] text-[#075E46]"
              />
              <span>
                <span className="flex items-center gap-1.5 font-semibold text-[#142B26]">
                  <CreditCard aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                  <span>Stripe Checkout (Online payment)</span>
                </span>
                <span className="mt-0.5 block text-xs text-[#3C5750]">
                  {stripeProviderReady
                    ? 'Stripe secret and webhook signing keys are configured on this server.'
                    : 'Provider not ready: STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET must be set on the server before saving Stripe as enabled (409 PROVIDER_NOT_READY).'}
                </span>
              </span>
            </label>
          </div>
        </fieldset>
      </section>

      {/* Section 6: Courier payout & operational limits */}
      <section className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
        <div>
          <h2 className="text-lg font-semibold text-[#142B26]">
            Courier payout &amp; operational timeouts
          </h2>
          <p className="text-xs text-[#3C5750]">
            OTP attempt limits, token TTLs, and signing keys stay in deployment environment config.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label
              htmlFor="store-courier-payout"
              className="mb-1.5 block text-sm font-medium text-[#142B26]"
            >
              Courier payout ({draft.currency})
            </label>
            <input
              id="store-courier-payout"
              type="text"
              inputMode="decimal"
              value={draft.courierPayoutMajor}
              onChange={(event) =>
                setDraft((prev) => ({ ...prev, courierPayoutMajor: event.target.value }))
              }
              className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
            />
            <p className="qc-tabular mt-1 text-xs text-[#3C5750]">
              {parsedDraftNumbers.courierPayoutMinor !== null
                ? `${parsedDraftNumbers.courierPayoutMinor.toLocaleString('en-IN')} minor units`
                : 'Invalid decimal'}
            </p>
          </div>

          <div>
            <label
              htmlFor="store-reservation-minutes"
              className="mb-1.5 block text-sm font-medium text-[#142B26]"
            >
              Reservation window (min)
            </label>
            <input
              id="store-reservation-minutes"
              type="number"
              min={1}
              max={1440}
              value={draft.reservationMinutes}
              onChange={(event) =>
                setDraft((prev) => ({ ...prev, reservationMinutes: event.target.value }))
              }
              className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
            />
          </div>

          <div>
            <label
              htmlFor="store-offer-minutes"
              className="mb-1.5 block text-sm font-medium text-[#142B26]"
            >
              Dispatch offer expiry (min)
            </label>
            <input
              id="store-offer-minutes"
              type="number"
              min={1}
              max={1440}
              value={draft.offerMinutes}
              onChange={(event) =>
                setDraft((prev) => ({ ...prev, offerMinutes: event.target.value }))
              }
              className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
            />
          </div>

          <div>
            <label
              htmlFor="store-stale-seconds"
              className="mb-1.5 block text-sm font-medium text-[#142B26]"
            >
              Stale GPS threshold (sec)
            </label>
            <input
              id="store-stale-seconds"
              type="number"
              min={5}
              max={3600}
              value={draft.staleLocationSeconds}
              onChange={(event) =>
                setDraft((prev) => ({ ...prev, staleLocationSeconds: event.target.value }))
              }
              className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 border-t border-[#D8E4DE] pt-3 text-xs text-[#3C5750]">
          <span>
            Tax policy version:{' '}
            <strong className="font-semibold text-[#142B26]">
              {baseline.taxPolicyVersion ?? 'Unconfigured (tax = ₹0.00)'}
            </strong>
          </span>
          <span>
            Singleton key: <strong className="font-mono text-[#142B26]">{baseline.storeKey}</strong>
          </span>
        </div>
      </section>

      {/* Section 7: Before-save diff preview + Save bar */}
      <section className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-[#142B26]">Preview changed rules</h2>
            <p className="text-xs text-[#3C5750]">
              Saving updates version v{baseline.version} atomically with an audit trail entry.
              Existing orders and dispatches retain their original snapshots.
            </p>
          </div>
          <span className="qc-tabular rounded-md border border-[#D8E4DE] bg-[#F7FAF8] px-2.5 py-1 text-xs font-semibold text-[#142B26]">
            {diffPreview.length} {diffPreview.length === 1 ? 'change' : 'changes'} pending
          </span>
        </div>

        {diffPreview.length === 0 ? (
          <p className="text-sm text-[#3C5750]">No fields differ from the saved server version.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-[#D8E4DE]">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="border-b border-[#D8E4DE] bg-[#F7FAF8] text-[#3C5750]">
                <tr>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Rule
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Current (v{baseline.version})
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Pending change
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D8E4DE]">
                {diffPreview.map((item) => (
                  <tr key={item.field}>
                    <td className="px-3 py-2 font-semibold text-[#142B26]">{item.label}</td>
                    <td className="px-3 py-2 text-[#3C5750]">{item.before}</td>
                    <td className="px-3 py-2 font-medium text-[#075E46]">{item.after}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#D8E4DE] pt-4">
          <div className="flex items-center gap-2 text-xs text-[#3C5750]">
            <ShieldAlert aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
            <span>Applies to future quotes, orders, and assignments only.</span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setDraft(createDraftFromSettings(baseline));
                setFormError(null);
              }}
              disabled={diffPreview.length === 0 || saving}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-50"
            >
              Reset changes
            </button>
            <button
              type="submit"
              disabled={saving || diffPreview.length === 0}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
            >
              <Save aria-hidden="true" className="h-4 w-4" />
              <span>{saving ? 'Saving settings...' : 'Save store settings'}</span>
            </button>
          </div>
        </div>
      </section>
    </form>
  );
}
