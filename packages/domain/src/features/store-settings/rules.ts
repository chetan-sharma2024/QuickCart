import {
  BusinessHoursArraySchema,
  GeoPointSchema,
  MinorUnitsSchema,
  SUPPORTED_STORE_CURRENCIES,
  addSafeMinor,
  isValidIanaTimeZone,
  type ApiErrorDetail,
  type BusinessHoursSlot,
  type CheckoutPricingPreview,
  type GeoPoint,
  type PaymentMethod,
  type StoreOpenStatus,
  type SupportedStoreCurrency,
} from '@quickcart/contracts';

const EARTH_MEAN_RADIUS_METERS = 6_371_000;

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export interface StoreScheduleAndStatusInput {
  location?: GeoPoint | undefined;
  isOrderingEnabled: boolean;
  closedReason?: string | undefined;
  businessHours: readonly BusinessHoursSlot[];
  timeZone: string;
  enabledPaymentMethods: readonly PaymentMethod[];
}

export interface EvaluatedStoreOpenState {
  configured: boolean;
  storeStatus: StoreOpenStatus;
  isAcceptingOrders: boolean;
  closedReason?: string;
}

export function extractLocalDayAndMinute(
  now: Date,
  timeZone: string,
): { day: number; minute: number } {
  if (!isValidIanaTimeZone(timeZone)) {
    throw new Error(`Invalid IANA timeZone: ${timeZone}`);
  }
  if (Number.isNaN(now.getTime())) {
    throw new Error('Invalid Date provided for store schedule evaluation');
  }

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);

  const weekdayPart = parts.find((part) => part.type === 'weekday')?.value;
  const hourPart = parts.find((part) => part.type === 'hour')?.value;
  const minutePart = parts.find((part) => part.type === 'minute')?.value;

  const day = weekdayPart !== undefined ? WEEKDAY_MAP[weekdayPart] : undefined;
  if (day === undefined || hourPart === undefined || minutePart === undefined) {
    throw new Error(`Unable to resolve local calendar parts for timeZone "${timeZone}"`);
  }

  const parsedHour = Number.parseInt(hourPart, 10);
  const parsedMinute = Number.parseInt(minutePart, 10);
  const normalizedHour = parsedHour === 24 ? 0 : parsedHour;

  return {
    day,
    minute: normalizedHour * 60 + parsedMinute,
  };
}

/**
 * Evaluates whether `now` falls within any configured `[startMinute, endMinute)` interval
 * in the store's configured IANA time zone.
 * Opening minute (`startMinute`) is inclusive; closing minute (`endMinute`) is exclusive so
 * split overnight intervals (e.g., Fri 1320..1440 + Sat 0..120) transition cleanly at 00:00.
 */
export function isWithinBusinessHours(
  businessHours: readonly BusinessHoursSlot[],
  timeZone: string,
  now: Date = new Date(),
): boolean {
  if (businessHours.length === 0) {
    return false;
  }
  const { day, minute } = extractLocalDayAndMinute(now, timeZone);
  return businessHours.some(
    (slot) => slot.day === day && minute >= slot.startMinute && minute < slot.endMinute,
  );
}

