import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import {
  CheckoutInputSchema,
  OrderSubmitInputSchema,
  OrdersListQuerySchema,
  computeOrderPayloadHash,
  toOrderSubmitInputFromQuote,
  type CheckoutInput,
  type DeliveryAddress,
} from '@quickcart/contracts';
import type {
  CategoryRecord,
  GroceryItemRecord,
  InventoryReservationRecord,
  OrderRecord,
  OrderStatusHistoryRecord,
  PaymentAttemptRecord,
  StoreSettingsAttrs,
} from '@quickcart/persistence';
import {
  computeOrderFilterDigest,
  computeOrderQuoteFingerprint,
  decodeOrderCursor,
  encodeOrderCursor,
  evaluateCheckoutQuotePure,
  toOrderDetailDto,
} from '@quickcart/domain';
import {
  clearPendingOrderSubmission,
  ensureStableIdempotencyKeyForQuote,
  readCheckoutClientDraft,
  type DraftStorageBackend,
} from '../../apps/web/src/lib/client/checkout-draft.js';
import { applySubtractPurchasedItems } from '../../apps/web/src/store/cart-logic.js';

const TEST_HMAC_KEY = 'stage07-unit-test-hmac-key-material-32bytes';

function makeObjectId(seed: number): Types.ObjectId {
  return new Types.ObjectId(`66a0c7d3b9a4a1b2c3d4${String(seed).padStart(4, '0')}`);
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
    minimumSubtotalMinor: 10000,
    deliveryFeeMinor: 3500,
    freeDeliveryThresholdMinor: 50000,
    enabledPaymentMethods: ['cod'],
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

function makeCategory(id: Types.ObjectId, overrides: Partial<CategoryRecord> = {}): CategoryRecord {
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
    ...overrides,
  };
}

function makeProduct(
  id: Types.ObjectId,
  categoryId: Types.ObjectId,
  overrides: Partial<GroceryItemRecord> = {},
): GroceryItemRecord {
  const now = new Date('2026-12-08T08:00:00.000Z');
  return {
    _id: id,
    sku: 'QC-TOM-500G',
    normalizedSku: 'QC-TOM-500G',
    name: 'Vine Tomatoes',
    categoryId,
    unit: '500 g',
    priceMinor: 12000,
    onHand: 10,
    reserved: 2,
    lowStockThreshold: 3,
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
    ...overrides,
  };
}

function makeAddress(overrides: Partial<DeliveryAddress> = {}): DeliveryAddress {
  return {
    line1: '42 MG Road',
    line2: 'Apt 3B',
    landmark: 'Near Metro Station',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560001',
    deliveryInstructions: 'Ring the doorbell twice',
    ...overrides,
  };
}

function makeCheckoutInput(
  items: CheckoutInput['items'],
  overrides: Partial<CheckoutInput> = {},
): CheckoutInput {
  return {
    items,
    deliveryAddress: makeAddress(),
    deliveryLocation: {
      type: 'Point',
      coordinates: [77.5955, 12.9722],
    },
    contactPhone: '+919876543211',
    paymentMethod: 'cod',
    ...overrides,
  };
}

