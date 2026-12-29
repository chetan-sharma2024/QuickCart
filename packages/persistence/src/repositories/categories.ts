import { Types } from 'mongoose';
import { normalizeCategoryKey, normalizeSlug } from '@quickcart/contracts';
import { CategoryModel, type CategoryAttrs } from '../models/CategoryModel.js';
import { isMongoDuplicateKeyError, type PersistenceSession } from '../transactions.js';
import { escapeRegexLiteral } from './users.js';

export type CategoryRecord = CategoryAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export interface CategoryCursorPosition {
  sortOrder: number;
  id: Types.ObjectId;
}

export interface ListAdminCategoriesInput {
  q?: string;
  isActive?: boolean;
  limit: number;
  cursor?: CategoryCursorPosition;
}

export interface ListAdminCategoriesResult {
  items: CategoryRecord[];
  hasMore: boolean;
}

export async function findCategoryByIdLean(
  categoryId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<CategoryRecord | null> {
  const objectId = typeof categoryId === 'string' ? new Types.ObjectId(categoryId) : categoryId;
  return CategoryModel.findById(objectId, null, session ? { session } : undefined)
    .lean<CategoryRecord>()
    .exec();
}

export async function findCategoryBySlugOrIdLean(
  identifier: string,
  options: { activeOnly?: boolean; session?: PersistenceSession } = {},
): Promise<CategoryRecord | null> {
  const trimmed = identifier.trim();
  const baseFilter: Record<string, unknown> = options.activeOnly ? { isActive: true } : {};

  if (Types.ObjectId.isValid(trimmed)) {
    const byId = await CategoryModel.findOne(
      { ...baseFilter, _id: new Types.ObjectId(trimmed) },
      null,
      options.session ? { session: options.session } : undefined,
    )
      .lean<CategoryRecord>()
      .exec();
    if (byId) {
      return byId;
    }
  }

  return CategoryModel.findOne(
    { ...baseFilter, slug: normalizeSlug(trimmed) },
    null,
    options.session ? { session: options.session } : undefined,
  )
    .lean<CategoryRecord>()
    .exec();
}

export async function listPublicActiveCategories(
  session?: PersistenceSession,
): Promise<CategoryRecord[]> {
  return CategoryModel.find({ isActive: true }, null, session ? { session } : undefined)
    .sort({ sortOrder: 1, _id: 1 })
    .lean<CategoryRecord[]>()
    .exec();
}

export async function findCategoryIdsMatchingQuery(
  query: string,
  options: { activeOnly?: boolean; session?: PersistenceSession } = {},
): Promise<Types.ObjectId[]> {
  const trimmed = query.trim();
  if (!trimmed) {
    return [];
  }
  const regex = new RegExp(escapeRegexLiteral(trimmed), 'i');
  const filter: Record<string, unknown> = {
    $or: [{ name: regex }, { slug: regex }],
    ...(options.activeOnly ? { isActive: true } : {}),
  };

  const rows = await CategoryModel.find(
    filter,
    { _id: 1 },
    options.session ? { session: options.session } : undefined,
  )
    .limit(100)
    .lean<Array<{ _id: Types.ObjectId }>>()
    .exec();

  return rows.map((row) => row._id);
}

export async function findCategoriesByIdsMap(
  categoryIds: readonly Types.ObjectId[],
  session?: PersistenceSession,
): Promise<Map<string, CategoryRecord>> {
  const uniqueIds = Array.from(new Set(categoryIds.map((id) => id.toHexString()))).map(
    (hex) => new Types.ObjectId(hex),
  );
  if (uniqueIds.length === 0) {
    return new Map();
  }

  const rows = await CategoryModel.find(
    { _id: { $in: uniqueIds } },
    null,
    session ? { session } : undefined,
  )
    .lean<CategoryRecord[]>()
    .exec();

  const map = new Map<string, CategoryRecord>();
  for (const row of rows) {
    map.set(row._id.toHexString(), row);
  }
  return map;
}

export async function listAdminCategories(
  input: ListAdminCategoriesInput,
): Promise<ListAdminCategoriesResult> {
  const clauses: Array<Record<string, unknown>> = [];
  if (input.isActive !== undefined) {
    clauses.push({ isActive: input.isActive });
  }
  if (input.q && input.q.trim().length > 0) {
    const regex = new RegExp(escapeRegexLiteral(input.q.trim()), 'i');
    clauses.push({
      $or: [{ name: regex }, { slug: regex }],
    });
  }
  if (input.cursor) {
    clauses.push({
      $or: [
        { sortOrder: { $gt: input.cursor.sortOrder } },
        { sortOrder: input.cursor.sortOrder, _id: { $gt: input.cursor.id } },
      ],
    });
  }

  const filter = clauses.length > 0 ? { $and: clauses } : {};
  const rows = await CategoryModel.find(filter)
    .sort({ sortOrder: 1, _id: 1 })
    .limit(input.limit + 1)
    .lean<CategoryRecord[]>()
    .exec();

  const hasMore = rows.length > input.limit;
  return {
    items: hasMore ? rows.slice(0, input.limit) : rows,
    hasMore,
  };
}

/**
 * Serializes category creation/edit/reactivation of grocery items against concurrent
 * category deactivation inside MongoDB replica-set transactions without mutating
 * client-visible `Category.version`.
 */
export async function touchActiveCategoryGuard(
  categoryId: string | Types.ObjectId,
  session: PersistenceSession,
): Promise<CategoryRecord | null> {
  const objectId = typeof categoryId === 'string' ? new Types.ObjectId(categoryId) : categoryId;
  return CategoryModel.findOneAndUpdate(
    { _id: objectId, isActive: true },
    { $inc: { guardCounter: 1 } },
    { session, returnDocument: 'after' },
  )
    .lean<CategoryRecord>()
    .exec();
}

export async function createCategoryDocument(
  input: {
    name: string;
    slug: string;
    description?: string;
    sortOrder: number;
    actorId: Types.ObjectId;
  },
  session: PersistenceSession,
): Promise<CategoryRecord> {
  const normalizedName = normalizeCategoryKey(input.name);
  const normalizedSlug = normalizeSlug(input.slug);
  const [created] = await CategoryModel.create(
    [
      {
        name: input.name.trim(),
        normalizedName,
        slug: normalizedSlug,
        ...(input.description !== undefined ? { description: input.description.trim() } : {}),
        sortOrder: input.sortOrder,
        isActive: true,
        archivedAt: null,
        createdBy: input.actorId,
        updatedBy: input.actorId,
        version: 0,
        guardCounter: 0,
      },
    ],
    { session },
  );

  if (!created) {
    throw new Error('Failed to create Category document.');
  }
  return created.toObject() as CategoryRecord;
}

export type UpdateCategoryVersionedResult =
  | { updated: true; category: CategoryRecord }
  | { updated: false; reason: 'NOT_FOUND' }
  | { updated: false; reason: 'VERSION_CONFLICT'; currentVersion: number }
  | { updated: false; reason: 'DUPLICATE_KEY' };

export async function updateCategoryWithExpectedVersion(input: {
  categoryId: Types.ObjectId;
  expectedVersion: number;
  updates: {
    name?: string;
    slug?: string;
    description?: string | null;
    sortOrder?: number;
    isActive?: boolean;
    archivedAt?: Date | null;
  };
  actorId: Types.ObjectId;
  session: PersistenceSession;
}): Promise<UpdateCategoryVersionedResult> {
  const setFields: Record<string, unknown> = {
    updatedBy: input.actorId,
  };
  const unsetFields: Record<string, ''> = {};

  if (input.updates.name !== undefined) {
    setFields.name = input.updates.name.trim();
    setFields.normalizedName = normalizeCategoryKey(input.updates.name);
  }
  if (input.updates.slug !== undefined) {
    setFields.slug = normalizeSlug(input.updates.slug);
  }
  if (input.updates.description === null) {
    unsetFields.description = '';
  } else if (input.updates.description !== undefined) {
    setFields.description = input.updates.description.trim();
  }
  if (input.updates.sortOrder !== undefined) {
    setFields.sortOrder = input.updates.sortOrder;
  }
  if (input.updates.isActive !== undefined) {
    setFields.isActive = input.updates.isActive;
  }
  if (input.updates.archivedAt !== undefined) {
    setFields.archivedAt = input.updates.archivedAt;
  }

  const updateDoc: Record<string, unknown> = {
    $set: setFields,
    $inc: { version: 1 },
  };
  if (Object.keys(unsetFields).length > 0) {
    updateDoc.$unset = unsetFields;
  }

  try {
    const updated = await CategoryModel.findOneAndUpdate(
      { _id: input.categoryId, version: input.expectedVersion },
      updateDoc,
      {
        session: input.session,
        returnDocument: 'after',
        runValidators: true,
      },
    )
      .lean<CategoryRecord>()
      .exec();

    if (!updated) {
      const latest = await CategoryModel.findById(
        input.categoryId,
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

    return { updated: true, category: updated };
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      return { updated: false, reason: 'DUPLICATE_KEY' };
    }
    throw error;
  }
}
