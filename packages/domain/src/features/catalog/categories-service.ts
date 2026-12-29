import { Types } from 'mongoose';
import {
  AdminCategoriesQuerySchema,
  CreateCategoryInputSchema,
  ObjectIdSchema,
  UpdateCategoryInputSchema,
  normalizeSlug,
  type AdminCategoryDto,
  type CorrelationId,
  type CreateCategoryInput,
  type PaginationMeta,
  type PublicCategoryDto,
  type UpdateCategoryInput,
} from '@quickcart/contracts';
import {
  appendAuditLog,
  countActiveGroceryItemsInCategory,
  createCategoryDocument,
  enqueueEventOutbox,
  findCategoryByIdLean,
  isMongoDuplicateKeyError,
  listAdminCategories,
  listPublicActiveCategories,
  updateCategoryWithExpectedVersion,
  withTransaction,
} from '@quickcart/persistence';
import { assertActiveAdminForCatalog } from './actor.js';
import {
  computeCatalogFilterDigest,
  decodeCategoryCursor,
  encodeCategoryCursor,
} from './cursor.js';
import { toAdminCategoryDto, toPublicCategoryDto } from './dto.js';
import { CatalogDomainError } from './errors.js';

export interface CatalogServiceContext {
  correlationId: CorrelationId;
  now?: Date;
}

/**
 * API-019: Public list of active categories ordered by sortOrder ascending.
 */
export async function listPublicCategories(): Promise<PublicCategoryDto[]> {
  const rows = await listPublicActiveCategories();
  return rows.map(toPublicCategoryDto);
}

/**
 * API-023: Admin list of all categories (active & archived) with search & pagination.
 */
export async function listAdminCategoriesForAdmin(
  actorId: string,
  rawQuery: Record<string, unknown>,
): Promise<{ items: AdminCategoryDto[]; meta: PaginationMeta }> {
  await assertActiveAdminForCatalog(actorId);

  const parsed = AdminCategoriesQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    throw new CatalogDomainError({
      httpStatus: 400,
      code: 'FILTER_INVALID',
      message: 'Category query parameters are invalid.',
      details: parsed.error.issues.slice(0, 10).map((issue) => ({
        ...(issue.path.length > 0 ? { field: issue.path.join('.') } : {}),
        code: 'FILTER_INVALID',
        message: issue.message,
      })),
    });
  }

  const query = parsed.data;
  const filterDigest = computeCatalogFilterDigest({
    q: query.q ?? '',
    isActive: query.isActive ?? null,
    limit: query.limit,
  });

  const cursor = query.cursor ? decodeCategoryCursor(query.cursor, filterDigest) : undefined;

  const result = await listAdminCategories({
    ...(query.q ? { q: query.q } : {}),
    ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
    limit: query.limit,
    ...(cursor ? { cursor } : {}),
  });

  const last = result.items[result.items.length - 1];
  const nextCursor =
    result.hasMore && last
      ? encodeCategoryCursor({ sortOrder: last.sortOrder, id: last._id }, filterDigest)
      : null;

  return {
    items: result.items.map(toAdminCategoryDto),
    meta: {
      nextCursor,
      limit: query.limit,
    },
  };
}

/**
 * API-024: Create a category with normalized uniqueness, AuditLog, and EventOutbox.
 */
export async function createAdminCategory(
  actorId: string,
  rawInput: CreateCategoryInput,
  ctx: CatalogServiceContext,
): Promise<AdminCategoryDto> {
  const input = CreateCategoryInputSchema.parse(rawInput);
  const derivedSlug = input.slug ?? normalizeSlug(input.name);
  if (!derivedSlug) {
    throw new CatalogDomainError({
      httpStatus: 400,
      code: 'VALIDATION_ERROR',
      message: 'Category name must contain alphanumeric characters to derive a valid slug.',
      details: [
        {
          field: 'slug',
          code: 'VALIDATION_ERROR',
          message: 'Provide an explicit lowercase slug using letters, numbers, and hyphens.',
        },
      ],
    });
  }

  const now = ctx.now ?? new Date();
  let createdDto: AdminCategoryDto | undefined;

  try {
    await withTransaction(async (session) => {
      const actor = await assertActiveAdminForCatalog(actorId, session);
      const created = await createCategoryDocument(
        {
          name: input.name,
          slug: derivedSlug,
          ...(input.description !== undefined ? { description: input.description } : {}),
          sortOrder: input.sortOrder,
          actorId: actor._id,
        },
        session,
      );

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: actor._id.toHexString(),
          action: 'catalog.category.created',
          entityType: 'Category',
          entityId: created._id.toHexString(),
          after: {
            name: created.name,
            slug: created.slug,
            sortOrder: created.sortOrder,
            isActive: created.isActive,
          },
          correlationId: ctx.correlationId,
          operationKey: `category-create:${created._id.toHexString()}:${ctx.correlationId}`,
          occurredAt: now,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `cat-created:${created._id.toHexString()}:v0:${ctx.correlationId}`,
          eventType: 'catalog.category.created',
          aggregateType: 'Category',
          aggregateId: created._id.toHexString(),
          aggregateVersion: created.version,
          audience: { kind: 'role', role: 'admin' },
          payload: {
            categoryId: created._id.toHexString(),
            slug: created.slug,
            isActive: created.isActive,
          },
        },
        session,
      );

      createdDto = toAdminCategoryDto(created);
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      throw new CatalogDomainError({
        httpStatus: 409,
        code: 'CATEGORY_EXISTS',
        message: 'A category with that name or URL slug already exists.',
      });
    }
    throw error;
  }

  if (!createdDto) {
    throw new Error('Failed to create category');
  }
  return createdDto;
}