function createMemorySessionStorage(): DraftStorageBackend {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe('Stage 07 Checkout Contracts & Canonical Hashing', () => {
  it('validates strict CheckoutInput, OrderSubmitInput, and OrdersListQuery schemas', () => {
    const prodId = makeObjectId(1).toHexString();
    const validInput = makeCheckoutInput([{ productId: prodId, quantity: 2 }]);
    expect(CheckoutInputSchema.safeParse(validInput).success).toBe(true);

    // Reject duplicate productId, zero quantity, unknown keys, Mongo operators
    expect(
      CheckoutInputSchema.safeParse(
        makeCheckoutInput([
          { productId: prodId, quantity: 1 },
          { productId: prodId, quantity: 2 },
        ]),
      ).success,
    ).toBe(false);

    expect(
      CheckoutInputSchema.safeParse(makeCheckoutInput([{ productId: prodId, quantity: 0 }]))
        .success,
    ).toBe(false);

    expect(
      CheckoutInputSchema.safeParse({
        ...validInput,
        $where: 'malicious',
      }).success,
    ).toBe(false);

    expect(
      OrderSubmitInputSchema.safeParse({
        ...validInput,
        quoteFingerprint: 'not-sha256',
        settingsVersion: 0,
        validUntil: '2026-12-08T10:00:00.000Z',
      }).success,
    ).toBe(false);

    expect(
      OrdersListQuerySchema.safeParse({
        orderStatus: 'Pending',
        paymentStatus: 'Pending',
        from: '2026-12-01',
        to: '2026-12-08',
        limit: '25',
      }).success,
    ).toBe(true);

    expect(
      OrdersListQuerySchema.safeParse({
        from: '2026/12/01',
      }).success,
    ).toBe(false);
  });

  it('produces order-independent canonical order payloadHash and detects field edits', async () => {
    const idA = makeObjectId(1).toHexString();
    const idB = makeObjectId(2).toHexString();
    const fingerprint = 'a'.repeat(64);
    const validUntil = '2026-12-08T10:05:00.000Z';

    const payload1 = OrderSubmitInputSchema.parse({
      items: [
        { productId: idB, quantity: 1 },
        { productId: idA, quantity: 3 },
      ],
      deliveryAddress: makeAddress({ line1: '  42 MG Road  ' }),
      deliveryLocation: { type: 'Point', coordinates: [77.5955, 12.9722] },
      contactPhone: '+919876543211',
      paymentMethod: 'cod',
      quoteFingerprint: fingerprint,
      settingsVersion: 3,
      validUntil,
    });

    const payload2 = OrderSubmitInputSchema.parse({
      items: [
        { productId: idA, quantity: 3 },
        { productId: idB, quantity: 1 },
      ],
      deliveryAddress: makeAddress({ line1: '42 MG Road' }),
      deliveryLocation: { type: 'Point', coordinates: [77.5955, 12.9722] },
      contactPhone: '+919876543211',
      paymentMethod: 'cod',
      quoteFingerprint: fingerprint,
      settingsVersion: 3,
      validUntil,
    });

    const hash1 = await computeOrderPayloadHash(payload1);
    const hash2 = await computeOrderPayloadHash(payload2);
    expect(hash1).toBe(hash2);

    const editedQtyHash = await computeOrderPayloadHash({
      ...payload2,
      items: [
        { productId: idA, quantity: 4 },
        { productId: idB, quantity: 1 },
      ],
    });
    expect(editedQtyHash).not.toBe(hash1);
  });
});

describe('Stage 07 Pure Quote Evaluation, Fingerprinting, Cursor & DTO Redaction', () => {
  it('computes authoritative COD quote with integer paise math, taxMinor=0, D-02 notice, and free delivery threshold', () => {
    const now = new Date('2026-12-08T08:00:00.000Z');
    const catId = makeObjectId(10);
    const itemAId = makeObjectId(2);
    const itemBId = makeObjectId(1);
    const categories = new Map([[catId.toHexString(), makeCategory(catId)]]);
    const products = new Map([
      [
        itemAId.toHexString(),
        makeProduct(itemAId, catId, { priceMinor: 12000, onHand: 10, reserved: 2 }),
      ],
      [
        itemBId.toHexString(),
        makeProduct(itemBId, catId, {
          priceMinor: 15000,
          sku: 'QC-MILK',
          name: 'Milk',
          onHand: 5,
          reserved: 0,
        }),
      ],
    ]);

    // Below free delivery threshold (2*12000 + 1*15000 = 39000 < 50000) -> +3500 delivery fee
    const paidDelivery = evaluateCheckoutQuotePure({
      customerId: makeObjectId(500).toHexString(),
      settings: makeSettings(),
      checkoutInput: makeCheckoutInput([
        { productId: itemAId.toHexString(), quantity: 2 },
        { productId: itemBId.toHexString(), quantity: 1 },
      ]),
      productsById: products,
      categoriesById: categories,
      hmacKey: TEST_HMAC_KEY,
      now,
      quoteTtlSeconds: 300,
    });

    expect(paidDelivery.quote.pricing.subtotalMinor).toBe(39000);
    expect(paidDelivery.quote.pricing.deliveryFeeMinor).toBe(3500);
    expect(paidDelivery.quote.pricing.qualifiesForFreeDelivery).toBe(false);
    expect(paidDelivery.quote.pricing.taxMinor).toBe(0);
    expect(paidDelivery.quote.pricing.totalMinor).toBe(42500);
    expect(paidDelivery.quote.validUntil).toBe('2026-12-08T08:05:00.000Z');
    expect(paidDelivery.quote.items.map((i) => i.productId)).toEqual([
      itemBId.toHexString(),
      itemAId.toHexString(),
    ]);
    expect(
      paidDelivery.quote.policyNotices.some((n) => n.code === 'D02_TAX_ZERO_PENDING_APPROVAL'),
    ).toBe(true);

    // At free delivery threshold (4*12000 + 1*15000 = 63000 >= 50000) -> deliveryFeeMinor = 0
    const freeDelivery = evaluateCheckoutQuotePure({
      customerId: makeObjectId(500).toHexString(),
      settings: makeSettings(),
      checkoutInput: makeCheckoutInput([
        { productId: itemAId.toHexString(), quantity: 4 },
        { productId: itemBId.toHexString(), quantity: 1 },
      ]),
      productsById: products,
      categoriesById: categories,
      hmacKey: TEST_HMAC_KEY,
      now,
    });

    expect(freeDelivery.quote.pricing.subtotalMinor).toBe(63000);
    expect(freeDelivery.quote.pricing.deliveryFeeMinor).toBe(0);
    expect(freeDelivery.quote.pricing.qualifiesForFreeDelivery).toBe(true);
    expect(freeDelivery.quote.pricing.totalMinor).toBe(63000);
  });

  it('rejects store unconfigured, closed, stripe-disabled, outside-radius, inactive, insufficient-stock, and below-minimum states', () => {
    const now = new Date('2026-12-08T08:00:00.000Z');
    const catId = makeObjectId(10);
    const prodId = makeObjectId(1);
    const categories = new Map([[catId.toHexString(), makeCategory(catId)]]);
    const products = new Map([
      [
        prodId.toHexString(),
        makeProduct(prodId, catId, { priceMinor: 12000, onHand: 5, reserved: 3 }),
      ],
    ]);

    const baseCall = (
      settingOverrides: Partial<StoreSettingsAttrs> = {},
      inputOverrides: Partial<CheckoutInput> = {},
      prodOverrides: Partial<GroceryItemRecord> = {},
      catOverrides: Partial<CategoryRecord> = {},
    ) =>
      evaluateCheckoutQuotePure({
        customerId: makeObjectId(500).toHexString(),
        settings: makeSettings(settingOverrides),
        checkoutInput: makeCheckoutInput(
          [{ productId: prodId.toHexString(), quantity: 1 }],
          inputOverrides,
        ),
        productsById: new Map([
          [
            prodId.toHexString(),
            makeProduct(prodId, catId, {
              priceMinor: 12000,
              onHand: 5,
              reserved: 3,
              ...prodOverrides,
            }),
          ],
        ]),
        categoriesById: new Map([[catId.toHexString(), makeCategory(catId, catOverrides)]]),
        hmacKey: TEST_HMAC_KEY,
        now,
      });

    // Unconfigured store location
    const unconfiguredSettings = makeSettings();
    delete unconfiguredSettings.location;
    expect(() =>
      evaluateCheckoutQuotePure({
        customerId: makeObjectId(500).toHexString(),
        settings: unconfiguredSettings,
        checkoutInput: makeCheckoutInput([{ productId: prodId.toHexString(), quantity: 1 }]),
        productsById: products,
        categoriesById: categories,
        hmacKey: TEST_HMAC_KEY,
        now,
      }),
    ).toThrowError(expect.objectContaining({ httpStatus: 409, code: 'STORE_UNCONFIGURED' }));

    // Closed store
    expect(() =>
      baseCall({ isOrderingEnabled: false, closedReason: 'Maintenance pause' }),
    ).toThrowError(expect.objectContaining({ httpStatus: 409, code: 'STORE_CLOSED' }));

    // Stripe disabled in Stage 07
    expect(() => baseCall({}, { paymentMethod: 'stripe' })).toThrowError(
      expect.objectContaining({ httpStatus: 409, code: 'PAYMENT_METHOD_DISABLED' }),
    );

    // COD disabled in settings (only Stripe configured in StoreSettings)
    expect(() =>
      baseCall({ enabledPaymentMethods: ['stripe'] }, { paymentMethod: 'cod' }),
    ).toThrowError(expect.objectContaining({ httpStatus: 409, code: 'PAYMENT_METHOD_DISABLED' }));

    // Outside delivery radius (~15km away)
    expect(() =>
      baseCall({}, { deliveryLocation: { type: 'Point', coordinates: [77.75, 12.9716] } }),
    ).toThrowError(expect.objectContaining({ httpStatus: 409, code: 'OUTSIDE_SERVICE_AREA' }));

    // Non-sellable item & inactive category
    expect(() => baseCall({}, {}, { isSellable: false })).toThrowError(
      expect.objectContaining({ httpStatus: 409, code: 'ITEM_UNAVAILABLE' }),
    );
    expect(() => baseCall({}, {}, {}, { isActive: false })).toThrowError(
      expect.objectContaining({ httpStatus: 409, code: 'ITEM_UNAVAILABLE' }),
    );

    // Insufficient available stock: onHand 5 - reserved 3 = 2 available; requesting 3 fails
    expect(() =>
      baseCall({}, { items: [{ productId: prodId.toHexString(), quantity: 3 }] }),
    ).toThrowError(expect.objectContaining({ httpStatus: 409, code: 'STOCK_CONFLICT' }));

    // Minimum subtotal check (price 5000 < min 10000)
    expect(() => baseCall({}, {}, { priceMinor: 5000 })).toThrowError(
      expect.objectContaining({ httpStatus: 409, code: 'MINIMUM_NOT_MET' }),
    );
  });

  it('keeps quoteFingerprint invariant to concurrency stock changes and detects price/settings tampering', () => {
    const now = new Date('2026-12-08T08:00:00.000Z');
    const catId = makeObjectId(10);
    const prodId = makeObjectId(1);
    const categories = new Map([[catId.toHexString(), makeCategory(catId)]]);
    const input = makeCheckoutInput([{ productId: prodId.toHexString(), quantity: 1 }]);

    const q1 = evaluateCheckoutQuotePure({
      customerId: makeObjectId(500).toHexString(),
      settings: makeSettings({ version: 2 }),
      checkoutInput: input,
      productsById: new Map([
        [prodId.toHexString(), makeProduct(prodId, catId, { version: 0, onHand: 5, reserved: 0 })],
      ]),
      categoriesById: categories,
      hmacKey: TEST_HMAC_KEY,
      now,
      validUntilOverride: '2026-12-08T08:05:00.000Z',
    });

    // Another customer changes reserved 0 -> 1 (version 0 -> 1), leaving available=4 >= 1:
    // quoteFingerprint must match so concurrent reservations hit STOCK_CONFLICT rather than QUOTE_CHANGED
    const q2 = evaluateCheckoutQuotePure({
      customerId: makeObjectId(500).toHexString(),
      settings: makeSettings({ version: 2 }),
      checkoutInput: input,
      productsById: new Map([
        [prodId.toHexString(), makeProduct(prodId, catId, { version: 1, onHand: 5, reserved: 1 })],
      ]),
      categoriesById: categories,
      hmacKey: TEST_HMAC_KEY,
      now,
      validUntilOverride: '2026-12-08T08:05:00.000Z',
    });
    expect(q2.quote.quoteFingerprint).toBe(q1.quote.quoteFingerprint);

    // Price or settings change alters quoteFingerprint
    const qPriceChanged = evaluateCheckoutQuotePure({
      customerId: makeObjectId(500).toHexString(),
      settings: makeSettings({ version: 2 }),
      checkoutInput: input,
      productsById: new Map([
        [prodId.toHexString(), makeProduct(prodId, catId, { priceMinor: 12500 })],
      ]),
      categoriesById: categories,
      hmacKey: TEST_HMAC_KEY,
      now,
      validUntilOverride: '2026-12-08T08:05:00.000Z',
    });
    expect(qPriceChanged.quote.quoteFingerprint).not.toBe(q1.quote.quoteFingerprint);

    // Direct HMAC verification differs under wrong key
    const forgedFingerprint = computeOrderQuoteFingerprint(
      {
        customerId: makeObjectId(500).toHexString(),
        validUntil: q1.quote.validUntil,
        settingsVersion: 2,
        currency: 'INR',
        timeZone: 'Asia/Kolkata',
        minimumSubtotalMinor: 10000,
        deliveryFeeMinor: 3500,
        freeDeliveryThresholdMinor: 50000,
        deliveryRadiusMeters: 5000,
        reservationMinutes: 15,
        taxMinor: 0,
        taxPolicyVersion: null,
        paymentMethod: 'cod',
        contactPhone: '+919876543211',
        deliveryAddress: q1.quote.deliveryAddress,
        deliveryLocation: q1.quote.deliveryLocation,
        items: q1.internalItems.map((i) => ({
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
        subtotalMinor: q1.quote.pricing.subtotalMinor,
        totalMinor: q1.quote.pricing.totalMinor,
      },
      'wrong-hmac-key-000000000000000000000',
    );
    expect(forgedFingerprint).not.toBe(q1.quote.quoteFingerprint);
  });

  it('binds order cursors to filter digests and redacts internal fields from OrderDetailDto', () => {
    const filterHash = computeOrderFilterDigest({
      customerId: makeObjectId(1).toHexString(),
      orderStatus: 'Pending',
      paymentStatus: '',
      from: '',
      to: '',
      limit: 20,
    });
    const wrongHash = computeOrderFilterDigest({
      customerId: makeObjectId(1).toHexString(),
      orderStatus: 'Cancelled',
      paymentStatus: '',
      from: '',
      to: '',
      limit: 20,
    });
    const pos = { createdAt: new Date('2026-12-08T08:00:00.000Z'), id: makeObjectId(42) };
    const token = encodeOrderCursor(pos, filterHash);

    const decoded = decodeOrderCursor(token, filterHash);
    expect(decoded.createdAtMs).toBe(pos.createdAt.getTime());
    expect(decoded.id.toHexString()).toBe(pos.id.toHexString());

    expect(() => decodeOrderCursor(token, wrongHash)).toThrowError(
      expect.objectContaining({ httpStatus: 400, code: 'CURSOR_INVALID' }),
    );
    expect(() => decodeOrderCursor('not-valid-cursor', filterHash)).toThrowError(
      expect.objectContaining({ httpStatus: 400, code: 'CURSOR_INVALID' }),
    );

    const now = new Date('2026-12-08T08:00:00.000Z');
    const orderId = makeObjectId(100);
    const reservationId = makeObjectId(101);
    const paymentAttemptId = makeObjectId(102);
    const customerId = makeObjectId(103);

    const orderRecord: OrderRecord = {
      _id: orderId,
      orderNumber: 'QC-20261208-ABC123',
      customerId,
      idempotencyKey: 'secret-client-idempotency-key',
      payloadHash: 'b'.repeat(64),
      quoteFingerprint: 'c'.repeat(64),
      settingsVersion: 3,
      customerName: 'Asha Rao',
      contactPhone: '+919876543211',
      orderStatus: 'Pending',
      paymentMethod: 'cod',
      paymentStatus: 'Pending',
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      deliveryAddress: makeAddress(),
      deliveryLocation: { type: 'Point', coordinates: [77.5955, 12.9722] },
      serviceability: { distanceMeters: 120, radiusMeters: 5000 },
      items: [
        {
          productId: makeObjectId(1),
          sku: 'QC-TOM-500G',
          name: 'Vine Tomatoes',
          unit: '500 g',
          unitPriceMinor: 12000,
          quantity: 1,
          lineTotalMinor: 12000,
          imageUrl: 'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/tomatoes.png',
          imagePublicId: 'quickcart/product/internal-secret-id',
        },
      ],
      pricing: {
        subtotalMinor: 12000,
        deliveryFeeMinor: 3500,
        taxMinor: 0,
        totalMinor: 15500,
        minimumSubtotalMinor: 10000,
        freeDeliveryThresholdMinor: 50000,
        qualifiesForFreeDelivery: false,
        taxPolicyVersion: null,
      },
      reservationId,
      reservationExpiresAt: new Date(now.getTime() + 15 * 60_000),
      paymentAttemptId,
      courierPayoutMinor: 4000,
      cancellationReason: null,
      cancelledAt: null,
      placedAt: now,
      version: 0,
      createdAt: now,
      updatedAt: now,
    };

    const reservationRecord: InventoryReservationRecord = {
      _id: reservationId,
      orderId,
      customerId,
      status: 'Active',
      items: [{ productId: makeObjectId(1), quantity: 1 }],
      reservationMinutes: 15,
      expiresAt: new Date(now.getTime() + 15 * 60_000),
      releasedAt: null,
      committedAt: null,
      version: 0,
      createdAt: now,
      updatedAt: now,
    };

    const attemptRecord: PaymentAttemptRecord = {
      _id: paymentAttemptId,
      orderId,
      customerId,
      provider: 'cod',
      method: 'cod',
      status: 'Pending',
      amountMinor: 15500,
      currency: 'INR',
      idempotencyKey: 'secret-client-idempotency-key',
      checkoutUrl: null,
      expiresAt: null,
      settledAt: null,
      version: 0,
      createdAt: now,
      updatedAt: now,
    };

    const historyRecord: OrderStatusHistoryRecord = {
      _id: makeObjectId(104),
      orderId,
      fromStatus: null,
      toStatus: 'Pending',
      actorType: 'User',
      actorId: customerId,
      reason: 'Order placed with Cash on Delivery; stock reserved.',
      operationKey: `order-status:${orderId.toHexString()}:0`,
      occurredAt: now,
      createdAt: now,
      updatedAt: now,
    };

    const dto = toOrderDetailDto(orderRecord, reservationRecord, attemptRecord, [historyRecord]);
    const raw = dto as unknown as Record<string, unknown>;
    expect(raw['payloadHash']).toBeUndefined();
    expect(raw['quoteFingerprint']).toBeUndefined();
    expect(raw['idempotencyKey']).toBeUndefined();
    expect(raw['courierPayoutMinor']).toBeUndefined();
    expect((dto.items[0] as unknown as Record<string, unknown>)['imagePublicId']).toBeUndefined();
    expect(dto.payment.checkoutUrl).toBeNull();
    expect(dto.allowedActions).toEqual({
      canCancel: true,
      canPayOnline: false,
      canTrack: false,
      canChat: false,
    });
  });

  it('subtracts purchased quantities post-order without discarding items added later and keeps Idempotency-Key stable per quoteFingerprint', () => {
    const p1 = makeObjectId(1).toHexString();
    const p2 = makeObjectId(2).toHexString();

    const remaining = applySubtractPurchasedItems(
      [
        { productId: p1, quantity: 3 },
        { productId: p2, quantity: 2 },
      ],
      [
        { productId: p1, quantity: 2 }, // user added 1 extra unit during checkout -> keep 1
        { productId: p2, quantity: 2 }, // exact match -> remove p2
      ],
    );
    expect(remaining.changed).toBe(true);
    expect(remaining.items).toEqual([{ productId: p1, quantity: 1 }]);

    // Stable client Idempotency-Key across retries; rotated on quoteFingerprint change
    const storage = createMemorySessionStorage();
    const userId = makeObjectId(77).toHexString();
    const catId = makeObjectId(10);
    const prodObjId = makeObjectId(1);
    const now = new Date('2026-12-08T08:00:00.000Z');

    const q1 = evaluateCheckoutQuotePure({
      customerId: userId,
      settings: makeSettings(),
      checkoutInput: makeCheckoutInput([{ productId: prodObjId.toHexString(), quantity: 2 }]),
      productsById: new Map([[prodObjId.toHexString(), makeProduct(prodObjId, catId)]]),
      categoriesById: new Map([[catId.toHexString(), makeCategory(catId)]]),
      hmacKey: TEST_HMAC_KEY,
      now,
    }).quote;

    const firstBind = ensureStableIdempotencyKeyForQuote(userId, q1, storage);
    const retryBind = ensureStableIdempotencyKeyForQuote(userId, q1, storage);
    expect(retryBind.idempotencyKey).toBe(firstBind.idempotencyKey);

    const submitPayload = toOrderSubmitInputFromQuote(q1);
    expect(submitPayload.quoteFingerprint).toBe(q1.quoteFingerprint);

    const q2 = evaluateCheckoutQuotePure({
      customerId: userId,
      settings: makeSettings(),
      checkoutInput: makeCheckoutInput([{ productId: prodObjId.toHexString(), quantity: 3 }]),
      productsById: new Map([[prodObjId.toHexString(), makeProduct(prodObjId, catId)]]),
      categoriesById: new Map([[catId.toHexString(), makeCategory(catId)]]),
      hmacKey: TEST_HMAC_KEY,
      now,
    }).quote;

    const refreshedBind = ensureStableIdempotencyKeyForQuote(userId, q2, storage);
    expect(refreshedBind.idempotencyKey).not.toBe(firstBind.idempotencyKey);

    clearPendingOrderSubmission(userId, storage);
    expect(readCheckoutClientDraft(userId, storage)?.pendingSubmission).toBeUndefined();
  });
});
