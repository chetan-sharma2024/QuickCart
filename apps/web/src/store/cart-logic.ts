import {
  ObjectIdSchema,
  PROPOSED_CART_MAX_DISTINCT_LINES,
  PROPOSED_CART_MAX_UNITS_PER_LINE,
  type CartItemDisplaySnapshot,
  type CartLineItem,
  type PublicProductDto,
  type PublicStoreSettings,
} from '@quickcart/contracts';

export interface CartOperationResult {
  items: CartLineItem[];
  changed: boolean;
  notice?: {
    kind: 'info' | 'warning' | 'error';
    message: string;
  };
}

export interface GuestMergeLinePreview {
  productId: string;
  name: string;
  unit: string;
  priceMinor: number | null;
  currency: string;
  imageUrl?: string;
  guestQuantity: number;
  customerQuantity: number;
  combinedUncappedQuantity: number;
  proposedQuantity: number;
  isDuplicate: boolean;
  exceedsUnitCap: boolean;
  droppedForLineCap: boolean;
}

export interface GuestMergePlan {
  userId: string;
  guestFingerprint: string;
  lines: GuestMergeLinePreview[];
  mergedItems: CartLineItem[];
  guestOnlyReplacementItems: CartLineItem[];
  duplicateCount: number;
  cappedUnitCount: number;
  droppedLineCount: number;
  hasConflicts: boolean;
  guestTotalUnits: number;
  customerTotalUnits: number;
  mergedTotalUnits: number;
}

export type CartProductHealthStatus =
  'checking' | 'ok' | 'price_changed' | 'out_of_stock' | 'removed' | 'lookup_failed';

export interface ReconciledCartLine {
  productId: string;
  quantity: number;
  status: CartProductHealthStatus;
  name: string;
  unit: string;
  sku?: string;
  categoryName?: string;
  categorySlug?: string;
  imageUrl?: string;
  snapshotPriceMinor: number | null;
  livePriceMinor: number | null;
  effectiveUnitPriceMinor: number | null;
  originalUnitPriceMinor?: number | null;
  discountBadge?: string | null;
  lineTotalMinor: number | null;
  currency: string;
  liveProduct: PublicProductDto | null;
  statusMessage?: string;
}

export type CartSettingsSnapshotState =
  | { kind: 'loading' }
  | { kind: 'configured'; settings: PublicStoreSettings }
  | { kind: 'unconfigured'; message: string }
  | { kind: 'unavailable'; message: string };

export interface CartPricingSummary {
  currency: string;
  timeZone: string;
  activeLineCount: number;
  totalActiveUnits: number;
  unavailableLineCount: number;
  priceChangedLineCount: number;
  unverifiedLineCount: number;
  subtotalMinor: number;
  deliveryFeeMinor: number | null;
  taxMinor: number;
  estimatedTotalMinor: number | null;
  minimumSubtotalMinor: number | null;
  freeDeliveryThresholdMinor: number | null;
  meetsMinimumSubtotal: boolean | null;
  qualifiesForFreeDelivery: boolean | null;
  amountToMinimumMinor: number | null;
  amountToFreeDeliveryMinor: number | null;
  isAcceptingOrders: boolean | null;
  closedReason?: string;
  hasBlockingIssues: boolean;
}

export function addSafeClientMinor(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum) || sum < 0) {
    throw new RangeError('Integer minor unit addition overflow');
  }
  return sum;
}

export function multiplySafeClientMinor(unitPriceMinor: number, quantity: number): number {
  if (!Number.isSafeInteger(unitPriceMinor) || unitPriceMinor < 0) {
    throw new RangeError('Unit price must be a non-negative safe integer');
  }
  if (!Number.isSafeInteger(quantity) || quantity < 0) {
    throw new RangeError('Quantity must be a non-negative safe integer');
  }
  const product = unitPriceMinor * quantity;
  if (!Number.isSafeInteger(product) || product < 0) {
    throw new RangeError('Line item total overflow');
  }
  return product;
}

export function computeTotalCartUnits(items: readonly CartLineItem[]): number {
  let total = 0;
  for (const item of items) {
    total += item.quantity;
  }
  return total;
}

