import { Types } from 'mongoose';
import {
  AdminProductsQuerySchema,
  CreateProductInputSchema,
  IdempotencyKeySchema,
  ObjectIdSchema,
  PublicProductsQuerySchema,
  UpdateProductInputSchema,
  computePayloadHash,
  type AdminProductDto,
  type CorrelationId,
  type CreateProductInput,
  type PaginationMeta,
  type PublicProductDto,
  type UpdateProductInput,
} from '@quickcart/contracts';
import {
  appendAuditLog,
  createGroceryItemDocument,
  appendInventoryMovement,
  enqueueEventOutbox,
  findAuditLogByOperationKey,
  findCategoriesByIdsMap,
  findCategoryByIdLean,
  findCategoryBySlugOrIdLean,
  findGroceryItemByIdLean,
  isMongoDuplicateKeyError,
  listAdminGroceryItems,
  listPublicActiveCategories,
  listPublicGroceryItems,
  touchActiveCategoryGuard,
  updateGroceryItemWithExpectedVersion,
  withTransaction,
} from '@quickcart/persistence';
import { enqueueMediaCleanupForReplacedAsset } from '../media/service.js';
import { verifySignedUploadRef } from '../media/signing.js';
import { assertActiveAdminForCatalog, resolveStoreDisplayConfig } from './actor.js';
import { computeCatalogFilterDigest, decodeProductCursor, encodeProductCursor } from './cursor.js';
import { toAdminProductDto, toPublicProductDto } from './dto.js';
import { CatalogDomainError } from './errors.js';

export interface ProductCommandContext {
  correlationId: CorrelationId;
  uploadRefHmacKey: string;
  idempotencyKey?: string | null;
  now?: Date;
}

/**
 * API-020: Public storefront product browse/search/sort with strict field projection.
 */
export async function listPublicProducts(
  rawQuery: Record<string, unknown>,
): Promise<{ items: PublicProductDto[]; meta: PaginationMeta }> {
  const parsed = PublicProductsQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    throw new CatalogDomainError({
      httpStatus: 400,
      code: 'FILTER_INVALID',
      message: 'Catalog query parameters are invalid.',
      details: parsed.error.issues.slice(0, 10).map((issue) => ({
        ...(issue.path.length > 0 ? { field: issue.path.join('.') } : {}),
        code: 'FILTER_INVALID',
        message: issue.message,
      })),
    });
  }

  const query = parsed.data;
  const { currency } = await resolveStoreDisplayConfig();
  const effectiveInStockOnly = Boolean(query.inStock ?? query.inStockOnly ?? false);
  const effectiveCategoryKey =
    query.categoryId ?? (query.category && query.category !== 'all' ? query.category : '');

  const filterDigest = computeCatalogFilterDigest({
    category: effectiveCategoryKey,
    q: query.q ?? '',
    sort: query.sort,
    inStockOnly: effectiveInStockOnly,
    limit: query.limit,
  });

  const cursor = query.cursor
    ? decodeProductCursor(query.cursor, query.sort, filterDigest)
    : undefined;

  let resolvedCategoryId: Types.ObjectId | undefined;
  const activeCategoriesMap = new Map<
    string,
    Awaited<ReturnType<typeof listPublicActiveCategories>>[number]
  >();

  const activeCategories = await listPublicActiveCategories();
  for (const cat of activeCategories) {
    activeCategoriesMap.set(cat._id.toHexString(), cat);
  }

  if (query.categoryId) {
    const matched = activeCategoriesMap.get(query.categoryId);
    if (!matched) {
      return {
        items: [],
        meta: {
          nextCursor: null,
          limit: query.limit,
        },
      };
    }
    resolvedCategoryId = matched._id;
  } else if (query.category && query.category !== 'all') {
    const matched = await findCategoryBySlugOrIdLean(query.category, { activeOnly: true });
    if (!matched) {
      return {
        items: [],
        meta: {
          nextCursor: null,
          limit: query.limit,
        },
      };
    }
    resolvedCategoryId = matched._id;
  }

  const result = await listPublicGroceryItems(
    {
      ...(resolvedCategoryId ? { categoryId: resolvedCategoryId } : {}),
      ...(query.q ? { q: query.q } : {}),
      sort: query.sort,
      ...(effectiveInStockOnly ? { inStockOnly: true } : {}),
      limit: query.limit,
      ...(cursor ? { cursor } : {}),
    },
    {
      activeCategoryIds: activeCategories.map((cat) => cat._id),
    },
  );

  const items: PublicProductDto[] = [];
  for (const item of result.items) {
    const category = activeCategoriesMap.get(item.categoryId.toHexString());
    if (!category || !category.isActive) {
      continue;
    }
    items.push(toPublicProductDto(item, category, currency));
  }

  const last = result.items[result.items.length - 1];
  const nextCursor =
    result.hasMore && last
      ? encodeProductCursor(
          {
            sort: query.sort,
            id: last._id,
            createdAt: last.createdAt,
            priceMinor: last.priceMinor,
            name: last.name,
            onHand: last.onHand,
          },
          filterDigest,
        )
      : null;

  return {
    items,
    meta: {
      nextCursor,
      limit: query.limit,
    },
  };
}

