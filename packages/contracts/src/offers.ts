import { z } from 'zod';
import { CurrencyCodeSchema } from './persistence.js';
import {
  IsoDateSchema,
  MinorUnitsSchema,
  ObjectIdSchema,
  PositiveMinorUnitsSchema,
  VersionSchema,
  hasForbiddenOperatorKey,
  trimmedStringSchema,
} from './primitives.js';

export const OFFER_DISCOUNT_TYPES = ['PERCENTAGE', 'FIXED'] as const;
export const OfferDiscountTypeSchema = z.enum(OFFER_DISCOUNT_TYPES);
export type OfferDiscountType = z.infer<typeof OfferDiscountTypeSchema>;

export const COUPON_SCOPES = ['ALL_USERS', 'SPECIFIC_USERS'] as const;
export const CouponScopeSchema = z.enum(COUPON_SCOPES);
export type CouponScope = z.infer<typeof CouponScopeSchema>;

export const OFFERS_ERROR_CODES = [
  'COUPON_NOT_FOUND',
  'COUPON_CODE_EXISTS',
  'COUPON_INACTIVE',
  'COUPON_EXPIRED',
  'COUPON_NOT_STARTED',
  'COUPON_NOT_ELIGIBLE',
  'COUPON_MIN_SUBTOTAL_NOT_MET',
  'COUPON_USAGE_LIMIT_REACHED',
  'COUPON_USER_LIMIT_REACHED',
  'COUPON_EXHAUSTED',
  'CAMPAIGN_NOT_FOUND',
  'INVALID_OFFER_CONFIG',
] as const;
export type OffersErrorCode = (typeof OFFERS_ERROR_CODES)[number];

export const DISCOUNT_STACKING_RULE_SUMMARY =
  'Discounts apply sequentially: (1) Targeted Product Offers on item MRP → (2) Single active Global Campaign on the product-discounted subtotal → (3) One Coupon Code on the remaining subtotal. Store minimum order value is checked on original MRP subtotal; delivery fee uses the final net subtotal.';

export const COUPON_CODE_REGEX = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;

export function normalizeCouponCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export const CouponCodeSchema = z
  .string()
  .transform((val) => normalizeCouponCode(val))
  .refine((val) => COUPON_CODE_REGEX.test(val), {
    message:
      'Coupon code must be 2–32 uppercase letters, numbers, hyphens, or underscores (no spaces).',
  });

// ---------------------------------------------------------------------------
// Targeted Product Offer (embedded on GroceryItem)
// ---------------------------------------------------------------------------

export const ProductOfferSchema = z.strictObject({
  isActive: z.boolean(),
  discountType: OfferDiscountTypeSchema,
  discountValue: z.number().int().min(1),
  salePriceMinor: PositiveMinorUnitsSchema.nullable().optional(),
  label: trimmedStringSchema(1, 60, 'Offer label').nullable().optional(),
  startDate: IsoDateSchema.nullable().optional(),
  endDate: IsoDateSchema.nullable().optional(),
});
export type ProductOfferDto = z.infer<typeof ProductOfferSchema>;

export const ProductOfferInputSchema = z
  .strictObject({
    isActive: z.boolean(),
    discountType: OfferDiscountTypeSchema.default('PERCENTAGE'),
    discountValue: z.number().int().min(0).default(0),
    salePriceMinor: PositiveMinorUnitsSchema.nullable().optional(),
    label: trimmedStringSchema(1, 60, 'Offer label').nullable().optional(),
    startDate: IsoDateSchema.nullable().optional(),
    endDate: IsoDateSchema.nullable().optional(),
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  })
  .superRefine((val, ctx) => {
    if (val.isActive) {
      if (val.discountType === 'PERCENTAGE') {
        if (val.discountValue < 1 || val.discountValue > 99) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['discountValue'],
            message: 'Percentage discount must be between 1 and 99.',
          });
        }
      } else if (val.discountType === 'FIXED') {
        const hasSalePrice = val.salePriceMinor !== undefined && val.salePriceMinor !== null;
        if (!hasSalePrice && val.discountValue < 1) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['discountValue'],
            message: 'Provide a positive fixed discount amount or a fixed sale price.',
          });
        }
      }
    }
    if (val.startDate && val.endDate && Date.parse(val.endDate) <= Date.parse(val.startDate)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endDate'],
        message: 'End date must be after start date.',
      });
    }
  });
export type ProductOfferInput = z.infer<typeof ProductOfferInputSchema>;

