import { beforeEach, describe, expect, it } from 'vitest';
import {
  CART_STORAGE_SCHEMA_VERSION,
  PROPOSED_CART_MAX_DISTINCT_LINES,
  PROPOSED_CART_MAX_UNITS_PER_LINE,
  PersistedCartPayloadSchema,
  buildCartMergeReceiptKey,
  buildCartStorageKey,
  resolveCartNamespace,
  type CartItemDisplaySnapshot,
  type CartLineItem,
  type PublicProductDto,
  type PublicStoreSettings,
} from '@quickcart/contracts';
import {
  INITIAL_CART_SLICE_STATE,
  applyAddOrIncrementItem,
  applyClearDiscardGuestMergeState,
  applyConfirmMergeState,
  applyDecrementItem,
  applyDismissMergePromptState,
  applyHydrateNamespaceCart,
  applyReopenMergePromptState,
  applySetItemQuantity,
  computeCartPricingSummary,
  computeGuestCartFingerprint,
  computeGuestMergePlan,
  parseWholeUnitQuantityInput,
  reconcileCartWithLiveCatalog,
  toCartDisplaySnapshot,
} from '../../apps/web/src/store/cart-logic.js';
import {
  clearNamespacedCartInStorage,
  readMergeReceiptForUser,
  readNamespacedCartFromStorage,
  resetInMemoryCartFallbackForTests,
  writeMergeReceiptForUser,
  writeNamespacedCartToStorage,
  type StorageBackend,
} from '../../apps/web/src/store/cart-storage.js';
import { sanitizeClientReturnTo } from '../../apps/web/src/lib/client/redirect.js';

function makeObjectId(seed: number): string {
  return `65f0c7d3b9a4a1b2c3d4${String(seed).padStart(4, '0')}`;
}

function makeSnapshot(overrides: Partial<CartItemDisplaySnapshot> = {}): CartItemDisplaySnapshot {
  return {
    name: 'Organic Fuji Apples',
    unit: '1 kg',
    priceMinor: 19900,
    currency: 'INR',
    sku: 'APL-1KG',
    categoryName: 'Fresh Produce',
    categorySlug: 'fresh-produce',
    ...overrides,
  };
}

function makePublicProduct(
  id: string,
  overrides: Partial<PublicProductDto> = {},
): PublicProductDto {
  return {
    id,
    sku: 'APL-1KG',
    name: 'Organic Fuji Apples',
    categoryId: makeObjectId(9001),
    categoryName: 'Fresh Produce',
    categorySlug: 'fresh-produce',
    unit: '1 kg',
    priceMinor: 19900,
    currency: 'INR',
    stockStatus: 'in_stock',
    inStock: true,
    imageUrl: 'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/sample.jpg',
    ...overrides,
  };
}

function makeStoreSettings(overrides: Partial<PublicStoreSettings> = {}): PublicStoreSettings {
  return {
    name: 'QuickCart Central',
    deliveryRadiusMeters: 5000,
    currency: 'INR',
    timeZone: 'Asia/Kolkata',
    businessHours: [{ day: 1, startMinute: 540, endMinute: 1260 }],
    isAcceptingOrders: true,
    minimumSubtotalMinor: 10000,
    deliveryFeeMinor: 3000,
    freeDeliveryThresholdMinor: 50000,
    enabledPaymentMethods: ['cod'],
    ...overrides,
  };
}

function createMemoryStorageMock(): StorageBackend & { dump: () => Map<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    dump: () => map,
  };
}

function createThrowingStorageMock(): StorageBackend {
  return {
    getItem: () => {
      throw new Error('SecurityError: storage blocked');
    },
    setItem: () => {
      throw new Error('QuotaExceededError: storage blocked');
    },
    removeItem: () => {
      throw new Error('SecurityError: storage blocked');
    },
  };
}

