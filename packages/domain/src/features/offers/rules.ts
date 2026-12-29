import {
  DISCOUNT_STACKING_RULE_SUMMARY,
  addSafeMinor,
  multiplySafeMinor,
  type DiscountBreakdownDto,
  type OfferDiscountType,
} from '@quickcart/contracts';
import type {
  CouponRecord,
  GlobalCampaignRecord,
  GroceryItemOfferRecord,
} from '@quickcart/persistence';

export interface ProductOfferEvaluation {
  hasActiveOffer: boolean;
  originalUnitPriceMinor: number;
  effectiveUnitPriceMinor: number;
  unitDiscountMinor: number;
  badgeText: string | null;
}

export function formatOfferBadgeText(
  discountType: OfferDiscountType,
  discountValue: number,
  currency: string,
  customLabel?: string | null,
): string {
  if (customLabel && customLabel.trim().length > 0) {
    return customLabel.trim().slice(0, 60);
  }
  if (discountType === 'PERCENTAGE') {
    return `${discountValue}% OFF`;
  }
  const major = (discountValue / 100).toFixed(discountValue % 100 === 0 ? 0 : 2);
  const symbol = currency === 'INR' ? '₹' : `${currency} `;
  return `${symbol}${major} OFF`;
}

export function isDateWindowActive(
  now: Date,
  startDate?: Date | null,
  endDate?: Date | null,
): boolean {
  const nowMs = now.getTime();
  if (startDate && nowMs < startDate.getTime()) {
    return false;
  }
  if (endDate && nowMs > endDate.getTime()) {
    return false;
  }
  return true;
}

/**
 * Pure Tier-1 evaluation: targeted product offer applied to a single item's unit MRP price.
 * Never reduces unit price below 1 minor unit.
 */
export function evaluateProductOfferPrice(
  priceMinor: number,
  offer: GroceryItemOfferRecord | null | undefined,
  currency: string,
  now: Date,
): ProductOfferEvaluation {
  if (!offer || !offer.isActive || !isDateWindowActive(now, offer.startDate, offer.endDate)) {
    return {
      hasActiveOffer: false,
      originalUnitPriceMinor: priceMinor,
      effectiveUnitPriceMinor: priceMinor,
      unitDiscountMinor: 0,
      badgeText: null,
    };
  }

  let rawDiscount = 0;
  let badgeText: string | null = null;

  if (offer.discountType === 'PERCENTAGE') {
    const pct = Math.min(99, Math.max(1, offer.discountValue));
    rawDiscount = Math.floor((priceMinor * pct) / 100);
    badgeText = offer.label?.trim() || `${pct}% OFF`;
  } else if (offer.discountType === 'FIXED') {
    if (offer.salePriceMinor !== undefined && offer.salePriceMinor !== null && offer.salePriceMinor > 0) {
      if (offer.salePriceMinor < priceMinor) {
        rawDiscount = priceMinor - offer.salePriceMinor;
        const approxPct = Math.round((rawDiscount * 100) / priceMinor);
        badgeText = offer.label?.trim() || (approxPct > 0 ? `${approxPct}% OFF` : 'SALE');
      }
    } else if (offer.discountValue > 0) {
      rawDiscount = offer.discountValue;
      badgeText = formatOfferBadgeText('FIXED', Math.min(rawDiscount, Math.max(0, priceMinor - 1)), currency, offer.label);
    }
  }

  // Clamp so discounted unit price is strictly >= 1 minor unit
  const maxAllowedDiscount = Math.max(0, priceMinor - 1);
  const unitDiscountMinor = Math.min(Math.max(0, rawDiscount), maxAllowedDiscount);
  if (unitDiscountMinor <= 0) {
    return {
      hasActiveOffer: false,
      originalUnitPriceMinor: priceMinor,
      effectiveUnitPriceMinor: priceMinor,
      unitDiscountMinor: 0,
      badgeText: null,
    };
  }

  return {
    hasActiveOffer: true,
    originalUnitPriceMinor: priceMinor,
    effectiveUnitPriceMinor: priceMinor - unitDiscountMinor,
    unitDiscountMinor,
    badgeText,
  };
}

/**
 * Pure helper for percentage/fixed discount computation with optional max cap and floor clamp.
 */