export const BulkProductOfferInputSchema = z
  .strictObject({
    productIds: z
      .array(ObjectIdSchema)
      .min(1, 'Select at least one product')
      .max(100, 'Cannot update more than 100 products at once'),
    offer: ProductOfferInputSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type BulkProductOfferInput = z.infer<typeof BulkProductOfferInputSchema>;

// ---------------------------------------------------------------------------
// Global Promotional Campaigns
// ---------------------------------------------------------------------------

export const GlobalCampaignDtoSchema = z.strictObject({
  id: ObjectIdSchema,
  name: trimmedStringSchema(2, 120, 'Campaign name'),
  description: trimmedStringSchema(1, 400, 'Campaign description').nullable().optional(),
  bannerText: trimmedStringSchema(1, 200, 'Banner text').nullable().optional(),
  discountType: OfferDiscountTypeSchema,
  discountValue: z.number().int().min(1),
  maxDiscountAmountMinor: PositiveMinorUnitsSchema.nullable().optional(),
  startDate: IsoDateSchema,
  endDate: IsoDateSchema,
  isActive: z.boolean(),
  isCurrentlyLive: z.boolean(),
  badgeText: trimmedStringSchema(1, 60, 'Badge text'),
  version: VersionSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type GlobalCampaignDto = z.infer<typeof GlobalCampaignDtoSchema>;

export const ActiveGlobalCampaignPublicDtoSchema = z.strictObject({
  id: ObjectIdSchema,
  name: trimmedStringSchema(2, 120, 'Campaign name'),
  description: trimmedStringSchema(1, 400, 'Campaign description').nullable().optional(),
  bannerText: trimmedStringSchema(1, 200, 'Banner text').nullable().optional(),
  discountType: OfferDiscountTypeSchema,
  discountValue: z.number().int().min(1),
  maxDiscountAmountMinor: PositiveMinorUnitsSchema.nullable().optional(),
  startDate: IsoDateSchema,
  endDate: IsoDateSchema,
  badgeText: trimmedStringSchema(1, 60, 'Badge text'),
});
export type ActiveGlobalCampaignPublicDto = z.infer<typeof ActiveGlobalCampaignPublicDtoSchema>;

export const CreateGlobalCampaignInputSchema = z
  .strictObject({
    name: trimmedStringSchema(2, 120, 'Campaign name'),
    description: trimmedStringSchema(1, 400, 'Campaign description').nullable().optional(),
    bannerText: trimmedStringSchema(1, 200, 'Banner text').nullable().optional(),
    discountType: OfferDiscountTypeSchema,
    discountValue: z.number().int().min(1),
    maxDiscountAmountMinor: PositiveMinorUnitsSchema.nullable().optional(),
    startDate: IsoDateSchema,
    endDate: IsoDateSchema,
    isActive: z.boolean().default(false),
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  })
  .superRefine((val, ctx) => {
    if (val.discountType === 'PERCENTAGE' && val.discountValue > 95) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['discountValue'],
        message: 'Percentage campaign discount must be between 1 and 95.',
      });
    }
    if (Date.parse(val.endDate) <= Date.parse(val.startDate)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endDate'],
        message: 'Campaign end date must be after start date.',
      });
    }
  });
export type CreateGlobalCampaignInput = z.infer<typeof CreateGlobalCampaignInputSchema>;

export const UpdateGlobalCampaignInputSchema = z
  .strictObject({
    name: trimmedStringSchema(2, 120, 'Campaign name').optional(),
    description: trimmedStringSchema(1, 400, 'Campaign description').nullable().optional(),
    bannerText: trimmedStringSchema(1, 200, 'Banner text').nullable().optional(),
    discountType: OfferDiscountTypeSchema.optional(),
    discountValue: z.number().int().min(1).optional(),
    maxDiscountAmountMinor: PositiveMinorUnitsSchema.nullable().optional(),
    startDate: IsoDateSchema.optional(),
    endDate: IsoDateSchema.optional(),
    isActive: z.boolean().optional(),
    expectedVersion: VersionSchema.optional(),
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type UpdateGlobalCampaignInput = z.infer<typeof UpdateGlobalCampaignInputSchema>;

// ---------------------------------------------------------------------------
// Custom Coupons
// ---------------------------------------------------------------------------

export const CouponDtoSchema = z.strictObject({
  id: ObjectIdSchema,
  code: trimmedStringSchema(2, 32, 'Coupon code'),
  description: trimmedStringSchema(1, 300, 'Coupon description').nullable().optional(),
  discountType: OfferDiscountTypeSchema,
  discountValue: z.number().int().min(1),
  maxDiscountAmountMinor: PositiveMinorUnitsSchema.nullable().optional(),
  minCartSubtotalMinor: MinorUnitsSchema.nullable().optional(),
  startDate: IsoDateSchema,
  endDate: IsoDateSchema,
  usageLimitTotal: z.number().int().min(1).nullable().optional(),
  usageLimitPerUser: z.number().int().min(1).nullable().optional(),
  usedCount: z.number().int().min(0),
  scope: CouponScopeSchema,
  assignedUserIds: z.array(ObjectIdSchema),
  isActive: z.boolean(),
  version: VersionSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type CouponDto = z.infer<typeof CouponDtoSchema>;

export const AvailableCouponDtoSchema = z.strictObject({
  id: ObjectIdSchema,
  code: trimmedStringSchema(2, 32, 'Coupon code'),
  description: trimmedStringSchema(1, 300, 'Coupon description').nullable().optional(),
  discountType: OfferDiscountTypeSchema,
  discountValue: z.number().int().min(1),
  maxDiscountAmountMinor: PositiveMinorUnitsSchema.nullable().optional(),
  minCartSubtotalMinor: MinorUnitsSchema.nullable().optional(),
  endDate: IsoDateSchema,
  scope: CouponScopeSchema,
  badgeText: trimmedStringSchema(1, 60, 'Discount badge'),
  remainingUsesForUser: z.number().int().min(0).nullable().optional(),
});
export type AvailableCouponDto = z.infer<typeof AvailableCouponDtoSchema>;

export const CreateCouponInputSchema = z
  .strictObject({
    code: CouponCodeSchema,
    description: trimmedStringSchema(1, 300, 'Coupon description').nullable().optional(),
    discountType: OfferDiscountTypeSchema,
    discountValue: z.number().int().min(1),
    maxDiscountAmountMinor: PositiveMinorUnitsSchema.nullable().optional(),
    minCartSubtotalMinor: MinorUnitsSchema.nullable().optional(),
    startDate: IsoDateSchema,
    endDate: IsoDateSchema,
    usageLimitTotal: z.number().int().min(1).nullable().optional(),
    usageLimitPerUser: z.number().int().min(1).nullable().optional(),
    scope: CouponScopeSchema.default('ALL_USERS'),
    assignedUserIds: z.array(ObjectIdSchema).max(500).default([]),
    isActive: z.boolean().default(true),
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  })
  .superRefine((val, ctx) => {
    if (val.discountType === 'PERCENTAGE' && val.discountValue > 95) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['discountValue'],
        message: 'Percentage coupon discount must be between 1 and 95.',
      });
    }
    if (Date.parse(val.endDate) <= Date.parse(val.startDate)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endDate'],
        message: 'Coupon end date must be after start date.',
      });
    }
    if (val.scope === 'SPECIFIC_USERS' && val.assignedUserIds.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['assignedUserIds'],
        message: 'Assign at least one user when coupon scope is SPECIFIC_USERS.',
      });
    }
  });
