import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import {
  CreateCouponInputSchema,
  CreateGlobalCampaignInputSchema,
  ProductOfferInputSchema,
  computeOrderPayloadHash,
  normalizeCouponCode,
  type CheckoutInput,
} from '@quickcart/contracts';
import {
  calculateStackedDiscountsPure,
  computeCappedDiscountMinor,
  computeOrderQuoteFingerprint,
  evaluateCheckoutQuotePure,
  evaluateCouponEligibility,
  evaluateProductOfferPrice,
  isGlobalCampaignLive,
} from '@quickcart/domain';
import type {
  CategoryRecord,
  CouponRecord,
  GlobalCampaignRecord,
  GroceryItemRecord,
  StoreSettingsAttrs,
} from '@quickcart/persistence';

function oid(seed: number): Types.ObjectId {
  return new Types.ObjectId(seed.toString(16).padStart(24, '0'));
}

const NOW = new Date('2026-12-28T12:00:00.000Z');
const PAST = new Date('2026-12-20T00:00:00.000Z');
const FUTURE = new Date('2027-01-10T00:00:00.000Z');
const FAR_FUTURE = new Date('2027-02-01T00:00:00.000Z');
const YESTERDAY = new Date('2026-12-27T00:00:00.000Z');

const USER_1 = oid(101);
const USER_2 = oid(102);
const CATEGORY_ID = oid(201);
const PRODUCT_A_ID = oid(301);
const PRODUCT_B_ID = oid(302);
const CAMPAIGN_ID = oid(401);
const COUPON_ID = oid(501);

function makeBaseCoupon(overrides: Partial<CouponRecord> = {}): CouponRecord {
  return {
    _id: COUPON_ID,
    code: 'WELCOME50',
    description: 'Welcome offer',
    discountType: 'FIXED',
    discountValue: 5000,
    maxDiscountAmountMinor: null,
    minCartSubtotalMinor: null,
    startDate: PAST,
    endDate: FUTURE,
    usageLimitTotal: null,
    usageLimitPerUser: null,
    usedCount: 0,
    userUsage: [],
    scope: 'ALL_USERS',
    assignedUserIds: [],
    isActive: true,
    createdBy: oid(900),
    updatedBy: oid(900),
    version: 1,
    createdAt: PAST,
    updatedAt: PAST,
    ...overrides,
  };
}

function makeBaseCampaign(overrides: Partial<GlobalCampaignRecord> = {}): GlobalCampaignRecord {
  return {
    _id: CAMPAIGN_ID,
    name: 'Diwali Offer',
    description: 'Festival store-wide savings',
    bannerText: '10% off on all products',
    discountType: 'PERCENTAGE',
    discountValue: 10,
    maxDiscountAmountMinor: null,
    startDate: PAST,
    endDate: FUTURE,
    isActive: true,
    createdBy: oid(900),
    updatedBy: oid(900),
    version: 1,
    createdAt: PAST,
    updatedAt: PAST,
    ...overrides,
  };
}

function makeStoreSettings(overrides: Partial<StoreSettingsAttrs> = {}): StoreSettingsAttrs {
  return {
    storeKey: 'default',
    name: 'QuickCart Central',
    contactPhone: '+919876543210',
    contactEmail: 'ops@quickcart.test',
    location: { type: 'Point', coordinates: [77.5946, 12.9716] },
    deliveryRadiusMeters: 5000,
    currency: 'INR',
    timeZone: 'Asia/Kolkata',
    businessHours: [
      { day: 0, startMinute: 0, endMinute: 1440 },
      { day: 1, startMinute: 0, endMinute: 1440 },
      { day: 2, startMinute: 0, endMinute: 1440 },
      { day: 3, startMinute: 0, endMinute: 1440 },
      { day: 4, startMinute: 0, endMinute: 1440 },
      { day: 5, startMinute: 0, endMinute: 1440 },
      { day: 6, startMinute: 0, endMinute: 1440 },
    ],
    isOrderingEnabled: true,
    minimumSubtotalMinor: 10000, // ₹100.00
    deliveryFeeMinor: 3000, // ₹30.00
    freeDeliveryThresholdMinor: 30000, // ₹300.00
    enabledPaymentMethods: ['cod'],
    courierPayoutMinor: 4000,
    reservationMinutes: 15,
    offerMinutes: 3,
    staleLocationSeconds: 60,
    version: 1,
    adminGuardVersion: 0,
    updatedBy: null,
    ...overrides,
  };
}