/**
 * API-025: Versioned category update / reorder / deactivation.
 * Rejects deactivation (`isActive: false`) with 409 CATEGORY_IN_USE if any active
 * grocery items remain assigned to the category inside the transaction.
 */
export async function updateAdminCategory(
  actorId: string,
  categoryId: string,
  rawInput: UpdateCategoryInput,
  ctx: CatalogServiceContext,
): Promise<AdminCategoryDto> {
  const input = UpdateCategoryInputSchema.parse(rawInput);
  const parsedCategoryId = ObjectIdSchema.safeParse(categoryId);
  if (!parsedCategoryId.success) {
    throw new CatalogDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Category not found.',
    });
  }

  const now = ctx.now ?? new Date();
  const categoryObjId = new Types.ObjectId(parsedCategoryId.data);
  let updatedDto: AdminCategoryDto | undefined;

  await withTransaction(async (session) => {
    const actor = await assertActiveAdminForCatalog(actorId, session);
    const existing = await findCategoryByIdLean(categoryObjId, session);
    if (!existing) {
      throw new CatalogDomainError({
        httpStatus: 404,
        code: 'NOT_FOUND',
        message: 'Category not found.',
      });
    }

    if (existing.version !== input.expectedVersion) {
      throw new CatalogDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        message: `Category changed concurrently (current version ${existing.version}). Refresh and retry.`,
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

    const nextIsActive = input.isActive ?? existing.isActive;
    if (existing.isActive && input.isActive === false) {
      const activeProducts = await countActiveGroceryItemsInCategory(categoryObjId, session);
      if (activeProducts > 0) {
        throw new CatalogDomainError({
          httpStatus: 409,
          code: 'CATEGORY_IN_USE',
          message: `Cannot deactivate "${existing.name}" while ${activeProducts} active grocery item${activeProducts === 1 ? ' is' : 's are'} assigned to it. Reassign or archive those products first.`,
          details: [
            {
              field: 'isActive',
              code: 'CATEGORY_IN_USE',
              message: `${activeProducts} active grocery item${activeProducts === 1 ? '' : 's'} reference this category.`,
            },
          ],
        });
      }
    }

    const archivedAt =
      input.isActive !== undefined
        ? nextIsActive
          ? null
          : (existing.archivedAt ?? now)
        : undefined;

    const result = await updateCategoryWithExpectedVersion({
      categoryId: categoryObjId,
      expectedVersion: input.expectedVersion,
      updates: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.slug !== undefined ? { slug: input.slug } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(archivedAt !== undefined ? { archivedAt } : {}),
      },
      actorId: actor._id,
      session,
    });

    if (!result.updated) {
      if (result.reason === 'NOT_FOUND') {
        throw new CatalogDomainError({
          httpStatus: 404,
          code: 'NOT_FOUND',
          message: 'Category not found.',
        });
      }
      if (result.reason === 'DUPLICATE_KEY') {
        throw new CatalogDomainError({
          httpStatus: 409,
          code: 'CATEGORY_EXISTS',
          message: 'Another category already uses that name or URL slug.',
        });
      }
      throw new CatalogDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        message: `Category changed concurrently (current version ${result.currentVersion}). Refresh and retry.`,
        currentVersion: result.currentVersion,
      });
    }

    await appendAuditLog(
      {
        actorType: 'User',
        actorId: actor._id.toHexString(),
        action: 'catalog.category.updated',
        entityType: 'Category',
        entityId: result.category._id.toHexString(),
        before: {
          name: existing.name,
          slug: existing.slug,
          sortOrder: existing.sortOrder,
          isActive: existing.isActive,
          version: existing.version,
        },
        after: {
          name: result.category.name,
          slug: result.category.slug,
          sortOrder: result.category.sortOrder,
          isActive: result.category.isActive,
          version: result.category.version,
        },
        correlationId: ctx.correlationId,
        operationKey: `category-update:${result.category._id.toHexString()}:v${result.category.version}:${ctx.correlationId}`,
        occurredAt: now,
      },
      session,
    );

    await enqueueEventOutbox(
      {
        eventId: `cat-updated:${result.category._id.toHexString()}:v${result.category.version}:${ctx.correlationId}`,
        eventType: 'catalog.category.updated',
        aggregateType: 'Category',
        aggregateId: result.category._id.toHexString(),
        aggregateVersion: result.category.version,
        audience: { kind: 'role', role: 'admin' },
        payload: {
          categoryId: result.category._id.toHexString(),
          slug: result.category.slug,
          isActive: result.category.isActive,
          version: result.category.version,
        },
      },
      session,
    );

    updatedDto = toAdminCategoryDto(result.category);
  });

  if (!updatedDto) {
    throw new Error('Failed to update category');
  }
  return updatedDto;
}
