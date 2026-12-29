import crypto from 'node:crypto';
import { Types } from 'mongoose';
import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import {
  AdminPaymentReconcileInputSchema,
  AdminPaymentsQuerySchema,
  AdminRefundRetryInputSchema,
  AdminRefundsQuerySchema,
  RetryOrderPaymentInputSchema,
  computeAdminPaymentReconcilePayloadHash,
  computeAdminRefundRetryPayloadHash,
  computeRetryPaymentPayloadHash,
  parseRealtimeEnv,
  parseWebEnv,
  type CheckoutInput,
  type DeliveryAddress,
} from '@quickcart/contracts';
import {
  computePaymentFilterDigest,
  decodePaymentCursor,
  encodePaymentCursor,
  evaluateCheckoutQuotePure,
  isStripeProviderReady,
  toOrderDetailDto,
  toOrderPaymentSummaryDto,
  toPaymentViewDto,
  toRefundViewDto,
} from '@quickcart/domain';
import { createStripePaymentGateway } from '@quickcart/integrations';
import type {
  CategoryRecord,
  GroceryItemRecord,
  InventoryReservationRecord,
  OrderRecord,
  OrderStatusHistoryRecord,
  PaymentAttemptRecord,
  RefundRecord,
  StoreSettingsAttrs,
} from '@quickcart/persistence';
import {
  ensureStableIdempotencyKeyForQuote,
  readCheckoutClientDraft,
  type DraftStorageBackend,
} from '../../apps/web/src/lib/client/checkout-draft.js';
import {
  formatPaymentAttemptStatusLabel,
  formatRefundReasonLabel,
} from '../../apps/web/src/lib/client/store-format.js';

const TEST_HMAC_KEY = 'stage08-unit-test-hmac-key-material-32bytes';

function makeObjectId(seed: number): Types.ObjectId {
  return new Types.ObjectId(`66b0c7d3b9a4a1b2c3d4${String(seed).padStart(4, '0')}`);
}

function buildSyntheticKey(prefix: string, suffix: string): string {
  return [prefix, 'unit', '0123456789abcdef', suffix].join('_');
}

function makeSettings(overrides: Partial<StoreSettingsAttrs> = {}): StoreSettingsAttrs {
  return {
    storeKey: 'default',
    name: 'QuickCart Bengaluru Central',
    contactPhone: '+919876543210',
    contactEmail: 'ops@quickcart.test',
    location: {
      type: 'Point',
      coordinates: [77.5946, 12.9716],
    },
    deliveryRadiusMeters: 5000,
    currency: 'INR',
    timeZone: 'Asia/Kolkata',
    businessHours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
      day,
      startMinute: 0,
      endMinute: 1440,
    })),
    isOrderingEnabled: true,
    minimumSubtotalMinor: 10000,
    deliveryFeeMinor: 3500,
    freeDeliveryThresholdMinor: 50000,
    enabledPaymentMethods: ['cod', 'stripe'],
    courierPayoutMinor: 4000,
    reservationMinutes: 15,
    offerMinutes: 3,
    staleLocationSeconds: 60,
    version: 3,
    adminGuardVersion: 0,
    updatedBy: null,
    ...overrides,
  };
}

