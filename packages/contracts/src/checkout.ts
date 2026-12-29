import { z } from 'zod';
import { PROPOSED_CART_MAX_DISTINCT_LINES, CartQuantitySchema } from './cart.js';
import { HttpsUrlSchema } from './catalog.js';
import { computePayloadHash } from './concurrency.js';
import {
  AttemptStatusSchema,
  AuditActorTypeSchema,
  OrderStatusSchema,
  PaymentMethodSchema,
  PaymentStatusSchema,
  ReservationStatusSchema,
} from './enums.js';
import { CurrencyCodeSchema, TimeZoneSchema } from './persistence.js';
import { CouponCodeSchema } from './offers.js';
import {
  GeoPointSchema,
  IsoCalendarDateSchema,
  IsoDateSchema,
  MinorUnitsSchema,
  ObjectIdSchema,
  PhoneE164Schema,
  PositiveMinorUnitsSchema,
  VersionSchema,
  hasForbiddenOperatorKey,
  trimmedStringSchema,
} from './primitives.js';

export const DEFAULT_QUOTE_TTL_SECONDS = 300;
export const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;
const POSTAL_CODE_REGEX = /^[a-zA-Z0-9\s-]{3,20}$/;

export const STAGE_07_ERROR_CODES = [
  'STORE_UNCONFIGURED',
  'STORE_CLOSED',
  'OUTSIDE_SERVICE_AREA',
  'MINIMUM_NOT_MET',
  'PAYMENT_METHOD_DISABLED',
  'QUOTE_EXPIRED',
  'QUOTE_CHANGED',
  'STOCK_CONFLICT',
  'ITEM_UNAVAILABLE',
  'PHONE_VERIFICATION_REQUIRED',
  'PHONE_MISMATCH',
  'EMAIL_VERIFICATION_REQUIRED',
  'IDEMPOTENCY_KEY_REQUIRED',
  'IDEMPOTENCY_CONFLICT',
] as const;
export type Stage07ErrorCode = (typeof STAGE_07_ERROR_CODES)[number];

export const DeliveryAddressSchema = z
  .strictObject({
    line1: trimmedStringSchema(3, 160, 'Address line 1'),
    line2: trimmedStringSchema(1, 160, 'Address line 2').optional(),
    landmark: trimmedStringSchema(1, 120, 'Landmark').optional(),
    city: trimmedStringSchema(2, 80, 'City'),
    state: trimmedStringSchema(2, 80, 'State'),
    postalCode: trimmedStringSchema(3, 20, 'Postal code').regex(
      POSTAL_CODE_REGEX,
      'Postal code must contain letters, numbers, spaces, or hyphens only',
    ),
    deliveryInstructions: trimmedStringSchema(1, 300, 'Delivery instructions').optional(),
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Delivery address contains disallowed operator keys',
  });
export type DeliveryAddress = z.infer<typeof DeliveryAddressSchema>;

export const CheckoutItemInputSchema = z.strictObject({
  productId: ObjectIdSchema,
  quantity: CartQuantitySchema,
});
export type CheckoutItemInput = z.infer<typeof CheckoutItemInputSchema>;

const CheckoutItemsArraySchema = z
  .array(CheckoutItemInputSchema)
  .min(1, 'At least one grocery item is required')
  .max(
    PROPOSED_CART_MAX_DISTINCT_LINES,
    `Orders cannot exceed ${PROPOSED_CART_MAX_DISTINCT_LINES} distinct items`,
  )
  .refine((items) => {
    const ids = new Set(items.map((item) => item.productId));
    return ids.size === items.length;
  }, 'Duplicate productId entries are not allowed');

// ---------------------------------------------------------------------------
// API-033: POST /api/checkout/quote
// ---------------------------------------------------------------------------

