import { z } from 'zod';
import { CurrencyCodeSchema } from './persistence.js';
import {
  IsoDateSchema,
  ObjectIdSchema,
  PositiveMinorUnitsSchema,
  SlugSchema,
  trimmedStringSchema,
} from './primitives.js';
import { HttpsUrlSchema } from './catalog.js';

/**
 * Proposed baseline cart limits per Stage 00 decision register (`D-05 / BR-06`).
 * Pending owner sign-off; separated cleanly so future store settings can override.
 */
export const PROPOSED_CART_MAX_DISTINCT_LINES = 50;
export const PROPOSED_CART_MAX_UNITS_PER_LINE = 99;
export const CART_STORAGE_SCHEMA_VERSION = 1 as const;
export const CART_STORAGE_KEY_PREFIX = 'quickcart:cart:v1';

/**
 * Strict non-sensitive display metadata optionally cached with a cart line item for
 * instant local rendering prior to live `/api/products/:id` reconciliation.
 * Explicitly excludes stock counts, user/account credentials, OTPs, addresses, payments,
 * or socket tokens.
 */
export const CartItemDisplaySnapshotSchema = z.strictObject({
  name: trimmedStringSchema(2, 120, 'Product name'),
  unit: trimmedStringSchema(1, 30, 'Pack unit'),
  priceMinor: PositiveMinorUnitsSchema,
  currency: CurrencyCodeSchema,
  sku: trimmedStringSchema(1, 64, 'SKU').optional(),
  categoryName: trimmedStringSchema(2, 80, 'Category name').optional(),
  categorySlug: SlugSchema.optional(),
  imageUrl: HttpsUrlSchema.optional(),
});
export type CartItemDisplaySnapshot = z.infer<typeof CartItemDisplaySnapshotSchema>;

export const CartQuantitySchema = z
  .number()
  .int('Quantity must be a whole unit integer')
  .min(1, 'Quantity must be at least 1')
  .max(
    PROPOSED_CART_MAX_UNITS_PER_LINE,
    `Maximum ${PROPOSED_CART_MAX_UNITS_PER_LINE} units per grocery item`,
  )
  .refine(Number.isSafeInteger, 'Quantity must be a safe integer');

export const CartLineItemSchema = z.strictObject({
  productId: ObjectIdSchema,
  quantity: CartQuantitySchema,
  snapshot: CartItemDisplaySnapshotSchema.optional(),
});
export type CartLineItem = z.infer<typeof CartLineItemSchema>;

export const PersistedCartPayloadSchema = z
  .strictObject({
    version: z.literal(CART_STORAGE_SCHEMA_VERSION),
    items: z
      .array(CartLineItemSchema)
      .max(
        PROPOSED_CART_MAX_DISTINCT_LINES,
        `Cart cannot contain more than ${PROPOSED_CART_MAX_DISTINCT_LINES} distinct items`,
      ),
    updatedAt: IsoDateSchema,
  })
  .refine((payload) => {
    const ids = new Set(payload.items.map((item) => item.productId));
    return ids.size === payload.items.length;
  }, 'Cart items must not contain duplicate productId entries');
export type PersistedCartPayload = z.infer<typeof PersistedCartPayloadSchema>;

export const CartMergeReceiptSchema = z.strictObject({
  guestFingerprint: trimmedStringSchema(1, 256, 'Guest cart fingerprint'),
  mergedAt: IsoDateSchema,
});
export type CartMergeReceipt = z.infer<typeof CartMergeReceiptSchema>;

export type CartNamespace = 'guest' | `user:${string}`;

export function resolveCartNamespace(userId: string | null | undefined): CartNamespace {
  if (typeof userId === 'string') {
    const parsed = ObjectIdSchema.safeParse(userId);
    if (parsed.success) {
      return `user:${parsed.data}`;
    }
  }
  return 'guest';
}

export function buildCartStorageKey(namespace: CartNamespace): string {
  return `${CART_STORAGE_KEY_PREFIX}:${namespace}`;
}

export function buildCartMergeReceiptKey(userId: string): string | null {
  const parsed = ObjectIdSchema.safeParse(userId);
  if (!parsed.success) {
    return null;
  }
  return `${CART_STORAGE_KEY_PREFIX}:merged:${parsed.data}`;
}
