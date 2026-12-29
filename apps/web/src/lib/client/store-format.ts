import type {
  BusinessHoursSlot,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  StoreSettingsView,
} from '@quickcart/contracts';

/**
 * Formats integer minor units (e.g., paise) into an exact localized currency string
 * using Intl.NumberFormat and the store's configured ISO currency code.
 */
export function formatMinorMoney(minor: number, currency = 'INR'): string {
  const safeMinor = Number.isSafeInteger(minor) ? minor : 0;
  const major = safeMinor / 100;
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(major);
  } catch {
    return `${currency} ${major.toFixed(2)}`;
  }
}

/**
 * Converts integer minor units into a plain decimal string (e.g. `10000` -> `"100.00"`)
 * without floating-point rounding drift.
 */
export function minorToMajorInputString(minor: number): string {
  const safe = Number.isSafeInteger(minor) && minor >= 0 ? minor : 0;
  const whole = Math.floor(safe / 100);
  const frac = String(safe % 100).padStart(2, '0');
  return `${whole}.${frac}`;
}

/**
 * Parses a human-entered major-unit amount string (e.g. `"100"`, `"100.5"`, `"499.99"`)
 * into an exact non-negative integer minor-unit count, or returns `null` if invalid.
 */
export function parseMajorInputToMinor(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) {
    return null;
  }
  const [wholePart = '0', fracPart = ''] = trimmed.split('.');
  const paddedFrac = fracPart.padEnd(2, '0');
  const combined = Number.parseInt(wholePart, 10) * 100 + Number.parseInt(paddedFrac, 10);
  if (!Number.isSafeInteger(combined) || combined < 0) {
    return null;
  }
  return combined;
}

export function formatDistanceLabel(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) {
    return '0 m';
  }
  if (meters >= 1000) {
    const km = (meters / 1000).toFixed(2);
    return `${meters.toLocaleString('en-IN')} m (${km} km)`;
  }
  return `${meters.toLocaleString('en-IN')} m`;
}

export const DAY_NAMES: readonly string[] = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