describe('Stage 06 Cart Zod schemas & namespace isolation', () => {
  beforeEach(() => {
    resetInMemoryCartFallbackForTests();
  });

  it('resolves guest vs customer namespaces and validates strict payload invariants', () => {
    const aliceId = makeObjectId(1);
    const bobId = makeObjectId(2);

    expect(resolveCartNamespace(null)).toBe('guest');
    expect(resolveCartNamespace(undefined)).toBe('guest');
    expect(resolveCartNamespace('not-an-object-id')).toBe('guest');
    expect(resolveCartNamespace(aliceId)).toBe(`user:${aliceId}`);

    expect(buildCartStorageKey('guest')).toBe('quickcart:cart:v1:guest');
    expect(buildCartStorageKey(`user:${aliceId}`)).not.toBe(buildCartStorageKey(`user:${bobId}`));
    expect(buildCartMergeReceiptKey(aliceId)).toBe(`quickcart:cart:v1:merged:${aliceId}`);
    expect(buildCartMergeReceiptKey('bad-id')).toBeNull();

    const validPayload = {
      version: CART_STORAGE_SCHEMA_VERSION,
      items: [
        {
          productId: makeObjectId(10),
          quantity: 2,
          snapshot: makeSnapshot(),
        },
      ],
      updatedAt: '2026-12-07T01:00:00.000Z',
    };
    expect(PersistedCartPayloadSchema.safeParse(validPayload).success).toBe(true);

    // Reject float quantity, zero quantity, over-limit quantity, duplicate productId, extra fields
    expect(
      PersistedCartPayloadSchema.safeParse({
        ...validPayload,
        items: [{ productId: makeObjectId(10), quantity: 1.5 }],
      }).success,
    ).toBe(false);

    expect(
      PersistedCartPayloadSchema.safeParse({
        ...validPayload,
        items: [{ productId: makeObjectId(10), quantity: 0 }],
      }).success,
    ).toBe(false);

    expect(
      PersistedCartPayloadSchema.safeParse({
        ...validPayload,
        items: [{ productId: makeObjectId(10), quantity: PROPOSED_CART_MAX_UNITS_PER_LINE + 1 }],
      }).success,
    ).toBe(false);

    expect(
      PersistedCartPayloadSchema.safeParse({
        ...validPayload,
        items: [
          { productId: makeObjectId(10), quantity: 1 },
          { productId: makeObjectId(10), quantity: 2 },
        ],
      }).success,
    ).toBe(false);

    expect(
      PersistedCartPayloadSchema.safeParse({
        ...validPayload,
        items: [{ productId: makeObjectId(10), quantity: 1, reservedStock: 99 }],
      }).success,
    ).toBe(false);

    const tooManyItems = Array.from({ length: PROPOSED_CART_MAX_DISTINCT_LINES + 1 }, (_, i) => ({
      productId: makeObjectId(i + 1),
      quantity: 1,
    }));
    expect(
      PersistedCartPayloadSchema.safeParse({
        ...validPayload,
        items: tooManyItems,
      }).success,
    ).toBe(false);
  });

  it('recovers safely from corrupted JSON, wrong schema shapes, and throwing storage', () => {
    const storage = createMemoryStorageMock();
    const guestKey = buildCartStorageKey('guest');

    storage.setItem(guestKey, '{broken-json');
    const badJsonRead = readNamespacedCartFromStorage('guest', storage);
    expect(badJsonRead.items).toEqual([]);
    expect(badJsonRead.storageStatus).toBe('corrupted_reset');
    expect(storage.getItem(guestKey)).toBeNull();

    storage.setItem(
      guestKey,
      JSON.stringify({ version: 99, items: [{ productId: 'bad', quantity: -3 }] }),
    );
    const badShapeRead = readNamespacedCartFromStorage('guest', storage);
    expect(badShapeRead.items).toEqual([]);
    expect(badShapeRead.storageStatus).toBe('corrupted_reset');
    expect(storage.getItem(guestKey)).toBeNull();

    // Blocked storage degrades gracefully to in-memory fallback without throwing
    const blocked = createThrowingStorageMock();
    const itemA: CartLineItem = {
      productId: makeObjectId(11),
      quantity: 3,
      snapshot: makeSnapshot(),
    };
    const writeResult = writeNamespacedCartToStorage('guest', [itemA], blocked);
    expect(writeResult).toBe('memory_fallback');

    const memRead = readNamespacedCartFromStorage('guest', blocked);
    expect(memRead.storageStatus).toBe('memory_fallback');
    expect(memRead.items).toHaveLength(1);
    expect(memRead.items[0]?.quantity).toBe(3);

    clearNamespacedCartInStorage('guest', blocked);
    expect(readNamespacedCartFromStorage('guest', blocked).items).toEqual([]);
  });

  it('isolates customer carts per userId across storage keys', () => {
    const storage = createMemoryStorageMock();
    const aliceNs = resolveCartNamespace(makeObjectId(1));
    const bobNs = resolveCartNamespace(makeObjectId(2));

    writeNamespacedCartToStorage(
      aliceNs,
      [{ productId: makeObjectId(101), quantity: 2, snapshot: makeSnapshot({ name: 'Rice' }) }],
      storage,
    );
    writeNamespacedCartToStorage(
      bobNs,
      [{ productId: makeObjectId(102), quantity: 4, snapshot: makeSnapshot({ name: 'Milk' }) }],
      storage,
    );

    expect(readNamespacedCartFromStorage(aliceNs, storage).items).toMatchObject([
      { productId: makeObjectId(101), quantity: 2 },
    ]);
    expect(readNamespacedCartFromStorage(bobNs, storage).items).toMatchObject([
      { productId: makeObjectId(102), quantity: 4 },
    ]);
    expect(readNamespacedCartFromStorage('guest', storage).items).toEqual([]);
  });
});

