import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import {
  ApproveRefundRequestInputSchema,
  CreateRefundRequestInputSchema,
  RejectRefundRequestInputSchema,
} from '@quickcart/contracts';
import {
  RefundRequestDomainError,
  canTransitionRefundRequestStatus,
  computeServerRequestedRefundAmount,
  createSignedUploadRef,
  evaluateRefundRequestEligibilityPure,
  verifySignedUploadRef,
} from '@quickcart/domain';

function oid(seed: number): Types.ObjectId {
  return new Types.ObjectId(seed.toString(16).padStart(24, '0'));
}

const NOW = new Date('2026-12-28T12:00:00.000Z');
const THREE_DAYS_AGO = new Date('2026-12-25T12:00:00.000Z');
const TEN_DAYS_AGO = new Date('2026-12-18T12:00:00.000Z');

const PROD_A = oid(1);
const PROD_B = oid(2);
const PROD_OTHER = oid(99);
const USER_1 = oid(101);
const USER_2 = oid(102);

describe('manual refund request state machine', () => {
  it('allows explicit manual admin transitions from PENDING and APPROVED only', () => {
    expect(canTransitionRefundRequestStatus('PENDING', 'APPROVED')).toBe(true);
    expect(canTransitionRefundRequestStatus('PENDING', 'REFUNDED')).toBe(true);
    expect(canTransitionRefundRequestStatus('PENDING', 'REJECTED')).toBe(true);
    expect(canTransitionRefundRequestStatus('APPROVED', 'REFUNDED')).toBe(true);

    // Block regressions, self-transitions, and double-refunds
    expect(canTransitionRefundRequestStatus('PENDING', 'PENDING')).toBe(false);
    expect(canTransitionRefundRequestStatus('APPROVED', 'PENDING')).toBe(false);
    expect(canTransitionRefundRequestStatus('APPROVED', 'REJECTED')).toBe(false);
    expect(canTransitionRefundRequestStatus('APPROVED', 'APPROVED')).toBe(false);
    expect(canTransitionRefundRequestStatus('REFUNDED', 'REFUNDED')).toBe(false);
    expect(canTransitionRefundRequestStatus('REFUNDED', 'PENDING')).toBe(false);
    expect(canTransitionRefundRequestStatus('REFUNDED', 'REJECTED')).toBe(false);
    expect(canTransitionRefundRequestStatus('REJECTED', 'APPROVED')).toBe(false);
    expect(canTransitionRefundRequestStatus('REJECTED', 'REFUNDED')).toBe(false);
  });
});