export function minutesToTimeString(minutes: number): string {
  const clamped = Math.max(0, Math.min(1440, Math.trunc(minutes)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function timeStringToMinutes(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) {
    return null;
  }
  const hh = Number.parseInt(match[1] ?? '', 10);
  const mm = Number.parseInt(match[2] ?? '', 10);
  if (hh === 24 && mm === 0) {
    return 1440;
  }
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  return hh * 60 + mm;
}

export function formatBusinessHoursSlot(slot: BusinessHoursSlot): string {
  const dayLabel = DAY_NAMES[slot.day] ?? `Day ${slot.day}`;
  return `${dayLabel} ${minutesToTimeString(slot.startMinute)}–${minutesToTimeString(slot.endMinute)}`;
}

export interface SettingsDiffItem {
  field: string;
  label: string;
  before: string;
  after: string;
}

export function computeSettingsDiff(
  baseline: StoreSettingsView,
  candidate: {
    name: string;
    contactPhone: string | null;
    contactEmail: string | null;
    location: { type: 'Point'; coordinates: [number, number] } | undefined;
    deliveryRadiusMeters: number;
    currency: string;
    timeZone: string;
    businessHours: BusinessHoursSlot[];
    isOrderingEnabled: boolean;
    closedReason: string | null;
    minimumSubtotalMinor: number;
    deliveryFeeMinor: number;
    freeDeliveryThresholdMinor: number;
    enabledPaymentMethods: ('cod' | 'stripe')[];
    courierPayoutMinor: number;
    reservationMinutes: number;
    offerMinutes: number;
    staleLocationSeconds: number;
  },
): SettingsDiffItem[] {
  const diffs: SettingsDiffItem[] = [];

  if (baseline.name !== candidate.name) {
    diffs.push({
      field: 'name',
      label: 'Store name',
      before: baseline.name,
      after: candidate.name,
    });
  }

  const basePhone = baseline.contactPhone ?? null;
  if (basePhone !== candidate.contactPhone) {
    diffs.push({
      field: 'contactPhone',
      label: 'Contact phone',
      before: basePhone ?? 'Not set',
      after: candidate.contactPhone ?? 'Cleared',
    });
  }

  const baseEmail = baseline.contactEmail ?? null;
  if (baseEmail !== candidate.contactEmail) {
    diffs.push({
      field: 'contactEmail',
      label: 'Contact email',
      before: baseEmail ?? 'Not set',
      after: candidate.contactEmail ?? 'Cleared',
    });
  }

  const baseLocStr = baseline.location
    ? `${baseline.location.coordinates[1].toFixed(5)}, ${baseline.location.coordinates[0].toFixed(5)}`
    : 'Unset';
  const candLocStr = candidate.location
    ? `${candidate.location.coordinates[1].toFixed(5)}, ${candidate.location.coordinates[0].toFixed(5)}`
    : 'Unset';
  if (baseLocStr !== candLocStr) {
    diffs.push({
      field: 'location',
      label: 'Store pin (lat, lng)',
      before: baseLocStr,
      after: candLocStr,
    });
  }

  if (baseline.deliveryRadiusMeters !== candidate.deliveryRadiusMeters) {
    diffs.push({
      field: 'deliveryRadiusMeters',
      label: 'Delivery radius',
      before: formatDistanceLabel(baseline.deliveryRadiusMeters),
      after: formatDistanceLabel(candidate.deliveryRadiusMeters),
    });
  }

  if (baseline.currency !== candidate.currency) {
    diffs.push({
      field: 'currency',
      label: 'Currency',
      before: baseline.currency,
      after: candidate.currency,
    });
  }

  if (baseline.timeZone !== candidate.timeZone) {
    diffs.push({
      field: 'timeZone',
      label: 'Time zone',
      before: baseline.timeZone,
      after: candidate.timeZone,
    });
  }

  const baseHoursStr =
    baseline.businessHours.length > 0
      ? baseline.businessHours.map(formatBusinessHoursSlot).join('; ')
      : 'None';
  const candHoursStr =
    candidate.businessHours.length > 0
      ? candidate.businessHours.map(formatBusinessHoursSlot).join('; ')
      : 'None';
  if (JSON.stringify(baseline.businessHours) !== JSON.stringify(candidate.businessHours)) {
    diffs.push({
      field: 'businessHours',
      label: 'Business hours',
      before: baseHoursStr,
      after: candHoursStr,
    });
  }

  if (baseline.isOrderingEnabled !== candidate.isOrderingEnabled) {
    diffs.push({
      field: 'isOrderingEnabled',
      label: 'Ordering state',
      before: baseline.isOrderingEnabled ? 'Enabled' : 'Paused',
      after: candidate.isOrderingEnabled ? 'Enabled' : 'Paused',
    });
  }

  const baseReason = baseline.closedReason ?? null;
  if (baseReason !== candidate.closedReason) {
    diffs.push({
      field: 'closedReason',
      label: 'Closed reason',
      before: baseReason ?? 'Not set',
      after: candidate.closedReason ?? 'Cleared',
    });
  }

  if (baseline.minimumSubtotalMinor !== candidate.minimumSubtotalMinor) {
    diffs.push({
      field: 'minimumSubtotalMinor',
      label: 'Minimum subtotal',
      before: formatMinorMoney(baseline.minimumSubtotalMinor, baseline.currency),
      after: formatMinorMoney(candidate.minimumSubtotalMinor, candidate.currency),
    });
  }

  if (baseline.deliveryFeeMinor !== candidate.deliveryFeeMinor) {
    diffs.push({
      field: 'deliveryFeeMinor',
      label: 'Delivery fee',
      before: formatMinorMoney(baseline.deliveryFeeMinor, baseline.currency),
      after: formatMinorMoney(candidate.deliveryFeeMinor, candidate.currency),
    });
  }

  if (baseline.freeDeliveryThresholdMinor !== candidate.freeDeliveryThresholdMinor) {
    diffs.push({
      field: 'freeDeliveryThresholdMinor',
      label: 'Free delivery threshold',
      before: formatMinorMoney(baseline.freeDeliveryThresholdMinor, baseline.currency),
      after: formatMinorMoney(candidate.freeDeliveryThresholdMinor, candidate.currency),
    });
  }

  const baseMethods = [...baseline.enabledPaymentMethods].sort().join(', ') || 'None';
  const candMethods = [...candidate.enabledPaymentMethods].sort().join(', ') || 'None';
  if (baseMethods !== candMethods) {
    diffs.push({
      field: 'enabledPaymentMethods',
      label: 'Payment methods',
      before: baseMethods,
      after: candMethods,
    });
  }

  if (baseline.courierPayoutMinor !== candidate.courierPayoutMinor) {
    diffs.push({
      field: 'courierPayoutMinor',
      label: 'Courier payout snapshot',
      before: formatMinorMoney(baseline.courierPayoutMinor, baseline.currency),
      after: formatMinorMoney(candidate.courierPayoutMinor, candidate.currency),
    });
  }

  if (baseline.reservationMinutes !== candidate.reservationMinutes) {
    diffs.push({
      field: 'reservationMinutes',
      label: 'Reservation minutes',
      before: `${baseline.reservationMinutes} min`,
      after: `${candidate.reservationMinutes} min`,
    });
  }

  if (baseline.offerMinutes !== candidate.offerMinutes) {
    diffs.push({
      field: 'offerMinutes',
      label: 'Offer expiry minutes',
      before: `${baseline.offerMinutes} min`,
      after: `${candidate.offerMinutes} min`,
    });
  }

  if (baseline.staleLocationSeconds !== candidate.staleLocationSeconds) {
    diffs.push({
      field: 'staleLocationSeconds',
      label: 'Stale tracking seconds',
      before: `${baseline.staleLocationSeconds} s`,
      after: `${candidate.staleLocationSeconds} s`,
    });
  }

  return diffs;
}

export function formatOrderStatusLabel(status: OrderStatus): string {
  switch (status) {
    case 'Pending':
      return 'Pending confirmation';
    case 'Confirmed':
      return 'Confirmed';
    case 'Preparing':
      return 'Preparing';
    case 'ReadyForPickup':
      return 'Ready for pickup';
    case 'Assigned':
      return 'Courier assigned';
    case 'PickedUp':
      return 'Picked up';
    case 'OutForDelivery':
      return 'Out for delivery';
    case 'Delivered':
      return 'Delivered';
    case 'Cancelled':
      return 'Cancelled';
    case 'DeliveryFailed':
      return 'Delivery failed';
  }
}

export function formatPaymentStatusLabel(status: PaymentStatus, method: PaymentMethod): string {
  if (method === 'cod' && status === 'Pending') {
    return 'Cash due on delivery';
  }
  switch (status) {
    case 'Pending':
      return 'Payment pending';
    case 'Processing':
      return 'Processing';
    case 'Paid':
      return 'Paid';
    case 'Failed':
      return 'Failed';
    case 'RefundPending':
      return 'Refund pending';
    case 'Refunded':
      return 'Refunded';
    case 'RefundFailed':
      return 'Refund failed';
  }
}

export function formatPaymentAttemptStatusLabel(status: string): string {
  switch (status) {
    case 'Pending':
      return 'Awaiting checkout';
    case 'Processing':
      return 'Processing';
    case 'Paid':
      return 'Paid';
    case 'Failed':
      return 'Failed';
    case 'Expired':
      return 'Expired';
    case 'Superseded':
      return 'Superseded';
    default:
      return status;
  }
}

export function formatRefundReasonLabel(reasonType: string): string {
  switch (reasonType) {
    case 'Cancellation':
      return 'Order cancellation';
    case 'ExcessPayment':
      return 'Duplicate / excess payment';
    case 'LatePayment':
      return 'Late payment after expiry';
    case 'FailedDelivery':
      return 'Failed delivery refund';
    default:
      return reasonType;
  }
}

export function formatPaymentMethodLabel(method: PaymentMethod): string {
  return method === 'cod' ? 'Cash on Delivery' : 'Stripe Checkout';
}

export function formatOrderTimestamp(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  try {
    return new Intl.DateTimeFormat('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
      ...(timeZone ? { timeZone } : {}),
    }).format(date);
  } catch {
    return date.toISOString();
  }
}