export function computeGuestCartFingerprint(items: readonly CartLineItem[]): string {
  if (items.length === 0) {
    return 'empty';
  }
  return [...items]
    .sort((a, b) => a.productId.localeCompare(b.productId))
    .map((item) => `${item.productId}:${item.quantity}`)
    .join('|');
}

export function parseWholeUnitQuantityInput(
  raw: string | number,
): { ok: true; quantity: number } | { ok: false; message: string } {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isInteger(raw)) {
      return { ok: false, message: 'Enter a whole number quantity (e.g. 1, 2, 3).' };
    }
    if (raw < 0) {
      return { ok: false, message: 'Quantity cannot be negative.' };
    }
    if (raw > PROPOSED_CART_MAX_UNITS_PER_LINE) {
      return {
        ok: false,
        message: `Maximum ${PROPOSED_CART_MAX_UNITS_PER_LINE} units allowed per item.`,
      };
    }
    return { ok: true, quantity: raw };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, message: 'Enter a whole unit quantity.' };
  }
  if (!/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      message: 'Quantities must be whole units only (no decimals or fractions).',
    };
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed)) {
    return { ok: false, message: 'Quantity is out of valid range.' };
  }
  if (parsed > PROPOSED_CART_MAX_UNITS_PER_LINE) {
    return {
      ok: false,
      message: `Maximum ${PROPOSED_CART_MAX_UNITS_PER_LINE} units allowed per item.`,
    };
  }
  return { ok: true, quantity: parsed };
}

export function toCartDisplaySnapshot(product: PublicProductDto): CartItemDisplaySnapshot {
  return {
    name: product.name,
    unit: product.unit,
    priceMinor: product.effectivePriceMinor ?? product.priceMinor,
    currency: product.currency,
    sku: product.sku,
    categoryName: product.categoryName,
    categorySlug: product.categorySlug,
    imageUrl: product.imageUrl,
  };
}

export function applyAddOrIncrementItem(
  items: readonly CartLineItem[],
  input: {
    productId: string;
    delta?: number;
    snapshot?: CartItemDisplaySnapshot;
  },
): CartOperationResult {
  const parsedId = ObjectIdSchema.safeParse(input.productId);
  if (!parsedId.success) {
    return {
      items: [...items],
      changed: false,
      notice: { kind: 'error', message: 'Invalid grocery item identifier.' },
    };
  }

  const delta = input.delta ?? 1;
  if (!Number.isSafeInteger(delta) || delta < 1 || delta > PROPOSED_CART_MAX_UNITS_PER_LINE) {
    return {
      items: [...items],
      changed: false,
      notice: {
        kind: 'error',
        message: `Add quantity must be a whole integer between 1 and ${PROPOSED_CART_MAX_UNITS_PER_LINE}.`,
      },
    };
  }

  const existingIndex = items.findIndex((item) => item.productId === parsedId.data);
  if (existingIndex === -1) {
    if (items.length >= PROPOSED_CART_MAX_DISTINCT_LINES) {
      return {
        items: [...items],
        changed: false,
        notice: {
          kind: 'warning',
          message: `Cart limit reached (${PROPOSED_CART_MAX_DISTINCT_LINES} distinct items maximum). Remove an item before adding another.`,
        },
      };
    }

    const nextItem: CartLineItem = {
      productId: parsedId.data,
      quantity: delta,
      ...(input.snapshot ? { snapshot: input.snapshot } : {}),
    };

    return {
      items: [...items, nextItem],
      changed: true,
    };
  }

  const current = items[existingIndex];
  if (!current) {
    return { items: [...items], changed: false };
  }

  if (current.quantity >= PROPOSED_CART_MAX_UNITS_PER_LINE) {
    return {
      items: [...items],
      changed: false,
      notice: {
        kind: 'warning',
        message: `Maximum ${PROPOSED_CART_MAX_UNITS_PER_LINE} units per grocery item reached.`,
      },
    };
  }

  const uncappedNext = current.quantity + delta;
  const clampedNext = Math.min(PROPOSED_CART_MAX_UNITS_PER_LINE, uncappedNext);
  const nextSnapshot = input.snapshot ?? current.snapshot;

  const updatedItems = items.map((item, idx) =>
    idx === existingIndex
      ? {
          productId: item.productId,
          quantity: clampedNext,
          ...(nextSnapshot ? { snapshot: nextSnapshot } : {}),
        }
      : item,
  );

  return {
    items: updatedItems,
    changed: true,
    ...(uncappedNext > PROPOSED_CART_MAX_UNITS_PER_LINE
      ? {
          notice: {
            kind: 'warning',
            message: `Quantity capped at ${PROPOSED_CART_MAX_UNITS_PER_LINE} units per item.`,
          },
        }
      : {}),
  };
}