describe('manual refund request eligibility rules', () => {
  const basePricing = {
    subtotalMinor: 20000,
    deliveryFeeMinor: 2000,
    taxMinor: 0,
    totalMinor: 22000,
    qualifiesForFreeDelivery: false,
    minimumSubtotalMinor: 10000,
    freeDeliveryThresholdMinor: 50000,
    taxPolicyVersion: 'v1',
  };

  it('allows Delivered order within 7-day return window', () => {
    const result = evaluateRefundRequestEligibilityPure({
      order: {
        orderStatus: 'Delivered',
        paymentMethod: 'cod',
        paymentStatus: 'Paid',
        deliveredAt: THREE_DAYS_AGO,
        pricing: basePricing,
        currency: 'INR',
      },
      alreadyRefundedMinor: 0,
      hasActiveRequest: false,
      now: NOW,
    });

    expect(result.eligible).toBe(true);
    expect(result.reasonCode).toBeNull();
    expect(result.remainingRefundableMinor).toBe(22000);
    expect(result.windowEndsAt).toBeTruthy();
  });

  it('blocks Delivered order after 7-day return window expires', () => {
    const result = evaluateRefundRequestEligibilityPure({
      order: {
        orderStatus: 'Delivered',
        paymentMethod: 'stripe',
        paymentStatus: 'Paid',
        deliveredAt: TEN_DAYS_AGO,
        pricing: basePricing,
        currency: 'INR',
      },
      alreadyRefundedMinor: 0,
      hasActiveRequest: false,
      now: NOW,
    });

    expect(result.eligible).toBe(false);
    expect(result.reasonCode).toBe('REFUND_REQUEST_NOT_ELIGIBLE');
  });

  it('allows Cancelled paid Stripe order when not refunded', () => {
    const paid = evaluateRefundRequestEligibilityPure({
      order: {
        orderStatus: 'Cancelled',
        paymentMethod: 'stripe',
        paymentStatus: 'Paid',
        deliveredAt: null,
        pricing: basePricing,
        currency: 'INR',
      },
      alreadyRefundedMinor: 0,
      hasActiveRequest: false,
      now: NOW,
    });
    expect(paid.eligible).toBe(true);

    const failed = evaluateRefundRequestEligibilityPure({
      order: {
        orderStatus: 'Cancelled',
        paymentMethod: 'stripe',
        paymentStatus: 'RefundFailed',
        deliveredAt: null,
        pricing: basePricing,
        currency: 'INR',
      },
      alreadyRefundedMinor: 0,
      hasActiveRequest: false,
      now: NOW,
    });
    expect(failed.eligible).toBe(true);
  });

  it('blocks Cancelled COD order and Cancelled already-refunded Stripe order', () => {
    const cod = evaluateRefundRequestEligibilityPure({
      order: {
        orderStatus: 'Cancelled',
        paymentMethod: 'cod',
        paymentStatus: 'Pending',
        deliveredAt: null,
        pricing: basePricing,
        currency: 'INR',
      },
      alreadyRefundedMinor: 0,
      hasActiveRequest: false,
      now: NOW,
    });
    expect(cod.eligible).toBe(false);
    expect(cod.reasonCode).toBe('REFUND_REQUEST_NOT_ELIGIBLE');

    const refunded = evaluateRefundRequestEligibilityPure({
      order: {
        orderStatus: 'Cancelled',
        paymentMethod: 'stripe',
        paymentStatus: 'Refunded',
        deliveredAt: null,
        pricing: basePricing,
        currency: 'INR',
      },
      alreadyRefundedMinor: 22000,
      hasActiveRequest: false,
      now: NOW,
    });
    expect(refunded.eligible).toBe(false);
    expect(refunded.reasonCode).toBe('REFUND_REQUEST_ALREADY_REFUNDED');
  });

  it('blocks duplicate open requests and in-progress orders', () => {
    const duplicate = evaluateRefundRequestEligibilityPure({
      order: {
        orderStatus: 'Delivered',
        paymentMethod: 'cod',
        paymentStatus: 'Paid',
        deliveredAt: THREE_DAYS_AGO,
        pricing: basePricing,
        currency: 'INR',
      },
      alreadyRefundedMinor: 0,
      hasActiveRequest: true,
      now: NOW,
    });
    expect(duplicate.eligible).toBe(false);
    expect(duplicate.reasonCode).toBe('REFUND_REQUEST_DUPLICATE_OPEN');

    for (const status of ['Pending', 'Confirmed', 'Preparing', 'OutForDelivery'] as const) {
      const result = evaluateRefundRequestEligibilityPure({
        order: {
          orderStatus: status,
          paymentMethod: 'stripe',
          paymentStatus: 'Paid',
          deliveredAt: null,
          pricing: basePricing,
          currency: 'INR',
        },
        alreadyRefundedMinor: 0,
        hasActiveRequest: false,
        now: NOW,
      });
      expect(result.eligible).toBe(false);
    }
  });
});