export function computeCappedDiscountMinor(
  baseMinor: number,
  discountType: OfferDiscountType,
  discountValue: number,
  maxDiscountAmountMinor?: number | null,
  minRemainingMinor = 1,
): number {
  if (baseMinor <= minRemainingMinor || discountValue <= 0) {
    return 0;
  }

  let rawDiscount = 0;
  if (discountType === 'PERCENTAGE') {
    const pct = Math.min(95, Math.max(1, discountValue));
    rawDiscount = Math.floor((baseMinor * pct) / 100);
  } else {
    rawDiscount = discountValue;
  }

  if (maxDiscountAmountMinor !== undefined && maxDiscountAmountMinor !== null && maxDiscountAmountMinor > 0) {
    rawDiscount = Math.min(rawDiscount, maxDiscountAmountMinor);
  }

  const maxAllowed = Math.max(0, baseMinor - minRemainingMinor);
  return Math.min(Math.max(0, rawDiscount), maxAllowed);
}

export function isGlobalCampaignLive(
  campaign: Pick<GlobalCampaignRecord, 'isActive' | 'startDate' | 'endDate'> | null | undefined,
  now: Date,
): boolean {
  if (!campaign || !campaign.isActive) {
    return false;
  }
  return isDateWindowActive(now, campaign.startDate, campaign.endDate);
}

export function getUserCouponUsageCount(
  coupon: Pick<CouponRecord, 'userUsage'>,
  userId: string,
): number {
  const entry = coupon.userUsage?.find((item) => item.userId.toHexString() === userId);
  return entry?.count ?? 0;
}

export type CouponEligibilityFailureCode =
  | 'COUPON_INACTIVE'
  | 'COUPON_NOT_STARTED'
  | 'COUPON_EXPIRED'
  | 'COUPON_NOT_ELIGIBLE'
  | 'COUPON_USAGE_LIMIT_REACHED'
  | 'COUPON_USER_LIMIT_REACHED'
  | 'COUPON_MIN_SUBTOTAL_NOT_MET';

export type CouponEligibilityResult =
  | { eligible: true; discountMinor: number; remainingUsesForUser: number | null }
  | { eligible: false; code: CouponEligibilityFailureCode; message: string };

/**
 * Pure Tier-3 coupon validation evaluated against the subtotal remaining after
 * product offers and any active global campaign.
 */
export function evaluateCouponEligibility(input: {
  coupon: CouponRecord;
  userId: string;
  eligibleSubtotalMinor: number;
  currency: string;
  now: Date;
}): CouponEligibilityResult {
  const { coupon, userId, eligibleSubtotalMinor, currency, now } = input;
  const nowMs = now.getTime();

  if (!coupon.isActive) {
    return {
      eligible: false,
      code: 'COUPON_INACTIVE',
      message: `Coupon "${coupon.code}" is currently inactive.`,
    };
  }
  if (nowMs < coupon.startDate.getTime()) {
    return {
      eligible: false,
      code: 'COUPON_NOT_STARTED',
      message: `Coupon "${coupon.code}" is not active yet.`,
    };
  }
  if (nowMs > coupon.endDate.getTime()) {
    return {
      eligible: false,
      code: 'COUPON_EXPIRED',
      message: `Coupon "${coupon.code}" has expired.`,
    };
  }

  if (coupon.scope === 'SPECIFIC_USERS') {
    const isAssigned = coupon.assignedUserIds.some((id) => id.toHexString() === userId);
    if (!isAssigned) {
      return {
        eligible: false,
        code: 'COUPON_NOT_ELIGIBLE',
        message: `Coupon "${coupon.code}" is not assigned to your account.`,
      };
    }
  }

  if (
    coupon.usageLimitTotal !== null &&
    coupon.usageLimitTotal !== undefined &&
    coupon.usedCount >= coupon.usageLimitTotal
  ) {
    return {
      eligible: false,
      code: 'COUPON_USAGE_LIMIT_REACHED',
      message: `Coupon "${coupon.code}" has reached its total usage limit.`,
    };
  }

  const userUsed = getUserCouponUsageCount(coupon, userId);
  let remainingUsesForUser: number | null = null;
  if (coupon.usageLimitPerUser !== null && coupon.usageLimitPerUser !== undefined) {
    const remaining = coupon.usageLimitPerUser - userUsed;
    if (remaining <= 0) {
      return {
        eligible: false,
        code: 'COUPON_USER_LIMIT_REACHED',
        message: `You have already used coupon "${coupon.code}" the maximum allowed number of times.`,
      };
    }
    remainingUsesForUser = remaining;
  }

  if (
    coupon.minCartSubtotalMinor !== null &&
    coupon.minCartSubtotalMinor !== undefined &&
    eligibleSubtotalMinor < coupon.minCartSubtotalMinor
  ) {
    const major = (coupon.minCartSubtotalMinor / 100).toFixed(2);
    const symbol = currency === 'INR' ? '₹' : `${currency} `;
    return {
      eligible: false,
      code: 'COUPON_MIN_SUBTOTAL_NOT_MET',
      message: `Add items worth at least ${symbol}${major} (after item & store offers) to use coupon "${coupon.code}".`,
    };
  }

  const discountMinor = computeCappedDiscountMinor(
    eligibleSubtotalMinor,
    coupon.discountType,
    coupon.discountValue,
    coupon.maxDiscountAmountMinor,
    1,
  );

  return {
    eligible: true,
    discountMinor,
    remainingUsesForUser,
  };
}