describe('Stage 06 Cart whole-unit rules, Redux store, and guest merge flow', () => {
  it('enforces whole-unit validation, decrement-to-remove, and 50-line / 99-unit limits', () => {
    expect(parseWholeUnitQuantityInput('1.5')).toMatchObject({ ok: false });
    expect(parseWholeUnitQuantityInput('-2')).toMatchObject({ ok: false });
    expect(parseWholeUnitQuantityInput('abc')).toMatchObject({ ok: false });
    expect(parseWholeUnitQuantityInput('100')).toMatchObject({ ok: false });
    expect(parseWholeUnitQuantityInput('0')).toEqual({ ok: true, quantity: 0 });
    expect(parseWholeUnitQuantityInput('4')).toEqual({ ok: true, quantity: 4 });

    const id1 = makeObjectId(1);
    let items: CartLineItem[] = [];
    items = applyAddOrIncrementItem(items, {
      productId: id1,
      delta: 2,
      snapshot: makeSnapshot(),
    }).items;
    expect(items).toHaveLength(1);
    expect(items[0]?.quantity).toBe(2);

    items = applyDecrementItem(items, id1).items;
    expect(items[0]?.quantity).toBe(1);
    items = applyDecrementItem(items, id1).items;
    expect(items).toHaveLength(0);

    // 99-unit cap enforcement
    const capped = applyAddOrIncrementItem(
      [{ productId: id1, quantity: 95, snapshot: makeSnapshot() }],
      { productId: id1, delta: 10 },
    );
    expect(capped.items[0]?.quantity).toBe(PROPOSED_CART_MAX_UNITS_PER_LINE);
    expect(capped.notice?.kind).toBe('warning');

    // Reject fractional direct set
    const badSet = applySetItemQuantity([{ productId: id1, quantity: 2 }], id1, 2.5);
    expect(badSet.changed).toBe(false);
    expect(badSet.items[0]?.quantity).toBe(2);
    expect(badSet.notice?.kind).toBe('error');

    // 50 distinct line cap
    const fullCart: CartLineItem[] = Array.from(
      { length: PROPOSED_CART_MAX_DISTINCT_LINES },
      (_, idx) => ({ productId: makeObjectId(idx + 1), quantity: 1 }),
    );
    const overflow = applyAddOrIncrementItem(fullCart, { productId: makeObjectId(999), delta: 1 });
    expect(overflow.changed).toBe(false);
    expect(overflow.items).toHaveLength(PROPOSED_CART_MAX_DISTINCT_LINES);
    expect(overflow.notice?.kind).toBe('warning');
  });

  it('builds deterministic merge plans surfacing duplicates, 99-unit clamps, and >50-line drops', () => {
    const userId = makeObjectId(77);
    const dupId = makeObjectId(1);
    const capDupId = makeObjectId(2);
    const extraGuestId = makeObjectId(99);

    const customerItems: CartLineItem[] = [
      { productId: dupId, quantity: 2, snapshot: makeSnapshot({ name: 'Whole Milk' }) },
      { productId: capDupId, quantity: 95, snapshot: makeSnapshot({ name: 'Basmati Rice' }) },
      ...Array.from({ length: PROPOSED_CART_MAX_DISTINCT_LINES - 2 }, (_, idx) => ({
        productId: makeObjectId(idx + 10),
        quantity: 1,
      })),
    ];

    const guestItems: CartLineItem[] = [
      { productId: dupId, quantity: 3, snapshot: makeSnapshot({ name: 'Whole Milk' }) },
      { productId: capDupId, quantity: 10, snapshot: makeSnapshot({ name: 'Basmati Rice' }) },
      {
        productId: extraGuestId,
        quantity: 2,
        snapshot: makeSnapshot({ name: 'Extra Spice Pack' }),
      },
    ];

    const plan = computeGuestMergePlan({ userId, guestItems, customerItems });
    expect(plan.duplicateCount).toBe(2);
    expect(plan.cappedUnitCount).toBe(1);
    expect(plan.droppedLineCount).toBe(1);
    expect(plan.hasConflicts).toBe(true);
    expect(plan.mergedItems).toHaveLength(PROPOSED_CART_MAX_DISTINCT_LINES);

    const dupPreview = plan.lines.find((l) => l.productId === dupId);
    expect(dupPreview?.proposedQuantity).toBe(5);
    expect(dupPreview?.isDuplicate).toBe(true);

    const capPreview = plan.lines.find((l) => l.productId === capDupId);
    expect(capPreview?.combinedUncappedQuantity).toBe(105);
    expect(capPreview?.proposedQuantity).toBe(99);
    expect(capPreview?.exceedsUnitCap).toBe(true);

    const droppedPreview = plan.lines.find((l) => l.productId === extraGuestId);
    expect(droppedPreview?.droppedForLineCap).toBe(true);
    expect(droppedPreview?.proposedQuantity).toBe(0);
  });

  it('drives explicit merge confirmation, dismiss/reopen, discard, and one-time merge receipts in state transitions', () => {
    const storage = createMemoryStorageMock();
    const userId = makeObjectId(88);
    const productA = makeObjectId(11);
    const productB = makeObjectId(12);

    const guestItems: CartLineItem[] = [
      { productId: productA, quantity: 2, snapshot: makeSnapshot({ name: 'Apples' }) },
    ];
    const customerItems: CartLineItem[] = [
      { productId: productA, quantity: 1, snapshot: makeSnapshot({ name: 'Apples' }) },
      { productId: productB, quantity: 1, snapshot: makeSnapshot({ name: 'Milk' }) },
    ];

    const plan = computeGuestMergePlan({ userId, guestItems, customerItems });
    let state = applyHydrateNamespaceCart(INITIAL_CART_SLICE_STATE, {
      namespace: resolveCartNamespace(userId),
      userId,
      items: customerItems,
      storageStatus: 'ok',
      pendingMergePlan: plan,
      openMergeDialog: true,
    });

    expect(state.mergePrompt?.open).toBe(true);

    // Dismissing preserves separate state without merging prematurely
    state = applyDismissMergePromptState(state);
    expect(state.mergePrompt?.open).toBe(false);
    expect(state.mergePrompt?.dismissed).toBe(true);
    expect(state.items).toEqual(customerItems);

    // Reopening restores the dialog
    state = applyReopenMergePromptState(state);
    expect(state.mergePrompt?.open).toBe(true);

    // Explicit combine merges quantities and writes idempotency receipt
    state = applyConfirmMergeState(state, 'combine');
    writeMergeReceiptForUser(userId, plan.guestFingerprint, storage);
    expect(state.mergePrompt).toBeNull();
    expect(state.items.find((i) => i.productId === productA)?.quantity).toBe(3);

    const receipt = readMergeReceiptForUser(userId, storage);
    expect(receipt?.guestFingerprint).toBe(computeGuestCartFingerprint(guestItems));

    // Discard path leaves customer items intact
    state = applyHydrateNamespaceCart(state, {
      namespace: resolveCartNamespace(userId),
      userId,
      items: customerItems,
      storageStatus: 'ok',
      pendingMergePlan: plan,
      openMergeDialog: true,
    });
    state = applyClearDiscardGuestMergeState(state);
    expect(state.mergePrompt).toBeNull();
    expect(state.items).toEqual(customerItems);

    // Corrupted reset warning notice is preserved across same-namespace StrictMode remount
    const afterCorrupt = applyHydrateNamespaceCart(INITIAL_CART_SLICE_STATE, {
      namespace: 'guest',
      userId: null,
      items: [],
      storageStatus: 'corrupted_reset',
      pendingMergePlan: null,
      openMergeDialog: false,
    });
    expect(afterCorrupt.notice?.kind).toBe('warning');
    const afterStrictRemount = applyHydrateNamespaceCart(afterCorrupt, {
      namespace: 'guest',
      userId: null,
      items: [],
      storageStatus: 'ok',
      pendingMergePlan: null,
      openMergeDialog: false,
    });
    expect(afterStrictRemount.notice?.kind).toBe('warning');
  });
});