/**
 * API-021: Public single active & sellable product lookup.
 * Returns 404 NOT_FOUND for unknown, archived, unsellable, or inactive-category items.
 */
export async function getPublicProductById(productId: string): Promise<PublicProductDto> {
  const parsedId = ObjectIdSchema.safeParse(productId);
  if (!parsedId.success) {
    throw new CatalogDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Grocery item is unavailable.',
    });
  }

  const [item, { currency }] = await Promise.all([
    findGroceryItemByIdLean(parsedId.data),
    resolveStoreDisplayConfig(),
  ]);

  if (!item || !item.isActive || !item.isSellable) {
    throw new CatalogDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Grocery item is unavailable.',
    });
  }

  const category = await findCategoryByIdLean(item.categoryId);
  if (!category || !category.isActive) {
    throw new CatalogDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Grocery item is unavailable.',
    });
  }

  return toPublicProductDto(item, category, currency);
}

/**
 * API-026: Admin list of all products (active, archived, paused, low-stock) with full stock visibility.
 */
export async function listAdminProducts(
  actorId: string,
  rawQuery: Record<string, unknown>,
): Promise<{ items: AdminProductDto[]; meta: PaginationMeta }> {
  await assertActiveAdminForCatalog(actorId);

  const parsed = AdminProductsQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    throw new CatalogDomainError({
      httpStatus: 400,
      code: 'FILTER_INVALID',
      message: 'Admin catalog query parameters are invalid.',
      details: parsed.error.issues.slice(0, 10).map((issue) => ({
        ...(issue.path.length > 0 ? { field: issue.path.join('.') } : {}),
        code: 'FILTER_INVALID',
        message: issue.message,
      })),
    });
  }

  const query = parsed.data;
  const { currency } = await resolveStoreDisplayConfig();

  const filterDigest = computeCatalogFilterDigest({
    categoryId: query.categoryId ?? '',
    q: query.q ?? '',
    isActive: query.isActive ?? null,
    isSellable: query.isSellable ?? null,
    lowStockOnly: query.lowStockOnly ?? false,
    sort: query.sort,
    limit: query.limit,
  });

  const cursor = query.cursor
    ? decodeProductCursor(query.cursor, query.sort, filterDigest)
    : undefined;

  const result = await listAdminGroceryItems({
    ...(query.categoryId ? { categoryId: new Types.ObjectId(query.categoryId) } : {}),
    ...(query.q ? { q: query.q } : {}),
    ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
    ...(query.isSellable !== undefined ? { isSellable: query.isSellable } : {}),
    ...(query.lowStockOnly !== undefined ? { lowStockOnly: query.lowStockOnly } : {}),
    sort: query.sort,
    limit: query.limit,
    ...(cursor ? { cursor } : {}),
  });

  const categoryMap = await findCategoriesByIdsMap(result.items.map((item) => item.categoryId));

  const last = result.items[result.items.length - 1];
  const nextCursor =
    result.hasMore && last
      ? encodeProductCursor(
          {
            sort: query.sort,
            id: last._id,
            createdAt: last.createdAt,
            priceMinor: last.priceMinor,
            name: last.name,
            onHand: last.onHand,
          },
          filterDigest,
        )
      : null;

  return {
    items: result.items.map((item) =>
      toAdminProductDto(item, categoryMap.get(item.categoryId.toHexString()) ?? null, currency),
    ),
    meta: {
      nextCursor,
      limit: query.limit,
    },
  };
}

