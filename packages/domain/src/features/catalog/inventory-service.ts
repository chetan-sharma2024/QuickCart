import { Types } from 'mongoose';
import {
  AdminInventoryQuerySchema,
  IdempotencyKeySchema,
  InventoryAdjustmentInputSchema,
  InventoryAdjustmentResultSchema,
  InventoryHistoryQuerySchema,
  computePayloadHash,
  type AdminProductDto,
  type CorrelationId,
  type InventoryAdjustmentInput,
  type InventoryAdjustmentResult,
  type InventoryMovementDto,
  type PaginationMeta,
} from '@quickcart/contracts';
import {
  adjustGroceryItemOnHandAtomic,
  appendAuditLog,
  appendInventoryMovement,
  enqueueEventOutbox,
  findAuditLogByOperationKey,
  findCategoriesByIdsMap,
  findCategoryByIdLean,
  findGroceryItemByIdLean,
  findGroceryItemsByIdsMap,
  findInventoryMovementByIdLean,
  UserModel,
  listAdminGroceryItems,
  listInventoryMovements,
  withTransaction,
} from '@quickcart/persistence';
import { assertActiveAdminForCatalog, resolveStoreDisplayConfig } from './actor.js';
import {
  computeCatalogFilterDigest,
  decodeInventoryHistoryCursor,
  decodeProductCursor,
  encodeInventoryHistoryCursor,
  encodeProductCursor,
} from './cursor.js';
import { toAdminProductDto, toInventoryMovementDto } from './dto.js';
import { CatalogDomainError } from './errors.js';
import { convertCalendarDateRangeToUtcBounds } from './rules.js';

export interface InventoryCommandContext {
  correlationId: CorrelationId;
  idempotencyKey?: string | null;
  now?: Date;
}

/**
 * API-030: Admin inventory listing sorted lowest stock first with low-stock filters.
 */