export function applyDecrementItem(
  items: readonly CartLineItem[],
  productId: string,
): CartOperationResult {
  const parsedId = ObjectIdSchema.safeParse(productId);
  if (!parsedId.success) {
    return { items: [...items], changed: false };
  }

  const existingIndex = items.findIndex((item) => item.productId === parsedId.data);
  if (existingIndex === -1) {
    return { items: [...items], changed: false };
  }

  const current = items[existingIndex];
  if (!current) {
    return { items: [...items], changed: false };
  }

  if (current.quantity <= 1) {
    return {
      items: items.filter((item) => item.productId !== parsedId.data),
      changed: true,
    };
  }

  return {
    items: items.map((item, idx) =>
      idx === existingIndex ? { ...item, quantity: item.quantity - 1 } : item,
    ),
    changed: true,
  };
}

export function applySetItemQuantity(
  items: readonly CartLineItem[],
  productId: string,
  rawQuantity: number,
  snapshot?: CartItemDisplaySnapshot,
): CartOperationResult {
  const parsedId = ObjectIdSchema.safeParse(productId);
  if (!parsedId.success) {
    return {
      items: [...items],
      changed: false,
      notice: { kind: 'error', message: 'Invalid grocery item identifier.' },
    };
  }

  if (!Number.isFinite(rawQuantity) || !Number.isInteger(rawQuantity)) {
    return {
      items: [...items],
      changed: false,
      notice: {
        kind: 'error',
        message: 'Quantities must be whole unit integers.',
      },
    };
  }

  if (rawQuantity <= 0) {
    const exists = items.some((item) => item.productId === parsedId.data);
    return {
      items: items.filter((item) => item.productId !== parsedId.data),
      changed: exists,
    };
  }

  if (rawQuantity > PROPOSED_CART_MAX_UNITS_PER_LINE) {
    return {
      items: [...items],
      changed: false,
      notice: {
        kind: 'warning',
        message: `Maximum ${PROPOSED_CART_MAX_UNITS_PER_LINE} units allowed per item.`,
      },
    };
  }

  const existingIndex = items.findIndex((item) => item.productId === parsedId.data);
  if (existingIndex === -1) {
    if (items.length >= PROPOSED_CART_MAX_DISTINCT_LINES) {
      return {
        items: [...items],
        changed: false,
        notice: {
          kind: 'warning',
          message: `Cart limit reached (${PROPOSED_CART_MAX_DISTINCT_LINES} distinct items maximum).`,
        },
      };
    }

    return {
      items: [
        ...items,
        {
          productId: parsedId.data,
          quantity: rawQuantity,
          ...(snapshot ? { snapshot } : {}),
        },
      ],
      changed: true,
    };
  }

  const current = items[existingIndex];
  if (!current) {
    return { items: [...items], changed: false };
  }

  const nextSnapshot = snapshot ?? current.snapshot;
  const unchanged = current.quantity === rawQuantity && snapshot === undefined;
  return {
    items: items.map((item, idx) =>
      idx === existingIndex
        ? {
            productId: item.productId,
            quantity: rawQuantity,
            ...(nextSnapshot ? { snapshot: nextSnapshot } : {}),
          }
        : item,
    ),
    changed: !unchanged,
  };
}

export function applyRemoveItem(
  items: readonly CartLineItem[],
  productId: string,
): CartOperationResult {
  const next = items.filter((item) => item.productId !== productId);
  return {
    items: next,
    changed: next.length !== items.length,
  };
}

/**
 * Removes only the purchased `{ productId, quantity }` quantities after an order is
 * confirmed (`201` or idempotent `200` replay), leaving any newly added items or extra
 * quantities added after quote acceptance untouched.
 */