describe('Stage 06 Live catalog reconciliation, integer paise summary, and redirect hygiene', () => {
  it('distinguishes 200 price-changed / out-of-stock / 404 removed from transient lookup failures', () => {
    const okId = makeObjectId(1);
    const priceChangedId = makeObjectId(2);
    const outOfStockId = makeObjectId(3);
    const removedId = makeObjectId(4);
    const errorId = makeObjectId(5);

    const items: CartLineItem[] = [
      { productId: okId, quantity: 2, snapshot: makeSnapshot({ priceMinor: 10000 }) },
      { productId: priceChangedId, quantity: 3, snapshot: makeSnapshot({ priceMinor: 10000 }) },
      { productId: outOfStockId, quantity: 1, snapshot: makeSnapshot({ priceMinor: 8000 }) },
      { productId: removedId, quantity: 1, snapshot: makeSnapshot({ priceMinor: 5000 }) },
      { productId: errorId, quantity: 2, snapshot: makeSnapshot({ priceMinor: 15000 }) },
    ];

    const reconciled = reconcileCartWithLiveCatalog(items, {
      [okId]: {
        kind: 'ok',
        product: makePublicProduct(okId, { priceMinor: 10000, inStock: true }),
      },
      [priceChangedId]: {
        kind: 'ok',
        product: makePublicProduct(priceChangedId, { priceMinor: 12000, inStock: true }),
      },
      [outOfStockId]: {
        kind: 'ok',
        product: makePublicProduct(outOfStockId, { priceMinor: 8000, inStock: false }),
      },
      [removedId]: { kind: 'not_found' },
      [errorId]: { kind: 'error', message: 'Database timeout' },
    });

    expect(reconciled.find((l) => l.productId === okId)?.status).toBe('ok');
    expect(reconciled.find((l) => l.productId === priceChangedId)).toMatchObject({
      status: 'price_changed',
      snapshotPriceMinor: 10000,
      livePriceMinor: 12000,
      lineTotalMinor: 36000,
    });
    expect(reconciled.find((l) => l.productId === outOfStockId)?.status).toBe('out_of_stock');
    expect(reconciled.find((l) => l.productId === removedId)?.status).toBe('removed');
    expect(reconciled.find((l) => l.productId === errorId)).toMatchObject({
      status: 'lookup_failed',
      lineTotalMinor: 30000,
    });

    // Transient error lines remain active (not deleted) until retried; unavailable lines block checkout
    const summary = computeCartPricingSummary(reconciled, {
      kind: 'configured',
      settings: makeStoreSettings(),
    });
    // Active subtotal: 2*10000 (20000) + 3*12000 (36000) + 2*15000 (30000) = 86000
    expect(summary.subtotalMinor).toBe(86000);
    expect(summary.qualifiesForFreeDelivery).toBe(true);
    expect(summary.deliveryFeeMinor).toBe(0);
    expect(summary.taxMinor).toBe(0);
    expect(summary.estimatedTotalMinor).toBe(86000);
    expect(summary.unavailableLineCount).toBe(2);
    expect(summary.unverifiedLineCount).toBe(1);
    expect(summary.hasBlockingIssues).toBe(true);
  });

  it('keeps delivery fee & total null when API-022 store settings are unconfigured or unavailable', () => {
    const id1 = makeObjectId(21);
    const liveProduct = makePublicProduct(id1, { priceMinor: 19900 });
    const items: CartLineItem[] = [
      { productId: id1, quantity: 1, snapshot: toCartDisplaySnapshot(liveProduct) },
    ];
    const reconciled = reconcileCartWithLiveCatalog(items, {
      [id1]: { kind: 'ok', product: liveProduct },
    });

    const unconfiguredSummary = computeCartPricingSummary(reconciled, {
      kind: 'unconfigured',
      message: 'Store settings not configured.',
    });
    expect(unconfiguredSummary.subtotalMinor).toBe(19900);
    expect(unconfiguredSummary.deliveryFeeMinor).toBeNull();
    expect(unconfiguredSummary.estimatedTotalMinor).toBeNull();
    expect(unconfiguredSummary.taxMinor).toBe(0);
    expect(unconfiguredSummary.hasBlockingIssues).toBe(false);

    const unavailableSummary = computeCartPricingSummary(reconciled, {
      kind: 'unavailable',
      message: 'DB offline',
    });
    expect(unavailableSummary.deliveryFeeMinor).toBeNull();
    expect(unavailableSummary.estimatedTotalMinor).toBeNull();
  });

  it('sanitizes returnTo paths and prevents open-redirect payloads', () => {
    expect(sanitizeClientReturnTo('/checkout', '/')).toBe('/checkout');
    expect(sanitizeClientReturnTo('/products?category=produce', '/')).toBe(
      '/products?category=produce',
    );
    expect(sanitizeClientReturnTo('https://evil.example/phish', '/')).toBe('/');
    expect(sanitizeClientReturnTo('//evil.example/phish', '/')).toBe('/');
    expect(sanitizeClientReturnTo('/\\evil.example', '/')).toBe('/');
    expect(sanitizeClientReturnTo('/checkout\r\nSet-Cookie: evil=1', '/')).toBe('/');
  });
});