/**
 * API-027: Admin single product lookup (includes archived and unsellable items).
 */
export async function getAdminProductById(
  actorId: string,
  productId: string,
): Promise<AdminProductDto> {
  await assertActiveAdminForCatalog(actorId);

  const parsedId = ObjectIdSchema.safeParse(productId);
  if (!parsedId.success) {
    throw new CatalogDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Product not found.',
    });
  }

  const [item, { currency }] = await Promise.all([
    findGroceryItemByIdLean(parsedId.data),
    resolveStoreDisplayConfig(),
  ]);

  if (!item) {
    throw new CatalogDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Product not found.',
    });
  }

  const category = await findCategoryByIdLean(item.categoryId);
  return toAdminProductDto(item, category, currency);
}

/**
 * API-028: Create grocery item with signed `imageUploadRef`, active-category serialization,
 * idempotent replay protection, and atomic `Receipt` movement when `initialOnHand > 0`.
 */
export async function createAdminProduct(
  actorId: string,
  rawInput: CreateProductInput,
  ctx: ProductCommandContext,
): Promise<{ product: AdminProductDto; replayed: boolean }> {
  const keyCheck = IdempotencyKeySchema.safeParse(ctx.idempotencyKey?.trim() ?? '');
  if (!keyCheck.success) {
    throw new CatalogDomainError({
      httpStatus: 400,
      code: 'IDEMPOTENCY_KEY_REQUIRED',
      message:
        'A valid Idempotency-Key header (16–128 visible ASCII characters) is required when creating a product.',
    });
  }

  const input = CreateProductInputSchema.parse(rawInput);
  const requestHash = await computePayloadHash(input);
  const now = ctx.now ?? new Date();
  let output: { product: AdminProductDto; replayed: boolean } | undefined;

  try {
    await withTransaction(async (session) => {
      const actor = await assertActiveAdminForCatalog(actorId, session);
      const { currency } = await resolveStoreDisplayConfig(session);
      const operationKey = `product-create:${actor._id.toHexString()}:${keyCheck.data}`;

      const existingReplay = await findAuditLogByOperationKey(operationKey, session);
      if (existingReplay) {
        const storedHash =
          existingReplay.after && typeof existingReplay.after.requestHash === 'string'
            ? existingReplay.after.requestHash
            : null;
        if (!storedHash || storedHash !== requestHash) {
          throw new CatalogDomainError({
            httpStatus: 409,
            code: 'IDEMPOTENCY_CONFLICT',
            message: 'Idempotency-Key has already been used with a different product payload.',
          });
        }

        const existingProduct = await findGroceryItemByIdLean(existingReplay.entityId, session);
        if (!existingProduct) {
          throw new CatalogDomainError({
            httpStatus: 409,
            code: 'IDEMPOTENCY_CONFLICT',
            message: 'Original idempotent product record could not be loaded.',
          });
        }
        const category = await findCategoryByIdLean(existingProduct.categoryId, session);
        output = {
          product: toAdminProductDto(existingProduct, category, currency),
          replayed: true,
        };
        return;
      }

      const verifiedMedia = verifySignedUploadRef(input.imageUploadRef, {
        expectedActorId: actor._id.toHexString(),
        expectedPurpose: 'product',
        hmacKey: ctx.uploadRefHmacKey,
        now,
      });

      const categoryGuard = await touchActiveCategoryGuard(input.categoryId, session);
      if (!categoryGuard) {
        const maybeCat = await findCategoryByIdLean(input.categoryId, session);
        if (!maybeCat) {
          throw new CatalogDomainError({
            httpStatus: 404,
            code: 'NOT_FOUND',
            message: 'Selected category was not found.',
            details: [
              {
                field: 'categoryId',
                code: 'NOT_FOUND',
                message: 'Select an existing active category.',
              },
            ],
          });
        }
        throw new CatalogDomainError({
          httpStatus: 409,
          code: 'CATEGORY_INACTIVE',
          message: `Category "${maybeCat.name}" is inactive and cannot accept new products.`,
          details: [
            {
              field: 'categoryId',
              code: 'CATEGORY_INACTIVE',
              message: 'Select an active category or reactivate this category first.',
            },
          ],
        });
      }

      const created = await createGroceryItemDocument(
        {
          sku: input.sku,
          name: input.name,
          ...(input.description !== undefined ? { description: input.description } : {}),
          categoryId: categoryGuard._id,
          unit: input.unit,
          priceMinor: input.priceMinor,
          onHand: input.initialOnHand,
          lowStockThreshold: input.lowStockThreshold,
          isActive: input.isActive,
          isSellable: input.isSellable,
          imageUrl: verifiedMedia.imageUrl,
          imagePublicId: verifiedMedia.imagePublicId,
          actorId: actor._id,
          now,
        },
        session,
      );

      if (input.initialOnHand > 0) {
        await appendInventoryMovement(
          {
            productId: created._id,
            type: 'Receipt',
            onHandDelta: input.initialOnHand,
            reservedDelta: 0,
            onHandAfter: input.initialOnHand,
            reservedAfter: 0,
            operationKey: `receipt:${created._id.toHexString()}:init:${keyCheck.data}`,
            actorType: 'User',
            actorId: actor._id,
            reason: `Opening stock receipt on creation of ${created.sku}`,
            occurredAt: now,
          },
          session,
        );
      }

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: actor._id.toHexString(),
          action: 'catalog.product.created',
          entityType: 'GroceryItem',
          entityId: created._id.toHexString(),
          after: {
            requestHash,
            sku: created.sku,
            name: created.name,
            categoryId: created.categoryId.toHexString(),
            priceMinor: created.priceMinor,
            onHand: created.onHand,
            isActive: created.isActive,
            isSellable: created.isSellable,
          },
          correlationId: ctx.correlationId,
          operationKey,
          occurredAt: now,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `prod-created:${created._id.toHexString()}:v0:${ctx.correlationId}`,
          eventType: 'catalog.product.created',
          aggregateType: 'GroceryItem',
          aggregateId: created._id.toHexString(),
          aggregateVersion: created.version,
          audience: { kind: 'role', role: 'admin' },
          payload: {
            productId: created._id.toHexString(),
            sku: created.sku,
            categoryId: created.categoryId.toHexString(),
            isActive: created.isActive,
            isSellable: created.isSellable,
          },
        },
        session,
      );

      output = {
        product: toAdminProductDto(created, categoryGuard, currency),
        replayed: false,
      };
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      throw new CatalogDomainError({
        httpStatus: 409,
        code: 'SKU_EXISTS',
        message: 'A grocery item with that normalized SKU already exists.',
        details: [
          {
            field: 'sku',
            code: 'SKU_EXISTS',
            message: 'SKUs are unique case-insensitively after trimming spaces.',
          },
        ],
      });
    }
    throw error;
  }

  if (!output) {
    throw new Error('Failed to create grocery product');
  }
  return output;
}