function makeCategory(id: Types.ObjectId): CategoryRecord {
  const now = new Date('2026-12-08T08:00:00.000Z');
  return {
    _id: id,
    name: 'Fresh Produce',
    normalizedName: 'fresh produce',
    slug: 'fresh-produce',
    sortOrder: 1,
    isActive: true,
    archivedAt: null,
    createdBy: makeObjectId(900),
    updatedBy: makeObjectId(900),
    version: 0,
    guardCounter: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function makeProduct(id: Types.ObjectId, categoryId: Types.ObjectId): GroceryItemRecord {
  const now = new Date('2026-12-08T08:00:00.000Z');
  return {
    _id: id,
    sku: 'QC-TOM-500G',
    normalizedSku: 'QC-TOM-500G',
    name: 'Vine Tomatoes',
    categoryId,
    unit: '500 g',
    priceMinor: 15500,
    onHand: 10,
    reserved: 1,
    lowStockThreshold: 2,
    isActive: true,
    isSellable: true,
    imageUrl: 'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/tomatoes.png',
    imagePublicId: 'quickcart/product/tomatoes',
    createdBy: makeObjectId(900),
    updatedBy: makeObjectId(900),
    archivedAt: null,
    version: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function makeAddress(): DeliveryAddress {
  return {
    line1: '42 MG Road',
    line2: 'Apt 3B',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560001',
  };
}

function makeCheckoutInput(
  items: CheckoutInput['items'],
  paymentMethod: 'cod' | 'stripe' = 'stripe',
): CheckoutInput {
  return {
    items,
    deliveryAddress: makeAddress(),
    deliveryLocation: {
      type: 'Point',
      coordinates: [77.5955, 12.9722],
    },
    contactPhone: '+919876543211',
    paymentMethod,
  };
}

describe('Stage 08 Payment Contracts, Env & Hashing', () => {
  it('validates AdminPaymentsQuery, AdminRefundsQuery, retry and reconcile schemas with strict operator guards', async () => {
    const validId = makeObjectId(1).toHexString();
    expect(
      AdminPaymentsQuerySchema.safeParse({
        orderId: validId,
        status: 'Paid',
        method: 'stripe',
        from: '2026-12-01',
        to: '2026-12-08',
        limit: 25,
      }).success,
    ).toBe(true);

    expect(
      AdminPaymentsQuerySchema.safeParse({
        unknownField: 'rejected',
      }).success,
    ).toBe(false);

    expect(
      AdminRefundsQuerySchema.safeParse({
        status: 'RefundFailed',
        reasonType: 'ExcessPayment',
      }).success,
    ).toBe(true);

    expect(RetryOrderPaymentInputSchema.safeParse({ expectedVersion: 2 }).success).toBe(true);
    expect(RetryOrderPaymentInputSchema.safeParse({ expectedVersion: -1 }).success).toBe(false);

    expect(
      AdminRefundRetryInputSchema.safeParse({
        reason: 'Retrying after temporary gateway outage',
        expectedVersion: 1,
      }).success,
    ).toBe(true);
    expect(
      AdminRefundRetryInputSchema.safeParse({
        reason: 'ok',
        expectedVersion: 1,
      }).success,
    ).toBe(false);

    expect(
      AdminPaymentReconcileInputSchema.safeParse({
        reason: 'Verify pending Stripe checkout session manually',
        expectedVersion: 0,
      }).success,
    ).toBe(true);

    const h1 = await computeRetryPaymentPayloadHash(validId, { expectedVersion: 2 });
    const h2 = await computeRetryPaymentPayloadHash(validId, { expectedVersion: 3 });
    expect(h1).not.toBe(h2);

    const rh1 = await computeAdminRefundRetryPayloadHash(validId, {
      reason: '  Gateway timeout retry  ',
      expectedVersion: 1,
    });
    const rh2 = await computeAdminRefundRetryPayloadHash(validId, {
      reason: 'Gateway timeout retry',
      expectedVersion: 1,
    });
    expect(rh1).toBe(rh2);

    const recHash = await computeAdminPaymentReconcilePayloadHash(validId, {
      reason: 'Check settled state',
      expectedVersion: 0,
    });
    expect(recHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('parses Stripe env fields in parseWebEnv and parseRealtimeEnv with APP_ORIGIN default', () => {
    const webEnv = parseWebEnv({
      ENVIRONMENT: 'local',
      NODE_ENV: 'development',
      STRIPE_SECRET_KEY: buildSyntheticKey('sk_test', 'web'),
      STRIPE_WEBHOOK_SECRET: buildSyntheticKey('whsec', 'web'),
      STRIPE_API_VERSION: '2026-11-18.endive',
    });
    expect(webEnv.STRIPE_API_VERSION).toBe('2026-11-18.endive');
    expect(webEnv.STRIPE_SECRET_KEY).toBeDefined();
    expect(webEnv.STRIPE_WEBHOOK_SECRET).toBeDefined();

    const rtEnv = parseRealtimeEnv({
      ENVIRONMENT: 'local',
      NODE_ENV: 'development',
      SOCKET_ALLOWED_ORIGINS: 'http://localhost:3000',
      STRIPE_SECRET_KEY: buildSyntheticKey('sk_test', 'rt'),
    });
    expect(rtEnv.APP_ORIGIN).toBe('http://localhost:3000');
    expect(rtEnv.STRIPE_API_VERSION).toBe('2026-11-18.endive');
  });
});

describe('Stage 08 Quote Gating, Gateway Verification & DTO Projections', () => {
  it('enforces Stripe readiness in isStripeProviderReady and evaluateCheckoutQuotePure', () => {
    expect(isStripeProviderReady({})).toBe(false);
    expect(isStripeProviderReady({ stripeSecretKey: buildSyntheticKey('sk_test', 'only') })).toBe(
      false,
    );
    expect(
      isStripeProviderReady({
        stripeSecretKey: buildSyntheticKey('sk_test', 'a'),
        stripeWebhookSecret: buildSyntheticKey('whsec', 'b'),
      }),
    ).toBe(true);

    const catId = makeObjectId(10);
    const prodId = makeObjectId(11);
    const now = new Date('2026-12-08T10:00:00.000Z');
    const categoriesById = new Map([[catId.toHexString(), makeCategory(catId)]]);
    const productsById = new Map([[prodId.toHexString(), makeProduct(prodId, catId)]]);

    // Store disables Stripe -> 409 PAYMENT_METHOD_DISABLED
    expect(() =>
      evaluateCheckoutQuotePure({
        customerId: makeObjectId(99).toHexString(),
        settings: makeSettings({ enabledPaymentMethods: ['cod'] }),
        checkoutInput: makeCheckoutInput(
          [{ productId: prodId.toHexString(), quantity: 1 }],
          'stripe',
        ),
        productsById,
        categoriesById,
        hmacKey: TEST_HMAC_KEY,
        now,
        stripeProviderReady: true,
      }),
    ).toThrowError(expect.objectContaining({ httpStatus: 409, code: 'PAYMENT_METHOD_DISABLED' }));

    // Store enables Stripe but credentials missing -> 409 PROVIDER_NOT_READY
    expect(() =>
      evaluateCheckoutQuotePure({
        customerId: makeObjectId(99).toHexString(),
        settings: makeSettings({ enabledPaymentMethods: ['cod', 'stripe'] }),
        checkoutInput: makeCheckoutInput(
          [{ productId: prodId.toHexString(), quantity: 1 }],
          'stripe',
        ),
        productsById,
        categoriesById,
        hmacKey: TEST_HMAC_KEY,
        now,
        stripeProviderReady: false,
      }),
    ).toThrowError(expect.objectContaining({ httpStatus: 409, code: 'PROVIDER_NOT_READY' }));

    // Store enables Stripe AND server credentials are ready -> exact ₹190 (19000 paise) quote
    const okQuote = evaluateCheckoutQuotePure({
      customerId: makeObjectId(99).toHexString(),
      settings: makeSettings({ enabledPaymentMethods: ['cod', 'stripe'] }),
      checkoutInput: makeCheckoutInput(
        [{ productId: prodId.toHexString(), quantity: 1 }],
        'stripe',
      ),
      productsById,
      categoriesById,
      hmacKey: TEST_HMAC_KEY,
      now,
      stripeProviderReady: true,
    });
    expect(okQuote.quote.paymentMethod).toBe('stripe');
    expect(okQuote.quote.pricing.subtotalMinor).toBe(15500);
    expect(okQuote.quote.pricing.deliveryFeeMinor).toBe(3500);
    expect(okQuote.quote.pricing.totalMinor).toBe(19000);
  });

  it('verifies Stripe webhook signatures, rejects tampered/livemode events, and extracts allowlisted fields', () => {
    const unconfiguredGateway = createStripePaymentGateway({});
    expect(unconfiguredGateway.isApiConfigured()).toBe(false);
    expect(unconfiguredGateway.isWebhookConfigured()).toBe(false);
    expect(() => unconfiguredGateway.verifyWebhookEvent('{}', 'sig')).toThrowError(
      expect.objectContaining({ code: 'PROVIDER_NOT_READY' }),
    );

    const webhookSecret = buildSyntheticKey('whsec', 'verify');
    const gateway = createStripePaymentGateway({
      stripeWebhookSecret: webhookSecret,
      requireTestMode: true,
    });

    const stripeHelper = new Stripe(buildSyntheticKey('sk_test', 'helper'), {
      apiVersion: '2026-11-18.endive',
    });

    const orderId = makeObjectId(201).toHexString();
    const attemptId = makeObjectId(202).toHexString();

    const testPayload = JSON.stringify({
      id: 'evt_test_001',
      object: 'event',
      api_version: '2026-11-18.endive',
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_001',
          object: 'checkout.session',
          payment_intent: 'pi_test_001',
          amount_total: 19000,
          currency: 'inr',
          payment_status: 'paid',
          status: 'complete',
          customer_details: {
            email: 'private-customer-email@example.com',
            phone: '+919999999999',
          },
          metadata: {
            orderId,
            paymentAttemptId: attemptId,
          },
        },
      },
    });

    const validSig = stripeHelper.webhooks.generateTestHeaderString({
      payload: testPayload,
      secret: webhookSecret,
    });

    const verified = gateway.verifyWebhookEvent(testPayload, validSig);
    expect(verified.id).toBe('evt_test_001');
    expect(verified.type).toBe('checkout.session.completed');
    expect(verified.sessionId).toBe('cs_test_001');
    expect(verified.paymentIntentId).toBe('pi_test_001');
    expect(verified.orderId).toBe(orderId);
    expect(verified.paymentAttemptId).toBe(attemptId);
    expect(verified.amountMinor).toBe(19000);
    expect(verified.currency).toBe('INR');
    expect(verified.payloadDigest).toBe(
      crypto.createHash('sha256').update(testPayload, 'utf8').digest('hex'),
    );
    expect(JSON.stringify(verified)).not.toContain('private-customer-email@example.com');

    expect(() => gateway.verifyWebhookEvent(`${testPayload} `, validSig)).toThrowError(
      expect.objectContaining({ code: 'INVALID_SIGNATURE' }),
    );

    const livePayload = JSON.stringify({
      ...JSON.parse(testPayload),
      id: 'evt_live_rejected',
      livemode: true,
    });
    const liveSig = stripeHelper.webhooks.generateTestHeaderString({
      payload: livePayload,
      secret: webhookSecret,
    });
    expect(() => gateway.verifyWebhookEvent(livePayload, liveSig)).toThrowError(
      expect.objectContaining({ code: 'PROVIDER_LIVEMODE_REJECTED' }),
    );
  });

  it('redacts checkoutUrl for admins/expired/non-open attempts, strips refund idempotency keys, and validates cursors', () => {
    const now = new Date('2026-12-08T10:00:00.000Z');
    const orderId = makeObjectId(301);
    const attemptId = makeObjectId(302);
    const customerId = makeObjectId(303);

    const attempt: PaymentAttemptRecord = {
      _id: attemptId,
      orderId,
      customerId,
      attemptNumber: 1,
      isPrimary: false,
      provider: 'stripe',
      method: 'stripe',
      status: 'Pending',
      amountMinor: 19000,
      settledAmountMinor: null,
      currency: 'INR',
      idempotencyKey: 'client-order-idem-key-01',
      providerIdempotencyKey: 'stripe-session:internal-secret-key',
      stripeSessionId: 'cs_test_open_123',
      checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_open_123',
      expiresAt: new Date(now.getTime() + 15 * 60_000),
      sessionExpiresAt: new Date(now.getTime() + 15 * 60_000),
      settledAt: null,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };

    const customerOpenView = toPaymentViewDto(attempt, {
      includeCheckoutUrl: true,
      orderNumber: 'QC-20261208-STRP01',
      orderReservationExpiresAt: new Date(now.getTime() + 10 * 60_000),
      now,
    });
    expect(customerOpenView.checkoutUrl).toBe('https://checkout.stripe.com/c/pay/cs_test_open_123');
    expect(
      (customerOpenView as unknown as Record<string, unknown>)['providerIdempotencyKey'],
    ).toBeUndefined();

    const adminView = toPaymentViewDto(attempt, {
      includeCheckoutUrl: false,
      orderNumber: 'QC-20261208-STRP01',
      now,
    });
    expect(adminView.checkoutUrl).toBeNull();

    const expiredCustomerView = toPaymentViewDto(attempt, {
      includeCheckoutUrl: true,
      orderReservationExpiresAt: new Date(now.getTime() - 1000),
      now,
    });
    expect(expiredCustomerView.checkoutUrl).toBeNull();

    const refund: RefundRecord = {
      _id: makeObjectId(305),
      orderId,
      paymentAttemptId: attemptId,
      customerId,
      provider: 'stripe',
      reasonType: 'ExcessPayment',
      reason: 'Duplicate paid attempt',
      status: 'RefundFailed',
      amountMinor: 19000,
      currency: 'INR',
      stripeRefundId: null,
      providerOperationVersion: 2,
      providerIdempotencyKey: 'refund:sensitive-provider-key-v2',
      priorProviderOperations: Array.from({ length: 30 }, (_, idx) => ({
        providerOperationVersion: idx + 1,
        providerIdempotencyKey: `refund:key-v${idx + 1}`,
        stripeRefundId: null,
        failureCode: 'PROVIDER_UNAVAILABLE',
        failureReason: 'Timeout',
        failedAt: now,
        initiatedBy: makeObjectId(999),
      })),
      failureCode: 'PROVIDER_REJECTED',
      failureReason: 'Temporary failure',
      refundedAt: null,
      failedAt: now,
      initiatedBy: makeObjectId(999),
      version: 2,
      createdAt: now,
      updatedAt: now,
    };

    const refundDto = toRefundViewDto(refund, { orderNumber: 'QC-20261208-STRP01' });
    expect(
      (refundDto as unknown as Record<string, unknown>)['providerIdempotencyKey'],
    ).toBeUndefined();
    expect(refundDto.priorProviderOperations).toHaveLength(25);
    expect(
      (refundDto.priorProviderOperations[0] as unknown as Record<string, unknown>)[
        'providerIdempotencyKey'
      ],
    ).toBeUndefined();

    // Cursor round-trip + filter hash mismatch guard
    const fh = computePaymentFilterDigest({ scope: 'admin-payments', status: 'Paid' });
    const otherFh = computePaymentFilterDigest({ scope: 'admin-payments', status: 'Failed' });
    const cursor = encodePaymentCursor({ createdAt: now, id: attemptId }, fh);
    const decoded = decodePaymentCursor(cursor, fh);
    expect(decoded.id.toHexString()).toBe(attemptId.toHexString());
    expect(() => decodePaymentCursor(cursor, otherFh)).toThrowError(
      expect.objectContaining({ httpStatus: 400, code: 'CURSOR_INVALID' }),
    );

    // Order payment summary & allowedActions.canPayOnline
    const reservation: InventoryReservationRecord = {
      _id: makeObjectId(310),
      orderId,
      customerId,
      status: 'Active',
      items: [{ productId: makeObjectId(11), quantity: 1 }],
      reservationMinutes: 15,
      expiresAt: new Date(now.getTime() + 15 * 60_000),
      releasedAt: null,
      committedAt: null,
      version: 0,
      createdAt: now,
      updatedAt: now,
    };
    const order: OrderRecord = {
      _id: orderId,
      orderNumber: 'QC-20261208-STRP01',
      customerId,
      idempotencyKey: 'client-order-idem-key-01',
      payloadHash: 'a'.repeat(64),
      quoteFingerprint: 'b'.repeat(64),
      settingsVersion: 3,
      customerName: 'Asha Rao',
      contactPhone: '+919876543211',
      orderStatus: 'Pending',
      paymentMethod: 'stripe',
      paymentStatus: 'Pending',
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      deliveryAddress: makeAddress(),
      deliveryLocation: { type: 'Point', coordinates: [77.5955, 12.9722] },
      serviceability: { distanceMeters: 150, radiusMeters: 5000 },
      items: [
        {
          productId: makeObjectId(11),
          sku: 'QC-TOM-500G',
          name: 'Vine Tomatoes',
          unit: '500 g',
          unitPriceMinor: 15500,
          quantity: 1,
          lineTotalMinor: 15500,
          imageUrl: 'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/tomatoes.png',
          imagePublicId: 'quickcart/product/tomatoes',
        },
      ],
      pricing: {
        subtotalMinor: 15500,
        deliveryFeeMinor: 3500,
        taxMinor: 0,
        totalMinor: 19000,
        minimumSubtotalMinor: 10000,
        freeDeliveryThresholdMinor: 50000,
        qualifiesForFreeDelivery: false,
        taxPolicyVersion: null,
      },
      reservationId: reservation._id,
      reservationExpiresAt: new Date(Date.now() + 15 * 60_000),
      paymentAttemptId: attemptId,
      courierPayoutMinor: 4000,
      cancellationReason: null,
      cancelledAt: null,
      placedAt: now,
      version: 0,
      createdAt: now,
      updatedAt: now,
    };
    const timeline: OrderStatusHistoryRecord[] = [
      {
        _id: makeObjectId(311),
        orderId,
        fromStatus: null,
        toStatus: 'Pending',
        actorType: 'User',
        actorId: customerId,
        reason: 'Order placed awaiting Stripe payment verification.',
        operationKey: 'op-1',
        occurredAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ];

    const summary = toOrderPaymentSummaryDto(attempt, {
      orderStatus: 'Pending',
      paymentStatus: 'Pending',
      reservationExpiresAt: order.reservationExpiresAt,
    });
    expect(summary.checkoutUrl).toBe('https://checkout.stripe.com/c/pay/cs_test_open_123');

    const detail = toOrderDetailDto(order, reservation, attempt, timeline);
    expect(detail.allowedActions.canPayOnline).toBe(true);
    expect(detail.allowedActions.canCancel).toBe(true);
  });

  it('formats payment/refund labels and preserves stripe paymentMethod in client checkout drafts', () => {
    expect(formatPaymentAttemptStatusLabel('Superseded')).toBe('Superseded');
    expect(formatRefundReasonLabel('ExcessPayment')).toContain('excess');
    expect(formatRefundReasonLabel('LatePayment')).toContain('Late payment');

    const map = new Map<string, string>();
    const storage: DraftStorageBackend = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => {
        map.set(k, v);
      },
      removeItem: (k) => {
        map.delete(k);
      },
    };

    const userId = makeObjectId(77).toHexString();
    const catId = makeObjectId(10);
    const prodId = makeObjectId(11);
    const quote = evaluateCheckoutQuotePure({
      customerId: userId,
      settings: makeSettings({ enabledPaymentMethods: ['cod', 'stripe'] }),
      checkoutInput: makeCheckoutInput(
        [{ productId: prodId.toHexString(), quantity: 1 }],
        'stripe',
      ),
      productsById: new Map([[prodId.toHexString(), makeProduct(prodId, catId)]]),
      categoriesById: new Map([[catId.toHexString(), makeCategory(catId)]]),
      hmacKey: TEST_HMAC_KEY,
      now: new Date('2026-12-08T10:00:00.000Z'),
      stripeProviderReady: true,
    }).quote;

    ensureStableIdempotencyKeyForQuote(userId, quote, storage);
    const saved = readCheckoutClientDraft(userId, storage);
    expect(saved?.paymentMethod).toBe('stripe');
    expect(saved?.pendingSubmission?.quoteFingerprint).toBe(quote.quoteFingerprint);
  });
});