export function evaluateStoreOpenState(
  settings: StoreScheduleAndStatusInput,
  now: Date = new Date(),
): EvaluatedStoreOpenState {
  if (!settings.location) {
    return {
      configured: false,
      storeStatus: 'UNCONFIGURED',
      isAcceptingOrders: false,
      closedReason:
        settings.closedReason || 'Store delivery location and operating area are not configured.',
    };
  }

  if (!settings.isOrderingEnabled) {
    return {
      configured: true,
      storeStatus: 'PAUSED',
      isAcceptingOrders: false,
      closedReason: settings.closedReason || 'Store ordering is currently paused.',
    };
  }

  if (settings.enabledPaymentMethods.length === 0) {
    return {
      configured: true,
      storeStatus: 'PAUSED',
      isAcceptingOrders: false,
      closedReason: settings.closedReason || 'No payment methods are currently enabled.',
    };
  }

  if (settings.businessHours.length === 0) {
    return {
      configured: true,
      storeStatus: 'OUTSIDE_HOURS',
      isAcceptingOrders: false,
      closedReason: settings.closedReason || 'Store business hours are not scheduled.',
    };
  }

  if (!isWithinBusinessHours(settings.businessHours, settings.timeZone, now)) {
    return {
      configured: true,
      storeStatus: 'OUTSIDE_HOURS',
      isAcceptingOrders: false,
      closedReason: 'Store is currently outside configured business hours.',
    };
  }

  return {
    configured: true,
    storeStatus: 'OPEN',
    isAcceptingOrders: true,
  };
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/**
 * Computes exact straight-line WGS-84 Haversine distance in meters between two validated
 * GeoJSON `[lng, lat]` points. Rejects `[0, 0]` and out-of-range coordinates.
 */
export function calculateHaversineDistanceMeters(origin: GeoPoint, destination: GeoPoint): number {
  const validOrigin = GeoPointSchema.parse(origin);
  const validDestination = GeoPointSchema.parse(destination);

  const [lng1, lat1] = validOrigin.coordinates;
  const [lng2, lat2] = validDestination.coordinates;

  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const phi1 = toRadians(lat1);
  const phi2 = toRadians(lat2);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_MEAN_RADIUS_METERS * c;
}

export interface DeliveryRadiusEvaluation {
  serviceable: boolean;
  rawDistanceMeters: number;
  distanceMeters: number;
  radiusMeters: number;
}

export function evaluateDeliveryRadius(
  storeLocation: GeoPoint,
  deliveryLocation: GeoPoint,
  deliveryRadiusMeters: number,
): DeliveryRadiusEvaluation {
  if (!Number.isSafeInteger(deliveryRadiusMeters) || deliveryRadiusMeters <= 0) {
    throw new Error('deliveryRadiusMeters must be a positive safe integer');
  }

  const rawDistanceMeters = calculateHaversineDistanceMeters(storeLocation, deliveryLocation);
  const serviceable = rawDistanceMeters <= deliveryRadiusMeters;
  const roundedMeters = Math.round(rawDistanceMeters);
  const distanceMeters = serviceable
    ? Math.min(deliveryRadiusMeters, roundedMeters)
    : Math.max(deliveryRadiusMeters + 1, roundedMeters);

  return {
    serviceable,
    rawDistanceMeters,
    distanceMeters,
    radiusMeters: deliveryRadiusMeters,
  };
}

export function calculateOrderPricingForSubtotal(
  settings: {
    currency: string;
    timeZone: string;
    minimumSubtotalMinor: number;
    deliveryFeeMinor: number;
    freeDeliveryThresholdMinor: number;
  },
  rawSubtotalMinor: number,
): CheckoutPricingPreview {
  const subtotalMinor = MinorUnitsSchema.parse(rawSubtotalMinor);
  const minimumSubtotalMinor = MinorUnitsSchema.parse(settings.minimumSubtotalMinor);
  const configuredDeliveryFeeMinor = MinorUnitsSchema.parse(settings.deliveryFeeMinor);
  const freeDeliveryThresholdMinor = MinorUnitsSchema.parse(settings.freeDeliveryThresholdMinor);

  const meetsMinimumSubtotal = subtotalMinor >= minimumSubtotalMinor;
  const qualifiesForFreeDelivery = subtotalMinor >= freeDeliveryThresholdMinor;
  const deliveryFeeMinor = qualifiesForFreeDelivery ? 0 : configuredDeliveryFeeMinor;
  const taxMinor = 0; // D-02 policy: never invent or estimate an unapproved tax rate.
  const totalMinor = addSafeMinor(addSafeMinor(subtotalMinor, deliveryFeeMinor), taxMinor);

  return {
    currency: settings.currency,
    timeZone: settings.timeZone,
    subtotalMinor,
    minimumSubtotalMinor,
    meetsMinimumSubtotal,
    deliveryFeeMinor,
    freeDeliveryThresholdMinor,
    qualifiesForFreeDelivery,
    taxMinor,
    totalMinor,
  };
}

export function validateSupportedStoreCurrency(
  currency: string,
): currency is SupportedStoreCurrency {
  return (SUPPORTED_STORE_CURRENCIES as readonly string[]).includes(currency);
}

export function collectMergedStoreSettingsValidationErrors(state: {
  location?: GeoPoint | undefined;
  currency: string;
  timeZone: string;
  businessHours: readonly BusinessHoursSlot[];
  isOrderingEnabled: boolean;
  enabledPaymentMethods: readonly PaymentMethod[];
  deliveryRadiusMeters: number;
  minimumSubtotalMinor: number;
  deliveryFeeMinor: number;
  freeDeliveryThresholdMinor: number;
  courierPayoutMinor: number;
  reservationMinutes: number;
  offerMinutes: number;
  staleLocationSeconds: number;
}): ApiErrorDetail[] {
  const details: ApiErrorDetail[] = [];

  if (!validateSupportedStoreCurrency(state.currency)) {
    details.push({
      field: 'currency',
      code: 'SETTINGS_INVALID',
      message: `Currency "${state.currency}" is not supported. Approved currencies: ${SUPPORTED_STORE_CURRENCIES.join(', ')}.`,
    });
  }

  if (!isValidIanaTimeZone(state.timeZone)) {
    details.push({
      field: 'timeZone',
      code: 'SETTINGS_INVALID',
      message: `Time zone "${state.timeZone}" is not a valid IANA identifier.`,
    });
  }

  const parsedHours = BusinessHoursArraySchema.safeParse(state.businessHours);
  if (!parsedHours.success) {
    for (const issue of parsedHours.error.issues) {
      details.push({
        field: 'businessHours',
        code: 'SETTINGS_INVALID',
        message: issue.message,
      });
    }
  }

  if (state.location !== undefined) {
    const parsedLocation = GeoPointSchema.safeParse(state.location);
    if (!parsedLocation.success) {
      details.push({
        field: 'location',
        code: 'SETTINGS_INVALID',
        message: parsedLocation.error.issues[0]?.message ?? 'Invalid store GeoJSON coordinates.',
      });
    }
  }

  if (state.isOrderingEnabled) {
    if (!state.location) {
      details.push({
        field: 'location',
        code: 'SETTINGS_INVALID',
        message: 'A confirmed store location pin is required before ordering can be enabled.',
      });
    }
    if (state.businessHours.length === 0) {
      details.push({
        field: 'businessHours',
        code: 'SETTINGS_INVALID',
        message:
          'At least one business hours schedule slot is required before ordering can be enabled.',
      });
    }
    if (state.enabledPaymentMethods.length === 0) {
      details.push({
        field: 'enabledPaymentMethods',
        code: 'SETTINGS_INVALID',
        message: 'At least one enabled payment method is required before ordering can be enabled.',
      });
    }
  }

  return details;
}