function makeCategory(): CategoryRecord {
  return {
    _id: CATEGORY_ID,
    name: 'Staples',
    normalizedName: 'staples',
    slug: 'staples',
    sortOrder: 1,
    isActive: true,
    archivedAt: null,
    createdBy: oid(900),
    updatedBy: oid(900),
    version: 1,
    guardCounter: 0,
    createdAt: PAST,
    updatedAt: PAST,
  };
}

function makeProduct(
  id: Types.ObjectId,
  name: string,
  priceMinor: number,
  offer?: GroceryItemRecord['offer'],
): GroceryItemRecord {
  const sku = `SKU-${id.toHexString().slice(-4)}`;
  return {
    _id: id,
    categoryId: CATEGORY_ID,
    sku,
    normalizedSku: sku,
    name,
    unit: '1 kg',
    priceMinor,
    imageUrl: 'https://example.com/item.jpg',
    imagePublicId: `img-${id.toHexString().slice(-4)}`,
    onHand: 50,
    reserved: 0,
    lowStockThreshold: 5,
    isActive: true,
    isSellable: true,
    archivedAt: null,
    createdBy: oid(900),
    updatedBy: oid(900),
    ...(offer ? { offer } : {}),
    version: 1,
    createdAt: PAST,
    updatedAt: PAST,
  };
}