describe('computeServerRequestedRefundAmount', () => {
  const makePricing = (
    subtotalMinor: number,
    deliveryFeeMinor: number,
    totalMinor: number,
    qualifiesForFreeDelivery: boolean,
  ) => ({
    subtotalMinor,
    deliveryFeeMinor,
    taxMinor: 0,
    totalMinor,
    qualifiesForFreeDelivery,
    minimumSubtotalMinor: 10000,
    freeDeliveryThresholdMinor: 50000,
    taxPolicyVersion: 'v1',
  });

  const sampleItems = [
    {
      productId: PROD_A,
      sku: 'SKU-A',
      name: 'Fresh Milk 1L',
      unit: '1L',
      quantity: 2,
      unitPriceMinor: 6000,
      lineTotalMinor: 12000,
      imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/milk.jpg',
      imagePublicId: 'quickcart/products/milk',
    },
    {
      productId: PROD_B,
      sku: 'SKU-B',
      name: 'Whole Wheat Bread',
      unit: '400g',
      quantity: 1,
      unitPriceMinor: 8000,
      lineTotalMinor: 8000,
      imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/bread.jpg',
      imagePublicId: 'quickcart/products/bread',
    },
  ];

  it('caps full-order refund to discounted order.pricing.totalMinor minus already refunded', () => {
    const result = computeServerRequestedRefundAmount({
      order: {
        items: sampleItems,
        pricing: makePricing(15000, 2000, 17000, false),
      },
      isFullOrder: true,
      requestedItems: [],
      remainingRefundableMinor: 12000, // ₹50 already refunded
    });

    expect(result.requestedAmountMinor).toBe(12000);
    expect(result.items).toHaveLength(2);
  });

  it('scales partial item refund proportionally when coupon/global offer lowered subtotalMinor', () => {
    // Line sum is 20000, coupon lowered subtotal to 15000 (75% paid)
    // Requesting 1 x PROD_A (6000 raw) -> floor(6000 * 15000 / 20000) = 4500
    const result = computeServerRequestedRefundAmount({
      order: {
        items: sampleItems,
        pricing: makePricing(15000, 0, 15000, true),
      },
      isFullOrder: false,
      requestedItems: [{ productId: PROD_A.toHexString(), quantity: 1 }],
      remainingRefundableMinor: 15000,
    });

    expect(result.requestedAmountMinor).toBe(4500);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.quantity).toBe(1);
  });

  it('rejects unknown product IDs and quantities exceeding ordered quantity', () => {
    expect(() =>
      computeServerRequestedRefundAmount({
        order: {
          items: sampleItems,
          pricing: makePricing(20000, 0, 20000, true),
        },
        isFullOrder: false,
        requestedItems: [{ productId: PROD_OTHER.toHexString(), quantity: 1 }],
        remainingRefundableMinor: 20000,
      }),
    ).toThrow(RefundRequestDomainError);

    expect(() =>
      computeServerRequestedRefundAmount({
        order: {
          items: sampleItems,
          pricing: makePricing(20000, 0, 20000, true),
        },
        isFullOrder: false,
        requestedItems: [{ productId: PROD_A.toHexString(), quantity: 3 }],
        remainingRefundableMinor: 20000,
      }),
    ).toThrow(RefundRequestDomainError);
  });

  it('rejects refund calculation when remaining refundable balance is zero', () => {
    expect(() =>
      computeServerRequestedRefundAmount({
        order: {
          items: sampleItems,
          pricing: makePricing(20000, 0, 20000, true),
        },
        isFullOrder: true,
        requestedItems: [],
        remainingRefundableMinor: 0,
      }),
    ).toThrow(RefundRequestDomainError);
  });
});

