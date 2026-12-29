import { z } from 'zod';
import { PaymentMethodSchema } from './enums.js';
import { BusinessHoursArraySchema, CurrencyCodeSchema, TimeZoneSchema } from './persistence.js';
import {
  EmailSchema,
  GeoPointSchema,
  IsoDateSchema,
  MinorUnitsSchema,
  PhoneE164Schema,
  VersionSchema,
  hasForbiddenOperatorKey,
  trimmedStringSchema,
} from './primitives.js';

export const SUPPORTED_STORE_CURRENCIES = ['INR'] as const;
export const SupportedStoreCurrencySchema = z.enum(SUPPORTED_STORE_CURRENCIES);
export type SupportedStoreCurrency = z.infer<typeof SupportedStoreCurrencySchema>;

/**
 * API-022 GET /api/settings/store public DTO (strict allowlist).
 * Never exposes store GeoJSON pin coordinates, courier payout, operational timeouts,
 * taxPolicyVersion, version/adminGuardVersion, updatedBy, or security/provider keys.
 */
export const PublicStoreSettingsSchema = z.strictObject({
  name: trimmedStringSchema(2, 120, 'Store name'),
  contactPhone: PhoneE164Schema.optional(),
  contactEmail: EmailSchema.optional(),
  currency: CurrencyCodeSchema,
  timeZone: TimeZoneSchema,
  isAcceptingOrders: z.boolean(),
  closedReason: trimmedStringSchema(1, 300, 'Closed reason').optional(),
  businessHours: BusinessHoursArraySchema,
  minimumSubtotalMinor: MinorUnitsSchema,
  deliveryFeeMinor: MinorUnitsSchema,
  freeDeliveryThresholdMinor: MinorUnitsSchema,
  enabledPaymentMethods: z.array(PaymentMethodSchema).max(2),
  deliveryRadiusMeters: z.number().int().positive().max(100_000),
});
export type PublicStoreSettings = z.infer<typeof PublicStoreSettingsSchema>;

/**
 * API-079 & API-080 StoreSettingsView DTO (ASD §23).
 * Includes all editable fields plus `storeKey`, `version`, `taxPolicyVersion?`, and `updatedAt`.
 * Excludes `adminGuardVersion`, `updatedBy`, and deployment security/provider secrets.
 */
export const StoreSettingsViewSchema = z.strictObject({
  storeKey: z.literal('default'),
  name: trimmedStringSchema(2, 120, 'Store name'),
  contactPhone: PhoneE164Schema.optional(),
  contactEmail: EmailSchema.optional(),
  location: GeoPointSchema.optional(),
  deliveryRadiusMeters: z.number().int().positive().max(100_000),
  currency: CurrencyCodeSchema,
  timeZone: TimeZoneSchema,
  businessHours: BusinessHoursArraySchema,
  isOrderingEnabled: z.boolean(),
  closedReason: trimmedStringSchema(1, 300, 'Closed reason').optional(),
  minimumSubtotalMinor: MinorUnitsSchema,
  deliveryFeeMinor: MinorUnitsSchema,
  freeDeliveryThresholdMinor: MinorUnitsSchema,
  enabledPaymentMethods: z.array(PaymentMethodSchema).max(2),
  courierPayoutMinor: MinorUnitsSchema,
  reservationMinutes: z.number().int().min(1).max(1440),
  offerMinutes: z.number().int().min(1).max(1440),
  staleLocationSeconds: z.number().int().min(5).max(3600),
  taxPolicyVersion: trimmedStringSchema(1, 64, 'Tax policy version').optional(),
  version: VersionSchema,
  updatedAt: IsoDateSchema,
});
export type StoreSettingsView = z.infer<typeof StoreSettingsViewSchema>;

/**
 * API-080 PATCH /api/admin/settings request DTO (ASD §23 strict allowlist).
 * Rejects unknown keys, Mongo operators, and restricted fields such as
 * `storeKey`, `adminGuardVersion`, `updatedBy`, `taxPolicyVersion`, or client `version`.
 */