export function applySubtractPurchasedItems(
  items: readonly CartLineItem[],
  purchasedItems: ReadonlyArray<{ productId: string; quantity: number }>,
): CartOperationResult {
  if (purchasedItems.length === 0 || items.length === 0) {
    return { items: [...items], changed: false };
  }

  const purchasedByProductId = new Map<string, number>();
  for (const purchased of purchasedItems) {
    if (!Number.isSafeInteger(purchased.quantity) || purchased.quantity <= 0) {
      continue;
    }
    purchasedByProductId.set(
      purchased.productId,
      (purchasedByProductId.get(purchased.productId) ?? 0) + purchased.quantity,
    );
  }

  let changed = false;
  const next: CartLineItem[] = [];

  for (const item of items) {
    const deductQty = purchasedByProductId.get(item.productId) ?? 0;
    if (deductQty <= 0) {
      next.push(item);
      continue;
    }
    changed = true;
    const remaining = item.quantity - deductQty;
    if (remaining > 0) {
      next.push({
        ...item,
        quantity: remaining,
      });
    }
  }

  return {
    items: next,
    changed,
  };
}

export function applyRefreshSnapshots(
  items: readonly CartLineItem[],
  snapshotsByProductId: Readonly<Record<string, CartItemDisplaySnapshot>>,
): CartLineItem[] {
  let updated = false;
  const next = items.map((item) => {
    const freshSnapshot = snapshotsByProductId[item.productId];
    if (!freshSnapshot) {
      return item;
    }
    updated = true;
    return {
      ...item,
      snapshot: freshSnapshot,
    };
  });
  return updated ? next : [...items];
}

/**
 * Pure deterministic guest-to-customer merge plan builder.
 * Never mutates either input array. Surfaces duplicate lines, per-line unit cap clamps (99),
 * and distinct-line cap drops (50) explicitly for user confirmation.
 */
export function computeGuestMergePlan(options: {
  userId: string;
  guestItems: readonly CartLineItem[];
  customerItems: readonly CartLineItem[];
}): GuestMergePlan {
  const customerMap = new Map<string, CartLineItem>();
  for (const item of options.customerItems) {
    customerMap.set(item.productId, item);
  }

  const guestMap = new Map<string, CartLineItem>();
  for (const item of options.guestItems) {
    guestMap.set(item.productId, item);
  }

  const orderedIds: string[] = [];
  const seenIds = new Set<string>();

  for (const item of options.customerItems) {
    if (!seenIds.has(item.productId)) {
      seenIds.add(item.productId);
      orderedIds.push(item.productId);
    }
  }
  for (const item of options.guestItems) {
    if (!seenIds.has(item.productId)) {
      seenIds.add(item.productId);
      orderedIds.push(item.productId);
    }
  }

  const lines: GuestMergeLinePreview[] = [];
  const mergedItems: CartLineItem[] = [];
  let duplicateCount = 0;
  let cappedUnitCount = 0;
  let droppedLineCount = 0;

  for (const productId of orderedIds) {
    const customerItem = customerMap.get(productId);
    const guestItem = guestMap.get(productId);
    const customerQuantity = customerItem?.quantity ?? 0;
    const guestQuantity = guestItem?.quantity ?? 0;
    const isDuplicate = customerQuantity > 0 && guestQuantity > 0;
    if (isDuplicate) {
      duplicateCount += 1;
    }

    const bestSnapshot = guestItem?.snapshot ?? customerItem?.snapshot;
    const combinedUncappedQuantity = customerQuantity + guestQuantity;

    const canFitInMerged =
      customerItem !== undefined || mergedItems.length < PROPOSED_CART_MAX_DISTINCT_LINES;

    if (!canFitInMerged) {
      droppedLineCount += 1;
      lines.push({
        productId,
        name: bestSnapshot?.name ?? `Item ${productId.slice(-6)}`,
        unit: bestSnapshot?.unit ?? 'pack',
        priceMinor: bestSnapshot?.priceMinor ?? null,
        currency: bestSnapshot?.currency ?? 'INR',
        ...(bestSnapshot?.imageUrl ? { imageUrl: bestSnapshot.imageUrl } : {}),
        guestQuantity,
        customerQuantity,
        combinedUncappedQuantity,
        proposedQuantity: 0,
        isDuplicate: false,
        exceedsUnitCap: false,
        droppedForLineCap: true,
      });
      continue;
    }

    const exceedsUnitCap = combinedUncappedQuantity > PROPOSED_CART_MAX_UNITS_PER_LINE;
    if (exceedsUnitCap) {
      cappedUnitCount += 1;
    }
    const proposedQuantity = Math.min(PROPOSED_CART_MAX_UNITS_PER_LINE, combinedUncappedQuantity);

    if (proposedQuantity > 0) {
      mergedItems.push({
        productId,
        quantity: proposedQuantity,
        ...(bestSnapshot ? { snapshot: bestSnapshot } : {}),
      });
    }

    lines.push({
      productId,
      name: bestSnapshot?.name ?? `Item ${productId.slice(-6)}`,
      unit: bestSnapshot?.unit ?? 'pack',
      priceMinor: bestSnapshot?.priceMinor ?? null,
      currency: bestSnapshot?.currency ?? 'INR',
      ...(bestSnapshot?.imageUrl ? { imageUrl: bestSnapshot.imageUrl } : {}),
      guestQuantity,
      customerQuantity,
      combinedUncappedQuantity,
      proposedQuantity,
      isDuplicate,
      exceedsUnitCap,
      droppedForLineCap: false,
    });
  }

  return {
    userId: options.userId,
    guestFingerprint: computeGuestCartFingerprint(options.guestItems),
    lines,
    mergedItems,
    guestOnlyReplacementItems: [...options.guestItems].slice(0, PROPOSED_CART_MAX_DISTINCT_LINES),
    duplicateCount,
    cappedUnitCount,
    droppedLineCount,
    hasConflicts: cappedUnitCount > 0 || droppedLineCount > 0,
    guestTotalUnits: computeTotalCartUnits(options.guestItems),
    customerTotalUnits: computeTotalCartUnits(options.customerItems),
    mergedTotalUnits: computeTotalCartUnits(mergedItems),
  };
}