describe('manual refund request contracts & signed uploadRef checks', () => {
  it('validates CreateRefundRequestInputSchema constraints', () => {
    const validFull = CreateRefundRequestInputSchema.safeParse({
      isFullOrder: true,
      items: [],
      reason: 'DAMAGED_ITEM',
      note: 'Milk carton arrived leaking inside the bag.',
      uploadRefs: ['a'.repeat(24), 'b'.repeat(24), 'c'.repeat(24)],
    });
    expect(validFull.success).toBe(true);

    // Rejects > 3 evidence images
    const tooManyImages = CreateRefundRequestInputSchema.safeParse({
      isFullOrder: true,
      items: [],
      reason: 'DAMAGED_ITEM',
      note: 'Milk carton arrived leaking inside the bag.',
      uploadRefs: ['a'.repeat(24), 'b'.repeat(24), 'c'.repeat(24), 'd'.repeat(24)],
    });
    expect(tooManyImages.success).toBe(false);

    // Rejects empty items when not full order
    const missingItems = CreateRefundRequestInputSchema.safeParse({
      isFullOrder: false,
      items: [],
      reason: 'MISSING_ITEM',
      note: 'Bread was missing from my delivery bag.',
      uploadRefs: [],
    });
    expect(missingItems.success).toBe(false);

    // Rejects duplicate product entries
    const duplicateItems = CreateRefundRequestInputSchema.safeParse({
      isFullOrder: false,
      items: [
        { productId: PROD_A.toHexString(), quantity: 1 },
        { productId: PROD_A.toHexString(), quantity: 1 },
      ],
      reason: 'WRONG_ITEM',
      note: 'Received wrong variant of milk twice.',
      uploadRefs: [],
    });
    expect(duplicateItems.success).toBe(false);

    // Rejects unknown fields (like client-supplied requestedAmountMinor)
    const injectedAmount = CreateRefundRequestInputSchema.safeParse({
      isFullOrder: true,
      items: [],
      reason: 'OTHER',
      note: 'Trying to override the refund amount from client.',
      requestedAmountMinor: 999999,
    });
    expect(injectedAmount.success).toBe(false);
  });

  it('requires rejection note >= 5 chars and valid approve schema', () => {
    expect(
      RejectRefundRequestInputSchema.safeParse({ adminNote: 'no', expectedVersion: 1 }).success,
    ).toBe(false);
    expect(
      RejectRefundRequestInputSchema.safeParse({
        adminNote: 'Evidence photo does not show damage to seal.',
        expectedVersion: 1,
      }).success,
    ).toBe(true);

    expect(
      ApproveRefundRequestInputSchema.safeParse({
        markRefunded: true,
        approvedAmountMinor: 4500,
        expectedVersion: 1,
      }).success,
    ).toBe(true);
  });

  it('verifies signed refund_evidence uploadRef and blocks wrong purpose, actor, tampering, and expiry', () => {
    const hmacKey = 'test-hmac-secret-key-for-refund-evidence-0123456789';
    const ref = createSignedUploadRef(
      {
        actorId: USER_1.toHexString(),
        purpose: 'refund_evidence',
        imagePublicId: 'quickcart/refund_evidence/sample123',
        imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/quickcart/refund_evidence/sample123.jpg',
        expiresAtMs: NOW.getTime() + 60_000,
      },
      hmacKey,
    );

    const ok = verifySignedUploadRef(ref, {
      expectedActorId: USER_1.toHexString(),
      expectedPurpose: 'refund_evidence',
      hmacKey,
      now: NOW,
    });
    expect(ok.purpose).toBe('refund_evidence');

    // Wrong purpose
    expect(() =>
      verifySignedUploadRef(ref, {
        expectedActorId: USER_1.toHexString(),
        expectedPurpose: 'avatar',
        hmacKey,
        now: NOW,
      }),
    ).toThrow();

    // Wrong actor
    expect(() =>
      verifySignedUploadRef(ref, {
        expectedActorId: USER_2.toHexString(),
        expectedPurpose: 'refund_evidence',
        hmacKey,
        now: NOW,
      }),
    ).toThrow();

    // Tampered signature
    expect(() =>
      verifySignedUploadRef(`${ref}x`, {
        expectedActorId: USER_1.toHexString(),
        expectedPurpose: 'refund_evidence',
        hmacKey,
        now: NOW,
      }),
    ).toThrow();

    // Expired
    expect(() =>
      verifySignedUploadRef(ref, {
        expectedActorId: USER_1.toHexString(),
        expectedPurpose: 'refund_evidence',
        hmacKey,
        now: new Date(NOW.getTime() + 120_000),
      }),
    ).toThrow();
  });
});