export const UpdateStoreSettingsInputSchema = z
  .strictObject({
    name: trimmedStringSchema(2, 120, 'Store name').optional(),
    contactPhone: PhoneE164Schema.nullable().optional(),
    contactEmail: EmailSchema.nullable().optional(),
    location: GeoPointSchema.optional(),
    deliveryRadiusMeters: z.number().int().positive().max(100_000).optional(),
    currency: CurrencyCodeSchema.optional(),
    timeZone: TimeZoneSchema.optional(),
    businessHours: BusinessHoursArraySchema.optional(),
    isOrderingEnabled: z.boolean().optional(),
    closedReason: trimmedStringSchema(1, 300, 'Closed reason').nullable().optional(),
    minimumSubtotalMinor: MinorUnitsSchema.optional(),
    deliveryFeeMinor: MinorUnitsSchema.optional(),
    freeDeliveryThresholdMinor: MinorUnitsSchema.optional(),
    enabledPaymentMethods: z
      .array(PaymentMethodSchema)
      .max(2)
      .refine((methods) => new Set(methods).size === methods.length, {
        message: 'enabledPaymentMethods must not contain duplicates',
      })
      .optional(),
    courierPayoutMinor: MinorUnitsSchema.optional(),
    reservationMinutes: z.number().int().min(1).max(1440).optional(),
    offerMinutes: z.number().int().min(1).max(1440).optional(),
    staleLocationSeconds: z.number().int().min(5).max(3600).optional(),
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type UpdateStoreSettingsInput = z.infer<typeof UpdateStoreSettingsInputSchema>;

export const STORE_OPEN_STATUSES = ['OPEN', 'OUTSIDE_HOURS', 'PAUSED', 'UNCONFIGURED'] as const;
export const StoreOpenStatusSchema = z.enum(STORE_OPEN_STATUSES);
export type StoreOpenStatus = z.infer<typeof StoreOpenStatusSchema>;

export const CheckoutPricingPreviewSchema = z.strictObject({
  currency: CurrencyCodeSchema,
  timeZone: TimeZoneSchema,
  subtotalMinor: MinorUnitsSchema,
  minimumSubtotalMinor: MinorUnitsSchema,
  meetsMinimumSubtotal: z.boolean(),
  deliveryFeeMinor: MinorUnitsSchema,
  freeDeliveryThresholdMinor: MinorUnitsSchema,
  qualifiesForFreeDelivery: z.boolean(),
  taxMinor: MinorUnitsSchema,
  totalMinor: MinorUnitsSchema,
});
export type CheckoutPricingPreview = z.infer<typeof CheckoutPricingPreviewSchema>;

export const DeliveryServiceabilityEvaluationSchema = z.strictObject({
  settingsVersion: VersionSchema,
  storeStatus: StoreOpenStatusSchema,
  isAcceptingOrders: z.boolean(),
  closedReason: trimmedStringSchema(1, 300, 'Closed reason').optional(),
  serviceable: z.boolean(),
  distanceMeters: MinorUnitsSchema,
  radiusMeters: z.number().int().positive(),
  currency: CurrencyCodeSchema,
  timeZone: TimeZoneSchema,
  enabledPaymentMethods: z.array(PaymentMethodSchema).max(2),
  pricing: CheckoutPricingPreviewSchema.optional(),
});
export type DeliveryServiceabilityEvaluation = z.infer<
  typeof DeliveryServiceabilityEvaluationSchema
>;

export const EvaluateServiceabilityInputSchema = z.strictObject({
  deliveryLocation: GeoPointSchema,
  subtotalMinor: MinorUnitsSchema.optional(),
});
export type EvaluateServiceabilityInput = z.infer<typeof EvaluateServiceabilityInputSchema>;