export async function listAdminInventory(
  actorId: string,
  rawQuery: Record<string, unknown>,
): Promise<{ items: AdminProductDto[]; meta: PaginationMeta }> {
  await assertActiveAdminForCatalog(actorId);

  const parsed = AdminInventoryQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    throw new CatalogDomainError({
      httpStatus: 400,
      code: 'FILTER_INVALID',
      message: 'Inventory query parameters are invalid.',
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
    lowStockOnly: query.lowStockOnly ?? false,
    limit: query.limit,
    scope: 'inventory',
  });

  const cursor = query.cursor
    ? decodeProductCursor(query.cursor, 'stock_asc', filterDigest)
    : undefined;

  const result = await listAdminGroceryItems({
    ...(query.categoryId ? { categoryId: new Types.ObjectId(query.categoryId) } : {}),
    ...(query.q ? { q: query.q } : {}),
    ...(query.lowStockOnly !== undefined ? { lowStockOnly: query.lowStockOnly } : {}),
    sort: 'stock_asc',
    limit: query.limit,
    ...(cursor ? { cursor } : {}),
  });

  const categoryMap = await findCategoriesByIdsMap(result.items.map((item) => item.categoryId));

  const last = result.items[result.items.length - 1];
  const nextCursor =
    result.hasMore && last
      ? encodeProductCursor(
          {
            sort: 'stock_asc',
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

export interface InventoryAdjustmentHooks {
  beforeAuditCommit?: () => Promise<void>;
}

/**
 * API-031: Guarded, idempotent manual stock adjustment (`onHand` delta only).
 * Writes product update, immutable `InventoryMovement`, `AuditLog`, and `EventOutbox`
 * inside a single MongoDB replica-set transaction.
 */
export async function adjustAdminInventory(
  actorId: string,
  rawInput: InventoryAdjustmentInput,
  ctx: InventoryCommandContext,
  hooks?: InventoryAdjustmentHooks,
): Promise<{ result: InventoryAdjustmentResult; replayed: boolean }> {
  const keyCheck = IdempotencyKeySchema.safeParse(ctx.idempotencyKey?.trim() ?? '');
  if (!keyCheck.success) {
    throw new CatalogDomainError({
      httpStatus: 400,
      code: 'IDEMPOTENCY_KEY_REQUIRED',
      message:
        'A valid Idempotency-Key header (16–128 visible ASCII characters) is required for stock adjustments.',
    });
  }

  const input = InventoryAdjustmentInputSchema.parse(rawInput);
  const requestHash = await computePayloadHash(input);
  const now = ctx.now ?? new Date();
  const productObjId = new Types.ObjectId(input.productId);
  let output: { result: InventoryAdjustmentResult; replayed: boolean } | undefined;

  await withTransaction(async (session) => {
    const actor = await assertActiveAdminForCatalog(actorId, session);
    const { currency } = await resolveStoreDisplayConfig(session);
    const operationKey = `inventory-adj:${actor._id.toHexString()}:${keyCheck.data}`;

    const existingReplay = await findAuditLogByOperationKey(operationKey, session);
    if (existingReplay) {
      const storedHash =
        existingReplay.after && typeof existingReplay.after.requestHash === 'string'
          ? existingReplay.after.requestHash
          : null;
      const storedMovementId =
        existingReplay.after && typeof existingReplay.after.movementId === 'string'
          ? existingReplay.after.movementId
          : null;

      if (!storedHash || storedHash !== requestHash || !storedMovementId) {
        throw new CatalogDomainError({
          httpStatus: 409,
          code: 'IDEMPOTENCY_CONFLICT',
          message: 'Idempotency-Key has already been used with a different adjustment payload.',
        });
      }

      const [latestProduct, existingMovement] = await Promise.all([
        findGroceryItemByIdLean(productObjId, session),
        findInventoryMovementByIdLean(storedMovementId, session),
      ]);
      if (!latestProduct || !existingMovement) {
        throw new CatalogDomainError({
          httpStatus: 409,
          code: 'IDEMPOTENCY_CONFLICT',
          message: 'Original idempotent inventory adjustment record could not be loaded.',
        });
      }
      const category = await findCategoryByIdLean(latestProduct.categoryId, session);
      output = {
        result: InventoryAdjustmentResultSchema.parse({
          product: toAdminProductDto(latestProduct, category, currency),
          movementId: existingMovement._id.toHexString(),
          movement: toInventoryMovementDto(existingMovement, {
            productName: latestProduct.name,
            productSku: latestProduct.sku,
            actorName: actor.name,
          }),
        }),
        replayed: true,
      };
      return;
    }

    const beforeProduct = await findGroceryItemByIdLean(productObjId, session);
    if (!beforeProduct) {
      throw new CatalogDomainError({
        httpStatus: 404,
        code: 'NOT_FOUND',
        message: 'Product not found.',
      });
    }

    const adjustOutcome = await adjustGroceryItemOnHandAtomic({
      productId: productObjId,
      expectedVersion: input.expectedVersion,
      quantityDelta: input.quantityDelta,
      actorId: actor._id,
      session,
    });

    if (!adjustOutcome.adjusted) {
      if (adjustOutcome.reason === 'NOT_FOUND') {
        throw new CatalogDomainError({
          httpStatus: 404,
          code: 'NOT_FOUND',
          message: 'Product not found.',
        });
      }
      if (adjustOutcome.reason === 'VERSION_CONFLICT') {
        throw new CatalogDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: `Product stock changed concurrently (current version ${adjustOutcome.currentVersion}). Refresh stock before adjusting.`,
          currentVersion: adjustOutcome.currentVersion,
          details: [
            {
              field: 'expectedVersion',
              code: 'VERSION_CONFLICT',
              message: `Expected version ${input.expectedVersion}, current version is ${adjustOutcome.currentVersion}.`,
            },
          ],
        });
      }
      throw new CatalogDomainError({
        httpStatus: 409,
        code: 'STOCK_BELOW_RESERVED',
        message: `Adjustment would reduce on-hand stock below reserved quantity (${adjustOutcome.reserved} units currently reserved out of ${adjustOutcome.onHand} on hand).`,
        currentVersion: adjustOutcome.currentVersion,
        details: [
          {
            field: 'quantityDelta',
            code: 'STOCK_BELOW_RESERVED',
            message: `Minimum allowed on-hand count is ${adjustOutcome.reserved}.`,
          },
        ],
      });
    }

    const updatedItem = adjustOutcome.item;
    const movementRes = await appendInventoryMovement(
      {
        productId: updatedItem._id,
        type: 'Adjustment',
        onHandDelta: input.quantityDelta,
        reservedDelta: 0,
        onHandAfter: updatedItem.onHand,
        reservedAfter: updatedItem.reserved,
        operationKey: `adj:${updatedItem._id.toHexString()}:${keyCheck.data}`,
        actorType: 'User',
        actorId: actor._id,
        reason: input.reason,
        occurredAt: now,
      },
      session,
    );

    await hooks?.beforeAuditCommit?.();

    await appendAuditLog(
      {
        actorType: 'User',
        actorId: actor._id.toHexString(),
        action: 'inventory.adjusted',
        entityType: 'GroceryItem',
        entityId: updatedItem._id.toHexString(),
        before: {
          onHand: beforeProduct.onHand,
          reserved: beforeProduct.reserved,
          version: beforeProduct.version,
        },
        after: {
          requestHash,
          movementId: movementRes.record._id.toHexString(),
          onHand: updatedItem.onHand,
          reserved: updatedItem.reserved,
          version: updatedItem.version,
        },
        reason: input.reason,
        correlationId: ctx.correlationId,
        operationKey,
        occurredAt: now,
      },
      session,
    );

    await enqueueEventOutbox(
      {
        eventId: `inv-adj:${updatedItem._id.toHexString()}:v${updatedItem.version}:${ctx.correlationId}`,
        eventType: 'catalog.inventory.adjusted',
        aggregateType: 'GroceryItem',
        aggregateId: updatedItem._id.toHexString(),
        aggregateVersion: updatedItem.version,
        audience: { kind: 'role', role: 'admin' },
        payload: {
          productId: updatedItem._id.toHexString(),
          sku: updatedItem.sku,
          onHand: updatedItem.onHand,
          reserved: updatedItem.reserved,
          available: Math.max(0, updatedItem.onHand - updatedItem.reserved),
          movementId: movementRes.record._id.toHexString(),
        },
      },
      session,
    );

    const category = await findCategoryByIdLean(updatedItem.categoryId, session);
    output = {
      result: InventoryAdjustmentResultSchema.parse({
        product: toAdminProductDto(updatedItem, category, currency),
        movementId: movementRes.record._id.toHexString(),
        movement: toInventoryMovementDto(movementRes.record, {
          productName: updatedItem.name,
          productSku: updatedItem.sku,
          actorName: actor.name,
        }),
      }),
      replayed: false,
    };
  });

  if (!output) {
    throw new Error('Failed to record inventory adjustment');
  }
  return output;
}

/**
 * API-032: Read-only inventory movement ledger with store time-zone date filtering,
 * product/type filters, and cursor pagination.
 */
export async function listInventoryHistory(
  actorId: string,
  rawQuery: Record<string, unknown>,
): Promise<{ items: InventoryMovementDto[]; meta: PaginationMeta }> {
  await assertActiveAdminForCatalog(actorId);

  const parsed = InventoryHistoryQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    throw new CatalogDomainError({
      httpStatus: 400,
      code: 'FILTER_INVALID',
      message: 'Inventory history query parameters are invalid.',
      details: parsed.error.issues.slice(0, 10).map((issue) => ({
        ...(issue.path.length > 0 ? { field: issue.path.join('.') } : {}),
        code: 'FILTER_INVALID',
        message: issue.message,
      })),
    });
  }

  const query = parsed.data;
  const { timeZone } = await resolveStoreDisplayConfig();
  const { startUtc, endUtc } = convertCalendarDateRangeToUtcBounds(query.from, query.to, timeZone);

  const filterDigest = computeCatalogFilterDigest({
    productId: query.productId ?? '',
    type: query.type ?? '',
    from: query.from ?? '',
    to: query.to ?? '',
    limit: query.limit,
  });

  const cursor = query.cursor
    ? decodeInventoryHistoryCursor(query.cursor, filterDigest)
    : undefined;

  const result = await listInventoryMovements({
    ...(query.productId ? { productId: new Types.ObjectId(query.productId) } : {}),
    ...(query.type ? { type: query.type } : {}),
    ...(startUtc ? { startUtc } : {}),
    ...(endUtc ? { endUtc } : {}),
    limit: query.limit,
    ...(cursor ? { cursor } : {}),
  });

  const productIds = result.items.map((item) => item.productId);
  const actorIds = Array.from(
    new Set(
      result.items
        .map((item) => item.actorId?.toHexString())
        .filter((id): id is string => Boolean(id)),
    ),
  ).map((hex) => new Types.ObjectId(hex));

  const [productMap, actorRows] = await Promise.all([
    findGroceryItemsByIdsMap(productIds),
    actorIds.length > 0
      ? UserModel.find({ _id: { $in: actorIds } }, { _id: 1, name: 1 })
          .lean<Array<{ _id: Types.ObjectId; name: string }>>()
          .exec()
      : Promise.resolve([]),
  ]);

  const actorNameMap = new Map<string, string>();
  for (const row of actorRows) {
    actorNameMap.set(row._id.toHexString(), row.name);
  }

  const last = result.items[result.items.length - 1];
  const nextCursor =
    result.hasMore && last
      ? encodeInventoryHistoryCursor({ occurredAt: last.occurredAt, id: last._id }, filterDigest)
      : null;

  return {
    items: result.items.map((record) => {
      const prod = productMap.get(record.productId.toHexString());
      const actorName = record.actorId ? actorNameMap.get(record.actorId.toHexString()) : undefined;
      return toInventoryMovementDto(record, {
        ...(prod ? { productName: prod.name, productSku: prod.sku } : {}),
        ...(actorName ? { actorName } : {}),
      });
    }),
    meta: {
      nextCursor,
      limit: query.limit,
    },
  };
}