export type CreateCouponInput = z.infer<typeof CreateCouponInputSchema>;

export const UpdateCouponInputSchema = z
  .strictObject({
    code: CouponCodeSchema.optional(),
    description: trimmedStringSchema(1, 300, 'Coupon description').nullable().optional(),
    discountType: OfferDiscountTypeSchema.optional(),
    discountValue: z.number().int().min(1).optional(),
    maxDiscountAmountMinor: PositiveMinorUnitsSchema.nullable().optional(),
    minCartSubtotalMinor: MinorUnitsSchema.nullable().optional(),
    startDate: IsoDateSchema.optional(),
    endDate: IsoDateSchema.optional(),
    usageLimitTotal: z.number().int().min(1).nullable().optional(),
    usageLimitPerUser: z.number().int().min(1).nullable().optional(),
    scope: CouponScopeSchema.optional(),
    assignedUserIds: z.array(ObjectIdSchema).max(500).optional(),
    isActive: z.boolean().optional(),
    expectedVersion: VersionSchema.optional(),
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type UpdateCouponInput = z.infer<typeof UpdateCouponInputSchema>;

// ---------------------------------------------------------------------------
// Server-side Coupon Validation (POST /api/coupons/validate)
// ---------------------------------------------------------------------------

export const ValidateCouponItemInputSchema = z.strictObject({
  productId: ObjectIdSchema,
  quantity: z.number().int().min(1).max(99),
});

export const ValidateCouponInputSchema = z
  .strictObject({
    code: CouponCodeSchema,
    items: z.array(ValidateCouponItemInputSchema).min(1).max(50),
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type ValidateCouponInput = z.infer<typeof ValidateCouponInputSchema>;

export const DiscountBreakdownDtoSchema = z.strictObject({
  currency: CurrencyCodeSchema,
  originalSubtotalMinor: MinorUnitsSchema,
  productDiscountMinor: MinorUnitsSchema,
  afterProductSubtotalMinor: MinorUnitsSchema,
  globalOfferId: ObjectIdSchema.nullable().optional(),
  globalOfferName: trimmedStringSchema(1, 120, 'Global offer name').nullable().optional(),
  globalDiscountMinor: MinorUnitsSchema,
  afterGlobalSubtotalMinor: MinorUnitsSchema,
  couponId: ObjectIdSchema.nullable().optional(),
  couponCode: trimmedStringSchema(2, 32, 'Coupon code').nullable().optional(),
  couponDiscountMinor: MinorUnitsSchema,
  totalDiscountMinor: MinorUnitsSchema,
  finalSubtotalMinor: MinorUnitsSchema,
  stackingRule: z.string(),
});
export type DiscountBreakdownDto = z.infer<typeof DiscountBreakdownDtoSchema>;

export const ValidateCouponResultDtoSchema = z.strictObject({
  valid: z.literal(true),
  coupon: AvailableCouponDtoSchema,
  discountAmountMinor: MinorUnitsSchema,
  breakdown: DiscountBreakdownDtoSchema,
  message: z.string(),
});
export type ValidateCouponResultDto = z.infer<typeof ValidateCouponResultDtoSchema>;
