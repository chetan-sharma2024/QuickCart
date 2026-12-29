import {
  AuditEntryDtoSchema,
  AuditQuerySchema,
  ObjectIdSchema,
  resolveCorrelationId,
  type AuditEntryDto,
  type PaginationMeta,
} from '@quickcart/contracts';
import {
  findUserByIdLean,
  findUsersByIdsMap,
  listAdminAuditLogsPaginated,
  type PersistenceSession,
  type UserRecord,
} from '@quickcart/persistence';
import { resolveStoreDisplayConfig } from '../catalog/actor.js';
import { CatalogDomainError } from '../catalog/errors.js';
import { convertCalendarDateRangeToUtcBounds } from '../catalog/rules.js';
import { computeAuditFilterDigest, decodeAuditCursor, encodeAuditCursor } from './cursor.js';
import { AuditRecoveryDomainError } from './errors.js';
import { redactAuditSnapshot } from './redaction.js';

export async function assertActiveAdminForAuditRecovery(
  adminId: string,
  session?: PersistenceSession,
): Promise<UserRecord> {
  const parsed = ObjectIdSchema.safeParse(adminId);
  if (!parsed.success) {
    throw new AuditRecoveryDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }

  const actor = await findUserByIdLean(parsed.data, session);
  if (!actor) {
    throw new AuditRecoveryDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  if (actor.status === 'Suspended') {
    throw new AuditRecoveryDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'Account has been suspended.',
    });
  }
  if (actor.role !== 'admin' || actor.status !== 'Active') {
    throw new AuditRecoveryDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Active administrator access is required.',
    });
  }

  return actor;
}

function throwInvalidAuditQuery(
  issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>,
): never {
  const isDateIssue = issues.some((issue) => issue.path[0] === 'from' || issue.path[0] === 'to');
  const code = isDateIssue ? 'DATE_RANGE_INVALID' : 'FILTER_INVALID';
  throw new AuditRecoveryDomainError({
    httpStatus: 400,
    code,
    message: isDateIssue
      ? 'Audit date range query parameters are invalid.'
      : 'Audit query parameters are invalid.',
    details: issues.map((issue) => ({
      field: issue.path.map(String).join('.'),
      code,
      message: issue.message,
    })),
  });
}

export function resolveUtcBoundsForCalendarRange(
  from: string | undefined,
  to: string | undefined,
  timeZone: string,
): { startUtc?: Date; endUtc?: Date } {
  try {
    return convertCalendarDateRangeToUtcBounds(from, to, timeZone);
  } catch (error: unknown) {
    if (error instanceof CatalogDomainError) {
      throw new AuditRecoveryDomainError({
        httpStatus: error.httpStatus,
        code: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      });
    }
    throw error;
  }
}

/**
 * API-076 GET /api/admin/audit
 * Read-only, filter-bound cursor pagination over append-only AuditLogs.
 * Enforces allowlist-first redaction (`stripInternalReplayFields: true`) and omits `operationKey`.
 */
export async function listAdminAuditLogsService(
  adminId: string,
  rawQuery: unknown,
): Promise<{ items: AuditEntryDto[]; meta: PaginationMeta }> {
  await assertActiveAdminForAuditRecovery(adminId);

  const parsedQuery = AuditQuerySchema.safeParse(rawQuery ?? {});
  if (!parsedQuery.success) {
    throwInvalidAuditQuery(parsedQuery.error.issues);
  }
  const query = parsedQuery.data;

  const store = await resolveStoreDisplayConfig();
  const bounds = resolveUtcBoundsForCalendarRange(query.from, query.to, store.timeZone);

  const filterDigest = computeAuditFilterDigest({
    actorId: query.actorId ?? null,
    entityType: query.entityType ?? null,
    entityId: query.entityId ?? null,
    action: query.action ?? null,
    from: query.from ?? null,
    to: query.to ?? null,
    sort: query.sort,
    limit: query.limit,
  });

  const cursor = query.cursor ? decodeAuditCursor(query.cursor, filterDigest) : undefined;

  const page = await listAdminAuditLogsPaginated({
    ...(query.actorId ? { actorId: query.actorId } : {}),
    ...(query.entityType ? { entityType: query.entityType } : {}),
    ...(query.entityId ? { entityId: query.entityId } : {}),
    ...(query.action ? { action: query.action } : {}),
    ...(bounds.startUtc ? { occurredFrom: bounds.startUtc } : {}),
    ...(bounds.endUtc ? { occurredTo: bounds.endUtc } : {}),
    sort: query.sort,
    ...(cursor ? { cursor: { occurredAt: cursor.occurredAt, id: cursor.id.toHexString() } } : {}),
    limit: query.limit,
  });

  const actorIds = page.items
    .map((entry) => entry.actorId)
    .filter((id): id is NonNullable<typeof id> => id !== null);
  const actorsById = await findUsersByIdsMap(actorIds);

  const items: AuditEntryDto[] = page.items.map((entry) => {
    const actor = entry.actorId ? actorsById.get(entry.actorId.toHexString()) : undefined;
    const beforeRedacted = redactAuditSnapshot(entry.entityType, entry.before, {
      stripInternalReplayFields: true,
    });
    const afterRedacted = redactAuditSnapshot(entry.entityType, entry.after, {
      stripInternalReplayFields: true,
    });

    return AuditEntryDtoSchema.parse({
      id: entry._id.toHexString(),
      actorType: entry.actorType,
      actorId: entry.actorId ? entry.actorId.toHexString() : null,
      ...(actor?.name ? { actorName: actor.name } : {}),
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId.toHexString(),
      ...(beforeRedacted ? { before: beforeRedacted } : {}),
      ...(afterRedacted ? { after: afterRedacted } : {}),
      ...(entry.reason && entry.reason.trim().length > 0 ? { reason: entry.reason.trim() } : {}),
      correlationId: resolveCorrelationId(entry.correlationId),
      occurredAt: entry.occurredAt.toISOString(),
    });
  });

  const lastDoc = page.items[page.items.length - 1];
  const nextCursor =
    page.hasMore && lastDoc
      ? encodeAuditCursor({ occurredAt: lastDoc.occurredAt, id: lastDoc._id }, filterDigest)
      : null;

  return {
    items,
    meta: {
      nextCursor,
      limit: query.limit,
    },
  };
}
