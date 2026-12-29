import { z } from 'zod';
import {
  AdminProductSortSchema,
  AuditActorTypeSchema,
  InventoryMovementTypeSchema,
  MediaPurposeSchema,
  PublicProductSortSchema,
  StockStatusSchema,
} from './enums.js';
import { ProductOfferSchema } from './offers.js';
import {
  IsoCalendarDateSchema,
  IsoDateSchema,
  ObjectIdSchema,
  PositiveMinorUnitsSchema,
  SkuSchema,
  SlugSchema,
  StockCountSchema,
  VersionSchema,
  hasForbiddenOperatorKey,
  normalizeSlug,
  trimmedStringSchema,
} from './primitives.js';

export const MEDIA_ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type MediaAllowedMimeType = (typeof MEDIA_ALLOWED_MIME_TYPES)[number];

export const DEFAULT_MEDIA_MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export const HttpsUrlSchema = z
  .string()
  .trim()
  .min(12, 'URL must be a valid HTTPS link')
  .max(1024, 'URL exceeds maximum length')
  .refine((val) => {
    try {
      const parsed = new URL(val);
      return parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'URL must use HTTPS');

export const UploadRefSchema = trimmedStringSchema(16, 2048, 'Upload reference');

function parseOptionalQueryBoolean(raw: unknown): unknown {
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  if (typeof raw === 'boolean') {
    return raw;
  }
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (lower === 'true' || lower === '1') {
      return true;
    }
    if (lower === 'false' || lower === '0') {
      return false;
    }
  }
  return raw;
}

const OptionalQueryBooleanSchema = z.preprocess(parseOptionalQueryBoolean, z.boolean().optional());

// ---------------------------------------------------------------------------
// API-018: Signed Media Upload
// ---------------------------------------------------------------------------

export const MediaUploadResponseSchema = z.strictObject({
  uploadRef: UploadRefSchema,
  imageUrl: HttpsUrlSchema,
  previewUrl: HttpsUrlSchema,
  purpose: MediaPurposeSchema,
  mimeType: z.enum(MEDIA_ALLOWED_MIME_TYPES),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  bytes: z.number().int().positive(),
  maxUploadBytes: z.number().int().positive(),
  allowedMimeTypes: z.array(z.enum(MEDIA_ALLOWED_MIME_TYPES)).min(1),
  expiresAt: IsoDateSchema,
});
export type MediaUploadResponse = z.infer<typeof MediaUploadResponseSchema>;

// ---------------------------------------------------------------------------
// API-019, API-023, API-024, API-025: Categories
// ---------------------------------------------------------------------------

export const PublicCategorySchema = z.strictObject({
  id: ObjectIdSchema,
  name: trimmedStringSchema(2, 80, 'Category name'),
  slug: SlugSchema,
  description: trimmedStringSchema(1, 500, 'Category description').optional(),
  sortOrder: z.number().int().min(0),
});
export type PublicCategoryDto = z.infer<typeof PublicCategorySchema>;

export const AdminCategorySchema = z.strictObject({
  id: ObjectIdSchema,
  name: trimmedStringSchema(2, 80, 'Category name'),
  slug: SlugSchema,
  description: trimmedStringSchema(1, 500, 'Category description').optional(),
  sortOrder: z.number().int().min(0),
  isActive: z.boolean(),
  archivedAt: IsoDateSchema.nullable(),
  version: VersionSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type AdminCategoryDto = z.infer<typeof AdminCategorySchema>;

export const AdminCategoriesQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  q: trimmedStringSchema(1, 100, 'Search query').optional(),
  isActive: OptionalQueryBooleanSchema,
});
export type AdminCategoriesQuery = z.infer<typeof AdminCategoriesQuerySchema>;

export const CreateCategoryInputSchema = z
  .strictObject({
    name: trimmedStringSchema(2, 80, 'Category name'),
    slug: z
      .preprocess(
        (val) =>
          typeof val === 'string' && val.trim().length > 0 ? normalizeSlug(val) : undefined,
        SlugSchema.optional(),
      )
      .optional(),
    description: trimmedStringSchema(1, 500, 'Category description').optional(),
    sortOrder: z.number().int().min(0).max(100_000).default(0),
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type CreateCategoryInput = z.input<typeof CreateCategoryInputSchema>;

export const UpdateCategoryInputSchema = z
  .strictObject({
    name: trimmedStringSchema(2, 80, 'Category name').optional(),
    slug: z
      .preprocess(
        (val) => (typeof val === 'string' ? normalizeSlug(val) : val),
        SlugSchema.optional(),
      )
      .optional(),
    description: trimmedStringSchema(1, 500, 'Category description').nullable().optional(),
    sortOrder: z.number().int().min(0).max(100_000).optional(),
    isActive: z.boolean().optional(),
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  })
  .refine(
    (val) =>
      val.name !== undefined ||
      val.slug !== undefined ||
      val.description !== undefined ||
      val.sortOrder !== undefined ||
      val.isActive !== undefined,
    {
      message: 'Provide at least one category field to update',
    },
  );
export type UpdateCategoryInput = z.infer<typeof UpdateCategoryInputSchema>;

// ---------------------------------------------------------------------------
// API-020, API-021, API-026, API-027, API-028, API-029: Grocery Products
// ---------------------------------------------------------------------------

function normalizePublicProductSort(raw: unknown): unknown {
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  if (typeof raw !== 'string') {
    return raw;
  }
  const trimmed = raw.trim();
  if (trimmed === 'price_asc') {
    return 'priceAsc';
  }
  if (trimmed === 'price_desc') {
    return 'priceDesc';
  }
  if (trimmed === 'name_asc') {
    return 'name';
  }
  return trimmed;
}

export const PublicProductsQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  category: trimmedStringSchema(1, 100, 'Category filter').optional(),
  categoryId: ObjectIdSchema.optional(),
  q: trimmedStringSchema(1, 100, 'Search query').optional(),
  sort: z.preprocess(normalizePublicProductSort, PublicProductSortSchema.default('newest')),
  inStock: OptionalQueryBooleanSchema,
  inStockOnly: OptionalQueryBooleanSchema,
});
export type PublicProductsQuery = z.infer<typeof PublicProductsQuerySchema>;

/**
 * Public storefront product DTO (API-020, API-021).
 * Strictly omits private stock thresholds, onHand/reserved/available counts,
 * internal media public IDs, and staff metadata.
 */
export const PublicProductSchema = z.strictObject({
  id: ObjectIdSchema,
  sku: trimmedStringSchema(1, 64, 'SKU'),
  name: trimmedStringSchema(2, 120, 'Product name'),
  description: trimmedStringSchema(1, 500, 'Product description').optional(),
  categoryId: ObjectIdSchema,
  categoryName: trimmedStringSchema(2, 80, 'Category name'),
  categorySlug: SlugSchema,
  unit: trimmedStringSchema(1, 30, 'Pack unit'),
  priceMinor: PositiveMinorUnitsSchema,
  effectivePriceMinor: PositiveMinorUnitsSchema.optional(),
  productDiscountMinor: z.number().int().min(0).optional(),
  discountBadge: trimmedStringSchema(1, 60, 'Discount badge').nullable().optional(),
  hasOffer: z.boolean().optional(),
  offer: ProductOfferSchema.nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  stockStatus: StockStatusSchema,
  inStock: z.boolean(),
  imageUrl: HttpsUrlSchema,
});
export type PublicProductDto = z.infer<typeof PublicProductSchema>;

export const AdminProductsQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  categoryId: ObjectIdSchema.optional(),
  q: trimmedStringSchema(1, 100, 'Search query').optional(),
  isActive: OptionalQueryBooleanSchema,
  isSellable: OptionalQueryBooleanSchema,
  lowStockOnly: OptionalQueryBooleanSchema,
  sort: AdminProductSortSchema.default('created_desc'),
});
export type AdminProductsQuery = z.infer<typeof AdminProductsQuerySchema>;

