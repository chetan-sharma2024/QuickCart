import { Types } from 'mongoose';
import { normalizeSku, type AdminProductSort, type PublicProductSort } from '@quickcart/contracts';
import { GroceryItemModel, type GroceryItemAttrs } from '../models/GroceryItemModel.js';
import { isMongoDuplicateKeyError, type PersistenceSession } from '../transactions.js';
import { findCategoryIdsMatchingQuery } from './categories.js';
import { escapeRegexLiteral } from './users.js';

export type GroceryItemRecord = GroceryItemAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export interface GroceryCursorPosition {
  id: Types.ObjectId;
  createdAtMs?: number;
  priceMinor?: number;
  name?: string;
  onHand?: number;
}

export interface ListPublicGroceryItemsInput {
  categoryId?: Types.ObjectId;
  q?: string;
  sort: PublicProductSort;
  inStockOnly?: boolean;
  limit: number;
  cursor?: GroceryCursorPosition;
}

export interface ListAdminGroceryItemsInput {
  categoryId?: Types.ObjectId;
  q?: string;
  isActive?: boolean;
  isSellable?: boolean;
  lowStockOnly?: boolean;
  sort: AdminProductSort;
  limit: number;
  cursor?: GroceryCursorPosition;
}

export interface ListGroceryItemsResult {
  items: GroceryItemRecord[];
  hasMore: boolean;
}