export interface CartOfferLineInput {
  priceMinor: number;
  quantity: number;
  offer?: GroceryItemOfferRecord | null;
}

/**
 * Pure end-to-end sequential discount stack calculation:
 *   1. Targeted Product Offers (per line)
 *   2. Single active Global Promotional Campaign
 *   3. Optional Coupon Code
 * Preserves strictly positive integer minor units.
 */
export function calculateStackedDiscountsPure(input: {
  lines: readonly CartOfferLineInput[];
  globalCampaign: GlobalCampaignRecord | null | undefined;
  couponDiscountMinor: number;
  couponId?: string | null;
  couponCode?: string | null;
  currency: string;
  now: Date;
}): DiscountBreakdownDto {
  let originalSubtotalMinor = 0;
  let productDiscountMinor = 0;

  for (const line of input.lines) {
    const evalOffer = evaluateProductOfferPrice(line.priceMinor, line.offer, input.currency, input.now);
    const lineOriginal = multiplySafeMinor(line.priceMinor, line.quantity);
    const lineDiscount = multiplySafeMinor(evalOffer.unitDiscountMinor, line.quantity);
    originalSubtotalMinor = addSafeMinor(originalSubtotalMinor, lineOriginal);
    productDiscountMinor = addSafeMinor(productDiscountMinor, lineDiscount);
  }

  const afterProductSubtotalMinor = Math.max(0, originalSubtotalMinor - productDiscountMinor);

  let globalDiscountMinor = 0;
  let globalOfferId: string | null = null;
  let globalOfferName: string | null = null;

  if (input.globalCampaign && isGlobalCampaignLive(input.globalCampaign, input.now)) {
    globalDiscountMinor = computeCappedDiscountMinor(
      afterProductSubtotalMinor,
      input.globalCampaign.discountType,
      input.globalCampaign.discountValue,
      input.globalCampaign.maxDiscountAmountMinor,
      1,
    );
    if (globalDiscountMinor > 0) {
      globalOfferId = input.globalCampaign._id.toHexString();
      globalOfferName = input.globalCampaign.name;
    }
  }

  const afterGlobalSubtotalMinor = Math.max(0, afterProductSubtotalMinor - globalDiscountMinor);
  const clampedCouponDiscount = Math.min(
    Math.max(0, input.couponDiscountMinor),
    Math.max(0, afterGlobalSubtotalMinor - 1),
  );
  const finalSubtotalMinor = Math.max(0, afterGlobalSubtotalMinor - clampedCouponDiscount);
  const totalDiscountMinor = addSafeMinor(
    addSafeMinor(productDiscountMinor, globalDiscountMinor),
    clampedCouponDiscount,
  );

  return {
    currency: input.currency,
    originalSubtotalMinor,
    productDiscountMinor,
    afterProductSubtotalMinor,
    globalOfferId,
    globalOfferName,
    globalDiscountMinor,
    afterGlobalSubtotalMinor,
    couponId: clampedCouponDiscount > 0 ? (input.couponId ?? null) : null,
    couponCode: clampedCouponDiscount > 0 ? (input.couponCode ?? null) : null,
    couponDiscountMinor: clampedCouponDiscount,
    totalDiscountMinor,
    finalSubtotalMinor,
    stackingRule: DISCOUNT_STACKING_RULE_SUMMARY,
  };
}