describe('Coupons & Custom Offers System', () => {
  describe('contracts & normalization', () => {
    it('normalizes coupon codes to trimmed uppercase', () => {
      expect(normalizeCouponCode('  diwali_50  ')).toBe('DIWALI_50');
    });

    it('rejects SPECIFIC_USERS coupon without assignedUserIds', () => {
      const parsed = CreateCouponInputSchema.safeParse({
        code: 'vip10',
        discountType: 'PERCENTAGE',
        discountValue: 10,
        startDate: PAST.toISOString(),
        endDate: FUTURE.toISOString(),
        scope: 'SPECIFIC_USERS',
        assignedUserIds: [],
      });
      expect(parsed.success).toBe(false);
    });

    it('validates active percentage product offer bounds (1–99)', () => {
      expect(
        ProductOfferInputSchema.safeParse({
          isActive: true,
          discountType: 'PERCENTAGE',
          discountValue: 15,
        }).success,
      ).toBe(true);

      expect(
        ProductOfferInputSchema.safeParse({
          isActive: true,
          discountType: 'PERCENTAGE',
          discountValue: 100,
        }).success,
      ).toBe(false);
    });

    it('rejects global campaign with endDate <= startDate', () => {
      const parsed = CreateGlobalCampaignInputSchema.safeParse({
        name: 'Bad Window',
        discountType: 'PERCENTAGE',
        discountValue: 10,
        startDate: FUTURE.toISOString(),
        endDate: PAST.toISOString(),
      });
      expect(parsed.success).toBe(false);
    });
  });

  describe('Tier 1 — Targeted Product Offers', () => {
    it('applies percentage discount using floor minor units', () => {
      const result = evaluateProductOfferPrice(
        1005,
        { isActive: true, discountType: 'PERCENTAGE', discountValue: 15 },
        'INR',
        NOW,
      );
      expect(result.hasActiveOffer).toBe(true);
      expect(result.unitDiscountMinor).toBe(Math.floor((1005 * 15) / 100)); // 150
      expect(result.effectiveUnitPriceMinor).toBe(855);
      expect(result.badgeText).toBe('15% OFF');
    });

    it('applies fixed amount off and formats badge', () => {
      const result = evaluateProductOfferPrice(
        10000,
        { isActive: true, discountType: 'FIXED', discountValue: 2500 },
        'INR',
        NOW,
      );
      expect(result.hasActiveOffer).toBe(true);
      expect(result.effectiveUnitPriceMinor).toBe(7500);
      expect(result.unitDiscountMinor).toBe(2500);
      expect(result.badgeText).toBe('₹25 OFF');
    });

    it('applies fixed salePriceMinor when lower than MRP', () => {
      const result = evaluateProductOfferPrice(
        10000,
        { isActive: true, discountType: 'FIXED', discountValue: 0, salePriceMinor: 8000 },
        'INR',
        NOW,
      );
      expect(result.hasActiveOffer).toBe(true);
      expect(result.effectiveUnitPriceMinor).toBe(8000);
      expect(result.unitDiscountMinor).toBe(2000);
      expect(result.badgeText).toBe('20% OFF');
    });

    it('ignores salePriceMinor >= MRP', () => {
      const result = evaluateProductOfferPrice(
        5000,
        { isActive: true, discountType: 'FIXED', discountValue: 0, salePriceMinor: 6000 },
        'INR',
        NOW,
      );
      expect(result.hasActiveOffer).toBe(false);
      expect(result.effectiveUnitPriceMinor).toBe(5000);
    });

    it('clamps huge fixed discount so effective price stays >= 1 minor unit', () => {
      const result = evaluateProductOfferPrice(
        500,
        { isActive: true, discountType: 'FIXED', discountValue: 9999 },
        'INR',
        NOW,
      );
      expect(result.effectiveUnitPriceMinor).toBe(1);
      expect(result.unitDiscountMinor).toBe(499);
    });

    it('ignores inactive, expired, and not-yet-started product offers', () => {
      expect(
        evaluateProductOfferPrice(
          1000,
          { isActive: false, discountType: 'PERCENTAGE', discountValue: 20 },
          'INR',
          NOW,
        ).hasActiveOffer,
      ).toBe(false);

      expect(
        evaluateProductOfferPrice(
          1000,
          {
            isActive: true,
            discountType: 'PERCENTAGE',
            discountValue: 20,
            startDate: PAST,
            endDate: YESTERDAY,
          },
          'INR',
          NOW,
        ).hasActiveOffer,
      ).toBe(false);

      expect(
        evaluateProductOfferPrice(
          1000,
          {
            isActive: true,
            discountType: 'PERCENTAGE',
            discountValue: 20,
            startDate: FUTURE,
            endDate: FAR_FUTURE,
          },
          'INR',
          NOW,
        ).hasActiveOffer,
      ).toBe(false);
    });
  });

  describe('Tier 2 — Global Promotional Campaigns', () => {
    it('evaluates live window properly', () => {
      expect(isGlobalCampaignLive(makeBaseCampaign(), NOW)).toBe(true);
      expect(isGlobalCampaignLive(makeBaseCampaign({ isActive: false }), NOW)).toBe(false);
      expect(isGlobalCampaignLive(makeBaseCampaign({ startDate: FUTURE, endDate: FAR_FUTURE }), NOW)).toBe(false);
      expect(isGlobalCampaignLive(makeBaseCampaign({ endDate: YESTERDAY }), NOW)).toBe(false);
    });

    it('caps percentage discounts with maxDiscountAmountMinor', () => {
      expect(computeCappedDiscountMinor(100000, 'PERCENTAGE', 20, 5000, 1)).toBe(5000);
    });
  });

  describe('Tier 3 — Coupon Eligibility & Limits', () => {
    it('accepts valid ALL_USERS coupon and computes remaining per-user uses', () => {
      const coupon = makeBaseCoupon({
        discountType: 'PERCENTAGE',
        discountValue: 20,
        maxDiscountAmountMinor: 3000,
        usageLimitPerUser: 2,
        userUsage: [{ userId: USER_1, count: 1 }],
      });
      const res = evaluateCouponEligibility({
        coupon,
        userId: USER_1.toHexString(),
        eligibleSubtotalMinor: 20000,
        currency: 'INR',
        now: NOW,
      });
      expect(res).toEqual({
        eligible: true,
        discountMinor: 3000, // 20% of 20000 = 4000 capped at 3000
        remainingUsesForUser: 1,
      });
    });

    it('allows assigned user and rejects unassigned user on SPECIFIC_USERS coupon', () => {
      const coupon = makeBaseCoupon({
        code: 'CHETAN20',
        scope: 'SPECIFIC_USERS',
        assignedUserIds: [USER_1],
      });

      expect(
        evaluateCouponEligibility({
          coupon,
          userId: USER_1.toHexString(),
          eligibleSubtotalMinor: 10000,
          currency: 'INR',
          now: NOW,
        }).eligible,
      ).toBe(true);

      const denied = evaluateCouponEligibility({
        coupon,
        userId: USER_2.toHexString(),
        eligibleSubtotalMinor: 10000,
        currency: 'INR',
        now: NOW,
      });
      expect(denied.eligible).toBe(false);
      if (!denied.eligible) {
        expect(denied.code).toBe('COUPON_NOT_ELIGIBLE');
      }
    });

    it('rejects inactive, not started, expired, total-limit, user-limit, and min-subtotal failures', () => {
      const cases: Array<[CouponRecord, number, string]> = [
        [makeBaseCoupon({ isActive: false }), 10000, 'COUPON_INACTIVE'],
        [makeBaseCoupon({ startDate: FUTURE, endDate: FAR_FUTURE }), 10000, 'COUPON_NOT_STARTED'],
        [makeBaseCoupon({ endDate: YESTERDAY }), 10000, 'COUPON_EXPIRED'],
        [makeBaseCoupon({ usageLimitTotal: 5, usedCount: 5 }), 10000, 'COUPON_USAGE_LIMIT_REACHED'],
        [
          makeBaseCoupon({ usageLimitPerUser: 1, userUsage: [{ userId: USER_1, count: 1 }] }),
          10000,
          'COUPON_USER_LIMIT_REACHED',
        ],
        [makeBaseCoupon({ minCartSubtotalMinor: 15000 }), 14999, 'COUPON_MIN_SUBTOTAL_NOT_MET'],
      ];

      for (const [coupon, subtotal, expectedCode] of cases) {
        const res = evaluateCouponEligibility({
          coupon,
          userId: USER_1.toHexString(),
          eligibleSubtotalMinor: subtotal,
          currency: 'INR',
          now: NOW,
        });
        expect(res.eligible).toBe(false);
        if (!res.eligible) {
          expect(res.code).toBe(expectedCode);
        }
      }
    });
  });

  describe('Sequential Stacking & Checkout Integration', () => {
    it('stacks Tier 1 -> Tier 2 -> Tier 3 in strict sequential order and clamps >= 1 minor unit', () => {
      const breakdown = calculateStackedDiscountsPure({
        lines: [
          {
            priceMinor: 10000,
            quantity: 2,
            offer: { isActive: true, discountType: 'PERCENTAGE', discountValue: 10 },
          },
          { priceMinor: 5000, quantity: 1 },
        ],
        globalCampaign: makeBaseCampaign({ discountType: 'PERCENTAGE', discountValue: 10 }),
        couponDiscountMinor: 2000,
        couponId: COUPON_ID.toHexString(),
        couponCode: 'SAVE20',
        currency: 'INR',
        now: NOW,
      });

      // Original MRP: 20000 + 5000 = 25000
      // Product offer: 10% off 20000 = 2000 -> afterProduct = 23000
      // Global campaign: 10% off 23000 = 2300 -> afterGlobal = 20700
      // Coupon: 2000 -> finalSubtotal = 18700
      expect(breakdown.originalSubtotalMinor).toBe(25000);
      expect(breakdown.productDiscountMinor).toBe(2000);
      expect(breakdown.afterProductSubtotalMinor).toBe(23000);
      expect(breakdown.globalDiscountMinor).toBe(2300);
      expect(breakdown.afterGlobalSubtotalMinor).toBe(20700);
      expect(breakdown.couponDiscountMinor).toBe(2000);
      expect(breakdown.totalDiscountMinor).toBe(6300);
      expect(breakdown.finalSubtotalMinor).toBe(18700);
    });

    it('clamps coupon discount so finalSubtotalMinor never drops below 1 minor unit', () => {
      const breakdown = calculateStackedDiscountsPure({
        lines: [{ priceMinor: 1000, quantity: 1 }],
        globalCampaign: null,
        couponDiscountMinor: 5000,
        couponId: COUPON_ID.toHexString(),
        couponCode: 'HUGE',
        currency: 'INR',
        now: NOW,
      });
      expect(breakdown.couponDiscountMinor).toBe(999);
      expect(breakdown.finalSubtotalMinor).toBe(1);
    });

    it('enforces store minimum on original MRP, computes delivery on net subtotal, and binds discounts into fingerprint', async () => {
      const settings = makeStoreSettings({
        minimumSubtotalMinor: 10000, // ₹100
        freeDeliveryThresholdMinor: 20000, // ₹200
        deliveryFeeMinor: 3000, // ₹30
      });
      const category = makeCategory();
      // MRP = ₹120 (meets ₹100 min!), after 25% product offer = ₹90
      const productA = makeProduct(PRODUCT_A_ID, 'Atta', 12000, {
        isActive: true,
        discountType: 'PERCENTAGE',
        discountValue: 25,
      });
      const productB = makeProduct(PRODUCT_B_ID, 'Dal', 10000);

      const baseInput: CheckoutInput = {
        items: [{ productId: PRODUCT_A_ID.toHexString(), quantity: 1 }],
        deliveryAddress: {
          line1: '12 MG Road',
          city: 'Bengaluru',
          state: 'KA',
          postalCode: '560001',
        },
        deliveryLocation: { type: 'Point', coordinates: [77.595, 12.972] },
        contactPhone: '+919876543210',
        paymentMethod: 'cod',
      };

      // Meets minimumSubtotalMinor on MRP (12000 >= 10000) even though discounted subtotal is 9000!
      const quoteNoCoupon = evaluateCheckoutQuotePure({
        customerId: USER_1.toHexString(),
        settings,
        checkoutInput: baseInput,
        productsById: new Map([
          [PRODUCT_A_ID.toHexString(), productA],
          [PRODUCT_B_ID.toHexString(), productB],
        ]),
        categoriesById: new Map([[CATEGORY_ID.toHexString(), category]]),
        globalCampaign: makeBaseCampaign({ discountType: 'PERCENTAGE', discountValue: 10 }),
        hmacKey: 'test-hmac-key-123456',
        now: NOW,
        validUntilOverride: FUTURE.toISOString(),
      });

      expect(quoteNoCoupon.quote.pricing.originalSubtotalMinor).toBe(12000);
      expect(quoteNoCoupon.quote.pricing.productDiscountMinor).toBe(3000);
      expect(quoteNoCoupon.quote.pricing.globalDiscountMinor).toBe(900); // 10% of 9000
      expect(quoteNoCoupon.quote.pricing.subtotalMinor).toBe(8100);
      expect(quoteNoCoupon.quote.pricing.deliveryFeeMinor).toBe(3000);
      expect(quoteNoCoupon.quote.pricing.totalMinor).toBe(11100); // invariant preserved!

      // With coupon applied, fingerprint and payload hash must change
      const coupon = makeBaseCoupon({ discountType: 'FIXED', discountValue: 1100 });
      const withCouponInput: CheckoutInput = { ...baseInput, couponCode: coupon.code };
      const quoteWithCoupon = evaluateCheckoutQuotePure({
        customerId: USER_1.toHexString(),
        settings,
        checkoutInput: withCouponInput,
        productsById: new Map([[PRODUCT_A_ID.toHexString(), productA]]),
        categoriesById: new Map([[CATEGORY_ID.toHexString(), category]]),
        globalCampaign: makeBaseCampaign({ discountType: 'PERCENTAGE', discountValue: 10 }),
        coupon,
        hmacKey: 'test-hmac-key-123456',
        now: NOW,
        validUntilOverride: FUTURE.toISOString(),
      });

      expect(quoteWithCoupon.quote.pricing.couponCode).toBe('WELCOME50');
      expect(quoteWithCoupon.quote.pricing.couponDiscountMinor).toBe(1100);
      expect(quoteWithCoupon.quote.pricing.subtotalMinor).toBe(7000);
      expect(quoteWithCoupon.quote.pricing.totalMinor).toBe(10000);
      expect(quoteWithCoupon.quote.quoteFingerprint).not.toBe(
        quoteNoCoupon.quote.quoteFingerprint,
      );

      // Tampering with coupon discount alters computeOrderQuoteFingerprint
      const tamperedFp = computeOrderQuoteFingerprint(
        {
          customerId: USER_1.toHexString(),
          validUntil: FUTURE.toISOString(),
          settingsVersion: settings.version,
          currency: 'INR',
          timeZone: 'Asia/Kolkata',
          minimumSubtotalMinor: settings.minimumSubtotalMinor,
          deliveryFeeMinor: settings.deliveryFeeMinor,
          freeDeliveryThresholdMinor: settings.freeDeliveryThresholdMinor,
          deliveryRadiusMeters: settings.deliveryRadiusMeters,
          reservationMinutes: settings.reservationMinutes,
          taxMinor: 0,
          taxPolicyVersion: null,
          paymentMethod: 'cod',
          contactPhone: baseInput.contactPhone,
          deliveryAddress: baseInput.deliveryAddress,
          deliveryLocation: baseInput.deliveryLocation,
          items: quoteWithCoupon.internalItems.map((i) => ({
            productId: i.quoteLine.productId,
            categoryId: i.quoteLine.categoryId,
            sku: i.quoteLine.sku,
            name: i.quoteLine.name,
            unit: i.quoteLine.unit,
            unitPriceMinor: i.quoteLine.unitPriceMinor,
            quantity: i.quoteLine.quantity,
            lineTotalMinor: i.quoteLine.lineTotalMinor,
            imageUrl: i.quoteLine.imageUrl,
            imagePublicId: i.imagePublicId,
          })),
          subtotalMinor: 7000,
          originalSubtotalMinor: 12000,
          productDiscountMinor: 3000,
          globalOfferId: CAMPAIGN_ID.toHexString(),
          globalDiscountMinor: 900,
          couponId: COUPON_ID.toHexString(),
          couponCode: 'WELCOME50',
          couponDiscountMinor: 9999, // tampered
          totalMinor: 10000,
        },
        'test-hmac-key-123456',
      );
      expect(tamperedFp).not.toBe(quoteWithCoupon.quote.quoteFingerprint);

      // Idempotency payload hash includes couponCode
      const hashNoCoupon = await computeOrderPayloadHash({
        ...baseInput,
        settingsVersion: 1,
        quoteFingerprint: quoteNoCoupon.quote.quoteFingerprint,
        validUntil: FUTURE.toISOString(),
      });
      const hashWithCoupon = await computeOrderPayloadHash({
        ...withCouponInput,
        settingsVersion: 1,
        quoteFingerprint: quoteNoCoupon.quote.quoteFingerprint,
        validUntil: FUTURE.toISOString(),
      });
      expect(hashWithCoupon).not.toBe(hashNoCoupon);
    });

    it('keeps backward compatibility when no offers or coupons exist', () => {
      const settings = makeStoreSettings();
      const category = makeCategory();
      const product = makeProduct(PRODUCT_B_ID, 'Sugar', 15000);
      const quoteRes = evaluateCheckoutQuotePure({
        customerId: USER_1.toHexString(),
        settings,
        checkoutInput: {
          items: [{ productId: PRODUCT_B_ID.toHexString(), quantity: 1 }],
          deliveryAddress: {
            line1: '12 MG Road',
            city: 'Bengaluru',
            state: 'KA',
            postalCode: '560001',
          },
          deliveryLocation: { type: 'Point', coordinates: [77.595, 12.972] },
          contactPhone: '+919876543210',
          paymentMethod: 'cod',
        },
        productsById: new Map([[PRODUCT_B_ID.toHexString(), product]]),
        categoriesById: new Map([[CATEGORY_ID.toHexString(), category]]),
        hmacKey: 'test-hmac-key-123456',
        now: NOW,
        validUntilOverride: FUTURE.toISOString(),
      });

      expect(quoteRes.quote.pricing.subtotalMinor).toBe(15000);
      expect(quoteRes.quote.pricing.totalDiscountMinor).toBe(0);
      expect(quoteRes.quote.pricing.deliveryFeeMinor).toBe(3000);
      expect(quoteRes.quote.pricing.totalMinor).toBe(18000);
      expect(quoteRes.quote.pricing.couponCode).toBeNull();
    });
  });
});