export const CheckoutInputSchema = z
  .strictObject({
    items: CheckoutItemsArraySchema,
    deliveryAddress: DeliveryAddressSchema,
    deliveryLocation: GeoPointSchema,
    contactPhone: PhoneE164Schema,
    paymentMethod: PaymentMethodSchema,
    couponCode: CouponCodeSchema.optional(),
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type CheckoutInput = z.infer<typeof CheckoutInputSchema>;

export const CheckoutQuoteLineSchema = z.strictObject({
  productId: ObjectIdSchema,
  sku: trimmedStringSchema(1, 64, 'SKU'),
  name: trimmedStringSchema(2, 120, 'Product name'),
  unit: trimmedStringSchema(1, 30, 'Pack unit'),
  categoryId: ObjectIdSchema,
  categoryName: trimmedStringSchema(2, 80, 'Category name'),
  imageUrl: HttpsUrlSchema,
  unitPriceMinor: PositiveMinorUnitsSchema,
  originalUnitPriceMinor: PositiveMinorUnitsSchema.optional(),
  productDiscountMinor: MinorUnitsSchema.optional(),
  discountBadge: trimmedStringSchema(1, 60, 'Discount badge').nullable().optional(),
  quantity: CartQuantitySchema,
  lineTotalMinor: PositiveMinorUnitsSchema,
  originalLineTotalMinor: PositiveMinorUnitsSchema.optional(),
  currency: CurrencyCodeSchema,
});
export type CheckoutQuoteLine = z.infer<typeof CheckoutQuoteLineSchema>;

export const CheckoutQuotePricingSchema = z.strictObject({
  currency: CurrencyCodeSchema,
  timeZone: TimeZoneSchema,
  subtotalMinor: MinorUnitsSchema,
  originalSubtotalMinor: MinorUnitsSchema.optional(),
  productDiscountMinor: MinorUnitsSchema.optional(),
  globalOfferId: ObjectIdSchema.nullable().optional(),
  globalOfferName: trimmedStringSchema(1, 120, 'Global offer name').nullable().optional(),
  globalDiscountMinor: MinorUnitsSchema.optional(),
  couponId: ObjectIdSchema.nullable().optional(),
  couponCode: trimmedStringSchema(2, 32, 'Coupon code').nullable().optional(),
  couponDiscountMinor: MinorUnitsSchema.optional(),
  totalDiscountMinor: MinorUnitsSchema.optional(),
  minimumSubtotalMinor: MinorUnitsSchema,
  meetsMinimumSubtotal: z.literal(true),
  deliveryFeeMinor: MinorUnitsSchema,
  freeDeliveryThresholdMinor: MinorUnitsSchema,
  qualifiesForFreeDelivery: z.boolean(),
  taxMinor: MinorUnitsSchema,
  totalMinor: PositiveMinorUnitsSchema,
  taxPolicyVersion: trimmedStringSchema(1, 64, 'Tax policy version').nullable(),
});
export type CheckoutQuotePricing = z.infer<typeof CheckoutQuotePricingSchema>;

export const CheckoutQuoteServiceabilitySchema = z.strictObject({
  serviceable: z.literal(true),
  distanceMeters: MinorUnitsSchema,
  radiusMeters: z.number().int().positive(),
  storeName: trimmedStringSchema(2, 120, 'Store name'),
});
export type CheckoutQuoteServiceability = z.infer<typeof CheckoutQuoteServiceabilitySchema>;

export const CheckoutPolicyNoticeSchema = z.strictObject({
  code: trimmedStringSchema(2, 64, 'Policy notice code'),
  message: trimmedStringSchema(4, 400, 'Policy notice message'),
});
export type CheckoutPolicyNotice = z.infer<typeof CheckoutPolicyNoticeSchema>;

export const CheckoutQuoteSchema = z.strictObject({
  quoteFingerprint: z.string().regex(SHA256_HEX_REGEX, 'Invalid quote fingerprint'),
  settingsVersion: VersionSchema,
  quotedAt: IsoDateSchema,
  validUntil: IsoDateSchema,
  quoteTtlSeconds: z.number().int().min(30).max(3600),
  reservationMinutes: z.number().int().min(1).max(1440),
  paymentMethod: PaymentMethodSchema,
  contactPhone: PhoneE164Schema,
  deliveryAddress: DeliveryAddressSchema,
  deliveryLocation: GeoPointSchema,
  serviceability: CheckoutQuoteServiceabilitySchema,
  items: z.array(CheckoutQuoteLineSchema).min(1).max(PROPOSED_CART_MAX_DISTINCT_LINES),
  pricing: CheckoutQuotePricingSchema,
  policyNotices: z.array(CheckoutPolicyNoticeSchema).max(10),
});
export type CheckoutQuoteDto = z.infer<typeof CheckoutQuoteSchema>;

// ---------------------------------------------------------------------------
// API-034, API-035, API-036: Orders, Timeline, Reservation & Payment Summary
// ---------------------------------------------------------------------------

export const OrderSubmitInputSchema = z
  .strictObject({
    items: CheckoutItemsArraySchema,
    deliveryAddress: DeliveryAddressSchema,
    deliveryLocation: GeoPointSchema,
    contactPhone: PhoneE164Schema,
    paymentMethod: PaymentMethodSchema,
    couponCode: CouponCodeSchema.optional(),
    quoteFingerprint: z.string().trim().regex(SHA256_HEX_REGEX, 'Invalid quote fingerprint'),
    settingsVersion: VersionSchema,
    validUntil: IsoDateSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type OrderSubmitInput = z.infer<typeof OrderSubmitInputSchema>;

export const OrderItemSnapshotDtoSchema = z.strictObject({
  productId: ObjectIdSchema,
  sku: trimmedStringSchema(1, 64, 'SKU'),
  name: trimmedStringSchema(2, 120, 'Product name'),
  unit: trimmedStringSchema(1, 30, 'Pack unit'),
  unitPriceMinor: PositiveMinorUnitsSchema,
  originalUnitPriceMinor: PositiveMinorUnitsSchema.optional(),
  productDiscountMinor: MinorUnitsSchema.optional(),
  discountBadge: trimmedStringSchema(1, 60, 'Discount badge').nullable().optional(),
  quantity: CartQuantitySchema,
  lineTotalMinor: PositiveMinorUnitsSchema,
  imageUrl: HttpsUrlSchema,
});
export type OrderItemSnapshotDto = z.infer<typeof OrderItemSnapshotDtoSchema>;

export const OrderPricingSnapshotDtoSchema = z.strictObject({
  subtotalMinor: MinorUnitsSchema,
  originalSubtotalMinor: MinorUnitsSchema.optional(),
  productDiscountMinor: MinorUnitsSchema.optional(),
  globalOfferId: ObjectIdSchema.nullable().optional(),
  globalOfferName: trimmedStringSchema(1, 120, 'Global offer name').nullable().optional(),
  globalDiscountMinor: MinorUnitsSchema.optional(),
  couponId: ObjectIdSchema.nullable().optional(),
  couponCode: trimmedStringSchema(2, 32, 'Coupon code').nullable().optional(),
  couponDiscountMinor: MinorUnitsSchema.optional(),
  totalDiscountMinor: MinorUnitsSchema.optional(),
  deliveryFeeMinor: MinorUnitsSchema,
  taxMinor: MinorUnitsSchema,
  totalMinor: PositiveMinorUnitsSchema,
  minimumSubtotalMinor: MinorUnitsSchema,
  freeDeliveryThresholdMinor: MinorUnitsSchema,
  qualifiesForFreeDelivery: z.boolean(),
  taxPolicyVersion: trimmedStringSchema(1, 64, 'Tax policy version').nullable(),
});
export type OrderPricingSnapshotDto = z.infer<typeof OrderPricingSnapshotDtoSchema>;

export const OrderServiceabilitySnapshotDtoSchema = z.strictObject({
  distanceMeters: MinorUnitsSchema,
  radiusMeters: z.number().int().positive(),
});
export type OrderServiceabilitySnapshotDto = z.infer<typeof OrderServiceabilitySnapshotDtoSchema>;

export const OrderTimelineEntryDtoSchema = z.strictObject({
  id: ObjectIdSchema,
  fromStatus: OrderStatusSchema.nullable(),
  toStatus: OrderStatusSchema,
  actorType: AuditActorTypeSchema,
  actorId: ObjectIdSchema.nullable(),
  reason: trimmedStringSchema(1, 300, 'Status reason'),
  occurredAt: IsoDateSchema,
});
export type OrderTimelineEntryDto = z.infer<typeof OrderTimelineEntryDtoSchema>;

export const OrderPaymentSummaryDtoSchema = z.strictObject({
  paymentAttemptId: ObjectIdSchema,
  method: PaymentMethodSchema,
  provider: PaymentMethodSchema,
  paymentStatus: PaymentStatusSchema,
  attemptStatus: AttemptStatusSchema,
  amountMinor: PositiveMinorUnitsSchema,
  currency: CurrencyCodeSchema,
  checkoutUrl: HttpsUrlSchema.nullable(),
  settledAt: IsoDateSchema.nullable(),
  expiresAt: IsoDateSchema.nullable(),
});
export type OrderPaymentSummaryDto = z.infer<typeof OrderPaymentSummaryDtoSchema>;

export const OrderReservationSummaryDtoSchema = z.strictObject({
  reservationId: ObjectIdSchema,
  status: ReservationStatusSchema,
  reservationMinutes: z.number().int().min(1).max(1440),
  expiresAt: IsoDateSchema,
  releasedAt: IsoDateSchema.nullable(),
  committedAt: IsoDateSchema.nullable(),
});
export type OrderReservationSummaryDto = z.infer<typeof OrderReservationSummaryDtoSchema>;

export const OrderAllowedActionsDtoSchema = z.strictObject({
  canCancel: z.boolean(),
  canPayOnline: z.boolean(),
  canTrack: z.boolean(),
  canChat: z.boolean(),
});
export type OrderAllowedActionsDto = z.infer<typeof OrderAllowedActionsDtoSchema>;

export const OrderSummaryDtoSchema = z.strictObject({
  id: ObjectIdSchema,
  orderNumber: trimmedStringSchema(4, 32, 'Order number'),
  orderStatus: OrderStatusSchema,
  paymentMethod: PaymentMethodSchema,
  paymentStatus: PaymentStatusSchema,
  currency: CurrencyCodeSchema,
  timeZone: TimeZoneSchema,
  itemCount: z.number().int().positive(),
  totalUnits: z.number().int().positive(),
  totalMinor: PositiveMinorUnitsSchema,
  reservationExpiresAt: IsoDateSchema,
  currentAssignmentId: ObjectIdSchema.nullable().optional(),
  confirmedAt: IsoDateSchema.nullable().optional(),
  preparingAt: IsoDateSchema.nullable().optional(),
  readyForPickupAt: IsoDateSchema.nullable().optional(),
  pickedUpAt: IsoDateSchema.nullable().optional(),
  outForDeliveryAt: IsoDateSchema.nullable().optional(),
  deliveredAt: IsoDateSchema.nullable().optional(),
  cancelledAt: IsoDateSchema.nullable().optional(),
  placedAt: IsoDateSchema,
  version: VersionSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type OrderSummaryDto = z.infer<typeof OrderSummaryDtoSchema>;

export const OrderDetailDtoSchema = z.strictObject({
  id: ObjectIdSchema,
  orderNumber: trimmedStringSchema(4, 32, 'Order number'),
  customerId: ObjectIdSchema,
  customerName: trimmedStringSchema(1, 80, 'Customer name'),
  contactPhone: PhoneE164Schema,
  orderStatus: OrderStatusSchema,
  paymentMethod: PaymentMethodSchema,
  paymentStatus: PaymentStatusSchema,
  currency: CurrencyCodeSchema,
  timeZone: TimeZoneSchema,
  settingsVersion: VersionSchema,
  deliveryAddress: DeliveryAddressSchema,
  deliveryLocation: GeoPointSchema,
  serviceability: OrderServiceabilitySnapshotDtoSchema,
  items: z.array(OrderItemSnapshotDtoSchema).min(1),
  pricing: OrderPricingSnapshotDtoSchema,
  reservation: OrderReservationSummaryDtoSchema,
  payment: OrderPaymentSummaryDtoSchema,
  timeline: z.array(OrderTimelineEntryDtoSchema).min(1),
  allowedActions: OrderAllowedActionsDtoSchema,
  currentAssignmentId: ObjectIdSchema.nullable(),
  courierId: ObjectIdSchema.nullable(),
  courierName: trimmedStringSchema(1, 80, 'Courier name').nullable(),
  confirmedAt: IsoDateSchema.nullable(),
  preparingAt: IsoDateSchema.nullable(),
  readyForPickupAt: IsoDateSchema.nullable(),
  pickedUpAt: IsoDateSchema.nullable().optional(),
  outForDeliveryAt: IsoDateSchema.nullable().optional(),
  deliveredAt: IsoDateSchema.nullable().optional(),
  cancellationReason: trimmedStringSchema(1, 300, 'Cancellation reason').nullable(),
  cancelledAt: IsoDateSchema.nullable(),
  cancelledBy: ObjectIdSchema.nullable(),
  placedAt: IsoDateSchema,
  version: VersionSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type OrderDetailDto = z.infer<typeof OrderDetailDtoSchema>;

export const CreateOrderResultDtoSchema = z.strictObject({
  order: OrderDetailDtoSchema,
  payment: OrderPaymentSummaryDtoSchema,
});
export type CreateOrderResultDto = z.infer<typeof CreateOrderResultDtoSchema>;

export const OrdersListQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  orderStatus: OrderStatusSchema.optional(),
  paymentStatus: PaymentStatusSchema.optional(),
  from: IsoCalendarDateSchema.optional(),
  to: IsoCalendarDateSchema.optional(),
});
export type OrdersListQuery = z.infer<typeof OrdersListQuerySchema>;

/**
 * Normalizes a `CheckoutQuoteDto` into the exact `OrderSubmitInput` payload sent to
 * `API-034 POST /api/orders` so `payloadHash` stays stable across retries.
 */
export function toOrderSubmitInputFromQuote(quote: CheckoutQuoteDto): OrderSubmitInput {
  return OrderSubmitInputSchema.parse({
    items: [...quote.items]
      .sort((a, b) => a.productId.localeCompare(b.productId))
      .map((item) => ({
        productId: item.productId,
        quantity: item.quantity,
      })),
    deliveryAddress: quote.deliveryAddress,
    deliveryLocation: quote.deliveryLocation,
    contactPhone: quote.contactPhone,
    paymentMethod: quote.paymentMethod,
    ...(quote.pricing.couponCode ? { couponCode: quote.pricing.couponCode } : {}),
    quoteFingerprint: quote.quoteFingerprint,
    settingsVersion: quote.settingsVersion,
    validUntil: quote.validUntil,
  });
}

export async function computeOrderPayloadHash(input: OrderSubmitInput): Promise<string> {
  const normalizedAddress: DeliveryAddress = {
    line1: input.deliveryAddress.line1.trim(),
    ...(input.deliveryAddress.line2 ? { line2: input.deliveryAddress.line2.trim() } : {}),
    ...(input.deliveryAddress.landmark ? { landmark: input.deliveryAddress.landmark.trim() } : {}),
    city: input.deliveryAddress.city.trim(),
    state: input.deliveryAddress.state.trim(),
    postalCode: input.deliveryAddress.postalCode.trim(),
    ...(input.deliveryAddress.deliveryInstructions
      ? { deliveryInstructions: input.deliveryAddress.deliveryInstructions.trim() }
      : {}),
  };

  const canonical = {
    items: [...input.items]
      .sort((a, b) => a.productId.localeCompare(b.productId))
      .map((item) => ({
        productId: item.productId,
        quantity: item.quantity,
      })),
    deliveryAddress: normalizedAddress,
    deliveryLocation: {
      type: input.deliveryLocation.type,
      coordinates: [input.deliveryLocation.coordinates[0], input.deliveryLocation.coordinates[1]],
    },
    contactPhone: input.contactPhone.trim(),
    paymentMethod: input.paymentMethod,
    ...(input.couponCode ? { couponCode: input.couponCode } : {}),
    quoteFingerprint: input.quoteFingerprint,
    settingsVersion: input.settingsVersion,
    validUntil: input.validUntil,
  };

  return computePayloadHash(canonical);
}