export type LiveProductLookupOutcome =
  | { kind: 'ok'; product: PublicProductDto }
  | { kind: 'not_found' }
  | { kind: 'error'; message: string };

export function reconcileCartWithLiveCatalog(
  items: readonly CartLineItem[],
  outcomesByProductId: Readonly<Record<string, LiveProductLookupOutcome | undefined>>,
  fallbackCurrency = 'INR',
): ReconciledCartLine[] {
  return items.map((item) => {
    const snapshot = item.snapshot;
    const outcome = outcomesByProductId[item.productId];
    const currency = snapshot?.currency ?? fallbackCurrency;
    const snapshotPriceMinor = snapshot?.priceMinor ?? null;

    if (!outcome) {
      const effectivePrice = snapshotPriceMinor;
      return {
        productId: item.productId,
        quantity: item.quantity,
        status: 'checking',
        name: snapshot?.name ?? `Grocery item ${item.productId.slice(-6)}`,
        unit: snapshot?.unit ?? 'pack',
        ...(snapshot?.sku ? { sku: snapshot.sku } : {}),
        ...(snapshot?.categoryName ? { categoryName: snapshot.categoryName } : {}),
        ...(snapshot?.categorySlug ? { categorySlug: snapshot.categorySlug } : {}),
        ...(snapshot?.imageUrl ? { imageUrl: snapshot.imageUrl } : {}),
        snapshotPriceMinor,
        livePriceMinor: null,
        effectiveUnitPriceMinor: effectivePrice,
        lineTotalMinor:
          effectivePrice !== null ? multiplySafeClientMinor(effectivePrice, item.quantity) : null,
        currency,
        liveProduct: null,
        statusMessage: 'Checking live product price and availability...',
      };
    }

    if (outcome.kind === 'error') {
      const effectivePrice = snapshotPriceMinor;
      return {
        productId: item.productId,
        quantity: item.quantity,
        status: 'lookup_failed',
        name: snapshot?.name ?? `Grocery item ${item.productId.slice(-6)}`,
        unit: snapshot?.unit ?? 'pack',
        ...(snapshot?.sku ? { sku: snapshot.sku } : {}),
        ...(snapshot?.categoryName ? { categoryName: snapshot.categoryName } : {}),
        ...(snapshot?.categorySlug ? { categorySlug: snapshot.categorySlug } : {}),
        ...(snapshot?.imageUrl ? { imageUrl: snapshot.imageUrl } : {}),
        snapshotPriceMinor,
        livePriceMinor: null,
        effectiveUnitPriceMinor: effectivePrice,
        lineTotalMinor:
          effectivePrice !== null ? multiplySafeClientMinor(effectivePrice, item.quantity) : null,
        currency,
        liveProduct: null,
        statusMessage:
          'Unable to verify live price right now due to a connection error. Retry before checkout.',
      };
    }

    if (outcome.kind === 'not_found') {
      return {
        productId: item.productId,
        quantity: item.quantity,
        status: 'removed',
        name: snapshot?.name ?? `Unavailable item ${item.productId.slice(-6)}`,
        unit: snapshot?.unit ?? 'pack',
        ...(snapshot?.sku ? { sku: snapshot.sku } : {}),
        ...(snapshot?.categoryName ? { categoryName: snapshot.categoryName } : {}),
        ...(snapshot?.categorySlug ? { categorySlug: snapshot.categorySlug } : {}),
        ...(snapshot?.imageUrl ? { imageUrl: snapshot.imageUrl } : {}),
        snapshotPriceMinor,
        livePriceMinor: null,
        effectiveUnitPriceMinor: null,
        lineTotalMinor: null,
        currency,
        liveProduct: null,
        statusMessage:
          'This item is no longer active or available for sale. Remove it to continue.',
      };
    }

    const liveProduct = outcome.product;
    const livePrice = liveProduct.effectivePriceMinor ?? liveProduct.priceMinor;
    const hasOffer = livePrice < liveProduct.priceMinor;
    const lineTotal = multiplySafeClientMinor(livePrice, item.quantity);

    if (!liveProduct.inStock) {
      return {
        productId: item.productId,
        quantity: item.quantity,
        status: 'out_of_stock',
        name: liveProduct.name,
        unit: liveProduct.unit,
        sku: liveProduct.sku,
        categoryName: liveProduct.categoryName,
        categorySlug: liveProduct.categorySlug,
        imageUrl: liveProduct.imageUrl,
        snapshotPriceMinor,
        livePriceMinor: livePrice,
        effectiveUnitPriceMinor: livePrice,
        originalUnitPriceMinor: hasOffer ? liveProduct.priceMinor : null,
        discountBadge: hasOffer ? (liveProduct.discountBadge ?? null) : null,
        lineTotalMinor: lineTotal,
        currency: liveProduct.currency,
        liveProduct,
        statusMessage: 'Currently out of stock. Remove this item or check back later.',
      };
    }

    const priceChanged = snapshotPriceMinor !== null && snapshotPriceMinor !== livePrice;

    return {
      productId: item.productId,
      quantity: item.quantity,
      status: priceChanged ? 'price_changed' : 'ok',
      name: liveProduct.name,
      unit: liveProduct.unit,
      sku: liveProduct.sku,
      categoryName: liveProduct.categoryName,
      categorySlug: liveProduct.categorySlug,
      imageUrl: liveProduct.imageUrl,
      snapshotPriceMinor,
      livePriceMinor: livePrice,
      effectiveUnitPriceMinor: livePrice,
      originalUnitPriceMinor: hasOffer ? liveProduct.priceMinor : null,
      discountBadge: hasOffer ? (liveProduct.discountBadge ?? null) : null,
      lineTotalMinor: lineTotal,
      currency: liveProduct.currency,
      liveProduct,
      ...(priceChanged
        ? {
            statusMessage: 'Price updated since this item was added to your cart.',
          }
        : {}),
    };
  });
}