/**
 * API-029: Optimistically-versioned product metadata, price, sellability, category,
 * archive, or image replacement update. Stock and SKU mutations are strictly blocked.
 */
export async function updateAdminProduct(
  actorId: string,
  productId: string,
  rawInput: UpdateProductInput,
  ctx: ProductCommandContext,
): Promise<AdminProductDto> {
  const input = UpdateProductInputSchema.parse(rawInput);
  const parsedProductId = ObjectIdSchema.safeParse(productId);
  if (!parsedProductId.success) {
    throw new CatalogDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Product not found.',
    });
  }

  const now = ctx.now ?? new Date();
  const productObjId = new Types.ObjectId(parsedProductId.data);
  let updatedDto: AdminProductDto | undefined;

  await withTransaction(async (session) => {
    const actor = await assertActiveAdminForCatalog(actorId, session);
    const { currency } = await resolveStoreDisplayConfig(session);

    const existing = await findGroceryItemByIdLean(productObjId, session);
    if (!existing) {
      throw new CatalogDomainError({
        httpStatus: 404,
        code: 'NOT_FOUND',
        message: 'Product not found.',
      });
    }

    if (existing.version !== input.expectedVersion) {
      throw new CatalogDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        message: `Product changed concurrently (current version ${existing.version}). Reload latest details before retrying.`,
        currentVersion: existing.version,
        details: [
          {
            field: 'expectedVersion',
            code: 'VERSION_CONFLICT',
            message: `Expected version ${input.expectedVersion}, current version is ${existing.version}.`,
          },
        ],
      });
    }

    const nextCategoryId = input.categoryId
      ? new Types.ObjectId(input.categoryId)
      : existing.categoryId;
    const nextIsActive = input.isActive ?? existing.isActive;

    let categoryRecord = await findCategoryByIdLean(nextCategoryId, session);
    if (!categoryRecord) {
      throw new CatalogDomainError({
        httpStatus: 404,
        code: 'NOT_FOUND',
        message: 'Target category was not found.',
        details: [
          {
            field: 'categoryId',
            code: 'NOT_FOUND',
            message: 'Select an existing category.',
          },
        ],
      });
    }

    // Active products (including moved or reactivated items) must belong to an active category
    // and serialize against concurrent category deactivation.
    if (nextIsActive || input.categoryId !== undefined) {
      if (nextIsActive) {
        const guardedCategory = await touchActiveCategoryGuard(nextCategoryId, session);
        if (!guardedCategory) {
          throw new CatalogDomainError({
            httpStatus: 409,
            code: 'CATEGORY_INACTIVE',
            message: `Category "${categoryRecord.name}" is inactive and cannot hold active products.`,
            details: [
              {
                field: 'categoryId',
                code: 'CATEGORY_INACTIVE',
                message: 'Choose an active category or keep the product archived.',
              },
            ],
          });
        }
        categoryRecord = guardedCategory;
      }
    }

    let nextImageUrl: string | undefined;
    let nextImagePublicId: string | undefined;
    if (input.imageUploadRef !== undefined) {
      const verified = verifySignedUploadRef(input.imageUploadRef, {
        expectedActorId: actor._id.toHexString(),
        expectedPurpose: 'product',
        hmacKey: ctx.uploadRefHmacKey,
        now,
      });
      nextImageUrl = verified.imageUrl;
      nextImagePublicId = verified.imagePublicId;
    }

    const nextArchivedAt =
      input.isActive !== undefined
        ? nextIsActive
          ? null
          : (existing.archivedAt ?? now)
        : undefined;

    const updateResult = await updateGroceryItemWithExpectedVersion({
      productId: productObjId,
      expectedVersion: input.expectedVersion,
      updates: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.categoryId !== undefined ? { categoryId: nextCategoryId } : {}),
        ...(input.unit !== undefined ? { unit: input.unit } : {}),
        ...(input.priceMinor !== undefined ? { priceMinor: input.priceMinor } : {}),
        ...(input.lowStockThreshold !== undefined
          ? { lowStockThreshold: input.lowStockThreshold }
          : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.isSellable !== undefined ? { isSellable: input.isSellable } : {}),
        ...(nextArchivedAt !== undefined ? { archivedAt: nextArchivedAt } : {}),
        ...(nextImageUrl !== undefined ? { imageUrl: nextImageUrl } : {}),
        ...(nextImagePublicId !== undefined ? { imagePublicId: nextImagePublicId } : {}),
      },
      actorId: actor._id,
      session,
    });

    if (!updateResult.updated) {
      if (updateResult.reason === 'NOT_FOUND') {
        throw new CatalogDomainError({
          httpStatus: 404,
          code: 'NOT_FOUND',
          message: 'Product not found.',
        });
      }
      if (updateResult.reason === 'DUPLICATE_SKU') {
        throw new CatalogDomainError({
          httpStatus: 409,
          code: 'SKU_EXISTS',
          message: 'A grocery item with that normalized SKU already exists.',
        });
      }
      throw new CatalogDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        message: `Product changed concurrently (current version ${updateResult.currentVersion}). Reload latest details before retrying.`,
        currentVersion: updateResult.currentVersion,
      });
    }

    if (nextImagePublicId && nextImagePublicId !== existing.imagePublicId) {
      await enqueueMediaCleanupForReplacedAsset(
        {
          publicId: existing.imagePublicId,
          sourceEntityType: 'GroceryItem',
          sourceEntityId: existing._id.toHexString(),
          correlationId: ctx.correlationId,
          nextAttemptAt: now,
        },
        session,
      );
    }

    await appendAuditLog(
      {
        actorType: 'User',
        actorId: actor._id.toHexString(),
        action:
          existing.isActive && !updateResult.item.isActive
            ? 'catalog.product.archived'
            : 'catalog.product.updated',
        entityType: 'GroceryItem',
        entityId: updateResult.item._id.toHexString(),
        before: {
          name: existing.name,
          categoryId: existing.categoryId.toHexString(),
          unit: existing.unit,
          priceMinor: existing.priceMinor,
          lowStockThreshold: existing.lowStockThreshold,
          isActive: existing.isActive,
          isSellable: existing.isSellable,
          version: existing.version,
        },
        after: {
          name: updateResult.item.name,
          categoryId: updateResult.item.categoryId.toHexString(),
          unit: updateResult.item.unit,
          priceMinor: updateResult.item.priceMinor,
          lowStockThreshold: updateResult.item.lowStockThreshold,
          isActive: updateResult.item.isActive,
          isSellable: updateResult.item.isSellable,
          version: updateResult.item.version,
        },
        correlationId: ctx.correlationId,
        operationKey: `product-update:${updateResult.item._id.toHexString()}:v${updateResult.item.version}:${ctx.correlationId}`,
        occurredAt: now,
      },
      session,
    );

    await enqueueEventOutbox(
      {
        eventId: `prod-updated:${updateResult.item._id.toHexString()}:v${updateResult.item.version}:${ctx.correlationId}`,
        eventType: 'catalog.product.updated',
        aggregateType: 'GroceryItem',
        aggregateId: updateResult.item._id.toHexString(),
        aggregateVersion: updateResult.item.version,
        audience: { kind: 'role', role: 'admin' },
        payload: {
          productId: updateResult.item._id.toHexString(),
          sku: updateResult.item.sku,
          priceMinor: updateResult.item.priceMinor,
          isActive: updateResult.item.isActive,
          isSellable: updateResult.item.isSellable,
          version: updateResult.item.version,
        },
      },
      session,
    );

    updatedDto = toAdminProductDto(updateResult.item, categoryRecord, currency);
  });

  if (!updatedDto) {
    throw new Error('Failed to update grocery product');
  }
  return updatedDto;
}