export async function findGroceryItemByIdLean(
  productId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<GroceryItemRecord | null> {
  const objectId = typeof productId === 'string' ? new Types.ObjectId(productId) : productId;
  return GroceryItemModel.findById(objectId, null, session ? { session } : undefined)
    .lean<GroceryItemRecord>()
    .exec();
}

export async function countActiveGroceryItemsInCategory(
  categoryId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<number> {
  const objectId = typeof categoryId === 'string' ? new Types.ObjectId(categoryId) : categoryId;
  return GroceryItemModel.countDocuments(
    { categoryId: objectId, isActive: true },
    session ? { session } : undefined,
  ).exec();
}

function buildPublicSortAndCursorClause(
  sort: PublicProductSort | 'price_asc' | 'price_desc' | 'name_asc',
  cursor?: GroceryCursorPosition,
): {
  sortSpec: Record<string, 1 | -1>;
  cursorClause: Record<string, unknown> | null;
} {
  if (sort === 'priceAsc' || sort === 'price_asc') {
    const cursorClause =
      cursor && cursor.priceMinor !== undefined
        ? {
            $or: [
              { priceMinor: { $gt: cursor.priceMinor } },
              { priceMinor: cursor.priceMinor, _id: { $gt: cursor.id } },
            ],
          }
        : null;
    return { sortSpec: { priceMinor: 1, _id: 1 }, cursorClause };
  }

  if (sort === 'priceDesc' || sort === 'price_desc') {
    const cursorClause =
      cursor && cursor.priceMinor !== undefined
        ? {
            $or: [
              { priceMinor: { $lt: cursor.priceMinor } },
              { priceMinor: cursor.priceMinor, _id: { $lt: cursor.id } },
            ],
          }
        : null;
    return { sortSpec: { priceMinor: -1, _id: -1 }, cursorClause };
  }

  if (sort === 'name' || sort === 'name_asc') {
    const cursorClause =
      cursor && cursor.name !== undefined
        ? {
            $or: [{ name: { $gt: cursor.name } }, { name: cursor.name, _id: { $gt: cursor.id } }],
          }
        : null;
    return { sortSpec: { name: 1, _id: 1 }, cursorClause };
  }

  // default: 'newest'
  const cursorClause =
    cursor && cursor.createdAtMs !== undefined
      ? {
          $or: [
            { createdAt: { $lt: new Date(cursor.createdAtMs) } },
            { createdAt: new Date(cursor.createdAtMs), _id: { $lt: cursor.id } },
          ],
        }
      : null;
  return { sortSpec: { createdAt: -1, _id: -1 }, cursorClause };
}

function buildAdminSortAndCursorClause(
  sort: AdminProductSort,
  cursor?: GroceryCursorPosition,
): {
  sortSpec: Record<string, 1 | -1>;
  cursorClause: Record<string, unknown> | null;
} {
  if (sort === 'stock_asc') {
    const cursorClause =
      cursor && cursor.onHand !== undefined
        ? {
            $or: [
              { onHand: { $gt: cursor.onHand } },
              { onHand: cursor.onHand, _id: { $gt: cursor.id } },
            ],
          }
        : null;
    return { sortSpec: { onHand: 1, _id: 1 }, cursorClause };
  }

  if (sort === 'price_asc' || sort === 'price_desc' || sort === 'name_asc') {
    return buildPublicSortAndCursorClause(sort, cursor);
  }

  // default: 'created_desc'
  return buildPublicSortAndCursorClause('newest', cursor);
}

/**
 * Resolves candidate product IDs when public search combines MongoDB text search,
 * exact normalized SKU lookup, and category-name matching without putting `$text`
 * inside a multi-branch `$or`.
 */
async function resolvePublicSearchMatchingProductIds(
  query: string,
  baseConditions: Record<string, unknown>,
): Promise<Types.ObjectId[]> {
  const trimmed = query.trim();
  const [textMatches, matchingCategoryIds, skuMatch] = await Promise.all([
    GroceryItemModel.find({ ...baseConditions, $text: { $search: trimmed } }, { _id: 1 })
      .limit(1000)
      .lean<Array<{ _id: Types.ObjectId }>>()
      .exec(),
    findCategoryIdsMatchingQuery(trimmed, { activeOnly: true }),
    GroceryItemModel.findOne(
      { ...baseConditions, normalizedSku: normalizeSku(trimmed) },
      { _id: 1 },
    )
      .lean<{ _id: Types.ObjectId } | null>()
      .exec(),
  ]);

  const idHexSet = new Set<string>(textMatches.map((item) => item._id.toHexString()));
  if (skuMatch) {
    idHexSet.add(skuMatch._id.toHexString());
  }

  if (matchingCategoryIds.length > 0) {
    const categoryMatches = await GroceryItemModel.find(
      { ...baseConditions, categoryId: { $in: matchingCategoryIds } },
      { _id: 1 },
    )
      .limit(1000)
      .lean<Array<{ _id: Types.ObjectId }>>()
      .exec();
    for (const row of categoryMatches) {
      idHexSet.add(row._id.toHexString());
    }
  }

  return Array.from(idHexSet).map((hex) => new Types.ObjectId(hex));
}

export async function listPublicGroceryItems(
  input: ListPublicGroceryItemsInput,
  options: { activeCategoryIds?: readonly Types.ObjectId[] } = {},
): Promise<ListGroceryItemsResult> {
  const baseFilter: Record<string, unknown> = {
    isActive: true,
    isSellable: true,
  };

  if (input.categoryId) {
    baseFilter.categoryId = input.categoryId;
  } else if (options.activeCategoryIds) {
    baseFilter.categoryId = { $in: options.activeCategoryIds };
  }

  const clauses: Array<Record<string, unknown>> = [baseFilter];

  if (input.inStockOnly) {
    clauses.push({
      $expr: { $gt: [{ $subtract: ['$onHand', '$reserved'] }, 0] },
    });
  }

  if (input.q && input.q.trim().length > 0) {
    const matchedIds = await resolvePublicSearchMatchingProductIds(input.q, baseFilter);
    if (matchedIds.length === 0) {
      return { items: [], hasMore: false };
    }
    clauses.push({ _id: { $in: matchedIds } });
  }

  const { sortSpec, cursorClause } = buildPublicSortAndCursorClause(input.sort, input.cursor);
  if (cursorClause) {
    clauses.push(cursorClause);
  }

  const filter = clauses.length === 1 ? clauses[0]! : { $and: clauses };
  const rows = await GroceryItemModel.find(filter)
    .sort(sortSpec)
    .limit(input.limit + 1)
    .lean<GroceryItemRecord[]>()
    .exec();

  const hasMore = rows.length > input.limit;
  return {
    items: hasMore ? rows.slice(0, input.limit) : rows,
    hasMore,
  };
}

export async function listAdminGroceryItems(
  input: ListAdminGroceryItemsInput,
): Promise<ListGroceryItemsResult> {
  const clauses: Array<Record<string, unknown>> = [];

  if (input.categoryId) {
    clauses.push({ categoryId: input.categoryId });
  }
  if (input.isActive !== undefined) {
    clauses.push({ isActive: input.isActive });
  }
  if (input.isSellable !== undefined) {
    clauses.push({ isSellable: input.isSellable });
  }
  if (input.lowStockOnly) {
    clauses.push({
      $expr: { $lte: [{ $subtract: ['$onHand', '$reserved'] }, '$lowStockThreshold'] },
    });
  }

  if (input.q && input.q.trim().length > 0) {
    const trimmed = input.q.trim();
    const regex = new RegExp(escapeRegexLiteral(trimmed), 'i');
    const normalizedSkuPrefix = new RegExp(`^${escapeRegexLiteral(normalizeSku(trimmed))}`, 'i');
    const matchingCategoryIds = await findCategoryIdsMatchingQuery(trimmed, { activeOnly: false });

    const orBranches: Array<Record<string, unknown>> = [
      { normalizedSku: normalizedSkuPrefix },
      { name: regex },
    ];
    if (matchingCategoryIds.length > 0) {
      orBranches.push({ categoryId: { $in: matchingCategoryIds } });
    }
    clauses.push({ $or: orBranches });
  }

  const { sortSpec, cursorClause } = buildAdminSortAndCursorClause(input.sort, input.cursor);
  if (cursorClause) {
    clauses.push(cursorClause);
  }

  const filter = clauses.length > 0 ? { $and: clauses } : {};
  const rows = await GroceryItemModel.find(filter)
    .sort(sortSpec)
    .limit(input.limit + 1)
    .lean<GroceryItemRecord[]>()
    .exec();

  const hasMore = rows.length > input.limit;
  return {
    items: hasMore ? rows.slice(0, input.limit) : rows,
    hasMore,
  };
}

export async function findGroceryItemsByIdsMap(
  productIds: readonly Types.ObjectId[],
  session?: PersistenceSession,
): Promise<Map<string, GroceryItemRecord>> {
  const uniqueIds = Array.from(new Set(productIds.map((id) => id.toHexString()))).map(
    (hex) => new Types.ObjectId(hex),
  );
  if (uniqueIds.length === 0) {
    return new Map();
  }

  const rows = await GroceryItemModel.find(
    { _id: { $in: uniqueIds } },
    null,
    session ? { session } : undefined,
  )
    .lean<GroceryItemRecord[]>()
    .exec();

  const map = new Map<string, GroceryItemRecord>();
  for (const row of rows) {
    map.set(row._id.toHexString(), row);
  }
  return map;
}

export async function createGroceryItemDocument(
  input: {
    sku: string;
    name: string;
    description?: string;
    categoryId: Types.ObjectId;
    unit: string;
    priceMinor: number;
    onHand: number;
    lowStockThreshold: number;
    isActive: boolean;
    isSellable: boolean;
    imageUrl: string;
    imagePublicId: string;
    actorId: Types.ObjectId;
    now: Date;
  },
  session: PersistenceSession,
): Promise<GroceryItemRecord> {
  const [created] = await GroceryItemModel.create(
    [
      {
        sku: input.sku.trim(),
        normalizedSku: normalizeSku(input.sku),
        name: input.name.trim(),
        ...(input.description !== undefined ? { description: input.description.trim() } : {}),
        categoryId: input.categoryId,
        unit: input.unit.trim(),
        priceMinor: input.priceMinor,
        onHand: input.onHand,
        reserved: 0,
        lowStockThreshold: input.lowStockThreshold,
        isActive: input.isActive,
        isSellable: input.isSellable,
        imageUrl: input.imageUrl,
        imagePublicId: input.imagePublicId,
        createdBy: input.actorId,
        updatedBy: input.actorId,
        archivedAt: input.isActive ? null : input.now,
        version: 0,
      },
    ],
    { session },
  );

  if (!created) {
    throw new Error('Failed to create GroceryItem document.');
  }
  return created.toObject() as GroceryItemRecord;
}

export type UpdateGroceryItemVersionedResult =
  | { updated: true; item: GroceryItemRecord }
  | { updated: false; reason: 'NOT_FOUND' }
  | { updated: false; reason: 'VERSION_CONFLICT'; currentVersion: number }
  | { updated: false; reason: 'DUPLICATE_SKU' };

export async function updateGroceryItemWithExpectedVersion(input: {
  productId: Types.ObjectId;
  expectedVersion: number;
  updates: {
    name?: string;
    description?: string | null;
    categoryId?: Types.ObjectId;
    unit?: string;
    priceMinor?: number;
    lowStockThreshold?: number;
    isActive?: boolean;
    isSellable?: boolean;
    archivedAt?: Date | null;
    imageUrl?: string;
    imagePublicId?: string;
  };
  actorId: Types.ObjectId;
  session: PersistenceSession;
}): Promise<UpdateGroceryItemVersionedResult> {
  const setFields: Record<string, unknown> = {
    updatedBy: input.actorId,
  };
  const unsetFields: Record<string, ''> = {};

  if (input.updates.name !== undefined) {
    setFields.name = input.updates.name.trim();
  }
  if (input.updates.description === null) {
    unsetFields.description = '';
  } else if (input.updates.description !== undefined) {
    setFields.description = input.updates.description.trim();
  }
  if (input.updates.categoryId !== undefined) {
    setFields.categoryId = input.updates.categoryId;
  }
  if (input.updates.unit !== undefined) {
    setFields.unit = input.updates.unit.trim();
  }
  if (input.updates.priceMinor !== undefined) {
    setFields.priceMinor = input.updates.priceMinor;
  }
  if (input.updates.lowStockThreshold !== undefined) {
    setFields.lowStockThreshold = input.updates.lowStockThreshold;
  }
  if (input.updates.isActive !== undefined) {
    setFields.isActive = input.updates.isActive;
  }
  if (input.updates.isSellable !== undefined) {
    setFields.isSellable = input.updates.isSellable;
  }
  if (input.updates.archivedAt !== undefined) {
    setFields.archivedAt = input.updates.archivedAt;
  }
  if (input.updates.imageUrl !== undefined) {
    setFields.imageUrl = input.updates.imageUrl;
  }
  if (input.updates.imagePublicId !== undefined) {
    setFields.imagePublicId = input.updates.imagePublicId;
  }

  const updateDoc: Record<string, unknown> = {
    $set: setFields,
    $inc: { version: 1 },
  };
  if (Object.keys(unsetFields).length > 0) {
    updateDoc.$unset = unsetFields;
  }

  try {
    const updated = await GroceryItemModel.findOneAndUpdate(
      { _id: input.productId, version: input.expectedVersion },
      updateDoc,
      {
        session: input.session,
        returnDocument: 'after',
        runValidators: true,
      },
    )
      .lean<GroceryItemRecord>()
      .exec();

    if (!updated) {
      const latest = await GroceryItemModel.findById(
        input.productId,
        { version: 1 },
        { session: input.session },
      )
        .lean<{ _id: Types.ObjectId; version: number }>()
        .exec();

      if (!latest) {
        return { updated: false, reason: 'NOT_FOUND' };
      }
      return {
        updated: false,
        reason: 'VERSION_CONFLICT',
        currentVersion: latest.version,
      };
    }

    return { updated: true, item: updated };
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      return { updated: false, reason: 'DUPLICATE_SKU' };
    }
    throw error;
  }
}

export type AdjustGroceryStockResult =
  | { adjusted: true; item: GroceryItemRecord }
  | { adjusted: false; reason: 'NOT_FOUND' }
  | { adjusted: false; reason: 'VERSION_CONFLICT'; currentVersion: number }
  | {
      adjusted: false;
      reason: 'STOCK_BELOW_RESERVED';
      onHand: number;
      reserved: number;
      currentVersion: number;
    };

export async function adjustGroceryItemOnHandAtomic(input: {
  productId: Types.ObjectId;
  expectedVersion: number;
  quantityDelta: number;
  actorId: Types.ObjectId;
  session: PersistenceSession;
}): Promise<AdjustGroceryStockResult> {
  const updated = await GroceryItemModel.findOneAndUpdate(
    {
      _id: input.productId,
      version: input.expectedVersion,
      $expr: {
        $and: [
          { $gte: [{ $add: ['$onHand', input.quantityDelta] }, 0] },
          { $gte: [{ $add: ['$onHand', input.quantityDelta] }, '$reserved'] },
        ],
      },
    },
    {
      $inc: {
        onHand: input.quantityDelta,
        version: 1,
      },
      $set: {
        updatedBy: input.actorId,
      },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<GroceryItemRecord>()
    .exec();

  if (updated) {
    return { adjusted: true, item: updated };
  }

  const latest = await GroceryItemModel.findById(
    input.productId,
    { version: 1, onHand: 1, reserved: 1 },
    { session: input.session },
  )
    .lean<{ _id: Types.ObjectId; version: number; onHand: number; reserved: number }>()
    .exec();

  if (!latest) {
    return { adjusted: false, reason: 'NOT_FOUND' };
  }

  if (latest.version !== input.expectedVersion) {
    return {
      adjusted: false,
      reason: 'VERSION_CONFLICT',
      currentVersion: latest.version,
    };
  }

  return {
    adjusted: false,
    reason: 'STOCK_BELOW_RESERVED',
    onHand: latest.onHand,
    reserved: latest.reserved,
    currentVersion: latest.version,
  };
}

export type ReserveGroceryStockResult =
  | { reserved: true; item: GroceryItemRecord }
  | { reserved: false; reason: 'NOT_FOUND' | 'ITEM_UNAVAILABLE' }
  | {
      reserved: false;
      reason: 'INSUFFICIENT_STOCK';
      onHand: number;
      reservedCount: number;
      available: number;
    };

/**
 * Conditionally reserves stock inside a transaction (`isActive && isSellable && onHand - reserved >= quantity`),
 * incrementing `reserved` and `version` atomically without mutating `onHand`.
 */
export async function reserveGroceryItemStockAtomic(input: {
  productId: Types.ObjectId;
  quantity: number;
  actorId: Types.ObjectId;
  session: PersistenceSession;
}): Promise<ReserveGroceryStockResult> {
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 1) {
    throw new RangeError('Reserve quantity must be a positive safe integer.');
  }

  const updated = await GroceryItemModel.findOneAndUpdate(
    {
      _id: input.productId,
      isActive: true,
      isSellable: true,
      $expr: {
        $gte: [{ $subtract: ['$onHand', '$reserved'] }, input.quantity],
      },
    },
    {
      $inc: {
        reserved: input.quantity,
        version: 1,
      },
      $set: {
        updatedBy: input.actorId,
      },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<GroceryItemRecord>()
    .exec();

  if (updated) {
    return { reserved: true, item: updated };
  }

  const latest = await GroceryItemModel.findById(
    input.productId,
    { isActive: 1, isSellable: 1, onHand: 1, reserved: 1 },
    { session: input.session },
  )
    .lean<{
      _id: Types.ObjectId;
      isActive: boolean;
      isSellable: boolean;
      onHand: number;
      reserved: number;
    }>()
    .exec();

  if (!latest) {
    return { reserved: false, reason: 'NOT_FOUND' };
  }
  if (!latest.isActive || !latest.isSellable) {
    return { reserved: false, reason: 'ITEM_UNAVAILABLE' };
  }

  return {
    reserved: false,
    reason: 'INSUFFICIENT_STOCK',
    onHand: latest.onHand,
    reservedCount: latest.reserved,
    available: Math.max(0, latest.onHand - latest.reserved),
  };
}

export type ReleaseGroceryStockResult =
  | { released: true; item: GroceryItemRecord }
  | { released: false; reason: 'NOT_FOUND' | 'INSUFFICIENT_RESERVED' };

/**
 * Conditionally releases previously reserved units (`reserved >= quantity`) without mutating `onHand`.
 */
export async function releaseGroceryItemReservedAtomic(input: {
  productId: Types.ObjectId;
  quantity: number;
  session: PersistenceSession;
}): Promise<ReleaseGroceryStockResult> {
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 1) {
    throw new RangeError('Release quantity must be a positive safe integer.');
  }

  const updated = await GroceryItemModel.findOneAndUpdate(
    {
      _id: input.productId,
      $expr: {
        $gte: ['$reserved', input.quantity],
      },
    },
    {
      $inc: {
        reserved: -input.quantity,
        version: 1,
      },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<GroceryItemRecord>()
    .exec();

  if (updated) {
    return { released: true, item: updated };
  }

  const latest = await GroceryItemModel.findById(
    input.productId,
    { _id: 1 },
    { session: input.session },
  )
    .lean<{ _id: Types.ObjectId }>()
    .exec();

  if (!latest) {
    return { released: false, reason: 'NOT_FOUND' };
  }
  return { released: false, reason: 'INSUFFICIENT_RESERVED' };
}

export type CommitGroceryStockResult =
  | { committed: true; item: GroceryItemRecord }
  | { committed: false; reason: 'NOT_FOUND' | 'INSUFFICIENT_RESERVED' | 'INSUFFICIENT_ON_HAND' };

/**
 * Atomically commits reserved units (`onHand -= quantity`, `reserved -= quantity`) inside a
 * payment-confirmation transaction, enforcing `reserved >= quantity` and `onHand >= quantity`.
 */
export async function commitGroceryItemReservedAtomic(input: {
  productId: Types.ObjectId;
  quantity: number;
  session: PersistenceSession;
}): Promise<CommitGroceryStockResult> {
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 1) {
    throw new RangeError('Commit quantity must be a positive safe integer.');
  }

  const updated = await GroceryItemModel.findOneAndUpdate(
    {
      _id: input.productId,
      $expr: {
        $and: [{ $gte: ['$reserved', input.quantity] }, { $gte: ['$onHand', input.quantity] }],
      },
    },
    {
      $inc: {
        onHand: -input.quantity,
        reserved: -input.quantity,
        version: 1,
      },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<GroceryItemRecord>()
    .exec();

  if (updated) {
    return { committed: true, item: updated };
  }

  const latest = await GroceryItemModel.findById(
    input.productId,
    { onHand: 1, reserved: 1 },
    { session: input.session },
  )
    .lean<{ _id: Types.ObjectId; onHand: number; reserved: number }>()
    .exec();

  if (!latest) {
    return { committed: false, reason: 'NOT_FOUND' };
  }
  if (latest.reserved < input.quantity) {
    return { committed: false, reason: 'INSUFFICIENT_RESERVED' };
  }
  return { committed: false, reason: 'INSUFFICIENT_ON_HAND' };
}

export type ReturnGroceryStockResult =
  { returned: true; item: GroceryItemRecord } | { returned: false; reason: 'NOT_FOUND' };

/**
 * Returns committed stock back to `onHand` upon post-commit cancellation
 * without mutating `reserved`.
 */
export async function returnGroceryItemOnHandAtomic(input: {
  productId: Types.ObjectId;
  quantity: number;
  actorId?: Types.ObjectId | null;
  session: PersistenceSession;
}): Promise<ReturnGroceryStockResult> {
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 1) {
    throw new RangeError('Return quantity must be a positive safe integer.');
  }

  const updateDoc: Record<string, unknown> = {
    $inc: {
      onHand: input.quantity,
      version: 1,
    },
  };
  if (input.actorId) {
    updateDoc.$set = { updatedBy: input.actorId };
  }

  const updated = await GroceryItemModel.findOneAndUpdate({ _id: input.productId }, updateDoc, {
    session: input.session,
    returnDocument: 'after',
    runValidators: true,
  })
    .lean<GroceryItemRecord>()
    .exec();

  if (!updated) {
    return { returned: false, reason: 'NOT_FOUND' };
  }
  return { returned: true, item: updated };
}

export type DeductUnreservedStockResult =
  | { deducted: true; item: GroceryItemRecord }
  | {
      deducted: false;
      reason: 'NOT_FOUND' | 'INSUFFICIENT_UNRESERVED_STOCK';
      onHand?: number;
      reserved?: number;
      available?: number;
    };

/**
 * Atomically deducts damaged or missing replacement units from unreserved stock
 * (`onHand - reserved >= quantity`) during failed-delivery retry resolution.
 */
export async function deductUnreservedGroceryOnHandAtomic(input: {
  productId: Types.ObjectId;
  quantity: number;
  actorId: Types.ObjectId;
  session: PersistenceSession;
}): Promise<DeductUnreservedStockResult> {
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 1) {
    throw new RangeError('Replacement deduction quantity must be a positive safe integer.');
  }

  const updated = await GroceryItemModel.findOneAndUpdate(
    {
      _id: input.productId,
      $expr: {
        $gte: [{ $subtract: ['$onHand', '$reserved'] }, input.quantity],
      },
    },
    {
      $inc: {
        onHand: -input.quantity,
        version: 1,
      },
      $set: {
        updatedBy: input.actorId,
      },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<GroceryItemRecord>()
    .exec();

  if (updated) {
    return { deducted: true, item: updated };
  }

  const latest = await GroceryItemModel.findById(
    input.productId,
    { onHand: 1, reserved: 1 },
    { session: input.session },
  )
    .lean<{ _id: Types.ObjectId; onHand: number; reserved: number }>()
    .exec();

  if (!latest) {
    return { deducted: false, reason: 'NOT_FOUND' };
  }

  return {
    deducted: false,
    reason: 'INSUFFICIENT_UNRESERVED_STOCK',
    onHand: latest.onHand,
    reserved: latest.reserved,
    available: Math.max(0, latest.onHand - latest.reserved),
  };
}