export function computeCartPricingSummary(
  reconciledLines: readonly ReconciledCartLine[],
  settingsState: CartSettingsSnapshotState,
): CartPricingSummary {
  const configuredSettings = settingsState.kind === 'configured' ? settingsState.settings : null;
  const currency =
    configuredSettings?.currency ??
    reconciledLines.find((line) => line.currency)?.currency ??
    'INR';
  const timeZone = configuredSettings?.timeZone ?? 'Asia/Kolkata';

  let activeLineCount = 0;
  let totalActiveUnits = 0;
  let unavailableLineCount = 0;
  let priceChangedLineCount = 0;
  let unverifiedLineCount = 0;
  let subtotalMinor = 0;
  let missingAnyPrice = false;

  for (const line of reconciledLines) {
    if (line.status === 'removed' || line.status === 'out_of_stock') {
      unavailableLineCount += 1;
      continue;
    }

    if (line.status === 'price_changed') {
      priceChangedLineCount += 1;
    } else if (line.status === 'lookup_failed') {
      unverifiedLineCount += 1;
    }

    activeLineCount += 1;
    totalActiveUnits += line.quantity;

    if (line.lineTotalMinor === null) {
      missingAnyPrice = true;
    } else {
      subtotalMinor = addSafeClientMinor(subtotalMinor, line.lineTotalMinor);
    }
  }

  const taxMinor = 0; // Stage 00 D-02: never assume an unapproved tax rate.

  if (!configuredSettings || missingAnyPrice) {
    return {
      currency,
      timeZone,
      activeLineCount,
      totalActiveUnits,
      unavailableLineCount,
      priceChangedLineCount,
      unverifiedLineCount,
      subtotalMinor,
      deliveryFeeMinor: null,
      taxMinor,
      estimatedTotalMinor: null,
      minimumSubtotalMinor: configuredSettings?.minimumSubtotalMinor ?? null,
      freeDeliveryThresholdMinor: configuredSettings?.freeDeliveryThresholdMinor ?? null,
      meetsMinimumSubtotal: configuredSettings
        ? subtotalMinor >= configuredSettings.minimumSubtotalMinor
        : null,
      qualifiesForFreeDelivery: null,
      amountToMinimumMinor: configuredSettings
        ? Math.max(0, configuredSettings.minimumSubtotalMinor - subtotalMinor)
        : null,
      amountToFreeDeliveryMinor: null,
      isAcceptingOrders: configuredSettings ? configuredSettings.isAcceptingOrders : null,
      ...(configuredSettings?.closedReason
        ? { closedReason: configuredSettings.closedReason }
        : {}),
      hasBlockingIssues: unavailableLineCount > 0 || activeLineCount === 0,
    };
  }

  const qualifiesForFreeDelivery = subtotalMinor >= configuredSettings.freeDeliveryThresholdMinor;
  const deliveryFeeMinor =
    subtotalMinor === 0 ? 0 : qualifiesForFreeDelivery ? 0 : configuredSettings.deliveryFeeMinor;
  const estimatedTotalMinor = addSafeClientMinor(
    addSafeClientMinor(subtotalMinor, deliveryFeeMinor),
    taxMinor,
  );
  const meetsMinimumSubtotal = subtotalMinor >= configuredSettings.minimumSubtotalMinor;

  return {
    currency,
    timeZone,
    activeLineCount,
    totalActiveUnits,
    unavailableLineCount,
    priceChangedLineCount,
    unverifiedLineCount,
    subtotalMinor,
    deliveryFeeMinor,
    taxMinor,
    estimatedTotalMinor,
    minimumSubtotalMinor: configuredSettings.minimumSubtotalMinor,
    freeDeliveryThresholdMinor: configuredSettings.freeDeliveryThresholdMinor,
    meetsMinimumSubtotal,
    qualifiesForFreeDelivery: subtotalMinor > 0 ? qualifiesForFreeDelivery : false,
    amountToMinimumMinor: Math.max(0, configuredSettings.minimumSubtotalMinor - subtotalMinor),
    amountToFreeDeliveryMinor:
      subtotalMinor > 0 && !qualifiesForFreeDelivery
        ? Math.max(0, configuredSettings.freeDeliveryThresholdMinor - subtotalMinor)
        : 0,
    isAcceptingOrders: configuredSettings.isAcceptingOrders,
    ...(configuredSettings.closedReason ? { closedReason: configuredSettings.closedReason } : {}),
    hasBlockingIssues: unavailableLineCount > 0 || activeLineCount === 0,
  };
}

