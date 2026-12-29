import {
  PublicStoreSettingsSchema,
  StoreSettingsViewSchema,
  serializeUtcDate,
  type PublicStoreSettings,
  type StoreSettingsView,
} from '@quickcart/contracts';
import type { StoreSettingsAttrs } from '@quickcart/persistence';
import { evaluateStoreOpenState } from './rules.js';

export function toPublicStoreSettingsDto(
  record: StoreSettingsAttrs,
  now: Date = new Date(),
): PublicStoreSettings {
  const openState = evaluateStoreOpenState(
    {
      location: record.location,
      isOrderingEnabled: record.isOrderingEnabled,
      closedReason: record.closedReason,
      businessHours: record.businessHours,
      timeZone: record.timeZone,
      enabledPaymentMethods: record.enabledPaymentMethods,
    },
    now,
  );

  return PublicStoreSettingsSchema.parse({
    name: record.name,
    ...(record.contactPhone !== undefined ? { contactPhone: record.contactPhone } : {}),
    ...(record.contactEmail !== undefined ? { contactEmail: record.contactEmail } : {}),
    currency: record.currency,
    timeZone: record.timeZone,
    isAcceptingOrders: openState.isAcceptingOrders,
    ...(openState.closedReason !== undefined ? { closedReason: openState.closedReason } : {}),
    businessHours: record.businessHours,
    minimumSubtotalMinor: record.minimumSubtotalMinor,
    deliveryFeeMinor: record.deliveryFeeMinor,
    freeDeliveryThresholdMinor: record.freeDeliveryThresholdMinor,
    enabledPaymentMethods: record.enabledPaymentMethods,
    deliveryRadiusMeters: record.deliveryRadiusMeters,
  });
}

export function toStoreSettingsViewDto(record: StoreSettingsAttrs): StoreSettingsView {
  return StoreSettingsViewSchema.parse({
    storeKey: record.storeKey,
    name: record.name,
    ...(record.contactPhone !== undefined ? { contactPhone: record.contactPhone } : {}),
    ...(record.contactEmail !== undefined ? { contactEmail: record.contactEmail } : {}),
    ...(record.location !== undefined ? { location: record.location } : {}),
    deliveryRadiusMeters: record.deliveryRadiusMeters,
    currency: record.currency,
    timeZone: record.timeZone,
    businessHours: record.businessHours,
    isOrderingEnabled: record.isOrderingEnabled,
    ...(record.closedReason !== undefined ? { closedReason: record.closedReason } : {}),
    minimumSubtotalMinor: record.minimumSubtotalMinor,
    deliveryFeeMinor: record.deliveryFeeMinor,
    freeDeliveryThresholdMinor: record.freeDeliveryThresholdMinor,
    enabledPaymentMethods: record.enabledPaymentMethods,
    courierPayoutMinor: record.courierPayoutMinor,
    reservationMinutes: record.reservationMinutes,
    offerMinutes: record.offerMinutes,
    staleLocationSeconds: record.staleLocationSeconds,
    ...(record.taxPolicyVersion !== undefined ? { taxPolicyVersion: record.taxPolicyVersion } : {}),
    version: record.version,
    updatedAt: serializeUtcDate(record.updatedAt ?? new Date()),
  });
}

export function buildStoreSettingsAuditSnapshot(
  record: StoreSettingsAttrs,
): Record<string, unknown> {
  return {
    name: record.name,
    hasContactPhone: Boolean(record.contactPhone),
    hasContactEmail: Boolean(record.contactEmail),
    hasLocation: Boolean(record.location),
    ...(record.location ? { coordinates: record.location.coordinates } : {}),
    deliveryRadiusMeters: record.deliveryRadiusMeters,
    currency: record.currency,
    timeZone: record.timeZone,
    businessHoursCount: record.businessHours.length,
    isOrderingEnabled: record.isOrderingEnabled,
    ...(record.closedReason !== undefined ? { closedReason: record.closedReason } : {}),
    minimumSubtotalMinor: record.minimumSubtotalMinor,
    deliveryFeeMinor: record.deliveryFeeMinor,
    freeDeliveryThresholdMinor: record.freeDeliveryThresholdMinor,
    enabledPaymentMethods: record.enabledPaymentMethods,
    courierPayoutMinor: record.courierPayoutMinor,
    reservationMinutes: record.reservationMinutes,
    offerMinutes: record.offerMinutes,
    staleLocationSeconds: record.staleLocationSeconds,
    version: record.version,
  };
}