export const AdminProductSchema = z.strictObject({
  id: ObjectIdSchema,
  sku: trimmedStringSchema(1, 64, 'SKU'),
  name: trimmedStringSchema(2, 120, 'Product name'),
  description: trimmedStringSchema(1, 500, 'Product description').optional(),
  categoryId: ObjectIdSchema,
  categoryName: trimmedStringSchema(2, 80, 'Category name'),
  categorySlug: SlugSchema,
  unit: trimmedStringSchema(1, 30, 'Pack unit'),
  priceMinor: PositiveMinorUnitsSchema,
  effectivePriceMinor: PositiveMinorUnitsSchema.optional(),
  discountBadge: trimmedStringSchema(1, 60, 'Discount badge').nullable().optional(),
  offer: ProductOfferSchema.nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  onHand: StockCountSchema,
  reserved: StockCountSchema,
  available: StockCountSchema,
  lowStockThreshold: StockCountSchema,
  isLowStock: z.boolean(),
  stockStatus: StockStatusSchema,
  isActive: z.boolean(),
  isSellable: z.boolean(),
  imageUrl: HttpsUrlSchema,
  archivedAt: IsoDateSchema.nullable(),
  version: VersionSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type AdminProductDto = z.infer<typeof AdminProductSchema>;

export const CreateProductInputSchema = z
  .strictObject({
    sku: SkuSchema,
    name: trimmedStringSchema(2, 120, 'Product name'),
    description: trimmedStringSchema(1, 500, 'Product description').optional(),
    categoryId: ObjectIdSchema,
    unit: trimmedStringSchema(1, 30, 'Pack unit'),
    priceMinor: PositiveMinorUnitsSchema,
    initialOnHand: StockCountSchema.default(0),
    lowStockThreshold: StockCountSchema.default(5),
    isActive: z.boolean().default(true),
    isSellable: z.boolean().default(true),
    imageUploadRef: UploadRefSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type CreateProductInput = z.input<typeof CreateProductInputSchema>;

/**
 * API-029 PATCH /api/admin/products/:id.
 * Strict allowlist blocks direct mutations of `sku`, `onHand`, `reserved`, or `available`.
 */
export const UpdateProductInputSchema = z
  .strictObject({
    name: trimmedStringSchema(2, 120, 'Product name').optional(),
    description: trimmedStringSchema(1, 500, 'Product description').nullable().optional(),
    categoryId: ObjectIdSchema.optional(),
    unit: trimmedStringSchema(1, 30, 'Pack unit').optional(),
    priceMinor: PositiveMinorUnitsSchema.optional(),
    lowStockThreshold: StockCountSchema.optional(),
    isActive: z.boolean().optional(),
    isSellable: z.boolean().optional(),
    imageUploadRef: UploadRefSchema.optional(),
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  })
  .refine(
    (val) =>
      val.name !== undefined ||
      val.description !== undefined ||
      val.categoryId !== undefined ||
      val.unit !== undefined ||
      val.priceMinor !== undefined ||
      val.lowStockThreshold !== undefined ||
      val.isActive !== undefined ||
      val.isSellable !== undefined ||
      val.imageUploadRef !== undefined,
    {
      message: 'Provide at least one product field to update',
    },
  );
export type UpdateProductInput = z.infer<typeof UpdateProductInputSchema>;

// ---------------------------------------------------------------------------
// API-030, API-031, API-032: Inventory & Audit Movement Ledger
// ---------------------------------------------------------------------------

export const AdminInventoryQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  categoryId: ObjectIdSchema.optional(),
  q: trimmedStringSchema(1, 100, 'Search query').optional(),
  lowStockOnly: OptionalQueryBooleanSchema,
});
export type AdminInventoryQuery = z.infer<typeof AdminInventoryQuerySchema>;

export const InventoryMovementDtoSchema = z.strictObject({
  id: ObjectIdSchema,
  productId: ObjectIdSchema,
  productName: trimmedStringSchema(1, 120, 'Product name').optional(),
  productSku: trimmedStringSchema(1, 64, 'SKU').optional(),
  orderId: ObjectIdSchema.nullable(),
  reservationId: ObjectIdSchema.nullable(),
  type: InventoryMovementTypeSchema,
  onHandDelta: z.number().int().refine(Number.isSafeInteger),
  reservedDelta: z.number().int().refine(Number.isSafeInteger),
  onHandAfter: StockCountSchema,
  reservedAfter: StockCountSchema,
  operationKey: trimmedStringSchema(1, 160, 'Operation key'),
  actorType: AuditActorTypeSchema,
  actorId: ObjectIdSchema.nullable(),
  actorName: trimmedStringSchema(1, 80, 'Actor name').optional(),
  reason: trimmedStringSchema(1, 500, 'Reason'),
  occurredAt: IsoDateSchema,
});
export type InventoryMovementDto = z.infer<typeof InventoryMovementDtoSchema>;

export const InventoryAdjustmentInputSchema = z
  .strictObject({
    productId: ObjectIdSchema,
    quantityDelta: z
      .number()
      .int('Quantity delta must be a whole integer')
      .min(-1_000_000, 'Quantity delta exceeds safe single-adjustment bound')
      .max(1_000_000, 'Quantity delta exceeds safe single-adjustment bound')
      .refine((value) => Number.isSafeInteger(value) && value !== 0, {
        message: 'quantityDelta must be a non-zero integer',
      }),
    reason: trimmedStringSchema(3, 300, 'Adjustment reason'),
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type InventoryAdjustmentInput = z.infer<typeof InventoryAdjustmentInputSchema>;

export const InventoryAdjustmentResultSchema = z.strictObject({
  product: AdminProductSchema,
  movementId: ObjectIdSchema,
  movement: InventoryMovementDtoSchema,
});
export type InventoryAdjustmentResult = z.infer<typeof InventoryAdjustmentResultSchema>;

export const InventoryHistoryQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  productId: ObjectIdSchema.optional(),
  type: InventoryMovementTypeSchema.optional(),
  from: IsoCalendarDateSchema.optional(),
  to: IsoCalendarDateSchema.optional(),
});
export type InventoryHistoryQuery = z.infer<typeof InventoryHistoryQuerySchema>;

export const STAGE_05_ERROR_CODES = [
  'MEDIA_UNAVAILABLE',
  'INVALID_IMAGE',
  'UPLOAD_REF_INVALID',
  'UPLOAD_REF_EXPIRED',
  'CATEGORY_EXISTS',
  'CATEGORY_INACTIVE',
  'CATEGORY_IN_USE',
  'SKU_EXISTS',
  'STOCK_BELOW_RESERVED',
  'IDEMPOTENCY_KEY_REQUIRED',
] as const;
export type Stage05ErrorCode = (typeof STAGE_05_ERROR_CODES)[number];