export interface CartNotice {
  kind: 'info' | 'warning' | 'error';
  message: string;
}

export interface CartMergePromptState {
  open: boolean;
  dismissed: boolean;
  userId: string;
  plan: GuestMergePlan;
}

export interface CartSliceState {
  hydrated: boolean;
  activeNamespace: 'guest' | `user:${string}` | null;
  activeUserId: string | null;
  items: CartLineItem[];
  storageStatus: 'ok' | 'corrupted_reset' | 'memory_fallback';
  notice: CartNotice | null;
  mergePrompt: CartMergePromptState | null;
}

export const INITIAL_CART_SLICE_STATE: CartSliceState = {
  hydrated: false,
  activeNamespace: null,
  activeUserId: null,
  items: [],
  storageStatus: 'ok',
  notice: null,
  mergePrompt: null,
};

export function applyHydrateNamespaceCart(
  state: CartSliceState,
  payload: {
    namespace: 'guest' | `user:${string}`;
    userId: string | null;
    items: CartLineItem[];
    storageStatus: 'ok' | 'corrupted_reset' | 'memory_fallback';
    pendingMergePlan: GuestMergePlan | null;
    openMergeDialog: boolean;
  },
): CartSliceState {
  let mergePrompt: CartMergePromptState | null = null;
  if (payload.pendingMergePlan && payload.pendingMergePlan.guestTotalUnits > 0) {
    const samePlanDismissed =
      state.mergePrompt !== null &&
      state.mergePrompt.userId === payload.pendingMergePlan.userId &&
      state.mergePrompt.plan.guestFingerprint === payload.pendingMergePlan.guestFingerprint &&
      state.mergePrompt.dismissed;

    mergePrompt = {
      open: samePlanDismissed ? false : payload.openMergeDialog,
      dismissed: Boolean(samePlanDismissed),
      userId: payload.pendingMergePlan.userId,
      plan: payload.pendingMergePlan,
    };
  }

  const sameNamespaceRehydrate = state.hydrated && state.activeNamespace === payload.namespace;

  return {
    hydrated: true,
    activeNamespace: payload.namespace,
    activeUserId: payload.userId,
    items: [...payload.items],
    storageStatus:
      payload.storageStatus === 'ok' &&
      sameNamespaceRehydrate &&
      state.storageStatus === 'corrupted_reset'
        ? 'corrupted_reset'
        : payload.storageStatus,
    notice:
      payload.storageStatus === 'corrupted_reset'
        ? {
            kind: 'warning',
            message:
              'Previously saved cart data could not be verified and was safely reset to an empty cart.',
          }
        : sameNamespaceRehydrate
          ? state.notice
          : null,
    mergePrompt,
  };
}

export function applyConfirmMergeState(
  state: CartSliceState,
  mode: 'combine' | 'replace_with_guest',
): CartSliceState {
  if (!state.mergePrompt) {
    return state;
  }
  const nextItems =
    mode === 'replace_with_guest'
      ? state.mergePrompt.plan.guestOnlyReplacementItems
      : state.mergePrompt.plan.mergedItems;
  return {
    ...state,
    items: [...nextItems],
    mergePrompt: null,
    notice: {
      kind: 'info',
      message:
        mode === 'replace_with_guest'
          ? 'Your cart was updated to use your guest items.'
          : 'Guest cart items have been merged into your account cart.',
    },
  };
}

export function applyDismissMergePromptState(state: CartSliceState): CartSliceState {
  if (!state.mergePrompt) {
    return state;
  }
  return {
    ...state,
    mergePrompt: {
      ...state.mergePrompt,
      open: false,
      dismissed: true,
    },
  };
}

export function applyReopenMergePromptState(state: CartSliceState): CartSliceState {
  if (!state.mergePrompt) {
    return state;
  }
  return {
    ...state,
    mergePrompt: {
      ...state.mergePrompt,
      open: true,
      dismissed: false,
    },
  };
}

export function applyClearDiscardGuestMergeState(state: CartSliceState): CartSliceState {
  return {
    ...state,
    mergePrompt: null,
    notice: {
      kind: 'info',
      message: 'Guest cart items were discarded. Your saved account cart remains unchanged.',
    },
  };
}
